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
    // Only bind changing equity and collateral during the short review lifetime.
    // Opening a review always reads them afresh, independently of the dashboard.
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
