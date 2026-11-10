//! The only state-changing operation in the app. Guards run on every call and cannot be overridden.

use crate::details::{open, Handle};
use crate::process::RawProcess;
use std::ffi::c_void;
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::Threading::{
    TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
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
const PROTECTED_NAMES: [&str; 10] = [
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

fn is_critical(handle: &Handle) -> bool {
    let mut flag = 0u32;
    let status = unsafe {
        NtQueryInformationProcess(
            handle.0,
            PROCESS_BREAK_ON_TERMINATION,
            &mut flag as *mut u32 as *mut c_void,
            4,
            std::ptr::null_mut(),
        )
    };
    status >= 0 && flag != 0
}

/// Ends a process only if it is still the exact process the user confirmed.
pub fn end_process(pid: u64, create_time: i64, snapshot: &[RawProcess]) -> Result<String, String> {
    let target = snapshot
        .iter()
        .find(|r| r.pid == pid && r.create_time == create_time)
        .ok_or("That process has already exited, so nothing was ended.")?;
    if let Some(reason) = protected_reason(pid, &target.name) {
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
