//! Whole-system process snapshot without opening any process handle.

use crate::metric::Metric;
use serde::Serialize;
use std::collections::HashMap;
use std::ffi::c_void;

#[link(name = "ntdll")]
extern "system" {
    fn NtQuerySystemInformation(
        class: u32,
        buffer: *mut c_void,
        length: u32,
        returned: *mut u32,
    ) -> i32;
}

const SYSTEM_PROCESS_INFORMATION: u32 = 5;
const STATUS_INFO_LENGTH_MISMATCH: i32 = 0xC0000004u32 as i32;
const HEADER_LEN: usize = 256;

#[derive(Clone, Debug, PartialEq)]
pub struct RawProcess {
    pub pid: u64,
    pub ppid: u64,
    pub create_time: i64,
    pub cpu_100ns: u64,
    pub private_ws: u64,
    pub working_set: u64,
    pub commit: u64,
    pub read_bytes: u64,
    pub write_bytes: u64,
    pub threads: u32,
    pub suspended: bool,
    pub name: String,
}

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}
fn u64_at(b: &[u8], o: usize) -> u64 {
    u64::from_le_bytes(b[o..o + 8].try_into().unwrap())
}

/// Parses SYSTEM_PROCESS_INFORMATION records. Bounds-checked: this layout is only partly documented.
pub fn parse(buf: &[u8]) -> Result<Vec<RawProcess>, String> {
    let mut out = Vec::with_capacity(512);
    let mut off = 0usize;
    loop {
        let end = off.checked_add(HEADER_LEN).filter(|e| *e <= buf.len());
        let Some(end) = end else {
            return Err(format!("truncated process record at offset {off}"));
        };
        let e = &buf[off..end];
        let pid = u64_at(e, 80);
        out.push(RawProcess {
            pid,
            ppid: u64_at(e, 88),
            create_time: u64_at(e, 32) as i64,
            cpu_100ns: u64_at(e, 40).saturating_add(u64_at(e, 48)),
            private_ws: u64_at(e, 8),
            working_set: u64_at(e, 144),
            commit: u64_at(e, 200),
            read_bytes: u64_at(e, 232),
            write_bytes: u64_at(e, 240),
            threads: u32_at(e, 4),
            suspended: all_suspended(buf, off, u32_at(e, 4) as usize, u32_at(e, 0) as usize),
            name: image_name(
                buf,
                u16::from_le_bytes([e[56], e[57]]) as usize,
                u64_at(e, 64),
                pid,
            ),
        });
        let next = u32_at(e, 0) as usize;
        if next == 0 {
            return Ok(out);
        }
        if next < HEADER_LEN {
            return Err(format!("invalid record length {next} at offset {off}"));
        }
        off += next;
    }
}

/// Thread records follow the header. A process counts as suspended only when every thread is.
fn all_suspended(buf: &[u8], off: usize, threads: usize, next: usize) -> bool {
    const THREAD_LEN: usize = 80;
    const STATE: usize = 68;
    const WAIT_REASON: usize = 72;
    const WAITING_SUSPENDED: u32 = 5;
    let first = off + HEADER_LEN;
    let end = first + threads * THREAD_LEN;
    let limit = if next == 0 { buf.len() } else { off + next };
    if threads == 0 || end > limit || end > buf.len() {
        return false;
    }
    buf[first..end].as_chunks::<THREAD_LEN>().0.iter().all(|t| {
        u32_at(t, STATE) == WAITING_SUSPENDED && u32_at(t, WAIT_REASON) == WAITING_SUSPENDED
    })
}

fn image_name(buf: &[u8], len: usize, ptr: u64, pid: u64) -> String {
    let base = buf.as_ptr() as u64;
    let in_buffer = len > 0 && ptr >= base && ptr + len as u64 <= base + buf.len() as u64;
    if !in_buffer {
        return if pid == 0 {
            "System Idle Process".into()
        } else {
            String::new()
        };
    }
    let start = (ptr - base) as usize;
    let units: Vec<u16> = buf[start..start + len]
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_le_bytes(*c))
        .collect();
    String::from_utf16_lossy(&units)
}

#[derive(Default)]
pub struct Reader {
    buffer: Vec<u64>,
}

