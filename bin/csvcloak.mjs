#!/usr/bin/env node
/**
 * CSVCloak CLI — 100% Offline, Zero-Upload Bank & Accounting CSV PII Anonymizer + Re-Hydrator
 * Web UI: https://csvcloak.hype-support.workers.dev/
 * License: MIT | Copyright (c) 2026 Hype Support <jimmywosupport@proton.me>
 *
 * Notice: Heuristic/regex masking reduces accidental PII exposure. Always inspect
 * sanitized CSV output before sharing with any third-party AI tool.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  SAMPLE_AI_RESPONSE,
  SAMPLE_QBO_CSV,
  cloakCsvDataset,
  decryptTokenMapJson,
  encryptTokenMapJson,
  isEncryptedMapEnvelope,
  parsePlaintextTokenMap,
  rehydrateText,
} from '../lib/core.mjs';

const VERSION = '0.1.0';
const WEB_URL = 'https://csvcloak.hype-support.workers.dev/';

function printHelp() {
  console.log(`
CSVCloak v${VERSION} — 100% Offline Bank & Accounting CSV PII Anonymizer & Re-Hydrator

Zero network calls. Your CSVs and token maps never leave your computer.
Heuristic/regex masking reduces accidental PII exposure — always inspect output before AI use.

USAGE:
  csvcloak mask <input.csv> --map <map.json> --out <safe.csv> [options]
  csvcloak rehydrate <ai-output.csv|txt> --map <map.json> --out <restored.csv|txt> [options]
  csvcloak sample --out <demo.csv> [--ai-out <sample-ai.md>]
  csvcloak --version
  csvcloak --help

OPTIONS:
  --preset <id>          Force preset: chase|bofa|citi|amex|capital_one|mercury|brex|qbo|xero|gusto|stripe|paypal|generic
  --keep <a,b,c>         Comma-separated terms to keep unmasked (e.g. "AWS,Stripe Fee")
  --rules <a,b:PERSON>   Comma-separated extra terms to force-mask (optional :CATEGORY)
  --no-memo-scrub        Skip free-text Memo/Description scrubbing
  --neutralize-formulas  Prefix Excel formula characters (=,+,-,@) with '
  --passphrase <secret>  Encrypt token map on mask (AES-256-GCM) or decrypt on rehydrate
  --seed-map <map.json>  Reuse tokens from an existing plaintext token map (multi-file consistency)
  --json                 Print machine-readable summary JSON

Visual browser UI with side-by-side preview & AES-GCM vault:
  ${WEB_URL}
`.trim());
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') flags.help = true;
    else if (a === '--version' || a === '-v') flags.version = true;
    else if (a === '--json') flags.json = true;
    else if (a === '--no-memo-scrub') flags['no-memo-scrub'] = true;
    else if (a === '--neutralize-formulas') flags['neutralize-formulas'] = true;
    else if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) {
        console.error(`Error: flag --${key} requires a value.`);
        process.exit(2);
      }
      flags[key] = val;
      i++;
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
}

async function run() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  if (flags.version) {
    console.log(VERSION);
    return;
  }
  if (flags.help || positional.length === 0) {
    printHelp();
    return;
  }

  const cmd = positional[0];
  if (cmd === 'sample') {
    const outPath = path.resolve(flags.out || 'sample-qbo-dec-2026.csv');
    ensureDir(outPath);
    fs.writeFileSync(outPath, SAMPLE_QBO_CSV, 'utf8');
    console.log(`Wrote synthetic QBO bank CSV sample to ${outPath}`);
    if (flags['ai-out']) {
      const aiPath = path.resolve(flags['ai-out']);
      ensureDir(aiPath);
      fs.writeFileSync(aiPath, SAMPLE_AI_RESPONSE, 'utf8');
      console.log(`Wrote sample AI response to ${aiPath}`);
    }
    return;
  }

  if (cmd === 'mask') {
    const inputPath = positional[1];
    if (!inputPath) {
      console.error('Error: "mask" requires an input CSV path.');
      process.exit(2);
    }
    const absIn = path.resolve(inputPath);
    if (!fs.existsSync(absIn)) {
      console.error(`Error: file not found: ${absIn}`);
      process.exit(2);
    }

    const csvText = fs.readFileSync(absIn, 'utf8');
    const keepList = flags.keep ? flags.keep.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const customRules = flags.rules
      ? flags.rules.split(',').map((entry) => {
          const clean = entry.trim();
          const idx = clean.lastIndexOf(':');
          if (idx > 1) {
            return { term: clean.slice(0, idx).trim(), category: clean.slice(idx + 1).trim().toUpperCase() };
          }
          return { term: clean, category: 'CUSTOM' };
        }).filter((r) => r.term.length >= 2)
      : [];

    let seedRegistry;
    if (flags['seed-map']) {
      const seedRaw = fs.readFileSync(path.resolve(flags['seed-map']), 'utf8');
      const seedDoc = JSON.parse(seedRaw);
      seedRegistry = { tokens: seedDoc.tokens || seedDoc, counters: seedDoc.counters || {} };
    }

    const result = cloakCsvDataset(csvText, {
      fileName: path.basename(absIn),
      appVersion: VERSION,
      forcedPresetId: flags.preset || undefined,
      scrubMemos: !flags['no-memo-scrub'],
      neutralizeFormulas: Boolean(flags['neutralize-formulas']),
      keepList,
      customRules,
      seedRegistry,
    });

    const outCsvPath = path.resolve(flags.out || `${absIn.replace(/\.[^.]+$/, '')}.cloaked.csv`);
    const outMapPath = path.resolve(flags.map || `${absIn.replace(/\.[^.]+$/, '')}.token-map.json`);
    ensureDir(outCsvPath);
    ensureDir(outMapPath);
    fs.writeFileSync(outCsvPath, result.safeCsv, 'utf8');

    let encrypted = false;
    if (flags.passphrase) {
      const env = await encryptTokenMapJson(result.tokenMapJson, flags.passphrase, result.stats.uniqueTokens);
      fs.writeFileSync(outMapPath, JSON.stringify(env, null, 2), 'utf8');
      encrypted = true;
    } else {
      fs.writeFileSync(outMapPath, result.tokenMapJson, 'utf8');
    }

    if (flags.json) {
      console.log(JSON.stringify({
        ok: true,
        version: VERSION,
        preset: result.preset.presetId,
        rows: result.stats.totalRows,
        uniqueTokens: result.stats.uniqueTokens,
        memoScrubbedCells: result.stats.memoScrubbedCells,
        reconciled: result.reconciliation.reconciled,
        deltaCents: result.reconciliation.deltaCents,
        safeCsv: outCsvPath,
        tokenMap: outMapPath,
        encrypted,
      }, null, 2));
    } else {
      console.log(`CSVCloak v${VERSION} — Masked ${result.stats.totalRows} rows (${result.preset.presetLabel})`);
      console.log(`  Unique tokens : ${result.stats.uniqueTokens}`);
      console.log(`  Memo scrubbed : ${result.stats.memoScrubbedCells} cell(s)`);
      console.log(`  Reconciled    : ${result.reconciliation.reconciled ? 'YES (Δ $0.00)' : 'CHECK DIFF'} (inflow $${result.reconciliation.inflowAfter.toFixed(2)}, outflow $${result.reconciliation.outflowAfter.toFixed(2)})`);
      console.log(`  Safe CSV      : ${outCsvPath}`);
      console.log(`  Token Map     : ${outMapPath}${encrypted ? ' [AES-256-GCM encrypted]' : ' [KEEP LOCAL — DO NOT UPLOAD TO AI]'}`);
    }
    return;
  }

  if (cmd === 'rehydrate') {
    const inputPath = positional[1];
    if (!inputPath || !flags.map) {
      console.error('Error: "rehydrate" requires <ai-output> and --map <map.json>.');
      process.exit(2);
    }
    const absIn = path.resolve(inputPath);
    const absMap = path.resolve(flags.map);
    if (!fs.existsSync(absIn) || !fs.existsSync(absMap)) {
      console.error('Error: input file or --map file not found.');
      process.exit(2);
    }

    const aiText = fs.readFileSync(absIn, 'utf8');
    let mapText = fs.readFileSync(absMap, 'utf8');
    const maybeJson = JSON.parse(mapText);
    if (isEncryptedMapEnvelope(maybeJson)) {
      if (!flags.passphrase) {
        console.error('Error: token map is AES-256-GCM encrypted. Pass --passphrase <secret> to decrypt locally.');
        process.exit(2);
      }
      mapText = await decryptTokenMapJson(maybeJson, flags.passphrase);
    }

    const parsedMap = parsePlaintextTokenMap(mapText);
    const restored = rehydrateText(aiText, parsedMap.tokens);
    const outPath = path.resolve(flags.out || `${absIn.replace(/\.[^.]+$/, '')}.restored${path.extname(absIn) || '.txt'}`);
    ensureDir(outPath);
    fs.writeFileSync(outPath, restored.restoredText, 'utf8');

    if (flags.json) {
      console.log(JSON.stringify({
        ok: true,
        restoredCount: restored.restoredCount,
        uniqueRestoredCount: restored.uniqueRestoredCount,
        unmatchedTokens: restored.unmatchedTokens,
        outFile: outPath,
      }, null, 2));
    } else {
      console.log(`CSVCloak v${VERSION} — Re-Hydrated ${restored.restoredCount} occurrence(s) (${restored.uniqueRestoredCount} unique entities)`);
      if (restored.unmatchedTokens.length > 0) {
        console.log(`  WARNING unmatched/hallucinated tokens: ${restored.unmatchedTokens.join(', ')}`);
      }
      console.log(`  Restored output: ${outPath}`);
    }
    return;
  }

  console.error(`Unknown command: "${cmd}". Run "csvcloak --help".`);
  process.exit(2);
}

run().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
