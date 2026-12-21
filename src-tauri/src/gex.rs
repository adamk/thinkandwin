// Separate from brokerage clients. The caller can only select one of two fixed local routes.
use chrono::{DateTime, Utc};
use chrono_tz::America::New_York;
use serde::{Deserialize, Serialize};
use std::{sync::OnceLock, time::Duration};

const UNAVAILABLE: &str = "Local dashboard unavailable";
const INVALID: &str = "Incompatible GEX data";
const LIMIT: usize = 1024 * 1024;

#[derive(Deserialize)]
struct Strike {
    strike: f64,
    gex: f64,
}

#[derive(Deserialize)]
struct Frame {
    display_symbol: String,
    expiration_date: String,
    updated_at: String,
    source: String,
    unit: String,
    spot: f64,
    net_gex: f64,
    strikes: Vec<Strike>,
    #[serde(default)]
    synthetic: bool,
    #[serde(default)]
    replay: bool,
}

#[derive(Serialize, Debug)]
pub struct Levels {
    spot: f64,
    net: f64,
    positive: Option<f64>,
    negative: Option<f64>,
    time: i64,
    synthetic: bool,
}

fn project(bytes: &[u8], index: &str, now: DateTime<Utc>) -> Result<Levels, &'static str> {
    let f: Frame = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    if f.display_symbol != index
        || f.replay
        || f.unit != "shares per $ move"
        || !matches!(
            (f.source.as_str(), f.synthetic),
            ("local_basic_compute", false) | ("synthetic", true)
        )
        || f.spot <= 0.
        || f.strikes.is_empty()
        || f.strikes.len() > 600
    {
        return Err(INVALID);
    }
    let updated = f.updated_at.parse::<DateTime<Utc>>().map_err(|_| INVALID)?;
    let today = now.with_timezone(&New_York).date_naive();
    if f.expiration_date != today.to_string()
        || updated.with_timezone(&New_York).date_naive() != today
        || updated > now
        || (now - updated).num_seconds() >= 90
    {
        return Err("Stale or wrong session");
    }
    let mut high = 0.;
    let mut low = 0.;
    let mut out = Levels {
        spot: f.spot,
        net: f.net_gex,
        positive: None,
        negative: None,
        time: updated.timestamp_millis(),
        synthetic: f.synthetic,
    };
    let mut seen = std::collections::HashSet::new();
    for row in f.strikes {
        if row.strike <= 0. || !seen.insert(row.strike.to_bits()) {
            return Err(INVALID);
        }
        if row.gex > high {
            high = row.gex;
            out.positive = Some(row.strike);
        }
        if row.gex < low {
            low = row.gex;
            out.negative = Some(row.strike);
        }
    }
    Ok(out)
}

fn endpoint(index: &str) -> Result<&'static str, &'static str> {
    match index {
        "SPX" => Ok("http://127.0.0.1:8765/api/gex/SPX"),
        "NDX" => Ok("http://127.0.0.1:8765/api/gex/NDX"),
        _ => Err(INVALID),
    }
}

#[tauri::command]
pub async fn local_gex(index: String) -> Result<Levels, String> {
    if crate::MANAGED { return Err("Managed market data.".into()); }
    static SESSION: OnceLock<String> = OnceLock::new();
    let url = endpoint(&index)?;
    let mut response = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| UNAVAILABLE)?
        .get(url)
        .header(
            "X-GEX-Session",
            SESSION
                .get_or_init(|| uuid::Uuid::new_v4().to_string())
                .as_str(),
        )
        .send()
        .await
        .map_err(|_| UNAVAILABLE)?;
    if response.status().as_u16() != 200 {
        return Err(UNAVAILABLE.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if chunk.len() > LIMIT - bytes.len() {
            return Err(INVALID.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    project(&bytes, &index, Utc::now()).map_err(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    fn fixture() -> Value {
        json!({"display_symbol":"SPX","source":"local_basic_compute","expiration_date":"2026-12-17",
        "updated_at":"2026-12-17T15:00:00-05:00","spot":7181.15,"net_gex":-3.2,"unit":"shares per $ move",
        "strikes":[{"strike":7180,"gex":2},{"strike":7190,"gex":-6},{"strike":7200,"gex":3},{"strike":7210,"gex":-2.2}]})
    }
    fn parse(v: &Value, age: i64) -> Result<Levels, &'static str> {
        project(
            &v.to_string().into_bytes(),
            "SPX",
            "2026-12-17T20:00:00Z".parse::<DateTime<Utc>>().unwrap()
                + chrono::Duration::seconds(age),
        )
    }
    #[test]
    fn signed_extremes_and_demo() {
        let mut v = fixture();
        let l = parse(&v, 89).unwrap();
        assert_eq!(
            (l.positive, l.negative, l.net),
            (Some(7200.), Some(7190.), -3.2)
        );
        v["strikes"] = json!([{"strike":7110,"gex":-3.2}]);
        v["synthetic"] = json!(true);
        assert!(parse(&v, 0).is_err());
        v["source"] = json!("synthetic");
        let l = parse(&v, 0).unwrap();
        assert!(l.synthetic && l.positive.is_none());
    }
    #[test]
    fn reject_wrong_source_session_and_ambiguous_rows() {
        assert!(endpoint("SPX?other").is_err());
        assert!(endpoint("NDX").unwrap().ends_with("/NDX"));
        for age in [-1, 90] {
            assert!(parse(&fixture(), age).is_err());
        }
        for (key, x) in [
            ("display_symbol", json!("NDX")),
            ("expiration_date", json!("2026-12-16")),
            ("replay", json!(true)),
            ("source", json!("other")),
            ("strikes", json!([])),
            (
                "strikes",
                json!([{"strike":1,"gex":2},{"strike":1,"gex":3}]),
            ),
        ] {
            let mut v = fixture();
            v[key] = x;
            assert!(parse(&v, 0).is_err());
        }
    }
}
