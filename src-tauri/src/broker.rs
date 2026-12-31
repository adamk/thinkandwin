// Broker identity is fixed for the lifetime of a desk. A request can assert
// that identity, but cannot change it or redirect a running monitor.
use serde_json::Value;
use tauri::{
    ipc::{Invoke, InvokeBody},
    Runtime,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Broker {
    Schwab,
    Alpaca,
}

pub(crate) const ACTIVE: Broker = Broker::Schwab;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Capability {
    Quotes,
    Account,
    Execution,
    Monitoring,
}

pub(crate) struct Namespace {
    pub market_settings: &'static str,
    pub market: &'static str,
    pub accounts: &'static str,
    pub executions: &'static str,
}

impl Broker {
    pub(crate) const fn namespace(self) -> Namespace {
        match self {
            // Existing keyring services and recovery entries must remain readable.
            Self::Schwab => Namespace {
                market_settings: "app.thinkandwin.schwab.market.settings.v1",
                market: "app.thinkandwin.schwab.market.v1",
                accounts: "app.thinkandwin.schwab.accounts.v1",
                executions: "execution-analytics",
            },
            Self::Alpaca => Namespace {
                market_settings: "app.thinkandwin.alpaca.market.settings.v1",
                market: "app.thinkandwin.alpaca.market.v1",
                accounts: "app.thinkandwin.alpaca.accounts.v1",
                executions: "alpaca-execution-analytics",
            },
        }
    }

    fn supports(self, capability: Capability) -> bool {
        use Capability::*;
        match (self, capability) {
            (Self::Schwab, Quotes | Account | Execution | Monitoring) => true,
            (Self::Alpaca, Quotes) => true,
            (Self::Alpaca, _) => false,
        }
    }
}

fn capability(command: &str) -> Option<Capability> {
    use Capability::*;
    Some(match command {
        "schwab_snapshot" | "monitor_pair" | "benchmark_market" | "begin_login"
        | "finish_login" | "forget_login" | "journal_ranks" => Quotes,
        "account_begin" | "account_finish" | "account_check" | "account_dashboard"
        | "account_forget" | "set_live_funding" | "execution_snapshot" | "live_disclosure"
        | "accept_disclosure" | "set_limits" | "pause_entries" => Account,
        "review_vertical" | "review_condor" | "send_vertical" | "arm_entries"
        | "disarm_entries" | "manual_close" | "cancel_live" | "replace_live" => Execution,
        "restore_orders"
        | "verify_cancellation"
        | "arm_live"
        | "arm_condor"
        | "disarm_live"
        | "monitor_status" => Monitoring,
        _ => return None,
    })
}

// Tauri normally ignores extra command arguments. Never let an explicit
// foreign route (including a nested ticket) silently become a Schwab request.
fn matches_route(value: &Value, broker: Broker) -> bool {
    match value {
        Value::Object(fields) => fields.iter().all(|(name, v)| match name.as_str() {
            "broker" | "brokerId" | "broker_id" | "provider" | "providerId" | "provider_id"
            | "marketDataProvider" | "market_data_provider" | "dataProvider" | "data_provider" => {
                match v.as_str() {
                    Some("schwab") => broker == Broker::Schwab,
                    Some("alpaca") => broker == Broker::Alpaca,
                    _ => false,
                }
            }
            _ => matches_route(v, broker),
        }),
        Value::Array(items) => items.iter().all(|v| matches_route(v, broker)),
        _ => true,
    }
}

fn permitted(label: &str, command: &str, body: &InvokeBody) -> bool {
    if command == "focus_main_window" {
        return label == crate::alpaca::LABEL
            && matches!(body, InvokeBody::Json(v) if v.as_object().is_some_and(|o| o.len()==1 && v["broker"]=="alpaca"));
    }
    if label == crate::alpaca::LABEL {
        return matches!(
            command,
            "alpaca_chain"
                | "alpaca_pair"
                | "alpaca_key_status"
                | "alpaca_save_keys"
                | "alpaca_forget_keys"
                | "alpaca_check_feed"
        ) && Broker::Alpaca.supports(Capability::Quotes)
            && matches!(body, InvokeBody::Json(v) if v.get("broker").and_then(Value::as_str)==Some("alpaca") && matches_route(v,Broker::Alpaca));
    }
    if label != "main" {
        return false;
    }
    if command == "open_alpaca_paper" {
        return matches!(body, InvokeBody::Json(v) if v.as_object().is_some_and(|o|o.is_empty()));
    }
    match capability(command) {
        Some(required) => {
            // These handlers are exclusively Schwab, even after another adapter
            // gains its own capabilities. Legacy calls omit the broker field.
            ACTIVE == Broker::Schwab
                && ACTIVE.supports(required)
                && matches!(body,InvokeBody::Json(v) if matches_route(v, ACTIVE))
        }
        None => matches!(
            command,
            "managed_profile"
                | "premium_reference"
                | "paper_spx_close"
                | "open_project"
                | "check_updates"
                | "install_update"
                | "local_gex"
                | "preview"
        ),
    }
}

pub(crate) fn guard<R: Runtime>(
    handler: impl Fn(Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    move |request| {
        if !permitted(
            request.message.webview_ref().label(),
            request.message.command(),
            request.message.payload(),
        ) {
            request.resolver.reject("Broker or operation unavailable.");
            return true;
        }
        handler(request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn existing_commands_remain_classified_and_foreign_routes_are_blocked() {
        let source = include_str!("main.rs");
        let commands = source
            .split("tauri::generate_handler![")
            .nth(1)
            .unwrap()
            .split(']')
            .next()
            .unwrap();
        let mut count = 0;
        for path in commands.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let name = path.rsplit("::").next().unwrap();
            let alpaca = InvokeBody::Json(json!({"broker":"alpaca","feed":"opra"}));
            if name == "focus_main_window" {
                let navigation = InvokeBody::Json(json!({"broker":"alpaca"}));
                assert!(permitted(crate::alpaca::LABEL, name, &navigation));
                for label in ["main", "other"] {
                    assert!(!permitted(label, name, &navigation));
                }
                for bad in [
                    json!({}),
                    json!({"broker":"schwab"}),
                    json!({"broker":"alpaca","target":"main"}),
                    json!({"broker":"alpaca","order":{}}),
                ] {
                    assert!(!permitted(
                        crate::alpaca::LABEL,
                        name,
                        &InvokeBody::Json(bad)
                    ));
                }
                assert!(!permitted(crate::alpaca::LABEL, name, &alpaca));
                continue;
            }
            let allowed = matches!(
                name,
                "alpaca_chain"
                    | "alpaca_pair"
                    | "alpaca_key_status"
                    | "alpaca_save_keys"
                    | "alpaca_forget_keys"
                    | "alpaca_check_feed"
            );
            assert_eq!(
                permitted(crate::alpaca::LABEL, name, &alpaca),
                allowed,
                "{name}"
            );
            assert!(!permitted(
                crate::alpaca::LABEL,
                name,
                &InvokeBody::Json(json!({}))
            ));
            assert!(!permitted(
                crate::alpaca::LABEL,
                name,
                &InvokeBody::Json(json!({"broker":"alpaca","params":{"provider":"schwab"}}))
            ));
            assert!(!permitted("other", name, &alpaca));
            if allowed {
                assert!(!permitted("main", name, &alpaca));
                continue;
            }
            assert!(
                permitted("main", name, &InvokeBody::Json(json!({}))),
                "{name}"
            );
            if let Some(required) = capability(name) {
                count += 1;
                assert_eq!(
                    Broker::Alpaca.supports(required),
                    required == Capability::Quotes
                );
                assert!(permitted(
                    "main",
                    name,
                    &InvokeBody::Json(json!({"broker":"schwab"}))
                ));
                for bad in [
                    json!({"broker":"alpaca"}),
                    json!({"provider":"unknown"}),
                    json!({"broker":null}),
                    json!({"broker":"schwab","order":{"brokerId":"alpaca"}}),
                    json!({"legs":[{"provider_id":"alpaca"}]}),
                ] {
                    assert!(!permitted("main", name, &InvokeBody::Json(bad)), "{name}");
                }
                assert!(!permitted("main", name, &InvokeBody::Raw(vec![])));
            }
        }
        assert!(count >= 30);
        for name in [
            "alpaca_chain",
            "alpaca_pair",
            "alpaca_get_keys",
            "alpaca_orders",
            "alpaca_submit",
            "alpaca_send",
            "alpaca_cancel",
            "unknown",
        ] {
            assert!(!permitted("main", name, &InvokeBody::default()));
            if !matches!(name, "alpaca_chain" | "alpaca_pair") {
                assert!(!permitted(
                    crate::alpaca::LABEL,
                    name,
                    &InvokeBody::Json(json!({"broker":"alpaca"}))
                ));
            }
        }
    }

    #[test]
    fn market_data_selection_cannot_redirect_quotes_or_execution() {
        for key in ["provider", "dataProvider", "data_provider", "marketDataProvider", "market_data_provider"] {
            let foreign = InvokeBody::Json(json!({"broker":"schwab","params":{(key):"alpaca"}}));
            for command in ["schwab_snapshot", "monitor_pair", "benchmark_market", "send_vertical", "replace_live"] {
                assert!(!permitted("main", command, &foreign));
            }
            for command in ["alpaca_chain", "alpaca_pair", "alpaca_check_feed"] {
                for provider in [json!("schwab"), json!("unknown"), Value::Null] {
                    let request = InvokeBody::Json(json!({"broker":"alpaca", (key):provider}));
                    assert!(!permitted(crate::alpaca::LABEL, command, &request));
                }
            }
        }
    }

    #[test]
    fn storage_keeps_legacy_schwab_identity_and_disjoint_alpaca_names() {
        let s = ACTIVE.namespace();
        assert_eq!(s.accounts, "app.thinkandwin.schwab.accounts.v1");
        assert_eq!(s.market, "app.thinkandwin.schwab.market.v1");
        assert_eq!(
            s.market_settings,
            "app.thinkandwin.schwab.market.settings.v1"
        );
        assert_eq!(s.executions, "execution-analytics");
        let a = Broker::Alpaca.namespace();
        let names = [
            s.accounts,
            s.market,
            s.market_settings,
            s.executions,
            a.accounts,
            a.market,
            a.market_settings,
            a.executions,
        ];
        assert_eq!(
            names
                .into_iter()
                .collect::<std::collections::HashSet<_>>()
                .len(),
            names.len()
        );
    }
}
