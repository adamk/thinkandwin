pub mod package;
pub mod recovery;
mod remainder;
pub(super) mod positions;
pub(crate) mod schedule;
use schedule::Schedule;
use super::condor;
use super::{account_token, portfolio::snapshot, ticket::session, ACCOUNT_SESSION};
use chrono::{Utc,Timelike};
use chrono_tz::America::New_York;
use remainder::opened;
use serde_json::{json, Value as V};
use std::{sync::Mutex, time::Duration};

const CHANGED: &str = "Account or order changed. Refresh and check Schwab.";
const QUOTES: &str = "Local exits paused · Quotes stale or unavailable. Retrying snapshots. No exit sent.";
const UNKNOWN: &str = "Outcome unknown. Verify at Schwab before further action.";
pub(super) fn cents(v: &V) -> Option<i64> {
    let n = v.as_f64()? * 100.;
    (n >= 0. && n < 10000000. && (n - n.round()).abs() < 1e-6).then_some(n.round() as i64)
}
pub(super) fn single(o: &V) -> bool {
    o["orderStrategyType"] == "SINGLE"
        && (o["childOrderStrategies"].is_null()
            || o["childOrderStrategies"]
                .as_array()
                .is_some_and(Vec::is_empty))
}
fn size(f: &V) -> i64 {
    f["quantity"].as_i64().unwrap_or(1)
}
fn gross(f: &V) -> i64 {
    f["gross"]
        .as_i64()
        .unwrap_or_else(|| f["credit"].as_i64().unwrap_or(0) * size(f))
}
fn fill(o: &V, pos: &[V], day: &str) -> Option<V> {
    let f = entry_execution(o, day)?;
    matches_position(&f, pos).then_some(f)
}
fn matches_position(f: &V, pos: &[V]) -> bool {
    if f["kind"].is_string(){return condor::matches_position(f,pos)}
    pos.len() == 2
        && [("short", -1.), ("long", 1.)].iter().all(|(key, sign)| {
            pos.iter()
                .any(|p| p["symbol"] == f[*key] && p["qty"].as_f64() == Some(sign * size(f) as f64))
        })
}
fn entry_execution(o: &V, day: &str) -> Option<V> {
    if o["complexOrderStrategyType"]==condor::STRATEGY {
        let (f,opening)=condor::execution(o,day,true)?;
        return opening.then_some(f)
    }
    let (count, requested) = super::limits::executed(o, true)?;
    if !single(o)
        || requested > 30
        || o["orderType"] != "NET_CREDIT"
        || o["complexOrderStrategyType"] != "VERTICAL"
        || count > 30
    {
        return None;
    }
    let legs = o["orderLegCollection"].as_array()?;
    if legs.len() != 2 {
        return None;
    }
    if legs[0]["legId"] == legs[1]["legId"] {
        return None;
    }
    let leg = |instruction: &str| -> Option<_> {
        let l = legs.iter().find(|l| l["instruction"] == instruction)?;
        let symbol = l["instrument"]["symbol"].as_str()?;
        if l["instrument"]["assetType"] != "OPTION"
            || symbol.len() != 21
            || !symbol.is_ascii()
            || !symbol.starts_with(&format!("SPXW  {day}"))
        {
            return None;
        }
        Some((
            symbol,
            super::limits::leg_total(o, l, count)?,
            symbol[13..].parse::<i64>().ok()?,
        ))
    };
    let (s, bid, k) = leg("SELL_TO_OPEN")?;
    let (l, ask, w) = leg("BUY_TO_OPEN")?;
    let width = (k - w).abs() / 10;
    if s[12..13] != l[12..13]
        || !matches!(
            (&s[12..13], k.cmp(&w)),
            ("P", std::cmp::Ordering::Greater) | ("C", std::cmp::Ordering::Less)
        )
        || bid <= ask
        || bid - ask < count
        || bid - ask >= width * count
    {
        return None;
    }
    let mut f = json!({"id":o["orderId"].as_u64()?.to_string(),"short":s,"long":l,"credit":(bid-ask)/count,"width":width,"day":day});
    if count > 1 {
        f["quantity"] = json!(count);
        f["gross"] = json!(bid - ask);
    }
    if requested > count {
        f["requested"] = json!(requested);
        f["working"] = json!(!matches!(
            o["status"].as_str(),
            Some("CANCELED" | "EXPIRED")
        ));
    }
    Some(f)
}

