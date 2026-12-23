// One indivisible SPXW package. The native boundary owns directions, price,
// quantities and risk. Never accept a caller-built broker payload.
use super::limits;
use crate::execution::Market;
use chrono::{Timelike, Utc};
use chrono_tz::America::New_York;
use serde_json::{json, Value as V};

pub(super) const INVALID: &str = "Invalid or unverified same-day SPXW condor. Check all four legs.";
pub(super) const STALE: &str = "Fresh synchronized four-leg quotes required. No order sent.";
pub(super) const STRATEGY: &str = "IRON_CONDOR";

pub(super) fn active(day: &str) -> bool {
    let now = Utc::now().with_timezone(&New_York);
    now.format("%y%m%d").to_string() == day
        && super::manage::schedule::close(now.date_naive())
            .is_some_and(|end| (570..end).contains(&(now.hour()*60+now.minute())))
}

fn strike(id: &str, day: &str) -> Option<i64> {
    if day.len()!=6 || !day.bytes().all(|b|b.is_ascii_digit()) ||
        !id.is_ascii() || id.len()!=21 || !id.starts_with(&format!("SPXW  {day}")) ||
        !id[13..].bytes().all(|b|b.is_ascii_digit()) || !id.ends_with("000") {
        return None;
    }
    id[13..18].parse::<i64>().ok().filter(|k| *k>0)
}

// The sorted representation is outer put, inner put, inner call, outer call.
pub(super) fn width(ids: &V, day: &str) -> Option<i64> {
    let rows=ids.as_array()?;
    if rows.len()!=4 {return None}
    let mut k=[0;4];
    for (i,id) in rows.iter().enumerate() {
        let s=id.as_str()?;
        k[i]=strike(s,day)?;
        if s.as_bytes()[12] != (if i<2 {b'P'} else {b'C'}) || (i>0 && k[i]<=k[i-1]) {
            return None;
        }
    }
    Some((k[1]-k[0]).max(k[3]-k[2])*100)
}

fn buy(i:usize, reverse:bool, opening:bool)->bool {
    (matches!(i,0|3) ^ reverse) == opening
}

pub(super) fn payload(ids:&V,reverse:bool,opening:bool,n:i64,limit:i64)->V {
    let legs: Vec<_>=(0..4usize).map(|i|{
        let action=match (buy(i,reverse,opening),opening) {
            (true,true)=>"BUY_TO_OPEN", (false,true)=>"SELL_TO_OPEN",
            (true,false)=>"BUY_TO_CLOSE", (false,false)=>"SELL_TO_CLOSE",
        };
        json!({"instruction":action,"quantity":n,"instrument":{"assetType":"OPTION","symbol":ids[i]}})
    }).collect();
    let kind=if opening!=reverse {"NET_CREDIT"} else {"NET_DEBIT"};
    json!({"orderType":kind,"session":"NORMAL","duration":"DAY","orderStrategyType":"SINGLE",
        "complexOrderStrategyType":STRATEGY,"price":format!("{}.{:02}",limit/100,limit%100),
        "orderLegCollection":legs})
}

pub(super) fn build(ids:&V,kind:&str,day:&str,n:u64,limit:u64,fee:u64,cap:u64)
    ->Result<(V,u64,u64),String>{
    let w=width(ids,day).ok_or(INVALID)? as u64;
    if !matches!(kind,"IC"|"RIC") || !(1..=30).contains(&n) || fee>9999 ||
        limit<5 || limit%5!=0 || limit>=w {return Err(INVALID.into())}
    let reverse=kind=="RIC";
    let risk=(if reverse {limit} else {w-limit})*100*n;
    let fees=8*fee*n;
    if risk+fees>cap {return Err("Maximum loss plus four-leg fees exceeds the per-trade cap.".into())}
    Ok((payload(ids,reverse,true,n as i64,limit as i64),risk,fees))
}

