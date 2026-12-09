import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanSettingsBehind } from '../page-sync.mjs';

const f = body => { const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upd-')), 'u.json'); fs.writeFileSync(p, JSON.stringify(body)); return p; };

test('a daily scan file left behind after the update is a problem', () => {
  assert.equal(scanSettingsBehind(f({ current: '0.13.40', latest: '0.13.40', needs_erik: ['.github/workflows/daily-scan.yml'] })),
    '.github/workflows/daily-scan.yml differs from template 0.13.40');
});

test('no problem while an update waits, when nothing differs, or without the file', () => {
  assert.equal(scanSettingsBehind(f({ current: '0.13.39', latest: '0.13.40', needs_erik: ['.github/workflows/daily-scan.yml'] })), null);
  assert.equal(scanSettingsBehind(f({ current: '0.13.40', latest: '0.13.40', needs_erik: [] })), null);
  assert.equal(scanSettingsBehind(f({ current: '0.13.41', latest: '0.13.40', needs_erik: ['.github/workflows/daily-scan.yml'] })), null);
  assert.equal(scanSettingsBehind(null), null);
  assert.equal(scanSettingsBehind(f({ current: '0.13.40', latest: '0.13.40', needs_erik: ['profile/cv.md', '../x'] })), null);
});

