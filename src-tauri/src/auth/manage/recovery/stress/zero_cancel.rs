use super::*;
use cancellation::reconcile_phase;

fn canceled() -> (Order, V, V) {
    let (order, mut row) = fixture();
    row["status"] = json!("CANCELED");
    row["orderLegCollection"][0]["legId"] = json!(1);
    row["orderLegCollection"][1]["legId"] = json!(2);
    row["orderActivityCollection"] = json!([{"activityType":"EXECUTION","executionType":"CANCELED",
        "quantity":0,"executionLegs":[{"legId":1,"quantity":0,"price":0},{"legId":2,"quantity":0}]}]);
    (
        order,
        row,
        json!({"complete":true,"positions":[],"orders":[{"id":"42","status":"CANCELED","filled":0}]}),
    )
}

#[test]
fn exact_zero_cancellation_reaches_normal_no_fill_cleanup_after_reload() {
    let (order, row, a) = canceled();
    let raw = serde_json::to_vec(&Journal::Order(order)).unwrap();
    let Journal::Order(o) = serde_json::from_slice(&raw).unwrap() else {
        panic!()
    };
    assert_eq!(phase(&row), Phase::Partial);
    assert_eq!(reconcile_phase(&o, &row, Some(&row), &a), Phase::NoFill);
    let mut plain = row.clone();
    plain
        .as_object_mut()
        .unwrap()
        .remove("orderActivityCollection");
    for detail in [&row, &plain] {
        assert_eq!(reconcile_phase(&o, detail, Some(&plain), &a), Phase::NoFill);
        assert_ne!(reconcile_phase(&o, detail, None, &a), Phase::NoFill);
    }
}

#[test]
fn either_source_can_veto_release() {
    let (o, row, a) = canceled();
    for (path, value) in [
        ("/orderId", json!(43)),
        ("/status", json!("PENDING_CANCEL")),
        ("/status", json!("REPLACED")),
        ("/filledQuantity", json!(1)),
        ("/filledQuantity", V::Null),
        ("/filledQuantity", json!("0")),
        ("/remainingQuantity", json!(0.5)),
        ("/price", json!(0.65)),
        ("/orderLegCollection/1/quantity", json!(2)),
        ("/orderLegCollection/0/instrument/symbol", json!("other")),
        ("/orderActivityCollection", json!({})),
        (
            "/orderActivityCollection",
            json!([{"executionType":"FILL"}]),
        ),
        (
            "/orderActivityCollection/0/executionType",
            json!("PARTIAL_FILL"),
        ),
        ("/orderActivityCollection/0/quantity", json!(1)),
        ("/orderActivityCollection/0/executionLegs", V::Null),
        (
            "/orderActivityCollection/0/executionLegs/0/quantity",
            json!(1),
        ),
        (
            "/orderActivityCollection/0/executionLegs/1/quantity",
            V::Null,
        ),
        (
            "/orderActivityCollection/0/executionLegs/0/price",
            json!(0.01),
        ),
        ("/orderActivityCollection/0/executionLegs/1/legId", json!(1)),
    ] {
        let mut bad = row.clone();
        *bad.pointer_mut(path).unwrap() = value;
        for (detail, history) in [(&row, &bad), (&bad, &row)] {
            assert_ne!(
                reconcile_phase(&o, detail, Some(history), &a),
                Phase::NoFill,
                "{path}"
            );
        }
    }
}

#[test]
fn incomplete_or_overlapping_account_stays_locked() {
    let (o, row, a) = canceled();
    for (key, value) in [
        ("complete", json!(false)),
        ("positions", V::Null),
        (
            "positions",
            json!([{"symbol":"SPXW  261216P06890000","qty":-1}]),
        ),
        ("orders", json!([])),
        (
            "orders",
            json!([{"id":"42","status":"CANCELED","filled":1}]),
        ),
        (
            "orders",
            json!([{"id":"42","status":"REPLACED","filled":0}]),
        ),
        ("orders", json!([a["orders"][0], a["orders"][0]])),
        ("orders", json!([a["orders"][0],{"status":"WORKING"}])),
    ] {
        let mut bad = a.clone();
        bad[key] = value;
        assert_ne!(reconcile_phase(&o, &row, Some(&row), &bad), Phase::NoFill);
    }
}

