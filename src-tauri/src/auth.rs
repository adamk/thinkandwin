// Independent OAuth sessions and storage namespaces for quotes and accounts.
use chrono::Utc;
#[cfg(windows)]
use crate::windows_store as keyring;
use keyring::Entry;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

const CALLBACK: &str = "https://127.0.0.1:8182";
const TOKEN: &str = "https://api.schwabapi.com/v1/oauth/token";
#[cfg(target_os = "linux")]
const STORE_ERROR: &str = "Secure storage unavailable. Unlock your desktop Secret Service keyring and try again.";
#[cfg(not(target_os = "linux"))]
const STORE_ERROR: &str = "Secure storage unavailable. Check access and try again.";
const AUTH_ERROR: &str = "Authorization failed. Start a new sign-in.";
static SESSION: Mutex<Option<Pending>> = Mutex::const_new(None);

struct Pending {
    state: String,
    started: Instant,
}

#[derive(Deserialize, Serialize)]
struct Saved {
    access_token: String,
    refresh_token: String,
    expires: i64,
}

#[derive(Deserialize)]
struct Reply {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: i64,
}

fn market_app() -> Result<Entry,String> {
    Entry::new(crate::broker::Broker::Schwab.namespace().market_settings,"application").map_err(|_|STORE_ERROR.into())
}
fn settings() -> Result<(String,String),String> {
    match market_app()?.get_password() {
        Ok(raw)=>serde_json::from_str(&raw).map_err(|_|STORE_ERROR.into()),
        Err(keyring::Error::NoEntry)=>{
            let read=|key|std::env::var(key).ok().filter(|s| !s.trim().is_empty())
                .ok_or_else(||"Enter your Market Data client ID and secret first.".to_string());
            Ok((read("THINKANDWIN_APP_KEY")?,read("THINKANDWIN_APP_SECRET")?))
        }
        Err(_)=>Err(STORE_ERROR.into()),
    }
}
fn remove_market_token(id:&str)->Result<(),String>{
    match entry(id)?.delete_credential(){
        Ok(())|Err(keyring::Error::NoEntry)=>Ok(()),
        Err(_)=>Err(STORE_ERROR.into()),
    }
}
fn entry(id: &str) -> Result<Entry, String> {
    // Secret Service exposes lookup attributes, so keep the client ID out of them.
    #[cfg(target_os = "linux")]
    let key = {
        use sha2::{Digest, Sha256};
        Sha256::digest(id.as_bytes()).iter().map(|b| format!("{b:02x}")).collect::<String>()
    };
    #[cfg(target_os = "linux")]
    let id = key.as_str();
    Entry::new(crate::broker::Broker::Schwab.namespace().market, id).map_err(|_| STORE_ERROR.into())
}

fn parse_callback(raw: &str, pending: Pending) -> Result<String, String> {
    let url = Url::parse(raw.trim()).map_err(|_| AUTH_ERROR)?;
    if pending.started.elapsed() > Duration::from_secs(300)
        || url.scheme() != "https" || url.host_str() != Some("127.0.0.1")
        || url.port() != Some(8182) || url.path() != "/" || url.fragment().is_some()
        || !url.username().is_empty() || url.password().is_some() {
        return Err(AUTH_ERROR.into());
    }
    let mut code = None;
    let mut matched = false;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "code" if code.is_none() && !value.is_empty() => code = Some(value.into_owned()),
            "state" if !matched && value.as_ref() == pending.state.as_str() => matched = true,
            "code" | "state" | "error" => return Err(AUTH_ERROR.into()),
            _ => {}
        }
    }
    code.filter(|_| matched).ok_or_else(|| AUTH_ERROR.to_string())
}

