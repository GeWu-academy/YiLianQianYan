use super::*;

fn has(s: &str, words: &[&str]) -> bool {
    words.iter().any(|word| s.contains(word))
}
fn resolved(text: &str) -> bool {
    !has(
        text,
        &[
            "还没",
            "没解决",
            "未解决",
            "没完成",
            "没有解决",
            "依然",
            "还是",
            "仍然",
            "了吗",
            "？",
            "?",
        ],
    ) && has(
        text,
        &[
            "已解决",
            "已经解决",
            "解决了",
            "已完成",
            "已经完成",
            "已经修好",
            "修好了",
            "手感好了",
            "不用再",
            "不用管",
            "停止跟进",
            "不再跟进",
            "不要跟进",
            "取消提醒",
            "不需要提醒",
            "取消任务",
            "取消关注",
            "别再提醒",
            "不用跟进",
        ],
    )
}
fn category(text: &str) -> Option<&'static str> {
    if resolved(text)
        || has(
            text,
            &[
                "举例",
                "示例",
                "假设",
                "翻译",
                "引用",
                "模拟对话",
                "以下内容",
                "不要",
                "不需要",
                "不用",
                "别再",
                "无需",
                "不必",
                "不想",
                "取消",
                "仅这次",
                "暂时不",
                "先不",
                "不再",
                "忽略",
                "不要保存",
            ],
        )
    {
        return None;
    }
    if has(
        text,
        &[
            "持续关注",
            "帮我关注",
            "帮我留意",
            "帮我盯",
            "等它支持",
            "跟踪一下",
            "跟踪这个",
            "继续调研",
            "持续研究",
            "有更新就",
            "有结果了",
            "发布后提醒",
        ],
    ) {
        return Some("research");
    }
    if has(
        text,
        &[
            "提醒我",
            "别忘了",
            "待办",
            "我答应",
            "我承诺",
            "还没完成",
            "还没有解决",
            "还没解决",
            "仍未解决",
            "没有解决",
            "还没修好",
            "还没做",
            "之后再做",
            "回头处理",
            "后续跟进",
            "以后再看",
            "下次继续",
            "有空再",
            "仍然卡顿",
            "无法使用",
            "无法完成",
            "卡顿",
            "闪烁",
            "拖影",
            "依然不行",
            "还是不行",
            "还是有问题",
            "报错",
        ],
    ) || (has(
        text,
        &[
            "明天",
            "后天",
            "周五",
            "下周",
            "月底",
            "今天",
            "本周",
            "今晚",
            "下班前",
        ],
    ) && has(
        text,
        &[
            "我要",
            "我得",
            "我需要",
            "要交",
            "得交",
            "交付",
            "提交",
            "开会",
            "答辩",
            "截止",
            "记得",
            "比赛",
        ],
    )) {
        return Some("conversation");
    }
    None
}
fn topic(text: &str) -> String {
    if has(text, &["拖动", "拖拽", "移动图标", "图标移动"])
        && has(
            text,
            &[
                "卡顿",
                "停顿",
                "拖影",
                "不流畅",
                "延迟",
                "卡住",
                "掉帧",
                "手感好了",
            ],
        )
    {
        return "desktop-drag-jank".into();
    }
    let text = text
        .trim()
        .trim_start_matches("请")
        .trim_start_matches("帮我");
    text.chars()
        .filter(|c| !c.is_whitespace() && !"。！!，,、.".contains(*c))
        .collect::<String>()
        .to_lowercase()
}

struct Cue {
    space: Option<String>,
    chat: String,
    text: String,
    ids: Vec<String>,
    context: super::super::continuity::Context,
    kind: &'static str,
    at: i64,
}