pub(super) fn actions(rows: &[V], pos: &[V], day: &str) -> V {
    let mut cancel = vec![];
    let fills=positions::groups(rows,pos,day);
    let fill=fills.as_ref().and_then(|v|v.first());
    for o in rows {
        if !single(o)
            || o["cancelable"] != true
            || !matches!(
                o["status"].as_str(),
                Some(
                    "WORKING"
                        | "QUEUED"
                        | "ACCEPTED"
                        | "PENDING_ACTIVATION"
                        | "AWAITING_CONDITION"
                        | "PARTIALLY_FILLED"
                )
            )
        {
            continue;
        }
        if let (Some(id), Some(legs)) = (o["orderId"].as_u64(), o["orderLegCollection"].as_array())
        {
            let detail = legs
                .iter()
                .map(|l| {
                    Some(format!(
                        "{} {} {}",
                        l["instruction"].as_str()?,
                        l["quantity"].as_f64()?,
                        l["instrument"]["symbol"].as_str()?
                    ))
                })
                .collect::<Option<Vec<_>>>();
            if let Some(d) = detail.filter(|d| !d.is_empty()) {
                cancel.push(json!({"id":id.to_string(),"legs":d.join(" · "),"editable":o["complexOrderStrategyType"]!=condor::STRATEGY&&o["editable"]==true&&o["filledQuantity"].as_f64()==Some(0.),"kind":o["orderType"].as_str(),"status":o["status"].as_str(),"price":o["price"].as_f64().map(|v|v.to_string()),"remaining":o["remainingQuantity"].as_f64().map(|v|v.to_string())}));
            }
        }
    }
    json!({"cancel":cancel,"fill":fill,"fills":fills})
}
fn client() -> Result<reqwest::Client, String> {
    crate::http::pooled(true)
        .map_err(|_| CHANGED.into())
}
#[tauri::command]
pub async fn cancel_live(order: V, suffix: String, confirmation: String) -> Result<String, String> {
    let _lock = ACCOUNT_SESSION.lock().await;
    let id = order["id"]
        .as_str()
        .ok_or(CHANGED)?
        .parse::<u64>()
        .map_err(|_| CHANGED)?;
    if confirmation != format!("CANCEL {id}") {
        return Err(CHANGED.into());
    }
    let token = account_token().await?;
    let (mut a, base) = snapshot(&token).await?;
    recovery::decorate(&mut a,&base);
    if a["suffix"] != suffix
        || !a["management"]["cancel"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|item| item == &order))
    {
        return Err(CHANGED.into());
    }
    for i in 0..SLOTS {SLOT.sync_scope(i,||recovery::check_cancel(id))?;}
    let http=client()?;
    for i in 0..SLOTS {SLOT.sync_scope(i,||recovery::record_cancel(id,&base))?;}
    let result = http
        .delete(format!("{base}/orders/{id}"))
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|_| UNKNOWN)?;
    if !result.status().is_success() {
        return Err("Cancellation not confirmed. Check the order at Schwab.".into());
    }
    let status = super::account_get(&format!("{base}/orders/{id}"), &token).await;
    Ok(match status {
        Ok(o) if o["orderId"].as_u64() == Some(id) && o["status"] == "CANCELED" => {
            "Schwab confirms cancellation. Check for partial fills."
        }
        Ok(o) if o["status"] == "FILLED" => "Order filled before cancellation. Check positions.",
        _ => "Cancellation requested. Final status unconfirmed. Check Schwab.",
    }
    .into())
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
enum StopLimit {
    Fixed,
    Buffer(i64),
}
#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct Plan {
    #[serde(default,skip_serializing_if="Option::is_none")]
    stop_limit: Option<StopLimit>,
    #[serde(default,skip_serializing_if="Option::is_none")]
    package: Option<package::Authorization>,
    #[serde(default)]
    schedule: Option<Schedule>,
    take: i64,
    multiple: i64,
    fill: V,
    base: String,
    target: i64,
    stop: i64,
    cap: i64,
    key: String,
}
struct State {
    last_full_close: Option<u64>,
    claim:Option<String>,
    health: V,
    waiting: bool,
    plan: Option<Plan>,
    message: String,
    busy: bool,
    attempted: bool,
}
// Every broker write is still serialized by ACCOUNT_SESSION. Each monitor and
// reconciliation task carries its journal index across await and worker hops.
// Missing scope is a programmer error, never silently select another journal.
const SLOTS:usize=5;
tokio::task_local! { pub(super) static SLOT: usize; }
fn slot()->usize { SLOT.with(|i|*i) }
fn state()->&'static Mutex<State>{ &STATES[slot()] }
static STATES: [Mutex<State>; SLOTS] = [const { Mutex::new(State {
    last_full_close: None,
    claim:None,
    health: V::Null,
    waiting: false,
    plan: None,
    message: String::new(),
    busy: false,
    attempted: false,
}) }; SLOTS];
fn eligible(a: &V, f: &V) -> bool {
    f.is_object()
        && f["working"] != true
        && positions::contains(a,f)
        && a["complete"] == true
        && a["orders"].as_array().is_some_and(|rows|rows.iter().all(|o|
            positions::terminal(o) || independent(o,f)))
}
fn independent(o:&V,f:&V)->bool {
    o["local"]==true && o["symbols"].as_array().is_some_and(|ls|
        !ls.is_empty() && ls.iter().all(|l| l.as_str().is_some_and(|id|!positions::symbols(f).contains(&id))))
}
fn thresholds(f: &V, take: i64, multiple: i64, cap: i64) -> Result<(i64, i64), String> {
    thresholds_mode(f, take, multiple, cap, true)
}
fn thresholds_mode(f: &V, take: i64, multiple: i64, cap: i64, nearest: bool) -> Result<(i64, i64), String> {
    let c = f["credit"].as_i64().ok_or(CHANGED)?;
    if !(1..=100).contains(&take) || !matches!(multiple, 15 | 20 | 30) || c <= 0 || c > 10000000 {
        return Err(CHANGED.into());
    }
    let n = opened(f);
    if !(1..=30).contains(&n) {
        return Err(CHANGED.into());
    }
    let total = gross(f);
    // Pending entries from earlier releases retain their reviewed rounding rule.
    let target = if take == 100 { 0 } else if nearest && total > 5 * n {
        ((total * (100 - take) + 250 * n) / (500 * n)).max(1).min((total - 1) / (5 * n)) * 5
    } else {
        total * (100 - take) / (500 * n) * 5
    };
    if take != 100 && target < 5 {
        return Err(
            "No valid positive target debit. Review the credit or use manual exits.".into(),
        );
    }
    let stop = (gross(f) * multiple + 50 * n - 1) / (50 * n) * 5;
    if cap < stop || cap % 5 != 0 || cap >= f["width"].as_i64().ok_or(CHANGED)? {
        return Err("Check target, stop and maximum debit. Use 0.05 steps below width.".into());
    }
    Ok((target, stop))
}
fn debit(chain: &V, f: &V, now: i64) -> Option<i64> {
    let rows = chain["quotes"].as_array()?;
    let get = |side: &str, field: &str| -> Option<_> {
        let q = rows.iter().find(|q| q["symbol"] == f[side])?;
        let t = q["time"].as_i64()?;
        if !(now - 4999..=now).contains(&t) {
            return None;
        }
        Some((cents(&q[field])?, t))
    };
    let (ask, t) = get("short", "ask")?;
    let (bid, u) = get("long", "bid")?;
    let d = ask - bid;
    (t.abs_diff(u) <= 1500 && d > 0 && d < f["width"].as_i64()?).then_some(d)
}
// Observations never authorize submissions. Only the plan that initiated the
// request may publish its check. Discard results after an edit or disarm.
async fn probe(f: &V, plan: Option<&Plan>) -> Option<(i64,Option<crate::execution::Market>)> {
    let start = std::time::Instant::now();
    let result = crate::market::monitor::monitor_pair(
        f["short"].as_str()?.into(),
        f["long"].as_str()?.into(),
    ).await;
    let now = Utc::now().timestamp_millis();
    let price = result.as_ref().ok()
        .and_then(|pair| {
            let chain=serde_json::to_value(pair).ok()?;
            let price=debit(&chain,f,now)?;
            crate::execution::quote_seen(pair.oldest);
            Some((price,crate::execution::Market::from_chain(&chain,f["short"].as_str()?,f["long"].as_str()?)))
        });
    if let Some(p) = plan {
        let mut s = state().lock().unwrap();
        if !current(&s, p) { return None; }
        if s.health["key"] != p.key { s.health = json!({"key":p.key}); }
        s.health["latency"] = json!(start.elapsed().as_millis() as u64);
        if let (Ok(pair), Some((mark, _))) = (&result, price) {
            // Display only. Manual closes still fetch and validate independent quotes.
            s.health["displayMark"] = json!({"debit":mark,"short":f["short"],"long":f["long"]});
            s.health["last"] = json!(now);
            s.health["oldest"] = json!(pair.oldest);
            s.health["source"] = json!(pair.source);
            s.health["error"] = V::Null;
        } else {
            s.health["displayMark"] = V::Null;
            s.health["error"] = json!(result.err().unwrap_or_else(|| "Invalid closing quote.".into()));
        }
    }
    price
}
async fn quote(f: &V) -> Option<i64> {
    probe(f, None).await.map(|(price,_)|price)
}
fn closing(p: &Plan, d: i64) -> Option<V> {
    let now = Utc::now().with_timezone(&New_York);
    closing_at(p, d, now.date_naive(), now.hour()*60+now.minute())
}
// A stop and a scheduled close share one decision and the same durable claim.
fn closing_at(p: &Plan, d: i64, date: chrono::NaiveDate, minute: u32) -> Option<V> {
    let limit = if p.take != 100 && d <= p.target {
        p.target
    } else if d >= p.stop {
        p.cap
    } else if p.take == 100 {
        p.schedule.as_ref()?.limit_at(date,minute,d,p.fill["width"].as_i64()?)?
    } else {
        return None;
    };
    Some(close_payload(&p.fill, limit))
}
fn close_payload(fill: &V, limit: i64) -> V {
    sized_close(fill, limit, size(fill))
}
fn sized_close(fill: &V, limit: i64, quantity: i64) -> V {
    if fill["kind"].is_string(){
        return condor::payload(&fill["legs"],fill["kind"]=="RIC",false,quantity,limit)
    }
    let leg = |key: &str, action: &str| json!({"instruction":action,"quantity":quantity,"instrument":{"symbol":fill[key],"assetType":"OPTION"}});

    json!({"orderStrategyType":"SINGLE","complexOrderStrategyType":"VERTICAL","duration":"DAY","session":"NORMAL","orderType":"NET_DEBIT","price":format!("{}.{:02}",limit/100,limit%100),"orderLegCollection":[leg("short","BUY_TO_CLOSE"),leg("long","SELL_TO_CLOSE")]})
}
fn current(s: &State, p: &Plan) -> bool {
    s.plan.as_ref().is_some_and(|v| v.key == p.key)
}
fn update(p: &Plan, msg: String, stop: bool) {
    let mut s = state().lock().unwrap();
    if current(&s, p) {
        s.message = msg;
        if stop {
            if recovery::remove_plan(p).is_err() {
                s.message.push_str(" Journal unavailable. Check Schwab.");
            }
            s.plan = None;
        }
    }
}
fn today() -> String {
    Utc::now()
        .with_timezone(&New_York)
        .format("%y%m%d")
        .to_string()
}
async fn watch(p: Plan) {
    if p.package.is_some() || p.fill["kind"].is_string() {
        package::watch(p).await;
        return;
    }
    let mut checked = std::time::Instant::now();
    loop {
        if !current(&state().lock().unwrap(), &p) {
            return;
        }
        if !session() || p.fill["day"] != today() {
            update(
                &p,
                "Session ended. Monitoring stopped. Check Schwab.".into(),
                true,
            );
            return;
        }
        if checked.elapsed() >= Duration::from_secs(30) {
            let _lock = ACCOUNT_SESSION.lock().await;
            if !current(&state().lock().unwrap(), &p) {
                return;
            }
            if recheck(&p).await.is_err() {
                update(
                    &p,
                    "Local exits stopped. Verify the account and position at Schwab.".into(),
                    true,
                );
                return;
            }
            checked = std::time::Instant::now();
        }
        let Some((d,_)) = probe(&p.fill, Some(&p)).await else {
            update(&p, QUOTES.into(), false);
            tokio::time::sleep(Duration::from_secs(2)).await;
            continue;
        };
        let credit = gross(&p.fill) as f64 * size(&p.fill) as f64 / opened(&p.fill) as f64;
        let total = (d * size(&p.fill)) as f64;
        crate::market::context::mark(&p.fill, credit-total, Utc::now().timestamp_millis());
        let target = if p.take == 100 {
            "No profit target".to_string()
        } else {
            format!("Target ≤ {:.2}", p.target as f64 / 100.)
        };
        update(&p,format!("Local · 2s between requests · Debit {:.2} · Est. gross P&L ${:+.2} · {:.1}% captured · {} · Stop ≥ {:.2} · Stop cap {:.2} · {} ET",d as f64/100.,credit-total,100.*(credit-total)/credit,target,p.stop as f64/100.,p.cap as f64/100.,Utc::now().with_timezone(&New_York).format("%T")),false);
        if closing(&p, d).is_some() {
            update(&p, "Trigger observed · Rechecking position and quotes. No confirmed fill.".into(), false);
            let _lock = ACCOUNT_SESSION.lock().await;
            if !current(&state().lock().unwrap(), &p) {
                return;
            }
            let result = trigger(&p).await;
            match result {
                Ok(true) => return,
                Err(reason) if reason == QUOTES => update(&p, QUOTES.into(), false),
                Err(_) => {
                    update(&p,"Monitoring stopped. Account, position or orders unconfirmed. Verify with Schwab.".into(),true);
                    return;
                }
                Ok(false) => {}
            }
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}
async fn recheck(p: &Plan) -> Result<String, String> {
    let token = account_token().await?;
    let (a, base) = snapshot(&token).await?;
    if p.base != base || !eligible(&a, &p.fill) {
        return Err(CHANGED.into());
    }
    Ok(token)
}
async fn trigger(p: &Plan) -> Result<bool, String> {
    let submitted=crate::execution::Stamp::now();
    let token = recheck(p).await?;
    let base = &p.base;
    let Some((d,market)) = probe(&p.fill, Some(p)).await else {
        update(p, QUOTES.into(), false);
        return Ok(false);
    };
    let Some(payload) = closing(p, d) else {
        update(p, "Trigger cleared on confirmation · Monitoring locally.".into(), false);
        return Ok(false);
    };
    if p.take == 100 {
        let s = state().lock().unwrap();
        let now = Utc::now().timestamp_millis();
        if !current(&s,p) || s.health["key"] != p.key ||
            !s.health["oldest"].as_i64().is_some_and(|t| (0..5000).contains(&now.saturating_sub(t))) {
            return Err(QUOTES.into());
        }
    }
    submit_close(base, &token, &p.fill, payload, Some(&p.key),submitted,market,"Automated exit",None).await?;
    Ok(true)
}

fn can_manage(s: &State, base: &str, f: &V, key: Option<&str>) -> bool {
    !s.waiting
        && !s.busy
        && !s.attempted
        && match (&s.plan, key) {
            (None, None) => true,
            (Some(p), Some(k)) => p.key == k && p.base == base && p.fill == *f,
            _ => false,
        }
}

async fn submit_close(
    base: &str,
    token: &str,
    f: &V,
    payload: V,
    key: Option<&str>,
    submitted:crate::execution::Stamp, market:Option<crate::execution::Market>,kind:&str,deadline:Option<i64>,
) -> Result<(), String> {
    let http = client()?;
    let order = {
        let mut s = state().lock().unwrap();
        if !can_manage(&s, base, f, key) || !session() || f["day"] != today() {
            return Err(CHANGED.into());
        }
        if deadline.is_some_and(|t| Utc::now().timestamp_millis()>=t){return Err(QUOTES.into())}
        let order = recovery::closing_order(base, &payload, f, key)?;
        // A slow durable write can exhaust the quote lifetime. No HTTP attempt
        // has happened yet, so restore the prior claim only on this path.
        if let Some(t)=deadline {
            if Utc::now().timestamp_millis()>=t || !condor::active(f["day"].as_str().unwrap_or("")) {
                recovery::unsubmitted(&order,s.plan.as_ref())?;
                return Err(QUOTES.into());
            }
        }
        s.plan = None;
        s.busy = true;
        s.attempted = true;
        s.message = "Submitting closing limit. Verify at Schwab.".into();
        order
    };
    order.dispatch(submitted,kind,market,5000);
    let result = http
        .post(format!("{base}/orders"))
        .bearer_auth(token)
        .json(&payload)
        .send()
        .await;
    recovery::acknowledge(order, result).map(|_| ())
}

#[tauri::command]
pub async fn manual_close(
    fill: V,
    quantity: i64,
    suffix: String,
    limit: i64,
    confirmation: String,
    key: Option<String>,
) -> Result<(), String> {
    let submitted=crate::execution::Stamp::now();
    let _lock = ACCOUNT_SESSION.lock().await;
    let index=recovery::for_fill(&fill,key.as_deref())?;
    SLOT.scope(index, async {
    if limit < 5
        || limit % 5 != 0
        || limit >= fill["width"].as_i64().ok_or(CHANGED)?
        || !valid_close_request(&fill, quantity, &suffix, limit, &confirmation)
        || !session()
    {
        return Err(CHANGED.into());
    }
    let token = account_token().await?;
    let (a, base) = snapshot(&token).await?;
    if a["suffix"] != suffix || !eligible(&a, &fill) {
        return Err(CHANGED.into());
    }
    let (market,label,until)=if let Some(kind)=fill["kind"].as_str(){
        let (market,deadline)=condor::quote(&fill["legs"],fill["day"].as_str().ok_or(CHANGED)?).await?;
        if Utc::now().timestamp_millis()>=deadline {return Err(QUOTES.into())}
        (Some(market),if kind=="RIC"{"Manual close RIC"}else{"Manual close IC"},Some(deadline))
    }else{(probe(&fill,None).await.ok_or(QUOTES)?.1,"Manual close",None)};
    submit_close(
        &base,
        &token,
        &fill,
        sized_close(&fill, limit, quantity),
        key.as_deref(),submitted,market,label,until,
    )
    .await
    }).await
}

fn valid_close_request(f: &V, n: i64, suffix: &str, limit: i64, confirmation: &str) -> bool {
    if !(1..=30).contains(&n) || n > size(f) || f["working"] == true {
        return false;
    }
    let qty = if size(f) > 1 || f["opened"].is_number() {
        format!(" {n}")
    } else {
        String::new()
    };
    if let Some(kind)=f["kind"].as_str(){
        return confirmation==format!("CLOSE {kind} {suffix} {n} {}.{:02}",limit/100,limit%100)
    }
    confirmation == format!("CLOSE {suffix}{qty} {}.{:02}", limit / 100, limit % 100)
}
fn close_status(o: &V, id: u64, f: &V) -> Option<(bool, String)> {
    if f["kind"].is_string(){
        if o["orderId"].as_u64()!=Some(id) || o["status"]!="FILLED" {return None}
        let next=remainder::reduce(f,o)?;
        if size(&next)!=0 {return None}
        let value=gross(f)-next["closedDebit"].as_i64()?;
        let pnl=if f["kind"]=="RIC"{-value}else{value};
        return Some((true,format!("Close #{id} · FILLED · Four legs · Gross P&L ${pnl:+}")))
    }
    if o["orderId"].as_u64() != Some(id) || o["orderType"] != "NET_DEBIT" || !single(o) {
        return None;
    }
    let legs = o["orderLegCollection"].as_array()?;
    if legs.len() != 2 {
        return None;
    }
    let mut ids = Vec::new();
    for (side, action) in [("short", "BUY_TO_CLOSE"), ("long", "SELL_TO_CLOSE")] {
        let l = legs.iter().find(|l| {
            l["instruction"] == action
                && l["instrument"]["symbol"] == f[side]
                && l["quantity"].as_f64() == Some(size(f) as f64)
        })?;
        ids.push(l["legId"].as_u64());
    }
    let status = o["status"].as_str()?;
    let prefix = format!("Close #{id} · {status}");
    match status {
        "FILLED" if o["filledQuantity"].as_f64() == Some(size(f) as f64) => {
            let price = |index: usize| -> Option<i64> {
                let id = ids[index]?;
                let leg = legs.iter().find(|l| l["legId"].as_u64() == Some(id))?;
                super::limits::leg_total(o, leg, size(f))
            };
            let detail = match (price(0), price(1), Some(gross(f))) {
                (Some(b), Some(s), Some(c)) if b >= s && ids[0] != ids[1] => format!(
                    " · Debit {:.2} · Gross P&L ${:+}",
                    (b - s) as f64 / (100 * size(f)) as f64,
                    c - f["closedDebit"].as_i64().unwrap_or(0) - b + s
                ),
                _ => " · Execution prices unavailable".into(),
            };
            Some((true, format!("{prefix}{detail}")))
        }
        "CANCELED" | "EXPIRED" | "REJECTED" | "REPLACED" => Some((
            true,
            format!("{prefix} · Check remaining position. Local exits off."),
        )),
        "WORKING" | "QUEUED" | "ACCEPTED" | "PENDING_CANCEL" | "PENDING_ACTIVATION"
        | "AWAITING_CONDITION" | "PARTIALLY_FILLED" => {
            Some((false, format!("{prefix} · Fill unconfirmed")))
        }
        _ => None,
    }
}
#[tauri::command]
pub async fn arm_live(
    fill: V,
    suffix: String,
    take: i64,
    multiple: i64,
    cap: i64,
    schedule: Option<Schedule>,
    key: Option<String>,
    confirmation: String,
) -> Result<(), String> {
    let _lock = ACCOUNT_SESSION.lock().await;
    let index=recovery::for_fill(&fill,key.as_deref())?;
    SLOT.scope(index, async {
    if fill["kind"].is_string(){return Err("Use the four-leg exit editor for condors.".into())}
    let verb = if key.is_some() { "UPDATE" } else { "ARM" };
    if confirmation != format!("{verb} {suffix}") || !session() {
        return Err("Confirm during regular hours.".into());
    }
    let (a, base) = snapshot(&account_token().await?).await?;
    if a["suffix"] != suffix || !eligible(&a, &fill) {
        return Err(CHANGED.into());
    }
    schedule::validate(take,schedule.as_ref(),fill["width"].as_i64().ok_or(CHANGED)?,&today())?;
    let (target, stop) = thresholds(&fill, take, multiple, cap)?;
    let d = quote(&fill).await.ok_or(QUOTES)?;
    if d <= target || d >= stop {
        return Err("Trigger already crossed. Manage directly at Schwab.".into());
    }
    let p = Plan {
        stop_limit: Some(if cap==stop {StopLimit::Buffer(0)} else {StopLimit::Fixed}),
        package: None,
        schedule,
        take,
        multiple,
        fill,
        base,
        target,
        stop,
        cap,
        key: uuid::Uuid::new_v4().to_string(),
    };
    {
        let mut s = state().lock().unwrap();
        if !can_manage(&s, &p.base, &p.fill, key.as_deref()) || !session() {
            return Err(CHANGED.into());
        }
        recovery::save_plan(&p, key.as_deref())?;
        s.plan = Some(p.clone());
        s.message = "Armed · Checking quotes locally.".into();
    }
    tauri::async_runtime::spawn(SLOT.scope(slot(),watch(p)));
    Ok(())
    }).await
}
#[tauri::command]
pub fn monitor_status() -> V {
    let slots:Vec<V>=(0..SLOTS).map(|i|SLOT.sync_scope(i,slot_status)).collect();
    let mut all=json!({});
    for field in ["armed","busy","tracking","attempted","waiting"] {
        all[field]=json!(slots.iter().any(|s|s[field]==true));
    }
    all["slots"]=json!(slots);
    all
}
fn slot_status()->V {
    let s = state().lock().unwrap();
    let health = s.plan.as_ref().filter(|p| s.health["key"] == p.key).map(|_| &s.health);
    json!({"slot":slot(),"lastFullClose":s.last_full_close.map(|id|id.to_string()),"claim":s.claim,"health":health,"tracking":recovery::running(),"rules":s.plan.as_ref().map(|p|json!({"package":p.package.as_ref().map(|a|&a.levels),"day":p.fill["day"],"id":p.fill["id"],"take":p.take,"multiple":p.multiple,"cap":p.cap,"schedule":p.schedule})),"key":s.plan.as_ref().map(|p|&p.key),"attempted":s.attempted,"armed":s.waiting||s.plan.is_some(),"waiting":s.waiting,"busy":s.busy,"message":s.message})
}
#[tauri::command]
pub async fn disarm_live(index:usize, key:Option<String>, claim:Option<String>) -> Result<(), String> {
    let _guard = ACCOUNT_SESSION.lock().await;
    if index>=SLOTS{return Err(CHANGED.into())}
    SLOT.sync_scope(index,||{
        let status=slot_status();
        if status["key"]!=json!(key) || status["claim"]!=json!(claim) || (key.is_none()&&claim.is_none()) {return Err(CHANGED.into())}
        disarm_one()
    })
}
pub(super) fn disarm_locked()->Result<(),String>{
    for i in 0..SLOTS {
        SLOT.sync_scope(i,||{
            if slot_status()["armed"]==true {disarm_one()?}
            Ok::<(),String>(())
        })?;
    }
    Ok(())
}
fn disarm_one() -> Result<(), String> {
    let mut s = state().lock().unwrap();
    if s.busy || (!s.waiting && s.plan.is_none()) {
        return Err("Check Schwab for any submitted order.".into());
    }
    recovery::disarm()?;
    s.plan = None;
    s.claim=None;
    s.waiting = false;
    s.message = "Disarmed. No pending order was canceled.".into();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (V, Vec<V>) {
        let short = "SPXW  261216P06890000";
        let long = "SPXW  261216P06870000";
        let legs = |id: i64, s: &str, i: &str| json!({"legId":id,"quantity":1,"instruction":i,"instrument":{"assetType":"OPTION","symbol":s}});
        (
            json!({"orderId":1001,"status":"FILLED","orderStrategyType":"SINGLE","complexOrderStrategyType":"VERTICAL","orderType":"NET_CREDIT","filledQuantity":1,"price":0.60,
        "orderLegCollection":[legs(1,short,"SELL_TO_OPEN"),legs(2,long,"BUY_TO_OPEN")],
        "orderActivityCollection":[{"executionType":"FILL","executionLegs":[{"quantity":1,"legId":2,"price":0.30},{"quantity":1,"legId":1,"price":1.00}]}]}),
            vec![
                json!({"symbol":short,"qty":-1}),
                json!({"symbol":long,"qty":1}),
            ],
        )
    }
    #[test]
    fn independent_groups_scale_and_reconcile_daily_risk(){
        let (mut first,mut pos)=fixture();
        first["enteredTime"]=json!("2026-12-16T15:00:00Z");
        let mut second=first.clone();
        second["orderId"]=json!(1002);
        for (i,s) in ["SPXW  261216C07000000","SPXW  261216C07010000"].iter().enumerate(){
            second["orderLegCollection"][i]["instrument"]["symbol"]=json!(s);
            pos.push(json!({"symbol":s,"qty":if i==0{-1}else{1}}));
        }
        let mut add=first.clone();
        add["orderId"]=json!(1003);
        add["enteredTime"]=json!("2026-12-16T15:01:00Z");
        add["orderActivityCollection"][0]["executionLegs"][1]["price"]=json!(1.11);
        pos[0]["qty"]=json!(-2);
        pos[1]["qty"]=json!(2);
        let rows=vec![second.clone(),add.clone(),first.clone()];
        let m=actions(&rows,&pos,"261216");
        let fs=m["fills"].as_array().unwrap();
        assert_eq!(fs.len(),2);
        let f=fs.iter().find(|v|v["id"]=="1003").unwrap();
        assert_eq!(size(f),2);
        assert_eq!(gross(f),151);
        let mut d=super::super::limits::summarize(&rows,"261216").unwrap();
        super::super::limits::reconcile(&mut d,&pos,&m).unwrap();
        assert_eq!(d["pnl"],0);
        assert_eq!(d["trades"],3);
        assert_eq!(d["reserved"],477900);
        let mut a=json!({"management":m,"daily":d,"complete":true,"orders":[]});
        assert_eq!(positions::entry_check(&a,&add,600000,193000,0).unwrap(),Some(f.clone()));
        assert!(positions::entry_check(&a,&add,500000,193000,0).is_err());
        add["orderLegCollection"][1]["instrument"]["symbol"]=json!("SPXW  261216P06850000");
        assert!(positions::entry_check(&a,&add,600000,193000,0).is_err());
        a["orders"]=json!([{"status":"WORKING","local":true,"symbols":positions::symbols(&fs[0])}]);
        assert_ne!(eligible(&a,&fs[0]),eligible(&a,&fs[1]));
        a["orders"][0]["local"]=json!(false);
        assert!(!eligible(&a,&fs[1]));
        pos[0]["qty"]=json!(-1);
        assert!(actions(&rows,&pos,"261216")["fills"].is_null());
        assert!(super::super::limits::reconcile(&mut d,&pos,&m).is_none());
    }
    #[test]
    fn slot_state_is_isolated_and_nested_scopes_restore_identity(){
        SLOT.sync_scope(1,||{
            assert_eq!(slot(),1);
            SLOT.sync_scope(2,||assert_eq!(slot(),2));
            assert_eq!(slot(),1);
        });
        assert!(SLOT.try_with(|n|*n).is_err());
    }
    #[test]
    fn larger_positions_require_both_legs_and_close_full_size() {
        for n in [20, 30, 31] {
            let (mut o, mut pos) = fixture();
            o["filledQuantity"] = json!(n);
            for i in 0..2 {
                o["orderLegCollection"][i]["quantity"] = json!(n);
                o["orderActivityCollection"][0]["executionLegs"][i]["quantity"] = json!(n);
            }
            pos[0]["qty"] = json!(-n);
            pos[1]["qty"] = json!(n);
            let result = fill(&o, &pos, "261216");
            if n == 31 {
                assert!(result.is_none());
                continue;
            }
            let f = result.unwrap();
            assert_eq!(gross(&f), 70 * n);
            assert_eq!(thresholds(&f, 50, 20, 140).unwrap(), (35, 140));
            let payload = close_payload(&f, 35);
            for i in 0..2 {
                assert_eq!(payload["orderLegCollection"][i]["quantity"], n);
            }
            pos[1]["qty"] = json!(n - 1);
            assert!(fill(&o, &pos, "261216").is_none());
        }
    }
    #[test]
    fn partial_entry_requires_terminal_status_and_balanced_executions() {
        let (mut o, pos) = fixture();
        for i in 0..2 {
            o["orderLegCollection"][i]["quantity"] = json!(30);
        }
        o["status"] = json!("PARTIALLY_FILLED");
        o["remainingQuantity"] = json!(29);
        let f = fill(&o, &pos, "261216").unwrap();
        assert!(!matches_entry(&f, 1001, &o));
        o["status"] = json!("CANCELED");
        let f = fill(&o, &pos, "261216").unwrap();
        assert!(matches_entry(&f, 1001, &o));
        assert_eq!(
            close_payload(&f, 35)["orderLegCollection"][0]["quantity"],
            1
        );
        o["orderLegCollection"][1]["quantity"] = json!(29);
        assert!(fill(&o, &pos, "261216").is_none());
    }
    #[test]
    fn paper_parity_execution_vector() {
        let v: V = serde_json::from_str(include_str!("../../../tests/vertical.json")).unwrap();
        let (mut o, mut pos) = fixture();
        o["filledQuantity"] = json!(3);
        for leg in o["orderLegCollection"].as_array_mut().unwrap() {
            leg["quantity"] = json!(3);
        }
        pos[0]["qty"] = json!(-3);
        pos[1]["qty"] = json!(3);
        o["orderActivityCollection"][0]["executionLegs"] = v["entry"].clone();
        let f = fill(&o, &pos, "261216").unwrap();
        assert_eq!(gross(&f) * 100, v["gross"].as_i64().unwrap());
        assert_eq!(thresholds(&f, 50, 20, 145).unwrap(), (35, 145));
        o["orderActivityCollection"][0]["executionLegs"] = v["exit"].clone();
        let total = |i: usize| super::super::limits::leg_total(&o, &o["orderLegCollection"][i], 2).unwrap();
        let paid = (total(0) - total(1)) * 100;
        assert_eq!(paid, v["paid"].as_i64().unwrap());
        let realized = (gross(&f) * 200 + 1) / 3 - paid;
        assert_eq!(realized, v["realized"].as_i64().unwrap());
        // Explicit mock fees only. The Live position feed does not supply actual charges.
        assert_eq!(realized - 2 * 4 * 65, v["realizedNet"].as_i64().unwrap());
        o["orderActivityCollection"][0]["executionLegs"] = v["final"].clone();
        let last = |i: usize| super::super::limits::leg_total(&o, &o["orderLegCollection"][i], 1).unwrap();
        let result = gross(&f) * 100 - paid - (last(0) - last(1)) * 100;
        assert_eq!(result, v["finalGross"].as_i64().unwrap());
        assert_eq!(result - 3 * 4 * 65, v["finalNet"].as_i64().unwrap());
    }
    #[test]
    fn multi_spread_split_fills_preserve_total_and_exit_size() {
        let (mut o, mut pos) = fixture();
        o["filledQuantity"] = json!(2);
        for i in 0..2 {
            o["orderLegCollection"][i]["quantity"] = json!(2);
        }
        pos[0]["qty"] = json!(-2);
        pos[1]["qty"] = json!(2);
        assert!(fill(&o, &pos, "261216").is_none());
        o["orderActivityCollection"][0]["executionLegs"] = json!([
          {"legId":1,"price":1.00,"quantity":1},{"legId":1,"price":1.01,"quantity":1},{"legId":2,"price":0.30,"quantity":2}]);
        let f = fill(&o, &pos, "261216").unwrap();
        assert_eq!(gross(&f), 141);
        assert_eq!(thresholds(&f, 50, 20, 145).unwrap(), (35, 145));
        let payload = close_payload(&f, 35);
        for i in 0..2 {
            assert_eq!(payload["orderLegCollection"][i]["quantity"], 2);
        }
        pos[1]["qty"] = json!(1);
        assert!(fill(&o, &pos, "261216").is_none());
    }
    #[test]
    fn requires_unique_real_fill_and_flat_other_positions() {
        let (mut o, mut pos) = fixture();
        let f = fill(&o, &pos, "261216").unwrap();
        assert_eq!(f["credit"], 70);
        assert!(fill(&o, &pos, "261217").is_none());
        assert!(actions(&[o.clone(), o.clone()], &pos, "261216")["fill"].is_null());
        let mut a = json!({"management":{"fill":f},"complete":true,"orders":[{"status":"FILLED"}]});
        assert!(eligible(&a, &f));
        a["orders"][0]["status"] = json!("WORKING");
        assert!(!eligible(&a, &f));
        pos[0]["qty"] = json!(-2);
        assert!(fill(&o, &pos, "261216").is_none());
        pos[0]["qty"] = json!(-1);
        o["orderActivityCollection"] = V::Null;
        assert!(fill(&o, &pos, "261216").is_none());
    }
    #[test]
    fn stale_and_unsynchronized_quotes_never_trigger() {
        let (o, pos) = fixture();
        let f = fill(&o, &pos, "261216").unwrap();
        let mut chain = json!({"quotes":[{"symbol":f["short"],"time":5000,"ask":1.60},{"symbol":f["long"],"time":5000,"bid":0.20}]});
        assert_eq!(debit(&chain, &f, 5001), Some(140));
        assert_eq!(debit(&chain, &f, 10000), None);
        assert_eq!(debit(&chain, &f, 20000), None);
        chain["quotes"][1]["time"] = json!(1000);
        assert_eq!(debit(&chain, &f, 5001), None);
    }
    #[test]
    fn exit_limits_use_actual_credit_and_reverse_both_legs() {
        let (o, pos) = fixture();
        let f = fill(&o, &pos, "261216").unwrap();
        assert_eq!(thresholds(&f, 60, 20, 150).unwrap(), (30, 140));
        assert_eq!(thresholds(&f, 63, 20, 150).unwrap(), (25, 140));
        assert_eq!(thresholds(&f, 99, 20, 150).unwrap(), (5, 140));
        for bad in [0, 101] {
            assert!(thresholds(&f, bad, 20, 150).is_err());
        }
        assert_eq!(thresholds(&f, 75, 20, 150).unwrap(), (20, 140));
        assert!(thresholds(&f, 50, 20, 135).is_err());
        let p = Plan {
            stop_limit: None,
            package: None,
            schedule: None,
            take: 50,
            multiple: 20,
            fill: f,
            base: String::new(),
            target: 35,
            stop: 140,
            cap: 150,
            key: "one".into(),
        };
        for d in [36, 139] {
            assert!(closing(&p, d).is_none())
        }
        assert_eq!(closing(&p, 35).unwrap()["price"], "0.35");
        for d in [140, 170] {
            let payload = closing(&p, d).unwrap();
            assert_eq!(payload["price"], "1.50");
            assert_eq!(payload["orderType"], "NET_DEBIT");
            assert_eq!(
                payload["orderLegCollection"][0]["instruction"],
                "BUY_TO_CLOSE"
            );
            assert_eq!(
                payload["orderLegCollection"][1]["instruction"],
                "SELL_TO_CLOSE"
            );
        }
    }
    #[test]
    fn cancel_only_standalone_cancelable_open_orders() {
        let (mut o, pos) = fixture();
        o["cancelable"] = json!(true);
        assert_eq!(actions(&[o.clone()], &pos, "261216")["cancel"], json!([]));
        o["status"] = json!("WORKING");
        assert_eq!(
            actions(&[o.clone()], &pos, "261216")["cancel"][0]["id"],
            "1001"
        );
        o["orderStrategyType"] = json!("TRIGGER");
        assert_eq!(actions(&[o], &pos, "261216")["cancel"], json!([]));
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Rules {
    #[serde(default,skip_serializing_if="Option::is_none")]
    package: Option<package::Levels>,
    #[serde(default)]
    schedule: Option<Schedule>,
    #[serde(default)]
    pub(super) nearest: bool,
    #[serde(default)]
    buffer: i64,
    take: i64,
    multiple: i64,
}
impl Rules {
    fn max_debit(&self, trigger: i64) -> Result<i64, String> {
        if self.buffer < 0 || self.buffer % 5 != 0 {
            return Err("Stop buffer must use positive nickel increments.".into());
        }
        trigger.checked_add(self.buffer).ok_or_else(|| CHANGED.into())
    }
    fn filled_levels(&self, f: &V) -> Result<(i64, i64), String> {
        schedule::validate(self.take,self.schedule.as_ref(),f["width"].as_i64().ok_or(CHANGED)?,&today())?;
        let n = opened(f);
        let cap = (gross(f) * self.multiple + 50 * n - 1) / (50 * n) * 5;
        thresholds_mode(f, self.take, self.multiple, self.max_debit(cap)?, self.nearest)
    }
    pub(super) fn levels(&self, credit: i64, width: i64) -> Result<(i64, i64), String> {
        schedule::validate(self.take,self.schedule.as_ref(),width,&today())?;
        if self.package.is_some() || !matches!(self.multiple, 15 | 20 | 30) {
            return Err(CHANGED.into());
        }
        let cap = (credit * self.multiple + 49) / 50 * 5;
        thresholds_mode(
            &json!({"credit":credit,"width":width}),
            self.take,
            self.multiple,
            self.max_debit(cap)?,
            self.nearest,
        )
    }
}
pub(super) fn ready() -> Result<(), String> {
    for i in 0..SLOTS {SLOT.sync_scope(i,ready_one)?;}
    Ok(())
}
fn ready_one()->Result<(),String>{
    recovery::empty()?;
    let s = state().lock().unwrap();
    if s.waiting || s.plan.is_some() || s.busy || s.attempted {
        return Err("Check existing monitor or prior exit before another entry.".into());
    }
    Ok(())
}

fn matches_entry(f: &V, id: u64, payload: &V) -> bool {
    if f["opened"].is_number() {
        return false;
    }
    let legs = &payload["orderLegCollection"];
    if f["kind"].is_string(){
        let n=f["requested"].as_i64().unwrap_or_else(||size(f));
        return f["id"]==id.to_string() && f["working"]!=true &&
            payload["complexOrderStrategyType"]==condor::STRATEGY &&
            *legs==condor::payload(&f["legs"],f["kind"]=="RIC",true,n,5)["orderLegCollection"]
    }
    f.is_object()
        && f["id"] == id.to_string()
        && f["short"] == legs[0]["instrument"]["symbol"]
        && f["long"] == legs[1]["instrument"]["symbol"]
        && legs[0]["quantity"].as_i64().unwrap_or(1)
            == f["requested"].as_i64().unwrap_or_else(|| size(f))
        && f["working"] != true
}
#[test]
fn preconfigured_exits_bind_both_legs_and_order() {
    let rules = Rules {
        package: None,
        schedule: None,
        nearest: true,
        buffer: 0,
        take: 50,
        multiple: 20,
    };
    assert_eq!(rules.levels(70, 2000).unwrap(), (35, 140));
    assert_eq!(rules.levels(85, 2000).unwrap(), (45, 170));
    assert!(rules.levels(5, 2000).is_err());
    let mut f = json!({"id":"102","short":"short","long":"long"});
    let p = json!({"orderLegCollection":[{"instrument":{"symbol":"short"}},{"instrument":{"symbol":"long"}}]});
    assert!(matches_entry(&f, 102, &p));
    assert!(!matches_entry(&f, 103, &p));
    f["long"] = json!("other");
    assert!(!matches_entry(&f, 102, &p));
}

#[cfg(test)]
mod close_tests {
    use super::*;
    #[test]
    fn verify_broker_status_and_both_close_legs() {
        let f = json!({"credit":70,"short":"S","long":"L"});
        let mut o = close_payload(&f, 35);
        assert_eq!(o["price"], "0.35");
        o["orderId"] = json!(123);
        o["status"] = json!("WORKING");
        assert!(!close_status(&o, 123, &f).unwrap().0);
        assert!(close_status(&o, 124, &f).is_none());
        o["status"] = json!("CANCELED");
        assert!(close_status(&o, 123, &f).unwrap().1.contains("CANCELED"));
        o["status"] = json!("FILLED");
        assert!(close_status(&o, 123, &f).is_none());
        o["filledQuantity"] = json!(1);
        o["orderLegCollection"][0]["legId"] = json!(8);
        o["orderLegCollection"][1]["legId"] = json!(9);
        o["orderActivityCollection"] = json!([{"executionType":"FILL","executionLegs":[{"legId":9,"quantity":1,"price":0.10},{"legId":8,"quantity":1,"price":0.40}]}]);
        let (done, msg) = close_status(&o, 123, &f).unwrap();
        assert!(done && msg.contains("0.30") && msg.contains("+40"));
        o["orderLegCollection"][1]["instruction"] = json!("SELL_TO_OPEN");
        assert!(close_status(&o, 123, &f).is_none());
    }
    #[test]
    fn stale_edits_and_second_attempts_are_blocked() {
        let f = json!({"id":"1"});
        let p = Plan {
            stop_limit: None,
            package: None,
            schedule: None,
            take: 50,
            multiple: 20,
            fill: f.clone(),
            base: "demo".into(),
            target: 35,
            stop: 140,
            cap: 150,
            key: "current".into(),
        };
        let mut s = State {
            last_full_close: None,
            claim:None,
            health: V::Null,
            waiting: false,
            busy: false,
            attempted: false,
            message: String::new(),
            plan: Some(p),
        };
        assert!(!can_manage(&s, "demo", &f, None));
        assert!(!can_manage(&s, "demo", &f, Some("old")));
        assert!(!can_manage(&s, "other", &f, Some("current")));
        assert!(can_manage(&s, "demo", &f, Some("current")));
        s.plan = None;
        s.busy = true;
        assert!(!can_manage(&s, "demo", &f, None));
        s.busy = false;
        s.attempted = true;
        assert!(!can_manage(&s, "demo", &f, None));
        assert!(!can_manage(&s, "demo", &f, Some("current")));
    }
}

#[test]
fn buffer_survives_restart_and_does_not_move_the_trigger() {
    let old: Rules = serde_json::from_value(json!({"take":50,"multiple":20})).unwrap();
    assert_eq!(old.levels(85, 2000).unwrap(), (40, 170));
    assert_eq!(old.max_debit(140).unwrap(), 140);
    let rules = Rules { buffer: 15, ..old };
    let restored: Rules = serde_json::from_value(serde_json::to_value(rules).unwrap()).unwrap();
    let (_, trigger) = restored.levels(70, 2000).unwrap();
    assert_eq!(trigger, 140);
    assert_eq!(restored.max_debit(trigger).unwrap(), 155);
    assert!(restored.levels(70, 155).is_err());
    for buffer in [-5, 1, i64::MAX] {
        assert!(Rules { buffer, ..restored.clone() }.levels(70, 2000).is_err());
    }
}

#[test]
fn scheduled_live_limit_is_single_capped_and_restorable() {
    let date = chrono::NaiveDate::from_ymd_opt(2026, 12, 24).unwrap();
    let fill = json!({"credit":100,"width":1000,"quantity":3,"short":"S","long":"L","day":"261224"});
    assert_eq!(thresholds(&fill,100,20,215).unwrap(),(0,200));
    let mut p = Plan {
            stop_limit: None,
        package: None,
        schedule: Some(serde_json::from_value(json!({"day":"261224","minutes":20,"cap":155})).unwrap()),
        take:100, multiple:20, fill, base:String::new(), target:0, stop:200, cap:215,key:"demo".into()
    };
    let restored: Plan = serde_json::from_value(serde_json::to_value(&p).unwrap()).unwrap();
    assert!(closing_at(&restored, 5, date, 759).is_none());
    for (minute,debit,price) in [(759,200,"2.15"),(760,121,"1.25"),(761,160,"1.55"),(761,200,"2.15")] {
        let order = closing_at(&restored,debit,date,minute).unwrap();
        assert_eq!(order["orderType"],"NET_DEBIT");
        assert_eq!(order["price"],price);
        assert_eq!(order["duration"],"DAY");
        assert_eq!(order["orderLegCollection"][0]["quantity"],3);
        assert_eq!(order["orderLegCollection"][0]["instruction"],"BUY_TO_CLOSE");
        assert_eq!(order["orderLegCollection"][1]["instruction"],"SELL_TO_CLOSE");
    }
    assert!(closing_at(&restored,120,date,780).is_none());
    // Blank UI maximum on a ten-point spread serializes to 995.
    p.schedule=Some(serde_json::from_value(json!({"day":"261224","minutes":20,"cap":995})).unwrap());
    let auto:Plan=serde_json::from_value(serde_json::to_value(&p).unwrap()).unwrap();
    for (debit,expected) in [(121,"1.25"),(160,"1.60"),(200,"2.15")] {
        let order=closing_at(&auto,debit,date,760).unwrap();
        assert_eq!(order["orderType"],"NET_DEBIT");
        assert_eq!(order["duration"],"DAY");
        assert_eq!(order["price"],expected);
    }
    assert_eq!(closing_at(&restored,160,date,760).unwrap()["price"],"1.55");
    p.schedule=Some(serde_json::from_value(json!({"day":"261224","minutes":0,"cap":0})).unwrap());
    assert!(closing_at(&p,50,date,779).is_none());
    assert!(closing_at(&p,200,date,779).is_some());
    let mut old=serde_json::to_value(&p).unwrap();
    old.as_object_mut().unwrap().remove("schedule");
    old["take"]=json!(50);
    old["target"]=json!(50);
    let legacy:Plan=serde_json::from_value(old).unwrap();
    assert!(closing_at(&legacy,120,date,779).is_none());
    assert_eq!(closing_at(&legacy,50,date,779).unwrap()["price"],"0.50");
}

#[test]
fn condor_close_requires_strategy_size_and_exact_price(){
    for kind in ["IC","RIC"]{
        let f=json!({"kind":kind,"quantity":2,"legs":["put1","put2","call1","call2"]});
        let phrase=format!("CLOSE {kind} 1234 1 0.65");
        assert!(valid_close_request(&f,1,"1234",65,&phrase));
        assert!(!valid_close_request(&f,1,"1234",65,"CLOSE 1234 1 0.65"));
        assert!(!valid_close_request(&f,1,"1234",70,&phrase));
        assert!(!valid_close_request(&f,2,"1234",65,&phrase));
        assert!(!valid_close_request(&f,1,"4321",65,&phrase));
        let payload=sized_close(&f,65,1);
        assert_eq!(payload["orderLegCollection"].as_array().unwrap().len(),4);
        assert_eq!(payload["orderType"],if kind=="RIC"{"NET_CREDIT"}else{"NET_DEBIT"});
        assert_eq!(payload["orderLegCollection"][0]["instruction"],
                   if kind=="RIC"{"BUY_TO_CLOSE"}else{"SELL_TO_CLOSE"});
    }
}