#[tauri::command]
pub async fn begin_login(client: Option<String>, secret: Option<String>) -> Result<(), String> {
    if crate::MANAGED { return Err("Managed market data.".into()); }
    let mut pending = SESSION.lock().await;
    *pending=None;
    let (client,secret)=(client.unwrap_or_default(),secret.unwrap_or_default());
    let (client,secret)=(client.trim(),secret.trim());
    if !client.is_empty() || !secret.is_empty() {
        if ![client,secret].iter().all(|s| (8..=256).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_graphic())) {
            return Err("Enter both Market Data fields or leave both blank.".into());
        }
        let store=market_app()?;
        match store.get_password(){
            Ok(raw)=>{
                let (old,_):(String,String)=serde_json::from_str(&raw).map_err(|_|STORE_ERROR)?;
                remove_market_token(&old)?;
            }
            Err(keyring::Error::NoEntry)=>(),
            Err(_)=>return Err(STORE_ERROR.into()),
        }
        remove_market_token(client)?;
        let raw=serde_json::to_string(&(client,secret)).map_err(|_|STORE_ERROR)?;
        store.set_password(&raw).map_err(|_|STORE_ERROR)?;
    }
    let (id, _) = settings()?;
    start_browser(&mut pending, &id)
}

fn start_browser(pending: &mut Option<Pending>, id: &str) -> Result<(), String> {
    let state = uuid::Uuid::new_v4().simple().to_string();
    let mut url = Url::parse("https://api.schwabapi.com/v1/oauth/authorize").map_err(|_| AUTH_ERROR)?;
    url.query_pairs_mut().append_pair("response_type", "code")
        .append_pair("client_id", &id).append_pair("redirect_uri", CALLBACK)
        .append_pair("state", &state);
    crate::brand::open_url(url.as_str())?;
    *pending = Some(Pending { state, started: Instant::now() });
    Ok(())
}

fn merge(reply: Reply, prior: Option<String>, now: i64) -> Result<Saved, String> {
    if !(1..=86400).contains(&reply.expires_in) || reply.access_token.trim().is_empty() {
        return Err(AUTH_ERROR.into());
    }
    let refresh_token = reply.refresh_token.or(prior)
        .filter(|v| !v.trim().is_empty()).ok_or(AUTH_ERROR)?;
    Ok(Saved { access_token: reply.access_token, refresh_token, expires: now + reply.expires_in })
}

async fn exchange(store: Entry, id: &str, secret: &str, code: Option<String>, prior: Option<String>) -> Result<String, String> {
    let form = match (code.as_deref(), prior.as_deref()) {
        (Some(c), None) => vec![("grant_type","authorization_code"),("code",c),("redirect_uri",CALLBACK)],
        (None, Some(r)) => vec![("grant_type","refresh_token"),("refresh_token",r)],
        _ => return Err(AUTH_ERROR.into()),
    };
    let now = Utc::now().timestamp();
    let response = crate::http::pooled(false).map_err(|_| AUTH_ERROR)?
        .post(TOKEN).timeout(Duration::from_secs(15)).basic_auth(id, Some(secret)).form(&form)
        .send().await.map_err(|_| "Authorization service unavailable.")?;
    if response.status().as_u16() != 200 { return Err(AUTH_ERROR.into()); }
    let saved = merge(response.json::<Reply>().await.map_err(|_| AUTH_ERROR)?, prior, now)?;
    store.set_password(&serde_json::to_string(&saved).map_err(|_| STORE_ERROR)?)
        .map_err(|_| STORE_ERROR)?;
    Ok(saved.access_token)
}

#[tauri::command]
pub async fn finish_login(callback: String) -> Result<(), String> {
    if crate::MANAGED { return Err("Managed market data.".into()); }
    let mut guard = SESSION.lock().await;
    let code = parse_callback(&callback, guard.take().ok_or(AUTH_ERROR)?)?;
    let (id, secret) = settings()?;
    exchange(entry(&id)?, &id, &secret, Some(code), None).await.map(|_| ())
}

pub async fn access() -> Result<String, String> {
    if crate::MANAGED { return Err("Managed market data.".into()); }
    // Preserve the explicit Linux developer override for market data only.
    #[cfg(target_os = "linux")]
    if let Ok(token) = std::env::var("THINKANDWIN_MARKET_TOKEN") {
        if !token.trim().is_empty() { return Ok(token); }
    }
    let _guard = SESSION.lock().await;
    let (id, secret) = settings()?;
    let raw = entry(&id)?.get_password().map_err(|e| match e {
        keyring::Error::NoEntry => "Sign in with Schwab first.",
        _ => STORE_ERROR,
    })?;
    let saved: Saved = serde_json::from_str(&raw).map_err(|_| STORE_ERROR)?;
    if saved.expires > Utc::now().timestamp() + 90 { return Ok(saved.access_token); }
    exchange(entry(&id)?, &id, &secret, None, Some(saved.refresh_token)).await
}

