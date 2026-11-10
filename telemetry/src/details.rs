//! Per-process details that need a handle. Too costly to poll, so callers cache by (pid, start time).

use std::ffi::c_void;
use std::path::{Path, PathBuf};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::Diagnostics::Debug::ReadProcessMemory;
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_INFORMATION,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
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

const PROCESS_BASIC_INFORMATION: u32 = 0;
const PROCESS_COMMAND_LINE_INFORMATION: u32 = 60;
const STATUS_INFO_LENGTH_MISMATCH: i32 = 0xC0000004u32 as i32;
const PEB_PROCESS_PARAMETERS: u64 = 0x20;
const PARAMS_CURRENT_DIRECTORY: u64 = 0x38;
const MAX_PATH_BYTES: usize = 32_768;

pub(crate) struct Handle(pub(crate) HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

pub(crate) fn open(pid: u32, access: u32) -> Option<Handle> {
    let h = unsafe { OpenProcess(access, 0, pid) };
    (!h.is_null()).then_some(Handle(h))
}

pub fn image_path(pid: u32) -> Option<String> {
    let handle = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
    let mut buffer = vec![0u16; MAX_PATH_BYTES / 2];
    let mut len = buffer.len() as u32;
    let ok = unsafe { QueryFullProcessImageNameW(handle.0, 0, buffer.as_mut_ptr(), &mut len) };
    (ok != 0).then(|| String::from_utf16_lossy(&buffer[..len as usize]))
}

/// The raw command line. It can contain secrets: pass it through `redact` before showing it, and never store it.
pub fn command_line(pid: u32) -> Option<String> {
    let handle = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
    let mut buffer = vec![0u64; 1024];
    loop {
        let mut needed = 0u32;
        let status = unsafe {
            NtQueryInformationProcess(
                handle.0,
                PROCESS_COMMAND_LINE_INFORMATION,
                buffer.as_mut_ptr() as *mut c_void,
                (buffer.len() * 8) as u32,
                &mut needed,
            )
        };
        if status == STATUS_INFO_LENGTH_MISMATCH && needed as usize > buffer.len() * 8 {
            buffer.resize(needed as usize / 8 + 8, 0);
            continue;
        }
        if status < 0 {
            return None;
        }
        // The buffer starts with a UNICODE_STRING whose text lives in the same buffer.
        let base = buffer.as_ptr() as u64;
        let len = (buffer[0] & 0xFFFF) as usize;
        let ptr = buffer[1];
        let total = (buffer.len() * 8) as u64;
        if len == 0 || ptr < base || ptr + len as u64 > base + total {
            return None;
        }
        let text = unsafe { std::slice::from_raw_parts(ptr as *const u16, len / 2) };
        return Some(String::from_utf16_lossy(text));
    }
}

fn read_remote(handle: &Handle, address: u64, out: &mut [u8]) -> bool {
    let mut read = 0usize;
    let ok = unsafe {
        ReadProcessMemory(
            handle.0,
            address as *const c_void,
            out.as_mut_ptr() as *mut c_void,
            out.len(),
            &mut read,
        )
    };
    ok != 0 && read == out.len()
}

fn read_u64(handle: &Handle, address: u64) -> Option<u64> {
    let mut bytes = [0u8; 8];
    read_remote(handle, address, &mut bytes).then(|| u64::from_le_bytes(bytes))
}

/// Reads the working directory from the process's own memory. Works for processes of the same user.
pub fn working_dir(pid: u32) -> Option<String> {
    let handle = open(pid, PROCESS_QUERY_INFORMATION | PROCESS_VM_READ)?;
    let mut basic = [0u64; 6];
    let status = unsafe {
        NtQueryInformationProcess(
            handle.0,
            PROCESS_BASIC_INFORMATION,
            basic.as_mut_ptr() as *mut c_void,
            48,
            std::ptr::null_mut(),
        )
    };
    if status < 0 || basic[1] == 0 {
        return None;
    }
    let params = read_u64(&handle, basic[1] + PEB_PROCESS_PARAMETERS)?;
    let mut unicode = [0u8; 16];
    if !read_remote(&handle, params + PARAMS_CURRENT_DIRECTORY, &mut unicode) {
        return None;
    }
    let len = u16::from_le_bytes([unicode[0], unicode[1]]) as usize;
    let address = u64::from_le_bytes(unicode[8..16].try_into().unwrap());
    if len == 0 || len > MAX_PATH_BYTES {
        return None;
    }
    let mut text = vec![0u8; len];
    if !read_remote(&handle, address, &mut text) {
        return None;
    }
    let units: Vec<u16> = text
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_le_bytes(*c))
        .collect();
    let dir = String::from_utf16_lossy(&units);
    Some(dir.trim_end_matches('\\').to_string())
}

