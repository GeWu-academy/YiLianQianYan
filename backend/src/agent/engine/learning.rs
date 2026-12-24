mod strategy;
mod transfer;
use crate::{db::Database, tools::skill::SkillCompatibility};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashSet},
    time::Duration,
};
use strategy::Domain;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
enum Cause {
    Access,
    Missing,
    Transient,
    Script,
    Evidence,
    Approval,
    Compile,
    Test,
    Format,
    Locked,
    Stale,
    Other,
}
impl Cause {
    fn detect(output: &str) -> Self {
        let text = output.to_ascii_lowercase();
        let has = |words: &[&str]| {
            words.iter().any(|w| {
                if w.bytes().all(|c| c.is_ascii_digit()) {
                    text.split(|c: char| !c.is_ascii_digit())
                        .any(|part| part == *w)
                } else {
                    text.contains(*w)
                }
            })
        };
        if has(&[
            "审批",
            "权限不足",
            "用户拒绝",
            "sandbox",
            "permission denied",
        ]) {
            Self::Approval
        } else if has(&[
            "stale",
            "element not available",
            "控件失效",
            "窗口已关闭",
            "目标已变化",
            "当前焦点",
            "未挂载",
            "会话已断开",
            "控件不存在",
        ]) {
            Self::Stale
        } else if has(&[
            "sharing violation",
            "being used by another process",
            "文件被占用",
            "文件已存在",
            "file exists",
            "只读文件",
        ]) {
            Self::Locked
        } else if has(&[
            "assertionerror",
            "assertion failed",
            "test result: failed",
            "tests failed",
            "断言失败",
            "测试失败",
        ]) {
            Self::Test
        } else if has(&[
            "error[e",
            "error ts",
            "modulenotfounderror",
            "compile error",
            "cannot find module",
            "编译失败",
            "importerror",
            "traceback",
            "syntaxerror",
        ]) {
            Self::Compile
        } else if has(&[
            "badzipfile",
            "invalid xml",
            "unicodeerror",
            "unicodedecodeerror",
            "格式错误",
            "表头缺失",
            "文件已损坏",
            "缺少工作表",
            "内容不符",
        ]) {
            Self::Format
        } else if has(&["401", "403", "forbidden", "登录", "unauthorized"]) {
            Self::Access
        } else if has(&[
            "404",
            "不存在",
            "not found",
            "找不到指定的文件",
            "找不到指定的路径",
            "no such file or directory",
            "os error 2)",
        ]) {
            Self::Missing
        } else if has(&[
            "timeout",
            "timed out",
            "429",
            "502",
            "503",
            "超时",
            "connection reset",
            "限流",
        ]) {
            Self::Transient
        } else if has(&[
            "fullyqualifiederrorid",
            "syntaxerror",
            "参数",
            "越界",
            "invalid argument",
        ]) {
            Self::Script
        } else if has(&["html", "解码", "空文件", "验证失败", "未核实"]) {
            Self::Evidence
        } else {
            Self::Other
        }
    }

