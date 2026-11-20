/// Every command the window may call. Listing them here makes Tauri require a capability for each one, and the
/// only capability grants them to the main window's own bundled pages. Embedded dev-server previews (remote
/// origins) therefore get none.
const COMMANDS: &[&str] = &[
    "start_stream",
    "set_interval",
    "set_views",
    "history",
    "process_details",
    "end_process",
    "check_servers",
    "start_scan",
    "cancel_scan",
    "known_folders",
    "history_range",
    "history_apps",
    "history_events",
    "get_settings",
    "default_settings",
    "set_settings",
    "clear_history",
    "database_info",
    "close_app",
    "force_stop_app",
    "stop_project",
    "force_stop_project",
    "project_command",
    "restart_project",
    "open_folder",
    "open_terminal",
    "open_url",
    "thumbnail",
    "thumbnails_available",
    "list_folder",
    "measure_project",
    "cancel_measure",
    "measuring",
    "project_storage",
    "projects_seen",
    "configured_projects",
    "history_app",
    "history_summary",
    "audit_log",
    "app_icons",
    "focus_window",
    "start_choices",
    "start_project",
    "search_folder",
    "cancel_search",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("tauri build step failed");
}
