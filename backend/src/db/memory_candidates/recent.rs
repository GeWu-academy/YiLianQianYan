//! Consolidate local activity into the existing review queue. Only confirmed
//! candidates become searchable. Supporting records are references, not copies.
use super::{Database, MemoryScope, MigrationOwner, ProductMigrationSpec, AUTOMATION_INPUTS};
use crate::agent::memory::consolidation::{fingerprint, identity, statements};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[cfg(test)]
mod tests;

pub(super) const SCHEMA:ProductMigrationSpec=ProductMigrationSpec::new(
    1190,"1190_recent_memory_evidence",MigrationOwner::V1TaskWorld,
    "ALTER TABLE memory_candidates ADD COLUMN recent_json TEXT;
    CREATE TRIGGER trim_recent_evidence AFTER UPDATE OF decision ON memory_candidates WHEN NEW.decision IS NOT NULL AND NEW.recent_json IS NOT NULL BEGIN
        UPDATE memory_candidates SET recent_json=NULL WHERE id=NEW.id;
    END;
    CREATE TRIGGER forget_removed_evidence BEFORE DELETE ON memory_activity WHEN OLD.kind='chat_message' BEGIN
        UPDATE memory_candidates SET decision='dismissed', content=NULL, decided_at=unixepoch()*1000
         WHERE decision IS NULL AND recent_json IS NOT NULL AND EXISTS (
           SELECT 1 FROM json_each(recent_json,'$.sources') WHERE json_extract(value,'$.message_id')=OLD.message_id);
    END;
    CREATE TRIGGER forget_revised_evidence AFTER UPDATE OF content ON memory_activity WHEN OLD.kind='chat_message' BEGIN
        UPDATE memory_candidates SET decision='dismissed', content=NULL, decided_at=unixepoch()*1000
         WHERE decision IS NULL AND recent_json IS NOT NULL AND EXISTS (
           SELECT 1 FROM json_each(recent_json,'$.sources') WHERE json_extract(value,'$.message_id')=OLD.message_id);
    END;"
);

const WINDOW: i64 = 30 * 86_400_000;
const MAX_PROPOSALS: usize = 24;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Source {
    conversation_id: String,
    message_id: String,
    recorded_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Consolidation {
    scope: String,
    sources: Vec<Source>,
}
impl Consolidation {
    pub(super) fn permits(&self, scope: MemoryScope) -> bool {
        match self.scope.as_str() {
            "conversation" => scope == MemoryScope::Conversation,
            "workspace" => scope != MemoryScope::Profile,
            "profile" => true,
            _ => false,
        }
    }

    pub(super) fn current(&self, conn: &Connection) -> Result<bool, String> {
        for source in &self.sources {
            let live:bool=conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM memory_activity a JOIN messages m ON m.id=a.message_id
                WHERE a.message_id=?1 AND m.conversation_id=?2 AND a.conversation_id=m.conversation_id
                AND a.kind='chat_message' AND m.role='user' AND a.content=trim(m.content)
                AND NOT EXISTS (SELECT 1 FROM memory_activity_revisions v WHERE v.activity_id=a.id AND v.revision>1))",
                params![source.message_id,source.conversation_id],|r|r.get(0)).map_err(|e|e.to_string())?;
            if !live
                || crate::db::memory_activity::is_automation_input_on(
                    conn,
                    &source.message_id,
                    &source.conversation_id,
                )
                .map_err(|e| e.to_string())?
            {
                return Ok(false);
            }
        }
        Ok(!self.sources.is_empty())
    }
}

struct Proposal {
    fingerprint: String,
    content: String,
    category: &'static str,
    workspace: Option<String>,
    evidence: Consolidation,
}

