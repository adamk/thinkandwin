use super::{account_token, portfolio::entry_snapshot, ACCOUNT_SESSION};
use chrono::{Datelike, Timelike, Utc};
use chrono_tz::America::New_York;
use serde_json::{json, Value};
use crate::execution::{Market, Stamp};
use tokio::sync::Mutex;

struct EntryArm {
    key: String,
    token: String,
    day: chrono::NaiveDate,
}
impl EntryArm {
    fn matches(&self, token: &str, key: &str, day: chrono::NaiveDate) -> bool {
        self.token == token && self.key == key && self.day == day
    }
}
static ARM: Mutex<Option<EntryArm>> = Mutex::const_new(None);

pub(super) async fn reset_arm() {
    *ARM.lock().await = None;
    clear_review().await;
}

#[tauri::command]
pub async fn arm_entries(account_key: String, confirmation: String) -> Result<String, String> {
    super::disclosure::require_entry()?;
    let _guard = ACCOUNT_SESSION.lock().await;
    reset_arm().await;
    let linked = super::account_get(super::LINKED, &account_token().await?).await?;
    let (number, hash) = super::portfolio::identity(&linked)?;
    let key = super::funding::account_key(number, hash);
    if key != account_key || number.len() < 4 || !number.bytes().all(|b| b.is_ascii_digit())
        || confirmation != format!("SEND {}", &number[number.len()-4..]) {
        return Err("Account mismatch. Refresh Live and try again.".into());
    }
    let token = uuid::Uuid::new_v4().to_string();
    *ARM.lock().await = Some(EntryArm {
        token: token.clone(), key, day: Utc::now().with_timezone(&New_York).date_naive(),
    });
    Ok(token)
}

#[tauri::command]
pub async fn disarm_entries(token: String) {
    let _guard = ACCOUNT_SESSION.lock().await;
    if ARM.lock().await.as_ref().is_some_and(|a| a.token == token) {
        reset_arm().await;
    }
}

#[test]
fn entry_session_is_bound_to_account_token_and_trading_day() {
    let day = chrono::NaiveDate::from_ymd_opt(2026,12,28).unwrap();
    let arm = EntryArm { key: "A".into(), token: "session".into(), day };
    assert!(arm.matches("session","A",day));
    assert!(!arm.matches("old","A",day));
    assert!(!arm.matches("session","B",day));
    assert!(!arm.matches("session","A",day.succ_opt().unwrap()));
}

struct Review {
    funds: u64,
    exposure:Value,
    prior:Option<Value>,
    protection:Option<Value>,
    condor: Option<(Value,String,String)>,
    market: Option<Market>,
    fee_reserve: u64,
    cap: u64,
    nonce: String,
    base: String,
    payload: Value,
    expires: i64,
    risk: u64,
    suffix: String,
    exits: Option<super::manage::Rules>,
}
static REVIEW: Mutex<Option<Review>> = Mutex::const_new(None);
const EXPIRED: &str = "Review expired. Refresh all legs and review again.";
pub(super) async fn clear_review() {
    *REVIEW.lock().await = None;
}

// Risk uses net loss. Reserve the entire vertical width plus round-trip
// fees against buying power without assuming entry credit is available.
fn vertical_funds(risk: u64, limit: u64, quantity: u64) -> Result<u64, String> {
    limit.checked_mul(100).and_then(|v| v.checked_mul(quantity))
        .and_then(|credit| risk.checked_add(credit)).ok_or_else(|| EXPIRED.into())
}

