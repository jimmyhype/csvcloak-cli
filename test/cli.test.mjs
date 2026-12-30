import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { handleMcpRequest, normalizeAllowedDirs } from '../lib/mcp.mjs';
import { fetchAndCloakSimpleFin, normalizeSimpleFinAccounts, parseSimpleFinAccessUrl } from '../lib/simplefin.mjs';
import { isWatchableBankFile, processWatchFile, startFolderWatcher } from '../lib/watch.mjs';

const BIN = path.resolve('bin/csvcloak.mjs');

test('csvcloak CLI --version', () => {
  const out = execFileSync(process.execPath, [BIN, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(out, '0.5.0');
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

test('csvcloak CLI multi-file CSV + OFX/QFX/QBO batch merge shares tokens and preserves Δ $0.00', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csvcloak-batch-'));
  try {
    const csvFile = path.join(dir, 'mercury.csv');
    const qboFile = path.join(dir, 'checking.qbo');
    fs.writeFileSync(
      csvFile,
      'Date (UTC),Description,Amount,Status,Source Account,Bank Description,Mercury Category\n2026-12-01,Northstar Vendor,-120.00,Sent,Main x1111,ACH payment,Software\n',
      'utf8',
    );
    fs.writeFileSync(
      qboFile,
      'OFXHEADER:100\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><ACCTID>99887766</BANKACCTFROM><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261202<TRNAMT>-80.00<FITID>Q1<NAME>Northstar Vendor<MEMO>Renewal</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
      'utf8',
    );

    const mapJson = path.join(dir, 'vault.json');
    const mergedCsv = path.join(dir, 'merged.cloaked.csv');
    const out = JSON.parse(
      execFileSync(
        process.execPath,
        [BIN, 'mask', csvFile, qboFile, '--map', mapJson, '--merged-out', mergedCsv, '--json'],
        { encoding: 'utf8' },
      ),
    );
    assert.equal(out.ok, true);
    assert.equal(out.fileCount, 2);
    assert.equal(out.rows, 2);
    assert.equal(out.reconciled, true);
    assert.equal(out.deltaCents, 0);

    const mergedText = fs.readFileSync(mergedCsv, 'utf8');
    assert.ok(mergedText.startsWith('source_file,'));
    assert.ok(!mergedText.includes('Northstar Vendor'));
    assert.ok(!mergedText.includes('99887766'));
    const vendorTokens = mergedText.match(/\[VENDOR_001\]/g) || [];
    assert.equal(vendorTokens.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('watch mode helper + live fs.watch debounce auto-scrubs new CSV/OFX files and ignores outputs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csvcloak-watch-'));
  const inDir = path.join(dir, 'in');
  const outDir = path.join(dir, 'in', 'cloaked');
  const vaultPath = path.join(dir, 'vault.json');
  fs.mkdirSync(inDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  try {
    assert.equal(isWatchableBankFile(path.join(inDir, 'stmt.csv'), outDir), true);
    assert.equal(isWatchableBankFile(path.join(inDir, 'stmt.ofx'), outDir), true);
    assert.equal(isWatchableBankFile(path.join(inDir, 'stmt.qfx'), outDir), true);
    assert.equal(isWatchableBankFile(path.join(inDir, 'stmt.qbo'), outDir), true);
    assert.equal(isWatchableBankFile(path.join(inDir, 'stmt.cloaked.csv'), outDir), false);
    assert.equal(isWatchableBankFile(path.join(inDir, 'stmt.crdownload'), outDir), false);
    assert.equal(isWatchableBankFile(path.join(outDir, 'stmt.csv'), outDir), false);

    // Direct helper test
    const seedFile = path.join(inDir, 'seed.csv');
    fs.writeFileSync(seedFile, 'Date,Vendor,Amount\n2026-12-01,Omega Corp,-55.00\n', 'utf8');
    const directRes = await processWatchFile(seedFile, { outDir, vaultPath });
    assert.equal(directRes.ok, true);
    assert.equal(directRes.rows, 1);
    assert.ok(!fs.readFileSync(directRes.outputFile, 'utf8').includes('Omega Corp'));

    // Live fs.watch test
    const events = [];
    const handle = await startFolderWatcher({
      inputDir: inDir,
      outDir,
      vaultPath,
      debounceMs: 80,
      onEvent: (s) => events.push(s),
    });

    try {
      const liveOfx = path.join(inDir, 'live.ofx');
      fs.writeFileSync(
        liveOfx,
        '<OFX><STMTRS><BANKACCTFROM><ACCTID>11223344</ACCTID></BANKACCTFROM><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261203</DTPOSTED><TRNAMT>-45.00</TRNAMT><FITID>L1</FITID><NAME>Omega Corp</NAME><MEMO>Same vendor</MEMO></STMTTRN></BANKTRANLIST></STMTRS></OFX>',
        'utf8',
      );
      const deadline = Date.now() + 2500;
      while (events.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.equal(events.length, 1);
      assert.equal(events[0].sourceFormat, 'ofx');
      const liveOut = fs.readFileSync(events[0].outputFile, 'utf8');
      assert.ok(!liveOut.includes('Omega Corp'));
      assert.ok(!liveOut.includes('11223344'));
      assert.ok(liveOut.includes('[VENDOR_001]')); // shared vault!
      assert.ok(liveOut.includes('[ACCT_001]'));
    } finally {
      handle.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SimpleFIN URL validation, normalization & mocked local scrub never leaks credentials or PII', async () => {
  assert.throws(() => parseSimpleFinAccessUrl(''), /SIMPLEFIN_ACCESS_URL is not set/);
  assert.throws(() => parseSimpleFinAccessUrl('http://u:p@bridge.example/simplefin'), /must use https/);
  assert.throws(() => parseSimpleFinAccessUrl('https://bridge.example/simplefin'), /Basic Auth/);

  const parsedUrl = parseSimpleFinAccessUrl('https://demoUser:superSecretPass@bridge.simplefin.org/simplefin/');
  assert.equal(parsedUrl.baseUrl, 'https://bridge.simplefin.org/simplefin');
  assert.ok(parsedUrl.authHeader.startsWith('Basic '));

  const mockPayload = {
    errors: [],
    accounts: [
      {
        org: { name: 'Example Bank', domain: 'bank.example' },
        id: 'ACT-998877',
        name: 'Business Checking 4455',
        currency: 'USD',
        balance: '10000.00',
        transactions: [
          {
            id: 'TX-1',
            posted: 1764633600,
            amount: '-310.25',
            description: 'ACH to Secret Vendor LLC billing@secret.example',
            payee: 'Secret Vendor LLC',
            memo: 'EIN 99-0011223',
            pending: false,
          },
          {
            id: 'TX-2',
            posted: 1764720000,
            amount: '1200.00',
            description: 'Client Wire',
            payee: 'Beta Client Co',
            memo: 'Call 415-555-0188',
            pending: false,
          },
        ],
      },
    ],
  };

  const norm = normalizeSimpleFinAccounts(mockPayload);
  assert.equal(norm.accountCount, 1);
  assert.equal(norm.transactionCount, 2);
  assert.equal(norm.reconciled, true);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csvcloak-sfin-'));
  try {
    const outDir = path.join(dir, 'out');
    const vaultPath = path.join(dir, 'vault.json');
    let seenUrl = '';
    let seenAuth = '';
    const res = await fetchAndCloakSimpleFin({
      accessUrl: 'https://demoUser:superSecretPass@bridge.simplefin.org/simplefin',
      days: 30,
      outDir,
      vaultPath,
      format: 'both',
      fetchFn: async (url, init) => {
        seenUrl = url;
        seenAuth = init.headers.Authorization;
        return new Response(JSON.stringify(mockPayload), { status: 200 });
      },
    });
    assert.ok(seenUrl.startsWith('https://bridge.simplefin.org/simplefin/accounts?start-date='));
    assert.ok(!seenUrl.includes('superSecretPass'));
    assert.ok(seenAuth.startsWith('Basic '));
    assert.equal(res.reconciled, true);
    assert.equal(res.transactionCount, 2);

    const serialized = JSON.stringify(res);
    assert.ok(!serialized.includes('superSecretPass'));
    assert.ok(!serialized.includes('Business Checking 4455'));
    assert.ok(!serialized.includes('ACT-998877'));
    assert.ok(!serialized.includes('Secret Vendor LLC'));
    assert.ok(!serialized.includes('billing@secret.example'));
    assert.ok(!serialized.includes('99-0011223'));
    assert.ok(!serialized.includes('415-555-0188'));
    assert.ok(res.safeCsv.includes('[ACCT_001]'));
    assert.ok(res.safeCsv.includes('[VENDOR_001]'));
    assert.equal(res.outputFiles.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP stdio JSON-RPC server end-to-end: initialize, tools/list, cloak_text, cloak_files, rehydrate_to_file zero-PII & path safety', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csvcloak-mcp-'));
  const allowedDir = path.join(dir, 'allowed');
  const outsideDir = path.join(dir, 'outside');
  const vaultPath = path.join(dir, 'vault.json');
  fs.mkdirSync(allowedDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const bankCsv = path.join(allowedDir, 'chase.csv');
  const bankOfx = path.join(allowedDir, 'mercury.ofx');
  const secretOutside = path.join(outsideDir, 'secret.csv');
  fs.writeFileSync(
    bankCsv,
    'Date,Vendor,Memo,Amount\n2026-12-01,TopSecret Supplier LLC,email alice@topsecret.example,-500.00\n',
    'utf8',
  );
  fs.writeFileSync(
    bankOfx,
    '<OFX><STMTRS><BANKACCTFROM><ACCTID>7766554433</ACCTID></BANKACCTFROM><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261202</DTPOSTED><TRNAMT>-250.00</TRNAMT><FITID>M1</FITID><NAME>TopSecret Supplier LLC</NAME><MEMO>Hosting</MEMO></STMTTRN></BANKTRANLIST></STMTRS></OFX>',
    'utf8',
  );
  fs.writeFileSync(secretOutside, 'Date,Vendor,Amount\n2026-12-01,Forbidden,-10.00\n', 'utf8');

  const child = spawn(
    process.execPath,
    [BIN, 'mcp', '--vault', vaultPath, '--allowed-dir', allowedDir],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, SIMPLEFIN_ACCESS_URL: '' },
    },
  );

  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  let rawStdout = '';
  rl.on('line', (line) => {
    rawStdout += `${line}\n`;
    const msg = JSON.parse(line);
    const resolve = pending.get(msg.id);
    if (resolve) {
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  function rpc(id, method, params) {
    return new Promise((resolve) => {
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  try {
    // 1. initialize
    const init = await rpc(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });
    assert.equal(init.result.serverInfo.name, 'csvcloak');
    assert.equal(init.result.serverInfo.version, '0.5.0');
    assert.ok(init.result.capabilities.tools);

    // notification emits no response
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    // 2. tools/list
    const list = await rpc(2, 'tools/list', {});
    const toolNames = list.result.tools.map((t) => t.name).sort();
    assert.deepEqual(toolNames, ['cloak_files', 'cloak_text', 'rehydrate_to_file', 'simplefin_fetch_cloaked']);

    // 3. cloak_text (TSV)
    const ct = await rpc(3, 'tools/call', {
      name: 'cloak_text',
      arguments: {
        text: 'Date\tVendor\tAmount\n2026-12-03\tPrivate Payroll Co\t-1500.00\n',
        format: 'both',
      },
    });
    const ctPayload = JSON.parse(ct.result.content[0].text);
    assert.equal(ctPayload.ok, true);
    assert.equal(ctPayload.sourceFormat, 'tsv');
    assert.ok(!ct.result.content[0].text.includes('Private Payroll Co'));
    assert.ok(ctPayload.cloakedCsv.includes('[VENDOR_001]'));
    assert.ok(ctPayload.cloakedMarkdown.includes('[VENDOR_001]'));

    // 4. cloak_files (CSV + OFX merged with shared vault)
    const cf = await rpc(4, 'tools/call', {
      name: 'cloak_files',
      arguments: { paths: [bankCsv, bankOfx], merge: true, format: 'csv' },
    });
    const cfPayload = JSON.parse(cf.result.content[0].text);
    assert.equal(cfPayload.ok, true);
    assert.equal(cfPayload.fileCount, 2);
    assert.equal(cfPayload.mergedReconciled, true);
    assert.ok(!cf.result.content[0].text.includes('TopSecret Supplier LLC'));
    assert.ok(!cf.result.content[0].text.includes('alice@topsecret.example'));
    assert.ok(!cf.result.content[0].text.includes('7766554433'));
    assert.ok(cfPayload.cloakedCsv.includes('[ACCT_001]'));
    const topSecretTok = cfPayload.cloakedCsv.match(/\[VENDOR_002\]/)?.[0];
    assert.equal(topSecretTok, '[VENDOR_002]');

    // 5. Path traversal blocked outside --allowed-dir
    const badPath = await rpc(5, 'tools/call', {
      name: 'cloak_files',
      arguments: { paths: [secretOutside] },
    });
    assert.equal(badPath.result.isError, true);
    assert.match(badPath.result.content[0].text, /Access denied/);

    // 6. rehydrate_to_file writes real names locally and returns ZERO real names to LLM!
    const outRestored = path.join(allowedDir, 'categorized-restored.csv');
    const rh = await rpc(6, 'tools/call', {
      name: 'rehydrate_to_file',
      arguments: {
        content: `Date,Vendor,Category,Amount\n2026-12-01,${topSecretTok},Software,-500.00\n2026-12-03,[VENDOR_001],Payroll,-1500.00\n`,
        outputPath: outRestored,
      },
    });
    const rhPayload = JSON.parse(rh.result.content[0].text);
    assert.equal(rhPayload.ok, true);
    assert.equal(rhPayload.rowsRehydrated, 2);
    assert.equal(rhPayload.outputPath, fs.realpathSync(outRestored));
    assert.equal(rhPayload.note, 'Real names written locally only; omitted from LLM response for privacy.');

    // Verify local disk file HAS real names
    const diskText = fs.readFileSync(outRestored, 'utf8');
    assert.ok(diskText.includes('TopSecret Supplier LLC'));
    assert.ok(diskText.includes('Private Payroll Co'));

    // Verify ENTIRE MCP stdout stream across ALL calls NEVER contained any real PII!
    assert.ok(!rawStdout.includes('TopSecret Supplier LLC'));
    assert.ok(!rawStdout.includes('Private Payroll Co'));
    assert.ok(!rawStdout.includes('alice@topsecret.example'));
    assert.ok(!rawStdout.includes('7766554433'));

    // 7. simplefin_fetch_cloaked with unset env returns clear setup error
    const sfUnset = await rpc(7, 'tools/call', { name: 'simplefin_fetch_cloaked', arguments: { days: 7 } });
    assert.equal(sfUnset.result.isError, true);
    assert.match(sfUnset.result.content[0].text, /SIMPLEFIN_ACCESS_URL/);

    // 8. In-process simplefin_fetch_cloaked with mocked fetchFn verifies zero PII returned
    const sfMock = await handleMcpRequest(
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'simplefin_fetch_cloaked', arguments: { days: 7 } } },
      {
        vaultPath,
        allowedDirs: normalizeAllowedDirs([allowedDir]),
        simplefinAccessUrl: 'https://u:pwSecret@bridge.simplefin.org/simplefin',
        simplefinFetchFn: async () =>
          new Response(
            JSON.stringify({
              accounts: [
                {
                  id: 'ACC-99',
                  name: 'Secret Checking 99',
                  org: { name: 'My Bank' },
                  transactions: [
                    { id: 't1', posted: 1764633600, amount: '-12.34', description: 'Hidden Coffee Shop', payee: 'Hidden Coffee Shop', memo: '' },
                  ],
                },
              ],
            }),
            { status: 200 },
          ),
      },
    );
    const sfText = sfMock.result.content[0].text;
    assert.ok(!sfText.includes('pwSecret'));
    assert.ok(!sfText.includes('Secret Checking 99'));
    assert.ok(!sfText.includes('Hidden Coffee Shop'));
    assert.ok(sfText.includes('[ACCT_'));
    assert.ok(sfText.includes('[VENDOR_'));
  } finally {
    child.stdin.end();
    rl.close();
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