impl Database {
    pub(crate) fn stage_recent_memories(&self) -> rusqlite::Result<Vec<String>> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = chrono::Utc::now().timestamp_millis();
        let mut groups = Vec::<Proposal>::new();
        let mut indices = HashMap::<String, usize>::new();
        {
            let mut query=tx.prepare(&format!("WITH {AUTOMATION_INPUTS}
                SELECT a.message_id,a.conversation_id,a.recorded_at,a.content,w.id
                FROM memory_activity a JOIN messages m ON m.id=a.message_id AND m.conversation_id=a.conversation_id
                JOIN conversations c ON c.id=a.conversation_id
                LEFT JOIN settings s ON s.key='conversation_workspace:'||c.id
                LEFT JOIN workspaces w ON w.id=s.value AND w.status='active'
                WHERE a.kind='chat_message' AND m.role='user' AND a.content=trim(m.content) AND a.recorded_at>=?1
                AND m.created_at>=c.created_at
                AND NOT EXISTS (SELECT 1 FROM memory_activity_revisions v WHERE v.activity_id=a.id AND v.revision>1)
                AND NOT EXISTS (SELECT 1 FROM conversation_turns t WHERE t.user_message_id=m.id AND t.conversation_id=c.id AND t.status!='completed')
                AND NOT EXISTS (SELECT 1 FROM automation_inputs x WHERE x.message_id=m.id AND x.conversation_id=c.id)
                ORDER BY a.recorded_at DESC,m.rowid DESC LIMIT 500"))?;
            let mut rows = query.query([now - WINDOW])?;
            while let Some(row) = rows.next()? {
                let source = Source {
                    message_id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    recorded_at: row.get(2)?,
                };
                let text: String = row.get(3)?;
                let workspace: Option<String> = row.get(4)?;
                for claim in statements(&text) {
                    let scope = match claim.scope {
                        "conversation" => format!("conversation:{}", source.conversation_id),
                        "workspace" => {
                            if let Some(id) = &workspace {
                                format!("workspace:{id}")
                            } else {
                                continue;
                            }
                        }
                        _ => "profile".into(),
                    };
                    let key = fingerprint(
                        claim.category,
                        &scope,
                        &identity(claim.category, claim.body),
                    );
                    let i = *indices.entry(key.clone()).or_insert_with(|| {
                        groups.push(Proposal {
                            fingerprint: key,
                            content: claim.body.to_owned(),
                            category: claim.category,
                            workspace: workspace.clone(),
                            evidence: Consolidation {
                                scope: claim.scope.to_owned(),
                                sources: vec![],
                            },
                        });
                        groups.len() - 1
                    });
                    groups[i].evidence.sources.push(source.clone());
                }
            }
        }
        if groups.is_empty() {
            return Ok(vec![]);
        }
        let mut excluded = HashSet::new();
        {
            // Past versions include user corrections and withdrawals. Never
            // re-propose an old preference because its wording changed.
            let mut known=tx.prepare("SELECT category,scope,content FROM memory_versions WHERE category IN ('fact','preference')")?;
            let mut rows = known.query([])?;
            while let Some(row) = rows.next()? {
                let category: String = row.get(0)?;
                let scope: String = row.get(1)?;
                let content: String = row.get(2)?;
                excluded.insert(fingerprint(
                    &category,
                    &scope,
                    &identity(&category, &content),
                ));
            }
        }
        groups.sort_by_key(|p| std::cmp::Reverse(p.evidence.sources.len()));
        let mut ids = vec![];
        for group in groups {
            if ids.len() == MAX_PROPOSALS {
                break;
            }
            if excluded.contains(&group.fingerprint) {
                continue;
            }
            let id = uuid::Uuid::new_v4().to_string();
            let source = &group.evidence.sources[0];
            let data = serde_json::json!(group.evidence).to_string();
            let count=tx.execute("INSERT INTO memory_candidates
                (id,category,content,fingerprint,conversation_id,message_id,workspace_id,created_at,recent_json)
                VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9) ON CONFLICT(fingerprint) DO NOTHING",
                params![id,group.category,group.content,group.fingerprint,source.conversation_id,source.message_id,
                    group.workspace,now-ids.len() as i64,data])?;
            if count > 0 {
                ids.push(id);
            }
        }
        tx.commit()?;
        Ok(ids)
    }
}
