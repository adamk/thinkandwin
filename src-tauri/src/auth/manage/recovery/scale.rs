// An add and its inherited exits occupy one slot. While the add can still fill,
// the only allowed automatic write is one cancellation of that exact add.
use super::*;

fn adjust(p: &Plan, mut f: V) -> Result<Plan,String> {
    if f["day"]!=p.fill["day"] || f["kind"]!=p.fill["kind"] || f["width"]!=p.fill["width"]
        || positions::symbols(&f)!=positions::symbols(&p.fill) || !f["opened"].is_null()
        || !(size(&p.fill)+1..=30).contains(&size(&f)) || gross(&f)<=gross(&p.fill)
    {return Err(CHANGED.into())}
    // A working fill can only be used for trigger evaluation. Never persist it as Armed.
    if f["working"]==true { f["working"]=json!(false); }
    if let Some(auth)=&p.package {
        package::verify(p)?;
        return package::plan(f,p.base.clone(),auth.levels.clone(),None)
    }
    if f["kind"].is_string(){return Err(CHANGED.into())}
    let mut next=p.clone();
    let n=size(&f);
    let stop=(gross(&f)*p.multiple+50*n-1)/(50*n)*5;
    // Legacy journals did not distinguish user-entered caps from buffers.
    // Carry a nonzero legacy allowance as a fixed ceiling until edited.
    next.stop_limit=Some(p.stop_limit.clone().unwrap_or_else(||{
        if p.cap==p.stop {StopLimit::Buffer(0)} else {StopLimit::Fixed}
    }));
    if let Some(StopLimit::Buffer(buffer))=next.stop_limit.clone() {
        if buffer<0 || p.cap-p.stop!=buffer{return Err(CHANGED.into())}
        next.cap=stop.checked_add(buffer).ok_or(CHANGED)?;
    }
    schedule::validate(p.take,p.schedule.as_ref(),f["width"].as_i64().ok_or(CHANGED)?,&today())?;
    (next.target,next.stop)=thresholds(&f,p.take,p.multiple,next.cap)?;
    next.fill=f;
    Ok(next)
}

pub(super) fn preview(p:&Plan,payload:&V)->Result<V,String>{
    let q=payload["orderLegCollection"][0]["quantity"].as_i64().ok_or(CHANGED)?;
    let limit=cents(&json!(payload["price"].as_str().ok_or(CHANGED)?.parse::<f64>().map_err(|_|CHANGED)?)).ok_or(CHANGED)?;
    if !(1..=30).contains(&q) || size(&p.fill)+q>30 || limit<=0 || limit%5!=0 {return Err(CHANGED.into())}
    let mut result=V::Null;
    for i in 1..=q {
        let n=size(&p.fill)+i;
        let total=gross(&p.fill)+i*limit;
        let mut f=p.fill.clone();
        f["quantity"]=json!(n);
        f["gross"]=json!(total);
        if !f["kind"].is_string(){f["credit"]=json!(total/n);}
        let next=adjust(p,f)?;
        result=json!({"key":p.key,"quantity":n,"gross":total,"take":p.take,
            "multiple":p.multiple,"buffer":match next.stop_limit{Some(StopLimit::Buffer(b))=>Some(b),_=>None},"target":next.target,"stop":next.stop,
            "cap":next.cap,"schedule":next.schedule,"package":next.package.as_ref().map(|a|&a.levels)});
    }
    Ok(result)
}

