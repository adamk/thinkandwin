// Isolated, GET-only Alpaca index-options market-data adapter.
// Credential input is native process environment for this developer preview;
// no secret or API response body is ever passed to the webview. No order routes.
use chrono::{DateTime, Utc};
use chrono_tz::America::New_York;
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
fn credentials() -> Result<(String, String), String> {
    let read = |name| {
        std::env::var(name)
            .ok()
            .filter(|s| !s.is_empty() && s.len() <= 512 && s.bytes().all(|c| c.is_ascii_graphic()))
    };
    Ok((
        read("ALPACA_KEY_ID").ok_or("Set ALPACA_KEY_ID in the native app process environment")?,
        read("ALPACA_SECRET_KEY")
            .ok_or("Set ALPACA_SECRET_KEY in the native app process environment")?,
    ))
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
        .header("APCA-API-KEY-ID", auth.0.as_str())
        .header("APCA-API-SECRET-KEY", auth.1.as_str())
        .header("Accept", "application/json")
        .query(params)
        .send()
        .await
        .map_err(|_| "Alpaca market-data GET failed")?;
    if !response.status().is_success() {
        let code = response.status().as_u16();
        return Err(format!(
            "Alpaca market-data GET returned HTTP {code} (check credentials, feed and rate limits)"
        ));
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
    let auth = credentials()?;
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

#[tauri::command]
pub async fn alpaca_pair(short: String, long: String, feed: String) -> Result<Value, String> {
    let feed = feed_name(&feed)?;
    let date = today();
    let code = exp_code(&date);
    if !valid_pair(&short, &long, &code) {
        return Err("Expected two distinct same-day SPXW call or put contracts".into());
    }
    let auth = credentials()?;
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
    let mut snapshot = response_snapshot(&date, feed, rows, 1);
    snapshot["source"]["targetedContracts"] = json!(true);
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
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

#[tauri::command]
pub async fn open_alpaca_paper(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
    if let Some(window) = app.get_webview_window(LABEL) {
        window
            .unminimize()
            .map_err(|_| "Cannot restore Alpaca Paper")?;
        return window
            .set_focus()
            .map_err(|_| "Cannot focus Alpaca Paper".into());
    }
    WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("alpaca/index.html".into()))
        .title("thinkandwin · Alpaca Local Paper · Simulated only")
        .inner_size(1100., 820.)
        .min_inner_size(520., 540.)
        .on_navigation(|url| {
            url.path() == "/alpaca/index.html"
                && (url.scheme() == "tauri" && url.host_str() == Some("localhost")
                    || matches!(url.scheme(), "http" | "https")
                        && url.host_str() == Some("tauri.localhost"))
        })
        .build()
        .map_err(|_| "Unable to open Alpaca Paper")?;
    Ok(())
}
