//! Tool ordering is advisory: do not add tools or replay saved arguments.
use super::{identifier, Cause, Learner, Value};

#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub(super) enum Domain {
    Program,
    Document,
    Sheet,
    Desktop,
    Other,
}

impl Domain {
    pub(super) fn classify(intent: Option<&str>, text: &str) -> Self {
        let has = |patterns: &[&str]| patterns.iter().any(|p| text.contains(p));
        if intent == Some("image_download") {
            return Self::Other;
        }
        if matches!(
            intent,
            Some(
                "cooperate"
                    | "cooperate_both"
                    | "cooperate_input"
                    | "cooperate_output"
                    | "cooperate_history"
                    | "software_control"
                    | "desktop_launch"
                    | "desktop_capture"
                    | "desktop_action"
            )
        ) || has(&[
            "挂载",
            "软件操作",
            "目标窗口",
            "当前窗口",
            "打开记事本",
            "打开计算器",
            "启动应用",
            "桌面截图",
            "notepad",
            "calculator",
        ]) {
            return Self::Desktop;
        }
        if intent == Some("code_run")
            || has(&[
                "脚本",
                "编译",
                "单元测试",
                "运行测试",
                "修复代码",
                "python",
                ".py",
                ".rs",
                ".ps1",
                "cargo test",
                "npm run",
                "代码运行",
                "编写程序",
            ])
        {
            return Self::Program;
        }
        if has(&[
            "工作簿",
            "工作表",
            "excel",
            "表格",
            ".xlsx",
            ".csv",
            "电子表格",
            "spreadsheet",
        ]) {
            return Self::Sheet;
        }
        if intent == Some("create_document") || has(&["word", "文档", "演示文稿", ".docx", ".pptx"])
        {
            return Self::Document;
        }
        Self::Other
    }
    pub(super) fn tag(self) -> Option<&'static str> {
        Some(match self {
            Self::Program => "code_run",
            Self::Document => "create_document",
            Self::Desktop => "software-operation",
            Self::Sheet => "office-sheet",
            Self::Other => return None,
        })
    }
    pub(super) fn acceptance(self) -> Option<&'static str> {
        Some(match self {
            Self::Program=>"按请求核对源文件、执行命令、退出状态和实际输出；用户要求运行或测试时，写入代码后继续执行并对照预期。",
            Self::Document=>"交付文档时核实生成回执和实际内容，检查格式、标题和必需章节，只有路径不足以证明内容正确。",
            Self::Sheet=>"交付表格时用相应格式读取器回读，检查真实表头、行数、数据及汇总值，不能只核对文件名。",
            Self::Desktop=>"操作前先定位目标应用和控件，操作后重新观察目标状态。若已有写入、点击或发送可能生效，先核对，勿重复执行。",
            Self::Other=>return None,
        })
    }
}

fn name(v: &Value) -> Option<&str> {
    v["function"]["name"].as_str()
}