// Require agreement between the standalone order, the account's order list,
// and independently reconstructed net positions, including during partial fills.
fn verified<'a>(o:&'a Order,a:&'a V,b:&V,id:u64)->Result<(&'a V,bool),String>{
    let p=o.protection.as_ref().ok_or(CHANGED)?;
    if o.id!=Some(id) || b["orderId"].as_u64()!=Some(id) || !o.matches(b)
        || o.fill.is_some() || o.previous.is_some() || o.exits.is_some()
        || o.base!=p.base || o.prior.as_ref()!=Some(&p.fill) || p.fill["day"]!=o.day
        || a["complete"]!=true || size(&p.fill)+o.quantity() as i64>30 {return Err(CHANGED.into())}
    let mut count=0;
    for row in a["orders"].as_array().ok_or(CHANGED)? {
        if row["id"]==id.to_string(){
            count+=1;
            if row["filled"].as_f64()!=b["filledQuantity"].as_f64() || row["status"]!=b["status"]
                || (!positions::terminal(row) && row["local"]!=true){return Err(CHANGED.into())}
        } else if !positions::terminal(row) && !independent(row,&p.fill) {return Err(PENDING.into())}
    }
    if count!=1{return Err(CHANGED.into())}
    let terminal=positions::terminal(b);
    let f=match phase(b) {
        Phase::Pending | Phase::NoFill if positions::contains(a,&p.fill)=>&p.fill,
        Phase::Filled | Phase::Partial=>{
            let add=entry_execution(b,&o.day).ok_or(PARTIAL)?;
            if terminal && !matches_entry(&add,id,&o.payload){return Err(PARTIAL.into())}
            let found=confirmed_entry(o,b,a,id).ok_or(PARTIAL)?;
            if (found["working"]==true)==terminal {return Err(PARTIAL.into())}
            found
        }
        _=>return Err(PENDING.into())
    };
    if terminal && !eligible(a,f){return Err(CHANGED.into())}
    Ok((f,terminal))
}

pub(super) async fn triggered(p:&Plan)->Result<bool,String>{
    if p.package.is_some(){
        let b=condor::read_book(&p.fill["legs"],p.fill["day"].as_str().ok_or(CHANGED)?).await?;
        Ok(package::decide(p,b).is_some())
    } else {
        Ok(closing(p,quote(&p.fill).await.ok_or(QUOTES)?).is_some())
    }
}

fn awaiting_cancel(o:&Order,b:&V)->bool {
    o.cancel_requested || b["status"]=="PENDING_CANCEL"
}

