//! Install the exact package reviewed in this conversation. Never parse
//! executable commands from third-party prose or replay the download.
use super::{setup::Plan, SkillDiscovery};
use crate::modules::memory_skill::store::{validate_skill_name, ManagedSkillStore};
use crate::tools::http_client::fetch::{FetchedSkill, SkillSources};
use crate::tools::{RiskLevel, Tool, ToolExecutionContext, ToolResult};
use async_trait::async_trait;
use parking_lot::RwLock;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

const MARKER: &str = ".yilian-preparing";
const REPORT: &str = ".yilian-verification.json";

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failing_setup_discards_only_its_own_pending_directory() {
        let temp = std::env::temp_dir().join(format!("yilian-skill-{}", uuid::Uuid::new_v4()));
        let owned = temp.join("demo");
        let guard = PendingDirectory::begin(&owned).unwrap();
        fs::write(owned.join("SKILL.md"), "test").unwrap();
        assert!(PendingDirectory::begin(&owned).is_err());
        fs::write(temp.join("untouched"), "keep").unwrap();
        drop(guard);
        assert!(!owned.exists());
        assert_eq!(fs::read_to_string(temp.join("untouched")).unwrap(), "keep");
        fs::remove_file(temp.join("untouched")).unwrap();
        fs::remove_dir(temp).unwrap();
    }
    #[test]
    fn approval_includes_every_file_command_and_dependency_host() {
        use crate::safety::{describe_builtin_tool, PermissionId, ResourceDescriptor};
        let args = json!({"path":"skills/demo/SKILL.md","package":{"files":["SKILL.md","assets/data","requirements.txt"]},"setup":{"steps":[{"program":"python","args":["-m","venv",".venv"],"cwd":"skills/demo"}],"networks":["https://pypi.org/simple"]}});
        let desc = describe_builtin_tool("install_skill", &args).unwrap();
        assert_eq!(
            desc.resources
                .iter()
                .filter(|f| matches!(f, ResourceDescriptor::File { .. }))
                .count(),
            3
        );
        for expected in [
            PermissionId::FilesystemWrite,
            PermissionId::ShellExecute,
            PermissionId::NetworkRequest,
        ] {
            assert!(desc
                .requested_permissions
                .iter()
                .any(|p| p.permission == expected));
        }
    }
}

pub(crate) struct InstallSkillTool {
    pub store: ManagedSkillStore,
    pub sources: Arc<SkillSources>,
    pub discovery: Arc<RwLock<SkillDiscovery>>,
    pub refresh: Box<dyn Fn() + Send + Sync>,
}

// Use the final directory throughout: Python environments contain absolute
// paths. Discovery ignores the directory until verification commits it.
struct PendingDirectory {
    root: PathBuf,
    owner: String,
}
impl PendingDirectory {
    fn begin(root: &Path) -> Result<Self, String> {
        fs::create_dir_all(root.parent().ok_or("技能缺少父目录")?).map_err(|e| e.to_string())?;
        fs::create_dir(root).map_err(|e| format!("无法新建技能目录，未覆盖原内容。{e}"))?;
        let owner = uuid::Uuid::new_v4().to_string();
        fs::write(root.join(MARKER), &owner).map_err(|e| e.to_string())?;
        Ok(Self {
            root: root.into(),
            owner,
        })
    }
    fn commit(&self) -> Result<(), String> {
        fs::remove_file(self.root.join(MARKER)).map_err(|e| e.to_string())
    }
}
impl Drop for PendingDirectory {
    fn drop(&mut self) {
        if fs::read_to_string(self.root.join(MARKER)).ok().as_deref() == Some(&self.owner) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }
}

pub(crate) fn verification(root: &Path) -> Option<Value> {
    let report: Value = serde_json::from_slice(&fs::read(root.join(REPORT)).ok()?).ok()?;
    Some(report)
}

