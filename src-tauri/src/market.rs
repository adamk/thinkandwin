// Read-only market data. No account endpoints. Journal samples are never used for pricing.
use chrono::{NaiveDate, Utc};
use chrono_tz::America::New_York;
use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
pub mod monitor;
pub(crate) mod context;

#[derive(Serialize, Debug, Clone)]
pub struct Quote {
    symbol: String,
    strike: u32,
    side: char,
    bid: f64,
    ask: f64,
    time: i64,
    delta: Option<f64>,
    #[serde(skip)]
    iv: Option<f64>,
    #[serde(skip)]
    observed_delta: Option<f64>,
    #[serde(skip)]
    gamma: Option<f64>,
    #[serde(rename = "bidSize")]
    bid_size: Option<u64>,
    #[serde(rename = "askSize")]
    ask_size: Option<u64>,
}

#[derive(Serialize, serde::Deserialize, Debug)]
struct Levels {
    time: i64,
    spot: f64,
    net: f64,
    positive: Option<f64>,
    negative: Option<f64>,
    unit: String,
}

#[derive(Serialize, Debug)]
pub struct Snapshot {
    targeted: bool,
    date: String,
    received: i64,
    quotes: Vec<Quote>,
    spot: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gex: Option<std::collections::BTreeMap<String, Levels>>,
}

fn quote(row: &Value, side: char, date: NaiveDate, strike: u32, now: i64) -> Option<Quote> {
    let symbol = format!("SPXW  {}{}{:08}", date.format("%y%m%d"), side, strike * 1000);
    let bid = row["bid"].as_f64()?;
    let ask = row["ask"].as_f64()?;
    let time = row["quoteTimeInLong"].as_i64()?;
    if row["symbol"].as_str()? != symbol
        || row["strikePrice"].as_f64()? != f64::from(strike)
        || row["putCall"] != (if side == 'P' { "PUT" } else { "CALL" })
        || row["settlementType"] != "P"
        || row["multiplier"].as_f64()? != 100.0
        || row["nonStandard"] != false || row["mini"] != false
        || row["daysToExpiration"].as_f64()? != 0.0
        || bid <= 0.0 || ask < bid || ask > 99999.0
        || !(0..=60_000).contains(&now.checked_sub(time)?)
    {
        return None;
    }
    let delta = row["delta"].as_f64().filter(|d| d.abs() <= 1.0 &&
        (if side == 'P' { *d < 0.0 } else { *d > 0.0 }));
    let size = |key: &str| row[key].as_f64()
        .filter(|n| n.fract() == 0. && (0.0..=1_000_000.).contains(n))
        .map(|n| n as u64);
    Some(Quote { symbol, strike, side, bid, ask, time, delta,
        observed_delta: delta,
        iv: row["volatility"].as_f64().filter(|x| *x > 0. && *x < 999.),
        gamma: row["gamma"].as_f64().filter(|x| (0.0..=1.).contains(x)),
        bid_size: size("bidSize"), ask_size: size("askSize") })
}

fn parse(data: &Value, date: NaiveDate, now: i64) -> Result<Snapshot, String> {
    if data["symbol"] != "$SPX" || data["status"] != "SUCCESS" || data["isDelayed"] != false {
        return Err("Expected an undelayed $SPX chain with explicit status.".into());
    }
    let mut quotes = Vec::new();
    let expiry = format!("{date}:0");
    for (key, side) in [("putExpDateMap", 'P'), ("callExpDateMap", 'C')] {
        let Some(map) = data[key].get(&expiry).and_then(Value::as_object) else { continue };
        for (key, rows) in map {
            let Ok(k) = key.parse::<f64>() else { continue };
            if !(1.0..=99999.0).contains(&k) || k.fract() != 0.0 { continue; }
            let Some(rows) = rows.as_array() else { continue };
            quotes.extend(rows.iter().filter_map(|q| quote(q, side, date, k as u32, now)));
        }
    }
    quotes.sort_by_key(|q| (q.strike, q.side));
    if quotes.windows(2).any(|p| p[0].symbol == p[1].symbol) {
        return Err("Duplicate SPXW series. Snapshot discarded.".into());
    }
    if quotes.is_empty() {
        return Err("No eligible same-day PM quotes within 60 seconds. Check market hours and data access.".into());
    }
    let spot = data["underlyingPrice"].as_f64().filter(|x| *x > 0.0);
    let mut gex = std::collections::BTreeMap::new();
    if crate::MANAGED {
        for key in ["SPX", "NDX"] {
            if let Ok(level) = serde_json::from_value::<Levels>(data["gex"][key].clone()) {
                if level.spot > 0.0 && level.time <= now && level.time > now.saturating_sub(120000) {
                    gex.insert(key.to_string(),level);
                }
            }
        }
    }
    Ok(Snapshot { targeted: false, date: date.to_string(), received: now, quotes, spot, gex: crate::MANAGED.then_some(gex) })
}

