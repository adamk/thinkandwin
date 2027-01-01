// Work in whole strategies. A broker reports net legs, so never split overlapping
// packages or infer which contracts belong to a partially matched strategy.
use super::*;
use std::collections::BTreeSet;

pub(super) fn symbols(f: &V) -> Vec<&str> {
    match f["legs"].as_array() {
        Some(legs) => legs.iter().filter_map(V::as_str).collect(),
        None => [&f["short"], &f["long"]].into_iter().filter_map(V::as_str).collect(),
    }
}

pub(super) fn combine(prior: &V, add: &V) -> Option<V> {
    if prior["working"] == true || !prior["opened"].is_null() ||
        prior["kind"] != add["kind"] || prior["day"] != add["day"] ||
        prior["width"] != add["width"] || symbols(prior) != symbols(add) ||
        prior["id"] == add["id"] || size(prior) + size(add) > 30 { return None; }
    let mut out = add.clone();
    let n = size(prior) + size(add);
    let total = gross(prior) + gross(add);
    out["quantity"] = json!(n);
    out["gross"] = json!(total);
    if !add["kind"].is_string() { out["credit"] = json!(total/n); }
    if let Some(q) = add["requested"].as_i64() {
        out["requested"] = json!(size(prior)+q);
    }
    out["entries"] = json!(prior["entries"].as_u64().unwrap_or(1)+1);
    Some(out)
}

pub(super) fn groups(rows: &[V], pos: &[V], day: &str) -> Option<Vec<V>> {
    if pos.is_empty() {return Some(vec![])}
    if rows.len()>=3000 || pos.len()>4*SLOTS {return None}
    let mut left = BTreeSet::new();
    for p in pos {
        if !left.insert(p["symbol"].as_str()?) { return None; }
    }
    let mut ids=BTreeSet::new();
    for o in rows {
        if let Some(id)=o["orderId"].as_u64() {
            if !ids.insert(id) {return None}
        }
    }
    let mut result=vec![];
    while let Some(&first)=left.first() {
        let mut found=None;
        for o in rows {
            if !o["orderLegCollection"].as_array().is_some_and(|ls|
                ls.iter().any(|l|l["instrument"]["symbol"]==first && l["instruction"].as_str().is_some_and(|s|s.ends_with("_TO_OPEN")))) {continue}
            let Some(candidate)=entry_execution(o,day) else {continue};
            let names=symbols(&candidate);
            if !names.iter().all(|s|left.contains(*s)){continue}
            let subset:Vec<V>=pos.iter().filter(|p|names.iter().any(|s|p["symbol"]==*s)).cloned().collect();
            if let Some(f)=remainder::position(rows,&subset,day) {
                if !symbols(&f).contains(&first) {return None}
                found=Some(f);
                break;
            }
        }
        let f=found?;
        for name in symbols(&f){if !left.remove(name){return None}}
        result.push(f);
        if result.len()>SLOTS {return None}
    }
    Some(result)
}

pub(super) fn contains(a:&V, f:&V)->bool {
    a["management"]["fills"].as_array().map_or_else(
        || a["management"]["fill"]==*f, |fs|fs.contains(f))
}

pub(super) fn payload_symbols(payload:&V)->Option<Vec<&str>> {
    payload["orderLegCollection"].as_array()?.iter()
        .map(|l|l["instrument"]["symbol"].as_str()).collect()
}

pub(super) fn disjoint(a:&V, payload:&V)->bool {
    let Some(ids)=payload_symbols(payload) else {return false};
    a["complete"]==true && a["positions"].as_array().is_some_and(|pos|
        pos.iter().all(|p|p["symbol"].as_str().is_some_and(|s|!ids.contains(&s)))) &&
    a["orders"].as_array().is_some_and(|orders|orders.iter().all(|o|terminal(o) ||
        (o["local"]==true && o["symbols"].as_array().is_some_and(|ls|!ls.is_empty() && ls.iter().all(|s|
            s.as_str().is_some_and(|v|!ids.contains(&v)))))))
}

pub(in crate::auth) fn terminal(o:&V)->bool {
    matches!(o["status"].as_str(),Some("FILLED"|"CANCELED"|"REPLACED"|"REJECTED"|"EXPIRED"))
}

// Compute realized cash separately from the basis of the remaining contracts.
// Positive P&L never increases the loss allowance. Round exposure up to cents.
pub(in crate::auth) fn reserve(f:&V)->Option<(i64,i64)> {
    let n=size(f);
    let total=gross(f).checked_mul(100)?.checked_mul(n)?;
    let basis=total.checked_div(opened(f))?;
    let reverse=f["kind"]=="RIC";
    if reverse {
        let high=(total+opened(f)-1)/opened(f);
        Some((-basis,high))
    } else {
        Some(((total+opened(f)-1)/opened(f),f["width"].as_i64()?.checked_mul(100*n)?-basis))
    }
}

pub(in crate::auth) fn entry_check(a:&V,payload:&V,cap:u64,risk:u64,fee:u64)->Result<Option<V>,String>{
    let fs=a["management"]["fills"].as_array().ok_or(CHANGED)?;
    let ids=payload_symbols(payload).ok_or(CHANGED)?;
    if let Some(names)=a["daily"]["external"]["symbols"].as_array(){
        if names.iter().any(|name|name.as_str().is_none_or(|s|ids.contains(&s))){
            return Err("A leg overlaps today's single-leg activity. Choose different contracts.".into())
        }
    }
    let qty=payload["orderLegCollection"][0]["quantity"].as_i64().ok_or(CHANGED)?;
    for f in fs {
        let names=symbols(f);
        if !names.iter().any(|s|ids.contains(s)){continue}
        let same=if f["kind"].is_string(){
            condor::payload(&f["legs"],f["kind"]=="RIC",true,qty,5)["orderLegCollection"]==payload["orderLegCollection"]
        }else{names==ids && payload["complexOrderStrategyType"]=="VERTICAL"};
        if !same{return Err("Shared legs or opposing directions cannot be managed independently.".into())}
        if f["working"]==true || f["opened"].is_number() || size(f)+qty>30 {
            return Err("Add only before any close, with at most 30 total per position.".into())
        }
        let (_,existing)=reserve(f).ok_or(CHANGED)?;
        let fees=fee.checked_mul(size(f) as u64).ok_or(CHANGED)?.div_ceil(qty as u64);
        if risk.saturating_add(existing as u64).saturating_add(fees)>cap {
            return Err("Combined position exceeds the per-trade cap including estimated fees.".into())
        }
        return Ok(Some(f.clone()))
    }
    if fs.len()>=SLOTS{return Err("Five positions already open.".into())}
    Ok(None)
}
