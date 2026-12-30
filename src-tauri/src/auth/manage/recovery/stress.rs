//! Deterministic failure-matrix checks for the broker-evidence gates.
//! These tests never contact Schwab, unlock secure storage, or submit orders.
//! They validate fail-closed predicates used by recovery after interrupted I/O.
use super::*;

fn fixture() -> (Order, V) {
    let leg = |symbol: &str, instruction: &str| json!({
        "instruction": instruction,
        "quantity": 1,
        "instrument": {"assetType": "OPTION", "symbol": symbol}
    });
    let payload = json!({
        "orderType": "NET_CREDIT",
        "duration": "DAY",
        "session": "NORMAL",
        "complexOrderStrategyType": "VERTICAL",
        "orderStrategyType": "SINGLE",
        "price": "0.70",
        "orderLegCollection": [
            leg("SPXW  261216P06890000", "SELL_TO_OPEN"),
            leg("SPXW  261216P06870000", "BUY_TO_OPEN")
        ]
    });
    let mut order = Order::new("demo".into(), payload.clone(), None, None, 195_000);
    order.id = Some(42);
    let mut broker = payload;
    broker["orderId"] = json!(42);
    broker["status"] = json!("WORKING");
    broker["price"] = json!(0.70);
    broker["editable"] = json!(true);
    broker["filledQuantity"] = json!(0);
    broker["remainingQuantity"] = json!(1);
    (order, broker)
}

#[test]
fn delayed_states_do_not_become_a_fill_or_terminal_no_fill() {
    let (_, mut broker) = fixture();
    for status in [
        "ACCEPTED", "QUEUED", "WORKING", "PENDING_ACKNOWLEDGEMENT",
        "PENDING_CANCEL", "PENDING_REPLACE", "PENDING_ACTIVATION",
    ] {
        broker["status"] = json!(status);
        assert_eq!(phase(&broker), Phase::Pending, "{status}");
    }
    for status in ["CANCELED", "EXPIRED", "REJECTED"] {
        broker["status"] = json!(status);
        assert_eq!(phase(&broker), Phase::NoFill, "{status}");
    }
    for status in ["FILLED", "REPLACED", "UNKNOWN", ""] {
        broker["status"] = json!(status);
        assert_eq!(phase(&broker), Phase::Unknown, "{status}");
    }
    broker["status"] = json!("REJECTED");
    broker["filledQuantity"] = V::Null;
    assert_eq!(phase(&broker), Phase::Unknown);
}

#[test]
fn partial_execution_evidence_overrides_terminal_status_and_zero_count() {
    let (_, mut broker) = fixture();
    for status in ["FILLED", "REJECTED", "CANCELED", "EXPIRED", "WORKING"] {
        broker["status"] = json!(status);
        broker["filledQuantity"] = json!(0.5);
        assert_eq!(phase(&broker), Phase::Partial, "{status} partial quantity");
        broker["filledQuantity"] = json!(0);
        broker["orderActivityCollection"] = json!([{
            "executionType": "FILL",
            "executionLegs": [{"legId": 1, "quantity": 1}]
        }]);
        assert_eq!(phase(&broker), Phase::Partial, "{status} execution evidence");
        broker["orderActivityCollection"] = V::Null;
    }
    broker["status"] = json!("FILLED");
    broker["filledQuantity"] = json!(1);
    assert_eq!(phase(&broker), Phase::Filled);
    broker["orderLegCollection"][1]["quantity"] = json!(2);
    assert_eq!(phase(&broker), Phase::Partial);
}

