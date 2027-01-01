import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const read=file=>readFileSync('ui/'+file+'.js','utf8');
for(const side of ['P','C'])test(side+' live review guards, edit, departure and one explicit send with mock IPC',async()=>{
  const fields={},el=id=>fields[id]??={value:''};
  const now=Date.now(),calls=[];
  let reason='Insufficient buying power',expectedFee=65;
  const quote=(strike,bid)=>({symbol:'SPXW  261216'+side+String(strike*1000).padStart(8,'0'),side,strike,bid,ask:bid+.05,time:now,delta:side==='P'?-.1:.1});
  const quotes=[quote(6900,1),quote(side==='P'?6880:6920,.25)];
  async function invoke(cmd,args){
    calls.push(cmd);
    if(cmd==='schwab_snapshot')return {date:'2026-12-16',received:now,quotes};
    if(cmd==='review_vertical'){
      assert.equal(args.fundingId,'mock-binding');
      assert.equal(args.fee,expectedFee);
      assert.equal(args.short,quotes[0].symbol);
      assert.equal(args.long,quotes[1].symbol);
      assert.equal(args.limit,70);assert.equal(args.quantity,side==='P'?1:2);
      if(side==='P'){assert.equal(args.exits.take,60);assert.equal(args.exits.multiple,20);assert.equal(args.exits.buffer,10);}
      else assert.equal(args.exits,null);
      return {...args,powerSource:'nonMarginable',reason,price:'0.70',risk:193000,expires:now+15000,nonce:'mock'};
    }
    assert.equal(cmd,'send_vertical');
    assert.equal(args.armToken,'mock-arm');assert.equal(args.confirmation,'SEND 1234');
    return 'Mock result';
  }
  const window={entryArm:{current:()=> 'mock-arm'},__TAURI__:{core:{invoke}},loadPortfolio:async()=>{}};
  runInNewContext([read('costs'),read('book'),read('paper').split('(() => {')[0],read('ticket')].join('\n'),
    {el,window,dollars:String,setTimeout(){},clearTimeout(){}});
  async function start(){
    window.resetTicket('1234','mock-binding');el('liveTicket').open=true;window.ticketBudget={power:500000,daily:500000,trades:5};
    Object.assign(el('ltSide'),{value:side});
    el('ltFee').value='0.65';el('ltWidth').value='20';el('ltCap').value=side==='P'?'2000':'4000';el('ltDelta').value='10';
    await el('ltQuote').onclick();
    assert.equal(el('ltPricing').value,'Mid');
    assert.equal(el('ltPrice').value,'0.75');
    for(const mode of ['Mid5','Mid10']){
      el('ltPricing').value=mode;el('ltPricing').oninput();
      assert.equal(el('ltPrice').value,'0.70');
      assert.match(el('ltCosts').textContent,/500 less credit/);
    }
    el('ltPricing').value='Mid';el('ltPricing').oninput();
    assert.match(el('ltCosts').textContent,/round trip 260 .*Net at target 4240/);
    assert.match(el('ltMoney').textContent,/Max ROC 3.90%/);
    assert.equal(el('ltTake').value,'60');
    assert.equal(el('ltStop').value,'20');
    assert.equal(el('ltStopRow').hidden,false);
    assert.equal(el('ltExecution').value,'Limit');
    assert.equal(el('ltExecutionRow').hidden,false);
    assert.equal(el('ltBufferRow').hidden,true);
    if(side==='C'){
      el('ltTake').value='0';el('ltTake').oninput();
      assert.equal(el('ltStopRow').hidden,true);
      assert.equal(el('ltExecutionRow').hidden,true);
      assert.match(el('ltCosts').textContent,/round trip 260 .*7240/);
    }
    if(side==='P'){assert.match(el('ltMoney').textContent,/0.30 pts/);
      el('ltExecution').value='Buffered';el('ltBuffer').value='0.10';el('ltExecution').oninput();
      assert.equal(el('ltMaximum').textContent,1);
      el('ltCap').value='1927.59';el('ltCap').oninput();assert.equal(el('ltReview').disabled,true);
      el('ltCap').value='2000';el('ltCap').oninput();}
    if(side==='C'){el('ltQty').value='2';el('ltQty').oninput();assert.match(el('ltMoney').textContent,/Total credit at limit 15000.*Max loss 385000/);}
    const initial=el('ltQty').value;
    for(const n of [20,30,31]){
      el('ltQty').value=String(n);el('ltQty').oninput();
      if(n===31)assert.equal(el('ltReview').disabled,true);
      else assert.ok(el('ltMoney').textContent.includes('Max loss '+(192500*n)));
    }
    el('ltQty').value=initial;el('ltQty').oninput();
    const mode=v=>{el('ltPricing').value=v;el('ltPricing').oninput();};
    assert.equal(el('ltPrice').readOnly,true);
    mode('Custom');
    assert.equal(el('ltPrice').readOnly,false);
    for(const v of ['','0.701','0.71','0','20']){
      el('ltPrice').value=v;el('ltPrice').oninput();
      assert.equal(el('ltReview').disabled,true);
    }
    el('ltPrice').value='0.80';el('ltPrice').oninput();
    assert.equal(el('ltReview').disabled,false);
    mode('Mid');
    assert.equal(el('ltPrice').value,'0.75');
    mode('Natural');
    assert.equal(el('ltPrice').value,'0.70');
    await el('ltReview').onclick();
  }
  await start();
  assert.match(el('ltSummary').textContent,/Blocked/);
  assert.equal(el('ltConfirm').hidden,true);
  reason=null;
  window.entryArm.current=()=>null;
  await start();
  assert.match(el('ltSummary').textContent,/Arm live entries/);
  assert.equal(calls.filter(x=>x==='review_vertical').length,1);
  window.entryArm.current=()=> 'mock-arm';
  await start();
  assert.match(el('ltSend').textContent,/6900.*0.70 credit.*Max loss/);
  window.entryArm.current=()=> 'different-session';
  await el('ltSend').onclick();
  assert.equal(calls.includes('send_vertical'),false);
  window.entryArm.current=()=> 'mock-arm';
  await start();
  assert.equal(el('ltConfirm').hidden,false);
  assert.match(el('ltSummary').textContent,/Schwab non-marginable/);
  assert.equal(el('ltSend').disabled,false);
  if(side==='P'){
    el('ltFee').value='0.45';el('ltFee').oninput();
    assert.equal(el('ltConfirm').hidden,true);
    assert.match(el('ltCosts').textContent,/round trip 180 /);
    el('ltExtraFee').value='0.12';el('ltExtraFee').oninput();
    assert.match(el('ltCosts').textContent,/round trip 228 /);
    expectedFee=57;
    await el('ltReview').onclick();
    assert.equal(el('ltConfirm').hidden,false);
    el('ltExtraFee').value='0.00';el('ltExtraFee').oninput();
    assert.equal(el('ltConfirm').hidden,true);
    expectedFee=65;
    await start();
  }
  el('ltPricing').value='Custom';el('ltPricing').oninput();await el('ltSend').onclick();
  assert.equal(el('ltConfirm').hidden,true);
  await start();window.resetTicket();await el('ltSend').onclick();
  assert.equal(calls.includes('send_vertical'),false);
  await start();
  el('portfolio').hidden=true;
  await el('ltSend').onclick();
  assert.equal(calls.includes('send_vertical'),false);
  el('portfolio').hidden=false;
  await Promise.all([el('ltSend').onclick(),el('ltSend').onclick()]);
  assert.equal(calls.filter(c=>c==='send_vertical').length,1);
  assert.equal(el('liveReceipt').textContent,'Mock result');
});

