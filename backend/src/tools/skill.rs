// ============================================================
// Skill tool — progressive loading of SKILL.md files
//
// Mirrors the TypeScript skill system:
// - Skills are discovered from configured directories
// - SKILL.md files define skill metadata (name, description)
// - load_skill tool loads a skill into context on demand
// - Skills rendered into system prompt for LLM awareness
// ============================================================

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

use super::trait_def::{Tool, ToolResult};

/// A discovered skill from a SKILL.md file
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredSkill {
    /// Skill name (derived from directory name)
    pub name: String,
    /// Short description (first paragraph or frontmatter)
    pub description: String,
    /// Path to the SKILL.md file
    pub path: PathBuf,
    /// The skill's root directory (for resolving references/)
    pub root_dir: PathBuf,
    /// Metadata from the originating read-only directory. `name` remains the
    /// unique load identifier; display_name preserves SKILL.md's own name.
    pub display_name: String,
    pub source_id: String,
    pub source: String,
    pub source_kind: String,
    pub source_root: PathBuf,
    pub compatibility: SkillCompatibility,
    /// Whether the full content has been loaded
    #[serde(skip)]
    pub loaded_content: Option<String>,
}

impl DiscoveredSkill {
    /// Load the full SKILL.md content
    pub fn load_content(&mut self) -> Result<String, String> {
        if let Some(ref cached) = self.loaded_content {
            return Ok(cached.clone());
        }
        let content = std::fs::read_to_string(&self.path)
            .map_err(|e| format!("无法读取 {}: {}", self.path.display(), e))?;
        self.loaded_content = Some(content.clone());
        Ok(content)
    }

    /// Accept links copied from SKILL.md as well as unambiguous short names.
    pub fn load_reference(&self, part: &str) -> Result<Option<String>, String> {
        let refs = self.root_dir.join("references");
        if !refs.is_dir() {
            return Ok(None);
        }
        let relative = part.trim().replace('\\', "/");
        let relative = relative.trim_start_matches("./");
        let relative = relative.strip_prefix("references/").unwrap_or(relative);
        let relative = crate::modules::capability::imports::normalize_skill_path(relative)?;
        let root = refs.canonicalize().map_err(|e| e.to_string())?;
        let skill = self.root_dir.canonicalize().map_err(|e| e.to_string())?;
        let candidate = root.join(relative);
        let parent = candidate.parent().ok_or("引用路径无效")?;
        if !parent.is_dir() {
            return Ok(None);
        }
        let parent = parent.canonicalize().map_err(|e| e.to_string())?;
        if !root.starts_with(skill) || !parent.starts_with(&root) {
            return Err("引用路径超出本技能目录".into());
        }
        let requested = candidate
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("引用文件名无效")?;
        let mut matches = Vec::new();
        for entry in std::fs::read_dir(parent).map_err(|e| e.to_string())? {
            let path = entry.map_err(|e| e.to_string())?.path();
            if !path.is_file() {
                continue;
            }
            let filename = path.file_name().unwrap_or_default().to_string_lossy();
            let stem = path.file_stem().unwrap_or_default().to_string_lossy();
            let rank = if filename == requested {
                0
            } else if stem == requested {
                1
            } else if stem.starts_with(requested) {
                2
            } else {
                continue;
            };
            matches.push((rank, path));
        }
        matches.sort();
        let Some((rank, file)) = matches.first() else {
            return Ok(None);
        };
        if matches.get(1).is_some_and(|(other, _)| other == rank) {
            return Err("引用名称匹配多个文件，请指定完整文件名。".into());
        }
        let file = file.canonicalize().map_err(|e| e.to_string())?;
        if !file.starts_with(root) {
            return Err("引用文件必须位于本技能的 references 目录内".into());
        }
        std::fs::read_to_string(file)
            .map(Some)
            .map_err(|e| format!("无法读取参考文件: {e}"))
    }
}

mod discovery;
pub(crate) mod install;
mod setup;
pub(crate) mod triggers;
pub use discovery::SkillDiscovery;
mod compatibility;
pub use compatibility::SkillCompatibility;
#[cfg(test)]
mod discovery_tests;

// ── load_skill Tool ──

