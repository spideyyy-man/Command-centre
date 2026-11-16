//! The icon Windows shows for a program file, read as RGBA pixels. Reads the file's resources through the shell;
//! nothing is run and nothing is written.

use windows_sys::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
    DIB_RGB_COLORS, HBITMAP,
};
use windows_sys::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
use windows_sys::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
use windows_sys::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, ICONINFO};

pub struct Pixels {
    pub width: u32,
    pub height: u32,
    /// Row-major RGBA, top row first.
    pub rgba: Vec<u8>,
}

/// Reads a bitmap as 32-bit top-down BGRA.
unsafe fn bits(bitmap: HBITMAP, width: i32, height: i32) -> Option<Vec<u8>> {
    let mut info: BITMAPINFO = std::mem::zeroed();
    info.bmiHeader = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: width,
        biHeight: -height,
        biPlanes: 1,
        biBitCount: 32,
        ..std::mem::zeroed()
    };
    let mut out = vec![0u8; (width * height * 4) as usize];
    let dc = GetDC(std::ptr::null_mut());
    let lines = GetDIBits(
        dc,
        bitmap,
        0,
        height as u32,
        out.as_mut_ptr().cast(),
        &mut info,
        DIB_RGB_COLORS,
    );
    ReleaseDC(std::ptr::null_mut(), dc);
    (lines == height).then_some(out)
}

/// The large (usually 32 px) icon for `path`, or None when Windows has no colour icon for it.
pub fn of_file(path: &str) -> Option<Pixels> {
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        // The shell call needs COM on this thread; undo our initialisation only if we did it.
        let hr = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32);
        let result = (|| {
            let mut info: SHFILEINFOW = std::mem::zeroed();
            if SHGetFileInfoW(
                wide.as_ptr(),
                0,
                &mut info,
                std::mem::size_of::<SHFILEINFOW>() as u32,
                SHGFI_ICON | SHGFI_LARGEICON,
            ) == 0
                || info.hIcon.is_null()
            {
                return None;
            }
            let mut parts: ICONINFO = std::mem::zeroed();
            let ok = GetIconInfo(info.hIcon, &mut parts) != 0;
            DestroyIcon(info.hIcon);
            if !ok {
                return None;
            }
            let free = || {
                if !parts.hbmColor.is_null() {
                    DeleteObject(parts.hbmColor);
                }
                if !parts.hbmMask.is_null() {
                    DeleteObject(parts.hbmMask);
                }
            };
            if parts.hbmColor.is_null() {
                free();
                return None;
            }
            let mut bm: BITMAP = std::mem::zeroed();
            if GetObjectW(
                parts.hbmColor,
                std::mem::size_of::<BITMAP>() as i32,
                (&mut bm as *mut BITMAP).cast(),
            ) == 0
                || bm.bmWidth <= 0
                || bm.bmHeight <= 0
                || bm.bmWidth > 256
                || bm.bmHeight > 256
            {
                free();
                return None;
            }
            let (w, h) = (bm.bmWidth, bm.bmHeight);
            let colour = bits(parts.hbmColor, w, h);
            let mask = bits(parts.hbmMask, w, h);
            free();
            let mut px = colour?;
            // Older icons carry no alpha; their transparency is in the mask (white means transparent).
            let has_alpha = px.as_chunks::<4>().0.iter().any(|p| p[3] != 0);
            for (i, p) in px.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                p.swap(0, 2);
                if !has_alpha {
                    p[3] = match &mask {
                        Some(m) if m[i * 4] != 0 => 0,
                        _ => 255,
                    };
                }
            }
            Some(Pixels {
                width: w as u32,
                height: h as u32,
                rgba: px,
            })
        })();
        if hr >= 0 {
            CoUninitialize();
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_system_program_has_a_colour_icon() {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
        let p = of_file(&format!(r"{windir}\explorer.exe")).expect("explorer.exe has an icon");
        assert!(p.width >= 16 && p.height >= 16);
        assert_eq!(p.rgba.len(), (p.width * p.height * 4) as usize);
        // Some pixels are transparent and some are not: it is an icon, not a filled square.
        assert!(p.rgba.as_chunks::<4>().0.iter().any(|x| x[3] == 0));
        assert!(p.rgba.as_chunks::<4>().0.iter().any(|x| x[3] > 200));
    }
}
