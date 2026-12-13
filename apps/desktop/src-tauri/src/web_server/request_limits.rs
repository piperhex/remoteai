use crate::codex_gui::dictation::MAX_AUDIO_BYTES;

const JSON_RESERVE_BYTES: usize = 64 * 1024;
const TRANSCRIBE_COMMAND: &str = "codex_gui_dictation_transcribe";
const AUDIO_REQUEST_BYTES: usize = MAX_AUDIO_BYTES.div_ceil(3) * 4 + JSON_RESERVE_BYTES;

pub(super) fn read_limit(policy_bytes: usize) -> usize {
    policy_bytes
        .max(AUDIO_REQUEST_BYTES)
        .max(crate::cloud::MAX_MIND_MAP_JSON + JSON_RESERVE_BYTES)
        .max(crate::cloud::MAX_MAIL_SEND_JSON + JSON_RESERVE_BYTES)
}

pub(super) fn command_limit(command: &str, policy_bytes: usize) -> usize {
    if command == TRANSCRIBE_COMMAND {
        AUDIO_REQUEST_BYTES
    } else if command == "cloud_mailbox" {
        crate::cloud::MAX_MAIL_SEND_JSON + JSON_RESERVE_BYTES
    } else if command == "cloud_mind_map" {
        crate::cloud::MAX_MIND_MAP_JSON + JSON_RESERVE_BYTES
    } else {
        policy_bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn map_body_does_not_depend_on_chat_upload_limits() {
        let small = 1024;
        let limit = command_limit("cloud_mind_map", small);
        assert!(limit > crate::cloud::MAX_MIND_MAP_JSON);
        assert!(limit <= read_limit(small));
        assert_eq!(command_limit("cloud_mind_map_limits", small), small);
    }

    #[test]
    fn audio_fits_base64_and_json_without_expanding_other_commands() {
        let policy = 8 * 1024 * 1024;
        let encoded = MAX_AUDIO_BYTES.div_ceil(3) * 4;
        assert!(read_limit(policy) > encoded);
        assert_eq!(
            command_limit(TRANSCRIBE_COMMAND, policy),
            AUDIO_REQUEST_BYTES
        );
        for command in ["codex_gui_request", "save_provider", "unknown"] {
            assert_eq!(command_limit(command, policy), policy);
        }
        assert!(command_limit("cloud_mailbox", policy) > crate::cloud::MAX_MAIL_SEND_JSON);
        assert!(command_limit("cloud_mailbox", policy) <= read_limit(policy));
    }

    #[test]
    fn audio_limit_remains_bounded_when_chat_policy_is_larger() {
        let policy = 32 * 1024 * 1024;
        assert_eq!(read_limit(policy), policy);
        assert!(command_limit(TRANSCRIBE_COMMAND, policy) < policy);
    }
}
