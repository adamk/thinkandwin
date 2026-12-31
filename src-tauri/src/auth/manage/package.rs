// Condor prices are hundredths of a point. Keep direction and limits native.
// Both modes close the entire confirmed remainder in one DAY package.
use super::*;
use super::condor::Book;
use chrono::NaiveDate;

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all="camelCase")]
pub struct Levels {
    target: Option<i64>,
    stop: Option<i64>,
    side_stop: Option<i64>,
    minutes: u32,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(super) struct Authorization {
    pub(super) levels: Levels,
    // Preserve the reviewed limit through price improvement and partial fills.
    // Plans set on open positions use exact original gross / opened instead.
    entry_limit: Option<i64>,
}

const INVALID: &str = "Check condor targets, stops and time. Use nickel prices below the wider wing.";
fn nickel(x: i64, width: i64) -> bool {
    x >= 5 && x < width && x % 5 == 0
}

impl Levels {
    fn validate(&self, kind: &str, width: i64, basis: i64, n: i64) -> Result<(),String> {
        if !matches!(kind,"IC"|"RIC") || !(1..=30).contains(&n)
            || !(100..=10_000_000).contains(&width) || basis<=0 || basis>=width*n
            || !matches!(self.minutes,0|10|15|20|30)
            || (self.minutes==0 && self.target.is_none() && self.stop.is_none() && self.side_stop.is_none())
            || (kind=="RIC" && self.side_stop.is_some())
            || [self.stop,self.target,self.side_stop].into_iter().flatten().any(|x| !nickel(x,width))
        { return Err(INVALID.into()); }
        let sign=if kind=="RIC" {-1} else {1};
        if self.target.is_some_and(|x| (x*n-basis)*sign>=0)
            || self.stop.is_some_and(|x| (x*n-basis)*sign<=0)
        { return Err("Target must be profitable and stop on the loss side of entry.".into()); }
        Ok(())
    }

    pub(in crate::auth) fn for_entry(&self, kind:&str, legs:&V, day:&str, limit:i64) -> Result<Rules,String> {
        let width=condor::width(legs,day).ok_or(INVALID)?;
        if !nickel(limit,width) { return Err(INVALID.into()); }
        self.validate(kind,width,limit,1)?;
        Ok(Rules { package:Some(self.clone()),schedule:None,nearest:false,buffer:0,take:0,multiple:0 })
    }

