use super::{account_get, account_token, linked_count, ACCOUNT_ERROR, ACCOUNT_SESSION, LINKED};
use chrono::{SecondsFormat, Utc};
use serde_json::{json, Value as V};

fn position(p: &V) -> V {
    let long = p["longQuantity"].as_f64();
    let short = p["shortQuantity"].as_f64();
    let side = |qty: Option<f64>, field: &str| match qty {
        Some(0.0) => Some(0.0),
        Some(q) if q > 0.0 => p[field].as_f64(),
        _ => None,
    };
    let pnl = side(long, "longOpenProfitLoss")
        .zip(side(short, "shortOpenProfitLoss"))
        .map(|(l, s)| l + s);
    json!({"longOnly":short==Some(0.0) && long.is_some_and(|q|q>0.) && p["instrument"]["assetType"]=="OPTION",
        "symbol":p["instrument"]["symbol"].as_str(),"qty":long.zip(short).map(|(l,s)|l-s),
        "value":p["marketValue"].as_f64(),"pnl":pnl})
}

// Keep the full account snapshot for risk, restart and recovery. Only remove
// independently matched outright longs from spread grouping.
pub(super) fn spread_actions(rows:&[V], positions:&[V], day:&str, daily:Option<&V>)->V {
    if let Some(open)=daily.and_then(|d|d["external"]["open"].as_object()).filter(|o|!o.is_empty()) {
        let verified=open.iter().all(|(symbol,q)|{
            let mut matches=positions.iter().filter(|p|p["symbol"]==*symbol);
            matches.next().is_some_and(|p|p["longOnly"]==true && p["qty"].as_f64()==q.as_f64())
                && matches.next().is_none()
        });
        if verified {
            let spreads=positions.iter().filter(|p|!p["symbol"].as_str().is_some_and(|s|open.contains_key(s))).cloned().collect::<Vec<_>>();
            return super::manage::actions(rows,&spreads,day)
        }
    }
    super::manage::actions(rows,positions,day)
}

fn orders(rows: &[V], out: &mut Vec<V>) -> bool {
    let mut valid = true;
    for o in rows {
        let children = o["childOrderStrategies"].as_array();
        if !o["childOrderStrategies"].is_null() && children.is_none() {
            valid = false;
        }
        if let Some(legs) = o["orderLegCollection"].as_array() {
            if legs.is_empty() || o["status"].as_str().unwrap_or("").is_empty() {
                valid = false;
            }
            let details = legs
                .iter()
                .map(|l| {
                    format!(
                        "{} {} {}",
                        l["instruction"].as_str().unwrap_or("—"),
                        l["quantity"]
                            .as_f64()
                            .map(|q| q.to_string())
                            .unwrap_or_else(|| "—".into()),
                        l["instrument"]["symbol"].as_str().unwrap_or("—")
                    )
                })
                .collect::<Vec<_>>();
            out.push(json!({"symbols":legs.iter().map(|l|&l["instrument"]["symbol"]).collect::<Vec<_>>(),"id":o["orderId"].as_u64().map(|v|v.to_string()),"filled":o["filledQuantity"].as_f64(),"remaining":o["remainingQuantity"].as_f64(),"legs":details.join(" · "),"status":o["status"].as_str(),
            "entered":o["enteredTime"].as_str(),"kind":o["orderType"].as_str(),"price":o["price"].as_f64()}));
        } else if !o["orderLegCollection"].is_null() || children.is_none_or(Vec::is_empty) {
            valid = false;
        }
        if let Some(children) = children {
            valid &= orders(children, out);
        }
    }
    valid
}

fn project_orders(result: Result<V, String>) -> (Vec<V>, Option<String>) {
    let mut list = vec![];
    let issue = match result {
        Err(reason) => Some(reason),
        Ok(V::Array(rows)) => {
            if !orders(&rows, &mut list) {
                Some("Some order records could not be read.".into())
            } else if rows.len() >= 3000 {
                Some("Reached the 3,000 order limit.".into())
            } else {
                None
            }
        }
        _ => Some("Unexpected order response format.".into()),
    };
    (list, issue)
}

// Throttle dashboard reads only. Never put a close, cancel or protective check
// behind a background cooldown, or queue a retry ahead of an account operation.
use std::time::{Duration, Instant};
static DASHBOARD_RETRY: std::sync::Mutex<Option<Instant>> = std::sync::Mutex::new(None);

fn retry_deadline(previous: Option<Instant>, now: Instant, seconds: Option<u64>) -> Option<Instant> {
    let delay = seconds.unwrap_or(60).max(60);
    previous.max(now.checked_add(Duration::from_secs(delay))
        .or_else(|| now.checked_add(Duration::from_secs(u32::MAX.into()))))
}

pub(super) fn account_throttled(headers: &reqwest::header::HeaderMap) {
    let seconds = headers.get("retry-after").and_then(|v| v.to_str().ok()?.parse().ok());
    let mut until = DASHBOARD_RETRY.lock().unwrap();
    *until = retry_deadline(*until, Instant::now(), seconds);
}

