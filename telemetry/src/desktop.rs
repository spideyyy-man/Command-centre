//! Visible top-level windows: which process owns each one, its title, whether Windows considers it hung,
//! whether it has the keyboard focus, which monitor shows it and which virtual desktop it is on.
//! Titles are read with `GetWindowTextW`, which doesn't wait on the target window, so a hung app can't stall us.
//! Virtual desktops come from the documented `IVirtualDesktopManager`; Windows doesn't share desktop names or
//! their order through documented interfaces, so desktops are told apart by id only.

use serde::Serialize;
use std::cell::Cell;
use std::ffi::c_void;
use windows_sys::core::{BOOL, GUID, HRESULT};
use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWM_CLOAKED_SHELL};
use windows_sys::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, MonitorFromWindow, HDC, HMONITOR, MONITOR_DEFAULTTONEAREST,
};
use windows_sys::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetForegroundWindow, GetWindow, GetWindowLongPtrW, GetWindowTextLengthW,
    GetWindowTextW, GetWindowThreadProcessId, IsHungAppWindow, IsIconic, IsWindowVisible,
    PostMessageW, SetForegroundWindow, ShowWindow, GWL_EXSTYLE, GW_OWNER, SW_RESTORE, WM_CLOSE,
    WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

const MAX_TITLE: usize = 512;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Window {
    /// The window handle as a number. Only used to address a close or focus request, after re-checking the owner.
    pub handle: u64,
    pub pid: u64,
    pub title: String,
    /// Windows reports the window as not responding to input (about 5 seconds without processing messages).
    pub hung: bool,
    /// It is the foreground window, the one receiving keyboard input.
    pub focused: bool,
    pub minimized: bool,
    /// 1-based position in Windows' monitor enumeration; None when the monitor couldn't be determined.
    pub monitor: Option<u32>,
    /// Virtual desktop id, when Windows reported one.
    pub desktop: Option<String>,
    /// Whether it is on the desktop currently shown; None when Windows didn't say.
    pub current_desktop: Option<bool>,
}

unsafe extern "system" fn collect(hwnd: HWND, list: LPARAM) -> BOOL {
    let list = &mut *(list as *mut Vec<HWND>);
    list.push(hwnd);
    1
}

unsafe extern "system" fn collect_monitor(m: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
    let list = &mut *(list as *mut Vec<HMONITOR>);
    list.push(m);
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

fn cloak_of(hwnd: HWND) -> u32 {
    let mut cloaked = 0u32;
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            &mut cloaked as *mut u32 as *mut c_void,
            4,
        )
    };
    if hr >= 0 {
        cloaked
    } else {
        0
    }
}

// IVirtualDesktopManager (shobjidl_core.h): IUnknown, then IsWindowOnCurrentVirtualDesktop, GetWindowDesktopId,
// MoveWindowToDesktop. Only the two reads are used.
const CLSID_VIRTUAL_DESKTOP_MANAGER: GUID = GUID::from_u128(0xaa509086_5ca9_4c25_8f95_589d3c07b48a);
const IID_IVIRTUAL_DESKTOP_MANAGER: GUID = GUID::from_u128(0xa5cd92ff_29be_454c_8d04_d82879fb3f1b);

#[repr(C)]
struct DesktopManagerVtbl {
    _query_interface: usize,
    _add_ref: usize,
    _release: usize,
    is_on_current: unsafe extern "system" fn(*mut c_void, HWND, *mut BOOL) -> HRESULT,
    desktop_id: unsafe extern "system" fn(*mut c_void, HWND, *mut GUID) -> HRESULT,
    _move_window: usize,
}

thread_local! {
    // Created once per thread and kept for its lifetime: the collector asks every few seconds.
    static DESKTOPS: Cell<Option<*mut c_void>> = const { Cell::new(None) };
    static DESKTOPS_TRIED: Cell<bool> = const { Cell::new(false) };
}

fn desktop_manager() -> Option<*mut c_void> {
    if let Some(p) = DESKTOPS.with(Cell::get) {
        return Some(p);
    }
    if DESKTOPS_TRIED.with(|t| t.replace(true)) {
        return None;
    }
    unsafe {
        // Fails harmlessly with "changed mode" on a thread that already uses COM, which is still usable.
        CoInitializeEx(std::ptr::null(), COINIT_MULTITHREADED as u32);
        let mut p: *mut c_void = std::ptr::null_mut();
        let hr = CoCreateInstance(
            &CLSID_VIRTUAL_DESKTOP_MANAGER,
            std::ptr::null_mut(),
            CLSCTX_ALL,
            &IID_IVIRTUAL_DESKTOP_MANAGER,
            &mut p,
        );
        if hr < 0 || p.is_null() {
            return None;
        }
        DESKTOPS.with(|d| d.set(Some(p)));
        Some(p)
    }
}

