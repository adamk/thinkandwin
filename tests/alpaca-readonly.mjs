import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadOnlyClient, expirationCode } from '../tools/alpaca/alpaca-readonly.mjs';
import { readSnapshot } from '../tools/alpaca/snapshot.mjs';

const at='2026-12-18T15:00:04Z';
const put=(strike,code='261218')=>`SPXW${code}P${String(strike*1000).padStart(8,'0')}`;
const q=(bid,ask,delta)=>({latestQuote:{bp:bid,ap:ask,bs:5,as:5,t:at},greeks:delta==null?{}:{delta}});
function mock(sequence){
  const calls=[];let i=0;
  const fetchImpl=async(url,opts)=>{
    calls.push({url,opts});const item=sequence[i++];
    if (!item) throw Error('unexpected extra call');
    return {ok:item.status==null || item.status===200,status:item.status||200,
      json:async()=>item.body};
  };
  return {calls,client:createReadOnlyClient({keyId:'TEST_KEY',secretKey:'TEST_SECRET',fetchImpl})};
}

test('validates exact ISO calendar date before network calls',()=>{
  assert.equal(expirationCode('2026-12-18'),'261218');
  for(const s of ['2026-02-30','2026-13-12','2026/12/18','2026-1-02','']) assert.throws(()=>expirationCode(s));
});

test('read-only option snapshots paginate, filter SPXW and normalize without leaking keys',async()=>{
  const {client,calls}=mock([
    {body:{snapshots:{[put(6900)]:q(1.2,1.3,-.1),'SPX261218P06890000':q(2,3,-.1)},next_page_token:'NEXT'}},
    {body:{snapshots:{[put(6890)]:q(.3,.4,-.05),[put(6880,'261221')]:q(.1,.2,-.02)},next_page_token:null}},
  ]);
  const data=await client.getOptionChain({date:'2026-12-18',feed:'opra'});
  assert.equal(data.rows.length,2);
  assert.equal(data.rows[0].delta,-.1);
  assert.equal(data.source.pages,2);
  assert.equal(data.source.feedRequested,'opra');
  assert.equal(data.source.feedVerifiedIndependently,false);
  assert(calls.every(c=>c.opts.method==='GET'&&c.opts.redirect==='error'));
  assert(calls.every(c=>c.opts.headers['APCA-API-KEY-ID']==='TEST_KEY'));
  assert(calls.every(c=>!c.url.includes('TEST_SECRET')));
  assert.equal(new URL(calls[0].url).searchParams.get('feed'),'opra');
  assert.equal(new URL(calls[1].url).searchParams.get('page_token'),'NEXT');
});

test('indicative must be explicitly selected and cannot be silently relabeled OPRA',async()=>{
  const {client,calls}=mock([{body:{snapshots:{[put(6900)]:q(1.1,1.2)},next_page_token:null}}]);
  const d=await client.getOptionChain({date:'2026-12-18',feed:'indicative'});
  assert.equal(d.rows[0].feed,'indicative');
  assert.equal(new URL(calls[0].url).searchParams.get('feed'),'indicative');
  await assert.rejects(client.getOptionChain({date:'2026-12-18',feed:'fake'}),/Feed/);
});

test('denied OPRA entitlement fails closed, no automatic indicative fallback',async()=>{
  const {client,calls}=mock([{status:403,body:{message:'Denied'}}]);
  await assert.rejects(client.getOptionChain({date:'2026-12-18',feed:'opra'}),/HTTP 403/);
  assert.equal(calls.length,1);
});

test('incomplete multi-page chain and duplicate contracts fail closed',async()=>{
  let x=mock([{body:{snapshots:{[put(6900)]:q(1,1.1)},next_page_token:'MORE'}}]);
  await assert.rejects(x.client.getOptionChain({date:'2026-12-18',maxPages:1}),/incomplete/);
  x=mock([{body:{snapshots:{[put(6900)]:q(1,1.1)},next_page_token:'MORE'}},
          {body:{snapshots:{[put(6900)]:q(1,1.1)},next_page_token:null}}]);
  await assert.rejects(x.client.getOptionChain({date:'2026-12-18'}),/Duplicate/);
  x=mock([{body:{snapshots:{},next_page_token:'LOOP'}},{body:{snapshots:{},next_page_token:'LOOP'}}]);
  await assert.rejects(x.client.getOptionChain({date:'2026-12-18'}),/pagination loop/);
});

