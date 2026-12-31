// Isolated, GET-only Alpaca index-options market-data adapter.
// The native store never returns keys to the webview. No order routes.
pub mod keys;
use chrono::{DateTime, Utc};
use chrono_tz::America::New_York;
use keys::credentials;
use reqwest::{redirect::Policy, Client};
use serde_json::{json, Value};
use std::{collections::HashSet, sync::OnceLock, time::Duration};

const CHAIN_URL: &str = "https://data.alpaca.markets/v1beta1/options/snapshots/SPX";
const SNAPSHOTS_URL: &str = "https://data.alpaca.markets/v1beta1/options/snapshots";
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const MAX_CHAIN_PAGES: usize = 12;
const MAX_ROWS: usize = 6_000;

fn http() -> Result<Client, String> {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = CLIENT.get() {
        return Ok(c.clone());
    }
    let c = Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "Alpaca market-data transport unavailable")?;
    Ok(CLIENT.get_or_init(|| c).clone())
}
// Serialise credential changes with complete requests, including all pages.
fn exclusive() -> Result<tokio::sync::MutexGuard<'static, ()>, String> {
    static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    BUSY.try_lock()
        .map_err(|_| "Alpaca is busy. Wait for the current request to finish.".into())
}
fn diagnostic(code: u16) -> String {
    let hint = match code {
        401 => "Authentication rejected. Check the paper key pair.",
        403 => "Access denied. Check the key pair and index options or feed access.",
        429 => "Rate limited. Wait before checking again.",
        500..=599 => "Market data service unavailable.",
        _ => "Market data request rejected.",
    };
    format!("Alpaca HTTP {code}. {hint}")
}
fn sensitive(value: &str) -> Result<reqwest::header::HeaderValue, String> {
    let mut header = reqwest::header::HeaderValue::from_str(value)
        .map_err(|_| "Invalid Alpaca credential format.")?;
    header.set_sensitive(true);
    Ok(header)
}
fn probe_result(body: &Value, code: &str) -> Result<bool, String> {
    let contracts = body
        .get("snapshots")
        .and_then(Value::as_object)
        .ok_or("Missing Alpaca snapshots.")?;
    if contracts.is_empty() {
        return Ok(false);
    }
    if contracts.len() != 1
        || !contracts
            .iter()
            .all(|(s, row)| symbol_ok(s, code) && row.is_object())
    {
        return Err("Unexpected SPXW response.".into());
    }
    Ok(true)
}
#[tauri::command]
pub async fn alpaca_check_feed(feed: String) -> Result<bool, String> {
    let feed = feed_name(&feed)?;
    let _guard = exclusive()?;
    let auth = credentials().await?;
    let date = today();
    let body = get_json(
        CHAIN_URL,
        &[
            ("feed", feed),
            ("expiration_date", &date),
            ("root_symbol", "SPXW"),
            ("limit", "1"),
        ],
        &auth,
    )
    .await?;
    probe_result(&body, &exp_code(&date))
}
fn feed_name(feed: &str) -> Result<&str, String> {
    match feed {
        "opra" | "indicative" => Ok(feed),
        _ => Err("Choose OPRA or indicative feed explicitly".into()),
    }
}
fn today() -> String {
    Utc::now()
        .with_timezone(&New_York)
        .format("%Y-%m-%d")
        .to_string()
}
fn exp_code(date: &str) -> String {
    date[2..].replace('-', "")
}
fn symbol_ok(symbol: &str, code: &str) -> bool {
    let b = symbol.as_bytes();
    b.len() == 19
        && &b[0..4] == b"SPXW"
        && &b[4..10] == code.as_bytes()
        && matches!(b[10], b'P' | b'C')
        && b[11..].iter().all(u8::is_ascii_digit)
}
fn valid_pair(short: &str, long: &str, code: &str) -> bool {
    symbol_ok(short, code)
        && symbol_ok(long, code)
        && short != long
        && short.as_bytes()[10] == long.as_bytes()[10]
}
fn amount(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str()?.parse().ok())
}
fn size(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_str()?.parse::<u64>().ok())
}
fn parse_quote(symbol: &str, raw: &Value, feed: &str, code: &str) -> Option<Value> {
    if !symbol_ok(symbol, code) {
        return None;
    }
    let q = raw.get("latestQuote").or_else(|| raw.get("latest_quote"))?;
    let bid = amount(q.get("bp").or_else(|| q.get("bid_price"))?)?;
    let ask = amount(q.get("ap").or_else(|| q.get("ask_price"))?)?;
    let quote_time = q.get("t").or_else(|| q.get("timestamp"))?.as_str()?;
    let millis = DateTime::parse_from_rfc3339(quote_time)
        .ok()?
        .timestamp_millis();
    if !(bid.is_finite() && ask.is_finite()) || bid < 0.0 || ask < bid || ask > 100_000.0 {
        return None;
    }
    let side = symbol.as_bytes()[10] as char;
    let strike = symbol[11..].parse::<u64>().ok()? as f64 / 1000.0;
    let delta = raw
        .get("greeks")
        .and_then(|g| g.get("delta"))
        .and_then(amount)
        .filter(|d| {
            d.is_finite()
                && d.abs() <= 1.0
                && ((side == 'P' && *d < 0.0) || (side == 'C' && *d > 0.0))
        });
    let bid_size = q.get("bs").or_else(|| q.get("bid_size")).and_then(size);
    let ask_size = q.get("as").or_else(|| q.get("ask_size")).and_then(size);
    Some(
        json!({"symbol":symbol,"expirationCode":code,"side":side.to_string(),
        "strike":strike,"underlying":"SPX","root":"SPXW","bid":bid,"ask":ask,
        "bidSize":bid_size,"askSize":ask_size,"delta":delta,"time":millis,"feed":feed}),
    )
}
fn response_snapshot(date: &str, feed: &str, rows: Vec<Value>, pages: usize) -> Value {
    let now = Utc::now().to_rfc3339();
    json!({"broker":"alpaca","kind":"thinkandwin-Alpaca-readonly-v1", "date":date,
        "expirationCode":exp_code(date),"capturedAt":now,
        "spot":null,"spotTime":null,
        "source":{"provider":"Alpaca","feedRequested":feed,"feedVerifiedIndependently":false,
                  "pages":pages,"targetedContracts":false,"fetchedAt":now},
        "warnings":[if feed == "opra" {
            "OPRA explicitly requested. Account entitlement and consolidated-feed quality are not independently certified; complex-order fills remain unverified."
        } else {"Indicative quotes are delayed/modified, reference-only, and ineligible for simulated fills."}],
        "rows":rows})
}
async fn get_json(
    url: &str,
    params: &[(&str, &str)],
    auth: &(String, String),
) -> Result<Value, String> {
    // URL is only ever one of two fixed https://data.alpaca.markets GET paths.
    if ![CHAIN_URL, SNAPSHOTS_URL].contains(&url) {
        return Err("Unsupported read-only path".into());
    }
    let mut response = http()?
        .get(url)
        .header("APCA-API-KEY-ID", sensitive(&auth.0)?)
        .header("APCA-API-SECRET-KEY", sensitive(&auth.1)?)
        .header("Accept", "application/json")
        .query(params)
        .send()
        .await
        .map_err(|_| "Alpaca market-data GET failed")?;
    if !response.status().is_success() {
        let code = response.status().as_u16();
        return Err(diagnostic(code));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Incomplete Alpaca market response")?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err("Alpaca market response exceeded 8 MiB".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "Malformed Alpaca market response".into())
}

#[tauri::command]
pub async fn alpaca_chain(feed: String) -> Result<Value, String> {
    let feed = feed_name(&feed)?;
    let date = today();
    let code = exp_code(&date);
    let _guard = exclusive()?;
    let auth = credentials().await?;
    let mut page_token: Option<String> = None;
    let mut tokens = HashSet::new();
    let mut contracts = HashSet::new();
    let mut rows = Vec::new();
    for page in 0..MAX_CHAIN_PAGES {
        let mut params = vec![
            ("feed", feed),
            ("expiration_date", date.as_str()),
            ("root_symbol", "SPXW"),
            ("limit", "1000"),
        ];
        if let Some(t) = page_token.as_deref() {
            params.push(("page_token", t));
        }
        let body = get_json(CHAIN_URL, &params, &auth).await?;
        let snapshots = body
            .get("snapshots")
            .and_then(Value::as_object)
            .ok_or("Missing snapshots in Alpaca chain response")?;
        for (symbol, raw) in snapshots {
            if !symbol_ok(symbol, &code) {
                continue;
            }
            if !contracts.insert(symbol.to_string()) {
                return Err("Duplicate SPXW symbol across pages".into());
            }
            if let Some(row) = parse_quote(symbol, raw, feed, &code) {
                rows.push(row);
            }
            if contracts.len() > MAX_ROWS {
                return Err("SPXW chain exceeds configured row safety limit".into());
            }
        }
        let next = body
            .get("next_page_token")
            .and_then(Value::as_str)
            .filter(|x| !x.is_empty());
        if let Some(next) = next {
            if !tokens.insert(next.to_string()) {
                return Err("Alpaca pagination loop".into());
            }
            page_token = Some(next.to_string());
        } else {
            if rows.is_empty() {
                return Err("No eligible same-day SPXW quotes returned".into());
            }
            if date != today() {
                return Err("Eastern date changed during chain retrieval".into());
            }
            return Ok(response_snapshot(&date, feed, rows, page + 1));
        }
    }
    Err("Alpaca chain exceeded pagination limit; refused partial market data".into())
}

// Keep in sync with ui/alpaca/market.mjs. Only a targeted response
// represents a proposed pair. A chain may contain unrelated older rows.
fn synchronized_pair(rows: &[Value], now: i64) -> bool {
    let [first, second] = rows else { return false };
    let (Some(a), Some(b)) = (first["time"].as_i64(), second["time"].as_i64()) else {
        return false;
    };
    a <= now && b <= now && now.abs_diff(a.min(b)) < 15_000 && a.abs_diff(b) <= 1_500
}

#[tauri::command]
pub async fn alpaca_pair(short: String, long: String, feed: String) -> Result<Value, String> {
    let feed = feed_name(&feed)?;
    let date = today();
    let code = exp_code(&date);
    if !valid_pair(&short, &long, &code) {
        return Err("Expected two distinct same-day SPXW call or put contracts".into());
    }
    let _guard = exclusive()?;
    let auth = credentials().await?;
    let symbol_list = format!("{short},{long}");
    let body = get_json(
        SNAPSHOTS_URL,
        &[("symbols", &symbol_list), ("feed", feed), ("limit", "100")],
        &auth,
    )
    .await?;
    if body
        .get("next_page_token")
        .and_then(Value::as_str)
        .is_some_and(|x| !x.is_empty())
    {
        return Err("Unexpected pagination on two-contract snapshot".into());
    }
    let values = body
        .get("snapshots")
        .and_then(Value::as_object)
        .ok_or("Missing requested pair quotes")?;
    if values.len() != 2 || !values.contains_key(&short) || !values.contains_key(&long) {
        return Err("Alpaca did not return exactly the requested SPXW pair".into());
    }
    let mut rows = Vec::with_capacity(2);
    for symbol in [&short, &long] {
        rows.push(
            parse_quote(symbol, &values[symbol], feed, &code)
                .ok_or("Invalid bid/ask/time data for requested SPXW pair")?,
        );
    }
    if date != today() {
        return Err("Eastern date changed during pair retrieval".into());
    }
    if !synchronized_pair(&rows, Utc::now().timestamp_millis()) {
        return Err(
            "Alpaca pair unavailable. Quotes must be under 15s old and within 1.5s of each other."
                .into(),
        );
    }
    let mut snapshot = response_snapshot(&date, feed, rows, 1);
    snapshot["source"]["targetedContracts"] = json!(true);
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn targeted_pairs_require_fresh_synchronized_timestamps() {
        let valid =
            |a: i64, b: i64| synchronized_pair(&[json!({"time":a}), json!({"time":b})], 20_000);
        assert!(valid(5_001, 6_501));
        assert!(valid(20_000, 18_500));
        assert!(!valid(5_000, 5_000));
        assert!(!valid(20_001, 20_000));
        assert!(!valid(18_499, 20_000));
        assert!(!valid(19_000, 6_000));
        assert!(!synchronized_pair(
            &[json!({"time":19_000}), json!({})],
            20_000
        ));
        assert!(!synchronized_pair(&[], 20_000));
    }

    #[test]
    fn probe_distinguishes_empty_wrong_and_expected_contracts() {
        let result = |body: Value| probe_result(&body, "261220");
        assert_eq!(result(json!({"snapshots":{}})), Ok(false));
        assert_eq!(
            result(json!({"snapshots":{"SPXW261220P06900000":{}}})),
            Ok(true)
        );
        for invalid in [
            json!({}),
            json!({"snapshots":{"SPXW261221P06900000":{}}}),
            json!({"snapshots":{"SPXW261220P06900000":null}}),
            json!({"snapshots":{"SPXW261220P06900000":{},"SPXW261220P06910000":{}}}),
        ] {
            assert!(result(invalid).is_err());
        }
    }
    #[test]
    fn private_headers_and_safe_diagnostics() {
        let header = sensitive("mock-value").unwrap();
        assert!(header.is_sensitive());
        assert!(!format!("{header:?}").contains("mock-value"));
        assert!(!sensitive("mock-value\n")
            .unwrap_err()
            .contains("mock-value"));
        assert!(diagnostic(401).contains("Authentication"));
        assert!(diagnostic(403).contains("Access denied"));
        assert!(diagnostic(429).contains("Rate limited"));
        assert!(diagnostic(503).contains("unavailable"));
    }
    #[test]
    fn credential_changes_and_quotes_cannot_overlap() {
        let first = exclusive().unwrap();
        assert!(exclusive().is_err());
        drop(first);
        assert!(exclusive().is_ok());
    }

    #[test]
    fn rejects_invalid_pair_identity_and_expiry() {
        assert!(valid_pair(
            "SPXW261220P06900000",
            "SPXW261220P06890000",
            "261220"
        ));
        assert!(!valid_pair(
            "SPXW261220P06900000",
            "SPXW261220C06890000",
            "261220"
        ));
        assert!(!valid_pair(
            "SPXW261220P06900000",
            "SPXW261221P06890000",
            "261220"
        ));
        assert!(!valid_pair(
            "SPXW261220P06900000",
            "SPXW261220P06900000",
            "261220"
        ));
        assert!(!symbol_ok("SPX  261220P06900000", "261220"));
        assert!(feed_name("synthetic").is_err());
    }
    #[test]
    fn keeps_missing_greeks_missing_and_rejects_crossed_books() {
        let quote = json!({"latestQuote":{"bp":1.2,"ap":1.3,"bs":10,"as":10,
            "t":"2026-12-20T16:00:00Z"}});
        let s = "SPXW261220P06900000";
        let row = parse_quote(s, &quote, "opra", "261220").unwrap();
        assert!(row["delta"].is_null());
        assert_eq!(row["bidSize"], 10);
        let crossed = json!({"latestQuote":{"bp":1.5,"ap":1.4,"t":"2026-12-20T16:00:00Z"}});
        assert!(parse_quote(s, &crossed, "opra", "261220").is_none());
    }
}

// A separate webview keeps the simulation out of Schwab's ticket, journal
// and monitor lifecycle. No navigation or secondary popups are needed.
pub const LABEL: &str = "alpaca-paper";

// One window, two fixed IPC identities. Never navigate the Schwab webview
// to another broker's page, or accept a destination from JavaScript.
static SWITCH: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
const BUSY: &str = "Switch already in progress";
const MONITOR: &str = "Schwab monitoring active";
const DISPLAY: &str = "Could not switch broker view";

fn idle(status: &Value) -> bool {
    ["armed", "busy", "tracking", "waiting"]
        .iter()
        .all(|field| status[*field] == false)
}

fn activate(target: &tauri::Webview, previous: &tauri::Webview) -> Result<(), String> {
    // Always make the destination available before hiding the current view.
    if target.show().and_then(|_| target.set_focus()).and_then(|_| previous.hide()).is_err() {
        if previous.show().is_ok() {
            let _ = target.hide();
            let _ = previous.set_focus();
        }
        return Err(DISPLAY.into());
    }
    Ok(())
}

#[tauri::command]
pub async fn focus_main_window(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let _guard = SWITCH.try_lock().map_err(|_| BUSY)?;
    let main = app.get_webview("main").ok_or(DISPLAY)?;
    if let Some(paper) = app.get_webview(LABEL) {
        activate(&main, &paper)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn open_alpaca_paper(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::{webview::WebviewBuilder, Manager, PhysicalPosition, WebviewUrl};
    let _guard = SWITCH.try_lock().map_err(|_| BUSY)?;
    if !idle(&crate::auth::manage::monitor_status()) {
        return Err(MONITOR.into());
    }
    let main = app.get_webview("main").ok_or(DISPLAY)?;
    let window = main.window();
    let paper = if let Some(view) = app.get_webview(LABEL) {
        view
    } else {
        let size = main.size().map_err(|_| DISPLAY)?;
        if size.width == 0 || size.height == 0 {
            return Err(DISPLAY.into());
        }
        let builder = WebviewBuilder::new(LABEL, WebviewUrl::App("alpaca/index.html".into()))
            .auto_resize()
            .on_navigation(|url| {
                url.path() == "/alpaca/index.html"
                    && (url.scheme() == "tauri" && url.host_str() == Some("localhost")
                        || matches!(url.scheme(), "http" | "https")
                            && url.host_str() == Some("tauri.localhost"))
            });
        window.add_child(builder, PhysicalPosition::new(0, 0), size).map_err(|_| DISPLAY)?
    };
    if !idle(&crate::auth::manage::monitor_status()) {
        activate(&main, &paper)?;
        return Err(MONITOR.into());
    }
    activate(&paper, &main)
}

#[test]
fn switch_requires_explicitly_idle_schwab_monitors() {
    let ready = json!({"armed":false,"busy":false,"tracking":false,"waiting":false});
    assert!(idle(&ready));
    for field in ["armed", "busy", "tracking", "waiting"] {
        for value in [json!(true), json!(null), json!(0)] {
            let mut status = ready.clone();
            status[field] = value;
            assert!(!idle(&status));
        }
    }
    assert!(!idle(&json!({})));
}