test('automatic credit rounds up by a nickel for midpoint and natural',()=>{
  const ctx={};
  runInNewContext(read('costs'),ctx);
  const fields={Price:{},Pricing:{value:'Mid'}},field=k=>fields[k];
  const pair={credit:7100,debit:8200,width:100000};
  assert.equal(ctx.entryCredit(field,pair),8000);
  fields.Pricing.value='Natural';
  assert.equal(ctx.entryCredit(field,pair),7500);
  fields.Pricing.value='Custom';
  fields.Price.value='0.65';
  assert.equal(ctx.entryCredit(field,pair),6500);
});

test('Live scheduled entry preview authorizes a numeric ceiling, never a market close',async()=>{
  const now=Date.parse('2026-12-16T16:00:00Z');
  const fields={},el=id=>fields[id]??={value:''},reviews=[];
  const quotes=[6900,6880].map((strike,i)=>({symbol:'SPXW  261216P0'+strike+'000',side:'P',strike,
    bid:i?.25:1,ask:i?.30:1.05,time:now,delta:-.1}));
  const window={entryArm:{current:()=> 'mock-arm'},__TAURI__:{core:{invoke:async (cmd,args)=>{
    if(cmd==='schwab_snapshot')return {date:'2026-12-16',received:now,quotes};
    assert.equal(cmd,'review_vertical');
    reviews.push(args);
    return {...args,price:'0.70',risk:193000,expires:now+15000,nonce:'mock'};
  }}}};
  runInNewContext([read('costs'),read('book'),read('paper').split('(() => {')[0],read('ticket')].join('\n'),
    {el,window,Date:class extends Date{static now(){return now;}},dollars:String,setTimeout(){},clearTimeout(){}});
  window.resetTicket('1234');el('liveTicket').open=true;
  window.ticketBudget={power:500000,daily:500000,trades:5};
  for(const [k,v] of Object.entries({Side:'P',Fee:'0.65',Width:'20',Cap:'2000',Delta:'10'}))el('lt'+k).value=v;
  await el('ltQuote').onclick();
  await el('ltReview').onclick();
  const initial=reviews.shift();
  assert.equal(initial.exits.take,60);
  assert.equal(initial.exits.multiple,20);
  assert.equal(initial.exits.buffer,0);
  assert.match(el('ltSummary').textContent,/Capture 60% · Stop 2× actual credit/);
  el('ltTake').value='0';el('ltTake').oninput();
  assert.equal(el('ltSend').disabled,true);
  await el('ltReview').onclick();
  assert.equal(reviews.shift().exits,null);
  assert.match(el('ltSummary').textContent,/Manual exits/);
  el('ltTake').value='100';el('ltTake').oninput();
  assert.equal(el('ltTimeCap').value,'');
  assert.equal(el('ltReview').disabled,false);
  await el('ltReview').onclick();
  assert.deepEqual({...reviews[0].exits.schedule},{day:'261216',minutes:20,cap:1995});
  assert.match(el('ltSummary').textContent,/3:40 PM ET.*Auto limit.*19[.]95/);
  el('ltTimeCap').value='1.25';el('ltTimeCap').oninput();
  assert.equal(el('ltConfirm').hidden,true);
  await el('ltReview').onclick();
  assert.equal(reviews[1].exits.schedule.cap,125);
  el('ltTimeCap').value='';el('ltTimeCap').oninput();
  assert.equal(el('ltConfirm').hidden,true);
  assert.equal(el('ltSend').disabled,true);
});

