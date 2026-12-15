//! Session-scoped presentation. The desktop sees only the user's current preview.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

#[derive(Clone, PartialEq, Eq)]
pub(super) struct PreviewPin {
    session: String,
    identity: WindowIdentity,
    revision: u64,
}

impl SoftwareRuntime {
    pub fn desktop_locations(
        &self,
        target: &SessionTarget,
    ) -> Result<SoftwareDesktops, SoftwareError> {
        let (session, _) = self.session(target)?;
        self.host()?.desktops(&session.window.identity)
    }

    pub fn move_desktop(
        &self,
        target: SessionTarget,
        desktop: &str,
        operation: &str,
    ) -> Result<Session, SoftwareError> {
        let destination = match desktop {
            "new" => "new".to_owned(),
            _ => uuid::Uuid::parse_str(desktop)
                .map_err(|_| SoftwareError::new("invalid_desktop", "请重新选择 Windows 桌面"))?
                .to_string(),
        };
        let registration = self.cleanup_session(&target)?.registration_id;
        self.run_operation(
            operation,
            &registration,
            Some(&target.session_id),
            "move_desktop",
            json!({"target":target,"desktop":destination}),
            |token| {
                let (session, _) = self.session(&target)?;
                if session.state != "active" {
                    return Err(SoftwareError::new(
                        "software_session_inactive",
                        "请先恢复软件会话",
                    ));
                }
                Self::check_cancel(token)?;
                let window = self
                    .host()?
                    .move_desktop(&session.window.identity, &destination)?;
                if window.identity != session.window.identity {
                    return Err(SoftwareError::unknown("窗口已变化，无法确认移动结果"));
                }
                self.replace_window(&target, window, None, false, token)
            },
        )
    }

    pub fn pin_preview(&self, target: SessionTarget) -> Result<(), SoftwareError> {
        let (session, registration) = self.session(&target)?;
        self.require_whole_window(&registration.id)?;
        self.check_window_pixels()?;
        let window = self.verify_ai_allowed(&target, "observe")?;
        if window.identity != session.window.identity || !window.visible || window.minimized {
            return Err(SoftwareError::new(
                "window_unavailable",
                "请先找回原窗口再打开桌面预览",
            ));
        }
        *self.desktop_preview.lock() = Some(PreviewPin {
            session: session.id,
            identity: window.identity,
            revision: registration.revision,
        });
        Ok(())
    }

    pub fn unpin_preview(&self, session: &str) {
        let mut slot = self.desktop_preview.lock();
        if slot.as_ref().is_some_and(|pin| pin.session == session) {
            slot.take();
        }
    }

    pub fn preview_session(&self) -> Option<String> {
        self.desktop_preview
            .lock()
            .as_ref()
            .map(|pin| pin.session.clone())
    }

    fn preview_target(
        &self,
        pin: &PreviewPin,
    ) -> Result<(SessionTarget, String, bool), SoftwareError> {
        let target = self
            .state
            .lock()
            .sessions
            .get(&pin.session)
            .map(Session::target)
            .ok_or_else(|| SoftwareError::new("software_session_not_found", "软件会话已结束"))?;
        let (session, registration) = self.session(&target)?;
        if session.window.identity != pin.identity || registration.revision != pin.revision {
            return Err(SoftwareError::new(
                "stale_software_target",
                "软件窗口或许可发生变化",
            ));
        }
        self.require_whole_window(&registration.id)?;
        self.check_window_pixels()?;
        let current = self.verify_ai_allowed(&target, "observe")?;
        if current.identity != pin.identity {
            return Err(SoftwareError::new("stale_software_target", "原窗口已关闭"));
        }
        Ok((
            target,
            registration.config.name,
            current.visible && !current.minimized,
        ))
    }

    pub fn read_preview(&self, paused: bool) -> Result<Value, SoftwareError> {
        let Some(pin) = self.desktop_preview.lock().clone() else {
            return Ok(Value::Null);
        };
        let Ok((target, name, visible)) = self.preview_target(&pin) else {
            let mut slot = self.desktop_preview.lock();
            if slot.as_ref() == Some(&pin) {
                slot.take();
            }
            return Ok(Value::Null);
        };
        let mut data = json!({"session_id":pin.session,"name":name,"paused":true});
        if paused || !visible {
            return Ok(data);
        }
        let frame = self.host()?.preview_png(&pin.identity);
        if self.desktop_preview.lock().as_ref() != Some(&pin)
            || !self
                .preview_target(&pin)
                .is_ok_and(|(current, _, visible)| current == target && visible)
        {
            return Ok(Value::Null);
        }
        match frame {
            Ok(bytes) => {
                data["paused"] = false.into();
                data["png"] = STANDARD.encode(bytes).into();
            }
            Err(_) => data["error"] = "此窗口暂时无法提供画面".into(),
        }
        Ok(data)
    }
}
