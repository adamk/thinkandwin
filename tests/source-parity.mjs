// Run the standalone release gate against synthetic clean and drifted checkouts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,cpSync,readFileSync,writeFileSync,unlinkSync,symlinkSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

test('shared source gate enforces an exact build tree',async t=>{
  const tmp=mkdtempSync(join(tmpdir(),'source-parity-'));
  t.after(()=>rmSync(tmp,{force:true,recursive:true}));
  const ref=join(tmp,'ref'), copy=join(tmp,'candidate'), out=join(tmp,'export');
  const runGit=(...args)=>execFileSync('git',args,{cwd:ref,encoding:'utf8'}).trim();
  for (const path of ['tools','src-tauri/src','src-tauri/Cargo.lock','src-tauri/Cargo.toml',
      'src-tauri/tauri.conf.json','ui','tests/scheduled-exits.mjs','.gitignore']) {
    cpSync(path,join(ref,path),{recursive:true});
  }
  runGit('init','-q');
  runGit('config','core.autocrlf','false');
  runGit('add','-f','.');
  const tree=runGit('write-tree');
  const sha=runGit('-c','user.name=Test','-c','user.email=test@example.invalid',
     '-c','commit.gpgsign=false','commit-tree',tree,'-m','fixture');
  cpSync(ref,copy,{recursive:true,filter:path=>path!==join(ref,'.git')});
  const check=(commit=sha,source=copy,...args)=>spawnSync(process.execPath,
    [join(ref,'tools/parity.mjs'),commit,source,...args],{encoding:'utf8'});
  function reject(result){
    assert.equal(result.status,1);
    assert.match(result.stderr,/SOURCE_PARITY_STOP/);
    assert.doesNotMatch(result.stderr,/sensitive-local-name|sensitive-value/);
    assert.equal(result.stdout,'');
  }
  await t.test('clean export is reproducible and cannot overwrite a previous build',()=>{
    const r=check(sha,copy,'--export',out);
    assert.equal(r.status,0,r.stderr);
    const receipt=JSON.parse(r.stdout);
    assert.equal(receipt.commit,sha);
    assert.equal(receipt.tree,tree);
    assert.equal(receipt.sha256,JSON.parse(check(sha,out).stdout).sha256);
    reject(check(sha,copy,'--export',out));
    reject(check(sha,copy,'--export',join(copy,'out')));
    assert.ok(!existsSync(join(out,'.git')));
  });
  await t.test('rejects moving references and invalid pins',()=>{
    for(const pin of ['HEAD',sha.slice(0,8),tree,'0'.repeat(40)])reject(check(pin));
  });
  for(const path of ['src-tauri/src/http.rs','src-tauri/src/auth/ticket.rs',
    'src-tauri/src/auth/manage/recovery.rs','src-tauri/src/auth/limits.rs',
    'src-tauri/src/execution.rs','src-tauri/src/auth/disclosure.rs','src-tauri/Cargo.lock',
    'src-tauri/tauri.conf.json','ui/simulated.js','ui/execution.js','tests/scheduled-exits.mjs']){
    await t.test('rejects drift in '+path,()=>{
      const f=join(copy,path),before=readFileSync(f);
      try{writeFileSync(f,'sensitive-value');reject(check());}finally{writeFileSync(f,before);}
    });
  }
  await t.test('rejects missing files and ignored input without printing secrets',()=>{
    const f=join(copy,'ui/execution.js'),before=readFileSync(f);
    try{unlinkSync(f);reject(check());}finally{writeFileSync(f,before);}
    const extra=join(copy,'ui/.env.sensitive-local-name');
    try{writeFileSync(extra,'sensitive-value');reject(check());}finally{unlinkSync(extra);}
  });
  if(process.platform!=='win32')await t.test('rejects a link to identical bytes',()=>{
    const f=join(copy,'ui/execution.js'),before=readFileSync(f);
    try{unlinkSync(f);symlinkSync(join(ref,'ui/execution.js'),f);reject(check());}
    finally{unlinkSync(f);writeFileSync(f,before);}
  });
  await t.test('rejects local edits to the reference checker',()=>{
    const f=join(ref,'tools/parity.mjs');
    writeFileSync(f,readFileSync(f,'utf8')+'\n');
    reject(check());
  });
});
