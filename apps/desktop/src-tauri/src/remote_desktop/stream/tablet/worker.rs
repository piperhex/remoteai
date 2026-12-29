use super::{
    lease::{Display, Host},
    media::{self, Exit},
    now_ms,
    transport::{Link, Routes},
    wire, Failure, Grant, Mode, Route, State, Status, GRACE,
};
use std::time::Duration;
use tokio::{
    sync::watch,
    time::{interval, timeout},
};
use tokio_util::sync::CancellationToken;

pub(super) async fn run(
    host: Host,
    mut routes: Routes,
    grants: watch::Receiver<Grant>,
    stop: CancellationToken,
    updates: watch::Sender<Status>,
    deadline: u64,
    mode: Mode,
) {
    let (lease_id, active) = watch::channel(None);
    let mut session = Session {
        host,
        display: None,
        client: None,
        lease_id,
        grants: grants.clone(),
        updates,
        deadline,
        mode,
    };
    let result = tokio::select! {
        _ = stop.cancelled() => Ok(()),
        outcome = renew(active, grants) => outcome,
        outcome = session.listen(&mut routes) => outcome,
    };
    routes.stop().await;
    if let Some(display) = session.display.take() {
        display.close().await;
    }
    session.updates.send_replace(Status {
        state: State::Ended,
        error: result.err().map(Failure::key),
        ..Default::default()
    });
}

// A stopped GUI, expired viewer registration or revoked service lease cancels media and input
// even while the decoder is idle, the connection is being replaced or a write is blocked.
async fn renew(
    active: watch::Receiver<Option<String>>,
    grants: watch::Receiver<Grant>,
) -> Result<(), Failure> {
    let mut check = interval(Duration::from_millis(500));
    let mut ticks = 0;
    loop {
        check.tick().await;
        let expiry = grants.borrow().expiry()?;
        ticks += 1;
        if ticks < 6 {
            continue;
        }
        ticks = 0;
        let id = active.borrow().clone();
        if let Some(id) = id {
            timeout(
                Duration::from_secs(5),
                crate::remote_desktop::remote_desktop_renew(id, expiry),
            )
            .await
            .map_err(|_| Failure::Ended)?
            .map_err(|_| Failure::Ended)?;
        }
    }
}

struct Session {
    host: Host,
    display: Option<Display>,
    client: Option<String>,
    lease_id: watch::Sender<Option<String>>,
    grants: watch::Receiver<Grant>,
    updates: watch::Sender<Status>,
    deadline: u64,
    mode: Mode,
}

impl Session {
    fn state(&self, state: State) {
        self.updates.send_replace(Status {
            state,
            mode: self.display.as_ref().map(|d| d.mode),
            ..Default::default()
        });
    }

    fn accepts(&self, next: &Link) -> bool {
        self.client
            .as_ref()
            .is_none_or(|id| next.connection.hello.client_id == *id)
    }

    async fn wait(&self, routes: &mut Routes) -> Result<Link, Failure> {
        let authenticated = self.client.is_some();
        let remaining = if authenticated {
            GRACE
        } else {
            Duration::from_millis(self.deadline.saturating_sub(now_ms()))
        };
        let error = if authenticated {
            Failure::Lost
        } else {
            Failure::Invalid
        };
        timeout(remaining, async {
            while let Some(link) = routes.incoming.recv().await {
                if self.accepts(&link) {
                    return Ok(link);
                }
            }
            Err(Failure::Lost)
        })
        .await
        .map_err(|_| error)?
    }

    async fn listen(&mut self, routes: &mut Routes) -> Result<(), Failure> {
        let mut link = self.wait(routes).await?;
        if now_ms() >= self.deadline {
            return Err(Failure::Invalid);
        }
        self.client = Some(link.connection.hello.client_id.clone());
        loop {
            self.state(State::Connecting);
            let result = self.connected(routes, &mut link).await;
            if let Err(error) = &result {
                let message = serde_json::json!({"error":error.key()});
                let _ = timeout(
                    Duration::from_secs(1),
                    wire::send_json(&mut link.connection.socket, message),
                )
                .await;
            }
            drop(link);
            match result? {
                Transition::Switch(next) => {
                    link = *next;
                    continue;
                }
                Transition::Exit(Exit::End) => return Ok(()),
                Transition::Exit(Exit::Pause) => self.state(State::Paused),
                Transition::Exit(Exit::Retry) => self.state(State::Reconnecting),
            }
            link = self.wait(routes).await?;
        }
    }

    async fn connected(
        &mut self,
        routes: &mut Routes,
        link: &mut Link,
    ) -> Result<Transition, Failure> {
        let mode = link.connection.hello.mode;
        // A receiver may rotate the selected timing. Only the initiating PC can choose another one.
        if !lease_mode(self.mode, mode) {
            return Err(Failure::Mode);
        }
        if self.display.is_none() {
            let expiry = self.grants.borrow().expiry()?;
            let display = self.host.open(mode, expiry).await?;
            self.lease_id.send_replace(Some(display.id.clone()));
            self.display = Some(display);
        }
        let display = self
            .display
            .as_mut()
            .ok_or(Failure::Ended)?
            .target(mode)
            .await?;
        let current = link.connection.route;
        let stream = media::stream(
            &self.host.runtime,
            display,
            &mut link.connection,
            &self.updates,
            link.refresh.clone(),
        );
        tokio::pin!(stream);
        loop {
            tokio::select! {
                outcome = &mut stream => return outcome.map(Transition::Exit),
                next = routes.incoming.recv() => {
                    let next = next.ok_or(Failure::Lost)?;
                    if self.accepts(&next) && (current == Route::Lan || next.connection.route == Route::Usb) {
                        return Ok(Transition::Switch(Box::new(next)));
                    }
                }
            }
        }
    }
}

pub(super) fn lease_mode(selected: Mode, actual: Mode) -> bool {
    selected == actual
        || (selected.fps == actual.fps
            && selected.width == actual.height
            && selected.height == actual.width)
}

enum Transition {
    Exit(Exit),
    Switch(Box<Link>),
}
