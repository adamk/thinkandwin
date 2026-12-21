import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

test('Linux desktop exposes manual updates and opens project links externally', async () => {
  const link = {dataset: {site: 'github'}};
  const fields = {aboutApp: {querySelectorAll: () => [link]}};
  const document = {getElementById: id => fields[id] ??= {hidden: false}};
  const calls = [];
  const invoke = async (cmd, args) => calls.push([cmd, args?.site]);
  const navigator = {userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15'};
  runInNewContext(readFileSync('ui/brand.js', 'utf8'), {
    document, navigator, window: {navigator, __TAURI__: {core: {invoke}}}
  });
  assert.equal(fields.checkUpdates.hidden, true);
  assert.equal(fields.releaseLink.hidden, false);
  assert.match(fields.updateStatus.textContent, /manual updates/);
  assert.deepEqual(calls, []);
  let intercepted = false;
  await link.onclick({preventDefault() {intercepted = true;}});
  assert.ok(intercepted);
  assert.deepEqual(calls, [['open_project', 'github']]);
});

test('both sign-in panels give the same loopback endpoint and privacy warning', () => {
  const html = readFileSync('ui/index.html', 'utf8');
  for (const id of ['auth', 'accountReturn']) {
    const section = html.split(new RegExp('id="?'+id+'"?[ >]'))[1].split('</p>')[0];
    assert.ok(section.includes('https://127.0.0.1:8182'));
    assert.match(section, /private|never share/i);
  }
});
