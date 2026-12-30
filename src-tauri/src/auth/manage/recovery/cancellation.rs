// Only recovery can interpret explicit cancellation placeholders. Other consumers
// of phase() (including replacement authorization) remain conservative.
use super::*;

fn zero_or_absent(row: &V, key: &str) -> bool {
    row.get(key).is_none_or(|v| v.as_f64() == Some(0.))
}

fn clean_activity(o: &V) -> bool {
    let Some(activity) = o.get("orderActivityCollection") else {
        return true;
    };
    activity.as_array().is_some_and(|rows| {
        rows.iter().all(|r| {
            if r["executionType"] != "CANCELED"
                || !matches!(
                    r["activityType"].as_str(),
                    Some("EXECUTION" | "ORDER_ACTION")
                )
                || !zero_or_absent(r, "filledQuantity")
                || !zero_or_absent(r, "quantity")
                || !zero_or_absent(r, "price")
                || r.get("executionId").is_some()
            {
                return false;
            }
            let Some(legs) = r.get("executionLegs") else {
                return true;
            };
            let Some(legs) = legs.as_array() else {
                return false;
            };
            if legs.is_empty() {
                return true;
            }
            let Some(expected) = o["orderLegCollection"].as_array() else {
                return false;
            };
            legs.len() == 2
                && expected.len() == 2
                && legs[0]["legId"] != legs[1]["legId"]
                && legs.iter().all(|l| {
                    l["legId"].as_u64().is_some()
                        && expected.iter().any(|e| e["legId"] == l["legId"])
                        && l["quantity"].as_f64() == Some(0.)
                        && zero_or_absent(l, "price")
                        && zero_or_absent(l, "filledQuantity")
                        && l.get("executionId").is_none()
                })
        })
    })
}

// The positive quantities in this one shape count canceled contracts. Require
// both raw responses to agree exactly before interpreting them that way.
fn full_cancellation(order: &Order, row: &V, account: &V) -> bool {
    let qty = Some(order.quantity() as f64);
    if !standalone(order)
        || !flat(account)
        || row["quantity"].as_f64() != qty
        || row["remainingQuantity"].as_f64() != Some(0.)
        || row["cancelable"] != false
        || row["editable"] != false
        || row.get("executionId").is_some()
        || row.get("replacedByOrderCollection").is_some()
    {
        return false;
    }
    let Some([event]) = row["orderActivityCollection"].as_array().map(Vec::as_slice) else {
        return false;
    };
    let Some(legs) = event["executionLegs"].as_array() else {
        return false;
    };
    let Some(expected) = row["orderLegCollection"].as_array() else {
        return false;
    };
    event["activityType"] == "EXECUTION"
        && event["executionType"] == "CANCELED"
        && event["quantity"].as_f64() == qty
        && zero_or_absent(event, "orderRemainingQuantity")
        && event.as_object().is_some_and(|obj| {
            obj.keys().all(|key| {
                matches!(
                    key.as_str(),
                    "activityType"
                        | "activityId"
                        | "executionType"
                        | "quantity"
                        | "orderRemainingQuantity"
                        | "executionLegs"
                )
            })
        })
        && legs.len() == 2
        && expected.len() == 2
        && legs[0]["legId"] != legs[1]["legId"]
        && legs.iter().all(|leg| {
            leg["legId"].as_u64().is_some_and(|id| id > 0)
                && leg["quantity"].as_f64() == qty
                && leg["price"].as_f64() == Some(0.)
                && zero_or_absent(leg, "mismarkedQuantity")
                && leg.as_object().is_some_and(|obj| {
                    obj.keys().all(|key| {
                        matches!(
                            key.as_str(),
                            "legId"
                                | "instrumentId"
                                | "quantity"
                                | "mismarkedQuantity"
                                | "price"
                                | "time"
                        )
                    })
                })
                && expected.iter().any(|e| {
                    e["legId"] == leg["legId"]
                        && e["quantity"].as_f64() == qty
                        && e.get("positionEffect").is_none_or(|v| v == "OPENING")
                        && match (leg.get("instrumentId"), e["instrument"].get("instrumentId")) {
                            (None, None) => true,
                            (Some(a), Some(b)) => a.as_u64().is_some_and(|id| id > 0) && a == b,
                            _ => false,
                        }
                })
        })
}

fn verified(order: &Order, row: &V, id: u64) -> bool {
    row["orderId"].as_u64() == Some(id)
        && order.matches(row)
        && row["status"] == "CANCELED"
        && row["session"] == "NORMAL"
        && row
            .get("replacingOrderCollection")
            .is_none_or(|v| v.as_array().is_some_and(Vec::is_empty))
        && zero_or_absent(row, "averagePrice")
        && zero_or_absent(row, "filledValue")
        && row["filledQuantity"].as_f64() == Some(0.)
        && row
            .get("quantity")
            .is_none_or(|v| v.as_f64() == Some(order.quantity() as f64))
        && row
            .get("remainingQuantity")
            .is_none_or(|v| v.as_f64() == Some(0.) || v.as_f64() == Some(order.quantity() as f64))
        && row["orderLegCollection"]
            .as_array()
            .is_some_and(|legs| legs.iter().all(|l| zero_or_absent(l, "filledQuantity")))
}

