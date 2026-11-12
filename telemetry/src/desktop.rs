//! Visible top-level windows: which process owns each one, its title, and whether Windows considers it hung.
//! Titles are read with `GetWindowTextW`, which doesn't wait on the target window, so a hung app can't stall us.

use serde::Serialize;
use std::ffi::c_void;
use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::{HWND, LPARAM};
use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindow, GetWindowLongPtrW, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsHungAppWindow, IsWindowVisible, PostMessageW, GWL_EXSTYLE,
    GW_OWNER, WM_CLOSE, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

const MAX_TITLE: usize = 512;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Window {
    /// The window handle as a number. Only used to address a close request, after re-checking the owner.
    pub handle: u64,
    pub pid: u64,
    pub title: String,
    /// Windows reports the window as not responding to input (about 5 seconds without processing messages).
    pub hung: bool,
}

unsafe extern "system" fn collect(hwnd: HWND, list: LPARAM) -> BOOL {
    let list = &mut *(list as *mut Vec<HWND>);
    list.push(hwnd);
    1
}

fn title_of(hwnd: HWND) -> String {
    let len = unsafe { GetWindowTextLengthW(hwnd) }.clamp(0, MAX_TITLE as i32) as usize;
    if len == 0 {
        return String::new();
    }
    let mut buffer = vec![0u16; len + 1];
    let copied = unsafe { GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
    String::from_utf16_lossy(&buffer[..copied.max(0) as usize])
}

fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            &mut cloaked as *mut u32 as *mut c_void,
            4,
        )
    };
    hr >= 0 && cloaked != 0
}

/// Windows the user can see in the taskbar sense: visible, not cloaked, with a title, and either a normal
/// top-level window (unowned, not a tool window) or marked as an app window. A window owned by a hidden
/// window also counts: some programs (HTML applications, for one) hang their real window off a hidden owner.
/// Dialogs owned by a visible main window are left out, so a window isn't counted twice.
pub fn visible_windows() -> Vec<Window> {
    let mut handles: Vec<HWND> = Vec::with_capacity(256);
    unsafe { EnumWindows(Some(collect), &mut handles as *mut Vec<HWND> as LPARAM) };
    handles
        .into_iter()
        .filter_map(|hwnd| unsafe {
            if IsWindowVisible(hwnd) == 0 || is_cloaked(hwnd) {
                return None;
            }
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            let owner = GetWindow(hwnd, GW_OWNER);
            let shown = if ex & WS_EX_APPWINDOW != 0 {
                true
            } else if owner.is_null() {
                ex & WS_EX_TOOLWINDOW == 0
            } else {
                IsWindowVisible(owner) == 0
            };
            if !shown {
                return None;
            }
            let title = title_of(hwnd);
            if title.is_empty() {
                return None;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            Some(Window {
                handle: hwnd as usize as u64,
                pid: pid as u64,
                title,
                hung: IsHungAppWindow(hwnd) != 0,
            })
        })
        .collect()
}

/// Asks one window to close, as clicking its X would. The app may still ask to save, or refuse.
/// Returns false if the handle no longer belongs to `pid`, which guards against a reused handle.
pub fn request_close(handle: u64, pid: u64) -> bool {
    let hwnd = handle as usize as HWND;
    let mut owner = 0u32;
    if unsafe { GetWindowThreadProcessId(hwnd, &mut owner) } == 0 || owner as u64 != pid {
        return false;
    }
    unsafe { PostMessageW(hwnd, WM_CLOSE, 0, 0) != 0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enumeration_returns_owned_titled_windows() {
        // A desktop session always has at least one visible window (the shell's "Program Manager").
        let windows = visible_windows();
        assert!(windows.iter().all(|w| !w.title.is_empty() && w.pid != 0));
    }

    #[test]
    fn a_close_request_for_the_wrong_owner_is_refused() {
        if let Some(w) = visible_windows().first() {
            assert!(!request_close(w.handle, w.pid + 1));
        }
        assert!(!request_close(0, 1));
    }
}
