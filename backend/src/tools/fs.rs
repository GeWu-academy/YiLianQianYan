// ============================================================
// File system tools — read_file, write_file, edit_file
// ============================================================

use async_trait::async_trait;
use std::path::Path;

use super::trait_def::{RiskLevel, Tool, ToolResult};

/// Resolve a path relative to the workspace root
fn resolve_path(workspace_root: &str, path: &str) -> std::path::PathBuf {
    let p = Path::new(path);
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        Path::new(workspace_root).join(p)
    }
}

// ── read_file ──

pub(crate) const MAX_READ_WAIT_MS: u64 = 12 * 60 * 60 * 1000;

// The persisted deadline includes time spent asleep or outside the app.
// The local duration also bounds waits if the wall clock moves backwards.
fn wait_remaining(args: &serde_json::Value, now_ms: i64) -> Option<u64> {
    let requested = args["wait_ms"].as_u64().unwrap_or(0).min(MAX_READ_WAIT_MS);
    match args["_wait_until_ms"].as_i64() {
        Some(due) => {
            let left = due.saturating_sub(now_ms);
            (left > 0 && requested > 0).then(|| requested.min(left as u64))
        }
        None => Some(requested),
    }
}

pub struct ReadFileTool {
    workspace_root: String,
}

impl ReadFileTool {
    pub fn new(workspace_root: &str) -> Self {
        Self {
            workspace_root: workspace_root.to_string(),
        }
    }
}

#[async_trait]
impl Tool for ReadFileTool {
    fn name(&self) -> &str {
        "read_file"
    }

    fn description(&self) -> &str {
        "读取文本，最多50000字符。仅当用户明确要求等待工作区文件到达时设置 wait_ms。等待应单独调用，在取得文件后再执行后续操作，不与写入或软件操作同批提交。"
    }

    fn parameters(&self) -> serde_json::Value {
        serde_json::json!({
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "description": "要读取的文件路径（相对或绝对路径）"
                },
                "wait_ms": {
                    "type":"integer","minimum":0,"maximum":MAX_READ_WAIT_MS,
                    "description":"仅用于等待上游文件到达，按用户时间上限换算毫秒。默认0，最长12小时，等待期间无需反复调用工具。"
                }
            },
            "required": ["path"]
        })
    }

    async fn execute(&self, args: serde_json::Value) -> ToolResult {
        let path_str = args["path"].as_str().unwrap_or("");
        if path_str.is_empty() {
            return ToolResult::error("path不能为空");
        }

        let mut file_path = resolve_path(&self.workspace_root, path_str);

        let Some(wait_ms) = wait_remaining(&args, chrono::Utc::now().timestamp_millis()) else {
            return ToolResult::error("原等待期限已过，不再重新等待或读取逾期输入。");
        };
        if wait_ms > 0 {
            let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(wait_ms);
            let started = std::time::SystemTime::now();
            let Ok(base) = Path::new(&self.workspace_root).canonicalize() else {
                return ToolResult::error("工作区不可用");
            };
            let mut delay = 100;
            let mut previous = None;
            loop {
                let remaining = deadline
                    .saturating_duration_since(tokio::time::Instant::now())
                    .min(
                        std::time::Duration::from_millis(wait_ms)
                            .saturating_sub(started.elapsed().unwrap_or_default()),
                    );
                if remaining.is_zero() {
                    return ToolResult::error("已到等待截止时间，工作区输入尚未就绪。");
                }
                match file_path.canonicalize() {
                    Ok(path) => {
                        if !crate::safety::is_within_root(&base, &path) {
                            return ToolResult::error("等待的文件不在当前工作区");
                        }
                        if let Ok(meta) = path.metadata() {
                            if !meta.is_file() {
                                return ToolResult::error("等待的目标不是文件");
                            }
                            let stamp = (meta.len(), meta.modified().ok());
                            if previous == Some(stamp) {
                                file_path = path;
                                break;
                            }
                            previous = Some(stamp);
                            delay = 100;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => previous = None,
                    Err(e) => return ToolResult::error(format!("等待文件失败：{e}")),
                }
                tokio::time::sleep(remaining.min(std::time::Duration::from_millis(delay))).await;
                delay = (delay * 2).min(if wait_ms >= 3_600_000 { 5000 } else { 2000 });
            }
        }
        match std::fs::read_to_string(&file_path) {
            Ok(content) => {
                if content.len() > 50000 {
                    let truncated: String = content.chars().take(50000).collect();
                    ToolResult::success(format!(
                        "{}\n\n... (文件过大，已截断至50000字符)",
                        truncated
                    ))
                } else {
                    ToolResult::success(content)
                }
            }
            Err(e) => ToolResult::error(format!("无法读取文件 {}: {}", file_path.display(), e)),
        }
    }
}

#[cfg(test)]
mod wait_tests {
    use super::*;
    #[test]
    fn twelve_hour_wait_counts_downtime_and_never_grows_on_clock_rollback() {
        let hour = 3_600_000_u64;
        assert_eq!(
            wait_remaining(&serde_json::json!({"wait_ms":24*hour}), 0),
            Some(12 * hour)
        );
        let args = serde_json::json!({"wait_ms":5*hour,"_wait_until_ms":12*hour});
        assert_eq!(wait_remaining(&args, (10 * hour) as i64), Some(2 * hour));
        assert_eq!(wait_remaining(&args, 0), Some(5 * hour));
        assert_eq!(wait_remaining(&args, (12 * hour) as i64), None);
    }

    #[tokio::test]
    async fn overdue_restart_does_not_consume_a_late_file() {
        let reader = ReadFileTool::new(env!("CARGO_MANIFEST_DIR"));
        let result = reader
            .execute(serde_json::json!({
                "path":"Cargo.toml","wait_ms":0,"_wait_until_ms":1
            }))
            .await;
        assert!(result.content.contains("原等待期限已过"));
    }
    #[tokio::test]
    async fn pending_read_can_be_cancelled_and_reads_a_later_arrival() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root).unwrap();
        let reader = ReadFileTool::new(root.to_str().unwrap());
        let args = serde_json::json!({"path":"late.txt","wait_ms":5000});
        assert!(tokio::time::timeout(
            std::time::Duration::from_millis(20),
            reader.execute(args.clone())
        )
        .await
        .is_err());
        let (_, out) = tokio::join!(
            async {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                std::fs::write(root.join("late.txt"), "arrival").unwrap();
            },
            reader.execute(args)
        );
        assert_eq!(out.content, "arrival");
        std::fs::remove_file(root.join("late.txt")).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}

