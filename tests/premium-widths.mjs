import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const read=f=>readFileSync('ui/'+f+'.js','utf8');
const core=read('costs')+'\n'+read('premium');
const bench=runInNewContext(core+'\npremiumBench');
const now=Date.parse('2026-12-23T15:02:30Z');
function chain(){
  const quotes=[];
  for(const side of ['P','C'])for(const d of [5,10,15]){
    const sign=side==='P'?-1:1;
    for(const width of [0,10,20]){
      const strike=7300+sign*(200-d*10+width);
      const bid=width===20?.4:width===10?.8:1+d/10;
      quotes.push({strike,side,time:now-100,delta:width?null:sign*d/100,bid,ask:bid+.05,
        symbol:'SPXW  261223'+side+String(strike*1000).padStart(8,'0')});
    }
  }
  return {quotes,received:now,date:'2026-12-23',spot:7300};
}
test('one unchanged full chain supplies all 18 natural credits, including width-specific ICs',()=>{
  const data=chain(),copy=structuredClone(data),f=bench.measure(data,now);
  assert.deepEqual(data,copy);
  for(const w of [10,20]){
    const rows=f.byWidth[w];
    assert.equal(Object.keys(bench.credits(f,w)).length,9);
    for(const d of [5,10,15]){
      const credit=100+d*10-(w===10?85:45);
      for(const side of ['P','C']){
        const q=rows[side+d];
        assert.equal(q.credit,credit);
        assert.equal(q.long-q.short,(side==='P'?-1:1)*w);
      }
      assert.equal(rows['I'+d].credit,2*credit);
    }
  }
  assert.equal(bench.measure({...data,targeted:true},now),null);
});
test('missing, crossed, zero bid, zero size or stale wings only exclude their own width',()=>{
  for(const w of [10,20])for(const patch of [null,{bid:0},{askSize:0},{bid:6},{time:now-5000},{time:now-1601}]){
    const data=chain(),index=data.quotes.findIndex(q=>q.strike===7200-w);
    if(patch)Object.assign(data.quotes[index],patch);
    else data.quotes.splice(index,1);
    const rows=bench.measure(data,now).byWidth;
    assert.equal(rows[w].P10,null);assert.equal(rows[w].I10,null);
    assert.ok(rows[w].C10&&rows[30-w].I10);
  }
});
test('each width independently selects the best eligible short in the same frame',()=>{
  const data=chain();
  data.quotes=data.quotes.filter(q=>q.strike!==7190);
  for(const [strike,delta,bid] of [[7195,-.08,1.8],[7185,null,.55]]){
    data.quotes.push({...data.quotes[0],symbol:'SPXW  261223P0'+strike+'000',strike,delta,bid,ask:bid+.05});
  }
  const {byWidth}=bench.measure(data,now);
  assert.equal(byWidth[10].P10.short,7195);
  assert.equal(byWidth[20].P10.short,7200);
});
test('both widths enforce strict age and four-leg synchronization independently of ticket mode',()=>{
  for(const [age,gap,ok] of [[4999,1500,true],[5000,1500,false],[4999,1501,false]]){
    const data=chain();
    for(const q of data.quotes)q.time=now-age+(q.side==='P'?0:gap);
    const f=bench.measure(data,now);
    for(const w of [10,20])assert.equal(!!f.byWidth[w].I10,ok);
  }
});
const day='261223',iso=d=>'20'+d.slice(0,2)+'-'+d.slice(2,4)+'-'+d.slice(4);
const scope={day,slot:600,close:960};
function rows(n=40,slot=600){
  return Array.from(bench.priorDays(day)).slice(0,n).reverse().map(d=>[iso(d),slot,
    30,35,64,40,50,85,70,90,150, 80,90,160,150,160,295,175,190,350]);
}
const resource=rows=>({schema:'spxw-10-20-natural-cents-v2',provider:'ThetaData',sourceSha256:'a'.repeat(64),rows});
test('independent distributions and sampled condor values, with per-width Schwab overlap and takeover',()=>{
  const ref=bench.reference(resource(rows()));
  const narrow=ref.lookup(scope,false,10),wide=ref.lookup(scope,false,20);
  assert.equal(narrow[0].I10,85);assert.equal(wide[0].I10,295);
  const local=narrow.slice(0,19).map(({day})=>({day,P10:110}));
  const a=bench.rating(100,'P10',local,narrow,10),b=bench.rating(100,'P10',[],wide,20);
  assert.equal(a.rank,100);assert.equal(a.median,40);assert.equal(a.n,21);assert.equal(a.schwabCount,19);
  assert.equal(b.rank,0);assert.equal(b.median,150);assert.equal(b.schwabCount,0);
  assert.equal(bench.rating(100,'P10',local,narrow.slice(0,38),10).rank,undefined);
  local.push({day:narrow[19].day,P10:110});
  assert.equal(bench.rating(100,'P10',local,narrow,10).source,'Schwab');
  assert.equal(bench.rating(100,'P10',local,narrow,10).rank,0);
  assert.equal(bench.rating(100,'C10',local,narrow,10).source,'ThetaData');
});
test('no v1 cross-width fallback and no impossible credits or duplicate rows in v2',()=>{
  const r=rows(1)[0];
  const ref=bench.reference({...resource([[...r.slice(0,2),...r.slice(11)]]),schema:'spxw-20-natural-cents-v1'});
  assert.equal(ref.lookup(scope,false,10).length,0);assert.equal(ref.lookup(scope)[0].P10,150);
  for(const [i,v] of [[2,1000],[3,-1],[4,0],[7,1.5],[10,'20'],[11,2000]]){
    const bad=r.slice();bad[i]=v;
    assert.throws(()=>bench.reference(resource([bad])));
  }
  assert.throws(()=>bench.reference(resource([r,r])));
  assert.equal(bench.compare(90,Array(20).fill(1100),10).n,0);
  assert.equal(bench.compare(90,Array(20).fill(1100),20).n,20);
});
test('both references respect shortened-session opt-in and regular-only previous 60 days',()=>{
  const short={day:'261224',close:780,slot:590};
  const ref=bench.reference(resource(rows(60,770)));
  for(const w of [10,20]){
    assert.equal(ref.lookup(short,false,w).length,0);
    assert.equal(ref.lookup(short,true,w).length,59);
    assert.equal(ref.lookup({...scope,slot:770},false,w).length,60);
    assert.equal(ref.lookup({...scope,slot:770,day:'261222'},false,w).length,59);
  }
});
test('offline preparation binds both widths to the source, validates counts and rejects edits',t=>{
  const dir=mkdtempSync(join(tmpdir(),'dual-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const raw=join(dir,'source.json'),input=join(dir,'rows.json'),dest=join(dir,'out.json');
  const values=rows(20),source=JSON.stringify({schema:'spxw-dual-source-v2',rows:values});
  const pin=createHash('sha256').update(source).digest('hex');
  writeFileSync(raw,source);
  const run=()=>spawnSync(process.execPath,['tools/prepare-premium.mjs',raw,pin,input,dest,'2026-12-23'],{encoding:'utf8'});
  writeFileSync(input,JSON.stringify(rows(21)));assert.equal(run().status,1);
  writeFileSync(input,JSON.stringify(values));const result=run();
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).eligible,18);
  for(const w of [10,20])assert.equal(JSON.parse(result.stdout).byWidth[w].values,180);
  assert.deepEqual(JSON.parse(readFileSync(dest)).rows,values);
});

