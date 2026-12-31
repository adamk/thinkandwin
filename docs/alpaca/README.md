# Alpaca Local Paper in thinkandwin

In the header, select **Brokerage → Alpaca · Local Paper**. To return, choose **Brokerage → Schwab**. Switching from Schwab Live locks entries without stopping protective monitoring. Both views share one desktop window. Switching keeps each session in its own webview and clears unsaved password fields. Schwab stays visible during active Live monitoring, order recovery, Live alerts or active Schwab Paper orders. To recover the Schwab view, choose **Show Schwab** from the app or Help menu, or press **Cmd/Ctrl+Shift+S**. Alpaca starts with synthetic data. It has no access to Schwab order commands or to Alpaca order endpoints. All Alpaca entries, fills, exits and cancellations are local simulations.

**Market data** selects the quote source within the current brokerage. Schwab Paper and Live always use Schwab. Alpaca Local Paper offers **Synthetic demo**, **Snapshot file**, **Alpaca · Indicative** and **Alpaca · OPRA**. Cross-broker quotes and Alpaca execution are disabled. Choosing an Alpaca feed stops automatic refresh and makes no request. **Fetch SPXW chain** loads the selected feed. Until it succeeds, the board identifies the previous source and quote-based simulation stays paused. A denied OPRA request never switches to Indicative.

Both legs must be less than 15 seconds old at capture and no more than 1,500 ms apart. Out-of-sync pairs cannot enter the spread list, mark positions, trigger exits, or simulate fills. A working simulation waits for another eligible pair.

## Connect the desktop

1. Open **Connection** to check whether a key pair is saved. This checks local storage only.
2. Enter an Alpaca **paper** key ID and secret. Select **Save paper keys** to replace the saved pair. Saving does not test the account. The app cannot establish whether a key belongs to a paper account from a quote response.
3. In **Market data**, select **Alpaca · OPRA** or **Alpaca · Indicative** and choose **Test selected feed**. This makes one GET request for up to one same-day SPXW snapshot. It leaves the current board and simulated positions alone.
4. Select **Fetch SPXW chain** to load quotes. Enable optional pair refresh only after loading a native chain. It checks the selected or open pair ten seconds after the previous request finishes.
5. To disconnect, choose **Forget saved keys** and confirm. Saving or forgetting stops polling. Previous observations may remain on screen. Fetch a new chain before resuming. Forgetting removes the local record and leaves journals intact. Revoke keys with Alpaca if needed.

The masked fields pass the entered values to the native process and clear on submission or when Connection closes. The desktop stores one pair under a dedicated Alpaca market-data identity using macOS Keychain, user-scoped Windows DPAPI or Linux Secret Service. The view can query presence but cannot read back the saved pair. If storage is locked or unavailable, unlock the OS credential store and try again. There is no plaintext fallback.

Desktop environment variables from 5.49 are no longer used or imported. The separate [snapshot collector](../../tools/alpaca/collect.mjs) still uses process environment variables. Its opt-in paper account read is outside the desktop. Keep exports private.

## Interpret the feed check

| Result | Meaning |
| --- | --- |
| Snapshot returned | The selected feed request succeeded. This alone cannot certify entitlement, freshness or fill quality. |
| Empty snapshots | The request succeeded without a same-day contract. Check the Eastern session and expiration before retrying. |
| HTTP 401 | Check the paper key pair. |
| HTTP 403 | Check credentials, index options access and feed permissions. The status alone cannot distinguish them. |
| HTTP 429 | Wait before retrying. |
| Transport or provider error | Check connectivity and service status. The app does not retry using a different feed. |

The [option chain endpoint](https://docs.alpaca.markets/us/reference/optionchain) uses SPX as the underlying and SPXW as the root. Indicative data is reference-only. Missing Greeks remain missing. Native SPX spot is unavailable, so the board cannot establish distance from spot. Imported snapshots can be edited and their feed labels are unverified.

## Implementation and provenance

The [native adapter](../../src-tauri/src/alpaca.rs) sends credentials only to fixed Alpaca data endpoints, disables redirects and limits response size. The [broker guard](../../src-tauri/src/broker.rs) requires the Alpaca webview and an explicit Alpaca identity. Allowed operations are local key management, feed testing, chain retrieval, pair refresh and returning focus to the existing Schwab webview. The focus command accepts no destination or trading parameters. The [simulator](../../ui/alpaca/paper.mjs) has separate synthetic, imported and native journals. Standalone journals are not migrated.

The integrated work derives from Foxchase Trading's `adamk/thinkandwin-Alpaca` commit `970e868372e42ae626ac018e8dcf1ff0f379b159` under the [original MIT license](../../tools/alpaca/LICENSE). The integration landed in thinkandwin at `bfc48667bea87911c8b697569e4f2a9497df88ba`. The historical records below preserve earlier decisions, limitations and proposed gates for any future execution work.

- [Phase 1 architecture and broker boundaries](history/ARCHITECTURE.md)
- [Phase 2 workbench and snapshot collector](history/PHASE2.md)
- [Phase 3 local execution model and journal](history/PHASE3.md)
- [Phase 4 native market data](history/PHASE4.md)