#[test]
fn no_exception_for_replacements_closes_adds_or_condors() {
    let (order, row, a) = canceled();
    for i in 0..4 {
        let mut o = order.clone();
        match i {
            0 => o.previous = Some(41),
            1 => o.fill = Some(json!({})),
            2 => o.prior = Some(json!({})),
            _ => o.payload["complexOrderStrategyType"] = json!(condor::STRATEGY),
        }
        assert_eq!(reconcile_phase(&o, &row, Some(&row), &a), Phase::Partial);
    }
}

#[test]
fn manual_verification_requires_exact_account_order_and_flat_snapshot() {
    let (o, row, mut a) = canceled();
    a["suffix"] = json!("1234");
    let proof = |order: &Order, account: &V, detail: &V, history: Option<&V>| {
        cancellation::manual_proof(order, detail, history, account, "demo", "1234", 42)
    };
    assert!(proof(&o, &a, &row, Some(&row)));
    assert!(!proof(&o, &a, &row, None));
    for (base, suffix, id) in [
        ("foreign", "1234", 42),
        ("demo", "5555", 42),
        ("demo", "1234", 43),
    ] {
        assert!(!cancellation::manual_proof(
            &o,
            &row,
            Some(&row),
            &a,
            base,
            suffix,
            id
        ));
    }
    for (key, value) in [
        ("complete", json!(false)),
        ("positions", json!([{"symbol":"unrelated","qty":1}])),
        (
            "orders",
            json!([a["orders"][0],{"id":"7","status":"WORKING","local":true,"symbols":["other"]}]),
        ),
    ] {
        let mut changed = a.clone();
        changed[key] = value;
        assert!(!proof(&o, &changed, &row, Some(&row)));
    }
    for i in 0..7 {
        let mut other = o.clone();
        match i {
            0 => other.previous = Some(41),
            1 => other.prior = Some(json!({})),
            2 => other.fill = Some(json!({})),
            3 => other.id = None,
            4 => other.cancel_requested = true,
            5 => other.payload["orderLegCollection"][0]["instruction"] = json!("SELL_TO_CLOSE"),
            _ => other.payload["complexOrderStrategyType"] = json!(condor::STRATEGY),
        }
        assert!(!proof(&other, &a, &row, Some(&row)));
    }
    for (path, v) in [
        ("/status", json!("EXPIRED")),
        ("/status", json!("WORKING")),
        ("/filledQuantity", json!(1)),
        ("/orderId", json!(43)),
        ("/orderActivityCollection/0/executionType", json!("FILL")),
        ("/orderLegCollection/0/instrument/symbol", json!("other")),
    ] {
        let mut bad = row.clone();
        *bad.pointer_mut(path).unwrap() = v;
        assert!(!proof(&o, &a, &bad, Some(&row)));
        assert!(!proof(&o, &a, &row, Some(&bad)));
    }
}

// Synthetic contracts and identifiers. A cancellation can report the number
// canceled on the activity and both legs despite zero total fills.
fn full_cancel() -> (Order, V, V) {
    let (mut order, mut row, mut account) = canceled();
    account["suffix"] = json!("1234");
    row["editable"] = json!(false);
    row["cancelable"] = json!(false);
    row["quantity"] = json!(4);
    row["remainingQuantity"] = json!(0);
    row["orderActivityCollection"][0]["quantity"] = json!(4);
    for i in 0..2 {
        order.payload["orderLegCollection"][i]["quantity"] = json!(4);
        row["orderLegCollection"][i]["quantity"] = json!(4);
        let leg = &mut row["orderActivityCollection"][0]["executionLegs"][i];
        leg["quantity"] = json!(4);
        leg["price"] = json!(0);
    }
    (order, row, account)
}

