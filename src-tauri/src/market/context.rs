// Observation only. Nothing in the order or exit decision path reads this cache.
use super::*;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;

#[derive(Deserialize, Serialize, Clone)]
pub struct Rank {
    symbols: Vec<String>,
    delta: u8,
    rank: u8,
    sampled: bool,
    count: u16,
}
static RANKS: Mutex<(i64, Vec<Rank>)> = Mutex::new((0, Vec::new()));
fn recent(t: i64, now: i64, limit: i64) -> bool {
    t > 0 && (0..limit).contains(&now.saturating_sub(t))
}
fn valid(s: &str) -> bool {
    s.len() == 21
        && s.starts_with("SPXW  ")
        && s.as_bytes()[6..12].iter().all(u8::is_ascii_digit)
        && matches!(s.as_bytes()[12], b'C' | b'P')
        && s.as_bytes()[13..].iter().all(u8::is_ascii_digit)
}
#[tauri::command]
pub fn journal_ranks(received: i64, mut rows: Vec<Rank>) {
    if rows.len() > 18 || !recent(received, Utc::now().timestamp_millis(), 120000) {
        return;
    }
    rows.retain(|r| {
        matches!(r.symbols.len(), 2 | 4)
            && r.symbols.iter().all(|s| valid(s))
            && matches!(r.delta, 5 | 10 | 15)
            && r.rank <= 100
            && (20..=60).contains(&r.count)
    });
    if let Ok(mut store) = RANKS.try_lock() {
        if received >= store.0 {
            *store = (received, rows)
        }
    }
}

struct Frame {
    at: i64,
    spot: Option<f64>,
    em: Option<f64>,
    gex: Value,
    quotes: HashMap<String, Quote>,
}
static FRAME: Mutex<Option<Frame>> = Mutex::new(None);
static TARGETS: Mutex<Vec<Quote>> = Mutex::new(Vec::new());
pub(super) fn targeted(quotes: &[Quote]) {
    if let Ok(mut v) = TARGETS.try_lock() {
        let now = Utc::now().timestamp_millis();
        v.retain(|q| recent(q.time, now, 60000) && !quotes.iter().any(|r| r.symbol == q.symbol));
        if v.len() + quotes.len() <= 128 {
            v.extend_from_slice(quotes)
        }
    }
}
fn straddle(s: &Snapshot) -> Option<f64> {
    let spot = s.spot?;
    let mut pairs = HashMap::new();
    for q in &s.quotes {
        if recent(q.time, s.received, 5000) {
            pairs.insert((q.strike, q.side), q);
        }
    }
    pairs
        .values()
        .filter(|q| q.side == 'C')
        .filter_map(|a| {
            let b = pairs.get(&(a.strike, 'P'))?;
            let dist = (a.strike as f64 - spot).abs();
            (dist <= 5. && a.time.abs_diff(b.time) <= 1500).then_some((
                dist,
                a.strike,
                (a.bid + a.ask + b.bid + b.ask) / 2.,
            ))
        })
        .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)))
        .map(|x| x.2)
}
pub(super) fn remember(s: &Snapshot, raw: &Value) {
    let mut gex = json!({});
    if let Some(levels) = &s.gex {
        for (name, l) in levels {
            let extra = &raw["gex"][name];
            let level = |key: &str| extra[key].as_f64().filter(|v| *v > 0.);
            gex[name] = json!({"time":l.time,"spot":l.spot,"net":l.net,"positive":l.positive,"negative":l.negative,
              "regime":extra["regime"].as_str().filter(|v|matches!(*v,"R1"|"R2"|"R3"|"R4"|"R5"|"R6")),
              "flip":level("gamma_flip"),"putWall":level("put_wall"),"callWall":level("call_wall")});
        }
    }
    let frame = Frame {
        at: s.received,
        spot: s.spot,
        em: straddle(s),
        gex,
        quotes: s
            .quotes
            .iter()
            .map(|q| (q.symbol.clone(), q.clone()))
            .collect(),
    };
    if let Ok(mut cache) = FRAME.try_lock() {
        if cache.as_ref().is_none_or(|f| f.at <= s.received) {
            *cache = Some(frame)
        }
    }
}
#[derive(Serialize, Clone)]
struct Range {
    first: i64,
    last: i64,
    samples: u64,
    best: f64,
    worst: f64,
}
static MARKS: Mutex<Vec<(String, Range)>> = Mutex::new(Vec::new());
fn key(f: &Value) -> Option<String> {
    // The broker identifier stays in volatile memory and is never emitted.
    Some(format!(
        "{}:{}:{}:{}:{}:{}:{}",
        f["id"].as_str()?,
        f["day"],
        json!([f["short"], f["long"]]),
        f["legs"],
        f["gross"],
        f["quantity"],
        f["opened"]
    ))
}
pub(crate) fn mark(f: &Value, pnl: f64, at: i64) {
    let (Some(k), Ok(mut marks)) = (key(f), MARKS.try_lock()) else {
        return;
    };
    if let Some((_, r)) = marks.iter_mut().find(|(id, _)| id == &k) {
        if at <= r.last {
            return;
        }
        r.last = at;
        r.samples += 1;
        r.best = r.best.max(pnl);
        r.worst = r.worst.min(pnl);
    } else {
        if marks.len() >= 64 {
            marks.remove(0);
        }
        marks.push((
            k,
            Range {
                first: at,
                last: at,
                samples: 1,
                best: pnl,
                worst: pnl,
            },
        ));
    }
}
fn matching_rank(symbols: &[&str], now: i64) -> Option<Value> {
    let store = RANKS.try_lock().ok()?;
    if !recent(store.0, now, 120000) || now / 300000 != store.0 / 300000 {
        return None;
    }
    let r = store.1.iter().find(|r| {
        r.symbols.len() == symbols.len() && symbols.iter().all(|s| r.symbols.iter().any(|v| v == s))
    })?;
    Some(json!({"time":store.0,"rank":r.rank,"sampled":r.sampled,"count":r.count,"delta":r.delta}))
}

