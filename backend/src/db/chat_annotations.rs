//! Message selections use rendered UTF-16 offsets. Markdown source offsets differ.
use super::{memory_governance::CorrectMemoryRequest, CreateMemoryRequest, Database, MemoryScope};
use rusqlite::{params, Connection, Transaction};
use serde::{Deserialize, Serialize};

#[cfg(test)]
mod tests;

#[derive(Debug, Serialize)]
pub(crate) struct Annotation {
    pub id: String,
    conversation_id: String,
    message_id: String,
    quote: String,
    start: i64,
    end: i64,
    body: String,
    origin: String,
    sync_memory: bool,
    pub memory_id: Option<String>,
    pub revision: i64,
    created_at: String,
    updated_at: String,
    #[serde(skip)]
    linked: Option<String>,
    #[serde(skip)]
    memory_revision: Option<i64>,
}

#[derive(Deserialize)]
pub(crate) struct Content {
    body: String,
    origin: String,
    #[serde(default)]
    pub sync_memory: bool,
}

#[derive(Deserialize)]
pub(crate) struct Selection {
    message_id: String,
    quote: String,
    start: i64,
    end: i64,
    #[serde(flatten)]
    pub content: Content,
}

#[derive(Deserialize)]
pub(crate) struct Edit {
    expected_revision: i64,
    #[serde(flatten)]
    pub content: Content,
}

fn storage(e: rusqlite::Error) -> String {
    if matches!(
        e.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
    ) {
        tracing::warn!(code=?e.sqlite_error_code(),"annotation database remained busy");
        return "annotation_busy".into();
    }
    e.to_string()
}

fn read(
    conn: &Connection,
    conversation: &str,
    id: Option<&str>,
) -> Result<Vec<Annotation>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT a.id,a.conversation_id,a.message_id,a.quote,a.start,a.end,
        a.body,a.origin,a.memory_id,a.revision,a.created_at,a.updated_at,g.status,g.revision
        FROM chat_annotations a LEFT JOIN memory_governance g ON g.memory_id=a.memory_id
        WHERE a.conversation_id=?1 AND (?2 IS NULL OR a.id=?2) ORDER BY a.created_at,a.rowid",
        )
        .map_err(storage)?;
    let rows = stmt
        .query_map(params![conversation, id], |row| {
            let linked: Option<String> = row.get(8)?;
            let sync_memory = row.get::<_, Option<String>>(12)?.as_deref() == Some("active");
            Ok(Annotation {
                id: row.get(0)?,
                conversation_id: row.get(1)?,
                message_id: row.get(2)?,
                quote: row.get(3)?,
                start: row.get(4)?,
                end: row.get(5)?,
                body: row.get(6)?,
                origin: row.get(7)?,
                memory_id: if sync_memory { linked.clone() } else { None },
                linked,
                sync_memory,
                revision: row.get(9)?,
                created_at: row.get(10)?,
                updated_at: row.get(11)?,
                memory_revision: row.get(13)?,
            })
        })
        .map_err(storage)?;
    rows.collect::<rusqlite::Result<_>>().map_err(storage)
}

fn one(conn: &Connection, conversation: &str, id: &str) -> Result<Annotation, String> {
    read(conn, conversation, Some(id))?
        .pop()
        .ok_or_else(|| "annotation_not_found".into())
}

