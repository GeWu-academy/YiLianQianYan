//! Workspace-local transfer of verified recoveries. Only advisory read actions
//! can be transferred. The model must bind arguments to the new request.
use super::{identifier, Cause, Database, Domain, Learner, Value};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
struct Event {
    at: i64,
    failed: String,
    cause: Cause,
    next: String,
    accepted: bool,
}

fn observation(name: &str) -> bool {
    matches!(
        name,
        "read_file" | "glob" | "grep" | "software_sessions" | "software_observe"
    )
}

#[derive(Default)]
pub(super) struct Experience {
    key: Option<String>,
    events: Vec<Event>,
}

fn read(conn: &rusqlite::Connection, key: &str) -> rusqlite::Result<Vec<Event>> {
    let value: Option<String> = conn
        .query_row("SELECT value FROM settings WHERE key=?1", [key], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(value
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default())
}

impl Experience {
    pub(super) fn load(db: Option<&Database>, domain_key: Option<&str>) -> Self {
        let key = domain_key
            .and_then(|k| k.rsplit_once(':'))
            .map(|(workspace, _)| format!("{workspace}:@recoveries"));
        let events = db
            .zip(key.as_deref())
            .and_then(|(db, k)| read(&db.conn(), k).ok())
            .unwrap_or_default();
        Self { key, events }
    }

    pub(super) fn feedback(&mut self, db: Option<&Database>, transition: &str, accepted: bool) {
        let Some((db, key)) = db.zip(self.key.as_deref()) else {
            return;
        };
        let mut fields = transition.split(':');
        let (Some(failed), Some(tag), Some(next)) = (fields.next(), fields.next(), fields.next())
        else {
            return;
        };
        let Ok(cause) = serde_json::from_value::<Cause>(Value::String(tag.into())) else {
            return;
        };
        if failed == next
            || !identifier(failed)
            || !observation(next)
            || matches!(cause, Cause::Access | Cause::Approval | Cause::Other)
        {
            return;
        }
        let result = (|| -> rusqlite::Result<Vec<Event>> {
            let mut conn = db.conn();
            let tx = conn.transaction()?;
            let mut events = read(&tx, key)?;
            let at = chrono::Utc::now().timestamp();
            events.retain(|e| at - e.at < 90 * 86400);
            events.push(Event {
                failed: failed.into(),
                cause,
                next: next.into(),
                accepted,
                at,
            });
            events.drain(..events.len().saturating_sub(64));
            let value = serde_json::to_string(&events)
                .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
            tx.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",rusqlite::params![key,value])?;
            tx.commit()?;
            Ok(events)
        })();
        match result {
            Ok(events) => self.events = events,
            Err(e) => tracing::warn!(%e,"cannot record recovery feedback"),
        }
    }

    // Half-life of 14 days. Each unsuccessful follow-up offsets two previous
    // successes, so a strategy can fall out of use without waiting for expiry.
    pub(super) fn score(&self, failed: &str, cause: Cause, next: &str) -> i64 {
        let now = chrono::Utc::now().timestamp();
        self.events
            .iter()
            .filter(|e| e.failed == failed && e.cause == cause && e.next == next)
            .map(|e| {
                let age = now.saturating_sub(e.at).max(0);
                if age >= 90 * 86400 {
                    return 0;
                }
                let weight = (1000.0 * 2f64.powf(-(age as f64) / (14.0 * 86400.0))).round() as i64;
                if e.accepted {
                    weight
                } else {
                    -2 * weight
                }
            })
            .sum()
    }
}

// These keys describe read-only diagnostics, not tools to expose or execute.
const FIELD_SCAN: &str = "empty_selection:Evidence:software_observe";
const LOCATED: &str = "located_input:Missing:glob";
const RECONCILE: &str = "report_mismatch:Evidence:read_file";

#[derive(Default)]
pub(super) struct Recovery {
    // Current-turn evidence only. A successful glob call with an empty result
    // is not evidence that the missing file was found.
    predicted: Option<String>,
    next_read: Option<String>,
    located_paths: Vec<String>,
    lookup_note: Option<&'static str>,
    lookup_failed: bool,
    missing_basename: Option<String>,
    missing: bool,
    located: bool,
    // Ephemeral session binding. The workspace history never receives window ids.
    empty_selection: Option<String>,
    field_scan: Option<String>,
}

impl Recovery {
    pub(super) fn ineffective_lookup(&self) -> bool {
        self.lookup_failed
    }

    pub(super) fn tracking_named_file(&self) -> bool {
        self.missing_basename.is_some()
    }
}

impl Learner<'_> {
    pub(in crate::agent::engine) fn prefers_reconciliation(&self) -> bool {
        self.shared
            .score("report_mismatch", Cause::Evidence, "read_file")
            > 0
    }
    pub(in crate::agent::engine) fn learned_reconciliation(&mut self) {
        self.repairs.insert(RECONCILE.to_owned());
    }
    pub(in crate::agent::engine) fn reconciliation_missed(&mut self) {
        self.shared.feedback(self.db, RECONCILE, false);
    }
    pub(in crate::agent::engine) fn observe_listing(
        &mut self,
        args: &Value,
        verified: bool,
        output: &str,
    ) {
        let predicted = self.recovery.predicted.as_deref().filter(|name| {
            args["pattern"].as_str().and_then(|p| p.strip_prefix("**/")) == Some(*name)
        });
        let Some(wanted) = predicted.or(self.recovery.missing_basename.as_deref()) else {
            return;
        };
        let listing = output.lines().take(201).collect::<Vec<_>>();
        let matches = listing
            .iter()
            .copied()
            .filter(|line| {
                line.rsplit(['/', '\\'])
                    .next()
                    .is_some_and(|leaf| leaf.eq_ignore_ascii_case(wanted))
            })
            .collect::<Vec<_>>();
        self.recovery.located_paths = if verified {
            matches
                .iter()
                .map(|s| s.replace('\\', "/").to_ascii_lowercase())
                .collect()
        } else {
            vec![]
        };
        if predicted.is_none() {
            return;
        }
        self.recovery.predicted = None;
        if verified && listing.len() == 1 && matches.len() == 1 && !matches[0].contains('\0') {
            self.recovery.next_read = Some(matches[0].to_owned());
            self.recovery.lookup_note=Some("已定位唯一匹配的输入。复用本轮定位及读取回执，勿重复检索。源文件所在目录不改变用户指定的输出位置。");
        } else {
            self.recovery.lookup_failed = true;
            self.recovery.lookup_note=Some("本轮预检未定位唯一输入。避免原样重复搜索；按用户已有的目录、版本等限制缩小范围，无法区分则询问。");
            if !verified || matches.is_empty() {
                self.shared.feedback(self.db, LOCATED, false);
            }
        }
    }

    pub(in crate::agent::engine) fn take_located_read(&mut self, tools: &[Value]) -> Option<Value> {
        let path = self.recovery.next_read.take()?;
        tools
            .iter()
            .any(|v| v["function"]["name"] == "read_file")
            .then(|| serde_json::json!({"path":path}))
    }

    pub(super) fn lookup_note(&mut self) -> Option<&'static str> {
        self.recovery.lookup_note.take()
    }

    pub(in crate::agent::engine) fn observe_call(
        &mut self,
        args: &Value,
        tool: &str,
        verified: bool,
        output: &str,
        elapsed: std::time::Duration,
    ) {
        if tool == "read_file" {
            self.recovery.next_read = None;
            if !verified && self.recovery.lookup_note.is_some() && !self.recovery.lookup_failed {
                self.recovery.lookup_note = None;
                self.recovery.lookup_failed = true;
                self.shared.feedback(self.db, LOCATED, false);
            }
            let basename = args["path"]
                .as_str()
                .and_then(|s| s.rsplit(['/', '\\']).next())
                .filter(|s| !s.is_empty())
                .map(str::to_ascii_lowercase);
            if verified {
                let actual = args["path"]
                    .as_str()
                    .unwrap_or_default()
                    .replace('\\', "/")
                    .to_ascii_lowercase();
                self.recovery.located &= basename.is_some()
                    && basename == self.recovery.missing_basename
                    && self.recovery.located_paths.iter().any(|p| {
                        p == &actual
                            || (!actual.is_empty()
                                && !actual.starts_with('/')
                                && p.ends_with(&format!("/{actual}")))
                    });
            }
            self.recovery.located_paths.clear();
            self.recovery.missing_basename = if verified { None } else { basename };
        }
        self.observe(tool, verified, output, elapsed);
    }
    pub(super) fn track_lookup(&mut self, tool: &str, error: Option<Cause>) {
        match (tool, error) {
            ("read_file", Some(Cause::Missing)) => {
                self.recovery.missing = true;
                self.recovery.located = false;
            }
            ("glob", None) if self.recovery.missing => self.recovery.located = true,
            ("read_file", None) => {
                if self.recovery.located {
                    self.repairs.insert(LOCATED.to_owned());
                    self.repairs.insert("read_file:Missing:glob".to_owned());
                }
                self.recovery.missing = false;
                self.recovery.located = false;
            }
            ("glob", Some(_))
            | ("read_file", Some(_))
            | ("write_file" | "edit_file" | "bash", _) => {
                self.recovery.missing = false;
                self.recovery.located = false;
            }
            _ => {}
        }
    }

    pub(in crate::agent::engine) fn observe_window(&mut self, args: &Value, proof: &Value) {
        let obs = &proof["software"]["observation"];
        let (Some(session), Some(controls)) = (
            obs["target"]["session_id"].as_str(),
            obs["controls"].as_array(),
        ) else {
            return;
        };
        if proof["state"] != "verified"
            || proof["verification_scope"] != "software_window_interaction"
        {
            return;
        }
        self.recovery.field_scan = None;
        if args["query"] == "@selected" {
            self.recovery.empty_selection =
                (!controls.iter().any(|c| c["selected"] == true)).then(|| session.to_owned());
        } else if args["query"].as_str().is_none_or(str::is_empty)
            && self.recovery.empty_selection.as_deref() == Some(session)
            && !controls.is_empty()
        {
            self.recovery.field_scan = Some(session.to_owned());
        }
    }

    pub(in crate::agent::engine) fn field_recovered(&mut self, session_id: &str) {
        if self.recovery.field_scan.as_deref() == Some(session_id) {
            self.repairs.insert(FIELD_SCAN.to_owned());
            self.recovery.empty_selection = None;
            self.recovery.field_scan = None;
        }
    }

    pub(in crate::agent::engine) fn prefers_field_scan(&self) -> bool {
        self.domain == Domain::Desktop
            && self
                .shared
                .score("empty_selection", Cause::Evidence, "software_observe")
                > 0
    }

    pub(in crate::agent::engine) fn field_scan_missed(&mut self) {
        if self.prefers_field_scan() {
            self.shared.feedback(self.db, FIELD_SCAN, false);
        }
    }

    /// Bind a proven lookup to a *current* input, never a filename from history.
    /// Explicit directories, method restrictions and output-only requests stay with the planner.
    pub(in crate::agent::engine) fn locate_input(
        &mut self,
        input: &str,
        tools: &[Value],
    ) -> Option<String> {
        self.lookup_pattern(input, tools, None)
    }

    /// The planner has already disambiguated input and output roles. Use the
    /// grounded first operand, regardless of how the request describes reading.
    pub(in crate::agent::engine) fn locate_plan_input(
        &mut self,
        input: &str,
        plan: &str,
        tools: &[Value],
    ) -> Option<String> {
        let stages: Value = serde_json::from_str(plan).ok()?;
        let first = stages.as_array()?.first()?;
        if first["op"] != "read_file" {
            return None;
        }
        let source = first["target"].as_str()?;
        if !input.match_indices(source).any(|(i, _)| {
            !input[..i].ends_with(['/', '\\', ':'])
                && !input[i + source.len()..].starts_with(['/', '\\', '.'])
        }) {
            return None;
        }
        self.lookup_pattern(input, tools, Some(source))
    }

    fn lookup_pattern(
        &mut self,
        input: &str,
        tools: &[Value],
        source: Option<&str>,
    ) -> Option<String> {
        if self.recovery.lookup_failed
            || self.recovery.predicted.is_some()
            || self.recovery.next_read.is_some()
            || !matches!(
                self.preflight(tools),
                Some(("glob", "read_file", Cause::Missing))
            )
        {
            return None;
        }
        let text = input.to_lowercase();
        if [
            "不要",
            "禁止",
            "不许",
            "只用",
            "仅用",
            "不用",
            "无需",
            "不能",
            "先用",
            "第一步",
            "先直接",
            "只读根目录",
            "不搜索",
            "do not",
            "don't",
            "only ",
            "first ",
            "http://",
            "https://",
        ]
        .iter()
        .any(|w| text.contains(w))
        {
            return None;
        }
        let name = if let Some(name) = source {
            if !regex::Regex::new(r"(?i)^[\p{L}0-9_][\p{L}0-9_ .-]*\.[a-z0-9]{1,12}$")
                .ok()?
                .is_match(name)
            {
                return None;
            }
            name
        } else {
            let re=regex::Regex::new(r#"(?i)(?:读取|读入|导入|加载|read\s+|load\s+|import\s+)\s*(?:[`"“'「]([\p{L}0-9_][\p{L}0-9_ .-]*\.[a-z0-9]{1,12})[`"”'」]|([\p{L}0-9_][\p{L}0-9_-]*\.[a-z0-9]{1,12})(?:$|[\s，。,;；]))"#).ok()?;
            let captures = re.captures(input)?;
            captures.get(1).or_else(|| captures.get(2))?.as_str()
        };
        if name.contains("..") || name.chars().count() > 163 {
            return None;
        }
        self.recovery.predicted = Some(name.to_owned());
        Some(format!("**/{name}"))
    }

    fn proven_lookup(&self, tools: &[Value]) -> bool {
        (self.domain != Domain::Other
            || self
                .key
                .as_deref()
                .is_some_and(|k| k.ends_with(":file_read") || k.ends_with(":file_write")))
            && self.shared.score("located_input", Cause::Missing, "glob") > 0
            && self.shared.score("read_file", Cause::Missing, "glob") > 0
            && ["glob", "read_file"]
                .iter()
                .all(|&name| tools.iter().any(|v| v["function"]["name"] == name))
    }

    pub(super) fn preflight<'t>(&self, tools: &'t [Value]) -> Option<(&'t str, &str, Cause)> {
        let offered = |name: &str| {
            tools
                .iter()
                .filter_map(|v| v["function"]["name"].as_str())
                .find(|n| *n == name)
        };
        if self.proven_lookup(tools) {
            return Some((offered("glob")?, "read_file", Cause::Missing));
        }
        self.shared
            .events
            .iter()
            .filter_map(|e| {
                let compatible = match e.cause {
                    Cause::Stale => self.domain == Domain::Desktop,
                    Cause::Test | Cause::Compile | Cause::Script => self.domain == Domain::Program,
                    Cause::Format | Cause::Locked | Cause::Missing | Cause::Evidence => matches!(
                        self.domain,
                        Domain::Program | Domain::Sheet | Domain::Document
                    ),
                    _ => false,
                };
                if e.failed == "read_file"
                    && e.cause == Cause::Missing
                    && e.next == "glob"
                    && (self.recovery.lookup_failed
                        || self
                            .shared
                            .events
                            .iter()
                            .any(|x| x.failed == "located_input"))
                {
                    return None;
                }
                if !compatible || !e.accepted || !observation(&e.next) || !identifier(&e.failed) {
                    return None;
                }
                offered(&e.failed)?;
                let next = offered(&e.next)?;
                let score = self.shared.score(&e.failed, e.cause, next);
                (score > 1000).then_some((score, next, e.failed.as_str(), e.cause))
            })
            .max_by_key(|v| v.0)
            .map(|(_, n, f, c)| (n, f, c))
    }
}

#[cfg(test)]
#[path = "transfer/tests.rs"]
mod tests;

#[cfg(test)]
#[path = "transfer/binding_tests.rs"]
mod binding_tests;
