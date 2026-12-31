//! Check the destination's actual grants before sending the first message or a new idle turn.
use super::{
    inheritance::effective_access,
    operations::{active_turn, require_project, Backend},
    Error, Result,
};
use crate::codex_gui::protocol::AccessMode;
use serde_json::{json, Value};

/// A new conversation has no rollout to reread. Reject incompatible grants before its first turn.
pub(super) fn created(requested: AccessMode, snapshot: &Value) -> Result<AccessMode> {
    let policy = Policy::limited(requested, snapshot)?;
    if policy.changed {
        return Err(Error::Changed);
    }
    Ok(policy.mode)
}

pub(super) async fn prepare_append(
    backend: &impl Backend,
    snapshot: &Value,
    expected_cwd: Option<&str>,
    prompt: &mut Value,
) -> Result<()> {
    let id = snapshot["thread"]["id"].as_str().ok_or(Error::Changed)?;
    let Some(saved) = backend.saved_access(id).await? else {
        // Legacy conversations have no independent access choice. Leave their live policy intact.
        return Ok(());
    };
    let mut policy = Policy::limited(saved, snapshot)?;
    if policy.changed {
        // A loaded thread can silently ignore resume overrides. Change the defaults, then read
        // them back before sending anything. Never rely on an empty update acknowledgement.
        let mut update = policy.params.clone();
        update["threadId"] = json!(id);
        backend.request("thread/settings/update", update).await?;
        let confirmed = backend
            .request("thread/resume", json!({"threadId": id}))
            .await?;
        if active_turn(id, &confirmed)?.is_some() {
            return Err(Error::Changed);
        }
        require_project(&confirmed["thread"], expected_cwd)?;
        policy = policy.confirmed(&confirmed)?;
    }
    let fields = policy.params.as_object().ok_or(Error::Changed)?;
    for (key, value) in fields {
        // Replacing a named profile with a legacy sandbox could drop additional restrictions.
        if !(policy.named_profile && key == "sandboxPolicy") {
            prompt[key] = value.clone();
        }
    }
    Ok(())
}

struct Policy {
    mode: AccessMode,
    params: Value,
    changed: bool,
    named_profile: bool,
}

impl Policy {
    fn limited(saved: AccessMode, snapshot: &Value) -> Result<Self> {
        use AccessMode::*;
        let actual = effective_access(snapshot)?;
        let mode = match (saved, actual) {
            (ReadOnly, _) | (_, ReadOnly) => ReadOnly,
            (WorkspaceWrite, _) | (_, WorkspaceWrite) => WorkspaceWrite,
            _ => DangerFullAccess,
        };
        let granted = controls(snapshot)?;
        let mut params = granted.clone();
        if mode != actual {
            mode.apply_to_turn(&mut params);
            // In a restricted sandbox, "never" denies requests for more access.
            if actual != DangerFullAccess && granted["approvalPolicy"] == "never" {
                params["approvalPolicy"] = json!("never");
            }
        }
        if saved == ReadOnly {
            params["approvalsReviewer"] = json!("user");
        }
        if mode != DangerFullAccess {
            params["sandboxPolicy"]["networkAccess"] = json!(false);
        }
        if mode == WorkspaceWrite {
            params["sandboxPolicy"]["writableRoots"] = json!([]);
        }
        let changed = params != granted;
        let named_profile = !snapshot["activePermissionProfile"].is_null();
        if named_profile && (changed || !snapshot["activePermissionProfile"]["id"].is_string()) {
            return Err(Error::Changed);
        }
        Ok(Self {
            mode,
            params,
            changed,
            named_profile,
        })
    }

    fn confirmed(&self, snapshot: &Value) -> Result<Self> {
        let next = Self::limited(self.mode, snapshot)?;
        if next.changed
            || (self.params["approvalPolicy"] == "never"
                && next.params["approvalPolicy"] != "never")
            || (self.params["approvalsReviewer"] == "user"
                && next.params["approvalsReviewer"] != "user")
            || self.temp_access_widened(&next)
        {
            return Err(Error::Changed);
        }
        Ok(next)
    }

    fn temp_access_widened(&self, next: &Self) -> bool {
        next.mode == AccessMode::WorkspaceWrite
            && ["excludeTmpdirEnvVar", "excludeSlashTmp"]
                .iter()
                .any(|key| {
                    self.params["sandboxPolicy"][key] == true
                        && next.params["sandboxPolicy"][key] != true
                })
    }
}

fn controls(snapshot: &Value) -> Result<Value> {
    if !matches!(
        snapshot["approvalPolicy"].as_str(),
        Some("never" | "on-request")
    ) || !matches!(
        snapshot["approvalsReviewer"].as_str(),
        Some("user" | "auto_review")
    ) {
        return Err(Error::Changed);
    }
    Ok(json!({
        "sandboxPolicy": snapshot["sandbox"],
        "approvalPolicy": snapshot["approvalPolicy"],
        "approvalsReviewer": snapshot["approvalsReviewer"],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use AccessMode::*;

    fn workspace() -> Value {
        json!({
            "sandbox": {"type":"workspaceWrite","networkAccess":false,"writableRoots":[],
                "excludeTmpdirEnvVar":true,"excludeSlashTmp":true},
            "approvalPolicy":"never","approvalsReviewer":"user",
        })
    }

    #[test]
    fn a_narrower_sandbox_must_preserve_a_ban_on_approval_requests() {
        let requested = Policy::limited(ReadOnly, &workspace()).unwrap();
        assert!(requested.changed);
        assert_eq!(requested.params["approvalPolicy"], "never");
        let mut grant = json!({"sandbox":{"type":"readOnly","networkAccess":false},
            "approvalPolicy":"on-request","approvalsReviewer":"user"});
        assert!(requested.confirmed(&grant).is_err());
        grant["approvalPolicy"] = json!("never");
        assert!(requested.confirmed(&grant).is_ok());
    }

    #[test]
    fn clamping_extra_roots_must_not_unlock_temp_folders_or_automatic_review() {
        let mut extra = workspace();
        extra["sandbox"]["writableRoots"] = json!(["/other"]);
        let requested = Policy::limited(WorkspaceWrite, &extra).unwrap();
        assert!(requested.changed);
        assert!(requested.confirmed(&workspace()).is_ok());
        for (key, value) in [
            ("/sandbox/excludeTmpdirEnvVar", json!(false)),
            ("/sandbox/excludeSlashTmp", json!(false)),
            ("/approvalsReviewer", json!("auto_review")),
        ] {
            let mut widened = workspace();
            *widened.pointer_mut(key).unwrap() = value;
            assert!(requested.confirmed(&widened).is_err());
        }
    }

    #[test]
    fn named_profiles_may_be_retained_but_never_replaced_to_force_a_downgrade() {
        let mut grant = workspace();
        grant["activePermissionProfile"] = json!({"id":"custom"});
        let accepted = Policy::limited(DangerFullAccess, &grant).unwrap();
        assert!(accepted.named_profile);
        assert!(!accepted.changed);
        assert!(Policy::limited(ReadOnly, &grant).is_err());
        grant["activePermissionProfile"] = json!({});
        assert!(Policy::limited(DangerFullAccess, &grant).is_err());
    }
}
