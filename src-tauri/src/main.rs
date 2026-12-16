#[cfg(target_os = "macos")]
mod auth;
mod market;
mod risk;

#[tauri::command]
fn preview(ticket: risk::Ticket) -> Result<risk::Preview, String> {
    risk::calculate(ticket).map_err(String::from)
}

fn main() {
    let app = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let app = app.invoke_handler(tauri::generate_handler![
        preview, market::schwab_snapshot, auth::begin_login, auth::finish_login, auth::forget_login
    ]);
    #[cfg(not(target_os = "macos"))]
    let app = app.invoke_handler(tauri::generate_handler![preview, market::schwab_snapshot]);
    app.run(tauri::generate_context!()).expect("Could not start thinkandwin");
}
