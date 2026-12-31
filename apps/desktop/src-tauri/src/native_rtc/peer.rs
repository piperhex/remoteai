use super::{channel::Channel, model::*};
#[path = "binary_queue.rs"]
mod binary_queue;
use binary_queue::{BinaryQueue, PushResult};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::sync::{mpsc, Mutex};
use tokio_util::sync::CancellationToken;
use webrtc::{
    api::{
        interceptor_registry::register_default_interceptors, media_engine::MediaEngine,
        setting_engine::SettingEngine, APIBuilder,
    },
    data_channel::data_channel_init::RTCDataChannelInit,
    ice_transport::ice_server::RTCIceServer,
    interceptor::registry::Registry,
    peer_connection::{
        configuration::RTCConfiguration, policy::ice_transport_policy::RTCIceTransportPolicy,
        sdp::session_description::RTCSessionDescription, RTCPeerConnection,
    },
};

// Allow for up to 170 ms of video at the validated maximum of 32 Mbps plus a
// keyframe burst. Keep duplicate detection enabled across the full packet history.
const VIDEO_HISTORY_PACKETS: usize = 1024;
const NACK_INTERVAL: Duration = Duration::from_millis(20);

fn video_interceptors(mut registry: Registry, media: &mut MediaEngine) -> Result<Registry> {
    use webrtc::{
        api::interceptor_registry::{configure_rtcp_reports, configure_twcc_receiver_only},
        interceptor::nack::{generator::Generator, responder::Responder},
        rtp_transceiver::{rtp_codec::RTPCodecType, RTCPFeedback},
    };
    // Keep the default feedback, reports and TWCC. A 100 ms NACK timer alone can
    // consume the entire assembly deadline before a TURN repair even starts.
    for parameter in ["", "pli"] {
        media.register_feedback(
            RTCPFeedback {
                typ: "nack".into(),
                parameter: parameter.into(),
            },
            RTPCodecType::Video,
        );
    }
    registry.add(Box::new(Responder::builder()));
    registry.add(Box::new(
        Generator::builder()
            .with_log2_size_minus_6((VIDEO_HISTORY_PACKETS.ilog2() - 6) as u8)
            .with_interval(NACK_INTERVAL),
    ));
    configure_twcc_receiver_only(configure_rtcp_reports(registry), media)
        .map_err(|_| Error::Transport)
}

pub(crate) struct Peer {
    pub(super) rtc: Arc<RTCPeerConnection>,
    pub(super) channels: Mutex<HashMap<String, Arc<Channel>>>,
    events: mpsc::Sender<Event>,
    incoming: Mutex<mpsc::Receiver<Event>>,
    binary: Mutex<BinaryQueue>,
    signaling: Mutex<()>,
    pub(super) stopped: CancellationToken,
    transports: super::turn_transport::Transports,
    pub(super) media: super::media::Media,
    receive_media: bool,
    pub(crate) streams: super::stream::Streams,
}

impl Peer {
    pub(crate) async fn new(config: Configuration) -> Result<Arc<Self>> {
        #[cfg(test)]
        if std::env::var("NATIVE_RTC_TEST_LOOPBACK").as_deref() == Ok("1") {
            return Self::loopback(config, Registry::new()).await;
        }
        Self::configured(config, super::udp::settings()).await
    }

    #[cfg(test)]
    pub(super) async fn loopback(
        mut config: Configuration,
        registry: Registry,
    ) -> Result<Arc<Self>> {
        if let Ok(servers) = std::env::var("RTC_FIXTURE_ICE") {
            let fixture: Vec<IceServer> =
                serde_json::from_str(&servers).map_err(|_| Error::Invalid)?;
            for url in fixture.iter().flat_map(|server| &server.urls) {
                if !matches!(
                    url.as_str(),
                    "turn:127.0.0.1:33479?transport=udp"
                        | "turn:127.0.0.1:33479?transport=tcp"
                        | "turns:127.0.0.1:33480?transport=tcp"
                ) {
                    return Err(Error::Invalid);
                }
            }
            config.relay_only = !fixture.is_empty();
            config.ice_servers = fixture;
        }
        let mut settings = SettingEngine::default();
        settings.set_include_loopback_candidate(true);
        settings.set_ip_filter(Box::new(|ip| ip.is_loopback()));
        settings.set_network_types(vec![webrtc::ice::network_type::NetworkType::Udp4]);
        Self::registered(config, settings, registry).await
    }

