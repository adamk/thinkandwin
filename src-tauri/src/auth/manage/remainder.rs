// The entry gross is always the original integer dollar amount. Keep its
// denominator when reducing size to avoid rounding a split fill per spread.
use super::*;
use std::collections::HashSet;

pub(super) fn opened(f: &V) -> i64 {
    f["opened"].as_i64().unwrap_or_else(|| size(f))
}

fn touches(o: &V, pos: &[V]) -> bool {
    o["orderLegCollection"].as_array().is_some_and(|legs| {
        legs.iter()
            .any(|l| pos.iter().any(|p| p["symbol"] == l["instrument"]["symbol"]))
    })
}
fn has_execution(o: &V) -> bool {
    o["filledQuantity"].as_f64() != Some(0.)
        || o["status"] == "FILLED"
        || o["orderActivityCollection"].as_array().is_some_and(|rows| {
            rows.iter().any(|a| {
                a["executionType"] == "FILL"
                    || a["executionLegs"].as_array().is_some_and(|v| !v.is_empty())
            })
        })
}

fn valid_ids(o: &V) -> Option<()> {
    let legs = o["orderLegCollection"].as_array()?;
    let expected=if o["complexOrderStrategyType"]==condor::STRATEGY {4}else{2};
    let ids=legs.iter().map(|l|l["legId"].as_u64()).collect::<Option<HashSet<_>>>()?;
    if legs.len()!=expected || ids.len()!=expected {
        return None;
    }
    for a in o["orderActivityCollection"].as_array()? {
        if let Some(execs) = a["executionLegs"].as_array() {
            for e in execs {
                if a["executionType"] != "FILL" || !ids.contains(&e["legId"].as_u64()?) {
                    return None;
                }
            }
        }
    }
    Some(())
}

// Reconstruct the position from executions, independently of the live journal.
// Both broker position quantities must then agree with this reconstruction.
pub(super) fn position(rows: &[V], pos: &[V], day: &str) -> Option<V> {
    if !matches!(pos.len(),2|4) || rows.len() >= 3000 {
        return None;
    }
    let mut history = Vec::new();
    let mut ids = HashSet::new();
    for o in rows {
        if o["childOrderStrategies"]
            .as_array()
            .is_some_and(|v| v.iter().any(|child| touches(child, pos)))
        {
            return None;
        }
        if !touches(o, pos) || !has_execution(o) {
            continue;
        }
        if !ids.insert(o["orderId"].as_u64()?) {
            return None;
        }
        valid_ids(o)?;
        history.push(o);
    }
    if history.len() == 1 {
        return fill(history[0], pos, day);
    }
    let mut ordered = history
        .into_iter()
        .map(|o| {
            let t = super::super::limits::order_time(o["enteredTime"].as_str()?)?;
            Some((t, o))
        })
        .collect::<Option<Vec<_>>>()?;
    ordered.sort_by_key(|r| r.0);
    if ordered.windows(2).any(|w| w[0].0 == w[1].0) {
        return None;
    }
    let mut current = None;
    for (_, o) in ordered {
        current = match current {
            None => Some(entry_execution(o, day)?),
            Some(f) if entry_execution(o, day).is_some() => Some(positions::combine(&f, &entry_execution(o, day)?)?),
            Some(f) => {
                let reduced = reduce(&f, o)?;
                (size(&reduced) > 0).then_some(reduced)
            }
        };
    }
    let f = current?;
    matches_position(&f, pos).then_some(f)
}

pub(super) fn reduce(f: &V, o: &V) -> Option<V> {
    let (n, requested) = super::super::limits::executed(o, true)?;
    if !o["remainingQuantity"].is_null() {
        let left = o["remainingQuantity"].as_f64()?;
        if left != (requested - n) as f64
            && !(left == 0. && matches!(o["status"].as_str()?, "CANCELED" | "EXPIRED"))
        {
            return None;
        }
    }
    if f["working"] == true
        || requested > size(f)
        || !single(o)
        || (!f["kind"].is_string() && (o["complexOrderStrategyType"] != "VERTICAL"
            || o["orderType"] != "NET_DEBIT"))
        || o["duration"] != "DAY"
    {
        return None;
    }
    valid_ids(o)?;
    let price = |action: &str, key: &str| {
        let leg = o["orderLegCollection"].as_array()?.iter().find(|l| {
            l["instruction"] == action
                && l["instrument"]["assetType"] == "OPTION"
                && l["instrument"]["symbol"] == f[key]
        })?;
        super::super::limits::leg_total(o, leg, n)
    };
    // closedDebit stores the absolute proceeds for a reverse condor.
    let debit = if f["kind"].is_string(){
        let (detail,opening)=condor::execution(o,f["day"].as_str()?,true)?;
        if opening || detail["kind"]!=f["kind"] || detail["legs"]!=f["legs"] {return None}
        gross(&detail)
    }else{price("BUY_TO_CLOSE", "short")? - price("SELL_TO_CLOSE", "long")?};
    if debit < 0 || debit > f["width"].as_i64()? * n {
        return None;
    }
    let mut next = f.clone();
    next["opened"] = json!(opened(f));
    next["gross"] = json!(gross(f));
    next["quantity"] = json!(size(f) - n);
    next["closedDebit"] = json!(f["closedDebit"].as_i64().unwrap_or(0) + debit);
    next["closeId"] = json!(o["orderId"].as_u64()?.to_string());
    next["closeFilled"] = json!(n);
    next["closeRequested"] = json!(requested);
    next["closeDebit"] = json!(debit);
    next["closeStatus"] = o["status"].clone();
    next["working"] = json!(!matches!(
        o["status"].as_str()?,
        "CANCELED" | "EXPIRED" | "FILLED"
    ));
    Some(next)
}