fn verify_files(root: &Path, source: &FetchedSkill) -> Result<(), String> {
    if let Some(bundle) = &source.bundle {
        for (file, expected) in &bundle.files {
            let actual = fs::read(root.join(file)).map_err(|e| format!("无法回读 {file}。{e}"))?;
            if &actual != expected {
                return Err(format!("文件校验失败，{file} 与已确认的版本不一致。"));
            }
        }
    } else if fs::read(root.join("SKILL.md")).map_err(|e| e.to_string())?
        != source.content.as_bytes()
    {
        return Err("技能说明回读不一致。".into());
    }
    Ok(())
}

fn check_references(source: &FetchedSkill) -> Result<(), String> {
    let pattern = regex::Regex::new(
        r"(?:scripts|references|assets|resources|templates)/[\p{L}0-9_./-]+\.[a-zA-Z0-9]+",
    )
    .unwrap();
    for item in pattern.find_iter(&source.content) {
        let prior = &source.content[..item.start()];
        if (prior.ends_with('/') && !prior.ends_with("./")) || prior.ends_with("https:") {
            continue;
        }
        if !source
            .bundle
            .as_ref()
            .is_some_and(|bundle| bundle.files.contains_key(item.as_str()))
        {
            return Err(format!("缺少技能说明引用的 {}。请使用包含配套文件的 ZIP 或指向完整技能目录的 GitHub 链接。",item.as_str()));
        }
    }
    Ok(())
}

impl InstallSkillTool {
    fn prepare(
        &self,
        conversation: &str,
        args: &Value,
    ) -> Result<(Value, FetchedSkill, Plan), String> {
        let name = args["name"].as_str().ok_or("缺少技能名称")?;
        validate_skill_name(name).map_err(|e| e.to_string())?;
        let root = self.store.root().join(name);
        if self.discovery.read().get(name).is_some() || root.exists() {
            return Err(format!(
                "技能 {name} 已存在，未覆盖。可用 load_skill 查看已安装版本。"
            ));
        }
        let source = self.sources.get(
            conversation,
            args["sha256"].as_str().unwrap_or_default(),
            args["url"].as_str().unwrap_or_default(),
        )?;
        check_references(&source)?;
        let mut prepared = json!({"name":name,"path":root.join("SKILL.md"),"url":source.url,"sha256":source.digest,"bytes":source.content.len()});
        let mut plan = Plan::default();
        if let Some(bundle) = &source.bundle {
            let selected = args["verify_script"].as_str();
            let arguments = match args.get("verify_args") {
                Some(value) => serde_json::from_value::<Vec<String>>(value.clone())
                    .map_err(|_| "验证参数需要字符串数组")?,
                None => Vec::new(),
            };
            if selected.is_some() {
                prepared["verify_script"] = args["verify_script"].clone();
                prepared["verify_args"] = json!(arguments)
            }
            plan = Plan::build(bundle, &root, selected, &arguments)?;
            prepared["package"] = bundle.inventory();
            prepared["bytes"] = json!(bundle.bytes);
            prepared["setup"] = json!(plan);
        }
        Ok((prepared, source, plan))
    }

