# Live buying power

The default source is Schwab’s `securitiesAccount.currentBalances.optionBuyingPower`. When the field is missing, Live blocks new entries by default. If a valid non-marginable balance is available on a margin account, the dashboard shows it separately as **Reference only** until you opt in.

## Available funds on the Live dashboard

The **Current** column shows Schwab’s `currentBalances` excluding working orders. **Projected** shows `projectedBalances` including working orders. Both columns come from the same account refresh. **General** uses `availableFunds` and **Non-marginable** uses `availableFundsNonMarginableTrade`. A dash means Schwab supplied no usable number. Zero and negative amounts appear as reported.

These amounts are for comparison only. They never set buying power, position size, review limits or order authorization. The separate opt-in below still uses `buyingPowerNonMarginableTrade`.

## Optional fallback for margin accounts

In **Live → Risk Settings**, check **Allow non-marginable buying power for Live trading** and select **Save buying power setting**. Verify the refreshed account and balance. Uncheck and save to disable it. The setting is off by default and stored locally for the linked account. A different account or a changed Schwab account hash requires its own opt-in.

**This setting can enable real orders.** Schwab has not confirmed that the non-marginable balance equals options buying power. Compare the amount with thinkorswim, particularly when positions or working orders tie up funds. The app cannot guarantee approval or predict Schwab’s margin calculation.

| Current balance fields | Live behavior |
| --- | --- |
| Numeric, nonnegative `optionBuyingPower` | Use it, including zero, regardless of the setting. |
| Explicit options field is null, negative or malformed | Show unavailable and block new entries. |
| Options field absent, margin account, opt-in verified | Use a finite nonnegative `buyingPowerNonMarginableTrade`. Label it **Schwab · Non-marginable**. |
| Neither source qualifies | Show unavailable and block new entries. |

Only current balances qualify. General buying power, stock or intraday buying power, cash, equity and available funds cannot substitute. A preference read failure disables the fallback. An explicit options value automatically takes priority when it returns.

## How the checks work

- Live sizes new credit verticals against the full strike width × 100 × quantity plus estimated round-trip fees. For example, two 10-point spreads with $0.45 per contract require $2,003.60 of buying power. At a 0.50 credit, the separate net risk estimate is $1,903.60.
- Iron condors and reverse iron condors use package maximum loss plus estimated round-trip fees. The equity, per-trade and remaining daily limits independently check net risk. Adds still require position reconciliation and must fit the combined per-trade cap.
- Review and final confirmation each fetch a fresh account snapshot. A changed account, funding source, amount, preference, equity, reported maintenance requirement or reconciled exposure invalidates the review. Refresh and review again. Live disclosure, manual confirmation, quote checks and entry limits still apply.
- For an opening vertical replacement, use **Refresh & Recheck** inside Replace limit, then review the price and confirm again. The displayed funding snapshot and the final account recheck must each be under 15 seconds old at dispatch. A fresh quote cannot extend this window. A change in equity, reported maintenance requirement, funding or reconciled exposure requires a new confirmation. The app still checks incremental funding.
- An expired confirmation leaves the original order working unless Schwab fills or cancels it. Check its status before trying again. Cancellation, closing replacements and protective monitoring remain independent of the funding check.

The review is local. This feature makes no Schwab order-preview request and leaves Paper trading unchanged.
