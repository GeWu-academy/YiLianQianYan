use super::super::{dialogue, discovery, tests::fixture, Finding};
use super::*;
use crate::{app::state::AppServer, db::MessageRow};
use serde_json::json;
const CUE: &str = "记到待办事项去";
const QUESTION: &str = "这件事是啥，它的上文是啥内容";
const SOURCE: &str = "记一下，下周3考计算机网络";

fn say(db: &Database, chat: &str, role: &str, content: &str, t: i64) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    db.add_message(&MessageRow {
        id: id.clone(),
        conversation_id: chat.into(),
        role: role.into(),
        content: content.into(),
        created_at: t,
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
        tool_result: None,
    })
    .unwrap();
    id
}
fn discover(server: &AppServer) -> Vec<Finding> {
    discovery::discover(
        server,
        super::super::now(),
        &["conversation".into(), "research".into()],
    )
    .unwrap()
}
fn setup(s: &AppServer, chat: &str) -> (String, String) {
    let t = super::super::now() - 60000;
    let subject = say(&s.db, chat, "user", SOURCE, t);
    say(
        &s.db,
        chat,
        "assistant",
        "推测是 12 月 23 日，需要某人确认",
        t + 1,
    );
    let cue = say(&s.db, chat, "user", CUE, t + 18000);
    let args = json!({"kind":"single_choice","title":"考试在几点？","options":[{"id":"am","label":"上午八点"},{"id":"later","label":"只知道日期，时间不确定"}]});
    let call = json!([{"id":"input1","type":"function","function":{"name":"ask_user","arguments":args.to_string()}}]);
    let a = say(&s.db, chat, "assistant", "", t + 18001);
    s.db.conn()
        .execute(
            "UPDATE messages SET tool_calls=?1 WHERE id=?2",
            params![call.to_string(), a],
        )
        .unwrap();
    let answer = say(
        &s.db,
        chat,
        "tool",
        r#"{"option_id":"later","text":""}"#,
        t + 18002,
    );
    s.db.conn()
        .execute(
            "UPDATE messages SET tool_call_id='input1',tool_name='ask_user' WHERE id=?1",
            [answer],
        )
        .unwrap();
    say(&s.db, chat, "assistant", "并没有写入日历", t + 18003);
    (subject, cue)
}
fn query(s: &AppServer, thread: &str) -> String {
    prepare(
        &s.db,
        thread,
        QUESTION,
        &s.db.load_chat_messages(thread).unwrap(),
        &mut String::new(),
        &mut ContextManifest::default(),
    )
    .unwrap()
    .unwrap()
}
#[test]
fn contextual_post_and_followup_are_grounded_on_same_user_and_validated_answer() {
    let (_, s) = fixture();
    let c = s.db.create_conversation("备考").unwrap().id;
    let (subject, cue) = setup(&s, &c);
    let mut found = discover(&s);
    assert_eq!(found.len(), 1);
    let f = found.pop().unwrap();
    assert!(f.title.contains("计算机网络"), "{}", f.title);
    assert!(f.evidence.contains("时间不确定"), "{}", f.evidence);
    let mut state = State::default();
    state.settings.enabled = true;
    state.absorb(f, super::super::now());
    let thread = dialogue::deliver(&s, &state.goals[0], "companion", super::super::now()).unwrap();
    state.goals[0].conversation_id = Some(thread.clone());
    state.save(&s).unwrap();
    let post = s.db.get_conversation(&thread).unwrap().messages[0]
        .content
        .clone();
    for content in [post, query(&s, &c), query(&s, &thread)] {
        assert!(
            content.contains(SOURCE) && content.contains(CUE) && content.contains("时间不确定"),
            "{content}"
        );
        assert!(content.contains(&format!("/chat/{c}?message={subject}")));
        assert!(!has(&content, "交付 确认人 已经写入 12月23"));
    }
    let mut prompt = String::new();
    prepare(
        &s.db,
        &thread,
        "那现在该怎么安排复习？",
        &[],
        &mut prompt,
        &mut ContextManifest::default(),
    )
    .unwrap();
    assert!(prompt.contains(SOURCE));
    let mut unrelated = String::new();
    prepare(
        &s.db,
        &thread,
        "解释线性代数",
        &[],
        &mut unrelated,
        &mut ContextManifest::default(),
    )
    .unwrap();
    assert!(unrelated.is_empty());
    s.db.conn()
        .execute("DELETE FROM messages WHERE id=?1", [subject])
        .unwrap();
    assert!(!query(&s, &thread).contains("计算机网络"));
    assert!(discover(&s).is_empty());
    assert!(s
        .db
        .get_conversation(&c)
        .unwrap()
        .messages
        .iter()
        .any(|m| m.id == cue));
}
#[test]
fn old_post_verified_by_both_fingerprints_reads_current_manual_plan_and_stops_reprompting() {
    let (_, s) = fixture();
    let c = s.db.create_conversation("备考").unwrap().id;
    let (_, cue) = setup(&s, &c);
    let mut f = discover(&s).pop().unwrap();
    f.fingerprint = crate::safety::sha256_hex(format!("{CUE}:{cue}").as_bytes());
    f.route = Some(format!("/chat/{c}"));
    f.title = format!("待核对 · {CUE}");
    let mut state = State::default();
    state.settings.enabled = true;
    let t = super::super::now();
    state.absorb(f, t);
    let thread = dialogue::thread_id(None);
    let g = &mut state.goals[0];
    g.conversation_id = Some(thread.clone());
    g.review = Some("需要交付内容和确认人".into());
    let id = dialogue::post_id(&thread, g).unwrap();
    s.db.conn().execute("INSERT INTO conversations(id,title,created_at,updated_at)VALUES(?1,'小涟主动跟进 · 个人',?2,?2)",params![thread,t]).unwrap();
    s.db.add_message(&MessageRow {
        id,
        conversation_id: thread.clone(),
        role: "assistant".into(),
        content: "记到待办事项去".into(),
        created_at: t,
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
        tool_result: None,
    })
    .unwrap();
    let mut day = serde_json::to_value(&state.daily).unwrap();
    day["plan"]["upcoming"] = json!([{
        "id":"exam","title":"计算机网络考试","date":"2026-12-30","deadline":"2026-12-30","minutes":0,"source":"手动添加","split":false,"urgent":false
    }]);
    state.daily = serde_json::from_value(day).unwrap();
    state.save(&s).unwrap();
    assert!(discover(&s).is_empty());
    let text = query(&s, &thread);
    assert!(
        text.contains("计算机网络考试")
            && text.contains("2026-12-30")
            && text.contains("未设具体时刻")
            && !text.contains("确认人"),
        "{text}"
    );
    state.goals[0].finding.fingerprint = "stale".into();
    state.save(&s).unwrap();
    assert!(!query(&s, &thread).contains("计算机网络"));
}
#[test]
fn no_orphan_cues_cross_topic_private_sources_or_unrelated_completion() {
    for prior in [
        "",
        "好的",
        "帮我翻译这句话",
        "换个话题",
        "明天交报告还是开会？",
        "账户密码明天提交",
        "我要交两个任务，分别准备材料",
    ] {
        let (_, s) = fixture();
        let c = s.db.create_conversation("讨论").unwrap().id;
        let t = super::super::now() - 300;
        if !prior.is_empty() {
            say(&s.db, &c, "user", prior, t);
        }
        say(&s.db, &c, "user", CUE, t + 1);
        assert!(
            !discover(&s).iter().any(|f| f.evidence.contains(CUE)),
            "{prior}"
        );
    }
}
#[test]
fn unrelated_threads_with_same_command_remain_distinct_and_resolution_is_local() {
    let (_, s) = fixture();
    let a = s.db.create_conversation("A").unwrap().id;
    let b = s.db.create_conversation("B").unwrap().id;
    let t = super::super::now() - 600;
    for (chat, text) in [
        (&a, "记一下，明天交课程报告"),
        (&b, "记一下，后天参加实习面试"),
    ] {
        say(&s.db, chat, "user", text, t);
        say(&s.db, chat, "user", CUE, t + 1);
    }
    let results = discover(&s);
    assert_eq!(results.len(), 2);
    say(&s.db, &a, "user", "完成了", t + 2);
    let results = discover(&s);
    assert_eq!(results.len(), 1);
    assert!(results[0].title.contains("面试"));
}
