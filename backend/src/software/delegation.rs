//! Restrictions are additive to registration grants and Gateway decisions.
use super::*;
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MountRules {
    pub revision: u64,
    pub conversations: Vec<String>,
    pub block_monitor: bool,
    pub block_actions: bool,
    pub block_send: bool,
}
impl MountRules {
    pub(super) fn admits(&self, title: &str) -> bool {
        self.conversations.is_empty() || self.conversations.iter().any(|s| s == title.trim())
    }
}
impl SoftwareRuntime {
    pub(crate) fn rules_for(&self, id: &str) -> MountRules {
        self.state.lock().rules.get(id).cloned().unwrap_or_default()
    }
    pub(crate) fn set_rules(
        &self,
        id: &str,
        mut rules: MountRules,
    ) -> Result<MountRules, SoftwareError> {
        let _guard = self.gate.lock();
        let app = self.registration(id)?;
        if rules.conversations.len() > 32
            || (!rules.conversations.is_empty() && app.config.adapter != "wechat")
            || rules.conversations.iter().any(|v| {
                v.trim().is_empty()
                    || v.trim() != v
                    || v.chars().count() > 150
                    || v.chars().any(char::is_control)
            })
        {
            return Err(SoftwareError::new(
                "invalid_scope",
                "请填写最多 32 个完整微信会话名，每个不超过 150 字",
            ));
        }
        rules.conversations.sort();
        rules.conversations.dedup();
        self.mutate(|state| {
            if state.rules.get(id).map_or(0, |r| r.revision) != rules.revision
                || state.registrations.get(id) != Some(&app)
            {
                return Err(SoftwareError::new(
                    "stale_software_revision",
                    "规则已变化，请重新打开。",
                ));
            }
            if let Some(reg) = state.registrations.get_mut(id) {
                reg.revision = reg.revision.checked_add(1).ok_or_else(|| {
                    SoftwareError::new("software_revision_overflow", "软件版本号无效")
                })?;
            }
            rules.revision += 1;
            state.rules.insert(id.into(), rules.clone());
            for session in state
                .sessions
                .values_mut()
                .filter(|s| s.registration_id == id && s.state != "released")
            {
                session.generation += 1;
            }
            Ok(())
        })?;
        self.epoch.fetch_add(1, Ordering::AcqRel);
        self.observations.lock().clear();
        if let Some(entry) = self.monitors.lock().get_mut(id) {
            entry.invalidate_content();
        }
        Ok(rules)
    }
    pub(super) fn require_whole_window(&self, id: &str) -> Result<(), SoftwareError> {
        if !self.rules_for(id).conversations.is_empty() {
            return Err(SoftwareError::new(
                "restricted_chat",
                "当前仅允许指定会话，已关闭整窗识别及通用控件读取。请使用会话读取。",
            ));
        }
        Ok(())
    }
    pub(crate) fn window_snapshot(
        &self,
        target: &SessionTarget,
    ) -> Result<serde_json::Value, SoftwareError> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let (_, reg) = self.session(target)?;
        self.require_whole_window(&reg.id)?;
        self.check_window_pixels()?;
        let before = self.verify_ai_allowed(target, "observe")?;
        if !before.visible || before.minimized {
            return Err(SoftwareError::new(
                "window_not_visible",
                "窗口不可见，画面已暂停。",
            ));
        }
        let bytes = self.host()?.preview_png(&before.identity)?;
        self.check_window_pixels()?;
        let after = self.verify_ai_allowed(target, "observe")?;
        self.require_whole_window(&reg.id)?;
        if after.identity != before.identity
            || after.mode != before.mode
            || !after.visible
            || after.minimized
        {
            return Err(SoftwareError::new(
                "stale_software_target",
                "窗口状态已变化，画面已丢弃。",
            ));
        }
        Ok(
            serde_json::json!({"png":STANDARD.encode(bytes),"at":chrono::Utc::now().timestamp_millis()}),
        )
    }
    pub(crate) fn inspect_controls(
        &self,
        target: SessionTarget,
    ) -> Result<serde_json::Value, SoftwareError> {
        let result = self.observe(target)?;
        let controls:Vec<_>=result.controls.iter().map(|c|serde_json::json!({
            "role":c.role,"name":c.name,"text":c.visible_text,"enabled":c.enabled,
            "invoke":c.can_invoke,"editable":c.can_set_value,"selected":c.selected,"toggle":c.toggle_state
        })).collect();
        Ok(serde_json::json!({"controls":controls,"truncated":result.truncated,"id":result.id}))
    }
}
