// One OS-protected record prevents pairing a new ID with an old secret.
// Only this module handles the stored representation. No IPC getter.
use crate::broker::Broker;
#[cfg(windows)]
use crate::windows_store as keyring;
use keyring::{Entry, Error};

const STORE_ERROR: &str = "Alpaca secure storage unavailable. Check your OS credential store.";
const MISSING: &str = "No Alpaca credentials saved. Open Connection to add paper keys.";
const INVALID: &str = "Enter both Alpaca values without spaces or control characters.";
const RECORD: &str = "paper-market-data-v1";
type Pair = (String, String);

trait Store {
    fn read(&self) -> Result<Option<String>, String>;
    fn write(&self, value: &str) -> Result<(), String>;
    fn remove(&self) -> Result<(), String>;
}
impl Store for Entry {
    fn read(&self) -> Result<Option<String>, String> {
        match self.get_password() {
            Ok(s) => Ok(Some(s)),
            Err(Error::NoEntry) => Ok(None),
            Err(_) => Err(STORE_ERROR.into()),
        }
    }
    fn write(&self, value: &str) -> Result<(), String> {
        self.set_password(value).map_err(|_| STORE_ERROR.into())
    }
    fn remove(&self) -> Result<(), String> {
        match self.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(_) => Err(STORE_ERROR.into()),
        }
    }
}
fn valid((id, secret): &Pair) -> bool {
    [id, secret]
        .iter()
        .all(|s| !s.is_empty() && s.len() <= 512 && s.bytes().all(|b| b.is_ascii_graphic()))
}
fn load(store: &impl Store) -> Result<Option<Pair>, String> {
    store
        .read()?
        .map(|raw| {
            serde_json::from_str::<Pair>(&raw)
                .ok()
                .filter(valid)
                .ok_or_else(|| {
                    "Unreadable Alpaca record. Replace or forget the saved keys.".to_string()
                })
        })
        .transpose()
}
fn save(store: &impl Store, pair: Pair) -> Result<(), String> {
    if !valid(&pair) {
        return Err(INVALID.into());
    }
    let value = serde_json::to_string(&pair).map_err(|_| STORE_ERROR)?;
    store.write(&value)?;
    if store.read()?.as_deref() != Some(value.as_str()) {
        return Err("Alpaca save could not be verified. Check storage.".into());
    }
    Ok(())
}
fn forget(store: &impl Store) -> Result<(), String> {
    store.remove()?;
    if store.read()?.is_some() {
        return Err("Alpaca deletion could not be verified.".into());
    }
    Ok(())
}
async fn vault<T: Send + 'static>(
    work: impl FnOnce(&Entry) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry =
            Entry::new(Broker::Alpaca.namespace().market, RECORD).map_err(|_| STORE_ERROR)?;
        work(&entry)
    })
    .await
    .map_err(|_| STORE_ERROR)?
}
pub(super) async fn credentials() -> Result<Pair, String> {
    vault(|store| load(store)?.ok_or_else(|| MISSING.to_string())).await
}
#[tauri::command]
pub async fn alpaca_key_status() -> Result<bool, String> {
    let _guard = super::exclusive()?;
    vault(|store| Ok(load(store)?.is_some())).await
}
#[tauri::command]
pub async fn alpaca_save_keys(key_id: String, secret: String) -> Result<(), String> {
    let _guard = super::exclusive()?;
    vault(move |store| save(store, (key_id, secret))).await
}
#[tauri::command]
pub async fn alpaca_forget_keys() -> Result<(), String> {
    let _guard = super::exclusive()?;
    vault(|store| forget(store)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    #[derive(Default)]
    struct Fake(RefCell<Option<String>>, bool);
    impl Store for Fake {
        fn read(&self) -> Result<Option<String>, String> {
            Ok(self.0.borrow().clone())
        }
        fn write(&self, value: &str) -> Result<(), String> {
            if !self.1 {
                self.0.replace(Some(value.to_string()));
            }
            Ok(())
        }
        fn remove(&self) -> Result<(), String> {
            if !self.1 {
                self.0.replace(None);
            }
            Ok(())
        }
    }
    #[test]
    fn one_record_replace_forget() {
        let store = Fake::default();
        assert_eq!(load(&store).unwrap(), None);
        for id in ["first", "second"] {
            let pair = (id.to_string(), format!("mock-{id}"));
            save(&store, pair.clone()).unwrap();
            assert_eq!(load(&store).unwrap(), Some(pair));
        }
        forget(&store).unwrap();
        forget(&store).unwrap();
        assert!(load(&store).unwrap().is_none());
    }
    #[test]
    fn invalid_input_preserves_previous_record_and_errors_are_redacted() {
        let store = Fake::default();
        save(&store, ("old".into(), "mock".into())).unwrap();
        for invalid in ["", "space here", "a\nb", &"a".repeat(513)] {
            assert_eq!(
                save(&store, (invalid.into(), "sensitive-fixture".into())).unwrap_err(),
                INVALID
            );
            assert_eq!(
                save(&store, ("valid".into(), invalid.into())).unwrap_err(),
                INVALID
            );
        }
        assert_eq!(load(&store).unwrap().unwrap().0, "old");
        store.0.replace(Some("sensitive-fixture".into()));
        assert!(!load(&store).unwrap_err().contains("sensitive-fixture"));
        forget(&store).unwrap();
    }
    #[test]
    fn silent_storage_failures_are_detected() {
        let store = Fake(RefCell::new(Some("old".into())), true);
        assert!(save(&store, ("id".into(), "mock".into())).is_err());
        assert!(forget(&store).is_err());
    }
}