impl Database {
    pub(crate) fn annotations(&self, conversation: &str) -> Result<Vec<Annotation>, String> {
        let conn = self.conn();
        if !conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?1)",
                [conversation],
                |r| r.get::<_, bool>(0),
            )
            .map_err(storage)?
        {
            return Err("annotation_not_found".into());
        }
        read(&conn, conversation, None)
    }

    pub(crate) fn add_annotation(
        &self,
        conversation: &str,
        req: Selection,
    ) -> Result<Annotation, String> {
        let mut conn = self.conn();
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(storage)?;
        let quote = req.quote.trim();
        if quote.is_empty() || quote.chars().count() > 1500 || req.start < 0 || req.end <= req.start
        {
            return Err("invalid_selection".into());
        }
        let visible=tx.query_row("SELECT EXISTS(SELECT 1 FROM messages m JOIN conversations c ON c.id=m.conversation_id
            WHERE c.id=?1 AND m.id=?2 AND m.role IN ('user','assistant') AND trim(m.content)<>'')",
            params![conversation,req.message_id],|r|r.get::<_,bool>(0)).map_err(storage)?;
        if !visible {
            return Err("annotation_not_found".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();
        tx.execute("INSERT INTO chat_annotations(id,conversation_id,message_id,quote,start,end,body,origin,revision,created_at,updated_at)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,0,?9,?9)",
            params![id,conversation,req.message_id,quote,req.start,req.end,req.content.body,req.content.origin,now]).map_err(storage)?;
        Self::save_annotation(tx, conversation, &id, 0, req.content)
    }

    pub(crate) fn edit_annotation(
        &self,
        conversation: &str,
        id: &str,
        req: Edit,
    ) -> Result<Annotation, String> {
        let mut conn = self.conn();
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(storage)?;
        Self::save_annotation(tx, conversation, id, req.expected_revision, req.content)
    }

    fn save_annotation(
        tx: Transaction<'_>,
        conversation: &str,
        id: &str,
        expected: i64,
        input: Content,
    ) -> Result<Annotation, String> {
        let note = one(&tx, conversation, id)?;
        if note.revision != expected {
            return Err("annotation_conflict".into());
        }
        let body = input.body.trim();
        if body.is_empty()
            || body.chars().count() > 1500
            || !matches!(input.origin.as_str(), "user" | "ai")
        {
            return Err("invalid_annotation".into());
        }
        let mut link = note.linked;
        if input.sync_memory {
            if body.chars().count() + note.quote.chars().count() > 1950 {
                return Err("annotation_too_long".into());
            }
            let label = if input.origin == "ai" {
                "AI 辅助注释"
            } else {
                "个人注释"
            };
            let content = format!("摘录「{}」\n{label}　{body}", note.quote);
            if let Some(memory_id) = link.as_deref() {
                let req = CorrectMemoryRequest {
                    content,
                    expected_revision: note.memory_revision.ok_or("annotation_conflict")?,
                    reason: "更新对话注释".into(),
                    scope: Some(format!("conversation:{conversation}")),
                    source_ref: Some(conversation.into()),
                };
                if note.sync_memory {
                    Self::correct_memory_on(&tx, memory_id, &req, Some(conversation))?;
                } else {
                    Self::apply_memory_correction_on(&tx, memory_id, &req, None, true)?;
                }
            } else {
                let metadata =
                    serde_json::json!({"source_message_id":note.message_id,"annotation_id":id})
                        .to_string();
                let memory = Self::create_memory_on(
                    &tx,
                    &CreateMemoryRequest {
                        content,
                        category: "note".into(),
                        source: "manual".into(),
                        source_conversation_id: Some(conversation.into()),
                        metadata: Some(metadata.clone()),
                    },
                    MemoryScope::Conversation,
                    None,
                )?;
                // Generic deduplication may return an unrelated note. Never take ownership of it.
                if memory.metadata.as_deref() != Some(metadata.as_str()) {
                    return Err("annotation_duplicate".into());
                }
                link = Some(memory.id);
            }
        } else if note.sync_memory {
            tx.execute(
                "DELETE FROM chat_annotation_active_memories WHERE id=?1",
                [id],
            )
            .map_err(storage)?;
        }
        // The memory revision trigger also marks external edits stale. Our own two
        // writes are one edit inside this transaction, so publish one revision.
        tx.execute("UPDATE chat_annotations SET body=?1,origin=?2,memory_id=?3,revision=?4,updated_at=?5 WHERE id=?6",
            params![body,input.origin,link,expected+1,chrono::Utc::now().to_rfc3339(),id]).map_err(storage)?;
        let saved = one(&tx, conversation, id)?;
        tx.commit().map_err(storage)?;
        Ok(saved)
    }

    pub(crate) fn delete_annotation(
        &self,
        conversation: &str,
        id: &str,
        expected: i64,
    ) -> Result<(), String> {
        let mut conn = self.conn();
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(storage)?;
        let note = one(&tx, conversation, id)?;
        if note.revision != expected {
            return Err("annotation_conflict".into());
        }
        tx.execute("DELETE FROM chat_annotations WHERE id=?1", [id])
            .map_err(storage)?;
        tx.commit().map_err(storage)
    }
}