// Only normalized labels and numeric delays may cross IPC. An older managed
// adapter may return 429 for both upstream refusals and local cooldowns.
fn limit_details(headers: &reqwest::header::HeaderMap, managed: bool) -> (&'static str, u32) {
    let source = if managed {
        match headers.get("x-quote-limit-source").and_then(|v| v.to_str().ok()) {
            Some("cooldown") => "Local cooldown",
            Some("upstream") => "Schwab",
            _ => "Quote provider",
        }
    } else {
        "Schwab"
    };
    let retry = headers.get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|s| s.parse::<u32>().ok())
        .filter(|n| *n > 0)
        .unwrap_or(60);
    (source, retry)
}

#[cfg(test)]
fn limit_message(headers: &reqwest::header::HeaderMap, managed: bool) -> String {
    let (source, retry) = limit_details(headers, managed);
    format!("Rate limited. {source}. Retry in {retry} seconds.")
}

// A refusal on any market-data path pauses discretionary reads, including
// across webview reloads. Order validation and protective checks do not wait
// on the browsing timer. Never cache a quote or retry a rejected operation.
#[derive(Default)]
struct BrowsePause(Option<Instant>);
impl BrowsePause {
    fn record(&mut self, now: Instant, source: &str, seconds: u32) {
        let delay = if source == "Local cooldown" { seconds } else { seconds.max(60) };
        if let Some(end) = now.checked_add(Duration::from_secs(delay.into())) {
            self.0 = self.0.max(Some(end));
        }
    }
    fn check(&self, now: Instant) -> Result<(), String> {
        if let Some(wait) = self.0.and_then(|t| t.checked_duration_since(now)) {
            if !wait.is_zero() {
                let seconds = wait.as_secs() + u64::from(wait.subsec_nanos() != 0);
                return Err(format!("Rate limited. Local cooldown. Retry in {seconds} seconds."));
            }
        }
        Ok(())
    }
}
static BROWSE: Mutex<BrowsePause> = Mutex::new(BrowsePause(None));

fn record_limit(headers: &reqwest::header::HeaderMap) -> String {
    let (source, retry) = limit_details(headers, crate::MANAGED);
    BROWSE.lock().unwrap().record(Instant::now(), source, retry);
    format!("Rate limited. {source}. Retry in {retry} seconds.")
}

#[tauri::command]
pub async fn schwab_snapshot(strikes: Option<[u32; 4]>) -> Result<Snapshot, String> {
    BROWSE.lock().unwrap().check(Instant::now())?;
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    if let Some(strikes) = strikes {
        return monitor::condor_snapshot(strikes).await;
    }
    order_snapshot().await
}

pub async fn order_snapshot() -> Result<Snapshot, String> {
    snapshot(if crate::MANAGED { 24 } else { 12 }, true).await
}

