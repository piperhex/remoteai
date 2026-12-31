//! Allowlisted scrcpy 5.2 input. No global clipboard, power, volume, launcher or task-switcher commands.
use crate::model::{Error, Input, Reply, Result};
use std::collections::BTreeSet;
use std::io::Write;
use std::net::TcpStream;
use uuid::Uuid;

pub(crate) const RESET_VIDEO: u8 = 17;
const START_APP: u8 = 16;
const RESIZE_DISPLAY: u8 = 21;
const MAX_COMMIT_BYTES: usize = 4096;

pub(crate) fn send(writer: &mut impl Write, data: &[u8]) -> Result<()> {
    writer.write_all(data).map_err(|_| Error::Disconnected)
}

pub(crate) fn launch(socket: &mut TcpStream, package: &str) -> Result<()> {
    let mut command = vec![
        START_APP,
        u8::try_from(package.len()).map_err(|_| Error::Invalid)?,
    ];
    command.extend_from_slice(package.as_bytes());
    send(socket, &command)
}

pub(crate) fn resize(socket: &mut TcpStream, width: u16, height: u16) -> Result<()> {
    let mut command = vec![RESIZE_DISPLAY];
    command.extend_from_slice(&width.to_be_bytes());
    command.extend_from_slice(&height.to_be_bytes());
    send(socket, &command)
}

#[derive(Clone, Copy)]
struct Point {
    x: u16,
    y: u16,
    width: u16,
    height: u16,
}

impl Point {
    fn write(self, bytes: &mut Vec<u8>) -> Result<()> {
        if self.x >= self.width || self.y >= self.height || self.width > 8192 || self.height > 8192
        {
            return Err(Error::Invalid);
        }
        bytes.extend_from_slice(&u32::from(self.x).to_be_bytes());
        bytes.extend_from_slice(&u32::from(self.y).to_be_bytes());
        bytes.extend_from_slice(&self.width.to_be_bytes());
        bytes.extend_from_slice(&self.height.to_be_bytes());
        Ok(())
    }

    fn touch(self, finger: u64, action: u8, bytes: &mut Vec<u8>) -> Result<()> {
        if action > 2 {
            return Err(Error::Invalid);
        }
        bytes.extend_from_slice(&[2, action]);
        bytes.extend_from_slice(&finger.to_be_bytes());
        self.write(bytes)?;
        let pressure = if action == 1 { 0 } else { u16::MAX };
        bytes.extend_from_slice(&pressure.to_be_bytes());
        bytes.extend_from_slice(&[0; 8]);
        Ok(())
    }
}

fn key(bytes: &mut Vec<u8>, code: u32, down: bool, meta: u32) -> Result<()> {
    if !matches!(code, 4 | 7..=16 | 19..=23 | 29..=56 | 61 | 62 | 66..=77 | 81 | 92 | 93 | 111 | 112 | 122..=124)
        || meta & !0x1003 != 0
    {
        return Err(Error::Invalid);
    }
    bytes.extend_from_slice(&[0, u8::from(!down)]);
    bytes.extend_from_slice(&code.to_be_bytes());
    bytes.extend_from_slice(&[0; 4]);
    bytes.extend_from_slice(&meta.to_be_bytes());
    Ok(())
}

#[derive(Clone, Copy)]
struct Contacts {
    first: Point,
    second: Option<Point>,
}

impl Contacts {
    fn write(self, action: u8, bytes: &mut Vec<u8>) -> Result<()> {
        // scrcpy translates the second down/up into Android POINTER_DOWN/POINTER_UP.
        // Lift the secondary contact first so the primary keeps its pointer index.
        let Some(second) = self.second else {
            return self.first.touch(0, action, bytes);
        };
        if action == 1 {
            second.touch(1, action, bytes)?;
            self.first.touch(0, action, bytes)
        } else {
            self.first.touch(0, action, bytes)?;
            second.touch(1, action, bytes)
        }
    }
}

#[derive(Default, Clone)]
struct Held {
    keys: BTreeSet<u32>,
    touch: Option<Contacts>,
}

impl Held {
    fn contacts(&mut self, action: u8, points: Contacts, bytes: &mut Vec<u8>) -> Result<()> {
        match (action, self.touch) {
            (0, None) => {}
            (1 | 2, Some(last)) if last.second.is_some() == points.second.is_some() => {}
            _ => return Err(Error::Invalid),
        }
        points.write(action, bytes)?;
        self.touch = (action != 1).then_some(points);
        Ok(())
    }

