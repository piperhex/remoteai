use super::*;
use std::time::Duration;

use crate::{
    peers::{
        conn::peer_session::PeerSessionStore, create_packet_recv_chan,
        test_support::NoopPeerContext,
    },
    tunnel::ring::create_ring_tunnel_pair,
};

async fn admitted_pair() -> (PeerConn, PeerConn) {
    let (local_tunnel, remote_tunnel) = create_ring_tunnel_pair();
    let sessions = Arc::new(PeerSessionStore::new());
    let context = Arc::new(NoopPeerContext::default());
    let mut local = PeerConn::new(1, context.clone(), local_tunnel, sessions.clone());
    let mut remote = PeerConn::new(2, context, remote_tunnel, sessions);
    let (outgoing, incoming) = tokio::join!(
        local.do_handshake_as_client(),
        remote.do_handshake_as_server_ext(|_, _| Ok(()))
    );
    outgoing.unwrap();
    incoming.unwrap();
    (local, remote)
}

fn peer(remote_id: u32) -> Peer {
    let (sender, _receiver) = create_packet_recv_chan();
    Peer::new(remote_id, sender, Arc::new(NoopPeerContext::default()))
}

async fn verified_pair() -> (Peer, Peer, PeerConnId) {
    let (local_conn, remote_conn) = admitted_pair().await;
    let id = local_conn.get_conn_id();
    let (local, remote) = (peer(2), peer(1));
    local.add_peer_conn(local_conn).await.unwrap();
    remote.add_peer_conn(remote_conn).await.unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        while local.conns.get(&id).unwrap().get_stats().latency_us == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the admitted connection must complete a real round trip");
    (local, remote, id)
}

#[tokio::test]
async fn readiness_selects_a_connection_before_application_traffic_and_after_invalidation() {
    let (local, _remote, id) = verified_pair().await;
    assert!(local.default_conn.load().is_none());
    assert_eq!(local.get_default_conn_id(), id);

    // Route readiness must also work before the first send after invalidation.
    local.default_conn.store(None);
    assert_eq!(local.get_default_conn_id(), id);
    assert_eq!(local.select_conn().unwrap().get_conn_id(), id);
}

#[tokio::test]
async fn newly_admitted_socket_cannot_hide_a_verified_connection() {
    let (local, _remote, verified_id) = verified_pair().await;
    let (mut unverified, _unverified_remote) = admitted_pair().await;
    unverified.set_is_hole_punched(false);
    let unverified = Arc::new(unverified);
    assert_eq!(unverified.get_stats().latency_us, 0);
    local
        .conns
        .insert(unverified.get_conn_id(), unverified.clone());

    local.default_conn.store(None);
    assert_eq!(local.get_default_conn_id(), verified_id);
    // An initial packet can select a new socket before any path has been measured.
    local.default_conn.store(Some(unverified));
    assert_eq!(local.get_default_conn_id(), verified_id);
}

#[tokio::test]
async fn empty_peer_has_no_selected_connection() {
    assert!(peer(2).get_default_conn_id().is_nil());
}

fn record(conn: &PeerConn, samples: &[u32]) {
    for &micros in samples {
        conn.latency_stats.record(Some(micros));
    }
}

#[tokio::test(start_paused = true)]
async fn periodic_reviews_preserve_a_fast_socket_and_require_actual_samples_to_upgrade() {
    let (active, _remote_a) = admitted_pair().await;
    let (backup, _remote_b) = admitted_pair().await;
    let active = Arc::new(active);
    let backup = Arc::new(backup);
    let local = peer(2);
    // Supply measured pongs explicitly without starting a second, random ping schedule.
    record(&active, &[28_000; 3]);
    local.conns.insert(active.get_conn_id(), active.clone());
    assert_eq!(local.get_default_conn_id(), active.get_conn_id());
    record(&backup, &[3_000; 3]);
    local.conns.insert(backup.get_conn_id(), backup.clone());
    let review = REVIEW_INTERVAL + Duration::from_millis(10);
    tokio::time::sleep(review).await;
    assert_eq!(local.get_default_conn_id(), active.get_conn_id());

    record(&active, &[300_000]);
    tokio::time::sleep(review * 4).await;
    assert_eq!(local.get_default_conn_id(), active.get_conn_id());
    record(&active, &[120_000, 115_000]);
    backup.latency_stats.record(None);
    record(&backup, &[5_000, 4_000]);
    tokio::time::sleep(review * 2).await;
    assert_eq!(local.get_default_conn_id(), active.get_conn_id());
    record(&backup, &[6_000]);
    tokio::time::sleep(review).await;
    assert_eq!(local.get_default_conn_id(), backup.get_conn_id());

    record(&active, &[2_000; 3]);
    tokio::time::sleep(review).await;
    assert_eq!(local.get_default_conn_id(), backup.get_conn_id());
    local.close_peer_conn(&backup.get_conn_id()).await.unwrap();
    tokio::task::yield_now().await;
    assert_eq!(local.get_default_conn_id(), active.get_conn_id());
}

#[tokio::test]
async fn reviews_compare_the_best_current_rtt_against_the_worst_alternative_rtt() {
    let (active, _remote_a) = admitted_pair().await;
    let (backup, _remote_b) = admitted_pair().await;
    let active = Arc::new(active);
    let backup = Arc::new(backup);
    let conns = Arc::new(DashMap::new());
    conns.insert(active.get_conn_id(), active.clone());
    conns.insert(backup.get_conn_id(), backup.clone());
    let cached = ArcSwapOption::from(Some(active.clone()));
    for (baseline, worst) in [(50_000, 30_000), (200_000, 160_000)] {
        record(&active, &[baseline, 330_000, 310_000]);
        record(&backup, &[1_000, worst, 2_000]);
        review_connections(&conns, &cached);
        assert_eq!(
            cached.load_full().unwrap().get_conn_id(),
            active.get_conn_id()
        );
    }
    record(&backup, &[150_000; 3]);
    review_connections(&conns, &cached);
    assert_eq!(
        cached.load_full().unwrap().get_conn_id(),
        backup.get_conn_id()
    );
}
