mod market;
mod risk;

#[tauri::command]
fn preview(ticket: risk::Ticket) -> Result<risk::Preview, String> {
    risk::calculate(ticket).map_err(String::from)
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![preview, market::schwab_snapshot])
        .run(tauri::generate_context!())
        .expect("Could not start thinkandwin");
}
