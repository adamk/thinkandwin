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
