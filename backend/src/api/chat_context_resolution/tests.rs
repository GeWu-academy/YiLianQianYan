use super::*;
#[test]
fn grounded_only_in_projected_sources_and_current_authority() {
    let history = [
        ChatMessage::system("hidden"),
        ChatMessage::user("初稿放到 a.txt"),
        ChatMessage::user("后续使用新名称 b.txt"),
    ];
    let records = project(&history);
    assert_eq!(records.len(), 2);
    let mut raw = json!({"relation":"correction","goal":"将初稿改名为 c.txt","action":"update","sources":[1,2],"anchor":"改成"});
    let read = |v: &Value| decode(&v.to_string(), &records, "还是改成 c.txt", &[]);
    assert_eq!(read(&raw).unwrap().sources, vec![1, 2]);
    raw["sources"] = json!([0]);
    assert!(read(&raw).is_none());
    raw["sources"] = json!([2]);
    raw["anchor"] = json!("发送");
    assert!(read(&raw).is_none());
    assert!(!eligible(&[], "继续"));
    assert!(!eligible(&history, "api_key"));
}
#[test]
fn question_cannot_dispatch_and_todo_must_bind_existing_id() {
    let records = vec![json!({"i":2,"role":"user","text":"下周开会"})];
    let mut raw = json!({"relation":"supplement","goal":"更改原会议时间","action":"agenda","sources":[2],"anchor":"挪到","todo":{"id":"a","date":"2028-12-01"}});
    let parse = |v: &Value| decode(&v.to_string(), &records, "挪到下周", &[json!({"id":"a"})]);
    assert!(parse(&raw).is_some());
    raw["todo"]["id"] = json!("other");
    assert!(parse(&raw).is_none());
    raw["relation"] = json!("ambiguous");
    raw["clarification"] = json!("哪一场会议？");
    let x = parse(&raw).unwrap();
    assert!(x.todo.is_none() && x.clarification.is_some());
}