function display(saved={},databases=async()=>[],observe=async()=>[]){
  const fields={},calls=[],window={__TAURI__:{core:{invoke:cmd=>calls.push(cmd)}}};
  const element=()=>({dataset:{},children:[],setAttribute(){},toggleAttribute(){},
    replaceChildren(){this.children=[];},append(...items){this.children.push(...items);}});
  const el=id=>fields[id]??=element();
  el('premiumWidth').value=el('premiumDelta').value='10';
  const storage={...saved,getItem:k=>saved[k]??null,setItem:(k,v)=>saved[k]=v};
  runInNewContext(core+'\npremiumStore=w=>frame=>observe(w,frame);\n'+read('premium-view'),{
    el,window,observe,indexedDB:{databases},localStorage:storage,
    document:{createElement:element,addEventListener(){}},setTimeout(){},clearTimeout(){},
    Date:class extends Date{static now(){return now;}}
  });
  return {window,el,calls,change(id,v){el(id).value=v;el(id).onchange();}};
}
const settle=()=>new Promise(done=>setImmediate(done));
test('new user starts at 10pt/10 delta, both choices persist and history-only upgrades retain 20pt',async()=>{
  const prefs={},a=display(prefs);await settle();
  assert.equal(a.el('premiumTarget').textContent,'10pt · 10Δ');
  a.change('premiumWidth','20');a.change('premiumDelta','15');
  const b=display(prefs);await settle();
  assert.equal(b.el('premiumTarget').textContent,'20pt · 15Δ');
  const c=display({},async()=>[{name:'thinkandwin-premium-v1'}]);
  const d=display({'thinkandwin.paper.defaults.v1':'untouched'});await settle();
  for(const page of [c,d])assert.equal(page.el('premiumWidth').value,'20');
});
test('a late legacy profile probe never overwrites an explicit width choice',async()=>{
  let resolve;
  const page=display({},()=>new Promise(r=>resolve=r));
  page.change('premiumWidth','10');resolve([{name:'thinkandwin-premium-v1'}]);await settle();
  assert.equal(page.el('premiumWidth').value,'10');
});
test('both widths collect in the background, switching and Details cause no quote or storage requests',async()=>{
  const writes=[],page=display({},async()=>[],async(w,f)=>{writes.push([w,f]);return [];});
  await page.window.observePremium(chain());
  assert.equal(writes.length,2);assert.equal(writes[0][1],writes[1][1]);
  for(const w of ['10','20','10']){
    page.change('premiumWidth',w);page.el('premiumPanel').ontoggle();
    assert.equal(page.el('premiumCards').children[0].children[0].children[1].textContent,w==='10'?'1.15':'1.55');
  }
  assert.equal(writes.length,2);assert.deepEqual(page.calls,[]);
});
test('one failed store cannot suppress ratings for the other width or permit false classifications',async()=>{
  const page=display({},async()=>[],async w=>{
    if(w===20)throw Error('Storage blocked');
    return Array.from({length:20},()=>({P10:90}));
  });
  await page.window.observePremium(chain());
  assert.equal(page.el('premiumCards').children[0].dataset.band,'4');
  page.change('premiumWidth','20');
  assert.match(page.el('premiumReason').textContent,/History unavailable/);
  assert.equal(page.el('premiumCards').children[0].dataset.band,undefined);
});

