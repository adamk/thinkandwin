//! One-way diagnostic output. No UI command, network, credentials or trading input.
use super::{limits, manage::positions::terminal};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, DirBuilder, OpenOptions},
    io::{self, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};

// Use only order IDs already accepted by the native long ledger. Ordinals are
// local to one refresh. Omit IDs, symbols, strikes and individual timestamps.
pub(super) fn events(rows: &[V], daily: &V) -> Option<V> {
    let external = daily.get("external")?;
    if external.is_null() {
        return Some(json!([]));
    }
    let ids = external["orders"].as_array()?;
    let symbols = external["symbols"].as_array()?;
    if ids.is_empty() || ids.len() > 512 || symbols.is_empty() {
        return None;
    }
    let ids = ids
        .iter()
        .map(|x| x.as_str()?.parse::<u64>().ok())
        .collect::<Option<std::collections::BTreeSet<_>>>()?;
    let mut fills = vec![];
    let mut count = 0;
    for row in rows {
        if !row["orderId"].as_u64().is_some_and(|id| ids.contains(&id)) {
            continue;
        }
        let leg = &row["orderLegCollection"][0];
        let contract = symbols
            .iter()
            .position(|s| s == &leg["instrument"]["symbol"])?;
        let sign = match leg["instruction"].as_str()? {
            "BUY_TO_OPEN" => 1,
            "SELL_TO_CLOSE" => -1,
            _ => return None,
        };
        let before = fills.len();
        for activity in row["orderActivityCollection"].as_array()? {
            if activity["executionType"] != "FILL" {
                continue;
            }
            for e in activity["executionLegs"].as_array()? {
                if fills.len() >= 1024 {
                    return None;
                }
                let at = limits::order_time(e["time"].as_str()?)?;
                let qty = limits::qty(&e["quantity"])?;
                let price = (e["price"].as_f64()? * 100.).round() as i64;
                fills.push((
                    at,
                    json!([contract, count, sign * qty, price.checked_mul(100)?]),
                ));
            }
        }
        if fills.len() == before {
            return None;
        }
        count += 1;
    }
    if count != ids.len() {
        return None;
    }
    fills.sort_by_key(|(at, _)| *at);
    Some(V::Array(fills.into_iter().map(|(_, v)| v).collect()))
}

fn summary(a: &V, fills: Option<V>) -> Option<V> {
    let d = &a["daily"];
    if a["complete"] != true || d["reconciled"] != true {
        return None;
    }
    let x = d.get("external")?;
    let (entries, pnl, debit, open) = if x.is_null() {
        (0, 0, 0, 0)
    } else {
        (
            x["entries"].as_u64()?,
            x["pnl"].as_i64()?,
            x["reserve"].as_u64()?,
            x["open"]
                .as_object()?
                .values()
                .try_fold(0u64, |n, q| n.checked_add(q.as_u64()?))?,
        )
    };
    let gross = d["pnl"].as_i64()?;
    let used = if x.is_null() {
        gross.min(0).unsigned_abs()
    } else {
        d["lossUsed"].as_u64()?
    };
    Some(
        json!({"entries":d["trades"].as_u64()?,"gross":gross,"reserved":d["reserved"].as_u64()?,
        "loss_used":used,"external_entries":entries,"external_gross":pnl,"external_debit":debit,
        "external_open":open,"fills":fills?,"position_rows":a["positions"].as_array()?.len(),
        "nonterminal":a["orders"].as_array()?.iter().filter(|o|!terminal(o)).count()}),
    )
}

fn snapshot(a: &V, fills: Option<V>) -> Option<V> {
    let time = chrono::DateTime::parse_from_rfc3339(a["asOf"].as_str()?).ok()?;
    let day = time
        .with_timezone(&chrono_tz::America::New_York)
        .format("%y%m%d")
        .to_string();
    let key = a["fundingAccount"].as_str()?;
    let suffix = a["suffix"].as_str()?;
    let tag = Sha256::digest(format!("verification-v1/{day}/{suffix}/{key}"))
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let ledger = if a["daily"]["day"] == day {
        summary(a, fills)
    } else {
        None
    };
    Some(
        json!({"schema":1,"source":"schwab-live","version":crate::managed_profile()?,
        "as_of_ms":time.timestamp_millis(),"binding":tag,"ledger":ledger}),
    )
}

pub(super) fn invalidate() {
    queue(None)
}
pub(super) fn publish(a: &V, fills: Option<V>) {
    queue(snapshot(a, fills))
}

// Never hold up the account lock on file I/O. A queued old result cannot
// overwrite a later refresh, sign-in or forget operation.
fn queue(value: Option<V>) {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    static WRITER: Mutex<()> = Mutex::new(());
    let ticket = NEXT.fetch_add(1, Ordering::SeqCst).wrapping_add(1);
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(_guard) = WRITER.lock() else { return };
        if NEXT.load(Ordering::SeqCst) != ticket {
            return;
        }
        if let Some(home) = std::env::var_os("HOME") {
            let root =
                PathBuf::from(home).join("Library/Application Support/app.thinkandwin.desktop");
            let _ = replace(&root, value.as_ref());
        }
    });
}