test('Live auto add shows weighted limits and requires specific authority for cancellation and combined exits',async()=>{
  const now=Date.parse('2026-12-16T16:00:00Z');
  const fields={},el=id=>fields[id]??={value:''};
  const quotes=[6900,6880].map((strike,i)=>({symbol:'SPXW  261216P0'+strike+'000',side:'P',strike,
    bid:i?.25:1,ask:i?.30:1.05,time:now,delta:-.1}));
  const scale={id:'42',quantity:2,protection:{quantity:3,gross:270,take:50,multiple:20,
    target:45,stop:180,buffer:10,cap:190}};
  const window={entryArm:{current:()=> 'mock-arm'},__TAURI__:{core:{invoke:async (cmd,args)=>{
    if(cmd==='schwab_snapshot')return {date:'2026-12-16',received:now,quotes};
    assert.equal(cmd,'review_vertical');
    assert.equal(args.exits,null);
    return {...args,scale,price:'0.70',risk:193000,expires:now+15000,nonce:'mock'};
  }}}};
  runInNewContext([read('costs'),read('book'),read('paper').split('(() => {')[0],read('ticket')].join('\n'),
    {el,window,Date:class extends Date{static now(){return now;}},dollars:String,setTimeout(){},clearTimeout(){}});
  window.resetTicket('1234');el('liveTicket').open=true;
  el('liveTicket').scrollIntoView=()=>{};
  el('ltQty').focus=()=>{};
  window.addLivePosition({id:'42',short:quotes[0].symbol,width:2000});
  assert.equal(el('ltTake').value,'0');
  assert.equal(el('ltStopRow').hidden,true);
  assert.equal(el('ltExecutionRow').hidden,true);
  window.ticketBudget={power:1000000,daily:1000000,trades:5};
  for(const [k,v] of Object.entries({Side:'P',Fee:'0.65',Width:'20',Cap:'7000',Delta:'10',Pricing:'Natural'}))el('lt'+k).value=v;
  await el('ltQuote').onclick();
  await el('ltReview').onclick();
  const review=el('ltSummary').textContent;
  assert.match(review,/3 at projected avg 0.9000 credit/);
  assert.match(review,/Target ≤ 0.45 · Stop ≥ 1.80 .*Limit 1.90/);
  assert.match(review,/cancellation of the unfilled add/);
  assert.doesNotMatch(review+' '+el('ltEstimateNote').textContent,/manual exits/i);
  assert.equal(el('ltSend').disabled,false);
  el('ltQty').value='2';el('ltQty').oninput();
  assert.equal(el('ltSend').disabled,true);
});

