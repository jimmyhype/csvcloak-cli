/**
 * Local Zero-Dependency Stdio MCP Server (JSON-RPC 2.0) for CSVCloak.
 * Connects Claude Desktop, Cursor, Windsurf & Antigravity to local bank files
 * with STRICT zero-cloud-PII guarantees:
 *   - `cloak_files`: scrubs local CSV/TSV/OFX/QFX/QBO paths -> returns ONLY anonymized rows
 *   - `cloak_text`: scrubs pasted CSV/TSV/OFX text -> returns ONLY anonymized rows
 *   - `rehydrate_to_file`: restores real names locally -> writes to disk -> returns ONLY metadata
 *   - `simplefin_fetch_cloaked`: fetches user's SIMPLEFIN_ACCESS_URL -> returns ONLY anonymized rows
 *
 * Transport: newline-delimited JSON-RPC 2.0 over stdin/stdout (MCP stdio spec).
 * All diagnostics go strictly to stderr — never stdout.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {
  buildMergedBatchCsv,
  cloakBatchFiles,
  cloakCsvDataset,
  rehydrateText,
  rowsToMarkdownTable,
  serializeCsv,
} from './core.mjs';
import { fetchAndCloakSimpleFin } from './simplefin.mjs';
import { expandHome, loadVaultSnapshot, resolveVaultPath, saveVaultSnapshot } from './vault.mjs';

const ALLOWED_INPUT_EXTS = new Set(['.csv', '.tsv', '.txt', '.ofx', '.qfx', '.qbo']);
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

function normalizePathForCompare(p) {
  const clean = path.resolve(p);
  return process.platform === 'win32' ? clean.toLowerCase() : clean;
}

function realpathNearestExisting(targetPath) {
  const abs = path.resolve(targetPath);
  let cursor = abs;
  const suffix = [];
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    suffix.unshift(path.basename(cursor));
    cursor = parent;
  }
  const baseReal = fs.existsSync(cursor) ? fs.realpathSync(cursor) : cursor;
  return suffix.length > 0 ? path.join(baseReal, ...suffix) : baseReal;
}

export function normalizeAllowedDirs(rawDirs) {
  const candidates = [];
  if (Array.isArray(rawDirs) && rawDirs.length > 0) {
    candidates.push(...rawDirs);
  } else if (process.env.CSVCLOAK_ALLOWED_DIRS) {
    candidates.push(
      ...process.env.CSVCLOAK_ALLOWED_DIRS.split(path.delimiter)
        .map((s) => s.trim())
        .filter(Boolean),
    );
  } else {
    candidates.push(process.cwd());
    const downloads = path.join(os.homedir(), 'Downloads');
    if (fs.existsSync(downloads)) candidates.push(downloads);
  }

  const seen = new Set();
  const out = [];
  for (const d of candidates) {
    const abs = path.resolve(expandHome(d));
    const real = fs.existsSync(abs) ? fs.realpathSync(abs) : abs;
    const key = normalizePathForCompare(real);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(real);
    }
  }
  return out;
}

export function assertAllowedPath(targetPath, allowedDirs, opts = {}) {
  if (!targetPath || typeof targetPath !== 'string') {
    throw new Error('Path must be a non-empty string.');
  }
  const abs = path.resolve(expandHome(targetPath));
  if (opts.mustExist && !fs.existsSync(abs)) {
    throw new Error(`File not found: ${abs}`);
  }
  const realTarget = opts.mustExist ? fs.realpathSync(abs) : realpathNearestExisting(abs);
  const cmpTarget = normalizePathForCompare(realTarget);

  const allowed = allowedDirs.some((dir) => {
    const cmpDir = normalizePathForCompare(dir);
    return cmpTarget === cmpDir || cmpTarget.startsWith(cmpDir + path.sep);
  });
  if (!allowed) {
    throw new Error(
      `Access denied: "${abs}" is outside allowed directories (--allowed-dir).`,
    );
  }
  if (opts.mustExist && !fs.statSync(realTarget).isFile()) {
    throw new Error(`Path is not a file: ${realTarget}`);
  }
  return realTarget;
}

export const MCP_TOOLS = [
  {
    name: 'cloak_files',
    description:
      'Anonymize one or more local bank/accounting files (.csv, .tsv, .ofx, .qfx, .qbo) using one shared local persistent token vault. Returns ONLY scrubbed anonymized rows and Delta $0.00 reconciliation — zero real vendor names, account numbers, SSNs, or PII are ever sent to the LLM.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 20,
          description: 'Local file paths inside --allowed-dir (.csv, .tsv, .ofx, .qfx, .qbo).',
        },
        merge: {
          type: 'boolean',
          description: 'Merge multiple files into one CSV with a source_file column (default true).',
        },
        maxRows: {
          type: 'integer',
          minimum: 1,
          maximum: 5000,
          description: 'Maximum anonymized rows to return in the LLM response (default 500).',
        },
        keepList: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional exact terms to keep unmasked (e.g. ["AWS", "Stripe Fee"]).',
        },
        format: {
          type: 'string',
          enum: ['csv', 'markdown', 'both'],
          description: 'Anonymized output format (default "csv").',
        },
        neutralizeFormulas: {
          type: 'boolean',
          description: 'Prefix spreadsheet formula chars (=,+,-,@) with apostrophe.',
        },
      },
      required: ['paths'],
    },
  },
  {
    name: 'cloak_text',
    description:
      'Anonymize pasted CSV, TSV (Excel/Google Sheets), or OFX/QFX/QBO text in-memory using the local persistent token vault. Returns ONLY anonymized output and reconciliation metrics.',
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Raw CSV, TSV, or OFX/QFX/QBO text to scrub locally.',
        },
        preset: {
          type: 'string',
          description: 'Optional preset ID override (e.g. monarch, copilot, ynab, tiller, chase, qbo, mercury).',
        },
        keepList: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional exact terms to keep unmasked.',
        },
        format: {
          type: 'string',
          enum: ['csv', 'markdown', 'both'],
          description: 'Anonymized output format (default "csv").',
        },
        neutralizeFormulas: {
          type: 'boolean',
          description: 'Prefix spreadsheet formula chars (=,+,-,@) with apostrophe.',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'rehydrate_to_file',
    description:
      'Re-hydrate LLM-categorized anonymized CSV, Markdown, or text using the local token vault and write real names DIRECTLY to outputPath inside --allowed-dir. Returns ONLY metadata (ok, outputPath, rowsRehydrated) — real names are strictly omitted from the LLM response for zero-cloud-PII privacy.',
    inputSchema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: 'Anonymized CSV, Markdown table, or text containing CSVCloak tokens (e.g. [VENDOR_001]).',
        },
        outputPath: {
          type: 'string',
          description: 'Destination file path inside --allowed-dir where real names will be written locally.',
        },
      },
      required: ['content', 'outputPath'],
    },
  },
  {
    name: 'simplefin_fetch_cloaked',
    description:
      'Optional: if SIMPLEFIN_ACCESS_URL is configured locally in the user environment ($1.50/mo user-owned read-only SimpleFIN Bridge), fetches recent transactions directly over HTTPS, scrubs 100% of accounts/payees/memos locally via the shared vault, and returns ONLY anonymized rows.',
    inputSchema: {
      type: 'object',
      properties: {
        days: {
          type: 'integer',
          minimum: 1,
          maximum: 90,
          description: 'Lookback window in days (default 30, max 90).',
        },
        format: {
          type: 'string',
          enum: ['csv', 'markdown', 'both'],
          description: 'Anonymized output format (default "csv").',
        },
      },
    },
  },
];

function toolOk(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  };
}

function toolErr(message) {
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error: message }) }],
  };
}

function countRehydratedRows(originalContent, restoredText) {
  const lines = originalContent.split(/\r?\n/);
  const tokenRe = /\[(?:VENDOR|CLIENT|PERSON|TAXID|ACCT|IBAN|ROUTING|CARD|EMAIL|PHONE|ADDR|URL|CUSTOM)[_\-\s]\d{1,6}\]/i;
  let rowsWithTokens = 0;
  for (const line of lines) {
    if (line.trim() && tokenRe.test(line)) rowsWithTokens++;
  }
  if (rowsWithTokens > 0) return rowsWithTokens;
  return restoredText.trim() ? restoredText.split(/\r?\n/).filter((l) => l.trim()).length : 0;
}

async function callTool(name, args, ctx) {
  const allowedDirs = ctx.allowedDirs;
  const vaultPath = ctx.vaultPath;
  const passphrase = ctx.passphrase;
  const appVersion = ctx.appVersion || '0.5.0';

  if (name === 'cloak_files') {
    const paths = args?.paths;
    if (!Array.isArray(paths) || paths.length === 0) {
      return toolErr('Argument "paths" must be a non-empty array of local file paths.');
    }
    if (paths.length > 20) {
      return toolErr('Maximum 20 files per cloak_files call.');
    }

    const validated = [];
    for (const p of paths) {
      const safe = assertAllowedPath(p, allowedDirs, { mustExist: true });
      const ext = path.extname(safe).toLowerCase();
      if (!ALLOWED_INPUT_EXTS.has(ext)) {
        return toolErr(`Unsupported file extension "${ext}" for ${safe}. Allowed: .csv, .tsv, .txt, .ofx, .qfx, .qbo`);
      }
      validated.push(safe);
    }

    const vault = await loadVaultSnapshot(vaultPath, passphrase);
    const keepList = Array.isArray(args?.keepList) ? args.keepList.map(String) : [];
    const results = cloakBatchFiles(
      validated.map((filePath) => ({
        fileName: path.basename(filePath),
        text: fs.readFileSync(filePath, 'utf8'),
      })),
      {
        appVersion,
        scrubMemos: true,
        neutralizeFormulas: Boolean(args?.neutralizeFormulas),
        keepList,
        seedRegistry: vault.snapshot,
      },
    );

    const last = results[results.length - 1];
    const totalRows = results.reduce((sum, r) => sum + r.stats.totalRows, 0);
    await saveVaultSnapshot(vaultPath, last.registrySnapshot, {
      appVersion,
      fileName: results.length > 1 ? `mcp-batch-${results.length}-files` : last.fileName,
      presetId: last.preset.presetId,
      rowCount: totalRows,
      reconciliation: last.reconciliation,
      passphrase,
    });

    const maxRows = Math.min(5000, Math.max(1, Number(args?.maxRows) || 500));
    const fmt = args?.format || 'csv';
    const merge = args?.merge !== false;
    const payload = {
      ok: true,
      vaultUpdated: true,
      fileCount: results.length,
      totalRows,
      tokenCount: Object.keys(last.registrySnapshot.tokens).length,
      files: results.map((r) => ({
        fileName: r.fileName,
        sourceFormat: r.sourceFormat,
        preset: r.preset.presetId,
        rows: r.stats.totalRows,
        memoScrubbedCells: r.stats.memoScrubbedCells,
        reconciled: r.reconciliation.reconciled,
        deltaCents: r.reconciliation.deltaCents,
      })),
      privacyNote:
        'All real names, account numbers, SSNs/EINs, and memo PII were scrubbed locally via CSVCloak before returning to this LLM. Preserve bracketed tokens verbatim if calling rehydrate_to_file.',
    };

    if (merge && results.length > 1) {
      const merged = buildMergedBatchCsv(results, {
        maxTotalRows: maxRows,
        neutralizeFormulas: Boolean(args?.neutralizeFormulas),
      });
      payload.mergedReconciled = merged.reconciliation.reconciled;
      payload.mergedDeltaCents = merged.reconciliation.deltaCents;
      payload.truncated = merged.truncatedByTier;
      if (fmt === 'csv' || fmt === 'both') payload.cloakedCsv = merged.mergedCsv;
      if (fmt === 'markdown' || fmt === 'both') {
        payload.cloakedMarkdown = rowsToMarkdownTable(merged.headers, merged.rows, maxRows);
      }
    } else if (results.length === 1) {
      const r = results[0];
      const exportRows = r.maskedRows.slice(0, maxRows);
      payload.truncated = r.maskedRows.length > maxRows;
      if (fmt === 'csv' || fmt === 'both') {
        payload.cloakedCsv =
          r.maskedRows.length > maxRows
            ? serializeCsv(r.headers, exportRows, {
                delimiter: ',',
                lineEnding: '\n',
                includeBom: false,
                neutralizeFormulas: Boolean(args?.neutralizeFormulas),
              })
            : r.safeCsv;
      }
      if (fmt === 'markdown' || fmt === 'both') {
        payload.cloakedMarkdown = rowsToMarkdownTable(r.headers, exportRows, maxRows);
      }
    } else {
      payload.items = results.map((r) => ({
        fileName: r.fileName,
        ...(fmt === 'csv' || fmt === 'both' ? { cloakedCsv: r.safeCsv } : {}),
        ...(fmt === 'markdown' || fmt === 'both'
          ? { cloakedMarkdown: rowsToMarkdownTable(r.headers, r.maskedRows, maxRows) }
          : {}),
      }));
    }

    return toolOk(payload);
  }

  if (name === 'cloak_text') {
    const text = args?.text;
    if (typeof text !== 'string' || !text.trim()) {
      return toolErr('Argument "text" must be non-empty CSV, TSV, or OFX/QFX text.');
    }
    const vault = await loadVaultSnapshot(vaultPath, passphrase);
    const keepList = Array.isArray(args?.keepList) ? args.keepList.map(String) : [];
    const res = cloakCsvDataset(text, {
      fileName: 'pasted-input.csv',
      appVersion,
      forcedPresetId: args?.preset || undefined,
      scrubMemos: true,
      neutralizeFormulas: Boolean(args?.neutralizeFormulas),
      keepList,
      seedRegistry: vault.snapshot,
    });
    await saveVaultSnapshot(vaultPath, res.registrySnapshot, {
      appVersion,
      fileName: 'mcp-cloak-text',
      presetId: res.preset.presetId,
      rowCount: res.stats.totalRows,
      reconciliation: res.reconciliation,
      passphrase,
    });

    const fmt = args?.format || 'csv';
    const payload = {
      ok: true,
      sourceFormat: res.sourceFormat,
      preset: res.preset.presetId,
      rowCount: res.stats.totalRows,
      uniqueTokens: Object.keys(res.registrySnapshot.tokens).length,
      memoScrubbedCells: res.stats.memoScrubbedCells,
      reconciled: res.reconciliation.reconciled,
      deltaCents: res.reconciliation.deltaCents,
      privacyNote:
        'Scrubbed locally in RAM and persisted to local vault. Preserve bracketed tokens verbatim when calling rehydrate_to_file.',
    };
    if (fmt === 'csv' || fmt === 'both') payload.cloakedCsv = res.safeCsv;
    if (fmt === 'markdown' || fmt === 'both') {
      payload.cloakedMarkdown = rowsToMarkdownTable(res.headers, res.maskedRows);
    }
    return toolOk(payload);
  }

  if (name === 'rehydrate_to_file') {
    const content = args?.content;
    const outputPath = args?.outputPath;
    if (typeof content !== 'string' || !content.trim()) {
      return toolErr('Argument "content" must be non-empty anonymized CSV/Markdown/text.');
    }
    const safeOut = assertAllowedPath(outputPath, allowedDirs, { mustExist: false });
    const vault = await loadVaultSnapshot(vaultPath, passphrase);
    const tokenCount = Object.keys(vault.snapshot.tokens).length;
    if (tokenCount === 0) {
      return toolErr(`Local vault at ${vault.path} is empty. Run cloak_files or cloak_text first.`);
    }

    const restored = rehydrateText(content, vault.snapshot.tokens);
    fs.mkdirSync(path.dirname(safeOut), { recursive: true });
    fs.writeFileSync(safeOut, restored.restoredText, { encoding: 'utf8', mode: 0o600 });

    const rowsRehydrated = countRehydratedRows(content, restored.restoredText);
    // CRITICAL PRIVACY GUARANTEE: NEVER return restoredText or any real entity name to the LLM!
    return toolOk({
      ok: true,
      outputPath: safeOut,
      rowsRehydrated,
      occurrencesRestored: restored.restoredCount,
      uniqueEntitiesRestored: restored.uniqueRestoredCount,
      unmatchedTokens: restored.unmatchedTokens,
      note: 'Real names written locally only; omitted from LLM response for privacy.',
    });
  }

  if (name === 'simplefin_fetch_cloaked') {
    const out = await fetchAndCloakSimpleFin({
      accessUrl: ctx.simplefinAccessUrl ?? process.env.SIMPLEFIN_ACCESS_URL,
      fetchFn: ctx.simplefinFetchFn,
      days: args?.days ?? 30,
      vaultPath,
      passphrase,
      appVersion,
    });
    const fmt = args?.format || 'csv';
    const payload = {
      ok: true,
      days: out.days,
      accountCount: out.accountCount,
      transactionCount: out.transactionCount,
      uniqueTokens: out.uniqueTokens,
      memoScrubbedCells: out.memoScrubbedCells,
      reconciled: out.reconciled,
      deltaCents: out.deltaCents,
      privacyNote:
        'Pulled directly from your own SIMPLEFIN_ACCESS_URL and scrubbed 100% locally. Zero credentials or real names returned.',
    };
    if (fmt === 'csv' || fmt === 'both') payload.cloakedCsv = out.safeCsv;
    if (fmt === 'markdown' || fmt === 'both') {
      payload.cloakedMarkdown = rowsToMarkdownTable(out.headers, out.maskedRows);
    }
    return toolOk(payload);
  }

  throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32601 });
}

export async function handleMcpRequest(msg, ctx) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
    return {
      jsonrpc: '2.0',
      id: msg?.id ?? null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const { id, method, params } = msg;

  // Notifications carry no id and must never produce a stdout reply
  if (!hasId || (typeof method === 'string' && method.startsWith('notifications/'))) {
    return null;
  }

  try {
    if (method === 'initialize') {
      const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested)
        ? requested
        : SUPPORTED_PROTOCOLS[0];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: {
            name: 'csvcloak',
            version: ctx.appVersion || '0.5.0',
          },
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments ?? {};
      if (!toolName || typeof toolName !== 'string') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Invalid params: tools/call requires "name".' },
        };
      }
      try {
        const result = await callTool(toolName, toolArgs, ctx);
        return { jsonrpc: '2.0', id, result };
      } catch (err) {
        if (err && err.code === -32601) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: err.message },
          };
        }
        return {
          jsonrpc: '2.0',
          id,
          result: toolErr(err instanceof Error ? err.message : String(err)),
        };
      }
    }

    if (method === 'resources/list') {
      return { jsonrpc: '2.0', id, result: { resources: [] } };
    }

    if (method === 'prompts/list') {
      return { jsonrpc: '2.0', id, result: { prompts: [] } };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
    };
  }
}

export function startMcpStdioServer(opts = {}) {
  const ctx = {
    vaultPath: resolveVaultPath(opts.vaultPath),
    allowedDirs: normalizeAllowedDirs(opts.allowedDirs),
    passphrase: opts.passphrase || '',
    appVersion: opts.appVersion || '0.5.0',
  };

  process.stderr.write(
    `[csvcloak-mcp] v${ctx.appVersion} ready | vault=${ctx.vaultPath} | allowed=${ctx.allowedDirs.join(', ')}\n`,
  );

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  // Serialize requests so concurrent tool calls never race on the local vault file
  let chain = Promise.resolve();
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`,
        );
        return;
      }
      const reply = await handleMcpRequest(msg, ctx);
      if (reply !== null) {
        process.stdout.write(`${JSON.stringify(reply)}\n`);
      }
    });
  });

  rl.on('close', () => {
    void chain.finally(() => process.exit(0));
  });
}
