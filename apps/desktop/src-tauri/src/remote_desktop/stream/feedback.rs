use super::pacing::{Pacer, Receipt};
use std::{
    sync::Arc,
    time::{Duration, Instant, SystemTime},
};
use tokio::sync::watch;
use webrtc::{
    rtcp::{
        packet::Packet,
        payload_feedbacks::receiver_estimated_maximum_bitrate::ReceiverEstimatedMaximumBitrate,
        payload_feedbacks::{
            full_intra_request::FullIntraRequest, picture_loss_indication::PictureLossIndication,
        },
        receiver_report::ReceiverReport,
    },
    rtp::extension::abs_send_time_extension::unix2ntp,
    rtp_transceiver::rtp_sender::RTCRtpSender,
};

const PLI_INTERVAL: Duration = Duration::from_millis(250);
const MAX_RTT: Duration = Duration::from_secs(5);
const NTP_TICKS: f64 = 65536.0;
const LOW_DELAY: Duration = Duration::from_millis(75);
pub(super) const CURRENT_REPORT: Duration = Duration::from_millis(750);

/// Timestamp each network measurement independently; keyframe requests do not refresh network evidence.
#[derive(Clone, Copy)]
pub(super) struct NetworkReport<T> {
    pub value: T,
    pub received_at: Instant,
}

impl<T> NetworkReport<T> {
    fn new(value: T) -> Self {
        Self {
            value,
            received_at: Instant::now(),
        }
    }
}

#[derive(Clone, Copy, Default)]
pub(super) struct Feedback {
    pub keyframes: u64,
    pub progress: Option<NetworkReport<Receipt>>,
    pub loss: Option<NetworkReport<f64>>,
    pub capacity: Option<NetworkReport<u32>>,
    pub rtt: Option<NetworkReport<Duration>>,
}

impl Feedback {
    /// The highest received sequence is newer than the SR echoed to estimate RTT.
    /// Use it to disambiguate stale RTT and an estimate limited by low encoder output.
    pub fn timely(&self) -> bool {
        self.loss.is_some_and(|loss| loss.value < 0.01)
            && self.progress.is_some_and(|r| {
                r.received_at.elapsed() <= CURRENT_REPORT
                    && r.received_at.saturating_duration_since(r.value.sent) <= LOW_DELAY
            })
    }
}

pub(super) fn listen(
    sender: Arc<RTCRtpSender>,
    ssrc: u32,
    pacer: Pacer,
) -> watch::Receiver<Feedback> {
    let (output, receiver) = watch::channel(Feedback::default());
    tokio::spawn(async move {
        let mut video = VideoReports {
            ssrc,
            pacer,
            ..Default::default()
        };
        while let Ok((packets, _)) = sender.read_rtcp().await {
            // Reading still drives NACK and TWCC interceptors. Don't wake the capture pump for every NACK.
            output.send_if_modified(|feedback| {
                let mut changed = false;
                for packet in packets {
                    changed |= video.update(feedback, packet.as_ref());
                }
                changed
            });
        }
    });
    receiver
}

#[derive(Default)]
struct VideoReports {
    ssrc: u32,
    pacer: Pacer,
    last_request: Option<Instant>,
    last_fir: Option<(u32, u8)>,
    last_sequence: Option<u32>,
}

impl VideoReports {
    fn update(&mut self, feedback: &mut Feedback, packet: &(dyn Packet + Send + Sync)) -> bool {
        let packet = packet.as_any();
        if let Some(report) = packet.downcast_ref::<ReceiverReport>() {
            return self.receiver_report(feedback, report);
        }
        if let Some(report) = packet.downcast_ref::<ReceiverEstimatedMaximumBitrate>() {
            if report.ssrcs.contains(&self.ssrc)
                && report.bitrate.is_finite()
                && report.bitrate > 0.0
            {
                feedback.capacity = Some(NetworkReport::new(report.bitrate as u32));
                return true;
            }
            return false;
        }
        let pli = packet
            .downcast_ref::<PictureLossIndication>()
            .is_some_and(|p| p.media_ssrc == self.ssrc);
        let fir = packet
            .downcast_ref::<FullIntraRequest>()
            .is_some_and(|p| self.new_fir(p));
        if !(pli || fir)
            || self
                .last_request
                .is_some_and(|time| time.elapsed() < PLI_INTERVAL)
        {
            return false;
        }
        self.last_request = Some(Instant::now());
        feedback.keyframes = feedback.keyframes.wrapping_add(1);
        true
    }

    fn receiver_report(&mut self, feedback: &mut Feedback, report: &ReceiverReport) -> bool {
        let Some(item) = report.reports.iter().find(|item| item.ssrc == self.ssrc) else {
            return false;
        };
        if self
            .last_sequence
            .is_some_and(|last| (item.last_sequence_number.wrapping_sub(last) as i32) <= 0)
        {
            return false;
        }
        self.last_sequence = Some(item.last_sequence_number);
        feedback.progress = self
            .pacer
            .progress(item.last_sequence_number)
            .map(NetworkReport::new);
        feedback.loss = Some(NetworkReport::new(f64::from(item.fraction_lost) / 256.0));
        let now = (unix2ntp(SystemTime::now()) >> 16) as u32;
        feedback.rtt = round_trip(now, item.last_sender_report, item.delay).map(NetworkReport::new);
        true
    }

    fn new_fir(&mut self, report: &FullIntraRequest) -> bool {
        let Some(entry) = report.fir.iter().find(|item| item.ssrc == self.ssrc) else {
            return false;
        };
        let request = (report.sender_ssrc, entry.sequence_number);
        self.last_fir.replace(request) != Some(request)
    }
}

// RFC 3550 middle 32 bits of NTP. Ignore absent sender reports and implausible clock jumps.
fn round_trip(now: u32, last: u32, delay: u32) -> Option<Duration> {
    let ticks = now.wrapping_sub(last).wrapping_sub(delay);
    let rtt = Duration::from_secs_f64(f64::from(ticks) / NTP_TICKS);
    (last != 0 && ticks != 0 && rtt <= MAX_RTT).then_some(rtt)
}

#[cfg(test)]
#[path = "feedback_tests.rs"]
mod tests;