impl Reader {
    pub fn snapshot(&mut self) -> Result<Vec<RawProcess>, String> {
        if self.buffer.is_empty() {
            self.buffer.resize(128 * 1024, 0);
        }
        loop {
            let bytes = (self.buffer.len() * 8) as u32;
            let mut needed = 0u32;
            let status = unsafe {
                NtQuerySystemInformation(
                    SYSTEM_PROCESS_INFORMATION,
                    self.buffer.as_mut_ptr() as *mut c_void,
                    bytes,
                    &mut needed,
                )
            };
            if status == STATUS_INFO_LENGTH_MISMATCH {
                self.buffer
                    .resize(self.buffer.len().max(needed as usize / 8) + 16 * 1024, 0);
                continue;
            }
            if status < 0 {
                return Err(format!("NtQuerySystemInformation failed: 0x{status:08X}"));
            }
            // SAFETY: u64 storage reinterpreted as bytes; the length is the allocation size.
            let view = unsafe {
                std::slice::from_raw_parts(self.buffer.as_ptr() as *const u8, self.buffer.len() * 8)
            };
            return parse(view);
        }
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct ProcessSample {
    pub pid: u64,
    /// None when the recorded parent is gone or its PID was reused by a newer process.
    pub parent_pid: Option<u64>,
    pub name: String,
    pub create_time: i64,
    pub threads: u32,
    pub suspended: bool,
    pub cpu_pct: Metric<f64>,
    pub private_ws: u64,
    pub working_set: u64,
    pub commit: u64,
    pub io_read_bps: Metric<f64>,
    pub io_write_bps: Metric<f64>,
    pub gpu_pct: Metric<f64>,
}

/// Turns cumulative counters into rates. Processes are keyed by (pid, start time) because PIDs get reused.
#[derive(Default)]
pub struct Tracker {
    previous: HashMap<(u64, i64), (u64, u64, u64)>,
}

impl Tracker {
    /// `elapsed` is the real time since the last snapshot, or None when it can't be trusted (first run, resume).
    pub fn update(
        &mut self,
        rows: &[RawProcess],
        elapsed: Option<f64>,
        cpus: usize,
    ) -> Vec<ProcessSample> {
        let started: HashMap<u64, i64> = rows.iter().map(|r| (r.pid, r.create_time)).collect();
        let mut next = HashMap::with_capacity(rows.len());
        let mut out = Vec::with_capacity(rows.len());
        for r in rows {
            let key = (r.pid, r.create_time);
            // Strictly older: that makes ancestry acyclic by construction, even for equal timestamps.
            let parent_pid = (r.pid != r.ppid)
                .then_some(r.ppid)
                .filter(|p| started.get(p).is_some_and(|parent| *parent < r.create_time));
            let (cpu_pct, io_read_bps, io_write_bps) = match (self.previous.get(&key), elapsed) {
                (Some(&(cpu, read, write)), Some(secs)) if secs > 0.0 => (
                    Metric::derived(
                        r.cpu_100ns.saturating_sub(cpu) as f64 / (secs * 1e7 * cpus as f64) * 100.0,
                    ),
                    Metric::derived(r.read_bytes.saturating_sub(read) as f64 / secs),
                    Metric::derived(r.write_bytes.saturating_sub(write) as f64 / secs),
                ),
                _ => (
                    Metric::unavailable("needs two samples"),
                    Metric::unavailable("needs two samples"),
                    Metric::unavailable("needs two samples"),
                ),
            };
            next.insert(key, (r.cpu_100ns, r.read_bytes, r.write_bytes));
            out.push(ProcessSample {
                pid: r.pid,
                parent_pid,
                name: r.name.clone(),
                create_time: r.create_time,
                threads: r.threads,
                suspended: r.suspended,
                cpu_pct,
                private_ws: r.private_ws,
                working_set: r.working_set,
                commit: r.commit,
                io_read_bps,
                io_write_bps,
                gpu_pct: Metric::unavailable("not joined yet"),
            });
        }
        self.previous = next;
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(pid: u64, ppid: u64, create: i64, cpu: u64) -> RawProcess {
        RawProcess {
            pid,
            ppid,
            create_time: create,
            cpu_100ns: cpu,
            private_ws: 0,
            working_set: 0,
            commit: 0,
            read_bytes: 0,
            write_bytes: 0,
            threads: 1,
            suspended: false,
            name: "x".into(),
        }
    }

    #[test]
    fn parses_records_and_name_inside_buffer() {
        let mut storage = vec![0u64; 128];
        let name: Vec<u16> = "node.exe".encode_utf16().collect();
        let bytes =
            unsafe { std::slice::from_raw_parts_mut(storage.as_mut_ptr() as *mut u8, 1024) };
        let base = bytes.as_ptr() as u64;
        // Record 1 points at record 2; record 2 ends the list.
        bytes[0..4].copy_from_slice(&(300u32).to_le_bytes());
        bytes[4..8].copy_from_slice(&7u32.to_le_bytes());
        bytes[80..88].copy_from_slice(&42u64.to_le_bytes());
        bytes[88..96].copy_from_slice(&9u64.to_le_bytes());
        bytes[56..58].copy_from_slice(&((name.len() * 2) as u16).to_le_bytes());
        bytes[64..72].copy_from_slice(&(base + 700).to_le_bytes());
        bytes[144..152].copy_from_slice(&1000u64.to_le_bytes());
        for (i, u) in name.iter().enumerate() {
            bytes[700 + i * 2..702 + i * 2].copy_from_slice(&u.to_le_bytes());
        }
        bytes[300 + 80..300 + 88].copy_from_slice(&43u64.to_le_bytes());
        let rows = parse(bytes).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            (
                rows[0].pid,
                rows[0].ppid,
                rows[0].threads,
                rows[0].working_set
            ),
            (42, 9, 7, 1000)
        );
        assert_eq!(rows[0].name, "node.exe");
        assert_eq!(rows[1].pid, 43);
    }

    #[test]
    fn suspended_only_when_every_thread_is() {
        let mut b = vec![0u8; HEADER_LEN + 160];
        for t in 0..2 {
            let at = HEADER_LEN + t * 80;
            b[at + 68] = 5;
            b[at + 72] = 5;
        }
        assert!(all_suspended(&b, 0, 2, 0));
        b[HEADER_LEN + 80 + 72] = 6;
        assert!(!all_suspended(&b, 0, 2, 0));
        assert!(
            !all_suspended(&b, 0, 0, 0),
            "no thread data is not suspended"
        );
        assert!(!all_suspended(&b, 0, 9, 0), "must not read past the buffer");
    }

    #[test]
    fn rejects_truncated_and_malformed_buffers() {
        assert!(parse(&[0u8; 100]).is_err());
        let mut b = vec![0u8; 512];
        b[0] = 8; // next offset shorter than a record
        assert!(parse(&b).unwrap_err().contains("invalid record length"));
    }

    #[test]
    fn cpu_percent_uses_real_elapsed_time_and_core_count() {
        let mut t = Tracker::default();
        t.update(&[raw(10, 0, 5, 0)], None, 8);
        // 2 s of CPU time over 2 s on 8 logical CPUs is one full core: 12.5%.
        let s = t.update(&[raw(10, 0, 5, 20_000_000)], Some(2.0), 8);
        assert_eq!(s[0].cpu_pct.value, Some(12.5));
    }

    #[test]
    fn reused_pid_starts_fresh_instead_of_inheriting_counters() {
        let mut t = Tracker::default();
        t.update(&[raw(10, 0, 5, 999_000_000)], None, 8);
        let s = t.update(&[raw(10, 0, 6, 1_000)], Some(1.0), 8);
        assert_eq!(s[0].cpu_pct.value, None);
    }

    #[test]
    fn untrusted_elapsed_time_discards_rates() {
        let mut t = Tracker::default();
        t.update(&[raw(10, 0, 5, 0)], None, 8);
        let s = t.update(&[raw(10, 0, 5, 100)], None, 8);
        assert_eq!(s[0].cpu_pct.value, None);
    }

    #[test]
    fn equal_start_times_cannot_form_a_parent_cycle() {
        let mut t = Tracker::default();
        let s = t.update(
            &[raw(1, 2, 10, 0), raw(2, 1, 10, 0), raw(3, 3, 10, 0)],
            None,
            8,
        );
        assert!(
            s.iter().all(|x| x.parent_pid.is_none()),
            "no parent of equal age, and no self-parent"
        );
    }

    #[test]
    fn parent_must_be_older_than_child() {
        let mut t = Tracker::default();
        let s = t.update(
            &[raw(1, 0, 10, 0), raw(2, 1, 20, 0), raw(3, 1, 5, 0)],
            None,
            8,
        );
        assert_eq!(s[1].parent_pid, Some(1));
        assert_eq!(
            s[2].parent_pid, None,
            "child older than its recorded parent means the PID was reused"
        );
    }
}
