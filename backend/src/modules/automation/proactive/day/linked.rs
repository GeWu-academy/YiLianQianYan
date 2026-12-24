//! Explicit chat-to-plan imports share the same revision, undo and rollover as manual edits.
use super::*;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
pub(super) struct Origin {
    conversation_id: String,
    message_id: String,
    row: u32,
}

#[derive(Deserialize)]
pub(super) struct Entry {
    chat: Origin,
    title: String,
    #[serde(default)]
    planned: String,
    deadline: String,
    #[serde(default)]
    minutes: u16,
    #[serde(default)]
    before: bool,
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Receipt {
    chat: Origin,
    completed: String,
}

pub(super) fn valid_date(value: &str) -> Result<String, String> {
    value
        .parse::<NaiveDate>()
        .ok()
        .filter(|date| date.to_string() == value && value.len() == 10)
        .map(|date| date.to_string())
        .ok_or_else(|| "请核对安排日和截止日期。".into())
}

pub(super) fn check_source(server: &AppServer, entries: &[Entry]) -> Result<(), String> {
    let origin = &entries.first().ok_or("请至少选择一项。")?.chat;
    if entries.len() > 50
        || entries.iter().any(|e| {
            e.chat.conversation_id != origin.conversation_id
                || e.chat.message_id != origin.message_id
        })
    {
        return Err("请从同一条回答选择最多 50 项。".into());
    }
    let exists:bool = server.db.conn().query_row(
        "SELECT EXISTS(SELECT 1 FROM messages WHERE conversation_id=?1 AND id=?2 AND role='assistant' AND length(trim(content))>0)",
        rusqlite::params![origin.conversation_id, origin.message_id], |row| row.get(0)
    ).map_err(err)?;
    if !exists {
        return Err("原回答已不可用，请重新打开对话。".into());
    }
    Ok(())
}

fn validate_schedule(
    title: &str,
    minutes: u16,
    planned: &str,
    deadline: &str,
    today: &str,
) -> Result<(), String> {
    validate_text(title, 500)?;
    valid_date(deadline)?;
    if !title.is_empty() && planned.is_empty() && minutes == 0 {
        return Ok(());
    }
    if title.is_empty() || !(1..=720).contains(&minutes) {
        return Err("请填写事项和 1 至 720 分钟的时长。".into());
    }
    valid_date(planned)?;
    if planned < today || planned > deadline {
        return Err("安排日不能早于今天或晚于截止日。".into());
    }
    Ok(())
}

fn reminder_times(mut times: Vec<u16>) -> Result<Vec<u16>, String> {
    times.sort_unstable();
    times.dedup();
    if times.len() > 8 || times.last().is_some_and(|minute| *minute >= 1440) {
        return Err("截止日当天最多设置 8 个提醒，时间范围为 00:00 至 23:59。".into());
    }
    Ok(times)
}

impl Book {
    /// A manual entry with the same name is corroboration, not proof of who created it.
    pub(in crate::modules::automation::proactive) fn follow_up_status(
        &self,
        chat: &str,
        ids: &[&str],
        title: &str,
    ) -> Option<String> {
        let mut candidates = self
            .plan
            .items
            .iter()
            .chain(&self.plan.upcoming)
            .filter_map(|item| {
                let linked = item.chat.as_ref().is_some_and(|o| {
                    o.conversation_id == chat && ids.contains(&o.message_id.as_str())
                });
                let manual = item.source == "手动添加"
                    && item.chat.is_none()
                    && item.todo_conversation.is_none()
                    && item.goal.is_none();
                let same_chat = item.todo_conversation.as_deref() == Some(chat);
                let exact = item.title == title && (manual || same_chat);
                (linked || exact).then_some((item, linked))
            });
        let (item, linked) = candidates.next()?;
        if candidates.next().is_some() || !super::super::discovery::safe(&item.title) {
            return None;
        }
        let name = super::super::dialogue::excerpt(&item.title, 80);
        let relation = if linked {
            "关联待办"
        } else {
            "同名待办"
        };
        let date = item.deadline.as_deref().unwrap_or(&item.date);
        let when = if item.reminders.is_empty() && item.at.is_none() {
            "，未设具体时刻"
        } else {
            ""
        };
        let done = if item.completed.is_some() {
            "，已标记完成"
        } else {
            ""
        };
        Some(format!(
            "当前计划里有{relation}「{name}」，日期为 {date}{when}{done}。"
        ))
    }
}

/// Only combine open, deadline-only items from the requesting conversation.
/// Booking a new time slot or moving an existing one requires an explicit plan edit.
fn active_in(item: &Item, conversation: &str) -> bool {
    item.deadline_only
        && item.minutes == 0
        && item.completed.is_none()
        && item.started.is_none()
        && item.deadline.as_deref() == Some(&item.date)
        && item
            .chat
            .as_ref()
            .map(|o| o.conversation_id.as_str())
            .or(item.todo_conversation.as_deref())
            == Some(conversation)
}

fn snapshot(item: &Item) -> serde_json::Value {
    serde_json::json!({"id":item.id,"title":item.title,"date":item.date,"reminders":item.reminders})
}

pub(crate) fn chat_candidates(server: &AppServer, conversation: &str) -> Vec<serde_json::Value> {
    let Ok(state) = State::read(server) else {
        return Vec::new();
    };
    state
        .daily
        .plan
        .upcoming
        .iter()
        .filter(|t| active_in(t, conversation))
        .map(snapshot)
        .collect()
}

/// Only replace a task selected from this conversation, and only if it is still
/// the same version the resolver saw. Keep the original chat link and undo.
pub(crate) async fn correct_chat_todo(
    server: &AppServer,
    conversation: &str,
    expected: &serde_json::Value,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let id = expected["id"].as_str().ok_or("未指定待办")?;
    let title = args["title"].as_str().ok_or("缺少标题")?;
    let date = args["date"].as_str().ok_or("缺少日期")?;
    let times = reminder_times(serde_json::from_value(args["reminders"].clone()).map_err(err)?)?;
    let _guard = server.proactive.lock.lock().await;
    let mut state = State::read(server)?;
    let book = &mut state.daily;
    let now = Local::now();
    book.rollover(now.date_naive(), (now.hour() * 60 + now.minute()) as u16);
    let item = &book.plan.upcoming[book.future_pos(id)?];
    if !active_in(item, conversation) || snapshot(item) != *expected {
        return Err("原待办已变化，请重新核对。".into());
    }
    if book.plan.upcoming.iter().any(|other| {
        active_in(other, conversation)
            && other.id != id
            && other.title == title
            && other.date == date
    }) {
        return Err("修改后会与已有待办重复，请先确认。".into());
    }
    let changed = item.title != title || item.date != date || item.reminders != times;
    if changed {
        let edit = Edit {
            action: "reschedule".into(),
            id: id.to_owned(),
            title: title.into(),
            deadline: Some(date.into()),
            reminders: Some(times.clone()),
            ..Default::default()
        };

        let undo = book.plan.clone();
        book.reschedule(&edit)?;
        book.undo = Some(undo);
        book.undo_anchor = Some(book.anchor);
        book.revision += 1;
        state.save(server)?;
    }
    let saved = State::read(server)?.daily;
    let item = &saved.plan.upcoming[saved.future_pos(id)?];
    if !active_in(item, conversation)
        || item.title != title
        || item.date != date
        || item.reminders != times
    {
        return Err("未能核对更新后的待办。".into());
    }
    Ok(
        serde_json::json!({"id":item.id,"title":item.title,"date":item.date,"reminders":item.reminders,
      "created":false,"changed":changed,"corrected":changed,"revision":saved.revision,"chat":item.chat}),
    )
}

pub(crate) async fn upsert_chat_todo(
    server: &AppServer,
    conversation: &str,
    title: &str,
    date: &str,
    reminders: &[u16],
) -> Result<serde_json::Value, String> {
    if conversation.trim().is_empty() {
        return Err("保存待办需要当前对话。".into());
    }
    let title = title.trim();
    let _guard = server.proactive.lock.lock().await;
    let mut state = State::read(server)?;
    let now = Local::now();
    let book = &mut state.daily;
    book.rollover(now.date_naive(), (now.hour() * 60 + now.minute()) as u16);
    validate_schedule(title, 0, "", date, &book.date)?;
    let matches = |task: &Item| {
        task.deadline_only
            && task.completed.is_none()
            && task.title == title
            && task.date == date
            && task.deadline.as_deref() == Some(date)
            && task
                .chat
                .as_ref()
                .map(|origin| origin.conversation_id.as_str())
                .or(task.todo_conversation.as_deref())
                == Some(conversation)
    };
    let existing = book.plan.upcoming.iter().find(|t| matches(t));
    let mut times = existing.map(|t| t.reminders.clone()).unwrap_or_default();
    times.extend_from_slice(reminders);
    let times = reminder_times(times)?;
    let created = existing.is_none();
    let changed = existing.is_none_or(|t| t.reminders != times);
    let task_id = existing.map(|t| t.id.clone()).unwrap_or_else(id);
    if changed {
        book.undo = Some(book.plan.clone());
        book.undo_anchor = Some(book.anchor);
        if created {
            let message: Option<String> = server.db.conn().query_row(
                "SELECT id FROM messages WHERE conversation_id=?1 AND role='user' ORDER BY created_at DESC,rowid DESC LIMIT 1",
                [conversation], |row|row.get(0)
            ).optional().map_err(err)?;
            book.place_linked(Item {
                id: task_id.clone(),
                title: title.into(),
                source: "来自对话".into(),
                deadline_only: true,
                deadline: Some(date.into()),
                reminders: times.clone(),
                todo_conversation: message.is_none().then(|| conversation.to_owned()),
                chat: message.map(|message_id| Origin {
                    conversation_id: conversation.into(),
                    message_id,
                    row: 0,
                }),
                ..Default::default()
            });
        } else {
            let index = book.future_pos(&task_id)?;
            book.plan.upcoming[index].reminders = times.clone();
        }
        book.revision += 1;
        state.save(server)?;
    }
    let saved = State::read(server)?.daily;
    let task = saved
        .plan
        .upcoming
        .iter()
        .find(|t| t.id == task_id && matches(t) && t.minutes == 0 && t.reminders == times)
        .ok_or("未能核对保存后的待办和提醒，请打开今日计划检查。")?;
    Ok(serde_json::json!({
        "id":task.id,"title":task.title,"date":task.date,"reminders":task.reminders,
        "created":created,"changed":changed,"revision":saved.revision,"chat":task.chat,
    }))
}

impl Book {
    fn place_linked(&mut self, mut item: Item) {
        if item.deadline_only {
            // The date is a sorting key, never a booking or a rollover trigger.
            item.date = item.deadline.clone().unwrap();
        }
        if !item.deadline_only && item.date <= self.date {
            item.urgent = item
                .deadline
                .as_ref()
                .is_some_and(|date| date <= &self.date);
            self.plan.items.push(item);
        } else {
            self.plan.upcoming.push(item);
            self.plan
                .upcoming
                .sort_by(|a, b| a.date.cmp(&b.date).then(a.deadline.cmp(&b.deadline)));
        }
    }