    pub(super) async fn configured(
        config: Configuration,
        settings: SettingEngine,
    ) -> Result<Arc<Self>> {
        Self::registered(config, settings, Registry::new()).await
    }

    async fn registered(
        config: Configuration,
        mut settings: SettingEngine,
        registry: Registry,
    ) -> Result<Arc<Self>> {
        config.validate()?;
        let mut media = MediaEngine::default();
        media
            .register_default_codecs()
            .map_err(|_| Error::Transport)?;
        let registry = if config.receive_media {
            settings.set_srtp_replay_protection_window(VIDEO_HISTORY_PACKETS);
            video_interceptors(registry, &mut media)?
        } else {
            register_default_interceptors(registry, &mut media).map_err(|_| Error::Transport)?
        };
        let api = APIBuilder::new()
            .with_setting_engine(settings)
            .with_media_engine(media)
            .with_interceptor_registry(registry)
            .build();
        let mut ice_servers: Vec<_> = config
            .ice_servers
            .into_iter()
            .map(|server| RTCIceServer {
                urls: server.urls,
                username: server.username,
                credential: server.credential,
            })
            .collect();
        let transports = super::turn_transport::prepare(&mut ice_servers).await?;
        let rtc = api
            .new_peer_connection(RTCConfiguration {
                ice_servers,
                ice_transport_policy: if config.relay_only {
                    RTCIceTransportPolicy::Relay
                } else {
                    RTCIceTransportPolicy::All
                },
                ..Default::default()
            })
            .await
            .map_err(|_| Error::Transport)?;
        let (events, incoming) = mpsc::channel(128);
        let peer = Arc::new(Self {
            rtc: Arc::new(rtc),
            channels: Mutex::new(HashMap::new()),
            events,
            incoming: Mutex::new(incoming),
            binary: Mutex::new(BinaryQueue::default()),
            signaling: Mutex::new(()),
            stopped: CancellationToken::new(),
            transports,
            media: super::media::Media::default(),
            receive_media: config.receive_media,
            streams: super::stream::Streams::default(),
        });
        super::events::bind(&peer);
        super::media::bind(&peer, config.receive_media);
        Ok(peer)
    }

    pub(super) fn emit(&self, event: Event) {
        if !self.is_closed() && self.events.try_send(event).is_err() {
            self.stop();
        }
    }

    pub(crate) fn stop(&self) {
        self.stopped.cancel();
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.stopped.is_cancelled()
    }

    pub(crate) async fn close(&self) {
        self.stop();
        // Let an in-flight offer finish before closing its gatherer. Queued
        // operations recheck cancellation under the same lock.
        let _serial = self.signaling.lock().await;
        if let Err(error) = self.rtc.close().await {
            eprintln!("Native RTC close failed: {error}");
        }
        self.transports.close();
        self.channels.lock().await.clear();
        *self.binary.lock().await = BinaryQueue::default();
        self.streams.close().await;
    }

    pub(crate) async fn poll(&self) -> Result<Vec<Event>> {
        let mut incoming = self.incoming.try_lock().map_err(|_| Error::Capacity)?;
        if self.is_closed() {
            return Ok(vec![Event::Closed]);
        }
        let first = tokio::select! {
            value = incoming.recv() => value,
            _ = self.stopped.cancelled() => Some(Event::Closed),
            _ = tokio::time::sleep(Duration::from_secs(1)) => None,
        };
        let mut events: Vec<_> = first.into_iter().collect();
        while events.len() < 16 {
            match incoming.try_recv() {
                Ok(event) => events.push(event),
                Err(_) => break,
            }
        }
        Ok(events)
    }

    pub(super) async fn push_binary(&self, packet: BinaryPacket) {
        let result = self.binary.lock().await.push(packet);
        match result {
            PushResult::Notify => self.emit(Event::BinaryReady),
            PushResult::Overflow => self.stop(),
            PushResult::Recover => {
                let _ = self.request_keyframe().await;
            }
            PushResult::Queued => {}
        }
    }

