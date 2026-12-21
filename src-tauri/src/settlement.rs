// Paper only. Read the public daily SPX series without sending any journal,
// expiration, account, or contract data to the publisher.
use chrono::{DateTime, NaiveDate, Timelike, Utc};
use chrono_tz::America::New_York;
use std::time::Duration;

const HISTORY: &str = "https://cdn-api.cboe.com/api/global/us_indices/daily_prices/SPX_History.csv";
const LIMIT: usize = 1024 * 1024;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublishedClose {
    date: String,
    hundredths: u32,
}

fn eligible(date: &str, now: DateTime<Utc>) -> Option<NaiveDate> {
    let expiry = NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
    if expiry.to_string() != date {
        return None;
    }
    let end = crate::auth::manage::schedule::close(expiry)?;
    let et = now.with_timezone(&New_York);
    (end > 0
        && (expiry < et.date_naive()
            || (expiry == et.date_naive() && et.hour() * 60 + et.minute() >= end)))
        .then_some(expiry)
}

// Convert the published decimal exactly. Never round a fractional cent.
fn level(text: &str) -> Option<u32> {
    let (whole, frac) = text.split_once('.')?;
    if whole.is_empty()
        || whole.len() > 5
        || !(2..=6).contains(&frac.len())
        || !whole
            .bytes()
            .chain(frac.bytes())
            .all(|b| b.is_ascii_digit())
        || !frac[2..].bytes().all(|b| b == b'0')
    {
        return None;
    }
    let n = whole.parse::<u32>().ok()? * 100 + frac[..2].parse::<u32>().ok()?;
    (n > 0).then_some(n)
}

// An absent date is pending. Reject ambiguous, malformed or partial files.
fn parse(bytes: &[u8], expiry: NaiveDate) -> Result<Option<u32>, ()> {
    let text = std::str::from_utf8(bytes).map_err(|_| ())?;
    let mut rows = text.lines();
    if !text.ends_with('\n') || rows.next() != Some("DATE,SPX") {
        return Err(());
    }
    let mut previous = None;
    let mut result = None;
    for row in rows {
        let (day, value) = row.split_once(',').ok_or(())?;
        let date = NaiveDate::parse_from_str(day, "%m/%d/%Y").map_err(|_| ())?;
        if day.len() != 10 || previous.is_some_and(|p| date <= p) || value.contains(',') {
            return Err(());
        }
        previous = Some(date);
        if date == expiry {
            result = Some(level(value).ok_or(())?);
        }
    }
    Ok(result)
}

async fn fetch(expiry: NaiveDate) -> Result<Option<u32>, ()> {
    let mut response = crate::http::pooled(false)
        .map_err(|_| ())?
        .get(HISTORY)
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|_| ())?;
    let kind = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next());
    if response.status() != reqwest::StatusCode::OK
        || kind != Some("text/csv")
        || response.content_length().is_some_and(|n| n > LIMIT as u64)
    {
        return Err(());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
        if chunk.len() > LIMIT - bytes.len() {
            return Err(());
        }
        bytes.extend_from_slice(&chunk);
    }
    parse(&bytes, expiry)
}

#[tauri::command]
pub(crate) async fn paper_spx_close(date: String) -> Result<Option<PublishedClose>, ()> {
    let expiry = eligible(&date, Utc::now()).ok_or(())?;
    Ok(fetch(expiry)
        .await?
        .map(|hundredths| PublishedClose { date, hundredths }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_date_only_in_official_series() {
        let day = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        let sample=b"DATE,SPX\r\n12/16/2026,7100.120000\r\n12/17/2026,7200.040000\r\n12/18/2026,7201.000000\r\n";
        assert_eq!(parse(sample, day), Ok(Some(720004)));
        assert_eq!(
            parse(sample, day.succ_opt().unwrap().succ_opt().unwrap()),
            Ok(None)
        );
        for bad in [
            "DATE,SET\n12/17/2026,7000.00\n",
            "DATE,SPX\n12/17/2026,7100.00\n12/17/2026,7101.00\n",
            "DATE,SPX\n12/17/2026,7200.000",
            "DATE,SPX\n12/17/2026,7000.00,1\n",
            "<html>error</html>",
        ] {
            assert!(parse(bad.as_bytes(), day).is_err());
        }
        for invalid in [
            "0.00",
            "-100.00",
            "NaN",
            "7e3",
            "7.009",
            "999999.00",
            "7000.1",
            "7100.０",
        ] {
            assert_eq!(level(invalid), None);
        }
    }

    #[test]
    fn session_gates_before_network() {
        let at = |s: &str| s.parse::<DateTime<Utc>>().unwrap();
        for (date, close) in [
            ("2026-12-17", "2026-12-17T21:00:00Z"),
            ("2026-06-18", "2026-06-18T20:00:00Z"),
            ("2026-12-24", "2026-12-24T18:00:00Z"),
        ] {
            assert!(eligible(date, at(close) - chrono::Duration::seconds(1)).is_none());
            assert!(eligible(date, at(close)).is_some());
            assert!(eligible(date, at(close) + chrono::Duration::days(3)).is_some());
        }
        for bad in [
            "2026-12-25",
            "2026-12-26",
            "2026-2-13",
            "2028-01-03",
            "2026-12-47",
            "bad",
        ] {
            assert!(eligible(bad, at("2029-01-01T00:00:00Z")).is_none());
        }
    }
}