// One native snapshot, with a single age and skew bound across all contracts.
// All prices until telemetry conversion are integer hundredths of a point.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Book {
    pub bid:i64, pub ask:i64, pub wings:[i64;2], pub oldest:i64,
}
impl Book {
    pub(super) fn market(self)->Market {Market::package(self.bid,self.ask,self.oldest)}
}
fn prices(chain:&V,ids:&V,day:&str,now:i64)->Option<Book> {
    let w=width(ids,day)?;
    let date=chain["date"].as_str()?;
    if date!=format!("20{}-{}-{}",&day[..2],&day[2..4],&day[4..]) {return None}
    let rows=chain["quotes"].as_array()?;
    let mut wings=[0;2];
    let (mut bid,mut ask,mut oldest,mut newest)=(0,0,now,0);
    for (i,id) in ids.as_array()?.iter().enumerate(){
        let mut found=rows.iter().filter(|r|r["symbol"]==*id);
        let q=found.next()?;
        let t=q["time"].as_i64()?;
        let a=super::manage::cents(&q["ask"])?;
        let b=super::manage::cents(&q["bid"])?;
        if found.next().is_some() || !(now-4999..=now).contains(&t) ||
           q["strike"].as_i64()?!=strike(id.as_str()?,day)? ||
           q["side"]!=(if i<2 {"P"} else {"C"}) || b<=0 || a<b {return None}
        oldest=oldest.min(t);newest=newest.max(t);
        wings[i/2]+=if matches!(i,1|2){a}else{-b};
        if matches!(i,1|2) {bid+=b;ask+=a;} else {bid-=a;ask-=b;}
    }
    (newest-oldest<=1500 && bid>0 && ask<w).then_some(Book{bid,ask,wings,oldest})
}

pub(super) async fn quote(ids:&V, day:&str)->Result<(Market,i64),String>{
    let book=read_book(ids,day).await?;
    Ok((book.market(),book.oldest+5000))
}

pub(super) async fn read_book(ids:&V,day:&str)->Result<Book,String>{
    if !active(day){return Err("Outside the verified expiration session.".into())}
    let snap=tokio::time::timeout(std::time::Duration::from_secs(4),crate::market::schwab_snapshot())
        .await.map_err(|_|STALE)??;
    let chain=serde_json::to_value(snap).map_err(|_|STALE)?;
    prices(&chain,ids,day,Utc::now().timestamp_millis()).ok_or_else(||STALE.to_string())
}

// Resolve direction from all four instructions independently of broker leg order.
// Require unique leg IDs and complete execution quantities for every leg.
pub(super) fn execution(o:&V,day:&str,working:bool)->Option<(V,bool)> {
    if o["complexOrderStrategyType"]!=STRATEGY || !super::manage::single(o) ||
       o["duration"]!="DAY" || o["session"]!="NORMAL" {return None}
    let (n,requested)=limits::executed(o,working)?;
    if requested>30 {return None}
    let legs=o["orderLegCollection"].as_array()?;
    if legs.len()!=4 {return None}
    let mut ids=Vec::new();
    for l in legs {
        let s=l["instrument"]["symbol"].as_str()?;
        ids.push((strike(s,day)?,s));
    }
    ids.sort_unstable();
    let ids=json!(ids.iter().map(|r|r.1).collect::<Vec<_>>());
    let w=width(&ids,day)?;
    let opening=legs[0]["instruction"].as_str()?.ends_with("_TO_OPEN");
    let reverse=match o["orderType"].as_str()? {
        "NET_CREDIT"=>!opening,"NET_DEBIT"=>opening,_=>return None,
    };
    let expected=payload(&ids,reverse,opening,requested,5);
    let mut seen=std::collections::HashSet::new();
    let mut cash=0;
    for (i,want) in expected["orderLegCollection"].as_array()?.iter().enumerate(){
        let l=legs.iter().find(|l|l["instrument"]["symbol"]==want["instrument"]["symbol"])?;
        if l["instruction"]!=want["instruction"] || l["instrument"]["assetType"]!="OPTION" ||
            !seen.insert(l["legId"].as_u64()?) {return None}
        let value=limits::leg_total(o,l,n)?;
        cash+=if buy(i,reverse,opening){-value}else{value};
    }
    for a in o["orderActivityCollection"].as_array()?{
        if let Some(rows)=a["executionLegs"].as_array(){
            for e in rows{
                if a["executionType"]!="FILL" || !seen.contains(&e["legId"].as_u64()?){return None}
            }
        } else if !a["executionLegs"].is_null(){return None}
    }
    let premium=if opening!=reverse {cash}else{-cash};
    if premium<=0 || premium>=w*n {return None}
    if !o["remainingQuantity"].is_null(){
        let rem=o["remainingQuantity"].as_f64()?;
        if rem!=(requested-n) as f64 && !(rem==0. && matches!(o["status"].as_str()?,"CANCELED"|"EXPIRED")) {return None}
    }
    let kind=if reverse {"RIC"}else{"IC"};
    let mut f=json!({"id":o["orderId"].as_u64()?.to_string(),"legs":ids,"kind":kind,
        "width":w,"day":day,"quantity":n,"gross":premium});
    if n<requested {
        f["requested"]=json!(requested);
        f["working"]=json!(!matches!(o["status"].as_str()?,"CANCELED"|"EXPIRED"));
    }
    Some((f,opening))
}

