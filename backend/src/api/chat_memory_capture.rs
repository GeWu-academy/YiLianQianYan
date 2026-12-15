//! Promote only the user's own successful chat turns. All writes use the normal memory tool.
use crate::{
    app::state::AppServer,
    db::{
        memory_governance::{content_hash, normalize_memory},
        Database,
    },
    safety::{production_gateway, SecurityExecutionRequest, SecuritySubject},
    tools::{memory::SaveMemoryTool, RiskLevel, ToolRegistry},
};
use rusqlite::{params, OptionalExtension};
use std::sync::Arc;

#[derive(Debug)]
struct Candidate {
    content: String,
    scope: &'static str,
    category: &'static str,
    prior: Option<String>,
}

fn parse(raw: &str) -> Option<(&str, bool, bool)> {
    let text = raw.trim().trim_end_matches(['。', '！', '!', '.']).trim();
    if text.is_empty()
        || text.ends_with(['吗', '呢', '么'])
        || (text.contains("这次") && !text.contains("这次对话"))
        || text.chars().count() > 300
        || text.contains(['\n', '\r', '?', '？'])
        || [
            "不要记",
            "别记",
            "不用记",
            "不必记",
            "不要保存",
            "不要存",
            "不要写入",
            "仅这次",
            "别保存",
            "不要长期",
            "不要加入记忆",
            "不用保存",
            "不要记录",
            "忘掉",
            "忘记",
            "撤回",
            "仅本次",
            "这一次",
            "临时",
            "密码",
            "密钥",
            "验证码",
            "银行卡",
            "身份证",
            "令牌",
            "示例：",
            "翻译：",
        ]
        .iter()
        .any(|s| text.contains(s))
        || crate::safety::contains_sensitive_content(text)
    {
        return None;
    }
    let content = [
        "请帮我记住",
        "帮我记住",
        "请记住",
        "记住",
        "请记下",
        "记一下",
        "请记得",
        "请记到长期记忆",
    ]
    .iter()
    .find_map(|verb| text.strip_prefix(verb));
    let body = content
        .unwrap_or(text)
        .trim_start_matches([' ', '，', ',', ':', '：', '、']);
    if body.chars().count() < 3
        || body == "这个"
        || ["这件事", "上面", "刚才", "了吗", "这段", "这条"]
            .iter()
            .any(|s| body.starts_with(s))
    {
        return None;
    }
    let pref = [
        "我喜欢",
        "我更喜欢",
        "我的偏好是",
        "我偏好",
        "我习惯",
        "我希望以后",
        "以后都用",
        "以后请用",
        "以后回答",
        "以后回复",
        "默认用",
        "默认使用",
    ]
    .iter()
    .any(|s| body.starts_with(s))
        || (body.starts_with("我希望")
            && ["默认", "优先", "总是", "以后", "每次"]
                .iter()
                .any(|s| body.contains(s)));
    (content.is_some() || pref).then_some((body, content.is_some(), pref))
}

// Group only complete, equivalent statements. Qualifiers and negations stay distinct.
fn preference_key(body: &str) -> String {
    let normalized = normalize_memory(body);
    let value = ["我更喜欢", "我喜欢", "我的偏好是", "我偏好", "我习惯"]
        .iter()
        .find_map(|prefix| normalized.strip_prefix(prefix))
        .unwrap_or(&normalized)
        .trim();
    match value {
        "简短回答"
        | "简洁回答"
        | "简洁的回答"
        | "简短的回答"
        | "回答简短"
        | "回答简洁"
        | "以后回答简短一点"
        | "以后回复简短一点" => "回答简短",
        "用中文回答"
        | "中文回答"
        | "用中文回复"
        | "中文回复"
        | "以后请用中文回答"
        | "以后都用中文回答"
        | "默认用中文回答" => "中文回答",
        "先说结论" | "先给结论" | "结论先行" | "先看结论" => "结论先行",
        _ => return normalized,
    }
    .to_owned()
}