async fn snapshot(timeout: u64, remember_for_trading: bool) -> Result<Snapshot, String> {
    let date = Utc::now().with_timezone(&New_York).date_naive();
    let mut response = if crate::MANAGED {
        #[cfg(all(target_os = "macos", feature = "managed-mac"))]
        { crate::managed::quotes(None, Duration::from_secs(timeout)).await? }
        #[cfg(not(all(target_os = "macos", feature = "managed-mac")))]
        unreachable!()
    } else {
        #[cfg(any(target_os = "macos", target_os = "linux", windows))]
        let token = crate::auth::access().await?;
        #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
        let token = std::env::var("THINKANDWIN_MARKET_TOKEN").ok()
            .filter(|v| !v.trim().is_empty())
            .ok_or("No dedicated market-data token. Simulation remains available.")?;
        let day = date.to_string();
        let client = crate::http::pooled(false).map_err(|_| "Market client unavailable")?;
        client.get("https://api.schwabapi.com/marketdata/v1/chains").timeout(Duration::from_secs(timeout))
            .query(&[("symbol", "$SPX"), ("contractType", "ALL"), ("strategy", "SINGLE"),
                     ("fromDate", day.as_str()), ("toDate", day.as_str())])
            .bearer_auth(token).send().await.map_err(|_| "Market request failed")?
    };
    match response.status().as_u16() {
        200 => (),
        401 | 403 => return Err("Check dedicated market-data authorization.".into()),
        409 if crate::MANAGED => return Err("Quote provider version mismatch.".into()),
        503 if crate::MANAGED => return Err("Quote provider temporarily unavailable. Retry in 30 seconds.".into()),
        502 if crate::MANAGED => return Err("Market feed disconnected or timed out.".into()),
        429 => return Err(record_limit(response.headers())),
        _ => return Err("Market data unavailable.".into()),
    }
    #[cfg(all(target_os = "macos", feature = "managed-mac"))]
    let supports_four = response.headers().get("x-condor-quotes").is_some_and(|v| v == "1");
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "Incomplete snapshot")? {
        if bytes.len() + chunk.len() > 16 * 1024 * 1024 {
            return Err("Snapshot exceeds the size limit.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let data: Value = serde_json::from_slice(&bytes).map_err(|_| "Unexpected market response")?;
    let now = Utc::now();
    if now.with_timezone(&New_York).date_naive() != date {
        return Err("Session date changed. Refresh again.".into());
    }
    let result = parse(&data, date, now.timestamp_millis())?;
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    if remember_for_trading {
        #[cfg(all(target_os = "macos", feature = "managed-mac"))]
        monitor::set_four_support(supports_four);
        monitor::remember(&result);
        context::remember(&result, &data);
    }
    Ok(result)
}

// This is a low-rate, READ-ONLY diagnostic: no order endpoints and no changes
// to the active quote monitor. It measures complete app-observed requests,
// including credential retrieval, network transfer and parsing, not fills.
// Do not treat the first pooled request as a fresh TCP/TLS handshake.
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
static BENCHMARK_GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn nearest_rank(sorted: &[u64], percentile: usize) -> Option<u64> {
    if sorted.is_empty() || !(1..=100).contains(&percentile) { return None; }
    let index = ((sorted.len() * percentile).div_ceil(100)).saturating_sub(1);
    sorted.get(index).copied()
}

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
#[tauri::command]
pub async fn benchmark_market() -> Result<Value, String> {
    use std::time::{Duration as StdDuration, Instant};
    let _lock = BENCHMARK_GATE.try_lock()
        .map_err(|_| "A read-only benchmark is already running.")?;
    // Never compete with a local Live order/exit monitor. This is intentionally
    // stricter than required for a read-only endpoint.
    if !crate::auth::market_benchmark_allowed() { return Err("Finish active Live monitoring before benchmarking.".into()); }
    let mut durations: Vec<u64> = Vec::new();
    let mut quote_ages: Vec<i64> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    let mut attempted = 0_u32;
    for index in 0..5 {
        if index > 0 { tokio::time::sleep(StdDuration::from_millis(1000)).await; }
        // Recheck between probes: do not continue benchmarking if Live becomes active.
        if !crate::auth::market_benchmark_allowed() {
            errors.push("Aborted: Live monitoring became active.".into());
            break;
        }
        if let Err(reason) = BROWSE.lock().unwrap().check(Instant::now()) {
            errors.push(reason);
            break;
        }
        attempted += 1;
        let start = Instant::now();
        match snapshot(12, false).await {
            Ok(result) => {
                durations.push(start.elapsed().as_millis().min(u128::from(u64::MAX)) as u64);
                if let Some(age) = result.quotes.iter()
                    .map(|q| result.received - q.time).max() {
                    quote_ages.push(age.max(0));
                }
            }
            Err(err) => {
                // Existing errors are sanitized; never include credentials or responses.
                let stop = err.contains("Rate limited") ||
                    err.contains("authorization") || err.contains("Sign in");
                errors.push(err);
                if stop { break; }
            }
        }
    }
    durations.sort_unstable();
    quote_ages.sort_unstable();
    let reported_age = quote_ages.iter().copied().max();
    Ok(serde_json::json!({
        "kind": "read-only-schwab-spxw-chain-v1",
        "attempted": attempted,
        "successes": durations.len(),
        "failures": attempted as usize - durations.len(),
        "medianMs": nearest_rank(&durations, 50),
        "p95Ms": nearest_rank(&durations, 95),
        "p99Ms": nearest_rank(&durations, 99),
        "firstResultIsNotColdTls": true,
        "oldestQuoteAgeMaxMs": reported_age,
        "errors": errors,
        "note": "End-to-end app-observed chain retrieval (auth lookup, transfer, JSON parsing). Small sample; P95/P99 are exploratory. No order or fill latency measured."
    }))
}

#[cfg(test)]
mod benchmark_tests {
    use super::nearest_rank;
    #[test]
    fn nearest_rank_reports_only_observed_samples() {
        assert_eq!(nearest_rank(&[], 50), None);
        assert_eq!(nearest_rank(&[12, 20, 30, 40, 50], 50), Some(30));
        assert_eq!(nearest_rank(&[12, 20, 30, 40, 50], 95), Some(50));
        assert_eq!(nearest_rank(&[12, 20, 30, 40, 50], 99), Some(50));
        assert_eq!(nearest_rank(&[12], 0), None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn limit_metadata_is_numeric_and_source_is_trusted_only_for_managed_requests() {
        let mut headers = reqwest::header::HeaderMap::new();
        assert_eq!(limit_message(&headers, true), "Rate limited. Quote provider. Retry in 60 seconds.");
        headers.insert("retry-after", "17".parse().unwrap());
        headers.insert("x-quote-limit-source", "cooldown".parse().unwrap());
        assert_eq!(limit_message(&headers, true), "Rate limited. Local cooldown. Retry in 17 seconds.");
        assert_eq!(limit_message(&headers, false), "Rate limited. Schwab. Retry in 17 seconds.");
        headers.insert("x-quote-limit-source", "upstream".parse().unwrap());
        headers.insert("retry-after", "123".parse().unwrap());
        assert_eq!(limit_message(&headers, true), "Rate limited. Schwab. Retry in 123 seconds.");
        headers.insert("x-quote-limit-source", "secret".parse().unwrap());
        for invalid in ["0", "-1", "1.5", "4294967296", "secret"] {
            headers.insert("retry-after", invalid.parse().unwrap());
            assert_eq!(limit_message(&headers, true), "Rate limited. Quote provider. Retry in 60 seconds.");
        }
    }

    #[test]
    fn browsing_pause_honors_the_longest_deadline_and_seconds_remaining() {
        let now = Instant::now();
        let mut pause = BrowsePause::default();
        pause.record(now, "Local cooldown", 7);
        assert!(pause.check(now + Duration::from_secs(7)).is_ok());
        pause.record(now, "Schwab", 1);
        assert!(pause.check(now + Duration::from_millis(59999)).unwrap_err().contains("in 1 seconds"));
        pause.record(now, "Schwab", 98);
        pause.record(now, "Local cooldown", 3);
        assert!(pause.check(now + Duration::from_secs(97)).is_err());
        assert!(pause.check(now + Duration::from_secs(98)).is_ok());
    }

    #[test]
    fn filters_series_and_rejects_ambiguity() {
        let date = NaiveDate::from_ymd_opt(2026, 12, 16).unwrap();
        let now = 1797436800000_i64;
        let row = json!({"symbol":"SPXW  261216P06800000","strikePrice":6800,
            "putCall":"PUT","bid":1.0,"ask":1.1,"quoteTimeInLong":now,
            "multiplier":100,"settlementType":"P","daysToExpiration":0,
            "nonStandard":false,"mini":false});
        let mut data = json!({"status":"SUCCESS","symbol":"$SPX","isDelayed":false,
            "putExpDateMap":{"2026-12-16:0":{"6800.0":[row.clone()]}}});
        assert_eq!(parse(&data,date,now).unwrap().quotes.len(),1);
        data["underlyingPrice"] = json!(6825.0);
        data["putExpDateMap"]["2026-12-16:0"]["6800.0"][0]["delta"] = json!(-0.15);
        let level=serde_json::json!({"time":now,"spot":6801,"net":-500,"positive":6900,"negative":6740,"unit":"test"});
        data["gex"]=serde_json::json!({"SPX":level,"NDX":level});
        data["gex"]["NDX"]["time"]=serde_json::json!(now-120000);
        let snapshot = parse(&data,date,now).unwrap();
        assert_eq!(snapshot.gex.is_some(),crate::MANAGED);
        if let Some(levels)=&snapshot.gex {
            assert_eq!(levels.len(),1);
            assert_eq!(levels["SPX"].negative,Some(6740.0));
        }
        assert_eq!(snapshot.spot,Some(6825.0));
        assert_eq!(snapshot.quotes[0].delta,Some(-0.15));
        data["putExpDateMap"]["2026-12-16:0"]["6800.0"][0]["delta"] = json!(0.15);
        assert_eq!(parse(&data,date,now).unwrap().quotes[0].delta,None);
        assert!(parse(&data,date,now+60001).is_err());
        assert!(parse(&data,date,now-1).is_err());
        for (key,value) in [("symbol",json!("SPX   261216P06800000")),
            ("settlementType",json!("A")), ("ask",json!(0.1)), ("mini",Value::Null)] {
            let mut bad = row.clone();
            bad[key] = value;
            assert!(quote(&bad,'P',date,6800,now).is_none());
        }
        data["isDelayed"] = json!(true);
        assert!(parse(&data,date,now).is_err());
        data["isDelayed"] = json!(false);
        data["putExpDateMap"]["2026-12-16:0"]["6800.0"] = json!([row.clone(),row]);
        assert!(parse(&data,date,now).is_err());
    }
}
