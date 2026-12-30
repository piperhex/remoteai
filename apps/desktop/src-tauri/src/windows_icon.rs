//! Bounded, top-down 32-bit drawing surface shared by Shell artwork and desktop pointers.
use std::{mem::size_of, ptr};
use windows_sys::Win32::{
    Graphics::Gdi::*,
    UI::WindowsAndMessaging::{DrawIconEx, DI_NORMAL, HICON},
};

pub(crate) struct Surface {
    width: i32,
    height: i32,
    bytes: usize,
    dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
    pixels: *mut u8,
}
impl Surface {
    pub(crate) fn new(width: i32, height: i32) -> Option<Self> {
        if !(1..=512).contains(&width) || !(1..=512).contains(&height) {
            return None;
        }
        let mut surface = Self {
            width,
            height,
            bytes: (width * height * 4) as usize,
            dc: ptr::null_mut(),
            bitmap: ptr::null_mut(),
            previous: ptr::null_mut(),
            pixels: ptr::null_mut(),
        };
        let info = bitmap_info(width, height);
        // SAFETY: The checked dimensions bound the 32-bit DIB. Drop releases every acquired handle.
        unsafe {
            surface.dc = CreateCompatibleDC(ptr::null_mut());
            if surface.dc.is_null() {
                return None;
            }
            let mut pixels = ptr::null_mut();
            surface.bitmap = CreateDIBSection(
                surface.dc,
                &info,
                DIB_RGB_COLORS,
                &mut pixels,
                ptr::null_mut(),
                0,
            );
            if surface.bitmap.is_null() || pixels.is_null() {
                return None;
            }
            surface.pixels = pixels.cast();
            let previous = SelectObject(surface.dc, surface.bitmap);
            if previous.is_null() || previous as isize == -1 {
                return None;
            }
            surface.previous = previous;
        }
        Some(surface)
    }

    /// Ordinary PNG consumers do not know about cursor inversion masks.
    pub(crate) fn icon_rgba(&mut self, icon: HICON) -> Option<Vec<u8>> {
        self.rgba(icon, 0, false)
    }

    /// Draw a borrowed cursor at its native size. Transparent pixels with nonzero
    /// RGB encode an XOR operation on the underlying desktop.
    pub(crate) fn cursor_rgba(&mut self, cursor: HICON, frame: u32) -> Option<Vec<u8>> {
        self.rgba(cursor, frame, true)
    }

    fn rgba(&mut self, icon: HICON, frame: u32, keep_xor: bool) -> Option<Vec<u8>> {
        let black = self.render(icon, frame, 0)?;
        let white = self.render(icon, frame, 255)?;
        Some(transparent_rgba(&black, &white, keep_xor))
    }

    fn render(&mut self, icon: HICON, frame: u32, background: u8) -> Option<Vec<u8>> {
        // SAFETY: The selected DIB is live and has self.bytes bytes; flush GDI before reading it.
        unsafe {
            std::slice::from_raw_parts_mut(self.pixels, self.bytes).fill(background);
            if DrawIconEx(
                self.dc,
                0,
                0,
                icon,
                self.width,
                self.height,
                frame,
                ptr::null_mut(),
                DI_NORMAL,
            ) == 0
            {
                return None;
            }
            GdiFlush();
            Some(std::slice::from_raw_parts(self.pixels, self.bytes).to_vec())
        }
    }
}

fn bitmap_info(width: i32, height: i32) -> BITMAPINFO {
    BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..Default::default()
        },
        ..Default::default()
    }
}
impl Drop for Surface {
    fn drop(&mut self) {
        // SAFETY: Restore the original selection before freeing our bitmap and memory DC.
        unsafe {
            if !self.previous.is_null() {
                SelectObject(self.dc, self.previous);
            }
            if !self.bitmap.is_null() {
                DeleteObject(self.bitmap);
            }
            if !self.dc.is_null() {
                DeleteDC(self.dc);
            }
        }
    }
}

fn transparent_rgba(black: &[u8], white: &[u8], keep_xor: bool) -> Vec<u8> {
    let mut rgba = Vec::with_capacity(black.len());
    for (dark, light) in black
        .as_chunks::<4>()
        .0
        .iter()
        .zip(white.as_chunks::<4>().0)
    {
        if keep_xor && (0..3).any(|i| dark[i] > light[i]) {
            // A legacy AND/XOR mask can invert the destination instead of blending.
            rgba.extend_from_slice(&[dark[2], dark[1], dark[0], 0]);
            continue;
        }
        // Two backgrounds recover alpha for both modern RGBA icons and legacy mask icons.
        let transparency = (0..3)
            .map(|i| light[i].saturating_sub(dark[i]))
            .max()
            .unwrap_or(0);
        let alpha = 255 - transparency;
        for channel in [dark[2], dark[1], dark[0]] {
            rgba.push(if alpha == 0 {
                0
            } else {
                (u16::from(channel) * 255 / u16::from(alpha)).min(255) as u8
            });
        }
        rgba.push(alpha);
    }
    rgba
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovers_transparent_opaque_and_partial_alpha_pixels() {
        let black = [0, 0, 0, 0, 30, 20, 10, 0, 0, 0, 128, 0];
        let white = [255, 255, 255, 0, 30, 20, 10, 0, 127, 127, 255, 0];
        assert_eq!(
            transparent_rgba(&black, &white, false),
            [0, 0, 0, 0, 10, 20, 30, 255, 255, 0, 0, 128]
        );
    }

    #[test]
    fn preserves_inverted_pixels_separately_from_transparency() {
        let black = [255, 255, 255, 0, 0, 0, 0, 0];
        let white = [0, 0, 0, 0, 255, 255, 255, 0];
        assert_eq!(
            transparent_rgba(&black, &white, true),
            [255, 255, 255, 0, 0, 0, 0, 0]
        );
        assert_eq!(
            transparent_rgba(&black, &white, false),
            [255, 255, 255, 255, 0, 0, 0, 0]
        );
        assert!(Surface::new(0, 0).is_none());
        assert!(Surface::new(1, i32::MAX).is_none());
    }
}
