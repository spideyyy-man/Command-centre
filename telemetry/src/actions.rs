//! Actions the user approves one at a time. Each re-checks the identity of every target against a fresh
//! process snapshot immediately before acting, and refuses protected processes. Nothing here runs on its own.

use crate::control;
use crate::desktop::{self, Window};
use crate::process::RawProcess;
use std::os::windows::process::CommandExt;
use std::path::{Component, Path, PathBuf, Prefix};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use windows_sys::Win32::System::Console::{
    AttachConsole, FreeConsole, GenerateConsoleCtrlEvent, GetConsoleProcessList,
    SetConsoleCtrlHandler, CTRL_C_EVENT,
};

/// Console hosts and shells that may share a dev server's console without being harmed by Ctrl+C.
pub const CONSOLE_SHELLS: [&str; 7] = [
    "cmd.exe",
    "powershell.exe",
    "pwsh.exe",
    "conhost.exe",
    "openconsole.exe",
    "bash.exe",
    "sh.exe",
];
use windows_sys::Win32::System::Threading::CREATE_NEW_CONSOLE;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Target {
    pub pid: u64,
    pub start: i64,
}

/// Parses targets sent by the UI as (pid, start time as text).
pub fn parse_targets(raw: &[(u64, String)]) -> Result<Vec<Target>, String> {
    if raw.is_empty() || raw.len() > 512 {
        return Err("No valid processes were given.".into());
    }
    raw.iter()
        .map(|(pid, start)| {
            start
                .parse()
                .map(|start| Target { pid: *pid, start })
                .map_err(|_| format!("Invalid process start time: {start}"))
        })
        .collect()
}

/// Every target must still be the exact process the user saw, and none may be protected.
pub fn verify<'a>(
    targets: &[Target],
    snapshot: &'a [RawProcess],
    extra_protected: &[String],
) -> Result<Vec<&'a RawProcess>, String> {
    let mut out = Vec::with_capacity(targets.len());
    for t in targets {
        let p = snapshot
            .iter()
            .find(|r| r.pid == t.pid && r.create_time == t.start)
            .ok_or_else(|| format!("PID {} has exited or changed, so nothing was done.", t.pid))?;
        if let Some(reason) = control::refusal(p, snapshot) {
            return Err(format!("{} can't be stopped. {reason}", p.name));
        }
        if extra_protected
            .iter()
            .any(|n| n.eq_ignore_ascii_case(&p.name))
        {
            return Err(format!("{} is on your protected list in Settings.", p.name));
        }
        out.push(p);
    }
    Ok(out)
}

pub fn still_running(targets: &[Target], snapshot: &[RawProcess]) -> Vec<Target> {
    targets
        .iter()
        .filter(|t| {
            snapshot
                .iter()
                .any(|r| r.pid == t.pid && r.create_time == t.start)
        })
        .copied()
        .collect()
}

/// Asks every visible window owned by the targets to close. Returns how many requests were sent.
pub fn close_windows(targets: &[Target], windows: &[Window]) -> usize {
    windows
        .iter()
        .filter(|w| targets.iter().any(|t| t.pid == w.pid))
        .filter(|w| desktop::request_close(w.handle, w.pid))
        .count()
}

