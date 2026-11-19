//! Thumbnails of running dev servers, captured on request by a short-lived headless Microsoft Edge with an
//! isolated profile. Nothing stays running between captures, and only loopback URLs are ever loaded.

use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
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
    // From here on, however this function ends, the browser is stopped and the profile and picture removed.
    let mut run = Run {
        child: None,
        profile,
        shot,
    };
    run.child = Some(
        Command::new(exe)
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
            .arg(format!("--user-data-dir={}", run.profile.display()))
            .arg(format!("--screenshot={}", run.shot.display()))
            .arg(url)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("couldn't start Edge for the thumbnail: {e}"))?,
    );
    // The launcher can exit while the browser it started is still working, and the picture lands later.
    let started = Instant::now();
    let mut last_scan = started;
    loop {
        if let Some(png) = read_png(&run.shot) {
            return Ok(png);
        }
        if started.elapsed() > TIMEOUT {
            return Err("The page took too long to load for a thumbnail.".into());
        }
        let launcher_gone = run
            .child
            .as_mut()
            .is_some_and(|c| !matches!(c.try_wait(), Ok(None)));
        if launcher_gone && last_scan.elapsed() >= Duration::from_secs(1) {
            last_scan = Instant::now();
            if browser_pids(&run.profile).is_empty() {
                return read_png(&run.shot).ok_or_else(|| "The page couldn't be captured.".into());
            }
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// One capture's browser, profile folder and picture. Dropping it stops everything it started.
struct Run {
    child: Option<Child>,
    profile: PathBuf,
    shot: PathBuf,
}

impl Drop for Run {
    fn drop(&mut self) {
        if let Some(child) = &mut self.child {
            if matches!(child.try_wait(), Ok(None)) {
                // Through the handle we hold, so it can only be our own launcher.
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        // Edge starts helper processes of its own, and they outlive the launcher for a few seconds.
        // Each is re-identified by PID and start time on the opened handle, so a reused PID is never ended.
        if let Ok(rows) = telemetry::process::Reader::default().snapshot() {
            for (pid, start) in browser_pids(&self.profile) {
                let _ = telemetry::control::end_process(pid as u64, start, &rows);
            }
        }
        let _ = std::fs::remove_file(&self.shot);
        for _ in 0..10 {
            if std::fs::remove_dir_all(&self.profile).is_ok() || !self.profile.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }
}

/// Edge processes started with this capture's own profile folder, and nothing else.
fn browser_pids(profile: &Path) -> Vec<(u32, i64)> {
    let Ok(rows) = telemetry::process::Reader::default().snapshot() else {
        return Vec::new();
    };
    let needle = profile.to_string_lossy().to_ascii_lowercase();
    rows.iter()
        .filter(|r| r.name.eq_ignore_ascii_case("msedge.exe"))
        .filter_map(|r| {
            let pid = r.pid as u32;
            // The command line is read by PID, so make sure it is still the process from the snapshot.
            if !telemetry::details::same_process(pid, r.create_time) {
                return None;
            }
            telemetry::details::command_line(pid)
                .filter(|c| names_profile(&c.to_ascii_lowercase(), &needle))
                .map(|_| (pid, r.create_time))
        })
        .collect()
}

/// True when `cmd` contains `profile` as a whole path: `...\profile-12` must not match `...\profile-123`.
fn names_profile(cmd: &str, profile: &str) -> bool {
    cmd.match_indices(profile).any(|(i, _)| {
        !cmd[i + profile.len()..]
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    })
}

/// The picture, once Edge has finished writing it (a PNG ends with its IEND chunk).
fn read_png(path: &Path) -> Option<Vec<u8>> {
    const IEND: [u8; 8] = [0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82];
    let bytes = std::fs::read(path).ok()?;
    (bytes.starts_with(&[0x89, b'P', b'N', b'G']) && bytes.ends_with(&IEND)).then_some(bytes)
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
    fn profile_match_needs_the_whole_folder_name() {
        let cmd = r#"msedge.exe --user-data-dir="c:\t\profile-12" --type=renderer"#;
        assert!(names_profile(cmd, r"c:\t\profile-12"));
        assert!(!names_profile(cmd, r"c:\t\profile-1"));
        assert!(names_profile(r"msedge.exe --user-data-dir=c:\t\profile-12", r"c:\t\profile-12"));
    }

    #[test]
    fn a_run_removes_its_profile_and_picture_when_dropped() {
        let base = std::env::temp_dir().join(format!("cc-preview-test-{}", std::process::id()));
        let (profile, shot) = (base.join("profile-1"), base.join("shot-1.png"));
        std::fs::create_dir_all(profile.join("Default")).unwrap();
        std::fs::write(profile.join("Default").join("Cookies"), b"x").unwrap();
        std::fs::write(&shot, b"half a picture").unwrap();
        assert!(
            read_png(&shot).is_none(),
            "a partly written picture isn't used"
        );
        drop(Run {
            child: None,
            profile: profile.clone(),
            shot: shot.clone(),
        });
        assert!(!profile.exists() && !shot.exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_complete_png_is_recognised() {
        let mut png = vec![0x89, b'P', b'N', b'G', 1, 2, 3];
        assert!(read_png(Path::new("no-such-file")).is_none());
        let dir = std::env::temp_dir().join(format!("cc-preview-png-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.png");
        std::fs::write(&file, &png).unwrap();
        assert!(read_png(&file).is_none());
        png.extend([0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82]);
        std::fs::write(&file, &png).unwrap();
        assert_eq!(read_png(&file), Some(png));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn base64_matches_the_standard_alphabet_and_padding() {
        assert_eq!(data_url(b"Man"), "data:image/png;base64,TWFu");
        assert_eq!(data_url(b"Ma"), "data:image/png;base64,TWE=");
        assert_eq!(data_url(b"M"), "data:image/png;base64,TQ==");
        assert_eq!(data_url(b""), "data:image/png;base64,");
    }
}
