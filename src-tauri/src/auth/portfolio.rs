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
    json!({"symbol":p["instrument"]["symbol"].as_str(),"qty":long.zip(short).map(|(l,s)|l-s),
        "value":p["marketValue"].as_f64(),"pnl":pnl})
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

// Stock buyingPower can include margin leverage and must never be used as
// the funds gate for SPXW options. This field may be absent; don't guess from
// cash balances, stockBuyingPower, availableFunds or prior-day balances.
fn option_buying_power(current: &V) -> Option<f64> {
    current["optionBuyingPower"].as_f64()
        .filter(|v| v.is_finite() && *v >= 0.0)
}

#[tauri::command]
pub async fn account_dashboard() -> Result<V, String> {
    let _guard = ACCOUNT_SESSION.lock().await;
    let token = account_token().await?;
    let (mut a, base) = snapshot(&token).await?;
    super::manage::recovery::decorate(&mut a, &base);
    a["limits"] = super::limits::settings();
    Ok(a)
}

pub(super) async fn snapshot(token: &str) -> Result<(V, String), String> {
    let linked = account_get(LINKED, &token).await?;
    if linked_count(&linked)? != 1 {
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
    let management = super::manage::actions(
        raw.as_ref()
            .ok()
            .and_then(V::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default(),
        &positions,
        &now.with_timezone(&chrono_tz::America::New_York)
            .format("%y%m%d")
            .to_string(),
    );
    let daily = raw.as_ref().ok().and_then(V::as_array).and_then(|rows| {
        super::limits::summarize(
            rows,
            &now.with_timezone(&chrono_tz::America::New_York)
                .format("%y%m%d")
                .to_string(),
        )
    });
    let daily=daily.and_then(|mut d|{
        super::limits::reconcile(&mut d,&positions,&management)?;
        Some(d)
    });
    let local:Vec<u64>=raw.as_ref().ok().and_then(V::as_array).into_iter().flatten()
        .filter(|o|!super::manage::positions::terminal(o) && super::manage::recovery::owned(o,&base))
        .filter_map(|o|o["orderId"].as_u64()).collect();
    let (mut list, issue) = project_orders(raw);
    for row in &mut list {
        if local.iter().any(|id|row["id"]==id.to_string()){row["local"]=json!(true)}
    }
    Ok((
        json!({"daily":daily,"suffix":&number[number.len()-4..],"equity":b["liquidationValue"].as_f64(),
        "cash":b["cashBalance"].as_f64(),"power":option_buying_power(b),
        "positions":positions,"management":management,"orders":list,"complete":issue.is_none(),"orderIssue":issue,"asOf":to}),
        base,
    ))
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
fn option_funds_never_inherit_stock_margin_buying_power() {
    let margin = json!({
        "buyingPower": 8000.0,
        "stockBuyingPower": 8000.0,
        "cashBalance": 4000.0,
        "optionBuyingPower": 3500.0
    });
    assert_eq!(option_buying_power(&margin), Some(3500.0));
    let missing = json!({"buyingPower":8000.0,"stockBuyingPower":8000.0,"cashBalance":4000.0});
    assert_eq!(option_buying_power(&missing), None);
    assert_eq!(option_buying_power(&json!({"optionBuyingPower":0.0})), Some(0.0));
    assert_eq!(option_buying_power(&json!({"optionBuyingPower":-1.0})), None);
    assert_eq!(option_buying_power(&json!({"optionBuyingPower":"4000"})), None);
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
