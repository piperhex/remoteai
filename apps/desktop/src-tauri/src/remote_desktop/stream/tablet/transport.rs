//! LAN listens on concrete interfaces. USB opens one direct ADB stream to
//! the selected physical device. In either direction Android is the pinned TLS client.
use super::{
    refresh,
    wire::{Connection, Identity, Offer},
    Failure, Policy, Route,
};
use crate::remote_desktop::lan;
use remoteai_android_display::{usb, DeviceStatus, Error as UsbError};
use std::{sync::Arc, time::Duration};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{mpsc, oneshot, Semaphore},
    task::JoinSet,
    time::{sleep, timeout},
};

pub(super) struct Link {
    pub connection: Connection,
    pub refresh: Option<refresh::Control>,
    // Keep the USB dialer idle until this authenticated stream is dropped.
    _done: Option<oneshot::Sender<()>>,
}

pub(super) struct Routes {
    pub incoming: mpsc::Receiver<Link>,
    tasks: JoinSet<()>,
}

impl Routes {
    pub async fn open(
        policy: Policy,
        model: String,
        expires_at: u64,
    ) -> Result<(Self, Offer), Failure> {
        let (identity, links) = tokio::task::spawn_blocking(move || {
            let links = if policy != Policy::Usb {
                lan::links()
            } else {
                vec![]
            };
            (Identity::new(), links)
        })
        .await
        .map_err(|_| Failure::Lost)?;
        let identity = identity.map_err(|_| Failure::Lost)?;
        let (sender, incoming) = mpsc::channel(2);
        let mut routes = Self {
            incoming,
            tasks: JoinSet::new(),
        };
        let mut addresses = Vec::new();
        for link in links {
            let Ok(listener) = TcpListener::bind((link.local, 0)).await else {
                continue;
            };
            let Ok(address) = listener.local_addr() else {
                continue;
            };
            addresses.push(address);
            routes
                .tasks
                .spawn(serve(listener, link, identity.clone(), sender.clone()));
        }
        let mut port = None;
        if policy != Policy::Lan {
            if model.trim().is_empty() || model.len() > 128 {
                return Err(Failure::Invalid);
            }
            // Automatic mode must be able to offer Wi-Fi even while ADB starts up.
            if policy == Policy::Usb || addresses.is_empty() {
                let requested = model.clone();
                tokio::task::spawn_blocking(move || selected_usb(&requested))
                    .await
                    .map_err(|_| Failure::NoUsb)??;
            }
            let tablet = rand::random_range(32768..=60999);
            port = Some(tablet);
            routes
                .tasks
                .spawn(dial(model, tablet, identity.clone(), sender));
        }
        if port.is_none() && addresses.is_empty() {
            return Err(if policy == Policy::Usb {
                Failure::NoUsb
            } else {
                Failure::NoLan
            });
        }
        Ok((routes, identity.offer(policy, port, addresses, expires_at)))
    }

    pub async fn stop(&mut self) {
        self.incoming.close();
        self.tasks.shutdown().await;
    }
}

fn select(model: &str, devices: Vec<remoteai_android_display::Device>) -> Result<String, Failure> {
    let normalize = |name: &str| name.trim().replace('_', " ").to_lowercase();
    let expected = normalize(model);
    let mut matches = devices.into_iter().filter(|device| {
        !device.wifi && device.status == DeviceStatus::Online && normalize(&device.name) == expected
    });
    let selected = matches.next().ok_or(Failure::NoUsb)?;
    if matches.next().is_some() {
        return Err(Failure::Ambiguous);
    }
    Ok(selected.serial)
}

fn discovery_error(error: UsbError) -> Failure {
    match error {
        UsbError::AdbMissing => Failure::AdbMissing,
        _ => Failure::NoUsb,
    }
}

fn selected_usb(model: &str) -> Result<String, Failure> {
    select(model, usb::devices().map_err(discovery_error)?)
}