test('vertical presets step from rounded midpoint, respect natural and reset for packages',()=>{
  const ctx={};
  runInNewContext(read('costs'),ctx);
  const fields={Side:{value:'P'},Price:{},Pricing:{value:'Mid',options:[{value:'Mid5'},{value:'Mid10'}]}};
  const field=k=>fields[k],pair={credit:14000,debit:15500,width:100000};
  for(const [mode,expected] of [['Mid',15000],['Mid5',14500],['Mid10',14000],['Natural',14000]]){
    fields.Pricing.value=mode;
    assert.equal(ctx.entryCredit(field,pair),expected);
    assert.equal(fields.Price.value,(expected/10000).toFixed(2));
  }
  fields.Pricing.value='Mid10';
  assert.equal(ctx.entryCredit(field,{...pair,credit:14600}),15000);
  for(const credit of [0,-1000,20000])assert.throws(()=>ctx.entryCredit(field,{...pair,credit}));
  fields.Side.value='RIC';ctx.setEntryMode(field);
  assert.equal(fields.Pricing.value,'Mid');
  assert.ok(fields.Pricing.options.every(o=>o.hidden&&o.disabled));
  fields.Side.value='C';ctx.setEntryMode(field);
  assert.ok(fields.Pricing.options.every(o=>!o.hidden&&!o.disabled));
});

function costDesk(localStorage,account='a'.repeat(64)){
  const fields={},el=id=>fields[id]??={value:''},window={};
  runInNewContext([read('costs'),read('book'),read('paper').split('(() => {')[0],read('ticket')].join('\n'),
    {el,window,localStorage,dollars:String,setTimeout(){},clearTimeout(){}});
  window.resetTicket('1234','binding',account);
  return {el,window};
}
test('Schwab Live remembers commission and other fees by account through refresh and reload',()=>{
  const rows=new Map(),storage={getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v)};
  const {el,window}=costDesk(storage);
  assert.equal(el('ltFee').value,'0.65');
  el('ltFee').value='0.45';el('ltFee').oninput();
  assert.equal(rows.size,0);
  el('ltSaveFees').onclick();
  assert.equal(rows.size,1);
  assert.deepEqual(JSON.parse([...rows.values()][0]),{commission:45,extra:0});
  assert.equal(costDesk(storage).el('ltFee').value,'0.45');
  el('ltExtraFee').value='0.12';el('ltExtraFee').oninput();el('ltSaveFees').onclick();
  assert.match(el('ltFeeStatus').textContent,/\$0\.57/);
  window.resetTicket('1234','other','b'.repeat(64));
  assert.equal(el('ltFee').value,'0.65');
  assert.equal(el('ltExtraFee').value,'0.00');
  window.resetTicket('1234','renewed','a'.repeat(64));
  assert.equal(el('ltFee').value,'0.45');
  assert.equal(el('ltExtraFee').value,'0.12');
  window.resetTicket('1234');
  assert.equal(el('ltSaveFees').disabled,true);
  assert.equal(el('ltFee').value,'0.65');
});
test('invalid Live costs cannot overwrite a preference and storage failures are visible',()=>{
  const {el}=costDesk({getItem:()=> '{"commission":45,"extra":-1}',setItem:()=>assert.fail()});
  assert.equal(el('ltFee').value,'');
  assert.match(el('ltFeeStatus').textContent,/unavailable/);
  el('ltExtraFee').value='0.01';
  for(const bad of ['','-1','0.455','99.99','1e2']){
    el('ltFee').value=bad;el('ltSaveFees').onclick();
    assert.match(el('ltFeeStatus').textContent,/99.99/);
  }
  for(const setItem of [()=>{},()=>{throw Error('storage full');}]){
    const {el}=costDesk({getItem:()=>null,setItem});
    el('ltSaveFees').onclick();
    assert.match(el('ltFeeStatus').textContent,/Could not verify/);
  }
});