    async fn install(
        &self,
        args: &Value,
        context: &ToolExecutionContext,
    ) -> Result<ToolResult, String> {
        let (prepared, source, plan) =
            self.prepare(context.conversation_id().ok_or("缺少对话上下文")?, args)?;
        if &prepared != args {
            return Err("技能路径、文件或验证命令已改变，请重新确认。".into());
        }
        if !plan.steps.is_empty() && !context.consumed_approval() {
            return Err("需要核对依赖和验证命令后才能执行。".into());
        }
        let name = args["name"].as_str().ok_or("缺少技能名称")?;
        let root = self.store.root().join(name);
        let path = root.join("SKILL.md");
        let mut report = None;
        if let Some(bundle) = &source.bundle {
            let pending = PendingDirectory::begin(&root)?;
            for (file, content) in &bundle.files {
                let target = root.join(file);
                fs::create_dir_all(target.parent().ok_or("缺少资源目录")?)
                    .map_err(|e| e.to_string())?;
                fs::write(target, content).map_err(|e| format!("写入 {file} 失败。{e}"))?;
            }
            verify_files(&root, &source)?;
            let checks = plan.execute(context).await?;
            verify_files(&root, &source)?;
            let tested = checks.iter().any(|step| step["kind"] == "smoke");
            let compatibility = super::SkillCompatibility::inspect(
                &source.content,
                self.discovery.read().available_tools(),
            );
            let status = if !compatibility.runtime_ready {
                "missing_tools"
            } else if tested {
                "tested"
            } else if checks.iter().any(|step| step["kind"] == "entry") {
                "entry_checked"
            } else if checks.is_empty() {
                "files_checked"
            } else {
                "environment_checked"
            };
            let record = json!({"status":status,"files":bundle.files.len(),"sha256":bundle.digest,"source":source.url,
                "dependencies":plan.dependencies,"checks":checks,"notes":plan.notes,"verified_at":chrono::Utc::now().timestamp_millis()});
            fs::write(
                root.join(REPORT),
                serde_json::to_vec(&record).map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            pending.commit()?;
            report = Some(record);
        } else {
            self.store
                .create(name, &source.content)
                .map_err(|e| e.to_string())?;
            verify_files(&root, &source)?;
        }
        (self.refresh)();
        let catalog = self.discovery.read();
        let skill = catalog
            .get(name)
            .filter(|s| s.path == path)
            .ok_or("文件已写入，但技能目录尚未识别它，请刷新技能列表。")?;
        let ready = skill.compatibility.runtime_ready;
        if skill.clone().load_content()?.as_bytes() != source.content.as_bytes() {
            return Err("技能加载器读到的说明与审批版本不一致。".into());
        }
        let functional_verified = ready && report.as_ref().is_some_and(|r| r["status"] == "tested");
        let summary = if !ready {
            skill.compatibility.reason.to_owned()
        } else {
            match report.as_ref().and_then(|r| r["status"].as_str()) {
                Some("tested") => "已安装并实际运行自检，所有检查通过。".into(),
                Some("entry_checked") => {
                    "已安装并实际启动命令行入口，尚未验证具体业务功能。".into()
                }
                Some("environment_checked") => {
                    "已安装并检查依赖或语法，未提供功能自检入口。".into()
                }
                _ => "已安装，文件回读和技能发现通过，未执行功能自检。".into(),
            }
        };
        Ok(ToolResult::success_with_structured(
            format!(
                "{summary} 技能 {name}，位置 {}。{} ",
                path.display(),
                plan.notes.join(" ")
            ),
            Some(
                json!({"name":name,"path":path,"url":source.url,"sha256":source.digest,"runtime_ready":ready,"functional_verified":functional_verified,"verification":report}),
            ),
        ))
    }
}

#[async_trait]
impl Tool for InstallSkillTool {
    fn name(&self) -> &str {
        "install_skill"
    }
    fn description(&self) -> &str {
        "安装当前对话中 web_fetch 获取的技能目录或 ZIP。保留资源、脚本和引用，为 Python 和 Node.js 安装独立依赖，运行经用户核准的自检。仅新建，不覆盖。"
    }
    fn parameters(&self) -> Value {
        json!({"type":"object","properties":{
            "name":{"type":"string","description":"技能目录名，不含路径"},
            "url":{"type":"string","description":"web_fetch 返回的来源网址"},
            "sha256":{"type":"string","description":"web_fetch 返回的整包 SHA-256，单文件使用原文摘要"},
            "verify_script":{"type":"string","description":"可选，包内独立验证脚本的相对路径，例如 scripts/check.py。不填会查找 smoke_test、self_test 等标准入口。"},
            "verify_args":{"type":"array","items":{"type":"string"},"description":"可选，传给验证脚本的参数，逐项填写"}
        },"required":["name","url","sha256"],"additionalProperties":false})
    }
    fn risk_level(&self) -> RiskLevel {
        RiskLevel::High
    }
    fn prepare_call_arguments(&self, conversation: &str, args: &mut Value) -> Result<(), String> {
        *args = self.prepare(conversation, args)?.0;
        Ok(())
    }
    async fn execute(&self, _: Value) -> ToolResult {
        ToolResult::error("安装技能需要通过安全网关。")
    }
    async fn execute_with_context(
        &self,
        args: Value,
        context: &ToolExecutionContext,
    ) -> ToolResult {
        self.install(&args, context)
            .await
            .unwrap_or_else(ToolResult::error)
    }
}
