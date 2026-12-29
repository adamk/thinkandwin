/**
 * Alpaca Trading API (PAPER ONLY) and Market Data API READ-ONLY client.
 * Deliberately no POST/PUT/PATCH/DELETE support and no order placement.
 * Credentials remain in the Node process; UI receives a sanitized snapshot file.
 */
import { normalizeOptionSnapshot, parseSpxwSymbol } from '../../ui/alpaca/market.mjs';

export const HOSTS = Object.freeze({
  paper: 'https://paper-api.alpaca.markets',
  data: 'https://data.alpaca.markets',
});
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const expirationCode = isoDate => {
  if (!ISO_DATE.test(isoDate) || !Number.isFinite(Date.parse(`${isoDate}T00:00:00Z`)) ||
      new Date(`${isoDate}T00:00:00Z`).toISOString().slice(0, 10) !== isoDate) {
    throw Error('Expiration must be a valid YYYY-MM-DD date.');
  }
  return isoDate.slice(2).replaceAll('-', '');
};

export function createReadOnlyClient({ keyId, secretKey, fetchImpl = globalThis.fetch, timeoutMs = 12_000 } = {}) {
  if (!keyId || !secretKey) throw Error('Set ALPACA_KEY_ID and ALPACA_SECRET_KEY (paper credentials).');
  if (typeof fetchImpl !== 'function') throw Error('Fetch unavailable.');
  // URLs are assembled from fixed hosts and known paths; caller cannot redirect to arbitrary hosts.
  async function get(host, path, params = {}) {
    if (!(host in HOSTS) || !path.startsWith('/') || path.startsWith('//')) throw Error('Invalid API route.');
    const url = new URL(path, HOSTS[host]);
    Object.entries(params).forEach(([name, value]) => {
      if (value !== null && value !== undefined) url.searchParams.set(name, String(value));
    });
    const response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        'APCA-API-KEY-ID': keyId,
        'APCA-API-SECRET-KEY': secretKey,
        Accept: 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      // Never include broker response bodies (which could contain account data).
      throw Error(`Alpaca ${host} GET failed (HTTP ${response.status}). Check credentials, subscription, and rate limits.`);
    }
    return response.json();
  }
  const api = {
    getPaperAccount: async () => {
      const a = await get('paper', '/v2/account');
      return {
        type: 'paper',
        status: a.status ?? null,
        optionsLevel: a.options_trading_level ?? null,
        optionsApprovedLevel: a.options_approved_level ?? null,
        buyingPower: a.buying_power ?? null,
        equity: a.equity ?? null,
        tradingBlocked: a.trading_blocked ?? null,
        accountBlocked: a.account_blocked ?? null,
      };
    },
    getSpxSpot: async () => {
      const r = await get('data', '/v1beta1/indices/latest/values', { symbols: 'SPX' });
      const v = r?.values?.SPX;
      const spot = Number(v?.v);
      const timestamp = Date.parse(v?.t);
      if (!(spot > 0) || !Number.isFinite(timestamp)) throw Error('SPX index value unavailable.');
      return { spot, time: timestamp, source: 'Alpaca SPX index value', entitlementRequired: true };
    },
    getSpxwContracts: async ({ date, maxPages = 30 } = {}) => {
      const day = expirationCode(date);
      const contracts = [];
      const seen = new Set();
      let pageToken;
      for (let page = 0; page < maxPages; page++) {
        const data = await get('paper', '/v2/options/contracts', {
          underlying_symbols: 'SPX', expiration_date: date,
          root_symbol: 'SPXW', status: 'active', limit: 1000,
          ...(pageToken ? { page_token: pageToken } : {}),
        });
        if (!Array.isArray(data.option_contracts)) throw Error('Unexpected contracts response.');
        for (const item of data.option_contracts) {
          const parsed = parseSpxwSymbol(item.symbol);
          if (!parsed || parsed.expirationCode !== day || item.root_symbol !== 'SPXW' ||
              item.underlying_symbol !== 'SPX' || item.expiration_date !== date ||
              item.style !== 'european' || item.tradable !== true) continue;
          if (seen.has(parsed.symbol)) throw Error('Duplicate contract across pages.');
          seen.add(parsed.symbol);
          contracts.push(parsed.symbol);
        }
        if (!data.next_page_token) return contracts;
        if (data.next_page_token === pageToken || seen.has(`token:${data.next_page_token}`)) throw Error('Contract pagination loop.');
        pageToken = data.next_page_token;
        seen.add(`token:${pageToken}`);
      }
      throw Error('Too many contract pages; incomplete list refused.');
    },
    getOptionChain: async ({ date, feed = 'opra', maxPages = 30 } = {}) => {
      const day = expirationCode(date);
      if (!['opra', 'indicative'].includes(feed)) throw Error('Feed must be explicitly opra or indicative.');
      const rows = [];
      const seen = new Set();
      let pageToken;
      for (let page = 0; page < maxPages; page++) {
        const data = await get('data', '/v1beta1/options/snapshots/SPX', {
          feed, limit: 1000,
          ...(pageToken ? { page_token: pageToken } : {}),
        });
        if (!data || !data.snapshots || Array.isArray(data.snapshots) || typeof data.snapshots !== 'object') {
          throw Error('Unexpected option-chain response.');
        }
        for (const [symbol, quote] of Object.entries(data.snapshots)) {
          const contract = parseSpxwSymbol(symbol);
          if (!contract || contract.expirationCode !== day) continue;
          if (seen.has(symbol)) throw Error('Duplicate option snapshot across pages.');
          seen.add(symbol);
          const normalized = normalizeOptionSnapshot(symbol, quote, {feed});
          if (normalized) rows.push(normalized);
        }
        if (!data.next_page_token) {
          return {rows, source: {provider: 'Alpaca', feedRequested: feed,
              feedVerifiedIndependently: false, pages: page + 1, fetchedAt: new Date().toISOString()}};
        }
        if (data.next_page_token === pageToken || seen.has(`token:${data.next_page_token}`)) throw Error('Option-chain pagination loop.');
        pageToken = data.next_page_token;
        seen.add(`token:${pageToken}`);
      }
      throw Error('Too many chain pages; incomplete snapshot refused.');
    },
    // Preferred collector path: ask Trading API for *today's* SPXW contracts,
    // then request only those symbols from Market Data. Avoid traversing the
    // entire SPX option universe across unrelated expirations.
    getTargetedChain: async ({date, feed = 'opra', maxContracts = 6000} = {}) => {
      expirationCode(date);
      if (!['opra', 'indicative'].includes(feed)) throw Error('Feed must be explicitly opra or indicative.');
      const symbols = await api.getSpxwContracts({date});
      if (!symbols.length) throw Error('No active, tradable SPXW contracts returned for this expiration.');
      if (symbols.length > maxContracts) throw Error('Unexpectedly large SPXW contract universe; refuse incomplete chain.');
      const rows = [];
      let missingQuotes = 0;
      let malformedQuotes = 0;
      for (let start = 0; start < symbols.length; start += 100) {
        const batch = symbols.slice(start, start + 100);
        const payload = await get('data', '/v1beta1/options/snapshots', {
          symbols: batch.join(','), feed, limit: 1000,
        });
        if (!payload || !payload.snapshots || Array.isArray(payload.snapshots) ||
          typeof payload.snapshots !== 'object') throw Error('Unexpected contract snapshot response.');
        if (payload.next_page_token) throw Error('Unexpected snapshot pagination. Incomplete batch refused.');
        const expected = new Set(batch);
        for (const [symbol, raw] of Object.entries(payload.snapshots)) {
          if (!expected.has(symbol)) throw Error('Alpaca returned an unrequested contract symbol.');
          const normalized = normalizeOptionSnapshot(symbol, raw, {feed});
          if (normalized) rows.push(normalized);
          else malformedQuotes++;
          expected.delete(symbol);
        }
        missingQuotes += expected.size;
      }
      return { rows, source: { provider: 'Alpaca', feedRequested: feed,
        feedVerifiedIndependently: false, contractCount: symbols.length,
        missingQuotes, malformedQuotes,
        pages: Math.ceil(symbols.length / 100),
        fetchedAt: new Date().toISOString(),
        targetedContracts: true } };
    },
  };
  return Object.freeze(api);
}
