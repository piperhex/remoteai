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
    session_access, validation, DesktopError, DesktopInput, Result,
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
            let mut input = Controls::default();
            worker(receiver, tracking, display, &mut input);
            if input.state.release().is_err() {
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

#[derive(Default)]
struct Controls {
    state: InputState,
    release_pending: bool,
}

impl Controls {
    // Windows can reject a move or button while a higher-integrity window has focus.
    // Never replay the batch or click at the previous location. Only retry releases
    // owned by this session, before accepting new input or on the next display check.
    fn dispatch(
        &mut self,
        events: Vec<DesktopInput>,
        mut apply: impl FnMut(&mut InputState, DesktopInput) -> Result<()>,
    ) -> Result<()> {
        self.retry_release();
        if self.release_pending {
            return Ok(());
        }
        for event in events {
            match apply(&mut self.state, event) {
                Ok(()) => {}
                Err(DesktopError::Platform) => {
                    self.release_pending = self.state.release().is_err();
                    break;
                }
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    fn retry_release(&mut self) {
        if self.release_pending {
            self.release_pending = self.state.release().is_err();
        }
    }
}

fn worker(
    receiver: mpsc::Receiver<Vec<DesktopInput>>,
    tracking: Tracking,
    mut display: Monitor,
    input: &mut Controls,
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
            input.retry_release();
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
                if input
                    .dispatch(events, |state, event| state.apply(event, &display))
                    .is_err()
                {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_desktop::Button;

    fn tap() -> Vec<DesktopInput> {
        let button = |down| DesktopInput::Button {
            button: Button::Left,
            down,
        };
        vec![
            DesktopInput::Move { x: 0.4, y: 0.6 },
            button(true),
            button(false),
        ]
    }

    #[test]
    fn a_refused_touch_cancels_the_rest_of_the_batch_but_accepts_the_next_gesture() {
        for refused in 1..=3 {
            let mut controls = Controls::default();
            let mut count = 0;
            controls
                .dispatch(tap(), |_, _| {
                    count += 1;
                    if count == refused {
                        Err(DesktopError::Platform)
                    } else {
                        Ok(())
                    }
                })
                .unwrap();
            assert_eq!(count, refused);
            controls
                .dispatch(tap(), |_, _| {
                    count += 1;
                    Ok(())
                })
                .unwrap();
            assert_eq!(count, refused + 3);
        }
    }

    #[test]
    fn invalid_displays_and_revocation_still_stop_the_input_worker() {
        let mut controls = Controls::default();
        for error in [
            DesktopError::DisplayGone,
            DesktopError::Denied,
            DesktopError::Expired,
        ] {
            let mut reason = Some(error);
            assert!(controls
                .dispatch(tap(), |_, _| Err(reason.take().unwrap()))
                .is_err());
        }
    }
}
