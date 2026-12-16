'use strict';
// All monetary results in cents. One point of premium per spread is $100.
function paperPair(snapshot, shortId, longId, now) {
  const get = id => {
    const matches = snapshot?.quotes.filter(q => q.symbol === id);
    if (matches?.length !== 1) throw Error('Refresh both legs.');
    const q = matches[0];
    if (!Number.isSafeInteger(q.time) || q.time > now || now - q.time >= 15000)
      throw Error('Refresh quotes. Paper fills require both legs under 15 seconds old.');
    const expected = 'SPXW  ' + snapshot.date.replaceAll('-','').slice(2) +
      q.side + String(q.strike * 1000).padStart(8,'0');
    if (!['C','P'].includes(q.side) || !Number.isInteger(q.strike) ||
        q.symbol !== expected || ![q.bid,q.ask].every(v => Number.isFinite(v) && v > 0 &&
        Math.abs(v * 100 - Math.round(v * 100)) < 1e-7) || q.ask < q.bid)
      throw Error('Invalid contract or price.');
    return q;
  };
  const short = get(shortId), long = get(longId);
  if (short.side !== long.side || Math.abs(short.time - long.time) > 3000)
    throw Error('Incompatible legs or quote times.');
  const width = (long.strike - short.strike) * (short.side === 'P' ? -1 : 1);
  if (width <= 0) throw Error('Choose a further OTM long strike.');
  const cents = v => Math.round(v * 100) * 100;
  return {shortId, longId, width:width * 10000, credit:cents(short.bid) - cents(long.ask),
    debit:cents(short.ask) - cents(long.bid)};
}

function createBook() {
  let position = null;
  const closed = [];
  return {
    get position() { return position; },
    get history() { return closed.slice(); },
    open(data, a, b, now, fee, cap) {
      if (position) throw Error('Close the open paper spread first.');
      const pair = paperPair(data,a,b,now);
      const risk = pair.width - pair.credit + fee;
      if (![cap,fee].every(v=>Number.isSafeInteger(v) && v >= 0) ||
          pair.credit <= fee || pair.credit >= pair.width || pair.credit % 500 !== 0)
        throw Error('Invalid limits or no eligible net credit.');
      if (risk > cap) throw Error('Paper risk exceeds the selected cap.');
      position = Object.freeze({...pair, risk, fee, opened:now, received:data.received});
    },
    close(data, now) {
      if (!position || !data || !(data.received > position.received) ||
          !(data.received >= position.opened)) throw Error('Fetch a newer snapshot to close.');
      const p = position;
      const {debit} = paperPair(data,p.shortId,p.longId,now);
      if (debit < 0 || debit > p.width) throw Error('Close quote outside spread bounds.');
      closed.push({...p, debit, closed:now, pnl:p.credit - debit - p.fee});
      position = null;
    }
  };
}