    // Stop before side stop before target before timer, exactly as in Paper.
    fn decision(&self, reverse:bool, width:i64, book:Book, date:NaiveDate, minute:u32)
        -> Option<(&'static str,i64)> {
        let end=schedule::close(date)?;
        if !(570..end).contains(&minute) || book.bid<=0 || book.ask<book.bid || book.ask>=width {
            return None;
        }
        let price=if reverse {book.bid} else {book.ask};
        let natural=if reverse {(price/5*5).max(5)} else {((price+4)/5*5).min(width-5)};
        if let Some(stop)=self.stop {
            if if reverse {price<=stop} else {price>=stop} {return Some(("Stop",stop));}
        }
        if !reverse && self.side_stop.is_some_and(|s|book.wings.iter().any(|x| *x>=s)) {
            return Some(("Wing stop",natural));
        }
        if let Some(target)=self.target {
            if if reverse {price>=target} else {price<=target} {return Some(("Target",target));}
        }
        if self.minutes>0 && minute>=end.checked_sub(self.minutes)? {
            return Some(("Scheduled",natural));
        }
        None
    }
}

pub(super) fn verify(p:&Plan)->Result<(),String>{
    let auth=p.package.as_ref().ok_or(INVALID)?;
    let f=&p.fill;
    let day=f["day"].as_str().ok_or(INVALID)?;
    let kind=f["kind"].as_str().ok_or(INVALID)?;
    let width=condor::width(&f["legs"],day).ok_or(INVALID)?;
    let n=opened(f);
    let total=f["gross"].as_i64().ok_or(INVALID)?;
    if p.schedule.is_some() || [p.take,p.multiple,p.target,p.stop,p.cap]!=[0;5]
        || f["width"]!=width || f["working"]==true || !(1..=30).contains(&n)
        || !f["quantity"].as_i64().is_some_and(|q|(1..=n).contains(&q))
        || total<=0 || total>=width*n { return Err(INVALID.into()); }
    let basis=if let Some(limit)=auth.entry_limit {
        if !nickel(limit,width) || (kind=="IC" && total<limit*n) || (kind=="RIC" && total>limit*n) {
            return Err(CHANGED.into());
        }
        limit*n
    } else { total };
    auth.levels.validate(kind,width,basis,n)
}

pub(super) fn plan(fill:V, base:String, levels:Levels, entry_limit:Option<i64>) -> Result<Plan,String>{
    let p=Plan {stop_limit:None,package:Some(Authorization{levels,entry_limit}),fill,base,
        schedule:None,take:0,multiple:0,target:0,stop:0,cap:0,key:uuid::Uuid::new_v4().to_string()};
    verify(&p)?;
    Ok(p)
}

pub(super) fn after_fill(r:&Rules,f:&V,base:String,price:i64)->Result<Plan,String>{
    if r.schedule.is_some() || r.nearest || [r.take,r.multiple,r.buffer]!=[0;3] {return Err(INVALID.into());}
    plan(f.clone(),base,r.package.clone().ok_or(INVALID)?,Some(price))
}

pub(super) fn decide(p:&Plan,b:Book)->Option<(&'static str,i64)> {
    let now=Utc::now().with_timezone(&New_York);
    if p.fill["day"]!=now.format("%y%m%d").to_string() {return None;}
    p.package.as_ref()?.levels.decision(p.fill["kind"]=="RIC",p.fill["width"].as_i64()?,
        b,now.date_naive(),now.hour()*60+now.minute())
}

#[tauri::command]
pub async fn arm_condor(fill:V,suffix:String,exits:Levels,key:Option<String>,confirmation:String)
    ->Result<(),String>{
    let _lock=ACCOUNT_SESSION.lock().await;
    let index=recovery::for_fill(&fill,key.as_deref())?;
    SLOT.scope(index, async {
    let verb=if key.is_some() {"UPDATE"} else {"ARM"};
    let kind=fill["kind"].as_str().ok_or(INVALID)?;
    let day=fill["day"].as_str().ok_or(INVALID)?;
    if !condor::active(day) || confirmation!=format!("{verb} {kind} {suffix} {}",size(&fill)) {
        return Err("Confirm the strategy, account and remaining size during the session.".into());
    }
    let (a,base)=snapshot(&account_token().await?).await?;
    if a["suffix"]!=suffix || !eligible(&a,&fill) {return Err(CHANGED.into());}
    let p=plan(fill.clone(),base,exits,None)?;
    let book=condor::read_book(&fill["legs"],day).await?;
    if decide(&p,book).is_some() {
        return Err("Exit already triggered. Plan unchanged. Review a manual close.".into());
    }
    {
        let mut s=state().lock().unwrap();
        if !can_manage(&s,&p.base,&fill,key.as_deref()) || !condor::active(day)
            || Utc::now().timestamp_millis()>=book.oldest+5000 {return Err(CHANGED.into());}
        recovery::save_plan(&p,key.as_deref())?;
        s.plan=Some(p.clone());
        s.message=format!("{kind} armed · Checking all four legs locally.");
    }
    tauri::async_runtime::spawn(SLOT.scope(slot(),super::watch(p)));
    Ok(())
    }).await
}

fn retry_seconds(error:&str)->u64 {
    if !error.starts_with("Rate limited.") {return 2;}
    error.split_once("Retry in ").and_then(|(_,tail)|tail.strip_suffix(" seconds."))
        .and_then(|n|n.parse::<u32>().ok()).map(u64::from).unwrap_or(60).max(2)
}

async fn probe_book(p:&Plan)->Result<Book,u64>{
    let start=std::time::Instant::now();
    let result=condor::read_book(&p.fill["legs"],p.fill["day"].as_str().unwrap_or("")).await;
    let mut s=state().lock().unwrap();
    if !current(&s,p){return Err(2);}
    if s.health["key"]!=p.key {s.health=json!({"key":p.key});}
    s.health["latency"]=json!(start.elapsed().as_millis() as u64);
    s.health["source"]=json!("SPXW four-leg snapshot");
    match result {
        Ok(b)=>{
            s.health["last"]=json!(Utc::now().timestamp_millis());
            s.health["oldest"]=json!(b.oldest);
            s.health["error"]=V::Null;
            crate::execution::quote_seen(b.oldest);
            let basis=gross(&p.fill) as f64 / opened(&p.fill) as f64;
            let change=if p.fill["kind"]=="RIC"{b.bid as f64-basis}else{basis-b.ask as f64};
            crate::market::context::mark(&p.fill,change*size(&p.fill) as f64,Utc::now().timestamp_millis());
            Ok(b)
        }
        Err(e)=>{
            let wait=retry_seconds(&e);
            s.health["error"]=if e.starts_with("Rate limited.") {
                json!(format!("Quote rate limited. Retry in {wait}s."))
            } else {json!("Fresh synchronized quotes required on all four legs.")};
            s.message=QUOTES.into();
            Err(wait)
        }
    }
}

// Re-read the account and independently re-evaluate all priorities under
// the same session lock used by manual closes, edits and disarm.
async fn confirm(p:&Plan)->Result<Option<u64>,String>{
    let stamp=crate::execution::Stamp::now();
    let _lock=ACCOUNT_SESSION.lock().await;
    if !current(&state().lock().unwrap(),p){return Ok(None);}
    let token=recheck(p).await?;
    let b=match probe_book(p).await {Ok(b)=>b,Err(wait)=>return Ok(Some(wait))};
    let Some((why,limit))=decide(p,b) else {
        update(p,"Trigger cleared on confirmation · Monitoring locally.".into(),false);
        return Ok(Some(2));
    };
    let kind=p.fill["kind"].as_str().ok_or(CHANGED)?;
    let payload=close_payload(&p.fill,limit);
    let label=format!("Automated {why} {kind}");
    submit_close(&p.base,&token,&p.fill,payload,Some(&p.key),stamp,Some(b.market()),
        &label,Some(b.oldest+5000)).await?;
    Ok(None)
}

pub(super) async fn watch(p:Plan){
    if verify(&p).is_err() {
        update(&p,"Unverified condor plan. Monitoring stopped. Check Schwab.".into(),true);
        return;
    }
    let day=p.fill["day"].as_str().unwrap_or("");
    let reverse=p.fill["kind"]=="RIC";
    let mut checked=std::time::Instant::now();
    let mut next=checked;
    while current(&state().lock().unwrap(),&p) {
        if !condor::active(day){
            update(&p,"Session ended. Monitoring stopped. Check Schwab.".into(),true);
            return;
        }
        if checked.elapsed()>=Duration::from_secs(30) {
            let _lock=ACCOUNT_SESSION.lock().await;
            if !current(&state().lock().unwrap(),&p){return;}
            if recheck(&p).await.is_err(){
                update(&p,"Monitoring stopped. Verify account, orders and all four positions at Schwab.".into(),true);
                return;
            }
            checked=std::time::Instant::now();
        }
        let remaining=next.saturating_duration_since(std::time::Instant::now());
        if !remaining.is_zero(){
            tokio::time::sleep(remaining.min(Duration::from_secs(2))).await;
            continue;
        }
        let wait=match probe_book(&p).await {
            Err(wait)=>wait,
            Ok(b)=>{
                let price=if reverse {b.bid} else {b.ask};
                let pnl=(gross(&p.fill) as f64/opened(&p.fill) as f64-price as f64)
                    *size(&p.fill) as f64*if reverse {-1.0} else {1.0};
                let unit=if reverse {"RIC credit"} else {"IC debit"};
                if let Some((reason,_))=decide(&p,b) {
                    update(&p,format!("{reason} observed · Verifying exposure and quotes."),false);
                    match confirm(&p).await {
                        Ok(None)=>return,
                        Ok(Some(wait))=>wait,
                        Err(e) if e==QUOTES=>{update(&p,QUOTES.into(),false);2}
                        Err(_)=>{
                            update(&p,"Monitoring stopped. Verify position and orders at Schwab.".into(),true);
                            return;
                        }
                    }
                }else{
                    update(&p,format!("Local · {unit} {:.2} · Open gross P&L ${pnl:+.2} · {} remaining",
                        price as f64/100.,size(&p.fill)),false);
                    2
                }
            }
        };
        next=std::time::Instant::now()+Duration::from_secs(wait);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const DAY:&str="261223";
    fn fill(kind:&str)->V {
        json!({"day":DAY,"id":"100","kind":kind,"quantity":2,"gross":400,"width":3000,
            "legs":["SPXW  261223P06975000","SPXW  261223P07000000",
                    "SPXW  261223C07100000","SPXW  261223C07130000"]})
    }
    fn levels(reverse:bool)->Levels{
        Levels {target:Some(if reverse {300}else{100}),stop:Some(if reverse {100}else{300}),
            minutes:20,side_stop:if reverse {None}else{Some(250)}}
    }
    fn book(bid:i64,ask:i64)->Book{Book{bid,ask,oldest:1,wings:[ask/2,ask-ask/2]}}
    #[test]
    fn both_directions_match_paper_priorities_and_early_close(){
        for rev in [false,true] {
            let l=levels(rev);
            for (d,end) in [(23,960),(24,780)] {
                let date=NaiveDate::from_ymd_opt(2026,12,d).unwrap();
                let test=|b,m|l.decision(rev,3000,b,date,m);
                assert_eq!(test(book(188,211),end-21),None);
                assert_eq!(test(book(188,211),end-20),Some(("Scheduled",if rev {185}else{215})));
                assert_eq!(test(book(188,211),end),None);
                assert_eq!(test(book(90,100),end-1),Some((if rev {"Stop"}else{"Target"},100)));
                assert_eq!(test(book(300,310),end-1),Some((if rev {"Target"}else{"Stop"},300)));
                assert_eq!(test(book(0,100),end-1),None);
                assert_eq!(test(book(200,199),end-1),None);
                assert_eq!(test(book(150,3000),end-1),None);
                if !rev {
                    for wings in [[250,11],[11,250]] {
                        assert_eq!(test(Book{wings,..book(235,261)},end-1),Some(("Wing stop",265)));
                    }
                    assert_eq!(test(book(500,520),end-1),Some(("Stop",300)));
                }
                let hold=Levels{minutes:0,..l.clone()};
                assert_eq!(hold.decision(rev,3000,book(190,210),date,end-1),None);
            }
        }
    }
    #[test]
    fn exact_fill_and_journal_bind_direction_remaining_quantity_and_authorization(){
        for kind in ["IC","RIC"] {
            let rev=kind=="RIC";
            let mut f=fill(kind);
            let r=levels(rev).for_entry(kind,&f["legs"],DAY,200).unwrap();
            assert!(r.levels(200,3000).is_err());
            let restored:Rules=serde_json::from_str(&serde_json::to_string(&r).unwrap()).unwrap();
            f["requested"]=json!(4);
            f["working"]=json!(true);
            assert!(after_fill(&restored,&f,"demo".into(),200).is_err());
            f["working"]=json!(false);
            let plan=after_fill(&restored,&f,"demo".into(),200).unwrap();
            let mut p:Plan=serde_json::from_str(&serde_json::to_string(&plan).unwrap()).unwrap();
            assert!(verify(&p).is_ok());
            assert_eq!(close_payload(&p.fill,150),condor::payload(&f["legs"],rev,false,2,150));
            let state=State{last_full_close:None,claim:None,health:V::Null,waiting:false,plan:Some(p.clone()),message:String::new(),busy:false,attempted:false};
            assert!(can_manage(&state,"demo",&f,Some(&p.key)));
            assert!(!can_manage(&state,"demo",&f,None));
            assert!(!can_manage(&state,"demo",&f,Some("obsolete")));
            assert!(!can_manage(&state,"other",&f,Some(&p.key)));
            p.fill["opened"]=json!(2);
            p.fill["quantity"]=json!(1);
            assert!(!can_manage(&state,"demo",&p.fill,Some(&p.key)));
            assert_eq!(close_payload(&p.fill,150),condor::payload(&f["legs"],rev,false,1,150));
            p.package=None;
            assert!(verify(&p).is_err());
        }
    }
    #[test]
    fn reject_unsafe_levels_and_malformed_legs(){
        for bad in [1,201,200,3000,i64::MAX] {
            let l=Levels{target:Some(bad),..levels(false)};
            assert!(l.validate("IC",3000,400,2).is_err());
        }
        assert!(levels(false).validate("RIC",3000,400,2).is_err());
        assert!(levels(true).validate("IC",3000,400,2).is_err());
        assert!(Levels{minutes:1,..levels(true)}.validate("RIC",3000,400,2).is_err());
        assert!(Levels{side_stop:Some(50),..levels(true)}.validate("RIC",3000,400,2).is_err());
        assert!(Levels{side_stop:None,target:None,stop:None,minutes:0}.validate("IC",3000,400,2).is_err());
        let mut f=fill("IC");
        f["legs"][2]=f["legs"][0].clone();
        assert!(plan(f,"demo".into(),levels(false),None).is_err());
        assert_eq!(retry_seconds("Rate limited. Schwab. Retry in 81 seconds."),81);
    }
}
