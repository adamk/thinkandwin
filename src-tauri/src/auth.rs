// Dedicated user-owned market-data app. No shared token stores.
use chrono::Utc;
use keyring::Entry;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

const CALLBACK: &str = "https://127.0.0.1:8182";
const TOKEN: &str = "https://api.schwabapi.com/v1/oauth/token";
const STORE_ERROR: &str = "Keychain unavailable. Check access and try again.";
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

fn settings() -> Result<(String, String), String> {
    let read = |key| std::env::var(key).ok().filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Configure a dedicated Schwab market-data app first. See README.".to_string());
    Ok((read("THINKANDWIN_APP_KEY")?, read("THINKANDWIN_APP_SECRET")?))
}

fn entry(id: &str) -> Result<Entry, String> {
    Entry::new("app.thinkandwin.schwab.market.v1", id).map_err(|_| STORE_ERROR.into())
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
pub async fn begin_login() -> Result<(), String> {
    let mut pending = SESSION.lock().await;
    let (id, _) = settings()?;
    let state = uuid::Uuid::new_v4().simple().to_string();
    let mut url = Url::parse("https://api.schwabapi.com/v1/oauth/authorize").map_err(|_| AUTH_ERROR)?;
    url.query_pairs_mut().append_pair("response_type", "code")
        .append_pair("client_id", &id).append_pair("redirect_uri", CALLBACK)
        .append_pair("state", &state);
    let result = std::process::Command::new("/usr/bin/open").env_clear()
        .arg(url.as_str()).status().map_err(|_| "Cannot launch the default browser.")?;
    if !result.success() { return Err("Cannot open Schwab sign-in.".into()); }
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

async fn exchange(id: &str, secret: &str, code: Option<String>, prior: Option<String>) -> Result<String, String> {
    let form = match (code.as_deref(), prior.as_deref()) {
        (Some(c), None) => vec![("grant_type","authorization_code"),("code",c),("redirect_uri",CALLBACK)],
        (None, Some(r)) => vec![("grant_type","refresh_token"),("refresh_token",r)],
        _ => return Err(AUTH_ERROR.into()),
    };
    let now = Utc::now().timestamp();
    let response = Client::builder().redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15)).build().map_err(|_| AUTH_ERROR)?
        .post(TOKEN).basic_auth(id, Some(secret)).form(&form)
        .send().await.map_err(|_| "Authorization service unavailable.")?;
    if response.status().as_u16() != 200 { return Err(AUTH_ERROR.into()); }
    let saved = merge(response.json::<Reply>().await.map_err(|_| AUTH_ERROR)?, prior, now)?;
    entry(id)?.set_password(&serde_json::to_string(&saved).map_err(|_| STORE_ERROR)?)
        .map_err(|_| STORE_ERROR)?;
    Ok(saved.access_token)
}

#[tauri::command]
pub async fn finish_login(callback: String) -> Result<(), String> {
    let mut guard = SESSION.lock().await;
    let code = parse_callback(&callback, guard.take().ok_or(AUTH_ERROR)?)?;
    let (id, secret) = settings()?;
    exchange(&id, &secret, Some(code), None).await.map(|_| ())
}

pub async fn access() -> Result<String, String> {
    let _guard = SESSION.lock().await;
    let (id, secret) = settings()?;
    let raw = entry(&id)?.get_password().map_err(|e| match e {
        keyring::Error::NoEntry => "Sign in with Schwab first.",
        _ => STORE_ERROR,
    })?;
    let saved: Saved = serde_json::from_str(&raw).map_err(|_| STORE_ERROR)?;
    if saved.expires > Utc::now().timestamp() + 90 { return Ok(saved.access_token); }
    exchange(&id, &secret, None, Some(saved.refresh_token)).await
}

#[tauri::command]
pub async fn forget_login() -> Result<(), String> {
    let mut guard = SESSION.lock().await;
    *guard = None;
    let (id, _) = settings()?;
    match entry(&id)?.delete_credential() {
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
