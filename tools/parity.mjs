// Run from a trusted public checkout, never from the tree under inspection.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const env = { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0' };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE',
                 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[k];
function git(...args) {
  return execFileSync('git', args, { cwd: root, env, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
}
function requireTrue(ok, message) {
  if (!ok) throw new Error(message);
}
function inventory(commit) {
  requireTrue(/^[a-f0-9]{40}$/.test(commit), 'use the full reviewed public commit ID');
  requireTrue(git('rev-parse', '--verify', commit + '^{commit}').trim() === commit,
    'commit is unavailable in the reference checkout');
  const records = git('ls-tree','-rz','--full-tree',commit).split('\0').filter(Boolean);
  const files = new Map();
  for (const record of records) {
    const row = /^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/.exec(record);
    requireTrue(row && !row[3].includes('\\') && !row[3].split('/').some(s =>
      ['', '..', '.', '.git'].includes(s.toLowerCase())), 'unsupported tree entry');
    files.set(row[3], { mode: row[1], oid: row[2] });
  }
  for (const path of ['src-tauri/Cargo.lock','src-tauri/Cargo.toml','src-tauri/tauri.conf.json',
    'src-tauri/src/http.rs','src-tauri/src/execution.rs','src-tauri/src/auth/disclosure.rs',
    'src-tauri/src/auth/manage/recovery/stress.rs','src-tauri/src/auth/manage/schedule.rs',
    'ui/index.html','ui/execution.js','ui/benchmark.js','tests/scheduled-exits.mjs','tools/parity.mjs']) {
    requireTrue(files.has(path), 'public reference lacks required shared components');
  }
  return files;
}
function verify(dir, expected) {
  requireTrue(lstatSync(dir).isDirectory(), 'candidate must be a real directory');
  const seen = new Map();
  const directories = new Set();
  for (const path of expected.keys()) {
    for (let p = path; p.includes('/');) {
      p = p.slice(0, p.lastIndexOf('/'));
      directories.add(p);
    }
  }
  function visit(prefix) {
    for (const name of readdirSync(join(dir,prefix))) {
      const path = prefix + name;
      if (path === '.git') continue;
      const absolute = join(dir,path);
      const stat = lstatSync(absolute);
      if (stat.isDirectory() && directories.has(path)) { visit(path+'/'); continue; }
      const entry = expected.get(path);
      requireTrue(entry && stat.isFile(), 'extra or non-regular input (name suppressed)');
      requireTrue(process.platform === 'win32' ||
        Boolean(stat.mode & 0o111) === (entry.mode === '100755'), 'executable bit differs: '+path);
      const bytes = readFileSync(absolute);
      const hash = createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
      requireTrue(hash === entry.oid, 'content differs: '+path);
      seen.set(path,bytes);
    }
  }
  visit('');
  for (const path of expected.keys()) requireTrue(seen.has(path), 'missing: '+path);
  return seen;
}
function digest(files) {
  const h = createHash('sha256');
  for (const path of [...files.keys()].sort()) {
    const bytes = files.get(path);
    h.update(path+'\0'+bytes.length+'\0').update(bytes);
  }
  return h.digest('hex');
}
function run([commit, candidate, flag, out, ...rest]) {
  requireTrue(candidate && !rest.length && (flag === undefined || (flag === '--export' && out)),
    'usage: node tools/parity.mjs PUBLIC_COMMIT CLEAN_SOURCE [--export NEW_DIRECTORY]');
  const expected = inventory(commit);
  const check = readFileSync(fileURLToPath(import.meta.url));
  requireTrue(createHash('sha1').update('blob '+check.length+'\0').update(check).digest('hex')
    === expected.get('tools/parity.mjs').oid, 'checker differs from reviewed reference');
  const files = verify(resolve(candidate),expected);
  const sha256 = digest(files);
  if (out) {
    const dest = resolve(out);
    const parent = realpathSync(dirname(dest));
    const source = realpathSync(candidate);
    requireTrue(parent !== source && !parent.startsWith(source+sep), 'export outside source');
    mkdirSync(dest,{mode:0o700});
    // Only materialize the already verified bytes. Never reuse a build directory.
    for (const [path,bytes] of files) {
      const target = join(dest,path);
      mkdirSync(dirname(target),{recursive:true});
      writeFileSync(target,bytes,{flag:'wx',mode:expected.get(path).mode==='100755'?0o755:0o644});
    }
    requireTrue(digest(verify(dest,expected)) === sha256, 'export readback mismatch');
  }
  const { version } = JSON.parse(files.get('src-tauri/tauri.conf.json'));
  console.log(JSON.stringify({schema:1,result:'SOURCE_PARITY_PASS',commit,
    tree:git('rev-parse',commit+'^{tree}').trim(),version,files:files.size,sha256,exported:!!out}));
}
try { run(process.argv.slice(2)); }
catch (error) {
  // Never print file contents, unrecognized filenames or private paths in build logs.
  console.error('SOURCE_PARITY_STOP: '+(error.code || error.status != null ?
    'filesystem or Git operation failed' : error.message));
  process.exitCode = 1;
}
