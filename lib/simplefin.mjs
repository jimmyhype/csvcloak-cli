/**
 * Optional User-Owned SimpleFIN Bridge fetcher & local anonymizer.
 *
 * SimpleFIN Bridge is an optional $1.50/mo third-party read-only bridge paid directly by the user.
 * CSVCloak servers NEVER see, store, or proxy SimpleFIN credentials.
 * All HTTPS requests go strictly from the user's own machine -> their own SimpleFIN Bridge endpoint,
 * and 100% of account names, IDs, payees, descriptions, and memos are scrubbed locally before output.
 */

import fs from 'node:fs';
import path from 'node:path';
import { cloakCsvDataset, parseAmountToCents, serializeCsv } from './core.mjs';
import { expandHome, loadVaultSnapshot, saveVaultSnapshot } from './vault.mjs';

export function parseSimpleFinAccessUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error(
      'SIMPLEFIN_ACCESS_URL is not set. SimpleFIN Bridge is an optional $1.50/mo user-owned read-only bridge; set SIMPLEFIN_ACCESS_URL locally in your shell or MCP env.',
    );
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('SIMPLEFIN_ACCESS_URL is not a valid URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('SIMPLEFIN_ACCESS_URL must use https:// (refusing insecure transport).');
  }
  if (!parsed.username && !parsed.password) {
    throw new Error('SIMPLEFIN_ACCESS_URL must include Basic Auth credentials (user:pass@host).');
  }

  const user = decodeURIComponent(parsed.username);
  const pass = decodeURIComponent(parsed.password);
  const authHeader = `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const baseUrl = `${parsed.origin}${cleanPath}`;

  return { baseUrl, authHeader, host: parsed.host };
}

function unixToIsoDate(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return '';
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

export function normalizeSimpleFinAccounts(payload) {
  const accounts = Array.isArray(payload?.accounts) ? payload.accounts : [];
  const errors = Array.isArray(payload?.errors) ? payload.errors.map(String) : [];

  const headers = [
    'Date',
    'Account',
    'Institution',
    'Payee',
    'Description',
    'Memo',
    'Amount',
    'Pending',
    'Transaction ID',
  ];
  const rows = [];
  let rawTotalCents = 0;
  let normalizedTotalCents = 0;

  for (const acct of accounts) {
    const accountLabel = [acct?.name, acct?.id].filter(Boolean).join(' • ') || String(acct?.id || 'account');
    const institution = acct?.org?.name || acct?.org?.domain || '';
    const txns = Array.isArray(acct?.transactions) ? acct.transactions : [];
    for (const tx of txns) {
      const dateIso = unixToIsoDate(tx?.posted || tx?.transacted_at);
      const amountRaw = tx?.amount !== undefined && tx?.amount !== null ? String(tx.amount).trim() : '';
      const cents = parseAmountToCents(amountRaw);
      if (cents !== null) {
        rawTotalCents += cents;
        normalizedTotalCents += cents;
      }
      rows.push([
        dateIso,
        accountLabel,
        String(institution),
        String(tx?.payee || tx?.description || ''),
        String(tx?.description || ''),
        String(tx?.memo || ''),
        cents !== null ? (cents / 100).toFixed(2) : amountRaw,
        tx?.pending ? 'true' : 'false',
        String(tx?.id || ''),
      ]);
    }
  }

  const csvText = serializeCsv(headers, rows, { delimiter: ',', lineEnding: '\n', includeBom: false });
  return {
    headers,
    rows,
    csvText,
    accountCount: accounts.length,
    transactionCount: rows.length,
    rawTotalCents,
    normalizedTotalCents,
    deltaCents: normalizedTotalCents - rawTotalCents,
    reconciled: normalizedTotalCents === rawTotalCents,
    errors,
  };
}

function buildCloakedSimpleFinJson(result, accountCount, errors) {
  return {
    format: 'csvcloak-simplefin-cloaked',
    accountCount,
    transactionCount: result.stats.totalRows,
    uniqueTokens: result.stats.uniqueTokens,
    reconciled: result.reconciliation.reconciled,
    deltaCents: result.reconciliation.deltaCents,
    headers: result.headers,
    transactions: result.maskedRows.map((r) => {
      const obj = {};
      for (let i = 0; i < result.headers.length; i++) {
        obj[result.headers[i]] = r[i] ?? '';
      }
      return obj;
    }),
    errorsCount: errors.length,
    note: '100% locally scrubbed from user-owned SimpleFIN Bridge. Zero raw account names, IDs, payees, or memos included.',
  };
}

export async function fetchAndCloakSimpleFin(opts = {}) {
  const accessUrl = opts.accessUrl ?? process.env.SIMPLEFIN_ACCESS_URL;
  const { baseUrl, authHeader } = parseSimpleFinAccessUrl(accessUrl);

  const days = Math.min(90, Math.max(1, Math.round(Number(opts.days) || 30)));
  const nowSec = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  const startSec = nowSec - days * 86_400;

  const endpoint = `${baseUrl}/accounts?start-date=${startSec}&end-date=${nowSec}`;
  const fetchFn = opts.fetchFn || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error('Global fetch is unavailable (Node.js 20+ required).');
  }

  let res;
  try {
    res = await fetchFn(endpoint, {
      method: 'GET',
      headers: {
        Authorization: authHeader,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new Error(
      `SimpleFIN fetch failed (${err instanceof Error ? err.name : 'network_error'}). Check SIMPLEFIN_ACCESS_URL and local network.`,
    );
  }

  if (!res.ok) {
    throw new Error(`SimpleFIN Bridge returned HTTP ${res.status}. Verify your SimpleFIN Access URL and read-only status.`);
  }

  const payload = await res.json();
  const normalized = normalizeSimpleFinAccounts(payload);

  const vault = await loadVaultSnapshot(opts.vaultPath, opts.passphrase);
  const result = cloakCsvDataset(normalized.csvText, {
    fileName: `simplefin-${new Date(nowSec * 1000).toISOString().slice(0, 10)}.csv`,
    appVersion: opts.appVersion || '0.5.0',
    forcedPresetId: 'generic',
    columnRoleOverrides: {
      0: 'date',
      1: 'account',
      2: 'keep',
      3: 'vendor',
      4: 'memo',
      5: 'memo',
      6: 'amount',
      7: 'keep',
      8: 'keep',
    },
    scrubMemos: true,
    keepList: opts.keepList || [],
    neutralizeFormulas: Boolean(opts.neutralizeFormulas),
    seedRegistry: vault.snapshot,
  });

  await saveVaultSnapshot(opts.vaultPath, result.registrySnapshot, {
    appVersion: opts.appVersion || '0.5.0',
    fileName: result.fileName,
    presetId: 'simplefin',
    rowCount: result.stats.totalRows,
    reconciliation: result.reconciliation,
    passphrase: opts.passphrase,
  });

  const cloakedJson = buildCloakedSimpleFinJson(result, normalized.accountCount, normalized.errors);
  const outFiles = [];

  if (opts.outDir) {
    const absOut = path.resolve(expandHome(opts.outDir));
    fs.mkdirSync(absOut, { recursive: true });
    const stem = `simplefin-${new Date(nowSec * 1000).toISOString().slice(0, 10)}`;
    const fmt = opts.format || 'both';
    if (fmt === 'csv' || fmt === 'both') {
      const p = path.join(absOut, `${stem}.cloaked.csv`);
      fs.writeFileSync(p, result.safeCsv, 'utf8');
      outFiles.push(p);
    }
    if (fmt === 'json' || fmt === 'both') {
      const p = path.join(absOut, `${stem}.cloaked.json`);
      fs.writeFileSync(p, JSON.stringify(cloakedJson, null, 2), 'utf8');
      outFiles.push(p);
    }
  }

  return {
    ok: true,
    days,
    accountCount: normalized.accountCount,
    transactionCount: normalized.transactionCount,
    uniqueTokens: result.stats.uniqueTokens,
    memoScrubbedCells: result.stats.memoScrubbedCells,
    reconciled: result.reconciliation.reconciled,
    deltaCents: result.reconciliation.deltaCents,
    vaultFile: vault.path,
    outputFiles: outFiles,
    headers: result.headers,
    maskedRows: result.maskedRows,
    safeCsv: result.safeCsv,
    cloakedJson,
  };
}
