//! One long-lived PDH query. Rate counters need two collections before they return data.

use std::{mem::size_of, ptr::null_mut};
use windows_sys::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW,
    PdhOpenQueryW, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_HCOUNTER, PDH_HQUERY,
};

const PDH_FMT_DOUBLE: u32 = 0x200;
const PDH_FMT_NOCAP100: u32 = 0x8000;
const PDH_MORE_DATA: u32 = 0x800007D2;
const CSTATUS_VALID: u32 = 0;
const CSTATUS_NEW: u32 = 1;

/// Plain wording for the PDH status codes that routinely occur, so the UI shows a reason, not a hex code.
fn status_text(rc: u32) -> &'static str {
    match rc {
        0x800007D5 | 0xC0000BC6 => "no data yet (needs a second sample)",
        0x800007D6..=0x800007D8 => "counter reset or wrapped, sample discarded",
        0xC0000BBA => "counter data invalid",
        _ => "read failed",
    }
}

pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

pub struct Query {
    handle: PDH_HQUERY,
    buffer: Vec<u64>,
}

// SAFETY: the handle is owned by this struct and only used through `&mut self`.
unsafe impl Send for Query {}

#[derive(Clone, Copy)]
pub struct Counter(PDH_HCOUNTER);

// SAFETY: a counter handle is an opaque token, only dereferenced by PDH.
unsafe impl Send for Counter {}

impl Query {
    pub fn open() -> Result<Self, String> {
        let mut handle: PDH_HQUERY = null_mut();
        let rc = unsafe { PdhOpenQueryW(std::ptr::null(), 0, &mut handle) };
        if rc != 0 {
            return Err(format!("PdhOpenQuery failed: 0x{rc:08X}"));
        }
        Ok(Self {
            handle,
            buffer: vec![0; 4096],
        })
    }

    pub fn add(&mut self, path: &str) -> Result<Counter, String> {
        let mut counter: PDH_HCOUNTER = null_mut();
        let rc =
            unsafe { PdhAddEnglishCounterW(self.handle, wide(path).as_ptr(), 0, &mut counter) };
        if rc != 0 {
            return Err(format!("counter {path} unavailable: 0x{rc:08X}"));
        }
        Ok(Counter(counter))
    }

    pub fn collect(&mut self) -> Result<(), String> {
        let rc = unsafe { PdhCollectQueryData(self.handle) };
        if rc != 0 {
            return Err(format!("PdhCollectQueryData failed: 0x{rc:08X}"));
        }
        Ok(())
    }

    /// Returns (instance name, value). Instances without valid data are skipped.
    pub fn read(&mut self, counter: Counter) -> Result<Vec<(String, f64)>, String> {
        let format = PDH_FMT_DOUBLE | PDH_FMT_NOCAP100;
        loop {
            let mut size = (self.buffer.len() * size_of::<u64>()) as u32;
            let mut count = 0u32;
            let items = self.buffer.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
            let rc = unsafe {
                PdhGetFormattedCounterArrayW(counter.0, format, &mut size, &mut count, items)
            };
            if rc == PDH_MORE_DATA {
                self.buffer
                    .resize((size as usize).div_ceil(size_of::<u64>()) + 16, 0);
                continue;
            }
            if rc != 0 {
                return Err(format!("{} (PDH 0x{rc:08X})", status_text(rc)));
            }
            let mut out = Vec::with_capacity(count as usize);
            for i in 0..count as usize {
                // SAFETY: PDH wrote `count` items and names into our buffer.
                unsafe {
                    let item = &*items.add(i);
                    if matches!(item.FmtValue.CStatus, CSTATUS_VALID | CSTATUS_NEW) {
                        out.push((
                            wide_to_string(item.szName),
                            item.FmtValue.Anonymous.doubleValue,
                        ));
                    }
                }
            }
            return Ok(out);
        }
    }
}

unsafe fn wide_to_string(p: *const u16) -> String {
    let mut len = 0;
    while *p.add(len) != 0 {
        len += 1;
    }
    String::from_utf16_lossy(std::slice::from_raw_parts(p, len))
}

impl Drop for Query {
    fn drop(&mut self) {
        unsafe { PdhCloseQuery(self.handle) };
    }
}

#[cfg(test)]
mod tests {
    use super::status_text;

    #[test]
    fn first_sample_and_reset_codes_get_plain_reasons() {
        assert!(status_text(0xC0000BC6).contains("second sample"));
        assert!(status_text(0x800007D8).contains("reset"));
        assert_eq!(status_text(1), "read failed");
    }
}
