//! A local, reversible plan change bound to the current user's scheduling request.
use super::{RiskLevel, Tool, ToolExecutionContext, ToolResult};
use crate::modules::automation::proactive::day;
use crate::{
    app::state::AppServer,
    db::Database,
    interaction::chat_understanding::{
        agenda_intent::{
            dated_intent, entry_command_only, explicit_entry, may_schedule, requested_entry,
            with_answer, AgendaIntent,
        },
        composition,
    },
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Weak;

pub(crate) const NAME: &str = "schedule_todo";
pub(crate) struct ScheduleTodo(pub Weak<AppServer>);

/// Short-lived, one-shot binding issued while preparing the current user turn.
/// Tool arguments from the model alone cannot authorize a correction.
pub(crate) struct Pending {
    previous_user: String,
    source_hash: [u8; 32],
    args: Value,
    expected: Option<Value>,
}

pub(crate) fn candidates(server: &AppServer, conversation: &str) -> Vec<Value> {
    day::chat_candidates(server, conversation)
}

pub(crate) fn contextual_request(
    server: &AppServer,
    conversation: &str,
    source: &str,
    patch: &Value,
) -> Option<Value> {
    let previous_user=server.db.conn().query_row(
        "SELECT id FROM messages WHERE conversation_id=?1 AND role='user' ORDER BY created_at DESC,rowid DESC LIMIT 1",
        [conversation],|r|r.get::<_,String>(0)
    ).ok()?;
    let expected = if patch["id"].is_null() {
        None
    } else {
        let id = patch["id"].as_str()?;
        Some(
            candidates(server, conversation)
                .into_iter()
                .find(|item| item["id"] == id)?,
        )
    };
    let field = |key: &str| {
        if patch[key].is_null() {
            expected.as_ref().and_then(|item| item.get(key))
        } else {
            patch.get(key)
        }
    };
    let title = field("title")?.as_str()?.trim();
    let date = field("date")?.as_str()?;
    let day = date.parse::<chrono::NaiveDate>().ok()?;
    if day.to_string() != date
        || (day < chrono::Local::now().date_naive()
            && expected.as_ref().is_none_or(|item| item["date"] != date))
        || title.is_empty()
        || title.chars().count() > 500
        || title.contains(['\r', '\n'])
    {
        return None;
    }
    let mut times = field("reminders")
        .map(|v| serde_json::from_value::<Vec<u16>>(v.clone()))
        .transpose()
        .ok()?
        .unwrap_or_default();
    times.sort_unstable();
    times.dedup();
    if times.len() > 8 || times.last().is_some_and(|m| *m >= 1440) {
        return None;
    }
    let mut args = json!({"context_ref":uuid::Uuid::new_v4().to_string(),"title":title,"date":date,"reminders":times});
    if let Some(item) = &expected {
        args["id"] = item["id"].clone();
    }
    server.proactive.agenda_requests.lock().insert(
        conversation.to_owned(),
        Pending {
            previous_user,
            source_hash: Sha256::digest(source.as_bytes()).into(),
            args: args.clone(),
            expected,
        },
    );
    Some(args)
}

fn take_binding(server: &AppServer, conversation: &str, args: &Value) -> Option<Pending> {
    let (source,prior): (String,String)=server.db.conn().query_row(
        "SELECT content,(SELECT id FROM messages WHERE conversation_id=?1 AND role='user' ORDER BY created_at DESC,rowid DESC LIMIT 1 OFFSET 1)
         FROM messages WHERE conversation_id=?1 AND role='user' ORDER BY created_at DESC,rowid DESC LIMIT 1",
        [conversation],|r|Ok((r.get(0)?,r.get(1)?))
    ).ok()?;
    let mut requests = server.proactive.agenda_requests.lock();
    let token = requests.get(conversation)?;
    if token.args != *args
        || prior != token.previous_user
        || token.source_hash != <[u8; 32]>::from(Sha256::digest(source.as_bytes()))
    {
        return None;
    }
    requests.remove(conversation)
}

/// Use only this conversation's user messages. A follow-up after midnight
/// must interpret "tomorrow" and "next Wednesday" on the original day.
pub(crate) fn request(db: &Database, conversation: &str, text: &str) -> Option<Value> {
    resolve(db, conversation, text, None).map(arguments)
}

pub(crate) fn arguments(task: AgendaIntent) -> Value {
    json!({"title":task.title,"date":task.date,"reminders":task.reminders})
}

/// Never let an unrelated part of a compound instruction become the subject.
/// Each candidate must stand on its own, without consulting a previous turn.
pub(crate) fn compound_request(text: &str, day: chrono::NaiveDate) -> Option<Value> {
    if !requested_entry(text) {
        return None;
    }
    let clauses = text
        .split(['，', ',', '。', '；', ';', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    let mut candidates = clauses
        .iter()
        .enumerate()
        .filter(|(_, s)| requested_entry(s));
    let (index, &raw) = candidates.next()?;
    let mut clause = raw;
    for link in ["然后", "并且", "同时", "一并", "顺便", "另外", "并", "再"] {
        clause = clause.strip_prefix(link).unwrap_or(clause).trim_start();
    }
    let mut end = index;
    let object;
    if entry_command_only(clause) {
        end += 1;
        let next = clauses.get(end)?;
        if requested_entry(next) {
            return None;
        }
        object = format!("{clause}，{next}");
        clause = &object;
    }
    let mut task = explicit_entry(clause, day)?;
    if let Some((next, &reminder)) = candidates.next() {
        if next != end + 1 || candidates.next().is_some() || !task.reminders.is_empty() {
            return None;
        }
        task = with_answer(task, reminder, day)?;
        end = next;
    }
    // Reject a leftover dependent phrase or another operation in the same
    // subject. The user can still confirm a fully resolved item via ask_user.
    if [
        "图片中",
        "图里",
        "图中",
        "附件中",
        "附件里",
        "文件中",
        "文件里",
        "上述",
        "刚才",
        "然后",
        "并且",
        "并将",
        "并把",
        "记住",
        "保存到",
        "写入",
        "生成文件",
    ]
    .iter()
    .any(|word| task.title.contains(word))
        || clauses
            .get(end + 1)
            .is_some_and(|s| may_schedule(s) && !requested_entry(s))
    {
        return None;
    }
    Some(arguments(task))
}

const CONFIRM_ENTRY: &str = "未写入待办。请用 ask_user 请用户确认完整事项，将“添加待办 YYYY-MM-DD 事项”以及需要的提醒时间写在可见选项中，另提供取消选项。确认后仅按该选项的日期、事项和提醒调用 schedule_todo。";

// Only the persisted answer for this live turn can supply missing fields.
// The model cannot submit its own confirmation in schedule_todo arguments.
fn confirmed_entry(db: &Database, conversation: &str, turn: &str) -> Option<Value> {
    let question: String = db
        .conn()
        .query_row(
            "SELECT id FROM conversation_inputs WHERE conversation_id=?1 AND turn_id=?2
         ORDER BY created_at DESC,rowid DESC LIMIT 1",
            rusqlite::params![conversation, turn],
            |row| row.get(0),
        )
        .ok()?;
    let input = db.conversation_input(&question).ok()?;
    if input.status != "answered" || input.run_id != turn || input.conversation_id != conversation {
        return None;
    }
    let answer: Value = serde_json::from_str(input.answer.as_deref()?).ok()?;
    let text = answer["text"].as_str()?.trim();
    let (instruction, ms) = if let Some(id) = answer["option_id"].as_str() {
        let choice = input.request.options.iter().find(|o| o.id == id)?;
        if input.request.kind != "single_choice"
            || (!text.is_empty() && text != choice.label.trim())
        {
            return None;
        }
        (choice.label.trim(), input.created_at)
    } else {
        (text, input.resolved_at?)
    };
    let day = chrono::DateTime::from_timestamp_millis(ms)?
        .with_timezone(&chrono::Local)
        .date_naive();
    explicit_entry(instruction, day).map(arguments)
}

fn joint_entry(db: &Database, conversation: &str, turn: &str) -> Option<Value> {
    let (text, ms): (String, i64) = db
        .conn()
        .query_row(
            "SELECT m.content,m.created_at FROM conversation_turns t
         JOIN messages m ON m.id=t.user_message_id AND m.conversation_id=t.conversation_id
         WHERE t.id=?1 AND t.conversation_id=?2 AND t.status='running' AND t.finished_at IS NULL
         AND m.id=(SELECT id FROM messages WHERE conversation_id=?2 AND role='user'
             ORDER BY created_at DESC,rowid DESC LIMIT 1)",
            rusqlite::params![turn, conversation],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok()?;
    if !requested_entry(&text) {
        return None;
    }
    let day = chrono::DateTime::from_timestamp_millis(ms)?
        .with_timezone(&chrono::Local)
        .date_naive();
    let answered:bool=db.conn().query_row(
        "SELECT EXISTS(SELECT 1 FROM conversation_inputs WHERE conversation_id=?1 AND turn_id=?2)",
        rusqlite::params![conversation,turn],|r|r.get(0)
    ).ok()?;
    if answered {
        confirmed_entry(db, conversation, turn)
    } else {
        compound_request(&text, day)
    }
}

pub(crate) fn resolve(
    db: &Database,
    conversation: &str,
    text: &str,
    persisted: Option<&str>,
) -> Option<AgendaIntent> {
    if !may_schedule(text) {
        return None;
    }
    let mut turns = {
        let conn = db.conn();
        let mut stmt = conn
            .prepare(
                "SELECT content,created_at FROM messages
             WHERE conversation_id=?1 AND role='user'
             ORDER BY created_at DESC,rowid DESC LIMIT 7",
            )
            .ok()?;
        let rows = stmt
            .query_map([conversation], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .ok()?;
        rows.collect::<Result<Vec<_>, _>>().ok()?
    };
    turns.reverse();
    let day = |ms| {
        chrono::DateTime::from_timestamp_millis(ms)
            .map(|t| t.with_timezone(&chrono::Local).date_naive())
    };
    let today = if let Some(instruction) = persisted {
        let (message, ms) = turns.pop()?;
        if message != instruction {
            return None;
        }
        day(ms)?
    } else {
        chrono::Local::now().date_naive()
    };
    let recent = &turns[turns.len().saturating_sub(6)..];
    let history = recent
        .iter()
        .map(|(s, ms)| Some((s.as_str(), day(*ms)?)))
        .collect::<Option<Vec<_>>>()?;
    dated_intent(text, history.into_iter(), today)
}

pub(crate) fn verified(args: &Value, data: &Value) -> bool {
    data["id"].as_str().is_some_and(|id| !id.is_empty())
        && (args["id"].is_null()
            || (args["id"] == data["id"] && data["reminders"] == args["reminders"]))
        && data["title"] == args["title"]
        && data["date"] == args["date"]
        && data["revision"].is_u64()
        && data["reminders"].as_array().is_some_and(|saved| {
            args["reminders"]
                .as_array()
                .is_some_and(|expected| expected.iter().all(|v| saved.contains(v)))
        })
}

fn receipt(data: &Value) -> String {
    let status = if data["created"] == true {
        "已加入待办"
    } else if data["corrected"] == true {
        "已更新原待办"
    } else if data["changed"] == true {
        "已更新待办提醒"
    } else {
        "这条待办已在清单中"
    };
    let title = data["title"]
        .as_str()
        .unwrap_or_default()
        .replace('\\', "\\\\")
        .replace('[', "\\[")
        .replace('*', "\\*");
    let date = data["date"].as_str().unwrap_or_default();
    let day = if chrono::Local::now().date_naive().to_string() == date {
        "今天 · "
    } else {
        ""
    };
    let weekday = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map(|d| {
            use chrono::Datelike;
            ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
                [d.weekday().num_days_from_monday() as usize]
        })
        .unwrap_or_default();
    let times = data["reminders"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_u64)
        .map(|n| format!("{:02}:{:02}", n / 60, n % 60))
        .collect::<Vec<_>>();
    if times.is_empty() && title.contains('–') && title.contains(':') {
        format!(
            "{status} · {day}{date} {weekday}\n\n**{title}**\n\n时段已保留在待办中，未另设提醒。"
        )
    } else if times.is_empty() {
        format!("{status} · {day}{date} {weekday}\n\n**{title}**\n\n仅记录日期，未设置提醒。确定时间后可直接补充。")
    } else {
        format!("{status} · {day}{date} {weekday}\n\n**{title}**\n\n提醒时间　**{}**\n\n应用运行且日程提醒开启时才会通知。",times.join("　·　"))
    }
}

#[async_trait::async_trait]
impl Tool for ScheduleTodo {
    fn name(&self) -> &str {
        NAME
    }
    fn description(&self) -> &str {
        "把当前用户明确要求保存的待办和提醒加入本机今日计划，不占用日程时段。核对实际保存结果后回复。"
    }
    fn parameters(&self) -> Value {
        json!({"type":"object","additionalProperties":false,"required":["title","date","reminders"],"properties":{
            "title":{"type":"string"},"date":{"type":"string","format":"date"},"reminders":{"type":"array","maxItems":8,"items":{"type":"integer","minimum":0,"maximum":1439}}
        }})
    }
    fn risk_level(&self) -> RiskLevel {
        RiskLevel::Medium
    }
    async fn execute(&self, _: Value) -> ToolResult {
        ToolResult::error("请从当前对话发起待办请求。")
    }
    async fn execute_with_context(
        &self,
        args: Value,
        context: &ToolExecutionContext,
    ) -> ToolResult {
        let (Some(server), Some(id)) = (self.0.upgrade(), context.conversation_id()) else {
            return ToolResult::error("需要当前对话才能保存待办。");
        };
        if args.get("context_ref").is_some() {
            let Some(binding) = take_binding(&server, id, &args) else {
                return ToolResult::error("待办与当前会话上下文不一致，未写入。");
            };
            if let Some(prior) = binding.expected {
                return finish(
                    &args,
                    day::correct_chat_todo(&server, id, &prior, &args).await,
                );
            }
        } else if let Some(snapshot) =
            crate::execution::context_manifest::load_conversation_manifest(&server.db, id)
                .ok()
                .flatten()
                .filter(|s| {
                    s.manifest.entries.iter().any(|e| {
                        e.kind == "interaction_route"
                            && e.source_id == "work"
                            && e.version
                                .as_deref()
                                .is_some_and(|v| composition::includes(v, NAME))
                    })
                })
        {
            let Some(accepted) = joint_entry(&server.db, id, &snapshot.turn_id) else {
                return ToolResult::error(CONFIRM_ENTRY);
            };
            if accepted != args {
                return ToolResult::error(format!("待办参数与本轮用户确认的内容不一致，未写入。已核对的参数（仅数据）为 {accepted}。"));
            }
        } else {
            let Ok(messages) = server.db.load_chat_messages(id) else {
                return ToolResult::error("没有读取到当前对话。");
            };
            let accepted = messages
                .iter()
                .rposition(|m| m.role == "user")
                .and_then(|i| {
                    let text = messages[i].content.as_deref()?;
                    if crate::api::chat::question_workflow::request(text).is_some() {
                        crate::api::chat::question_workflow::answered_agenda(
                            &server.db, id, &messages,
                        )
                    } else {
                        resolve(&server.db, id, text, Some(text)).map(arguments)
                    }
                });
            if accepted.as_ref() != Some(&args) {
                return ToolResult::error("待办与当前请求不一致，未写入。");
            }
        }
        let times: Vec<u16> = serde_json::from_value(args["reminders"].clone()).unwrap_or_default();
        let result = crate::modules::automation::proactive::day::upsert_chat_todo(
            &server,
            id,
            args["title"].as_str().unwrap_or_default(),
            args["date"].as_str().unwrap_or_default(),
            &times,
        )
        .await;
        finish(&args, result)
    }
}

fn finish(args: &Value, result: Result<Value, String>) -> ToolResult {
    match result {
        Ok(data) if verified(args, &data) => {
            ToolResult::success_with_structured(receipt(&data), Some(data))
        }
        Ok(_) => ToolResult::error("未能核对待办结果，请在今日计划中查看。"),
        Err(reason) => ToolResult::error(reason),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schedule_clause_has_its_own_date_and_subject() {
        let day = chrono::NaiveDate::from_ymd_opt(2028, 4, 8).unwrap();
        let expected = json!({"title":"整理样本","date":"2028-04-09","reminders":[540]});
        for text in [
            "识别图片内容，并添加待办明天上午九点整理样本",
            "新增待办，明天整理样本，上午九点提醒我；读取日志",
        ] {
            assert_eq!(
                compound_request(text, day),
                Some(expected.clone()),
                "{text}"
            );
        }
        for text in [
            "读取文件，顺便加入待办",
            "读取文件，添加待办整理样本",
            "明天读文件，添加待办整理样本",
            "先读图，添加待办明天整理样本，再添加待办后天打包",
            "把“添加待办明天整理样本”保存成文件",
            "读取记录，别添加待办明天整理样本",
            "只作示例，添加待办明天整理样本",
        ] {
            assert!(compound_request(text, day).is_none(), "{text}");
        }
    }

    #[test]
    fn attachment_proposal_needs_the_live_turn_and_an_explicit_selected_label() {
        use crate::db::conversation_inputs::AnswerInputRequest;
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let c = db.create_conversation("request").unwrap().id;
        let user = crate::db::MessageRow::from_chat_message(
            &c,
            &crate::integrations::llm::types::ChatMessage::user("识别图片，把其中的安排加入待办"),
            chrono::Utc::now().timestamp_millis(),
        )
        .unwrap();
        let turn = db.accept_conversation_turn(&user).unwrap();
        assert_eq!(joint_entry(&db, &c, &turn), None);
        let question = serde_json::from_value(
            json!({"title":"请核对拟添加的待办","kind":"single_choice","options":[
                {"id":"agree","label":"添加待办 2099-04-28 复核资料，上午九点提醒"},
                {"id":"cancel","label":"取消"}
            ]}),
        )
        .unwrap();
        let input = db.create_conversation_input(&c, "q1", &question).unwrap();
        assert_eq!(joint_entry(&db, &c, &turn), None);
        db.answer_conversation_input(
            &input.question_id,
            &AnswerInputRequest {
                revision: 1,
                option_id: Some("agree".into()),
                text: None,
            },
        )
        .unwrap();
        assert_eq!(
            joint_entry(&db, &c, &turn),
            Some(json!({"title":"复核资料","date":"2099-04-28","reminders":[540]}))
        );
        assert_eq!(joint_entry(&db, &c, "other-turn"), None);
        let other = db.create_conversation("other").unwrap().id;
        assert_eq!(joint_entry(&db, &other, &turn), None);
        let input = db.create_conversation_input(&c, "q2", &question).unwrap();
        db.answer_conversation_input(
            &input.question_id,
            &AnswerInputRequest {
                revision: 1,
                option_id: Some("cancel".into()),
                text: None,
            },
        )
        .unwrap();
        assert_eq!(joint_entry(&db, &c, &turn), None);
    }

    #[tokio::test]
    async fn semantic_binding_is_for_exactly_one_user_turn() {
        let server = AppServer::new_with_control_session_and_store(
            std::path::Path::new(":memory:"),
            ".",
            crate::safety::ControlSession::generate(),
            std::sync::Arc::new(crate::integrations::secret::InMemorySecretStore::new()),
        )
        .unwrap();
        let id = server.db.create_conversation("context").unwrap().id;
        let append = |message: &str, ts: i64| {
            let row = crate::db::MessageRow::from_chat_message(
                &id,
                &crate::integrations::llm::types::ChatMessage::user(message),
                ts,
            )
            .unwrap();
            server.db.add_message(&row).unwrap();
        };
        append("季度结算安排在周五", 1);
        let patch =
            json!({"title":"季度结算","date":chrono::Local::now().date_naive().to_string()});
        let args = contextual_request(&server, &id, "把它也放到清单", &patch).unwrap();
        assert!(take_binding(&server, &id, &args).is_none());
        append("把它也放到清单", 2);
        let mut changed = args.clone();
        changed["title"] = json!("另一件事");
        assert!(take_binding(&server, &id, &changed).is_none());
        assert!(take_binding(&server, &id, &args).is_some());
        assert!(take_binding(&server, &id, &args).is_none());
        let stale = contextual_request(&server, &id, "照旧", &patch).unwrap();
        append("别的事", 3);
        append("照旧", 4);
        assert!(take_binding(&server, &id, &stale).is_none());
    }
}
