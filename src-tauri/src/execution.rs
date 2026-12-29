// A best-effort local observer. Only the writer thread touches the analytics log.
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::OpenOptions,
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicI64, AtomicU64, Ordering::Relaxed},
        mpsc::{sync_channel, SyncSender},
        OnceLock,
    },
    time::Instant,
};
use uuid::Uuid;

static CLOCK: OnceLock<(Instant, String)> = OnceLock::new();
static QUEUE: OnceLock<SyncSender<Event>> = OnceLock::new();
static LOST: AtomicU64 = AtomicU64::new(0);
static API: AtomicI64 = AtomicI64::new(0);
static ERROR: AtomicI64 = AtomicI64::new(0);
static TIMEOUT: AtomicI64 = AtomicI64::new(0);
static CONNECT: AtomicI64 = AtomicI64::new(0);
static MONITOR: AtomicI64 = AtomicI64::new(0);
static MONITOR_ERROR: AtomicI64 = AtomicI64::new(0);
static QUOTE: AtomicI64 = AtomicI64::new(0);
pub fn quote_seen(at: i64) {
    QUOTE.store(at, Relaxed);
}
pub fn monitor(ok: bool) {
    (if ok { &MONITOR } else { &MONITOR_ERROR }).store(Utc::now().timestamp_millis(), Relaxed);
}
pub fn api(reply: &Result<reqwest::Response, reqwest::Error>) {
    let at = Utc::now().timestamp_millis();
    match reply {
        Ok(r) if r.status().is_success() => API.store(at, Relaxed),
        Err(e) => {
            ERROR.store(at, Relaxed);
            if e.is_timeout() {
                TIMEOUT.store(at, Relaxed);
            }
            if e.is_connect() {
                CONNECT.store(at, Relaxed);
            }
        }
        _ => ERROR.store(at, Relaxed),
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Stamp {
    wall: i64,
    tick: u64,
    run: String,
}
impl Stamp {
    pub fn now() -> Self {
        let (start, run) = CLOCK.get_or_init(|| (Instant::now(), Uuid::new_v4().to_string()));
        Self {
            wall: Utc::now().timestamp_millis(),
            tick: start.elapsed().as_millis() as u64,
            run: run.clone(),
        }
    }
}
#[derive(Clone, Copy, Serialize, Deserialize)]
pub struct Market {
    bid: f64,
    ask: f64,
    oldest: i64,
}
impl Market {
    pub(crate) fn package(bid:i64,ask:i64,oldest:i64)->Self {
        Self {bid:bid as f64/100.,ask:ask as f64/100.,oldest}
    }
    pub fn from_chain(chain: &Value, short: &str, long: &str) -> Option<Self> {
        let rows = chain["quotes"].as_array()?;
        let leg = |symbol: &str| rows.iter().find(|v| v["symbol"] == symbol);
        let (s, l) = (leg(short)?, leg(long)?);
        let bid = s["bid"].as_f64()? - l["ask"].as_f64()?;
        let ask = s["ask"].as_f64()? - l["bid"].as_f64()?;
        (bid.is_finite() && ask.is_finite() && ask >= bid).then_some(Self {
            bid,
            ask,
            oldest: s["time"].as_i64()?.min(l["time"].as_i64()?),
        })
    }
}
#[derive(Serialize, Deserialize)]
struct Event {
    id: String,
    at: Stamp,
    data: Value,
}
fn emit(id: &str, at: Stamp, data: Value) {
    if Uuid::parse_str(id).is_err() || id.len() != 36 {
        return;
    }
    if QUEUE.get().is_none_or(|q| {
        q.try_send(Event {
            id: id.into(),
            at,
            data,
        })
        .is_err()
    }) {
        LOST.fetch_add(1, Relaxed);
    }
}
pub fn dispatch(
    id: &str,
    start: Stamp,
    kind: &str,
    limit: Option<i64>,
    market: Option<Market>,
    max_age: i64,
    context: Option<Value>,
) {
    let at = Stamp::now();
    let market = market.filter(|m| (0..max_age).contains(&(at.wall - m.oldest)));
    if let Some(book) = market {
        quote_seen(book.oldest);
    }
    emit(
        id,
        at,
        json!({"event":"dispatch","context":context,"submitted":start,"kind":kind,"limit":limit.map(|v|v as f64/100.),"market":market}),
    );
}
pub fn reply(id: &str, r: &Result<reqwest::Response, reqwest::Error>) {
    let at = Stamp::now();
    api(r);
    let data = match r {
        Ok(v) => json!({"event":"http","code":v.status().as_u16()}),
        Err(e) => {
            json!({"event":"transport","reason":if e.is_timeout(){"timeout"}else if e.is_connect(){"connection"}else{"unconfirmed"}})
        }
    };
    emit(id, at, data)
}
pub fn observed(id: &str, state: &str, filled: Option<f64>, price: Option<f64>, complete: bool, context:Option<Value>) {
    monitor(true);
    emit(
        id,
        Stamp::now(),
        json!({"event":"state","context":context,"status":state,"filled":filled,"price":price,"complete":complete}),
    );
}
fn dir() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let root = PathBuf::from(std::env::var_os("HOME")?)
        .join("Library/Application Support/app.thinkandwin.desktop");
    #[cfg(windows)]
    let root = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("app.thinkandwin.desktop");
    #[cfg(target_os = "linux")]
    let root = crate::linux::state_dir().ok()?;
    Some(root.join(crate::broker::Broker::Schwab.namespace().executions))
}
pub fn init() {
    let (tx, rx) = sync_channel::<Event>(256);
    if QUEUE.set(tx).is_err() {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("execution-observer".into())
        .spawn(move || {
            let Some(dir) = dir() else { return };
            let mut last = HashMap::new();
            let mut options = OpenOptions::new();
            options.create(true).append(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            for event in rx {
                // A changing observation timestamp does not make a new fill.
                let mut state = event.data.clone();
                if let Some(obj) = state.as_object_mut() { obj.remove("context"); }
                if state["event"] == "state" && last.get(&event.id) == Some(&state) {
                    continue;
                }
                let record = serde_json::to_string(&event).ok().map(|mut s| {
                    s.push('\n');
                    s
                });
                let saved = record.is_some_and(|s| {
                    std::fs::create_dir_all(&dir)
                        .and_then(|_| options.open(dir.join(format!("{}.jsonl", event.id))))
                        .and_then(|mut f| f.write_all(s.as_bytes()))
                        .is_ok()
                });
                if saved && event.data["event"] == "state" {
                    last.insert(event.id, state);
                } else if !saved {
                    LOST.fetch_add(1, Relaxed);
                }
            }
        });
}
#[tauri::command]
pub async fn execution_snapshot() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(||{
        let dir=dir().ok_or("Analytics directory unavailable")?;
        let mut records=Vec::new();
        match std::fs::read_dir(dir){
            Ok(entries)=>for entry in entries{
                let path=entry.map_err(|_|"Analytics read error")?.path();
                if path.extension().and_then(|s|s.to_str())!=Some("jsonl"){continue}
                let f=std::fs::File::open(&path).map_err(|_|"Analytics read error")?;
                let mut events=Vec::new();
                for line in BufReader::new(f).lines(){
                    let line=line.map_err(|_|"Analytics read error")?;
                    if let Ok(event)=serde_json::from_str::<Event>(&line){events.push(event);}
                }
                if !events.is_empty(){records.push(events);}
            },
            Err(e) if e.kind()==std::io::ErrorKind::NotFound=>(),
            Err(_)=>return Err("Analytics directory unavailable")
        }
        Ok(json!({"records":records,"api":API.load(Relaxed),"error":ERROR.load(Relaxed),"timeout":TIMEOUT.load(Relaxed),"connect":CONNECT.load(Relaxed),"monitor":MONITOR.load(Relaxed),"monitorError":MONITOR_ERROR.load(Relaxed),"quote":QUOTE.load(Relaxed),"lost":LOST.load(Relaxed)}))
    }).await.map_err(|_|"Analytics unavailable".to_string())?.map_err(str::to_string)
}