fn blocked(a: &Value, risk: u64, funds: u64) -> Option<&'static str> {
    if a["entryRestricted"] == true || !a["power"].as_f64().is_some_and(|n| n >= funds as f64 / 100.)
        || !a["equity"]
            .as_f64()
            .is_some_and(|n| n >= risk as f64 / 100.)
    {
        return Some("Insufficient or unavailable buying power or equity. Verify at Schwab.");
    }
    if a["complete"] != true
        || !a["orders"].as_array().is_some_and(|rows| {
            rows.iter().all(|o| {
                matches!(
                    o["status"].as_str(),
                    Some("FILLED" | "CANCELED" | "REPLACED" | "REJECTED" | "EXPIRED")
                )
            })
        })
    {
        return Some("Working or unconfirmed orders. Check Schwab.");
    }
    if !a["positions"].as_array().is_some_and(|p|p.is_empty() ||
        (a["daily"]["reconciled"]==true && a["management"]["fills"].is_array())) {
        return Some("Existing positions could not be reconciled. Check all legs at Schwab.");
    }
    None
}
pub(super) fn exposure(a:&Value)->Value {
    json!([a["management"]["fills"],a["daily"],a["fundingId"],
        a["equity"],a["maintenanceRequirement"],super::limits::revision()])
}
fn check(a:&Value,base:&str,payload:&Value,cap:u64,risk:u64,funds:u64,fee:u64,auto:bool)
    ->Result<(usize,Option<Value>,Option<Value>),String>{
    if let Some(reason)=blocked(a,risk,funds){return Err(reason.into())}
    let prior=super::manage::positions::entry_check(a,payload,cap,risk,fee)?;
    if prior.is_some() && auto {
        return Err("Use Add to position to inherit its exit plan. Edit the position first to change rules.".into())
    }
    let (index,protection)=super::manage::recovery::entry_slot(a,base,prior.as_ref(),payload)?;
    super::limits::guard(a,risk)?;
    Ok((index,prior,protection))
}
fn scale(prior:&Option<Value>,protection:&Option<Value>)->Value{
    prior.as_ref().map(|f|json!({"id":f["id"],"protection":protection,"quantity":f["quantity"].as_u64().unwrap_or(1)})).unwrap_or(Value::Null)
}
pub(super) fn session() -> bool {
    let now = Utc::now().with_timezone(&New_York);
    now.weekday().number_from_monday() <= 5
        && (570..super::manage::schedule::close(now.date_naive()).unwrap_or(960)).contains(&(now.hour() * 60 + now.minute()))
}
pub(super) fn build(
    chain: &Value,
    short: &str,
    long: &str,
    limit: u64,
    cap: u64,
    quantity: u64,
    now: i64,
    date: &str,
) -> Result<(Value, u64, i64), String> {
    let invalid = "Invalid 0DTE SPXW vertical.";
    if chain["date"] != date || date.len() != 10 {
        return Err(invalid.into());
    }
    let rows = chain["quotes"].as_array().ok_or(invalid)?;
    let leg = |symbol: &str| -> Result<_, String> {
        let mut matches = rows.iter().filter(|q| q["symbol"] == symbol);
        let q = matches.next().ok_or(invalid)?;
        let k = q["strike"]
            .as_u64()
            .filter(|v| (1..100000).contains(v))
            .ok_or(invalid)?;
        let side = q["side"]
            .as_str()
            .filter(|s| matches!(*s, "P" | "C"))
            .ok_or(invalid)?;
        let t = q["time"].as_i64().ok_or(invalid)?;
        if !(now - 14999..=now).contains(&t) {
            return Err(EXPIRED.into());
        }
        let bid = q["bid"].as_f64().ok_or(invalid)?;
        let ask = q["ask"].as_f64().ok_or(invalid)?;
        if matches.next().is_some()
            || bid <= 0.
            || ask < bid
            || symbol
                != format!(
                    "SPXW  {}{}{:08}",
                    date[2..].replace("-", ""),
                    side,
                    k * 1000
                )
        {
            return Err(invalid.into());
        }
        Ok((k, side, t, bid, ask))
    };
    let (s, side, t, bid, _) = leg(short)?;
    let (l, wing, u, _, ask) = leg(long)?;
    if wing != side || s == l || (s > l) != (side == "P") || t.abs_diff(u) > 3000 || bid <= ask {
        return Err(invalid.into());
    }
    let width = s.abs_diff(l) * 100;
    if limit == 0 || limit % 5 != 0 || limit >= width {
        return Err("Use a positive 0.05 increment below width.".into());
    }
    if !(1..=30).contains(&quantity) {
        return Err("Choose 1–30 spreads.".into());
    }
    let risk = (width - limit) * 100 * quantity;
    if risk > cap {
        return Err("Maximum loss exceeds your cap.".into());
    }
    let entry = |symbol: &str, instruction: &str| json!({"instruction":instruction,"quantity":quantity,"instrument":{"symbol":symbol,"assetType":"OPTION"}});
    Ok((
        json!({"orderType":"NET_CREDIT","session":"NORMAL","duration":"DAY","orderStrategyType":"SINGLE","complexOrderStrategyType":"VERTICAL","price":format!("{}.{:02}",limit/100,limit%100),"orderLegCollection":[entry(short,"SELL_TO_OPEN"),entry(long,"BUY_TO_OPEN")]}),
        risk,
        t.min(u) + 15000,
    ))
}