pub struct LoadSkillTool {
    catalog: SkillCatalog,
    allowed_names: Option<std::collections::HashSet<String>>,
}
enum SkillCatalog {
    Workspace(String),
    Shared(std::sync::Arc<parking_lot::RwLock<SkillDiscovery>>),
}

impl LoadSkillTool {
    pub fn new(workspace_root: &str) -> Self {
        Self {
            catalog: SkillCatalog::Workspace(workspace_root.to_string()),
            allowed_names: None,
        }
    }
    pub fn with_discovery(discovery: std::sync::Arc<parking_lot::RwLock<SkillDiscovery>>) -> Self {
        Self {
            catalog: SkillCatalog::Shared(discovery),
            allowed_names: None,
        }
    }
    pub fn with_allowed_names(mut self, names: std::collections::HashSet<String>) -> Self {
        self.allowed_names = Some(names);
        self
    }
}

#[async_trait]
impl Tool for LoadSkillTool {
    fn name(&self) -> &str {
        "load_skill"
    }

    fn description(&self) -> &str {
        "按需加载指定skill的SKILL.md完整内容。用于获取某个领域技能的详细指引。"
    }

    fn prepare_call_arguments(&self, _: &str, args: &mut serde_json::Value) -> Result<(), String> {
        if self
            .allowed_names
            .as_ref()
            .is_some_and(|names| !names.contains(args["name"].as_str().unwrap_or_default()))
        {
            return Err("当前能力组合没有选择该技能，请检查 Harness 的技能范围。".into());
        }
        Ok(())
    }

    fn parameters(&self) -> serde_json::Value {
        serde_json::json!({
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "description": "要加载的skill名称"
                },
                "part": {
                    "type": "string",
                    "description": "可选，传入 references/guide.md、guide.md、guide 或嵌套相对路径。"
                }
            },
            "required": ["name"]
        })
    }

    async fn execute(&self, args: serde_json::Value) -> ToolResult {
        let name = args["name"].as_str().unwrap_or("");
        let part = args["part"].as_str();

        if name.is_empty() {
            return ToolResult::error("name不能为空");
        }
        if self
            .allowed_names
            .as_ref()
            .is_some_and(|allowed| !allowed.contains(name))
        {
            return ToolResult::error("当前 Harness 未配置此技能");
        }

        let (skill, available) = match &self.catalog {
            SkillCatalog::Shared(discovery) => {
                let discovery = discovery.read();
                (
                    discovery.get(name).cloned(),
                    discovery.available_tools().clone(),
                )
            }
            SkillCatalog::Workspace(root) => {
                let discovery = SkillDiscovery::discover(&["./skills".to_string()], root);
                (
                    discovery.get(name).cloned(),
                    discovery.available_tools().clone(),
                )
            }
        };
        let Some(mut skill) = skill else {
            return ToolResult::error(format!(
                "未找到技能 '{}'。请用 list_skills 查询当前可用的技能名称。",
                name
            ));
        };
        if !skill.compatibility.runtime_ready {
            return ToolResult::error(skill.compatibility.reason.clone()).with_structured(Some(
                serde_json::json!({"compatibility":skill.compatibility}),
            ));
        }
        if let Some(part_name) = part {
            return match skill.load_reference(part_name) {
                Ok(Some(content)) => {
                    let compatibility = SkillCompatibility::inspect(&content, &available);
                    if !compatibility.runtime_ready {
                        return ToolResult::error(compatibility.reason.clone()).with_structured(
                            Some(serde_json::json!({"compatibility":compatibility})),
                        );
                    }
                    ToolResult::success(format!(
                    "{}\n# {} - {}\n\n{}\n\n技能根目录: {}",
                    compatibility.execution_notes(),
                    name,
                    part_name,
                    content,
                    skill.root_dir.display()
                )).with_structured(Some(serde_json::json!({"name":name,"root_dir":skill.root_dir,"compatibility":compatibility})))
                }
                Ok(None) => {
                    ToolResult::error(format!("Skill '{}' 没有找到引用文件 '{}'", name, part_name))
                }
                Err(error) => ToolResult::error(error),
            };
        }
        match skill.load_content() {
            Ok(content) => {
                let compatibility = SkillCompatibility::inspect(&content, &available);
                if !compatibility.runtime_ready {
                    return ToolResult::error(compatibility.reason.clone())
                        .with_structured(Some(serde_json::json!({"compatibility":compatibility})));
                }
                let environment = if skill.root_dir.join(".venv").is_dir() {
                    if cfg!(windows) {
                        "\n运行 Python 脚本时使用本技能目录下的 .venv/Scripts/python.exe。"
                    } else {
                        "\n运行 Python 脚本时使用本技能目录下的 .venv/bin/python。"
                    }
                } else {
                    ""
                };
                ToolResult::success(format!(
                "{}\n# Skill: {}\n来源: {}\n\n{}\n\n---\n技能根目录: {}{}",
                compatibility.execution_notes(),
                name,
                skill.source,
                content,
                skill.root_dir.display(),environment
            )).with_structured(Some(serde_json::json!({"name":name,"root_dir":skill.root_dir,"compatibility":compatibility})))
            }
            Err(error) => ToolResult::error(error),
        }
    }
}