fn replace(root: &Path, value: Option<&V>) -> io::Result<()> {
    let parent = root.symlink_metadata()?;
    let dir = root.join("account-verification-v1");
    if !parent.is_dir() || parent.mode() & 0o022 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let dest = dir.join("latest.json");
    if value.is_some() {
        match DirBuilder::new().mode(0o700).create(&dir) {
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
            _ => (),
        }
    }
    let m = dir.symlink_metadata()?;
    if !m.is_dir() || m.uid() != parent.uid() || m.mode() & 0o077 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let Some(data) = value else {
        return fs::remove_file(dest);
    };
    let tmp = dir.join(uuid::Uuid::new_v4().to_string());
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = (|| {
        if file.metadata()?.uid() != m.uid() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        file.write_all(&serde_json::to_vec(data)?)?;
        file.sync_all()?;
        fs::rename(&tmp, dest)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    fn single(id: u64, minute: u8, buy: bool, n: i64, price: f64) -> V {
        let t = format!("2026-12-16T15:{minute:02}:00+0000");
        json!({"orderId":id,"status":"FILLED","enteredTime":t,"orderStrategyType":"SINGLE",
          "filledQuantity":n,"quantity":n,"orderLegCollection":[{"legId":1,"quantity":n,
          "instruction":if buy{"BUY_TO_OPEN"}else{"SELL_TO_CLOSE"},
          "instrument":{"assetType":"OPTION","symbol":"SPXW  261216C07000000"}}],
          "orderActivityCollection":[{"executionType":"FILL","quantity":n,"executionLegs":[
           {"quantity":n,"legId":1,"time":t,"price":price}]}]})
    }

    fn example() -> (V, Vec<V>) {
        let orders = vec![
            single(880011, 4, false, 2, 1.1),
            single(880012, 1, true, 1, 1.2),
            single(880013, 2, true, 2, 1.5),
        ];
        let pos = vec![json!({"symbol":"SPXW  261216C07000000","qty":1,"longOnly":true})];
        let mut d = limits::summarize(&orders, "261216").unwrap();
        let m = super::super::portfolio::spread_actions(&orders, &pos, "261216", Some(&d));
        limits::reconcile(&mut d, &pos, &m).unwrap();
        (
            json!({"daily":d,"positions":pos,"complete":true,"orders":[{"status":"FILLED"},{"status":"WORKING"}],
            "suffix":"1234","fundingAccount":"secret","cash":"private","asOf":"2026-12-16T15:10:00Z"}),
            orders,
        )
    }

    #[test]
    fn partial_sale_fifo_is_anonymous_and_account_scoped() {
        let (mut a, rows) = example();
        let v = snapshot(&a, events(&rows, &a["daily"])).unwrap();
        assert_eq!(
            v["ledger"]["fills"],
            json!([[0, 1, 1, 12000], [0, 2, 2, 15000], [0, 0, -2, 11000]])
        );
        assert_eq!(v["ledger"]["external_open"], 1);
        assert_eq!(v["ledger"]["external_debit"], 15000);
        assert_eq!(v["ledger"]["external_gross"], -5000);
        assert_eq!(v["ledger"]["loss_used"], 5000);
        assert_eq!(v["ledger"]["nonterminal"], 1);
        for needle in [
            "SPXW",
            "secret",
            "private",
            "880011",
            "suffix",
            "fundingAccount",
            "orderId",
        ] {
            assert!(!v.to_string().contains(needle))
        }
        a["fundingAccount"] = json!("another");
        assert_ne!(snapshot(&a, None).unwrap()["binding"], v["binding"]);
    }
    #[test]
    fn missing_evidence_or_unreconciled_history_never_exports_a_valid_ledger() {
        let (a, rows) = example();
        assert!(events(&rows[1..], &a["daily"]).is_none());
        for key in [
            "reconciled",
            "day",
            "reserved",
            "pnl",
            "trades",
            "lossUsed",
            "external",
        ] {
            let mut bad = a.clone();
            bad["daily"].as_object_mut().unwrap().remove(key);
            assert!(snapshot(&bad, events(&rows, &a["daily"])).unwrap()["ledger"].is_null());
        }
        let mut bad = a.clone();
        bad["complete"] = json!(false);
        assert!(snapshot(&bad, events(&rows, &a["daily"])).unwrap()["ledger"].is_null());
        assert!(snapshot(&a, None).unwrap()["ledger"].is_null());
    }
    #[test]
    fn empty_history_is_distinct_from_missing_history() {
        let (mut a, _) = example();
        let mut d = limits::summarize(&[], "261216").unwrap();
        limits::reconcile(&mut d, &[], &json!({"fills":[]})).unwrap();
        a["daily"] = d;
        a["orders"] = json!([]);
        a["positions"] = json!([]);
        let v = snapshot(&a, events(&[], &a["daily"])).unwrap();
        assert_eq!(v["ledger"]["fills"], json!([]));
        assert_eq!(v["ledger"]["loss_used"], 0);
        a["daily"] = V::Null;
        assert!(snapshot(&a, None).unwrap()["ledger"].is_null());
    }
    #[test]
    fn replacement_is_private_and_does_not_follow_links() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        let dir = root.join("account-verification-v1");
        let path = dir.join("latest.json");
        let other = root.join("other");
        fs::write(&other, "keep").unwrap();
        replace(&root, Some(&json!(1))).unwrap();
        assert_eq!(path.metadata().unwrap().mode() & 0o777, 0o600);
        replace(&root, None).unwrap();
        assert!(!path.exists());
        symlink(&other, &path).unwrap();
        replace(&root, Some(&json!(2))).unwrap();
        assert_eq!(fs::read_to_string(&other).unwrap(), "keep");
        assert_eq!(fs::read_to_string(&path).unwrap(), "2");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(replace(&root, Some(&json!(3))).is_err());
        fs::remove_dir_all(&dir).unwrap();
        symlink(&root, &dir).unwrap();
        assert!(replace(&root, Some(&json!(3))).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