// ── write_file ──

pub struct WriteFileTool {
    workspace_root: String,
}

impl WriteFileTool {
    pub fn new(workspace_root: &str) -> Self {
        Self {
            workspace_root: workspace_root.to_string(),
        }
    }
}

#[async_trait]
impl Tool for WriteFileTool {
    fn name(&self) -> &str {
        "write_file"
    }

    fn description(&self) -> &str {
        "将内容写入文件。如果文件已存在则覆盖，不存在则创建。"
    }

    fn parameters(&self) -> serde_json::Value {
        serde_json::json!({
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "description": "要写入的文件路径"
                },
                "content": {
                    "type": "string",
                    "description": "要写入的文件内容"
                }
            },
            "required": ["path", "content"]
        })
    }

    fn risk_level(&self) -> RiskLevel {
        RiskLevel::Medium
    }

    async fn execute(&self, args: serde_json::Value) -> ToolResult {
        let path_str = args["path"].as_str().unwrap_or("");
        let content = args["content"].as_str().unwrap_or("");

        if path_str.is_empty() {
            return ToolResult::error("path不能为空");
        }

        let file_path = resolve_path(&self.workspace_root, path_str);

        // Create parent directories if needed
        if let Some(parent) = file_path.parent() {
            if let Err(e) = std::fs::create_dir_all(parent) {
                return ToolResult::error(format!("无法创建目录 {}: {}", parent.display(), e));
            }
        }

        match std::fs::write(&file_path, content) {
            Ok(_) => ToolResult::success(format!(
                "文件已写入: {} ({} 字符)",
                file_path.display(),
                content.len()
            )),
            Err(e) => ToolResult::error(format!("无法写入文件 {}: {}", file_path.display(), e)),
        }
    }
}

// ── edit_file ──

pub struct EditFileTool {
    workspace_root: String,
}

impl EditFileTool {
    pub fn new(workspace_root: &str) -> Self {
        Self {
            workspace_root: workspace_root.to_string(),
        }
    }
}

#[async_trait]
impl Tool for EditFileTool {
    fn name(&self) -> &str {
        "edit_file"
    }

    fn description(&self) -> &str {
        "在文件中查找并替换文本。只替换第一次出现的匹配。"
    }

    fn parameters(&self) -> serde_json::Value {
        serde_json::json!({
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "description": "要编辑的文件路径"
                },
                "find": {
                    "type": "string",
                    "description": "要查找的文本（精确匹配）"
                },
                "replace": {
                    "type": "string",
                    "description": "替换为的文本"
                }
            },
            "required": ["path", "find", "replace"]
        })
    }

    fn risk_level(&self) -> RiskLevel {
        RiskLevel::Medium
    }

    async fn execute(&self, args: serde_json::Value) -> ToolResult {
        let path_str = args["path"].as_str().unwrap_or("");
        let find = args["find"].as_str().unwrap_or("");
        let replace = args["replace"].as_str().unwrap_or("");

        if path_str.is_empty() {
            return ToolResult::error("path不能为空");
        }
        if find.is_empty() {
            return ToolResult::error("find不能为空");
        }

        let file_path = resolve_path(&self.workspace_root, path_str);

        let content = match std::fs::read_to_string(&file_path) {
            Ok(c) => c,
            Err(e) => {
                return ToolResult::error(format!("无法读取文件 {}: {}", file_path.display(), e))
            }
        };

        if let Some(pos) = content.find(find) {
            let new_content = format!(
                "{}{}{}",
                &content[..pos],
                replace,
                &content[pos + find.len()..]
            );

            match std::fs::write(&file_path, &new_content) {
                Ok(_) => ToolResult::success(format!(
                    "文件已编辑: {} — 替换了第{}个字符处的内容",
                    file_path.display(),
                    pos + 1
                )),
                Err(e) => ToolResult::error(format!("无法写入文件 {}: {}", file_path.display(), e)),
            }
        } else {
            ToolResult::error(format!(
                "在文件 {} 中未找到要替换的文本",
                file_path.display()
            ))
        }
    }
}
