//! The only state-changing operation in the app. Guards run on every call and cannot be overridden.

use crate::details::{open, Handle};
use crate::process::RawProcess;
use std::ffi::c_void;
use windows_sys::Win32::Foundation::{FILETIME, HANDLE};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetProcessTimes, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_TERMINATE,
};

#[link(name = "ntdll")]
extern "system" {
    fn NtQueryInformationProcess(
        process: HANDLE,
        class: u32,
        buffer: *mut c_void,
        length: u32,
        returned: *mut u32,
    ) -> i32;
}

const PROCESS_BREAK_ON_TERMINATION: u32 = 29;
const PROCESS_SESSION_INFORMATION: u32 = 24;
const PROTECTED_NAMES: [&str; 15] = [
    "system idle process",
    "system",
    "registry",
    "memory compression",
    "smss.exe",
    "csrss.exe",
    "wininit.exe",
    "winlogon.exe",
    "services.exe",
    "lsass.exe",
    "secure system",
    "lsaiso.exe",
    "svchost.exe",
    "dwm.exe",
    "fontdrvhost.exe",
];

/// Why this process must never be ended, or None if ending it is allowed.
pub fn protected_reason(pid: u64, name: &str) -> Option<&'static str> {
    if pid == 0 || pid == 4 {
        return Some("It is part of the Windows kernel.");
    }
    if pid == std::process::id() as u64 {
        return Some("It is Command Center itself.");
    }
    PROTECTED_NAMES
        .contains(&name.to_ascii_lowercase().as_str())
        .then_some("Windows needs this process to keep running.")
}

/// Like `protected_reason`, and also refuses Command Center's own WebView2 processes (its window), found
/// through parent links whose start times are in order, so a reused parent PID is not followed. Other
/// children, such as dev servers restarted from here, stay stoppable.
pub fn refusal(p: &RawProcess, snapshot: &[RawProcess]) -> Option<&'static str> {
    if let Some(reason) = protected_reason(p.pid, &p.name) {
        return Some(reason);
    }
    if !p.name.eq_ignore_ascii_case("msedgewebview2.exe") {
        return None;
    }
    let me = std::process::id() as u64;
    let mut cur = p;
    for _ in 0..64 {
        let parent = snapshot
            .iter()
            .find(|r| r.pid == cur.ppid && r.pid != cur.pid && r.create_time <= cur.create_time)?;
        if parent.pid == me {
            return Some("It belongs to Command Center itself.");
        }
        cur = parent;
    }
    None
}

fn query_u32(handle: HANDLE, class: u32) -> Option<u32> {
    let mut value = 0u32;
    let status = unsafe {
        NtQueryInformationProcess(
            handle,
            class,
            &mut value as *mut u32 as *mut c_void,
            4,
            std::ptr::null_mut(),
        )
    };
    (status >= 0).then_some(value)
}

fn is_critical(handle: &Handle) -> bool {
    query_u32(handle.0, PROCESS_BREAK_ON_TERMINATION).is_some_and(|flag| flag != 0)
}

/// The start time of the process behind an open handle, in the same units as `RawProcess::create_time`.
fn created_at(handle: &Handle) -> Option<i64> {
    let zero = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
    let ok =
        unsafe { GetProcessTimes(handle.0, &mut created, &mut exited, &mut kernel, &mut user) };
    (ok != 0).then_some(((created.dwHighDateTime as u64) << 32 | created.dwLowDateTime as u64) as i64)
}

