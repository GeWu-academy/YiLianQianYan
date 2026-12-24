use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

use crate::tools::trait_def::RiskLevel;

use super::capability::{PermissionId, RequestedPermission, ResourceScope};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SideEffectKind {
    FileMutation,
    ProcessMutation,
    NetworkEgress,
    DesktopMutation,
    ExternalService,
    AgentDelegation,
    MemoryMutation,
    SkillConfiguration,
    PlanMutation,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ResourceDescriptor {
    File {
        path: String,
    },
    Shell {
        command: String,
        working_directory: Option<String>,
    },
    Process {
        action: String,
        pid: Option<u32>,
    },
    Network {
        url: String,
        method: String,
    },
    NetworkFromResponse {
        source: String,
        target_template: String,
        method: String,
    },
    Desktop {
        action: String,
        target: Option<String>,
    },
    Skill {
        name: String,
    },
    Agent {
        action: String,
    },
    Mcp {
        server_id: String,
        tool_name: String,
    },
    Subagent {
        name: String,
    },
    ChannelMessage {
        channel_id: String,
        account_id: String,
        run_id: String,
        action: String,
        peer_type: String,
        peer_id: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ToolSecurityDescriptor {
    pub tool_name: String,
    pub requested_permissions: Vec<RequestedPermission>,
    pub resources: Vec<ResourceDescriptor>,
    pub default_risk: RiskLevel,
    pub side_effects: Vec<SideEffectKind>,
}

impl ToolSecurityDescriptor {
    pub fn validate(&self) -> Result<(), DescriptorError> {
        if self.tool_name.trim().is_empty() {
            return Err(DescriptorError::InvalidDescriptor(
                "tool_name must not be empty".to_string(),
            ));
        }
        if self.requested_permissions.is_empty() {
            return Err(DescriptorError::InvalidDescriptor(format!(
                "tool {} declares no permissions",
                self.tool_name
            )));
        }
        if self.resources.is_empty() {
            return Err(DescriptorError::InvalidDescriptor(format!(
                "tool {} declares no resources",
                self.tool_name
            )));
        }
        let profile = builtin_descriptor_profile(self)?;
        if self.requested_permissions != profile.requested_permissions {
            return Err(DescriptorError::InvalidDescriptor(format!(
                "tool {} permissions do not match its built-in profile",
                self.tool_name
            )));
        }
        if self.default_risk < profile.minimum_risk {
            return Err(DescriptorError::InvalidDescriptor(format!(
                "tool {} risk {} is below its built-in minimum {}",
                self.tool_name, self.default_risk, profile.minimum_risk
            )));
        }
        if self.side_effects != profile.side_effects {
            return Err(DescriptorError::InvalidDescriptor(format!(
                "tool {} side effects do not match its built-in profile",
                self.tool_name
            )));
        }
        Ok(())
    }

    pub fn validate_for_tool(&self, expected_tool_name: &str) -> Result<(), DescriptorError> {
        self.validate()?;
        if self.tool_name != expected_tool_name {
            return Err(DescriptorError::InvalidDescriptor(format!(
                "descriptor tool {} does not match requested tool {expected_tool_name}",
                self.tool_name
            )));
        }
        Ok(())
    }
}

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum DescriptorError {
    #[error("unknown tool: {0}")]
    UnknownTool(String),
    #[error("tool {tool} is missing required argument {argument}")]
    MissingArgument {
        tool: String,
        argument: &'static str,
    },
    #[error("tool {tool} has invalid action {action}")]
    InvalidAction { tool: String, action: String },
    #[error("invalid security descriptor: {0}")]
    InvalidDescriptor(String),
}

struct DescriptorProfile {
    requested_permissions: Vec<RequestedPermission>,
    minimum_risk: RiskLevel,
    side_effects: Vec<SideEffectKind>,
}

fn builtin_descriptor_profile(
    descriptor: &ToolSecurityDescriptor,
) -> Result<DescriptorProfile, DescriptorError> {
    let tool_name = descriptor.tool_name.as_str();
    let invalid_resources = || {
        DescriptorError::InvalidDescriptor(format!(
            "tool {tool_name} resources do not match its built-in profile"
        ))
    };
    let profile = |requested_permissions, minimum_risk, side_effects| DescriptorProfile {
        requested_permissions,
        minimum_risk,
        side_effects,
    };
    let single_file = matches!(
        descriptor.resources.as_slice(),
        [ResourceDescriptor::File { path }] if !path.trim().is_empty()
    );

    let value = match tool_name {
        "read_file" if single_file => profile(
            vec![permission(
                PermissionId::FilesystemRead,
                ResourceScope::Workspace,
            )],
            RiskLevel::Low,
            vec![],
        ),
        "install_skill" => {
            let (permissions, effects) = skill_permissions(&descriptor.resources)?;
            profile(permissions, RiskLevel::High, effects)
        }
        "write_file" | "edit_file" if single_file => profile(
            vec![permission(
                PermissionId::FilesystemWrite,
                ResourceScope::Workspace,
            )],
            RiskLevel::Medium,
            vec![SideEffectKind::FileMutation],
        ),
        "grep" | "glob" if single_file => profile(
            vec![permission(
                PermissionId::FilesystemRead,
                ResourceScope::Workspace,
            )],
            RiskLevel::Low,
            vec![],
        ),
        "bash" | "workspace_git_write" | "workspace_lsp" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Shell { command, .. }] if !command.trim().is_empty() => profile(
                vec![permission(
                    PermissionId::ShellExecute,
                    ResourceScope::ShellCommand,
                )],
                RiskLevel::High,
                vec![SideEffectKind::ProcessMutation],
            ),
            _ => return Err(invalid_resources()),
        },
        "process" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Process { action, pid: None }] if action == "list" => profile(
                vec![permission(
                    PermissionId::ProcessInspect,
                    ResourceScope::Process,
                )],
                RiskLevel::Low,
                vec![],
            ),
            [ResourceDescriptor::Process {
                action,
                pid: Some(_),
            }] if action == "kill" => profile(
                vec![permission(
                    PermissionId::ProcessControl,
                    ResourceScope::Process,
                )],
                RiskLevel::High,
                vec![SideEffectKind::ProcessMutation],
            ),
            _ => return Err(invalid_resources()),
        },
        "download_image" => {
            let Some((ResourceDescriptor::File { path }, targets)) =
                descriptor.resources.split_last()
            else {
                return Err(invalid_resources());
            };
            if path.trim().is_empty() || !(1..=2).contains(&targets.len()) || !targets.iter().all(|t|matches!(t,ResourceDescriptor::Network{url,method} if method=="GET" && !url.trim().is_empty())) {return Err(invalid_resources());}
            profile(
                vec![
                    permission(PermissionId::NetworkRequest, ResourceScope::NetworkTarget),
                    permission(PermissionId::FilesystemWrite, ResourceScope::Workspace),
                ],
                RiskLevel::Medium,
                vec![SideEffectKind::NetworkEgress, SideEffectKind::FileMutation],
            )
        }
        "http_request" | "web_fetch" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Network { url, method }]
                if !url.trim().is_empty()
                    && !method.trim().is_empty()
                    && (tool_name != "web_fetch" || method == "GET") =>
            {
                let minimum_risk = match method.as_str() {
                    "GET" | "HEAD" | "OPTIONS" => RiskLevel::Medium,
                    _ => RiskLevel::High,
                };
                profile(
                    vec![permission(
                        PermissionId::NetworkRequest,
                        ResourceScope::NetworkTarget,
                    )],
                    minimum_risk,
                    vec![SideEffectKind::NetworkEgress],
                )
            }
            _ => return Err(invalid_resources()),
        },
        "ai_search" => match descriptor.resources.as_slice() {
            targets
                if (1..=5).contains(&targets.len())
                    && targets.iter().all(|target| {
                        matches!(target,ResourceDescriptor::Network{url,method} if matches!(
                            (url.as_str(), method.as_str()),
                            ("https://api.anysearch.com/v1/search", "POST")
                                | ("https://api.deepseek.com/v1/tools/search", "POST")
                                | ("https://api.tavily.com/search", "POST")
                                | ("https://api.search.brave.com/res/v1/web/search", "GET")
                                | ("https://api.bochaai.com/v1/web-search", "POST")
                                | ("https://api.bocha.cn/v1/web-search", "POST")
                        ))
                    }) =>
            {
                profile(
                    vec![permission(
                        PermissionId::NetworkRequest,
                        ResourceScope::NetworkTarget,
                    )],
                    RiskLevel::Medium,
                    vec![SideEffectKind::NetworkEgress],
                )
            }
            _ => return Err(invalid_resources()),
        },
        "vision_analysis" | "image_generation" => {
            if descriptor.resources.is_empty()||!descriptor.resources.iter().all(|resource|matches!(resource,ResourceDescriptor::Network{url,method} if (method=="POST"||(descriptor.tool_name=="image_generation"&&method=="GET"))&&url::Url::parse(url).ok().is_some_and(|target|matches!(target.scheme(),"http"|"https")&&target.host_str().is_some()&&target.username().is_empty()&&target.password().is_none()))){return Err(invalid_resources())}
            profile(
                vec![permission(
                    PermissionId::NetworkRequest,
                    ResourceScope::NetworkTarget,
                )],
                RiskLevel::Medium,
                vec![SideEffectKind::NetworkEgress],
            )
        }
        "software_sessions"
        | "software_observe"
        | "software_control"
        | "software_wechat_draft"
        | "software_wechat_send" => {
            let observe = matches!(tool_name, "software_sessions" | "software_observe");
            match descriptor.resources.as_slice() {
                [ResourceDescriptor::Desktop {
                    action,
                    target: Some(target),
                }] if action == tool_name && target.starts_with("software:") => profile(
                    vec![permission(
                        if observe {
                            PermissionId::DesktopObserve
                        } else {
                            PermissionId::DesktopInteract
                        },
                        ResourceScope::DesktopTarget,
                    )],
                    RiskLevel::High,
                    if observe {
                        vec![]
                    } else if tool_name == "software_wechat_send" {
                        vec![
                            SideEffectKind::DesktopMutation,
                            SideEffectKind::ExternalService,
                        ]
                    } else {
                        vec![SideEffectKind::DesktopMutation]
                    },
                ),
                _ => return Err(invalid_resources()),
            }
        }
        "visible_browser_tabs" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Desktop {
                action,
                target: None,
            }] if action == "visible_browser_tabs" => profile(
                vec![permission(
                    PermissionId::DesktopObserve,
                    ResourceScope::DesktopTarget,
                )],
                RiskLevel::High,
                vec![],
            ),
            _ => return Err(invalid_resources()),
        },
        "visible_browser_open"
        | "visible_browser_navigate"
        | "visible_browser_observe"
        | "visible_browser_click"
        | "visible_browser_fill"
        | "visible_browser_fill_credential"
        | "visible_browser_scroll"
        | "visible_browser_capture" => {
            let observe = matches!(
                tool_name,
                "visible_browser_observe" | "visible_browser_capture"
            );
            let method = if matches!(
                tool_name,
                "visible_browser_click"
                    | "visible_browser_fill"
                    | "visible_browser_fill_credential"
            ) {
                "POST"
            } else {
                "GET"
            };
            match descriptor.resources.as_slice() {
                [ResourceDescriptor::Network {
                    url,
                    method: actual_method,
                }, ResourceDescriptor::Desktop {
                    action,
                    target: Some(target),
                }] if action == tool_name
                    && target.starts_with("browser:")
                    && actual_method == method
                    && crate::browser::validate_browser_url(url).is_ok() =>
                {
                    let mut effects = vec![SideEffectKind::NetworkEgress];
                    if !observe {
                        effects.push(SideEffectKind::DesktopMutation);
                    }
                    profile(
                        vec![
                            permission(PermissionId::NetworkRequest, ResourceScope::NetworkTarget),
                            permission(
                                if observe {
                                    PermissionId::DesktopObserve
                                } else {
                                    PermissionId::DesktopInteract
                                },
                                ResourceScope::DesktopTarget,
                            ),
                        ],
                        RiskLevel::High,
                        effects,
                    )
                }
                _ => return Err(invalid_resources()),
            }
        }
        "open_url" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Network { url, method }, ResourceDescriptor::Desktop {
                action,
                target: Some(target),
            }] if !url.trim().is_empty()
                && method == "GET"
                && action == "open_url"
                && target == url =>
            {
                profile(
                    vec![
                        permission(PermissionId::NetworkRequest, ResourceScope::NetworkTarget),
                        permission(PermissionId::DesktopInteract, ResourceScope::DesktopTarget),
                    ],
                    RiskLevel::High,
                    vec![
                        SideEffectKind::NetworkEgress,
                        SideEffectKind::DesktopMutation,
                    ],
                )
            }
            _ => return Err(invalid_resources()),
        },
        "open_application" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Desktop {
                action,
                target: Some(target),
            }] if action == "open_application" && !target.trim().is_empty() => profile(
                vec![permission(
                    PermissionId::DesktopInteract,
                    ResourceScope::DesktopTarget,
                )],
                RiskLevel::High,
                vec![SideEffectKind::DesktopMutation],
            ),
            _ => return Err(invalid_resources()),
        },
        "mouse" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Desktop {
                action,
                target: None,
            }] if !action.trim().is_empty() => profile(
                vec![permission(
                    PermissionId::DesktopInteract,
                    ResourceScope::DesktopTarget,
                )],
                RiskLevel::High,
                vec![SideEffectKind::DesktopMutation],
            ),
            _ => return Err(invalid_resources()),
        },
        "keyboard" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Desktop {
                action,
                target: Some(target),
            }] if action == "keyboard_type" && !target.trim().is_empty() => profile(
                vec![permission(
                    PermissionId::DesktopInteract,
                    ResourceScope::DesktopTarget,
                )],
                RiskLevel::High,
                vec![SideEffectKind::DesktopMutation],
            ),
            [ResourceDescriptor::Desktop {
                action,
                target: None,
            }] if !action.trim().is_empty() && action != "type" && action != "keyboard_type" => {
                profile(
                    vec![permission(
                        PermissionId::DesktopInteract,
                        ResourceScope::DesktopTarget,
                    )],
                    RiskLevel::High,
                    vec![SideEffectKind::DesktopMutation],
                )
            }
            _ => return Err(invalid_resources()),
        },
        "screenshot" | "windows_list" | "ui_inspect" | "ui_find" => {
            match descriptor.resources.as_slice() {
                [ResourceDescriptor::Desktop { action, target }]
                    if action == tool_name
                        && (tool_name != "ui_find"
                            || target
                                .as_ref()
                                .is_some_and(|value| !value.trim().is_empty())) =>
                {
                    profile(
                        vec![permission(
                            PermissionId::DesktopObserve,
                            ResourceScope::DesktopTarget,
                        )],
                        RiskLevel::Low,
                        vec![],
                    )
                }
                _ => return Err(invalid_resources()),
            }
        }
        "windows_focus" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Desktop {
                action,
                target: Some(target),
            }] if action == tool_name && !target.trim().is_empty() => profile(
                vec![permission(
                    PermissionId::DesktopInteract,
                    ResourceScope::DesktopTarget,
                )],
                RiskLevel::Medium,
                vec![SideEffectKind::DesktopMutation],
            ),
            _ => return Err(invalid_resources()),
        },
        "ui_invoke" | "ui_set_value" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Desktop {
                action,
                target: Some(target),
            }] if action == tool_name && !target.trim().is_empty() => profile(
                vec![permission(
                    PermissionId::DesktopInteract,
                    ResourceScope::DesktopTarget,
                )],
                RiskLevel::High,
                vec![SideEffectKind::DesktopMutation],
            ),
            _ => return Err(invalid_resources()),
        },
        "set_skill_trigger" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Skill { name }] if !name.trim().is_empty() => profile(
                vec![permission(
                    PermissionId::SkillConfigure,
                    ResourceScope::DiscoveredSkill,
                )],
                RiskLevel::High,
                vec![SideEffectKind::SkillConfiguration],
            ),
            _ => return Err(invalid_resources()),
        },
        "load_skill" | "list_skills" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Skill { name }] if !name.trim().is_empty() => profile(
                vec![permission(
                    PermissionId::SkillLoad,
                    ResourceScope::DiscoveredSkill,
                )],
                RiskLevel::Low,
                vec![],
            ),
            _ => return Err(invalid_resources()),
        },
        "run_workflow" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Agent { action }] if action.starts_with("run_workflow:") => {
                profile(
                    vec![permission(
                        PermissionId::AgentPlan,
                        ResourceScope::AgentInternal,
                    )],
                    RiskLevel::Medium,
                    vec![],
                )
            }
            _ => return Err(invalid_resources()),
        },
        "create_document" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Agent { action }] if action == &descriptor.tool_name => profile(
                vec![permission(
                    PermissionId::AgentOutputWrite,
                    ResourceScope::AgentInternal,
                )],
                RiskLevel::Medium,
                vec![SideEffectKind::FileMutation],
            ),
            _ => return Err(invalid_resources()),
        },
        "schedule_todo" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Agent { action }] if action == &descriptor.tool_name => profile(
                vec![permission(
                    PermissionId::AgentPlan,
                    ResourceScope::AgentInternal,
                )],
                RiskLevel::Medium,
                vec![SideEffectKind::PlanMutation],
            ),
            _ => return Err(invalid_resources()),
        },
        "write_todos" | "ask_user" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Agent { action }] if action == &descriptor.tool_name => profile(
                vec![permission(
                    PermissionId::AgentPlan,
                    ResourceScope::AgentInternal,
                )],
                RiskLevel::Low,
                vec![],
            ),
            _ => return Err(invalid_resources()),
        },
        "save_memory" | "update_memory" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Agent { action }] if action == &descriptor.tool_name => profile(
                vec![permission(
                    PermissionId::AgentMemoryWrite,
                    ResourceScope::AgentInternal,
                )],
                RiskLevel::Medium,
                vec![SideEffectKind::MemoryMutation],
            ),
            _ => return Err(invalid_resources()),
        },
        "upscale_image" => match descriptor.resources.as_slice() {
            [ResourceDescriptor::File { path: input }, ResourceDescriptor::File { path: output }, ResourceDescriptor::Network { url, method }, ResourceDescriptor::NetworkFromResponse {
                source: status_source,
                target_template: status_template,
                method: status_method,
            }, ResourceDescriptor::NetworkFromResponse {
                source: download_source,
                target_template: download_template,
                method: download_method,
            }] if !input.trim().is_empty()
                && output == &upscale_output_path(input)
                && url == "https://bigjpg.com/api/task/"
                && method == "POST"
                && status_source == "bigjpg.task_id"
                && status_template == "https://bigjpg.com/api/task/{value}"
                && status_method == "GET"
                && download_source == "bigjpg.task_result.url"
                && download_template == "{value}"
                && download_method == "GET" =>
            {
                profile(
                    vec![
                        permission(PermissionId::FilesystemRead, ResourceScope::Workspace),
                        permission(PermissionId::FilesystemWrite, ResourceScope::Workspace),
                        permission(PermissionId::NetworkRequest, ResourceScope::NetworkTarget),
                    ],
                    RiskLevel::High,
                    vec![
                        SideEffectKind::FileMutation,
                        SideEffectKind::NetworkEgress,
                        SideEffectKind::ExternalService,
                    ],
                )
            }
            _ => return Err(invalid_resources()),
        },
        tool_name if tool_name.starts_with("qq_") => {
            let expected = match tool_name {
                "qq_account" => ("get_login_info", "account", PermissionId::MessagingRead),
                "qq_friends" => ("get_friend_list", "friends", PermissionId::MessagingRead),
                "qq_groups" => ("get_group_list", "groups", PermissionId::MessagingRead),
                "qq_group_info" => ("get_group_info", "group", PermissionId::MessagingRead),
                "qq_group_members" => (
                    "get_group_member_list",
                    "group",
                    PermissionId::MessagingRead,
                ),
                "qq_recent" => ("get_recent_contact", "recent", PermissionId::MessagingRead),
                "qq_private_history" => (
                    "get_friend_msg_history",
                    "private",
                    PermissionId::MessagingRead,
                ),
                "qq_group_history" => (
                    "get_group_msg_history",
                    "group",
                    PermissionId::MessagingRead,
                ),
                "qq_message" => ("get_msg", "message", PermissionId::MessagingRead),
                "qq_send_private" => ("send_private_msg", "private", PermissionId::MessagingSend),
                "qq_send_group" => ("send_group_msg", "group", PermissionId::MessagingSend),
                _ => return Err(DescriptorError::UnknownTool(tool_name.to_string())),
            };
            match descriptor.resources.as_slice() {
                [ResourceDescriptor::ChannelMessage {
                    channel_id,
                    account_id,
                    run_id,
                    action,
                    peer_type,
                    peer_id,
                }] if !channel_id.trim().is_empty()
                    && !account_id.trim().is_empty()
                    && !run_id.trim().is_empty()
                    && !peer_id.trim().is_empty()
                    && (!matches!(tool_name, "qq_send_private" | "qq_send_group")
                        || peer_id != "all")
                    && action == expected.0
                    && peer_type == expected.1 =>
                {
                    let (risk, side_effects) = if expected.2 == PermissionId::MessagingSend {
                        (RiskLevel::High, vec![SideEffectKind::ExternalService])
                    } else {
                        (RiskLevel::Low, vec![])
                    };
                    profile(
                        vec![permission(expected.2, ResourceScope::ChannelTarget)],
                        risk,
                        side_effects,
                    )
                }
                _ => return Err(invalid_resources()),
            }
        }
        "read_file" | "write_file" | "edit_file" | "grep" | "glob" => {
            return Err(invalid_resources())
        }
        // MCP tools: namespaced `mcp_*` names, always an external-service
        // invocation at minimum High risk regardless of any metadata claims.
        m if m.starts_with("mcp_") => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Mcp {
                server_id,
                tool_name,
            }] if !server_id.trim().is_empty() && !tool_name.trim().is_empty() => profile(
                vec![permission(
                    PermissionId::McpInvoke,
                    ResourceScope::McpServer,
                )],
                RiskLevel::High,
                vec![SideEffectKind::ExternalService],
            ),
            _ => return Err(invalid_resources()),
        },
        // Subagent tools: namespaced `subagent_*` names, always an
        // agent-delegation invocation at minimum High risk. The delegated
        // subagent identity is a trusted `ResourceDescriptor::Subagent` binding.
        m if m.starts_with("subagent_") => match descriptor.resources.as_slice() {
            [ResourceDescriptor::Subagent { name }] if !name.trim().is_empty() => profile(
                vec![permission(
                    PermissionId::AgentDelegate,
                    ResourceScope::Subagent,
                )],
                RiskLevel::High,
                vec![SideEffectKind::AgentDelegation],
            ),
            _ => return Err(invalid_resources()),
        },
        _ => return Err(DescriptorError::UnknownTool(descriptor.tool_name.clone())),
    };

    Ok(value)
}