pub(super) async fn monitor(mut o:Order,a:&V,b:&V,id:u64,token:&str)->Result<bool,String>{
    if !session() || o.day!=today(){return Err("Session ended. Check scale-in and exits at Schwab.".into())}
    let (f,terminal)=verified(&o,a,b,id)?;
    let old=o.protection.as_ref().ok_or(CHANGED)?;
    let p=if *f==old.fill {old.clone()} else {
        adjust(old,f.clone()).map_err(|_|"Scale-in fills incompatible with saved limits. Exits paused. Check Schwab and disarm to manage manually.")?
    };
    if terminal {
        resume(p)?;
        return Ok(false);
    }
    let terms=if p.package.is_some() {
        "Fixed package rules".to_string()
    } else {
        let target=if p.take==100{"No target".into()}else{format!("Target ≤ {:.2}",p.target as f64/100.)};
        format!("{target} · Stop ≥ {:.2} · Limit {:.2}",p.stop as f64/100.,p.cap as f64/100.)
    };
    let text=format!("Scale-in #{id} · {} open · {:.4} avg {} · {terms}",size(f),
        gross(f) as f64/size(f) as f64/100.,if f["kind"]=="RIC"{"debit"}else{"credit"});
    if awaiting_cancel(&o,b) {
        message(format!("{text} · Cancellation unconfirmed. Check Schwab. Close waits for final quantity."));
    } else if triggered(&p).await? {
        if b["cancelable"]!=true || !session() || !a["management"]["cancel"].as_array()
            .is_some_and(|rows|rows.iter().any(|r|r["id"]==id.to_string())){
            return Err("Exit triggered but add cannot be canceled yet. Check Schwab.".into())
        }
        let http=client()?;
        o.cancel_requested=true;
        write(Journal::Order(o.clone()))?;
        message(format!("{text} · Exit triggered. Canceling remainder before rechecking exits."));
        let response=http.delete(format!("{}/orders/{id}",o.base)).bearer_auth(token).send().await.map_err(|_|UNKNOWN)?;
        if !response.status().is_success(){return Err("Scale-in cancellation unconfirmed. Verify at Schwab.".into())}
    } else {
        message(format!("{text} · Monitoring inherited exits. Trigger requests cancellation first."));
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn vertical()->Plan{
        Plan{key:"armed".into(),base:"test".into(),package:None,schedule:None,
            stop_limit:Some(StopLimit::Buffer(10)),take:50,multiple:20,target:50,stop:200,cap:210,
            fill:json!({"id":"1","short":"SPXW  261216P06890000","long":"SPXW  261216P06870000",
                "width":2000,"credit":100,"quantity":2,"gross":200,"day":"261216"})}
    }
    #[test]
    fn scale_projection_uses_weighted_basis_rounding_and_hard_caps(){
        let mut p=vertical();
        let payload=json!({"orderLegCollection":[{"quantity":1}],"price":"1.40"});
        let result=preview(&p,&payload).unwrap();
        assert_eq!(result["gross"],340);
        assert_eq!(result["target"],55);
        assert_eq!(result["stop"],230);
        assert_eq!(result["cap"],240);
        assert_eq!(result["quantity"],3);
        p.stop_limit=None;
        p.cap=p.stop;
        assert_eq!(preview(&p,&payload).unwrap()["cap"],230);
        p.cap=210;
        assert!(preview(&p,&payload).is_err());
        p.cap=250;
        assert_eq!(preview(&p,&payload).unwrap()["cap"],250);
        p.fill["quantity"]=json!(30);
        assert!(preview(&p,&payload).is_err());
    }
    #[test]
    fn inherited_ic_and_ric_keep_fixed_limits_and_direction(){
        let legs=json!(["SPXW  261223P06975000","SPXW  261223P07000000",
            "SPXW  261223C07100000","SPXW  261223C07130000"]);
        for rev in [true,false]{
            let f=json!({"kind":if rev{"RIC"}else{"IC"},"id":"1","legs":legs,
                "width":3000,"day":"261223","quantity":2,"gross":400});
            let levels=json!({"target":if rev{300}else{100},"stop":if rev{100}else{300},
                "sideStop":if rev{V::Null}else{json!(250)},"minutes":20});
            let p=package::plan(f,"test".into(),serde_json::from_value(levels.clone()).unwrap(),Some(200)).unwrap();
            let result=preview(&p,&condor::payload(&legs,rev,true,3,225)).unwrap();
            assert_eq!(result["package"],levels);
            assert_eq!(result["gross"],1075);
            assert_eq!(result["quantity"],5);
            assert!(preview(&p,&condor::payload(&legs,rev,true,3,400)).is_err());
        }
    }
    #[test]
    fn condor_pending_and_canceled_partial_reconcile_four_legs_in_both_directions(){
        let legs=json!(["SPXW  261223P06975000","SPXW  261223P07000000",
            "SPXW  261223C07100000","SPXW  261223C07130000"]);
        for rev in [true,false] {
            let f=json!({"kind":if rev{"RIC"}else{"IC"},"id":"1","legs":legs,
                "width":3000,"day":"261223","quantity":2,"gross":400});
            let levels=json!({"target":if rev{300}else{100},"stop":if rev{100}else{300},
                "sideStop":null,"minutes":15});
            let p=package::plan(f.clone(),"test".into(),serde_json::from_value(levels).unwrap(),None).unwrap();
            let payload=condor::payload(&legs,rev,true,2,200);
            let mut o=Order::new(p.base.clone(),payload.clone(),None,None,999999);
            o.id=Some(2);o.prior=Some(f.clone());o.protection=Some(p.clone());o.day="261223".into();
            let mut b=payload;
            b["price"]=json!(2.0);b["filledQuantity"]=json!(1);b["remainingQuantity"]=json!(1);
            b["orderId"]=json!(2);
            let mut execs=vec![];
            for i in 0..4usize {
                b["orderLegCollection"][i]["legId"]=json!(i+1);
                execs.push(json!({"legId":i+1,"quantity":1,"price":if i==0||i==3{1.0}else{2.0}}));
            }
            b["orderActivityCollection"]=json!([{"executionType":"FILL","executionLegs":execs}]);
            for status in ["WORKING","PENDING_CANCEL","CANCELED"] {
                b["status"]=json!(status);
                let combined=positions::combine(&f,&entry_execution(&b,&o.day).unwrap()).unwrap();
                let a=json!({"complete":true,"management":{"fills":[combined]},
                    "orders":[{"id":"2","local":true,"filled":1,"status":status}]});
                let (actual,done)=verified(&o,&a,&b,2).unwrap();
                assert_eq!(done,status=="CANCELED");
                let next=adjust(&p,actual.clone()).unwrap();
                assert_eq!(size(&next.fill),3);
                assert_eq!(gross(&next.fill),600);
                let mut malformed=b.clone();
                malformed["orderActivityCollection"][0]["executionLegs"].as_array_mut().unwrap().pop();
                assert!(verified(&o,&a,&malformed,2).is_err());
            }
        }
    }

    #[test]
    fn partial_add_cancel_and_late_fill_are_reconciled_once(){
        let p=vertical();
        let leg=|i:usize,side:&str|json!({"legId":i,"quantity":2,"instruction":side,
            "instrument":{"assetType":"OPTION","symbol":positions::symbols(&p.fill)[i-1]}});
        let payload=json!({"orderType":"NET_CREDIT","duration":"DAY","session":"NORMAL",
            "complexOrderStrategyType":"VERTICAL","orderStrategyType":"SINGLE","price":"1.15",
            "orderLegCollection":[leg(1,"SELL_TO_OPEN"),leg(2,"BUY_TO_OPEN")]});
        let mut o=Order::new(p.base.clone(),payload.clone(),None,None,999999);
        o.id=Some(2);o.prior=Some(p.fill.clone());o.protection=Some(p.clone());o.day="261216".into();
        o.cancel_requested=true;
        let saved=serde_json::to_string(&Journal::Order(o)).unwrap();
        let Journal::Order(o)=serde_json::from_str(&saved).unwrap() else{panic!()};
        assert!(awaiting_cancel(&o,&payload));
        let mut fresh=o.clone();
        fresh.cancel_requested=false;
        assert!(!awaiting_cancel(&fresh,&payload));
        assert!(awaiting_cancel(&fresh,&json!({"status":"PENDING_CANCEL"})));
        for (status,n,end) in [("WORKING",0,false),("CANCELED",0,true),
            ("WORKING",1,false),("CANCELED",1,true),("FILLED",2,true)] {
            let mut b=payload.clone();
            b["orderId"]=json!(2);b["price"]=json!(1.15);b["status"]=json!(status);
            b["filledQuantity"]=json!(n);b["remainingQuantity"]=json!(2-n);
            let f=if n>0{
                b["orderActivityCollection"]=json!([{"executionType":"FILL","executionLegs":[
                    {"legId":1,"quantity":n,"price":1.50},{"legId":2,"quantity":n,"price":0.20}]}]);
                positions::combine(&p.fill,&entry_execution(&b,&o.day).unwrap()).unwrap()
            }else{p.fill.clone()};
            let mut a=json!({"complete":true,"management":{"fills":[f]},
                "orders":[{"id":"2","local":true,"filled":n,"status":status}]});
            let (actual,terminal)=verified(&o,&a,&b,2).unwrap();
            assert_eq!(terminal,end);
            if n>0 {
                let next=adjust(&p,actual.clone()).unwrap();
                assert_eq!(next.stop,if n==1{220}else{230});
                assert_eq!(size(&next.fill),2+n);
                assert_eq!(close_payload(&next.fill,next.cap)["orderLegCollection"][0]["quantity"],2+n);
            }else{assert_eq!(actual,&p.fill)}
            a["orders"][0]["filled"]=json!(9);
            assert!(verified(&o,&a,&b,2).is_err());
            a["orders"][0]["filled"]=json!(n);
            a["management"]["fills"][0]["gross"]=json!(1);
            assert!(verified(&o,&a,&b,2).is_err());
        }
    }
}
