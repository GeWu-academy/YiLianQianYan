//! Profile-level, user-approved skill preferences. Each task kind has at most
//! one selected skill; selecting a skill never grants it access to other tools.
use super::SkillDiscovery;
use crate::db::Database;
use crate::tools::{RiskLevel, Tool, ToolExecutionContext, ToolResult};
use async_trait::async_trait;
use parking_lot::RwLock;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};

const KEY: &str = "chat.skill_triggers.v1";
pub(crate) const SCENES: [(&str, &str); 4] = [
    ("document_edit", "修改文档"),
    ("document_summary", "文档摘要"),
    ("translation", "翻译"),
    ("code_review", "代码审查"),
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Binding {
    pub name: String,
    pub source_id: String,
    pub path: std::path::PathBuf,
}
impl Binding {
    pub fn for_skill(skill: &super::DiscoveredSkill) -> Self {
        Self {
            name: skill.name.clone(),
            source_id: skill.source_id.clone(),
            path: skill.path.clone(),
        }
    }
}
pub(crate) type Rules = BTreeMap<String, Binding>;
pub(crate) const KEYWORD_PREFIX: &str = "keyword:";

pub(crate) fn normalized(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub(crate) fn keyword_key(phrase: &str) -> Result<String, String> {
    let phrase = normalized(phrase);
    if !(2..=64).contains(&phrase.chars().count())
        || phrase.contains(['「', '」', '“', '”', '"'])
        || !phrase.chars().any(char::is_alphanumeric)
    {
        return Err("请填写 2 至 64 个字符的触发短语，不含引号。".into());
    }
    Ok(format!("{KEYWORD_PREFIX}{phrase}"))
}

pub(crate) fn label(scene: &str) -> Option<String> {
    if let Some(word) = scene.strip_prefix(KEYWORD_PREFIX) {
        return Some(format!("消息包含「{word}」"));
    }
    SCENES
        .iter()
        .find(|(key, _)| *key == scene)
        .map(|(_, label)| label.to_string())
}

/// Prefer the most specific phrase, then the earliest match in the request.
pub(crate) fn matching_key(text: &str, builtin: Option<&str>, rules: &Rules) -> Option<String> {
    let text = normalized(text);
    rules
        .keys()
        .filter_map(|key| {
            let word = key.strip_prefix(KEYWORD_PREFIX)?;
            let at = text.find(word)?;
            Some((std::cmp::Reverse(word.chars().count()), at, key))
        })
        .min()
        .map(|(_, _, key)| key.clone())
        .or_else(|| {
            builtin
                .filter(|key| rules.contains_key(*key))
                .map(str::to_owned)
        })
}

fn read(conn: &rusqlite::Connection) -> Result<Rules, String> {
    let raw: Option<String> = conn
        .query_row("SELECT value FROM settings WHERE key=?1", [KEY], |r| {
            r.get(0)
        })
        .optional()
        .map_err(|e| e.to_string())?;
    raw.map(|value| {
        serde_json::from_str(&value).map_err(|_| "技能自动触发规则读取失败".to_string())
    })
    .transpose()
    .map(Option::unwrap_or_default)
}
pub(crate) fn rules(db: &Database) -> Result<Rules, String> {
    read(&db.conn())
}

pub(crate) fn recent_skill(db: &Database, id: &str) -> Result<Option<String>, String> {
    // Only a successful loader result from this same conversation can resolve
    // "该技能". A failed lookup or a reference file is not a new selection.
    let connection = db.conn();
    let mut stmt=connection.prepare("SELECT content FROM messages WHERE conversation_id=?1 AND role='tool' AND tool_name='load_skill' ORDER BY created_at DESC,rowid DESC LIMIT 8").map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map([id], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    for row in rows {
        let body = row.map_err(|e| e.to_string())?;
        if let Some(name) = body.lines().find_map(|line| line.strip_prefix("# Skill: ")) {
            if body.contains("\n来源: ") {
                return Ok(Some(name.trim().into()));
            }
        }
    }
    Ok(None)
}

pub(crate) struct CatalogTool {
    pub db: Database,
    pub discovery: Arc<RwLock<SkillDiscovery>>,
    pub allowed: Option<HashSet<String>>,
    pub configure: bool,
}
impl CatalogTool {
    fn visible(&self, name: &str) -> bool {
        self.allowed
            .as_ref()
            .is_none_or(|names| names.contains(name))
    }
    fn list(&self, args: &Value) -> Result<ToolResult, String> {
        let search = args["query"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_lowercase();
        let rules = rules(&self.db)?;
        let registry = self.discovery.read();
        let matches = registry
            .all()
            .into_iter()
            .filter(|s| self.visible(&s.name))
            .filter(|s| {
                search.is_empty()
                    || format!("{} {} {}", s.name, s.display_name, s.description)
                        .to_lowercase()
                        .contains(&search)
            })
            .collect::<Vec<_>>();
        let offset = args["offset"].as_u64().unwrap_or_default() as usize;
        let mut result=format!("当前范围内找到 {} 个匹配技能。可用 load_skill(name) 加载说明，part 支持 references/文件名.md。\n",matches.len());
        for s in matches.iter().skip(offset).take(25) {
            let active = rules
                .iter()
                .filter(|(_, b)| **b == Binding::for_skill(s))
                .filter_map(|(id, _)| label(id))
                .collect::<Vec<_>>();
            let status = if s.compatibility.runtime_ready {
                "可加载"
            } else {
                "缺少宿主工具"
            };
            result.push_str(&format!(
                "{} · {} · {} · {}{}\n",
                s.name,
                s.source,
                status,
                crate::utils::text::truncate_chars(&s.description, 115),
                if active.is_empty() {
                    String::new()
                } else {
                    format!(" · 自动触发 {}", active.join("、"))
                }
            ));
        }
        if matches.len().saturating_sub(offset) > 25 {
            result.push_str(&format!("下一页 offset={}", offset + 25))
        }
        Ok(ToolResult::success(result))
    }

    fn prepared(&self, args: &Value, existing: &Rules) -> Result<Value, String> {
        let scene = args["scene"].as_str().ok_or("请指定触发场景")?;
        let key = if scene == "keyword" {
            keyword_key(args["keyword"].as_str().ok_or("请指定触发短语")?)?
        } else if let Some(word) = scene.strip_prefix(KEYWORD_PREFIX) {
            keyword_key(word)?
        } else {
            scene.to_owned()
        };
        let scene = key.as_str();
        let label = label(scene).ok_or("不支持该技能触发场景")?;
        let enabled = args["enabled"].as_bool().ok_or("请明确启用或关闭")?;
        let name = args["name"].as_str().ok_or("请指定技能名称")?;
        if !self.visible(name) {
            return Err("当前能力组合未开放该技能。".into());
        }
        let current = existing.get(scene);
        let selected = if enabled {
            let catalog = self.discovery.read();
            let skill = catalog
                .get(name)
                .ok_or("未找到该技能，请先用 list_skills 核对完整名称。")?;
            if !skill.compatibility.runtime_ready {
                return Err(skill.compatibility.reason.clone());
            }
            if !skill.path.is_file() {
                return Err("技能说明文件已移除，请先刷新技能列表。".into());
            }
            Binding::for_skill(skill)
        } else {
            current
                .filter(|b| b.name == name)
                .cloned()
                .ok_or("该技能未绑定此场景。")?
        };
        Ok(
            json!({"name":name,"scene":scene,"label":label,"enabled":enabled,"skill":selected,
            "previous":current,"scope":"当前档案的普通对话（自动、工作、创造）"}),
        )
    }

    fn change(&self, args: &Value) -> Result<ToolResult, String> {
        let mut conn = self.db.conn();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut bindings = read(&tx)?;
        let prepared = self.prepared(args, &bindings)?;
        if &prepared != args {
            return Err("技能来源或原规则已变更，请重新确认。".into());
        }
        let scene = args["scene"].as_str().unwrap();
        let enabled = args["enabled"] == true;
        if enabled {
            let binding: Binding =
                serde_json::from_value(args["skill"].clone()).map_err(|e| e.to_string())?;
            bindings.insert(scene.into(), binding);
        } else {
            bindings.remove(scene);
        }
        tx.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            rusqlite::params![KEY,serde_json::to_string(&bindings).map_err(|e|e.to_string())?]).map_err(|e|e.to_string())?;
        if read(&tx)? != bindings {
            return Err("技能触发规则回读不一致".into());
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(ToolResult::success_with_structured(
            format!(
                "已{}「{}」自动加载 {}。当前档案的新对话也生效，执行操作仍需原有权限。",
                if enabled { "启用" } else { "关闭" },
                args["label"].as_str().unwrap(),
                args["name"].as_str().unwrap()
            ),
            Some(json!({"scene":scene,"enabled":enabled,"name":args["name"]})),
        ))
    }
}
#[async_trait]
impl Tool for CatalogTool {
    fn name(&self) -> &str {
        if self.configure {
            "set_skill_trigger"
        } else {
            "list_skills"
        }
    }
    fn description(&self) -> &str {
        if self.configure {
            "按用户要求为当前档案的后续对话设置或关闭技能自动触发。用户确认后生效，不更改执行权限。"
        } else {
            "查询本轮可访问的技能名称、来源、可加载状态和自动触发场景。可按关键词筛选。"
        }
    }
    fn parameters(&self) -> Value {
        if self.configure {
            json!({"type":"object","properties":{"name":{"type":"string"},"scene":{"type":"string","enum":SCENES.iter().map(|(id,_)|*id).chain(["keyword"]).collect::<Vec<_>>()},"keyword":{"type":"string","description":"自定义场景 keyword 的触发短语，按用户原话填写，不含引号。"},"enabled":{"type":"boolean"}},"required":["name","scene","enabled"],"additionalProperties":false})
        } else {
            json!({"type":"object","properties":{"query":{"type":"string"},"offset":{"type":"integer","minimum":0}},"additionalProperties":false})
        }
    }
    fn risk_level(&self) -> RiskLevel {
        if self.configure {
            RiskLevel::High
        } else {
            RiskLevel::Low
        }
    }
    fn prepare_call_arguments(&self, _: &str, args: &mut Value) -> Result<(), String> {
        if self.configure {
            *args = self.prepared(args, &rules(&self.db)?)?
        }
        Ok(())
    }
    async fn execute(&self, args: Value) -> ToolResult {
        if self.configure {
            return ToolResult::error("保存技能规则需要通过审批。");
        }
        self.list(&args).unwrap_or_else(ToolResult::error)
    }
    async fn execute_with_context(
        &self,
        args: Value,
        context: &ToolExecutionContext,
    ) -> ToolResult {
        if !self.configure {
            return self.execute(args).await;
        }
        if !context.consumed_approval() {
            return ToolResult::error("本次设置尚未获批。");
        }
        self.change(&args).unwrap_or_else(ToolResult::error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn phrase_order_and_fallback_do_not_depend_on_insertion_order() {
        let mut rules = Rules::new();
        for key in [
            "document_edit",
            "keyword:复盘",
            "keyword:月度复盘",
            "keyword:绩效沟通",
            "keyword:sprint review",
        ] {
            rules.insert(
                key.into(),
                Binding {
                    name: key.into(),
                    path: "SKILL.md".into(),
                    source_id: "fixture".into(),
                },
            );
        }
        for (text, expected) in [
            ("请改写月度复盘文档", "keyword:月度复盘"),
            ("绩效沟通 月度复盘", "keyword:绩效沟通"),
            ("Sprint   REVIEW", "keyword:sprint review"),
            ("润色这段话", "document_edit"),
        ] {
            assert_eq!(
                matching_key(text, Some("document_edit"), &rules).as_deref(),
                Some(expected)
            );
        }
        assert!(keyword_key(" ").is_err());
        assert!(keyword_key("「测试」").is_err());
        assert_eq!(
            keyword_key(" Sprint  REVIEW ").unwrap(),
            "keyword:sprint review"
        );
    }
}
