//! Explicit "ask first, continue after my answer" requests use the regular
//! ask_user protocol. Nothing in a reply is an approval of an external action.
use crate::{agent::user_input::UserInputRequest, integrations::llm::types::ChatMessage};
use regex::Regex;
use serde_json::{json, Value};
use std::sync::LazyLock;

static ASK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:先(?:来)?(?:问(?:一下|下)?我|询问我|向我(?:询问|确认)|让我选(?:择)?)|先使用\s*ask_user\s*(?:的\s*text\s*类型)?补问我)").unwrap()
});
static WAIT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:必须|请|然后|并)?(?:(?:等待?|待|收到)我(?:的)?(?:回答|答复|回复|选择|选好|确认|补充)|我(?:回答|回复|选好|确认)(?:之|以)?后再)").unwrap()
});

fn choices(question: &str) -> Vec<&str> {
    let mut subject = question;
    for prefix in [
        "我", "你", "更", "想要", "希望", "想", "要", "选择", "选", "采用", "使用", "用",
    ] {
        subject = subject.strip_prefix(prefix).unwrap_or(subject).trim();
    }
    if !subject.contains("还是") && !subject.contains('或') {
        return Vec::new();
    }
    let labels: Vec<_> = subject
        .split("还是")
        .flat_map(|part| {
            part.split('或')
                .map(|option| option.strip_prefix('者').unwrap_or(option))
        })
        .flat_map(|part| part.split('、'))
        .map(|label| label.trim_matches(|c: char| c.is_whitespace() || "「」“”‘’\"".contains(c)))
        .collect();
    if !(2..=6).contains(&labels.len())
        || labels.iter().enumerate().any(|(i, &label)| {
            label.is_empty() || label.chars().count() > 48 || labels[..i].contains(&label)
        })
    {
        return Vec::new();
    }
    labels
}

pub(crate) fn request(text: &str) -> Option<Value> {
    let text = text.trim();
    let start = ASK.find(text)?;
    let prefix = &text[..start.start()];
    if [
        "不要",
        "不用",
        "无需",
        "别",
        "禁止",
        "跳过",
        "如果",
        "例如",
        "示例",
        "用例",
        "如何",
        "为什么",
        "怎么",
        "解释",
        "原话",
        "引用",
        "是否",
        "说过",
        "你说",
        "不想",
        "不必",
        "不需要",
    ]
    .iter()
    .any(|word| prefix.contains(word))
        || prefix.contains(['“', '「', '`', '"'])
    {
        return None;
    }
    let rest = &text[start.end()..];
    let stop = WAIT.find(rest)?;
    let question = rest[..stop.start()]
        .trim_matches(|c: char| c.is_whitespace() || "：:，,。；;？?！!".contains(c));
    if question.is_empty()
        || question.contains(['\n', '。', '；', ';'])
        || ["不要等", "不必等", "不用等", "无需等", "不等"]
            .iter()
            .any(|negated| rest.contains(negated))
    {
        return None;
    }
    let subject = question.strip_prefix('我').unwrap_or(question);
    let label = if ["想", "希望", "要", "更"]
        .iter()
        .any(|&p| subject.starts_with(p))
    {
        format!("你{subject}？")
    } else if let Some(s) = subject
        .strip_prefix("选择")
        .or_else(|| subject.strip_prefix('选'))
    {
        format!("你想选{s}？")
    } else {
        format!("{question}？")
    };
    let labels = choices(question);
    let options: Vec<_> = labels
        .iter()
        .enumerate()
        .map(|(i, label)| json!({"id":format!("choice_{}",i+1),"label":label}))
        .collect();
    let value = json!({"title":label,"kind":if options.is_empty(){"text"}else{"single_choice"},"options":options,"allow_text":true});
    let parsed = serde_json::from_value::<UserInputRequest>(value.clone()).ok()?;
    parsed.validate().ok()?;
    Some(value)
}

struct Answer {
    request: UserInputRequest,
    text: String,
    choice: Option<Value>,
}

