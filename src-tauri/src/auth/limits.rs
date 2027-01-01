mod longs;
#[cfg(windows)]
use crate::windows_store as keyring;
// Gross cash flows in cents of account currency. One premium cent is $1 per spread.
use super::{account_entry, STORE_ERROR};
use chrono::Utc;
use chrono_tz::America::New_York;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as V};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Mutex,
};

const INCOMPLETE: &str = "Today's SPXW fills are incomplete. Check orders and positions at Schwab.";
const PAUSED: &str = "New entries paused. Closing and cancellation remain available.";
static FREEZE: AtomicBool = AtomicBool::new(false);
static REVISION: AtomicU64 = AtomicU64::new(0);
pub(super) fn revision() -> u64 {
    REVISION.load(Ordering::SeqCst)
}
static WRITER: Mutex<()> = Mutex::new(());
#[derive(Default, Serialize, Deserialize)]
struct Settings {
    loss: u64,
    trades: u64,
    paused: bool,
}
fn read() -> Result<Settings, String> {
    match account_entry("live-risk-v1")?.get_password() {
        Ok(raw) => serde_json::from_str(&raw).map_err(|_| STORE_ERROR.into()),
        Err(keyring::Error::NoEntry) => Ok(Settings::default()),
        Err(_) => Err(STORE_ERROR.into()),
    }
}
fn save(s: &Settings) -> Result<(), String> {
    let item = account_entry("live-risk-v1")?;
    let raw = serde_json::to_string(s).map_err(|_| STORE_ERROR)?;
    REVISION.fetch_add(1, Ordering::SeqCst);
    item.set_password(&raw).map_err(|_| STORE_ERROR)?;
    if item.get_password().map_err(|_| STORE_ERROR)? != raw {
        return Err(STORE_ERROR.into());
    }
    Ok(())
}
pub(super) fn settings() -> V {
    match read() {
        Ok(mut s) => {
            s.paused |= FREEZE.load(Ordering::SeqCst);
            json!(s)
        }
        Err(_) => V::Null,
    }
}
#[tauri::command]
pub fn pause_entries() -> Result<(), String> {
    FREEZE.store(true, Ordering::SeqCst);
    let _lock = WRITER.lock().unwrap();
    let mut s = read()?;
    s.paused = true;
    save(&s)
}
#[tauri::command]
pub fn set_limits(
    loss: u64,
    trades: u64,
    resume: bool,
    confirmation: String,
) -> Result<(), String> {
    let _lock = WRITER.lock().unwrap();
    if !(1..=100_000_000_00).contains(&loss) || !(1..=10000).contains(&trades) {
        return Err("Enter positive limits.".into());
    }
    let paused = read()?.paused || FREEZE.load(Ordering::SeqCst);
    if resume && confirmation != "RESUME" {
        return Err("Type RESUME to allow new entries.".into());
    }
    save(&Settings {
        loss,
        trades,
        paused: paused && !resume,
    })?;
    if resume {
        FREEZE.store(false, Ordering::SeqCst)
    }
    Ok(())
}

pub(super) fn qty(v: &V) -> Option<i64> {
    let q = v.as_f64()?;
    (q.fract() == 0. && (1.0..=10000.).contains(&q)).then_some(q as i64)
}
// Leg quantities describe the submitted order, execution quantities the position.
pub(super) fn executed(o: &V, working: bool) -> Option<(i64, i64)> {
    let legs = o["orderLegCollection"].as_array()?;
    let expected=if o["complexOrderStrategyType"]==super::condor::STRATEGY {4}else{2};
    if legs.len() != expected {
        return None;
    }
    let requested = qty(&legs[0]["quantity"])?;
    let filled = qty(&o["filledQuantity"])?;
    if legs.iter().any(|l|qty(&l["quantity"])!=Some(requested)) || filled > requested {
        return None;
    }
    match o["status"].as_str()? {
        "FILLED" if filled == requested => (),
        "CANCELED" | "EXPIRED" if filled < requested => (),
        "WORKING" | "PARTIALLY_FILLED" | "PENDING_CANCEL"
            if working
                && filled < requested
                && o["remainingQuantity"].as_f64() == Some((requested - filled) as f64) =>
        {
            ()
        }
        _ => return None,
    }
    Some((filled, requested))
}
pub(super) fn leg_total(o: &V, leg: &V, q: i64) -> Option<i64> {
    let id = leg["legId"].as_u64()?;
    let (mut total, mut count) = (0i64, 0i64);
    for a in o["orderActivityCollection"].as_array()? {
        if a["executionType"] != "FILL" {
            continue;
        }
        for e in a["executionLegs"].as_array()? {
            if e["legId"].as_u64()? != id {
                continue;
            }
            let size = qty(&e["quantity"])?;
            let cents = e["price"].as_f64()? * 100.;
            if !(0.0..10_000_000.).contains(&cents) || (cents - cents.round()).abs() > 1e-6 {
                return None;
            }
            total += size * cents.round() as i64;
            count += size;
            if count > q {
                return None;
            }
        }
    }
    (count == q).then_some(total)
}