#[tauri::command]
pub async fn review_vertical(
    funding_id: String,
    short: String,
    long: String,
    limit: u64,
    cap: u64,
    quantity: u64,
    suffix: String,
    exits: Option<super::manage::Rules>,
    fee: u64,
) -> Result<Value, String> {
    let _guard = ACCOUNT_SESSION.lock().await;
    *REVIEW.lock().await = None;
    let (a, base) = entry_snapshot(&account_token().await?).await?;
    super::funding::verify(&a, &funding_id)?;
    if a["suffix"] != suffix {
        return Err("Refresh account first.".into());
    }
    let chain =
        serde_json::to_value(crate::market::order_snapshot().await?).map_err(|_| EXPIRED)?;
    let now = Utc::now();
    let (payload, risk, expires) = build(
        &chain,
        &short,
        &long,
        limit,
        cap,
        quantity,
        now.timestamp_millis(),
        &now.with_timezone(&New_York).format("%F").to_string(),
    )?;
    let mut exits = exits;
    if let Some(rules) = &mut exits {
        rules.nearest = true;
        rules.levels(limit as i64, (risk / 100 / quantity + limit) as i64)?;
    }
    let expires = expires.min(super::funding::deadline(&a, Utc::now().timestamp_millis())?);
    let gross_risk = risk;
    let fee_reserve = round_trip(fee, quantity)?;
    let risk = gross_risk.checked_add(fee_reserve).filter(|r| *r <= cap)
        .ok_or("Maximum loss including estimated fees exceeds per-trade risk. Reduce quantity.")?;
    let funds = vertical_funds(risk, limit, quantity)?;
    let result=check(&a,&base,&payload,cap,risk,funds,fee_reserve,exits.is_some());
    let prior=result.as_ref().ok().and_then(|(_,p,_)|p.clone());
    let protection=result.as_ref().ok().and_then(|(_,_,p)|p.clone());
    let reason=if !session(){Some("Outside regular hours.".into())}else{result.err()};
    let nonce = uuid::Uuid::new_v4().to_string();
    let view = json!({"powerSource":a["powerSource"],"scale":scale(&prior,&protection),"quantity":quantity,"nonce":nonce,"reason":reason,"expires":expires,"risk":gross_risk,"suffix":suffix,"short":short,"long":long,"price":payload["price"]});
    if reason.is_none() {
        *REVIEW.lock().await = Some(Review {
            funds,prior,protection,exposure:exposure(&a),condor: None,
            market: Market::from_chain(&chain,&short,&long),
            fee_reserve,
            cap,
            nonce,
            base,
            payload,
            expires,
            risk,
            suffix,
            exits,
        });
    }
    Ok(view)
}

// Use the same single-use review slot and guarded write path as verticals.
#[tauri::command]
pub async fn review_condor(
    funding_id: String,
    legs: Value, kind: String, limit:u64, cap:u64, quantity:u64, suffix:String, fee:u64,
    exits: Option<super::manage::package::Levels>,
) -> Result<Value,String> {
    let _guard=ACCOUNT_SESSION.lock().await;
    *REVIEW.lock().await=None;
    let (a,base)=entry_snapshot(&account_token().await?).await?;
    super::funding::verify(&a, &funding_id)?;
    if a["suffix"]!=suffix {return Err("Refresh account first.".into())}
    let day=Utc::now().with_timezone(&New_York).format("%y%m%d").to_string();
    let (payload,loss,fee_reserve)=super::condor::build(&legs,&kind,&day,quantity,limit,fee,cap)?;
    let rules=exits.as_ref().map(|levels|levels.for_entry(&kind,&legs,&day,limit as i64)).transpose()?;
    let risk=loss+fee_reserve;
    let (market,until)=super::condor::quote(&legs,&day).await?;
    let expires=(until+10000).min(super::funding::deadline(&a, Utc::now().timestamp_millis())?);
    let result=check(&a,&base,&payload,cap,risk,risk,fee_reserve,rules.is_some());
    let prior=result.as_ref().ok().and_then(|(_,p,_)|p.clone());
    let protection=result.as_ref().ok().and_then(|(_,_,p)|p.clone());
    let reason=result.err();
    let nonce=uuid::Uuid::new_v4().to_string();
    let view=json!({"powerSource":a["powerSource"],"scale":scale(&prior,&protection),"exits":exits,"kind":kind,"legs":legs,"quantity":quantity,"nonce":nonce,"reason":reason,
        "expires":expires,"risk":loss,"fees":fee_reserve,"suffix":suffix,"price":payload["price"]});
    if reason.is_none(){
        *REVIEW.lock().await=Some(Review {funds:risk,prior,protection,exposure:exposure(&a),condor:Some((legs,kind,day)),market:Some(market),
            fee_reserve,cap,nonce,base,payload,expires,risk,suffix,exits:rules});
    }
    Ok(view)
}

