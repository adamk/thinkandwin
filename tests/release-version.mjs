import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('release version agrees across package, lock, Tauri and About UI', () => {
  const toml = readFileSync('src-tauri/Cargo.toml', 'utf8');
  const lock = readFileSync('src-tauri/Cargo.lock', 'utf8').replaceAll('\r\n', '\n');
  const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  const html = readFileSync('ui/index.html','utf8');
  const version = config.version;
  assert.equal(version, '0.1.1-beta.5.25');
  assert.match(toml, new RegExp('^version = "' + version.replaceAll('.', '\\.') + '"$', 'm'));
  assert.match(lock, new RegExp('name = "thinkandwin"\\nversion = "' + version.replaceAll('.', '\\.') + '"'));
  assert.ok(html.includes('Version ' + version + ' · Public'));
  assert.equal(config.identifier, 'app.thinkandwin.desktop');
  assert.equal(config.plugins.updater.requireSignedVersion, true);
});
