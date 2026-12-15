//! One visible, reviewable message per gateway decision. This is never a
//! general software-control grant or a new permission on the registration.
use super::*;
use sha2::{Digest, Sha256};

pub(super) struct WechatSend(pub(super) Arc<SoftwareRuntime>);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Message {
    recipient: String,
    #[serde(default)]
    current_only: bool,
    value: String,
    target: SessionTarget,
    registration_revision: u64,
    operation_id: String,
}

fn validate(recipient: &str, value: &str) -> Result<(), String> {
    if recipient.trim().is_empty()
        || recipient.trim() != recipient
        || recipient.chars().count() > 100
        || value.trim().is_empty()
        || value.len() > 1024
        || recipient.chars().chain(value.chars()).any(|c| {
            c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return Err("请提供唯一的微信会话名称和需要发送的单行正文，正文最长 1024 字节。".into());
    }
    Ok(())
}

impl WechatSend {
    fn parse(&self, value: &Value) -> Result<(Message, String), String> {
        let args: Message = serde_json::from_value(value.clone())
            .map_err(|_| "微信单次操作缺少有效的会话和消息参数")?;
        validate(&args.recipient, &args.value)?;
        uuid::Uuid::parse_str(&args.operation_id).map_err(|_| "缺少单次微信操作编号")?;
        self.0
            .check_wechat_target(&args.target, args.registration_revision)
            .map_err(|e| e.to_string())?;
        let session = self.0.binding(&args.target).map_err(|e| e.to_string())?;
        let digest = Sha256::digest(serde_json::to_vec(value).map_err(|e| e.to_string())?);
        Ok((args, format!("{session}:message:{digest:x}")))
    }
}

#[async_trait]
impl Tool for WechatSend {
    fn name(&self) -> &str {
        "software_wechat_send"
    }
    fn description(&self) -> &str {
        "申请向已连接的微信单聊或已打开的当前会话发送一条明确消息，必须展示收件人和正文供用户单次确认。不能用于仅写草稿。不同草稿不覆盖，结果未知不重试。"
    }
    fn parameters(&self) -> Value {
        json!({"type":"object","additionalProperties":false,"required":["recipient","value"],"properties":{
            "recipient":{"type":"string","description":"指定单聊填完整唯一名称。用户明确选择当前会话（含群聊）时填当前会话，由系统读取真实名称并锁定。"},
            "value":{"type":"string","description":"用户要发的原始正文，一行，不加引号、称呼或解释。"}
        }})
    }
    fn risk_level(&self) -> RiskLevel {
        RiskLevel::High
    }
    fn authorization_epoch(&self) -> Option<u64> {
        Some(self.0.authorization_epoch())
    }
    fn prepare_call_arguments(&self, conversation: &str, args: &mut Value) -> Result<(), String> {
        let obj = args.as_object_mut().ok_or("请指定微信收件人和正文")?;
        if obj.len() != 2 {
            return Err("微信发送只接受收件人和正文。".into());
        }
        validate(
            obj.get("recipient").and_then(Value::as_str).unwrap_or(""),
            obj.get("value").and_then(Value::as_str).unwrap_or(""),
        )?;
        let (target, revision) = self.0.wechat_send_target(conversation)?;
        self.0
            .check_wechat_target(&target, revision)
            .map_err(|e| e.to_string())?;
        if obj["recipient"]
            .as_str()
            .is_some_and(|name| matches!(name, "当前会话" | "当前聊天" | "当前群聊"))
        {
            let current = self.0.wechat_conversation(&target).map_err(|e| {
                format!("无法核实当前微信会话，请开启观察和正文读取并打开目标聊天。{e}")
            })?;
            let name = current.title.trim();
            validate(name, obj["value"].as_str().unwrap_or_default())?;
            obj.insert("recipient".into(), json!(name));
            obj.insert("current_only".into(), json!(true));
        }
        obj.insert("target".into(), json!(target));
        obj.insert("registration_revision".into(), json!(revision));
        obj.insert(
            "operation_id".into(),
            json!(uuid::Uuid::new_v4().to_string()),
        );
        Ok(())
    }
    fn security_descriptor(
        &self,
        value: &Value,
    ) -> Result<ToolSecurityDescriptor, DescriptorError> {
        let (_, binding) = self
            .parse(value)
            .map_err(DescriptorError::InvalidDescriptor)?;
        let descriptor = ToolSecurityDescriptor {
            tool_name: self.name().into(),
            requested_permissions: vec![
                PermissionId::DesktopInteract.in_scope(ResourceScope::DesktopTarget)
            ],
            resources: vec![ResourceDescriptor::Desktop {
                action: self.name().into(),
                target: Some(binding),
            }],
            default_risk: RiskLevel::High,
            side_effects: vec![
                SideEffectKind::DesktopMutation,
                SideEffectKind::ExternalService,
            ],
        };
        descriptor.validate_for_tool(self.name())?;
        Ok(descriptor)
    }
    async fn execute(&self, _: Value) -> ToolResult {
        ToolResult::error("微信发送必须经过本次消息的安全审批")
    }
    async fn execute_with_context(
        &self,
        value: Value,
        context: &ToolExecutionContext,
    ) -> ToolResult {
        let (args, binding) = match self.parse(&value) {
            Ok(v) => v,
            Err(e) => return ToolResult::error(e),
        };
        if !context.consumed_approval()
            || context.authorization_epoch() != self.authorization_epoch()
            || !context.authorized_desktop(self.name(), Some(&binding))
        {
            return failed(SoftwareError::new(
                "wechat_approval_required",
                "收件人、正文和窗口必须与本次批准完全一致。",
            ));
        }
        let Some(chat) = context.conversation_id().map(str::to_owned) else {
            return failed(SoftwareError::new("conversation_required", "缺少当前对话"));
        };
        let runtime = self.0.clone();
        let cancelled = Arc::new(AtomicBool::new(false));
        let mut guard = CancellationGuard {
            runtime: runtime.clone(),
            id: args.operation_id.clone(),
            cancelled: cancelled.clone(),
            armed: true,
        };
        let worker = tokio::task::spawn_blocking(move || {
            if cancelled.load(Ordering::Acquire) {
                return Err(SoftwareError::new("cancelled", "已取消微信发送"));
            }
            runtime.send_wechat_once(
                &chat,
                args.target,
                args.registration_revision,
                &args.recipient,
                &args.value,
                &args.operation_id,
                args.current_only,
            )
        });
        match tokio::time::timeout(Duration::from_secs(30), worker).await {
            Ok(Ok(Ok((session, proof)))) => {
                guard.armed = false;
                let envelope = json!({"state":"verified", "verification_scope":"wechat_outgoing_message",
                    "software":{"session":{"id":session.id,"generation":session.generation},"wechat_send":proof,"operation_id":guard.id}});
                ToolResult::success_with_structured(
                    format!("WECHAT_SEND_VERIFIED\n{envelope}"),
                    Some(envelope),
                )
            }
            Ok(Ok(Err(error))) => {
                guard.armed = false;
                failed_operation(error, &guard.id)
            }
            _ => failed_operation(
                SoftwareError::unknown("发送状态未确认，请在微信核对。不会自动重试。"),
                &guard.id,
            ),
        }
    }
}
