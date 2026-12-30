# csvcloak

100% local bank CSV & **OFX / QFX / QBO** PII anonymizer, **folder watcher**, optional **SimpleFIN Bridge** scrubber, AES-256-GCM token vault, and **zero-cloud-PII stdio MCP server** for Claude Desktop, Cursor, Windsurf, and Antigravity.

**Browser UI, Excel/Sheets Ctrl+V Paste & Pro/CPA Passes:** https://csvcloak.com/
**MCP Setup Guide:** https://csvcloak.com/local-mcp-bank-csv-privacy-claude-cursor/

## Local Stdio MCP Server (Claude Desktop / Cursor / Antigravity)

Add to `mcp_config.json` (zero Plaid KYB, zero server uploads, zero runtime dependencies):

```json
{
  "mcpServers": {
    "csvcloak": {
      "command": "npx",
      "args": [
        "-y",
        "csvcloak@latest",
        "mcp",
        "--vault",
        "~/.csvcloak/vault.json",
        "--allowed-dir",
        "~/Downloads"
      ]
    }
  }
}
```

### 4 Exposed MCP Tools
- **`cloak_files`** — Scrubs `.csv`, `.tsv`, `.ofx`, `.qfx`, or `.qbo` files inside `--allowed-dir` using one shared persistent vault. Returns **only anonymized rows** (`[VENDOR_001]`, `[ACCT_001]`).
- **`cloak_text`** — Scrubs pasted CSV, TSV (Excel/Google Sheets), or OFX text in-memory and updates the local vault.
- **`rehydrate_to_file`** — Restores real names from the local vault, writes directly to disk, and returns **only** `{ ok: true, outputPath, rowsRehydrated, note }` — **zero real names echoed back to the cloud LLM**.
- **`simplefin_fetch_cloaked`** — Optional: if `SIMPLEFIN_ACCESS_URL` is set locally, pulls read-only transactions directly from your SimpleFIN Bridge and returns **only scrubbed rows**.

## CLI Quick Start

```bash
# 1. Mask one or multiple bank CSV / OFX / QFX / QBO files with a shared token map
npx csvcloak mask chase.csv mercury.ofx --map vault.json --merged-out merged.cloaked.csv

# Optional: encrypt the local token map / vault with AES-256-GCM
npx csvcloak mask bank.csv --map vault.enc.json --out safe.csv --passphrase "your-secret-phrase"

# 2. Re-hydrate AI output locally
npx csvcloak rehydrate ai-output.csv --map vault.json --out restored.csv

# 3. Auto-scrub newly downloaded bank files in <1s (no browser needed)
npx csvcloak watch ~/Downloads --out ~/Cloaked --vault ~/.csvcloak/vault.json

# 4. Optional user-owned SimpleFIN Bridge ($1.50/mo read-only — CSVCloak servers NEVER see credentials)
SIMPLEFIN_ACCESS_URL="https://user:pass@bridge.simplefin.org/simplefin" \
  npx csvcloak simplefin --out ~/Cloaked --vault ~/.csvcloak/vault.json --days 30
```

## Supported Auto-Detect Presets (25 + OFX/QFX/QBO + Generic)

Chase, Bank of America, Citibank, American Express, Capital One, Wells Fargo, TD Bank, Mercury, Relay Financial, Brex, Ramp, Wise (TransferWise), QuickBooks Online (QBO), Xero, Wave Accounting, Gusto, Stripe, PayPal, **Monarch Money, Copilot Money, YNAB, Tiller (Google Sheets), Rocket Money, Empower (Personal Capital), Apple Card**, plus native `.ofx`/`.qfx`/`.qbo` SGML/XML parsing and generic custom CSV/TSV.

## Privacy & Honesty Notice

- Zero CSVCloak server calls — runs 100% locally in Node.js 20+ with zero runtime dependencies.
- `simplefin` connects strictly from your own machine directly to your own `SIMPLEFIN_ACCESS_URL` endpoint.
- Set `CSVCLOAK_PASSPHRASE` locally in your shell or MCP `env` block to keep the vault AES-256-GCM encrypted at rest without passing passphrases to an LLM.
- Heuristic and regex masking reduces accidental PII exposure, but free-text memos can contain unusual names. Always inspect anonymized output before sharing with any third-party AI tool.
- Not legal, GLBA, SOC 2, or GDPR compliance certification.

## Related Tool

- **FormTidy 1099:** https://formtidy1099.com/ — Zero-upload 2026 IRS Form 1099-NEC/MISC IRIS CSV validator & batch ZIP splitter.

## License

MIT © 2026 Hype Support (`jimmywosupport@proton.me`)