    fn encode(&mut self, event: &Input, bytes: &mut Vec<u8>) -> Result<()> {
        match *event {
            // An editor transaction can never share a batch with scrcpy events.
            Input::Commit { .. } => return Err(Error::Invalid),
            Input::Key { code, down, meta } => {
                key(bytes, code, down, meta)?;
                if down {
                    self.keys.insert(code);
                } else {
                    self.keys.remove(&code);
                }
            }
            Input::Text { ref text } => {
                if text.is_empty() || text.len() > 300 {
                    return Err(Error::Invalid);
                }
                bytes.push(1);
                bytes.extend_from_slice(&(text.len() as u32).to_be_bytes());
                bytes.extend_from_slice(text.as_bytes());
            }
            Input::Touch {
                action,
                x,
                y,
                width,
                height,
            }
            | Input::Pinch {
                action,
                x,
                y,
                width,
                height,
                ..
            } => {
                let first = Point {
                    x,
                    y,
                    width,
                    height,
                };
                let second = match *event {
                    Input::Pinch { x2, y2, .. } => Some(Point {
                        x: x2,
                        y: y2,
                        ..first
                    }),
                    _ => None,
                };
                self.contacts(action, Contacts { first, second }, bytes)?;
            }
            Input::Scroll {
                x,
                y,
                width,
                height,
                dx,
                dy,
            } => {
                bytes.push(3);
                Point {
                    x,
                    y,
                    width,
                    height,
                }
                .write(bytes)?;
                bytes.extend_from_slice(&dx.to_be_bytes());
                bytes.extend_from_slice(&dy.to_be_bytes());
                bytes.extend_from_slice(&[0; 4]);
            }
        }
        Ok(())
    }
}

#[derive(Default)]
pub(crate) struct Controls {
    pub(crate) binding: Option<Uuid>,
    sequence: u64,
    held: Held,
    needs_refocus: bool,
}

impl Controls {
    /// A lost acknowledgement may arrive after the next edit is already queued. A fresh tap
    /// or viewer binding establishes a new target. Keyboard events alone cannot do so.
    pub(crate) fn require_refocus(&mut self) {
        self.needs_refocus = true;
    }

    pub(crate) fn reply(&self, events: &[Input]) -> Reply {
        if self.needs_refocus && matches!(events, [Input::Commit { .. }]) {
            return Reply::Input {
                edit_unconfirmed: true,
            };
        }
        Reply::Done
    }

    pub(crate) fn bind(&mut self, writer: &mut impl Write, binding: Option<Uuid>) -> Result<()> {
        let mut bytes = Vec::new();
        for code in &self.held.keys {
            key(&mut bytes, *code, false, 0)?;
        }
        if let Some(points) = self.held.touch {
            points.write(1, &mut bytes)?;
        }
        send(writer, &bytes)?;
        *self = Self {
            binding,
            ..Self::default()
        };
        Ok(())
    }

    /// Reserve a committed edit before passing it to Android. An acknowledgement may be
    /// lost after the field changed, so a retry must never apply the same edit again.
    pub(crate) fn input<'a>(
        &mut self,
        writer: &mut impl Write,
        binding: Uuid,
        batch: (u64, &'a [Input]),
    ) -> Result<Option<&'a str>> {
        let (sequence, events) = batch;
        if self.binding != Some(binding) {
            return Err(Error::Replaced);
        }
        if sequence <= self.sequence {
            return Ok(None);
        }
        if events.is_empty() || events.len() > 64 || self.sequence.checked_add(1) != Some(sequence)
        {
            return Err(Error::Invalid);
        }
        if let [Input::Commit { text }] = events {
            if text.is_empty() || text.len() > MAX_COMMIT_BYTES || text.contains('\0') {
                return Err(Error::Invalid);
            }
            self.sequence = sequence;
            return Ok((!self.needs_refocus).then_some(text.as_str()));
        }
        let mut bytes = Vec::new();
        let mut next = self.held.clone();
        for event in events {
            next.encode(event, &mut bytes)?;
        }
        send(writer, &bytes)?;
        if events
            .iter()
            .any(|event| matches!(event, Input::Touch { action: 1, .. }))
        {
            self.needs_refocus = false;
        }
        self.sequence = sequence;
        self.held = next;
        Ok(None)
    }
}
