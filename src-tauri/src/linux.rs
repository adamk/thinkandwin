// Keep one state path per user, including when launched as an AppImage.
use std::{
    fs, io,
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

fn state_in(home: &Path) -> io::Result<PathBuf> {
    if !home.is_absolute() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let dir = home.join(".local/state/app.thinkandwin.desktop");
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)?;
    let meta = fs::symlink_metadata(&dir)?;
    if !meta.is_dir() || meta.mode() & 0o077 != 0 || meta.uid() != fs::metadata(home)?.uid() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(dir)
}

pub fn state_dir() -> io::Result<PathBuf> {
    let home = std::env::var_os("HOME").ok_or(io::ErrorKind::NotFound)?;
    state_in(Path::new(&home))
}

// Launch the external browser without a shell, bundled libraries or broker secrets.
fn browser(url: &str) -> Result<Command, String> {
    if !url.starts_with("https://") || url.chars().any(char::is_control) {
        return Err("Invalid browser destination.".into());
    }
    let mut cmd = Command::new("/usr/bin/xdg-open");
    cmd.env_clear().env("PATH", "/usr/local/bin:/usr/bin:/bin");
    for key in [
        "HOME",
        "USER",
        "LANG",
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XAUTHORITY",
        "DBUS_SESSION_BUS_ADDRESS",
        "XDG_RUNTIME_DIR",
        "XDG_CURRENT_DESKTOP",
        "XDG_SESSION_TYPE",
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_DATA_DIRS",
    ] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    cmd.arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Ok(cmd)
}

pub fn open_url(url: &str) -> Result<(), String> {
    // Some handlers keep xdg-open alive until the entire browser exits.
    // Allow fast launcher errors to surface without holding the sign-in lock.
    use std::sync::mpsc::{sync_channel, RecvTimeoutError};
    const FAILED: &str = "Check xdg-utils and your default browser.";
    let mut child = browser(url)?.spawn().map_err(|_| FAILED)?;
    let (tx, rx) = sync_channel(1);
    std::thread::Builder::new()
        .name("external-browser".into())
        .spawn(move || {
            let _ = tx.send(child.wait().is_ok_and(|status| status.success()));
        })
        .map_err(|_| FAILED)?;
    match rx.recv_timeout(std::time::Duration::from_millis(200)) {
        Ok(true) | Err(RecvTimeoutError::Timeout) => Ok(()),
        _ => Err(FAILED.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    #[test]
    fn browser_passes_one_https_argument() {
        let url = "https://example.org/authorize?state=abc&code=123";
        let cmd = browser(url).unwrap();
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), [url]);
        assert!(browser("file:///tmp").is_err());
        assert!(browser("https://example.org/\n").is_err());
    }

    #[test]
    fn private_directory_and_lock() {
        let home = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        assert!(state_in(Path::new("relative")).is_err());
        let dir = state_in(&home).unwrap();
        let path = dir.join("live.lock");
        let one = fs::File::create(&path).unwrap();
        one.try_lock().unwrap();
        assert!(fs::File::open(&path).unwrap().try_lock().is_err());
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(state_in(&home).is_err());
        fs::remove_dir_all(&dir).unwrap();
        symlink(&home, &dir).unwrap();
        assert!(state_in(&home).is_err());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    #[ignore = "requires a disposable Secret Service session"]
    fn secret_service_round_trip() {
        let id = uuid::Uuid::new_v4().to_string();
        let entry = || keyring::Entry::new("app.thinkandwin.test", &id).unwrap();
        assert!(matches!(
            entry().get_password(),
            Err(keyring::Error::NoEntry)
        ));
        let fixture = "x".repeat(8192);
        entry().set_password(&fixture).unwrap();
        assert_eq!(entry().get_password().unwrap(), fixture);
        entry().set_password("changed").unwrap();
        assert_eq!(entry().get_password().unwrap(), "changed");
        entry().delete_credential().unwrap();
        assert!(matches!(
            entry().get_password(),
            Err(keyring::Error::NoEntry)
        ));
    }
}
