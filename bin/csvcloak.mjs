#!/usr/bin/env node
/**
 * CSVCloak CLI & Local Stdio MCP Server — v0.5.2
 * 100% Local Bank CSV / OFX / QFX / QBO PII Anonymizer, Folder Watcher,
 * Optional User-Owned SimpleFIN Bridge Fetcher & Zero-Cloud-PII MCP Server.
 *
 * Web UI: https://csvcloak.com/
 * License: MIT | Copyright (c) 2026 Hype Support <jimmywosupport@proton.me>
 *
 * Notice: Heuristic/regex masking reduces accidental PII exposure. Always inspect
 * sanitized output before sharing with any third-party AI tool.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  SAMPLE_AI_RESPONSE,
  SAMPLE_QBO_CSV,
  buildMergedBatchCsv,
  cloakBatchFiles,
  decryptTokenMapJson,
  isEncryptedMapEnvelope,
  parsePlaintextTokenMap,
  rehydrateText,
} from '../lib/core.mjs';
import { startMcpStdioServer } from '../lib/mcp.mjs';
import { fetchAndCloakSimpleFin } from '../lib/simplefin.mjs';
import { expandHome, loadVaultSnapshot, resolvePassphrase, saveVaultSnapshot } from '../lib/vault.mjs';
import { startFolderWatcher } from '../lib/watch.mjs';

const VERSION = '0.5.2';
const WEB_URL = 'https://csvcloak.com/';

function printHelp() {
  console.log(`
CSVCloak v${VERSION} — Local Bank CSV / OFX / QFX / QBO Anonymizer, Watcher & Stdio MCP Server

Zero server uploads. Your statements and token vaults stay strictly on your computer.
Heuristic/regex masking reduces accidental PII exposure — always inspect output before AI use.

USAGE:
  csvcloak mask <input1> [input2 ...] --map <map.json> --out <safe.csv> [options]
  csvcloak rehydrate <ai-output.csv|txt> --map <map.json> --out <restored.csv|txt> [options]
  csvcloak watch <inputDir> --out <outputDir> --vault <vault.json> [options]
  csvcloak simplefin --out <outputDir> --vault <vault.json> [--days 30] [--format csv|json|both]
  csvcloak mcp [--vault <vault.json>] [--allowed-dir <dir>]...
  csvcloak sample --out <demo.csv> [--ai-out <sample-ai.md>]
  csvcloak --version
  csvcloak --help

SUBCOMMANDS:
  mask       Mask 1 or more .csv/.tsv/.ofx/.qfx/.qbo files through ONE shared token map.
             Use --merged-out <merged.csv> to export a single AI-ready CSV with source_file.
  rehydrate  Restore [VENDOR_001]-style tokens in AI output back to real local names.
  watch      Watch a folder (fs.watch + debounce) and auto-scrub new bank downloads in <1s.
  simplefin  Optional: read user-owned SIMPLEFIN_ACCESS_URL env var ($1.50/mo read-only
             SimpleFIN Bridge — CSVCloak servers NEVER see or proxy credentials), fetch
             transactions locally over HTTPS, and scrub 100% of accounts/payees/memos.
  mcp        Start local JSON-RPC 2.0 stdio MCP server for Claude Desktop, Cursor,
             Windsurf & Antigravity exposing:
               cloak_files, cloak_text, rehydrate_to_file, simplefin_fetch_cloaked

OPTIONS:
  --preset <id>          Force preset: chase|bofa|citi|amex|capital_one|wells_fargo|td_bank|mercury|relay|brex|ramp|wise|qbo|xero|wave|gusto|stripe|paypal|monarch|copilot|ynab|tiller|rocket_money|empower|apple_card|ofx|generic
  --keep <a,b,c>         Comma-separated terms to keep unmasked (e.g. "AWS,Stripe Fee")
  --rules <a,b:PERSON>   Comma-separated extra terms to force-mask (optional :CATEGORY)
  --no-memo-scrub        Skip free-text Memo/Description scrubbing
  --neutralize-formulas  Prefix Excel formula characters (=,+,-,@) with '
  --passphrase <secret>  Encrypt/decrypt token map or vault with AES-256-GCM
                         (or set CSVCLOAK_PASSPHRASE env var)
  --seed-map <map.json>  Reuse tokens from an existing token map (multi-file consistency)
  --merged-out <file>    Write merged multi-file CSV (source_file column)
  --allowed-dir <dir>    (mcp) Restrict file access to dir (repeatable; defaults to cwd + ~/Downloads)
  --debounce-ms <n>      (watch) Debounce delay in ms (default 200)
  --existing             (watch) Also process existing files on startup
  --recursive            (watch) Watch subdirectories recursively
  --days <n>             (simplefin) Lookback window 1..90 days (default 30)
  --format <fmt>         (simplefin) Output format: csv|json|both (default both)
  --json                 Print machine-readable summary JSON

Visual browser UI, AES-GCM vault export & Pro/CPA passes:
  ${WEB_URL}
`.trim());
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const multiFlags = { 'allowed-dir': [] };
  const boolFlags = new Set([
    'help',
    'version',
    'json',
    'no-memo-scrub',
    'neutralize-formulas',
    'existing',
    'recursive',
  ]);

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') flags.help = true;
    else if (a === '-v') flags.version = true;
    else if (a.startsWith('--')) {
      const key = a.slice(2);
      if (boolFlags.has(key)) {
        flags[key] = true;
      } else {
        const val = argv[i + 1];
        if (!val || val.startsWith('--')) {
          console.error(`Error: flag --${key} requires a value.`);
          process.exit(2);
        }
        if (key in multiFlags) {
          multiFlags[key].push(val);
        } else {
          flags[key] = val;
        }
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags, multiFlags };
}

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
}

async function run() {
  const { positional, flags, multiFlags } = parseArgs(process.argv.slice(2));
  if (flags.version) {
    console.log(VERSION);
    return;
  }
  if (flags.help || positional.length === 0) {
    printHelp();
    return;
  }

  const cmd = positional[0];
  const passphrase = resolvePassphrase(flags.passphrase);
  const keepList = flags.keep ? flags.keep.split(',').map((s) => s.trim()).filter(Boolean) : [];

  if (cmd === 'sample') {
    const outPath = path.resolve(expandHome(flags.out || 'sample-qbo-dec-2026.csv'));
    ensureDir(outPath);
    fs.writeFileSync(outPath, SAMPLE_QBO_CSV, 'utf8');
    console.log(`Wrote synthetic QBO bank CSV sample to ${outPath}`);
    if (flags['ai-out']) {
      const aiPath = path.resolve(expandHome(flags['ai-out']));
      ensureDir(aiPath);
      fs.writeFileSync(aiPath, SAMPLE_AI_RESPONSE, 'utf8');
      console.log(`Wrote sample AI response to ${aiPath}`);
    }
    return;
  }

  if (cmd === 'mask') {
    const inputs = positional.slice(1);
    if (inputs.length === 0) {
      console.error('Error: "mask" requires at least one input CSV/OFX/QFX/QBO path.');
      process.exit(2);
    }
    const absInputs = inputs.map((p) => path.resolve(expandHome(p)));
    for (const p of absInputs) {
      if (!fs.existsSync(p)) {
        console.error(`Error: file not found: ${p}`);
        process.exit(2);
      }
    }

    const customRules = flags.rules
      ? flags.rules
          .split(',')
          .map((entry) => {
            const clean = entry.trim();
            const idx = clean.lastIndexOf(':');
            if (idx > 1) {
              return { term: clean.slice(0, idx).trim(), category: clean.slice(idx + 1).trim().toUpperCase() };
            }
            return { term: clean, category: 'CUSTOM' };
          })
          .filter((r) => r.term.length >= 2)
      : [];

    let seedRegistry;
    if (flags['seed-map']) {
      const seeded = await loadVaultSnapshot(flags['seed-map'], passphrase);
      seedRegistry = seeded.snapshot;
    }

    const results = cloakBatchFiles(
      absInputs.map((absIn) => ({
        fileName: path.basename(absIn),
        text: fs.readFileSync(absIn, 'utf8'),
      })),
      {
        appVersion: VERSION,
        forcedPresetId: flags.preset || undefined,
        scrubMemos: !flags['no-memo-scrub'],
        neutralizeFormulas: Boolean(flags['neutralize-formulas']),
        keepList,
        customRules,
        seedRegistry,
      },
    );

    const last = results[results.length - 1];
    const totalRows = results.reduce((sum, r) => sum + r.stats.totalRows, 0);
    const outMapPath = path.resolve(
      expandHome(flags.map || `${absInputs[0].replace(/\.[^.]+$/, '')}.token-map.json`),
    );

    const savedOutputs = [];
    if (results.length === 1) {
      const outCsvPath = path.resolve(
        expandHome(flags.out || `${absInputs[0].replace(/\.[^.]+$/, '')}.cloaked.csv`),
      );
      ensureDir(outCsvPath);
      fs.writeFileSync(outCsvPath, last.safeCsv, 'utf8');
      savedOutputs.push(outCsvPath);
    } else if (flags['merged-out'] || flags.out) {
      const mergedPath = path.resolve(expandHome(flags['merged-out'] || flags.out));
      const merged = buildMergedBatchCsv(results, {
        neutralizeFormulas: Boolean(flags['neutralize-formulas']),
      });
      ensureDir(mergedPath);
      fs.writeFileSync(mergedPath, merged.mergedCsv, 'utf8');
      savedOutputs.push(mergedPath);
    } else {
      for (let i = 0; i < results.length; i++) {
        const outCsvPath = `${absInputs[i].replace(/\.[^.]+$/, '')}.cloaked.csv`;
        ensureDir(outCsvPath);
        fs.writeFileSync(outCsvPath, results[i].safeCsv, 'utf8');
        savedOutputs.push(outCsvPath);
      }
    }

    let mergedPathExtra = null;
    if (results.length > 1 && flags['merged-out'] && flags.out && path.resolve(expandHome(flags['merged-out'])) !== path.resolve(expandHome(flags.out))) {
      const merged = buildMergedBatchCsv(results, {
        neutralizeFormulas: Boolean(flags['neutralize-formulas']),
      });
      mergedPathExtra = path.resolve(expandHome(flags['merged-out']));
      ensureDir(mergedPathExtra);
      fs.writeFileSync(mergedPathExtra, merged.mergedCsv, 'utf8');
    }

    const vaultInfo = await saveVaultSnapshot(outMapPath, last.registrySnapshot, {
      appVersion: VERSION,
      fileName: results.length > 1 ? `batch-${results.length}-files` : last.fileName,
      presetId: last.preset.presetId,
      rowCount: totalRows,
      reconciliation: last.reconciliation,
      passphrase,
    });

    if (flags.json) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            version: VERSION,
            fileCount: results.length,
            preset: last.preset.presetId,
            sourceFormat: last.sourceFormat,
            rows: totalRows,
            uniqueTokens: vaultInfo.tokenCount,
            memoScrubbedCells: results.reduce((s, r) => s + r.stats.memoScrubbedCells, 0),
            reconciled: results.every((r) => r.reconciliation.reconciled),
            deltaCents: results.reduce((s, r) => s + r.reconciliation.deltaCents, 0),
            safeCsv: savedOutputs.length === 1 ? savedOutputs[0] : savedOutputs,
            mergedCsv: mergedPathExtra || (results.length > 1 ? savedOutputs[0] : null),
            tokenMap: vaultInfo.path,
            encrypted: vaultInfo.encrypted,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `CSVCloak v${VERSION} — Masked ${totalRows} row(s) across ${results.length} file(s) (${last.preset.presetLabel})`,
      );
      console.log(`  Unique tokens : ${vaultInfo.tokenCount}`);
      console.log(`  Memo scrubbed : ${results.reduce((s, r) => s + r.stats.memoScrubbedCells, 0)} cell(s)`);
      console.log(
        `  Reconciled    : ${results.every((r) => r.reconciliation.reconciled) ? 'YES (Δ $0.00)' : 'CHECK DIFF'}`,
      );
      console.log(`  Safe CSV      : ${savedOutputs.join(', ')}`);
      console.log(
        `  Token Map     : ${vaultInfo.path}${vaultInfo.encrypted ? ' [AES-256-GCM encrypted]' : ' [KEEP LOCAL — DO NOT UPLOAD TO AI]'}`,
      );
      console.log(`  Visual UI     : ${WEB_URL}#pricing (side-by-side diff, Batch ZIP & AES vault — 1-time $19 Pro / $39 CPA)`);
    }
    return;
  }

  if (cmd === 'rehydrate') {
    const inputPath = positional[1];
    if (!inputPath || !flags.map) {
      console.error('Error: "rehydrate" requires <ai-output> and --map <map.json>.');
      process.exit(2);
    }
    const absIn = path.resolve(expandHome(inputPath));
    const absMap = path.resolve(expandHome(flags.map));
    if (!fs.existsSync(absIn) || !fs.existsSync(absMap)) {
      console.error('Error: input file or --map file not found.');
      process.exit(2);
    }

    const aiText = fs.readFileSync(absIn, 'utf8');
    let mapText = fs.readFileSync(absMap, 'utf8');
    const maybeJson = JSON.parse(mapText);
    if (isEncryptedMapEnvelope(maybeJson)) {
      if (!passphrase) {
        console.error('Error: token map is AES-256-GCM encrypted. Pass --passphrase <secret> (or CSVCLOAK_PASSPHRASE) to decrypt locally.');
        process.exit(2);
      }
      mapText = await decryptTokenMapJson(maybeJson, passphrase);
    }

    const parsedMap = parsePlaintextTokenMap(mapText);
    const restored = rehydrateText(aiText, parsedMap.tokens);
    const outPath = path.resolve(
      expandHome(flags.out || `${absIn.replace(/\.[^.]+$/, '')}.restored${path.extname(absIn) || '.txt'}`),
    );
    ensureDir(outPath);
    fs.writeFileSync(outPath, restored.restoredText, 'utf8');

    if (flags.json) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            restoredCount: restored.restoredCount,
            uniqueRestoredCount: restored.uniqueRestoredCount,
            unmatchedTokens: restored.unmatchedTokens,
            outFile: outPath,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `CSVCloak v${VERSION} — Re-Hydrated ${restored.restoredCount} occurrence(s) (${restored.uniqueRestoredCount} unique entities)`,
      );
      if (restored.unmatchedTokens.length > 0) {
        console.log(`  WARNING unmatched/hallucinated tokens: ${restored.unmatchedTokens.join(', ')}`);
      }
      console.log(`  Restored output: ${outPath}`);
      console.log(`  Visual UI      : ${WEB_URL}#pricing (side-by-side diff, Batch ZIP & AES vault — 1-time $19 Pro / $39 CPA)`);
    }
    return;
  }

  if (cmd === 'watch') {
    const inputDir = positional[1];
    if (!inputDir || !flags.out || !flags.vault) {
      console.error('Error: "watch" requires <inputDir> --out <outputDir> --vault <vaultPath>.');
      process.exit(2);
    }
    const handle = await startFolderWatcher({
      inputDir,
      outDir: flags.out,
      vaultPath: flags.vault,
      passphrase,
      preset: flags.preset || undefined,
      scrubMemos: !flags['no-memo-scrub'],
      neutralizeFormulas: Boolean(flags['neutralize-formulas']),
      keepList,
      debounceMs: flags['debounce-ms'] ? Number(flags['debounce-ms']) : 200,
      includeExisting: Boolean(flags.existing),
      recursive: Boolean(flags.recursive),
      appVersion: VERSION,
      onEvent: (summary) => {
        if (flags.json) {
          console.log(JSON.stringify(summary));
        } else {
          console.log(
            `[watch] ${path.basename(summary.inputFile)} -> ${summary.outputFile} (${summary.rows} rows, ${summary.uniqueTokens} tokens, Δ $${(summary.deltaCents / 100).toFixed(2)})`,
          );
        }
      },
      onError: (err, file) => {
        console.error(`[watch] error on ${file}: ${err instanceof Error ? err.message : String(err)}`);
      },
    });
    console.error(
      `CSVCloak v${VERSION} watching ${handle.inputDir} -> ${handle.outDir} (vault: ${path.resolve(expandHome(flags.vault))}). Press Ctrl+C to stop.`,
    );
    const stop = () => {
      handle.close();
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return;
  }

  if (cmd === 'simplefin') {
    if (!flags.out || !flags.vault) {
      console.error('Error: "simplefin" requires --out <outputDir> --vault <vaultPath> and SIMPLEFIN_ACCESS_URL env var.');
      process.exit(2);
    }
    const out = await fetchAndCloakSimpleFin({
      outDir: flags.out,
      vaultPath: flags.vault,
      days: flags.days ? Number(flags.days) : 30,
      format: flags.format || 'both',
      passphrase,
      keepList,
      neutralizeFormulas: Boolean(flags['neutralize-formulas']),
      appVersion: VERSION,
    });
    if (flags.json) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            days: out.days,
            accountCount: out.accountCount,
            transactionCount: out.transactionCount,
            uniqueTokens: out.uniqueTokens,
            memoScrubbedCells: out.memoScrubbedCells,
            reconciled: out.reconciled,
            deltaCents: out.deltaCents,
            vaultFile: out.vaultFile,
            outputFiles: out.outputFiles,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `CSVCloak v${VERSION} — SimpleFIN scrubbed ${out.transactionCount} tx(s) across ${out.accountCount} account(s) (last ${out.days} days)`,
      );
      console.log(`  Unique tokens : ${out.uniqueTokens}`);
      console.log(`  Reconciled    : ${out.reconciled ? 'YES (Δ $0.00)' : 'CHECK DIFF'}`);
      console.log(`  Outputs       : ${out.outputFiles.join(', ')}`);
      console.log(`  Vault         : ${out.vaultFile}`);
      console.log('  Note          : SimpleFIN Bridge is optional ($1.50/mo user-owned read-only); CSVCloak servers never see your URL.');
    }
    return;
  }

  if (cmd === 'mcp') {
    startMcpStdioServer({
      vaultPath: flags.vault,
      allowedDirs: multiFlags['allowed-dir'].length > 0 ? multiFlags['allowed-dir'] : undefined,
      passphrase,
      appVersion: VERSION,
    });
    return;
  }

  console.error(`Unknown command: "${cmd}". Run "csvcloak --help".`);
  process.exit(2);
}

run().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
