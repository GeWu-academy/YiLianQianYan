use super::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

impl Inventory {
    pub(super) fn remember_active_windows(&mut self) {
        self.interrupted_from.retain(|id, _| {
            self.sessions.get(id).is_some_and(|s| {
                s.state == "interrupted" || (s.state == "active" && s.window.mode == "independent")
            })
        });
        for s in self
            .sessions
            .values()
            .filter(|s| s.state == "active" && s.window.mode == "independent")
        {
            self.interrupted_from
                .entry(s.id.clone())
                .or_insert(s.generation);
        }
    }
}

// No native control IDs, observation data or application paths are saved in the job.
#[derive(Serialize, Deserialize)]
struct Pin {
    id: String,
    generation: u64,
    witness: String,
}

impl SoftwareRuntime {
    fn pin_window(
        &self,
        conversation: &str,
        workspace: &Option<String>,
        s: &Session,
    ) -> Result<Pin, String> {
        let reg = self
            .registration(&s.registration_id)
            .map_err(|e| e.to_string())?;
        let rules = self.rules_for(&reg.id);
        if !reg.config.allow_observe
            || (reg.config.workspace_id.is_some() && &reg.config.workspace_id != workspace)
            || !management::same_executable(&reg.config.executable, &s.window.identity.executable)
            || s.window.identity.process_started_at == 0
            || s.window.identity.pid == 0
        {
            return Err("原窗口不再具备任务要求的身份或权限".into());
        }
        let bytes = serde_json::to_vec(&(
            conversation,
            workspace,
            reg,
            rules,
            &s.id,
            &s.window.identity,
        ))
        .map_err(|e| e.to_string())?;
        Ok(Pin {
            id: s.id.clone(),
            generation: s.generation,
            witness: format!("{:x}", Sha256::digest(bytes)),
        })
    }

    pub(crate) fn checkpoint_windows(
        &self,
        conversation: &str,
        session_ids: &[String],
    ) -> Result<Value, String> {
        let workspace = self.db.conversation_workspace(conversation)?;
        let mut pins = Vec::new();
        for id in session_ids
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
        {
            let (session, origin) = {
                let state = self.state.lock();
                let session = state
                    .sessions
                    .get(id)
                    .filter(|s| s.state == "active" && s.window.mode == "independent")
                    .cloned()
                    .ok_or("只有仍活动的独立窗口可保存续办凭据")?;
                (session, state.interrupted_from.get(id).copied())
            };
            let mut pin = self.pin_window(conversation, &workspace, &session)?;
            pin.generation = origin.unwrap_or(session.generation);
            pins.push(pin);
        }
        serde_json::to_value(pins).map_err(|e| e.to_string())
    }

    // The caller validates the armed turn and workspace first. This only verifies
    // surviving processes. It never launches software, changes focus or repeats input.
    pub(crate) fn restore_windows(
        &self,
        conversation: &str,
        snapshot: &Value,
    ) -> Result<(), String> {
        let pins: Vec<Pin> = serde_json::from_value(snapshot.clone()).map_err(|e| e.to_string())?;
        if pins.is_empty() {
            return Ok(());
        }
        let _guard = self.gate.lock();
        let host = self.host().map_err(|e| e.to_string())?;
        let workspace = self.db.conversation_workspace(conversation)?;
        let state = self.state.lock().clone();
        let epoch = self.authorization_epoch();
        let mut updates = Vec::new();
        for pin in pins {
            let s = state.sessions.get(&pin.id).ok_or("原窗口已释放")?;
            let interrupted = s.state == "interrupted" && s.window.mode == "independent_unverified";
            let active = s.state == "active" && s.window.mode == "independent";
            let generation_matches = state.interrupted_from.get(&s.id) == Some(&pin.generation)
                || (active && s.generation == pin.generation);
            if !(interrupted || active)
                || !generation_matches
                || self.pin_window(conversation, &workspace, s)?.witness != pin.witness
                || state.sessions.values().any(|other| {
                    other.id != s.id
                        && other.window.identity == s.window.identity
                        && !matches!(other.state.as_str(), "released" | "interrupted" | "lost")
                })
                || state.operations.values().any(|op| {
                    op.record.session_id.as_ref() == Some(&s.id)
                        && matches!(op.record.state.as_str(), "running" | "result_unknown")
                })
            {
                return Err("软件会话、授权或原窗口已变化，请重新确认".into());
            }
            let live = host.verify(&s.window.identity).map_err(|e| e.to_string())?;
            if live.mode != "independent" || live.identity != s.window.identity || !live.visible {
                return Err("原独立窗口不可用，已暂停续办".into());
            }
            if interrupted {
                updates.push((pin.id, live));
            }
        }
        if workspace != self.db.conversation_workspace(conversation)? {
            return Err("任务工作区已变更".into());
        }
        if updates.is_empty() {
            return Ok(());
        }
        self.mutate(|next| {
            if next.revision != state.revision || self.authorization_epoch() != epoch {
                return Err(SoftwareError::new(
                    "stale_software_revision",
                    "Software changed during recovery",
                ));
            }
            for (id, window) in updates {
                let s = next.sessions.get_mut(&id).ok_or_else(|| {
                    SoftwareError::new(
                        "software_session_not_found",
                        "Window removed during recovery",
                    )
                })?;
                s.window = window;
                s.state = "active".into();
                s.generation = s.generation.checked_add(1).ok_or_else(|| {
                    SoftwareError::new("stale_software_target", "Window generation exhausted")
                })?;
                s.last_error = None;
            }
            Ok(())
        })
        .map_err(|e| e.to_string())
    }
}
