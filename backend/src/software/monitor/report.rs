use super::*;

impl MonitorStatus {
    // Process observation can continue after an HWND is rebuilt. Content permission
    // belongs to the original session and is never transferred by this report.
    fn for_session(&self, session: Option<&Session>) -> Self {
        let mut status = self.clone();
        let reason = match session {
            Some(s) if s.id == self.session_id && s.window.identity == self.target => {
                match s.state.as_str() {
                    "active" => return status,
                    "stopped" => "paused",
                    _ => "reconnect_required",
                }
            }
            _ => "reconnect_required",
        };
        status.content_state = reason;
        status.reading_chat = false;
        status
    }
}

impl SoftwareRuntime {
    pub(crate) fn monitor_statuses(&self) -> Vec<MonitorStatus> {
        let statuses: Vec<_> = self
            .monitors
            .lock()
            .values()
            .map(|e| e.status.clone())
            .collect();
        let state = self.state.lock();
        statuses
            .into_iter()
            .map(|s| s.for_session(state.sessions.get(&s.session_id)))
            .collect()
    }

    pub(crate) fn supervision_status(&self, session: &Session) -> serde_json::Value {
        let entries = self.monitors.lock();
        let Some(entry) = entries.get(&session.registration_id) else {
            return json!({"enabled":false,"controls":"off","next":"软件挂载 → 登记与许可 → 后台监管"});
        };
        if entry.status.session_id != session.id {
            return json!({"enabled":false,"controls":"other_session","next":"正在监管同一软件的其他窗口，可在登记与许可中切换"});
        }
        let status = entry.status.for_session(Some(session));
        json!({"enabled":true,"state":status.state,"controls":status.content_state,
            "reading_chat":status.reading_chat,"notifications":status.notification_state,
            "checked_at":status.checked_at,
            "last_event":status.latest.as_ref().map(|alert|json!({"id":alert.id,
                "kind":alert.kind,"observed_at":alert.observed_at}))})
    }
}
