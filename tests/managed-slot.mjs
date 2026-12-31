import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  test('managed update publication, direct migration and recovery', () => {
    execFileSync('python3', ['-IB', fileURLToPath(new URL('managed_slot.py', import.meta.url))]);
  });
}