#[test]
fn matching_full_cancellation_counts_pass_both_recovery_paths_only() {
    let (o, row, a) = full_cancel();
    assert_eq!(phase(&row), Phase::Partial);
    assert_eq!(reconcile_phase(&o, &row, Some(&row), &a), Phase::NoFill);
    assert!(cancellation::manual_proof(
        &o,
        &row,
        Some(&row),
        &a,
        &o.base,
        "1234",
        42
    ));
}

#[test]
fn cancellation_counts_never_override_conflicting_or_missing_evidence() {
    let (o, row, a) = full_cancel();
    let blocked = |d: &V, h: Option<&V>, snapshot: &V| {
        assert_ne!(reconcile_phase(&o, d, h, snapshot), Phase::NoFill);
        assert!(!cancellation::manual_proof(
            &o, d, h, snapshot, &o.base, "1234", 42
        ));
    };
    blocked(&row, None, &a);
    let mut flat_mismatch = a.clone();
    flat_mismatch["positions"] = json!([{"symbol":"other","qty":1}]);
    blocked(&row, Some(&row), &flat_mismatch);
    flat_mismatch["positions"] = json!([]);
    flat_mismatch["complete"] = json!(false);
    blocked(&row, Some(&row), &flat_mismatch);
    let mut bad_rows = vec![];
    for (path, value) in [
        ("/quantity", json!(3)),
        ("/remainingQuantity", json!(4)),
        ("/filledQuantity", json!(1)),
        ("/editable", json!(true)),
        ("/cancelable", json!(true)),
        ("/orderLegCollection/1/quantity", json!(3)),
        (
            "/orderActivityCollection/0/activityType",
            json!("ORDER_ACTION"),
        ),
        ("/orderActivityCollection/0/executionType", json!("FILL")),
        ("/orderActivityCollection/0/quantity", json!(3)),
        ("/orderActivityCollection/0/executionLegs/0/legId", json!(2)),
        (
            "/orderActivityCollection/0/executionLegs/0/quantity",
            json!(3),
        ),
        (
            "/orderActivityCollection/0/executionLegs/1/price",
            json!(0.05),
        ),
        ("/orderActivityCollection/0/executionLegs/0/price", V::Null),
    ] {
        let mut bad = row.clone();
        *bad.pointer_mut(path).unwrap() = value;
        bad_rows.push(bad);
    }
    for (path, key, value) in [
        ("", "executionId", json!(1)),
        ("", "childOrderStrategies", json!([{}])),
        ("", "replacingOrderCollection", json!([{}])),
        (
            "/orderActivityCollection/0",
            "orderRemainingQuantity",
            json!(1),
        ),
        ("/orderActivityCollection/0", "executionId", json!(1)),
        (
            "/orderActivityCollection/0/executionLegs/1",
            "executionId",
            json!(1),
        ),
        (
            "/orderActivityCollection/0/executionLegs/1",
            "mismarkedQuantity",
            json!(1),
        ),
        (
            "/orderActivityCollection/0/executionLegs/1",
            "instrumentId",
            json!(7),
        ),
    ] {
        let mut bad = row.clone();
        bad.pointer_mut(path).unwrap()[key] = value;
        bad_rows.push(bad);
    }
    let mut mixed = row.clone();
    mixed["orderActivityCollection"]
        .as_array_mut()
        .unwrap()
        .push(json!({"executionType":"FILL"}));
    bad_rows.push(mixed);
    for bad in bad_rows {
        blocked(&bad, Some(&bad), &a);
        blocked(&row, Some(&bad), &a);
        blocked(&bad, Some(&row), &a);
    }
    let mut different = row.clone();
    different["orderActivityCollection"][0]["activityId"] = json!(9);
    blocked(&row, Some(&different), &a);
    let mut missing = row.clone();
    missing
        .as_object_mut()
        .unwrap()
        .remove("orderActivityCollection");
    blocked(&row, Some(&missing), &a);
}
