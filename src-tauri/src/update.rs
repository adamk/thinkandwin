use std::time::Duration;
use tauri_plugin_updater::UpdaterExt;
static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
const FAILED: &str = "Update unavailable or verification failed. Check releases and retry.";

fn asset(version: &str) -> Result<String, String> {
    let v = semver::Version::parse(version).map_err(|_| FAILED)?;
    let current = semver::Version::parse(env!("CARGO_PKG_VERSION")).map_err(|_| FAILED)?;
    if !v.cmp_precedence(&current).is_gt()
        || (current.pre.is_empty() && !v.pre.is_empty())
        || !v.build.is_empty()
    {
        return Err(FAILED.into());
    }
    let name = if cfg!(all(windows, target_arch = "x86_64")) {
        "thinkandwin-windows-x64-setup.exe"
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "thinkandwin-macos-arm64.app.tar.gz"
    } else {
        return Err(FAILED.into());
    };
    Ok(format!(
        "https://github.com/adamk/thinkandwin/releases/download/v{v}/{name}"
    ))
}

#[tauri::command]
pub async fn install_update(app: tauri::AppHandle, version: String) -> Result<(), String> {
    let _once = INSTALL
        .try_lock()
        .map_err(|_| "Update already in progress.")?;
    #[cfg(all(target_os = "macos", feature = "managed-mac"))]
    if crate::MANAGED { return crate::managed::install(version).await; }
    drop(crate::auth::update_guard()?);
    let url = asset(&version)?;
    if crate::brand::check_updates()
        .await
        .map_err(|_| FAILED)?
        .as_ref()
        != Some(&version)
    {
        return Err("Release changed. Check for updates again.".into());
    }
    let sig_url = format!("{url}.sig");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|_| FAILED)?;
    let sig = fetch(&client, &sig_url, 8192).await?;
    let signature = std::str::from_utf8(&sig).map_err(|_| FAILED)?.trim();
    let updater = app
        .updater_builder()
        .endpoints(vec![sig_url.parse().map_err(|_| FAILED)?])
        .map_err(|_| FAILED)?
        .build()
        .map_err(|_| FAILED)?;
    let update = updater
        .restore_update(serde_json::json!({"version":version,"url":url,"signature":signature}))
        .map_err(|_| FAILED)?
        .ok_or(FAILED)?;
    let bytes = fetch(&client, &url, 128 * 1024 * 1024).await?;
    update.verify(&bytes).map_err(|_| FAILED)?;
    // Do not hold the account lock during network I/O. Recheck and hold through restart.
    let _guard = crate::auth::update_guard()?;
    update
        .install(&bytes)
        .map_err(|_| "Installation failed. Check permissions or use View releases.")?;
    app.restart()
}

async fn fetch(client: &reqwest::Client, url: &str, max: usize) -> Result<Vec<u8>, String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| FAILED)?;
    if response.url().scheme() != "https" {
        return Err(FAILED.into());
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| FAILED)? {
        if chunk.len() > max - data.len() {
            return Err(FAILED.into());
        }
        data.extend_from_slice(&chunk);
    }
    if data.is_empty() {
        return Err(FAILED.into());
    }
    Ok(data)
}

#[test]
fn only_newer_fixed_release_paths() {
    for v in [
        "../evil",
        "1.0.0/other",
        "0.0.1",
        env!("CARGO_PKG_VERSION"),
        "99.0.0+build",
    ] {
        assert!(asset(v).is_err());
    }
    if cfg!(target_os = "linux") {
        assert!(asset("99.0.0").is_err());
        return;
    }
    assert!(asset("99.0.0")
        .unwrap()
        .starts_with("https://github.com/adamk/thinkandwin/releases/download/v99.0.0/"));
}
