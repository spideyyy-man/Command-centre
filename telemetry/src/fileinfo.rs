//! Executable metadata used to name applications: version-info strings and package identity.
//! Version info is file metadata written by the publisher; it is not a verified signature.

use crate::details::open;
use serde::Serialize;
use std::ffi::c_void;
use windows_sys::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows_sys::Win32::Storage::Packaging::Appx::GetPackageFamilyName;
use windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION;

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct FileInfo {
    pub product: Option<String>,
    pub description: Option<String>,
    pub company: Option<String>,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn query_string(block: &[u8], key: &str) -> Option<String> {
    let mut ptr: *mut c_void = std::ptr::null_mut();
    let mut len = 0u32;
    let ok = unsafe {
        VerQueryValueW(
            block.as_ptr() as *const c_void,
            wide(key).as_ptr(),
            &mut ptr,
            &mut len,
        )
    };
    if ok == 0 || ptr.is_null() || len == 0 {
        return None;
    }
    // The pointer is inside `block`; check before reading.
    let base = block.as_ptr() as usize;
    let start = ptr as usize;
    let units = len as usize;
    if start < base || start + units * 2 > base + block.len() {
        return None;
    }
    let text = unsafe { std::slice::from_raw_parts(ptr as *const u16, units) };
    let s = String::from_utf16_lossy(text)
        .trim_end_matches('\0')
        .trim()
        .to_string();
    (!s.is_empty()).then_some(s)
}

/// Reads ProductName, FileDescription and CompanyName. Missing strings stay None.
pub fn version_info(path: &str) -> FileInfo {
    let name = wide(path);
    let mut handle = 0u32;
    let size = unsafe { GetFileVersionInfoSizeW(name.as_ptr(), &mut handle) };
    if size == 0 || size > 4 * 1024 * 1024 {
        return FileInfo::default();
    }
    let mut block = vec![0u8; size as usize];
    if unsafe { GetFileVersionInfoW(name.as_ptr(), 0, size, block.as_mut_ptr() as *mut c_void) }
        == 0
    {
        return FileInfo::default();
    }
    let mut languages: Vec<String> = Vec::new();
    let mut ptr: *mut c_void = std::ptr::null_mut();
    let mut len = 0u32;
    let ok = unsafe {
        VerQueryValueW(
            block.as_ptr() as *const c_void,
            wide("\\VarFileInfo\\Translation").as_ptr(),
            &mut ptr,
            &mut len,
        )
    };
    if ok != 0 && !ptr.is_null() && len >= 4 {
        let pairs = (len as usize / 4).min(8);
        let words = unsafe { std::slice::from_raw_parts(ptr as *const u16, pairs * 2) };
        for pair in words.as_chunks::<2>().0 {
            languages.push(format!("{:04x}{:04x}", pair[0], pair[1]));
        }
    }
    languages.extend(["040904b0".to_string(), "040904e4".to_string()]);
    let get = |key: &str| {
        languages
            .iter()
            .find_map(|lang| query_string(&block, &format!("\\StringFileInfo\\{lang}\\{key}")))
    };
    FileInfo {
        product: get("ProductName"),
        description: get("FileDescription"),
        company: get("CompanyName"),
    }
}

/// The package family name for packaged (Microsoft Store or MSIX) apps; None for ordinary programs.
pub fn package_family(pid: u32) -> Option<String> {
    let handle = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
    let mut len = 0u32;
    unsafe { GetPackageFamilyName(handle.0, &mut len, std::ptr::null_mut()) };
    if len == 0 || len > 1024 {
        return None;
    }
    let mut buffer = vec![0u16; len as usize];
    let status = unsafe { GetPackageFamilyName(handle.0, &mut len, buffer.as_mut_ptr()) };
    if status != 0 {
        return None;
    }
    let s = String::from_utf16_lossy(&buffer[..(len as usize).saturating_sub(1)]);
    (!s.is_empty()).then_some(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_version_strings_from_a_windows_binary() {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        let info = version_info(&format!(r"{root}\System32\notepad.exe"));
        assert!(info.company.unwrap_or_default().contains("Microsoft"));
        assert!(info.product.is_some() || info.description.is_some());
    }

    #[test]
    fn missing_files_give_no_strings() {
        assert_eq!(version_info(r"Z:\nope\missing.exe"), FileInfo::default());
    }

    #[test]
    fn an_ordinary_process_has_no_package() {
        assert_eq!(package_family(std::process::id()), None);
    }
}
