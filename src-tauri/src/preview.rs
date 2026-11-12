//! Thumbnails of running dev servers, captured on request by a short-lived headless Microsoft Edge with an
//! isolated profile. Nothing stays running between captures, and only loopback URLs are ever loaded.

use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const TIMEOUT: Duration = Duration::from_secs(25);

/// One capture at a time: each starts a browser, which is the costly part.
static CAPTURE: Mutex<()> = Mutex::new(());

fn edge() -> Option<PathBuf> {
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    [
        env("ProgramFiles(x86)"),
        env("ProgramFiles"),
        env("LOCALAPPDATA"),
    ]
    .into_iter()
    .flatten()
    .map(|base| base.join(r"Microsoft\Edge\Application\msedge.exe"))
    .find(|p| p.is_file())
}

pub fn available() -> bool {
    edge().is_some()
}

/// Captures `url` (already validated as local) to PNG bytes. `work` holds the throwaway browser profile.
pub fn capture(url: &str, work: &Path) -> Result<Vec<u8>, String> {
    let _one = CAPTURE.lock().unwrap_or_else(|e| e.into_inner());
    let exe = edge().ok_or("Microsoft Edge wasn't found, so thumbnails aren't available.")?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    // A fresh profile per capture: Edge's helper processes can hold the previous one for a while, and a
    // second launch on a busy profile hands off to it and exits without taking a picture.
    clean_old_profiles(work);
    let profile = work.join(format!("profile-{stamp}"));
    std::fs::create_dir_all(&profile)
        .map_err(|e| format!("couldn't prepare the thumbnail folder: {e}"))?;
    let shot = work.join(format!("shot-{stamp}.png"));
    let mut child = Command::new(exe)
        .args([
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--mute-audio",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--disable-sync",
            "--window-size=1280,800",
            "--force-device-scale-factor=0.5",
            "--virtual-time-budget=4000",
        ])
        .arg(format!("--user-data-dir={}", profile.display()))
        .arg(format!("--screenshot={}", shot.display()))
        .arg(url)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("couldn't start Edge for the thumbnail: {e}"))?;
    let started = Instant::now();
    loop {
        if child.try_wait().map_err(|e| e.to_string())?.is_some() {
            break;
        }
        if started.elapsed() > TIMEOUT {
            // Edge starts helper processes of its own; end the whole tree we started.
            let _ = Command::new("taskkill")
                .args(["/T", "/F", "/PID", &child.id().to_string()])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            return Err("The page took too long to load for a thumbnail.".into());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    // The picture can land a moment after the launcher process exits.
    let deadline = Instant::now() + Duration::from_secs(4);
    while !shot.is_file() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(150));
    }
    let png = std::fs::read(&shot).map_err(|_| "The page couldn't be captured.".to_string())?;
    let _ = std::fs::remove_file(&shot);
    let _ = std::fs::remove_dir_all(&profile);
    Ok(png)
}

/// Removes earlier throwaway profiles once Edge has let go of them. Busy ones are left for next time.
fn clean_old_profiles(work: &Path) {
    let Ok(entries) = std::fs::read_dir(work) else {
        return;
    };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let old = e
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > Duration::from_secs(120));
        if (name.starts_with("profile-") || name == "thumbnail-profile") && old {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

pub fn data_url(png: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(22 + png.len().div_ceil(3) * 4);
    out.push_str("data:image/png;base64,");
    for chunk in png.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_standard_alphabet_and_padding() {
        assert_eq!(data_url(b"Man"), "data:image/png;base64,TWFu");
        assert_eq!(data_url(b"Ma"), "data:image/png;base64,TWE=");
        assert_eq!(data_url(b"M"), "data:image/png;base64,TQ==");
        assert_eq!(data_url(b""), "data:image/png;base64,");
    }
}