// Schwab order history can encode an explicit numeric offset without a
// colon. Normalize only that suffix, then use the same strict date parser.
// Never assume a timezone or use the local machine's date for a fill.
pub(super) fn order_time(raw: &str) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    if let Ok(time) = chrono::DateTime::parse_from_rfc3339(raw) {
        return Some(time);
    }
    let (stamp, zone) = raw.split_at_checked(raw.len().checked_sub(5)?)?;
    if !matches!(zone.as_bytes()[0], b'+' | b'-')
        || !zone.as_bytes()[1..].iter().all(u8::is_ascii_digit)
        || zone == "-0000"
    {
        return None;
    }
    let (hours, minutes) = zone.split_at(3);
    chrono::DateTime::parse_from_rfc3339(&format!("{stamp}{hours}:{minutes}")).ok()
}

pub(super) fn summarize(rows: &[V], day: &str) -> Option<V> {
    let mut outside = longs::Ledger::default();
    let prefix = format!("SPXW  {day}");
    let mut trades = 0u64;
    let mut cash = 0i64;
    let mut net = std::collections::BTreeMap::<String, i64>::new();
    let mut seen = std::collections::BTreeSet::new();
    for o in rows {
        if let Some(children) = o["childOrderStrategies"].as_array() {
            if !children.is_empty() {
                let child = summarize(children, day)?;
                if child["trades"] != 0 || child["pnl"] != 0 || child["flat"] != true {
                    return None;
                }
            }
        }
        let Some(legs) = o["orderLegCollection"].as_array() else {
            continue;
        };
        if !legs.iter().any(|l| {
            l["instrument"]["symbol"]
                .as_str()
                .is_some_and(|s| s.starts_with(&prefix))
        }) {
            continue;
        }
        if o["filledQuantity"].as_f64() == Some(0.)
            && o["status"] != "FILLED"
            && !o["orderActivityCollection"]
                .as_array()
                .is_some_and(|rows| rows.iter().any(|a| a["executionType"] == "FILL"))
        {
            continue;
        }
        let time = order_time(match &o["closeTime"] {
            V::Null => o["enteredTime"].as_str()?,
            value => value.as_str()?,
        })?;
        if time.with_timezone(&New_York).format("%y%m%d").to_string() != day {
            continue;
        }
        if !seen.insert(o["orderId"].as_u64()?) {return None}
        if legs.len()==1 {
            outside.add(o,&legs[0],day)?;
            continue;
        }
        if o["complexOrderStrategyType"]==super::condor::STRATEGY {
            super::condor::execution(o,day,false)?;
        } else if legs.len()!=2 || legs[0]["legId"]==legs[1]["legId"] {return None}
        let (q, _) = executed(o, false)?;
        let mut instructions = Vec::new();
        for l in legs {
            let symbol = l["instrument"]["symbol"].as_str()?;
            if !symbol.starts_with(&prefix) {
                return None;
            }
            let action = l["instruction"].as_str()?;
            instructions.push(action);
            let sign = if action.starts_with("SELL_") { 1 } else { -1 };
            cash += sign * leg_total(o, l, q)? * 100;
            // Selling generates cash but reduces the signed contract balance.
            *net.entry(symbol.to_string()).or_default() -= sign * q;
        }
        instructions.sort();
        match instructions.as_slice() {
            ["BUY_TO_OPEN", "BUY_TO_OPEN", "SELL_TO_OPEN", "SELL_TO_OPEN"] => trades += 1,
            ["BUY_TO_CLOSE","BUY_TO_CLOSE","SELL_TO_CLOSE","SELL_TO_CLOSE"] => {},
            ["BUY_TO_OPEN", "SELL_TO_OPEN"] => trades += 1,
            ["BUY_TO_CLOSE", "SELL_TO_CLOSE"] => {}
            _ => return None,
        }
    }
    let external=outside.finish(&mut net)?;
    if !external.is_null() {
        trades=trades.checked_add(external["entries"].as_u64()?)?;
        cash=cash.checked_add(external["pnl"].as_i64()?)?;
    }
    net.retain(|_,v|*v!=0);
    Some(json!({"day":day,"trades":trades,"pnl":cash,"flat":net.is_empty(),"contracts":net,"external":external}))
}