    pub(super) fn add_chat_items(&mut self, entries: Vec<Entry>) -> Result<(), String> {
        let mut batch = Vec::<Item>::new();
        for e in entries {
            let title = e.title.trim();
            validate_schedule(title, e.minutes, &e.planned, &e.deadline, &self.date)?;
            if self.completed_links.iter().any(|r| r.chat == e.chat)
                || self
                    .plan
                    .items
                    .iter()
                    .chain(&self.plan.upcoming)
                    .chain(&batch)
                    .any(|item| {
                        item.chat.as_ref() == Some(&e.chat)
                            || (item.title == title
                                && item.deadline.as_ref() == Some(&e.deadline)
                                && item.chat.as_ref().is_some_and(|origin| {
                                    origin.conversation_id == e.chat.conversation_id
                                }))
                    })
            {
                return Err(format!("「{title}」已在计划中，请刷新后核对。"));
            }
            batch.push(Item {
                id: id(),
                title: title.into(),
                minutes: e.minutes,
                deadline_only: e.planned.is_empty(),
                before: e.before,
                date: e.planned,
                deadline: Some(e.deadline),
                chat: Some(e.chat),
                source: "来自对话".into(),
                ..Default::default()
            });
        }
        for item in batch {
            self.place_linked(item);
        }
        Ok(())
    }