test('paper account returns minimized read-only fields, and SPX index value is separate',async()=>{
  const {client,calls}=mock([
    {body:{account_number:'SENSITIVE',equity:'10000',buying_power:'8000',status:'ACTIVE',options_trading_level:3}},
    {body:{values:{SPX:{v:6900.25,t:at}}}},
  ]);
  const account=await client.getPaperAccount();
  assert.equal(account.optionsLevel,3);
  assert.equal(account.account_number,undefined);
  const spot=await client.getSpxSpot();
  assert.equal(spot.spot,6900.25);
  assert.equal(new URL(calls[1].url).pathname,'/v1beta1/indices/latest/values');
});

test('contracts reject AM SPX, wrong root, wrong expiration and non-European',async()=>{
  const contract=(symbol,overrides={})=>({symbol,root_symbol:'SPXW',underlying_symbol:'SPX',expiration_date:'2026-12-18',style:'european',tradable:true,...overrides});
  const {client}=mock([{body:{option_contracts:[
    contract(put(6890)),contract('SPX261218P06890000'),
    contract(put(6880),{expiration_date:'2026-12-21'}),
    contract(put(6870),{style:'american'}),
  ],next_page_token:null}}]);
  assert.deepEqual(await client.getSpxwContracts({date:'2026-12-18'}),[put(6890)]);
});

test('readSnapshot handles missing SPX subscription without fabricating spot',async()=>{
  const fake={
    getTargetedChain:async()=>({rows:[{symbol:put(6890),bid:.8,ask:1,delta:null,time:Date.parse(at)}],source:{provider:'Alpaca',feedRequested:'opra'}}),
    getSpxSpot:async()=>{throw Error('HTTP 403')},
    getPaperAccount:async()=>({type:'paper',status:'ACTIVE'})
  };
  const data=await readSnapshot({date:'2026-12-18',client:fake,includeAccount:true,now:Date.parse(at)});
  assert.equal(data.spot,null);assert.equal(data.account.type,'paper');
  assert(data.warnings.some(w=>w.includes('HTTP 403')));
  assert.equal(data.kind,'thinkandwin-Alpaca-readonly-v1');
});


test('targeted collector gets exact SPXW contract list and batches 100 snapshots per GET',async()=>{
  const symbols=Array.from({length:101},(_,i)=>put(6000+i));
  const {client,calls}=mock([
    {body:{option_contracts:symbols.map(symbol=>({symbol,root_symbol:'SPXW',underlying_symbol:'SPX',expiration_date:'2026-12-18',style:'european',tradable:true})),next_page_token:null}},
    {body:{snapshots:Object.fromEntries(symbols.slice(0,100).map(symbol=>[symbol,q(1,1.1)])),next_page_token:null}},
    {body:{snapshots:{[symbols[100]]:q(1,1.1)},next_page_token:null}},
  ]);
  const data=await client.getTargetedChain({date:'2026-12-18',feed:'opra'});
  assert.equal(data.rows.length,101);
  assert.equal(data.source.contractCount,101);
  assert.equal(data.source.pages,2);
  assert.equal(new URL(calls[0].url).pathname,'/v2/options/contracts');
  assert.equal(new URL(calls[1].url).pathname,'/v1beta1/options/snapshots');
  assert.equal(new URL(calls[1].url).searchParams.get('symbols').split(',').length,100);
  assert.equal(new URL(calls[2].url).searchParams.get('symbols').split(',').length,1);
  assert(calls.every(c=>c.opts.method==='GET'));
});

test('targeted collection refuses unrequested symbols or partial pages and counts missing quotes',async()=>{
  const contract=symbol=>({symbol,root_symbol:'SPXW',underlying_symbol:'SPX',expiration_date:'2026-12-18',style:'european',tradable:true});
  let m=mock([{body:{option_contracts:[contract(put(6900)),contract(put(6890))],next_page_token:null}},
    {body:{snapshots:{[put(6900)]:q(1,1.1)},next_page_token:null}}]);
  let r=await m.client.getTargetedChain({date:'2026-12-18'});
  assert.equal(r.source.missingQuotes,1);
  m=mock([{body:{option_contracts:[contract(put(6900))],next_page_token:null}},
    {body:{snapshots:{[put(6800)]:q(1,1.1)},next_page_token:null}}]);
  await assert.rejects(m.client.getTargetedChain({date:'2026-12-18'}),/unrequested/);
  m=mock([{body:{option_contracts:[contract(put(6900))],next_page_token:null}},
    {body:{snapshots:{},next_page_token:'MORE'}}]);
  await assert.rejects(m.client.getTargetedChain({date:'2026-12-18'}),/Incomplete batch/);
});

test('snapshot collector loads without credentials or a network call',async()=>{
  const {execFileSync}=await import('node:child_process');
  assert.match(execFileSync(process.execPath,['tools/alpaca/collect.mjs','--help'],{encoding:'utf8'}),/GET endpoints/);
});