pub(super) fn matches_position(f:&V,pos:&[V])->bool{
    pos.len()==4 && (0..4usize).all(|i|{
        let sign=if buy(i,f["kind"]=="RIC",true){1.}else{-1.};
        pos.iter().any(|p|p["symbol"]==f["legs"][i] &&
            p["qty"].as_f64()==f["quantity"].as_i64().map(|v|sign*v as f64))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::manage;
    const DAY:&str="261223";
    fn ids()->V{
        json!(["SPXW  261223P06975000","SPXW  261223P07000000",
               "SPXW  261223C07100000","SPXW  261223C07130000"])
    }
    fn filled(reverse:bool,opening:bool,n:i64,id:u64)->V{
        let mut o=payload(&ids(),reverse,opening,n,200);
        o["orderId"]=json!(id);
        o["status"]=json!("FILLED");
        o["enteredTime"]=json!(format!("2026-12-23T15:0{id}:00Z"));
        o["filledQuantity"]=json!(n);
        let mut rows=Vec::new();
        for (i,leg) in o["orderLegCollection"].as_array_mut().unwrap().iter_mut().enumerate(){
            leg["legId"]=json!(i+1);
            let price=if matches!(i,1|2){if opening{2.0}else{1.5}}else{1.0};
            rows.push(json!({"legId":i+1,"price":price,"quantity":n}));
        }
        o["orderActivityCollection"]=json!([{"executionType":"FILL","executionLegs":rows}]);
        o
    }
    #[test]
    fn directional_risk_limit_and_instructions(){
        for kind in ["IC","RIC"]{
            let reverse=kind=="RIC";
            let loss=if reverse{40000}else{560000};
            let cap=loss+1040;
            let (o,r,fees)=build(&ids(),kind,DAY,2,200,65,cap).unwrap();
            assert_eq!((r,fees),(loss,1040));
            assert_eq!(o["orderType"],if reverse{"NET_DEBIT"}else{"NET_CREDIT"});
            assert_eq!(o["price"],"2.00");
            assert_eq!(o["orderLegCollection"][1]["instruction"],if reverse{"BUY_TO_OPEN"}else{"SELL_TO_OPEN"});
            assert_eq!(payload(&ids(),reverse,false,2,100)["orderLegCollection"][2]["instruction"],
                if reverse{"SELL_TO_CLOSE"}else{"BUY_TO_CLOSE"});
            assert!(build(&ids(),kind,DAY,2,200,65,cap-1).is_err());
            for (n,price) in [(31,200),(0,200),(1,201),(1,0),(1,3000)]{
                assert!(build(&ids(),kind,DAY,n,price,65,u64::MAX).is_err());
            }
        }
        assert!(width(&ids(),"261224").is_none());
        for bad in ["SPXW  261223P07000000","SPXW  261223C06975000","SPXW  261223P06975500"]{
            let mut malformed=ids();malformed[0]=json!(bad);
            assert!(width(&malformed,DAY).is_none());
        }
    }
    #[test]
    fn quote_requires_one_fresh_complete_book(){
        let rows=ids().as_array().unwrap().iter().enumerate().map(|(i,id)|{
            let bid=if matches!(i,0|3){1.0}else{2.0};
            json!({"symbol":id,"time":10000,"side":if i<2{"P"}else{"C"},
                "strike":strike(id.as_str().unwrap(),DAY),"bid":bid,"ask":bid+0.05})
        }).collect::<Vec<_>>();
        let mut chain=json!({"quotes":rows,"date":"2026-12-23"});
        assert_eq!(prices(&chain,&ids(),DAY,10000),Some(Book{bid:190,ask:210,wings:[105,105],oldest:10000}));
        assert!(prices(&chain,&ids(),DAY,15000).is_none());
        for t in [10001,8499]{
            chain["quotes"][3]["time"]=json!(t);
            assert!(prices(&chain,&ids(),DAY,10000).is_none());
        }
        chain["quotes"][3]["time"]=json!(10000);
        chain["quotes"].as_array_mut().unwrap().push(rows[0].clone());
        assert!(prices(&chain,&ids(),DAY,10000).is_none());
    }
    #[test]
    fn scale_condors_and_reject_opposite_direction_or_wrong_quantities(){
        for reverse in [false,true] {
            let entries=[filled(reverse,true,2,1),filled(reverse,true,1,2)];
            let mut pos:Vec<_>=ids().as_array().unwrap().iter().enumerate().map(|(i,id)|
                json!({"symbol":id,"qty":if buy(i,reverse,true){3}else{-3}})).collect();
            let m=manage::actions(&entries,&pos,DAY);
            assert_eq!(m["fill"]["quantity"],3);
            assert_eq!(m["fill"]["gross"],600);
            let mut d=limits::summarize(&entries,DAY).unwrap();
            limits::reconcile(&mut d,&pos,&m).unwrap();
            assert_eq!(d["pnl"],0);
            assert_eq!(d["reserved"],if reverse{60000}else{840000});
            let a=json!({"management":m});
            let check=|side|manage::positions::entry_check(&a,&payload(&ids(),side,true,1,200),1500000,280000,0);
            assert!(check(reverse).unwrap().is_some());
            assert!(check(!reverse).is_err());
            pos[1]["qty"]=json!(1);
            assert!(manage::actions(&entries,&pos,DAY)["fills"].is_null());
        }
    }
    #[test]
    fn daily_and_position_reconcile_all_legs_in_any_broker_order(){
        for reverse in [false,true] {
            let mut entry=filled(reverse,true,3,1);
            entry["orderLegCollection"].as_array_mut().unwrap().reverse();
            let close=filled(reverse,false,1,2);
            let mut pos:Vec<_>=ids().as_array().unwrap().iter().enumerate().map(|(i,id)|
                json!({"symbol":id,"qty":if buy(i,reverse,true){2}else{-2}})).collect();
            let rows=[close.clone(),entry.clone()];
            let f=manage::actions(&rows,&pos,DAY)["fill"].clone();
            assert_eq!(f["legs"],ids());
            assert_eq!(f["opened"],3);assert_eq!(f["quantity"],2);
            assert_eq!(f["gross"],600);assert_eq!(f["closedDebit"],100);
            pos[3]["qty"]=json!(1);
            assert!(manage::actions(&rows,&pos,DAY)["fill"].is_null());
            let daily=limits::summarize(&[entry.clone(),close,filled(reverse,false,2,3)],DAY).unwrap();
            assert_eq!(daily["flat"],true);assert_eq!(daily["trades"],1);
            assert_eq!(daily["pnl"],if reverse{-30000}else{30000});
            let mut partial=entry.clone();
            partial["status"]=json!("CANCELED");
            for l in partial["orderLegCollection"].as_array_mut().unwrap(){l["quantity"]=json!(4)}
            assert_eq!(execution(&partial,DAY,false).unwrap().0["requested"],4);
            for key in ["quantity","legId","instruction"]{
                let mut bad=entry.clone();
                bad["orderLegCollection"][3][key]=V::Null;
                assert!(limits::summarize(&[bad],DAY).is_none());
            }
            entry["orderActivityCollection"][0]["executionLegs"].as_array_mut().unwrap().pop();
            assert!(limits::summarize(&[entry],DAY).is_none());
        }
    }
}
