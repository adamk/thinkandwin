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

const FOUR_INVALID: &str = "Incomplete or invalid four-contract response.";

#[cfg(all(target_os = "macos", feature = "managed-mac"))]
static FOUR_SUPPORT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(all(target_os = "macos", feature = "managed-mac"))]
pub(super) fn set_four_support(enabled: bool) {
    FOUR_SUPPORT.store(enabled, std::sync::atomic::Ordering::Release);
}

fn symbol_list(contracts: &[Contract]) -> String {
    contracts.iter().map(|c| c.0.as_str()).collect::<Vec<_>>().join(",")
}

// Use only identities from a validated same-day PM chain. Caller-supplied
// strikes are selectors, never URLs, symbols, dates or contract metadata.
fn select_four(
    strikes: [u32; 4],
    date: NaiveDate,
    series: &[Contract],
    supported: bool,
) -> Result<Option<Vec<Contract>>, String> {
    if strikes[0] == 0 || strikes[3] > 99999 || strikes.windows(2).any(|w| w[0] >= w[1]) {
        return Err(FOUR_INVALID.into());
    }
    if !supported {
        return Ok(None);
    }
    let mut selected = Vec::with_capacity(4);
    for (i, k) in strikes.into_iter().enumerate() {
        let side = if i < 2 { 'P' } else { 'C' };
        let id = format!("SPXW  {}{}{:08}", date.format("%y%m%d"), side, k * 1000);
        let mut rows = series.iter().filter(|c| c.0 == id);
        let Some(row) = rows.next() else { return Ok(None) };
        if rows.next().is_some() || row.1 != k || row.2 != side {
            return Err(FOUR_INVALID.into());
        }
        selected.push(row.clone());
    }
    Ok(Some(selected))
}

pub(super) async fn condor_snapshot(strikes: [u32; 4]) -> Result<Snapshot, String> {
    let date = Utc::now().with_timezone(&New_York).date_naive();
    #[cfg(all(target_os = "macos", feature = "managed-mac"))]
    let supported = FOUR_SUPPORT.load(std::sync::atomic::Ordering::Acquire);
    #[cfg(not(all(target_os = "macos", feature = "managed-mac")))]
    let supported = true;
    let selected = select_four(strikes, date, &SERIES.lock().unwrap(), supported)?;
    let Some(ids) = selected else {
        // Discovery is the entire poll. Do not follow it with a second request.
        return super::order_snapshot().await;
    };
    let start = Instant::now();
    let quotes = tokio::time::timeout(Duration::from_millis(REQUEST), request(&ids))
        .await.map_err(|_| NETWORK)?
        .map_err(|e| if e == INVALID { FOUR_INVALID.to_string() } else { e })?;
    let now = Utc::now();
    if now.with_timezone(&New_York).date_naive() != date || start.elapsed().as_millis() >= u128::from(REQUEST) {
        return Err(NETWORK.into());
    }
    // Entry and Paper consumers check all timestamps together at use time,
    // including the oldest age, future timestamps and the inter-leg gap.
    super::context::targeted(&quotes);
    Ok(Snapshot {
        targeted: true, date: date.to_string(), received: now.timestamp_millis(),
        quotes, spot: None, gex: None,
    })
}

fn decode(data: &Value, contracts: &[Contract]) -> Result<Vec<Quote>, String> {
    if data.as_object().map(|m| m.len()) != Some(contracts.len()) {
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
            if contracts.len() == 4 && ["bidSize", "askSize"].iter().any(|k| {
                !q[*k].is_null() && !q[*k].as_u64().is_some_and(|n| n <= 1_000_000)
            }) {
                return Err(FOUR_INVALID.into());
            }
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
                observed_delta: q["delta"].as_f64().filter(|d| d.abs() <= 1.0 &&
                    (if *side == 'P' { *d < 0.0 } else { *d > 0.0 })),
                iv: q["volatility"].as_f64().filter(|x| *x > 0. && *x < 999.),
                gamma: q["gamma"].as_f64().filter(|x| (0.0..=1.).contains(x)),
            })
        })
        .collect()
}

