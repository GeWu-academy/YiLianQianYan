//! Build a concrete, reviewable plan from the files in a received package.
//! Only the gateway-approved plan runs. No string from SKILL.md is a command.
use crate::tools::{http_client::fetch::bundle::Bundle, ToolExecutionContext};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

#[derive(Serialize)]
pub(super) struct Step {
    label: String,
    program: String,
    args: Vec<String>,
    cwd: String,
    kind: &'static str,
}
#[derive(Serialize, Default)]
pub(super) struct Plan {
    pub steps: Vec<Step>,
    pub dependencies: Vec<String>,
    pub networks: Vec<&'static str>,
    pub notes: Vec<String>,
}

fn executable(name: &str) -> Result<PathBuf, String> {
    let exe = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.into()
    };
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|p| p.is_absolute())
        .map(|p| p.join(&exe))
        .find(|p| p.is_file())
        .ok_or_else(|| format!("未找到 {name} 运行环境，请先安装并加入 PATH 后重试。"))
}
fn text(p: &Path) -> String {
    p.to_string_lossy().to_string()
}

impl Plan {
    fn push(&mut self, kind: &'static str, label: &str, program: &Path, args: &[&str], cwd: &Path) {
        self.steps.push(Step {
            label: label.into(),
            program: text(program),
            args: args.iter().map(|s| s.to_string()).collect(),
            cwd: text(cwd),
            kind,
        });
    }

