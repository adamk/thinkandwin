import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
test('launch check, no overlapping requests, manual retry and offline state',async()=>{
 const html=readFileSync('ui/index.html','utf8');
 const version=JSON.parse(readFileSync('src-tauri/tauri.conf.json')).version;
 assert.ok(html.includes('Version '+version+' · '));
 for(const id of ['checkUpdates','updateStatus','updateBadge'])assert.ok(html.includes('id="'+id+'"'));
 const fields={aboutApp:{querySelectorAll:()=>[]}};
 const document={getElementById:id=>fields[id]??={hidden:true}};
 let calls=0, next='0.1.0-beta.10';
 const invoke=async cmd=>{assert.equal(cmd,'check_updates');calls++;if(next==='fail')throw Error();return next;};
 runInNewContext(readFileSync('ui/brand.js','utf8'),{document,window:{__TAURI__:{core:{invoke}}}});
 assert.equal(calls,1);
 await fields.checkUpdates.onclick();
 await new Promise(setImmediate);
 assert.equal(calls,1);
 assert.equal(fields.updateBadge.hidden,false);
 assert.ok(fields.updateStatus.textContent.includes(next));
 next=null;await fields.checkUpdates.onclick();
 assert.equal(fields.updateBadge.hidden,true);
 next='fail';await fields.checkUpdates.onclick();
 assert.match(fields.updateStatus.textContent,/Could not check/);
 assert.equal(fields.checkUpdates.disabled,false);
 assert.equal(calls,3);
});

test('update requires a click, blocks active paper orders, handles failure and prevents duplicates',async()=>{
 const calls=[],done={},fields={aboutApp:{querySelectorAll:()=>[],querySelector:()=>done}};
 const document={getElementById:id=>fields[id]??={hidden:true}};
 let journal='invalid';
 const localStorage={getItem:()=>journal};
 const invoke=async (cmd,args)=>{
   if(cmd==='check_updates')return '0.1.0-beta.9';
   calls.push([cmd,args.version]);throw 'Live order pending';
 };
 runInNewContext(readFileSync('ui/brand.js','utf8'),{document,localStorage,window:{__TAURI__:{core:{invoke}}}});
 await new Promise(setImmediate);
 assert.equal(fields.installUpdate.hidden,false);
 await fields.installUpdate.onclick();
 for(const phase of ['Working','Open','Closing']){
   journal=JSON.stringify({order:{phase}});
   await fields.installUpdate.onclick();
 }
 assert.equal(calls.length,0);
 journal=null;
 await Promise.all([fields.installUpdate.onclick(),fields.installUpdate.onclick()]);
 assert.deepEqual(calls,[['install_update','0.1.0-beta.9']]);
 assert.equal(fields.updateStatus.textContent,'Live order pending');
 assert.equal(done.disabled,false);
});

test('Paper restart confirms a saved position, respects Live and recovers on fresh quotes',async()=>{
 const read=name=>readFileSync('ui/'+name+'.js','utf8');
 let now=Date.UTC(2026,11,17,17),quoteTime=now,online=false;
 const order={date:'2026-12-17',phase:'Open',qty:20,filled:20,closed:0,gross:33500,paid:0,
   fee:65,slip:0,width:100000,take:70,stop:2,nearest:true,batch:5,st:now,lt:now,
   short:'SPXW  261217P07125000',long:'SPXW  261217P07115000'};
 let raw=JSON.stringify({order,history:[],net:-100,day:{date:order.date,trades:3,pnl:-100}});
 const storage={getItem:k=>k==='thinkandwin.shadow.v1'?raw:null,setItem:(_,v)=>raw=v};
 const calls=[];
 const invoke=async(cmd,args)=>{
   calls.push(cmd);
   if(cmd==='check_updates')return '0.1.0-beta.9';
   if(cmd==='install_update')throw 'Live operation pending';
   if(cmd==='paper_spx_close'){assert.equal(args.date,order.date);return null;}
   assert.equal(cmd,'monitor_pair');
   assert.equal(args.short,order.short);
   if(!online)throw 'Quotes stale or out of sync.';
   return {date:order.date,quotes:[7125,7115].map((strike,i)=>({symbol:i?order.long:order.short,
     strike,side:'P',time:quoteTime,bid:i?.10:.14,ask:i?.15:.15}))};
 };
 async function boot(){
   let timer;
   const nodes={aboutApp:{querySelectorAll:()=>[],querySelector:()=>({})}};
   const el=id=>nodes[id]??={value:'',setAttribute(){}};
   const window={__TAURI__:{core:{invoke}},scrollTo(){}};
   runInNewContext(['brand','book','costs','simulated','shadow','tabs'].map(read).join('\n'),{
     window,document:{getElementById:el},localStorage:storage,el,dollars:String,
     Date:class extends Date{static now(){return now;}},
     setTimeout:(fn,ms)=>{if(ms===2000)timer=fn;return fn;},clearTimeout:fn=>{if(fn===timer)timer=null;}
   });
   await new Promise(setImmediate);
   return {window,el,tick:()=>timer()};
 }
 const {window,el}=await boot();
 const start=el('installUpdate'),confirm=el('confirmPaperRestart');
 await start.onclick();
 assert.equal(confirm.hidden,false);
 assert.match(el('updateStatus').textContent,/may miss exits/);
 el('aboutApp').onclose();
 assert.equal(confirm.hidden,true);
 await start.onclick();
 window.liveRestartBlocked=true;
 await confirm.onclick();
 assert.match(el('updateStatus').textContent,/Check Live/);
 window.liveRestartBlocked=false;
 await start.onclick();
 const saved=raw;
 raw=JSON.stringify({order:{...order,phase:'Closing'}});
 await confirm.onclick();
 assert.match(el('updateStatus').textContent,/working Paper/);
 raw=null;
 await start.onclick();
 assert.match(el('updateStatus').textContent,/Cannot verify/);
 raw=saved;
 assert.ok(!calls.includes('install_update'));
 await start.onclick();await confirm.onclick();
 assert.equal(el('updateStatus').textContent,'Live operation pending');
 assert.equal(raw,saved);
 assert.equal(calls.filter(c=>c==='install_update').length,1);
 const restored=await boot();
 assert.match(restored.el('shAlert').textContent,/suspended/i);
 assert.equal(raw,saved);
 online=true;
 await restored.tick();
 assert.equal(JSON.parse(raw).order.phase,'Open');
 quoteTime=now+=2000;
 await restored.tick();
 assert.equal(JSON.parse(raw).order.phase,'Closing');
 assert.equal(JSON.parse(raw).order.reason,'Target');
 assert.equal(JSON.parse(raw).order.closed,0);
 assert.equal(JSON.parse(raw).day.trades,3);
 assert.equal(restored.el('shEntries').textContent,'4 used');
 now+=86400000;
 const count=calls.length;
 const expired=await boot();
 assert.match(expired.el('shStatus').textContent,/expired/);
 assert.deepEqual(calls.slice(count),['check_updates','paper_spx_close']);
});