/// (desktop id, on the current desktop) for one window, each None when Windows didn't answer.
fn desktop_of(manager: Option<*mut c_void>, hwnd: HWND) -> (Option<String>, Option<bool>) {
    let Some(m) = manager else {
        return (None, None);
    };
    unsafe {
        let vtbl = *(m as *const *const DesktopManagerVtbl);
        let mut current: BOOL = 0;
        let on_current = ((*vtbl).is_on_current)(m, hwnd, &mut current) >= 0;
        let mut id: GUID = std::mem::zeroed();
        let has_id = ((*vtbl).desktop_id)(m, hwnd, &mut id) >= 0;
        let empty = id.data1 == 0 && id.data2 == 0 && id.data3 == 0 && id.data4 == [0; 8];
        let id = (has_id && !empty).then(|| {
            format!(
                "{:08x}-{:04x}-{:04x}-{}",
                id.data1,
                id.data2,
                id.data3,
                id.data4
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>()
            )
        });
        (id, on_current.then_some(current != 0))
    }
}

/// Windows the user can see in the taskbar sense: visible, with a title, and either a normal top-level window
/// (unowned, not a tool window) or marked as an app window. A window owned by a hidden window also counts: some
/// programs (HTML applications, for one) hang their real window off a hidden owner. Dialogs owned by a visible
/// main window are left out, so a window isn't counted twice. Cloaked windows are left out, except those the
/// shell cloaks because they sit on another virtual desktop, as Windows itself confirms.
pub fn visible_windows() -> Vec<Window> {
    let mut handles: Vec<HWND> = Vec::with_capacity(256);
    unsafe { EnumWindows(Some(collect), &mut handles as *mut Vec<HWND> as LPARAM) };
    let mut monitors: Vec<HMONITOR> = Vec::with_capacity(4);
    unsafe {
        EnumDisplayMonitors(
            std::ptr::null_mut(),
            std::ptr::null(),
            Some(collect_monitor),
            &mut monitors as *mut Vec<HMONITOR> as LPARAM,
        )
    };
    let foreground = unsafe { GetForegroundWindow() };
    let manager = desktop_manager();
    handles
        .into_iter()
        .filter_map(|hwnd| unsafe {
            if IsWindowVisible(hwnd) == 0 {
                return None;
            }
            let cloak = cloak_of(hwnd);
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
            // Cheap checks first: the desktop lookup below is two calls into another process per window.
            let title = title_of(hwnd);
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if title.is_empty() || pid == 0 {
                return None;
            }
            let (desktop, current_desktop) = if cloak == 0 || cloak == DWM_CLOAKED_SHELL {
                desktop_of(manager, hwnd)
            } else {
                (None, None)
            };
            if cloak != 0
                && !(cloak == DWM_CLOAKED_SHELL
                    && current_desktop == Some(false)
                    && desktop.is_some())
            {
                return None;
            }
            let m =MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            Some(Window {
                handle: hwnd as usize as u64,
                pid: pid as u64,
                title,
                hung: IsHungAppWindow(hwnd) != 0,
                focused: hwnd == foreground,
                minimized: IsIconic(hwnd) != 0,
                monitor: monitors.iter().position(|x| *x == m).map(|i| i as u32 + 1),
                desktop,
                current_desktop,
            })
        })
        .collect()
}

/// True when `handle` still names a window owned by `pid`, which guards against a reused handle.
fn owned_by(handle: u64, pid: u64) -> bool {
    let mut owner = 0u32;
    unsafe {
        GetWindowThreadProcessId(handle as usize as HWND, &mut owner) != 0 && owner as u64 == pid
    }
}

/// Asks one window to close, as clicking its X would. The app may still ask to save, or refuse.
/// Returns false if the handle no longer belongs to `pid`.
pub fn request_close(handle: u64, pid: u64) -> bool {
    owned_by(handle, pid) && unsafe { PostMessageW(handle as usize as HWND, WM_CLOSE, 0, 0) != 0 }
}

/// Brings one window to the front, restoring it if minimised. Windows decides whether the switch is allowed;
/// it is when the request follows a click in this app. Returns false if the handle no longer belongs to `pid`
/// or Windows refused. A window on another virtual desktop makes Windows switch to that desktop.
pub fn focus(handle: u64, pid: u64) -> bool {
    if !owned_by(handle, pid) {
        return false;
    }
    let hwnd = handle as usize as HWND;
    unsafe {
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        }
        SetForegroundWindow(hwnd) != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enumeration_returns_owned_titled_windows() {
        // A desktop session always has at least one visible window (the shell's "Program Manager").
        let windows = visible_windows();
        assert!(windows.iter().all(|w| !w.title.is_empty() && w.pid != 0));
        // Every window found is on some monitor, and at most one has the focus.
        assert!(windows.iter().all(|w| w.monitor.is_some()));
        assert!(windows.iter().filter(|w| w.focused).count() <= 1);
        // A window on another desktop is only included with Windows' confirmation of that desktop.
        assert!(windows
            .iter()
            .all(|w| w.current_desktop != Some(false) || w.desktop.is_some()));
    }

    #[test]
    fn requests_for_the_wrong_owner_are_refused() {
        if let Some(w) = visible_windows().first() {
            assert!(!request_close(w.handle, w.pid + 1));
            assert!(!focus(w.handle, w.pid + 1));
        }
        assert!(!request_close(0, 1));
        assert!(!focus(0, 1));
    }
}