    fn advice(self) -> &'static str {
        match self {
            Self::Approval => "权限受限。尊重拒绝，停止受限动作，不得换工具绕过审批。",
            Self::Access => {
                "访问受限。仅在用户允许替代时改选同来源公开候选。必须登录时说明需要用户操作。"
            }
            Self::Missing => "目标不存在。先查目录、索引或来源页重新定位，核对路径再执行。",
            Self::Transient => "网络暂不可用或限流。遵守重试时间，先做独立步骤，避免连续请求。",
            Self::Script => {
                "参数或脚本错误。对照工具定义修正参数，用最小只读步骤核对输入格式和边界。"
            }
            Self::Evidence => "交付证据不足。先回读已有结果，核对实际格式与内容，避免重复写入。",
            Self::Compile => "编译或运行环境错误。核对第一处异常、对应源码和项目已有依赖，定点修正后重跑原命令。",
            Self::Test => "断言或测试未通过。核对预期和实际输出，修复实现并重跑失败用例，不得放宽验收条件。",
            Self::Format => "文件结构或内容不符合目标。对照输入检查编码、列名和记录数，修复后用对应格式的读取器重新打开。",
            Self::Locked => "先核对已有文件，不覆盖已有成果。仅在允许另存时选择可用的新文件名。",
            Self::Stale => "软件状态已变化。重新观察同一目标窗口与控件，确认操作是否已生效后再决定下一步。",
            Self::Other => "核对失败步骤的前置条件，保留已完成部分，改用能直接验证目标的工具。",
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Counts {
    calls: u64,
    passed: u64,
    millis: u64,
    last_error: Option<Cause>,
}
#[derive(Default, Serialize, Deserialize)]
struct History {
    tools: BTreeMap<String, Counts>,
    paths: BTreeMap<String, u64>,
    #[serde(default)]
    repairs: BTreeMap<String, u64>,
}

// Only store normalized procedure names and counters, never model text, arguments or receipts.
fn identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub(super) struct Learner<'a> {
    db: Option<&'a Database>,
    key: Option<String>,
    history: History,
    shared: transfer::Experience,
    path: Vec<String>,
    failure: Option<(String, Cause)>,
    repeats: usize,
    presented: bool,
    image: bool,
    domain: Domain,
    attempts: BTreeMap<String, usize>,
    repairs: HashSet<String>,
    recovery: transfer::Recovery,
}

impl<'a> Learner<'a> {
    pub(super) fn new(
        db: Option<&'a Database>,
        conversation: &str,
        intent: Option<&str>,
        input: &str,
    ) -> Self {
        let text = input.to_ascii_lowercase();
        let domain = Domain::classify(intent, &text);
        let kind = if let Some(tag) = domain.tag() {
            Some(tag)
        } else if text.contains("下载") || text.contains("download") {
            Some(
                if ["图片", "张图", "壁纸", "插画", "image", "photo"]
                    .iter()
                    .any(|s| text.contains(s))
                {
                    "image-download"
                } else {
                    "download"
                },
            )
        } else {
            intent.filter(|s| identifier(s) && !matches!(*s, "chat" | "general" | "unknown"))
        };
        let key = db.zip(kind).and_then(|(db, kind)| {
            let workspace = db.conversation_workspace(conversation).ok()?;
            Some(format!(
                "agent-procedure:v1:{}:{kind}",
                workspace.as_deref().unwrap_or("")
            ))
        });
        let history = db
            .zip(key.as_ref())
            .and_then(|(db, key)| read(&db.conn(), key).ok())
            .unwrap_or_default();
        let shared = transfer::Experience::load(db, key.as_deref());
        Self {
            db,
            shared,
            key,
            history,
            path: vec![],
            failure: None,
            repeats: 0,
            presented: false,
            image: kind == Some("image-download"),
            domain,
            attempts: BTreeMap::new(),
            repairs: HashSet::new(),
            recovery: transfer::Recovery::default(),
        }
    }

    fn update(&self, change: impl FnOnce(&mut History)) -> rusqlite::Result<()> {
        let Some((db, key)) = self.db.zip(self.key.as_ref()) else {
            return Ok(());
        };
        let mut conn = db.conn();
        let tx = conn.transaction()?;
        let mut history = read(&tx, key)?;
        change(&mut history);
        let value = serde_json::to_string(&history)
            .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
        tx.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",rusqlite::params![key,value])?;
        tx.commit()
    }

    pub(super) fn observe(&mut self, tool: &str, verified: bool, output: &str, elapsed: Duration) {
        if !identifier(tool) {
            return;
        }
        let error = (!verified).then(|| Cause::detect(output));
        self.track_lookup(tool, error);
        if let Some(cause) = error {
            // If the next observation also fails, discount that transition even
            // when this turn never reaches final acceptance.
            if let Some((failed, previous)) = &self.failure {
                self.shared
                    .feedback(self.db, &format!("{failed}:{previous:?}:{tool}"), false);
            }
            let current = (tool.to_owned(), cause);
            let count = self
                .attempts
                .entry(format!("{tool}:{cause:?}"))
                .or_default();
            *count += 1;
            self.repeats = *count;
            self.failure = Some(current);
        } else {
            if let Some((failed, cause)) = self.failure.take() {
                if failed != tool
                    && !matches!(cause, Cause::Access | Cause::Approval)
                    && !(failed == "read_file"
                        && cause == Cause::Missing
                        && (tool.starts_with("software_")
                            || (tool == "glob" && self.recovery.tracking_named_file())))
                {
                    self.repairs.insert(format!("{failed}:{cause:?}:{tool}"));
                }
            }
            self.attempts
                .retain(|key, _| key.split(':').next() != Some(tool));
            if self.path.last().is_none_or(|t| t != tool) {
                self.path.push(tool.to_owned());
            }
        }
        if let Err(e) = self.update(|h| {
            let c = h.tools.entry(tool.to_owned()).or_default();
            c.calls += 1;
            c.passed += u64::from(verified);
            c.millis += elapsed.as_millis() as u64;
            if error.is_some() {
                c.last_error = error;
            }
        }) {
            tracing::warn!(%e,"tool statistics unavailable");
        }
    }