    pub fn build(
        bundle: &Bundle,
        root: &Path,
        selected: Option<&str>,
        arguments: &[String],
    ) -> Result<Self, String> {
        let mut plan = Self::default();
        let names = bundle.files.keys().map(String::as_str).collect::<Vec<_>>();
        let files = |extension: &str| {
            names
                .iter()
                .copied()
                .filter(|name| name.ends_with(extension))
                .collect::<Vec<_>>()
        };
        let python_scripts = files(".py");
        let node_scripts = names
            .iter()
            .copied()
            .filter(|p| {
                [".js", ".mjs", ".cjs"].iter().any(|ext| p.ends_with(ext))
                    && !p.starts_with("vendor/")
            })
            .collect::<Vec<_>>();
        let requirements = ["requirements.txt", "scripts/requirements.txt"]
            .into_iter()
            .filter(|name| bundle.files.contains_key(*name))
            .collect::<Vec<_>>();
        let project = requirements.is_empty()
            && (bundle.files.contains_key("pyproject.toml")
                || bundle.files.contains_key("setup.py"));
        let mut python = None;
        if !python_scripts.is_empty() || !requirements.is_empty() || project {
            let mut interpreter = executable("python").or_else(|_| executable("python3"))?;
            if !requirements.is_empty() || project {
                plan.push(
                    "setup",
                    "创建技能独立 Python 环境",
                    &interpreter,
                    &["-I", "-m", "venv", ".venv"],
                    root,
                );
                interpreter = root.join(if cfg!(windows) {
                    ".venv/Scripts/python.exe"
                } else {
                    ".venv/bin/python"
                });
                let wheels = names
                    .iter()
                    .any(|p| p.starts_with("wheels/") && p.ends_with(".whl"));
                let mut args = vec![
                    "-I",
                    "-m",
                    "pip",
                    "--isolated",
                    "--disable-pip-version-check",
                    "install",
                    "--no-input",
                    "--no-cache-dir",
                    "--retries",
                    "1",
                    "--timeout",
                    "25",
                ];
                if wheels {
                    args.extend(["--no-index", "--find-links", "wheels"]);
                } else {
                    args.extend(["--index-url", "https://pypi.org/simple"]);
                    plan.networks
                        .extend(["https://pypi.org/simple", "https://files.pythonhosted.org/"]);
                }
                if project {
                    args.push(".");
                    plan.dependencies.push(
                        if bundle.files.contains_key("pyproject.toml") {
                            "pyproject.toml"
                        } else {
                            "setup.py"
                        }
                        .into(),
                    );
                }
                for requirement in requirements {
                    args.extend(["-r", requirement]);
                    plan.dependencies.push(requirement.into());
                }
                plan.push("setup", "安装 Python 依赖", &interpreter, &args, root);
                plan.push(
                    "check",
                    "核对 Python 依赖关系",
                    &interpreter,
                    &[
                        "-I",
                        "-m",
                        "pip",
                        "--isolated",
                        "--disable-pip-version-check",
                        "check",
                    ],
                    root,
                );
            }
            if !python_scripts.is_empty() {
                let mut args = vec!["-I", "-m", "compileall", "-q", "--"];
                args.extend(python_scripts.iter().map(|s| *s));
                plan.push("check", "检查 Python 脚本语法", &interpreter, &args, root);
            }
            python = Some(interpreter);
        }
        let mut node = None;
        if !node_scripts.is_empty()
            || names
                .iter()
                .any(|p| matches!(*p, "package.json" | "scripts/package.json"))
        {
            let runtime = executable("node")?;
            for manifest in ["package.json", "scripts/package.json"] {
                let Some(data) = bundle.files.get(manifest) else {
                    continue;
                };
                let spec: Value =
                    serde_json::from_slice(data).map_err(|_| format!("无法解析 {manifest}"))?;
                let dir = Path::new(manifest).parent().unwrap();
                if ![
                    "dependencies",
                    "devDependencies",
                    "optionalDependencies",
                    "peerDependencies",
                ]
                .iter()
                .any(|key| spec[*key].as_object().is_some_and(|v| !v.is_empty()))
                {
                    continue;
                }
                let cwd = root.join(dir);
                let cli = if cfg!(windows) {
                    let cli = runtime
                        .parent()
                        .unwrap()
                        .join("node_modules/npm/bin/npm-cli.js");
                    if !cli.is_file() {
                        return Err("Node.js 未附带 npm，请先配置 npm。".into());
                    }
                    cli
                } else {
                    executable("npm")?
                        .canonicalize()
                        .map_err(|e| e.to_string())?
                };
                let cli = text(&cli);
                let locked = ["package-lock.json", "npm-shrinkwrap.json"]
                    .iter()
                    .any(|file| {
                        bundle
                            .files
                            .contains_key(&dir.join(file).to_string_lossy().replace('\\', "/"))
                    });
                plan.dependencies.push(manifest.into());
                let local = spec["dependencies"].as_object().is_some_and(|deps| {
                    !deps.is_empty()
                        && deps
                            .values()
                            .all(|v| v.as_str().is_some_and(|v| v.starts_with("file:")))
                }) && [
                    "devDependencies",
                    "optionalDependencies",
                    "peerDependencies",
                ]
                .iter()
                .all(|key| spec[*key].is_null());
                let mut args = vec![
                    cli.as_str(),
                    if locked { "ci" } else { "install" },
                    "--ignore-scripts",
                    "--no-audit",
                    "--no-fund",
                    "--no-update-notifier",
                    "--fetch-retries=1",
                ];
                if !locked {
                    args.push("--package-lock=false")
                }
                if local {
                    args.push("--offline")
                } else {
                    args.push("--registry=https://registry.npmjs.org/");
                    if !plan.networks.contains(&"https://registry.npmjs.org/") {
                        plan.networks.push("https://registry.npmjs.org/")
                    }
                }
                plan.push(
                    "setup",
                    "安装技能目录内的 Node.js 依赖",
                    &runtime,
                    &args,
                    &cwd,
                );
                plan.push(
                    "check",
                    "核对 Node.js 依赖树",
                    &runtime,
                    &[&cli, "ls", "--all", "--offline", "--ignore-scripts"],
                    &cwd,
                );
            }
            for script in &node_scripts {
                plan.push(
                    "check",
                    "检查 Node.js 脚本语法",
                    &runtime,
                    &["--check", "--", script],
                    root,
                );
            }
            node = Some(runtime);
        }
        let checks = if let Some(script) = selected {
            if !python_scripts.contains(&script) && !node_scripts.contains(&script) {
                return Err("验证入口必须是本技能包内的 Python 或 Node.js 脚本。".into());
            }
            vec![script]
        } else {
            names
                .iter()
                .copied()
                .filter(|file| {
                    let stem = Path::new(file)
                        .file_stem()
                        .and_then(|v| v.to_str())
                        .unwrap_or_default();
                    matches!(
                        stem,
                        "smoke"
                            | "smoke_test"
                            | "smoke-test"
                            | "self_test"
                            | "self-test"
                            | "selftest"
                    ) && (python_scripts.contains(file) || node_scripts.contains(file))
                        && (!file.contains('/')
                            || file.starts_with("scripts/")
                            || file.starts_with("tests/"))
                })
                .collect()
        };
        if checks.is_empty() {
            for entry in python_scripts.iter().chain(node_scripts.iter()).copied() {
                if !entry.starts_with("scripts/")
                    && !matches!(entry, "main.py" | "main.js" | "cli.py" | "cli.js")
                {
                    continue;
                }
                let script = String::from_utf8_lossy(&bundle.files[entry]);
                if !script.contains("ArgumentParser(") && !script.contains("--help") {
                    continue;
                }
                let runtime = if entry.ends_with(".py") {
                    python.as_ref()
                } else {
                    node.as_ref()
                }
                .ok_or("缺少运行环境")?;
                plan.push("entry", "检查命令行入口", runtime, &[entry, "--help"], root);
            }
        }
        for entry in checks {
            let executable = if entry.ends_with(".py") {
                python.as_ref()
            } else {
                node.as_ref()
            }
            .ok_or("缺少运行环境")?;
            if entry.starts_with('-') {
                return Err("验证入口需要是普通脚本路径。".into());
            }
            let mut args = vec![entry];
            if selected.is_some() {
                args.extend(arguments.iter().map(String::as_str));
            }
            if arguments
                .iter()
                .any(|a| matches!(a.as_str(), "--help" | "-h" | "--version"))
            {
                plan.push("entry", "检查命令行入口", executable, &args, root);
            } else {
                plan.push("smoke", "运行技能自检", executable, &args, root);
            }
        }
        if names
            .iter()
            .any(|name| name.ends_with(".sh") || name.ends_with(".ps1") || name.ends_with(".ts"))
        {
            plan.notes
                .push("已保留 Shell、PowerShell 或 TypeScript 文件，未自动运行这些入口。".into());
        }
        Ok(plan)
    }

