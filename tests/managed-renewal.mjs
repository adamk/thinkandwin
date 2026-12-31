import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

if(process.platform!=='win32')test('managed renewal precedes the unchanged reader cutoff',()=>{
  execFileSync('python3',['-IB',fileURLToPath(new URL('./managed_renewal.py',import.meta.url))]);
});
