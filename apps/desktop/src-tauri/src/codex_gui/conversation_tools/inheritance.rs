//! Resolve access on the calling PC before routing. Never authorize from MCP diagnostic tags.
use super::{protocol::identifier, Error, Result};
use crate::codex_gui::{connection::Connection, protocol::AccessMode};
use serde_json::Value;

pub(super) async fn caller_access(
    client: &Connection,
    params: &Value,
) -> Result<Option<AccessMode>> {
    let meta = &params["_meta"]["x-codex-turn-metadata"];
    if meta.get("thread_id").is_none() && meta.get("turn_id").is_none() {
        // Legacy clients have no live context. Keep their original workspace-only contract.
        return Ok(None);
    }
    let thread = meta["thread_id"].as_str().ok_or(Error::Invalid)?;
    let turn = meta["turn_id"].as_str().ok_or(Error::Invalid)?;
    identifier(thread)?;
    identifier(turn)?;
    if client.active_turn_id(thread).await.as_deref() != Some(turn) {
        return Err(Error::Changed);
    }
    // Query only an already loaded thread, with no permission overrides or conversation history.
    let snapshot = client.context_snapshot(thread).await?;
    let live = client.active_turn_id(thread).await;
    verified_access(meta, live.as_deref(), &snapshot).map(Some)
}

fn verified_access(meta: &Value, live: Option<&str>, snapshot: &Value) -> Result<AccessMode> {
    if live.is_none()
        || live != meta["turn_id"].as_str()
        || snapshot["thread"]["id"] != meta["thread_id"]
        || snapshot["thread"]["status"]["type"] != "active"
    {
        return Err(Error::Changed);
    }
    let access = effective_access(snapshot)?;
    // A different policy on the specific turn must never be widened by thread defaults.
    if meta
        .get("sandbox_mode")
        .is_some_and(|mode| *mode != serde_json::json!(access))
    {
        return Err(Error::Changed);
    }
    Ok(access)
}

fn effective_access(snapshot: &Value) -> Result<AccessMode> {
    match snapshot["sandbox"]["type"].as_str() {
        Some("readOnly") => Ok(AccessMode::ReadOnly),
        Some("workspaceWrite") => Ok(AccessMode::WorkspaceWrite),
        Some("dangerFullAccess") if snapshot["approvalPolicy"] == "never" => {
            Ok(AccessMode::DangerFullAccess)
        }
        _ => Err(Error::Changed),
    }
}

/// Let the destination enforce its policies. Never reapply a broader override on the first turn.
pub(super) fn destination_access(requested: AccessMode, response: &Value) -> Result<AccessMode> {
    let actual = effective_access(response)?;
    match (requested, actual) {
        (AccessMode::DangerFullAccess, _) | (_, AccessMode::ReadOnly) => Ok(actual),
        _ if requested == actual => Ok(actual),
        _ => Err(Error::Changed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn snapshot(mode: &str) -> Value {
        json!({"thread":{"id":"caller","status":{"type":"active"}},
            "sandbox":{"type":mode}, "approvalPolicy":"never"})
    }

    #[test]
    fn a_stale_turn_or_diagnostic_label_cannot_grant_access() {
        let meta =
            json!({"thread_id":"caller", "turn_id":"turn","sandbox_mode":"danger-full-access"});
        let full = snapshot("dangerFullAccess");
        for live in [None, Some("other")] {
            assert!(verified_access(&meta, live, &full).is_err());
        }
        for field in ["id", "status"] {
            let mut invalid = full.clone();
            invalid["thread"][field] = Value::Null;
            assert!(verified_access(&meta, Some("turn"), &invalid).is_err());
        }
        assert!(verified_access(&meta, Some("turn"), &snapshot("workspaceWrite")).is_err());
        let mut manual = full;
        manual["approvalPolicy"] = json!("on-request");
        assert!(verified_access(&meta, Some("turn"), &manual).is_err());
    }

    #[test]
    fn destination_can_restrict_but_never_widen_a_request() {
        use AccessMode::*;
        assert_eq!(
            destination_access(DangerFullAccess, &snapshot("workspaceWrite")).unwrap(),
            WorkspaceWrite
        );
        assert_eq!(
            destination_access(WorkspaceWrite, &snapshot("readOnly")).unwrap(),
            ReadOnly
        );
        assert!(destination_access(ReadOnly, &snapshot("workspaceWrite")).is_err());
        assert!(destination_access(WorkspaceWrite, &snapshot("dangerFullAccess")).is_err());
        assert!(destination_access(DangerFullAccess, &snapshot("externalSandbox")).is_err());
    }

    #[tokio::test]
    async fn create_uses_the_verified_turn_even_with_explicit_model_overrides() {
        use super::super::{operations, protocol};
        let root = tempfile::tempdir().unwrap();
        for (policy, mode, approval, reviewer) in [
            ("readOnly", "read-only", "on-request", "user"),
            (
                "workspaceWrite",
                "workspace-write",
                "on-request",
                "auto_review",
            ),
            ("dangerFullAccess", "danger-full-access", "never", "user"),
        ] {
            let meta = json!({"thread_id":"caller", "turn_id":"turn","sandbox_mode":mode});
            let tool = protocol::parse(&json!({"name":"gui_create_conversation",
                "arguments":{"requestId":"r","message":"hi","model":"override","effort":"high"}}))
            .unwrap();
            let protocol::Tool::Mutate(protocol::Mutation::Create(mut args)) = tool else {
                panic!()
            };
            args.inherited_access =
                Some(verified_access(&meta, Some("turn"), &snapshot(policy)).unwrap());
            let prepared = operations::prepare_create(root.path().canonicalize().unwrap(), args)
                .await
                .unwrap();
            assert_eq!(prepared.params["sandbox"], mode);
            assert_eq!(prepared.params["approvalPolicy"], approval);
            assert_eq!(prepared.params["approvalsReviewer"], reviewer);
        }
    }
}