#[test]
fn unknown_acknowledgment_needs_a_unique_recent_candidate() {
    let (mut order, _) = fixture();
    order.id = None;
    order.previous = Some(40);
    order.started = 1_700_000_000;
    let candidate = json!({
        "id": "41",
        "entered": "2023-11-14T22:13:20Z",
        "kind": "NET_CREDIT",
        "price": 0.70
    });
    let mut snapshot = json!({"complete": true, "orders": [candidate.clone()]});
    assert_eq!(unique_candidate(&order, &snapshot).unwrap(), 41);
    let mut duplicate = candidate.clone();
    duplicate["id"] = json!("42");
    snapshot["orders"].as_array_mut().unwrap().push(duplicate);
    assert!(unique_candidate(&order, &snapshot).is_err(), "ambiguous orders");
    snapshot["orders"] = json!([candidate.clone()]);
    snapshot["complete"] = json!(false);
    assert!(unique_candidate(&order, &snapshot).is_err(), "incomplete snapshot");
    snapshot["complete"] = json!(true);
    for (path, replacement) in [
        ("/orders/0/id", json!("40")),
        ("/orders/0/kind", json!("NET_DEBIT")),
        ("/orders/0/price", json!(0.65)),
        ("/orders/0/entered", json!("2023-11-14T22:16:20Z"))
    ] {
        let mut changed = snapshot.clone();
        *changed.pointer_mut(path).unwrap() = replacement;
        assert!(unique_candidate(&order, &changed).is_err(), "{path}");
    }
}

#[test]
fn candidate_detail_requires_exact_spread_shape() {
    let (order, broker) = fixture();
    assert!(order.matches(&broker));
    for (path, replacement) in [
        ("/orderLegCollection/0/instrument/symbol", json!("SPXW  261216P06880000")),
        ("/orderLegCollection/1/instruction", json!("SELL_TO_OPEN")),
        ("/orderLegCollection/0/quantity", json!(2)),
        ("/duration", json!("GTC")),
        ("/price", json!(0.65)),
        ("/orderStrategyType", json!("TRIGGER")),
    ] {
        let mut changed = broker.clone();
        *changed.pointer_mut(path).unwrap() = replacement;
        assert!(!order.matches(&changed), "{path}");
    }
    // This shape matcher deliberately does not check orderId. The caller in
    // reconcile checks the selected candidate ID separately before accepting it.
    let mut foreign_id = broker.clone();
    foreign_id["orderId"] = json!(43);
    assert!(order.matches(&foreign_id));
}

#[test]
fn interrupted_replacement_survives_journal_roundtrip_and_stays_fenced() {
    let (mut order, broker) = fixture();
    order.id = None;
    order.previous = Some(42);
    order.previous_trace = "prior-submission".into();
    order.exits = Some(Rules {
        package: None,
        schedule: None,
        nearest: true,
        buffer: 0,
        take: 60,
        multiple: 20
    });
    let raw = serde_json::to_string(&Journal::Order(order)).unwrap();
    let Journal::Order(mut restored) = serde_json::from_str(&raw).unwrap() else {
        panic!("expected preserved order journal");
    };
    assert!(restored.id.is_none());
    assert_eq!(restored.previous, Some(42));
    assert_eq!(restored.previous_trace, "prior-submission");
    assert!(restored.exits.is_some());
    assert!(change(&mut restored, &broker, 65).is_err(), "no second replacement");
    assert!(restored.id.is_none(), "rejected edit must not invent an acknowledgment");
}

#[test]
fn cancel_replace_races_and_partial_fills_block_price_changes() {
    let (order, broker) = fixture();
    for (status, filled, remaining) in [
        ("WORKING", 0.0, 0.0),
        ("WORKING", 0.5, 0.5),
        ("PARTIALLY_FILLED", 0.0, 1.0),
        ("PENDING_CANCEL", 0.0, 1.0),
        ("PENDING_REPLACE", 0.0, 1.0),
        ("CANCELED", 0.0, 1.0),
        ("CANCELED", 0.5, 0.5),
        ("FILLED", 1.0, 0.0),
        ("REJECTED", 0.0, 1.0),
    ] {
        let mut attempt = order.clone();
        let mut update = broker.clone();
        update["status"] = json!(status);
        update["filledQuantity"] = json!(filled);
        update["remainingQuantity"] = json!(remaining);
        assert!(
            change(&mut attempt, &update, 65).is_err(),
            "{status} filled={filled} remaining={remaining}"
        );
        assert_eq!(attempt.id, Some(42));
        assert_eq!(attempt.payload, order.payload);
    }
}

