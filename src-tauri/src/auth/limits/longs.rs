// Read-only ledger for outright same-day SPXW longs. No order or exit payloads.
use super::{order_time, qty, V};
use chrono::{DateTime, FixedOffset};
use chrono_tz::America::New_York;
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

struct Fill {
    at: DateTime<FixedOffset>,
    buy: bool,
    quantity: i64,
    price: i64, // account cents per contract
}

#[derive(Default)]
pub(super) struct Ledger {
    fills: BTreeMap<String, Vec<Fill>>,
    entries: u64,
    orders: BTreeSet<u64>,
}

impl Ledger {
    pub(super) fn add(&mut self, order: &V, leg: &V, day: &str) -> Option<()> {
        let instrument = &leg["instrument"];
        let symbol = instrument["symbol"].as_str()?;
        let suffix = symbol.strip_prefix(&format!("SPXW  {day}"))?;
        let buy = match leg["instruction"].as_str()? {
            "BUY_TO_OPEN" => true,
            "SELL_TO_CLOSE" => false,
            _ => return None,
        };
        if !super::super::manage::single(order)
            || !order["complexOrderStrategyType"].is_null()
                && order["complexOrderStrategyType"] != "NONE"
            || instrument["assetType"] != "OPTION"
            || suffix.len() != 9
            || !matches!(suffix.as_bytes()[0], b'C' | b'P')
            || !suffix[1..].bytes().all(|b| b.is_ascii_digit())
            || suffix[1..].parse::<u32>().ok()? == 0
            || (!instrument["putCall"].is_null()
                && instrument["putCall"]
                    != if suffix.starts_with('C') {
                        "CALL"
                    } else {
                        "PUT"
                    })
            || (!leg["positionEffect"].is_null()
                && leg["positionEffect"] != if buy { "OPENING" } else { "CLOSING" })
            || order["orderId"].as_u64()? == 0
        {
            return None;
        }
        let requested = qty(&leg["quantity"])?;
        let filled = qty(&order["filledQuantity"])?;
        if !order["quantity"].is_null() && qty(&order["quantity"]) != Some(requested) {
            return None;
        }
        match order["status"].as_str()? {
            "FILLED" if filled == requested => (),
            "CANCELED" | "EXPIRED" if filled < requested => (),
            _ => return None,
        }
        if !order["remainingQuantity"].is_null() {
            let left = order["remainingQuantity"].as_f64()?;
            if left != 0. && left != (requested - filled) as f64 {
                return None;
            }
        }
        let entered = order_time(order["enteredTime"].as_str()?)?;
        let closed = match &order["closeTime"] {
            V::Null => None,
            time => Some(order_time(time.as_str()?)?),
        };
        if entered
            .with_timezone(&New_York)
            .format("%y%m%d")
            .to_string()
            != day
        {
            return None;
        }
        let leg_id = leg["legId"].as_u64()?;
        if leg_id == 0 {
            return None;
        }
        let mut count = 0;
        let mut execution_ids = BTreeSet::new();
        for a in order["orderActivityCollection"].as_array()? {
            if a["executionType"] != "FILL" {
                if !matches!(a["executionType"].as_str(), Some("CANCELED" | "EXPIRED"))
                    || order["status"] != a["executionType"]
                    || !(a["executionLegs"].is_null() || a["executionLegs"].as_array()?.is_empty())
                {
                    return None;
                }
                continue;
            }
            let executions = a["executionLegs"].as_array()?;
            if executions.is_empty() {
                return None;
            }
            let mut size = 0;
            for e in executions {
                if e["legId"].as_u64()? != leg_id {
                    return None;
                }
                if !e["executionId"].is_null()
                    && !execution_ids.insert(e["executionId"].to_string())
                {
                    return None;
                }
                let at = order_time(e["time"].as_str()?)?;
                if at.timestamp() < entered.timestamp()
                    || closed.is_some_and(|t| at.timestamp() > t.timestamp())
                    || at.with_timezone(&New_York).format("%y%m%d").to_string() != day
                {
                    return None;
                }
                let quantity = qty(&e["quantity"])?;
                let price = e["price"].as_f64()? * 100.;
                if !(1.0..10_000_000.).contains(&price) || (price - price.round()).abs() > 1e-6 {
                    return None;
                }
                size += quantity;
                count += quantity;
                if count > filled {
                    return None;
                }
                self.fills.entry(symbol.to_owned()).or_default().push(Fill {
                    at,
                    buy,
                    quantity,
                    price: price.round() as i64 * 100,
                });
            }
            if !a["quantity"].is_null() && qty(&a["quantity"]) != Some(size) {
                return None;
            }
        }
        if count != filled {
            return None;
        }
        self.orders.insert(order["orderId"].as_u64()?);
        self.entries += u64::from(buy);
        Some(())
    }

