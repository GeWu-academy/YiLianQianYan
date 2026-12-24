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
    assert!(text.contains("已选择：下午") && text.contains("用十五分钟") && text.contains("安排"));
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