// ── write_todos Tool ──

pub struct WriteTodosTool;

#[async_trait]
impl Tool for WriteTodosTool {
    fn name(&self) -> &str {
        "write_todos"
    }

    fn description(&self) -> &str {
        "为复杂任务记录按依赖排列的阶段和进度。每次传入完整列表，当前阶段设为 in_progress，拿到完成证据后设为 completed。仅在当前对话生成进度快照，不会写入今日计划、长期记忆或定时提醒。用户安排有日期的事项时，回复中给出「事项」「截止日期」两列的表格，使用带年份的日期，提示用户在表格中确认加入计划。可与不依赖计划结果的读取工具同轮提交。"
    }

    fn parameters(&self) -> serde_json::Value {
        serde_json::json!({
            "type": "object",
            "properties": {
                "todos": {
                    "type": "array",
                    "description": "完整的待办事项列表",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": { "type": "string", "description": "唯一标识符" },
                            "content": { "type": "string", "description": "待办内容" },
                            "status": {
                                "type": "string",
                                "enum": ["pending", "in_progress", "completed", "cancelled"],
                                "description": "状态"
                            },
                            "priority": {
                                "type": "string",
                                "enum": ["high", "medium", "low"],
                                "description": "优先级"
                            }
                        },
                        "required": ["content", "status"]
                    }
                }
            },
            "required": ["todos"]
        })
    }

    async fn execute(&self, args: serde_json::Value) -> ToolResult {
        let todos = match args["todos"].as_array() {
            Some(t) => t,
            None => return ToolResult::error("todos必须是一个数组"),
        };

        let mut output = String::from("## 待办事项\n\n");
        let status_icons = |s: &str| -> &str {
            match s {
                "completed" => "✅",
                "in_progress" => "🔄",
                "cancelled" => "❌",
                _ => "⬜",
            }
        };

        for (i, todo) in todos.iter().enumerate() {
            let content = todo["content"].as_str().unwrap_or("(无内容)");
            let status = todo["status"].as_str().unwrap_or("pending");
            let priority = todo["priority"].as_str().unwrap_or("");
            let id = todo["id"].as_str().unwrap_or("");

            let id_str = if id.is_empty() {
                format!("{}", i + 1)
            } else {
                id.to_string()
            };

            let prio_str = match priority {
                "high" => " 🔴",
                "medium" => " 🟡",
                "low" => " 🟢",
                _ => "",
            };

            output.push_str(&format!(
                "{} {}. {} `{}`{}\n",
                status_icons(status),
                id_str,
                content,
                status,
                prio_str
            ));
        }

        let counts: Vec<String> = ["pending", "in_progress", "completed", "cancelled"]
            .iter()
            .map(|s| {
                let count = todos
                    .iter()
                    .filter(|t| t["status"].as_str().unwrap_or("") == *s)
                    .count();
                format!("{} {}= {}", status_icons(s), s, count)
            })
            .filter(|s| !s.contains("= 0"))
            .collect();

        output.push_str(&format!("\n统计: {}", counts.join(" | ")));
        output.push_str("\n\n提示: 每次调用请传入完整的待办列表快照，不要只传增量。此结果仅是对话内的清单，尚未写入今日计划或设置提醒。");

        ToolResult::success(output)
    }
}
