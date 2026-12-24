//! Local daily plan. The goal and the step on today's plan have separate lifetimes.
use super::*;
use chrono::{Local, NaiveDate, Timelike};
pub(crate) mod desktop;
mod linked;
mod schedule;
mod study;
pub(super) use study::investigate;
#[cfg(test)]
mod tests;

#[derive(Clone, Serialize, Deserialize)]
struct Preferences {
    name: String,
    greeting: bool,
    voice: bool,
    motion: bool,
    start: u16,
    lunch: u16,
    resume: u16,
    end: u16,
    evening: u16,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            name: String::new(),
            greeting: true,
            voice: false,
            motion: true,
            start: 540,
            lunch: 720,
            resume: 810,
            end: 1080,
            evening: 1200,
        }
    }
}
#[derive(Clone, Serialize, Deserialize, Default)]
struct Item {
    id: String,
    title: String,
    minutes: u16,
    at: Option<u16>,
    due: Option<u16>,
    after: Option<String>,
    split: bool,
    urgent: bool,
    goal: Option<String>,
    date: String,
    #[serde(default)]
    completed: Option<String>,
    #[serde(default)]
    deferred: bool,
    #[serde(default)]
    actual: Option<u16>,
    #[serde(default)]
    started: Option<i64>,
    #[serde(default)]
    source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    chat: Option<linked::Origin>,
    // Keep the conversation scope even when no persisted source message exists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    todo_conversation: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    reminders: Vec<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    deadline: Option<String>,
    #[serde(default)]
    deadline_only: bool,
    #[serde(default)]
    before: bool,
}
#[derive(Default, Clone, Serialize, Deserialize)]
struct Plan {
    items: Vec<Item>,
    #[serde(default)]
    upcoming: Vec<Item>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    preserved: Vec<schedule::Slot>,
    light: bool,
    morning: Option<u16>,
}
#[derive(Clone, Serialize, Deserialize, Default)]
pub(super) struct Book {
    #[serde(default)]
    prefs: Preferences,
    done_goals: HashMap<String, String>,
    samples: HashMap<String, Vec<u16>>,
    date: String,
    plan: Plan,
    undo: Option<Plan>,
    #[serde(default)]
    undo_anchor: Option<u16>,
    anchor: u16,
    greeted: String,
    #[serde(default)]
    daily: Vec<Summary>,
    #[serde(default)]
    studies: Vec<study::Study>,
    #[serde(default)]
    revision: u64,
    #[serde(default)]
    completed_links: Vec<linked::Receipt>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Summary {
    date: String,
    done: usize,
    pending: usize,
    minutes: u32,
}
#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Edit {
    action: String,
    preview: bool,
    keep_schedule: bool,
    id: String,
    title: String,
    minutes: u16,
    at: Option<u16>,
    due: Option<u16>,
    after: Option<String>,
    split: bool,
    urgent: bool,
    preferences: Option<Preferences>,
    revision: Option<u64>,
    entries: Vec<linked::Entry>,
    ids: Vec<String>,
    planned: Option<String>,
    deadline: Option<String>,
    reminders: Option<Vec<u16>>,
}
#[derive(Serialize)]
pub(crate) struct View {
    samples: HashMap<String, Vec<u16>>,
    date: String,
    enabled: bool,
    paused: bool,
    activity: String,
    preferences: Preferences,
    plan: Plan,
    agenda: Vec<schedule::Slot>,
    greeting: Option<String>,
    message: String,
    advice: String,
    reason: String,
    undo: bool,
    revision: u64,
    history: Vec<Summary>,
    studies: Vec<study::Study>,
    completed_links: Vec<linked::Receipt>,
}
fn validate_text(raw: &str, limit: usize) -> Result<(), String> {
    if raw.chars().count() > limit
        || raw.chars().any(char::is_control)
        || crate::safety::contains_sensitive_content(raw)
    {
        return Err("请缩短文字并去掉敏感内容。".into());
    }
    Ok(())
}
impl Book {
    pub(super) fn companion_context(&self) -> (&str, usize) {
        let done = if self.date == Local::now().date_naive().to_string() {
            self.summary().done
        } else {
            0
        };
        (self.prefs.name.trim(), done)
    }