// Only the independent broker position snapshot can confirm the daily ledger.
// Remove open premium from cash flow before charging the remaining max loss.
pub(super) fn reconcile(d:&mut V, pos:&[V], management:&V)->Option<()> {
    let contracts=d["contracts"].as_object()?;
    let mut seen=std::collections::BTreeSet::new();
    for p in pos {
        let symbol=p["symbol"].as_str()?;
        if !seen.insert(symbol){return None}
        if let Some(q)=d["external"]["open"][symbol].as_i64(){
            if p["longOnly"]!=true || p["qty"].as_f64()!=Some(q as f64){return None}
        }
    }
    if contracts.len()!=pos.len() || !pos.iter().all(|p|
        p["symbol"].as_str().and_then(|s|contracts.get(s)).and_then(V::as_f64)
            .is_some_and(|q|Some(q)==p["qty"].as_f64())) {return None}
    let mut realized=d["pnl"].as_i64()?;
    let mut reserved=if d["external"].is_null(){0}else{d["external"]["reserve"].as_i64()?};
    for f in management["fills"].as_array()? {
        let (basis,loss)=super::manage::positions::reserve(f)?;
        realized=realized.checked_sub(basis)?;
        reserved=reserved.checked_add(loss)?;
    }
    if !d["external"].is_null(){
        let outside=d["external"]["pnl"].as_i64()?;
        let spreads=realized.checked_sub(outside)?;
        let loss=outside.min(0).unsigned_abs().checked_add(spreads.min(0).unsigned_abs())?;
        d["lossUsed"]=json!(loss);
    }
    d["pnl"]=json!(realized);
    d["reserved"]=json!(reserved);
    d["reconciled"]=json!(true);
    Some(())
}
fn check(s: &Settings, a: &V, risk: u64, day: &str) -> Result<(), String> {
    if s.paused {
        return Err(PAUSED.into());
    }
    if s.loss == 0 || s.trades == 0 {
        return Err("Set daily risk limits before live entry.".into());
    }
    let d = &a["daily"];
    if a["complete"] != true || d["day"] != day || (d["flat"] != true && d["reconciled"]!=true) {
        return Err(INCOMPLETE.into());
    }
    if d["trades"].as_u64().ok_or(INCOMPLETE)? >= s.trades {
        return Err("Daily trade limit reached.".into());
    }
    let used = d["pnl"].as_i64().ok_or(INCOMPLETE)?.min(0).unsigned_abs();
    let used=if d["external"].is_null(){used}else{
        if d["reconciled"]!=true{return Err(INCOMPLETE.into())}
        used.max(d["lossUsed"].as_u64().ok_or(INCOMPLETE)?)
    };
    let reserve=if d["flat"]==true {0}else{d["reserved"].as_u64().ok_or(INCOMPLETE)?};
    if risk > s.loss.saturating_sub(used).saturating_sub(reserve) {
        return Err("Maximum spread loss exceeds remaining daily risk budget.".into());
    }
    Ok(())
}
pub(super) fn guard(a: &V, risk: u64) -> Result<(), String> {
    let s = read()?;
    if FREEZE.load(Ordering::SeqCst) {
        return Err(PAUSED.into());
    }
    check(
        &s,
        a,
        risk,
        &Utc::now()
            .with_timezone(&New_York)
            .format("%y%m%d")
            .to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn order(open: bool) -> V {
        let (sell, buy, price) = if open {
            ("SELL_TO_OPEN", "BUY_TO_OPEN", 1.00)
        } else {
            ("BUY_TO_CLOSE", "SELL_TO_CLOSE", 1.50)
        };
        json!({"orderId":if open{1}else{2},"status":"FILLED","filledQuantity":2,"enteredTime":"2026-12-16T15:00:00Z",
        "orderLegCollection":[{"legId":1,"instruction":sell,"quantity":2,"instrument":{"symbol":"SPXW  261216P06890000"}},
        {"legId":2,"instruction":buy,"quantity":2,"instrument":{"symbol":"SPXW  261216P06870000"}}],
        "orderActivityCollection":[{"executionType":"FILL","executionLegs":[{"legId":1,"quantity":1,"price":price},{"legId":1,"quantity":1,"price":price},{"legId":2,"quantity":2,"price":0.30}]}]})
    }
    #[test]
    fn long_profits_never_fund_spread_losses_or_vice_versa() {
        for (spread, outside, loss) in [(-10000, 25000, 10000), (8000, -3000, 3000), (-2000, -3000, 5000)] {
            let mut d=json!({"trades":2,"pnl":spread+outside,"day":"261216","contracts":{},
                "flat":true,"external":{"pnl":outside,"reserve":0,"open":{}}});
            reconcile(&mut d,&[],&json!({"fills":[]})).unwrap();
            assert_eq!(d["lossUsed"],loss);
            let a=json!({"complete":true,"daily":d});
            let s=Settings{loss:20000,trades:4,paused:false};
            assert!(check(&s,&a,20000-loss,"261216").is_ok());
            assert!(check(&s,&a,20001-loss,"261216").is_err());
        }
    }

    #[test]
    fn canceled_partial_counts_executions_only() {
        let mut entry = order(true);
        for i in 0..2 {
            entry["orderLegCollection"][i]["quantity"] = json!(30);
        }
        entry["status"] = json!("WORKING");
        assert!(summarize(&[entry.clone()], "261216").is_none());
        entry["status"] = json!("CANCELED");
        let day = summarize(&[entry, order(false)], "261216").unwrap();
        assert_eq!(day["trades"], 1);
        assert_eq!(day["flat"], true);
        assert_eq!(day["pnl"], -10000);
    }
    #[test]
    fn two_spreads_count_once_and_loss_reduces_next_allowance() {
        let d = summarize(&[order(false), order(true)], "261216").unwrap();
        assert_eq!(d["pnl"], -10000);
        assert_eq!(d["trades"], 1);
        assert_eq!(d["flat"], true);
        let a = json!({"complete":true,"daily":d});
        let mut s = Settings {
            loss: 210000,
            trades: 2,
            paused: false,
        };
        assert!(check(&s, &a, 200000, "261216").is_ok());
        assert!(check(&s, &a, 200001, "261216").is_err());
        assert!(check(&s, &a, 1, "261217").is_err());
        s.paused = true;
        assert!(check(&s, &a, 1, "261216").is_err());
        s.paused = false;
        s.trades = 1;
        assert!(check(&s, &a, 1, "261216").is_err());
    }
    #[test]
    fn reject_unbalanced_missing_split_fills_and_duplicate_orders() {
        let mut x = order(true);
        assert_eq!(summarize(&[x.clone()], "261216").unwrap()["flat"], false);
        assert!(summarize(&[x.clone(), x.clone()], "261216").is_none());
        x["orderActivityCollection"][0]["executionLegs"][2]["quantity"] = json!(1);
        assert!(summarize(&[x], "261216").is_none());
    }
    #[test]
    fn open_exposure_consumes_budget_even_after_a_profit(){
        let s=Settings{loss:100000,trades:3,paused:false};
        let mut a=json!({"complete":true,"daily":{"flat":false,"reconciled":true,"reserved":60000,
            "day":"261216","trades":1,"pnl":5000}});
        assert!(check(&s,&a,40000,"261216").is_ok());
        assert!(check(&s,&a,40001,"261216").is_err());
        a["daily"]["pnl"]=json!(-20000);
        assert!(check(&s,&a,20001,"261216").is_err());
        a["daily"]["reconciled"]=json!(false);
        assert!(check(&s,&a,1,"261216").is_err());
    }
    #[test]
    fn gross_profit_does_not_expand_budget() {
        let s = Settings {
            loss: 10000,
            trades: 2,
            paused: false,
        };
        let mut a =
            json!({"complete":true,"daily":{"day":"261216","flat":true,"pnl":5000,"trades":1}});
        assert!(check(&s, &a, 10001, "261216").is_err());
        assert!(check(&Settings::default(), &a, 1, "261216").is_err());
        a["complete"] = json!(false);
        assert!(check(&s, &a, 1, "261216").is_err());
    }

    #[test]
    fn order_offsets_are_explicit_and_preserve_the_eastern_day() {
        let utc = order_time("2026-12-17T04:59:59.123Z").unwrap();
        for raw in [
            "2026-12-17T04:59:59.123+0000",
            "2026-12-16T23:59:59.123-0500",
            "2026-12-17T10:29:59.123+0530",
            "2026-12-17T04:59:59.123+00:00",
        ] {
            assert_eq!(order_time(raw), Some(utc));
        }
        assert_eq!(utc.with_timezone(&New_York).format("%y%m%d").to_string(), "261216");
        for raw in ["", "ééé", "2026-02-30T12:00:00+0000", "2026-12-16T12:00:00",
            "2026-12-16T12:00:00+2400", "2026-12-16T12:00:00-0560",
            "2026-12-16T12:00:00+000", "2026-12-16T12:00:00+0000junk",
            "2026-12-16T12:00:00-0000", "2026-12-16T12:00:00Z+0000"] {
            assert!(order_time(raw).is_none(), "{raw}");
        }
    }

    #[test]
    fn compact_close_times_count_split_fills_once_and_preserve_risk_limits() {
        let mut entry = order(true);
        entry["enteredTime"] = json!("2026-12-16T14:59:59+0000");
        let mut exit = order(false);
        exit["closeTime"] = json!("2026-12-17T04:59:59+0000");
        exit["orderActivityCollection"][0]["executionLegs"][0]["price"] = json!(0.95);
        exit["orderActivityCollection"][0]["executionLegs"][1]["price"] = json!(1.00);
        let mut daily = summarize(&[exit.clone(), entry.clone()], "261216").unwrap();
        assert_eq!(daily["trades"], 1);
        assert_eq!(daily["pnl"], 500);
        assert!(reconcile(&mut daily, &[json!({"symbol":"unexpected","qty":1})],
                           &json!({"fills":[]})).is_none());
        reconcile(&mut daily, &[], &json!({"fills":[]})).unwrap();
        let mut view = json!({"complete":true,"daily":daily});
        let mut settings = Settings { loss: 20000, trades: 2, paused: false };
        assert!(check(&settings, &view, 20000, "261216").is_ok());
        assert!(check(&settings, &view, 20001, "261216").is_err());
        settings.trades = 1;
        assert!(check(&settings, &view, 1, "261216").is_err());
        settings.trades = 2;
        view["complete"] = json!(false);
        assert!(check(&settings, &view, 1, "261216").is_err());
        assert!(summarize(&[exit.clone(), exit.clone()], "261216").is_none());
        exit["closeTime"] = json!("2026-12-17T05:00:00+0000");
        assert_eq!(summarize(&[entry, exit.clone()], "261216").unwrap()["flat"], false);
        // A malformed close must never fall back to a plausible entry time.
        for bad in [json!("2026-12-16T15:00:00"), json!(""), json!(123)] {
            exit["closeTime"] = bad;
            assert!(summarize(&[exit.clone()], "261216").is_none());
        }
    }
}
