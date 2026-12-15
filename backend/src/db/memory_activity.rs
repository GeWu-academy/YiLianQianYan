use super::{
    migrations::{MigrationOwner, ProductMigrationSpec},
    Database, MessageRow,
};
use rusqlite::{params, Connection};
use serde::Serialize;

const SCHEMA: ProductMigrationSpec = ProductMigrationSpec::new(
    1084,
    "1084_memory_activity",
    MigrationOwner::V1TaskWorld,
    "CREATE TABLE memory_activity (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, recorded_at INTEGER NOT NULL,
        content TEXT, conversation_id TEXT, message_id TEXT
    );
    CREATE INDEX memory_activity_recent ON memory_activity(recorded_at DESC, id DESC);",
);
mod revisions;

// Only successful, memory-enabled chat turns can corroborate a later preference.
// Keep the original activity as the sole text source and discard evidence on removal.
const PREFERENCE_EVIDENCE: ProductMigrationSpec = ProductMigrationSpec::new(
    1188,
    "1188_preference_evidence",
    MigrationOwner::V1TaskWorld,
    "CREATE TABLE preference_evidence(
        activity_id TEXT PRIMARY KEY REFERENCES memory_activity(id) ON DELETE CASCADE,
        scope TEXT NOT NULL, digest TEXT NOT NULL);
     CREATE INDEX preference_evidence_match ON preference_evidence(scope,digest);
     CREATE TRIGGER drop_edited_preference AFTER UPDATE OF content ON memory_activity BEGIN
        DELETE FROM preference_evidence WHERE activity_id=OLD.id; END;",
);
const BACKFILL_KEY: &str = "memory_activity_backfilled";
pub(super) const AUTOMATION_INPUTS: &str = "automation_inputs AS (
    SELECT json_extract(payload,'$.assistant_turn_id') AS message_id,
           json_extract(payload,'$.conversation_id') AS conversation_id
    FROM automation_occurrences WHERE json_extract(payload,'$.assistant_turn_id') IS NOT NULL
    UNION SELECT message_id,conversation_id FROM memory_activity WHERE kind='automation_message'
)";

pub(super) fn is_automation_input_on(
    conn: &Connection,
    id: &str,
    conversation: &str,
) -> rusqlite::Result<bool> {
    conn.query_row(
        &format!("WITH {AUTOMATION_INPUTS} SELECT EXISTS(SELECT 1 FROM automation_inputs WHERE message_id=?1 AND conversation_id=?2)"),
        params![id, conversation], |row| row.get(0),
    )
}
const REMOVED_SOURCES: ProductMigrationSpec = ProductMigrationSpec::new(
    1086,
    "1086_removed_memory_sources",
    MigrationOwner::V1TaskWorld,
    "CREATE TABLE removed_memory_sources (
        memory_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL
    );
    CREATE TRIGGER remember_removed_memory_source BEFORE DELETE ON conversations BEGIN
        INSERT OR REPLACE INTO removed_memory_sources(memory_id,conversation_id)
        SELECT id,OLD.id FROM memories WHERE source_conversation_id=OLD.id;
    END;
    CREATE TRIGGER clear_removed_memory_source AFTER DELETE ON memories BEGIN
        DELETE FROM removed_memory_sources WHERE memory_id=OLD.id;
    END;
    INSERT INTO removed_memory_sources(memory_id,conversation_id)
    SELECT m.id,v.source_ref FROM memories m
    JOIN memory_versions v ON v.memory_id=m.id AND v.revision=1
    LEFT JOIN conversations c ON c.id=v.source_ref
    WHERE m.source_conversation_id IS NULL AND v.source_ref IS NOT NULL AND c.id IS NULL
        AND (CASE WHEN json_valid(m.metadata) THEN json_extract(m.metadata,'$.source_task_id') END)
            IS NOT v.source_ref;",
);

#[derive(Serialize)]
pub struct MemoryActivity {
    pub id: String,
    pub kind: String,
    pub recorded_at: i64,
    pub content: Option<String>,
    pub conversation_id: Option<String>,
    pub source_removed: bool,
    pub source_message_id: Option<String>,
    pub memory_id: Option<String>,
    pub removable: bool,
    pub origin: Option<String>,
    pub memory_status: Option<String>,
    pub revision_times: Vec<i64>,
}