    pub(crate) async fn receive_binary(&self) -> Result<Vec<u8>> {
        let batch = self.binary.lock().await.take_batch();
        let mut output = Vec::new();
        for packet in batch {
            let header = serde_json::to_vec(&packet.header).map_err(|_| Error::Invalid)?;
            output.extend_from_slice(&(header.len() as u32).to_be_bytes());
            output.extend_from_slice(&(packet.bytes.len() as u32).to_be_bytes());
            output.extend_from_slice(&header);
            output.extend_from_slice(&packet.bytes);
        }
        Ok(output)
    }

    pub(crate) async fn create_channel(self: &Arc<Self>, spec: ChannelSpec) -> Result<()> {
        spec.validate()?;
        let mut channels = self.channels.lock().await;
        if self.is_closed() || channels.len() >= MAX_CHANNELS || channels.contains_key(&spec.key) {
            return Err(Error::Capacity);
        }
        let rtc = self
            .rtc
            .create_data_channel(
                &spec.label,
                Some(RTCDataChannelInit {
                    ordered: Some(true),
                    negotiated: spec.negotiated,
                    ..Default::default()
                }),
            )
            .await
            .map_err(|_| Error::Transport)?;
        let channel = Channel::bind(self, spec.clone(), rtc).await;
        channels.insert(spec.key, channel);
        Ok(())
    }

    pub(super) async fn channel(&self, key: &str) -> Result<Arc<Channel>> {
        if self.is_closed() {
            return Err(Error::Closed);
        }
        self.channels
            .lock()
            .await
            .get(key)
            .cloned()
            .ok_or(Error::Closed)
    }

    pub(crate) async fn operate(
        self: &Arc<Self>,
        operation: Operation,
    ) -> Result<serde_json::Value> {
        let _serial = self.signaling.lock().await;
        if self.is_closed() {
            return Err(Error::Closed);
        }
        match operation {
            Operation::Offer => description(self.rtc.create_offer(None).await),
            Operation::Answer => description(self.rtc.create_answer(None).await),
            Operation::Local { description } => {
                self.rtc
                    .set_local_description(parse_description(description)?)
                    .await
                    .map_err(|_| Error::Transport)?;
                Ok(serde_json::Value::Null)
            }
            Operation::Remote { description } => {
                self.rtc
                    .set_remote_description(parse_description(description)?)
                    .await
                    .map_err(|_| Error::Transport)?;
                Ok(serde_json::Value::Null)
            }
            Operation::Candidate { candidate } => {
                if candidate.candidate.len() > 4096 {
                    return Err(Error::Invalid);
                }
                self.rtc
                    .add_ice_candidate(candidate)
                    .await
                    .map_err(|_| Error::Transport)?;
                Ok(serde_json::Value::Null)
            }
            Operation::CreateChannel { channel } => {
                self.create_channel(channel).await?;
                Ok(serde_json::Value::Null)
            }
            Operation::CloseChannel { key } => {
                let channel = self.channels.lock().await.remove(&key);
                if let Some(channel) = channel {
                    channel.rtc.close().await.map_err(|_| Error::Transport)?;
                }
                Ok(serde_json::Value::Null)
            }
            Operation::Stats => {
                let mut reports = serde_json::to_value(self.rtc.get_stats().await)
                    .map_err(|_| Error::Transport)?;
                if self.receive_media {
                    let mut stats = self.media.stats();
                    self.binary.lock().await.append_stats(&mut stats);
                    reports["native-receiver"] = stats;
                }
                Ok(reports)
            }
            Operation::KeyFrame => {
                self.request_keyframe().await?;
                Ok(serde_json::Value::Null)
            }
        }
    }
}

fn description(value: webrtc::error::Result<RTCSessionDescription>) -> Result<serde_json::Value> {
    let value = value.map_err(|_| Error::Transport)?;
    serde_json::to_value(Description {
        r#type: value.sdp_type.to_string(),
        sdp: value.sdp,
    })
    .map_err(|_| Error::Invalid)
}

fn parse_description(value: Description) -> Result<RTCSessionDescription> {
    if value.sdp.len() > 256 * 1024 {
        return Err(Error::Capacity);
    }
    match value.r#type.as_str() {
        "offer" => RTCSessionDescription::offer(value.sdp),
        "answer" => RTCSessionDescription::answer(value.sdp),
        _ => return Err(Error::Invalid),
    }
    .map_err(|_| Error::Invalid)
}
