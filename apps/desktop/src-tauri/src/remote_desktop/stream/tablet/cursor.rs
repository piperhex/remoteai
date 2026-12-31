//! Independent pointer updates keep the desktop responsive even when video is idle.
//! A watch value always owns its complete shape so coalescing motion cannot lose a theme change.
use std::{io, sync::Arc};
use tokio::io::{AsyncWrite, AsyncWriteExt};

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(super) use windows::Sampler;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub(super) use macos::Sampler;

const POSITION: i32 = -1;
const SHAPE: i32 = -2;
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Cursor {
    x: i32,
    y: i32,
    shape: Option<Arc<Shape>>,
}

impl Cursor {
    pub(super) const HIDDEN: Self = Self {
        x: -1,
        y: -1,
        shape: None,
    };
}

#[derive(PartialEq, Eq)]
struct Shape {
    width: u16,
    height: u16,
    hot_x: u16,
    hot_y: u16,
    rgba: Vec<u8>,
}

#[derive(Default)]
pub(super) struct Sender {
    last: Option<Arc<Shape>>,
}

impl Sender {
    /// -1 retains the original two-coordinate format. -2 atomically replaces both
    /// position and artwork. Four zero fields restore the receiver's fallback.
    pub(super) async fn send(
        &mut self,
        output: &mut (impl AsyncWrite + Unpin),
        cursor: Cursor,
    ) -> io::Result<()> {
        let changed = cursor.x >= 0 && self.last != cursor.shape;
        let mut header = [0u8; 20];
        let code = if changed { SHAPE } else { POSITION };
        header[..4].copy_from_slice(&code.to_be_bytes());
        header[4..8].copy_from_slice(&cursor.x.to_be_bytes());
        header[8..12].copy_from_slice(&cursor.y.to_be_bytes());
        if changed {
            if let Some(shape) = &cursor.shape {
                let fields = [shape.width, shape.height, shape.hot_x, shape.hot_y];
                let (parts, _) = header[12..].as_chunks_mut::<2>();
                for (part, value) in parts.iter_mut().zip(fields) {
                    *part = value.to_be_bytes();
                }
            }
            output.write_all(&header).await?;
            if let Some(shape) = &cursor.shape {
                output.write_all(&shape.rgba).await?;
            }
        } else {
            output.write_all(&header[..12]).await?;
        }
        self.last = cursor.shape;
        output.flush().await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn sends_images_once_and_resends_on_reconnect_or_reentry() {
        let shape = Shape {
            width: 2,
            height: 1,
            hot_x: 1,
            hot_y: 0,
            rgba: vec![10, 20, 30, 255, 255, 255, 255, 0],
        };
        let mut cursor = Cursor {
            x: 80,
            y: 32,
            shape: Some(Arc::new(shape)),
        };
        let mut tx = Sender::default();
        let mut bytes = Vec::new();
        tx.send(&mut bytes, cursor.clone()).await.unwrap();
        assert_eq!(&bytes[..4], &SHAPE.to_be_bytes());
        assert_eq!(&bytes[12..20], &[0, 2, 0, 1, 0, 1, 0, 0]);
        assert_eq!(&bytes[20..], &[10, 20, 30, 255, 255, 255, 255, 0]);
        bytes.clear();
        cursor.x += 1;
        tx.send(&mut bytes, cursor.clone()).await.unwrap();
        assert_eq!(bytes.len(), 12);
        assert_eq!(&bytes[..4], &POSITION.to_be_bytes());
        tx.send(&mut bytes, Cursor::HIDDEN).await.unwrap();
        assert_eq!(&bytes[12..], &[255; 12]);
        bytes.clear();
        tx.send(&mut bytes, cursor.clone()).await.unwrap();
        assert_eq!(bytes.len(), 28);
        let mut other = Vec::new();
        Sender::default()
            .send(&mut other, cursor.clone())
            .await
            .unwrap();
        assert_eq!(bytes, other);
        bytes.clear();
        cursor.shape = None;
        tx.send(&mut bytes, cursor).await.unwrap();
        assert_eq!(&bytes[12..], &[0; 8]);
    }
}
