// Offline packaging only. Keep the archive, normalized rows and bundle outside the checkout.
import {readFileSync,writeFileSync,realpathSync,lstatSync} from 'node:fs';
import {dirname,relative,resolve,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {runInNewContext} from 'node:vm';

const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function external(path){
  const rel=relative(root,path);
  if(!isAbsolute(rel)&&!/^\.\.([/\\]|$)/.test(rel))throw Error('Keep private data outside the checkout.');
}
function read(file){
  external(realpathSync(file));
  const stat=lstatSync(file);
  if(!stat.isFile()||!stat.size||stat.size>8388608)throw Error('Invalid private input.');
  return readFileSync(file);
}

function prepare([original,pin,normalized,destination,date,...extra]){
  if(!date||extra.length||!/^20\d\d-\d\d-\d\d$/.test(date))
    throw Error('Expected original.json SHA256 rows.json output.json YYYY-MM-DD');
  const bytes=read(original);
  if(digest(bytes)!==pin)throw Error('Original digest mismatch.');
  const raw=JSON.parse(bytes);
  if(!raw||typeof raw!=='object')throw Error('Missing archive.');
  const rows=JSON.parse(read(normalized));
  const data={schema:'spxw-20-natural-cents-v1',provider:'ThetaData',sourceSha256:pin,rows};
  const source=['costs','premium'].map(n=>readFileSync(resolve(root,'ui',n+'.js'),'utf8')).join('\n');
  const {premiumBench:bench,spxwClose}=runInNewContext(source+'\n({premiumBench,spxwClose})');
  const ref=bench.reference(data);
  const day=date.slice(2).replaceAll('-',''),close=spxwClose(day);
  if(!close||rows.some(row=>row[0]>=date))throw Error('Expected a trading day after the last sample.');
  let buckets=0,eligible=0,forty=0,usable=0;
  for(let slot=570;slot<close;slot+=5){
    const window=ref.lookup({day,slot,close},close!==960);
    for(const key of bench.keys){
      const n=window.filter(q=>bench.valid(q[key])).length;
      buckets++;usable+=n;
      if(n>=bench.minimum)eligible++;
      if(n>=40)forty++;
    }
  }
  const output=Buffer.from(JSON.stringify(data));
  if(!eligible||output.length>1048576)throw Error('No eligible comparisons or resource too large.');
  external(realpathSync(dirname(destination)));
  writeFileSync(destination,output,{flag:'wx',mode:0o600});
  console.log(JSON.stringify({date,experimental:close!==960,sessions:new Set(rows.map(r=>r[0])).size,
    values:rows.reduce((n,r)=>n+r.slice(2).filter(bench.valid).length,0),buckets,usable,eligible,forty,
    bytes:output.length,sha256:digest(output)}));
}
try{prepare(process.argv.slice(2));}
catch(error){
  // Avoid printing input data or private paths.
  console.error('Premium preparation failed.',error.code|| (error instanceof SyntaxError?'Malformed JSON.':
    error.message.startsWith('Invalid premium')?'Invalid premium reference.':
    ['Original digest mismatch.','Keep private data outside the checkout.','No eligible comparisons or resource too large.',
     'Expected a trading day after the last sample.'].includes(error.message)?error.message:'Check inputs and output location.'));
  process.exitCode=1;
}
