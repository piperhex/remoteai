//! Real encrypted loopback tracks with intentional RTP sequence holes. Only synthetic payloads.
use super::*;
use webrtc::{
    api::setting_engine::SettingEngine,
    peer_connection::peer_connection_state::RTCPeerConnectionState,
    rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication,
    rtp_transceiver::rtp_sender::RTCRtpSender,
    track::track_local::{track_local_static_rtp::TrackLocalStaticRTP, TrackLocalWriter},
};

async fn local(receive_media: bool) -> Arc<Peer> {
    let mut settings = SettingEngine::default();
    settings.set_include_loopback_candidate(true);
    settings.set_ip_filter(Box::new(|ip| ip.is_loopback()));
    settings.set_network_types(vec![webrtc::ice::network_type::NetworkType::Udp4]);
    let config = Configuration {
        ice_servers: Vec::new(),
        relay_only: false,
        receive_media,
    };
    Peer::configured(config, settings).await.unwrap()
}

async fn attach(peer: &Peer, audio: bool) -> (Arc<TrackLocalStaticRTP>, Arc<RTCRtpSender>) {
    let codec = if audio {
        RTCRtpCodecCapability {
            mime_type: "audio/opus".into(),
            clock_rate: 48_000,
            channels: 2,
            sdp_fmtp_line: "minptime=10;useinbandfec=1".into(),
            ..Default::default()
        }
    } else {
        RTCRtpCodecCapability {
            mime_type: "video/H264".into(),
            clock_rate: CLOCK_RATE,
            sdp_fmtp_line: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"
                .into(),
            ..Default::default()
        }
    };
    let id = if audio { "audio" } else { "video" };
    let track = Arc::new(TrackLocalStaticRTP::new(codec, id.into(), "fixture".into()));
    let sender = peer.rtc.add_track(track.clone()).await.unwrap();
    (track, sender)
}

async fn wait_for(mut condition: impl FnMut() -> bool) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while !condition() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("expected media event on loopback");
}

async fn negotiate(left: &Peer, right: &Peer) {
    for (from, to, offer) in [(left, right, true), (right, left, false)] {
        let mut gathered = from.rtc.gathering_complete_promise().await;
        let description = if offer {
            from.rtc.create_offer(None).await.unwrap()
        } else {
            from.rtc.create_answer(None).await.unwrap()
        };
        from.rtc.set_local_description(description).await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), gathered.recv())
            .await
            .unwrap();
        to.rtc
            .set_remote_description(from.rtc.local_description().await.unwrap())
            .await
            .unwrap();
    }
    wait_for(|| left.rtc.connection_state() == RTCPeerConnectionState::Connected).await;
}

async fn send_audio_gap(audio: &TrackLocalStaticRTP) {
    for sequence_number in (1..=15).filter(|&n| n != 3) {
        let packet = Packet {
            header: Header {
                version: 2,
                sequence_number,
                timestamp: u32::from(sequence_number) * 960,
                marker: true,
                ..Default::default()
            },
            payload: Bytes::from_static(&[0xf8, 0xff, 0xfe]),
        };
        audio.write_rtp(&packet).await.unwrap();
    }
}

async fn wait_pli(sender: &RTCRtpSender) -> u32 {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let (reports, _) = sender.read_rtcp().await.unwrap();
            for report in reports {
                if let Some(pli) = report.as_any().downcast_ref::<PictureLossIndication>() {
                    return pli.media_ssrc;
                }
            }
        }
    })
    .await
    .expect("no RTCP picture loss indication")
}

#[tokio::test]
async fn audio_gap_has_no_video_pli_but_idle_video_hole_retries_until_keyframe() {
    let left = local(false).await;
    let right = local(true).await;
    let (video, sender) = attach(&left, false).await;
    let (audio, _audio_sender) = attach(&left, true).await;
    negotiate(&left, &right).await;
    let key = frame(false, true, 256);
    let media = &right.media;
    let mut seq = 100;
    let first = packets(false, &key, 100, &mut seq).remove(0);
    video.write_rtp(&first).await.unwrap();
    wait_for(|| media.keyframes.load(Relaxed) == 1).await;
    send_audio_gap(&audio).await;
    wait_for(|| media.audio_loss.load(Relaxed) > 0).await;
    assert_eq!(media.pli_sent.load(Relaxed), 0);
    assert_eq!(media.pli_suppressed.load(Relaxed), 0);

    let mut damaged = packets(false, &frame(false, true, 3000), 3000, &mut seq);
    damaged.remove(1);
    for packet in damaged {
        video.write_rtp(&packet).await.unwrap();
    }
    let source = wait_pli(&sender).await;
    assert!(media.video.lock().await.contains_key(&source));
    for _ in 0..8 {
        right.request_keyframe().await.unwrap();
    }
    assert_eq!(wait_pli(&sender).await, source);
    assert_eq!(media.pli_suppressed.load(Relaxed), 8);
    let replacement = packets(false, &key, 6000, &mut seq).remove(0);
    video.write_rtp(&replacement).await.unwrap();
    wait_for(|| media.keyframes.load(Relaxed) == 2).await;
    tokio::time::sleep(Duration::from_millis(850)).await;
    assert_eq!(media.pli_sent.load(Relaxed), 2);
    assert_eq!(media.assembly_drops.load(Relaxed), 1);
    eprintln!("Loopback RTCP feedback {}", media.stats());
    left.close().await;
    right.close().await;
}
