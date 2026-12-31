#[cfg(windows)]
use crate::windows_store as keyring;
// One durable outstanding operation per monitored position. Never replay a write on recovery.
use super::*;
use serde::{Deserialize, Serialize};
use std::{
    fs::{File, OpenOptions},
    sync::OnceLock,
};
mod scale;
mod cancellation;
const STORAGE: &str = "Order journal unavailable. Keep live actions paused and verify at Schwab.";
const PENDING: &str = "Unresolved order. Reconcile with Schwab before another submission.";
const PARTIAL: &str =
    "Partial or inconsistent execution. No new orders or exits. Check all legs at Schwab.";
static OWNER: OnceLock<File> = OnceLock::new();
fn owner() -> Result<(), String> {
    if OWNER.get().is_some() {
        return Ok(());
    }
    #[cfg(windows)]
    let dir = crate::windows_store::directory().map_err(|_| STORAGE)?;
    #[cfg(target_os = "macos")]
    let dir = std::path::PathBuf::from(std::env::var_os("HOME").ok_or(STORAGE)?)
        .join("Library/Application Support/app.thinkandwin.desktop");
    #[cfg(target_os = "linux")]
    let dir = crate::linux::state_dir().map_err(|_| STORAGE)?;
    std::fs::create_dir_all(&dir).map_err(|_| STORAGE)?;
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let file = options
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("live.lock"))
        .map_err(|_| STORAGE)?;
    file.try_lock()
        .map_err(|_| "Live management is locked by another instance. Use one window.")?;
    OWNER.set(file).map_err(|_| STORAGE.into())
}
#[derive(Serialize, Deserialize, Clone)]
pub(in crate::auth) struct Order {
    #[serde(default)] trace: String,
    #[serde(default)] previous_trace: String,
    base: String,
    day: String,
    payload: V,
    fill: Option<V>,
    exits: Option<Rules>,
    cap: u64,
    #[serde(default)]
    fee_reserve: u64,
    id: Option<u64>,
    previous: Option<u64>,
    #[serde(default)] prior: Option<V>,
    #[serde(default, skip_serializing_if="Option::is_none")]
    protection: Option<Plan>,
    #[serde(default)] cancel_requested: bool,
    started: i64,
}
#[derive(Serialize, Deserialize)]
enum Journal {
    Order(Order),
    Armed(Plan),
}
fn journal_name()->&'static str {
    ["live-journal-v1","live-journal-v2-2","live-journal-v2-3","live-journal-v2-4","live-journal-v2-5"][slot()]
}
fn read() -> Result<Option<Journal>, String> {
    owner()?;
    match crate::auth::account_entry(journal_name())?.get_password() {
        Ok(raw) => serde_json::from_str(&raw)
            .map(Some)
            .map_err(|_| STORAGE.into()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(STORAGE.into()),
    }
}
fn write(j: Journal) -> Result<(), String> {
    owner()?;
    let raw = serde_json::to_string(&j).map_err(|_| STORAGE)?;
    let item = crate::auth::account_entry(journal_name())?;
    item.set_password(&raw).map_err(|_| STORAGE)?;
    if item.get_password().map_err(|_| STORAGE)? != raw {
        return Err(STORAGE.into());
    }
    Ok(())
}
fn clear() -> Result<(), String> {
    owner()?;
    crate::auth::delete_account_item(journal_name())
}
pub(in crate::auth) fn empty() -> Result<(), String> {
    if read()?.is_some() {
        return Err(PENDING.into());
    }
    Ok(())
}
pub(super) fn save_plan(p: &Plan, key: Option<&str>) -> Result<(), String> {
    match (read()?, key) {
        (None, None) => {}
        (Some(Journal::Armed(old)), Some(k)) if old.key == k => {}
        _ => return Err(PENDING.into()),
    }
    write(Journal::Armed(p.clone()))
}
pub(super) fn remove_plan(p: &Plan) -> Result<(), String> {
    if matches!(read()?,Some(Journal::Armed(old)) if old.key==p.key) {
        clear()?
    }
    Ok(())
}
pub(super) fn disarm() -> Result<(), String> {
    match read()? {
        Some(Journal::Order(mut o)) => {
            o.exits = None;
            o.protection = None;
            write(Journal::Order(o))
        }
        Some(Journal::Armed(_)) => clear(),
        None => Ok(()),
    }
}
impl Order {
    fn new(base: String, payload: V, fill: Option<V>, exits: Option<Rules>, cap: u64) -> Self {
        Self {
            trace: uuid::Uuid::new_v4().to_string(), previous_trace: String::new(),
            day: today(),
            base,
            payload,
            fill,
            exits,
            cap,
            fee_reserve: 0,
            id: None,
            previous: None,
            prior: None, protection: None, cancel_requested: false,
            started: Utc::now().timestamp(),
        }
    }
    pub(in crate::auth) fn dispatch(&self,start:crate::execution::Stamp,kind:&str,market:Option<crate::execution::Market>,age:i64){
        crate::execution::dispatch(&self.trace,start,kind,self.price(),market,age,self.context());
    }
    fn context(&self)->Option<V>{
        let mut c=crate::market::context::capture(&self.payload,self.fill.as_ref(),Utc::now().timestamp_millis())?;
        let position=self.fill.as_ref().or(self.prior.as_ref());
        let root=match position{
            Some(f)=>f["id"].as_str().and_then(|id|id.parse::<u64>().ok()),
            None=>self.id,
        };
        c["group"]=json!(root.and_then(|id|crate::market::context::link(&self.day,id,&self.base)));
        if let Some(f)=&self.fill {
            let n=opened(f);
            if n>0 {
                c["basis"]=json!(gross(f) as f64 / (100. * n as f64));
                c["reverse"]=json!(f["kind"]=="RIC");
                c["remaining"]=json!(size(f));
            }
        }
        Some(c)
    }
    fn quantity(&self) -> u64 {
        self.payload["orderLegCollection"][0]["quantity"]
            .as_u64()
            .unwrap_or(0)
    }
    fn price(&self) -> Option<i64> {
        let v = self.payload["price"].as_str()?.parse::<f64>().ok()?;
        cents(&json!(v))
    }
    fn matches(&self, o: &V) -> bool {
        let Some(legs) = o["orderLegCollection"].as_array() else {
            return false;
        };
        let Some(expected) = self.payload["orderLegCollection"].as_array() else {
            return false;
        };
        let four=self.payload["complexOrderStrategyType"]==condor::STRATEGY;
        let count=if four{4}else{2};
        single(o)
            && o["orderType"] == self.payload["orderType"]
            && o["duration"] == "DAY"
            && (if four {o["complexOrderStrategyType"]==condor::STRATEGY && o["session"]=="NORMAL"}
                else {o["complexOrderStrategyType"]=="VERTICAL"})
            && self.price().is_some()
            && cents(&o["price"]) == self.price()
            && legs.len() == count
            && expected.len() == count
            && expected.iter().all(|l| {
                legs.iter().any(|r| {
                    r["instruction"] == l["instruction"]
                        && r["quantity"].as_f64() == l["quantity"].as_f64()
                        && (1..=30).contains(&self.quantity())
                        && r["instrument"]["symbol"] == l["instrument"]["symbol"]
                        && r["instrument"]["assetType"] == "OPTION"
                })
            })
    }
}
pub(in crate::auth) fn entry(
    base: String,
    payload: V,
    exits: Option<Rules>,
    cap: u64,
    fee_reserve: u64,
    prior:Option<V>,
    protection:Option<&V>,
    deadline:i64,
) -> Result<Order, String> {
    let mut o = Order::new(base, payload, None, exits, cap);
    o.fee_reserve = fee_reserve;
    o.prior=prior;
    if let Some(approval)=protection {
        // Transfer the existing monitor into the same durable slot before dispatch.
        let mut s=state().lock().unwrap();
        let Some(Journal::Armed(p))=read()? else {return Err(CHANGED.into())};
        if !current(&s,&p) || s.busy || s.waiting || s.attempted || o.exits.is_some()
            || p.base!=o.base || Some(&p.fill)!=o.prior.as_ref()
            || scale::preview(&p,&o.payload)?!=*approval {return Err(CHANGED.into())}
        o.protection=Some(p);
        write(Journal::Order(o.clone()))?;
        if !session() || Utc::now().timestamp_millis()>=deadline {
            write(Journal::Armed(o.protection.clone().ok_or(CHANGED)?))?;
            return Err("Review expired. Existing exits retained.".into())
        }
        s.plan=None;
        s.health=V::Null;
        s.message="Submitting protected scale-in · Awaiting acknowledgement".into();
    } else {
        empty()?;
        write(Journal::Order(o.clone()))?;
        if !session() || Utc::now().timestamp_millis() >= deadline {
            clear()?;
            return Err("Entry expired before dispatch. Review again.".into());
        }
    }
    Ok(o)
}
pub(super) fn closing_order(
    base: &str,
    payload: &V,
    fill: &V,
    key: Option<&str>,
) -> Result<Order, String> {
    match (read()?, key) {
        (None, None) => {}
        (Some(Journal::Armed(old)), Some(k))
            if old.key == k && old.fill == *fill && old.base == base => {}
        _ => return Err(PENDING.into()),
    }
    let o = Order::new(base.into(), payload.clone(), Some(fill.clone()), None, 0);
    write(Journal::Order(o.clone()))?;
    Ok(o)
}
pub(super) fn unsubmitted(order:&Order, prior:Option<&Plan>)->Result<(),String>{
    match read()? {
        Some(Journal::Order(o)) if o.trace==order.trace && o.id.is_none() && o.fill.is_some() =>
            match prior {Some(p)=>write(Journal::Armed(p.clone())),None=>clear()},
        _=>Err(PENDING.into())
    }
}
fn message(text: String) {
    state().lock().unwrap().message = text;
}
pub(in crate::auth) fn acknowledge(
    mut order: Order,
    response: Result<reqwest::Response, reqwest::Error>,
) -> Result<String, String> {
    crate::execution::reply(&order.trace,&response);
    let id = response
        .ok()
        .filter(|r| r.status().as_u16() == 201)
        .and_then(|r| {
            r.headers()
                .get(reqwest::header::LOCATION)?
                .to_str()
                .ok()?
                .trim_end_matches('/')
                .rsplit('/')
                .next()?
                .parse::<u64>()
                .ok()
        });
    pending(&order);
    let Some(id) = id.filter(|i| *i > 0 && Some(*i) != order.previous) else {
        message(UNKNOWN.into());
        start();
        return Err(UNKNOWN.into());
    };
    order.id = Some(id);
    if let Err(e)=write(Journal::Order(order)){
        message(format!("{e} Order acknowledged but monitoring unconfirmed. Verify at Schwab."));
        start();
        return Err(e)
    }
    let text = format!("Order #{id} acknowledged · Fill unconfirmed");
    message(text.clone());
    start();
    Ok(text)
}
use std::sync::atomic::{AtomicBool, Ordering};
fn pending(o: &Order) {
    let mut s = state().lock().unwrap();
    s.busy = o.fill.is_some();
    s.attempted = s.busy;
    s.waiting = !s.busy && (o.exits.is_some() || o.protection.is_some());
    s.claim=s.waiting.then(||uuid::Uuid::new_v4().to_string());
    s.message = "Reconciling latest order. No new submissions.".into();
}
pub(super) fn running() -> bool {
    RUNNING[slot()].load(Ordering::SeqCst)
}
static RUNNING: [AtomicBool;SLOTS] = [const {AtomicBool::new(false)};SLOTS];
fn start() {
    if RUNNING[slot()].swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(SLOT.scope(slot(),async {
        let mut retries = 0;
        loop {
            let guard = ACCOUNT_SESSION.lock().await;
            let mut protected=false;
            let keep = match reconcile(&mut protected).await {
                Ok(keep) => {
                    retries = 0;
                    keep
                }
                Err(e) => {
                    crate::execution::monitor(false);
                    message(format!("{e} Check Schwab. Refresh Live to reconcile."));
                    retries += 1;
                    retries < 3 || protected
                }
            };
            if !keep {
                RUNNING[slot()].store(false, Ordering::SeqCst);
                return;
            }
            drop(guard);
            tokio::time::sleep(Duration::from_secs(if protected && retries==0 {2}else{5})).await;
        }
    }));
}
#[tauri::command]
pub async fn verify_cancellation(index: usize, id: String, suffix: String) -> Result<String, String> {
    if index >= SLOTS { return Err(CHANGED.into()); }
    let _guard = ACCOUNT_SESSION.lock().await;
    SLOT.scope(index, cancellation::verify(&id, &suffix)).await
}

#[tauri::command]
pub async fn restore_orders() -> Result<(), String> {
    let _guard = ACCOUNT_SESSION.lock().await;
    let mut result=Ok(());
    for i in 0..SLOTS {
        if let Err(e)=SLOT.sync_scope(i,restore_one){result=Err(e)}
    }
    result
}
fn restore_one()->Result<(),String>{
    if !running() && state().lock().unwrap().plan.is_none() {
        if let Some(j) = read()? {
            match j {
                Journal::Order(o) => pending(&o),
                Journal::Armed(_) => message("Checking saved exits against Schwab…".into()),
            }
            start()
        }
    }
    Ok(())
}

#[derive(Debug, PartialEq)]
enum Phase {
    Pending,
    Partial,
    Filled,
    NoFill,
    Unknown,
}
fn phase(o: &V) -> Phase {
    let status = o["status"].as_str().unwrap_or("");
    let filled = o["filledQuantity"].as_f64();
    let executions = o["orderActivityCollection"].as_array().is_some_and(|rows| {
        rows.iter()
            .any(|r| r["executionLegs"].as_array().is_some_and(|v| !v.is_empty()))
    });
    if status == "FILLED"
        && filled.is_some()
        && o["orderLegCollection"].as_array().is_some_and(|legs|
            (legs.len()==2 || (o["complexOrderStrategyType"]==condor::STRATEGY && legs.len()==4))
                && legs.iter().all(|l|l["quantity"].as_f64()==filled))
        && filled.unwrap_or_default() > 0.
    {
        return Phase::Filled;
    }
    if status == "PARTIALLY_FILLED" || executions || filled.is_some_and(|v| v > 0.) {
        return Phase::Partial;
    }
    if filled != Some(0.) {
        return Phase::Unknown;
    }
    match status {
        "CANCELED" | "EXPIRED" | "REJECTED" => Phase::NoFill,
        "ACCEPTED"
        | "QUEUED"
        | "WORKING"
        | "PENDING_ACTIVATION"
        | "PENDING_CANCEL"
        | "PENDING_REPLACE"
        | "AWAITING_CONDITION"
        | "PENDING_ACKNOWLEDGEMENT"
        | "AWAITING_PARENT_ORDER"
        | "PENDING" => Phase::Pending,
        _ => Phase::Unknown,
    }
}
fn execution_price(o:&V)->Option<f64>{
    let q=o["filledQuantity"].as_f64()?;
    if q<=0. || q.fract()!=0. || q>i32::MAX as f64{return None}
    let legs=o["orderLegCollection"].as_array()?;
    if o["complexOrderStrategyType"]==condor::STRATEGY{
        let day=legs.first()?["instrument"]["symbol"].as_str()?.get(6..12)?;
        let (f,_)=condor::execution(o,day,true)?;
        return Some(gross(&f) as f64/(100.*q))
    }
    let [a,b]=legs.as_slice() else{return None};
    if a["legId"]==b["legId"]{return None}
    let total=|leg|crate::auth::limits::leg_total(o,leg,q as i64);
    let d=total(a)?-total(b)?;
    let signed=match (a["instruction"].as_str()?,b["instruction"].as_str()?){
        ("SELL_TO_OPEN","BUY_TO_OPEN")|("BUY_TO_CLOSE","SELL_TO_CLOSE")=>d,
        ("BUY_TO_OPEN","SELL_TO_OPEN")|("SELL_TO_CLOSE","BUY_TO_CLOSE")=>-d,
        _=>return None,
    };
    Some(signed as f64/(100.*q))
}
fn flat(a: &V) -> bool {
    a["positions"].as_array().is_some_and(Vec::is_empty)
        && a["complete"] == true
        && a["orders"].as_array().is_some_and(|rows| {
            rows.iter().all(|o| {
                matches!(
                    o["status"].as_str(),
                    Some("CANCELED" | "FILLED" | "EXPIRED" | "REJECTED" | "REPLACED")
                )
            })
        })
}
fn resume(mut p: Plan) -> Result<(), String> {
    if p.fill["kind"].is_string() || p.package.is_some() {
        package::verify(&p)?;
    } else {
        schedule::validate(p.take,p.schedule.as_ref(),p.fill["width"].as_i64().ok_or(CHANGED)?,&today())?;
    }
    if !session() || p.fill["day"] != today() {
        return Err("Outside session. No exits running.".into());
    }
    p.key = uuid::Uuid::new_v4().to_string();
    write(Journal::Armed(p.clone()))?;
    let mut s = state().lock().unwrap();
    s.claim=None;
    s.waiting = false;
    s.busy = false;
    s.attempted = false;
    s.message = "Entry confirmed · Checking local exits".into();
    s.plan = Some(p.clone());
    drop(s);
    tauri::async_runtime::spawn(SLOT.scope(slot(),watch(p)));
    Ok(())
}
fn unique_candidate(order: &Order, a: &V) -> Result<u64, String> {
    if a["complete"] != true {
        return Err(UNKNOWN.into());
    }
    let mut candidates = a["orders"]
        .as_array()
        .ok_or(UNKNOWN)?
        .iter()
        .filter_map(|r| {
            let time = chrono::DateTime::parse_from_rfc3339(r["entered"].as_str()?)
                .ok()?
                .timestamp();
            let id = r["id"].as_str()?.parse::<u64>().ok()?;
            (Some(id) != order.previous
                && (order.started - 2..=order.started + 90).contains(&time)
                && r["kind"] == order.payload["orderType"]
                && cents(&r["price"]) == order.price())
            .then_some(id)
        });
    let candidate = candidates.next().ok_or(UNKNOWN)?;
    if candidates.next().is_some() {
        return Err(UNKNOWN.into());
    }
    Ok(candidate)
}
fn funding(a: &V, old: i64, new: i64, risk: u64) -> bool {
    let extra = (old - new).max(0) as f64;
    a["power"].as_f64().is_some_and(|p| p >= extra)
        && a["equity"]
            .as_f64()
            .is_some_and(|e| e >= risk as f64 / 100.)
}
fn confirmed_entry<'a>(order:&Order,broker:&V,a:&'a V,id:u64)->Option<&'a V> {
    let add=entry_execution(broker,&order.day)?;
    if add["id"]!=id.to_string() {return None}
    let expected=match &order.prior {
        None=>add,
        Some(prior)=>positions::combine(prior,&add)?,
    };
    a["management"]["fills"].as_array()?.iter().find(|f|**f==expected)
}
async fn reconcile(protected:&mut bool) -> Result<bool, String> {
    let Some(j) = read()? else { return Ok(false) };
    *protected=matches!(&j,Journal::Order(o) if o.protection.is_some() && o.id.is_some() && o.day==today() && session());
    let token = account_token().await?;
    let tracked = match &j { Journal::Order(o) => o.id, Journal::Armed(_) => None };
    let (a, base, history) = crate::auth::portfolio::recovery_snapshot(&token, tracked).await?;
    let mut order = match j {
        Journal::Armed(p) => {
            if p.base != base {
                return Err(CHANGED.into());
            }
            if flat(&a) || p.fill["day"] != today() {
                clear()?;
                message("Previous monitor ended. Verify positions at Schwab.".into());
                return Ok(false);
            }
            if !eligible(&a, &p.fill) {
                return Err(CHANGED.into());
            }
            resume(p)?;
            return Ok(false);
        }
        Journal::Order(o) => o,
    };
    if order.base != base {
        return Err(CHANGED.into());
    }
    if order.id.is_none() {
        if order.day != today() && flat(&a) {
            clear()?;
            finish(
                "Prior DAY order no longer active. Verify historical execution at Schwab.".into(),
            );
            return Ok(false);
        }
        if order.protection.is_some(){return Err("Scale-in acknowledgement missing. Local exits paused. Verify at Schwab before disarming.".into())}
        let candidate = unique_candidate(&order, &a)?;
        let detail =
            crate::auth::account_get(&format!("{base}/orders/{candidate}"), &token).await?;
        if detail["orderId"].as_u64() != Some(candidate) || !order.matches(&detail) {
            return Err(UNKNOWN.into());
        }
        // A missing acknowledgement cannot establish provenance for an automatic exit.
        order.id = Some(candidate);
        order.exits = None;
        write(Journal::Order(order.clone()))?;
        pending(&order);
    }
    if order.day != today() && flat(&a) {
        clear()?;
        finish("Previous DAY order ended. Check historical fills at Schwab.".into());
        return Ok(false);
    }
    let id = order.id.ok_or(UNKNOWN)?;
    let broker = crate::auth::account_get(&format!("{base}/orders/{id}"), &token).await?;
    if broker["orderId"].as_u64() != Some(id) || !order.matches(&broker) {
        return Err(CHANGED.into());
    }
    if let Some(prev) = order.previous {
        let prior = crate::auth::account_get(&format!("{base}/orders/{prev}"), &token).await?;
        if prior["orderId"].as_u64() != Some(prev)
            || prior["status"] != "REPLACED"
            || prior["filledQuantity"].as_f64() != Some(0.)
            || phase(&prior) == Phase::Partial
        {
            return Err("Original replacement status or fill unresolved.".into());
        }
        crate::execution::observed(&order.previous_trace,"REPLACED",Some(0.),None,true,None);
    }
    let status = broker["status"].as_str().unwrap_or("Unknown");
    let label = if order.fill.is_some() {
        "Close"
    } else {
        "Entry"
    };
    let mut text = format!("{label} #{id} · {status}");
    let mut state = cancellation::reconcile_phase(&order, &broker, history.as_ref(), &a);
    let filled=broker["filledQuantity"].as_f64();
    let terminal=matches!(state,Phase::Filled|Phase::NoFill) || (state==Phase::Partial && matches!(status,"CANCELED"|"EXPIRED"|"REJECTED"));
    let observed_status=if status=="FILLED" && state!=Phase::Filled {"UNCONFIRMED"} else {status};
    crate::execution::observed(&order.trace,observed_status,filled,execution_price(&broker),terminal,
        if terminal && filled.is_some_and(|n|n>0.) {order.context()}else{None});
    if order.protection.is_some() {
        return scale::monitor(order,&a,&broker,id,&token).await;
    }
    if let Some(prior) = &order.fill {
        if state == Phase::Partial
            || (state == Phase::Filled && order.quantity() < size(prior) as u64)
        {
            let (working, detail) = remainder::reconcile(&a, prior, &broker).ok_or(PARTIAL)?;
            if working {
                message(format!("Exit partially filled · {detail}"));
                return Ok(true);
            }
            clear()?;
            finish(detail);
            return Ok(false);
        }
    }
    if state == Phase::Partial && order.fill.is_none() {
        if let Some(f)=confirmed_entry(&order,&broker,&a,id).filter(|f|f["requested"].is_number()){
            text.push_str(&format!(
                " · {} of {} filled · {:.4} avg {}",
                size(f),
                f["requested"],
                gross(f) as f64 / size(f) as f64 / 100.,
                if f["kind"]=="RIC"{"debit"}else{"credit"}
            ));
            if f["working"] == true {
                message(format!(
                    "{text} · Cancel remaining quantity to resolve entry. Exits paused."
                ));
                return Ok(true);
            }
            if matches!(status, "CANCELED" | "EXPIRED")
                && entry_execution(&broker,&order.day).is_some_and(|v|matches_entry(&v,id,&order.payload))
                && eligible(&a, f)
            {
                state = Phase::Filled;
            }
        }
    }
    let mut full_close = None;
    match state {
        Phase::Pending => {
            if order.fill.is_some() { text.push_str(" · Exit unfilled. Check Schwab."); }
            message(text);
            return Ok(true);
        }
        Phase::Partial => {
            if matches!(status, "CANCELED" | "EXPIRED" | "REJECTED" | "REPLACED") {
                return Err(PARTIAL.into());
            }
            message(format!("{text} · {PARTIAL}"));
            return Ok(true);
        }
        Phase::Unknown if status == "CANCELED" && filled == Some(0.) => {
            return Err(format!("{text} · Could not verify zero fills. Entry remains locked."));
        }
        Phase::Unknown => return Err(PENDING.into()),
        Phase::NoFill => {
            if !match &order.fill {
                None => order.prior.as_ref().map_or_else(||positions::disjoint(&a,&order.payload),|prior|eligible(&a,prior)),
                Some(f) => eligible(&a, f) || flat(&a),
            } {
                return Err(CHANGED.into());
            }
            text.push_str(" · No fill. Local exits off.");
        }
        Phase::Filled => {
            if let Some(f) = &order.fill {
                if !positions::disjoint(&a,&order.payload) {
                    return Err("Close filled but matching legs still unresolved.".into());
                }
                text = close_status(&broker, id, f).ok_or(CHANGED)?.1;
                if status == "FILLED" { full_close = Some(id); }
            } else {
                let f=confirmed_entry(&order,&broker,&a,id).ok_or(CHANGED)?;
                if !eligible(&a,f) || !entry_execution(&broker,&order.day).is_some_and(|v|matches_entry(&v,id,&order.payload))
                    || (order.prior.is_some() && order.exits.is_some()){
                    return Err("Entry filled. Matching position not confirmed. Exits inactive.".into());
                }
                if order.payload["complexOrderStrategyType"]==condor::STRATEGY {
                    if let Some(rules)=&order.exits {
                        let plan=package::after_fill(rules,f,base,order.price().ok_or(CHANGED)?)?;
                        resume(plan)?;
                        return Ok(false);
                    }
                }
                if let Some(rules) = order.exits {
                    if rules.package.is_some() || f["kind"].is_string(){return Err(CHANGED.into())}
                    let (target, stop) = rules.filled_levels(f)?;
                    resume(Plan {
                        stop_limit: Some(StopLimit::Buffer(rules.buffer)),
                        package: None,
                        schedule: rules.schedule.clone(),
                        take: rules.take,
                        multiple: rules.multiple,
                        base,
                        fill: f.clone(),
                        target,
                        stop,
                        cap: rules.max_debit(stop)?,
                        key: String::new(),
                    })?;
                    return Ok(false);
                }
                text.push_str(" · Manual exits.");
            }
        }
    }
    clear()?;
    finish_with_close(text, full_close);
    Ok(false)
}
fn finish(text: String) {
    finish_with_close(text, None);
}
fn finish_with_close(text: String, full_close: Option<u64>) {
    let mut s = state().lock().unwrap();
    // A refresh hint only, published after journal clearance. Retain across polls.
    if full_close.is_some() { s.last_full_close = full_close; }
    s.message = text;
    s.claim=None;
    s.waiting = false;
    s.busy = false;
    s.attempted = false;
}