#[tauri::command]
pub async fn forget_login() -> Result<(), String> {
    if crate::MANAGED { return Err("Managed market data.".into()); }
    let mut guard = SESSION.lock().await;
    *guard = None;
    let (id, _) = settings()?;
    remove_market_token(&id)?;
    match market_app()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(STORE_ERROR.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pending() -> Pending { Pending {state: "demo".into(), started: Instant::now()} }
    #[test]
    fn exact_callback_and_state() {
        let valid = "https://127.0.0.1:8182/?code=a%2Bb%40&state=demo";
        assert_eq!(parse_callback(valid, pending()).unwrap(), "a+b@");
        for bad in [valid.replace("demo","wrong"), valid.replace("8182","8181"),
            valid.replace("https","http"), valid.replace("127.0.0.1","example.org"),
            format!("{valid}&code=extra"),format!("{valid}&state=demo"),
            format!("{valid}&error=denied"),valid.replace("&state=demo","")] {
            assert!(parse_callback(&bad,pending()).is_err());
        }
    }
    #[test]
    fn refresh_rotation() {
        let reply = |v| Reply {access_token:"test".into(),refresh_token:v,expires_in:1800};
        assert!(merge(reply(None),None,0).is_err());
        assert_eq!(merge(reply(None),Some("old".into()),0).unwrap().refresh_token,"old");
        assert_eq!(merge(reply(Some("new".into())),Some("old".into()),0).unwrap().refresh_token,"new");
    }
}


static ACCOUNT_SESSION: Mutex<Option<Pending>> = Mutex::const_new(None);
const ACCOUNT_ERROR: &str = "Account check unavailable. Try again later.";
const LINKED: &str = "https://api.schwabapi.com/trader/v1/accounts/accountNumbers";

fn account_entry(name: &str) -> Result<Entry, String> {
    Entry::new(crate::broker::Broker::Schwab.namespace().accounts, name).map_err(|_| STORE_ERROR.into())
}

fn account_settings() -> Result<(String, String), String> {
    let value = account_entry("application")?.get_password().map_err(|e| match e {
        keyring::Error::NoEntry => "Enter the Accounts and Trading app credentials first.",
        _ => STORE_ERROR,
    })?;
    serde_json::from_str(&value).map_err(|_| STORE_ERROR.into())
}

fn delete_account_item(name: &str) -> Result<(), String> {
    match account_entry(name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(STORE_ERROR.into()),
    }
}

#[tauri::command]
pub async fn account_begin(client: String, secret: String) -> Result<(), String> {
    let mut pending = ACCOUNT_SESSION.lock().await;
    #[cfg(all(target_os = "macos", feature = "managed-mac"))]
    verification::invalidate();
    ticket::reset_arm().await;
    let _=manage::disarm_locked();
    *pending = None;
    let (client,secret)=(client.trim(),secret.trim());
    if !client.is_empty() || !secret.is_empty() {
        if ![client,secret].iter().all(|s| (8..=256).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_graphic())) {
            return Err("Enter both fields or leave both blank to reuse saved credentials.".into());
        }
        let value = serde_json::to_string(&(client,secret)).map_err(|_| STORE_ERROR)?;
        delete_account_item("authorization")?;
        account_entry("application")?.set_password(&value).map_err(|_| STORE_ERROR)?;
    }
    let (id,_) = account_settings()?;
    start_browser(&mut pending, &id)
}

#[tauri::command]
pub async fn account_finish(callback: String) -> Result<(), String> {
    let mut guard = ACCOUNT_SESSION.lock().await;
    ticket::reset_arm().await;
    let code = parse_callback(&callback, guard.take().ok_or(AUTH_ERROR)?)?;
    let (id,secret) = account_settings()?;
    exchange(account_entry("authorization")?, &id, &secret, Some(code), None).await.map(|_| ())
}

