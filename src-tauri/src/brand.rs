use tauri::{
    menu::{Menu, MenuItem, MenuItemKind},
    Manager,
};

pub fn menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(main)) = menu.items()?.first() {
        if matches!(main.items()?.first(), Some(MenuItemKind::Predefined(_))) {
            main.remove_at(0)?;
            main.insert(
                &MenuItem::with_id(app, "fox-about", "About thinkandwin", true, None::<&str>)?,
                0,
            )?;
        }
    }
    Ok(menu)
}

pub fn handle(app: &tauri::AppHandle, event: tauri::menu::MenuEvent) {
    if event.id().as_ref() == "fox-about" {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
            let _ = window.eval("document.getElementById('aboutApp')?.showModal()");
        }
    }
}

#[tauri::command]
pub fn open_project(site: String) -> Result<(), String> {
    let url = match site.as_str() {
        "website" => "https://foxchasetrading.com/",
        "github" => "https://github.com/adamk/thinkandwin",
        _ => return Err("Unknown destination".into()),
    };
    std::process::Command::new("/usr/bin/open")
        .env_clear()
        .arg(url)
        .status()
        .ok()
        .filter(|s| s.success())
        .map(|_| ())
        .ok_or_else(|| "Open the link in your browser.".into())
}