/// Ends a process only if it is still the exact process the user confirmed.
pub fn end_process(pid: u64, create_time: i64, snapshot: &[RawProcess]) -> Result<String, String> {
    let target = snapshot
        .iter()
        .find(|r| r.pid == pid && r.create_time == create_time)
        .ok_or("That process has already exited, so nothing was ended.")?;
    if let Some(reason) = refusal(target, snapshot) {
        return Err(format!("{} can't be ended. {reason}", target.name));
    }
    let handle = open(
        pid as u32,
        PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
    )
    .ok_or_else(|| {
        format!(
            "Windows denied access to {}. It may need administrator rights.",
            target.name
        )
    })?;
    // Identity is checked against the opened handle, so a PID reused since the snapshot can't be ended.
    if created_at(&handle) != Some(create_time) {
        return Err(format!(
            "{} has already exited and PID {pid} now belongs to another program, so nothing was ended.",
            target.name
        ));
    }
    let own_session = query_u32(unsafe { GetCurrentProcess() }, PROCESS_SESSION_INFORMATION);
    let session = query_u32(handle.0, PROCESS_SESSION_INFORMATION);
    if session.is_none() || session != own_session {
        return Err(format!(
            "{} can't be ended. It runs in another Windows session (a service or another user).",
            target.name
        ));
    }
    if is_critical(&handle) {
        return Err(format!(
            "{} can't be ended. Windows marks it as critical.",
            target.name
        ));
    }
    if unsafe { TerminateProcess(handle.0, 1) } == 0 {
        return Err(format!(
            "Windows refused to end {}: {}",
            target.name,
            std::io::Error::last_os_error()
        ));
    }
    Ok(format!("Ended {} (PID {pid}).", target.name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::Reader;
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};

    fn throwaway() -> Child {
        Command::new("ping")
            .args(["-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .expect("ping starts")
    }

    fn exited(child: &mut Child) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if child.try_wait().unwrap().is_some() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    #[test]
    fn protected_processes_are_refused_by_name_and_pid() {
        for name in ["csrss.exe", "LSASS.EXE", "winlogon.exe", "services.exe"] {
            assert!(protected_reason(1234, name).is_some(), "{name}");
        }
        assert!(protected_reason(0, "anything").is_some());
        assert!(protected_reason(4, "anything").is_some());
        assert!(protected_reason(std::process::id() as u64, "x.exe").is_some());
        assert!(protected_reason(1234, "notepad.exe").is_none());
        for name in ["svchost.exe", "DWM.EXE", "lsaiso.exe", "Secure System"] {
            assert!(protected_reason(1234, name).is_some(), "{name}");
        }
    }

    fn row(pid: u64, ppid: u64, create_time: i64, name: &str) -> RawProcess {
        RawProcess {
            pid,
            ppid,
            create_time,
            cpu_100ns: 0,
            private_ws: 0,
            working_set: 0,
            commit: 0,
            read_bytes: 0,
            write_bytes: 0,
            threads: 1,
            suspended: false,
            name: name.into(),
        }
    }

    #[test]
    fn own_webview_processes_are_refused_but_other_children_are_not() {
        let me = std::process::id() as u64;
        let snap = vec![
            row(me, 1, 100, "command-center.exe"),
            row(9001, me, 200, "msedgewebview2.exe"),
            row(9002, 9001, 300, "msedgewebview2.exe"),
            // Parent PID reused: "me" started after this process, so it isn't really our child.
            row(9003, me, 50, "msedgewebview2.exe"),
            row(9004, me, 400, "cmd.exe"),
            row(9005, 7777, 400, "msedgewebview2.exe"),
        ];
        let reason = |pid| refusal(snap.iter().find(|r| r.pid == pid).unwrap(), &snap);
        assert!(reason(9001).is_some());
        assert!(reason(9002).is_some(), "grandchild renderer");
        assert!(reason(9003).is_none(), "reused parent PID is not followed");
        assert!(
            reason(9004).is_none(),
            "a restarted dev server stays stoppable"
        );
        assert!(reason(9005).is_none(), "another app's WebView2");
    }

    #[test]
    fn identity_is_checked_on_the_opened_handle() {
        // The snapshot claims the PID belongs to a process started at another time, as after PID reuse.
        let mut child = throwaway();
        let rows = Reader::default().snapshot().unwrap();
        let mut stale = rows.clone();
        let me = stale
            .iter_mut()
            .find(|r| r.pid == child.id() as u64)
            .unwrap();
        me.create_time += 1;
        let (pid, start) = (me.pid, me.create_time);
        let err = end_process(pid, start, &stale).unwrap_err();
        assert!(err.contains("already exited"), "{err}");
        assert!(child.try_wait().unwrap().is_none(), "must still be running");
        child.kill().unwrap();
        let _ = child.wait();
    }

    #[test]
    fn ends_the_exact_process_it_was_given() {
        let mut child = throwaway();
        let rows = Reader::default().snapshot().unwrap();
        let me = rows.iter().find(|r| r.pid == child.id() as u64).unwrap();
        end_process(me.pid, me.create_time, &rows).unwrap();
        assert!(exited(&mut child));
    }

    #[test]
    fn a_changed_identity_aborts_and_leaves_the_process_running() {
        let mut child = throwaway();
        let rows = Reader::default().snapshot().unwrap();
        let me = rows.iter().find(|r| r.pid == child.id() as u64).unwrap();
        let err = end_process(me.pid, me.create_time + 1, &rows).unwrap_err();
        assert!(err.contains("already exited"));
        assert!(child.try_wait().unwrap().is_none(), "must still be running");
        child.kill().unwrap();
    }

    #[test]
    fn real_critical_process_is_refused() {
        let rows = Reader::default().snapshot().unwrap();
        let csrss = rows
            .iter()
            .find(|r| r.name.eq_ignore_ascii_case("csrss.exe"))
            .unwrap();
        let err = end_process(csrss.pid, csrss.create_time, &rows).unwrap_err();
        assert!(err.contains("can't be ended"));
    }
}