// Correlate executions within a process, without persisting broker keys or
// guessing from the strikes when the same spread is traded again.
static LINKS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
pub(crate) fn link(day: &str, id: u64, account: &str) -> Option<String> {
    let key = format!("{account}:{day}:{id}");
    let mut links = LINKS.try_lock().ok()?;
    if let Some((_, value)) = links.iter().find(|(k, _)| k == &key) {
        return Some(value.clone());
    }
    if links.len() >= 256 {
        links.remove(0);
    }
    let tag = uuid::Uuid::new_v4().to_string();
    links.push((key, tag.clone()));
    Some(tag)
}

pub(crate) fn capture(payload: &Value, prior: Option<&Value>, now: i64) -> Option<Value> {
    let legs = payload["orderLegCollection"].as_array()?;
    if !matches!(legs.len(), 2 | 4) {
        return None;
    }
    let mut ids = Vec::new();
    let mut rows = Vec::new();
    let mut out = json!({"version":1,"at":now});
    let cache = FRAME.try_lock().ok();
    let frame = cache
        .as_ref()
        .and_then(|f| f.as_ref())
        .filter(|f| recent(f.at, now, 120000));
    let targets = TARGETS.try_lock().ok();
    for leg in legs {
        let id = leg["instrument"]["symbol"].as_str()?;
        if !valid(id) || ids.contains(&id) {
            return None;
        }
        ids.push(id);
        let short = match leg["instruction"].as_str()? {
            "SELL_TO_OPEN" | "BUY_TO_CLOSE" => true,
            "BUY_TO_OPEN" | "SELL_TO_CLOSE" => false,
            _ => return None,
        };
        let chain = frame.and_then(|f| f.quotes.get(id));
        let target = targets
            .as_ref()
            .and_then(|v| v.iter().find(|q| q.symbol == id));
        let quote = chain
            .into_iter()
            .chain(target)
            .filter(|q| recent(q.time, now, 60000))
            .max_by_key(|q| q.time);
        let greek = chain
            .into_iter()
            .chain(target)
            .filter(|q| {
                recent(q.time, now, 60000)
                    && (q.observed_delta.is_some() || q.iv.is_some() || q.gamma.is_some())
            })
            .max_by_key(|q| q.time);
        rows.push(json!({"symbol":id,"short":short,"quote":quote.map(|q|json!({"time":q.time,"bid":q.bid,"ask":q.ask})),
          "greeks":greek.map(|q|json!({"time":q.time,"delta":q.observed_delta,"iv":q.iv,"gamma":q.gamma}))}));
    }
    out["legs"] = json!(rows);
    if let Some(f) = frame {
        let mut gex = f.gex.clone();
        if let Some(m) = gex.as_object_mut() {
            m.retain(|_, v| v["time"].as_i64().is_some_and(|t| recent(t, now, 120000)));
        }
        out["chain"] = json!({"time":f.at,"spot":f.spot,"straddle":f.em,"gex":gex});
    }
    if prior.map_or(payload["orderType"] != "NET_DEBIT", |p| p["kind"] != "RIC") {
        out["premium"] = json!(matching_rank(&ids, now));
    }
    if let Some(f) = prior {
        if let (Some(k), Ok(marks)) = (key(f), MARKS.try_lock()) {
            out["marks"] = json!(marks.iter().find(|(id, _)| id == &k).map(|(_, r)| r));
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn payload() -> Value {
        json!({"orderType":"NET_CREDIT","orderId":987654321,"account":"never-copy",
        "orderLegCollection":[
            {"instrument":{"symbol":"SPXW  270105C05000000"},"instruction":"SELL_TO_OPEN"},
            {"instrument":{"symbol":"SPXW  270105C05010000"},"instruction":"BUY_TO_OPEN"}
        ]})
    }
    static FIXTURE: Mutex<()> = Mutex::new(());
    #[test]
    fn private_link_is_account_and_position_specific() {
        assert_eq!(link("day", 23, "a"), link("day", 23, "a"));
        assert_ne!(link("day", 23, "a"), link("day", 24, "a"));
        assert_ne!(link("day", 23, "a"), link("day", 23, "b"));
    }
    #[test]
    fn strict_symbols_and_instructions() {
        let mut x = payload();
        x["orderLegCollection"][0]["instrument"]["symbol"] = json!("invalid");
        assert!(capture(&x, None, 100).is_none());
        let mut x = payload();
        x["orderLegCollection"][1]["instruction"] = json!("unknown");
        assert!(capture(&x, None, 100).is_none());
    }
    #[test]
    fn exact_chain_observation_expiry_marks_and_privacy() {
        let _fixture = FIXTURE.lock().unwrap();
        let t = 1800000000000i64;
        let mut s = Snapshot {
            targeted: false,
            date: "2027-01-05".into(),
            received: t,
            spot: Some(5000.),
            gex: None,
            quotes: vec![],
        };
        for (side, k) in [('C', 5000), ('P', 5000), ('C', 5010)] {
            s.quotes.push(Quote {
                symbol: format!("SPXW  270105{side}{:08}", k * 1000),
                strike: k,
                side,
                bid: 2.,
                ask: 2.5,
                delta: Some(0.3),
                observed_delta: Some(0.3),
                iv: Some(17.),
                gamma: Some(0.01),
                bid_size: None,
                ask_size: None,
                time: t - 5,
            });
        }
        remember(&s, &json!({}));
        let f = json!({"id":"987654321","day":"270105","quantity":2});
        mark(&f, 30., t);
        mark(&f, -10., t + 1);
        mark(&f, 22., t + 2);
        let x = capture(&payload(), Some(&f), t + 3).unwrap();
        assert_eq!(x["chain"]["straddle"], 4.5);
        assert_eq!(x["legs"][0]["greeks"]["iv"], 17.);
        assert_eq!(x["marks"]["best"], 30.);
        assert_eq!(x["marks"]["worst"], -10.);
        assert!(!x.to_string().contains("987654321"));
        assert!(!x.to_string().contains("never-copy"));
        assert!(capture(&payload(), None, t - 1).unwrap()["chain"].is_null());
        let stale = capture(&payload(), None, t + 120000).unwrap();
        assert!(stale["chain"].is_null() && stale["legs"][0]["greeks"].is_null());
        s.quotes[1].time = t - 2000;
        assert_eq!(straddle(&s), None);
    }
    #[test]
    fn ranks_require_exact_symbols_and_time_slot() {
        let _fixture = FIXTURE.lock().unwrap();
        let t = Utc::now().timestamp_millis();
        let ids = ["SPXW  270105C05100000", "SPXW  270105C05110000"];
        journal_ranks(
            t,
            vec![Rank {
                symbols: ids.iter().map(|s| s.to_string()).collect(),
                delta: 10,
                rank: 85,
                sampled: true,
                count: 42,
            }],
        );
        assert_eq!(matching_rank(&ids, t).unwrap()["rank"], 85);
        assert!(matching_rank(&ids, t + 120000).is_none());
        assert!(matching_rank(&[ids[0], "SPXW  270105C05120000"], t).is_none());
    }
}