/// Pair with the immediately preceding assistant batch. Call IDs may be
/// reused in other turns, as may generic option IDs such as choice_1.
fn answered(messages: &[ChatMessage]) -> Option<Answer> {
    let (reply, before) = messages.split_last()?;
    if reply.role != "tool" || reply.name.as_deref() != Some("ask_user") {
        return None;
    }
    let id = reply.tool_call_id.as_deref()?;
    let assistant = before.iter().rev().find(|m| m.role != "tool")?;
    if assistant.role != "assistant" {
        return None;
    }
    let call = assistant
        .tool_calls
        .as_ref()?
        .iter()
        .find(|c| c.id == id && c.function.name == "ask_user")?;
    let request: UserInputRequest = serde_json::from_str(&call.function.arguments).ok()?;
    request.validate().ok()?;
    let mut answer: Value = serde_json::from_str(reply.content.as_deref()?).ok()?;
    let text = answer.get("text")?.as_str()?.trim();
    let (text, choice) = match answer.get("option_id")? {
        Value::String(id) if request.kind == "single_choice" => {
            let label = request.options.iter().find(|o| &o.id == id)?.label.trim();
            let combined = if text.is_empty() || label == text {
                label.to_owned()
            } else if request.allow_text {
                format!("{label}，{text}")
            } else {
                return None;
            };
            answer["selected_label"] = json!(label);
            answer["answer"] = json!(combined);
            (combined, Some(answer))
        }
        Value::Null if !text.is_empty() && (request.kind == "text" || request.allow_text) => {
            (text.to_owned(), None)
        }
        _ => return None,
    };
    Some(Answer {
        request,
        text,
        choice,
    })
}

/// Enrich only the model-bound copy of a tool response. The stored answer
/// remains exactly as submitted, including an empty text field for a click.
pub(crate) fn project_answers(messages: &mut [ChatMessage]) {
    for index in 0..messages.len() {
        if let Some(value) = answered(&messages[..=index]).and_then(|a| a.choice) {
            messages[index].content = Some(value.to_string());
        }
    }
}

/// A literal export binds the *value* to the user's answer. The destination
/// comes exclusively from the original instruction, never from the reply.
pub(crate) fn answer_file(history: &[ChatMessage]) -> Option<Value> {
    static EXPORT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
        r"^(?:之?后)?[，,、。\s]*(?:再|然后)?(?:将|把)?(?:我[的]?)?(?:所选(?:内容|选项)?|选中的选项|答案|回答|回复|选择结果)",
        r"(?:原样|直接)?(?:写入|写进|保存到|写到|存到)\s*",
        r"([\p{Han}\w-]+(?:\.[\p{Han}\w-]+)*\.(?:txt|md|csv))",
        r"(?:[，,。；;]\s*(?:文件里|文件中)?只写(?:所选的汉字|答案|回复|选项|原文))?[。！!.\s]*$"
    )).unwrap()
    });
    let answer = answered(history)?;
    let instruction = history
        .iter()
        .rfind(|m| m.role == "user")?
        .content
        .as_deref()?;
    let question: UserInputRequest = serde_json::from_value(request(instruction)?).ok()?;
    if question.title != answer.request.title
        || question.kind != answer.request.kind
        || !question.options.iter().map(|o| (&o.id, &o.label)).eq(answer
            .request
            .options
            .iter()
            .map(|o| (&o.id, &o.label)))
    {
        return None;
    }
    let stop = WAIT.find(instruction)?;
    let caps = EXPORT.captures(&instruction[stop.end()..])?;
    Some(json!({"path":caps[1],"content":answer.text}))
}

/// Once a scripted, text-only question is settled, project its three rows
/// as one complete user request. Leaving a tool call in a no-tools request
/// makes some local chat templates repeat the call as ordinary text.
pub(crate) fn resume_text(messages: &mut Vec<ChatMessage>) {
    let Some(answer) = answered(messages) else {
        return;
    };
    let [.., user, assistant, reply] = messages.as_slice() else {
        return;
    };
    if user.role != "user"
        || !assistant
            .tool_calls
            .as_ref()
            .is_some_and(|calls| calls.len() == 1)
    {
        return;
    }
    let Some(instruction) = user.content.as_deref() else {
        return;
    };
    let (Some(start), Some(stop)) = (ASK.find(instruction), WAIT.find(instruction)) else {
        return;
    };
    let subject = instruction[..start.start()].trim();
    let task =
        instruction[stop.end()..].trim_start_matches(['，', ',', ' ', '之', '以', '后', '再']);
    let task = task.strip_prefix("然后").unwrap_or(task);
    let mut request = subject.to_owned();
    if !request.is_empty() {
        request.push('\n');
    }
    if let Some(choice) = answer.choice {
        let label = choice["selected_label"].as_str().unwrap_or_default();
        // Keep the subject of the question but not the declined options.
        if let Some((context, _)) = answer
            .request
            .title
            .split_once(&answer.request.options[0].label)
        {
            let topic = context
                .trim_start_matches("你想选")
                .trim_end_matches(['选', '择', '是', '：', ' ']);
            if !topic.is_empty() {
                request.push_str(topic);
                request.push('，');
            }
        }
        request.push_str(&format!("已选择：{label}\n请完成：{task}"));
        if let Some(note) = choice["text"]
            .as_str()
            .filter(|v| !v.is_empty() && *v != label)
        {
            request.push_str(&format!("\n补充要求：{note}"));
        }
    } else {
        request.push_str(&format!(
            "问题：{}\n已确认的答案：{}\n请{}",
            answer.request.title, answer.text, task
        ));
    }
    debug_assert_eq!(reply.role, "tool");
    messages.truncate(messages.len() - 3);
    messages.push(ChatMessage::user(request));
}

