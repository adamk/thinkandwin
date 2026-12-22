// Keep validated instrument identities only. Never reuse a price to confirm an exit.
use super::{Quote, Snapshot};
use chrono::{NaiveDate, Utc};
use chrono_tz::America::New_York;
use serde::Serialize;
use serde_json::Value;
use std::{
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

const AGE: i64 = 5000;
const SKEW: u64 = 1500;
const REQUEST: u64 = 4000;
const INVALID: &str = "Unconfirmed option pair. Check data access and contract symbols.";
const STALE: &str = "Quotes stale or out of sync.";
const NETWORK: &str = "Market feed disconnected or timed out.";
type Contract = (String, u32, char);
static SERIES: Mutex<Vec<Contract>> = Mutex::new(Vec::new());
pub(super) fn remember(s: &Snapshot) {
    *SERIES.lock().unwrap() = s
        .quotes
        .iter()
        .map(|q| (q.symbol.clone(), q.strike, q.side))
        .collect();
}
fn contracts(short: &str, long: &str, date: NaiveDate) -> Option<[Contract; 2]> {
    let series = SERIES.lock().unwrap();
    let find = |id: &str| series.iter().find(|c| c.0 == id).cloned();
    let (a, b) = (find(short)?, find(long)?);
    (a.2 == b.2
        && short.starts_with(&format!("SPXW  {}", date.format("%y%m%d")))
        && long.starts_with(&format!("SPXW  {}", date.format("%y%m%d")))
        && if a.2 == 'P' { a.1 > b.1 } else { a.1 < b.1 })
    .then_some([a, b])
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pair {
    date: String,
    pub received: i64,
    pub oldest: i64,
    pub request_ms: u64,
    pub source: &'static str,
    quotes: Vec<Quote>,
}
// A future stream must pass this same complete-pair boundary. No partial book,
// stale leg, or callback may authorize an order.
fn validate(
    date: NaiveDate,
    ids: [&str; 2],
    quotes: Vec<Quote>,
    now: i64,
    elapsed: u64,
    source: &'static str,
) -> Result<Pair, String> {
    if elapsed >= REQUEST {
        return Err(NETWORK.into());
    }
    let [a, b] = quotes.as_slice() else {
        return Err(INVALID.into());
    };
    if [a.symbol.as_str(), b.symbol.as_str()] != ids
        || a.side != b.side
        || (if a.side == 'P' {
            a.strike <= b.strike
        } else {
            a.strike >= b.strike
        })
        || quotes.iter().any(|q| {
            q.bid <= 0.
                || q.ask < q.bid
                || q.ask > 99999.
                || [q.ask, q.bid]
                    .iter()
                    .any(|x| !x.is_finite() || (x * 100. - (x * 100.).round()).abs() > 1e-7)
        })
    {
        return Err(INVALID.into());
    }
    let oldest = a.time.min(b.time);
    if a.time.max(b.time) > now
        || now.saturating_sub(oldest) >= AGE
        || a.time.abs_diff(b.time) > SKEW
    {
        return Err(STALE.into());
    }
    Ok(Pair {
        date: date.to_string(),
        received: now,
        oldest,
        request_ms: elapsed,
        source,
        quotes,
    })
}

fn decode(data: &Value, contracts: &[Contract; 2]) -> Result<Vec<Quote>, String> {
    if data.as_object().map(|m| m.len()) != Some(2) {
        return Err(INVALID.into());
    }
    contracts
        .iter()
        .map(|(symbol, strike, side)| {
            let row = &data[symbol.as_str()];
            if row["assetMainType"] != "OPTION"
                || row["symbol"] != *symbol
                || row["realtime"] != true
            {
                return Err(INVALID.into());
            }
            let q = &row["quote"];
            Ok(Quote {
                symbol: symbol.clone(),
                strike: *strike,
                side: *side,
                time: q["quoteTime"].as_i64().ok_or(INVALID)?,
                bid: q["bidPrice"].as_f64().ok_or(INVALID)?,
                ask: q["askPrice"].as_f64().ok_or(INVALID)?,
                bid_size: q["bidSize"].as_u64(),
                ask_size: q["askSize"].as_u64(),
                delta: None,
            })
        })
        .collect()
}

async fn direct(contracts: &[Contract; 2]) -> Result<reqwest::Response, String> {
    static RETRY: Mutex<Option<Instant>> = Mutex::new(None);
    if let Some(wait) = RETRY.lock().unwrap().and_then(|at| at.checked_duration_since(Instant::now())) {
        let seconds = wait.as_secs() + u64::from(wait.subsec_nanos() > 0);
        return Err(format!("Rate limited. Local cooldown. Retry in {} seconds.", seconds.max(1)));
    }
    static HTTP: OnceLock<reqwest::Client> = OnceLock::new();
    if HTTP.get().is_none() {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_millis(REQUEST))
            .build()
            .map_err(|_| NETWORK)?;
        let _ = HTTP.set(client);
    }
    let symbols = format!("{},{}", contracts[0].0, contracts[1].0);
    let token = crate::auth::access()
        .await
        .map_err(|_| "Check market-data sign-in.")?;
    let response = HTTP
        .get()
        .ok_or(NETWORK)?
        .get("https://api.schwabapi.com/marketdata/v1/quotes")
        .query(&[("symbols", symbols.as_str()), ("fields", "quote")])
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| NETWORK)
        .map_err(String::from)?;
    if response.status().as_u16() == 429 {
        let wait = response
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok()?.parse::<u64>().ok())
            .unwrap_or(60)
            .max(1);
        *RETRY.lock().unwrap() = Instant::now().checked_add(Duration::from_secs(wait));
    }
    Ok(response)
}

