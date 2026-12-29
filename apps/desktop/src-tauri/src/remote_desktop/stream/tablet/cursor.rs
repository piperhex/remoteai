//! Independent pointer updates keep the desktop responsive even when video is idle.
//! A watch value always owns its complete shape so coalescing motion cannot lose a theme change.
use crate::{remote_desktop::displays::Bounds, windows_icon::Surface};
use std::{
    io,
    mem::size_of,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::io::{AsyncWrite, AsyncWriteExt};
use windows_sys::Win32::{
    Graphics::Gdi::{DeleteObject, GetObjectW, BITMAP},
    UI::WindowsAndMessaging::{
        GetCursorInfo, GetIconInfo, CURSORINFO, CURSOR_SHOWING, HCURSOR, ICONINFO,
    },
};

const POSITION: i32 = -1;
const SHAPE: i32 = -2;
// The Windows working and busy cursors advance every three 1/60-second ticks.
const FRAME_TIME: Duration = Duration::from_millis(50);
const RECHECK: Duration = Duration::from_secs(1);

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

struct Bitmaps(ICONINFO);

impl Drop for Bitmaps {
    fn drop(&mut self) {
        for handle in [self.0.hbmColor, self.0.hbmMask] {
            if !handle.is_null() {
                // SAFETY: GetIconInfo created both bitmaps for us. Neither is selected into a DC.
                unsafe { DeleteObject(handle) };
            }
        }
    }
}

fn dimensions(handle: HCURSOR) -> Option<[u16; 4]> {
    let mut raw = ICONINFO::default();
    // SAFETY: The cursor is borrowed from USER32. Only the returned bitmap copies are owned.
    if handle.is_null() || unsafe { GetIconInfo(handle, &mut raw) } == 0 {
        return None;
    }
    let info = Bitmaps(raw);
    let mono = info.0.hbmColor.is_null();
    let source = if mono {
        info.0.hbmMask
    } else {
        info.0.hbmColor
    };
    let mut bitmap = BITMAP::default();
    let size = size_of::<BITMAP>() as i32;
    // SAFETY: The bitmap lives through the call and bitmap is exactly size bytes.
    if unsafe { GetObjectW(source, size, (&mut bitmap as *mut BITMAP).cast()) } != size {
        return None;
    }
    // Monochrome cursors stack an AND mask and an XOR mask in the same bitmap.
    let width = u16::try_from(bitmap.bmWidth).ok()?;
    let height = u16::try_from(bitmap.bmHeight / if mono { 2 } else { 1 }).ok()?;
    let x = u16::try_from(info.0.xHotspot).ok()?;
    let y = u16::try_from(info.0.yHotspot).ok()?;
    (x < width && y < height).then_some([width, height, x, y])
}

fn raster(handle: HCURSOR, frame: u32) -> Option<(Shape, bool)> {
    let [width, height, hot_x, hot_y] = dimensions(handle)?;
    let mut surface = Surface::new(width.into(), height.into())?;
    let rgba = surface.cursor_rgba(handle, frame)?;
    // DrawIconEx ignores the frame index on static cursors. Avoid redrawing them on every move.
    let animated = frame != 0
        || surface
            .cursor_rgba(handle, 1)
            .is_some_and(|other| rgba != other);
    Some((
        Shape {
            width,
            height,
            hot_x,
            hot_y,
            rgba,
        },
        animated,
    ))
}

struct Cached {
    id: usize,
    shape: Option<Arc<Shape>>,
    next_frame: u32,
    refresh_at: Instant,
}

impl Cached {
    fn sample(handle: HCURSOR, now: Instant, frame: u32) -> Self {
        let mut next_frame = 0;
        let mut refresh_at = now + RECHECK;
        let result = match raster(handle, frame) {
            Some(value) => Some((frame, value)),
            None if frame != 0 => raster(handle, 0).map(|value| (0, value)),
            None => None,
        };
        let shape = result.map(|(step, (shape, animated))| {
            if animated {
                next_frame = step.saturating_add(1);
                refresh_at = now + FRAME_TIME;
            }
            Arc::new(shape)
        });
        Self {
            id: handle as usize,
            shape,
            next_frame,
            refresh_at,
        }
    }
}

#[derive(Default)]
pub(super) struct Sampler(Option<Cached>);

impl Sampler {
    pub(super) fn read(&mut self, bounds: Bounds, images: bool) -> Cursor {
        let mut info = CURSORINFO {
            cbSize: size_of::<CURSORINFO>() as u32,
            ..Default::default()
        };
        // SAFETY: USER32 writes into an initialized CURSORINFO and retains no references.
        if unsafe { GetCursorInfo(&mut info) } == 0 {
            return Cursor::HIDDEN;
        }
        self.update(bounds, images, info, Instant::now())
    }

    fn update(&mut self, bounds: Bounds, images: bool, info: CURSORINFO, now: Instant) -> Cursor {
        let x = info.ptScreenPos.x.saturating_sub(bounds.x);
        let y = info.ptScreenPos.y.saturating_sub(bounds.y);
        if info.flags != CURSOR_SHOWING || x as u32 >= bounds.width || y as u32 >= bounds.height {
            self.0 = None;
            return Cursor::HIDDEN;
        }
        let shape = images.then(|| self.image(info.hCursor, now)).flatten();
        Cursor { x, y, shape }
    }

    fn image(&mut self, handle: HCURSOR, now: Instant) -> Option<Arc<Shape>> {
        let previous = self.0.as_ref().filter(|cache| cache.id == handle as usize);
        if let Some(cache) = previous.filter(|cache| now < cache.refresh_at) {
            return cache.shape.clone();
        }
        let frame = previous.map_or(0, |cache| cache.next_frame);
        let cache = Cached::sample(handle, now, frame);
        let shape = cache.shape.clone();
        self.0 = Some(cache);
        shape
    }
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
                for (part, value) in header[12..].chunks_exact_mut(2).zip(fields) {
                    part.copy_from_slice(&value.to_be_bytes());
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
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateCursor, DestroyCursor, LoadCursorW, IDC_ARROW, IDC_IBEAM,
    };

    #[test]
    fn captures_a_custom_hotspot_and_inverting_mask_without_replacing_the_system_cursor() {
        let and_plane = [255u8; 32 * 4];
        let mut xor_plane = [0u8; 32 * 4];
        xor_plane[0] = 0x80;
        // SAFETY: Both masks are 32 rows of 32 bits. USER32 copies the data on creation.
        let handle = unsafe {
            CreateCursor(
                std::ptr::null_mut(),
                7,
                13,
                32,
                32,
                and_plane.as_ptr().cast(),
                xor_plane.as_ptr().cast(),
            )
        };
        assert!(!handle.is_null());
        let captured = raster(handle, 0);
        // SAFETY: This private cursor is never installed or shared and raster finished using it.
        unsafe { DestroyCursor(handle) };
        let (shape, animated) = captured.unwrap();
        assert_eq!((shape.width, shape.height), (32, 32));
        assert_eq!((shape.hot_x, shape.hot_y), (7, 13));
        assert_eq!(&shape.rgba[..8], &[255, 255, 255, 0, 0, 0, 0, 0]);
        assert!(!animated);
    }

    fn test_cursor(resource: *const u16) -> CURSORINFO {
        // SAFETY: LoadCursorW accepts a predefined shared system cursor ID with a null module.
        let handle = unsafe { LoadCursorW(std::ptr::null_mut(), resource) };
        assert!(!handle.is_null());
        let mut info = CURSORINFO {
            hCursor: handle,
            flags: CURSOR_SHOWING,
            ..Default::default()
        };
        info.ptScreenPos.x = -18;
        info
    }

    #[test]
    fn captures_native_dimensions_hotspots_and_shape_changes_without_motion() {
        let bounds = Bounds {
            x: -3200,
            y: -10,
            width: 3200,
            height: 2136,
        };
        let mut sampler = Sampler::default();
        let now = Instant::now();
        let mut arrow = test_cursor(IDC_ARROW);
        let old = sampler.update(bounds, false, arrow, now);
        assert_eq!((old.x, old.y), (3182, 10));
        assert!(old.shape.is_none());
        let first = sampler.update(bounds, true, arrow, now);
        let art = first.shape.as_ref().unwrap();
        assert_eq!(
            art.rgba.len(),
            usize::from(art.width) * usize::from(art.height) * 4
        );
        assert!(art.hot_x < art.width && art.hot_y < art.height);
        let again = sampler.update(bounds, true, arrow, now);
        assert!(Arc::ptr_eq(art, again.shape.as_ref().unwrap()));
        let text = test_cursor(IDC_IBEAM);
        let next = sampler.update(bounds, true, text, now);
        assert!(next.shape.is_some());
        if text.hCursor != arrow.hCursor {
            assert!(!Arc::ptr_eq(art, next.shape.as_ref().unwrap()));
        }
        arrow.ptScreenPos.x = 0;
        assert!(sampler.update(bounds, true, arrow, now) == Cursor::HIDDEN);
        arrow.ptScreenPos.x = -1;
        arrow.flags = 0;
        assert!(sampler.update(bounds, true, arrow, now) == Cursor::HIDDEN);
    }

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
