use super::{Error, Store};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use uuid::Uuid;

pub struct Reference {
    pub id: String,
    pub title: String,
    pub path: String,
    pub identity: String,
    pub kind: String,
}

#[derive(Serialize)]
pub struct ProductTarget {
    pub id: String,
    pub title: String,
    pub kind: &'static str,
}

const TARGETS: &[(&str, &str, &str, &str)] = &[
    (
        "knowledge",
        "knowledge_documents",
        "name",
        "/knowledge?document=",
    ),
    ("agent", "agent_definitions", "name", "/agents?agent="),
    (
        "workflow",
        "workflow_graphs",
        "name",
        "/capabilities?category=workflow&workflow=",
    ),
];

impl Store {
    pub fn product_targets(&self, profile: &str) -> Result<Vec<ProductTarget>, Error> {
        self.access(profile, |conn| {
            let mut choices = Vec::new();
            for &(kind, table, label, _) in TARGETS {
                let mut query = conn.prepare(&format!(
                    "SELECT id,{label} FROM {table} ORDER BY {label},id LIMIT 100"
                ))?;
                let rows = query.query_map([], |row| {
                    Ok(ProductTarget {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        kind,
                    })
                })?;
                choices.extend(rows.collect::<Result<Vec<_>, _>>()?);
            }
            Ok(choices)
        })
    }

    fn product_target(
        &self,
        profile: &str,
        kind: &str,
        id: &str,
    ) -> Result<(String, String), Error> {
        let &(_, table, label, route) = TARGETS
            .iter()
            .find(|(target, _, _, _)| *target == kind)
            .ok_or(Error::Missing)?;
        let title = self.access(profile, |conn| {
            conn.query_row(
                &format!("SELECT {label} FROM {table} WHERE id=?"),
                [id],
                |row| row.get::<_, String>(0),
            )
            .optional()?
            .ok_or(Error::Missing)
        })?;
        let encoded = url::form_urlencoded::byte_serialize(id.as_bytes()).collect::<String>();
        Ok((title, format!("{route}{encoded}")))
    }

    pub fn product_route(&self, profile: &str, reference: &Reference) -> Result<String, Error> {
        self.product_target(profile, &reference.kind, &reference.path)
            .map(|(_, route)| route)
    }

    pub fn attach_product(
        &self,
        profile: &str,
        folder: &str,
        kind: &str,
        id: &str,
    ) -> Result<(), Error> {
        let (title, _) = self.product_target(profile, kind, id)?;
        self.attach(
            profile,
            folder,
            &Reference {
                id: Uuid::new_v4().to_string(),
                title,
                path: id.into(),
                identity: kind.into(),
                kind: kind.into(),
            },
        )
    }
    pub fn record_file_open(&self, profile: &str, scope: &str, key: &str) -> Result<(), Error> {
        self.access(profile, |conn| {
            let now = chrono::Utc::now().timestamp_millis();
            conn.execute("INSERT INTO desktop_organizer_usage VALUES (?1,?2,1,?3)
                ON CONFLICT(scope,file_key) DO UPDATE SET total=total+1,last_opened_at=excluded.last_opened_at",params![scope,key,now])?;
            Ok(())
        })
    }

    pub fn recent_file_opens(
        &self,
        profile: &str,
        scope: &str,
    ) -> Result<std::collections::BTreeMap<String, (u64, i64)>, Error> {
        self.access(profile, |conn| {
            let since = chrono::Utc::now().timestamp_millis() - 30 * 24 * 60 * 60 * 1000;
            let mut query = conn.prepare(
                "SELECT file_key,total,last_opened_at FROM desktop_organizer_usage
                WHERE scope=?1 AND last_opened_at>=?2",
            )?;
            let rows = query.query_map(params![scope, since], |r| {
                Ok((r.get(0)?, (r.get(1)?, r.get(2)?)))
            })?;
            Ok(rows.collect::<Result<_, _>>()?)
        })
    }
    pub fn create_folder(&self, profile: &str, title: &str) -> Result<String, Error> {
        let title = title.trim();
        if title.is_empty() || title.chars().count() > 100 || title.chars().any(char::is_control) {
            return Err(Error::Conflict);
        }
        self.access(profile, |conn| {
            let id = Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO desktop_virtual_folders VALUES (?1,?2)",
                params![id, title],
            )?;
            Ok(id)
        })
    }