fn required_string(tool: &str, args: &Value, key: &'static str) -> Result<String, DescriptorError> {
    args.get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(str::to_string)
        .ok_or_else(|| DescriptorError::MissingArgument {
            tool: tool.to_string(),
            argument: key,
        })
}

fn required_u32(tool: &str, args: &Value, key: &'static str) -> Result<u32, DescriptorError> {
    args.get(key)
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .ok_or_else(|| DescriptorError::MissingArgument {
            tool: tool.to_string(),
            argument: key,
        })
}

fn upscale_output_path(input_path: &str) -> String {
    let input = std::path::Path::new(input_path);
    let stem = input.file_stem().unwrap_or_default().to_string_lossy();
    let extension = input.extension().unwrap_or_default().to_string_lossy();
    let directory = input.parent().unwrap_or_else(|| std::path::Path::new("."));
    let output = if extension.is_empty() {
        directory.join(format!("{stem}_upscaled"))
    } else {
        directory.join(format!("{stem}_upscaled.{extension}"))
    };
    output.to_string_lossy().to_string()
}

fn permission(permission: PermissionId, scope: ResourceScope) -> RequestedPermission {
    permission.in_scope(scope)
}

fn skill_permissions(
    resources: &[ResourceDescriptor],
) -> Result<(Vec<RequestedPermission>, Vec<SideEffectKind>), DescriptorError> {
    let mut requested = vec![permission(
        PermissionId::FilesystemWrite,
        ResourceScope::Workspace,
    )];
    let mut effects = vec![SideEffectKind::FileMutation];
    if !matches!(resources.first(), Some(ResourceDescriptor::File{path}) if !path.is_empty()) {
        return Err(DescriptorError::InvalidDescriptor(
            "技能缺少目标文件".into(),
        ));
    }
    for resource in resources {
        match resource {
            ResourceDescriptor::File { path } if !path.is_empty() => {}
            ResourceDescriptor::Shell {
                command,
                working_directory: Some(dir),
            } if !command.is_empty() && !dir.is_empty() => {
                if !effects.contains(&SideEffectKind::ProcessMutation) {
                    requested.push(permission(
                        PermissionId::ShellExecute,
                        ResourceScope::ShellCommand,
                    ));
                    effects.push(SideEffectKind::ProcessMutation)
                }
            }
            ResourceDescriptor::Network { url, method }
                if method == "GET"
                    && matches!(
                        url.as_str(),
                        "https://pypi.org/simple"
                            | "https://files.pythonhosted.org/"
                            | "https://registry.npmjs.org/"
                    ) =>
            {
                if !effects.contains(&SideEffectKind::NetworkEgress) {
                    requested.push(permission(
                        PermissionId::NetworkRequest,
                        ResourceScope::NetworkTarget,
                    ));
                    effects.push(SideEffectKind::NetworkEgress)
                }
            }
            _ => {
                return Err(DescriptorError::InvalidDescriptor(
                    "技能安装资源无效".into(),
                ))
            }
        }
    }
    Ok((requested, effects))
}

