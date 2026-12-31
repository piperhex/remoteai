//! The proxy has three nested retry policies (rate limits, aggregate members and protocol
//! fallback). Carry only a per-attempt bit through those synchronous workers. The bit is
//! set after routing and conversion, so unrelated traffic retains its existing policy.
use crate::local_proxy::{
    indicates_model_acceptance, is_event_stream, UpstreamBody, UpstreamPayload,
};
use std::cell::Cell;

thread_local! {
    static IMAGE_ATTEMPT: Cell<Option<bool>> = const { Cell::new(None) };
}

pub(in crate::local_proxy) struct ReplayGuard(Option<bool>);

impl ReplayGuard {
    pub(in crate::local_proxy) fn enter() -> Self {
        Self(IMAGE_ATTEMPT.replace(Some(false)))
    }

    pub(super) fn mark_image() {
        if IMAGE_ATTEMPT.get().is_some() {
            IMAGE_ATTEMPT.set(Some(true));
        }
    }

    /// A gateway can report a retryable status even after the model started generating.
    pub(in crate::local_proxy) fn accepted(&self, payload: &UpstreamPayload) -> bool {
        if IMAGE_ATTEMPT.get() != Some(true) {
            return false;
        }
        if is_event_stream(payload.content_type.as_deref()) {
            return true;
        }
        match &payload.body {
            UpstreamBody::Streaming(_) => true,
            UpstreamBody::Buffered(body) => {
                serde_json::from_slice(body).is_ok_and(|value| indicates_model_acceptance(&value))
            }
        }
    }
}

impl Drop for ReplayGuard {
    fn drop(&mut self) {
        // An outer policy must also honor the evidence collected by its nested attempts.
        let used = IMAGE_ATTEMPT.get() == Some(true);
        IMAGE_ATTEMPT.set(self.0.map(|previous| previous || used));
    }
}
