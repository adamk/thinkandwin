// Read-only market data. No account endpoints or quote cache.
use chrono::{NaiveDate, Utc};
use chrono_tz::America::New_York;
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

#[cfg(any(target_os = "macos", windows))]
pub mod monitor;

#[derive(Serialize, Debug, Clone)]
pub struct Quote {
    symbol: String,
    strike: u32,
    side: char,
    bid: f64,
    ask: f64,
    time: i64,
    delta: Option<f64>,
    #[serde(rename = "bidSize")]
    bid_size: Option<u64>,
    #[serde(rename = "askSize")]
    ask_size: Option<u64>,
}

#[derive(Serialize, Debug)]
pub struct Snapshot {
    date: String,
    received: i64,
    quotes: Vec<Quote>,
    spot: Option<f64>,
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
    Ok(Snapshot { date: date.to_string(), received: now, quotes, spot })
}

#[tauri::command]
pub async fn schwab_snapshot() -> Result<Snapshot, String> {
    snapshot(12).await
}

async fn snapshot(timeout: u64) -> Result<Snapshot, String> {
    #[cfg(any(target_os = "macos", windows))]
    let token = crate::auth::access().await?;
    #[cfg(not(any(target_os = "macos", windows)))]
    let token = std::env::var("THINKANDWIN_MARKET_TOKEN").ok()
        .filter(|v| !v.trim().is_empty())
        .ok_or("No dedicated market-data token. Simulation remains available.")?;
    let date = Utc::now().with_timezone(&New_York).date_naive();
    let day = date.to_string();
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(timeout)).build().map_err(|_| "Market client unavailable")?;
    let mut response = client.get("https://api.schwabapi.com/marketdata/v1/chains")
        .query(&[("symbol", "$SPX"), ("contractType", "ALL"), ("strategy", "SINGLE"),
                 ("fromDate", day.as_str()), ("toDate", day.as_str())])
        .bearer_auth(token).send().await.map_err(|_| "Market request failed")?;
    match response.status().as_u16() {
        200 => (),
        401 | 403 => return Err("Check dedicated market-data authorization.".into()),
        429 => return Err("Rate limited. Wait before refreshing.".into()),
        _ => return Err("Market data unavailable.".into()),
    }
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
    #[cfg(any(target_os = "macos", windows))]
    monitor::remember(&result);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
        let snapshot = parse(&data,date,now).unwrap();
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