/// Explicit one-question workflows with no action tools finish in text.
/// Open-ended interviews and model-originated questions keep their next step.
pub(crate) fn answered_once(history: &[ChatMessage]) -> bool {
    let Some(reply) = history.last() else {
        return false;
    };
    if !reply
        .tool_call_id
        .as_deref()
        .is_some_and(|id| id.starts_with("input-"))
        || answered(history).is_none()
    {
        return false;
    }
    let Some(instruction) = history
        .iter()
        .rfind(|m| m.role == "user")
        .and_then(|m| m.content.as_deref())
    else {
        return false;
    };
    request(instruction).is_some()
        && ![
            "再问",
            "接着问",
            "继续问",
            "再向我",
            "逐个问",
            "一次问",
            "多个问题",
            "再询问",
            "下一个问题",
        ]
        .iter()
        .any(|s| instruction.contains(s))
}

pub(crate) fn latest_answer(history: &[ChatMessage]) -> Option<String> {
    answered(history).map(|a| a.text)
}

// Split an explicit, named plan item from its still unanswered time choice.
// Do not feed both candidate times to the ordinary scheduling parser.
fn agenda_prefix(text: &str) -> Option<&str> {
    let prefix = text[..ASK.find(text)?.start()]
        .trim()
        .trim_end_matches(['，', ',', '。', '；', ';']);
    if prefix.is_empty()
        || !["提醒", "几点", "时间"]
            .iter()
            .any(|word| text.contains(word))
    {
        return None;
    }
    Some(
        if ["给今天", "给明天", "给后天"]
            .iter()
            .any(|p| prefix.starts_with(p))
        {
            prefix.trim_start_matches('给')
        } else {
            prefix
        },
    )
}

pub(super) fn agenda_subject(
    db: &crate::db::Database,
    conversation: &str,
    text: &str,
) -> Option<Value> {
    crate::tools::schedule_todo::request(db, conversation, agenda_prefix(text)?)
}

/// Resolve a time or an explicit date-only answer from the persisted question/answer pair.
/// Resolve relative dates on the day the user asked, including after a restart.
pub(crate) fn answered_agenda(
    db: &crate::db::Database,
    conversation: &str,
    history: &[ChatMessage],
) -> Option<Value> {
    let answer = latest_answer(history)?;
    let i = history.iter().rposition(|m| m.role == "user")?;
    let instruction = history[i].content.as_deref()?;
    request(instruction)?;
    let prefix = agenda_prefix(instruction)?;
    let call_id = history.last()?.tool_call_id.as_deref()?;
    let started:i64=db.conn().query_row("SELECT t.started_at FROM conversation_inputs i JOIN conversation_turns t ON t.id=i.turn_id WHERE i.conversation_id=?1 AND i.tool_call_id=?2 AND i.status='answered'",rusqlite::params![conversation,call_id],|r|r.get(0)).ok()?;
    let day = chrono::DateTime::from_timestamp_millis(started)?
        .with_timezone(&chrono::Local)
        .date_naive();
    use crate::tools::schedule_todo;
    let base = schedule_todo::resolve(db, conversation, prefix, Some(instruction))?;
    crate::interaction::chat_understanding::agenda_intent::with_answer(base, &answer, day)
        .map(schedule_todo::arguments)
}