    pub fn references(&self, profile: &str, folder: &str) -> Result<Vec<Reference>, Error> {
        self.access(profile, |conn| {
            conn.query_row(
                "SELECT 1 FROM desktop_virtual_folders WHERE id=?",
                [folder],
                |_| Ok(()),
            )
            .optional()?
            .ok_or(Error::Missing)?;
            let mut statement = conn.prepare(
                "SELECT id,title,path,file_identity,target_kind FROM desktop_virtual_references
                WHERE folder_id=? ORDER BY position,id",
            )?;
            let rows = statement.query_map([folder], |r| {
                Ok(Reference {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    path: r.get(2)?,
                    identity: r.get(3)?,
                    kind: r.get(4)?,
                })
            })?;
            Ok(rows.collect::<Result<_, _>>()?)
        })
    }

    pub fn attach(&self, profile: &str, folder: &str, reference: &Reference) -> Result<(), Error> {
        self.access(profile, |conn| {
            let position = conn.query_row("SELECT coalesce(max(position),0)+1 FROM desktop_virtual_references WHERE folder_id=?", [folder], |row| row.get::<_,i64>(0))?;
            conn.query_row("SELECT 1 FROM desktop_virtual_folders WHERE id=?", [folder], |_| Ok(())).optional()?.ok_or(Error::Missing)?;
            conn.execute("INSERT INTO desktop_virtual_references(folder_id,id,title,path,file_identity,position,target_kind)
                VALUES (?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(folder_id,path,file_identity) DO NOTHING",
                params![folder,reference.id,reference.title,reference.path,reference.identity,position,reference.kind])?;
            Ok(())
        })
    }

    pub fn remove_reference(&self, profile: &str, folder: &str, id: &str) -> Result<(), Error> {
        self.access(profile, |conn| {
            let count = conn.execute(
                "DELETE FROM desktop_virtual_references WHERE folder_id=? AND id=?",
                params![folder, id],
            )?;
            if count == 0 {
                return Err(Error::Missing);
            }
            Ok(())
        })
    }

    pub fn replace_reference(
        &self,
        profile: &str,
        folder: &str,
        id: &str,
        replacement: &Reference,
    ) -> Result<(), Error> {
        self.access(profile, |conn| {
            let updated = conn.execute(
                "UPDATE desktop_virtual_references SET title=?3,path=?4,file_identity=?5,target_kind='local'
                WHERE folder_id=?1 AND id=?2",
                params![
                    folder,
                    id,
                    replacement.title,
                    replacement.path,
                    replacement.identity
                ],
            )?;
            if updated == 0 {
                return Err(Error::Missing);
            }
            Ok(())
        })
    }

    pub fn reorder(&self, profile: &str, folder: &str, ids: &[String]) -> Result<(), Error> {
        self.access(profile, |conn| {
            let tx = conn.transaction()?;
            let count = tx.query_row("SELECT count(*) FROM desktop_virtual_references WHERE folder_id=?",[folder],|r|r.get::<_,usize>(0))?;
            if count != ids.len() || ids.iter().collect::<std::collections::HashSet<_>>().len() != count {return Err(Error::Conflict);}
            for (i,id) in ids.iter().enumerate() {
                if tx.execute("UPDATE desktop_virtual_references SET position=?3 WHERE folder_id=?1 AND id=?2",params![folder,id,i as i64])? != 1 {
                    return Err(Error::Missing);
                }
            }
            tx.commit()?;
            Ok(())
        })
    }

    pub fn delete_folder(&self, profile: &str, id: &str) -> Result<(), Error> {
        self.access(profile, |conn| {
            let tx = conn.transaction()?;
            tx.execute(
                "DELETE FROM desktop_virtual_references WHERE folder_id=?",
                [id],
            )?;
            tx.execute("DELETE FROM desktop_virtual_folders WHERE id=?", [id])?;
            tx.commit()?;
            Ok(())
        })
    }
}