    fn summary(&self) -> Summary {
        let done = self
            .plan
            .items
            .iter()
            .filter(|i| i.completed.as_ref() == Some(&self.date))
            .count();
        Summary {
            date: self.date.clone(),
            done,
            pending: self.plan.items.len() - done,
            minutes: self
                .plan
                .items
                .iter()
                .filter(|i| i.completed.is_some())
                .filter_map(|i| i.actual)
                .map(u32::from)
                .sum(),
        }
    }
    fn rollover(&mut self, date: NaiveDate, minute: u16) -> bool {
        let next = date.to_string();
        if self.date == next {
            return false;
        }
        if !self.date.is_empty() {
            self.daily.insert(0, self.summary());
            self.daily.truncate(31);
        }
        self.rollover_links(&next);
        self.plan
            .items
            .retain(|i| i.completed.is_none() && i.at.is_none());
        let pending: Vec<_> = self.plan.items.iter().map(|t| t.id.clone()).collect();
        for item in &mut self.plan.items {
            if item.after.as_ref().is_some_and(|k| !pending.contains(k)) {
                item.after = None
            }
            if item.due.take().is_some() {
                item.urgent = true;
                item.source = "上次期限已过，请重新确认时间".into();
            }
            item.started = None;
            item.deferred = false;
        }
        self.plan.light = false;
        self.plan.morning = None;
        self.plan.preserved.clear();
        self.undo = None;
        self.date = next;
        self.anchor = minute;
        true
    }
    fn import(&mut self, goals: &[Goal], settings: &Settings) -> bool {
        let before = self.plan.items.len();
        let active = |g: &Goal| g.open() && !g.muted && settings.accepts(&g.finding.kind);
        self.plan.items.retain(|i| {
            i.completed.is_some()
                || i.goal
                    .as_ref()
                    .is_none_or(|id| goals.iter().any(|g| &g.id == id && active(g)))
        });
        let mut changed = before != self.plan.items.len();
        if changed {
            let left: Vec<_> = self.plan.items.iter().map(|i| i.id.clone()).collect();
            for item in &mut self.plan.items {
                if item.after.as_ref().is_some_and(|k| !left.contains(k)) {
                    item.after = None;
                    item.deferred = true;
                    item.source = "前置目标已变化，请核对后恢复".into();
                }
            }
        }
        let mut list: Vec<_> = goals
            .iter()
            .filter(|g| active(g) && g.finding.priority >= 65)
            .collect();
        list.sort_by_key(|g| {
            std::cmp::Reverse((g.status == "waiting", g.finding.priority, g.updated_at))
        });
        for g in list.into_iter().take(5) {
            if self
                .plan
                .items
                .iter()
                .any(|i| i.goal.as_ref() == Some(&g.id))
            {
                continue;
            }
            let f = &g.finding;
            if self.known(&g.id, &f.fingerprint) {
                continue;
            }
            self.plan.items.push(Item {
                id: id(),
                goal: Some(g.id.clone()),
                title: f.title.clone(),
                minutes: if g.status == "waiting" { 10 } else { 25 },
                urgent: g.status == "waiting" || f.priority >= 80,
                date: self.date.clone(),
                source: "来自动态 · 预计用时可调整".into(),
                ..Default::default()
            });
            changed = true;
        }
        if changed {
            self.undo = None;
        }
        changed
    }
    fn known(&self, id: &str, fp: &str) -> bool {
        self.done_goals.get(id).is_some_and(|v| v == fp)
    }
    fn apply(&mut self, c: Edit, minute: u16, at: i64, goals: &[Goal]) -> Result<(), String> {
        if c.revision != Some(self.revision) {
            return Err("计划已有变化，请刷新后再修改。".into());
        }
        if c.reminders.as_ref().is_some_and(|times| !times.is_empty())
            && (!matches!(c.action.as_str(), "deadline" | "reschedule")
                || c.planned.as_ref().is_some_and(|value| !value.is_empty()))
        {
            return Err("只有仅记截止日的事项支持指定提醒时间。".into());
        }
        let previous = self.plan.clone();
        let previous_anchor = self.anchor;
        let keep = c.keep_schedule && matches!(c.action.as_str(), "save" | "remove" | "reschedule");
        let mut preserved = Vec::new();
        if keep {
            let unchanged = previous
                .items
                .iter()
                .find(|task| task.id == c.id)
                .is_some_and(|task| {
                    c.action == "save"
                        && task.minutes == c.minutes
                        && task.at == c.at
                        && task.due == c.due
                        && task.after == c.after
                        && task.split == c.split
                        && task.urgent == c.urgent
                });
            preserved = schedule::build(self)
                .0
                .into_iter()
                .filter(|slot| {
                    (slot.id != c.id || unchanged)
                        && previous
                            .items
                            .iter()
                            .any(|task| task.id == slot.id && task.at.is_none() && !task.deferred)
                })
                .collect();
            if let Some(start) = c.at.filter(|_| c.action == "save") {
                if preserved.iter().any(|slot| {
                    slot.start
                        .zip(slot.end)
                        .is_some_and(|(a, b)| a < start.saturating_add(c.minutes) && b > start)
                }) {
                    return Err("这个时段已有安排，请换个时间或允许自动调整其他事项。".into());
                }
            }
        }
        let pos = || {
            previous
                .items
                .iter()
                .position(|i| i.id == c.id)
                .ok_or("没有找到这件事")
        };
        let mut undoable = true;
        match c.action.as_str() {
            "from_chat" => self.add_chat_items(c.entries)?,
            "reschedule" | "deadline" => self.reschedule(&c)?,
            "deadlines_only" => self.keep_deadlines(&c.ids)?,
            "finish" if self.plan.upcoming.iter().any(|t| t.id == c.id) => {
                let index = self.future_pos(&c.id)?;
                let mut item = self.plan.upcoming.remove(index);
                item.completed = Some(self.date.clone());
                self.plan.items.push(item);
                undoable = false;
            }
            "remove_upcoming" => {
                let index = self.future_pos(&c.id)?;
                self.plan.upcoming.remove(index);
            }
            "settings" => {
                let p = c.preferences.ok_or("请填写偏好")?;
                validate_text(&p.name, 30)?;
                if !(p.start < p.lunch
                    && p.lunch <= p.resume
                    && p.resume < p.end
                    && p.end <= 1440
                    && p.evening < 1440
                    && p.evening >= 720)
                {
                    return Err("请按工作开始、午休、下午开始和结束的顺序填写时间。".into());
                }
                self.prefs = p;
                undoable = false;
            }
            "light" => self.plan.light = !self.plan.light,
            "morning" => {
                self.plan.morning = match c.minutes {
                    0 => None,
                    1..=720 => Some(c.minutes),
                    _ => return Err("上午可用时间超出范围".into()),
                }
            }
            "undo" => {
                self.plan = self.undo.take().ok_or("没有可撤销的调整")?;
                self.anchor = self.undo_anchor.take().unwrap_or(minute);
                undoable = false;
            }
            "replan" => {
                undoable = false;
            }
            "save" => {
                let title = c.title.trim().to_string();
                validate_text(&title, 500)?;
                if title.is_empty() || !(1..=720).contains(&c.minutes) {
                    return Err("请填标题和 1 至 720 分钟的时长。".into());
                }
                if c.due.is_some_and(|d| d > 1440)
                    || c.at.is_some_and(|start| start > 1440 - c.minutes)
                {
                    return Err("请确认截止时间或固定安排的结束时间。".into());
                }
                let mut parent = c.after.clone();
                for _ in 0..=self.plan.items.len() {
                    let Some(k) = parent else { break };
                    if k == c.id {
                        return Err("不能让任务互相等待。".into());
                    }
                    parent = self
                        .plan
                        .items
                        .iter()
                        .find(|i| i.id == k)
                        .ok_or("前置事项已不存在")?
                        .after
                        .clone();
                }
                let mut item = if c.id.is_empty() {
                    Item {
                        id: id(),
                        date: self.date.clone(),
                        ..Default::default()
                    }
                } else {
                    previous.items[pos()?].clone()
                };
                if item.completed.is_some() {
                    return Err("已完成的事项无需重新排期。".into());
                }
                item.title = title;
                item.minutes = c.minutes;
                item.at = c.at;
                item.due = c.due;
                if item.deadline.is_some() && c.deadline.is_some() {
                    item.deadline = Some(linked::valid_date(c.deadline.as_deref().unwrap())?);
                }
                item.after = c.after;
                item.split = c.split;
                item.urgent = c.urgent;
                item.source = if c.at.is_some() {
                    "固定约定".into()
                } else {
                    "手动设置".into()
                };
                if c.id.is_empty() {
                    self.plan.items.push(item)
                } else {
                    self.plan.items[pos()?] = item
                }
            }
            "remove" => {
                let i = pos()?;
                if previous.items[i].goal.is_some()
                    || previous.items[i].completed.is_some()
                    || previous
                        .items
                        .iter()
                        .any(|v| v.after.as_ref() == Some(&c.id))
                {
                    return Err("请先处理前置关系。动态事项可移到明天。".into());
                }
                self.plan.items.remove(i);
            }
            "defer" | "finish" | "start" => {
                let item = &mut self.plan.items[pos()?];
                if item.completed.is_some() {
                    return Err("已记录完成结果。".into());
                }
                if c.action == "defer" {
                    item.deferred = !item.deferred;
                    item.started = None;
                } else if c.action == "start" {
                    item.started = Some(at);
                    item.deferred = false;
                    undoable = false;
                } else {
                    item.completed = Some(self.date.clone());
                    item.actual = item
                        .started
                        .map(|start| ((at - start).max(0) / 60_000).clamp(1, 1440) as u16);
                    if let Some(g) = goals.iter().find(|g| Some(&g.id) == item.goal.as_ref()) {
                        self.done_goals
                            .insert(g.id.clone(), g.finding.fingerprint.clone());
                    }
                    if let Some(duration) = item.actual {
                        let key = category(&item.title);
                        let samples = self.samples.entry(key.into()).or_default();
                        samples.insert(0, duration);
                        samples.truncate(12);
                    }
                    undoable = false;
                }
            }
            "forget" => {
                self.samples.clear();
                undoable = false;
            }
            _ => return Err("不支持的计划操作".into()),
        }
        // Recording a deadline must not replan existing time slots.
        let replan = match c.action.as_str() {
            "deadlines_only" | "deadline" | "remove_upcoming" | "undo" => false,
            "reschedule" | "from_chat" => self.plan.items.len() != previous.items.len(),
            "finish" => self.plan.items.len() == previous.items.len(),
            _ => true,
        };
        if replan {
            self.anchor = minute;
            self.plan.preserved = preserved;
        }
        self.undo_anchor = undoable.then_some(previous_anchor);
        self.undo = undoable.then_some(previous);
        Ok(())
    }
}
fn category(title: &str) -> &'static str {
    if title.contains("报告") || title.contains("文档") || title.contains("论文") {
        "写作"
    } else if title.contains("测试") || title.contains("开发") || title.contains("代码") {
        "开发"
    } else if title.contains("会议") || title.contains("沟通") {
        "沟通"
    } else {
        "其他"
    }
}

