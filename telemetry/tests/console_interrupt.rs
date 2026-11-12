//! Ctrl+C delivery to another console. Runs through the probe binary because attaching to a console
//! detaches the caller from its own, which the test harness can't survive.

use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const CREATE_NEW_CONSOLE: u32 = 0x10;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Programs inherit "ignore Ctrl+C" from their parent. Shells such as Git Bash start programs that way, so
/// the test restores normal handling before starting its target, as a terminal-launched dev server has.
fn restore_ctrl_c() {
    unsafe { windows_sys::Win32::System::Console::SetConsoleCtrlHandler(None, 0) };
}

#[test]
fn ctrl_c_stops_a_console_program_like_typing_it() {
    restore_ctrl_c();
    let mut target = Command::new("ping")
        .args(["-n", "120", "127.0.0.1"])
        .creation_flags(CREATE_NEW_CONSOLE)
        .stdout(Stdio::null())
        .spawn()
        .expect("ping starts");
    std::thread::sleep(Duration::from_millis(500));

    let status = Command::new(env!("CARGO_BIN_EXE_probe"))
        .args(["--interrupt", &target.id().to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .expect("probe runs");
    assert!(status.success(), "interrupt reported failure: {status}");

    let deadline = Instant::now() + Duration::from_secs(5);
    let mut stopped = false;
    while Instant::now() < deadline && !stopped {
        stopped = target.try_wait().unwrap().is_some();
        std::thread::sleep(Duration::from_millis(100));
    }
    if !stopped {
        let _ = target.kill();
    }
    let _ = target.wait();
    assert!(stopped, "ping was still running 5 s after Ctrl+C");
}

#[test]
fn nothing_is_sent_when_another_program_shares_the_console() {
    // `cmd /c ping` puts cmd and ping on one new console; allowing only ping must refuse and leave both running.
    let mut shell = Command::new("cmd")
        .args(["/c", "ping -n 120 127.0.0.1 >nul"])
        .creation_flags(CREATE_NEW_CONSOLE)
        .spawn()
        .expect("cmd starts");
    std::thread::sleep(Duration::from_millis(800));
    let status = Command::new(env!("CARGO_BIN_EXE_probe"))
        .args(["--interrupt", &shell.id().to_string(), "--only-target"])
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .expect("probe runs");
    assert_eq!(status.code(), Some(2), "must refuse");
    std::thread::sleep(Duration::from_millis(500));
    assert!(
        shell.try_wait().unwrap().is_none(),
        "the shell must still be running"
    );
    let _ = Command::new("taskkill")
        .args(["/T", "/F", "/PID", &shell.id().to_string()])
        .output();
}

#[test]
fn a_process_without_a_console_is_reported_not_guessed() {
    let status = Command::new(env!("CARGO_BIN_EXE_probe"))
        .args(["--interrupt", "4"])
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .expect("probe runs");
    assert_eq!(status.code(), Some(2), "the System process has no console");
}