const SENSITIVE: [&str; 9] = [
    "password",
    "passwd",
    "pwd",
    "secret",
    "token",
    "apikey",
    "api-key",
    "api_key",
    "credential",
];
const TOKEN_PREFIXES: [&str; 7] = [
    "sk-",
    "sk_",
    "ghp_",
    "github_pat_",
    "xoxb-",
    "xoxp-",
    "AKIA",
];
const REDACTED: &str = "[hidden]";

fn is_sensitive_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    SENSITIVE.iter().any(|s| key.contains(s))
}

/// Hides values that look like credentials. Over-hiding is fine here; the output is display only.
pub fn redact(command: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut hide_next = false;
    for token in command.split_whitespace() {
        if hide_next {
            out.push(REDACTED.into());
            hide_next = false;
            continue;
        }
        if let Some((key, _)) = token
            .split_once('=')
            .or_else(|| token.split_once(':').filter(|(k, _)| k.starts_with('-')))
        {
            if is_sensitive_key(key) {
                out.push(format!("{key}={REDACTED}"));
                continue;
            }
        }
        if token.starts_with('-') && is_sensitive_key(token) {
            out.push(token.into());
            hide_next = true;
            continue;
        }
        if TOKEN_PREFIXES
            .iter()
            .any(|p| token.trim_matches('"').starts_with(p))
        {
            out.push(REDACTED.into());
            continue;
        }
        out.push(hide_url_password(token));
    }
    out.join(" ")
}

fn hide_url_password(token: &str) -> String {
    let Some(scheme) = token.find("://") else {
        return token.into();
    };
    let rest = &token[scheme + 3..];
    match rest.find('@') {
        Some(at) if rest[..at].contains(':') => {
            format!("{}://{REDACTED}@{}", &token[..scheme], &rest[at + 1..])
        }
        _ => token.into(),
    }
}

/// Finds the nearest folder at or above `start` that looks like a project root.
pub fn project_root(start: &Path) -> Option<PathBuf> {
    const MARKERS: [&str; 8] = [
        "package.json",
        "pyproject.toml",
        "requirements.txt",
        "manage.py",
        "pom.xml",
        "build.gradle",
        "Cargo.toml",
        ".git",
    ];
    let mut current = Some(start);
    while let Some(dir) = current {
        if MARKERS.iter().any(|m| dir.join(m).exists()) {
            return Some(dir.to_path_buf());
        }
        current = dir.parent();
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hides_flag_values_in_both_forms() {
        assert_eq!(
            redact("app --password hunter2 --port 80"),
            "app --password [hidden] --port 80"
        );
        assert_eq!(redact("app --api-key=abc123"), "app --api-key=[hidden]");
        assert_eq!(
            redact("mysql DB_PASSWORD=abc"),
            "mysql DB_PASSWORD=[hidden]"
        );
    }

    #[test]
    fn hides_url_credentials_and_known_token_shapes() {
        assert_eq!(
            redact("x postgres://me:pw@db:5432/app"),
            "x postgres://[hidden]@db:5432/app"
        );
        assert_eq!(redact("x ghp_abcdef sk-12345"), "x [hidden] [hidden]");
    }

    #[test]
    fn leaves_ordinary_arguments_alone() {
        let c = r"node C:\site\server.js --port=3000 https://example.com/a";
        assert_eq!(redact(c), c);
    }

    #[test]
    fn reads_own_details() {
        let pid = std::process::id();
        assert!(image_path(pid)
            .unwrap()
            .to_ascii_lowercase()
            .ends_with(".exe"));
        assert!(command_line(pid).is_some());
        let cwd = std::env::current_dir().unwrap();
        assert_eq!(
            working_dir(pid).unwrap().to_ascii_lowercase(),
            cwd.to_string_lossy()
                .trim_end_matches('\\')
                .to_ascii_lowercase()
        );
    }

    #[test]
    fn finds_project_root_above_a_subfolder() {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        assert_eq!(project_root(&manifest.join("src")).unwrap(), manifest);
    }
}
