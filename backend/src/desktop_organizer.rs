//! Organizer's authority lives in the active local database. The desktop host
//! receives an in-process handle, separate from the ordinary HTTP control token.
use crate::{app::state::AppServer, db::desktop_workbench};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::sync::Arc;
use uuid::Uuid;

mod folders;
mod suggestions;
pub use folders::Reference;
pub use suggestions::{Suggestion, SuggestionInput};

#[cfg(test)]
const SCHEMA: &str = include_str!("db/desktop_workbench/organizer_v23.sql");
const SNAPSHOT_LIMIT: i64 = 32;
const GRANT_MILLIS: i64 = 20_000;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("当前资料档案已切换，请重新打开桌面整理。")]
    Scope,
    #[error("该快照、提案或授权已失效。")]
    Missing,
    #[error("已保存的数据或凭证与本次操作不一致。")]
    Conflict,
    #[error("桌面整理记录暂时不可用。")]
    Sql(#[from] rusqlite::Error),
    #[error("桌面整理记录格式无效。")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Serialize)]
pub struct SnapshotInfo {
    pub id: String,
    pub captured_at: i64,
    pub icon_count: usize,
}

#[derive(Debug)]
pub struct Grant {
    pub operation_id: String,
    secret: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ResultState {
    Succeeded,
    Partial,
    Failed,
    Uncertain,
    Stale,
    Cancelled,
}

impl ResultState {
    fn key(self) -> &'static str {
        match self {
            Self::Succeeded => "succeeded",
            Self::Partial => "partial",
            Self::Failed => "failed",
            Self::Uncertain => "uncertain",
            Self::Stale => "stale",
            Self::Cancelled => "cancelled",
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Operation {
    pub id: String,
    pub proposal_id: String,
    pub status: String,
    pub receipt: Option<Value>,
}

fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str, Error> {
    value[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or(Error::Conflict)
}

fn hash(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn save_snapshot(conn: &mut Connection, scope: &str, snapshot: &Value) -> Result<(), Error> {
    let id = field(snapshot, "id")?;
    let captured_at = snapshot["captured_at"].as_i64().ok_or(Error::Conflict)?;
    let signature = field(snapshot, "signature")?;
    let count = snapshot["view"]["icons"]
        .as_array()
        .ok_or(Error::Conflict)?
        .len();
    let payload = serde_json::to_string(snapshot)?;
    let tx = conn.transaction()?;
    let inserted = tx.execute(
        "INSERT OR IGNORE INTO native_icon_layout_snapshots VALUES (?1,?2,?3,?4,?5,?6)",
        params![scope, id, captured_at, signature, count, payload],
    )?;
    if inserted == 0 && load_snapshot(&tx, scope, id)? != *snapshot {
        return Err(Error::Conflict);
    }
    tx.execute(
        "DELETE FROM native_icon_layout_snapshots WHERE scope=?1 AND snapshot_id NOT IN
         (SELECT snapshot_id FROM native_icon_layout_snapshots WHERE scope=?1
          ORDER BY captured_at DESC,snapshot_id DESC LIMIT ?2)",
        params![scope, SNAPSHOT_LIMIT],
    )?;
    tx.commit()?;
    Ok(())
}

fn list_snapshots(conn: &Connection, scope: &str) -> Result<Vec<SnapshotInfo>, Error> {
    let mut query = conn.prepare(
        "SELECT snapshot_id,captured_at,icon_count FROM native_icon_layout_snapshots
         WHERE scope=?1 ORDER BY captured_at DESC,snapshot_id DESC",
    )?;
    let rows = query.query_map([scope], |row| {
        Ok(SnapshotInfo {
            id: row.get(0)?,
            captured_at: row.get(1)?,
            icon_count: row.get(2)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

fn load_snapshot(conn: &Connection, scope: &str, id: &str) -> Result<Value, Error> {
    let raw = conn
        .query_row(
            "SELECT payload FROM native_icon_layout_snapshots WHERE scope=?1 AND snapshot_id=?2",
            params![scope, id],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .ok_or(Error::Missing)?;
    Ok(serde_json::from_str(&raw)?)
}

fn clear_snapshots(conn: &mut Connection, scope: &str) -> Result<(), Error> {
    let tx = conn.transaction()?;
    if tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM desktop_organizer_operations WHERE scope=? AND status='applying')",
        [scope], |row| row.get::<_,bool>(0),
    )? {
        return Err(Error::Conflict);
    }
    tx.execute(
        "DELETE FROM desktop_organizer_operations WHERE scope=?",
        [scope],
    )?;
    tx.execute(
        "DELETE FROM desktop_organizer_proposals WHERE scope=?",
        [scope],
    )?;
    tx.execute(
        "DELETE FROM native_icon_layout_snapshots WHERE scope=?",
        [scope],
    )?;
    tx.execute("DELETE FROM desktop_organizer_usage WHERE scope=?", [scope])?;
    tx.commit()?;
    Ok(())
}

fn save_proposal(conn: &mut Connection, scope: &str, proposal: &Value) -> Result<(), Error> {
    let id = field(proposal, "id")?;
    let expires = proposal["expires_at"].as_i64().ok_or(Error::Conflict)?;
    let payload = serde_json::to_string(proposal)?;
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO desktop_organizer_proposals VALUES (?1,?2,?3,?4,?5)",
        params![scope, id, hash(&payload), expires, payload],
    )?;
    tx.execute(
        "DELETE FROM desktop_organizer_proposals AS p WHERE scope=?1 AND expires_at < ?2
         AND NOT EXISTS (SELECT 1 FROM desktop_organizer_operations o
                         WHERE o.scope=p.scope AND o.proposal_id=p.proposal_id)",
        params![scope, expires - 120_000],
    )?;
    tx.commit()?;
    Ok(())
}

fn proposal(conn: &Connection, scope: &str, id: &str) -> Result<(String, i64, String), Error> {
    conn.query_row(
        "SELECT digest,expires_at,payload FROM desktop_organizer_proposals WHERE scope=?1 AND proposal_id=?2",
        params![scope,id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
    ).optional()?.ok_or(Error::Missing)
}

fn authorize(conn: &mut Connection, scope: &str, id: &str, now: i64) -> Result<Grant, Error> {
    let tx = conn.transaction()?;
    let (digest, expires, _) = proposal(&tx, scope, id)?;
    if expires <= now {
        return Err(Error::Missing);
    }
    let grant = Grant {
        operation_id: Uuid::new_v4().to_string(),
        secret: Uuid::new_v4().to_string(),
    };
    tx.execute(
        "INSERT INTO desktop_organizer_operations
         (scope,operation_id,proposal_id,proposal_digest,grant_digest,grant_expires_at,created_at,status)
         VALUES (?1,?2,?3,?4,?5,?6,?7,'authorized')",
        params![scope,grant.operation_id,id,digest,hash(&grant.secret),expires.min(now+GRANT_MILLIS),now],
    )?;
    tx.commit()?;
    Ok(grant)
}

fn consume(conn: &mut Connection, scope: &str, grant: &Grant, now: i64) -> Result<Value, Error> {
    let tx = conn.transaction()?;
    let (id, authorized_digest) = tx.query_row(
        "SELECT proposal_id,proposal_digest FROM desktop_organizer_operations
         WHERE scope=?1 AND operation_id=?2 AND status='authorized' AND grant_digest=?3 AND grant_expires_at>?4",
        params![scope,grant.operation_id,hash(&grant.secret),now],
        |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?)),
    ).optional()?.ok_or(Error::Missing)?;
    let (digest, expires, raw) = proposal(&tx, scope, &id)?;
    if digest != authorized_digest || hash(&raw) != digest || expires <= now {
        return Err(Error::Conflict);
    }
    let payload = serde_json::from_str(&raw)?;
    tx.execute(
        "UPDATE desktop_organizer_operations SET status='applying',consumed_at=?3,grant_digest=NULL
         WHERE scope=?1 AND operation_id=?2",
        params![scope, grant.operation_id, now],
    )?;
    tx.commit()?;
    Ok(payload)
}

fn revoke(conn: &mut Connection, scope: &str) -> Result<(), Error> {
    conn.execute(
        "UPDATE desktop_organizer_operations SET status='cancelled',grant_digest=NULL
                  WHERE scope=? AND status='authorized'",
        [scope],
    )?;
    Ok(())
}

#[derive(Clone)]
pub struct Store(Arc<AppServer>);

impl AppServer {
    pub fn desktop_organizer(self: &Arc<Self>) -> Store {
        Store(self.clone())
    }
}

impl Store {
    fn access<T>(
        &self,
        profile: &str,
        run: impl FnOnce(&mut Connection) -> Result<T, Error>,
    ) -> Result<T, Error> {
        let _guard = self.0.scoped_db.gate().read();
        if !self.0.scoped_db.opened_profile_is_active() {
            return Err(Error::Scope);
        }
        let mut conn = self.0.db.conn();
        if desktop_workbench::scope(&conn).map_err(|_| Error::Scope)? != profile {
            return Err(Error::Scope);
        }
        run(&mut conn)
    }

    pub fn save_snapshot(&self, profile: &str, scope: &str, value: &Value) -> Result<(), Error> {
        self.access(profile, |conn| save_snapshot(conn, scope, value))
    }
    pub fn history(&self, profile: &str, scope: &str) -> Result<Vec<SnapshotInfo>, Error> {
        self.access(profile, |conn| list_snapshots(conn, scope))
    }
    pub fn snapshot(&self, profile: &str, scope: &str, id: &str) -> Result<Value, Error> {
        self.access(profile, |conn| load_snapshot(conn, scope, id))
    }
    pub fn clear(&self, profile: &str, scope: &str) -> Result<(), Error> {
        self.access(profile, |conn| clear_snapshots(conn, scope))
    }
    pub fn save_proposal(&self, profile: &str, scope: &str, value: &Value) -> Result<(), Error> {
        self.access(profile, |conn| save_proposal(conn, scope, value))
    }
    pub fn proposal(&self, profile: &str, scope: &str, id: &str) -> Result<Value, Error> {
        self.access(profile, |conn| {
            Ok(serde_json::from_str(&proposal(conn, scope, id)?.2)?)
        })
    }
    pub fn authorize(
        &self,
        profile: &str,
        scope: &str,
        id: &str,
        now: i64,
    ) -> Result<Grant, Error> {
        self.access(profile, |conn| authorize(conn, scope, id, now))
    }
    pub fn consume(
        &self,
        profile: &str,
        scope: &str,
        grant: &Grant,
        now: i64,
    ) -> Result<Value, Error> {
        self.access(profile, |conn| consume(conn, scope, grant, now))
    }
    pub fn revoke(&self, profile: &str, scope: &str) -> Result<(), Error> {
        self.access(profile, |conn| revoke(conn, scope))
    }

    pub fn with_active_profile<T>(
        &self,
        profile: &str,
        run: impl FnOnce() -> T,
    ) -> Result<T, Error> {
        let _guard = self.0.scoped_db.gate().read();
        if !self.0.scoped_db.opened_profile_is_active()
            || desktop_workbench::scope(&self.0.db.conn()).map_err(|_| Error::Scope)? != profile
        {
            return Err(Error::Scope);
        }
        Ok(run())
    }
    pub fn finish(
        &self,
        profile: &str,
        scope: &str,
        id: &str,
        state: ResultState,
        receipt: &Value,
    ) -> Result<(), Error> {
        self.access(profile, |conn| {
            let changed = conn.execute(
                "UPDATE desktop_organizer_operations SET status=?3,receipt=?4
                 WHERE scope=?1 AND operation_id=?2 AND status IN ('applying','uncertain')",
                params![scope, id, state.key(), serde_json::to_string(receipt)?],
            )?;
            if changed != 1 {
                return Err(Error::Missing);
            }
            Ok(())
        })
    }
    pub fn operations(&self, profile: &str, scope: &str) -> Result<Vec<Operation>, Error> {
        self.access(profile, |conn| {
            let mut query = conn.prepare(
                "SELECT operation_id,proposal_id,status,receipt
                FROM desktop_organizer_operations WHERE scope=?1 ORDER BY created_at DESC LIMIT 32",
            )?;
            let rows = query.query_map([scope], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })?;
            rows.map(|row| {
                let (id, proposal_id, status, receipt) = row?;
                Ok(Operation {
                    id,
                    proposal_id,
                    status,
                    receipt: receipt.map(|p| serde_json::from_str(&p)).transpose()?,
                })
            })
            .collect()
        })
    }

    pub fn interrupt(
        &self,
        profile: &str,
        scope: &str,
        id: &str,
        receipt: &Value,
    ) -> Result<String, Error> {
        self.access(profile, |conn| {
            let tx=conn.transaction()?;
            let status=tx.query_row("SELECT status FROM desktop_organizer_operations WHERE scope=?1 AND operation_id=?2",
                params![scope,id],|row|row.get::<_,String>(0)).optional()?.ok_or(Error::Missing)?;
            let final_status=match status.as_str() {"authorized"=>"cancelled","applying"=>"uncertain",_=>return Ok(status)};
            tx.execute("UPDATE desktop_organizer_operations SET status=?3,receipt=?4,grant_digest=NULL WHERE scope=?1 AND operation_id=?2",
                params![scope,id,final_status,serde_json::to_string(receipt)?])?;
            tx.commit()?;
            Ok(final_status.into())
        })
    }
    pub(crate) fn recover(&self) -> Result<(), Error> {
        let mut conn = self.0.db.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "UPDATE desktop_organizer_operations SET status='uncertain' WHERE status='applying'",
            [],
        )?;
        tx.execute("UPDATE desktop_organizer_operations SET status='cancelled',grant_digest=NULL WHERE status='authorized'", [])?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
