//! Keep input and platform state on a dedicated thread. The cursor uses physical
//! pixels on the new display, including when the PC mouse moves independently of touch.
use super::{
    cursor::{Cursor, Sampler},
    wire::Hello,
    Mode,
};
use crate::remote_desktop::{
    monitors::Monitor, platform_input::InputState, session_access, validation, DesktopError,
    DesktopInput, Result,
};
use std::{
    collections::VecDeque,
    sync::{Arc, Condvar, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::watch;

pub(super) struct Input {
    events: Arc<Pending>,
    pub cursor: watch::Receiver<Cursor>,
}

// A high-refresh panel can deliver absolute positions faster than Quartz can post them.
// Only supersede adjacent, standalone moves. A click, release, wheel or key is a barrier.
#[derive(Default)]
struct Pending {
    batches: Mutex<VecDeque<Vec<DesktopInput>>>,
    ready: Condvar,
}

impl Pending {
    fn send(&self, events: Vec<DesktopInput>) -> bool {
        let Ok(mut batches) = self.batches.lock() else {
            return false;
        };
        if matches!(events.as_slice(), [DesktopInput::Move { .. }])
            && matches!(
                batches.back().map(Vec::as_slice),
                Some([DesktopInput::Move { .. }])
            )
        {
            batches.pop_back();
        }
        if batches.len() >= 48 {
            return false;
        }
        batches.push_back(events);
        self.ready.notify_one();
        true
    }

    fn next(&self, wait: Duration) -> Option<Vec<DesktopInput>> {
        let batches = self.batches.lock().ok()?;
        let (mut batches, _) = self
            .ready
            .wait_timeout_while(batches, wait, |q| q.is_empty())
            .ok()?;
        batches.pop_front()
    }
}

struct Tracking {
    position: watch::Sender<Cursor>,
    mode: Mode,
    images: bool,
}

impl Input {
    pub fn start(display: Monitor, hello: &Hello) -> Self {
        let events = Arc::new(Pending::default());
        let receiver = events.clone();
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
            && self.events.send(events)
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

fn worker(receiver: Arc<Pending>, tracking: Tracking, mut display: Monitor, input: &mut Controls) {
    #[cfg(windows)]
    let Ok(_pixels) = crate::remote_desktop::monitors::PhysicalPixels::enter() else {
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
            #[cfg(target_os = "macos")]
            if session_access::check_extension(current.handle).is_err() {
                break;
            }
            display = current;
            input.retry_release();
            refresh = Instant::now() + Duration::from_millis(250);
        }
        if Instant::now() >= next {
            let cursor = sampler.read(&display, images);
            position.send_if_modified(|old| {
                let changed = *old != cursor;
                *old = cursor;
                changed
            });
            next = Instant::now() + period;
        }
        if let Some(events) = receiver.next(next.saturating_duration_since(Instant::now())) {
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
    fn fast_drags_preserve_both_buttons_and_the_last_position_before_each_release() {
        let queue = Pending::default();
        let button = |down| {
            vec![DesktopInput::Button {
                button: Button::Left,
                down,
            }]
        };
        let position = |x| vec![DesktopInput::Move { x, y: 0.3 }];
        assert!(queue.send(button(true)));
        for index in 0..=500 {
            assert!(queue.send(position(f64::from(index) / 500.0)));
        }
        assert!(queue.send(button(false)));
        assert!(queue.send(position(0.25)));
        let next = || queue.next(Duration::ZERO).unwrap();
        assert!(matches!(next()[0], DesktopInput::Button { down: true, .. }));
        assert!(matches!(next()[0], DesktopInput::Move { x: 1.0, .. }));
        assert!(matches!(
            next()[0],
            DesktopInput::Button { down: false, .. }
        ));
        assert!(matches!(next()[0], DesktopInput::Move { x: 0.25, .. }));
        assert!(queue.next(Duration::ZERO).is_none());
        for _ in 0..48 {
            assert!(queue.send(tap()));
        }
        assert!(!queue.send(tap()));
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