#[tauri::command]
pub async fn send_vertical(nonce: String, confirmation: String, arm_token: String) -> Result<String, String> {
    super::disclosure::require_entry()?;
    let submitted = Stamp::now();
    let _guard = ACCOUNT_SESSION.lock().await;
    let r = REVIEW.lock().await.take().ok_or(EXPIRED)?;
    let phrase=match &r.condor {
        Some((_,kind,_)) if r.exits.is_some()=>format!("SEND {kind} AUTO {}",r.suffix),
        Some((_,kind,_))=>format!("SEND {kind} {}",r.suffix),
        None=>format!("SEND {}",r.suffix),
    };
    let phrase=if r.protection.is_some(){format!("ADD AUTO {phrase}")}else if r.prior.is_some(){format!("ADD {phrase}")}else{phrase};
    if nonce != r.nonce
        || confirmation != phrase
        || Utc::now().timestamp_millis() >= r.expires
    {
        return Err(EXPIRED.into());
    }
    let token = account_token().await?;
    let (a, base) = entry_snapshot(&token).await?;
    let day = Utc::now().with_timezone(&New_York).date_naive();
    if !ARM.lock().await.as_ref().is_some_and(|arm|
        arm.matches(&arm_token, a["fundingAccount"].as_str().unwrap_or(""), day)) {
        return Err("Live entries locked. Arm again and review a fresh order.".into());
    }
    if base != r.base
        || a["suffix"] != r.suffix
        || !session()
        || Utc::now().timestamp_millis() >= r.expires
    {
        return Err(EXPIRED.into());
    }
    if exposure(&a)!=r.exposure{return Err(EXPIRED.into())}
    let (index,prior,protection)=check(&a,&base,&r.payload,r.cap,r.risk,r.funds,r.fee_reserve,r.exits.is_some())?;
    if protection!=r.protection || prior!=r.prior{return Err(EXPIRED.into())}
    let client = crate::http::pooled(true)
        .map_err(|_| EXPIRED)?;
    let (market,deadline,label,age,book)=if let Some((ids,kind,day))=&r.condor{
        let book=super::condor::read_book(ids,day).await?;
        let label=if kind=="RIC" {"Opening RIC"}else{"Opening IC"};
        (Some(book.market()),(book.oldest+5000).min(r.expires),label,5000,Some(book))
    }else{(r.market,r.expires,"Opening",15000,None)};
    let deadline = deadline.min(super::funding::deadline(&a, Utc::now().timestamp_millis())?);
    super::limits::guard(&a, r.risk)?;
    if exposure(&a) != r.exposure || !session() || Utc::now().timestamp_millis() >= deadline {
        return Err(EXPIRED.into());
    }
    super::manage::SLOT.scope(index,async {
    if let Some(approval)=&protection {
        super::manage::recovery::check_trigger(approval,book).await?;
        if !session() || Utc::now().timestamp_millis()>=deadline{return Err(EXPIRED.into())}
    }
    let order = super::manage::recovery::entry(base.clone(), r.payload.clone(), r.exits, r.cap, r.fee_reserve,prior,protection.as_ref(),deadline)?;
    order.dispatch(submitted,label,market,age);
    let reply = client
        .post(format!("{base}/orders"))
        .bearer_auth(token)
        .json(&r.payload)
        .send()
        .await;
    super::manage::recovery::acknowledge(order, reply)
    }).await
}