    pub(super) fn future_pos(&self, id: &str) -> Result<usize, String> {
        self.plan
            .upcoming
            .iter()
            .position(|item| item.id == id)
            .ok_or_else(|| "安排已变化，请刷新后确认。".into())
    }

    pub(super) fn reschedule(&mut self, c: &Edit) -> Result<(), String> {
        let planned = c.planned.as_deref().unwrap_or("");
        let deadline = c.deadline.as_deref().unwrap_or("");
        let title = c.title.trim();
        validate_schedule(title, c.minutes, planned, deadline, &self.date)?;
        let reminders = c.reminders.clone().map(reminder_times).transpose()?;
        let mut item = if c.action == "deadline" {
            if !planned.is_empty() || !c.id.is_empty() {
                return Err("请只填写截止日。".into());
            }
            Item {
                id: id(),
                source: "手动添加".into(),
                ..Default::default()
            }
        } else if let Ok(i) = self.future_pos(&c.id) {
            self.plan.upcoming.remove(i)
        } else {
            let i = self
                .plan
                .items
                .iter()
                .position(|t| {
                    t.id == c.id
                        && t.deadline.is_some()
                        && t.completed.is_none()
                        && t.started.is_none()
                        && t.at.is_none()
                        && t.after.is_none()
                        && t.due.is_none()
                        && t.goal.is_none()
                })
                .ok_or("该安排已变化，请刷新后确认。")?;
            if !planned.is_empty()
                || self
                    .plan
                    .items
                    .iter()
                    .any(|t| t.after.as_ref() == Some(&c.id))
            {
                return Err("请先处理今天的时间安排或前置关系。".into());
            }
            self.plan.items.remove(i)
        };
        item.deadline_only = planned.is_empty();
        if !item.deadline_only {
            item.reminders.clear();
        } else if let Some(times) = reminders {
            item.reminders = times;
        }
        item.deferred = false;
        item.date = planned.into();
        item.title = title.into();
        item.minutes = c.minutes;
        item.deadline = Some(deadline.into());
        self.place_linked(item);
        Ok(())
    }

