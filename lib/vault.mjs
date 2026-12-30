/**
 * Shared persistent Token Vault helper for CSVCloak CLI, Watch Mode, SimpleFIN & MCP Server.
 * Supports plaintext `csvcloak-token-map` JSON and AES-256-GCM `csvcloak-encrypted-map` vaults.
 * Uses atomic temp-file rename writes with restrictive POSIX permissions (0600).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  decryptTokenMapJson,
  encryptTokenMapJson,
  isEncryptedMapEnvelope,
  parsePlaintextTokenMap,
} from './core.mjs';

export function expandHome(filePath) {
  if (!filePath || typeof filePath !== 'string') return '';
  if (filePath === '~') return os.homedir();
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

export function resolveVaultPath(vaultPath) {
  const raw = vaultPath || process.env.CSVCLOAK_VAULT || path.join(process.cwd(), '.csvcloak-vault.json');
  return path.resolve(expandHome(raw));
}

export function resolvePassphrase(flagPassphrase) {
  if (flagPassphrase && String(flagPassphrase).length > 0) return String(flagPassphrase);
  if (process.env.CSVCLOAK_PASSPHRASE && process.env.CSVCLOAK_PASSPHRASE.length > 0) {
    return process.env.CSVCLOAK_PASSPHRASE;
  }
  return '';
}

export async function loadVaultSnapshot(vaultPath, passphrase = '') {
  const absPath = resolveVaultPath(vaultPath);
  if (!fs.existsSync(absPath)) {
    return {
      path: absPath,
      exists: false,
      encrypted: Boolean(passphrase),
      snapshot: { tokens: {}, counters: {} },
    };
  }

  let raw = fs.readFileSync(absPath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Vault file is not valid JSON: ${absPath}`);
  }

  let encrypted = false;
  if (isEncryptedMapEnvelope(parsed)) {
    encrypted = true;
    const pw = resolvePassphrase(passphrase);
    if (!pw) {
      throw new Error(
        `Vault ${absPath} is AES-256-GCM encrypted. Set --passphrase or CSVCLOAK_PASSPHRASE env var.`,
      );
    }
    raw = await decryptTokenMapJson(parsed, pw);
    parsed = JSON.parse(raw);
  }

  const mapDoc =
    parsed && typeof parsed === 'object' && parsed.format === 'csvcloak-token-map'
      ? parsed
      : null;

  if (mapDoc && mapDoc.tokens && typeof mapDoc.tokens === 'object') {
    const cleanTokens = {};
    for (const [k, v] of Object.entries(mapDoc.tokens)) {
      if (/^\[[A-Z]+_\d+\]$/.test(k.trim()) && typeof v === 'string') {
        cleanTokens[k.trim()] = v;
      }
    }
    return {
      path: absPath,
      exists: true,
      encrypted,
      snapshot: {
        tokens: cleanTokens,
        counters: mapDoc.counters && typeof mapDoc.counters === 'object' ? { ...mapDoc.counters } : {},
      },
    };
  }

  const plain = parsePlaintextTokenMap(raw);
  return {
    path: absPath,
    exists: true,
    encrypted,
    snapshot: {
      tokens: plain.tokens,
      counters: {},
    },
  };
}

export async function saveVaultSnapshot(vaultPath, snapshot, meta = {}) {
  const absPath = resolveVaultPath(vaultPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });

  const tokens = snapshot?.tokens || {};
  const counters = snapshot?.counters || {};
  const tokenCount = Object.keys(tokens).length;
  const categoryCounts = {};
  for (const tok of Object.keys(tokens)) {
    const m = tok.match(/^\[([A-Z]+)_\d+\]$/);
    if (m) categoryCounts[m[1]] = (categoryCounts[m[1]] || 0) + 1;
  }

  const doc = {
    format: 'csvcloak-token-map',
    v: 1,
    appVersion: meta.appVersion || '0.5.0',
    createdAt: new Date().toISOString(),
    fileName: meta.fileName || 'shared-vault',
    presetId: meta.presetId || 'generic',
    rowCount: meta.rowCount ?? 0,
    tokenCount,
    categoryCounts,
    tokens,
    counters,
    reconciliation: meta.reconciliation || {
      hasAmountColumns: false,
      rowCountBefore: meta.rowCount ?? 0,
      rowCountAfter: meta.rowCount ?? 0,
      inflowBefore: 0,
      inflowAfter: 0,
      outflowBefore: 0,
      outflowAfter: 0,
      netBefore: 0,
      netAfter: 0,
      deltaCents: 0,
      reconciled: true,
    },
    note: 'Keep this vault LOCAL ONLY — never paste, attach, or upload it to any cloud AI tool.',
  };

  const plaintextJson = JSON.stringify(doc, null, 2);
  const pw = resolvePassphrase(meta.passphrase);
  let output = plaintextJson;
  let encrypted = false;
  if (pw) {
    const env = await encryptTokenMapJson(plaintextJson, pw, tokenCount);
    output = JSON.stringify(env, null, 2);
    encrypted = true;
  }

  const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, output, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, absPath);
  return { path: absPath, tokenCount, encrypted };
}