/// Polls until every target has exited or the timeout passes. Returns those still running.
pub fn wait_for_exit(
    targets: &[Target],
    timeout: Duration,
    snapshot: &mut dyn FnMut() -> Result<Vec<RawProcess>, String>,
) -> Vec<Target> {
    let deadline = Instant::now() + timeout;
    loop {
        let left = snapshot()
            .map(|s| still_running(targets, &s))
            .unwrap_or_else(|_| targets.to_vec());
        if left.is_empty() || Instant::now() >= deadline {
            return left;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// Ends the targets newest first, so children go before the parents that would restart them.
pub fn force_stop(targets: &[Target], snapshot: &[RawProcess]) -> (usize, Vec<String>) {
    let mut ordered = targets.to_vec();
    ordered.sort_by_key(|t| std::cmp::Reverse(t.start));
    let mut ended = 0;
    let mut errors = Vec::new();
    for t in ordered {
        match control::end_process(t.pid, t.start, snapshot) {
            Ok(_) => ended += 1,
            // A child can exit on its own once its parent is gone; that isn't a failure.
            Err(e) if e.contains("already exited") => {}
            Err(e) => errors.push(e),
        }
    }
    (ended, errors)
}

static CONSOLE: Mutex<()> = Mutex::new(());

/// Clears an "ignore Ctrl+C" setting inherited from whatever started this app. Programs pass it on to
/// everything they start, and a dev server restarted from here must still stop when Ctrl+C is pressed in
/// its window.
pub fn restore_ctrl_c_for_children() {
    unsafe { SetConsoleCtrlHandler(None, 0) };
}

/// Sends Ctrl+C to every process on the target's console, exactly as typing Ctrl+C in that terminal would.
///
/// Every process on that console receives it, so `allowed` is asked about each one first (our own process
/// excepted). If any isn't allowed, nothing is sent: a dev server started by an agent or editor can share
/// that program's console, and Ctrl+C would reach it too. Attaching to a console affects the whole calling
/// process, so calls are serialised.
pub fn interrupt(pid: u32, allowed: &dyn Fn(u32) -> Result<(), String>) -> Result<(), String> {
    let _guard = CONSOLE.lock().unwrap_or_else(|e| e.into_inner());
    unsafe {
        FreeConsole();
        if AttachConsole(pid) == 0 {
            return Err(format!(
                "PID {pid} has no console to send Ctrl+C to ({}).",
                std::io::Error::last_os_error()
            ));
        }
        let mut attached = vec![0u32; 256];
        let n = GetConsoleProcessList(attached.as_mut_ptr(), attached.len() as u32) as usize;
        let me = std::process::id();
        let check = if n == 0 || n > attached.len() {
            Err(
                "Couldn't list the processes sharing that console, so Ctrl+C wasn't sent."
                    .to_string(),
            )
        } else {
            attached[..n]
                .iter()
                .filter(|p| **p != me)
                .try_for_each(|p| allowed(*p))
        };
        if let Err(e) = check {
            FreeConsole();
            return Err(e);
        }
        // Ignore the event ourselves while attached.
        SetConsoleCtrlHandler(None, 1);
        let sent = GenerateConsoleCtrlEvent(CTRL_C_EVENT, 0);
        // Delivery is asynchronous: stay attached long enough for the console to dispatch it.
        std::thread::sleep(Duration::from_millis(300));
        FreeConsole();
        SetConsoleCtrlHandler(None, 0);
        if sent == 0 {
            return Err(format!(
                "Windows refused to send Ctrl+C to PID {pid}: {}",
                std::io::Error::last_os_error()
            ));
        }
    }
    Ok(())
}

/// Starts a command line in a new console window in `dir`, so its output stays visible and Ctrl+C works.
/// `runtime_dir` is put first on PATH so scripts find the same runtime the original process used.
pub fn spawn_in_console(
    command_line: &str,
    dir: &Path,
    runtime_dir: Option<&Path>,
) -> Result<u32, String> {
    if command_line.trim().is_empty()
        || command_line.contains(['\r', '\n', '\0'])
        || !cmd_keeps_unchanged(command_line)
    {
        return Err("The original command line couldn't be read safely.".into());
    }
    let mut cmd = Command::new("cmd.exe");
    // `/k "..."` makes cmd strip exactly the outer pair of quotes and run the original line unchanged.
    cmd.raw_arg(format!("/k \"{command_line}\""))
        .current_dir(dir)
        .creation_flags(CREATE_NEW_CONSOLE);
    if let Some(bin) = runtime_dir {
        let path = std::env::var_os("PATH").unwrap_or_default();
        let mut joined = bin.as_os_str().to_owned();
        joined.push(";");
        joined.push(path);
        cmd.env("PATH", joined);
    }
    cmd.spawn()
        .map(|c| c.id())
        .map_err(|e| format!("Couldn't start the command: {e}"))
}

/// Whether cmd.exe would run `line` exactly as written. A program started directly receives `%`, `^`, `&`,
/// `|`, `<` and `>` literally, but cmd expands `%` everywhere and acts on the others outside quotes (every `"`
/// toggles quoting for cmd), so such a line would run something other than the original.
fn cmd_keeps_unchanged(line: &str) -> bool {
    let mut quoted = false;
    line.chars().all(|c| match c {
        '"' => {
            quoted = !quoted;
            true
        }
        '%' => false,
        '^' | '&' | '|' | '<' | '>' => quoted,
        _ => true,
    })
}

/// An absolute path on a local drive letter, in plain form. UNC paths (`\\server`, also spelled `\/server` or
/// `//server`), `\\?\` and device (`\\.\`) paths are refused: opening them can send credentials to another
/// computer or reach a device. `..` and alternate data streams (`name:stream`) are refused too.
pub fn local_path(path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path.trim());
    let mut parts = p.components();
    let plain = matches!(parts.next(), Some(Component::Prefix(x)) if matches!(x.kind(), Prefix::Disk(_)))
        && matches!(parts.next(), Some(Component::RootDir))
        && parts.all(|c| matches!(c, Component::Normal(n) if !n.to_string_lossy().contains(':')))
        && !path.contains('\0');
    if plain {
        Ok(p)
    } else {
        Err(format!("{path} isn't a local folder path."))
    }
}

/// An existing, absolute, local folder (see `local_path`).
pub fn validate_dir(path: &str) -> Result<PathBuf, String> {
    let p = local_path(path)?;
    if !p.is_dir() {
        return Err(format!("{path} doesn't exist or isn't a folder."));
    }
    Ok(p)
}

pub const LOOPBACK_HOSTS: [&str; 3] = ["localhost", "127.0.0.1", "[::1]"];

/// Accepts only http(s) URLs on this computer whose host is in `allowed`, with a plain path.
pub fn validate_local_url(url: &str, allowed: &[String]) -> Result<String, String> {
    let url = url.trim();
    let rest = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
        .ok_or("Only http and https addresses on this computer can be opened.")?;
    let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    let (host, port) = authority
        .rsplit_once(':')
        .ok_or("The address needs a port.")?;
    let host = host.to_ascii_lowercase();
    if !LOOPBACK_HOSTS.contains(&host.as_str())
        || !allowed.iter().any(|a| a.eq_ignore_ascii_case(&host))
    {
        return Err(format!("{host} isn't an allowed local address."));
    }
    let port: u16 = port.parse().map_err(|_| "Invalid port.")?;
    if port == 0 {
        return Err("Invalid port.".into());
    }
    // No `,`: explorer.exe, which opens the address, treats commas as switch separators.
    let safe = |c: char| c.is_ascii_alphanumeric() || "/._~%-?=&#+:@!;".contains(c);
    if !path.chars().all(safe) {
        return Err("The address contains characters that aren't allowed.".into());
    }
    Ok(url.to_string())
}

pub fn open_folder(path: &str) -> Result<(), String> {
    let dir = validate_dir(path)?;
    Command::new("explorer.exe")
        .arg(&dir)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Couldn't open File Explorer: {e}"))
}

/// Windows Terminal when installed, otherwise a Command Prompt window, in the given folder.
pub fn open_terminal(path: &str) -> Result<(), String> {
    let dir = validate_dir(path)?;
    // Windows Terminal splits its arguments into separate commands at `;`, even inside quotes.
    if !dir.to_string_lossy().contains(';')
        && Command::new("wt.exe").arg("-d").arg(&dir).spawn().is_ok()
    {
        return Ok(());
    }
    Command::new("cmd.exe")
        .current_dir(&dir)
        .creation_flags(CREATE_NEW_CONSOLE)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Couldn't open a terminal: {e}"))
}

pub fn open_url(url: &str, allowed: &[String]) -> Result<(), String> {
    let url = validate_local_url(url, allowed)?;
    Command::new("explorer.exe")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Couldn't open the browser: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::Reader;
    use std::process::{Child, Stdio};

    fn hosts() -> Vec<String> {
        LOOPBACK_HOSTS.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn urls_must_be_local_allowed_and_plain() {
        assert!(validate_local_url("http://localhost:5173/", &hosts()).is_ok());
        assert!(validate_local_url("http://127.0.0.1:8000/docs?x=1", &hosts()).is_ok());
        assert!(validate_local_url("http://[::1]:3000", &hosts()).is_ok());
        for bad in [
            "http://example.com:80/",
            "file:///C:/Windows",
            "http://localhost/",
            "http://localhost:0/",
            "http://localhost:80/\"&calc",
            "javascript:alert(1)",
            "http://192.168.1.5:3000/",
            "http://localhost:80/,/select,C:",
            r"http://localhost:5173\@evil.com/",
            "http://evil.com?@localhost:80/",
        ] {
            assert!(validate_local_url(bad, &hosts()).is_err(), "{bad}");
        }
        let only_ip = vec!["127.0.0.1".to_string()];
        assert!(
            validate_local_url("http://localhost:5173/", &only_ip).is_err(),
            "follows the allowed list"
        );
    }

    #[test]
    fn folders_must_be_local_and_exist() {
        assert!(validate_dir(env!("CARGO_MANIFEST_DIR")).is_ok());
        assert!(validate_dir(r"\\server\share").is_err());
        assert!(validate_dir(r"\\?\C:\Windows").is_err());
        assert!(validate_dir("relative\\path").is_err());
        assert!(validate_dir(r"Z:\does\not\exist").is_err());
        assert!(validate_dir("C:/Windows").is_ok());
        for bad in [
            r"\/server/share",
            r"/\server\share",
            "//server/share",
            r"\\?\UNC\server\share",
            "//?/C:/Windows",
            r"\\.\PhysicalDrive0",
            r"\Windows",
            "C:Windows",
            r"C:\Windows\..\Windows",
            r"C:\Windows:stream",
            "C:\\Win\0dows",
        ] {
            assert!(local_path(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn restart_refuses_lines_cmd_would_change() {
        for ok in [
            r"C:\WINDOWS\system32\cmd.exe /d /s /c vite",
            r#""C:\Program Files\nodejs\node.exe" server.js --port 3000"#,
            r#"cmd.exe /d /s /c "next dev && echo a|b""#,
        ] {
            assert!(cmd_keeps_unchanged(ok), "{ok}");
        }
        for bad in [
            "node app.js & calc",
            "node app.js --x %PATH%",
            r#"node "a.js" ^"#,
            r#"node app.js "--q=%x%""#,
            "python x.py > out.txt",
        ] {
            assert!(!cmd_keeps_unchanged(bad), "{bad}");
        }
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(spawn_in_console("node app.js & calc", dir, None).is_err());
    }

    #[test]
    fn targets_are_parsed_exactly_and_bounded() {
        let t = parse_targets(&[(7, "133900000000000123".into())]).unwrap();
        assert_eq!(t[0].start, 133_900_000_000_000_123);
        assert!(parse_targets(&[]).is_err());
        assert!(parse_targets(&[(7, "12.5".into())]).is_err());
    }

    fn throwaway() -> Child {
        Command::new("ping")
            .args(["-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .expect("ping starts")
    }

    #[test]
    fn verification_refuses_changed_and_protected_targets() {
        let mut child = throwaway();
        let snap = Reader::default().snapshot().unwrap();
        let me = snap.iter().find(|r| r.pid == child.id() as u64).unwrap();
        let ok = Target {
            pid: me.pid,
            start: me.create_time,
        };
        assert!(verify(&[ok], &snap, &[]).is_ok());
        let changed = Target {
            pid: me.pid,
            start: me.create_time + 1,
        };
        assert!(verify(&[changed], &snap, &[]).is_err());
        assert!(verify(&[ok], &snap, &["PING.EXE".into()])
            .unwrap_err()
            .contains("protected list"));
        let csrss = snap
            .iter()
            .find(|r| r.name.eq_ignore_ascii_case("csrss.exe"))
            .unwrap();
        assert!(verify(
            &[Target {
                pid: csrss.pid,
                start: csrss.create_time
            }],
            &snap,
            &[]
        )
        .is_err());
        child.kill().unwrap();
        let _ = child.wait();
    }

    #[test]
    fn force_stop_ends_all_targets_and_waiting_sees_them_go() {
        let mut a = throwaway();
        let mut b = throwaway();
        let snap = Reader::default().snapshot().unwrap();
        let targets: Vec<Target> = snap
            .iter()
            .filter(|r| r.pid == a.id() as u64 || r.pid == b.id() as u64)
            .map(|r| Target {
                pid: r.pid,
                start: r.create_time,
            })
            .collect();
        assert_eq!(targets.len(), 2);
        let (ended, errors) = force_stop(&targets, &snap);
        assert_eq!((ended, errors.len()), (2, 0));
        let left = wait_for_exit(&targets, Duration::from_secs(5), &mut || {
            Reader::default().snapshot()
        });
        assert!(left.is_empty());
        let _ = (a.wait(), b.wait());
    }
}
