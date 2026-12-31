/**
 * Local folder watcher (`csvcloak watch <inputDir> --out <outputDir> --vault <vaultPath>`).
 * Uses Node.js built-in fs.watch + per-file debounce to scrub newly downloaded
 * .csv / .tsv / .ofx / .qfx / .qbo files locally in <1s without touching any web UI.
 */

import fs from 'node:fs';
import path from 'node:path';
import { cloakCsvDataset } from './core.mjs';
import { expandHome, loadVaultSnapshot, saveVaultSnapshot } from './vault.mjs';

const WATCH_EXTENSIONS = new Set(['.csv', '.tsv', '.ofx', '.qfx', '.qbo']);

export function isWatchableBankFile(filePath, outDirAbs = null) {
  const base = path.basename(filePath);
  if (!base || base.startsWith('.')) return false;
  const lower = base.toLowerCase();
  if (
    lower.includes('.cloaked.') ||
    lower.includes('.token-map.') ||
    lower.includes('.restored.') ||
    lower.endsWith('.tmp') ||
    lower.endsWith('.part') ||
    lower.endsWith('.crdownload') ||
    lower.endsWith('.download')
  ) {
    return false;
  }
  const ext = path.extname(lower);
  if (!WATCH_EXTENSIONS.has(ext)) return false;

  if (outDirAbs) {
    const resolved = path.resolve(filePath);
    const normFile = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    const normOut = process.platform === 'win32' ? outDirAbs.toLowerCase() : outDirAbs;
    if (normFile === normOut || normFile.startsWith(normOut + path.sep)) {
      return false;
    }
  }
  return true;
}

function atomicWrite(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, targetPath);
}

export async function processWatchFile(filePath, opts = {}) {
  const absIn = path.resolve(expandHome(filePath));
  const outDir = path.resolve(expandHome(opts.outDir));
  if (!fs.existsSync(absIn)) return null;
  const stat = fs.statSync(absIn);
  if (!stat.isFile() || stat.size === 0) return null;

  const rawText = fs.readFileSync(absIn, 'utf8');
  if (!rawText.trim()) return null;

  const vault = await loadVaultSnapshot(opts.vaultPath, opts.passphrase);
  const result = cloakCsvDataset(rawText, {
    fileName: path.basename(absIn),
    appVersion: opts.appVersion || '0.5.1',
    forcedPresetId: opts.preset || undefined,
    scrubMemos: opts.scrubMemos !== false,
    neutralizeFormulas: Boolean(opts.neutralizeFormulas),
    keepList: opts.keepList || [],
    seedRegistry: vault.snapshot,
  });

  const stem = path.basename(absIn).replace(/\.[^.]+$/, '');
  const outCsvPath = path.join(outDir, `${stem}.cloaked.csv`);
  atomicWrite(outCsvPath, result.safeCsv);

  await saveVaultSnapshot(opts.vaultPath, result.registrySnapshot, {
    appVersion: opts.appVersion || '0.5.1',
    fileName: result.fileName,
    presetId: result.preset.presetId,
    rowCount: result.stats.totalRows,
    reconciliation: result.reconciliation,
    passphrase: opts.passphrase,
  });

  return {
    ok: true,
    inputFile: absIn,
    outputFile: outCsvPath,
    vaultFile: vault.path,
    sourceFormat: result.sourceFormat,
    preset: result.preset.presetId,
    rows: result.stats.totalRows,
    uniqueTokens: result.stats.uniqueTokens,
    memoScrubbedCells: result.stats.memoScrubbedCells,
    reconciled: result.reconciliation.reconciled,
    deltaCents: result.reconciliation.deltaCents,
  };
}

export async function startFolderWatcher(opts = {}) {
  const inputDir = path.resolve(expandHome(opts.inputDir));
  const outDir = path.resolve(expandHome(opts.outDir));
  const debounceMs = Number.isFinite(opts.debounceMs) ? Math.max(50, opts.debounceMs) : 200;
  const onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : () => {};
  const onError = typeof opts.onError === 'function' ? opts.onError : () => {};

  if (!fs.existsSync(inputDir) || !fs.statSync(inputDir).isDirectory()) {
    throw new Error(`Input directory does not exist: ${inputDir}`);
  }
  fs.mkdirSync(outDir, { recursive: true });

  const timers = new Map();
  const lastSeen = new Map();
  let queue = Promise.resolve();

  function enqueue(absFile) {
    queue = queue
      .then(async () => {
        if (!fs.existsSync(absFile)) return;
        const stat = fs.statSync(absFile);
        if (!stat.isFile() || stat.size === 0) return;
        const sig = `${stat.size}:${Math.floor(stat.mtimeMs)}`;
        if (lastSeen.get(absFile) === sig) return;
        const summary = await processWatchFile(absFile, { ...opts, outDir });
        if (summary) {
          lastSeen.set(absFile, sig);
          onEvent(summary);
        }
      })
      .catch((err) => onError(err, absFile));
  }

  function schedule(filename) {
    if (!filename) return;
    const absFile = path.resolve(inputDir, String(filename));
    if (!isWatchableBankFile(absFile, outDir)) return;
    const prev = timers.get(absFile);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      timers.delete(absFile);
      enqueue(absFile);
    }, debounceMs);
    if (typeof t.unref === 'function') t.unref();
    timers.set(absFile, t);
  }

  if (opts.includeExisting) {
    for (const name of fs.readdirSync(inputDir)) {
      const full = path.join(inputDir, name);
      if (isWatchableBankFile(full, outDir)) {
        enqueue(full);
      }
    }
    await queue;
  }

  const watcher = fs.watch(inputDir, { recursive: Boolean(opts.recursive) }, (_eventType, filename) => {
    schedule(filename);
  });

  return {
    inputDir,
    outDir,
    watcher,
    flush: () => queue,
    close: () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      watcher.close();
    },
  };
}
