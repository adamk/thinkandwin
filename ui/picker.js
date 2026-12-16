'use strict';
const snapshot = demoChain();
function showChain() {
  const list = el('choices');
  list.replaceChildren();
  if (el('scenario').value !== 'ok') {
    list.textContent = 'Return to Same day to view the chain.';
    return;
  }
  const side = el('side').value;
  const width = el('width').valueAsNumber;
  for (let strike = 6780; strike <= 6820; strike += 5) {
    let pair;
    try { pair = vertical(snapshot, side, strike, width); }
    catch { continue; }
    const b = document.createElement('button');
    b.type = 'button';
    const {short,long,credit} = pair;
    b.textContent = [short.strikePrice + ' / ' + long.strikePrice,
      short.bid.toFixed(2), long.ask.toFixed(2), dollars(credit)].join('    ');
    b.onclick = () => {
      el('strike').value = strike;
      el('credit').value = (credit / 100).toFixed(2);
      render();
    };
    list.append(b);
  }
  if (!list.childElementCount) list.textContent = 'No eligible pairs. Try a 20-point width.';
}
for (const id of ['side','width','scenario']) el(id).addEventListener('input', showChain);
showChain();