fn chat_excerpt(text: &str) -> String {
    if crate::safety::contains_sensitive_content(text) {
        "此条消息含敏感内容，已隐藏正文。".into()
    } else {
        let mut chars = text.trim().chars();
        let mut excerpt: String = chars.by_ref().take(2_000).collect();
        if chars.next().is_some() {
            excerpt.push('…');
        }
        excerpt
    }
}

fn insert_chat_activity(
    conn: &Connection,
    message_id: &str,
    conversation_id: &str,
    text: &str,
    recorded_at: i64,
    kind: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO memory_activity VALUES(?1,?6,?2,?3,?4,?5)",
        params![
            format!("message:{message_id}"),
            recorded_at,
            chat_excerpt(text),
            conversation_id,
            message_id,
            kind,
        ],
    )?;
    Ok(())
}

pub(super) fn record_chat_activity(
    conn: &Connection,
    message: &MessageRow,
) -> rusqlite::Result<()> {
    let kind = match message.role.as_str() {
        "user" if crate::modules::automation::personal::dispatching_automatic_input() => {
            "automation_message"
        }
        "user" => "chat_message",
        "assistant" if !message.content.trim().is_empty() => "assistant_message",
        _ => return Ok(()),
    };
    insert_chat_activity(
        conn,
        &message.id,
        &message.conversation_id,
        &message.content,
        message.created_at,
        kind,
    )?;
    Ok(())
}

pub(super) fn record_memory_removal(conn: &Connection, now: i64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO memory_activity(id,kind,recorded_at) VALUES(?1,'memory_deleted',?2)",
        params![format!("deletion:{}", uuid::Uuid::new_v4()), now],
    )?;
    Ok(())
}