test('legacy persisted keys and first eligible credits survive later frames and reloads in both stores',async()=>{
  const databases=new Map();
  const indexedDB={open(name,version){
    assert.equal(version,1);
    const data=databases.get(name)??new Map();
    databases.set(name,data);
    const req={result:{transaction(table,mode){
      assert.equal(table,'credits');assert.equal(mode,'readwrite');
      const tx={objectStore:()=>({
        get(key){
          const read={result:data.get(JSON.stringify(key))};
          queueMicrotask(()=>read.onsuccess());
          return read;
        },
        put(row,key){data.set(JSON.stringify(key),row);},
        delete(cut){
          for(const k of data.keys())if(JSON.parse(k)[0]<cut[0])data.delete(k);
        }
      })};
      setImmediate(()=>tx.oncomplete());return tx;
    }}};
    queueMicrotask(()=>req.onsuccess());return req;
  }};
  const create=runInNewContext(core+'\npremiumStore',{indexedDB,IDBKeyRange:{upperBound:k=>k}});
  const old='thinkandwin-premium-v1',narrow='thinkandwin-premium-10-v1';
  const today=JSON.stringify([day,600]),prior=JSON.stringify([bench.priorDays(day)[0],600]);
  databases.set(old,new Map([[today,{P10:99}],[prior,{I10:234}]]));
  const f=bench.measure(chain(),now),partial=chain();
  partial.quotes=partial.quotes.filter(q=>q.strike!==7190);
  const ten=create(10),twenty=create(20);
  assert.equal((await twenty(f))[0].I10,234);
  assert.equal((await ten(bench.measure(partial,now))).length,0);
  assert.equal(databases.get(narrow).get(today).I10,undefined);
  await ten(f);
  const changed=chain();
  changed.quotes.find(q=>q.strike===7200).bid=1.8;
  for(const width of [10,20])await create(width)(bench.measure(changed,now));
  assert.equal(databases.get(old).get(today).P10,99);
  assert.equal(databases.get(old).get(today).I10,310);
  assert.equal(databases.get(narrow).get(today).I10,230);
  assert.equal(databases.get(old).size,2);assert.equal(databases.get(narrow).size,1);
  assert.throws(()=>create(15));
});