pub(crate) fn already_answered(turn: &[ChatMessage], question: &UserInputRequest) -> bool {
    let normalize = |title: &str| {
        title
            .trim()
            .trim_start_matches("请问")
            .trim_matches(|c: char| c.is_whitespace() || "？?，,。".contains(c))
            .to_lowercase()
    };
    let title = normalize(&question.title);
    for (index, message) in turn.iter().enumerate().rev() {
        if message.role == "user" {
            break;
        }
        if message.name.as_deref() != Some("ask_user") {
            continue;
        }
        if let Some(Answer {
            request: original, ..
        }) = answered(&turn[..=index])
        {
            if normalize(&original.title) == title
                && (question.options.is_empty()
                    || original
                        .options
                        .iter()
                        .map(|o| &o.label)
                        .eq(question.options.iter().map(|o| &o.label)))
            {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::state::AgentState;
    use crate::integrations::llm::types::{ToolCall, ToolCallFunction};

    const PICK: &str = "先问我想选早上还是下午，等我回答后再安排。";

    fn choice(text: &str) -> UserInputRequest {
        let q: UserInputRequest = serde_json::from_value(request(text).unwrap()).unwrap();
        q.validate().unwrap();
        q
    }

    #[test]
    fn only_single_scripted_answers_end_the_question_step() {
        for (prompt, done) in [
            (PICK, true),
            ("先问我选早上还是下午，等我回答后再问我时长", false),
        ] {
            let mut state = answered_state(prompt, "q1", json!({"option_id":"choice_2","text":""}));
            assert!(!answered_once(&state.messages));
            let n = state.messages.len();
            state.messages[n - 2].tool_calls.as_mut().unwrap()[0].id = "input-pick".into();
            state.messages[n - 1].tool_call_id = Some("input-pick".into());
            assert_eq!(answered_once(&state.messages), done);
        }
    }
    #[test]
    fn resume_projects_the_users_text_once_without_adding_a_stored_turn() {
        let state = answered_state(
            PICK,
            "q1",
            json!({"option_id":"choice_2","text":"用十五分钟"}),
        );
        let mut view = state.messages.clone();
        project_answers(&mut view);
        resume_text(&mut view);
        resume_text(&mut view);
        assert_eq!(view.len(), state.messages.len() - 2);
        assert_eq!(view.last().unwrap().role, "user");
        let text = view.last().unwrap().content.as_deref().unwrap();
        assert!(
            text.contains("已选择：下午") && text.contains("用十五分钟") && text.contains("安排")
        );
        assert!(!text.contains("早上"));
        assert!(view.iter().all(|m| m.tool_calls.is_none()));
        assert_eq!(state.messages.last().unwrap().role, "tool");
    }

    #[test]
    fn only_an_explicit_answer_export_writes_the_supplied_payload() {
        let q = "先问我选择甲还是乙，等我回答后再把答案写入 choice.txt。文件里只写所选的汉字。";
        let state = answered_state(q, "q1", json!({"option_id":"choice_2","text":""}));
        assert_eq!(
            answer_file(&state.messages),
            Some(json!({"path":"choice.txt","content":"乙"}))
        );
        for q in [
            "先问我想要什么，等我回答后再写一份报告保存在 note.txt",
            "先问我选甲还是乙，等我回答后不要把答案写入 note.txt",
            "先问我选甲还是乙，等我回答后把答案写入 ../note.txt",
        ] {
            if request(q).is_some() {
                let state = answered_state(q, "q1", json!({"option_id":null,"text":"示例"}));
                assert!(answer_file(&state.messages).is_none());
            }
        }
        let state = answered_state(
            "先问我标题，等我回答后再把回答保存到 notes.md",
            "q1",
            json!({"option_id":null,"text":"晨读"}),
        );
        assert_eq!(answer_file(&state.messages).unwrap()["content"], "晨读");
    }

    fn answered_state(text: &str, id: &str, answer: Value) -> AgentState {
        let mut state = AgentState::new("test".into());
        state.add_user_message(text.into());
        state.add_assistant_message(
            None,
            Some(vec![ToolCall {
                id: "q1".into(),
                call_type: "function".into(),
                function: ToolCallFunction {
                    name: "ask_user".into(),
                    arguments: request(text).unwrap().to_string(),
                },
            }]),
        );
        state.add_tool_result(id.into(), "ask_user".into(), answer.to_string());
        state
    }

    #[test]
    fn extracts_only_the_requested_question_and_preserves_choices() {
        for (text, labels) in [
            (PICK, vec!["早上", "下午"]),
            (
                "先向我确认 PDF 或 Word，待我回复再继续",
                vec!["PDF", "Word"],
            ),
            (
                "给今天加个待办：复习英语，先问我选上午10点还是下午3点，等我回答后再提醒",
                vec!["上午10点", "下午3点"],
            ),
            (
                "先问我选择甲还是乙，等我回答后再把答案写入 choice.txt",
                vec!["甲", "乙"],
            ),
            (
                "请先让我选择红、黄还是蓝，收到我的答复再继续",
                vec!["红", "黄", "蓝"],
            ),
        ] {
            let q = choice(text);
            assert_eq!(q.kind, "single_choice");
            assert!(q.allow_text);
            assert_eq!(
                q.options
                    .iter()
                    .map(|o| o.label.as_str())
                    .collect::<Vec<_>>(),
                labels
            );
            assert_eq!(q.options[1].id, "choice_2");
            assert!(!q.title.contains("choice.txt"));
        }
        assert_eq!(choice(PICK).title, "你想选早上还是下午？");
        assert_eq!(
            choice("请先问我希望采用什么格式，等我回复后再继续").kind,
            "text"
        );
        assert_eq!(choice("先问我选择红还是红，等我回答").kind, "text");
    }

    #[test]
    fn task_discussion_and_negations_do_not_suspend_the_user() {
        for s in [
            "请问怎么才能先问我想选早上还是下午，等我回答后再安排？",
            "之前你说“先问我希望什么格式，等我回复再继续”。",
            "别先问我时间，等我回复后再继续",
            "先问我时间，不用等我回答就能继续",
            "告诉我早上还是下午合适",
            "先问我，用卡片让我选一种颜色。",
            "先问我，等我回答",
        ] {
            assert!(request(s).is_none(), "{s}");
        }
    }

    #[test]
    fn resolves_the_paired_label_and_supplement_once_in_the_current_turn() {
        let mut state = answered_state(PICK, "q1", json!({"option_id":"choice_2","text":"三点钟"}));
        assert_eq!(
            latest_answer(&state.messages).as_deref(),
            Some("下午，三点钟")
        );
        assert!(already_answered(&state.messages, &choice(PICK)));
        assert!(!already_answered(
            &state.messages,
            &choice("先问我想选甲还是乙，等我回答再继续")
        ));
        state.add_user_message("新的一轮".into());
        assert!(latest_answer(&state.messages).is_none());
        assert!(!already_answered(&state.messages, &choice(PICK)));
        let wrong = answered_state(PICK, "other", json!({"option_id":"choice_2","text":""}));
        assert!(latest_answer(&wrong.messages).is_none());
        let invalid = answered_state(PICK, "q1", json!({"option_id":"missing","text":""}));
        assert!(latest_answer(&invalid.messages).is_none());
        let free = answered_state(PICK, "q1", json!({"option_id":null,"text":"傍晚"}));
        assert_eq!(latest_answer(&free.messages).as_deref(), Some("傍晚"));
    }

    #[test]
    fn projected_answers_bind_each_label_to_its_own_question_and_preserve_raw_history() {
        let one = answered_state(
            "先让我选择甲还是乙，等我回答后写入文件",
            "q1",
            json!({"option_id":"choice_2","text":"保留标题"}),
        );
        let two = answered_state(
            "先问我用 Word 还是 PDF，等我回答后生成文档",
            "q1",
            json!({"option_id":"choice_1","text":""}),
        );
        let mut raw = one.messages;
        raw.extend_from_slice(&two.messages[1..]);
        let mut model = raw.clone();
        project_answers(&mut model);
        let answers = |messages: &[ChatMessage]| {
            messages
                .iter()
                .filter(|m| m.role == "tool")
                .map(|m| serde_json::from_str::<Value>(m.content.as_deref().unwrap()).unwrap())
                .collect::<Vec<_>>()
        };
        let visible = answers(&model);
        assert_eq!(visible[0]["selected_label"], "乙");
        assert_eq!(visible[0]["answer"], "乙，保留标题");
        assert_eq!(visible[0]["option_id"], "choice_2");
        assert_eq!(visible[0]["text"], "保留标题");
        assert_eq!(visible[1]["selected_label"], "Word");
        assert_eq!(visible[1]["answer"], "Word");
        assert!(answers(&raw).iter().all(|v| v.get("answer").is_none()));
        assert_eq!(raw.len(), model.len());
        assert_eq!(raw[0].content, model[0].content);
        project_answers(&mut model);
        assert_eq!(answers(&model), visible);
    }

    #[test]
    fn cancelled_unknown_and_unpaired_results_are_never_interpreted_as_choices() {
        for (id, content) in [
            ("wrong", r#"{"option_id":"choice_1","text":""}"#),
            ("q1", r#"{"option_id":"not_a_choice","text":""}"#),
            ("q1", r#"{"option_id":null,"text":"无选项的回答"}"#),
            ("q1", "User cancelled the question; action not executed"),
        ] {
            let mut state = answered_state(PICK, id, json!({}));
            state.messages.last_mut().unwrap().content = Some(content.into());
            project_answers(&mut state.messages);
            assert_eq!(
                state.messages.last().unwrap().content.as_deref(),
                Some(content)
            );
        }
    }
}