#[tauri::command]
pub async fn account_dashboard(background: Option<bool>) -> Result<V, String> {
    let _guard = if background == Some(true) {
        let guard = ACCOUNT_SESSION.try_lock().map_err(|_| "Account busy.")?;
        let status = super::manage::monitor_status();
        if ["armed","busy","tracking","waiting"].iter().any(|k| status[*k] == true) {
            return Err("Active monitor.".into());
        }
        guard
    } else {
        ACCOUNT_SESSION.lock().await
    };
    if let Some(wait) = DASHBOARD_RETRY.lock().unwrap().and_then(|t| t.checked_duration_since(Instant::now())) {
        return Err(format!("Account cooldown. Retry in {} seconds.", wait.as_secs()+1));
    }
    #[cfg(all(target_os = "macos", feature = "managed-mac"))]
    super::verification::invalidate();
    super::funding::invalidate_replacement();
    let token = account_token().await?;
    let (mut a, base, funds, _) = load::<true>(&token, true, None).await?;
    super::manage::recovery::decorate(&mut a, &base);
    a["limits"] = super::limits::settings();
    super::funding::display_replacement(&mut a);
    // Attach display-only figures after all authorization bindings are complete.
    a["referenceFunds"] = funds;
    Ok(a)
}

pub(super) fn identity(linked: &V) -> Result<(&str, &str), String> {
    if linked_count(linked)? != 1 {
        return Err("Live view requires one linked account.".into());
    }
    let number = linked[0]["accountNumber"].as_str().ok_or(ACCOUNT_ERROR)?;
    let hash = linked[0]["hashValue"].as_str().ok_or(ACCOUNT_ERROR)?;
    if number.len() <= 4
        || !number.bytes().all(|b| b.is_ascii_digit())
        || !hash
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(ACCOUNT_ERROR.into());
    }
    Ok((number, hash))
}

pub(super) async fn snapshot(token: &str) -> Result<(V, String), String> {
    let (view, base, _, _) = load::<false>(token, false, None).await?;
    Ok((view, base))
}

pub(super) async fn entry_snapshot(token: &str) -> Result<(V, String), String> {
    let (view, base, _, _) = load::<false>(token, true, None).await?;
    Ok((view, base))
}

fn reference_funds(account: &V) -> V {
    let amounts = |balances: &V| {
        json!({
            "available": balances["availableFunds"].as_f64(),
            "nonMarginable": balances["availableFundsNonMarginableTrade"].as_f64()
        })
    };
    json!({
        "current": amounts(&account["currentBalances"]),
        "projected": amounts(&account["projectedBalances"])
    })
}

// Keep raw order evidence native-only. The dashboard projection discards activity.
pub(super) async fn recovery_snapshot(token: &str, id: Option<u64>) -> Result<(V, String, Option<V>), String> {
    let (view, base, _, row) = load::<false>(token, false, id).await?;
    Ok((view, base, row))
}

fn unique_history_row(raw: &V, id: u64) -> Option<V> {
    let mut rows = raw.as_array()?.iter().filter(|o| o["orderId"].as_u64() == Some(id));
    let row = rows.next()?;
    rows.next().is_none().then(|| row.clone())
}

// Capture only explicit dashboard refreshes. Internal risk, recovery and exit
// snapshots never publish anything or consume verification data.
async fn load<const DASHBOARD: bool>(token: &str, with_funding: bool, tracked: Option<u64>) -> Result<(V, String, V, Option<V>), String> {
    let linked = account_get(LINKED, token).await?;
    let (number, hash) = identity(&linked)?;
    let base = format!("https://api.schwabapi.com/trader/v1/accounts/{hash}");
    let data = account_get(&format!("{base}?fields=positions"), &token).await?;
    let a = &data["securitiesAccount"];
    let b = &a["currentBalances"];
    if a["accountNumber"].as_str() != Some(number) || !b.is_object() {
        return Err(ACCOUNT_ERROR.into());
    }
    let positions = match &a["positions"] {
        V::Null => vec![],
        V::Array(rows) => rows.iter().map(position).collect(),
        _ => return Err(ACCOUNT_ERROR.into()),
    };
    let now = Utc::now();
    let from = (now - chrono::Duration::days(60)).to_rfc3339_opts(SecondsFormat::Millis, true);
    let to = now.to_rfc3339_opts(SecondsFormat::Millis, true);
    let url = format!("{base}/orders?fromEnteredTime={from}&toEnteredTime={to}&maxResults=3000");
    let raw = account_get(&url, token).await;
    let day=now.with_timezone(&chrono_tz::America::New_York).format("%y%m%d").to_string();
    let rows=raw.as_ref().ok().and_then(V::as_array);
    let daily=rows.and_then(|rows| super::limits::summarize(rows,&day));
    let management=spread_actions(rows.map(Vec::as_slice).unwrap_or_default(),&positions,&day,daily.as_ref());
    let summarized = daily.is_some();
    let daily=daily.and_then(|mut d|{
        super::limits::reconcile(&mut d,&positions,&management)?;
        Some(d)
    });
    let local:Vec<u64>=raw.as_ref().ok().and_then(V::as_array).into_iter().flatten()
        .filter(|o|!super::manage::positions::terminal(o) && super::manage::recovery::owned(o,&base))
        .filter_map(|o|o["orderId"].as_u64()).collect();
    let evidence = tracked.and_then(|id| unique_history_row(raw.as_ref().ok()?, id));
    #[cfg(all(target_os = "macos", feature = "managed-mac"))]
    let audit = DASHBOARD.then(|| super::verification::events(rows?, daily.as_ref()?));
    let (mut list, issue) = project_orders(raw);
    for row in &mut list {
        if local.iter().any(|id|row["id"]==id.to_string()){row["local"]=json!(true)}
    }
    let mut view = json!({"daily":daily,"suffix":&number[number.len()-4..],"equity":b["liquidationValue"].as_f64(),
        "cash":b["cashBalance"].as_f64(),
        "positions":positions,"management":management,"orders":list,"complete":issue.is_none(),"orderIssue":issue,"asOf":to});
    if view["daily"].is_null() {
        view["dailyIssue"] = json!(if summarized { "positions" } else { "fills" });
    }
    // Monitoring, cancels and closing actions never need the funding preference.
    if with_funding {
        super::funding::attach(&mut view, a, &super::funding::account_key(number, hash));
    }
    #[cfg(all(target_os = "macos", feature = "managed-mac"))]
    if let Some(events) = audit {
        super::verification::publish(&view, events);
    }
    Ok((view, base, reference_funds(a), evidence))
}