pub(crate) use linked::{chat_candidates, correct_chat_todo, upsert_chat_todo};

pub(crate) async fn run(server: &AppServer, input: Option<Edit>) -> Result<View, String> {
    let _guard = server.proactive.lock.lock().await;
    let mut state = State::read(server)?;
    let now = Local::now();
    let minute = (now.hour() * 60 + now.minute()) as u16;
    let at = now.timestamp_millis();
    let enabled = state.settings.active();
    let preview = input.as_ref().is_some_and(|c| c.preview);
    if preview
        && input.as_ref().is_some_and(|c| {
            !matches!(
                c.action.as_str(),
                "save" | "deadline" | "reschedule" | "remove" | "remove_upcoming"
            )
        })
    {
        return Err("该操作不支持排期预览。".into());
    }
    let claim = input.as_ref().is_some_and(|c| c.action == "greet");
    let mut changed = state.daily.rollover(now.date_naive(), minute);
    if preview && changed {
        return Err("日期已变化，请刷新计划后再调整。".into());
    }
    if enabled && (changed || claim) && state.last_checked_at.is_none_or(|t| at - t > 120000) {
        worker::scan(server, &mut state, at)?;
        changed = true;
    }
    if enabled && state.daily.import(&state.goals, &state.settings) {
        state.daily.anchor = minute;
        changed = true;
    }
    if let Some(edit) = input.as_ref().filter(|e| e.action == "from_chat") {
        linked::check_source(server, &edit.entries)?;
    }
    let book = &mut state.daily;
    let mut greeting = None;
    if claim {
        if enabled
            && state.settings.dialogue
            && book.prefs.greeting
            && state.activity != "quiet"
            && (360..1320).contains(&minute)
            && worker::desktop_activity(3) == "busy"
            && book.greeted != book.date
        {
            book.greeted = book.date.clone();
            book.anchor = minute;
            greeting = Some(
                if minute < 660 {
                    "早上好"
                } else if minute < 840 {
                    "中午好"
                } else if minute < 1080 {
                    "下午好"
                } else {
                    "晚上好"
                }
                .to_string(),
            );
            changed = true;
        }
    } else if let Some(edit) = input {
        book.apply(edit, minute, at, &state.goals)?;
        changed = true;
    }
    if changed && !preview {
        book.revision += 1;
        state.save(server)?;
    }
    let book = &state.daily;
    let (agenda, message, advice, reason) = schedule::build(book);
    let mut history = book.daily.clone();
    history.insert(0, book.summary());
    Ok(View {
        date: book.date.clone(),
        enabled,
        paused: state.settings.paused,
        activity: state.activity,
        preferences: book.prefs.clone(),
        plan: book.plan.clone(),
        agenda,
        greeting,
        message,
        advice,
        reason,
        undo: book.undo.is_some(),
        revision: book.revision,
        history,
        studies: book.studies.clone(),
        completed_links: book.completed_links.clone(),
        samples: book.samples.clone(),
    })
}
