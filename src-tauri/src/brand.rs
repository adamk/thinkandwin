use tauri::{
    menu::{Menu, MenuItem, MenuItemKind},
    Manager,
};

pub fn menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    #[cfg(windows)]
    for entry in menu.items()? {
        if let MenuItemKind::Submenu(sub) = entry {
            if sub.text()?.replace('&', "") == "Help" {
                sub.append(&MenuItem::with_id(
                    app,
                    "fox-about",
                    "About Foxchase Trader",
                    true,
                    None::<&str>,
                )?)?;
            }
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(MenuItemKind::Submenu(main)) = menu.items()?.first() {
        if matches!(main.items()?.first(), Some(MenuItemKind::Predefined(_))) {
            main.remove_at(0)?;
            main.insert(
                &MenuItem::with_id(app, "fox-about", "About Foxchase Trader", true, None::<&str>)?,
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
    open_url(url)
}

#[cfg(windows)]
pub fn open_url(url: &str) -> Result<(), String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    if !url.starts_with("https://") || url.contains('\0') {
        return Err("Invalid browser destination.".into());
    }
    let target: Vec<u16> = url.encode_utf16().chain([0]).collect();
    // Pass the URL as one UTF-16 argument to the default handler, without a shell command line.
    let result = unsafe {
        ShellExecuteW(
            null_mut(),
            null(),
            target.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        return Err("Cannot open the default browser.".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn open_url(url: &str) -> Result<(), String> {
    std::process::Command::new("/usr/bin/open")
        .env_clear()
        .arg(url)
        .status()
        .ok()
        .filter(|s| s.success())
        .map(|_| ())
        .ok_or_else(|| "Open the link in your browser.".into())
}
