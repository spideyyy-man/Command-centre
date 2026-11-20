#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod history;
mod model;
mod preview;
mod stream;

/// wry's own WebView2 arguments, kept whenever we pass ours (passing any replaces them).
const WRY_DEFAULT_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

/// The test scripts ask for a debugging port through `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`. WebView2
/// 157.0.4341.60 stopped applying that variable when the app passes its own arguments, which wry always does,
/// so the port is forwarded here. Only a numeric `--remote-debugging-port` is taken; nothing else in the
/// variable is passed on, and Chromium binds the port to loopback.
fn debug_port_arg(env: &str) -> Option<String> {
    env.split_whitespace()
        .find_map(|a| a.strip_prefix("--remote-debugging-port="))
        .filter(|p| p.parse::<u16>().is_ok_and(|n| n >= 1024))
        .map(|p| format!("--remote-debugging-port={p}"))
}

fn main() {
    telemetry::actions::restore_ctrl_c_for_children();
    tauri::Builder::default()
        .setup(|app| {
            // The window is created here rather than from the config (`create: false`) so a test port can be added.
            let config = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .ok_or("no window is configured")?;
            let mut window = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?;
            let port = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")
                .ok()
                .and_then(|v| debug_port_arg(&v));
            if let Some(port) = port {
                window = window.additional_browser_args(&format!("{WRY_DEFAULT_ARGS} {port}"));
            }
            window.build()?;
            Ok(())
        })
        .manage(stream::Shared::default())
        .invoke_handler(tauri::generate_handler![
            stream::start_stream,
            stream::set_interval,
            stream::set_views,
            stream::history,
            stream::process_details,
            stream::end_process,
            stream::check_servers,
            stream::start_scan,
            stream::cancel_scan,
            stream::known_folders,
            stream::history_range,
            stream::history_apps,
            stream::history_events,
            stream::get_settings,
            stream::default_settings,
            stream::set_settings,
            stream::clear_history,
            stream::database_info,
            commands::close_app,
            commands::force_stop_app,
            commands::stop_project,
            commands::force_stop_project,
            commands::project_command,
            commands::restart_project,
            commands::open_folder,
            commands::open_terminal,
            commands::open_url,
            commands::thumbnail,
            commands::thumbnails_available,
            commands::list_folder,
            commands::measure_project,
            commands::cancel_measure,
            commands::measuring,
            commands::project_storage,
            commands::projects_seen,
            commands::configured_projects,
            commands::history_app,
            commands::history_summary,
            commands::audit_log,
            commands::app_icons,
            commands::focus_window,
            commands::start_choices,
            commands::start_project,
            commands::search_folder,
            commands::cancel_search,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Command Center");
}

#[cfg(test)]
mod tests {
    use super::debug_port_arg;

    #[test]
    fn only_a_numeric_debug_port_is_forwarded() {
        assert_eq!(
            debug_port_arg("--remote-debugging-port=9335").as_deref(),
            Some("--remote-debugging-port=9335")
        );
        // Anything else in the variable is dropped, not passed to the browser.
        assert_eq!(
            debug_port_arg("--no-sandbox --remote-debugging-port=9335").as_deref(),
            Some("--remote-debugging-port=9335")
        );
        assert_eq!(debug_port_arg("--no-sandbox"), None);
        assert_eq!(debug_port_arg("--remote-debugging-port=9335 --x"), Some("--remote-debugging-port=9335".into()));
        assert_eq!(debug_port_arg("--remote-debugging-port=80"), None);
        assert_eq!(debug_port_arg("--remote-debugging-port=9335;calc"), None);
    }
}
