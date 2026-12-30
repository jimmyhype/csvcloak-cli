import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const BIN = path.resolve('bin/csvcloak.mjs');

test('csvcloak CLI --version', () => {
  const out = execFileSync(process.execPath, [BIN, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(out, '0.2.1');
});

test('csvcloak CLI sample -> mask -> rehydrate plaintext & encrypted round-trip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csvcloak-cli-'));
  try {
    const sampleCsv = path.join(dir, 'sample.csv');
    const sampleAi = path.join(dir, 'ai.md');
    execFileSync(process.execPath, [BIN, 'sample', '--out', sampleCsv, '--ai-out', sampleAi]);

    const safeCsv = path.join(dir, 'safe.csv');
    const mapJson = path.join(dir, 'map.json');
    const maskOut = JSON.parse(
      execFileSync(process.execPath, [BIN, 'mask', sampleCsv, '--map', mapJson, '--out', safeCsv, '--json'], {
        encoding: 'utf8',
      }),
    );
    assert.equal(maskOut.ok, true);
    assert.equal(maskOut.preset, 'qbo');
    assert.equal(maskOut.reconciled, true);
    assert.equal(maskOut.deltaCents, 0);

    const safeText = fs.readFileSync(safeCsv, 'utf8');
    assert.ok(!safeText.includes('Acme Cloud Consulting LLC'));
    assert.ok(safeText.includes('[VENDOR_001]'));

    const restoredPath = path.join(dir, 'restored.md');
    const rehOut = JSON.parse(
      execFileSync(process.execPath, [BIN, 'rehydrate', sampleAi, '--map', mapJson, '--out', restoredPath, '--json'], {
        encoding: 'utf8',
      }),
    );
    assert.ok(rehOut.restoredCount >= 7);
    assert.ok(rehOut.unmatchedTokens.includes('[VENDOR_999]'));
    const restoredText = fs.readFileSync(restoredPath, 'utf8');
    assert.ok(restoredText.includes('Acme Cloud Consulting LLC'));
    assert.ok(restoredText.includes('Jordan Rivera'));

    // Encrypted map round-trip
    const encMap = path.join(dir, 'map.enc.json');
    const encSafe = path.join(dir, 'safe2.csv');
    execFileSync(process.execPath, [BIN, 'mask', sampleCsv, '--map', encMap, '--out', encSafe, '--passphrase', 'cli-secret-42']);
    assert.ok(!fs.readFileSync(encMap, 'utf8').includes('Acme Cloud Consulting LLC'));
    const encRestored = path.join(dir, 'restored2.md');
    execFileSync(process.execPath, [BIN, 'rehydrate', sampleAi, '--map', encMap, '--out', encRestored, '--passphrase', 'cli-secret-42']);
    assert.ok(fs.readFileSync(encRestored, 'utf8').includes('Redwood Dental Group'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