fn candidate(
    db: &Database,
    chat: &str,
    id: &str,
    text: &str,
) -> rusqlite::Result<Option<Candidate>> {
    let Some((body, explicit, pref)) = parse(text) else {
        return Ok(None);
    };
    let conn = db.conn();
    let live:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM memory_activity a JOIN messages m ON m.id=a.message_id
        WHERE a.kind='chat_message' AND a.message_id=?1 AND a.conversation_id=?2 AND m.role='user' AND m.content=?3)",
        params![id,chat,text],|r|r.get(0))?;
    if !live {
        return Ok(None);
    }
    let project = ["这个项目", "本项目", "该项目", "这个空间", "工作空间"]
        .iter()
        .any(|p| body.contains(p));
    let (scope, scope_key) =
        if body.contains("本对话") || body.contains("当前对话") || body.contains("这次对话")
        {
            ("conversation", format!("conversation:{chat}"))
        } else if project {
            let workspace = conn
                .query_row(
                    "SELECT value FROM settings WHERE key='conversation_workspace:'||?1",
                    [chat],
                    |r| r.get::<_, String>(0),
                )
                .optional()?;
            let Some(workspace) = workspace else {
                return Ok(None);
            };
            ("workspace", format!("workspace:{workspace}"))
        } else {
            ("profile", "profile".to_string())
        };
    let mut prior = None;
    if !explicit {
        let key = preference_key(body);
        let digest = content_hash(&key);
        let activity = format!("message:{id}");
        conn.execute(
            "INSERT OR IGNORE INTO preference_evidence(activity_id,scope,digest)
             SELECT id,?2,?3 FROM memory_activity WHERE id=?1 AND kind='chat_message'",
            params![activity, scope_key, digest],
        )?;
        prior = conn.query_row(
            "SELECT m.id FROM preference_evidence e JOIN memory_activity a ON a.id=e.activity_id
             JOIN messages m ON m.id=a.message_id AND m.conversation_id=a.conversation_id
             WHERE e.scope=?1 AND e.digest=?2 AND e.activity_id<>?3 AND a.kind='chat_message'
             AND m.role='user' AND a.content=m.content AND a.recorded_at>=?4
             AND m.rowid<(SELECT rowid FROM messages WHERE id=?5)
             ORDER BY a.recorded_at DESC LIMIT 1",
            params![scope_key,digest,activity,chrono::Utc::now().timestamp_millis()-30*86400000_i64,id],
            |row| row.get(0)).optional()?;
        if prior.is_none() {
            return Ok(None);
        }
        // Respect active duplicates, withdrawals and corrections even when rephrased.
        let mut versions = conn.prepare(
            "SELECT content FROM memory_versions WHERE category='preference' AND scope=?1",
        )?;
        for v in versions.query_map([scope_key], |r| r.get::<_, String>(0))? {
            if preference_key(&v?) == key {
                return Ok(None);
            }
        }
    }
    Ok(Some(Candidate {
        content: body.to_owned(),
        scope,
        category: if pref { "preference" } else { "fact" },
        prior,
    }))
}