async fn serve(
    listener: TcpListener,
    link: lan::Link,
    identity: Identity,
    sender: mpsc::Sender<Link>,
) {
    let limit = Arc::new(Semaphore::new(4));
    let mut handshakes = JoinSet::new();
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let Ok((tcp, remote)) = accepted else { break };
                if !link.allows(remote.ip()) { continue; }
                let Ok(permit) = limit.clone().try_acquire_owned() else { continue };
                let identity = identity.clone();
                let sender = sender.clone();
                handshakes.spawn(async move {
                    let _slot = permit;
                    let auth = identity.authenticate(tcp, Route::Lan);
                    if let Ok(Ok(connection)) = timeout(Duration::from_secs(4), auth).await {
                        let _ = sender.try_send(Link { connection, refresh: None, _done: None });
                    }
                });
            }
            _ = handshakes.join_next(), if !handshakes.is_empty() => {}
        }
    }
}

// ADB transport selection and the short smart-socket handshake use blocking I/O.
// Cancellation closes the stream without touching another application's forwards.
async fn usb_stream(
    model: String,
    tablet: u16,
) -> Result<(TcpStream, Option<usb::RefreshTarget>), Failure> {
    let (socket, target) = tokio::task::spawn_blocking(move || {
        let serial = selected_usb(&model)?;
        let (socket, target) = usb::connect(&serial, tablet).map_err(|_| Failure::Lost)?;
        socket.set_nonblocking(true).map_err(|_| Failure::Lost)?;
        Ok::<_, Failure>((socket, target))
    })
    .await
    .map_err(|_| Failure::Lost)??;
    let stream = TcpStream::from_std(socket).map_err(|_| Failure::Lost)?;
    Ok((stream, target))
}

async fn dial(model: String, tablet: u16, identity: Identity, sender: mpsc::Sender<Link>) {
    loop {
        let stream = usb_stream(model.clone(), tablet).await;
        let missing = matches!(
            stream,
            Err(Failure::NoUsb | Failure::Ambiguous | Failure::AdbMissing)
        );
        if let Ok((tcp, target)) = stream {
            let attempt = identity.authenticate(tcp, Route::Usb);
            if let Ok(Ok(connection)) = timeout(Duration::from_secs(3), attempt).await {
                let (done, mut end) = oneshot::channel();
                let (refresh, requests) = mpsc::channel(1);
                if sender
                    .send(Link {
                        connection,
                        refresh: target.as_ref().map(|_| refresh),
                        _done: Some(done),
                    })
                    .await
                    .is_err()
                {
                    break;
                }
                if let Some(target) = target {
                    tokio::select! {
                        _ = &mut end => continue,
                        _ = refresh::serve(target, requests) => {}
                    }
                }
                // Dropping the media connection completes this receiver by cancellation.
                let _ = end.await;
            }
        }
        sleep(Duration::from_millis(if missing { 1800 } else { 400 })).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use remoteai_android_display::Device;
    fn device(serial: &str, model: &str) -> Device {
        Device {
            name: model.into(),
            serial: serial.into(),
            wifi: false,
            status: DeviceStatus::Online,
            transport_id: None,
        }
    }

    #[test]
    fn missing_tools_and_an_unavailable_cable_have_distinct_recovery_steps() {
        assert_eq!(
            discovery_error(UsbError::AdbMissing).key(),
            "client.tabletDisplay.adbMissing"
        );
        assert_eq!(discovery_error(UsbError::Adb), Failure::NoUsb);
        assert_eq!(discovery_error(UsbError::Unavailable), Failure::NoUsb);
    }

    #[test]
    fn usb_selects_only_the_requesting_model_without_guessing_or_exposing_serials() {
        let tablet = device("tablet", "Pad_7");
        let phone = device("phone", "Phone");
        assert_eq!(
            select("Pad 7", vec![phone.clone(), tablet.clone()]).unwrap(),
            "tablet"
        );
        assert_eq!(select("Pad 7", vec![phone]), Err(Failure::NoUsb));
        assert_eq!(
            select(
                "Pad 7",
                vec![Device {
                    status: DeviceStatus::Unauthorized,
                    ..tablet.clone()
                }]
            ),
            Err(Failure::NoUsb)
        );
        assert_eq!(
            select("Pad 7", vec![tablet.clone(), device("extra", "Pad 7")]),
            Err(Failure::Ambiguous)
        );
        let wireless = Device {
            wifi: true,
            ..tablet
        };
        assert_eq!(select("Pad 7", vec![wireless]), Err(Failure::NoUsb));
    }
}