async fn direct(contracts: &[Contract]) -> Result<reqwest::Response, String> {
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
    let symbols = symbol_list(contracts);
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
    if contracts.len() == 2 && response.status().as_u16() == 429 {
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

async fn request(contracts: &[Contract]) -> Result<Vec<Quote>, String> {
    let mut response = if crate::MANAGED {
        #[cfg(all(target_os = "macos", feature = "managed-mac"))]
        {
            let symbols = symbol_list(contracts);
            crate::managed::quotes(Some(symbols),Duration::from_millis(REQUEST)).await?
        }
        #[cfg(not(all(target_os = "macos", feature = "managed-mac")))]
        unreachable!()
    } else { direct(contracts).await? };
    match response.status().as_u16() {
        200 => (),
        401 | 403 => return Err("Check market-data authorization.".into()),
        429 => return Err(super::record_limit(response.headers())),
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
            Some("timeout") if contracts.len() == 4 => "Four-contract quote request timed out.",
            Some("timeout") => "Two-contract quote request timed out.",
            Some("connection") => "Quote provider connection lost.",
            Some("upstream") => "Quote provider returned a server error.",
            Some("invalid") if contracts.len() == 4 => FOUR_INVALID,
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
    let pair = validate(
        date,
        ids,
        quotes,
        now.timestamp_millis(),
        start.elapsed().as_millis() as u64,
        source,
    )?;
    super::context::targeted(&pair.quotes);
    Ok(pair)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn condor_selection_requires_a_verified_expiry_and_provider_support() {
        let date = NaiveDate::from_ymd_opt(2026, 12, 16).unwrap();
        let strikes = [6875, 6900, 7010, 7030];
        let rows = vec![
            ("SPXW  261216C07030000".into(), 7030, 'C'),
            ("SPXW  261216P06900000".into(), 6900, 'P'),
            ("SPXW  261216C07010000".into(), 7010, 'C'),
            ("SPXW  261216P06875000".into(), 6875, 'P'),
        ];
        let ids = select_four(strikes, date, &rows, true).unwrap().unwrap();
        assert_eq!(symbol_list(&ids), "SPXW  261216P06875000,SPXW  261216P06900000,SPXW  261216C07010000,SPXW  261216C07030000");
        for bad in [[0, 1, 2, 3], [1, 3, 3, 4], [1, 3, 2, 4], [1, 2, 3, 100000]] {
            assert!(select_four(bad, date, &rows, true).is_err());
        }
        assert!(select_four(strikes, date, &rows, false).unwrap().is_none());
        assert!(select_four(strikes, date, &rows[1..], true).unwrap().is_none());
        assert!(select_four(strikes, date.succ_opt().unwrap(), &rows, true).unwrap().is_none());
        let mut duplicate = rows.clone();
        duplicate.push(rows[1].clone());
        assert!(select_four(strikes, date, &duplicate, true).is_err());

        let mut data = json!({});
        for (id, _, _) in &rows {
            data[id.as_str()] = json!({"assetMainType":"OPTION","realtime":true,"symbol":id,
                "quote":{"bidPrice":1.0,"askPrice":1.05,"quoteTime":1000,"askSize":3}});
        }
        let decoded = decode(&data, &ids).unwrap();
        assert_eq!(decoded.len(), 4);
        assert_eq!(decoded[0].strike, 6875);
        assert_eq!(decoded[3].ask_size, Some(3));
        let last = ids[3].0.as_str();
        for (field, value) in [("symbol", json!("wrong")), ("realtime", json!(false)), ("quote", Value::Null)] {
            let mut bad = data.clone();
            bad[last][field] = value;
            assert!(decode(&bad, &ids).is_err());
        }
        data[last]["quote"]["askSize"] = json!(-1);
        assert!(decode(&data, &ids).is_err());
        data.as_object_mut().unwrap().remove(last);
        assert!(decode(&data, &ids).is_err());
    }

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
