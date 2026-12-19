# Execution audit before Beta 5.24

Beta 5.23 pools the direct two-leg monitor client. Chain snapshots, token exchange, account GETs, order POSTs, cancel and replace construct clients per call. Writes explicitly disable redirects and retries and have a 12-second timeout.

Order recovery journals an intent before writing, validates a 201 Location, then polls account and order detail by REST. Unknown writes remain fenced. Position reconciliation also checks quantities, both legs, and replacement ancestry. The webview polls local monitor state. There is no streamer login, account-activity subscription, reconnect cursor or gap recovery in the app. Schwab exposes account-activity streaming in other integrations, but this app has no qualified account stream. Continue using the existing REST reconciler. [Schwab Trader API](https://developer.schwab.com/products/trader-api--individual) · [Account activity client implementation](https://github.com/alexgolec/schwab-py/blob/main/schwab/streaming.py)

The journal stores a local intent time in whole seconds. Broker snapshots expose entered and close times and execution legs. Quotes carry exchange timestamps. The monitor measures request latency and detects stale quotes, rate limits and overdue local updates. Transport failures leave writes ambiguous. These sources do not provide a durable submit/dispatch/acknowledgment/observation latency series. Reviewed quotes are validated before submission but their spread market is not retained for subsequent fill comparison. Broker acceptance and execution require separate observations.

## Beta 5.24 observations

Open **Execution health & analytics** on the Live desk. Results cover app-originated orders across this local installation. Paper and Shadow activity is excluded. Opening and closing replacements are separate submissions. Automated exits are a subset of closes. Rates use all observed submissions, including unresolved ones. Nearest-rank percentiles use only known durations and show their sample sizes.

Timing starts at receipt of the native submission command, or final trigger revalidation for an automated exit. Webview IPC is outside this measurement. HTTP response timing includes non-success status responses. A transport timeout has no acknowledgment timestamp. Fill and terminal times end when REST first observes sufficient broker evidence. They include polling and network delay. Wall-clock stamps remain available across restarts, but elapsed intervals spanning processes are unavailable.

Limit and fill prices are spread points. The fill is the quantity-weighted net of matched execution legs. The submission comparison uses the latest already-validated leg quotes from the order path. Positive adverse slippage means an opening credit below the spread bid or a closing debit above its ask. Displayed markets do not establish executable size or a guaranteed fill.

The local observer uses a bounded, nonblocking queue. Dropped observations or storage failures can leave gaps. Records under the app's local execution-analytics directory contain local identifiers, timestamps, market prices and status only. No account keys, Schwab order IDs, tokens or response bodies are logged. Opening the panel reads local records only. No new broker polling or submission retry is introduced. Connection reuse and latency require real observations to quantify.
