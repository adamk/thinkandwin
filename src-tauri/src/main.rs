#![cfg_attr(all(windows,not(debug_assertions)),windows_subsystem="windows")]
#[cfg(windows)]
mod windows_store;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
mod auth;
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
mod broker;
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
mod alpaca;
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
mod brand;
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
mod update;
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
mod gex;
mod http;
#[cfg(all(target_os = "macos", feature = "managed-mac"))]
mod managed;
const MANAGED: bool = cfg!(all(target_os = "macos", feature = "managed-mac"));

#[tauri::command]
fn managed_profile() -> Option<&'static str> {
    MANAGED.then_some(option_env!("MANAGED_VERSION").unwrap_or(env!("CARGO_PKG_VERSION")))
}
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
mod execution;
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
mod settlement;
mod market;
mod risk;

#[tauri::command]
fn preview(ticket: risk::Ticket) -> Result<risk::Preview, String> {
    risk::calculate(ticket).map_err(String::from)
}

#[tauri::command]
fn premium_reference() -> Result<Option<String>, String> {
    #[cfg(all(target_os = "macos", feature = "managed-mac"))]
    {
        managed::premium_reference().map_err(|_| "Premium reference unavailable.".to_string())
    }
    #[cfg(not(all(target_os = "macos", feature = "managed-mac")))]
    {
        Ok(None)
    }
}

fn main() {
    #[cfg(all(target_os = "macos", feature = "managed-mac"))]
    managed::launch();
    #[cfg(all(target_os = "macos", feature = "managed-mac"))]
    let _provider = managed::start();
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    execution::init();
    let app = tauri::Builder::default();
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    let app = if MANAGED { app } else { app.plugin(tauri_plugin_updater::Builder::new().build()) };
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    let app = app.menu(brand::menu).on_menu_event(brand::handle);
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    let app = app.on_window_event(|window, event| {
        if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
            use tauri::Manager;
            if let Some(paper) = window.get_webview_window(alpaca::LABEL) {
                let _ = paper.destroy();
            }
        }
    }).invoke_handler(broker::guard(tauri::generate_handler![
        alpaca::keys::alpaca_save_keys, alpaca::keys::alpaca_forget_keys, alpaca::keys::alpaca_key_status, alpaca::alpaca_check_feed,
        alpaca::open_alpaca_paper, alpaca::focus_main_window, alpaca::alpaca_chain, alpaca::alpaca_pair,
        managed_profile, premium_reference, settlement::paper_spx_close, execution::execution_snapshot, market::context::journal_ranks, auth::disclosure::live_disclosure, auth::disclosure::accept_disclosure,
        brand::open_project, brand::check_updates, update::install_update, gex::local_gex, preview, market::schwab_snapshot, market::benchmark_market, market::monitor::monitor_pair, auth::begin_login, auth::finish_login, auth::forget_login,
        auth::account_begin, auth::account_finish, auth::account_check, auth::portfolio::account_dashboard, auth::funding::set_live_funding, auth::account_forget, auth::ticket::review_vertical, auth::ticket::review_condor, auth::ticket::arm_entries, auth::ticket::disarm_entries, auth::ticket::send_vertical,
        auth::limits::pause_entries, auth::limits::set_limits, auth::manage::recovery::restore_orders, auth::manage::recovery::verify_cancellation, auth::manage::recovery::replace_live, auth::manage::manual_close, auth::manage::cancel_live, auth::manage::arm_live, auth::manage::package::arm_condor, auth::manage::disarm_live, auth::manage::monitor_status
    ]));
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    let app = app.invoke_handler(tauri::generate_handler![preview, market::schwab_snapshot]);
    app.run(tauri::generate_context!()).expect("Could not start thinkandwin");
}
