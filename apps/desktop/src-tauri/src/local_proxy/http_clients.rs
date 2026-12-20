//! Share transports only. Credentials, upload progress and response deadlines belong to each request.
use super::{transport_settings, UPSTREAM_CONNECT_TIMEOUT};
use crate::system_proxy::{self, ResolvedProxy};
use reqwest::{blocking, redirect, Client};
use std::{collections::VecDeque, sync::Mutex, time::Duration};

const MAX_CLIENTS: usize = 8;
const MAX_IDLE_PER_HOST: usize = 8;
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

pub(super) fn upstream(route: ResolvedProxy) -> reqwest::Result<Client> {
    static CLIENTS: ClientCache<ResolvedProxy, Client> = ClientCache::new();
    CLIENTS.get(route, |route| {
        route
            .clone()
            .apply(Client::builder())
            .connect_timeout(UPSTREAM_CONNECT_TIMEOUT)
            // Let upstream_transport record wire headers before streaming decompression.
            .no_gzip()
            .no_zstd()
            .redirect(redirect::Policy::none())
            .pool_idle_timeout(IDLE_TIMEOUT)
            .pool_max_idle_per_host(MAX_IDLE_PER_HOST)
            .build()
    })
}

pub(super) fn blocking(timeout: Duration, max_redirects: u32) -> reqwest::Result<blocking::Client> {
    static CLIENTS: ClientCache<(Duration, u32), blocking::Client> = ClientCache::new();
    CLIENTS.get((timeout, max_redirects), |&(timeout, max_redirects)| {
        // This client prepares forwarded requests and sends credential requests. The latter
        // resolve proxies dynamically, so an idle socket could bypass a changed proxy setting.
        system_proxy::apply(blocking::Client::builder())
            .pool_max_idle_per_host(0)
            .timeout(timeout)
            .connect_timeout(UPSTREAM_CONNECT_TIMEOUT)
            .redirect(transport_settings::redirect_policy(max_redirects))
            .build()
    })
}

struct ClientCache<K, C>(Mutex<VecDeque<(K, C)>>);

impl<K: Eq, C: Clone> ClientCache<K, C> {
    const fn new() -> Self {
        Self(Mutex::new(VecDeque::new()))
    }

    fn get(&self, key: K, build: impl FnOnce(&K) -> reqwest::Result<C>) -> reqwest::Result<C> {
        let mut entries = self.0.lock().unwrap_or_else(|error| error.into_inner());
        let found = entries.iter().position(|(existing, _)| existing == &key);
        let client = match found.and_then(|index| entries.remove(index)) {
            Some((_, client)) => client,
            None => build(&key)?,
        };
        entries.push_front((key, client.clone()));
        if entries.len() > MAX_CLIENTS {
            let evicted = entries.pop_back();
            drop(entries);
            // Dropping the final blocking client can join its worker thread.
            drop(evicted);
        }
        Ok(client)
    }
}