    pub async fn execute(&self, context: &ToolExecutionContext) -> Result<Vec<Value>, String> {
        let mut completed = Vec::new();
        let env = BTreeMap::from([
            ("PYTHONUTF8".into(), "1".into()),
            ("PYTHONNOUSERSITE".into(), "1".into()),
            ("PIP_NO_INPUT".into(), "1".into()),
        ]);
        for (i, step) in self.steps.iter().enumerate() {
            let args = step.args.iter().map(String::as_str).collect::<Vec<_>>();
            let res = crate::isolation::run_managed_process_with_registry(
                &step.program,
                &args,
                &step.cwd,
                &env,
                if step.kind == "setup" { 180000 } else { 45000 },
                &context.managed_process_registry,
                Some(format!("{}-{i}", context.tool_call_id)),
                "install_skill",
            )
            .await;
            if res.timed_out {
                return Err(format!("{}超时，已终止本次检查。", step.label));
            }
            if res.exit_code != Some(0) {
                let error = if res.stderr.trim().is_empty() {
                    &res.stdout
                } else {
                    &res.stderr
                };
                let last = error
                    .lines()
                    .rev()
                    .find(|s| !s.trim().is_empty())
                    .unwrap_or("未收到退出信息");
                let hint = if crate::safety::contains_sensitive_content(last) {
                    "错误详情含敏感内容，已省略。".to_string()
                } else {
                    crate::utils::text::truncate_chars(last, 300)
                };
                let code = res
                    .exit_code
                    .map_or_else(|| "无法启动".to_string(), |code| format!("退出码 {code}"));
                return Err(format!("{}未通过（{code}）。{hint}", step.label));
            }
            let mut evidence = json!({"label":step.label,"kind":step.kind,"exit_code":0});
            if matches!(step.kind, "smoke" | "entry") {
                if serde_json::from_str::<Value>(res.stdout.trim())
                    .is_ok_and(|v| v["ok"] == false || v["success"] == false)
                {
                    return Err(format!("{} 报告执行失败。", step.args[0]));
                }
                evidence["script"] = json!(step.args[0]);
                evidence["arguments"] = json!(step.args[1..]);
            }
            completed.push(evidence);
        }
        Ok(completed)
    }
}