    // Only verified final delivery promotes an observed procedure. Keep it scoped
    // to this workspace and task type, without installing a global managed skill.
    pub(super) fn complete(&mut self) {
        if self.failure.is_some() || self.path.is_empty() {
            return;
        }
        // Long workflows still teach local recoveries. Never promote a truncated route.
        let route = (self.path.len() <= 12).then(|| self.path.join(" "));
        if let Err(e) = self.update(|h| {
            if let Some(route) = route {
                *h.paths.entry(route).or_default() += 1;
            }
            for key in &self.repairs {
                *h.repairs.entry(key.clone()).or_default() += 1;
            }
            while h.repairs.len() > 32 {
                if let Some(key) = h
                    .repairs
                    .iter()
                    .min_by_key(|(_, count)| **count)
                    .map(|(key, _)| key.clone())
                {
                    h.repairs.remove(&key);
                }
            }
            if h.paths.len() > 12 {
                if let Some(key) = h
                    .paths
                    .iter()
                    .min_by_key(|(_, count)| **count)
                    .map(|(k, _)| k.clone())
                {
                    h.paths.remove(&key);
                }
            }
        }) {
            tracing::warn!(%e,"procedure learning unavailable");
        }
        for key in &self.repairs {
            self.shared.feedback(self.db, key, true);
        }
        self.path.clear();
        self.repairs.clear();
        self.recovery = transfer::Recovery::default();
    }

    // Reuse only an explicitly open-ended, public search. Never replay a saved
    // command, URL or file path. Both steps must still be offered this turn.
    pub(super) fn search_first(&self, input: &str, tools: &[Value]) -> bool {
        let lower = input.to_ascii_lowercase();
        self.image
            && lower.contains("pixiv")
            && ["随便", "任意", "任选", "随机", "any image"]
                .iter()
                .any(|w| lower.contains(w))
            && ![
                "不要",
                "不许",
                "禁止",
                "不搜索",
                "不用",
                "只用",
                "离线",
                "http://",
                "https://",
            ]
            .iter()
            .any(|w| lower.contains(w))
            && self
                .history
                .paths
                .get("ai_search download_image")
                .copied()
                .unwrap_or_default()
                >= 2
            && ["ai_search", "download_image"]
                .iter()
                .all(|name| tools.iter().any(|t| t["function"]["name"] == *name))
    }