// The independently fetched order detail must agree with the account snapshot.
// A partial order that can still fill must keep owning the sole submission slot.
pub(super) fn reconcile(a: &V, prior: &V, o: &V) -> Option<(bool, String)> {
    let f = reduce(prior, o)?;
    if a["complete"] != true
        || size(&f) == 0
        || !positions::contains(a, &f)
        || !matches_position(&f, &a["positions"].as_array()?.iter().filter(|p| positions::symbols(&f).iter().any(|s| p["symbol"]==*s)).cloned().collect::<Vec<_>>())
    {
        return None;
    }
    let working = f["working"] == true;
    if !working && !eligible(a, &f) {
        return None;
    }
    let n = f["closeFilled"].as_i64()?;
    let avg = f["closeDebit"].as_i64()? as f64 / (100. * n as f64);
    let unit=if f["kind"]=="RIC"{"credit"}else{"debit"};
    let state = if working {
        "Close still working. No additional close allowed."
    } else {
        "Local exits off. Review remaining spreads or rearm exits."
    };
    Some((
        working,
        format!(
            "Close #{} · {} · {n} of {} closed at {avg:.4} avg {unit} · {} open · {state}",
            f["closeId"].as_str()?,
            f["closeStatus"].as_str()?,
            f["closeRequested"],
            size(&f)
        ),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::limits;
    fn setup() -> (V, V) {
        let mut o = json!({"orderId":1,"orderStrategyType":"SINGLE","orderType":"NET_CREDIT","complexOrderStrategyType":"VERTICAL","duration":"DAY","status":"FILLED","filledQuantity":30,"enteredTime":"2026-12-16T16:00:00Z",
          "orderLegCollection":[{"quantity":30,"instruction":"SELL_TO_OPEN","legId":1,"instrument":{"symbol":"SPXW  261216P06890000","assetType":"OPTION"}},{"quantity":30,"instruction":"BUY_TO_OPEN","legId":2,"instrument":{"symbol":"SPXW  261216P06880000","assetType":"OPTION"}}]});
        o["orderActivityCollection"] = json!([{"executionType":"FILL","executionLegs":[{"legId":1,"price":1.00,"quantity":15},{"legId":1,"price":1.01,"quantity":15},{"legId":2,"price":0.30,"quantity":30}]}]);
        let f = entry_execution(&o, "261216").unwrap();
        (o, f)
    }
    fn close(f: &V, id: u64, qty: i64, n: i64, status: &str) -> V {
        let mut c = sized_close(f, 35, qty);
        c["orderId"] = json!(id);
        c["price"] = json!(0.35);
        c["status"] = json!(status);
        c["enteredTime"] = json!(format!("2026-12-16T16:0{id}:00Z"));
        c["filledQuantity"] = json!(n);
        c["remainingQuantity"] = json!(qty - n);
        c["orderLegCollection"][0]["legId"] = json!(1);
        c["orderLegCollection"][1]["legId"] = json!(2);
        c["orderActivityCollection"] = json!([{"executionType":"FILL","executionLegs":[{"legId":1,"price":0.65,"quantity":n},{"legId":2,"price":0.30,"quantity":n}]}]);
        c
    }
    fn account(rows: &[V], n: i64) -> V {
        let pos = vec![
            json!({"symbol":"SPXW  261216P06890000","qty":-n}),
            json!({"symbol":"SPXW  261216P06880000","qty":n}),
        ];
        let orders: Vec<_> = rows.iter().map(|o| json!({"status":o["status"]})).collect();
        json!({"positions":pos,"complete":true,"orders":orders,"management":actions(rows,&pos,"261216")})
    }
    #[test]
    fn compact_offsets_sort_by_instant_and_keep_ambiguous_reductions_blocked() {
        let (mut entry, f) = setup();
        entry["enteredTime"] = json!("2026-12-16T16:00:00+0000");
        let mut exit = close(&f, 2, 10, 10, "FILLED");
        exit["enteredTime"] = json!("2026-12-16T11:01:00-0500");
        let rows = [exit.clone(), entry.clone()];
        let a = account(&rows, 20);
        assert_eq!(a["management"]["fill"]["quantity"], 20);
        let mut d = limits::summarize(&rows, "261216").unwrap();
        limits::reconcile(&mut d, a["positions"].as_array().unwrap(), &a["management"]).unwrap();
        assert_eq!(d["trades"], 1);
        assert!(d["reserved"].as_i64().unwrap() > 0);
        assert!(account(&rows, 19)["management"]["fills"].is_null());
        exit["enteredTime"] = json!("2026-12-16T11:00:00-0500");
        assert!(account(&[exit, entry], 20)["management"]["fills"].is_null());
    }
    #[test]
    fn cancellation_race_rechecks_final_size_and_preserves_fractional_basis() {
        let (entry, f) = setup();
        for n in 1..30 {
            let active = close(&f, 2, 30, n, "PARTIALLY_FILLED");
            let a = account(&[active.clone(), entry.clone()], 30 - n);
            assert!(reconcile(&a, &f, &active).unwrap().0);
            assert!(!eligible(&a, &a["management"]["fill"]));
            let done = close(&f, 2, 30, n, "CANCELED");
            assert!(reconcile(&a, &f, &done).is_none());
            let b = account(&[done.clone(), entry.clone()], 30 - n);
            let rem = &b["management"]["fill"];
            assert!(!reconcile(&b, &f, &done).unwrap().0);
            assert!(eligible(&b, rem));
            assert!(!eligible(&b, &f));
            assert_eq!(thresholds(rem, 50, 20, 145).unwrap(), (35, 145));
            for l in close_payload(rem, 35)["orderLegCollection"]
                .as_array()
                .unwrap()
            {
                assert_eq!(l["quantity"], 30 - n)
            }
        }
    }
    #[test]
    fn more_executions_during_cancel_supersede_previous_partial() {
        let (entry, f) = setup();
        let pending = close(&f, 2, 20, 7, "PENDING_CANCEL");
        let a = account(&[entry.clone(), pending.clone()], 23);
        assert!(reconcile(&a, &f, &pending).unwrap().0);
        let mut terminal = close(&f, 2, 20, 9, "CANCELED");
        terminal["remainingQuantity"] = json!(0);
        assert!(reconcile(&a, &f, &terminal).is_none());
        let b = account(&[terminal.clone(), entry.clone()], 21);
        assert!(!reconcile(&b, &f, &terminal).unwrap().0);
        let rem = &b["management"]["fill"];
        assert!(!eligible(&b, &a["management"]["fill"]));
        assert_eq!(size(rem), 21);
        assert_eq!(
            close_payload(rem, 35)["orderLegCollection"][1]["quantity"],
            21
        );
        terminal["remainingQuantity"] = json!(13);
        assert!(account(&[entry, terminal], 21)["management"]["fill"].is_null());
    }
    #[test]
    fn multiple_reductions_survive_reload_and_realized_debits_count_once() {
        let (entry, f) = setup();
        let first = close(&f, 2, 10, 10, "FILLED");
        let a = account(&[entry.clone(), first.clone()], 20);
        assert!(!reconcile(&a, &f, &first).unwrap().0);
        let prior: V = serde_json::from_str(&a["management"]["fill"].to_string()).unwrap();
        let second = close(&prior, 3, 20, 5, "CANCELED");
        let b = account(&[second.clone(), entry, first], 15);
        assert!(!reconcile(&b, &prior, &second).unwrap().0);
        assert!(reconcile(&b, &f, &second).is_none());
        let rem = &b["management"]["fill"];
        assert_eq!(rem["closedDebit"], 525);
        assert_eq!(rem["quantity"], 15);
        assert_eq!(opened(rem), 30);
        let last = close(rem, 4, 15, 15, "FILLED");
        assert!(close_status(&last, 4, rem).unwrap().1.contains("+1065"));
    }
    #[test]
    fn conflicting_legs_incomplete_snapshots_and_duplicate_orders_block_actions() {
        let (entry, f) = setup();
        let c = close(&f, 2, 30, 10, "CANCELED");
        let mut a = account(&[entry.clone(), c.clone()], 20);
        a["complete"] = json!(false);
        assert!(reconcile(&a, &f, &c).is_none());
        assert!(
            account(&[entry.clone(), c.clone(), c.clone()], 20)["management"]["fill"].is_null()
        );
        assert!(account(&[entry.clone(), c.clone()], 19)["management"]["fill"].is_null());
        for path in [
            "/orderActivityCollection/0/executionLegs/1/quantity",
            "/orderLegCollection/0/legId",
            "/orderLegCollection/1/instrument/symbol",
            "/enteredTime",
            "/orderLegCollection/0/instruction",
        ] {
            let mut bad = c.clone();
            *bad.pointer_mut(path).unwrap() = json!(9);
            assert!(account(&[entry.clone(), bad], 20)["management"]["fill"].is_null());
        }
        assert!(valid_close_request(
            &f,
            10,
            "1234",
            35,
            "CLOSE 1234 10 0.35"
        ));
        assert!(!valid_close_request(
            &f,
            9,
            "1234",
            35,
            "CLOSE 1234 10 0.35"
        ));
        assert!(!valid_close_request(
            &f,
            31,
            "1234",
            35,
            "CLOSE 1234 31 0.35"
        ));
    }
}
