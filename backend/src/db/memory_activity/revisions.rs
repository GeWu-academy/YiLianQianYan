use super::{Database, MigrationOwner, ProductMigrationSpec};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;

pub(super) const SCHEMA: ProductMigrationSpec = ProductMigrationSpec::new(
    1186, "1186_activity_revisions", MigrationOwner::V1TaskWorld,
    "CREATE TABLE memory_activity_revisions(
        activity_id TEXT NOT NULL REFERENCES memory_activity(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, content TEXT NOT NULL, recorded_at INTEGER NOT NULL,
        PRIMARY KEY(activity_id,revision));
     INSERT INTO memory_activity_revisions SELECT id,1,content,recorded_at FROM memory_activity
          WHERE kind IN ('chat_message','automation_message','assistant_message') AND content IS NOT NULL;
     CREATE TRIGGER memory_activity_baseline AFTER INSERT ON memory_activity
          WHEN NEW.kind IN ('chat_message','automation_message','assistant_message') BEGIN
          INSERT INTO memory_activity_revisions VALUES(NEW.id,1,coalesce(NEW.content,''),NEW.recorded_at); END;
     CREATE TRIGGER memory_activity_remove_history AFTER DELETE ON memory_activity BEGIN
          DELETE FROM memory_activity_revisions WHERE activity_id=OLD.id; END;"
);
#[derive(Serialize)]
pub struct ActivityRevision {
    pub revision: i64,
    pub content: String,
    pub recorded_at: i64,
}
impl Database {
    pub fn activity_revisions(&self, id: &str) -> Result<Vec<ActivityRevision>, String> {
        let conn = self.conn();
        let mut stmt=conn.prepare("SELECT revision,content,recorded_at FROM memory_activity_revisions WHERE activity_id=?1 ORDER BY revision DESC").map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map([id], |r| {
                Ok(ActivityRevision {
                    revision: r.get(0)?,
                    content: r.get(1)?,
                    recorded_at: r.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
    }
    pub fn revise_activity(&self, id: &str, expected: i64, content: &str) -> Result<i64, String> {
        let content = content.trim();
        if content.is_empty() || content.chars().count() > 2000 {
            return Err("invalid_memory_content".into());
        }
        if crate::safety::contains_sensitive_content(content) {
            return Err("sensitive_memory_content".into());
        }
        let mut conn = self.conn();
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let (current,previous):(i64,String)=tx.query_row("SELECT revision,content FROM memory_activity_revisions WHERE activity_id=?1 ORDER BY revision DESC LIMIT 1",[id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?.ok_or("memory_version_unavailable")?;
        if current != expected {
            return Err("memory_revision_conflict".into());
        }
        if previous == content {
            return Ok(current);
        }
        tx.execute(
            "INSERT INTO memory_activity_revisions VALUES(?1,?2,?3,?4)",
            params![
                id,
                current + 1,
                content,
                chrono::Utc::now().timestamp_millis()
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE memory_activity SET content=?2 WHERE id=?1",
            params![id, content],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(current + 1)
    }
}
