# csvcloak

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-jimmyhype-csvcloak-cli-06279a66/badge.svg)](https://www.tensorblock.co/mcp/servers/github-jimmyhype-csvcloak-cli-06279a66)

100% local bank CSV & **OFX / QFX / QBO** PII anonymizer, **folder watcher**, optional **SimpleFIN Bridge** scrubber, AES-256-GCM token vault, and **zero-cloud-PII stdio MCP server** for Claude Desktop, Cursor, Windsurf, and Antigravity.

**Browser UI & 1-Click 150-Row Year-End Demo (Chase + Monarch):** https://csvcloak.com/
**One-Time Pro ($19) / CPA ($39) Passes:** https://csvcloak.com/#pricing
**MCP Setup Guide:** https://csvcloak.com/local-mcp-bank-csv-privacy-claude-cursor/

## Web App vs. MIT CLI / MCP Server

The MIT CLI and local stdio MCP server are 100% free and open source. When you want visual side-by-side diff previews, Excel/Google Sheets `Ctrl+V` paste, multi-file Batch ZIP exports, or non-technical team workflows, use the zero-upload browser app (**no subscription — one-time vs. `$99–$249/yr` cloud redaction SaaS**):

| Option | Price | What You Get |
| --- | --- | --- |
| **MIT CLI & Local MCP** | **$0 forever** | Unlimited local Node.js CLI (`mask`, `rehydrate`, `watch`, `simplefin`, `mcp`) |
| **Web Free Tier** | **$0 forever** | Unlimited previews, `Δ $0.00` check, `Ctrl+V` paste, ≤100 combined export rows, ≤50 re-hydrate tokens, 1 preset |
| [**Pro Pass (2026–2027)**](https://csvcloak.com/#pricing) | **$19 one-time** | Up to **25,000 rows/batch**, full Memo/ACH scrubber, **Batch ZIP**, **AES-256-GCM vault**, unlimited re-hydrate (3 devices, 1 yr) |
| [**CPA / Team Multi-Client**](https://csvcloak.com/#pricing) | **$39 one-time** | **Unlimited rows**, **unlimited local client presets/wordlists**, Batch ZIP, AES-256-GCM vault, priority support (5 devices, 1 yr) |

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

## Guides & Workflows

- [Local MCP Server Setup (Claude Desktop, Cursor & Antigravity)](https://csvcloak.com/local-mcp-bank-csv-privacy-claude-cursor/)
- [Anonymize Chase, Amex, Bank of America & Wells Fargo CSV / QFX / QBO Exports](https://csvcloak.com/anonymize-chase-amex-bofa-wells-fargo-csv/)
- [Anonymize Monarch Money, YNAB, Tiller, Copilot, Rocket Money, Empower & Apple Card CSVs](https://csvcloak.com/anonymize-monarch-ynab-tiller-copilot-csv/)
- [Mask QuickBooks Online & Xero CSVs Before AI](https://csvcloak.com/mask-quickbooks-xero-csv-before-ai/)
- [Anonymize Mercury, Brex, Ramp, Relay, Wise & Gusto CSVs](https://csvcloak.com/anonymize-mercury-brex-ramp-relay-gusto-csv/)
- [Round-Trip Re-Hydration for AI-Categorized Transactions](https://csvcloak.com/rehydrate-ai-categorized-transactions/)
- [Client-Side PII Scrubbing for CPAs & Bookkeepers (GLBA Overview)](https://csvcloak.com/client-side-pii-scrubbing-cpa-glba-guide/)

## Privacy & Honesty Notice

- Zero CSVCloak server calls — runs 100% locally in Node.js 20+ with zero runtime dependencies.
- `simplefin` connects strictly from your own machine directly to your own `SIMPLEFIN_ACCESS_URL` endpoint.
- Set `CSVCLOAK_PASSPHRASE` locally in your shell or MCP `env` block to keep the vault AES-256-GCM encrypted at rest without passing passphrases to an LLM.
- Heuristic and regex masking reduces accidental PII exposure, but free-text memos can contain unusual names. Always inspect anonymized output before sharing with any third-party AI tool.
- Not legal, GLBA, SOC 2, or GDPR compliance certification.

## Related Tool

- **FormTidy 1099:** https://formtidy1099.com/ — Zero-upload 2026 IRS Form 1099-NEC/MISC IRIS CSV validator & batch ZIP splitter.

## Glama MCP Server Listing

[![CSVCloak MCP server](https://glama.ai/mcp/servers/jimmyhype/csvcloak-cli/badge)](https://glama.ai/mcp/servers/jimmyhype/csvcloak-cli)

Listed on Glama: [glama.ai/mcp/servers/jimmyhype/csvcloak-cli](https://glama.ai/mcp/servers/jimmyhype/csvcloak-cli). You can use the listing to:

- browse the server's tools and check its quality score
- test the server online using [MCP Inspector](https://glama.ai/mcp/inspector)

## License

MIT © 2026 Hype Support (`jimmywosupport@proton.me`)