async fn request(contracts: &[Contract; 2]) -> Result<Vec<Quote>, String> {
    let mut response = if crate::MANAGED {
        #[cfg(all(target_os = "macos", feature = "managed-mac"))]
        {
            let symbols = format!("{},{}",contracts[0].0,contracts[1].0);
            crate::managed::quotes(Some(symbols),Duration::from_millis(REQUEST)).await?
        }
        #[cfg(not(all(target_os = "macos", feature = "managed-mac")))]
        unreachable!()
    } else { direct(contracts).await? };
    match response.status().as_u16() {
        200 => (),
        401 | 403 => return Err("Check market-data authorization.".into()),
        429 => return Err(super::limit_message(response.headers(), crate::MANAGED)),
        409 if crate::MANAGED => return Err("Quote provider version mismatch.".into()),
        503 if crate::MANAGED => (),
        _ => return Err(NETWORK.into()),
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if bytes.len() + chunk.len() > 131072 {
            return Err(INVALID.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if response.status().as_u16() == 503 {
        let error = serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null);
        return Err(match error["reason"].as_str() {
            Some("renewal") => "Waiting for provider authorization renewal.",
            Some("authorization") => "Quote provider rejected authorization.",
            Some("timeout") => "Two-contract quote request timed out.",
            Some("connection") => "Quote provider connection lost.",
            Some("upstream") => "Quote provider returned a server error.",
            Some("invalid") => "Incomplete or invalid two-contract response.",
            _ => "Quote provider temporarily unavailable.",
        }.into());
    }
    decode(
        &serde_json::from_slice(&bytes).map_err(|_| INVALID)?,
        contracts,
    )
}

#[tauri::command]
pub async fn monitor_pair(short: String, long: String) -> Result<Pair, String> {
    let start = Instant::now();
    let date = Utc::now().with_timezone(&New_York).date_naive();
    let ids = [short.as_str(), long.as_str()];
    let eligible = contracts(&short, &long, date);

    let (quotes, source) = if let Some(c) = eligible {
        (request(&c).await?, "Two contracts")
    } else {
        // Re-establish instrument metadata after a process restart.
        let chain = super::snapshot(4, true)
            .await
            .map_err(|_| "Pair lookup failed. Check quote source.")?;
        let mut quotes = Vec::new();
        for id in ids {
            quotes.push(
                chain
                    .quotes
                    .iter()
                    .find(|q| q.symbol == id)
                    .cloned()
                    .ok_or(INVALID)?,
            );
        }
        (quotes, "Chain")
    };
    let now = Utc::now();
    if now.with_timezone(&New_York).date_naive() != date {
        return Err(INVALID.into());
    }
    validate(
        date,
        ids,
        quotes,
        now.timestamp_millis(),
        start.elapsed().as_millis() as u64,
        source,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn pair() -> [Contract; 2] {
        [
            ("SPXW  261216P06900000".into(), 6900, 'P'),
            ("SPXW  261216P06890000".into(), 6890, 'P'),
        ]
    }
    fn fixture() -> Value {
        let mut data = json!({});
        for (symbol, _, _) in pair() {
            data[&symbol] = json!({"symbol":symbol,"assetMainType":"OPTION","realtime":true,
                "quote":{"quoteTime":10000,"bidPrice":1.05,"askPrice":1.10,"bidSize":2,"askSize":4}});
        }
        data
    }
    fn check(data: &Value, now: i64, elapsed: u64) -> Result<Pair, String> {
        let ids = pair();
        let date = NaiveDate::from_ymd_opt(2026, 12, 16).unwrap();
        validate(
            date,
            [&ids[0].0, &ids[1].0],
            decode(data, &ids)?,
            now,
            elapsed,
            "Fixture",
        )
    }
    #[test]
    fn contract_identity_and_realtime_are_mandatory() {
        let symbol = &pair()[0].0;
        for (key, value) in [
            ("symbol", json!("OTHER")),
            ("assetMainType", json!("EQUITY")),
            ("realtime", json!(false)),
            ("realtime", Value::Null),
        ] {
            let mut data = fixture();
            data[symbol][key] = value;
            assert!(check(&data, 10100, 100).is_err());
        }
        let mut data = fixture();
        data[symbol]["quote"]["askPrice"] = json!(0.95);
        assert!(check(&data, 10100, 100).is_err());
        data.as_object_mut().unwrap().remove(symbol);
        assert!(check(&data, 10100, 100).is_err());
    }
    #[test]
    fn latency_age_skew_and_timeout_are_independent() {
        let mut data = fixture();
        assert!(check(&data, 9999, 1).is_err());
        assert!(check(&data, 14999, 3999).is_ok());
        assert!(check(&data, 15000, 1).is_err());
        assert!(check(&data, 10010, 4000).is_err());
        let symbol = &pair()[1].0;
        data[symbol]["quote"]["quoteTime"] = json!(11500);
        let p = check(&data, 11625, 125).unwrap();
        assert_eq!((p.oldest, p.received, p.request_ms), (10000, 11625, 125));
        assert_eq!(p.quotes[0].bid_size, Some(2));
        data[symbol]["quote"]["quoteTime"] = json!(11501);
        assert!(check(&data, 11625, 125).is_err());
    }
}