    pub(super) fn finish(mut self, net: &mut BTreeMap<String, i64>) -> Option<V> {
        if self.fills.is_empty() {
            return Some(V::Null);
        }
        let mut pnl = 0i64;
        let mut reserve = 0i64;
        let mut open = BTreeMap::new();
        for (symbol, events) in &mut self.fills {
            // Even a flat spread can make the attribution of a later leg ambiguous.
            if net.contains_key(symbol) {
                return None;
            }
            events.sort_by_key(|e| e.at);
            let mut lots = VecDeque::<(i64, i64)>::new();
            for (i, e) in events.iter().enumerate() {
                if i > 0
                    && events[i - 1].at == e.at
                    && (events[i - 1].buy != e.buy || (e.buy && events[i - 1].price != e.price))
                {
                    return None;
                }
                if e.buy {
                    lots.push_back((e.quantity, e.price));
                    continue;
                }
                let mut left = e.quantity;
                while left > 0 {
                    let (n, cost) = lots.front_mut()?;
                    let take = left.min(*n);
                    pnl = pnl.checked_add((e.price - *cost).checked_mul(take)?)?;
                    left -= take;
                    *n -= take;
                    if *n == 0 {
                        lots.pop_front();
                    }
                }
            }
            let mut qty = 0i64;
            for (n, cost) in lots {
                qty = qty.checked_add(n)?;
                reserve = reserve.checked_add(cost.checked_mul(n)?)?;
            }
            if qty > 0 {
                open.insert(symbol, qty);
                net.insert(symbol.clone(), qty);
            }
        }
        Some(
            json!({"entries":self.entries,"pnl":pnl,"reserve":reserve,"open":open,
            "symbols":self.fills.keys().collect::<Vec<_>>(),
            "orders":self.orders.iter().map(u64::to_string).collect::<Vec<_>>() }),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{
        limits::{check, reconcile, summarize, Settings},
        manage::positions,
        portfolio::spread_actions,
    };
    const DAY: &str = "261216";
    const CALL: &str = "SPXW  261216C07000000";
    const PUT: &str = "SPXW  261216P06900000";

    fn single(id: u64, s: &str, buy: bool, n: i64, price: f64) -> V {
        let time = format!("2026-12-16T15:0{id}:00+0000");
        json!({"orderId":id,"status":"FILLED","enteredTime":time,"orderStrategyType":"SINGLE",
        "complexOrderStrategyType":"NONE","filledQuantity":n,"quantity":n,"remainingQuantity":0,
        "orderLegCollection":[{"legId":1,"quantity":n,"instruction":if buy{"BUY_TO_OPEN"}else{"SELL_TO_CLOSE"},
        "instrument":{"assetType":"OPTION","symbol":s}}],
        "orderActivityCollection":[{"executionType":"FILL","quantity":n,"executionLegs":[{"quantity":n,"legId":1,"time":time,"price":price}]}]})
    }
    fn snapshot(rows: &[V], pos: &[V]) -> Option<V> {
        let mut d = summarize(rows, DAY)?;
        let management = spread_actions(rows, pos, DAY, Some(&d));
        reconcile(&mut d, pos, &management)?;
        Some(json!({"complete":true,"daily":d,"management":management,"positions":pos}))
    }
    fn caps(loss: u64, trades: u64) -> Settings {
        Settings {
            loss,
            trades,
            paused: false,
        }
    }

    #[test]
    fn flat_calls_and_puts_count_openings_and_gate_net_losses() {
        let rows = [
            single(4, PUT, false, 1, 0.7),
            single(1, CALL, true, 2, 1.2),
            single(3, PUT, true, 1, 0.8),
            single(2, CALL, false, 2, 1.),
        ];
        let a = snapshot(&rows, &[]).unwrap();
        assert_eq!(a["daily"]["pnl"], -5000);
        assert_eq!(a["daily"]["flat"], true);
        assert_eq!(a["daily"]["trades"], 2);
        assert_eq!(a["management"]["fills"], json!([]));
        assert!(check(&caps(10000, 3), &a, 5000, DAY).is_ok());
        assert!(check(&caps(10000, 3), &a, 5001, DAY).is_err());
        assert!(check(&caps(10000, 2), &a, 1, DAY).is_err());
    }

    #[test]
    fn fifo_reserves_remaining_debit_without_creating_a_local_exit() {
        let mut buy = single(1, CALL, true, 2, 1.5);
        buy["status"] = json!("CANCELED");
        buy["quantity"] = json!(3);
        buy["orderLegCollection"][0]["quantity"] = json!(3);
        let rows = [
            single(3, CALL, false, 1, 1.),
            single(2, CALL, true, 1, 0.8),
            buy,
        ];
        let pos = json!({"symbol":CALL,"qty":2,"longOnly":true});
        let a = snapshot(&rows, &[pos.clone()]).unwrap();
        assert_eq!(a["daily"]["reserved"], 23000);
        assert_eq!(a["daily"]["pnl"], -5000);
        assert_eq!(a["daily"]["external"]["open"][CALL], 2);
        assert_eq!(a["management"]["fills"], json!([]));
        assert!(a["management"]["fill"].is_null());
        assert!(check(&caps(30000, 4), &a, 2000, DAY).is_ok());
        assert!(check(&caps(30000, 4), &a, 2001, DAY).is_err());
        assert!(snapshot(&rows, &[]).is_none());
        assert!(snapshot(&rows, &[pos.clone(), pos]).is_none());
        for bad in [
            json!({"symbol":CALL,"qty":1,"longOnly":true}),
            json!({"symbol":CALL,"qty":2,"longOnly":false}),
        ] {
            assert!(snapshot(&rows, &[bad]).is_none());
        }
    }

    #[test]
    fn keep_spread_group_and_reject_shared_leg_even_after_close() {
        let short = "SPXW  261216P06890000";
        let long = "SPXW  261216P06870000";
        let spread = json!({"orderId":9,"status":"FILLED","enteredTime":"2026-12-16T15:00:00Z","orderStrategyType":"SINGLE",
        "complexOrderStrategyType":"VERTICAL","orderType":"NET_CREDIT","filledQuantity":1,
        "orderLegCollection":[{"legId":1,"quantity":1,"instruction":"SELL_TO_OPEN","instrument":{"assetType":"OPTION","symbol":short}},
        {"legId":2,"quantity":1,"instruction":"BUY_TO_OPEN","instrument":{"assetType":"OPTION","symbol":long}}],
        "orderActivityCollection":[{"executionType":"FILL","executionLegs":[{"quantity":1,"legId":2,"price":0.3},{"quantity":1,"legId":1,"price":1.0}]}]});
        let rows = [spread.clone(), single(1, PUT, true, 1, 0.5)];
        let pos = [
            json!({"symbol":short,"qty":-1}),
            json!({"symbol":long,"qty":1}),
            json!({"symbol":PUT,"qty":1,"longOnly":true}),
        ];
        let a = snapshot(&rows, &pos).unwrap();
        assert_eq!(a["management"]["fills"].as_array().unwrap().len(), 1);
        assert_eq!(a["management"]["fill"]["id"], "9");
        assert_eq!(a["daily"]["reserved"], 198000);
        assert_eq!(a["daily"]["pnl"], 0);
        assert!(summarize(&[spread.clone(), single(1, long, true, 1, 0.5)], DAY).is_none());
        let flat = snapshot(
            &[
                single(1, long, true, 1, 0.5),
                single(2, long, false, 1, 0.6),
            ],
            &[],
        )
        .unwrap();
        assert!(positions::entry_check(&flat, &spread, 300000, 190000, 0).is_err());
        assert!(positions::entry_check(
            &snapshot(&rows[1..], &pos[2..]).unwrap(),
            &spread,
            300000,
            190000,
            0
        )
        .is_ok());
    }

    #[test]
    fn split_executions_reconcile_once_and_duplicate_ids_fail() {
        let mut buy = single(1, CALL, true, 2, 1.5);
        let fills = &mut buy["orderActivityCollection"][0]["executionLegs"];
        fills[0]["quantity"] = json!(1);
        fills[0]["executionId"] = json!(123);
        let mut second = fills[0].clone();
        second["time"] = json!("2026-12-16T15:01:01Z");
        second["price"] = json!(1.2);
        fills.as_array_mut().unwrap().push(second);
        assert!(summarize(&[buy.clone()], DAY).is_none());
        buy["orderActivityCollection"][0]["executionLegs"][1]["executionId"] = json!(124);
        let a = snapshot(&[single(2, CALL, false, 2, 1.), buy], &[]).unwrap();
        assert_eq!(a["daily"]["pnl"], -7000);
        assert_eq!(a["daily"]["trades"], 1);
        assert_eq!(a["daily"]["reserved"], 0);
    }

    #[test]
    fn reject_unverified_long_fills_and_ambiguous_timing() {
        let buy = single(1, CALL, true, 1, 1.);
        for (path, value) in [
            ("/orderLegCollection/0/instruction", json!("SELL_TO_OPEN")),
            (
                "/orderLegCollection/0/instrument/assetType",
                json!("EQUITY"),
            ),
            (
                "/orderLegCollection/0/instrument/symbol",
                json!("SPXW  261216X07000000"),
            ),
            ("/orderStrategyType", json!("TRIGGER")),
            ("/status", json!("WORKING")),
            ("/filledQuantity", json!(2)),
            ("/remainingQuantity", json!(1)),
            (
                "/orderActivityCollection/0/executionLegs/0/time",
                json!("2026-12-16T01:00:00Z"),
            ),
            (
                "/orderActivityCollection/0/executionLegs/0/price",
                json!(0.001),
            ),
            ("/orderActivityCollection/0/executionLegs/0/legId", json!(3)),
            (
                "/orderActivityCollection/0/executionLegs/0/quantity",
                json!(0.5),
            ),
        ] {
            let mut bad = buy.clone();
            *bad.pointer_mut(path).unwrap() = value;
            assert!(summarize(&[bad], DAY).is_none(), "{path}");
        }
        for other in [
            buy.clone(),
            single(2, CALL, false, 2, 1.),
            single(0, PUT, false, 1, 1.),
            single(2, PUT, false, 1, 1.),
        ] {
            assert!(summarize(&[buy.clone(), other], DAY).is_none());
        }
        let mut sell = single(2, CALL, false, 1, 1.);
        sell["enteredTime"] = buy["enteredTime"].clone();
        sell["orderActivityCollection"][0]["executionLegs"][0]["time"] = buy["enteredTime"].clone();
        assert!(summarize(&[sell, buy], DAY).is_none());
    }
}
