use super::{
    configured_search_endpoint, search_configured, SearchError, SearchFailureKind, SearchRequest,
    SearchResponse,
};
use crate::{
    db::Database,
    integrations::secret::{SecretRef, SecretStore},
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{sync::Arc, time::Duration};

#[cfg(test)]
#[path = "routing_tests.rs"]
mod tests;

const KEY: &str = "search.saved_providers.v1";

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Target {
    pub provider: String,
    pub base_url: String,
    pub key: Option<SecretRef>,
}
impl Target {
    pub fn endpoint(&self) -> Result<(String, &'static str), SearchError> {
        configured_search_endpoint(&self.provider, &self.base_url)
    }
    pub fn official(&self) -> bool {
        matches!(
            (self.provider.as_str(), self.base_url.trim_end_matches('/')),
            ("anysearch", "https://api.anysearch.com")
                | ("deepseek", "https://api.deepseek.com/v1")
                | ("tavily", "https://api.tavily.com")
                | ("brave", "https://api.search.brave.com")
                | ("bocha", "https://api.bochaai.com" | "https://api.bocha.cn")
        )
    }
}

// The existing singleton remains the primary. Store only endpoint metadata and
// credential references for providers explicitly saved in search settings.
#[derive(Serialize, Deserialize)]
pub(crate) struct SearchPool {
    pub auto_switch: bool,
    pub targets: Vec<Target>,
}
impl SearchPool {
    fn read(conn: &rusqlite::Connection) -> rusqlite::Result<Self> {
        let raw: Option<String> = conn
            .query_row("SELECT value FROM settings WHERE key=?1", [KEY], |row| {
                row.get(0)
            })
            .optional()?;
        let mut pool = match raw {
            None => Self {
                auto_switch: true,
                targets: Vec::new(),
            },
            Some(s) => serde_json::from_str::<Self>(&s).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    0,
                    rusqlite::types::Type::Text,
                    Box::new(e),
                )
            })?,
        };
        let (provider, base_url, key) = Database::cloud_search_config_on(conn)?;
        pool.targets.retain(|t| t.provider != provider);
        pool.targets.insert(
            0,
            Target {
                provider,
                base_url,
                key,
            },
        );
        Ok(pool)
    }

    pub fn load(db: &Database) -> rusqlite::Result<Self> {
        Self::read(&db.conn())
    }

    pub fn save(
        db: &Database,
        provider: &str,
        base: &str,
        key: Option<&SecretRef>,
        auto_switch: Option<bool>,
    ) -> Result<(), String> {
        let mut conn = db.conn();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut pool = Self::read(&tx).map_err(|e| e.to_string())?;
        if let Some(enabled) = auto_switch {
            pool.auto_switch = enabled;
        }
        pool.targets
            .retain(|t| t.provider != provider && t.key.is_some());
        let saved = serde_json::to_string(&pool).map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT OR REPLACE INTO settings(key,value) VALUES(?1,?2)",
            params![KEY, saved],
        )
        .map_err(|e| e.to_string())?;
        let secret = key
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| e.to_string())?;
        tx.execute("INSERT INTO cloud_search_config(singleton,provider,base_url,api_key_ref_json,updated_at) VALUES(1,?1,?2,?3,?4) ON CONFLICT(singleton) DO UPDATE SET provider=excluded.provider,base_url=excluded.base_url,api_key_ref_json=excluded.api_key_ref_json,updated_at=excluded.updated_at",params![provider,base,secret,chrono::Utc::now().timestamp_millis()]).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn enabled(mut self) -> Self {
        if !self.auto_switch {
            self.targets.truncate(1);
        }
        self
    }
    pub async fn search(
        &self,
        store: Arc<dyn SecretStore>,
        request: SearchRequest,
    ) -> Result<SearchResponse, SearchError> {
        self.run(store, request, Duration::from_secs(7)).await
    }
    async fn run(
        &self,
        store: Arc<dyn SecretStore>,
        request: SearchRequest,
        per_try: Duration,
    ) -> Result<SearchResponse, SearchError> {
        let unavailable = || SearchError {
            kind: SearchFailureKind::Unavailable,
            status: None,
        };
        let start = tokio::time::Instant::now();
        let mut last = unavailable();
        let mut attempts = Vec::new();
        let mut empty = None;
        for target in self.targets.iter().take(if self.auto_switch {
            self.targets.len()
        } else {
            1
        }) {
            let time = if self.auto_switch && self.targets.len() > 1 {
                per_try.min(Duration::from_secs(24).saturating_sub(start.elapsed()))
            } else {
                Duration::from_secs(30)
            };
            if time.is_zero() {
                break;
            }
            attempts.push(target.provider.clone());
            let task = search_configured(
                &target.provider,
                target.base_url.clone(),
                store.clone(),
                target.key.clone(),
                request.clone(),
            );
            match tokio::time::timeout(time, task)
                .await
                .unwrap_or_else(|_| Err(unavailable()))
            {
                Ok(mut response) => {
                    response.attempts = attempts.clone();
                    if !response.results.is_empty() {
                        return Ok(response);
                    }
                    empty = Some(response);
                }
                Err(e) if e.kind == SearchFailureKind::InvalidRequest && e.status.is_some() => {
                    return Err(e)
                }
                Err(e) => last = e,
            }
        }
        if let Some(mut response) = empty {
            response.attempts = attempts;
            return Ok(response);
        }
        Err(last)
    }
}