    pub(super) fn keep_deadlines(&mut self, ids: &[String]) -> Result<(), String> {
        if ids.is_empty() {
            return Err("请选择要改为仅截止的事项。".into());
        }
        for id in ids {
            let item = &self.plan.upcoming[self.future_pos(id)?];
            if item.deadline_only || item.deadline.is_none() {
                return Err("请只选择已经排期的事项。".into());
            }
        }
        for item in &mut self.plan.upcoming {
            if ids.contains(&item.id) {
                item.deadline_only = true;
                item.minutes = 0;
                item.date = item.deadline.clone().unwrap();
            }
        }
        self.plan
            .upcoming
            .sort_by(|a, b| a.date.cmp(&b.date).then(a.deadline.cmp(&b.deadline)));
        Ok(())
    }

    pub(super) fn rollover_links(&mut self, next: &str) {
        for item in &mut self.plan.items {
            if let (Some(chat), Some(completed)) = (&item.chat, &item.completed) {
                self.completed_links.push(Receipt {
                    chat: chat.clone(),
                    completed: completed.clone(),
                });
            }
            if item.deadline.as_deref().is_some_and(|d| d <= next) {
                item.urgent = true;
            }
        }
        for mut item in std::mem::take(&mut self.plan.upcoming) {
            if !item.deadline_only && item.date.as_str() <= next {
                item.urgent = item.deadline.as_deref().is_some_and(|d| d <= next);
                self.plan.items.push(item);
            } else {
                self.plan.upcoming.push(item);
            }
        }
    }
}
