use super::*;

fn configuration() -> Configuration {
    Configuration {
        ice_servers: Vec::new(),
        relay_only: false,
        receive_media: false,
    }
}

#[tokio::test]
async fn rtc_capacity_is_reusable_after_repeated_full_batches_close() {
    let state = State::default();
    for _ in 0..3 {
        let mut peers = Vec::new();
        for _ in 0..MAX_PEERS {
            let id = state.open("main", configuration()).await.unwrap();
            let peer = state.get("main", &id).await.unwrap();
            peers.push((id, Arc::downgrade(&peer)));
        }
        assert!(matches!(
            state.open("main", configuration()).await,
            Err(Error::Capacity)
        ));
        assert_eq!(state.0.slots.available_permits(), 0);
        for (id, peer) in peers {
            assert!(state.close("another-owner", &id).await.is_err());
            state.close("main", &id).await.unwrap();
            state.close("main", &id).await.unwrap();
            assert!(state.get("main", &id).await.is_err());
            assert!(peer.upgrade().is_none(), "closed RTC peer retained");
        }
        assert!(state.0.entries.lock().await.is_empty());
        assert_eq!(state.0.slots.available_permits(), MAX_PEERS);
    }
}

#[tokio::test]
async fn closing_an_rtc_peer_releases_pending_poll_and_rejects_late_operations() {
    let state = State::default();
    let id = state.open("main", configuration()).await.unwrap();
    let peer = state.get("main", &id).await.unwrap();
    for _ in 0..MAX_BINARY_BYTES / MAX_MESSAGE_BYTES {
        peer.push_binary(BinaryPacket {
            header: BinaryHeader::Data {
                key: "fixture".into(),
            },
            bytes: vec![0; MAX_MESSAGE_BYTES].into(),
        })
        .await;
    }
    assert!(!peer.is_closed());
    assert!(peer
        .poll()
        .await
        .unwrap()
        .iter()
        .any(|event| matches!(event, Event::BinaryReady)));
    let polling = peer.clone();
    let poll = tokio::spawn(async move { polling.poll().await.unwrap() });
    tokio::task::yield_now().await;
    state.close("main", &id).await.unwrap();
    let events = tokio::time::timeout(Duration::from_secs(2), poll)
        .await
        .unwrap()
        .unwrap();
    assert!(events.iter().any(|event| matches!(event, Event::Closed)));
    assert!(peer.receive_binary().await.unwrap().is_empty());
    assert!(peer.operate(Operation::Offer).await.is_err());
    assert_eq!(state.0.slots.available_permits(), MAX_PEERS);
}

#[tokio::test]
async fn internal_stop_reaps_peer_without_waiting_for_idle_expiry() {
    let state = State::default();
    let id = state.open("main", configuration()).await.unwrap();
    let peer = state.get("main", &id).await.unwrap();
    peer.stop();
    wait_until_released(&state).await;
    assert!(state.get("main", &id).await.is_err());
}

#[tokio::test]
async fn cancelled_close_request_finishes_cleanup_and_holds_capacity() {
    let state = State::default();
    let id = state.open("main", configuration()).await.unwrap();
    let peer = state.get("main", &id).await.unwrap();
    peer.create_channel(ChannelSpec {
        key: uuid::Uuid::new_v4().to_string(),
        label: "codex-chat-v1".into(),
        negotiated: None,
    })
    .await
    .unwrap();
    // Hold cleanup at a deterministic await, then drop only the caller.
    let channels = peer.channels.lock().await;
    tokio::select! {
        _ = state.close("main", &id) => panic!("cleanup finished while channel lock is held"),
        _ = peer.stopped.cancelled() => {}
    }
    assert_eq!(state.0.slots.available_permits(), MAX_PEERS - 1);
    drop(channels);
    wait_until_released(&state).await;
    assert!(peer.channels.lock().await.is_empty());
}

async fn wait_until_released(state: &State) {
    tokio::time::timeout(Duration::from_secs(2), async {
        while state.0.slots.available_permits() != MAX_PEERS {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}
