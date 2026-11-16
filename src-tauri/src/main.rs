#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod history;
mod model;
mod preview;
mod stream;

fn main() {
    telemetry::actions::restore_ctrl_c_for_children();
    tauri::Builder::default()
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running Command Center");
}
