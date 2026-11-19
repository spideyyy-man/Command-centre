//! Memory, volumes, and the self-check for partly documented process data.

use crate::pdh::wide;
use crate::process::RawProcess;
use serde::Serialize;
use std::mem::{size_of, zeroed};
use std::ptr::null_mut;
use windows_sys::Win32::Storage::FileSystem::{
    GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW,
};
use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows_sys::Win32::System::SystemInformation::{
    GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, GetProcessIoCounters, GetProcessTimes, IO_COUNTERS,
};

const DRIVE_REMOVABLE: u32 = 2;
const DRIVE_FIXED: u32 = 3;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Memory {
    pub total: u64,
    pub available: u64,
    pub used: u64,
}

pub fn memory() -> Result<Memory, String> {
    unsafe {
        let mut m: MEMORYSTATUSEX = zeroed();
        m.dwLength = size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut m) == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(Memory {
            total: m.ullTotalPhys,
            available: m.ullAvailPhys,
            used: m.ullTotalPhys - m.ullAvailPhys,
        })
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Volume {
    pub root: String,
    pub filesystem: String,
    pub total: u64,
    pub free: u64,
}

pub fn volumes() -> Vec<Volume> {
    let mask = unsafe { GetLogicalDrives() };
    let mut out = Vec::new();
    for letter in 0..26u8 {
        if mask & (1 << letter) == 0 {
            continue;
        }
        let root = format!("{}:\\", (b'A' + letter) as char);
        let w = wide(&root);
        let kind = unsafe { GetDriveTypeW(w.as_ptr()) };
        if kind != DRIVE_FIXED && kind != DRIVE_REMOVABLE {
            continue;
        }
        let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
        if unsafe { GetDiskFreeSpaceExW(w.as_ptr(), &mut avail, &mut total, &mut free) } == 0 {
            continue; // e.g. a card reader with no media
        }
        let mut fs = [0u16; 32];
        let ok = unsafe {
            GetVolumeInformationW(
                w.as_ptr(),
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                null_mut(),
                fs.as_mut_ptr(),
                fs.len() as u32,
            )
        };
        let len = fs.iter().position(|c| *c == 0).unwrap_or(0);
        let filesystem = if ok != 0 {
            String::from_utf16_lossy(&fs[..len])
        } else {
            "unknown".into()
        };
        out.push(Volume {
            root,
            filesystem,
            total,
            free,
        });
    }
    out
}

/// Compares this process's parsed row with documented APIs. A mismatch means the record layout changed.
pub fn self_check(rows: &[RawProcess]) -> Result<(), String> {
    let pid = unsafe { GetCurrentProcessId() } as u64;
    let me = rows
        .iter()
        .find(|r| r.pid == pid)
        .ok_or("own process missing from snapshot")?;
    if !me.name.to_ascii_lowercase().ends_with(".exe") {
        return Err(format!("own image name looks wrong: {:?}", me.name));
    }
    unsafe {
        let mut m: PROCESS_MEMORY_COUNTERS = zeroed();
        m.cb = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        if K32GetProcessMemoryInfo(GetCurrentProcess(), &mut m, m.cb) == 0 {
            return Err("GetProcessMemoryInfo failed".into());
        }
        let api = m.WorkingSetSize as f64;
        if (me.working_set as f64 - api).abs() > (api * 0.5).max(16e6) {
            return Err(format!(
                "working set mismatch: snapshot {} vs API {api}",
                me.working_set
            ));
        }
        let mut io: IO_COUNTERS = zeroed();
        if GetProcessIoCounters(GetCurrentProcess(), &mut io) == 0 {
            return Err("GetProcessIoCounters failed".into());
        }
        if me.read_bytes.abs_diff(io.ReadTransferCount) > 16_000_000 {
            return Err(format!(
                "I/O mismatch: snapshot {} vs API {}",
                me.read_bytes, io.ReadTransferCount
            ));
        }
    }
    Ok(())
}

/// CPU seconds this process has used, for measuring the monitor's own cost.
pub fn own_cpu_seconds() -> f64 {
    unsafe {
        let (mut a, mut b, mut k, mut u) = (zeroed(), zeroed(), zeroed(), zeroed());
        if GetProcessTimes(GetCurrentProcess(), &mut a, &mut b, &mut k, &mut u) == 0 {
            return f64::NAN;
        }
        let as100ns = |t: windows_sys::Win32::Foundation::FILETIME| {
            ((t.dwHighDateTime as u64) << 32 | t.dwLowDateTime as u64) as f64
        };
        (as100ns(k) + as100ns(u)) / 1e7
    }
}

/// Current working set of this process in bytes.
pub fn own_working_set() -> u64 {
    unsafe {
        let mut m: PROCESS_MEMORY_COUNTERS = zeroed();
        m.cb = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        if K32GetProcessMemoryInfo(GetCurrentProcess(), &mut m, m.cb) == 0 {
            return 0;
        }
        m.WorkingSetSize as u64
    }
}
/// Seconds since Windows started, from its own tick counter. Includes time asleep; with Fast Startup on,
/// a shutdown and power-on continues the count instead of resetting it.
pub fn uptime_seconds() -> u64 {
    uptime_ms() / 1000
}

pub fn uptime_ms() -> u64 {
    unsafe { GetTickCount64() }
}