impl Database {
    pub(super) fn initialize_memory_activity(&self) -> rusqlite::Result<()> {
        self.apply_product_migration(&SCHEMA)?;
        self.apply_product_migration(&REMOVED_SOURCES)?;
        self.apply_product_migration(&revisions::SCHEMA)?;
        self.apply_product_migration(&PREFERENCE_EVIDENCE)?;
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let imported: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM settings WHERE key=?1)",
            [BACKFILL_KEY],
            |r| r.get(0),
        )?;
        if !imported {
            // Branch copies use ordinal timestamps and are not new user actions.
            {
                let mut stmt = tx.prepare(
                    "SELECT m.id,m.conversation_id,m.content,m.created_at
                    FROM messages m JOIN conversations c ON c.id=m.conversation_id
                    WHERE m.role='user' AND m.created_at>=c.created_at",
                )?;
                let mut rows = stmt.query([])?;
                while let Some(row) = rows.next()? {
                    let (id, conversation, content): (String, String, String) =
                        (row.get(0)?, row.get(1)?, row.get(2)?);
                    insert_chat_activity(
                        &tx,
                        &id,
                        &conversation,
                        &content,
                        row.get(3)?,
                        "chat_message",
                    )?;
                }
            }
            tx.execute(
                "INSERT INTO settings(key,value) VALUES(?1,'1')",
                [BACKFILL_KEY],
            )?;
        }
        let repaired: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM settings WHERE key='assistant_activity_backfilled')",
            [],
            |r| r.get(0),
        )?;
        if !repaired {
            let mut stmt = tx.prepare("SELECT m.id,m.conversation_id,m.content,m.created_at FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.role='assistant' AND trim(m.content)<>'' AND m.created_at>=c.created_at")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                insert_chat_activity(
                    &tx,
                    row.get_ref(0)?.as_str()?,
                    row.get_ref(1)?.as_str()?,
                    row.get_ref(2)?.as_str()?,
                    row.get(3)?,
                    "assistant_message",
                )?;
            }
            tx.execute(
                "INSERT INTO settings(key,value) VALUES('assistant_activity_backfilled','1')",
                [],
            )?;
        }
        tx.commit()
    }

    #[cfg(test)]
    fn memory_activity(
        &self,
        recent: bool,
        limit: usize,
        offset: usize,
    ) -> rusqlite::Result<Vec<MemoryActivity>> {
        self.search_memory_activity(recent, None, limit, offset)
    }

    pub fn search_memory_activity(
        &self,
        recent: bool,
        query: Option<&str>,
        limit: usize,
        offset: usize,
    ) -> rusqlite::Result<Vec<MemoryActivity>> {
        let conn = self.conn();
        let recent_since = (chrono::Utc::now() - chrono::Duration::days(30)).timestamp_millis();
        let mut stmt = conn.prepare(
            &format!("WITH {AUTOMATION_INPUTS}
             SELECT 'message:'||msg.id,CASE WHEN recent_auto.message_id IS NOT NULL THEN 'automation_message' ELSE 'chat_message' END,msg.created_at,msg.content,c.id,0,NULL,0,
                    CASE WHEN recent_auto.message_id IS NOT NULL THEN 'automation_message' ELSE 'user_message' END,NULL,'[]',msg.id
             FROM messages msg JOIN conversations c ON c.id=msg.conversation_id
             LEFT JOIN automation_inputs recent_auto ON recent_auto.message_id=msg.id AND recent_auto.conversation_id=c.id
             WHERE ?1 AND msg.role='user' AND msg.created_at>=c.created_at AND msg.created_at>=?5
             AND (?4 IS NULL OR instr(lower(msg.content),lower(?4))>0)
             UNION ALL
             SELECT a.id,CASE WHEN journal_auto.message_id IS NOT NULL THEN 'automation_message' ELSE a.kind END,a.recorded_at,a.content,
                    CASE WHEN msg.id IS NOT NULL THEN c.id END,
                    a.kind IN ('chat_message','automation_message','assistant_message') AND (msg.id IS NULL OR c.id IS NULL),NULL,1,
                    CASE WHEN journal_auto.message_id IS NOT NULL THEN 'automation_message' WHEN a.kind='chat_message' THEN 'user_message' WHEN a.kind='assistant_message' THEN 'assistant' END,NULL,
                    (SELECT json_group_array(recorded_at) FROM (SELECT recorded_at FROM memory_activity_revisions WHERE activity_id=a.id ORDER BY revision)),msg.id
             FROM memory_activity a
             LEFT JOIN messages msg ON msg.id=a.message_id AND msg.conversation_id=a.conversation_id
             LEFT JOIN conversations c ON c.id=a.conversation_id
             LEFT JOIN automation_inputs journal_auto ON journal_auto.message_id=a.message_id AND journal_auto.conversation_id=a.conversation_id
             WHERE NOT ?1
             AND (?4 IS NULL OR instr(lower(coalesce(a.content,'')),lower(?4))>0)
             UNION ALL
             SELECT 'version:'||v.memory_id||':'||v.revision,
                    CASE WHEN v.status='withdrawn' THEN 'memory_withdrawn' WHEN v.revision=1 THEN 'memory_created' ELSE 'memory_edited' END,
                    v.recorded_at,v.content,CASE WHEN source.message_id IS NULL OR origin.id IS NOT NULL THEN c.id END,
                    (removed.memory_id IS NOT NULL AND (v.source_ref IS NULL OR v.source_ref=removed.conversation_id))
                        OR (m.source_conversation_id IS NOT NULL AND coalesce(v.source_ref,m.source_conversation_id)=m.source_conversation_id AND c.id IS NULL)
                        OR (source.message_id IS NOT NULL AND origin.id IS NULL),
                    v.memory_id,0,v.source,v.status,'[]',origin.id
             FROM memory_versions v JOIN memories m ON m.id=v.memory_id
             LEFT JOIN removed_memory_sources removed ON removed.memory_id=v.memory_id
             LEFT JOIN conversations c ON c.id=coalesce(v.source_ref,m.source_conversation_id)
             LEFT JOIN (
                 SELECT id,CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.source_message_id') END AS message_id FROM memories
             ) source ON source.id=m.id AND c.id=m.source_conversation_id
             LEFT JOIN messages origin ON origin.id=source.message_id AND origin.conversation_id=c.id
             LEFT JOIN memory_versions previous ON previous.memory_id=v.memory_id AND previous.revision=v.revision-1
             WHERE NOT ?1 AND NOT EXISTS(SELECT 1 FROM knowledge_document_chunks k WHERE k.memory_id=v.memory_id)
             AND (previous.memory_id IS NULL OR v.content IS NOT previous.content OR v.category IS NOT previous.category
                  OR v.source IS NOT previous.source OR v.scope IS NOT previous.scope OR v.status IS NOT previous.status
                  OR (v.reason<>'' AND v.reason IS NOT previous.reason) OR v.source_ref IS NOT previous.source_ref
                  OR v.valid_from IS NOT previous.valid_from OR v.valid_until IS NOT previous.valid_until)
             AND (?4 IS NULL OR instr(lower(v.content),lower(?4))>0)
             ORDER BY 3 DESC,1 DESC LIMIT ?2 OFFSET ?3"),
        )?;
        let rows = stmt.query_map(
            params![recent, limit as i64, offset as i64, query, recent_since],
            |r| {
                let content: Option<String> = r.get(3)?;
                Ok(MemoryActivity {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    recorded_at: r.get(2)?,
                    content: if recent {
                        content.as_deref().map(chat_excerpt)
                    } else {
                        content
                    },
                    conversation_id: r.get(4)?,
                    source_removed: r.get(5)?,
                    source_message_id: r.get(11)?,
                    memory_id: r.get(6)?,
                    removable: r.get(7)?,
                    origin: r.get(8)?,
                    memory_status: r.get(9)?,
                    revision_times: serde_json::from_str(&r.get::<_, String>(10)?).map_err(
                        |e| {
                            rusqlite::Error::FromSqlConversionFailure(
                                10,
                                rusqlite::types::Type::Text,
                                Box::new(e),
                            )
                        },
                    )?,
                })
            },
        )?;
        rows.collect()
    }

    pub fn remove_memory_activity(&self, id: &str) -> rusqlite::Result<bool> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM memory_activity WHERE id=?1)",
            [id],
            |row| row.get(0),
        )?;
        if exists {
            self.record_memory_purge(super::memory_purge_journal::PurgeKind::Activity, &[id])?;
            tx.execute("DELETE FROM memory_activity WHERE id=?1", [id])?;
        }
        tx.commit()?;
        Ok(exists)
    }

    #[cfg(test)]
    fn memory_source_removed(&self, id: &str) -> rusqlite::Result<bool> {
        let mut memory = self
            .find_memory(id)
            .map_err(rusqlite::Error::InvalidParameterName)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
        Ok(self.memory_source_status(std::slice::from_mut(&mut memory))?[0])
    }

    pub fn memory_source_status(
        &self,
        records: &mut [super::Memory],
    ) -> rusqlite::Result<Vec<bool>> {
        let conn = self.conn();
        Self::memory_source_status_on(&conn, records)
    }

    pub(super) fn memory_source_status_on(
        conn: &rusqlite::Connection,
        records: &mut [super::Memory],
    ) -> rusqlite::Result<Vec<bool>> {
        let mut status = conn.prepare(
            "WITH source(message_id) AS (SELECT CASE WHEN json_valid(?3) THEN json_extract(?3,'$.source_message_id') END)
             SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?2)
                    AND (message_id IS NULL OR EXISTS(SELECT 1 FROM messages WHERE id=message_id AND conversation_id=?2)),
                    EXISTS(SELECT 1 FROM removed_memory_sources WHERE memory_id=?1) FROM source",
        )?;
        records
            .iter_mut()
            .map(|memory| {
                if let Some(metadata) = memory
                    .metadata
                    .as_deref()
                    .and_then(|json| serde_json::from_str::<serde_json::Value>(json).ok())
                {
                    if let Some((graph, report)) = metadata
                        .get("source_graph_id")
                        .and_then(serde_json::Value::as_str)
                        .zip(
                            metadata
                                .get("source_report_id")
                                .and_then(serde_json::Value::as_str),
                        )
                    {
                        return super::memory_candidates::live_report_exists(conn, graph, report)
                            .map(|available| !available);
                    }
                }
                let (available, recorded): (bool, bool) = status.query_row(
                    params![memory.id, memory.source_conversation_id, memory.metadata],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?;
                let removed = !available && (recorded || memory.source_conversation_id.is_some());
                if removed {
                    memory.source_conversation_id = None;
                }
                Ok(removed)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests;