fn linked_count(value: &serde_json::Value) -> Result<usize,String> {
    let rows=value.as_array().ok_or(ACCOUNT_ERROR)?;
    for row in rows {
        for field in ["accountNumber","hashValue"] {
            if row[field].as_str().unwrap_or("").trim().is_empty() {
                return Err(ACCOUNT_ERROR.into());
            }
        }
    }
    Ok(rows.len())
}

#[tauri::command]
pub async fn account_check() -> Result<usize,String> {
    let _guard = ACCOUNT_SESSION.lock().await;
    let token=account_token().await?;
    linked_count(&account_get(LINKED,&token).await?)
}

async fn account_token()->Result<String,String>{
    let store = account_entry("authorization")?;
    let raw=store.get_password().map_err(|e| match e {
        keyring::Error::NoEntry => "Sign in to Schwab Accounts first.",
        _ => STORE_ERROR,
    })?;
    let saved: Saved = serde_json::from_str(&raw).map_err(|_| STORE_ERROR)?;
    let token=if saved.expires > Utc::now().timestamp()+90 {
        saved.access_token
    } else {
        let (id,secret)=account_settings()?;
        exchange(store,&id,&secret,None,Some(saved.refresh_token)).await?
    };
    Ok(token)
}

async fn account_get(url:&str,token:&str)->Result<serde_json::Value,String>{
    let reply = crate::http::pooled(false).map_err(|_| ACCOUNT_ERROR)?
        .get(url).timeout(Duration::from_secs(15)).bearer_auth(token).send().await;
    crate::execution::api(&reply);
    let mut response=reply.map_err(|_| ACCOUNT_ERROR)?;
    match response.status().as_u16() {
        200 => (),
        401 => return Err("Schwab requires a fresh sign-in.".into()),
        403 => return Err("Schwab denied account access. Check app approval and account consent.".into()),
        429 => {
            portfolio::account_throttled(response.headers());
            return Err("Schwab rate limit reached. Wait before checking again.".into());
        }
        status => return Err(format!("Schwab returned HTTP {status}.")),
    }
    let mut body=Vec::new();
    while let Some(chunk)=response.chunk().await.map_err(|_| ACCOUNT_ERROR)? {
        if body.len()+chunk.len()>8*1024*1024 {return Err("Response exceeded 8 MiB.".into());}
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| "Unreadable Schwab response.".into())
}

#[tauri::command]
pub async fn account_forget() -> Result<(),String> {
    let mut guard=ACCOUNT_SESSION.lock().await;
    #[cfg(all(target_os = "macos", feature = "managed-mac"))]
    verification::invalidate();
    ticket::reset_arm().await;
    *guard=None;
    let _=manage::disarm_locked();
    delete_account_item("authorization")?;
    delete_account_item("application")
}

#[test]
fn account_projection() {
    use serde_json::json;
    assert_eq!(linked_count(&json!([])).unwrap(),0);
    assert_eq!(linked_count(&json!([{"accountNumber":"fixture","hashValue":"mock"}])).unwrap(),1);
    for bad in [json!({}),json!([{}]),json!([{"accountNumber":"fixture","hashValue":""}])] {
        assert!(linked_count(&bad).is_err());
    }
}

pub mod portfolio;
#[cfg(all(target_os = "macos", feature = "managed-mac"))]
mod verification;
pub mod funding;
pub mod ticket;
mod condor;

pub mod manage;
pub mod limits;
pub mod disclosure;

// The read-only diagnostics must not interfere with outstanding Live operations.
pub(crate) fn market_benchmark_allowed() -> bool {
    ACCOUNT_SESSION.try_lock().is_ok() && manage::ready().is_ok()
}

pub(crate) fn update_guard() -> Result<impl Drop, String> {
    let guard=ACCOUNT_SESSION.try_lock().map_err(|_| "Live account operation in progress.")?;
    if guard.is_some() || manage::monitor_status()["tracking"] != false {
        return Err("Finish account sign-in or order recovery first.".into());
    }
    manage::ready()?;
    Ok(guard)
}
