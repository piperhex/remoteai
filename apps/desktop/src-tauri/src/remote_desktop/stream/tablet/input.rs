//! Keep Windows input and DPI state on a dedicated thread. The cursor uses physical
//! pixels on the new display, including when the PC mouse moves independently of touch.
use super::{
    cursor::{Cursor, Sampler},
    wire::Hello,
    Mode,
};
use crate::remote_desktop::{
    monitors::{Monitor, PhysicalPixels},
    platform_input::InputState,
    session_access, validation, DesktopInput,
};
use std::{
    sync::mpsc,
    time::{Duration, Instant},
};
use tokio::sync::watch;

pub(super) struct Input {
    events: mpsc::SyncSender<Vec<DesktopInput>>,
    pub cursor: watch::Receiver<Cursor>,
}

struct Tracking {
    position: watch::Sender<Cursor>,
    mode: Mode,
    images: bool,
}

impl Input {
    pub fn start(display: Monitor, hello: &Hello) -> Self {
        let (events, receiver) = mpsc::sync_channel(48);
        let (position, cursor) = watch::channel(Cursor::HIDDEN);
        let tracking = Tracking {
            position,
            mode: hello.mode,
            images: hello.cursor_shape,
        };
        tokio::task::spawn_blocking(move || {
            let mut input = InputState::default();
            worker(receiver, tracking, display, &mut input);
            if input.release().is_err() {
                eprintln!("tablet input cleanup failed");
            }
        });
        Self { events, cursor }
    }

    pub fn send(&self, events: Vec<DesktopInput>) -> bool {
        !events.is_empty()
            && events.len() <= 32
            && events.iter().all(|e| validation::input(e).is_ok())
            && self.events.try_send(events).is_ok()
    }
}

fn worker(
    receiver: mpsc::Receiver<Vec<DesktopInput>>,
    tracking: Tracking,
    mut display: Monitor,
    input: &mut InputState,
) {
    let Ok(_pixels) = PhysicalPixels::enter() else {
        return;
    };
    let Tracking {
        position,
        mode,
        images,
    } = tracking;
    let mut sampler = Sampler::default();
    let period = Duration::from_secs_f64(1.0 / f64::from(mode.fps));
    let mut next = Instant::now();
    let mut refresh = next;
    while !position.is_closed() {
        if Instant::now() >= refresh {
            if session_access::check().is_err() {
                break;
            }
            let Ok(current) = display.refresh() else {
                break;
            };
            if mode.check_display(&current.info).is_err() {
                break;
            }
            display = current;
            refresh = Instant::now() + Duration::from_millis(250);
        }
        if Instant::now() >= next {
            let cursor = sampler.read(display.bounds, images);
            position.send_if_modified(|old| {
                let changed = *old != cursor;
                *old = cursor;
                changed
            });
            next = Instant::now() + period;
        }
        match receiver.recv_timeout(next.saturating_duration_since(Instant::now())) {
            Ok(events) => {
                if session_access::check().is_err() || position.is_closed() {
                    break;
                }
                for event in events {
                    if input.apply(event, &display).is_err() {
                        return;
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}
