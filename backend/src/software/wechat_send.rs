use super::*;
use serde_json::{json, Value};

pub(super) fn is_send_button(control: &SoftwareControl) -> bool {
    let label = control
        .name
        .trim()
        .replace([' ', '（', '）', '(', ')', '&'], "")
        .to_lowercase();
    let id = control.automation_id.to_ascii_lowercase();
    matches!(label.as_str(), "发送" | "发送s" | "send" | "sends")
        || matches!(
            id.as_str(),
            "send" | "send_btn" | "send_button" | "sendbutton"
        )
}

impl SoftwareRuntime {
    // Summarize availability only. A closed observation switch must not expose
    // the window identity, executable path, conversation or monitor contents.
    pub(crate) fn wechat_status(&self, conversation: &str) -> Result<Value, String> {
        let workspace = self.db.conversation_workspace(conversation)?;
        let (registered, active, stopped) = {
            let state = self.state.lock();
            let mut registered = Vec::new();
            let mut stopped = 0;
            let mut active = Vec::new();
            for app in state.registrations.values().filter(|app| {
                app.config.adapter == "wechat"
                    && (app.config.workspace_id.is_none() || app.config.workspace_id == workspace)
            }) {
                registered.push(app.id.clone());
                for s in state
                    .sessions
                    .values()
                    .filter(|s| s.registration_id == app.id)
                {
                    match s.state.as_str() {
                        "active" => active.push((
                            s.clone(),
                            app.config.allow_observe,
                            app.config.allow_actions,
                        )),
                        "stopped" | "result_unknown" => stopped += 1,
                        _ => {}
                    }
                }
            }
            (registered, active, stopped)
        };
        let monitoring = self
            .monitor_statuses()
            .iter()
            .filter(|m| registered.contains(&m.registration_id))
            .count();
        let monitored_sessions = active
            .iter()
            .filter(|(session, _, _)| self.supervision_status(session)["enabled"] == true)
            .count();
        Ok(json!({
            "registered":registered.len(), "connected":active.len(), "paused_or_unconfirmed":stopped,
            "observable":active.iter().filter(|(_,read,_)| *read).count(),
            "controllable":active.iter().filter(|(_,read,write)| *read && *write).count(),
            "monitor_enabled":monitoring,"monitored_sessions":monitored_sessions,
            "next":if active.is_empty() {"在软件挂载中连接微信，或核对已停止的会话"}
              else if !active.iter().any(|(_,read,_)|*read) {"微信已连接，未允许常规观察。可在登记与许可管理授权。仅发送一条消息可使用单次审批。"}
              else if monitoring==0 {"当前项目内微信未开启后台监管。软件挂载 → 登记与许可 → 后台监管"}
              else if monitored_sessions==0 {"已开启后台监管，但目标不是当前活动窗口，选择当前窗口并切换监管"}
              else {"已开启后台监管。controls=watching 表示读到控件，reading_chat=true 才表示读到微信会话。reconnect_required 表示窗口变化，需重新连接"}
        }))
    }

    pub(crate) fn wechat_send_target(
        &self,
        conversation: &str,
    ) -> Result<(SessionTarget, u64), String> {
        self.ready().map_err(|e| e.to_string())?;
        let workspace = self.db.conversation_workspace(conversation)?;
        let state = self.state.lock();
        let mut matches = state.sessions.values().filter_map(|session| {
            let app = state.registrations.get(&session.registration_id)?;
            (session.state == "active"
                && app.config.adapter == "wechat"
                && (app.config.workspace_id.is_none() || app.config.workspace_id == workspace))
                .then(|| (session.target(), app.revision))
        });
        let target = matches
            .next()
            .ok_or("没有可发送的微信连接。请在软件挂载中连接微信，核对待确认操作或恢复会话。")?;
        if matches.next().is_some() {
            return Err("当前有多个微信窗口。请在软件挂载中仅保留本次使用的微信连接。".into());
        }
        Ok(target)
    }

    pub(crate) fn check_wechat_target(
        &self,
        target: &SessionTarget,
        revision: u64,
    ) -> Result<Session, SoftwareError> {
        let (session, app) = self.session(target)?;
        if session.state != "active" || app.config.adapter != "wechat" || revision != app.revision {
            return Err(SoftwareError::new(
                "wechat_target_changed",
                "微信会话或登记已变更，请重新核对。",
            ));
        }
        if matches!(session.window.mode.as_str(), "isolated" | "virtual") {
            return Err(SoftwareError::new(
                "wechat_target_hidden",
                "请先将微信切回主桌面。",
            ));
        }
        Ok(session)
    }

    // Only called by the dedicated tool after consumption of a one-message
    // approval. This operation does not modify the registration's permissions.
    pub(crate) fn send_wechat_once(
        &self,
        conversation: &str,
        target: SessionTarget,
        revision: u64,
        recipient: &str,
        text: &str,
        operation_id: &str,
        current_only: bool,
    ) -> Result<(Session, WechatSendReceipt), SoftwareError> {
        let prior = self.check_wechat_target(&target, revision)?;
        let mut evidence = None;
        let session = self.run_operation(
            operation_id,
            &prior.registration_id,
            Some(&target.session_id),
            "wechat_send",
            json!([
                conversation,
                target,
                revision,
                recipient,
                text,
                current_only
            ]),
            |cancel| {
                let rules = self.rules_for(&prior.registration_id);
                if rules.block_send
                    || rules.block_actions
                    || !rules.admits(recipient)
                    || (!rules.conversations.is_empty() && !current_only)
                {
                    return Err(SoftwareError::new(
                        "restricted_chat",
                        "托管规则不允许发送或切换到该会话。",
                    ));
                }
                let actual = self
                    .wechat_send_target(conversation)
                    .map_err(|e| SoftwareError::new("wechat_scope_changed", e))?;
                if actual != (target.clone(), revision) {
                    return Err(SoftwareError::new(
                        "wechat_scope_changed",
                        "微信连接已变化，此确认已失效。",
                    ));
                }
                let identity = self.check_wechat_target(&target, revision)?.window.identity;
                let host = self.host()?;
                host.verify(&identity)?;
                Self::check_cancel(cancel)?;
                if current_only && self.wechat_conversation(&target)?.title.trim() != recipient {
                    return Err(SoftwareError::new(
                        "wechat_target_changed",
                        "审批后当前聊天已改变，请重新核对收件人。",
                    ));
                }
                let proof =
                    host.send_wechat_message(&identity, recipient, text, cancel, current_only)?;
                if !proof.confirms_local_send(recipient) {
                    return Err(SoftwareError::unknown(
                        "微信发送证据不完整，请检查原会话，切勿重发。",
                    ));
                }
                let state = host
                    .verify(&identity)
                    .map_err(|_| SoftwareError::unknown("提交后原窗口已变化，请人工核对。"))?;
                evidence = Some(proof);
                self.replace_window(&target, state, None, false, cancel)
                    .map_err(|_| SoftwareError::unknown("微信回执保存状态未确认，请人工核对。"))
            },
        )?;
        let proof = evidence.ok_or_else(|| {
            SoftwareError::new(
                "operation_already_consumed",
                "此微信操作已处理，不重复提交。",
            )
        })?;
        Ok((session, proof))
    }
}
