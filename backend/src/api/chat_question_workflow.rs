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
#[path = "chat_question_workflow/tests.rs"]
mod tests;
