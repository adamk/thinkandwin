> Historical standalone design record from commit `970e868`. For current setup and behavior see the [integrated Alpaca guide](../README.md). The commands and identifiers below refer to the retired architecture.

# Phase 4.1 — Native read-only SPXW quotes (developer preview)

This is a **GET-only** Alpaca connector for the Tauri desktop. It is not a broker
Paper order system, does not authenticate users through the UI, and contains no
Alpaca order, position-change or cancellation endpoints. The Schwab edition is
unaffected.

## Run

The native process must inherit two environment variables:

```bash
export ALPACA_KEY_ID='YOUR_ALPACA_PAPER_API_KEY'
export ALPACA_SECRET_KEY='YOUR_ALPACA_PAPER_API_SECRET'
npm run desktop:dev
```

The browser `npm run dev` preview has **no broker access**. Do not paste keys
into the webview or commit them to the repository. Environment credentials are
only a development bootstrap; secure Keychain / Windows DPAPI credential setup
is not implemented yet. macOS Finder-launched applications typically do not
inherit your interactive shell's environment. Production installer onboarding
will need a separate native credential store.

In the desktop's Data Source card, choose **OPRA** or **Indicative**, then click
**Fetch live SPXW chain (read-only)**. After selecting a spread you can enable
**Auto-refresh selected/open pair**. Automatic polling waits ten seconds after
the previous request finishes; it requests only the two selected legs and does
not download the full chain repeatedly. It stops automatic retries on HTTP 401,
403 and 429 and on expiration mismatch. It does not run while the app is closed.

## Endpoints and safety constraints

- Native client uses only fixed `https://data.alpaca.markets` GET routes:
  `/v1beta1/options/snapshots/SPX` and `/v1beta1/options/snapshots`.
- Chain lookup requests today's Eastern `expiration_date` and `root_symbol=SPXW`,
  an explicit `feed`, paginates with loop detection and refuses an incomplete
  result or more than 6,000 distinct symbols. Response size is bounded to 8 MiB
  per request and 15 seconds per request.
- Pair updates use exact, distinct SPXW same-day put or call symbols and refuse
  missing, ambiguous or extra contract responses. Only a single selected/open
  pair is refreshed automatically.
- Credential values and raw provider response bodies never cross the IPC
  boundary; the UI receives only normalized quotes, timestamps and source flags.
- No order API, API-key webview field, refresh while hidden, implicit retries,
  stream connection or broker Paper trading is implemented.

## Interpretation limits

- An explicit OPRA request still **does not independently certify entitlement**
  or exchange-feed quality. Indicative is labeled reference-only and prohibited
  by the existing Paper fill model. The app may refuse an entitled feed on 403.
- Alpaca's index-options documentation indicates the underlying index SPX
  spot level may be unavailable via the supported data interface; the native
  adapter reports `spot=null` rather than inventing one. When spot is unknown,
  the quote board cannot verify OTM distance; inspect strikes independently.
- Missing 0DTE greeks remain null; delta-target selection may not produce a
  candidate. Manual strike selection remains available.
- Quote-level feasibility and displayed size do not guarantee a complex-order
  fill, and local Paper still uses all-or-nothing simulated fills, **not** an
  Alpaca-hosted paper account.
- The Tauri native build and live authenticated behavior must be validated on
  the user's machine. CI confirms packaging and deterministic tests only.

## Next gates

Secure native credential onboarding, entitlement/provenance testing, market
calendar and provider-state health checks, independent UI and device startup
validation, then a separately permissioned Alpaca-hosted Paper trading adapter.
Real-money order submission remains outside the scope of this project.