    pub(super) fn hint(&mut self, tools: &[Value]) -> Option<String> {
        if tools.is_empty() || self.presented && self.failure.is_none() {
            return None;
        }
        self.presented = true;
        let available: HashSet<String> = tools
            .iter()
            .filter_map(|v| v["function"]["name"].as_str().map(str::to_owned))
            .collect();
        let mut hints = vec![];
        if let Some(note) = self.lookup_note() {
            hints.push(note.to_owned());
        }
        if let Some((tool, cause)) = &self.failure {
            hints.push(format!("{tool} 最近失败。{}", cause.advice()));
            if self.repeats >= 2 {
                hints.push(
                    "同类失败已重复出现。停止这一方法，先比较其他授权路径，若没有则说明阻碍。"
                        .into(),
                );
            }
            if *cause == Cause::Approval {
                return Some(hints.join("\n"));
            }
        }
        if let Some(next) = self.recommend(tools) {
            hints.push(if self.failure.is_some(){
                format!("优先考虑用 {next} 核对下一步，保留已确认的结果，避免继续重复失败调用。")
            }else if let Some((_,failed,cause)) = self.preflight(tools) {
                format!("本工作区此前在 {failed} 遇到类似问题。{} 若本轮需要，先用 {next} 检查前置条件，依据当前证据决定是否执行。",cause.advice())
            }else{
                format!("同类任务已多次验证通过。若当前目标也需要，优先考虑 {next}，按本次输入重新选择参数。")
            });
        }
        if let Some(check) = self.domain.acceptance() {
            hints.push(check.to_owned());
        }
        if self.image && available.contains("download_image") {
            match self.failure.as_ref().map(|(tool,_)|tool.as_str()){
                Some("bash"|"http_request")=>hints.push("停止重复命令或探测。优先改用 download_image，保留用户指定来源，选择符合要求且可公开访问的候选，核验落盘回执。".into()),
                Some("download_image")=>hints.push("检查下载工具的失败原因，按需重新定位公开来源或修正参数。不得对相同资源原样重试。".into()),
                _=>hints.push("图片下载优先使用 download_image 并核对实际产物。".into())
            }
        }
        let mut stats = self
            .history
            .tools
            .iter()
            .filter(|(name, c)| available.contains(*name) && c.calls > 0)
            .collect::<Vec<_>>();
        stats.sort_by(|(_, a), (_, b)| {
            ((b.passed + 1) * (a.calls + 2))
                .cmp(&((a.passed + 1) * (b.calls + 2)))
                .then_with(|| (a.millis / a.calls).cmp(&(b.millis / b.calls)))
        });
        for (name, c) in stats.iter().take(4) {
            hints.push(format!(
                "同类任务 {name} 工具验证通过 {}/{} 次，平均耗时 {} ms。{}",
                c.passed,
                c.calls,
                c.millis / c.calls,
                c.last_error
                    .map(|cause| format!("曾遇到的情况及建议：{}", cause.advice()))
                    .unwrap_or_default()
            ));
        }
        if let Some((path, count)) = self
            .history
            .paths
            .iter()
            .filter(|(path, count)| {
                **count >= 2
                    && path.split_whitespace().all(|t| {
                        identifier(t)
                            && available.contains(t)
                            && !self.failure.as_ref().is_some_and(|(failed, _)| failed == t)
                    })
            })
            .max_by_key(|(_, count)| **count)
        {
            let skill = format!(
                "---\nname: learned-procedure\ndescription: 同类目标已交付 {count} 次的参考流程\nrequired-tools: {path}\n---\n按需参考 {}。先核对已有结果，按当前授权和目标重新选择参数，逐步检查产物，禁止重放已有副作用。",
                path.replace(' ', " → ")
            );
            if SkillCompatibility::inspect(&skill, &available).runtime_ready {
                hints.push(skill);
            }
        }
        (!hints.is_empty()).then(|| hints.join("\n"))
    }
}

fn read(conn: &rusqlite::Connection, key: &str) -> rusqlite::Result<History> {
    let json = conn
        .query_row("SELECT value FROM settings WHERE key=?1", [key], |r| {
            r.get::<_, String>(0)
        })
        .optional()?;
    json.map(|s| {
        serde_json::from_str(&s).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
        })
    })
    .transpose()
    .map(Option::unwrap_or_default)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn diagnoses_and_redirects_only_to_offered_tools() {
        assert_eq!(Cause::detect("图片 1234034 解码失败"), Cause::Evidence);
        let mut l = Learner::new(None, "id", None, "下载一张图");
        let tools = [json!({"function":{"name":"download_image"}})];
        l.observe("bash", false, "CODE 403", Duration::ZERO);
        let hint = l.hint(&tools).unwrap();
        assert!(hint.contains("访问受限") && hint.contains("改用 download_image"));
        l.observe("bash", false, "403 forbidden", Duration::ZERO);
        let hint = l.hint(&[json!({"function":{"name":"bash"}})]).unwrap();
        assert!(hint.contains("重复") && !hint.contains("download_image"));
        l.observe("bash", false, "审批拒绝", Duration::ZERO);
        assert!(!l.hint(&tools).unwrap().contains("download_image"));
    }

    #[test]
    fn only_repeated_verified_delivery_promotes_a_compatible_procedure() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let tools = [
            json!({"function":{"name":"ai_search"}}),
            json!({"function":{"name":"download_image"}}),
        ];
        for n in 0..2 {
            let mut l = Learner::new(Some(&db), &format!("turn{n}"), None, "下载一张图");
            assert!(!l.hint(&tools).unwrap().contains("learned-procedure"));
            l.observe(
                "ai_search",
                true,
                "private output",
                Duration::from_millis(25),
            );
            l.observe(
                "download_image",
                true,
                "private path",
                Duration::from_millis(40),
            );
            l.complete();
        }
        let mut l = Learner::new(Some(&db), "third", None, "下载一张图");
        assert!(l.search_first("去pixiv下载一张图，随便哪个都行", &tools));
        assert!(!l.search_first("去pixiv下载一张图，随便哪个都行", &tools[..1]));
        assert!(!l.search_first("去pixiv下载一张图，不要搜索，随便哪个都行", &tools));
        assert!(!l.search_first("去pixiv下载作品12345", &tools));
        let hint = l.hint(&tools).unwrap();
        assert!(
            hint.contains("learned-procedure")
                && hint.contains("ai_search → download_image")
                && hint.contains("2/2")
                && hint.contains("40 ms")
        );
        assert!(!serde_json::to_string(&l.history)
            .unwrap()
            .contains("private"));
        let mut limited = Learner::new(Some(&db), "fourth", None, "下载一张图");
        assert!(!limited
            .hint(&tools[..1])
            .unwrap()
            .contains("learned-procedure"));
    }
}