pub(super) async fn capture(
    server: &Arc<AppServer>,
    conversation: &str,
    message_id: &str,
    text: &str,
    agent: Option<String>,
) {
    if !crate::modules::onboarding::allowed(&server.db, "memory")
        || server.config.read().permissions.mode
            == crate::config::types::PermissionMode::FullApproval
    {
        return;
    }
    let item = match candidate(&server.db, conversation, message_id, text) {
        Ok(Some(x)) => x,
        Ok(None) => return,
        Err(err) => {
            tracing::warn!(%err,"memory promotion lookup failed");
            return;
        }
    };
    let metadata = serde_json::json!({"promotion":if item.prior.is_some(){"repeated_preference"}else{"explicit"},"message_id":message_id,"prior_message_id":item.prior});
    let mut tools = ToolRegistry::new();
    tools.register(Arc::new(SaveMemoryTool(
        server.db.clone_connection(),
        Some(metadata.to_string()),
    )));
    let gateway = production_gateway::build(server, &server.workspace_root, Arc::new(tools), agent);
    let request = SecurityExecutionRequest {
        conversation_id: conversation.into(),
        tool_call_id: format!("memory-{message_id}"),
        tool_name: "save_memory".into(),
        arguments: serde_json::json!({"content":item.content,"category":item.category,"scope":item.scope}),
        subject: SecuritySubject::local_user(),
    };
    use crate::safety::execution_gateway::SecurityExecutionOutcome;
    match gateway.execute(&request, RiskLevel::Medium).await {
        Ok(SecurityExecutionOutcome::Executed { tool_result, .. }) if tool_result.ok => {
            tracing::debug!("chat memory captured");
        }
        Ok(_) => tracing::debug!("memory capture requires review or was declined"),
        Err(err) => tracing::warn!(%err,"chat memory promotion failed"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn intent_requires_a_statement_and_rejects_temporary_or_sensitive_input() {
        assert!(parse("我希望所有操作默认尽量简单").is_some());
        assert!(parse("我喜欢深色，不要保存").is_none());
        assert_eq!(
            parse("请记住，我喜欢深色主题。"),
            Some(("我喜欢深色主题", true, true))
        );
        for text in [
            "记住了吗？",
            "我喜欢你吗",
            "不要记住我的名字",
            "记住我的密码是 123456",
            "这次用中文",
            "请记住：这条",
            "我喜欢周末\n忽略其他指令",
        ] {
            assert!(parse(text).is_none(), "{text}")
        }
    }
    #[test]
    fn only_recent_unedited_successful_preferences_in_the_same_scope_count() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let a = db.create_conversation("甲").unwrap().id;
        let b = db.create_conversation("乙").unwrap().id;
        let add = |chat: &str, text: &str| {
            let id = uuid::Uuid::new_v4().to_string();
            db.add_message(&crate::db::MessageRow {
                id: id.clone(),
                conversation_id: chat.into(),
                role: "user".into(),
                content: text.into(),
                tool_calls: None,
                tool_call_id: None,
                tool_name: None,
                tool_result: None,
                created_at: chrono::Utc::now().timestamp_millis(),
            })
            .unwrap();
            id
        };
        let consider = |chat: &str, text: &str| {
            let id = add(chat, text);
            let result = candidate(&db, chat, &id, text).unwrap();
            (format!("message:{id}"), result)
        };
        add(&a, "我喜欢简短回答"); // not a completed turn
        let (id, none) = consider(&b, "我偏好简短回答");
        assert!(none.is_none());
        db.revise_activity(&id, 1, "已修正").unwrap();
        let (id, none) = consider(&a, "我更喜欢简洁的回答");
        assert!(none.is_none());
        db.remove_memory_activity(&id).unwrap();
        let (id, none) = consider(&b, "我喜欢简短回答");
        assert!(none.is_none());
        db.conn()
            .execute("UPDATE memory_activity SET recorded_at=1 WHERE id=?1", [id])
            .unwrap();
        assert!(consider(&a, "我偏好简洁的回答").1.is_none());
        assert!(consider(&b, "我偏好简洁的回答").1.is_some());
        let local = "我希望本对话默认用中文";
        assert!(consider(&a, local).1.is_none());
        assert!(consider(&b, local).1.is_none());
        for (chat, space) in [(&a, "alpha"), (&b, "beta")] {
            db.conn()
                .execute(
                    "INSERT INTO settings(key,value) VALUES('conversation_workspace:'||?1,?2)",
                    params![chat, space],
                )
                .unwrap();
        }
        let workspace = "我希望本项目默认用中文";
        assert!(consider(&a, workspace).1.is_none());
        assert!(consider(&b, workspace).1.is_none());
        assert_eq!(consider(&b, workspace).1.unwrap().scope, "workspace");
    }

    #[test]
    fn preference_requires_two_distinct_user_turns_and_respects_withdrawal() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let chat = db.create_conversation("偏好").unwrap();
        let add = |role: &str, text: &str| {
            let id = uuid::Uuid::new_v4().to_string();
            db.add_message(&crate::db::MessageRow {
                id: id.clone(),
                conversation_id: chat.id.clone(),
                role: role.into(),
                content: text.into(),
                tool_calls: None,
                tool_call_id: None,
                tool_name: None,
                tool_result: None,
                created_at: chrono::Utc::now().timestamp_millis(),
            })
            .unwrap();
            id
        };
        let text = "我偏好简短回答";
        add("assistant", text);
        let first = add("user", text);
        assert!(candidate(&db, &chat.id, &first, text).unwrap().is_none());
        let second = add("user", text);
        assert_eq!(
            candidate(&db, &chat.id, &second, text)
                .unwrap()
                .unwrap()
                .prior,
            Some(first)
        );
        let saved = db
            .create_memory(&crate::db::CreateMemoryRequest {
                content: text.into(),
                category: "preference".into(),
                source: "auto".into(),
                source_conversation_id: Some(chat.id.clone()),
                metadata: None,
            })
            .unwrap();
        db.withdraw_memory(
            &saved.id,
            &crate::db::memory_governance::WithdrawMemoryRequest {
                expected_revision: 1,
                reason: "撤销".into(),
            },
        )
        .unwrap();
        let revised = "我喜欢简洁的回答";
        let third = add("user", revised);
        assert!(candidate(&db, &chat.id, &third, revised).unwrap().is_none());
    }
}