fn finish(descriptor: ToolSecurityDescriptor) -> Result<ToolSecurityDescriptor, DescriptorError> {
    descriptor.validate()?;
    Ok(descriptor)
}

pub fn describe_builtin_tool(
    tool_name: &str,
    args: &Value,
) -> Result<ToolSecurityDescriptor, DescriptorError> {
    let descriptor = match tool_name {
        "read_file" => ToolSecurityDescriptor {
            tool_name: tool_name.to_string(),
            requested_permissions: vec![permission(
                PermissionId::FilesystemRead,
                ResourceScope::Workspace,
            )],
            resources: vec![ResourceDescriptor::File {
                path: required_string(tool_name, args, "path")?,
            }],
            default_risk: RiskLevel::Low,
            side_effects: vec![],
        },
        "install_skill" => {
            let path = required_string(tool_name, args, "path")?;
            let root = std::path::Path::new(&path)
                .parent()
                .ok_or_else(|| DescriptorError::InvalidDescriptor("缺少技能目录".into()))?;
            let mut resources = vec![ResourceDescriptor::File { path: path.clone() }];
            if let Some(files) = args["package"]["files"].as_array() {
                for name in files
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|n| *n != "SKILL.md")
                {
                    let file = crate::modules::capability::imports::normalize_skill_path(name)
                        .map_err(DescriptorError::InvalidDescriptor)?;
                    resources.push(ResourceDescriptor::File {
                        path: root.join(file).to_string_lossy().into_owned(),
                    });
                }
            }
            if let Some(steps) = args["setup"]["steps"].as_array() {
                for step in steps {
                    resources.push(ResourceDescriptor::Shell {
                        command: format!(
                            "{} {}",
                            required_string(tool_name, step, "program")?,
                            step["args"]
                        ),
                        working_directory: Some(required_string(tool_name, step, "cwd")?),
                    });
                }
            }
            if let Some(hosts) = args["setup"]["networks"].as_array() {
                for url in hosts.iter().filter_map(Value::as_str) {
                    resources.push(ResourceDescriptor::Network {
                        url: url.into(),
                        method: "GET".into(),
                    });
                }
            }
            let (requested_permissions, side_effects) = skill_permissions(&resources)?;
            ToolSecurityDescriptor {
                tool_name: tool_name.into(),
                requested_permissions,
                resources,
                default_risk: RiskLevel::High,
                side_effects,
            }
        }
        "write_file" | "edit_file" => ToolSecurityDescriptor {
            tool_name: tool_name.to_string(),
            requested_permissions: vec![permission(
                PermissionId::FilesystemWrite,
                ResourceScope::Workspace,
            )],
            resources: vec![ResourceDescriptor::File {
                path: required_string(tool_name, args, "path")?,
            }],
            default_risk: RiskLevel::Medium,
            side_effects: vec![SideEffectKind::FileMutation],
        },
        "grep" | "glob" => ToolSecurityDescriptor {
            tool_name: tool_name.to_string(),
            requested_permissions: vec![permission(
                PermissionId::FilesystemRead,
                ResourceScope::Workspace,
            )],
            resources: vec![ResourceDescriptor::File {
                path: args
                    .get("path")
                    .and_then(Value::as_str)
                    .unwrap_or(".")
                    .to_string(),
            }],
            default_risk: RiskLevel::Low,
            side_effects: vec![],
        },
        "bash" => ToolSecurityDescriptor {
            tool_name: tool_name.to_string(),
            requested_permissions: vec![permission(
                PermissionId::ShellExecute,
                ResourceScope::ShellCommand,
            )],
            resources: vec![ResourceDescriptor::Shell {
                command: required_string(tool_name, args, "command")?,
                working_directory: args.get("cwd").and_then(Value::as_str).map(str::to_string),
            }],
            default_risk: RiskLevel::High,
            side_effects: vec![SideEffectKind::ProcessMutation],
        },
        "process" => {
            let action = required_string(tool_name, args, "action")?;
            let (permission_id, risk, effects, pid) = match action.as_str() {
                "list" => (PermissionId::ProcessInspect, RiskLevel::Low, vec![], None),
                "kill" => (
                    PermissionId::ProcessControl,
                    RiskLevel::High,
                    vec![SideEffectKind::ProcessMutation],
                    Some(required_u32(tool_name, args, "pid")?),
                ),
                _ => {
                    return Err(DescriptorError::InvalidAction {
                        tool: tool_name.to_string(),
                        action,
                    });
                }
            };
            ToolSecurityDescriptor {
                tool_name: tool_name.to_string(),
                requested_permissions: vec![permission(permission_id, ResourceScope::Process)],
                resources: vec![ResourceDescriptor::Process { action, pid }],
                default_risk: risk,
                side_effects: effects,
            }
        }
        "download_image" => {
            let url = required_string(tool_name, args, "url")?;
            let pixiv = url == "https://www.pixiv.net/";
            let mut resources = vec![ResourceDescriptor::Network {
                url,
                method: "GET".into(),
            }];
            if pixiv {
                resources.push(ResourceDescriptor::Network {
                    url: "https://s.pximg.net/special/login-illusts/".into(),
                    method: "GET".into(),
                });
            }
            resources.push(ResourceDescriptor::File {
                path: required_string(tool_name, args, "path")?,
            });
            ToolSecurityDescriptor {
                tool_name: tool_name.to_string(),
                requested_permissions: vec![
                    permission(PermissionId::NetworkRequest, ResourceScope::NetworkTarget),
                    permission(PermissionId::FilesystemWrite, ResourceScope::Workspace),
                ],
                resources,
                default_risk: RiskLevel::Medium,
                side_effects: vec![SideEffectKind::NetworkEgress, SideEffectKind::FileMutation],
            }
        }
        "http_request" | "web_fetch" => {
            let method = if tool_name == "web_fetch" {
                "GET".to_owned()
            } else {
                args.get("method")
                    .and_then(Value::as_str)
                    .unwrap_or("GET")
                    .to_ascii_uppercase()
            };
            let risk = match method.as_str() {
                "GET" | "HEAD" | "OPTIONS" => RiskLevel::Medium,
                _ => RiskLevel::High,
            };
            ToolSecurityDescriptor {
                tool_name: tool_name.to_string(),
                requested_permissions: vec![permission(
                    PermissionId::NetworkRequest,
                    ResourceScope::NetworkTarget,
                )],
                resources: vec![ResourceDescriptor::Network {
                    url: required_string(tool_name, args, "url")?,
                    method,
                }],
                default_risk: risk,
                side_effects: vec![SideEffectKind::NetworkEgress],
            }
        }
        "open_url" => {
            let url = required_string(tool_name, args, "url")?;
            ToolSecurityDescriptor {
                tool_name: tool_name.to_string(),
                requested_permissions: vec![
                    permission(PermissionId::NetworkRequest, ResourceScope::NetworkTarget),
                    permission(PermissionId::DesktopInteract, ResourceScope::DesktopTarget),
                ],
                resources: vec![
                    ResourceDescriptor::Network {
                        url: url.clone(),
                        method: "GET".to_string(),
                    },
                    ResourceDescriptor::Desktop {
                        action: "open_url".to_string(),
                        target: Some(url),
                    },
                ],
                default_risk: RiskLevel::High,
                side_effects: vec![
                    SideEffectKind::NetworkEgress,
                    SideEffectKind::DesktopMutation,
                ],
            }
        }
        "open_application" => ToolSecurityDescriptor {
            tool_name: tool_name.to_string(),
            requested_permissions: vec![permission(
                PermissionId::DesktopInteract,
                ResourceScope::DesktopTarget,
            )],
            resources: vec![ResourceDescriptor::Desktop {
                action: "open_application".to_string(),
                target: Some(required_string(tool_name, args, "application")?),
            }],
            default_risk: RiskLevel::High,
            side_effects: vec![SideEffectKind::DesktopMutation],
        },
        "mouse" => ToolSecurityDescriptor {
            tool_name: tool_name.to_string(),
            requested_permissions: vec![permission(
                PermissionId::DesktopInteract,
                ResourceScope::DesktopTarget,
            )],
            resources: vec![ResourceDescriptor::Desktop {
                action: required_string(tool_name, args, "action")?,
                target: None,
            }],
            // Coordinate mouse interactions have no semantic UI target, so
            // even Owner must explicitly approve them.
            default_risk: RiskLevel::High,
            side_effects: vec![SideEffectKind::DesktopMutation],
        },
        "keyboard" => {
            let action = required_string(tool_name, args, "action")?;
            let (action, target) = if action == "type" {
                (
                    "keyboard_type".to_string(),
                    Some(required_string(tool_name, args, "target_application")?),
                )
            } else {
                (action, None)
            };
            ToolSecurityDescriptor {
                tool_name: tool_name.to_string(),
                requested_permissions: vec![permission(
                    PermissionId::DesktopInteract,
                    ResourceScope::DesktopTarget,
                )],
                resources: vec![ResourceDescriptor::Desktop { action, target }],
                // Raw keyboard input mutates the interactive desktop and must
                // remain explicitly approved even when the target is known.
                default_risk: RiskLevel::High,
                side_effects: vec![SideEffectKind::DesktopMutation],
            }
        }
        "screenshot" | "windows_list" | "ui_inspect" | "ui_find" => {
            let target = if tool_name == "ui_find" {
                Some(
                    args.get("selector")
                        .ok_or_else(|| DescriptorError::MissingArgument {
                            tool: tool_name.to_string(),
                            argument: "selector",
                        })?
                        .to_string(),
                )
            } else {
                args.get("selector")
                    .map(Value::to_string)
                    .or_else(|| args.get("monitor").map(Value::to_string))
            };
            ToolSecurityDescriptor {
                tool_name: tool_name.to_string(),
                requested_permissions: vec![permission(
                    PermissionId::DesktopObserve,
                    ResourceScope::DesktopTarget,
                )],
                resources: vec![ResourceDescriptor::Desktop {
                    action: tool_name.to_string(),
                    target,
                }],
                default_risk: RiskLevel::Low,
                side_effects: vec![],
            }
        }
        "windows_focus" => {
            let target = args
                .get("name")
                .map(Value::to_string)
                .or_else(|| args.get("process_id").map(Value::to_string))
                .ok_or_else(|| DescriptorError::MissingArgument {
                    tool: tool_name.to_string(),
                    argument: "name_or_process_id",
                })?;
            ToolSecurityDescriptor {
                tool_name: tool_name.to_string(),
                requested_permissions: vec![permission(
                    PermissionId::DesktopInteract,
                    ResourceScope::DesktopTarget,
                )],
                resources: vec![ResourceDescriptor::Desktop {
                    action: tool_name.to_string(),
                    target: Some(target),
                }],
                default_risk: RiskLevel::Medium,
                side_effects: vec![SideEffectKind::DesktopMutation],
            }
        }
        "ui_invoke" | "ui_set_value" => {
            let target = args
                .get("selector")
                .ok_or_else(|| DescriptorError::MissingArgument {
                    tool: tool_name.to_string(),
                    argument: "selector",
                })?
                .to_string();
            ToolSecurityDescriptor {
                tool_name: tool_name.to_string(),
                requested_permissions: vec![permission(
                    PermissionId::DesktopInteract,
                    ResourceScope::DesktopTarget,
                )],
                resources: vec![ResourceDescriptor::Desktop {
                    action: tool_name.to_string(),
                    target: Some(target),
                }],
                // Unknown UI semantics may submit or mutate external state.
                default_risk: RiskLevel::High,
                side_effects: vec![SideEffectKind::DesktopMutation],
            }
        }
        "set_skill_trigger" => ToolSecurityDescriptor {
            tool_name: tool_name.to_owned(),
            requested_permissions: vec![permission(
                PermissionId::SkillConfigure,
                ResourceScope::DiscoveredSkill,
            )],
            resources: vec![ResourceDescriptor::Skill {
                name: required_string(tool_name, args, "name")?,
            }],
            default_risk: RiskLevel::High,
            side_effects: vec![SideEffectKind::SkillConfiguration],
        },
        "load_skill" | "list_skills" => ToolSecurityDescriptor {
            tool_name: tool_name.to_string(),
            requested_permissions: vec![permission(
                PermissionId::SkillLoad,
                ResourceScope::DiscoveredSkill,
            )],
            resources: vec![ResourceDescriptor::Skill {
                name: if tool_name == "list_skills" {
                    "catalog".into()
                } else {
                    required_string(tool_name, args, "name")?
                },
            }],
            default_risk: RiskLevel::Low,
            side_effects: vec![],
        },
        "create_document" => ToolSecurityDescriptor {
            tool_name: tool_name.into(),
            requested_permissions: vec![permission(
                PermissionId::AgentOutputWrite,
                ResourceScope::AgentInternal,
            )],
            resources: vec![ResourceDescriptor::Agent {
                action: tool_name.into(),
            }],
            default_risk: RiskLevel::Medium,
            side_effects: vec![SideEffectKind::FileMutation],
        },
        "schedule_todo" => ToolSecurityDescriptor {
            tool_name: tool_name.to_owned(),
            requested_permissions: vec![permission(
                PermissionId::AgentPlan,
                ResourceScope::AgentInternal,
            )],
            resources: vec![ResourceDescriptor::Agent {
                action: tool_name.to_owned(),
            }],
            default_risk: RiskLevel::Medium,
            side_effects: vec![SideEffectKind::PlanMutation],
        },
        "write_todos" | "ask_user" => ToolSecurityDescriptor {
            tool_name: tool_name.to_string(),
            requested_permissions: vec![permission(
                PermissionId::AgentPlan,
                ResourceScope::AgentInternal,
            )],
            resources: vec![ResourceDescriptor::Agent {
                action: tool_name.to_string(),
            }],
            default_risk: RiskLevel::Low,
            side_effects: vec![],
        },
        "save_memory" | "update_memory" => ToolSecurityDescriptor {
            tool_name: tool_name.to_string(),
            requested_permissions: vec![permission(
                PermissionId::AgentMemoryWrite,
                ResourceScope::AgentInternal,
            )],
            resources: vec![ResourceDescriptor::Agent {
                action: tool_name.to_string(),
            }],
            default_risk: RiskLevel::Medium,
            side_effects: vec![SideEffectKind::MemoryMutation],
        },
        "upscale_image" => {
            let path = required_string(tool_name, args, "path")?;
            let output_path = upscale_output_path(&path);
            ToolSecurityDescriptor {
                tool_name: tool_name.to_string(),
                requested_permissions: vec![
                    permission(PermissionId::FilesystemRead, ResourceScope::Workspace),
                    permission(PermissionId::FilesystemWrite, ResourceScope::Workspace),
                    permission(PermissionId::NetworkRequest, ResourceScope::NetworkTarget),
                ],
                resources: vec![
                    ResourceDescriptor::File { path: path.clone() },
                    ResourceDescriptor::File { path: output_path },
                    ResourceDescriptor::Network {
                        url: "https://bigjpg.com/api/task/".to_string(),
                        method: "POST".to_string(),
                    },
                    ResourceDescriptor::NetworkFromResponse {
                        source: "bigjpg.task_id".to_string(),
                        target_template: "https://bigjpg.com/api/task/{value}".to_string(),
                        method: "GET".to_string(),
                    },
                    ResourceDescriptor::NetworkFromResponse {
                        source: "bigjpg.task_result.url".to_string(),
                        target_template: "{value}".to_string(),
                        method: "GET".to_string(),
                    },
                ],
                default_risk: RiskLevel::High,
                side_effects: vec![
                    SideEffectKind::FileMutation,
                    SideEffectKind::NetworkEgress,
                    SideEffectKind::ExternalService,
                ],
            }
        }
        _ => return Err(DescriptorError::UnknownTool(tool_name.to_string())),
    };

    finish(descriptor)
}
