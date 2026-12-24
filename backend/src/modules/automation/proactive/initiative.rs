//! A single, non-interrupting opening on the blank chat page. No tool or model call.
use super::{dialogue::excerpt, AppServer, Goal, State};
use chrono::{Datelike, Local};

#[derive(serde::Serialize, Default)]
pub(super) struct Invitation {
    pub(super) conversation_id: Option<String>,
    pub(super) goal_id: Option<String>,
    pub(super) subject: String,
    pub(super) thought: String,
    pub(super) question: String,
}

fn question(goal: &Goal) -> &'static str {
    let f = &goal.finding;
    let has = |words: &[&str]| words.iter().any(|word| f.title.contains(word));
    match f.kind.as_str() {
        "conversation" if has(&["考试", "面试", "答辩"]) && f.evidence.contains("时间不确定") => {
            "现在具体时间确定了吗？"
        }
        "interest" => "这个话题里，最近有什么让你好奇的地方？",
        "habit" => "哪一步最费你的时间？我们可以先把那一步简化。",
        "research" if has(&["发布", "版本", "更新", "支持"]) => {
            "你更关心它什么时候发布，还是现在能不能用在你的项目里？"
        }
        "research" => "你最想先弄清哪个问题？我可以帮你把已有线索和还要查的部分分开。",
        "project" if has(&["审批"]) => "要不要先回原任务，看看这一步会改动什么？",
        "project" if has(&["待补充"]) => "要回原任务，把缺的那条信息补上吗？",
        "review" => "后来有哪一步已经成功了？我们可以从那里接着查。",
        "files" => "你平时按项目找资料，还是更习惯按日期找？",
        "software" => "现在还需要这个窗口吗？",
        _ if has(&["拖动", "拖拽", "卡顿", "闪烁"]) => {
            "现在还有停顿吗？是在拖动中途，还是松手那一下？"
        }
        _ if has(&["报错", "失败", "无法", "不行", "没解决"]) => {
            "上次卡住的地方，后来有变化吗？"
        }
        _ if has(&["答辩", "演讲", "汇报"]) => {
            "要不要试着讲一遍开场？我来当听众，帮你找出最难讲清楚的地方。"
        }
        _ if has(&["交付", "提交", "报告", "材料", "论文"]) => {
            "现在最拿不准的是内容，还是交付要求？"
        }
        _ if has(&["学习", "复习", "备考"]) => {
            "要不要换你讲给我听？我可以从听不懂的地方追问。"
        }
        _ => "这件事后来怎么样了？有变化的话，我们就从新的进度接着聊。",
    }
}

pub(super) fn opening(goal: &Goal, tone: &str) -> Invitation {
    let f = &goal.finding;
    let subject = match f.kind.as_str() {
        "manual" => f.title.as_str(),
        _ => f
            .title
            .split_once(" · ")
            .map_or(&*f.title, |(_, label)| label),
    };
    let fallback = match f.kind.as_str() {
        "interest" => "上次你提到过这个兴趣，我想听听你最近的新发现。",
        "manual" | "conversation"
            if ["答辩", "演讲", "汇报"].iter().any(|s| subject.contains(s)) =>
        {
            "我想了个开场顺序，先讲你解决了什么，再摆一条最有说服力的证据，最后说它对听众有什么用。"
        }
        "manual" | "conversation"
            if ["学习", "复习", "备考"].iter().any(|s| subject.contains(s)) =>
        {
            "可以试试把书合上，挑一个概念，用自己的话讲给我听，再一起找漏掉的那一步。"
        }
        "manual" => "你之前交给我的这件事，我还记着。",
        "conversation" => "上次我们聊到这里，我想问问后来的进展。",
        _ => &f.action,
    };
    let thought = goal
        .review
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(fallback);
    Invitation {
        conversation_id: None,
        goal_id: Some(goal.id.clone()),
        subject: excerpt(subject, 76),
        thought: if tone == "brief" && goal.review.is_none() {
            String::new()
        } else {
            excerpt(thought, 180)
        },
        question: question(goal).into(),
    }
}

pub(super) fn available(s: &State) -> bool {
    s.settings.active() && s.settings.dialogue && s.activity != "quiet"
}

// Replies can also arrive through the history sidebar or the desktop companion.
// Only look at turn metadata, never the user's reply text.
pub(super) fn acknowledge_replies(server: &AppServer, s: &mut State) -> Result<(), String> {
    let conn = server.db.conn();
    for goal in s.goals.iter_mut().filter(|g| g.open() && !g.joined) {
        let Some(thread) = &goal.conversation_id else {
            continue;
        };
        if s.spoken.get(&goal.id) != Some(&goal.finding.fingerprint) {
            continue;
        }
        let Some(post) = s
            .events
            .iter()
            .find(|e| e.goal_id == goal.id && e.kind == "dialogue")
        else {
            continue;
        };
        goal.joined = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM messages WHERE conversation_id=?1 AND role='user' AND created_at>=?2)",
            rusqlite::params![thread, post.at], |r| r.get(0)
        ).map_err(super::err)?;
    }
    Ok(())
}

pub(super) fn choose(s: &State, at: i64) -> Option<Invitation> {
    if !available(s) || at < s.home_after {
        return None;
    }
    let companion = s.settings.tone == "companion";
    let (name, done) = s.daily.companion_context();
    let prefix = if companion && !name.is_empty() {
        format!("{}，", excerpt(name, 24))
    } else {
        String::new()
    };
    let best = s
        .goals
        .iter()
        .filter(|g| {
            g.open()
                && !g.joined
                && !g.muted
                && g.later_until <= at
                && s.eligible(g)
                && (matches!(
                    g.finding.kind.as_str(),
                    "manual" | "research" | "conversation"
                ) || g.finding.priority >= 70
                    || companion && g.finding.kind == "interest")
        })
        .max_by_key(|g| {
            (
                g.status == "waiting",
                g.later_until > 0,
                g.finding.priority,
                g.updated_at,
            )
        });
    if let Some(goal) = best {
        let mut note = opening(goal, &s.settings.tone);
        if companion {
            note.question = prefix + &note.question;
        }
        return Some(note);
    }
    if !companion || s.last_personal_chat == s.day {
        return None;
    }
    let prompts = [
        "今天有没有一件小事，让你觉得挺开心？",
        "最近有没有什么新鲜事，你还没找到人分享？",
        "如果暂时不用考虑进度，你最想花点时间做什么？",
        "今天想随便聊聊，还是想让我陪你理一理心里的事？",
        "这几天，有哪个瞬间让你特别想记下来？",
        "最近有什么事让你越想越好奇？",
        "今天有什么事，你只想找个人说说，不急着要建议？",
    ];
    Some(Invitation {
        conversation_id: None,
        goal_id: None,
        subject: if done > 0 {
            format!("{prefix}今天你已经完成了 {done} 件事")
        } else {
            format!("{prefix}想和你聊一会儿")
        },
        thought: String::new(),
        question: if done > 0 {
            "哪一件让你最有成就感？".into()
        } else {
            prompts[Local::now().weekday().num_days_from_monday() as usize].into()
        },
    })
}