#[test]
fn review_guards() {
    let s = "SPXW  261216P06890000";
    let l = "SPXW  261216P06870000";
    let chain = json!({"date":"2026-12-16","quotes":[{"symbol":s,"strike":6890,"side":"P","bid":1.0,"ask":1.1,"time":1000},{"symbol":l,"strike":6870,"side":"P","bid":0.2,"ask":0.3,"time":1000}]});
    for n in [0, 31] {
        assert!(build(&chain, s, l, 70, 9999999, n, 1000, "2026-12-16").is_err());
    }
    for n in [20, 30] {
        let total = 193000 * n;
        let (order, risk, _) = build(&chain, s, l, 70, total, n, 1000, "2026-12-16").unwrap();
        assert_eq!(risk, total);
        for i in 0..2 {
            assert_eq!(order["orderLegCollection"][i]["quantity"], n);
        }
        assert!(build(&chain, s, l, 70, total - 1, n, 1000, "2026-12-16").is_err());
    }
    let (multi, risk, _) = build(&chain, s, l, 70, 386000, 2, 1000, "2026-12-16").unwrap();
    assert_eq!(risk, 386000);
    assert_eq!(multi["orderLegCollection"][1]["quantity"], 2);
    assert!(build(&chain, s, l, 70, 385999, 2, 1000, "2026-12-16").is_err());
    let check = |s: &str, l: &str, n, cap, t| build(&chain, s, l, n, cap, 1, t, "2026-12-16");
    let (p, r, _) = check(s, l, 70, 193000, 1000).unwrap();
    assert_eq!(r, 193000);
    assert_eq!(p["price"], "0.70");
    assert_eq!(p["orderLegCollection"][0]["instruction"], "SELL_TO_OPEN");
    assert!(check(l, s, 70, 200000, 1000).is_err());
    assert!(check(s, l, 70, 192999, 1000).is_err());
    assert!(check(s, l, 70, 200000, 16000).is_err());
    assert!(check(s, l, 71, 200000, 1000).is_err());
    let mut a = json!({"power":0,"equity":2000,"complete":true,"orders":[],"positions":[]});
    assert!(blocked(&a, r, 200000).is_some());
    a["power"] = json!(2000);
    assert!(blocked(&a, r, 200000).is_none());
    a["complete"] = json!(false);
    assert!(blocked(&a, r, 200000).is_some());
}

fn round_trip(fee: u64, quantity: u64) -> Result<u64, String> {
    if fee > 9999 || !(1..=30).contains(&quantity) {
        return Err("Check estimated costs and quantity.".into());
    }
    Ok(fee * 4 * quantity)
}

#[test]
fn round_trip_checks_both_legs_and_both_sides() {
    assert_eq!(round_trip(65, 3).unwrap(), 780);
    assert!(round_trip(10000, 1).is_err());
    assert!(round_trip(65, 31).is_err());
}

#[test]
fn live_funds_cover_width_and_fees_but_equity_and_daily_risk_use_net_loss() {
    // Two 10-point spreads, 0.50 credit, 0.45 per side.
    let fees = round_trip(45, 2).unwrap();
    let risk = 190000 + fees;
    let funds = vertical_funds(risk, 50, 2).unwrap();
    assert_eq!(funds, 200360);
    assert!(vertical_funds(u64::MAX, 50, 2).is_err());
    let mut a = json!({"fundingId":"current","power":2003.60,"equity":1903.60,
        "complete":true,"orders":[],"positions":[]});
    assert_eq!(blocked(&a,risk,funds),None);
    a["power"] = json!(2003.59);
    assert!(blocked(&a,risk,funds).is_some());
    // Packages use their calculated net loss including fees.
    assert_eq!(blocked(&a,risk,risk),None);
    a["equity"] = json!(1903.59);
    assert!(blocked(&a,risk,risk).is_some());
    a["equity"] = json!(4000);
    a["orders"] = json!([{"status":"WORKING"}]);
    assert!(blocked(&a,risk,funds).is_some());
    a["orders"] = json!([]);
    a["positions"] = json!([{"qty":1}]);
    assert!(blocked(&a,risk,risk).is_some());
    a["management"] = json!({"fills":[{"id":"mock"}]});
    a["daily"] = json!({"reconciled":true,"reserved":50000});
    assert_eq!(blocked(&a,risk,risk),None);
    let reviewed = exposure(&a);
    for key in ["equity","maintenanceRequirement"] {
        let mut changed = a.clone();
        changed[key] = json!(3999.99);
        assert_ne!(exposure(&changed),reviewed);
    }
    a["fundingId"] = json!("changed");
    assert_ne!(exposure(&a),reviewed);
    a["fundingId"] = json!("current");
    a["daily"]["reserved"] = json!(55000);
    assert_ne!(exposure(&a),reviewed);
}

#[test]
fn full_width_limit_applies_before_the_fourth_spread() {
    let a = json!({"power":4000,"equity":4000,"complete":true,"orders":[],"positions":[]});
    for n in 1..=4 {
        let risk = 90000*n + round_trip(65,n).unwrap();
        let funds = vertical_funds(risk,100,n).unwrap();
        assert_eq!(funds,100260*n);
        assert_eq!(blocked(&a,risk,funds).is_none(),n <= 3);
    }
}
