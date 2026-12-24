use super::*;
#[derive(Clone, Deserialize, Serialize, Debug)]
pub(super) struct Slot {
    pub id: String,
    pub start: Option<u16>,
    pub end: Option<u16>,
    pub issue: Option<String>,
}
fn cut(windows: &mut Vec<(u16, u16)>, start: u16, end: u16) {
    let mut result = Vec::new();
    for &(a, b) in windows.iter() {
        if a < start.min(b) {
            result.push((a, start.min(b)))
        }
        if b > end.max(a) {
            result.push((end.max(a), b))
        }
    }
    *windows = result;
}
fn place(item: &Item, windows: &mut Vec<(u16, u16)>, after: u16) -> Vec<(u16, u16)> {
    let mut left = item.minutes;
    let mut assigned = Vec::new();
    for &(a, b) in windows.iter() {
        let start = a.max(after);
        let end = b.min(
            item.due
                .unwrap_or(1440)
                .saturating_sub(if item.due.is_some() { 10 } else { 0 }),
        );
        let take = left.min(end.saturating_sub(start));
        if take == 0 || (take < left && (!item.split || take < 10)) {
            continue;
        }
        assigned.push((start, start + take));
        left -= take;
        if left == 0 {
            break;
        }
    }
    if left != 0 {
        return vec![];
    }
    for &(a, b) in &assigned {
        cut(windows, a, b)
    }
    assigned
}
pub(super) fn build(book: &Book) -> (Vec<Slot>, String, String, String) {
    let p = &book.prefs;
    let from = book.anchor.max(p.start);
    let noon = book
        .plan
        .morning
        .map_or(p.lunch, |mins| (from + mins).min(p.lunch));
    let mut windows = vec![(from, noon), (p.resume.max(book.anchor), p.end)];
    windows.retain(|(a, b)| a < b);
    let mut out = vec![];
    let mut ends: HashMap<&str, u16> = HashMap::new();
    let mut movable = vec![];
    let mut fixed = vec![];
    let mut blocked = std::collections::HashSet::new();
    for item in &book.plan.items {
        if item.completed.is_some() {
            ends.insert(&item.id, 0);
            continue;
        }
        if item.deferred {
            out.push(Slot {
                id: item.id.clone(),
                start: None,
                end: None,
                issue: Some("已移到明天".into()),
            });
            continue;
        }
        if let Some(start) = item.at {
            cut(&mut windows, start, start + item.minutes);
            fixed.push(item);
        } else {
            // Keep each segment reserved for this edit without turning a
            // movable task into a fixed appointment.
            for saved in book.plan.preserved.iter().filter(|s| s.id == item.id) {
                if let (Some(start), Some(end)) = (saved.start, saved.end) {
                    cut(&mut windows, start, end);
                }
            }
            movable.push(item)
        }
    }
    for item in &fixed {
        let a = item.at.unwrap();
        let b = a + item.minutes;
        let conflict = fixed
            .iter()
            .any(|v| v.id != item.id && v.at.is_some_and(|t| t < b && t + v.minutes > a));
        let issue = if conflict {
            Some("与另一项固定约定重叠")
        } else if item.due.is_some_and(|d| b > d) {
            Some("结束时间晚于截止时间")
        } else if b <= book.anchor {
            Some("时间已过，待确认是否完成")
        } else {
            None
        };
        if issue.is_none() {
            ends.insert(&item.id, b);
        }
        out.push(Slot {
            id: item.id.clone(),
            start: Some(a),
            end: Some(b),
            issue: issue.map(String::from),
        });
    }
    // Propagate deadlines upstream so an unscheduled prerequisite is not
    // pushed behind a low-priority task with a later deadline.
    let mut rank: HashMap<&str, (u16, bool)> = book
        .plan
        .items
        .iter()
        .map(|t| (t.id.as_str(), (t.at.or(t.due).unwrap_or(1441), !t.urgent)))
        .collect();
    for task in &book.plan.items {
        if task.completed.is_some() || task.deferred {
            continue;
        }
        let mut cursor = task;
        while let Some(parent) = cursor
            .after
            .as_ref()
            .and_then(|id| book.plan.items.iter().find(|t| &t.id == id))
        {
            let bound = rank[cursor.id.as_str()];
            let entry = rank.get_mut(parent.id.as_str()).unwrap();
            *entry = (*entry).min(bound);
            cursor = parent;
        }
    }
    movable.sort_by_key(|t| (t.started.is_none(), rank[t.id.as_str()]));
    while !movable.is_empty() {
        let index = movable
            .iter()
            .position(|i| {
                i.after
                    .as_ref()
                    .is_none_or(|k| !movable.iter().any(|other| &other.id == k))
            })
            .unwrap_or(0);
        let t = movable.remove(index);
        let prerequisite = t
            .after
            .as_deref()
            .map_or(Some(0), |id| ends.get(id).copied());
        let mut kept = book
            .plan
            .preserved
            .iter()
            .filter(|s| s.id == t.id)
            .peekable();
        if let Some(first) = kept.peek() {
            let invalid = first
                .start
                .is_some_and(|start| prerequisite.is_none_or(|end| end > start));
            for saved in kept {
                let mut slot = saved.clone();
                if invalid {
                    slot.issue = Some("前置任务未能在保留的时段前完成".into());
                }
                if let Some(end) = slot.end.filter(|_| !invalid) {
                    ends.insert(&t.id, end);
                }
                if slot.issue.is_some() {
                    blocked.insert(t.id.as_str());
                }
                out.push(slot);
            }
            continue;
        }
        let issue = if prerequisite.is_none() {
            "先处理未排入的前置任务".into()
        } else if book.plan.light && rank[t.id.as_str()] == (1441, true) && t.started.is_none() {
            "轻松模式，保留到明天".into()
        } else {
            let slots = place(t, &mut windows, prerequisite.unwrap_or_default());
            if let Some(last) = slots.last() {
                ends.insert(&t.id, last.1);
                out.extend(slots.into_iter().map(|(a, b)| Slot {
                    id: t.id.clone(),
                    start: Some(a),
                    end: Some(b),
                    issue: None,
                }));
                continue;
            }
            format!(
                "{}时间不足，需要{}{} 分钟",
                if t.due.is_some() {
                    "截止前"
                } else {
                    "可用"
                },
                if t.split { "" } else { "连续 " },
                t.minutes
            )
        };
        blocked.insert(t.id.as_str());
        out.push(Slot {
            id: t.id.clone(),
            start: None,
            end: None,
            issue: Some(issue),
        });
    }
    for slot in &mut out {
        if let Some(t) = fixed.iter().find(|t| t.id == slot.id) {
            if t.after
                .as_deref()
                .is_some_and(|id| ends.get(id).is_none_or(|e| Some(*e) > slot.start))
            {
                slot.issue = Some("前置任务未能在约定前完成".into());
            }
        }
    }
    out.sort_by_key(|s| s.start.unwrap_or(u16::MAX));
    let title = |s: &Slot| {
        book.plan
            .items
            .iter()
            .find(|t| t.id == s.id)
            .map(|t| t.title.chars().take(38).collect::<String>())
            .unwrap_or_default()
    };
    let conflict = out.iter().find(|s| {
        s.issue.is_some()
            && (s.start.is_some() || blocked.contains(s.id.as_str()))
            && !s.issue.as_deref().unwrap_or("").starts_with("轻松模式")
    });
    let (message, advice) = if let Some(s) = conflict {
        (
            format!("先协调「{}」", title(s)),
            format!(
                "{}。建议调整可用时间，或把能拆开的工作分段安排。固定约定已保留。",
                s.issue.as_deref().unwrap()
            ),
        )
    } else if let Some(s) = out.iter().find(|s| s.start.is_some()) {
        let t = book.plan.items.iter().find(|t| t.id == s.id).unwrap();
        let tip = if t.at.is_some() {
            "这是固定约定。我把可以移动的工作排在其他时段。"
        } else if t.due.is_some() {
            "这件事有截止时间，已在期限前预留至少 10 分钟用于检查。"
        } else if t.urgent {
            "优先把这件重要的事做完，再处理可以推迟的工作。"
        } else {
            "先做最早能开始的一步。完成后勾选它，剩余时间会重新安排。"
        };
        (format!("先做「{}」", title(s)), tip.to_owned())
    } else if out.is_empty() && book.plan.upcoming.iter().any(|t| t.deadline_only) {
        let first = book.plan.upcoming.iter().find(|t| t.deadline_only).unwrap();
        let notice = if first.date < book.date {
            "已过截止日"
        } else if first.date == book.date {
            "今天截止"
        } else {
            "最近截止"
        };
        (
            format!(
                "{} · {}",
                notice,
                first.title.chars().take(38).collect::<String>()
            ),
            "截止事项不占用时间。完成后可直接勾选，需要留出时间时再选择排期。".into(),
        )
    } else if book.plan.items.is_empty() {
        (
            "今天还没有明确的安排".into(),
            "可以告诉我一件最想完成的事，也可以留出一点空白。".into(),
        )
    } else if out.is_empty() {
        (
            "今天的安排已完成".into(),
            "辛苦了。可以看看今天的成果，明天只跟进还有变化的事项。".into(),
        )
    } else {
        (
            "今天给自己留点时间".into(),
            "已延后的工作明天再考虑。".into(),
        )
    };
    let reason=format!("已保留 {} 项固定安排，按前置关系、截止时间和重要性安排其余事项。依据是本地计划与已开启的动态来源，未同步外部日历。",fixed.len());
    (out, message, advice, reason)
}
