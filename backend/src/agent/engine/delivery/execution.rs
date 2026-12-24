//! Facts for a requested local program. Rebuild the next step from observed work.
use super::{read, Digest, Path, PathBuf, Sha256, Value};
use regex::Regex;

#[derive(Default)]
pub(super) struct Execution {
    protected: Vec<(PathBuf, Option<[u8; 32]>)>,
    sample: Option<Sample>,
    last_error: Option<&'static str>,
    keep_tests: bool,
    assertions: Vec<String>,
    edited: bool,
    inspected: bool,
    readback: bool,
    output: Option<String>,
}
struct Sample {
    interval: u64,
    count: u64,
    path: PathBuf,
    timeout: u64,
}
fn captures(text: &str, pattern: &str) -> Option<u64> {
    Regex::new(pattern).unwrap().captures(text)?[1].parse().ok()
}
fn assertions(bytes: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(bytes)
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with("assert "))
        .map(|s| s.split_whitespace().collect())
        .collect()
}
impl Execution {
    pub(super) fn parse(input: &str) -> Self {
        let mut plan = Self::default();
        if input.contains("断言") && (input.contains("保留") || input.contains("不要删")) {
            plan.keep_tests = true;
        }
        if [
            "不要改动",
            "禁止改动",
            "不能修改",
            "不要修改",
            "保持原样",
            "保留原文件",
            "不修改",
            "不改动",
        ]
        .iter()
        .any(|s| input.contains(s))
        {
            let re = Regex::new(r"(?i)[a-z0-9_./\\-]+\.(?:csv|tsv|json|xlsx|txt|xml)").unwrap();
            for found in re.find_iter(input) {
                let file = PathBuf::from(found.as_str());
                if !plan.protected.iter().any(|(p, _)| p == &file) {
                    plan.protected.push((file, None));
                }
            }
        }
        if let (Some(seconds), Some(count), Some(path)) = (
            captures(input, r"每(?:隔)?\s*(\d+)\s*秒"),
            captures(input, r"(?:共|循环|连续)\s*(\d+)\s*次"),
            super::named_file(input, "txt|log"),
        ) {
            if seconds > 0 && count > 0 && (input.contains("时间戳") || input.contains("当前时间"))
            {
                let timeout = captures(input, r"timeout_ms\D{0,8}(\d+)")
                    .unwrap_or_else(|| {
                        seconds
                            .saturating_mul(count)
                            .saturating_add(30)
                            .saturating_mul(1000)
                    })
                    .min(3_600_000);
                plan.sample = Some(Sample {
                    interval: seconds,
                    count,
                    path,
                    timeout,
                });
            }
        }
        if let Some(sample) = &plan.sample {
            plan.protected.retain(|(file, _)| file != &sample.path);
        }
        plan.output =
            Regex::new(r"(?:打印|输出)\s*[`“]?([A-Z][A-Z0-9_-]{1,30})(?:[”`。；，,\s]|$)")
                .unwrap()
                .captures(input)
                .map(|c| c[1].to_string());
        plan
    }
    pub(super) fn capture(&mut self, root: &Path, script: Option<&Path>) {
        for (path, hash) in &mut self.protected {
            if hash.is_none() {
                *hash = read(root, path).map(|b| Sha256::digest(b).into())
            }
        }
        if self.keep_tests && self.assertions.is_empty() {
            if let Some(bytes) = script.and_then(|p| read(root, p)) {
                self.assertions = assertions(&bytes)
            }
        }
    }
    pub(super) fn before(&self, tool: &str, args: &Value, root: &Path) -> Result<(), String> {
        if matches!(tool, "write_file" | "edit_file") {
            if let Some(p) = args["path"]
                .as_str()
                .and_then(|f| root.join(f).canonicalize().ok())
            {
                if self
                    .protected
                    .iter()
                    .any(|(src, _)| root.join(src).canonicalize().ok().as_ref() == Some(&p))
                {
                    return Err("用户要求保留原始数据。请只编辑程序或另外生成输出。".into());
                }
            }
        }
        Ok(())
    }
    pub(super) fn observe(&mut self, tool: &str, args: &Value, ok: bool, out: &str, root: &Path) {
        if tool == "read_file" && ok {
            self.inspected = true;
            if self
                .sample
                .as_ref()
                .is_some_and(|s| super::touches(tool, args, &s.path, root))
            {
                self.readback = true;
            }
        }
        if matches!(tool, "write_file" | "edit_file") && ok {
            self.edited = true;
            self.last_error = None;
        }
        if tool == "bash" && !ok {
            self.last_error = Some(if out.contains("AssertionError") {
                "测试断言失败。对照输入、预期和实际值检查源码，禁止删除断言。"
            } else if out.contains("超时") {
                "运行超时。先核对已落盘进度，只补未完成部分，按剩余时长设置超时。"
            } else {
                "分析退出码和首个具体错误，再修复环境、路径或代码并重跑。"
            });
        }
    }
    pub(super) fn hint(&self, verified: bool) -> String {
        let mut msg = if let Some(reason) = self.last_error {
            reason.to_owned()
        } else if verified {
            "已执行当前版本。核验输出与要求相符后直接交付。".into()
        } else if self.edited {
            "文件已修改。下一步实际运行目标，核对退出码与标准输出。".into()
        } else if self.inspected {
            "已有读取结果，利用现有信息完成实现并运行，避免反复搜索。".into()
        } else {
            "先判断哪些输入已有、哪些产物缺失。只在需要时定位文件，完成实现、实际执行、核对结果。"
                .into()
        };
        if !self.protected.is_empty() {
            msg.push_str(
                "用户的禁止改动仅针对指定输入文件，保留原数据，允许按要求创建和执行新脚本。",
            );
        }
        if let Some(s) = &self.sample {
            msg.push_str(&format!("这是一项有终点的单次后台运行，间隔 {} 秒共 {} 次，运行时 timeout_ms 取 {}。完成后回读 {} 并核对行数和实际间隔。",s.interval,s.count,s.timeout,s.path.display()));
        }
        msg
    }
    pub(super) fn output_ok(&self, out: &str) -> bool {
        self.output
            .as_ref()
            .is_none_or(|s| out.lines().any(|l| l.trim() == s))
    }
    pub(super) fn check(&self, root: &Path, script: &[u8]) -> Result<(), String> {
        for (p, h) in &self.protected {
            if let Some(expected) = h {
                let now = read(root, p).ok_or("无法核对受保护的数据文件")?;
                if <[u8; 32]>::from(Sha256::digest(now)) != *expected {
                    return Err(format!(
                        "输入文件 {} 已变化，不能确认原始数据保持不变。",
                        p.display()
                    ));
                }
            }
        }
        let current = assertions(script);
        if self.assertions.iter().any(|a| !current.contains(a)) {
            return Err("原有断言有缺失或被替换，请恢复断言并修正程序。".into());
        }
        if let Some(s) = &self.sample {
            if !self.readback {
                return Err(format!("脚本执行后请读取 {} 并核验。", s.path.display()));
            }
            let bytes = read(root, &s.path).ok_or("时间记录文件不存在")?;
            let text = std::str::from_utf8(&bytes).map_err(|_| "无法解析时间记录")?;
            let stamps: Vec<_> = text
                .lines()
                .map(|line| {
                    let l = line.trim().trim_start_matches('\u{feff}');
                    chrono::NaiveDateTime::parse_from_str(l, "%Y-%m-%d %H:%M:%S%.f")
                        .or_else(|_| {
                            chrono::NaiveDateTime::parse_from_str(l, "%Y-%m-%dT%H:%M:%S%.f")
                        })
                        .map(|v| v.and_utc().timestamp())
                        .ok()
                        .or_else(|| {
                            chrono::DateTime::parse_from_rfc3339(l)
                                .ok()
                                .map(|v| v.timestamp())
                        })
                        .or_else(|| l.parse::<i64>().ok())
                })
                .collect();
            if stamps.len() as u64 != s.count {
                return Err(format!(
                    "期望 {} 行时间记录，读取到 {} 行",
                    s.count,
                    stamps.len()
                ));
            }
            if stamps.iter().any(Option::is_none)
                || stamps.windows(2).any(|w| {
                    w[1].unwrap()
                        .saturating_sub(w[0].unwrap())
                        .abs_diff(s.interval as i64)
                        > 1
                })
            {
                return Err("时间戳或相邻记录间隔不符合要求，请核实实际运行。".into());
            }
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn duration_and_immutability() {
        let mut plan=Execution::parse("编写 monitor.py，每隔30秒往 heartbeat.txt 写入一行时间戳，共4次，输出 DONE。保留断言，不要改动数据文件 input.csv");
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("input.csv"), "a,b").unwrap();
        std::fs::write(root.join("heartbeat.txt"), "1\n31\n61\n91").unwrap();
        plan.capture(&root, None);
        assert!(plan.hint(false).contains("150000"));
        assert!(plan
            .before(
                "write_file",
                &serde_json::json!({"path":"input.csv"}),
                &root
            )
            .is_err());
        plan.observe(
            "read_file",
            &serde_json::json!({"path":"heartbeat.txt"}),
            true,
            "",
            &root,
        );
        assert!(plan.check(&root, b"pass").is_ok());
        std::fs::write(root.join("heartbeat.txt"), "1\n2\n3\n4").unwrap();
        assert!(plan.check(&root, b"pass").is_err());
        for p in ["input.csv", "heartbeat.txt"] {
            std::fs::remove_file(root.join(p)).unwrap()
        }
        std::fs::remove_dir(root).unwrap()
    }
}
