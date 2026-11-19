//! Per-process details that need a handle. Too costly to poll, so callers cache by (pid, start time).

use std::ffi::c_void;
use std::path::{Path, PathBuf};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::Diagnostics::Debug::ReadProcessMemory;
use windows_sys::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_INFORMATION,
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

/// True when `pid` still names the process that started at `start` (the snapshot's create time). The details
/// below are read by PID alone, so a caller holding a PID that may have been reused checks this first.
pub fn same_process(pid: u32, start: i64) -> bool {
    let Some(handle) = open(pid, PROCESS_QUERY_LIMITED_INFORMATION) else {
        return false;
    };
    unsafe {
        let (mut created, mut a, mut b, mut c) = (
            std::mem::zeroed(),
            std::mem::zeroed(),
            std::mem::zeroed(),
            std::mem::zeroed(),
        );
        GetProcessTimes(handle.0, &mut created, &mut a, &mut b, &mut c) != 0
            && ((created.dwHighDateTime as i64) << 32 | created.dwLowDateTime as i64) == start
    }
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

const SENSITIVE: [&str; 10] = [
    "password",
    "passwd",
    "pwd",
    "secret",
    "token",
    "apikey",
    "api-key",
    "api_key",
    "credential",
    "authorization",
];
const TOKEN_PREFIXES: [&str; 9] = [
    "sk-",
    "sk_",
    "ghp_",
    "github_pat_",
    "xoxb-",
    "xoxp-",
    "glpat-",
    "AKIA",
    "ASIA",
];
const REDACTED: &str = "[hidden]";

fn is_sensitive_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    SENSITIVE.iter().any(|s| key.contains(s))
}

fn has_token_prefix(value: &str) -> bool {
    let value = value.trim_matches('"');
    TOKEN_PREFIXES.iter().any(|p| value.starts_with(p))
}

/// Splits on whitespace outside double quotes, keeping the quotes, so `--password "a b"` stays two tokens.
fn tokens(command: &str) -> Vec<&str> {
    let (mut out, mut start, mut quoted) = (Vec::new(), None, false);
    for (i, c) in command.char_indices() {
        quoted ^= c == '"';
        if c.is_whitespace() && !quoted {
            out.extend(start.take().map(|s| &command[s..i]));
        } else if start.is_none() {
            start = Some(i);
        }
    }
    out.extend(start.map(|s| &command[s..]));
    // An unbalanced quote would swallow everything after it into one token, so split plainly instead.
    if quoted {
        return command.split_whitespace().collect();
    }
    out
}

/// Hides the value of `key=value` pairs inside one token, including `;` and `&` separated ones
/// (connection strings, URL query strings), and any value shaped like a known token.
fn hide_pairs(token: &str) -> String {
    token
        .split_inclusive([';', '&'])
        .map(|part| {
            let body = part.trim_end_matches([';', '&']);
            match body.split_once('=') {
                Some((key, value)) if is_sensitive_key(key) || has_token_prefix(value) => {
                    format!("{key}={REDACTED}{}", &part[body.len()..])
                }
                _ => part.to_string(),
            }
        })
        .collect()
}

/// Hides values that look like credentials. Over-hiding is fine here; the output is display only.
pub fn redact(command: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut hide_next = false;
    for token in tokens(command) {
        let lower = token.trim_matches('"').to_ascii_lowercase();
        let scheme = lower == "bearer" || lower == "basic";
        if hide_next {
            // After "Bearer" the credential follows, so the scheme word and the credential are both hidden.
            hide_next = scheme;
            out.push(REDACTED.into());
            continue;
        }
        // A quoted argument with spaces ("Authorization: Bearer x") is checked as a small command line of its own.
        if let Some(inner) = token
            .strip_prefix('"')
            .and_then(|t| t.strip_suffix('"'))
            .filter(|t| t.contains(char::is_whitespace))
        {
            out.push(format!("\"{}\"", redact(&hide_pairs(inner))));
            continue;
        }
        if scheme || lower.ends_with(":bearer") {
            out.push(token.into());
            hide_next = true;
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
        // `--password secret`, and a header written `Authorization: <value>`.
        if (token.starts_with('-') && is_sensitive_key(token))
            || (lower.ends_with(':') && is_sensitive_key(&lower))
        {
            out.push(token.into());
            hide_next = true;
            continue;
        }
        if has_token_prefix(token) {
            out.push(REDACTED.into());
            continue;
        }
        out.push(hide_url_password(&hide_pairs(token)));
    }
    out.join(" ")
}

/// Hides `user:password@` and `token@` user-info in a URL. Only the part before the first `/`, `?` or `#`
/// counts, so an `@` later in the path is left alone.
fn hide_url_password(token: &str) -> String {
    let Some(scheme) = token.find("://") else {
        return token.into();
    };
    let rest = &token[scheme + 3..];
    let authority = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    match authority.rfind('@') {
        Some(at) if authority[..at].contains(':') || has_token_prefix(&authority[..at]) => {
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
    fn hides_bearer_headers_quoted_values_and_connection_strings() {
        assert_eq!(
            redact(r#"curl -H "Authorization: Bearer abc.def" https://x.test/a"#),
            r#"curl -H "Authorization: [hidden] [hidden]" https://x.test/a"#
        );
        assert_eq!(
            redact(r#"app --password "two words" --port 80"#),
            "app --password [hidden] --port 80"
        );
        assert_eq!(
            redact(r#"app --password="two words" --port 80"#),
            "app --password=[hidden] --port 80"
        );
        assert_eq!(
            redact(r#"svc --conn "Server=db;User Id=sa;Password=my pass;Pooling=true""#),
            r#"svc --conn "Server=db;User Id=sa;Password=[hidden];Pooling=true""#
        );
        assert_eq!(
            redact("x https://h.test/a?a=1&token=abc&b=2"),
            "x https://h.test/a?a=1&token=[hidden]&b=2"
        );
    }

    #[test]
    fn hides_aws_keys_and_url_user_info_without_a_password() {
        assert_eq!(
            redact("x AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE AWS_SECRET_ACCESS_KEY=wJal"),
            "x AWS_ACCESS_KEY_ID=[hidden] AWS_SECRET_ACCESS_KEY=[hidden]"
        );
        assert_eq!(
            redact("git clone https://ghp_abc123@github.com/o/r.git"),
            "git clone https://[hidden]@github.com/o/r.git"
        );
        // An @ later in the path is not user-info.
        let c = "x https://h.test:8080/u@a:b";
        assert_eq!(redact(c), c);
    }

    #[test]
    fn same_process_checks_the_start_time() {
        let pid = std::process::id();
        let start = crate::process::Reader::default()
            .snapshot()
            .unwrap()
            .into_iter()
            .find(|r| r.pid == pid as u64)
            .unwrap()
            .create_time;
        assert!(same_process(pid, start));
        assert!(
            !same_process(pid, start + 1),
            "a reused PID has another start time"
        );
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
