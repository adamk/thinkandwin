/**
 * Local-only, quote-driven SPXW vertical Paper ledger for thinkandwin-Alpaca.
 * Does not import network code; has no order transport or broker credentials.
 * Quote-level eligibility is NOT proof of a complex-book execution.
 */
import { isFresh, quotePair, parseSpxwSymbol } from './market.mjs';

export const PAPER_KEY = 'app.thinkandwin.alpaca.paper.v1';
export const PAPER_SCHEMA = 1;
const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
const positive = n => Number.isFinite(n) && n > 0;
const validQty = n => Number.isSafeInteger(n) && n >= 1 && n <= 30;
const copy = v => JSON.parse(JSON.stringify(v));
const newId = () => globalThis.crypto?.randomUUID?.() ?? `sim-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function blankPaper(seed = 10_000) {
  if (!positive(seed) || !Number.isFinite(seed) || seed > 100_000_000) throw Error('Starting balance must be positive.');
  return {
    schema: PAPER_SCHEMA, scope: 'LOCAL_SIMULATION_ONLY', accountId: newId(), seed: round(seed),
    balance: round(seed), position: null, working: null, history: [],
    equityCurve: [{at: null, equity: round(seed)}], previousAccounts: [],
    lastCapture: 0, lastNotice: 'Local Paper ready. No brokerage orders are possible.'
  };
}

function validated(s) {
  if (!s || s.schema !== PAPER_SCHEMA || s.scope !== 'LOCAL_SIMULATION_ONLY' ||
      typeof s.accountId !== 'string' || !positive(s.seed) ||
      !Number.isFinite(s.balance) || !Array.isArray(s.history) || !Array.isArray(s.equityCurve) ||
      !Array.isArray(s.previousAccounts) || !Number.isFinite(s.lastCapture) ||
      (s.working && !['entry','exit'].includes(s.working.kind)) ||
      (s.position && (!positive(s.position.qty) || !positive(s.position.credit))) ||
      (s.working?.kind === 'entry' && s.position) ||
      (s.working?.kind === 'exit' && !s.position)) {
    throw Error('Local Paper journal is invalid. Do not overwrite it; export or restore the original data.');
  }
  return s;
}

function record(s, item) {
  s.history.push(item);
  if (s.history.length > 2000) s.history.splice(0, s.history.length - 2000);
}

function spreadInfo(spread) {
  const shortSymbol=parseSpxwSymbol(spread?.short),longSymbol=parseSpxwSymbol(spread?.long);
  if (!shortSymbol || !longSymbol || !['P','C'].includes(spread.side) || !positive(spread.width) ||
      !positive(spread.shortStrike) || !positive(spread.longStrike) ||
      spread.longStrike !== spread.shortStrike + (spread.side === 'P' ? -spread.width : spread.width) ||
      !/^SPXW\d{6}[PC]\d{8}$/.test(spread.short) || !/^SPXW\d{6}[PC]\d{8}$/.test(spread.long) ||
      spread.short.slice(4,10) !== spread.long.slice(4,10) ||
      spread.short[10] !== spread.side || spread.long[10] !== spread.side ||
      shortSymbol.strike !== spread.shortStrike || longSymbol.strike !== spread.longStrike) {
    throw Error('Invalid or mismatched SPXW vertical.');
  }
  return {
    side: spread.side, width: spread.width, short: spread.short, long: spread.long,
    shortStrike: spread.shortStrike, longStrike: spread.longStrike,
    expirationCode: spread.short.slice(4,10)
  };
}

function quote(s, data, now, {opening = false} = {}) {
  const short = data.rows.find(r => r.symbol === s.short);
  const long = data.rows.find(r => r.symbol === s.long);
  if (!short || !long || !isFresh(short, now) || !isFresh(long, now)) return null;
  const openingPair = quotePair(short, long, now, s.width);
  const naturalCredit=short.bid-long.ask, naturalCloseDebit=short.ask-long.bid;
  const p = openingPair || (!opening && Number.isFinite(naturalCredit) &&
    Number.isFinite(naturalCloseDebit) && naturalCloseDebit >= 0 && naturalCloseDebit <= s.width ?
    {naturalCredit,naturalCloseDebit,oldestQuoteTime:Math.min(short.time,long.time)} : null);
  if (!p || (short.feed !== 'opra' && short.feed !== 'synthetic') || short.feed !== long.feed ||
      (data.source.feedRequested === 'synthetic') !== (short.feed === 'synthetic') ||
      !['opra','synthetic'].includes(data.source.feedRequested)) return null;
  return {pair: p, short, long, older: Math.min(short.time,long.time),
    feed: short.feed, date: data.date};
}

function limits(date, s, {dailyLoss = 500, dailyEntries = 3} = {}) {
  if (!positive(dailyLoss) || !Number.isSafeInteger(dailyEntries) || dailyEntries < 1 || dailyEntries > 50) {
    throw Error('Save valid Paper daily loss and entry limits.');
  }
  const dayEvents = s.history.filter(x => x.date === date);
  const used = dayEvents.filter(x => x.event === 'ENTRY_FILLED').length;
  const losses = dayEvents.filter(x => x.event === 'EXIT_FILLED' && x.pnl < 0)
    .reduce((n,x) => n - x.pnl, 0);
  return {used, remaining: Math.max(0, round(dailyLoss - losses)), dailyEntries};
}

function evidence(s, data, minTime, qty, kind, limit, now) {
  const q = quote(s, data, now, {opening:kind==='entry'});
  if (!q) return {ok:false,why:'No fresh matching OPRA or explicitly synthetic two-leg quote.'};
  if (q.older <= minTime) return {ok:false,why:'Both legs need a newer quote pair.'};
  const size = kind === 'entry' ? [q.short.bidSize, q.long.askSize] : [q.short.askSize, q.long.bidSize];
  if (!size.every(n => Number.isSafeInteger(n) && n >= qty)) {
    return {ok:false,why:'Unverified or insufficient displayed size on one or both legs.'};
  }
  const price = kind === 'entry' ? q.pair.naturalCredit : q.pair.naturalCloseDebit;
  const crosses = kind === 'entry' ? price >= limit - 1e-9 : price <= limit + 1e-9;
  if (!crosses) return {ok:false,why:kind === 'entry' ? 'Natural credit below entry limit.' : 'Natural debit above closing limit.'};
  return {ok:true,quote:q,price:round(price)};
}

function validateSnapshot(data) {
  const now = Date.parse(data?.capturedAt);
  if (data?.kind !== 'thinkandwin-Alpaca-readonly-v1' ||
      !Array.isArray(data.rows) || !/^\d{4}-\d{2}-\d{2}$/.test(data.date || '') ||
      data.expirationCode !== data.date.slice(2).replaceAll('-','') ||
      !Number.isFinite(now) || !['opra','synthetic','indicative'].includes(data.source?.feedRequested)) {
    throw Error('Import a consistent SPXW read-only snapshot.');
  }
  return now;
}

/**
 * Storage must support getItem/setItem. Every state transition is persisted
 * before the in-memory state changes; storage failure blocks the operation.
 */
export function createPaperDesk(storage, {key = PAPER_KEY, seed = 10_000} = {}) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    throw Error('Persistent local Paper storage is required.');
  }
  const original = storage.getItem(key);
  let state;
  if (original != null) {
    try {state = validated(JSON.parse(original));}
    catch {throw Error('Saved Paper journal is unreadable. Preserve it; no orders or reset allowed.');}
  } else {
    state = blankPaper(seed);
    const raw = JSON.stringify(state);
    storage.setItem(key, raw);
    if (storage.getItem(key) !== raw) throw Error('Paper journal failed verification.');
  }
  function change(op) {
    const next = copy(state);
    const info = op(next);
    validated(next);
    const raw = JSON.stringify(next);
    storage.setItem(key, raw);
    if (storage.getItem(key) !== raw) throw Error('Paper storage verification failed.');
    state = next;
    return info;
  }
  const snapshot = () => copy(state);

  function submitEntry({spread, data, limitCredit, qty = 1, fee = 0.5,
      take = 60, stop = 2, perTradeCap = 500, dailyLoss = 500, dailyEntries = 3} = {}) {
    const now = validateSnapshot(data);
    const terms = spreadInfo(spread);
    if (terms.expirationCode !== data.expirationCode) throw Error('Order expiration differs from imported snapshot.');
    if (state.position || state.working) throw Error('Finish or cancel the existing Paper order or position first.');
    if (!validQty(qty) || !positive(limitCredit) || limitCredit >= terms.width ||
        !Number.isFinite(fee) || fee < 0 || fee > 25 ||
        !Number.isFinite(take) || take < 0 || take > 100 ||
        !Number.isFinite(stop) || stop < 1 || stop > 20 || !positive(perTradeCap)) {
      throw Error('Check quantity, limit, fees, stop, capture, and risk cap.');
    }
    const q = quote(terms,data,now,{opening:true});
    if (!q) throw Error('Fresh OPRA or explicitly synthetic spread quotes required to queue Paper entry.');
    const worst = (terms.width - limitCredit) * 100 * qty + 4 * fee * qty;
    const allowed = limits(data.date,state,{dailyLoss,dailyEntries});
    if (allowed.used >= dailyEntries || worst > allowed.remaining + 1e-8 ||
        worst > perTradeCap + 1e-8 || worst > state.balance + 1e-8) {
      throw Error('Maximum contractual loss including round-trip fees exceeds remaining Paper risk limits.');
    }
    return change(s => {
      s.working = {id:newId(),kind:'entry',terms,qty,limit:round(limitCredit),fee:round(fee),
        take,stop,date:data.date,source:q.feed,submittedAt:now,afterQuote:q.older};
      s.lastNotice = 'Paper entry queued. Only a later fresh quote can simulate a fill.';
      record(s,{at:now,event:'ENTRY_QUEUED',date:data.date,id:s.working.id,
        spread:`${terms.shortStrike}/${terms.longStrike} ${terms.side}`,limit:s.working.limit,qty});
      return s.lastNotice;
    });
  }

  function queueExit({data, limitDebit, reason = 'MANUAL'} = {}) {
    const now = validateSnapshot(data);
    if (!state.position || state.working) throw Error('An open Paper position with no working order is required.');
    const p = state.position;
    if (p.date !== data.date || !positive(limitDebit) || limitDebit > p.terms.width) {
      throw Error('Closing limit must be positive, within spread width, and on the same expiration date.');
    }
    const q = quote(p.terms,data,now);
    if (!q || q.feed!==p.source) throw Error('Fresh matching quotes required to queue a Paper close.');
    return change(s => {
      s.working = {id:newId(),kind:'exit',reason,date:data.date,terms:p.terms,
        qty:p.qty,limit:round(limitDebit),source:q.feed,submittedAt:now,afterQuote:q.older};
      s.lastNotice = `Paper ${reason.toLowerCase()} close queued. No fill assumed until a newer eligible quote.`;
      record(s,{at:now,event:'EXIT_QUEUED',date:data.date,id:s.working.id,reason,limit:s.working.limit,qty:p.qty});
      return s.lastNotice;
    });
  }

  function cancelWorking() {
    if (!state.working) throw Error('No working Paper order to cancel.');
    return change(s => {
      const w=s.working;
      record(s,{at:Date.now(),event:'CANCELED',date:w.date,id:w.id,reason:w.kind});
      s.working=null;
      s.lastNotice=`${w.kind} Paper order canceled locally. No broker cancellation was sent.`;
      return s.lastNotice;
    });
  }

  /** One complete snapshot = at most one transition. Never invent fills from a repeated quote. */
  function observe(data) {
    const now = validateSnapshot(data);
    if (now <= state.lastCapture) return 'Duplicate or out-of-order snapshot ignored.';
    return change(s => {
      s.lastCapture=now;
      const w=s.working;
      if (w && w.date === data.date) {
        const f=evidence(w.terms,data,w.afterQuote,w.qty,w.kind,w.limit,now);
        if (f.ok && f.quote.feed === w.source) {
          if (w.kind === 'entry') {
            s.position={id:w.id,terms:w.terms,qty:w.qty,credit:f.price,fee:w.fee,
              take:w.take,stop:w.stop,date:w.date,openedAt:now,fillTime:f.quote.older,
              markDebit:f.quote.pair.naturalCloseDebit,source:w.source};
            record(s,{at:now,event:'ENTRY_FILLED',date:w.date,id:w.id,qty:w.qty,
              spread:`${w.terms.shortStrike}/${w.terms.longStrike} ${w.terms.side}`,price:f.price,
              note:'SIMULATED at observed natural bid/ask; complex-book fill not verified'});
            s.lastNotice=`Paper entry simulated at ${f.price.toFixed(2)} credit; no real order.`;
          } else if (s.position && s.position.date === w.date) {
            const p=s.position;
            const pnl=round((p.credit-f.price)*100*p.qty - 4*p.fee*p.qty);
            s.balance=round(s.balance+pnl);
            record(s,{at:now,event:'EXIT_FILLED',date:w.date,id:w.id,qty:w.qty,
              reason:w.reason,price:f.price,openingCredit:p.credit,pnl,
              fees:round(4*p.fee*p.qty),spread:`${p.terms.shortStrike}/${p.terms.longStrike} ${p.terms.side}`,
              note:'SIMULATED quote-level exit, not guaranteed broker fill'});
            s.equityCurve.push({at:now,equity:s.balance});
            s.position=null;
            s.lastNotice=`Paper ${w.reason.toLowerCase()} close simulated at ${f.price.toFixed(2)} debit. P&L ${pnl.toFixed(2)}.`;
          }
          s.working=null;
          return s.lastNotice;
        }
        // Even while a closing limit works, refresh the mark from newer
        // market evidence. A missing fill must never freeze visible P&L.
        if (w.kind === 'exit' && s.position) {
          const market = quote(w.terms, data, now);
          if (market && market.feed === w.source && market.older > s.position.fillTime) {
            s.position.markDebit = round(market.pair.naturalCloseDebit);
            s.position.fillTime = market.older;
          }
        }
        s.lastNotice=`Working ${w.kind}: ${f.why}`;
        return s.lastNotice;
      }
      if (!s.position || s.position.date !== data.date || s.working) {
        s.lastNotice='Snapshot recorded. No eligible Paper order to process.';
        return s.lastNotice;
      }
      const p=s.position;
      const q=quote(p.terms,data,now);
      if (!q || q.feed !== p.source || q.older <= p.fillTime) {
        s.lastNotice='No newer fresh matching pair for Paper position.';
        return s.lastNotice;
      }
      p.markDebit=round(q.pair.naturalCloseDebit);
      p.fillTime=q.older; // most recent processed quote, not original fill time
      const target=round(p.credit*(1-p.take/100));
      const trigger=round(p.credit*p.stop);
      let reason=null,limit=null;
      if (p.take>0 && p.take<100 && p.markDebit <= target+1e-8) {
        reason='TARGET';limit=target;
      } else if (p.stop>0 && p.markDebit >= trigger-1e-8) {
        reason='STOP';limit=Math.min(p.terms.width,Math.ceil(p.markDebit*20)/20);
      }
      if (reason && positive(limit)) {
        s.working={id:newId(),kind:'exit',terms:p.terms,qty:p.qty,date:p.date,source:p.source,
          reason,limit:round(limit),submittedAt:now,afterQuote:q.older};
        record(s,{at:now,event:'EXIT_QUEUED',date:p.date,id:s.working.id,reason,limit:s.working.limit,qty:p.qty});
        s.lastNotice=`${reason} triggered at ${p.markDebit.toFixed(2)}; closing limit ${s.working.limit.toFixed(2)} queued. Fill unconfirmed.`;
      } else {
        s.lastNotice=`Open Paper spread marked at ${p.markDebit.toFixed(2)} debit. No exit triggered.`;
      }
      return s.lastNotice;
    });
  }

  /** Explicit post-expiration bookkeeping; NOT an official settlement feed. */
  function settle({spot, confirmation, at = Date.now()} = {}) {
    if (!state.position || state.working) throw Error('Settle only an open Paper position without a working exit.');
    const p=state.position;
    if (!Number.isFinite(spot) || spot <= 0 || confirmation !== `SETTLE ${p.date}` ||
        !Number.isFinite(at)) throw Error('Provide a verified final SPX level and explicit settlement confirmation.');
    const components=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',
      year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(at))
      .filter(x=>['year','month','day'].includes(x.type)).map(x=>[x.type,x.value]));
    const etDate=`${components.year}-${components.month}-${components.day}`;
    // Deliberately wait until the next Eastern calendar day; no intraday marks
    // or early-close assumptions are ever interpreted as final settlement.
    if (etDate <= p.date) throw Error('Manual settlement is only available after expiration day.');
    const short=p.terms.side==='P'?Math.max(0,p.terms.shortStrike-spot):Math.max(0,spot-p.terms.shortStrike);
    const long=p.terms.side==='P'?Math.max(0,p.terms.longStrike-spot):Math.max(0,spot-p.terms.longStrike);
    const debit=Math.max(0,Math.min(p.terms.width,short-long));
    return change(s=>{
      const old=s.position;
      const pnl=round((old.credit-debit)*100*old.qty-4*old.fee*old.qty);
      s.balance=round(s.balance+pnl);
      record(s,{at,event:'EXIT_FILLED',date:old.date,id:newId(),qty:old.qty,
        reason:'MANUAL_SETTLEMENT_ESTIMATE',price:round(debit),openingCredit:old.credit,pnl,
        fees:round(4*old.fee*old.qty),spread:`${old.terms.shortStrike}/${old.terms.longStrike} ${old.terms.side}`,
        note:`Manually supplied final SPX ${spot}. Intrinsic debit estimate; settlement fees and official cash processing unverified.`});
      s.equityCurve.push({at,equity:s.balance});
      s.position=null;
      s.lastNotice=`Manual PAPER settlement estimate entered at SPX ${spot}. No brokerage settlement verified.`;
      return s.lastNotice;
    });
  }

  function reset(seed) {
    if (state.position || state.working) throw Error('Close positions and cancel working Paper orders before resetting.');
    const fresh=blankPaper(seed);
    return change(s => {
      const previous=[...s.previousAccounts,{accountId:s.accountId,seed:s.seed,
        finalBalance:s.balance,closedTrades:s.history.filter(e=>e.event==='EXIT_FILLED').length,
        history:s.history,closedAt:Date.now()}].slice(-5);
      Object.assign(s,fresh,{previousAccounts:previous});
      return s.accountId;
    });
  }
  return Object.freeze({snapshot,submitEntry,queueExit,cancelWorking,observe,settle,reset});
}

export function paperMetrics(s) {
  validated(s);
  const p=s.position;
  const unrealized=p ? round((p.credit-p.markDebit)*100*p.qty - 4*p.fee*p.qty) : 0;
  return {balance:s.balance,unrealized,equity:round(s.balance+unrealized),
    pnl:round(s.balance-s.seed),trades:s.history.filter(e=>e.event==='EXIT_FILLED').length,
    wins:s.history.filter(e=>e.event==='EXIT_FILLED'&&e.pnl>0).length};
}

export function paperCsv(s) {
  validated(s);
  const values=['date','at','event','spread','qty','price','openingCredit','fees','pnl','reason','note'];
  const esc=v=>'"'+String(v??'').replaceAll('"','""').replaceAll(/\r|\n/g,' ')+'"';
  return [values.join(','),...s.history.map(x=>values.map(k=>esc(x[k])).join(','))].join('\n')+'\n';
}
