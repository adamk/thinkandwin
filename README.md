# thinkandwin

**Free and open source · MIT License · macOS and Windows · Experimental Linux · Built with Rust & Tauri**

<img src="ui/fox.png" alt="Foxchase Trading" width="80">

Developed by [Foxchase Trading](https://foxchasetrading.com/). The software is MIT licensed. The [branding terms](BRANDING.md) cover the fox logo separately.

thinkandwin opens in **Paper**. This tab uses real SPXW quotes and simulates every order locally. **Live** can send real Schwab orders. Selecting Live requests an account snapshot. Leaving Live clears pending confirmations. Already submitted orders and previously authorized Live exit monitoring remain active independently of the selected tab. Keep the app open and the computer awake for monitoring.

> **Real money at risk.** Live options trading can cause substantial losses. Software failures, outages and stale quotes can prevent exits. Stops and loss budgets cannot guarantee a maximum loss. Verify orders and positions directly with Schwab. This experimental software is provided as is, without warranty or investment advice. thinkandwin is independent of Charles Schwab and has no Schwab endorsement. [Read the full risk disclosure and limitation of liability](DISCLAIMER.md).

**Schwab remains the only broker for real orders.** Use **Brokerage** in either header to switch between Schwab and **Alpaca · Local Paper**. Switching from Schwab Live locks new entries and invalidates the current entry review. Both views stay in one window. Switching leaves orders and monitors untouched. Schwab stays visible during active Live monitoring, order recovery, Live alerts or active Schwab Paper orders. Returning to Schwab does not arm entries. Each view keeps its own quotes and journal. Alpaca starts with synthetic quotes and makes no Alpaca requests until you test a feed or fetch a chain. It cannot submit orders to Alpaca Live, Alpaca-hosted Paper or Schwab.

**Using Alpaca without OPRA.** Choose **Synthetic demo** for simulated fills or **Indicative** for reference quotes. A feed test checks for a same-day SPXW snapshot. An empty result can occur outside market hours. An empty test, rejected credentials, denied feed access or rate limit pauses automatic refresh. Select **Fetch SPXW chain** to resume with fresh data, then re-enable auto-refresh. The app never switches feeds on its own.

**Market data** selects the quote source within the current brokerage. Schwab Paper and Live always use Schwab. Alpaca Local Paper offers **Synthetic demo**, **Snapshot file**, **Alpaca · Indicative** and **Alpaca · OPRA**. Cross-broker quotes and Alpaca execution are disabled. Choosing an Alpaca feed stops automatic refresh and makes no request. **Fetch SPXW chain** loads the selected feed. Until it succeeds, the board identifies the previous source and quote-based simulation stays paused. A denied OPRA request never switches to Indicative.

## Alpaca Local Paper preview

- Try the synthetic demo, import a compatible snapshot, or request a same-day SPXW chain. Choose a vertical spread by delta or strike. Entries and exits are simulated locally using later quotes and displayed sizes. Indicative quotes are for reference only. Both Alpaca legs must be under 15 seconds old at the snapshot and their timestamps must be within 1,500 ms of each other, including for simulated exits.
- In **Connection**, enter your Alpaca paper key ID and secret, then select **Save paper keys**. The desktop uses macOS Keychain, Windows DPAPI or Linux Secret Service. If you previously launched 5.49 with environment variables, enter the keys once here. The desktop no longer reads them from the environment.
- Choose **OPRA** or **Indicative** and select **Test selected feed**. This requests one same-day SPXW snapshot. There is no automatic fallback. Select **Fetch SPXW chain** to load quotes. Selected-pair polling is optional.
- The demo, imported snapshots and native quotes use separate local journals. Reopen the same source to resume. Switching sources or closing the window stops polling. Old standalone histories are not imported. The preview does not update Schwab positions, monitors or Premium Conditions.
- Developers can run `node tools/alpaca/collect.mjs --help` for the separate GET-only snapshot utility. Its optional `--account` flag requests paper account information. Keep local exports private.

See the [Alpaca setup, diagnostics and design history](docs/alpaca/README.md). The [original MIT notice](tools/alpaca/LICENSE) applies to the ported code and tests.

## Which Schwab API app do I need?

**For real-time quotes and Paper trading, you only need Market Data Production.** In thinkandwin, go to **Paper → Connection details → Connect to Schwab**. You can leave Live disconnected.

| Feature | Market Data Production | Accounts and Trading Production |
| --- | --- | --- |
| Real-time quotes | ✅ Required | — |
| Paper trading | ✅ Required | — |
| Live trading | ✅ Required | ✅ Required |

Use `https://127.0.0.1:8182` as the callback URL for each app you create. Include the port. See [Schwab API setup](#schwab-api-setup) for step-by-step instructions.

---

**Beta 5.46 source (0.1.1-beta.5.46)** adds independent **10pt** and **20pt** [Premium conditions](#premium-conditions) comparisons to Paper and Live. Both widths build history together. Live vertical marks refresh against the older leg’s remaining quote life. Expired quotes clear close confirmation, and an identified full fill clears its pending acknowledgment.

**Beta 5.42 source** adds an optional [Live buying power fallback](docs/options-buying-power.md). When Schwab omits options buying power, a margin account can use its non-marginable balance for real entries, adds and opening replacements. Equivalence is unverified. The setting defaults to off for each account. Enable it under **Live → Risk Settings → Allow non-marginable buying power for Live trading → Save buying power setting**. Live credit verticals now reserve the full width plus estimated round-trip fees against buying power. Refresh the account before replacing an opening limit. Funding expires at 15 seconds even if quotes are fresh.

**Beta 5.41 source** keeps the last valid Paper bull put and bear call previews visible during quote gaps.

**Beta 5.40 source** supports optional private historical references for Premium conditions. Public builds continue to build history from Schwab quotes automatically.

**Beta 5.39 source** shows compact premium meters above the Paper and Live desks. Open **Details** for credits and historical comparisons.

**Beta 5.38 source** keeps Premium conditions visible between updates. The panel shows its own age and flags readings as stale at two minutes.

**Beta 5.37 source** keeps the last standard Paper iron condor preview visible between quotes. It uses wider timing limits for that simulation. Live quote validation is unchanged.

**Beta 5.36 source** adds [Premium conditions](#premium-conditions) in Paper and Live.

**Beta 5.35 source** labels the four condor strikes, keeps a reference payoff in Paper during quote gaps and reduces redundant quote requests. See [Paper quote behavior](#paper).

**Beta 5.34 source** supports [multiple SPXW positions and scale-ins](#managing-multiple-positions) in Paper and Live. The desktop source version may be newer than the downloadable release.

**Beta 5.33 source** adds SPXW iron condors and reverse iron condors in Paper and Live. [Live condor exits](#live-condors) default to manual and require explicit authorization for automation. Paper now shows why a limit is waiting and lets you copy a price before replacing it.

**Beta 5.31 source** adds automatic SPXW Paper settlement from Cboe’s published daily SPX close, with manual entry available if publication is delayed.

**Live → Trade context journal** automatically records local observations for new app-originated fills. Expand a fill to review execution, market context and sampled monitor P&L. Enter allocated fees on a close to reconcile estimated costs. See [coverage and privacy](docs/execution-audit.md#trade-context-journal).

**Beta 5.24 source** adds local [Schwab execution analytics](docs/execution-audit.md) to the Live desk.

**Beta 5.23 source (0.1.1-beta.5.23)** adds a stop-only mode to the Paper ticket and open Paper spreads. Live exits are unchanged. The downloads below are for the earlier release.

[Beta.12 downloads and SHA-256 checksums](https://github.com/adamk/thinkandwin/releases/tag/v0.1.0-beta.12)

![thinkandwin Paper dashboard showing a simulated 6800/6790 SPXW bull put spread, a 0.85 limit credit and fee-adjusted risk](docs/paper-dashboard.png)

*Paper order preview with synthetic quotes. No brokerage account is connected.*

<details>
<summary>Open position with expiration P&amp;L</summary>

![Paper position with two open spreads, net P&L, closing debit and an interactive expiration chart](docs/open-position.png)

*This example uses synthetic quotes. The app keeps the chart visible for working Paper entries and open Paper or confirmed Live spreads.*

</details>

## Before opening a Live trade

Paper is the default. In Live, read the disclosure and check all three boxes before choosing **Accept & Enable Live Trading**. Acceptance sends no orders. You still need risk settings and explicit order confirmation. Choose **Return to Paper** to decline.

The app stores the disclosure text, version and timestamp in local secure storage for this operating system user. A changed disclosure requires acceptance again. Missing or unreadable acceptance blocks new entries and replacements of opening orders. You can still check the account, cancel orders and manage exits, including closing order replacements. Switching to Paper leaves existing orders and authorized monitors active.

<details>
<summary>View the Live acknowledgment screen</summary>

![Live risk disclosure with three unchecked boxes and a disabled acceptance button](docs/live-disclosure.png)

</details>

## Optional Foxchase GEX panel

The [free self-hosted foxchase-gex dashboard](https://github.com/adamk/foxchase-gex) can supply SPX and NDX context in Paper. The panel is off by default. The fixed local HTTP endpoint does not authenticate which process answered, so the app labels its values unverified and hides them in Live. The panel does not provide spread quotes or change strike selection, risk checks, fills, or exits.

![Optional local panel with synthetic SPX and NDX spot, net GEX and positive and negative strikes](docs/local-gex.png)

**Already using your Market Data app for GEX?** The public terminal still requests SPXW chains and two-leg bid/ask quotes directly from Schwab. Connecting the panel does not share the dashboard’s authorization or supply those quotes. If the portal blocks another Market Data app, this panel alone will not resolve that limit. Do not copy OAuth token files between applications.

1. Install and run the dashboard on the **same computer** using its [setup instructions](https://github.com/adamk/foxchase-gex#readme). For a credential-free preview, run `python -m gex_client.synthetic_demo --port 8765` in its activated environment. Demo values appear only in Paper.
2. Confirm the dashboard opens at `http://127.0.0.1:8765`. To use real data, run the normal dashboard with its own authorized data connection. Keep thinkandwin’s regular market-data and trading sign-ins separate.
3. In thinkandwin, expand **Foxchase GEX · 0DTE** and enable **Connect to local foxchase-gex**. Collapse to pause requests or uncheck to disconnect. The checkbox is saved locally.

While expanded and visible, the panel requests `/api/gex/SPX` and `/api/gex/NDX` sequentially, then waits 30 seconds. **Refresh GEX** requests another check. The dashboard may fetch new option chains or return cached calculations. Only a random session ID and the requested index are supplied by the app. No account information, credentials or trades are shared.

**Top +GEX** and **Top −GEX** show the strikes with the largest positive and most negative exposure in Paper. Net GEX uses the dashboard’s scaled units. Computation time is Eastern and does not verify provider quote age. Calculations expire after 90 seconds or at the Eastern date change. If a row is unavailable, check that index in the local dashboard. Live remains usable while the unverified local values are hidden.

## Premium conditions

How much credit does a spread offer compared with the same five-minute window on recent trading days? In Paper or Live, open **Details** to choose **10pt** or **20pt** wings and **5Δ**, **10Δ** or **15Δ** short strikes. Both selections persist locally and leave the order ticket unchanged.

New profiles start at **10pt · 10Δ**. Existing profiles with saved settings or 20pt observations keep the 20pt view on upgrade. Their stored observations stay in the original database. A separate 10pt history builds alongside it.

![10pt meter with a rich bull put, thin bear call and normal iron condor](docs/premium-10.png)

*Illustration using synthetic quotes and 60 matching sessions. At 10Δ the 10pt bull put offers 1.20 points, above its 0.975 median. The condor offers 2.05 points at P52.*

<details>
<summary>Compare the 20pt view in a narrow window</summary>

<img width="366" src="docs/premium-20.png" alt="20pt wings at 10 delta on the same simulated chain shown in a narrow window">

The same simulated chain gives a 2.85-point condor at P38. A higher credit can rank lower against the wider spread’s own history.

</details>

**Premium conditions** shows one to five filled segments for very thin, thin, normal, rich and very rich credits. If fewer than 20 matching observations qualify, you see the credit alone. The table shows the short strike’s distance from spot in points. Hover over a vertical credit for the actual strikes and absolute delta.

Each width independently selects the OTM short closest to the target within two delta points, requiring a valid protective wing exactly that width away. Missing or zero-bid wings are ineligible. Ties favor the farther strike. Credits are short bid minus long ask before fees, in index points. A condor combines both sides at the selected delta from the same snapshot. Quotes must be under five seconds old and within 1,500 ms of each other. A dash means the required data or a positive credit was unavailable. Natural prices do not guarantee fills.

**P75** means a credit ranks at the 75th percentile. Equal credits count half toward the rank. Rounded ranks below 10 are very thin, 10–24 thin, 25–74 normal, 75–89 rich and 90–100 very rich. A high rank may reflect greater risk. The display has no role in order selection, sizing, authorization or exits.

### Building history

**No historical downloads or additional subscriptions are required.** With Schwab market data connected, fetch quotes and leave the app visible with Auto-refresh enabled during the hours you normally trade. The app evaluates all 18 combinations from each eligible full chain. It records the first eligible credit independently for each width, delta and strategy per five-minute Eastern window, even with the panel closed. Changing a selector uses the current snapshot without requesting quotes. Each rank and median requires at least 20 matching days from the preceding 60 full sessions, excluding today. Each condor uses its own historical sample. Shortened sessions show credits only by default. The app stores only the benchmark credits and their time windows in local IndexedDB, separate from trading journals. A new installation starts with empty history. Unobserved windows remain missing. Clearing site storage deletes history.

The meter reuses full chains. With the app visible and Auto-refresh enabled on the displayed desk, a successful ticket snapshot starts the meter even when collapsed. If only targeted quotes arrive, the meter requests a full chain initially and then at most once per 60 seconds during the trading session. It yields to in-flight desk requests and pauses during provider cooldowns and rate-limit recovery. Targeted responses cannot update the benchmark or reset its age.

The header shows time since the last usable full snapshot. At 120 seconds it marks the reading stale and mutes the meters. The last valid snapshot and its original time window remain visible until replaced or the session closes. The five-second and 1,500 ms checks still apply when measuring each new sample. No displayed benchmark can authorize a trade.

### Optional historical reference

Public releases include no historical data. A managed Mac build can include a separate read-only reference of sampled ThetaData credits. **Details** shows how many local Schwab observations qualify for each selection. Sampled comparisons show the ThetaData count, rank and median separately. Original quote age and synchronization cannot be verified from these minute samples. They never populate the Schwab database or participate in order decisions.

For each width, strategy, delta and five-minute window, the meter switches to Schwab history once it has 20 matching days. Until then, the reference needs 20 eligible days of its own, excluding any date with a local observation for that series. The app never pools the two distributions. Both use the preceding 60 full sessions. As the optional archive ages out, a meter may show credits only until it collects enough history.

On early closes with a reference installed, **Details** offers an experimental comparison to full sessions with the same time remaining. For example, 9:52 a.m. on a 1 p.m. close maps to the 12:50–12:54 p.m. window on a 4 p.m. close. Volatility and liquidity can differ. This comparison is off by default and resets each session.

### Schwab daily fill history

Version 5.60 accepts Schwab order timestamps with compact numeric offsets such as `+0000` alongside `+00:00` and `Z`. The ledger assigns fills to the Eastern trading date and totals the individual execution legs before calculating gross P&L. An empty positions list alone cannot establish the daily entry count or loss budget. If fill history is unavailable, check positions and order executions at Schwab and refresh the account.

### Trading single-leg SPXW options outside thinkandwin

After trading in thinkorswim on the linked Schwab account, use **Refresh account** in Live. The 5.62 ledger recognizes standalone buys to open and sells to close of same-day SPXW calls and puts. The **External long** label identifies the order shape. Schwab history does not establish which client submitted it. Manage those trades and their exits at Schwab. No local exit or spread journal is created for them.

Each filled opening order consumes one daily entry. The budget reserves the full remaining purchase cost and uses first-in, first-out (FIFO) execution prices for realized single-leg P&L before fees. Spread losses and single-leg losses count separately. A gain in one group cannot cover a loss in the other. Open contracts must match the independent account snapshot. A new spread cannot reuse a contract traded outright that day, even after the long is closed.

Working orders still block entries and can prevent protective exits. Avoid relying on local protection while a conflicting order is outstanding. Missing execution times, ambiguous fills, short sales, linked child fills, shared spread legs and unexplained positions can still block reconciliation. The ledger does not add support for SPY, other expirations or carried positions.

### Local account verification in managed macOS builds

In 5.63 the managed app writes one owner-only snapshot on a Schwab Live dashboard refresh, including a normal post-close refresh. It replaces `account-verification-v1/latest.json` inside the app's Application Support directory. Sign-in, forgetting the account and the start of another accepted refresh request invalidate the previous file on a best-effort basis. Readers must check the account binding, Eastern session date, timestamp and ledger completeness even if a file remains. A null ledger means reconciliation or export was unavailable. A valid empty ledger has an empty fill list.

The snapshot includes a daily account digest, counts, gross P&L, reserves, loss usage and ordered external fills with temporary contract and order numbers, signed quantities and costs in cents per contract. It omits credentials, balances, broker IDs and symbols. A local verifier can check saved estimates separately. Actual commissions charged require independent evidence. The app never reads the file for trading, adds no provider requests and grants no new control over orders or monitoring. Public builds do not write this file.

### Live quote priority and account refresh

In 5.59, active Schwab monitoring pauses automatic entry quotes, background premium scans and replacement reference polling. For protected verticals the position panel shows the monitor’s validated mark while the close form is shut. Opening the form requires an independent fresh quote. A displayed mark cannot authorize an exit.

A confirmed full close triggers a dashboard refresh in Live. If positions and fills disagree, up to two additional read-only checks run while the account is idle. Provider cooldowns can delay those checks. Editing the ticket, leaving Live or starting another monitor can stop the retries. Use **Refresh account** to check again. Review orders placed outside the app directly at Schwab. A dashboard refresh does not arm protective exits for an outside order.

### Managed quote authorization

The managed quote collector owns token renewal. The 5.58 collector policy starts renewal on the first regular check within 210 seconds of normal token expiry. The quote reader still stops accepting tokens with 90 seconds or less remaining. The collector update must be deployed separately. Installing the desktop app alone does not change that schedule.

If quote authorization is pending, check the position and working orders in Schwab. Local exits need fresh, synchronized quotes. Keep the app running. The monitor retries and clears the warning after a valid check. It cannot reconstruct a trigger missed during an outage.

## Checking for updates

**Managed macOS betas.** Install 5.56 normally to enable direct upgrades. A compatible publisher can then replace a pending beta with a newer signed release after verifying the direct upgrade from your installed build. For example, you can stay on 5.56 while 5.57 is pending and choose **Check for Updates** → **Update and Restart** when 5.58 is ready. Skipped versions require explicit confirmation. If the offer changes, check again. Existing Paper and Live restart restrictions still apply.

The publisher retains separate copies of the installed build and the displaced offer. A shared lock protects the signed bundle and signature during publication and installation. An interrupted publication blocks updates until the publisher verifies and restores the previous pair. This protocol applies only to the managed channel.

Install beta.12 manually if you have beta.4 or earlier. The Windows and macOS apps check the public GitHub releases API at launch. Beta builds include newer prereleases that have a package for your platform. The check sends no Schwab credentials, account data or positions.

Click the fox logo to see the installed version or select **Check for Updates**. Starting with beta.5, **Update and Restart** downloads a newer package, verifies its signature and version, installs it and relaunches the app. **View releases** opens the manual downloads. The ZIP is for manual Mac installation. The .tar.gz and .sig assets support in-app updates.

**Upgrading from beta.5 through beta.8?** Finish Paper positions and working orders before using the older updater. The new confirmation becomes available once beta.9 or later is installed.

Finish or cancel working Paper orders first. When multiple Paper records are present, archive completed simulations before updating. Do not open an older version against a multi-position journal. For a saved open Paper position, confirm **Restart with Paper position**. Monitoring pauses during restart. The app reloads the position and resumes checks automatically with fresh quotes on the same trading day. Triggers during the gap can be missed. Keep Live flat with no working orders or local exit monitoring. Check positions and working orders directly with Schwab. The updater checks local activity and the order journal. It cannot detect every order placed elsewhere. Restarting interrupts local monitoring.

<details>
<summary>Restart confirmation with an open Paper position</summary>

![beta.12 asking for confirmation before pausing Paper monitoring and restarting](docs/paper-restart.png)

*Simulated update prompt. Choose Done to keep monitoring without restarting.*

</details>

## Paper

Paper and the expanded Live entry ticket refresh quotes automatically while visible. Normally each request starts five seconds after the previous one finishes. The age indicator uses the older leg. Delta selects the initial strike and the pair stays fixed until you change the selection. Midpoint and Natural update automatically. Custom keeps your price. Live review pauses refresh until you edit, cancel or the review expires. Switching off entry refresh leaves active position monitoring running.

**Quote rate limits.** Entry tickets and the manual chain viewer share simultaneous chain requests. They discard the result after delivery. A rate limit pauses browsing for at least 60 seconds or a longer numeric Retry-After. An explicitly identified local cooldown uses its remaining seconds. Automatic entry refresh slows to ten seconds after a rate limit. Further refusals during recovery raise that interval to 20 and then 30 seconds. Five minutes after the last cooldown ends, normal polling resumes. Native market-data refusals also pause browsing and benchmark requests across a webview reload. The read-only benchmark also waits for the pause to end before it can start. Active two-contract monitoring keeps its own schedule and freshness requirements. A rate limit can still interrupt quote checks. Paper requires fresh quotes to simulate fills.

**Four-contract quotes.** Manual IC and reverse IC previews in Paper and Live wait for complete strikes and widths. After validating the contracts against the same-day SPXW chain, the app can request all four in one quote call. The status shows **Four contracts** for a targeted response. Delta and straddle selection still require the chain. The app uses the discovery snapshot for that poll and never follows a rejected four-contract request with a second chain request. Live order checks and protective monitors still validate independently.

The app shares simultaneous requests for the same set of strikes. An in-flight full chain can serve a narrower request. While other Paper positions need a shared snapshot, automatic entry previews can join that request. These changes reduce duplicate calls and data volume. Schwab can still limit requests, especially when several applications share market data.

**Paper vertical preview.** Bull puts and bear calls require both quotes to be under 8,000 ms old and no more than 5,000 ms apart when previewing or submitting a simulated limit. The last valid credit, risk estimates, summary and payoff remain visible for reference during quote gaps. The timestamp is Eastern. Review and entry stay disabled until a valid refresh. Changing the ticket clears the previous reference. Simulated fills and protective monitoring still require new quotes under 5,000 ms old and no more than 1,500 ms apart. Live rules are unchanged.

**Paper condor preview.** Each tick on the horizontal axis marks a strike. When quotes expire or the feed pauses, the chart turns gray and shows the last valid preview with its Eastern time and limit. For standard iron condors, the last automatic credit, risk estimates and summary stay visible in gray for reference. Review and entry are disabled until a valid snapshot arrives. A custom price remains your own input. Refreshing indicates a request in progress. A full-chain timestamp on Premium conditions is independent of the four-contract ticket. The ticket needs fresh prices to submit, and editing the ticket clears the old preview. If quotes disagree, the warning identifies the delayed leg and the time gap.

**Nearby OTM spreads** shows fresh out-of-the-money pairs at the selected width, with natural credit and closing debit. Selecting a pair previews its strikes without submitting an order. The ticket still checks risk limits. Paper uses DAY limits for new entries and debit limits for exits. Saved orders retain their existing terms.

To start fresh, open **Paper history → Reset Paper Account**, enter a positive starting balance and select **Confirm reset**. Close all Paper positions and finish or cancel working orders first. The app moves prior trades to **Previous Paper accounts** and clears Paper P&L, daily entry count and daily loss usage. Saved preferences and Live are unchanged. After a reset, use this same control to change the starting balance.

<details>
<summary>Reset a Paper account to $30,000</summary>

![Paper history showing a new starting balance of 30000 and the Confirm reset button](docs/paper-reset.png)

</details>

Use **Save Paper defaults** to remember risk limits, quantity, strategy, delta, fees and exit preferences on this device. Manual strikes and prices are excluded. Link the daily budget to the per-trade cap to enter one amount, or set separate limits. A trade must fit the remaining daily budget after losses.

The expiration chart shows theoretical P&L before fees. A blocked quote can still show a hypothetical payoff. Paper warns when the selected trigger price is near or above the proposed stop. A stop can trigger on the final entry fill, with a simulated exit fill on a later eligible quote. The position view separates the trigger, current debit and average exit fill.

1. Complete the [market data setup](#schwab-api-setup), open **Paper**, set your daily loss and entry limits, and wait for quotes or select **Fetch quotes** for an immediate snapshot.
2. Choose a strategy, width, short delta (or manual strike), and spread count. **Max spreads per fill** in Paper execution & fees caps simulated fills per fresh quote pair.
3. Choose **Midpoint** (default), **Natural**, or **Custom**. Only Custom requires typing a limit. For example, 0.70 requires at least $70 per spread before fees.
4. Set your loss cap and exits. A 60% capture target aims to keep 60% of the opening credit before fees. A 2× credit stop sets the trigger and closing limit at twice the credit. In Paper, set capture to 0 for manual exits, 1–99 for a target and stop, or 100 to hold until expiration with only the stop active. You can also change this through **Edit SL / TP**.
5. Select **Review paper order**, check the limit and maximum loss, then **Simulate entry**. Active Paper orders refresh on either tab. If the natural credit stays below your limit, the entry stays unfilled.

For a working Paper limit, compare the natural price after any simulated slippage with the working limit. For a vertical entry, the natural credit equals the short bid minus the long ask. **Copy price** puts a rounded price in the field when the price misses your limit and an eligible tick is available. Review the change, select **Replace paper limit** and verify the working limit. A lower entry credit increases maximum loss. Replacements still require fresh quotes and pass through risk checks. A later quote can move away before any fill.

Paper reads real same-day quotes and keeps a separate local simulation journal. Open Paper orders continue receiving quotes on Live. Switching tabs clears unsubmitted reviews and leaves both monitors independent. Existing Live monitoring continues. Each newer synchronized pair can fill up to the simulated batch size at natural prices. Displayed size on either leg can reduce the fill cap. Missing size uses the configured cap. Queue position and broker acceptance are unknown. A stop starts a limit order that may remain unfilled. Archive after the session does not assume settlement.

New vertical tickets use 10 points. Live and Paper use an editable illustrative $0.65 per contract per side, four charges per round trip per spread. In the Schwab Live ticket, enter your negotiated commission and estimated other fees separately, then select **Save Live costs**. Both amounts are per contract per side. The app remembers them for this account on this device. Other fees default to zero. For example, $0.45 commission with zero additional fees estimates $1.80 round trip for one vertical. Paper defaults are saved separately. Net scenarios assume execution at the stated prices. Entry slippage compares the limit to the preview midpoint and is already reflected in the limit. New tickets reserve estimated round-trip fees.

### SPXW iron condors in Paper

Choose **Iron condor** for a net credit or **Reverse iron condor** for a net debit. Both use four equal quantities with the same PM expiration today. The conventional trade sells the inner put and call and buys the outer wings. Reverse flips all four legs. See [Live condors](#live-condors) for the differences when trading real orders.

1. Pick the inner put and call manually, by absolute delta in percentage points, or by multiples of the nearest ATM straddle midpoint. For example, enter 3 on each side for a three-straddle distance. This is a pricing proxy. It carries no probability guarantee. Delta selection allows a tolerance of half the requested delta up to three percentage points. Distance selection rounds outward to available strikes.
2. Set independent put and call widths. Check the four strikes and expiration payoff. Gross maximum loss per package is the wider width less credit for a conventional condor, or the debit for a reverse. Multiply points by $100. The risk check also reserves round-trip charges for four contracts each way. A condor shares the Paper balance, single active ticket, daily budget, entry count and journal with verticals.
3. Choose natural, midpoint or custom DAY pricing. Review the combined limit and **Simulate entry**. Fills require a new quote on every leg, at most the configured batch size and any smaller displayed size. See the execution details for fees and adverse slippage versus the contemporaneous midpoint.
4. Optionally enter absolute package target and stop prices in points. For a credit entry, set a lower target debit and higher stop debit. For a debit entry, set a higher target credit and lower stop credit. The optional conventional **Either side stop** watches the natural debit of each vertical and closes the entire condor. Change an open plan under **Edit condor exits**.
5. The default timed exit is 20 minutes before the scheduled close. Choose **Hold through expiration** to disable the timer. Stops take priority. Target and stop levels become limits. Side and timed exits use the current package price rounded outward to a nickel within the width. A trigger always waits for another eligible snapshot to fill. Manual closing disables automatic exits for the remaining packages. Entry remainders pause exits until filled or canceled.

Paper condor checks normally use one four-contract or chain snapshot every five seconds plus request time, subject to provider cooldowns. Active checks reject requests taking four seconds or more. Standard Paper iron condors require all four quotes to be under 8,000 ms old and no more than 5,000 ms apart for previews, simulated fills and exits. Live, reverse iron condors, the ATM selection pair and the premium panel still require quotes under 5,000 ms old and no more than 1,500 ms apart. The wider Paper window can allow simulated prices and fills that Live would reject. Missing wings, zero bids, stale markets and nonpositive combined bids can prevent entries and exits. There is no simulated legging or market fallback. Remaining packages use the same expiration settlement process as verticals. Fill simulation cannot establish broker execution quality or strategy profitability.

### Managing multiple positions

Keep up to five same-day SPXW strategies open. Use **New position** in Paper or the Live entry ticket for another vertical, iron condor or reverse iron condor. Wait until the previous entry has filled or its unfilled remainder has been canceled and reconciled. Select any position to see its own strikes, size, P&L and exit controls. Selecting a different position leaves other monitors running.

- **Adding contracts.** Select **Add to position** and enter the additional quantity. All legs, directions and the expiration must match. Each filled addition counts once toward the daily entry limit. Fills update a single weighted average and remaining quantity. A position can contain up to 30 spreads or packages. A partial overlap, opposing direction, or addition after a partial close is blocked.
- **Exit rules on a scale-in.** Use **Add to position** to inherit existing rules. Edit the open position first to change them. Manual positions stay manual. Each confirmed fill updates the combined quantity and weighted average using actual execution prices. Vertical percentage targets and stop multiples use that average, including nickel rounding. A relative stop buffer follows the stop. Explicit maximum debits and scheduled caps stay fixed. Older Live journals with an unspecified buffer keep any maximum above the trigger as a fixed ceiling. Iron condors and reverse iron condors retain their absolute package levels, any applicable wing stop, and schedule. All exits cover only the confirmed remaining quantity.
- **Example.** Two spreads at 1.00 plus one fill at 1.40 average 1.1333 points. With 50% capture, a 2× stop and a 0.10 buffer, the combined three-spread plan targets 0.55, triggers at 2.30 and limits the closing debit to 2.40. An unfilled fourth spread contributes nothing to that average.
- **Working additions.** Paper checks existing exits before simulating an add. A trigger cancels the simulated remainder and starts a close that needs a subsequent eligible quote. Live asks for a separate confirmation beginning with `ADD AUTO` to authorize the larger plan and cancellation of the unfilled add if an exit triggers. The app journals the request before sending it once, waits for a final broker status, includes any late fills, then checks the trigger again with fresh quotes before closing. If the trigger clears, monitoring continues. Canceling with no fills restores the original plan. To change a protected add limit, cancel it, wait for reconciliation and review a new add.
- **Monitoring limits.** The app needs to stay running, connected and awake. An unresolved cancellation can delay a close. Stale quotes, missing acknowledgements, inconsistent executions or fills incompatible with the saved limits can pause local exits. Check Schwab immediately if the monitor warns you. Closing limits may go unfilled.
- **Risk.** Open positions reserve their remaining contractual loss. Realized losses further reduce the budget. Gains do not expand it. The per-trade cap applies to the combined position on an add. The daily entry count is separate from the five-position limit. Live still requires sufficient [Live buying power](docs/options-buying-power.md), equity and complete account checks.
- **Paper.** The active ticket and other positions are saved together. Unselected positions share a snapshot about every five seconds plus request time, subject to rate limits. Each uses its own freshness and fill checks. Select an expired position to check settlement or use manual fallback. Archive each completed simulation once. Paper equity is unavailable while any open mark is missing.
- **Live.** The top status area shows each local monitor separately. Pending entries, closing orders and exit plans are tracked in independent encrypted journal entries. Each authorized exit uses a fresh account check and the confirmed remaining size. An exact, tracked order on disjoint legs can coexist with another position’s protective exit. An unmatched position or incomplete order data can interrupt monitoring. Keep the app awake and check the status of every position. The combined open P&L shown at refresh is Schwab’s snapshot. Individual quote-based marks may differ.

### Vertical execution differences

Paper uses the same quote filters and 1:1 SPXW vertical convention as Live. One point is $100 per spread. A midpoint is a proposed limit only. New fills require newer quotes on both legs after the minimum latency. Positive slippage worsens the natural price. The simulator does not reproduce complex-book price improvement, queue priority or exchange cancellation races. Set the Paper daily loss budget and entry limit before review. Paper accepts DAY limits for 1–30 equal-leg verticals, with one working entry at a time. The daily budget uses gross loss before fees and gains never increase it. Filled entries count once, including canceled partial fills. Limits persist on submission. New Paper orders use limit prices for entry and exit. Paper cannot send broker orders. Existing simulations retain their original terms.

For an open spread, expand **Edit SL / TP**, review the target, stop and limit, then save. A capture of 0 turns off both automatic exits. Saved changes apply on the next eligible quote. In Live, use **Set SL / TP** or **Edit SL / TP** and check the confirmation box and submit the plan. The current plan remains active until the replacement passes validation.

Paper targets use the natural closing debit. New Paper stops default to midpoint. You can select two consecutive midpoint checks or natural debit at entry. Older orders without a trigger setting keep natural debit. Simulated fills still use natural prices. The target rounds to the nearest positive 0.05-point debit below the average credit (ties round up) and the stop rounds up to a nickel. The stop submits a simulated debit limit on a later sample. A gap past the maximum can leave the order open. A manual close disables automatic exits for the remaining quantity. The app must stay open and awake. Paper resumes from the last committed quote pair after restart and cannot reconstruct missed trades.

### Paper expiration settlement

At the scheduled SPXW expiration close, Paper stops quote checks and looks up the expiration date in [Cboe’s daily SPX history](https://cdn-api.cboe.com/api/global/us_indices/daily_prices/SPX_History.csv). The desktop app downloads the same public CSV for everyone. It sends no account credentials, trade details or requested date to Cboe. This works in both build profiles without a Schwab session.

The daily close may appear hours later. Until the date is published, the remaining spreads stay pending. Paper retries after 5, 10 and 15 minutes, then every 30 minutes while running. Reopening the app resumes the lookup. Paper never substitutes an intraday quote, another date, an AM settlement value or the payoff chart. Automatic lookup covers matching SPXW verticals on supported exchange calendar dates.

Once a valid level arrives, Paper settles the remaining quantity at intrinsic value and updates realized P&L, equity and estimated buying power. **Archive simulation** moves the result to Paper history. To settle manually, enter the published SPX closing level for that expiration under **Final SPX level** and choose **Record simulated settlement**. Manual settlement is final. A later lookup cannot overwrite it. If the session calendar is unavailable, manual settlement opens the next ET date. Cash posting dates, holidays and exercise fees are not modeled.

The separate Paper ledger starts at $100,000 unless changed. Settings persist with the submitted ticket. Earlier history stays intact and does not seed balances. Equity includes current marks and modeled fees. Estimated buying power reserves open spread risk plus pending entry risk. Live shows the broker account values and estimates gross position results. This model cannot reproduce account-specific margin or broker settlement.

The [Schwab individual pricing guide](https://www.schwab.com/legal/schwab-pricing-guide-for-individual-investors) lists $0.65 per online contract and a buy-to-close waiver at $0.05 or below. Paper applies that waiver to the qualifying short leg at its modeled execution price. Additional exchange, regulatory and sell-side costs default to zero until entered from account confirmations. They round to cents per component per paired fill. Preview costs assume both legs pay commission. Schwab can vary its industry fee. Estimates do not establish actual charges.

### Existing data

Paper continues the former Shadow journal in place. **Earlier paper journal** appears for saved desk positions and history. Under **Option chain**, use **Fetch snapshot** to evaluate an earlier spread against its original exit rules, simulate its close, or record settlement after expiration day. Closed desk trades retain their chart, totals and CSV export. New orders use the Paper ticket only.

Keep one window per journal. Local web storage is unencrypted and specific to the installation. Clearing app data can lose history. The application identifier, storage keys, executable and credential namespaces retain their historical names for compatibility.

Synthetic Practice and the former desk ticket are test fixtures under `tests/fixtures`. Run `node --test tests/*.mjs` for offline tests. [Offline replay](ui/replay.html) uses synthetic prices, a separate journal and no credentials.

## Schwab API setup

For Paper quotes complete steps 1–3. Only **Live** needs step 4.

### 1. Create a Market Data app

1. Register or sign in at the [Schwab Developer Portal](https://developer.schwab.com/) and choose [Trader API – Individual](https://developer.schwab.com/products/trader-api--individual).
2. Open **Dashboard → Create App**. Select **Market Data Production** and name the app something recognizable such as `thinkandwin Quotes`.
3. Enter exactly `https://127.0.0.1:8182` for the callback URL. Include the port. Submit the app and wait for **Ready For Use**.
4. Open the app details to find the **Client ID** (App Key) and **Client Secret** (App Secret). Keep credentials, tokens and redirect URLs out of source files, screenshots and issues.

### 2. Launch the desktop app

Follow the [Linux](#run-on-linux), [Windows](#run-on-windows) or [macOS](#run-on-macos) instructions below. Open **Paper → Connection details → Connect to Schwab** and enter the Market Data client ID and secret. Leave both blank on subsequent sign-ins. The app saves them on this computer when you start sign-in.

Existing users can still supply `THINKANDWIN_APP_KEY` and `THINKANDWIN_APP_SECRET` in the app process environment. Saved settings take priority. The app does not load a `.env` file.

### 3. Sign in and verify quotes

1. In **Paper → Connection details → Connect to Schwab**, choose **Open Schwab sign-in**. Sign in and authorize access in the browser.
2. A connection error at the callback address is expected because the app has no local web server. Copy the **entire redirected URL**, including everything after the question mark.
3. Within five minutes of starting sign-in, paste it into the masked field in thinkandwin, choose **Complete sign-in**, and clear your clipboard. If it expires, start again.
4. During market hours, open **Option chain** and select **Fetch snapshot**. Look for a contract count and timestamp before simulating a trade.

OAuth tokens are stored per client ID. Linux uses the desktop Secret Service keyring. macOS uses Keychain. Windows uses current-user DPAPI encryption under `%LOCALAPPDATA%\app.thinkandwin.desktop\secure`. A snapshot request refreshes the access token when fewer than 90 seconds remain. Refresh is only attempted during a data request, including optional polling. Sign in again if refresh authorization expires. **Forget market sign-in** removes the saved Market Data application settings and its local tokens. Revoke authorization separately at Schwab if needed.

**Back at the Schwab login screen after linking an account?** Check the address bar. If it is still on Schwab, the expected redirect has not reached the address bar. Verify the callback including port 8182 and the app’s Ready For Use status. Close old login tabs and start one fresh sign-in from thinkandwin using the correct app. Only paste the full local redirect into the matching field in thinkandwin. Never post the URL or a screenshot of it. For troubleshooting, report only your OS, browser and whether you reached the loopback address.

### 4. Optional account access for Live

**Live can submit real orders.** Leave account access disconnected for simulation only.

1. Create a separate **Accounts and Trading Production** app with the same callback URL. Keep Market Data on the first app. Wait for **Ready For Use**.
2. In **Live → Schwab account**, enter the second app’s client ID and secret. Select **Save & sign in** and authorize the intended account at Schwab.
3. Copy the full redirect URL as in step 3, paste it into the account sign-in field, select **Complete & check**, and clear your clipboard.
4. Choose **Check linked accounts**. Verify the account suffix in **Live** and configure daily limits before reviewing an order. Account credentials and tokens are stored separately from market data credentials.

## Live trading on desktop

### Live risk controls

![Live risk settings with a demo account, daily loss budget, per-trade cap and entry limit](docs/live-risk-settings.png)

*Demo account with sample limits. The optional [buying power fallback](docs/options-buying-power.md) is enabled here. Schwab’s non-marginable buying power can differ from options buying power.*

Set a daily loss budget in dollars and a maximum count of filled opening orders in Live → Risk Settings. Limits are stored locally for this operating system user. Both are initially unset. Entry reviews may be previewed but cannot be confirmed without saved limits.

The app uses verified SPXW vertical, iron condor and standalone long option fills expiring on the current Eastern date in the linked account. One opening order counts once regardless of quantity. The remaining budget deducts realized losses before fees and remaining contractual exposure. Realized gains never increase it. New entries and opening replacements must fit the entire maximum loss of all spreads in that budget and the ticket cap. Missing or inconsistent fills can block entries. Other products, fees and overnight exposure are outside this calculation. This entry check cannot guarantee a maximum account loss.

Pause new entries blocks subsequent entries and opening replacements. It does not stop a request already in flight, cancel working orders, liquidate positions or disarm previously authorized exits. The cancellation and close shortcuts open the existing confirmation controls. To resume, type RESUME in Risk Settings and save.

### Arm live entries

Open **New SPXW spread**, type `SEND` followed by a space and the displayed account suffix, then select **Arm live entries**. This sends no order. For each vertical, condor or addition, select **Review order**, verify the size, strikes, price, maximum loss and exit plan, then click the real order button. Each review expires and can be used only once.

Refreshing the same account preserves arming. **Lock entries**, leaving Live, changing the account or sign-in, restarting the app or reaching a new Eastern date clears it. Locking entries leaves working orders and authorized exit monitors active. Closing, cancellation and exit changes use a confirmation checkbox and a separate action button even while entries are locked. Limit replacements and resuming paused trading retain their typed checks.

### Live condors

**Live sends real orders.** New Live condors default to manual exits. To authorize local automation, select **After fill → Automatic condor exits** and review the package prices and time. Existing manual trades stay manual. The app must be running, connected and awake. Check Schwab directly if orders, fills or positions are uncertain. Live never uses Paper settlement.

Under **Live → New SPXW spread**, select **Iron condor** (credit) or **Reverse iron condor** (debit). Choose the inner strikes manually, by absolute delta or by ATM straddle multiple, and set both wing widths. Check the actual four symbols. Missing distant wings or a zero bid can make a package unavailable. Only same-day PM SPXW contracts on a known session are supported.

- Review displays one DAY limit for 1–30 equal-ratio packages. The per-trade cap, remaining daily budget, equity and [Live buying power](docs/options-buying-power.md) must cover maximum loss plus estimated round-trip fees. One package incurs eight contract sides for a round trip. Entry pauses, disclosures and position reconciliation apply.
- Review and Send independently check the account and all four legs. The app rejects stale or unsynchronized quotes. Select **Send real order** only after verifying the symbols, directions, size and net price. Acknowledgment alone does not establish a fill.
- The review identifies any automatic exits. The app saves the reviewed plan with the entry. For a new position, monitoring starts after the broker confirms the complete entry or a terminal cancellation of the remainder with balanced fills. A missing acknowledgment disables automatic arming for that order. Use **Set automatic exits** or **Edit automatic exits** on a verified open position to confirm a plan for the remaining quantity. Disarming does not cancel a working order.
- After a confirmed fill, **Close condor** uses a single inverse DAY limit for all four legs. Choose the package count and maximum debit (conventional) or minimum credit (reverse). The confirmation binds the strategy, account suffix, quantity and price. Gross P&L excludes fees.
- Cancel a working remainder and verify its final status before further action. Condor limit replacement is unavailable. The app requires consistent execution and position quantities on all four legs. If the broker returns an unfamiliar strategy classification, unbalanced fills or conflicting records, verify and manage exposure directly at Schwab. An ambiguous submission is never automatically retried.

#### Live condor exit rules

| Trigger | Iron condor | Reverse iron condor |
| --- | --- | --- |
| Package stop | Closing debit at or above stop | Closing credit at or below stop |
| Either side stop | Either vertical’s closing debit at or above the threshold | Unavailable |
| Target | Closing debit at or below target | Closing credit at or above target |
| Scheduled exit | 30, 20, 15 or 10 minutes before close, or hold | Same |

Enter absolute prices in points in 0.05 increments below the wider wing. The default timer when enabling automation is 20 minutes before the scheduled close. Hold disables the timer while leaving entered targets and stops active. Triggers run in table order. The package stop and target use their stated limits. Side and timed exits round the fresh natural price up for a debit or down for a credit, bounded between 0.05 and one nickel below the wider wing.

The local monitor checks all four quotes together, waits two seconds between checks and honors provider cooldowns. Each trigger requires another account, position, order and quote check. Stale or missing legs suspend decisions. A changed account or unconfirmed position can stop monitoring. On restart, the journal must reconcile with Schwab before an authorized monitor resumes.

**One four-leg DAY limit closes the full remaining quantity.** This is a local trigger. A gap through the stop can leave the order unfilled. There is no market fallback, repricing or automatic resubmission. A manual submission replaces local monitoring. After a canceled or partially filled close, verify remaining exposure at Schwab and explicitly authorize new exits once reconciled.

Live condor support is experimental. Offline fixtures test the single-order format and reconciliation. Broker acceptance and reporting can vary, including for asymmetric wings. No fallback sends separate legs.

### Live ticket

Live → New SPXW spread with Bull put or Bear call uses 1–30 spreads of the same vertical, one DAY net-credit limit, and a per-trade limit including estimated fees. New Live verticals default to **Capture 60%** and a **2× credit** stop with a limit order. Choose **After fill → Manual exits** to opt out for that ticket. A fresh account ticket restores the defaults. Automatic exits run locally after a confirmed fill and require the app awake and connected. A stop limit may go unfilled. Set the short strike manually or use absolute delta in percentage points. Review refreshes the account and quotes. Review alone sends no order. A funded account with reconciled positions and no detected working orders can proceed by clicking **Send real order** after arming and reviewing. Reviews expire 15 seconds after the older quote. New entries wait for outstanding orders to resolve. New attempts require a reconciled account. The app never automatically resends an order. The weekday time check does not model holidays or early closes. Account snapshots and recent orders cannot guarantee eligibility or exclude older orders.

Minimum credit is the minimum acceptable opening premium per spread in points, before fees. The natural price uses the short bid minus the long ask. Live and Shadow default to Midpoint. Midpoint and Natural round up to 0.05-point increments. Custom requires a limit in those increments. Check total credit before fees. Shadow simulates fills at natural prices, so a midpoint order may remain open.

### Live positions

Each selected same-day SPXW vertical gets a Live panel with a quote-based closing debit, estimated gross P&L and premium captured. Quotes refresh about every ten seconds while visible. Refresh the account after any external trades. The natural debit is the short ask less the long bid. Use natural rounds the debit limit up to the next nickel if necessary.

In **Live → Close spread**, choose how many whole spreads to close. The default is the full open quantity. Check the limit, cost and projected remaining quantity. For multi-spread positions, the confirmation includes the account suffix, quantity and maximum debit. Editing size or price resets confirmation.

**Submitting any close turns off local exits for the entire position.** While the order is working, monitor its fills or request cancellation. Cancellation can race additional fills. The app checks both execution legs and current positions before enabling a new close. A confirmed remainder shows the original weighted entry credit, estimated realized gross P&L and open gross P&L. Re-arm exits explicitly for the remaining size if desired. There is no automatic retry. If history is ambiguous, the legs disagree or an order remains unresolved, verify and manage the position at Schwab. Use Update exits to change an active plan without disarming first. The old plan remains active until the replacement passes validation. Monitor status follows the submitted order ID every five seconds while running. An acknowledgement alone does not establish a fill. If canceled, rejected, unconfirmed or interrupted by quitting, verify exposure directly at Schwab.

### Vertical entry pricing

Paper and Schwab Live start with **Midpoint**, rounded up to the next valid nickel. **Mid − 0.05** and **Mid − 0.10** subtract one or two nickels from that displayed limit, stopping at the rounded natural credit. For a 1.40 bid and 1.55 ask, the three limits are 1.50, 1.45 and 1.40. On four spreads each nickel changes total credit by $20 before fees. **Natural** uses the short bid minus the long ask, rounded up. **Custom** lets you enter your own valid credit. These choices do not change the stop buffer or automatically reprice a working order.

### Live order management

Each monitored position has a separate encrypted journal recording the outstanding operation before submission and storing authorized exit settings. Only one app process may manage orders per desktop user. Reopening the app checks the journal against Schwab. A verified matching position can resume previously authorized same-day exits and submit a closing order without another prompt. No monitoring runs while the app is closed. Check the status banner after restarting and use Refresh account to retry a failed read.

Replace limit is available for a tracked, unfilled, editable working vertical except a protected scale-in. Use **Refresh & Recheck** to refresh the account and spread quote in place. The editor starts at the working limit. Use the ±0.05 or ±0.10 buttons or enter a new price, then select **Review replacement**. Verify the account, order ID, quantity, new price and total credit or debit before fees. **Confirm real replacement** submits the request. Only the limit changes. Editing the price or refreshing clears confirmation. A refresh restores your draft only for the same unchanged eligible order and account. The editor shows order age when available and the dollar change from the working limit. While open and visible, it normally refreshes indicative spread bid, midpoint and ask every five seconds, respecting quote cooldowns. Quotes never move the draft or submit a replacement. They expire after five seconds and cannot extend the opening funds check. Entry replacements preserve the original loss cap. Schwab may fill the original before processing the replacement. The app requires the original to show replaced without execution and tracks the new ID. Working partial entries block exits for that position until the remainder fills or cancellation is confirmed. After cancellation, a verified matching pair can use previously authorized exits for the final filled quantity at its weighted average credit. Working closes, ambiguous executions and unresolved responses block new entries. Missing acknowledgements can be matched only to a unique recent order with matching details. Such matches do not automatically arm exits. An unresolved DAY order can remain locked until a later day with a confirmed flat account.

For a canceled new vertical entry, use **Refresh account** to retry reconciliation. If a zero-fill cancellation is still tracked, **Verify & Reconcile** appears above the Live ticket. Wait for active recovery to finish. This manual check requires a complete, flat account with no working orders. It reads fresh broker records and can clear only the matching local entry. It cannot cancel, replace or resubmit orders, change an exit plan, or resolve a partial fill, scale-in, replacement or condor. If verification fails, check Schwab and keep the journal intact. The monitor checks the saved order against Schwab order history and individual order details. Both must confirm cancellation with zero fills, with no conflicting activity, matching position or overlapping working order. Explicit cancellation records with both leg quantities at zero can pass this check. Schwab may also report the full quantity canceled on both legs. For that case, both records must be identical and show a single cancellation, zero fills, zero remaining, matching leg IDs and quantities, and explicit zero prices. The account must be flat with no working orders. Conflicting evidence keeps the lock in place. An empty positions panel alone cannot release the lock. Recovery never resubmits the order.

Refresh Live to see eligible standalone orders flagged cancelable by Schwab. Check the box for the order ID and request cancellation. Fills can race cancellation. Check the final status and any partial fills at Schwab.

New vertical entries default to 60% capture and a 2× credit stop, with manual exits available. The ticket prefills the midpoint rounded up to a nickel and previews gross profit, loss and maximum return on risk. Choose a capture percentage and stop multiple before review to authorize one local closing limit. The app checks the acknowledged order ID for a fill every five seconds while running. It requires matching positions, order ID, legs and actual fill credit before arming. Missing order IDs, unverified fills or account errors can leave the position unmanaged. Limit uses the actual credit trigger rounded up to a nickel. Buffered Limit adds the authorized debit allowance. The target rounds to the nearest positive 0.05-point debit below the average credit (ties round up). Estimated P&L during monitoring uses the natural closing debit before fees. Stopping fill monitoring does not cancel the entry.

Alternatively, after a fill, refresh and separately arm one confirmed same-day SPXW vertical. Automatic closes use the full confirmed remaining quantity. The app requires two matching legs and a reconciled set of fills with leg execution prices. Conflicting working orders or incomplete order data block arming. The target uses gross premium captured, rounded to the nearest valid nickel debit. The stop uses a multiple of the actual entry credit rounded up to a nickel. Check the maximum stop debit before arming. For a 0.70 credit at 50% and 2×, the trigger levels are 0.35 and 1.40.

Monitoring runs locally across tabs. Keep the computer awake and the app running. It samples short ask minus long bid every two seconds plus request time. Missing, delayed, zero-bid or stale quotes can prevent detection. After a trigger, the app rechecks the account, position and quote before attempting one DAY net-debit limit. A stop can be skipped between samples or remain unfilled beyond the cap. Neither a submission acknowledgement nor the displayed loss at the limit guarantees a fill. Confirm fills directly at Schwab. A submitted close ends the plan even if the order is later canceled. Disarming does not cancel submitted orders. Quitting pauses monitoring until restart. Session end, sign-in changes or failed account checks can end monitoring. Do not manage the same position concurrently elsewhere.

## Run on Linux

Experimental x86-64 desktop support. Start in Paper. The Linux build includes the shared Schwab sign-in, Paper and Live features, quote monitoring, analytics and optional local GEX panel. It has not been validated with real orders.

Install stable Rust with Cargo and the [Tauri Linux prerequisites](https://v2.tauri.app/start/prerequisites/). For Ubuntu 24.04 or Debian 13, from a graphical desktop session with a default browser and an unlocked Secret Service keyring, run the following from the repository root. If your desktop already provides Secret Service, use that provider in place of GNOME Keyring.

```bash
sudo apt update
sudo apt install build-essential pkg-config curl wget file libwebkit2gtk-4.1-dev \
  libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev libdbus-1-dev \
  xdg-utils gnome-keyring
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo run --locked --manifest-path src-tauri/Cargo.toml
```

Sign in using the [Schwab API setup](#schwab-api-setup) above. If secure storage is unavailable, check your desktop keyring and session D-Bus. There is no plaintext fallback. Unset any old `THINKANDWIN_MARKET_TOKEN` before using browser sign-in. That developer override takes priority for market data and cannot authorize account access.

The keyring stores credentials, Live settings and the outstanding order journal. The Live lock and execution analytics use `~/.local/state/app.thinkandwin.desktop`. Use one desktop and one user session for Live management. Recovery and exits do not move between computers.

**Packaging and updates.** With Node.js 22+ and npm installed, run `npx --yes @tauri-apps/cli@2 build --bundles appimage -- --locked`. Look under `src-tauri/target/release/bundle/appimage/`. Linux updates are manual. Finish active monitoring and verify orders and positions before closing the app to update. Never run as root.

## Run on Windows

**Windows 10 or 11, x64.** [Download the installer](https://github.com/adamk/thinkandwin/releases/download/v0.1.0-beta.12/thinkandwin-windows-x64-setup.exe) and run the setup executable. The development installer is unsigned. If Windows blocks it, use the source build below. Start with Paper. Neither the installer test nor simulated fills validate real broker execution.

The Windows app includes the same Paper, Live, risk limits, order management and local exits as the Mac build. **Use only one computer at a time for live management.** Positions are held at Schwab, but journals, pending actions, daily limits and exit monitoring are local. They do not sync across machines. Check open orders and disarm local exits on the original computer before switching. Never assume that sleep, logout, or switching computers cancels an order.

### Build from source on Windows

Install the [Tauri Windows prerequisites](https://v2.tauri.app/start/prerequisites/), including Visual Studio C++ Build Tools with Desktop development with C++, the Windows SDK, WebView2, stable Rust for x64 MSVC and Node.js 22+. In PowerShell at the repository root run

```powershell
node --test (Get-ChildItem tests/*.mjs).FullName
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo run --locked --manifest-path src-tauri/Cargo.toml
```

After closing the app, run `npx --yes @tauri-apps/cli@2 build --bundles nsis -- --locked` to create the installer under `src-tauri/target/release/bundle/nsis/`.

## Run on macOS

**Apple Silicon.** [Download the macOS ZIP](https://github.com/adamk/thinkandwin/releases/download/v0.1.0-beta.12/thinkandwin-macos-arm64.zip), extract it and move the extracted app to Applications. The app is ad hoc signed and has not been notarized by Apple.

To build from source, install [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) including Xcode command line tools and stable Rust. From the repository root run

```sh
cargo test --manifest-path src-tauri/Cargo.toml
cargo run --manifest-path src-tauri/Cargo.toml
```

The static interface is embedded at build time. Run the interface test separately with Node 20 or newer using `node --test tests/*.mjs`. It uses a mock Tauri bridge. No frontend package install is needed. The first Cargo build needs network access. The repository includes Cargo.lock for reproducible dependency resolution.

## Contributing

Keep calculations in src-tauri/src/risk.rs and add regression tests for boundary cases. Use synthetic fixtures only. Keep private data, brokerage credentials and account exports out of issues and commits. Before any live integration, validate contract metadata, session hours, quotes and order reconciliation independently.

MIT licensed. Independent project with no broker affiliation.

## Market data notes

Native sign-in is available on Linux, Windows and macOS. Other platforms only support the developer-provided `THINKANDWIN_MARKET_TOKEN` process variable for snapshots. The callback and provider-specific fields still need verification with an approved app.

On **Paper**, click **Fetch quotes**. Each click requests the current Eastern date from the fixed Schwab market-data chains endpoint. The snapshot command only requests market data.  The Rust command returns only normalized quotes to the webview. Paper fills remain simulated.

The parser expects explicit undelayed status, PM settlement, standard whole-point SPXW strikes, matching OCC dates, zero DTE and recent millisecond quote timestamps. It omits zero bids and expires rows after 60 seconds. This is a display filter, not an execution-quality check. The response shape has only been tested against synthetic fixtures. A missing field may cause a valid quote to be omitted.

### Ticket risk and monitoring

**Entries today (ET)** counts each filled opening order once, including partial fills. The daily loss bar shows how much of the saved budget is used and how much remains. It uses realized P&L before fees. Gains can offset losses within the same group up to the original budget.

Paper updates after each close, including partial closes. On Live, select **Refresh account** to update the figures from Schwab. The bar appears when the same-day SPXW fill history is complete and shows no open exposure. An unavailable budget does not imply zero losses.

Risk Settings keeps Paper and Live independent. The ticket sizes a new spread against the per-trade cap, remaining daily loss budget, available funds and 30-spread ceiling. Live also checks account equity. Daily history remains gross. New tickets reserve estimated round-trip costs, including both legs. Estimates assume a fill at the displayed credit and no fee waiver. Paper market entries reserve full width. Actual costs can differ with partial fills.

Local stops require the app awake and connected. Snapshot checks wait two seconds after each request, with stale or unsynchronized legs blocking execution. Account checks and a fresh trigger confirmation add latency. The interval is not a guaranteed response time. Gaps can leave either limit unfilled. Buffered Limit allows a worse debit without moving the trigger. No broker-hosted protection or streaming entitlement is assumed.

### Local quote monitoring

Discovery and order review still use the same-day SPXW chain. After a restart the app revalidates contract identities from the chain. Normal active checks request the two contracts together. The metadata cache holds no prices. Missing, crossed, delayed, mismatched or incomplete pairs suspend checks. No stale-price fallback is allowed.

For active monitoring both legs must be under 5 seconds old, no more than 1.5 seconds apart and never future-dated. The 4-second quote request budget rejects late results. The 15-second ticket review window and brokerage transaction timeouts remain separate. These conservative monitoring thresholds can pause checks on quiet contracts. They are policy choices, not market-data guarantees.

The monitor sleeps 2 seconds after a cycle. Request latency covers the quote path, including local processing. Quote age is measured from the older source timestamp. Neither measures time from an unseen market move. Detection also depends on feed delay, sampling phase, scheduling, and periodic reconciliation. After detection the app rechecks the account and both quotes before one authorized submission. Fill timing is separate. The position mark refreshes independently every 4 seconds. Keep the app awake and verify pending orders with Schwab.

A future authorized stream can feed complete pairs into the same validation boundary. It must invalidate both legs on a gap or reconnect, resubscribe and establish a fresh baseline. Keep broker reconciliation and independent trigger confirmation in the monitor. The app currently uses snapshots only.