pub(super) fn record_cancel(id:u64,base:&str)->Result<(),String>{
    if let Some(Journal::Order(mut o))=read()? {
        if o.id==Some(id) && o.protection.is_some(){
            if o.cancel_requested || o.base!=base{return Err(PENDING.into())}
            o.cancel_requested=true;
            write(Journal::Order(o))?;
        }
    }
    Ok(())
}
pub(in crate::auth) async fn check_trigger(approval:&V,book:Option<condor::Book>)->Result<(),String>{
    let Some(Journal::Armed(p))=read()? else{return Err(CHANGED.into())};
    let triggered=match (p.package.is_some(),book){
        (true,Some(b))=>package::decide(&p,b).is_some(),
        (false,None)=>scale::triggered(&p).await?,
        _=>return Err(CHANGED.into()),
    };
    if approval["key"]!=p.key || triggered {
        return Err("Exit triggered or plan changed. Check the existing position.".into())
    }
    Ok(())
}
pub(super) fn check_cancel(id: u64) -> Result<(), String> {
    if let Some(Journal::Order(o)) = read()? {
        if (o.id.is_none() && o.previous == Some(id)) || (o.id==Some(id) && o.cancel_requested) {
            return Err(PENDING.into());
        }
    }
    Ok(())
}
fn change(o: &mut Order, broker: &V, limit: i64) -> Result<(), String> {
    if o.protection.is_some(){return Err("Cancel the protected add and review a new limit after reconciliation.".into())}
    let id = o.id.ok_or(PENDING)?;
    if broker["orderId"].as_u64() != Some(id)
        || !o.matches(broker)
        || phase(broker) != Phase::Pending
        || broker["status"] != "WORKING"
        || broker["editable"] != true
        || broker["remainingQuantity"].as_f64() != Some(o.quantity() as f64)
        || limit <= 0
        || limit % 5 != 0
        || o.price() == Some(limit)
    {
        return Err(CHANGED.into());
    }
    let strike = |n: usize| {
        o.payload["orderLegCollection"][n]["instrument"]["symbol"]
            .as_str()?
            .get(13..)?
            .parse::<u32>()
            .ok()
    };
    let width = i64::from(
        strike(0)
            .ok_or(CHANGED)?
            .abs_diff(strike(1).ok_or(CHANGED)?),
    ) / 10;
    if limit >= width {
        return Err("Limit must be below spread width.".into());
    }
    if o.fill.is_none() {
        if ((width - limit) * 100) as u64 * o.quantity() > o.cap.saturating_sub(o.fee_reserve) {
            return Err("New entry exceeds the reviewed loss cap.".into());
        }
        if let Some(r) = &o.exits {
            r.levels(limit, width)?;
        }
    }
    o.previous = Some(id);
    o.id = None;
    o.started = Utc::now().timestamp();
    o.payload["price"] = json!(format!("{}.{:02}", limit / 100, limit % 100));
    Ok(())
}
// Commit the pending intent before network I/O. If local persistence
// consumes the remaining time, restore the tracked order before returning.
// No broker request or dispatch record exists at this point.
fn stage_replacement(
    original: Order,
    next: &Order,
    mut persist: impl FnMut(Order) -> Result<(), String>,
    still_valid: impl FnOnce() -> bool,
) -> Result<(), String> {
    persist(next.clone())?;
    if !still_valid() {
        persist(original)?;
        return Err("Replacement expired or changed. Refresh and check the original order.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn replace_live(
    replacement_id: Option<String>,
    order: V,
    suffix: String,
    limit: i64,
    confirmation: String,
) -> Result<String, String> {
    let submitted=crate::execution::Stamp::now();
    let _guard = ACCOUNT_SESSION.lock().await;
    let index=for_order(&order["id"])?;
    SLOT.scope(index, async {
    let Some(Journal::Order(mut o)) = read()? else {
        return Err(CHANGED.into());
    };
    if o.payload["complexOrderStrategyType"]==condor::STRATEGY {
        return Err("Condor replacements unavailable. Verify cancellation and all fills at Schwab.".into())
    }
    // A tracked fill identifies a closing order. Leave exit management available.
    if o.fill.is_none() {
        crate::auth::disclosure::require_entry()?;
    }
    let id = o.id.ok_or(PENDING)?;
    if order["id"] != id.to_string()
        || confirmation != format!("REPLACE {id} {}.{:02}", limit / 100, limit % 100)
        || !session()
        || o.day != today()
    {
        return Err(CHANGED.into());
    }
    let approval = if o.fill.is_none() {
        Some(crate::auth::funding::take_replacement(replacement_id.as_deref(), &order)?)
    } else {
        None
    };
    let token = account_token().await?;
    let (mut a, base) = if o.fill.is_none() {
        crate::auth::portfolio::entry_snapshot(&token).await?
    } else {
        snapshot(&token).await?
    };
    if base != o.base
        || a["suffix"] != suffix
        || !a["management"]["cancel"]
            .as_array()
            .is_some_and(|rows| rows.contains(&order))
    {
        return Err(CHANGED.into());
    }
    let rows = a["orders"].as_array_mut().ok_or(CHANGED)?;
    let n = rows.len();
    rows.retain(|r| r["id"] != id.to_string());
    if rows.len() + 1 != n {
        return Err(CHANGED.into());
    }
    let mut new_risk = None;
    let deadline;
    let market;
    if let Some(f) = &o.fill {
        if !eligible(&a, f) {
            return Err(CHANGED.into());
        }
        let chain =
            serde_json::to_value(crate::market::order_snapshot().await?).map_err(|_| QUOTES)?;
        debit(&chain, f, Utc::now().timestamp_millis()).ok_or(QUOTES)?;
        market=crate::execution::Market::from_chain(&chain,f["short"].as_str().unwrap_or(""),f["long"].as_str().unwrap_or(""));
        deadline = chain["quotes"]
            .as_array()
            .ok_or(QUOTES)?
            .iter()
            .filter(|q| q["symbol"] == f["short"] || q["symbol"] == f["long"])
            .filter_map(|q| q["time"].as_i64())
            .min()
            .ok_or(QUOTES)?
            + 15000;
    } else {
        approval.as_ref().ok_or(CHANGED)?.check(&a, Utc::now().timestamp_millis())?;
        if !a["orders"].as_array().is_some_and(|ls|ls.iter().all(positions::terminal)){
            return Err(CHANGED.into())
        }
        let legs = &o.payload["orderLegCollection"];
        let chain =
            serde_json::to_value(crate::market::order_snapshot().await?).map_err(|_| QUOTES)?;
        let (_, risk, expires) = crate::auth::ticket::build(
            &chain,
            legs[0]["instrument"]["symbol"].as_str().ok_or(CHANGED)?,
            legs[1]["instrument"]["symbol"].as_str().ok_or(CHANGED)?,
            u64::try_from(limit).map_err(|_| CHANGED)?,
            o.cap,
            o.quantity(),
            Utc::now().timestamp_millis(),
            &Utc::now().with_timezone(&New_York).format("%F").to_string(),
        )?;
        let risk = risk.checked_add(o.fee_reserve).filter(|r| *r <= o.cap).ok_or(CHANGED)?;
        if positions::entry_check(&a,&o.payload,o.cap,risk,o.fee_reserve)?!=o.prior{return Err(CHANGED.into())}
        new_risk = Some(risk);
        crate::auth::limits::guard(&a, risk)?;
        let count = o.quantity() as i64;
        if !funding(&a, o.price().ok_or(CHANGED)? * count, limit * count, risk) {
            return Err("Insufficient buying power or equity for replacement.".into());
        }
        market=crate::execution::Market::from_chain(&chain,legs[0]["instrument"]["symbol"].as_str().unwrap_or(""),legs[1]["instrument"]["symbol"].as_str().unwrap_or(""));
        deadline = expires;
    }
    if let Some(prior) = o.previous.filter(|i| *i != id) {
        let parent = crate::auth::account_get(&format!("{base}/orders/{prior}"), &token).await?;
        if parent["status"] != "REPLACED" || parent["filledQuantity"].as_f64() != Some(0.) {
            return Err(PENDING.into());
        }
    }
    let url = format!("{base}/orders/{id}");
    let broker = crate::auth::account_get(&url, &token).await?;
    let original = o.clone();
    change(&mut o, &broker, limit)?;
    let http = client()?;
    if !session() || today() != o.day || Utc::now().timestamp_millis() >= deadline {
        return Err(CHANGED.into());
    }
    if let Some(risk) = new_risk {
        crate::auth::limits::guard(&a, risk)?;
    }
    o.previous_trace=std::mem::replace(&mut o.trace,uuid::Uuid::new_v4().to_string());
    if let Some(auth) = &approval {
        auth.check(&a, Utc::now().timestamp_millis())?;
    }
    stage_replacement(original, &o, |order| write(Journal::Order(order)), || {
        let now = Utc::now().timestamp_millis();
        now < deadline && session() && today() == o.day
            && approval.as_ref().is_none_or(|auth| auth.check(&a, now).is_ok())
    })?;
    o.dispatch(submitted,if o.fill.is_some(){"Closing replacement"}else{"Opening replacement"},market,15000);
    let result = http
        .put(url)
        .bearer_auth(token)
        .json(&o.payload)
        .send()
        .await;
    acknowledge(o, result)
    }).await
}
pub(in crate::auth) fn decorate(a: &mut V, base: &str) {
    let mut tracked=vec![];
    for i in 0..SLOTS {
        let journal=SLOT.sync_scope(i,read);
        if journal.is_err(){a["management"]["unresolved"]=json!(true);}
        if let Ok(Some(Journal::Order(o)))=journal {
            if o.base!=base || o.id.is_none(){a["management"]["unresolved"]=json!(true);continue}
            if o.protection.is_some(){
                if let Some(rows)=a["management"]["cancel"].as_array_mut(){
                    for row in rows.iter_mut().filter(|row|row["id"]==o.id.unwrap().to_string()){
                        row["editable"]=json!(false);
                    }
                }
            }
            tracked.push(json!({"verifiable":cancellation::standalone(&o),"protected":o.protection.is_some(),"id":o.id.unwrap().to_string(),"slot":i,"symbols":positions::payload_symbols(&o.payload)}));
        }
    }
    a["management"]["tracked"]=tracked.first().map(|r|r["id"].clone()).unwrap_or(V::Null);
    a["management"]["pending"]=json!(tracked);
}
fn for_order(id:&V)->Result<usize,String>{
    for i in 0..SLOTS {
        if let Some(Journal::Order(o))=SLOT.sync_scope(i,read)? {
            if o.id.is_some_and(|v|*id==v.to_string()){return Ok(i)}
        }
    }
    Err(CHANGED.into())
}

pub(super) fn for_fill(f:&V,key:Option<&str>)->Result<usize,String>{
    let mut free=None;
    for i in 0..SLOTS {
        match SLOT.sync_scope(i,read)? {
            None=>if free.is_none() && SLOT.sync_scope(i,ready_one).is_ok(){free=Some(i)},
            Some(Journal::Armed(p))=>{
                if key==Some(&p.key) && p.fill==*f {return Ok(i)}
                if positions::symbols(&p.fill).iter().any(|s|positions::symbols(f).contains(s)){return Err(CHANGED.into())}
            }
            Some(Journal::Order(o))=>{
                if o.id.is_none() || positions::payload_symbols(&o.payload).ok_or(CHANGED)?.iter().any(|s|positions::symbols(f).contains(s)){
                    return Err(PENDING.into())
                }
            }
        }
    }
    if key.is_some(){return Err(CHANGED.into())}
    free.ok_or(PENDING.into())
}

pub(in crate::auth) fn entry_slot(a:&V,base:&str,prior:Option<&V>,payload:&V)->Result<(usize,Option<V>),String>{
    let mut inherited=None;
    let mut free=None;
    for i in 0..SLOTS {
        match SLOT.sync_scope(i,read)? {
            None=>{SLOT.sync_scope(i,ready_one)?;if free.is_none(){free=Some(i)}},
            Some(Journal::Armed(p))=>{
                if p.base!=base || !eligible(a,&p.fill) || SLOT.sync_scope(i,slot_status)["key"]!=p.key {
                    return Err(CHANGED.into())
                }
                if prior==Some(&p.fill){
                    if inherited.is_some(){return Err(CHANGED.into())}
                    inherited=Some((i,Some(scale::preview(&p,payload)?)));
                }
            }
            Some(Journal::Order(_))=>return Err(PENDING.into())
        }
    }
    inherited.or_else(||free.map(|i|(i,None))).ok_or(PENDING.into())
}

// Only a tracked, exact, unrelated broker order can coexist with a protective close.
pub(in crate::auth) fn owned(o:&V,base:&str)->bool {
    (0..SLOTS).any(|i|matches!(SLOT.sync_scope(i,read),Ok(Some(Journal::Order(ref j)))
        if j.base==base && j.id.is_some() && j.id==o["orderId"].as_u64() && j.matches(o)))
}
#[cfg(test)]
mod tests {
    use super::*;
    fn working() -> (Order, V) {
        let leg = |symbol: &str, instruction: &str| json!({"instruction":instruction,"quantity":1,"instrument":{"assetType":"OPTION","symbol":symbol}});
        let payload = json!({"orderType":"NET_CREDIT","duration":"DAY","session":"NORMAL","complexOrderStrategyType":"VERTICAL","orderStrategyType":"SINGLE","price":"0.70","orderLegCollection":[leg("SPXW  261216P06890000","SELL_TO_OPEN"),leg("SPXW  261216P06870000","BUY_TO_OPEN")]});
        let mut o = Order::new(
            "demo".into(),
            payload.clone(),
            None,
            Some(Rules {
                package: None,
                schedule: None,
                nearest: true,
                buffer: 0,
                take: 60,
                multiple: 20,
            }),
            195000,
        );
        o.id = Some(42);
        let mut b = payload;
        b["orderId"] = json!(42);
        b["status"] = json!("WORKING");
        b["price"] = json!(0.70);
        b["editable"] = json!(true);
        b["filledQuantity"] = json!(0);
        b["remainingQuantity"] = json!(1);
        (o, b)
    }
    #[test]
    fn recovered_add_requires_exact_original_basis_and_new_broker_execution() {
        let (mut order,mut o)=working();
        order.day="261216".into();
        order.exits=None;
        o["status"]=json!("FILLED");
        o["filledQuantity"]=json!(1);
        o["remainingQuantity"]=json!(0);
        o["orderLegCollection"][0]["legId"]=json!(1);
        o["orderLegCollection"][1]["legId"]=json!(2);
        o["orderActivityCollection"]=json!([{"executionType":"FILL","executionLegs":[
            {"legId":1,"price":1.05,"quantity":1},{"legId":2,"price":0.30,"quantity":1}]}]);
        let add=entry_execution(&o,&order.day).unwrap();
        let mut prior=add.clone();
        prior["id"]=json!("41");
        prior["credit"]=json!(70);
        order.prior=Some(prior.clone());
        let expected=positions::combine(&prior,&add).unwrap();
        let mut account=json!({"management":{"fills":[{"id":"999"},expected]}});
        let raw=serde_json::to_string(&Journal::Order(order)).unwrap();
        let Journal::Order(restored)=serde_json::from_str(&raw).unwrap() else {panic!()};
        let confirmed=confirmed_entry(&restored,&o,&account,42).unwrap();
        assert_eq!(gross(confirmed),145);
        assert_eq!(size(confirmed),2);
        assert!(confirmed_entry(&restored,&o,&account,41).is_none());
        account["management"]["fills"][1]["gross"]=json!(146);
        assert!(confirmed_entry(&restored,&o,&account,42).is_none());
    }
    #[test]
    fn every_partial_size_stays_blocked_after_journal_reload() {
        for n in [20, 30] {
            let (mut order, mut broker) = working();
            order.cap = 6000000;
            for i in 0..2 {
                order.payload["orderLegCollection"][i]["quantity"] = json!(n);
                broker["orderLegCollection"][i]["quantity"] = json!(n);
            }
            let raw = serde_json::to_string(&Journal::Order(order)).unwrap();
            for filled in 1..n {
                for status in ["WORKING", "PARTIALLY_FILLED", "CANCELED", "FILLED"] {
                    let Journal::Order(mut restored) = serde_json::from_str(&raw).unwrap() else {
                        panic!()
                    };
                    broker["status"] = json!(status);
                    broker["filledQuantity"] = json!(filled);
                    broker["remainingQuantity"] = json!(n - filled);
                    assert!(restored.matches(&broker));
                    assert_eq!(phase(&broker), Phase::Partial);
                    assert!(change(&mut restored, &broker, 65).is_err());
                    assert_eq!(restored.id, Some(42));
                }
            }
            broker["status"] = json!("FILLED");
            broker["filledQuantity"] = json!(n);
            broker["remainingQuantity"] = json!(0);
            assert_eq!(phase(&broker), Phase::Filled);
        }
    }
    #[test]
    fn slow_replacement_write_restores_original_without_dispatch() {
        let (original, broker) = working();
        let before = serde_json::to_value(&original).unwrap();
        let mut next = original.clone();
        change(&mut next, &broker, 65).unwrap();
        for ready in [true, false] {
            let mut writes = Vec::new();
            let mut dispatched = false;
            let result = stage_replacement(original.clone(), &next, |o| {
                writes.push(serde_json::to_value(o).unwrap());
                Ok(())
            }, || ready).map(|_| dispatched = true);
            assert_eq!(result.is_ok(), ready);
            assert_eq!(dispatched, ready);
            assert_eq!(writes[0]["payload"]["price"], "0.65");
            if !ready {
                assert_eq!(writes.len(), 2);
                assert_eq!(writes[1], before);
            }
        }
        assert!(stage_replacement(original, &next, |_| Err(STORAGE.into()), || true).is_err());
    }

    #[test]
    fn recovery_preserves_authorization_and_replacement_is_one_shot() {
        let (mut o, b) = working();
        assert!(change(&mut o, &b, 45).is_err());
        assert!(change(&mut o, &b, 71).is_err());
        change(&mut o, &b, 65).unwrap();
        assert_eq!(o.payload["price"], "0.65");
        assert_eq!(o.payload["orderLegCollection"], b["orderLegCollection"]);
        let raw = serde_json::to_string(&Journal::Order(o)).unwrap();
        let Journal::Order(mut restored) = serde_json::from_str(&raw).unwrap() else {
            panic!()
        };
        assert_eq!(restored.previous, Some(42));
        assert_eq!(restored.id, None);
        assert_eq!(restored.exits.as_ref().unwrap().take, 60);
        assert!(change(&mut restored, &b, 60).is_err());
    }
    #[test]
    fn reject_changed_legs_and_unresolved_executions() {
        let (mut o, mut b) = working();
        assert_eq!(phase(&b), Phase::Pending);
        b["orderLegCollection"][0]["instrument"]["symbol"] = json!("different");
        assert!(change(&mut o, &b, 60).is_err());
        for (status, qty, want) in [
            ("PARTIALLY_FILLED", 0., Phase::Partial),
            ("CANCELED", 0.5, Phase::Partial),
            ("FILLED", 1., Phase::Filled),
            ("REPLACED", 0., Phase::Unknown),
            ("CANCELED", 0., Phase::NoFill),
            ("REJECTED", 0., Phase::NoFill),
            ("PENDING_CANCEL", 0., Phase::Pending),
        ] {
            let (mut order, mut row) = working();
            row["status"] = json!(status);
            row["filledQuantity"] = json!(qty);
            assert_eq!(phase(&row), want);
            assert!(change(&mut order, &row, 65).is_err());
        }
        let (_, mut row) = working();
        row["orderActivityCollection"] = json!([{"executionLegs":[{"quantity":1}]}]);
        assert_eq!(phase(&row), Phase::Partial);
    }
    #[test]
    fn flat_requires_complete_orders_and_positions() {
        let mut a = json!({"positions":[],"complete":true,"orders":[{"status":"CANCELED"}]});
        assert!(flat(&a));
        a["complete"] = json!(false);
        assert!(!flat(&a));
        a["complete"] = json!(true);
        a["orders"][0]["status"] = json!("WORKING");
        assert!(!flat(&a));
        a["orders"] = json!([]);
        a["positions"] = json!([{}]);
        assert!(!flat(&a));
    }
    #[test]
    fn replacement_preserves_thirty_spreads_and_cap() {
        let (mut o, mut b) = working();
        for i in 0..2 {
            o.payload["orderLegCollection"][i]["quantity"] = json!(30);
            b["orderLegCollection"][i]["quantity"] = json!(30);
        }
        b["remainingQuantity"] = json!(30);
        o.cap = 5790000;
        assert!(change(&mut o, &b, 65).is_err());
        change(&mut o, &b, 75).unwrap();
        assert_eq!(o.quantity(), 30);
    }
    #[test]
    fn replacement_requires_incremental_funds() {
        let a = json!({"power":5,"equity":2000});
        assert!(funding(&a, 70, 65, 193500));
        assert!(!funding(&a, 70, 60, 194000));
        assert!(!funding(&a, 70, 75, 201000));
        assert!(!funding(&json!({"equity":4000}), 70, 75, 192500));
        assert!(!funding(&a, 140, 130, 195000));
        assert!(funding(&json!({"power":10,"equity":4000}), 140, 130, 387000));
    }
    #[test]
    fn missing_ack_needs_unique_recent_complete_match() {
        let (mut order, _) = working();
        order.id = None;
        order.started = 1700000000;
        let row =
            json!({"id":"99","entered":"2023-11-14T22:13:20Z","kind":"NET_CREDIT","price":0.70});
        let mut a = json!({"complete":true,"orders":[row.clone()]});
        assert_eq!(unique_candidate(&order, &a).unwrap(), 99);
        a["orders"].as_array_mut().unwrap().push(row);
        assert!(unique_candidate(&order, &a).is_err());
        a["orders"].as_array_mut().unwrap().pop();
        a["complete"] = json!(false);
        assert!(unique_candidate(&order, &a).is_err());
        a["complete"] = json!(true);
        order.started += 300;
        assert!(unique_candidate(&order, &a).is_err());
    }
    #[test]
    fn closing_limit_replacement_is_debit_only() {
        let (mut o, mut b) = working();
        let f = json!({"short":"SPXW  261216P06890000","long":"SPXW  261216P06870000"});
        o.payload = close_payload(&f, 70);
        o.fill = Some(f);
        b["orderLegCollection"] = o.payload["orderLegCollection"].clone();
        b["orderType"] = json!("NET_DEBIT");
        change(&mut o, &b, 80).unwrap();
        assert_eq!(o.payload["orderType"], "NET_DEBIT");
        assert_eq!(o.payload["price"], "0.80");
    }
}

#[cfg(test)]
mod stress;

#[test]
fn condor_recovery_requires_all_four_exact_legs_and_direction(){
    let ids=json!(["SPXW  261223P06975000","SPXW  261223P07000000",
        "SPXW  261223C07100000","SPXW  261223C07130000"]);
    for reverse in [true,false]{
        for opening in [true,false]{
            let payload=condor::payload(&ids,reverse,opening,2,200);
            let mut broker=payload.clone();
            broker["price"]=json!(2.0);
            broker["orderLegCollection"].as_array_mut().unwrap().reverse();
            let order=Order::new("test".into(),payload,None,None,999999);
            assert!(order.matches(&broker));
            for key in ["quantity","instrument","instruction"]{
                let mut bad=broker.clone();
                bad["orderLegCollection"][2][key]=V::Null;
                assert!(!order.matches(&bad));
            }
            broker["orderLegCollection"].as_array_mut().unwrap().pop();
            assert!(!order.matches(&broker));
        }
    }
}
