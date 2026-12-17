# thinkandwin

<img src="ui/fox.png" alt="Foxchase Trading" width="80">

Developed by [Foxchase Trading](https://foxchasetrading.com/). The software is MIT licensed. The [branding terms](BRANDING.md) cover the fox logo separately.

A Rust and Tauri desktop app for same-day SPXW credit spreads. Practice offline, paper trade with option quotes, or rehearse multi-spread execution in Shadow.

**Live on Windows and macOS can submit real Schwab orders.** Live monitoring can continue across tabs and previously authorized exits can resume on restart. Keep account access disconnected for simulation only. This experimental software has not been validated end to end with real fills.

### Download [v0.1.0-beta.2](https://github.com/adamk/thinkandwin/releases/tag/v0.1.0-beta.2)

[![Download for Windows x64](https://img.shields.io/badge/Windows_x64-Download_EXE-1267a3?style=for-the-badge)](https://github.com/adamk/thinkandwin/releases/download/v0.1.0-beta.2/thinkandwin-windows-x64-setup.exe) [![Download for macOS Apple Silicon](https://img.shields.io/badge/macOS_Apple_Silicon-Download_ZIP-136a60?style=for-the-badge)](https://github.com/adamk/thinkandwin/releases/download/v0.1.0-beta.2/thinkandwin-macos-arm64.zip)

[SHA-256 checksums](https://github.com/adamk/thinkandwin/releases/download/v0.1.0-beta.2/SHA256SUMS.txt) · [All releases](https://github.com/adamk/thinkandwin/releases) · [Schwab setup](#schwab-api-setup)

The Windows installer is unsigned. The Mac app is ad hoc signed and has not been notarized by Apple.

![thinkandwin Paper desk showing a simulated 6800/6790 SPXW bull put spread, entry credit and maximum risk](docs/paper-desk.png)

*Paper desk with synthetic quotes. No brokerage account is connected.*

## Try it without a brokerage account

Download the repository and open [ui/replay.html](ui/replay.html) in a browser. Simulate an entry, narrow the spread twice and simulate an exit. Replay has its own journal and an artificial clock.

## Paper desk

- Build a bull put or bear call spread by strike and width. The ticket selects the exact long strike.
- Choose 5Δ, 10Δ, 15Δ or 20Δ to find the closest absolute delta within three delta points. The app filters for OTM strikes when a valid underlying price is available. The strike stays fixed until you change it.
- Compare credit, maximum risk and maximum return on capital. Max ROC is maximum profit after fees divided by maximum risk including fees.
- Monitor unrealized P&L after fees, premium captured before fees and closing debit. Export closed trades to CSV.

## Shadow

1. Complete the [market data setup](#schwab-api-setup), open **Shadow**, and select **Fetch quotes**.
2. Choose a strategy, width, short delta (or manual strike), and spread count. **Max per fill** caps simulated fills per fresh quote pair.
3. **Min credit (pts)** is optional in Shadow. Leave it blank to use the natural credit at review, rounded up to a 0.05-point increment. Enter `0.70` to require at least $70 per spread before fees.
4. Set your loss cap and exits. A 60% capture target aims to keep 60% of the opening credit before fees. A 2× credit stop sets the trigger and closing limit at twice the credit. Set capture to 0 for manual exits.
5. Select **Review shadow order**, check the limit and maximum loss, then **Simulate entry**. Stay on Shadow for 10-second refreshes. If the natural credit stays below your limit, the entry stays unfilled.

Shadow reads real same-day quotes and keeps a separate local simulation journal. Switching away pauses Shadow. Existing Live monitoring continues. Each newer synchronized pair can fill up to the simulated batch size at natural prices. The model does not measure queue position, available size, or broker acceptance. A stop starts a limit order that may remain unfilled. Archive after the session does not assume settlement.

New tickets use 10 points. Live and Shadow use an editable illustrative $0.65 per contract per side, four charges per round trip per spread. Adjust it for your commissions and other fees. Net scenarios assume execution at the stated prices. Entry slippage compares the limit to the preview midpoint and is already reflected in the limit. Risk caps remain before fees.

## Schwab API setup

**Practice and [offline replay](ui/replay.html)** need no credentials. For **Paper desk** or **Shadow** with real quotes, complete steps 1–3. Only **Live** needs step 4.

### 1. Create a Market Data app

1. Register or sign in at the [Schwab Developer Portal](https://developer.schwab.com/) and choose [Trader API – Individual](https://developer.schwab.com/products/trader-api--individual).
2. Open **Dashboard → Create App**. Select **Market Data Production** and name the app something recognizable such as `thinkandwin Quotes`.
3. Enter exactly `https://127.0.0.1:8182` for the callback URL. Include the port. Submit the app and wait for **Ready For Use**.
4. Open the app details to find the **Client ID** (App Key) and **Client Secret** (App Secret). Keep credentials, tokens and redirect URLs out of source files, screenshots and issues.

### 2. Launch on Windows or macOS

Follow the [Windows](#run-on-windows) or [macOS](#run-on-macos) instructions below. Open **Paper desk → Connection details → Connect to Schwab** and enter the Market Data client ID and secret. Leave both blank on subsequent sign-ins. The app saves them on this computer when you start sign-in.

Existing users can still supply `THINKANDWIN_APP_KEY` and `THINKANDWIN_APP_SECRET` in the app process environment. Saved settings take priority. The app does not load a `.env` file.

### 3. Sign in and verify quotes

1. In **Paper desk → Connection details → Connect to Schwab**, choose **Open Schwab sign-in**. Sign in and authorize access in the browser.
2. A connection error at the callback address is expected because the app has no local web server. Copy the **entire redirected URL**, including everything after the question mark.
3. Within five minutes of starting sign-in, paste it into the masked field in thinkandwin, choose **Complete sign-in**, and clear your clipboard. If it expires, start again.
4. During market hours, select **Fetch snapshot**. Look for a contract count and timestamp before simulating a trade.

OAuth tokens are stored per client ID. macOS uses Keychain. Windows uses current-user DPAPI encryption under `%LOCALAPPDATA%\app.thinkandwin.desktop\secure`. A snapshot request refreshes the access token when fewer than 90 seconds remain. Refresh is only attempted during a data request, including optional polling. Sign in again if refresh authorization expires. **Forget market sign-in** removes the saved Market Data application settings and its local tokens. Revoke authorization separately at Schwab if needed.

### 4. Optional account access for Live

**Live can submit real orders.** Leave account access disconnected for simulation only.

1. Create a separate **Accounts and Trading Production** app with the same callback URL. Keep Market Data on the first app. Wait for **Ready For Use**.
2. In **Paper desk → Schwab account**, enter the second app’s client ID and secret. Select **Save & sign in** and authorize the intended account at Schwab.
3. Copy the full redirect URL as in step 3, paste it into the account sign-in field, select **Complete & check**, and clear your clipboard.
4. Choose **Check linked accounts**. Verify the account suffix in **Live** and configure daily limits before reviewing an order. Account credentials and tokens are stored separately from market data credentials.

## Live trading on Windows and macOS

### Live risk controls

Set a daily loss budget in dollars and a maximum count of filled opening orders in Live → Daily limits. Limits are stored locally for this operating system user. Both are initially unset. Entry reviews may be previewed but cannot be confirmed without saved limits.

The app uses completed SPXW vertical fills expiring on the current Eastern date in the linked account. One opening order counts once regardless of quantity. When flat, the remaining budget is the configured loss budget less any net realized loss before fees. Realized gains never increase it. New entries and opening replacements must fit the entire maximum loss of all spreads in that budget and the ticket cap. Missing or inconsistent fills can block entries. Other products, fees and overnight exposure are outside this calculation. This entry check cannot guarantee a maximum account loss.

Pause new entries blocks subsequent entries and opening replacements. It does not stop a request already in flight, cancel working orders, liquidate positions or disarm previously authorized exits. The cancellation and close shortcuts open the existing confirmation controls. To resume, type RESUME in Daily limits and save.

### Live ticket

Live → New SPXW credit spread uses 1–30 spreads of the same vertical, one DAY net-credit limit, and a loss cap before fees. Set the short strike manually or use absolute delta in percentage points. Review refreshes the account and quotes. Review alone sends no order. A funded, flat account with no detected working orders can proceed by typing the displayed confirmation and clicking Send real order. Reviews expire 15 seconds after the older quote. One live operation may be outstanding. New attempts require a reconciled account. The app never automatically resends an order. The weekday time check does not model holidays or early closes. Account snapshots and recent orders cannot guarantee eligibility or exclude older orders.

Minimum credit is the minimum acceptable opening premium per spread in points, before fees. The natural price uses the short bid minus the long ask. Both shortcuts round up to the next 0.05 increment if needed.

### Live positions

One confirmed same-day SPXW vertical gets a Live panel with a quote-based closing debit, estimated gross P&L and premium captured. Quotes refresh about every ten seconds while visible. Refresh the account after any external trades. The natural debit is the short ask less the long bid. Use natural rounds the debit limit up to the next nickel if necessary.

In **Live → Close spread**, choose how many whole spreads to close. The default is the full open quantity. Check the limit, cost and projected remaining quantity. For multi-spread positions, the confirmation includes the account suffix, quantity and maximum debit. Editing size or price resets confirmation.

**Submitting any close turns off local exits for the entire position.** While the order is working, monitor its fills or request cancellation. Cancellation can race additional fills. The app checks both execution legs and current positions before enabling a new close. A confirmed remainder shows the original weighted entry credit, estimated realized gross P&L and open gross P&L. Re-arm exits explicitly for the remaining size if desired. There is no automatic retry. If history is ambiguous, the legs disagree or an order remains unresolved, verify and manage the position at Schwab. Use Update exits to change an active plan without disarming first. The old plan remains active until the replacement passes validation. Monitor status follows the submitted order ID every five seconds while running. An acknowledgement alone does not establish a fill. If canceled, rejected, unconfirmed or interrupted by quitting, verify exposure directly at Schwab.

### Live order management

The encrypted local journal records one outstanding operation before submission and stores authorized exit settings. Only one app process may manage orders per desktop user. Reopening the app checks the journal against Schwab. A verified matching position can resume previously authorized same-day exits and submit a closing order without another prompt. No monitoring runs while the app is closed. Check the status banner after restarting and use Refresh account to retry a failed read.

Replace limit is available for a tracked, unfilled, editable working vertical. The typed confirmation includes the original ID and new price. Only the limit changes. Entry replacements preserve the original loss cap. Schwab may fill the original before processing the replacement. The app requires the original to show replaced without execution and tracks the new ID. Working partial entries block exits until the remainder fills or cancellation is confirmed. After cancellation, a verified matching pair can use previously authorized exits for the final filled quantity at its weighted average credit. Working closes, ambiguous executions and unresolved responses block further submissions. Missing acknowledgements can be matched only to a unique recent order with matching details. Such matches do not automatically arm exits. An unresolved DAY order can remain locked until a later day with a confirmed flat account.

Refresh Live to see eligible standalone orders flagged cancelable by Schwab. Type the displayed confirmation and request cancellation. Fills can race cancellation. Check the final status and any partial fills at Schwab.

Manual exits are the default. The ticket prefills the midpoint rounded up to a nickel and previews gross profit, loss and maximum return on risk. Choose a capture percentage and stop multiple before review to authorize one local closing limit. The app checks the acknowledged order ID for a fill every five seconds while running. It requires matching positions, order ID, legs and actual fill credit before arming. Missing order IDs, unverified fills or account errors can leave the position unmanaged. The stop limit equals the stop trigger rounded up to a nickel. The target rounds down. Estimated P&L during monitoring uses the natural closing debit before fees. Stopping fill monitoring does not cancel the entry.

Alternatively, after a fill, refresh and separately arm one confirmed same-day SPXW vertical. Automatic closes use the full confirmed remaining quantity. The app requires exactly two matching position legs and a unique filled order with leg execution prices. Existing working orders or incomplete order data block arming. The target uses gross premium captured, rounded down to a nickel debit. The stop uses a multiple of the actual entry credit rounded up to a nickel. Check the maximum stop debit before arming. For a 0.70 credit at 50% and 2×, the trigger levels are 0.35 and 1.40.

Monitoring runs locally across tabs. Keep the computer awake and the app running. It samples short ask minus long bid about every ten seconds plus request time. Missing, delayed, zero-bid or stale quotes can prevent detection. After a trigger, the app rechecks the account, position and quote before attempting one DAY net-debit limit. A stop can be skipped between samples or remain unfilled beyond the cap. Neither a submission acknowledgement nor the displayed loss at the limit guarantees a fill. Confirm fills directly at Schwab. A submitted close ends the plan even if the order is later canceled. Disarming does not cancel submitted orders. Quitting pauses monitoring until restart. Session end, sign-in changes or failed account checks can end monitoring. Do not manage the same position concurrently elsewhere.

## Run on Windows

**Windows 10 or 11, x64.** [Download the installer](https://github.com/adamk/thinkandwin/releases/download/v0.1.0-beta.2/thinkandwin-windows-x64-setup.exe) and run the setup executable. The development installer is unsigned. If Windows blocks it, use the source build below. Start with Practice or Shadow. Neither the installer test nor simulated fills validate real broker execution.

The Windows app includes the same public Paper desk, Practice, Shadow, Live, risk limits, order management and local exits as the Mac build. **Use only one computer at a time for live management.** Positions are held at Schwab, but journals, pending actions, daily limits and exit monitoring are local. They do not sync across machines. Check open orders and disarm local exits on the original computer before switching. Never assume that sleep, logout, or switching computers cancels an order.

### Build from source on Windows

Install the [Tauri Windows prerequisites](https://v2.tauri.app/start/prerequisites/), including Visual Studio C++ Build Tools with Desktop development with C++, the Windows SDK, WebView2, stable Rust for x64 MSVC and Node.js 22+. In PowerShell at the repository root run

```powershell
node --test (Get-ChildItem tests/*.mjs).FullName
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo run --locked --manifest-path src-tauri/Cargo.toml
```

After closing the app, run `npx --yes @tauri-apps/cli@2 build --bundles nsis -- --locked` to create the installer under `src-tauri/target/release/bundle/nsis/`.

## Run on macOS

Install [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) including Xcode command line tools and stable Rust. From the repository root run

```sh
cargo test --manifest-path src-tauri/Cargo.toml
cargo run --manifest-path src-tauri/Cargo.toml
```

The static interface is embedded at build time. Run the interface test separately with Node 20 or newer using `node --test tests/*.mjs`. It uses a mock Tauri bridge. No frontend package install is needed. The first Cargo build needs network access. The repository includes Cargo.lock for reproducible dependency resolution.

## Try a spread

Open **Practice** and start with the synthetic 6800/6790 bull put at a $1.00 credit. One spread shows $100 maximum gain and $900 maximum loss before fees. Change quantity to four to exceed both sample caps. Change the scenario to mixed roots to see the preview clear.

The offline practice session is fixed at December 16, 2026. The scenario selector simulates invalid contracts and closed hours. It does not validate real exchange calendars, listings, roots or settlement metadata. The nickel grid and 20-spread ceiling are simulator assumptions. Fees are a flat amount per spread. Open risk is manual. These ticket inputs reset on reload. Paper positions are saved separately.

## Contributing

Keep calculations in src-tauri/src/risk.rs and add regression tests for boundary cases. Use synthetic fixtures only. Keep private data, brokerage credentials and account exports out of issues and commits. Before any live integration, validate contract metadata, session hours, quotes and order reconciliation independently.

MIT licensed. Independent project with no broker affiliation.

## macOS test build

[Download the Apple Silicon ZIP](https://github.com/adamk/thinkandwin/releases/download/v0.1.0-beta.2/thinkandwin-macos-arm64.zip), extract it and move thinkandwin.app to Applications. This development build is ad hoc signed and has not been notarized by Apple. If macOS blocks it, use the source instructions above.

## Expiration payoff

Enter a hypothetical SPX settlement to inspect the simulated net P&L. The chart shows the two strike boundaries and the linear transition between them. It assumes both legs settle together and deducts the entered fee once per spread. It does not estimate intraday marks, fill prices or stop execution.

## Synthetic chain picker

Open **Choose a simulated spread** with Same day selected. Each row uses the short bid minus the long ask, with no fill assumption. Picking a row copies its strike and credit into the editable ticket. Select again after changing the side or width. Prices are invented for UI testing and do not model option value. The fixed fixture is not a validated Schwab response. No login or network access is involved.

## Market data notes

On other platforms only the developer-provided THINKANDWIN_MARKET_TOKEN process variable is supported. Native sign-in is available on Windows and macOS. The callback and provider-specific fields still need verification with an approved app.

On the **Paper desk**, click **Fetch snapshot**. Each click requests the current Eastern date from the fixed Schwab market-data chains endpoint. The snapshot command only requests market data. Optional polling is described below. The Rust command returns only normalized quotes to the webview. The simulator remains synthetic and cannot submit orders.

The parser expects explicit undelayed status, PM settlement, standard whole-point SPXW strikes, matching OCC dates, zero DTE and recent millisecond quote timestamps. It omits zero bids and expires rows after 60 seconds. This is a display filter, not an execution-quality check. The response shape has only been tested against synthetic fixtures. A missing field may cause a valid quote to be omitted.

## Fill assumptions

The paper desk supports one spread at a time. Pick an execution model before entry. The model stays fixed through the close.

| Model | Opening credit | Closing debit |
| --- | --- | --- |
| Natural (default) | Short bid − long ask | Short ask − long bid |
| Midpoint | Average of the two natural prices | Same calculation on updated quotes |
| Custom slippage | Midpoint less slippage | Midpoint plus slippage |

Slippage applies once per spread per fill. At 0.02 points, it costs $2 on entry and $2 on exit relative to midpoint. Modeled prices can fall between ticks. Fees are a separate round-trip estimate. The risk cap includes fees.

### Simulated exits

Open **Risk & exits** to change the default 50% profit target and 2× credit stop or select manual exits. A $1.00 credit with these defaults closes at a modeled debit of 0.50 or less, or 2.00 or more. A gap to 2.40 costs $140 before fees. Actual simulated exits use the observed modeled debit. Triggers exclude fees.

Typing a strike or selecting a matching delta starts 10-second updates. Entry starts monitoring automatically. Both legs must be under 15 seconds old and within three seconds of one another. Both must update after entry to close. Polling stops after exit, failed fetch, sign-out or reload. Re-enable it after reopening a position from the journal. Sleep and network delays can miss crossings. After expiration day (Eastern time) you can manually record settlement.

### Local journal

The app stores open positions and closed trades locally. Keep one window per journal. Local storage is unencrypted and clearing it removes journal data. Export closed trades before clearing site data. CSV timestamps are UTC and dollar amounts are per spread. Older entries use Natural pricing. Simulated results do not establish live execution quality.