#[test]
fn projections() {
    let mut p = json!({"longQuantity":0,"shortQuantity":2,"shortOpenProfitLoss":-12,"accountNumber":"private"});
    assert_eq!(position(&p)["pnl"], -12.0);
    assert_eq!(position(&p)["qty"], -2.0);
    p["shortOpenProfitLoss"] = V::Null;
    assert!(position(&p)["pnl"].is_null());
    let mut out = vec![];
    orders(
        &[
            json!({"childOrderStrategies":[{"status":"WORKING","accountNumber":"private","orderLegCollection":[{"instruction":"BUY","quantity":1,"instrument":{"symbol":"XYZ"}}]}]}),
        ],
        &mut out,
    );
    assert_eq!(out[0]["legs"], "BUY 1 XYZ");
    assert!(!json!(out).to_string().contains("private"));
}

#[test]
fn order_result_distinguishes_empty_partial_and_failed() {
    assert!(project_orders(Ok(json!([]))).1.is_none());
    assert!(project_orders(Ok(
        json!([{"status":"FILLED","orderLegCollection":[{}]},{}])
    ))
    .1
    .is_some());
    assert_eq!(
        project_orders(Err("HTTP 400".into())).1.as_deref(),
        Some("HTTP 400")
    );
}

#[test]
fn available_funds_are_independent_display_values() {
    let account = json!({
        "currentBalances": {"availableFunds": 1250.25, "availableFundsNonMarginableTrade": 850,
                            "buyingPowerNonMarginableTrade": 9000, "accountNumber": "private"},
        "projectedBalances": {"availableFunds": 0, "availableFundsNonMarginableTrade": -125.75}
    });
    assert_eq!(reference_funds(&account), json!({
        "current": {"available": 1250.25, "nonMarginable": 850.0},
        "projected": {"available": 0.0, "nonMarginable": -125.75}
    }));
}

#[test]
fn missing_funds_never_borrow_from_other_balances() {
    for projected in [V::Null, json!([]), json!({"availableFunds": "45", "availableFundsNonMarginableTrade": false})] {
        let funds = reference_funds(&json!({
            "initialBalances": {"availableFunds": 500},
            "currentBalances": {"availableFunds": 123, "buyingPowerNonMarginableTrade": 999},
            "projectedBalances": projected
        }));
        assert_eq!(funds["current"]["available"], 123.0);
        assert!(funds["current"]["nonMarginable"].is_null());
        assert_eq!(funds["projected"], json!({"available": null, "nonMarginable": null}));
    }
}

#[test]
fn recovery_requires_one_exact_history_record() {
    let row = json!({"orderId":42,"orderActivityCollection":[{"executionType":"FILL"}]});
    assert_eq!(unique_history_row(&json!([row]), 42), Some(row.clone()));
    for raw in [json!([]), json!([row,row]), json!([{"orderId":41}]), V::Null] {
        assert!(unique_history_row(&raw, 42).is_none());
    }
}

#[test]
fn dashboard_cooldown_honors_longer_wait_and_never_shortens() {
    let now = Instant::now();
    let later = |n| Some(now + Duration::from_secs(n));
    assert_eq!(retry_deadline(None, now, None), later(60));
    assert_eq!(retry_deadline(None, now, Some(4)), later(60));
    assert_eq!(retry_deadline(None, now, Some(125)), later(125));
    assert_eq!(retry_deadline(later(180), now, Some(65)), later(180));
}
