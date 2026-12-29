#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expirationCode } from './alpaca-readonly.mjs';
import { collectSnapshotFromEnv } from './snapshot.mjs';
const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = name => {const i=args.indexOf(name);return i >= 0 ? args[i+1] : undefined;};
const help = 'Usage: node tools/alpaca/collect.mjs --date YYYY-MM-DD [--feed opra|indicative] [--account]\n' +
  'Reads ONLY GET endpoints; NEVER places orders. Credentials from environment only.\n' +
  'Writes a sanitized snapshot into ./local-data/ (gitignored).';
if (flag('--help') || flag('-h')) {console.log(help); process.exit(0);}
const date = value('--date');
const feed = value('--feed') ?? 'opra';
try {
  expirationCode(date);
  if (!['opra','indicative'].includes(feed)) throw Error('Use --feed opra or --feed indicative.');
  const snapshot = await collectSnapshotFromEnv({date, feed, includeAccount: flag('--account')});
  await mkdir('local-data', {recursive:true,mode:0o700});
  const path = join('local-data',`SPXW-${date}-${feed}.json`);
  await writeFile(path,JSON.stringify(snapshot,null,2)+'\n',{mode:0o600,flag:'wx'});
  console.log(`Saved ${snapshot.rows.length} SPXW rows to ${path} (read-only, no orders).`);
  console.log(snapshot.warnings.join('\n'));
} catch (e) {
  console.error(`Read-only collection failed: ${e.message}\n${help}`);
  process.exitCode=1;
}
