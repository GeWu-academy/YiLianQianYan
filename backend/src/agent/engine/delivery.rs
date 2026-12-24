//! Turn-local acceptance evidence. Only trusted tool completions are observations.
//! Never execute generated code in the verifier; execution belongs to the gateway.
mod desktop;
mod execution;
#[path = "delivery/desktop/handoff.rs"]
mod handoff;
mod outputs;
mod semantics;
use crate::{
    modules::resource,
    tools::{gui_window::system_launcher, ToolResult},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

#[derive(Default)]
pub(super) struct Delivery {
    goal: Goal,
    pub(super) flow: Option<handoff::Flow>,
    execution: execution::Execution,
    desktop: Option<desktop::Desktop>,
    outputs: outputs::Outputs,
    summary: Option<semantics::Summary>,
    order: Option<(String, bool)>,
    path: Option<PathBuf>,
    digest: Option<[u8; 32]>,
    verified: bool,
}

#[derive(Default)]
enum Goal {
    #[default]
    Other,
    Run {
        tests: bool,
        expected: Option<String>,
    },
    Office {
        rows: usize,
        header: Option<String>,
    },
    Attachment,
    Launch(Option<&'static str>),
}

fn named_file(input: &str, extensions: &str) -> Option<PathBuf> {
    let re=regex::Regex::new(&format!(r#"(?i)(?:[`"'“]([^`"'”\r\n]+\.(?:{extensions}))[`"'”]|([a-z0-9_./\\-]+\.(?:{extensions}))(?:[^a-z0-9_]|$))"#)).unwrap();
    // Prefer a target after an explicit write instruction over earlier sources.
    let cap = re.captures_iter(input).max_by_key(|cap| {
        let prefix = input[..cap.get(0).unwrap().start()].trim_end();
        let clause = prefix
            .rsplit(['，', ',', '。', '；', ';', '\n'])
            .next()
            .unwrap_or_default();
        if [
            "生成", "写入", "保存", "另存", "导出", "创建", "新建", "修复", "修改", "输出", "save",
            "create", "write", "fix",
        ]
        .iter()
        .any(|verb| clause.contains(verb))
        {
            2
        } else if ["读取", "读入", "输入", "read"]
            .iter()
            .any(|verb| clause.contains(verb))
        {
            0
        } else {
            1
        }
    })?;
    Some(PathBuf::from(cap.get(1).or_else(|| cap.get(2))?.as_str()))
}

fn read(root: &Path, path: &Path) -> Option<Vec<u8>> {
    let root = root.canonicalize().ok()?;
    let p = root.join(path).canonicalize().ok()?;
    if !p.starts_with(root)
        || !p.is_file()
        || p.metadata().ok()?.len() > resource::MAX_INPUT_BYTES as u64
    {
        return None;
    }
    std::fs::read(p).ok().filter(|v| !v.is_empty())
}

pub(crate) use semantics::inherited_report_order;

impl Delivery {
    pub(super) fn inherit_order(&mut self, order: Option<(String, bool)>) {
        if matches!(self.goal, Goal::Office { .. })
            && self
                .path
                .as_ref()
                .and_then(|p| p.extension())
                .is_some_and(|e| e.eq_ignore_ascii_case("csv") || e.eq_ignore_ascii_case("tsv"))
        {
            self.order = order;
        }
    }
    pub(super) fn new(input: &str, intent: Option<&str>) -> Self {
        let lower = input.to_ascii_lowercase();
        let has = |words: &[&str]| words.iter().any(|w| lower.contains(w));
        let mut d = Self::default();
        if let Some(
            kind @ ("cooperate" | "cooperate_input" | "cooperate_output" | "cooperate_history"),
        ) = intent
        {
            d.flow = Some(handoff::Flow::for_transfer(input, kind));
        } else if intent == Some("software_control") {
            d.desktop = Some(desktop::Desktop::new(input));
        } else if intent == Some("desktop_launch") {
            let target = lower.split(['，', ',', '。']).next().unwrap_or_default();
            let requested = ["打开", "启动", "运行", "launch ", "open "]
                .iter()
                .filter_map(|verb| target.split_once(*verb))
                .find_map(|(_, app)| system_launcher(app.trim()));
            d.goal = Goal::Launch(requested);
        } else if intent == Some("create_document") {
            d.goal = Goal::Attachment;
        } else if !has(&[
            "怎么",
            "如何",
            "不要执行",
            "不运行",
            "不要运行",
            "只读模式",
            "仅解释",
            "无需运行",
            "示例代码",
            "don't run",
        ]) && has(&[
            "给我",
            "需要",
            "想要",
            "希望",
            "整理成",
            "做成",
            "输出",
            "形成",
            "统计成",
            "汇总成",
            "修好",
            "改好",
            "通过测试",
            "跑通",
            "创建",
            "生成",
            "修复",
            "修正",
            "编写",
            "写入",
            "修改",
            "新建",
            "保存",
            "另存",
            "导出",
            "制作",
            "写个",
            "写一",
            "实现",
            "create ",
            "write ",
            "fix ",
            "generate ",
            "save ",
        ]) {
            d.outputs = outputs::Outputs::requested(input);
            if has(&["运行", "执行", "测试", "跑通", "跑一下", "run ", "test "]) {
                d.execution = execution::Execution::parse(input);
                if let Some(path) = named_file(input, "py|js|mjs|ts|ps1|sh|rb") {
                    d.path = Some(path);
                    let expected=regex::Regex::new(r"(?:输出|打印|output)\s*(?:为|是|=|:|：)?\s*(-?\d+(?:\.\d+)?)\s*(?:$|[。，,；;])").unwrap().captures(&lower).map(|c|c[1].to_string());
                    d.goal = Goal::Run {
                        tests: has(&["测试", "pytest", "unittest", "test suite"]),
                        expected,
                    };
                    return d;
                }
            }
            if intent == Some("code_run")
                && has(&["修复", "修好", "改好", "跑通"])
                && has(&["测试", "断言"])
            {
                d.goal = Goal::Run {
                    tests: true,
                    expected: None,
                };
                return d;
            }
            if let Some(path) = named_file(input, "csv|tsv|xlsx|docx|pptx|pdf") {
                let rows = regex::Regex::new(r"(\d+)\s*(?:条|行)数据")
                    .unwrap()
                    .captures(&lower)
                    .and_then(|c| c[1].parse::<usize>().ok())
                    .unwrap_or(1);
                d.path = Some(path);
                let header = input
                    .split_once("表头为")
                    .map(|(_, tail)| {
                        tail.split(['，', '。', '；', '\n'])
                            .next()
                            .unwrap_or_default()
                            .trim()
                            .trim_matches(['`', '"'])
                            .to_owned()
                    })
                    .filter(|s| s.contains(',') && !s.contains(' '));
                d.summary = semantics::Summary::parse(input);
                d.goal = Goal::Office { rows, header };
            }
        }
        d
    }

    pub(super) fn capture_inputs(&mut self, root: &Path) {
        self.execution.capture(root, self.path.as_deref());
    }

    pub(super) fn before(&self, tool: &str, args: &Value, root: &Path) -> Result<(), String> {
        if let Some(flow) = &self.flow {
            return flow.before(tool, args, root);
        }
        self.execution.before(tool, args, root)?;
        if matches!(self.goal, Goal::Office { .. }) && tool == "write_file" {
            if let (Some(wanted), Some(given)) = (&self.path, args["path"].as_str()) {
                let target = root.join(wanted);
                let proposed = root.join(given);
                if target.file_name() == proposed.file_name()
                    && target.parent().and_then(|p| p.canonicalize().ok())
                        != proposed.parent().and_then(|p| p.canonicalize().ok())
                {
                    return Err(format!("尚未写入。该同名文件的目录与预期交付位置不同，请按相对工作区路径 {} 写入，勿在源数据目录另建副本。",wanted.display()));
                }
            }
        }
        self.desktop
            .as_ref()
            .map_or(Ok(()), |d| d.before(tool, args))
    }

    // A closed, file-only aggregation already has everything needed to report
    // success. Do not keep asking for identical tool reads after verification.
    pub(super) fn report(&self, root: &Path, request: &str) -> Option<String> {
        let summary = self.summary.as_ref()?;
        if !self.verified
            || [
                "分析",
                "说明",
                "解释",
                "告诉我",
                "列出",
                "回答",
                "发送",
                "然后",
                "再把",
                "另外",
                "图表",
                "打开",
                "为什么",
                "比较",
                "建议",
                "总结",
                "展示",
                "脚本",
            ]
            .iter()
            .any(|s| request.contains(s))
        {
            return None;
        }
        if self.check(root) != Ok(true) {
            return None;
        }
        summary.receipt(root)
    }
    pub(super) fn next_hint(&self, root: &Path) -> Option<String> {
        if let (Some((column, descending)), Some(path)) = (&self.order, &self.path) {
            if self.verified {
                if let Err(reason) = semantics::check_order(root, path, column, *descending) {
                    return Some(format!(
                        "回读后发现{reason}。保留数据与筛选条件，只修正新表行序，再回读核对。"
                    ));
                }
            } else {
                return Some(format!(
                    "本轮另存时保留原报表排序，按字段 {} {}排列。{}",
                    column,
                    if *descending { "降序" } else { "升序" },
                    self.hint().unwrap_or_default()
                ));
            }
        }
        if self.summary.is_some() && self.verified {
            return Some(match self.check(root) {
                Ok(true)=>"汇总已经由系统重新读取并验收成功。不要再次读取或写入这些表，只完成用户的其他要求并给出结论。".into(),
                Err(reason)=>format!("系统已核对当前交付文件。{reason}。仅修正缺失或错误部分，不重复读取未变化的数据。"),
                _=>return self.hint(),
            });
        }
        self.hint()
    }
    pub(super) fn reconcile(&self, root: &Path, learned: bool) -> Option<(bool, String)> {
        let summary = self.summary.as_ref()?;
        if !self.verified && !learned {
            return None;
        }
        if self.verified && self.check(root).is_ok() {
            return None;
        }
        Some((self.verified, summary.reconciliation(root)?))
    }
    pub(super) fn hint(&self) -> Option<String> {
        if let Some(flow) = &self.flow {
            return Some(flow.hint());
        }
        let main = self
            .summary
            .as_ref()
            .map(semantics::Summary::hint)
            .or_else(|| self.goal_hint());
        match self.outputs.hint() {
            Some(h) => Some(format!("{} {}", main.unwrap_or_default(), h)),
            None => main,
        }
    }

    fn goal_hint(&self) -> Option<String> {
        if let Goal::Run { .. } = self.goal {
            let step = if self.path.is_none() {
                "尚未定位待修复的程序。先用 glob、grep、read_file 核对源码和测试，再编辑正确目标。"
            } else {
                "在工作区实际运行用户要求的脚本或测试；不要用复述计划替代执行。"
            };
            return Some(format!("{} {}", step, self.execution.hint(self.verified)));
        }
        if let Some(d) = &self.desktop {
            return Some(d.hint());
        }
        if self.verified {
            return Some(
                "本轮已获得交付回执。请核对用户要求，只补充缺少的步骤，不重复已执行的操作。".into(),
            );
        }
        Some(match &self.goal {
            Goal::Other=>return None,
            Goal::Run{tests,..}=>format!("代码需要落盘。修改后单独调用 bash 运行{}，输出实际结果；失败时先读错误再修复，勿仅打印预期答案。",if *tests {"对应测试（如 python -m unittest 或 pytest）"}else{"该脚本"}),
            Goal::Office{..}=>format!("本轮结构检查不代表业务公式通过，按用户要求回读数据验算。交付文件为工作区相对路径 {}，输入文件位于子目录不代表输出也在子目录。只写入指定位置，回读核对表头、数据行和内容。",self.path.as_deref().unwrap_or_else(||Path::new("")).display()),
            Goal::Attachment=>"通过 create_document 生成附件，以回读验证后的真实成果编号交付。".into(),
            Goal::Launch(_)=>"使用 open_application 打开目标软件，确认目标窗口在前台。未确认时不要重复启动。".into(),
        })
    }

    // A trailing PowerShell command can mask the actual interpreter exit code.
    pub(super) fn execution_failed(&self, output: &str) -> bool {
        matches!(self.goal, Goal::Run { .. })
            && (output.lines().any(|line| {
                let line = line.trim();
                line.starts_with("Traceback (most recent call last)")
                    || line.starts_with("AssertionError")
                    || line.contains("FullyQualifiedErrorId")
                    || line.starts_with("FAILED (")
                    || ["EXIT=", "EXIT_CODE="].iter().any(|prefix| {
                        line.strip_prefix(prefix)
                            .is_some_and(|v| v.trim().parse::<i32>() != Ok(0))
                    })
            }) || output.contains("no tests ran")
                || output.contains("Ran 0 tests"))
    }

    pub(super) fn observe(
        &mut self,
        tool: &str,
        args: &Value,
        result: &ToolResult,
        verified: bool,
        root: &Path,
    ) {
        let ok = verified && result.ok;
        if let Some(flow) = &mut self.flow {
            flow.observe(tool, args, result, ok, root);
            return;
        }
        if ok {
            self.outputs.observe(tool, args, root);
            if tool == "read_file" {
                if let Some(summary) = &mut self.summary {
                    summary.observe(args, root);
                }
            }
            if tool == "glob" {
                if let Some(summary) = &mut self.summary {
                    summary.located(args, &result.content, root);
                }
            }
        }
        if let Some(d) = &mut self.desktop {
            d.observe(
                tool,
                args,
                result.structured.as_ref().unwrap_or(&Value::Null),
                ok,
            );
            return;
        }
        match &self.goal {
            Goal::Launch(target) if tool == "open_application" && ok => {
                if let Some(app) = args["application"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    self.verified = target.is_none_or(|t| system_launcher(app) == Some(t))
                        && result.content.starts_with(&format!("已打开 {app}，"))
                        && result.content.ends_with("窗口已显示在桌面前台");
                }
            }
            Goal::Attachment if tool == "create_document" && ok => {
                self.verified = result.structured.as_ref().is_some_and(|r| {
                    r["verified"] == true
                        && r["resource_id"].as_str().is_some_and(|s| !s.is_empty())
                        && r["size"].as_u64().is_some_and(|n| n > 0)
                        && matches!(
                            (args["format"].as_str(), r["kind"].as_str()),
                            (Some("docx"), Some("word_document"))
                                | (Some("html"), Some("interactive_page"))
                        )
                });
            }
            Goal::Office { .. } if ok && matches!(tool, "write_file" | "edit_file" | "bash") => {
                let Some(path) = self.path.as_ref() else {
                    return;
                };
                self.verified |= touches(tool, args, path, root);
            }
            Goal::Run { tests, expected } => {
                if self.path.is_none()
                    && ok
                    && matches!(tool, "read_file" | "edit_file" | "write_file")
                {
                    if let Some(p) = args["path"].as_str().map(PathBuf::from).filter(|p| {
                        p.extension().and_then(|e| e.to_str()).is_some_and(|ext| {
                            matches!(ext, "py" | "js" | "ts" | "mjs" | "ps1" | "rb" | "sh")
                        })
                    }) {
                        self.execution.capture(root, Some(&p));
                        self.path = Some(p);
                    }
                }
                self.execution
                    .observe(tool, args, ok, &result.content, root);
                let Some(path) = self.path.as_ref() else {
                    return;
                };
                if matches!(tool, "write_file" | "edit_file") && touches(tool, args, path, root) {
                    self.digest = None;
                    self.verified = false;
                }
                if tool != "bash" {
                    return;
                }
                let cmd = args["command"].as_str().unwrap_or("").to_ascii_lowercase();
                let name = path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_ascii_lowercase();
                let invokes=regex::Regex::new(r"(?m)(?:^|[;\n&|])\s*(?:python[\d.]*|py|pytest|node|npx|npm|ts-node|bash|sh|ruby|pwsh|powershell)(?:\.exe)?\s+").unwrap();
                let waited = cmd.contains("start-process")
                    && cmd.contains("-wait")
                    && cmd.contains("-argumentlist")
                    && cmd.contains(".exitcode")
                    && result
                        .content
                        .lines()
                        .any(|line| matches!(line.trim(), "EXIT=0" | "EXIT_CODE=0"));
                let full_path=regex::Regex::new(r#"(?m)&\s*['"][^'"\r\n]+[\\/](?:python[\d.]*|node|pwsh|powershell)\.exe['"]\s+"#).unwrap();
                if !invokes.is_match(&cmd) && !waited && !full_path.is_match(&cmd) {
                    return;
                }
                let suite = [
                    "pytest", "unittest", "test_", "_test.", "npm test", "--test",
                ]
                .iter()
                .any(|s| cmd.contains(s));
                if !cmd.contains(&name) && !suite {
                    return;
                }
                let out = result.content.trim();
                let failed = self.execution_failed(out)
                    || [
                        "Traceback (most recent call last)",
                        "FAILED (",
                        "AssertionError",
                        "SyntaxError:",
                        "FullyQualifiedErrorId",
                        "Ran 0 tests",
                        "no tests ran",
                    ]
                    .iter()
                    .any(|v| out.contains(v))
                    || regex::Regex::new(r"\b[1-9]\d* (?:failed|errors?)\b")
                        .unwrap()
                        .is_match(out);
                self.verified = ok
                    && self.execution.output_ok(out)
                    && !failed
                    && (!*tests
                        || suite
                        || cmd.contains("assert")
                        || read(root, path).is_some_and(|src| {
                            String::from_utf8_lossy(&src)
                                .lines()
                                .any(|l| l.trim().starts_with("assert "))
                        }))
                    && expected
                        .as_ref()
                        .is_none_or(|v| out.lines().any(|s| s.trim() == v));
                self.digest = self
                    .verified
                    .then(|| read(root, path))
                    .flatten()
                    .map(|v| Sha256::digest(v).into());
            }
            _ => {}
        }
    }

    pub(super) fn check(&self, root: &Path) -> Result<bool, String> {
        if let Some(flow) = &self.flow {
            return if flow.finished() {
                Ok(true)
            } else {
                Err(flow.hint())
            };
        }
        if let Some(d) = &self.desktop {
            return d.check();
        }
        self.outputs.check(root)?;
        if let (Some((column, descending)), Some(path)) = (&self.order, &self.path) {
            semantics::check_order(root, path, column, *descending)?;
        }
        if let Some(summary) = &self.summary {
            summary.check(root)?;
        }
        match &self.goal {
            Goal::Other => return Ok(self.outputs.hint().is_some()),
            Goal::Launch(_) if !self.verified => {
                return Err(
                    "缺少目标窗口前台回执。核查目标和失败原因，已启动时不要重复启动。".into(),
                )
            }
            Goal::Attachment if !self.verified => {
                return Err("缺少已落盘、回读一致的文档附件回执。".into())
            }
            Goal::Run { .. } | Goal::Office { .. } => {
                let path = self.path.as_ref().ok_or("缺少交付文件名")?;
                let bytes = read(root, path)
                    .ok_or_else(|| format!("未在工作区读取到非空文件 {}", path.display()))?;
                if matches!(self.goal, Goal::Run { .. }) {
                    self.execution.check(root, &bytes)?;
                }
                if let Goal::Office { rows, header } = &self.goal {
                    if !self.verified {
                        return Err("没有本轮生成指定文档的执行回执".into());
                    }
                    office(path, &bytes, *rows)?;
                    if let Some(header) = header {
                        if path
                            .extension()
                            .is_some_and(|ext| ext.eq_ignore_ascii_case("csv"))
                            && std::str::from_utf8(&bytes)
                                .ok()
                                .and_then(|t| t.trim_start_matches('\u{feff}').lines().next())
                                != Some(header.as_str())
                        {
                            return Err(format!("CSV 表头必须为 {header}"));
                        }
                    }
                } else if !self.verified || self.digest != Some(Sha256::digest(bytes).into()) {
                    return Err(
                        "未验证当前版本脚本的实际运行或测试结果，检查上次失败后运行修正版本。"
                            .into(),
                    );
                }
            }
            _ => {}
        }
        Ok(true)
    }
}

fn touches(tool: &str, args: &Value, path: &Path, root: &Path) -> bool {
    if tool == "bash" {
        let cmd = args["command"].as_str().unwrap_or("").to_ascii_lowercase();
        return cmd.contains(&path.to_string_lossy().to_ascii_lowercase().to_string());
    }
    args["path"].as_str().is_some_and(|p| {
        root.join(p)
            .canonicalize()
            .is_ok_and(|a| root.join(path).canonicalize().is_ok_and(|b| a == b))
    })
}

fn office(path: &Path, bytes: &[u8], rows: usize) -> Result<(), String> {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("文档文件名无效")?;
    let text = resource::extract_document_text(name, "", bytes)?;
    let delim = match path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase()
        .as_str()
    {
        "csv" => ',',
        "tsv" => '\t',
        _ => return Ok(()),
    };
    let mut lines = text
        .trim_start_matches('\u{feff}')
        .lines()
        .filter(|l| !l.trim().is_empty());
    let header = lines.next().ok_or("表格缺少表头")?;
    let width = columns(header, delim)?;
    let mut count = 0;
    for line in lines {
        if columns(line, delim)? != width {
            return Err("表格数据与表头列数不一致".into());
        }
        count += 1;
    }
    if count < rows {
        return Err(format!("表格仅有 {count} 条数据，至少需要 {rows} 条"));
    }
    Ok(())
}

fn columns(line: &str, delim: char) -> Result<usize, String> {
    let mut quoted = false;
    let mut count = 1;
    for c in line.chars() {
        if c == '"' {
            quoted = !quoted
        }
        if c == delim && !quoted {
            count += 1
        }
    }
    if quoted {
        return Err("表格引号未配对".into());
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn masked_interpreter_failure_and_waited_process() {
        let root = std::env::temp_dir();
        let name = format!("total_{}.py", uuid::Uuid::new_v4().simple());
        let path = root.join(&name);
        std::fs::write(&path, "print(55)").unwrap();
        let mut d = Delivery::new(&format!("修复 {name} 并运行，输出55"), None);
        assert!(d.execution_failed("EXIT=1\nTraceback (most recent call last)"));
        assert!(d.execution_failed("EXIT=\n[stderr]"));
        let args = json!({"command":format!("$p=Start-Process python.exe -ArgumentList '{name}' -Wait -PassThru; $p.ExitCode")});
        d.observe(
            "bash",
            &args,
            &ToolResult::success("EXIT_CODE=0\n55"),
            true,
            &root,
        );
        assert_eq!(d.check(&root), Ok(true));
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn script_run_is_bound_to_the_checked_version() {
        let name = format!("sum_{}.py", uuid::Uuid::new_v4().simple());
        let root = std::env::temp_dir();
        let path = root.join(&name);
        std::fs::write(&path, "print(55)").unwrap();
        let mut d = Delivery::new(&format!("修复 {name}，运行 python -m unittest 测试"), None);
        let ok = ToolResult::success("Ran 1 test\nOK");
        d.observe(
            "bash",
            &json!({"command":format!("Get-Content {name}")}),
            &ok,
            true,
            &root,
        );
        assert!(d.check(&root).is_err());
        let args = json!({"command":"python -m unittest"});
        d.observe(
            "bash",
            &args,
            &ToolResult::success("FAILED (errors=1)"),
            true,
            &root,
        );
        assert!(d.check(&root).is_err());
        d.observe("bash", &args, &ok, true, &root);
        assert_eq!(d.check(&root), Ok(true));
        std::fs::write(&path, "print(42)").unwrap();
        assert!(d.check(&root).is_err());
        let mut d=Delivery::new(&format!("在工作区先运行 python {name} 复现测试失败，分析原因，修复 {name} 里的求和函数。保留所有断言，最后再次运行 python {name} 验证并报告输出。"),None);
        std::fs::write(&path, "assert 1+1==2\nprint('ok')").unwrap();
        d.observe(
            "bash",
            &json!({"command":format!("python {name}")}),
            &ToolResult::success("ok"),
            true,
            &root,
        );
        assert_eq!(d.check(&root), Ok(true));
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn avoid_duplicate_output_beside_an_input() {
        let d = Delivery::new("读取 units.txt，创建 units.csv 表格", None);
        let root = std::env::temp_dir();
        assert!(d
            .before("write_file", &json!({"path":"records/units.csv"}), &root)
            .is_err());
        assert!(d
            .before("write_file", &json!({"path":"units.csv"}), &root)
            .is_ok());
    }
    #[test]
    fn source_and_output_are_distinct() {
        let d=Delivery::new("读取工作区 orders.csv，按部门汇总金额，按部门英文名升序生成 sales.csv 文件。请保存到当前工作区，用 UTF-8，表头为 department,total，金额为整数。回读核对合计后告诉我结果。",None);
        assert_eq!(d.path, Some(PathBuf::from("sales.csv")));
        assert!(matches!(d.goal,Goal::Office{header:Some(h),..} if h=="department,total"));
    }

    #[test]
    fn office_checks_receipt_and_rows() {
        let name = format!("sales_{}.csv", uuid::Uuid::new_v4().simple());
        let root = std::env::temp_dir();
        let path = root.join(&name);
        std::fs::write(&path, "name,sales\nA,2\nB,3").unwrap();
        let mut d = Delivery::new(&format!("创建 {name}，有 2 条数据"), Some("file_write"));
        assert!(d.check(&root).is_err());
        d.observe(
            "write_file",
            &json!({"path":name}),
            &ToolResult::success("written"),
            true,
            &root,
        );
        assert_eq!(d.check(&root), Ok(true));
        assert!(office(&path, b"name,sales\nA,2\nB", 2).is_err());
        assert!(office(&path, b"name,sales\nA,2", 2).is_err());
        assert!(office(&path, b"name,sales\n\"A,B\",2", 1).is_ok());
        assert!(office(Path::new("a.docx"), b"<html>not word</html>", 1).is_err());
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn launch_and_attachment_require_matching_receipts() {
        let root = Path::new(".");
        let mut d = Delivery::new("打开计算器", Some("desktop_launch"));
        d.observe(
            "open_application",
            &json!({"application":"记事本"}),
            &ToolResult::success("已打开 记事本，记事本 窗口已显示在桌面前台"),
            true,
            root,
        );
        assert!(d.check(root).is_err());
        d.observe(
            "open_application",
            &json!({"application":"calc.exe"}),
            &ToolResult::success("已打开 calc.exe，计算器 窗口已显示在桌面前台"),
            true,
            root,
        );
        assert_eq!(d.check(root), Ok(true));
        let mut doc = Delivery::new("生成 Word 文档", Some("create_document"));
        let args = json!({"format":"docx"});
        doc.observe(
            "create_document",
            &args,
            &ToolResult::success("已经生成"),
            true,
            root,
        );
        assert!(doc.check(root).is_err());
        doc.observe(
            "create_document",
            &args,
            &ToolResult::success_with_structured(
                "ok",
                Some(
                    json!({"kind":"word_document","verified":true,"size":2048,"resource_id":"id"}),
                ),
            ),
            true,
            root,
        );
        assert_eq!(doc.check(root), Ok(true));
        assert_eq!(
            Delivery::new("如何修复 a.py 并执行", None).check(root),
            Ok(false)
        );
    }
}
