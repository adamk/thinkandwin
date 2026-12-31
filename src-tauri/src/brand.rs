#[cfg(target_os = "linux")]
pub use crate::linux::open_url;
use tauri::{
    menu::{Menu, MenuItem, MenuItemKind},
    Manager,
};

pub fn menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    let back = MenuItem::with_id(app, "return-schwab", "Show Schwab", true, Some("CmdOrCtrl+Shift+S"))?;
    #[cfg(any(windows, target_os = "linux"))]
    for entry in menu.items()? {
        if let MenuItemKind::Submenu(sub) = entry {
            if sub.text()?.replace('&', "") == "Help" {
                sub.append(&back)?;
                sub.append(&MenuItem::with_id(
                    app,
                    "fox-about",
                    "About thinkandwin",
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
            main.insert(&back, 0)?;
            main.insert(
                &MenuItem::with_id(app, "fox-about", "About thinkandwin", true, None::<&str>)?,
                0,
            )?;
        }
    }
    Ok(menu)
}

pub fn handle(app: &tauri::AppHandle, event: tauri::menu::MenuEvent) {
    let about = event.id().as_ref() == "fox-about";
    if about || event.id().as_ref() == "return-schwab" {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if crate::alpaca::focus_main_window(app.clone()).await.is_err() {
                return;
            }
            if let Some(main) = app.get_webview("main") {
                let _ = main.window().show();
                let _ = main.window().set_focus();
                if about {
                    let _ = main.eval("document.getElementById('aboutApp')?.showModal()");
                }
            }
        });
    }
}

#[tauri::command]
pub fn open_project(site: String) -> Result<(), String> {
    let url = match site.as_str() {
        "website" => "https://foxchasetrading.com/",
        "releases" => "https://github.com/adamk/thinkandwin/releases",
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

fn newer_release(data: &serde_json::Value, installed: &str, asset: &str) -> Result<Option<String>, ()> {
    let current = semver::Version::parse(installed).map_err(|_| ())?;
    let newest = data.as_array().ok_or(())?.iter().filter_map(|row| {
        if row["draft"] != false || !row["assets"].as_array()?.iter().any(|a|
            a["name"] == asset && a["state"] == "uploaded" && a["size"].as_u64().unwrap_or(0)>0
        ) { return None; }
        let v = semver::Version::parse(row["tag_name"].as_str()?.strip_prefix('v')?).ok()?;
        if current.pre.is_empty() && !v.pre.is_empty() { return None; }
        Some(v)
    }).max().ok_or(())?;
    Ok(newest.cmp_precedence(&current).is_gt().then(||newest.to_string()))
}

#[tauri::command]
pub async fn check_updates() -> Result<Option<String>, ()> {
    #[cfg(all(target_os = "macos", feature = "managed-mac"))]
    if crate::MANAGED { return crate::managed::check().await; }
    let asset = if cfg!(all(windows,target_arch="x86_64")) {
        "thinkandwin-windows-x64-setup.exe"
    } else if cfg!(all(target_os="macos",target_arch="aarch64")) {
        "thinkandwin-macos-arm64.zip"
    } else {return Err(());};
    let data = reqwest::Client::builder()
        .user_agent("thinkandwin-Update-Check")
        .timeout(std::time::Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build().map_err(|_| ())?
        .get("https://api.github.com/repos/adamk/thinkandwin/releases?per_page=50")
        .send().await.map_err(|_| ())?.error_for_status().map_err(|_| ())?
        .json::<serde_json::Value>().await.map_err(|_| ())?;
    newer_release(&data,env!("CARGO_PKG_VERSION"),asset)
}

#[test]
fn checks_compatible_uploaded_releases_in_semver_order() {
    let release=|tag:&str,draft:bool,asset:&str|serde_json::json!({"tag_name":tag,"draft":draft,"assets":[{"name":asset,"state":"uploaded","size":5}]});
    let data=serde_json::json!([release("v1.0.0",true,"mac"),release("v0.1.0-beta.10",false,"mac"),
        release("v0.1.0-beta.9",false,"mac"),release("v1.0.0",false,"win"),release("v0.0.9",false,"mac")]);
    assert_eq!(newer_release(&data,"0.1.0-beta.4","mac").unwrap().as_deref(),Some("0.1.0-beta.10"));
    assert_eq!(newer_release(&data,"0.1.0-beta.10","mac"),Ok(None));
    assert_eq!(newer_release(&data,"0.0.9","mac"),Ok(None));
    assert_eq!(newer_release(&data,"0.1.0-beta.4","win").unwrap().as_deref(),Some("1.0.0"));
    assert!(newer_release(&data,"0.1.0","unknown").is_err());
}