pub(super) fn reconcile_phase(
    order: &Order,
    detail: &V,
    history: Option<&V>,
    account: &V,
) -> Phase {
    let original = phase(detail);
    if detail["status"] != "CANCELED"
        || detail["filledQuantity"].as_f64() != Some(0.)
        || order.fill.is_some()
        || order.prior.is_some()
        || order.protection.is_some()
        || order.previous.is_some()
        || order.payload["complexOrderStrategyType"] != "VERTICAL"
        || order.payload["orderType"] != "NET_CREDIT"
    {
        return original;
    }
    let Some(id) = order.id else {
        return Phase::Unknown;
    };
    let id_text = id.to_string();
    if verified(order, detail, id)
        && history.is_some_and(|row| {
            verified(order, row, id)
                && ((clean_activity(detail) && clean_activity(row))
                    || (row == detail && full_cancellation(order, detail, account)))
        })
        && account["orders"].as_array().is_some_and(|rows| {
            let mut matching = rows.iter().filter(|r| r["id"] == id_text);
            matching
                .next()
                .is_some_and(|r| r["status"] == "CANCELED" && r["filled"].as_f64() == Some(0.))
                && matching.next().is_none()
        })
        && positions::disjoint(account, &order.payload)
    {
        Phase::NoFill
    } else {
        Phase::Unknown
    }
}

// Manual verification is strictly narrower than normal recovery. Never start
// a watcher, arm exits, or adopt a different order in response to this action.
pub(super) fn standalone(o: &Order) -> bool {
    o.id.is_some_and(|id| id > 0)
        && o.fill.is_none()
        && o.prior.is_none()
        && o.protection.is_none()
        && o.previous.is_none()
        && !o.cancel_requested
        && o.payload["complexOrderStrategyType"] == "VERTICAL"
        && o.payload["orderType"] == "NET_CREDIT"
        && single(&o.payload)
        && o.payload["orderLegCollection"]
            .as_array()
            .is_some_and(|legs| {
                legs.len() == 2
                    && ["SELL_TO_OPEN", "BUY_TO_OPEN"].iter().all(|action| {
                        legs.iter().any(|l| {
                            l["instruction"] == *action
                                && l["quantity"].as_u64() == Some(o.quantity())
                        })
                    })
            })
}

pub(super) fn manual_proof(
    o: &Order,
    detail: &V,
    history: Option<&V>,
    a: &V,
    base: &str,
    suffix: &str,
    id: u64,
) -> bool {
    standalone(o)
        && o.base == base
        && o.id == Some(id)
        && a["suffix"] == suffix
        && suffix.len() == 4
        && suffix.bytes().all(|b| b.is_ascii_digit())
        && flat(a)
        && detail["status"] == "CANCELED"
        && reconcile_phase(o, detail, history, a) == Phase::NoFill
}

fn available(tracking: bool, plan: bool, busy: bool, attempted: bool) -> bool {
    !tracking && !plan && !busy && !attempted
}

fn idle() -> bool {
    let s = state().lock().unwrap();
    available(running(), s.plan.is_some(), s.busy, s.attempted)
}

#[test]
fn active_recovery_or_exit_state_prevents_manual_cleanup() {
    for flags in 0..16 {
        assert_eq!(
            available(
                flags & 1 != 0,
                flags & 2 != 0,
                flags & 4 != 0,
                flags & 8 != 0
            ),
            flags == 0
        );
    }
}

pub(super) async fn verify(id: &str, suffix: &str) -> Result<String, String> {
    if !idle() {
        return Err("Monitor active. Wait for recovery to finish and refresh.".into());
    }
    let Some(Journal::Order(o)) = read()? else {
        return Err(CHANGED.into());
    };
    let number = o.id.ok_or(CHANGED)?;
    if !standalone(&o) || id != number.to_string() {
        return Err(CHANGED.into());
    }
    let token = account_token().await?;
    let (a, base, history) =
        crate::auth::portfolio::recovery_snapshot(&token, Some(number)).await?;
    if base != o.base || a["suffix"] != suffix || !flat(&a) {
        return Err(CHANGED.into());
    }
    let detail = crate::auth::account_get(&format!("{base}/orders/{number}"), &token).await?;
    if !manual_proof(&o, &detail, history.as_ref(), &a, &base, suffix, number) {
        return Err("Could not verify cancellation with zero fills. Check both legs at Schwab. Entry remains locked.".into());
    }
    let Some(Journal::Order(latest)) = read()? else {
        return Err(CHANGED.into());
    };
    if !idle()
        || serde_json::to_vec(&latest).map_err(|_| STORAGE)?
            != serde_json::to_vec(&o).map_err(|_| STORAGE)?
    {
        return Err(CHANGED.into());
    }
    clear()?;
    empty()?;
    let text = format!("Entry #{id} · Canceled · Zero fills verified. Local order reconciled.");
    finish(text.clone());
    crate::execution::observed(&o.trace, "CANCELED", Some(0.), None, true, None);
    Ok(text)
}
