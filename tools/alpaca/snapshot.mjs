import { createReadOnlyClient, expirationCode } from './alpaca-readonly.mjs';

export async function readSnapshot({date, feed = 'opra', includeAccount = false, client,
  now = Date.now()} = {}) {
  const code = expirationCode(date);
  if (!client) throw Error('A read-only client is required.');
  const [chain, spotResult, accountResult] = await Promise.all([
    client.getTargetedChain({date, feed}),
    client.getSpxSpot().catch(e => ({error: e.message})),
    includeAccount ? client.getPaperAccount().catch(e => ({error: e.message})) : Promise.resolve(null),
  ]);
  if (!chain.rows.length) throw Error('No SPXW snapshots returned for that date. Markets may be closed or quotes unavailable.');
  return {
    kind: 'thinkandwin-Alpaca-readonly-v1', date, expirationCode: code,
    capturedAt: new Date(now).toISOString(),
    spot: spotResult?.spot ?? null, spotTime: spotResult?.time ?? null,
    source: chain.source,
    warnings: [
      ...(feed !== 'opra' ? ['Indicative prices are reference-only; never infer OPRA fill performance.'] :
        ['OPRA explicitly requested; entitlement and consolidated-feed quality have not been independently certified.']),
      ...(spotResult?.error ? [`SPX index value unavailable: ${spotResult.error}`] : []),
      ...(accountResult?.error ? ['Paper account status unavailable.'] : []),
      ...(chain.source.missingQuotes ? [`${chain.source.missingQuotes} listed contracts had no available snapshot.`] : []),
      ...(chain.source.malformedQuotes ? [`${chain.source.malformedQuotes} quotes were missing required bid/ask/time data.`] : []),
    ],
    account: accountResult && !accountResult.error ? accountResult : null,
    rows: chain.rows,
  };
}

export async function collectSnapshotFromEnv({date, feed = 'opra', includeAccount = false, env = process.env, fetchImpl} = {}) {
  const client = createReadOnlyClient({ keyId: env.ALPACA_KEY_ID, secretKey: env.ALPACA_SECRET_KEY, fetchImpl });
  return readSnapshot({date, feed, includeAccount, client});
}