#[test]
fn incomplete_account_state_cannot_confirm_flat() {
    let mut account = json!({
        "complete": true,
        "positions": [],
        "orders": [{"status": "FILLED"}, {"status": "CANCELED"}]
    });
    assert!(flat(&account));
    account["complete"] = json!(false);
    assert!(!flat(&account));
    account["complete"] = json!(true);
    account["orders"][0]["status"] = json!("PENDING_CANCEL");
    assert!(!flat(&account));
    account["orders"][0]["status"] = json!("FILLED");
    account["positions"] = json!([{"symbol": "SPXW", "qty": -1}]);
    assert!(!flat(&account));
    account["positions"] = json!([]);
    account["orders"] = V::Null;
    assert!(!flat(&account));
}

#[test]
fn fill_price_requires_both_balanced_execution_legs() {
    let (_, mut broker) = fixture();
    broker["status"] = json!("FILLED");
    broker["filledQuantity"] = json!(2);
    broker["remainingQuantity"] = json!(0);
    for i in 0..2 {
        broker["orderLegCollection"][i]["quantity"] = json!(2);
        broker["orderLegCollection"][i]["legId"] = json!(i + 1);
    }
    broker["orderActivityCollection"] = json!([{
        "executionType": "FILL",
        "executionLegs": [
            {"legId": 1, "price": 1.00, "quantity": 1},
            {"legId": 1, "price": 0.90, "quantity": 1},
            {"legId": 2, "price": 0.30, "quantity": 2}
        ]
    }]);
    assert_eq!(phase(&broker), Phase::Filled);
    assert!((execution_price(&broker).unwrap() - 0.65).abs() < 1e-10);
    let mut missing_leg = broker.clone();
    missing_leg["orderActivityCollection"][0]["executionLegs"].as_array_mut().unwrap().pop();
    assert!(execution_price(&missing_leg).is_none());
    let mut duplicate_leg = broker.clone();
    duplicate_leg["orderActivityCollection"][0]["executionLegs"]
        .as_array_mut().unwrap()
        .push(json!({"legId": 2, "price": 0.30, "quantity": 1}));
    assert!(execution_price(&duplicate_leg).is_none());
    broker["orderLegCollection"][1]["legId"] = broker["orderLegCollection"][0]["legId"].clone();
    assert!(execution_price(&broker).is_none());
}

#[test]
fn legacy_entry_without_analytics_does_not_gain_authority_on_reload() {
    for id in [None, Some(42)] {
        let (mut original, _) = fixture();
        original.id = id;
        let mut old = serde_json::to_value(Journal::Order(original.clone())).unwrap();
        let record = old["Order"].as_object_mut().unwrap();
        for field in ["trace", "previous_trace", "fee_reserve"] {
            record.remove(field);
        }
        record.insert("exits".into(), json!({"take":60,"multiple":20}));
        let Journal::Order(restored) = serde_json::from_value(old).unwrap() else {
            panic!("order became an armed plan");
        };
        assert_eq!(restored.id, id);
        assert_eq!(restored.payload, original.payload);
        assert_eq!(restored.previous, original.previous);
        assert_eq!(restored.cap, original.cap);
        assert_eq!(restored.fee_reserve, 0);
        assert!(restored.trace.is_empty() && restored.previous_trace.is_empty());
        let rules = restored.exits.unwrap();
        assert_eq!((rules.take, rules.multiple), (60, 20));
        assert!(rules.schedule.is_none());
    }
}

#[test]
fn scheduled_entry_without_trace_preserves_separate_exit_authorization() {
    let (order, _) = fixture();
    let mut old = serde_json::to_value(Journal::Order(order)).unwrap();
    let record = old["Order"].as_object_mut().unwrap();
    record.remove("trace");
    record.remove("previous_trace");
    let plan = json!({"day":"261224","minutes":20,"cap":125});
    record.insert("exits".into(), json!({
        "take":100,"multiple":20,"nearest":true,"buffer":15,"schedule":plan
    }));
    let restored: Journal = serde_json::from_value(old).unwrap();
    let result = serde_json::to_value(restored).unwrap();
    let rules = &result["Order"]["exits"];
    assert_eq!(rules["schedule"], plan);
    assert_eq!(rules["buffer"], 15);
    assert_eq!(rules["take"], 100);
}

mod zero_cancel;