pub(super) fn scan(
    conn: &Connection,
    now: i64,
    conversation: bool,
    research: bool,
    out: &mut Vec<Finding>,
) -> rusqlite::Result<()> {
    let mut stmt=conn.prepare(&format!("{LOCAL}
        SELECT c.workspace,c.id,m.id,a.content,a.recorded_at FROM memory_activity a
        JOIN messages m ON m.id=a.message_id AND m.conversation_id=a.conversation_id
        JOIN local_chats c ON c.id=m.conversation_id
        WHERE a.kind='chat_message' AND m.id NOT LIKE 'proactive-%' AND m.role='user' AND a.recorded_at BETWEEN ?1 AND ?2
          AND length(a.content) BETWEEN 4 AND 200 AND length(m.content)<=200
          AND NOT EXISTS(SELECT 1 FROM message_attachments ma WHERE ma.message_id=m.id)
        ORDER BY a.recorded_at DESC,a.rowid DESC LIMIT 250"))?;
    let rows = stmt.query_map([now - 30 * DAY, now], |r| {
        Ok((
            r.get::<_, Option<String>>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, i64>(4)?,
        ))
    })?;
    let plan = super::super::continuity::book(conn)?;
    let mut cues = BTreeMap::<String, Cue>::new();
    let mut ended = BTreeSet::new();
    let mut latest_closed = BTreeSet::new();
    let mut covered = BTreeSet::new();
    for row in rows {
        let (space, chat, id, text, at) = row?;
        let text = text.trim();
        if resolved(text) {
            // A short standalone "已解决" refers only to the preceding subject in this conversation.
            latest_closed.insert(chat);
            if topic(text) == "desktop-drag-jank" {
                ended.insert((space, topic(text)));
            }
            continue;
        }
        let closed = latest_closed.remove(&chat);
        if covered.contains(&id) {
            continue;
        }
        if !safe(text) {
            continue;
        }
        let Some(kind) = category(text) else {
            continue;
        };
        let Some(context) =
            super::super::continuity::read(conn, &plan, space.as_deref(), &chat, &id, false)?
        else {
            continue;
        };
        if context.request.is_some() {
            covered.insert(context.origin.subject.clone());
        }
        if context.closed || context.scheduled || context.plan.is_some() {
            continue;
        }
        let mut tag = topic(&context.title);
        if context.request.is_some() {
            tag = format!("{chat}:{}:{tag}", context.origin.subject);
        }
        if closed {
            ended.insert((space, tag));
            continue;
        }
        if ended.contains(&(space.clone(), tag.clone()))
            || (kind == "conversation" && !conversation)
            || (kind == "research" && !research)
        {
            continue;
        }
        let key = identity(kind, &space, &tag);
        let cue = cues.entry(key).or_insert_with(|| Cue {
            space,
            chat,
            text: context.title.clone(),
            context,
            ids: vec![],
            kind,
            at,
        });
        cue.ids.push(id);
    }
    let mut candidates: Vec<_> = cues.into_iter().collect();
    candidates.sort_by_key(|(_, cue)| std::cmp::Reverse(cue.at));
    for (key, cue) in candidates {
        let name = short(&cue.text);
        let count = cue.ids.len();
        let repeated = count > 1;
        let (title, action, next, priority) = if cue.kind == "research" {
            (
                format!("持续跟进 · {name}"),
                "已提取关注目标。核对时先找原始发布说明，再区分预览、正式发布和实际可用三种情况。",
                "确认可访问的来源与结束条件，有新证据再更新。",
                68,
            )
        } else if topic(&cue.text) == "desktop-drag-jank" {
            ("复查拖动图标时的停顿".into(),"只看最终落点，无法判断移动中途是否流畅。建议用相同轨迹分别测同格移动、跨格和翻页时的画面间隔。","核对前后测试记录，再请你确认拖动手感。",if repeated{82}else{56})
        } else if has(
            &cue.text,
            &[
                "卡顿",
                "闪烁",
                "拖影",
                "无法",
                "不行",
                "报错",
                "没解决",
                "没有解决",
                "还是有问题",
            ],
        ) {
            (format!("回访 · {name}"),"已把现象列为待核实事项。先对比最后一次失败的触发条件、预期结果和实际结果，再检查后续是否已有成功记录。","补充复现结果或确认已经解决。",if repeated{77}else{57})
        } else {
            (
                format!("待核对 · {name}"),
                "原对话中提到了这件事，当前进度尚未确认。",
                "回到原话核对最近的进展。",
                if now.saturating_sub(cue.at) <= 2 * DAY {
                    76
                } else {
                    52
                },
            )
        };
        let time_note = chrono::DateTime::from_timestamp_millis(cue.context.at)
            .map(|t| {
                let date = t.with_timezone(&chrono::Local).date_naive();
                let relative = if cue.context.original.contains("后天") {
                    Some(("后天", 2))
                } else if cue.context.original.contains("明天") {
                    Some(("明天", 1))
                } else if cue.context.original.contains("今天") {
                    Some(("今天", 0))
                } else {
                    None
                };
                relative
                    .map(|(word, days)| {
                        format!(
                            " 按消息日期 {} 推算，「{word}」指 {}。",
                            date,
                            date + chrono::Duration::days(days)
                        )
                    })
                    .unwrap_or_default()
            })
            .unwrap_or_default();
        out.push(Finding {
            key,
            fingerprint: digest(&format!(
                "{}:{}:{}",
                cue.text,
                cue.ids.join("|"),
                cue.context.narrative()
            )),
            kind: cue.kind.into(),
            workspace_id: cue.space,
            title,
            evidence: format!("{}{time_note}", cue.context.narrative()),
            action: action.into(),
            next: next.into(),
            route: route("chat", &cue.chat)
                .map(|path| format!("{path}?message={}", cue.context.origin.cue)),
            priority,
        });
    }
    Ok(())
}
