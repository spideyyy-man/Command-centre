#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod history;
mod stream;

fn main() {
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
            stream::set_settings,
            stream::clear_history,
            stream::database_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Command Center");
}
