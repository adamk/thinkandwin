// A local opt-in controls only the source of the Live funds ceiling.
// No account number, Schwab hash, or balance is stored in the preference.
use super::{account_entry, account_get, account_token, portfolio, ticket, ACCOUNT_SESSION, LINKED, STORE_ERROR};
#[cfg(windows)]
use crate::windows_store as keyring;
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};

fn digest(s: &str) -> String {
    Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

pub(super) fn account_key(number: &str, hash: &str) -> String {
    digest(&format!("live-funding-v1/{number}/{hash}"))
}

fn read(key: &str) -> Result<bool, String> {
    match account_entry(&format!("live-funding-v1-{key}"))?.get_password() {
        Ok(v) if v == "enabled" => Ok(true),
        Ok(v) if v == "disabled" => Ok(false),
        Err(keyring::Error::NoEntry) => Ok(false),
        _ => Err(STORE_ERROR.into()),
    }
}

#[tauri::command]
pub async fn set_live_funding(account_key: String, enabled: bool) -> Result<(), String> {
    let _guard = ACCOUNT_SESSION.lock().await;
    ticket::clear_review().await;
    invalidate_replacement();
    let linked = account_get(LINKED, &account_token().await?).await?;
    let (number, hash) = portfolio::identity(&linked)?;
    let key = self::account_key(number, hash);
    if key != account_key {
        return Err("Account changed. Refresh and check the account.".into());
    }
    let value = if enabled { "enabled" } else { "disabled" };
    account_entry(&format!("live-funding-v1-{key}"))?.set_password(value).map_err(|_| STORE_ERROR)?;
    if read(&key)? != enabled {
        return Err(STORE_ERROR.into());
    }
    Ok(())
}

fn amount(value: &V) -> Option<f64> {
    value.as_f64().filter(|n| n.is_finite() && *n >= 0.0)
}

fn resolve(account: &V, enabled: bool) -> (Option<f64>, &'static str) {
    let b = &account["currentBalances"];
    // An explicitly supplied null, malformed or negative value blocks substitution.
    let (value, source) = if let Some(explicit) = b.get("optionBuyingPower") {
        (explicit, "options")
    } else if enabled && account["type"] == "MARGIN" {
        (&b["buyingPowerNonMarginableTrade"], "nonMarginable")
    } else {
        return (None, "unavailable");
    };
    match amount(value) {
        Some(n) => (Some(n), source),
        None => (None, "unavailable"),
    }
}

fn project(a: &mut V, account: &V, key: &str, pref: Option<bool>) {
    let (power, source) = resolve(account, pref == Some(true));
    let b = &account["currentBalances"];
    // Never put a display-only balance into the spendable power field.
    let reference = if pref == Some(false) && account["type"] == "MARGIN"
        && b.get("optionBuyingPower").is_none() {
        amount(&b["buyingPowerNonMarginableTrade"])
    } else {
        None
    };
    a["nonMarginableReference"] = json!(reference);
    // A field omitted on both snapshots is distinct from a malformed value.
    a["invalidMaintenance"] = json!(b.get("maintenanceRequirement").is_some_and(|v| amount(v).is_none()));
    a["maintenanceRequirement"] = json!(b["maintenanceRequirement"].as_f64());
    let restricted = account["isClosingOnlyRestricted"] == true ||
        account["currentBalances"]["isInCall"] == true;
    a["power"] = json!(power);
    a["powerSource"] = json!(source);
    a["entryRestricted"] = json!(restricted);
    a["fallbackEnabled"] = json!(pref);
    a["marginAccount"] = json!(account["type"] == "MARGIN");
    // Bind the displayed funding decision to subsequent native checks. Never
    // accept a balance from the webview or carry it forward between requests.
    a["fundingId"] = json!(digest(&json!([key, pref, source, power, restricted]).to_string()));
}

pub(super) fn attach(a: &mut V, account: &V, key: &str) {
    project(a, account, key, read(key).ok());
    a["fundingAccount"] = json!(key);
}

pub(super) fn verify(a: &V, expected: &str) -> Result<(), String> {
    if expected.is_empty() || a["fundingId"] != expected || a["entryRestricted"] == true {
        return Err("Account funding changed or restricted. Refresh and review again.".into());
    }
    Ok(())
}


// Opening replacements have no separate review dialog. Keep the displayed
// authorization in native memory, bound to the snapshot and editable order.
// Neither the timestamp nor the expected balances come from the webview.
const REFRESH: &str = "Opening funds changed or expired. Refresh the account and confirm again.";
const LIFETIME_MS: i64 = 15_000;

pub(super) fn deadline(a: &V, now: i64) -> Result<i64, String> {
    // Native asOf is captured after receiving balances, before fetching orders.
    let at = chrono::DateTime::parse_from_rfc3339(a["asOf"].as_str().ok_or(REFRESH)?)
        .map_err(|_| REFRESH)?.timestamp_millis();
    let end = at.checked_add(LIFETIME_MS).ok_or(REFRESH)?;
    if now < at || now >= end {
        return Err(REFRESH.into());
    }
    Ok(end)
}

pub(super) struct Replacement {
    id: String,
    state: V,
    orders: Vec<V>,
    issued: i64,
    expires: i64,
    until: std::time::Instant,
}

static DISPLAYED: std::sync::Mutex<Option<Replacement>> = std::sync::Mutex::new(None);

impl Replacement {
    fn new(a: &V, now: i64) -> Option<Self> {
        let expires = deadline(a, now).ok()?;
        let orders: Vec<_> = a["management"]["cancel"].as_array()?.iter()
            .filter(|o| o["kind"] == "NET_CREDIT" && o["editable"] == true && o["status"] == "WORKING")
            .cloned().collect();
        if orders.is_empty() || a["complete"] != true || a["daily"]["reconciled"] != true
            || a["entryRestricted"] != false || a["fundingId"].as_str()?.is_empty()
            || amount(&a["power"]).is_none() || amount(&a["equity"]).is_none()
            || a["invalidMaintenance"] == true {
            return None;
        }
        Some(Self {
            id: uuid::Uuid::new_v4().to_string(),
            state: ticket::exposure(a),
            orders, issued: now, expires,
            until: std::time::Instant::now() + std::time::Duration::from_millis((expires - now) as u64),
        })
    }

    fn fresh(&self, now: i64) -> bool {
        (self.issued..self.expires).contains(&now) && std::time::Instant::now() < self.until
    }

    pub(super) fn check(&self, a: &V, now: i64) -> Result<(), String> {
        if !self.fresh(now) || a["complete"] != true || a["invalidMaintenance"] == true
            || a["entryRestricted"] != false || ticket::exposure(a) != self.state {
            return Err(REFRESH.into());
        }
        deadline(a, now)?;
        Ok(())
    }
}

pub(super) fn invalidate_replacement() {
    *DISPLAYED.lock().unwrap() = None;
}

pub(super) fn display_replacement(a: &mut V) {
    let auth = Replacement::new(a, chrono::Utc::now().timestamp_millis());
    if let Some(r) = &auth {
        a["replacementId"] = json!(r.id);
        a["replacementExpires"] = json!(r.expires);
    }
    *DISPLAYED.lock().unwrap() = auth;
}

fn consume(slot: &mut Option<Replacement>, id: Option<&str>, order: &V, now: i64)
    -> Result<Replacement, String>
{
    let r = slot.as_ref().ok_or(REFRESH)?;
    if Some(r.id.as_str()) != id || !r.orders.contains(order) || !r.fresh(now) {
        return Err(REFRESH.into());
    }
    slot.take().ok_or_else(|| REFRESH.into())
}

pub(super) fn take_replacement(id: Option<&str>, order: &V) -> Result<Replacement, String> {
    consume(&mut DISPLAYED.lock().unwrap(), id, order, chrono::Utc::now().timestamp_millis())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opt_in_only_when_absent_on_margin_accounts() {
        let mut a = json!({"type":"MARGIN","currentBalances":{
            "buyingPower":8000,"stockBuyingPower":8000,"intradayBuyingPowerAmount":16000,
            "cashBalance":4000,"availableFunds":4000,"availableFundsNonMarginableTrade":4000,
            "liquidationValue":4000,"dayTradingBuyingPower":16000},
            "initialBalances":{"optionBuyingPower":6000},
            "projectedBalances":{"buyingPowerNonMarginableTrade":7000}});
        assert_eq!(resolve(&a,true).0,None);
        a["currentBalances"]["buyingPowerNonMarginableTrade"] = json!(4000);
        assert_eq!(resolve(&a,false).0,None);
        assert_eq!(resolve(&a,true),(Some(4000.),"nonMarginable"));
        for kind in ["CASH","UNKNOWN",""] {
            a["type"] = json!(kind);
            assert_eq!(resolve(&a,true).0,None);
        }
        a["type"] = json!("MARGIN");
        for value in [json!(3500),json!(0),json!(-1),json!("4000"),V::Null,json!(true),json!([]),json!({})] {
            let expected = value.as_u64().map(|n|n as f64);
            let mut row = a.clone();
            row["currentBalances"]["buyingPowerNonMarginableTrade"] = value.clone();
            assert_eq!(resolve(&row,true).0,expected);
            row = a.clone();
            row["currentBalances"]["optionBuyingPower"] = value;
            for enabled in [true,false] {
                assert_eq!(resolve(&row,enabled),(expected,if expected.is_some() {"options"} else {"unavailable"}));
            }
        }
    }

    #[test]
    fn reference_is_never_spendable_or_shown_over_an_explicit_field() {
        let mut a = json!({"type":"MARGIN","currentBalances":{"buyingPowerNonMarginableTrade":4000}});
        let mut view = json!({});
        project(&mut view,&a,"fixture",Some(false));
        assert_eq!(view["nonMarginableReference"].as_f64(),Some(4000.));
        assert!(view["power"].is_null());
        project(&mut view,&a,"fixture",Some(true));
        assert!(view["nonMarginableReference"].is_null());
        assert_eq!(view["power"].as_f64(),Some(4000.));
        for explicit in [V::Null,json!(-1),json!(0),json!(3500)] {
            a["currentBalances"]["optionBuyingPower"] = explicit;
            project(&mut view,&a,"fixture",Some(false));
            assert!(view["nonMarginableReference"].is_null());
        }
    }

    #[test]
    fn funding_binding_expires_on_account_consent_source_amount_or_restriction_change() {
        let key = account_key("1111234","first");
        assert_ne!(key,account_key("2221234","first"));
        assert_ne!(key,account_key("1111234","second"));
        let mut a = json!({"type":"MARGIN","currentBalances":{"buyingPowerNonMarginableTrade":4000}});
        let mut view = json!({});
        project(&mut view,&a,&key,Some(true));
        let id = view["fundingId"].as_str().unwrap().to_owned();
        assert!(verify(&view,&id).is_ok());
        for pref in [None,Some(false)] {
            project(&mut view,&a,&key,pref);
            assert_eq!(view["power"],V::Null);
            assert!(verify(&view,&id).is_err());
        }
        project(&mut view,&a,"different",Some(true));
        assert!(verify(&view,&id).is_err());
        a["currentBalances"]["buyingPowerNonMarginableTrade"] = json!(4100);
        project(&mut view,&a,&key,Some(true));
        assert!(verify(&view,&id).is_err());
        a["currentBalances"]["optionBuyingPower"] = json!(4000);
        project(&mut view,&a,&key,Some(true));
        assert!(verify(&view,&id).is_err());
        assert_eq!(view["powerSource"],"options");
        a["isClosingOnlyRestricted"] = json!(true);
        project(&mut view,&a,&key,Some(true));
        assert!(verify(&view,view["fundingId"].as_str().unwrap()).is_err());
    }
}

#[cfg(test)]
mod replacement_tests {
    use super::*;
    const AT: i64 = 1_800_000_000_000;
    fn timestamp(ms: i64) -> V {
        json!(chrono::DateTime::from_timestamp_millis(ms).unwrap().to_rfc3339())
    }
    fn fixture() -> V {
        let mut a = json!({
            "asOf":timestamp(AT),"complete":true,"equity":4000.0,
            "daily":{"reconciled":true,"reserved":0},
            "management":{"fills":[],"cancel":[
                {"kind":"NET_CREDIT","status":"WORKING","id":"42","editable":true}
            ]}
        });
        let account = json!({"type":"MARGIN","currentBalances":{
            "buyingPowerNonMarginableTrade":4000,"maintenanceRequirement":0}});
        project(&mut a,&account,"fixture",Some(true));
        a
    }

    #[test]
    fn displayed_and_rechecked_funds_have_separate_strict_deadlines() {
        let a = fixture();
        let r = Replacement::new(&a, AT).unwrap();
        let mut fresh = a.clone();
        fresh["asOf"] = timestamp(AT+14998);
        assert!(r.check(&fresh, AT+14999).is_ok());
        for age in [15000,16000] {
            assert!(r.check(&fresh, AT+age).is_err());
            assert!(Replacement::new(&a, AT+age).is_none());
            let mut stale = a.clone();
            stale["asOf"] = timestamp(AT-age);
            assert!(r.check(&stale, AT).is_err());
        }
        for invalid in [V::Null, json!("bad"), timestamp(AT+1)] {
            fresh["asOf"] = invalid;
            assert!(r.check(&fresh, AT).is_err());
            assert!(Replacement::new(&fresh, AT).is_none());
        }
        assert!(r.check(&a, AT-1).is_err());
    }

    #[test]
    fn changes_to_equity_collateral_or_exposure_block_an_otherwise_funded_replace() {
        let a = fixture();
        let r = Replacement::new(&a, AT).unwrap();
        assert!(r.check(&a, AT+2).is_ok());
        for (field,value) in [
            ("equity",json!(3900.0)), ("equity",json!(10.0)),
            ("maintenanceRequirement",json!(300.0)), ("maintenanceRequirement",V::Null),
            ("fundingId",json!("changed")), ("entryRestricted",json!(true)),
            ("complete",json!(false)), ("daily",V::Null), ("invalidMaintenance",json!(true)),
        ] {
            let mut changed = a.clone();
            changed[field] = value;
            assert!(r.check(&changed, AT+2).is_err(), "{field}");
        }
        let mut changed = a.clone();
        changed["management"]["fills"] = json!([{"id":"77"}]);
        assert!(r.check(&changed, AT+2).is_err());
        for (key,balances) in [
            ("other",json!({"buyingPowerNonMarginableTrade":4000,"maintenanceRequirement":0})),
            ("fixture",json!({"buyingPowerNonMarginableTrade":3900,"maintenanceRequirement":0})),
            ("fixture",json!({"optionBuyingPower":4000,"maintenanceRequirement":0})),
            ("fixture",json!({"buyingPowerNonMarginableTrade":4000,"maintenanceRequirement":300})),
        ] {
            let mut changed = a.clone();
            project(&mut changed,&json!({"type":"MARGIN","currentBalances":balances}),key,Some(true));
            assert!(r.check(&changed, AT+3).is_err());
        }
    }

    #[test]
    fn opening_permission_is_bound_to_the_displayed_order_and_single_use() {
        let a = fixture();
        let order = &a["management"]["cancel"][0];
        let mut slot = Replacement::new(&a, AT);
        let id = slot.as_ref().unwrap().id.clone();
        assert!(consume(&mut slot,None,order,AT).is_err());
        assert!(consume(&mut slot,Some("old"),order,AT).is_err());
        assert!(consume(&mut slot,Some(&id),&json!({"id":"other"}),AT).is_err());
        assert!(consume(&mut slot,Some(&id),order,AT+1).is_ok());
        assert!(consume(&mut slot,Some(&id),order,AT+2).is_err());
        let mut slot = Replacement::new(&a, AT);
        let id = slot.as_ref().unwrap().id.clone();
        assert!(consume(&mut slot,Some(&id),order,AT+15000).is_err());
    }
}
