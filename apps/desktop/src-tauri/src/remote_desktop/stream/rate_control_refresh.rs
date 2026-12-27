//! A profile update already forces an IDR on both capture helpers. Only arm
//! another explicit refresh after further motion and two quiet samples.
use super::{Feedback, Traffic, LIGHT_LOSS};
use std::time::Duration;

const STILL_WINDOWS: u8 = 2;
const MAX_WAIT: u8 = 4;
const REFRESH_SPACING: u8 = 6;
const FRESH: Duration = Duration::from_secs(2);

#[derive(Default)]
pub(super) struct Refresh {
    armed: bool,
    quiet: u8,
    cooldown: u8,
}

impl Refresh {
    pub fn sample(&mut self, traffic: &Traffic, busy: bool) {
        self.cooldown = self.cooldown.saturating_sub(1);
        if traffic.active {
            self.armed |= busy;
            self.quiet = 0;
        } else {
            self.quiet = self.quiet.saturating_add(1);
            if self.quiet > MAX_WAIT {
                self.cancel();
            }
        }
    }

    pub fn cancel(&mut self) {
        self.armed = false;
    }

    pub fn take(&mut self, feedback: Feedback) -> bool {
        if !self.armed || self.quiet < STILL_WINDOWS || self.cooldown != 0 {
            return false;
        }
        let healthy = feedback
            .loss
            .is_some_and(|rr| rr.received_at.elapsed() <= FRESH && rr.value < LIGHT_LOSS);
        if !healthy
            || feedback
                .progress
                .is_none_or(|rr| rr.received_at.elapsed() > FRESH)
        {
            return false;
        }
        self.cancel();
        self.cooldown = REFRESH_SPACING;
        true
    }
}
