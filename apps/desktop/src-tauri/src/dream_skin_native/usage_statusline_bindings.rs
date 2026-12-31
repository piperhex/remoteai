const CONVERSATION_METRICS_BINDING: &str = "codexSwitchRequestConversationMetrics";

#[derive(serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConversationTiming {
    conversation_id: String,
    request_id: u64,
}

/// A binding belongs to a single renderer. Keep only its active conversation and release it with the worker.
#[derive(Default)]
struct ConversationTimingWatch(Option<ConversationTiming>);

impl ConversationTimingWatch {
    /// Return true only when a new selection needs an initial snapshot.
    fn select(&mut self, payload: &str) -> bool {
        #[derive(serde::Deserialize)]
        #[serde(untagged, deny_unknown_fields)]
        enum Change {
            Select(ConversationTiming),
            Stop { unsubscribe: u64 },
        }
        if payload.len() > 512 {
            return false;
        }
        match serde_json::from_str(payload) {
            Ok(Change::Select(next))
                if next.request_id <= 9_007_199_254_740_991
                    && !next.conversation_id.is_empty()
                    && next.conversation_id.len() <= 200
                    && !next
                        .conversation_id
                        .chars()
                        .any(|c| c.is_control() || c.is_whitespace())
                    && self.0.as_ref() != Some(&next) =>
            {
                self.0 = Some(next);
                true
            }
            Ok(Change::Stop { unsubscribe }) => {
                if self
                    .0
                    .as_ref()
                    .is_some_and(|watch| watch.request_id == unsubscribe)
                {
                    self.0 = None;
                }
                false
            }
            _ => false,
        }
    }

    fn publish(&self, target: &CdpTarget, port: u16) {
        let Some(watch) = self.0.as_ref() else { return };
        let result = watch
            .response()
            .and_then(|js| evaluate_for_binding(target, port, &js));
        if result.is_err() {
            eprintln!("Could not refresh the conversation output timing.");
        }
    }
}

impl ConversationTiming {
    fn response(&self) -> Result<String, String> {
        let metrics =
            crate::local_proxy::session_metrics::load_session_metrics(&self.conversation_id).ok();
        let thread_id =
            serde_json::to_string(&self.conversation_id).map_err(|error| error.to_string())?;
        let metrics = serde_json::to_string(&metrics).map_err(|error| error.to_string())?;
        let request_id = self.request_id;
        Ok(format!(
            "window.__CODEX_SWITCH_USAGE_STATUSLINE__?.receiveTiming?.({thread_id}, {request_id}, {metrics}); true"
        ))
    }
}
