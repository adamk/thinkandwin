// Optional macOS distribution interface. Both adapters are fixed signed
// bundle resources. Neither their location nor transport comes from the UI.
use std::{
    io::{BufRead, BufReader},
    os::unix::{fs::FileTypeExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::OnceLock,
    time::Duration,
};

static SOCKET: OnceLock<PathBuf> = OnceLock::new();
const INSTALLED: &str = "/Applications/thinkandwin.app/Contents/MacOS/thinkandwin";
const FAILED: &str = "Market feed disconnected or timed out.";

fn adapter(name: &str) -> Option<Command> {
    let resources = std::env::current_exe()
        .ok()?
        .parent()?
        .parent()?
        .join("Resources");
    let script = resources.join(name);
    if !script.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let mut cmd = Command::new("/bin/sh");
    cmd.arg(script).current_dir(resources).env_clear();
    if name == "provider" {
        for key in ["HOME", "SSH_AUTH_SOCK"] {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
    }
    Some(cmd)
}

pub fn start() -> Option<Child> {
    let mut child = adapter("provider")?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut line = String::new();
    let mut reader = BufReader::new(child.stdout.take()?);
    if reader.read_line(&mut line).is_ok() {
        let path = PathBuf::from(line.trim());
        if path.is_absolute()
            && path
                .symlink_metadata()
                .is_ok_and(|m| m.file_type().is_socket())
        {
            let _ = SOCKET.set(path);
        }
    }
    Some(child)
}

pub async fn quotes(
    symbols: Option<String>,
    timeout: Duration,
) -> Result<reqwest::Response, String> {
    let socket = SOCKET.get().ok_or(FAILED)?;
    request(socket, symbols, timeout).await
}
async fn request(
    socket: &PathBuf,
    symbols: Option<String>,
    timeout: Duration,
) -> Result<reqwest::Response, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .unix_socket(socket.clone())
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .map_err(|_| FAILED)?;
    let request = match symbols {
        Some(ids) => {
            let url = match ids.split(',').count() {
                2 => "http://localhost/pair",
                4 => "http://localhost/condor",
                _ => return Err(FAILED.into()),
            };
            client.get(url).header("X-Contracts", ids)
        }
        None => client.get("http://localhost/spxw"),
    };
    request.send().await.map_err(|_| FAILED.into())
}

fn updater(args: &[&str]) -> Result<String, ()> {
    if std::env::current_exe().ok().as_deref() != Some(Path::new(INSTALLED)) {
        return Err(());
    }
    let app = Path::new(INSTALLED).ancestors().nth(3).ok_or(())?;
    let resources = app.join("Contents/Resources");
    for name in ["updater", "local_update.py"] {
        if !resources.join(name).symlink_metadata().is_ok_and(|m| m.is_file()) {
            return Err(());
        }
    }
    let output = Command::new("/opt/homebrew/bin/python3")
        .env_clear()
        .current_dir(&resources)
        .args(["-IB", "-c", include_str!("managed_slot.py")])
        .arg(app)
        .arg(option_env!("MANAGED_VERSION").ok_or(())?)
        .args(args)
        .output()
        .map_err(|_| ())?;
    if !output.status.success() {
        return Err(());
    }
    String::from_utf8(output.stdout).map_err(|_| ())
}

pub fn launch() {
    if updater(&["launch"]).as_deref() == Ok("installed\n") {
        let _ = Command::new(INSTALLED)
            .args(std::env::args_os().skip(1))
            .exec();
        std::process::exit(1);
    }
}

pub async fn check() -> Result<Option<String>, ()> {
    tauri::async_runtime::spawn_blocking(|| {
        let result = updater(&["check"])?;
        let version = result.trim();
        if version.is_empty() {
            return Ok(None);
        }
        semver::Version::parse(version).map_err(|_| ())?;
        Ok(Some(version.to_owned()))
    })
    .await
    .map_err(|_| ())?
}

pub async fn install(version: String) -> Result<(), String> {
    if check().await.map_err(|_| "Update unavailable.")? != Some(version.clone()) {
        return Err("Update changed. Check again.".into());
    }
    let _guard = crate::auth::update_guard()?;
    if updater(&["apply", &version]).as_deref() != Ok("installed\n") {
        return Err("Update was not installed. Check again.".into());
    }
    let _ = Command::new(INSTALLED).exec();
    Err("Reopen the application to finish updating.".into())
}

#[cfg(test)]
#[test]
fn missing_provider_never_uses_direct_credentials() {
    tauri::async_runtime::block_on(async {
        assert_eq!(crate::market::schwab_snapshot(None).await.unwrap_err(), FAILED);
        assert_eq!(
            quotes(Some("A,B".into()), Duration::from_secs(4))
                .await
                .unwrap_err(),
            FAILED
        );
        assert!(crate::auth::access().await.is_err());
    });
}

#[test]
fn socket_routes_only_exact_contracts_and_no_account_headers() {
    use std::io::Write;
    use std::os::unix::net::UnixListener;
    let path = PathBuf::from(format!("/tmp/{}.sock", uuid::Uuid::new_v4()));
    let listener = UnixListener::bind(&path).unwrap();
    let worker = std::thread::spawn(move || {
        for route in ["spxw", "pair", "condor"] {
            let (mut stream, _) = listener.accept().unwrap();
            let lines = BufReader::new(&stream)
                .lines()
                .map(Result::unwrap)
                .take_while(|l| !l.is_empty())
                .collect::<Vec<_>>();
            assert_eq!(lines[0], format!("GET /{route} HTTP/1.1"));
            let headers = lines[1..].join("\n").to_lowercase();
            assert!(headers.contains("host: localhost"));
            assert!(!headers.contains("authorization"));
            let contracts = headers.lines().find_map(|l| l.strip_prefix("x-contracts: "));
            assert_eq!(contracts, match route {
                "pair" => Some("a,b"),
                "condor" => Some("a,b,c,d"),
                _ => None,
            });
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
                .unwrap();
        }
    });
    tauri::async_runtime::block_on(async {
        for ids in [None, Some("A,B".into()), Some("A,B,C,D".into())] {
            assert_eq!(
                request(&path, ids, Duration::from_secs(4))
                    .await
                    .unwrap()
                    .status(),
                200
            );
        }
    });
    worker.join().unwrap();
    std::fs::remove_file(path).unwrap();
}

// An optional aggregate benchmark bound to this particular signed build.
// There is no network access, runtime path argument or writable fallback.
pub fn premium_reference() -> Result<Option<String>, ()> {
    let Some(pin) = option_env!("PREMIUM_REFERENCE_SHA256") else {
        return Ok(None);
    };
    let exe = std::env::current_exe().map_err(|_| ())?;
    let path = exe.parent().and_then(Path::parent).ok_or(())?
        .join("Resources").join("premium-reference.json");
    read_premium(&path, pin).map(Some)
}

fn read_premium(path: &Path, pin: &str) -> Result<String, ()> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    const MAX_BYTES: u64 = 1024 * 1024;
    let meta = path.symlink_metadata().map_err(|_| ())?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_BYTES {
        return Err(());
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path).map_err(|_| ())?
        .take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|_| ())?;
    let actual = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect::<String>();
    if bytes.len() as u64 != meta.len() || actual != pin {
        return Err(());
    }
    String::from_utf8(bytes).map_err(|_| ())
}

#[test]
fn premium_resource_is_optional_bounded_and_pinned() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("sample");
    let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    assert!(read_premium(&path, hash).is_err());
    std::fs::write(&path, b"abc").unwrap();
    assert_eq!(read_premium(&path, hash).unwrap(), "abc");
    let link = dir.join("alias");
    std::os::unix::fs::symlink(&path, &link).unwrap();
    assert!(read_premium(&link, hash).is_err());
    std::fs::write(&path, b"abd").unwrap();
    assert!(read_premium(&path, hash).is_err());
    std::fs::write(&path, vec![0u8; 1024 * 1024 + 1]).unwrap();
    assert!(read_premium(&path, hash).is_err());
    std::fs::remove_dir_all(dir).unwrap();
}
