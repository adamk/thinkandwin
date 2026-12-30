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
        && clean_activity(row)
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
        && history.is_some_and(|row| verified(order, row, id))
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
