use super::*;
use webrtc::rtcp::{
    payload_feedbacks::full_intra_request::FirEntry, reception_report::ReceptionReport,
};

#[test]
fn rejects_other_tracks_and_deduplicates_pli_fir_then_allows_recovery() {
    let mut video = VideoReports {
        ssrc: 7,
        ..Default::default()
    };
    let mut feedback = Feedback::default();
    let pli = |media_ssrc| PictureLossIndication {
        sender_ssrc: 2,
        media_ssrc,
    };
    assert!(!video.update(&mut feedback, &pli(9)));
    assert!(video.update(&mut feedback, &pli(7)));
    assert!(!video.update(&mut feedback, &pli(7)));
    video.last_request = Some(Instant::now() - PLI_INTERVAL);
    assert!(video.update(&mut feedback, &pli(7)));
    let fir = FullIntraRequest {
        sender_ssrc: 2,
        fir: vec![FirEntry {
            ssrc: 7,
            sequence_number: 11,
        }],
        ..Default::default()
    };
    video.last_request = None;
    assert!(video.update(&mut feedback, &fir));
    video.last_request = None;
    assert!(!video.update(&mut feedback, &fir));
    assert_eq!(feedback.keyframes, 3);
    assert!(feedback.loss.is_none());
}

#[test]
fn ignores_audio_loss_and_old_or_idle_reports_in_compound_feedback() {
    let mut video = VideoReports {
        ssrc: 7,
        ..Default::default()
    };
    let mut feedback = Feedback::default();
    let mut report = ReceiverReport {
        reports: vec![ReceptionReport {
            ssrc: 9,
            fraction_lost: 200,
            ..Default::default()
        }],
        ..Default::default()
    };
    assert!(!video.update(&mut feedback, &report));
    report.reports.push(ReceptionReport {
        ssrc: 7,
        last_sequence_number: u32::MAX,
        ..Default::default()
    });
    assert!(video.update(&mut feedback, &report));
    assert_eq!(feedback.loss.unwrap().value, 0.0);
    assert!(!video.update(&mut feedback, &report));
    report.reports[1].last_sequence_number = 2;
    assert!(video.update(&mut feedback, &report));
    report.reports[1].last_sequence_number = 1;
    assert!(!video.update(&mut feedback, &report));
    assert_eq!(feedback.keyframes, 0);
}

#[test]
fn rtt_excludes_receiver_delay_across_ntp_wrap() {
    assert_eq!(
        round_trip(65535, u32::MAX, 49152),
        Some(Duration::from_millis(250))
    );
    assert_eq!(round_trip(300, 0, 0), None);
    assert_eq!(round_trip(300, 301, 0), None);
    assert_eq!(round_trip(300, 200, 101), None);
}
