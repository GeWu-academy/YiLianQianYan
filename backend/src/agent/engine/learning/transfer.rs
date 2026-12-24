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
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Duration;

    #[test]
    fn reconciliation_needs_a_completed_turn_and_is_reversible() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let next = || Learner::new(Some(&db), "new", Some("file_write"), "");
        let mut l = Learner::new(Some(&db), "initial", Some("file_write"), "");
        l.observe("read_file", true, "", Duration::ZERO);
        l.learned_reconciliation();
        assert!(!next().prefers_reconciliation());
        l.observe("write_file", true, "", Duration::ZERO);
        l.complete();
        assert!(next().prefers_reconciliation());
        next().reconciliation_missed();
        assert!(!next().prefers_reconciliation());
    }
    #[test]
    fn long_turn_credits_verified_lookup_even_with_interleaved_observations() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let tools = ["read_file", "glob"].map(|name| json!({"function":{"name":name}}));
        let replay = || Learner::new(Some(&db), "another", Some("code_run"), "");
        let mut l = Learner::new(Some(&db), "training", Some("cooperate_input"), "");
        for _ in 0..8 {
            l.observe("software_sessions", true, "", Duration::ZERO);
            l.observe("software_observe", true, "", Duration::ZERO);
        }
        l.observe_call(
            &json!({"path":"source.yaml"}),
            "read_file",
            false,
            "file not found",
            Duration::ZERO,
        );
        l.observe("software_observe", true, "", Duration::ZERO);
        l.observe_listing(
            &json!({"pattern":"**/source.yaml"}),
            true,
            "folder/source.yaml",
        );
        l.observe("glob", true, "", Duration::ZERO);
        l.observe_call(
            &json!({"path":"folder/source.yaml"}),
            "read_file",
            true,
            "",
            Duration::ZERO,
        );
        assert_eq!(replay().locate_input("读取 fresh.json", &tools), None);
        l.complete();
        assert_eq!(
            replay().locate_input("读取 fresh.json", &tools).as_deref(),
            Some("**/fresh.json")
        );
        for intent in ["file_read", "file_write", "cooperate_input"] {
            let mut next = Learner::new(Some(&db), "other", Some(intent), "");
            assert_eq!(
                next.locate_input("读取 计划.txt", &tools).as_deref(),
                Some("**/计划.txt")
            );
        }
        assert!(replay().history.paths.is_empty());
        assert!(!serde_json::to_string(&replay().shared.events)
            .unwrap()
            .contains("source.yaml"));
    }

    #[test]
    fn proven_lookup_binds_unique_fresh_paths_once_and_reverses_after_ineffective_search() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let tools = ["read_file", "glob"].map(|n| json!({"function":{"name":n}}));
        let mut source = Learner::new(Some(&db), "seed", Some("cooperate_input"), "");
        source.observe_call(
            &json!({"path":"first.txt"}),
            "read_file",
            false,
            "file not found",
            Duration::ZERO,
        );
        source.observe_listing(&json!({"pattern":"**/first.txt"}), true, "deep/first.txt");
        source.observe_call(
            &json!({"pattern":"**/first.txt"}),
            "glob",
            true,
            "",
            Duration::ZERO,
        );
        source.observe_call(
            &json!({"path":"deep/first.txt"}),
            "read_file",
            true,
            "",
            Duration::ZERO,
        );
        source.complete();
        let replay = || Learner::new(Some(&db), "new", Some("file_read"), "");
        let request = "读取 “附件 01.ini”，再回答";
        let plan=json!([{"op":"read_file","target":"参考 02.log"},{"op":"select","app":"destination","target":"$1"}]).to_string();
        assert_eq!(
            replay()
                .locate_plan_input("按参考 02.log 中的数据调整目标", &plan, &tools)
                .as_deref(),
            Some("**/参考 02.log")
        );
        assert!(replay()
            .locate_plan_input("按已知结果调整目标", &plan, &tools)
            .is_none());
        assert!(replay()
            .locate_plan_input("按 sub/参考 02.log 调整目标", &plan, &tools)
            .is_none());
        let mut now = replay();
        let pattern = now.locate_input(request, &tools).unwrap();
        assert_eq!(pattern, "**/附件 01.ini");
        let args = json!({"pattern":pattern});
        now.observe_listing(&args, true, "incoming/topic/附件 01.ini");
        assert_eq!(
            now.take_located_read(&tools),
            Some(json!({"path":"incoming/topic/附件 01.ini"}))
        );
        assert!(now.take_located_read(&tools).is_none());
        let mut restricted = replay();
        restricted.locate_input(request, &tools).unwrap();
        restricted.observe_listing(&args, true, "incoming/topic/附件 01.ini");
        assert!(restricted.take_located_read(&tools[1..]).is_none());
        let mut ambiguous = replay();
        ambiguous.locate_input(request, &tools).unwrap();
        ambiguous.observe_listing(&args, true, "a/附件 01.ini\nb/附件 01.ini");
        assert!(ambiguous.take_located_read(&tools).is_none());
        assert!(ambiguous.locate_input(request, &tools).is_none());
        let mut failed = replay();
        failed.locate_input(request, &tools).unwrap();
        failed.observe_listing(&args, true, "未找到匹配项");
        assert!(failed.take_located_read(&tools).is_none());
        assert!(replay().locate_input(request, &tools).is_none());
        let events = serde_json::to_string(&replay().shared.events).unwrap();
        assert!(!events.contains("附件") && !events.contains("first.txt"));
    }

    #[test]
    fn unrelated_glob_never_counts_as_a_successful_location() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        for _ in 0..3 {
            let mut l = Learner::new(Some(&db), "training", Some("file_read"), "");
            l.observe_call(
                &json!({"path":"first.tsv"}),
                "read_file",
                false,
                "file not found",
                Duration::ZERO,
            );
            let args = json!({"pattern":"**/*.md"});
            l.observe_listing(&args, true, "notes/report.md");
            l.observe_call(&args, "glob", true, "", Duration::ZERO);
            l.observe_call(
                &json!({"path":"deep/first.tsv"}),
                "read_file",
                true,
                "",
                Duration::ZERO,
            );
            l.complete();
        }
        let l = Learner::new(Some(&db), "new", Some("file_read"), "");
        assert_eq!(l.shared.score("located_input", Cause::Missing, "glob"), 0);
        assert_eq!(l.shared.score("read_file", Cause::Missing, "glob"), 0);
    }

    #[test]
    fn unrelated_read_does_not_promote_one_shot_preflight() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let mut l = Learner::new(Some(&db), "training", Some("file_read"), "");
        l.observe_call(
            &json!({"path":"lost.toml"}),
            "read_file",
            false,
            "file not found",
            Duration::ZERO,
        );
        l.observe("glob", true, "", Duration::ZERO);
        l.observe_call(
            &json!({"path":"notes.md"}),
            "read_file",
            true,
            "",
            Duration::ZERO,
        );
        l.complete();
        assert_eq!(l.shared.score("located_input", Cause::Missing, "glob"), 0);
    }

    #[test]
    fn window_repair_requires_same_session_and_final_acceptance() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let current = || Learner::new(Some(&db), "another", Some("cooperate_output"), "");
        let mut l = Learner::new(Some(&db), "training", Some("cooperate_both"), "");
        let proof = |sid: &str, controls: Value| json!({"state":"verified","verification_scope":"software_window_interaction","software":{"observation":{"target":{"session_id":sid},"controls":controls}}});
        l.observe("software_observe", true, "", Duration::ZERO);
        l.observe_window(&json!({"query":"@selected"}), &proof("first", json!([])));
        l.observe_window(&json!({}), &proof("second", json!([{"name":"private"}])));
        l.field_recovered("second");
        assert!(l.repairs.is_empty());
        l.observe_window(&json!({}), &proof("first", json!([{"name":"private"}])));
        l.field_recovered("first");
        assert!(!current().prefers_field_scan());
        l.complete();
        assert!(current().prefers_field_scan());
        assert!(!serde_json::to_string(&current().shared.events)
            .unwrap()
            .contains("private"));
        assert!(!Learner::new(Some(&db), "x", Some("code_run"), "").prefers_field_scan());
        current().field_scan_missed();
        assert!(!current().prefers_field_scan());
    }

    #[test]
    fn transfers_between_domains_and_reverses_after_negative_feedback() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let pool = ["edit_file", "read_file", "glob"].map(|n| json!({"function":{"name":n}}));
        for _ in 0..2 {
            let mut sheet = Learner::new(Some(&db), "a", None, "制作表格");
            sheet.observe("edit_file", false, "用户私密路径 not found", Duration::ZERO);
            sheet.observe("read_file", true, "私人内容", Duration::ZERO);
            sheet.observe("edit_file", true, "", Duration::ZERO);
            sheet.complete();
        }
        let mut code = Learner::new(Some(&db), "b", None, "修复代码");
        assert!(code.history.paths.is_empty());
        assert_eq!(code.recommend(&pool), Some("read_file"));
        assert!(code.hint(&pool).unwrap().contains("本工作区"));
        assert_eq!(code.recommend(&pool[1..]), None);
        assert_eq!(code.recommend(&pool[..1]), None);
        let json = serde_json::to_string(&code.shared.events).unwrap();
        assert!(!json.contains("私"));
        code.observe("edit_file", false, "not found", Duration::ZERO);
        assert_eq!(code.recommend(&pool), Some("read_file"));
        code.observe("read_file", false, "file not found", Duration::ZERO);
        let mut doc = Learner::new(Some(&db), "c", None, "生成文档");
        assert_eq!(doc.recommend(&pool), None);
        doc.observe("edit_file", false, "not found", Duration::ZERO);
        assert_eq!(doc.recommend(&pool), Some("glob"));
    }

    #[test]
    fn expiry_and_unverified_actions_do_not_bias_later_turns() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let mut l = Learner::new(Some(&db), "a", None, "生成文档");
        l.observe("edit_file", false, "file not found", Duration::ZERO);
        l.observe("glob", true, "", Duration::ZERO);
        assert!(l.shared.events.is_empty());
        l.complete();
        assert_eq!(l.shared.score("edit_file", Cause::Missing, "glob"), 1000);
        l.shared.events[0].at -= 14 * 86400;
        assert_eq!(l.shared.score("edit_file", Cause::Missing, "glob"), 500);
        l.shared.events[0].at -= 90 * 86400;
        assert_eq!(l.shared.score("edit_file", Cause::Missing, "glob"), 0);
    }
}

#[cfg(test)]
mod binding_tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn bind_only_explicit_source_names_and_only_after_accepted_recovery() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let tools = ["read_file", "glob"].map(|n| json!({"function":{"name":n}}));
        let mut l = Learner::new(Some(&db), "a", None, "创建表格");
        for _ in 0..2 {
            l.observe(
                "read_file",
                false,
                "系统找不到指定的文件。",
                std::time::Duration::ZERO,
            );
            l.observe("glob", true, "some-file", std::time::Duration::ZERO);
            l.complete();
        }
        let mut next = Learner::new(Some(&db), "b", Some("code_run"), "运行脚本");
        assert_eq!(
            next.locate_input("读取 data.json，运行脚本", &tools)
                .as_deref(),
            Some("**/data.json")
        );
        for input in [
            "生成 data.json",
            "读取 ../data.json",
            "读取 a.json.bak",
            "读取 a.json，不要搜索",
            "第一步读取 a.json",
        ] {
            assert_eq!(next.locate_input(input, &tools), None);
        }
        assert_eq!(next.locate_input("读取 a.json", &tools[..1]), None);
    }
}
