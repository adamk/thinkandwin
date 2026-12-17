use super::{account_entry, STORE_ERROR};
#[cfg(windows)]
use crate::windows_store as keyring;
use chrono::Utc;
use serde::{Deserialize, Serialize};

const TERMS: &str = include_str!("../../../DISCLAIMER.md");
const KEY: &str = "live-disclosure";
const REQUIRED: &str =
    "Review and accept the current Live trading risks before opening or replacing an entry.";

#[derive(Serialize, Deserialize)]
struct Receipt {
    disclosure: String,
    accepted_at: i64,
}

fn current(raw: &str, now: i64) -> Option<i64> {
    let receipt: Receipt = serde_json::from_str(raw).ok()?;
    (receipt.disclosure == TERMS && (1..=now).contains(&receipt.accepted_at))
        .then_some(receipt.accepted_at)
}

#[tauri::command]
pub fn live_disclosure() -> Result<Option<i64>, String> {
    match account_entry(KEY)?.get_password() {
        Ok(raw) => Ok(current(&raw, Utc::now().timestamp_millis())),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(STORE_ERROR.into()),
    }
}

fn receipt(answers: [bool; 3]) -> Result<String, String> {
    if answers != [true; 3] {
        return Err(REQUIRED.into());
    }
    serde_json::to_string(&Receipt {
        disclosure: TERMS.to_owned(),
        accepted_at: Utc::now().timestamp_millis(),
    })
    .map_err(|_| STORE_ERROR.into())
}

#[tauri::command]
pub fn accept_disclosure(answers: [bool; 3]) -> Result<i64, String> {
    let raw = receipt(answers)?;
    account_entry(KEY)?
        .set_password(&raw)
        .map_err(|_| STORE_ERROR)?;
    live_disclosure()?.ok_or_else(|| STORE_ERROR.into())
}

pub fn require_entry() -> Result<(), String> {
    live_disclosure()?
        .map(|_| ())
        .ok_or_else(|| REQUIRED.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_answers_required_and_receipt_is_bound_to_exact_terms() {
        for i in 0..3 {
            let mut answers = [true; 3];
            answers[i] = false;
            assert!(receipt(answers).is_err());
        }
        let raw = receipt([true; 3]).unwrap();
        let now = Utc::now().timestamp_millis();
        assert!(current(&raw, now).is_some());
        assert_eq!(
            current(&raw.replace("Live orders", "Old orders"), now),
            None
        );
        assert_eq!(current(&raw, 0), None);
        assert_eq!(current("{}", now), None);
        assert_eq!(current("corrupt", now), None);
    }
}
