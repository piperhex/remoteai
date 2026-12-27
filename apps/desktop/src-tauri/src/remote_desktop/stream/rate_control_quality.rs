//! Choose the encoder profile separately from the congestion and feedback policy.
use super::{
    probe, recent, Feedback, Growth, Profile, RateController, Traffic, ACTIVE_BITRATE, MIN_BITRATE,
    QUALITY_FPS_FLOOR,
};

const FPS_STEP: u32 = 10;
const MIN_AUTO_FPS: u32 = 15;
const RESOLUTIONS: [u32; 4] = [854, 1280, 1920, 2560];

impl RateController {
    pub(super) fn lower(&mut self, ceiling: u32, measured: bool) -> Option<Profile> {
        let mut next = self.current;
        self.refresh.cancel();
        let manual = !next.adaptive_fps
            && (self.probe.running() || (measured && next.bitrate >= ACTIVE_BITRATE));
        // A 20 fps refresh can itself queue for 300 ms on a narrow uplink.
        // Keep 30 fps when measured throughput can sustain 40% of the
        // requested bits per frame, then spend frames before pixels.
        let rollback = measured
            && next.adaptive_fps
            && next.fps <= QUALITY_FPS_FLOOR
            && ceiling >= self.bitrate_for(next) * 2 / 5;
        self.probe.finish();
        if (manual || rollback) && ceiling < next.bitrate {
            next.bitrate = ceiling;
            return self.change(next);
        }
        if next.fps > QUALITY_FPS_FLOOR {
            next.fps = next.fps.saturating_sub(FPS_STEP).max(QUALITY_FPS_FLOOR);
        } else if next.adaptive_fps && next.fps == QUALITY_FPS_FLOOR && ceiling < next.bitrate {
            // A confirmed transport cut can reach 30 fps in just two samples.
            // Spend one more frame-rate step before restarting at fewer pixels.
            next.fps -= FPS_STEP;
            next.bitrate = ceiling;
            return self.change(next);
        } else if self.requested.adaptive_resolution && next.width > RESOLUTIONS[0] {
            next.width = RESOLUTIONS
                .into_iter()
                .rev()
                .find(|width| *width < next.width)
                .unwrap_or(next.width);
        } else if self.requested.adaptive_fps && next.fps > MIN_AUTO_FPS {
            next.fps = next.fps.saturating_sub(FPS_STEP).max(MIN_AUTO_FPS);
        } else {
            next.bitrate = (next.bitrate * 7 / 10).max(MIN_BITRATE).min(ceiling);
            return self.change(next);
        }
        next.bitrate = self.bitrate_for(next).min(ceiling);
        if next.adaptive_fps && ceiling < self.current.bitrate && next.fps > QUALITY_FPS_FLOOR {
            next.fps = next
                .fps
                .min(probe::budget(self.requested, next.bitrate).fps);
        }
        self.change(next)
    }

    pub(super) fn raise(
        &mut self,
        feedback: Feedback,
        traffic: Traffic,
        growth: Growth,
    ) -> Option<Profile> {
        let mut next = self.recovery_profile();
        if growth == Growth::Cautious {
            next.bitrate = next.bitrate.min(self.current.bitrate * 11 / 10);
        } else if traffic.active {
            next.bitrate = next.bitrate.min(self.current.bitrate * 5 / 4);
        }
        // Preserve headroom for a busy stream; quiet streams can still recover from estimates
        // that are low precisely because little video data has been sent.
        let limited = recent(feedback.capacity).is_some_and(|capacity| capacity < next.bitrate);
        if self.busy(traffic.demand) && limited {
            if !feedback.timely() {
                return None;
            }
            next.bitrate = next.bitrate.min(self.current.bitrate * 11 / 10);
        }
        self.change(next)
    }

    fn recovery_profile(&self) -> Profile {
        let mut next = self.current;
        let target = self.bitrate_for(next);
        if next.bitrate < target {
            next.bitrate = (next.bitrate * 5 / 4).min(target);
            return next;
        }
        let floor = QUALITY_FPS_FLOOR.min(self.requested.fps);
        if next.fps < floor {
            next.fps = (next.fps + FPS_STEP).min(floor);
        } else if next.width < self.requested.width {
            next.width = RESOLUTIONS
                .into_iter()
                .find(|width| *width > next.width)
                .unwrap_or(self.requested.width)
                .min(self.requested.width);
        } else {
            next.fps = (next.fps + FPS_STEP).min(self.requested.fps);
        }
        next.bitrate = self.bitrate_for(next);
        next
    }

    pub(super) fn bitrate_for(&self, profile: Profile) -> u32 {
        let pixels_per_second = u64::from(profile.width).pow(2) * u64::from(profile.fps);
        let requested_pixels =
            u64::from(self.requested.width).pow(2) * u64::from(self.requested.fps);
        (u64::from(self.requested.bitrate) * pixels_per_second / requested_pixels)
            .max(u64::from(MIN_BITRATE)) as u32
    }
}