impl Learner<'_> {
    pub(in crate::agent::engine) fn prioritize(&self, tools: &mut [Value]) {
        if let Some(index) = self
            .recommend(tools)
            .and_then(|n| tools.iter().position(|v| name(v) == Some(n)))
        {
            tools[..=index].rotate_right(1);
        }
    }

    pub(super) fn recommend<'v>(&self, tools: &'v [Value]) -> Option<&'v str> {
        let offered = |n: &str| {
            tools
                .iter()
                .filter_map(name)
                .find(|v| *v == n && identifier(v))
        };
        let Some((failed, cause)) = &self.failure else {
            if !self.path.is_empty() || self.image {
                return None;
            }
            if let Some((next, _, _)) = self.preflight(tools) {
                return Some(next);
            }
            return self
                .history
                .paths
                .iter()
                .filter(|(route, count)| {
                    **count >= 2 && route.split_whitespace().all(|n| offered(n).is_some())
                })
                .max_by_key(|(route, count)| {
                    (**count, std::cmp::Reverse(route.split_whitespace().count()))
                })
                .and_then(|(route, _)| offered(route.split_whitespace().next()?));
        };
        if matches!(cause, Cause::Approval | Cause::Access) {
            return None;
        }
        // Only suggest observations after failure. Side effects require a fresh model decision.
        let candidates: &[&str] = match (self.domain, cause) {
            (_, Cause::Missing) if failed == "read_file" => &["glob", "grep"],
            (Domain::Desktop, _) => &["software_observe", "software_sessions"],
            (_, Cause::Missing) => &["glob", "grep", "read_file"],
            (Domain::Program, Cause::Compile | Cause::Test | Cause::Script) => {
                &["read_file", "grep", "glob"]
            }
            (Domain::Sheet | Domain::Document, _) => &["glob", "read_file", "grep"],
            _ => &["read_file", "glob", "grep"],
        };
        candidates
            .iter()
            .filter(|n| **n != failed.as_str())
            .filter_map(|n| offered(n))
            .filter(|n| !(*n == "glob" && self.recovery.ineffective_lookup()))
            .filter(|n| {
                !self
                    .attempts
                    .keys()
                    .any(|k| k.split(':').next() == Some(*n))
            })
            .rev()
            .max_by_key(|n| self.shared.score(failed, *cause, n))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use std::time::Duration;
    fn tools(names: &[&str]) -> Vec<Value> {
        names
            .iter()
            .map(|name| serde_json::json!({"function":{"name":name}}))
            .collect()
    }
    #[test]
    fn desktop_workflows_can_recover_an_input_without_polling_the_window() {
        let mut l = Learner::new(None, "task", Some("cooperate_input"), "");
        l.observe("read_file", false, "file not found", Duration::ZERO);
        assert_eq!(
            l.recommend(&tools(&["read_file", "glob", "software_observe"])),
            Some("glob")
        );
        assert_eq!(
            l.recommend(&tools(&["read_file", "software_observe"])),
            None
        );
    }
    #[test]
    fn diagnostics_switch_without_expanding_scope() {
        for (input, err, failed, expected) in [
            (
                "运行脚本",
                "AssertionError: expected 10",
                "bash",
                "read_file",
            ),
            ("生成表格", "BadZipFile", "bash", "glob"),
            ("修改文档", "文件被占用", "edit_file", "glob"),
            (
                "挂载后输入",
                "stale control",
                "software_control",
                "software_observe",
            ),
        ] {
            let mut l = Learner::new(None, "c", None, input);
            let mut pool = tools(&[failed, expected]);
            l.observe(failed, false, err, Duration::ZERO);
            assert_eq!(l.recommend(&pool[..1]), None);
            l.prioritize(&mut pool);
            assert_eq!(name(&pool[0]), Some(expected));
            l.observe(expected, true, "", Duration::ZERO);
            l.observe(failed, false, err, Duration::ZERO);
            assert!(l.hint(&pool).unwrap().contains("重复"));
            l.observe(failed, false, "用户拒绝", Duration::ZERO);
            assert_eq!(l.recommend(&pool), None);
        }
    }

    #[test]
    fn verified_recovery_is_scoped_to_workspace_and_domain() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        db.conn()
            .execute(
                "INSERT INTO settings(key,value) VALUES('conversation_workspace:other','other')",
                [],
            )
            .unwrap();
        let pool = tools(&["bash", "read_file", "grep"]);
        for _ in 0..2 {
            let mut l = Learner::new(Some(&db), "one", None, "运行脚本");
            l.observe("bash", false, "SyntaxError", Duration::ZERO);
            l.observe("grep", true, "", Duration::ZERO);
            l.observe("bash", true, "", Duration::ZERO);
            l.complete();
        }
        let mut l = Learner::new(Some(&db), "two", Some("code_run"), "执行");
        assert_eq!(l.recommend(&pool), Some("grep"));
        assert_eq!(l.recommend(&pool[1..]), None);
        l.observe("bash", false, "SyntaxError", Duration::ZERO);
        assert_eq!(l.recommend(&pool), Some("grep"));
        for (conversation, input) in [("other", "运行脚本"), ("one", "制作表格")] {
            let l = Learner::new(Some(&db), conversation, None, input);
            assert_eq!(l.recommend(&pool), None);
        }
    }
}
