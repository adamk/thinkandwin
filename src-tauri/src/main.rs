#[cfg(target_os = "macos")]
mod auth;
#[cfg(target_os = "macos")]
mod brand;
mod market;
mod risk;

#[tauri::command]
fn preview(ticket: risk::Ticket) -> Result<risk::Preview, String> {
    risk::calculate(ticket).map_err(String::from)
}

fn main() {
    let app = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let app = app.menu(brand::menu).on_menu_event(brand::handle);
    #[cfg(target_os = "macos")]
    let app = app.invoke_handler(tauri::generate_handler![
        brand::open_project, preview, market::schwab_snapshot, auth::begin_login, auth::finish_login, auth::forget_login,
        auth::account_begin, auth::account_finish, auth::account_check, auth::portfolio::account_dashboard, auth::account_forget, auth::ticket::review_vertical, auth::ticket::send_vertical,
        auth::limits::pause_entries, auth::limits::set_limits, auth::manage::recovery::restore_orders, auth::manage::recovery::replace_live, auth::manage::manual_close, auth::manage::cancel_live, auth::manage::arm_live, auth::manage::disarm_live, auth::manage::monitor_status
    ]);
    #[cfg(not(target_os = "macos"))]
    let app = app.invoke_handler(tauri::generate_handler![preview, market::schwab_snapshot]);
    app.run(tauri::generate_context!()).expect("Could not start thinkandwin");
}
