# csvcloak

100% offline, zero-upload bank & accounting CSV PII anonymizer, free-text memo scrubber, AES-256-GCM token vault, and round-trip AI output re-hydrator.

**Browser UI & Pro/CPA Passes:** https://csvcloak.com/

## Quick Start

```bash
# 1. Mask a bank / QuickBooks / Xero CSV locally
npx csvcloak mask bank.csv --map map.json --out safe.csv

# Optional: encrypt the local token map with AES-256-GCM
npx csvcloak mask bank.csv --map map.enc.json --out safe.csv --passphrase "your-secret-phrase"

# 2. Paste safe.csv into ChatGPT, Claude, or Gemini, then re-hydrate its reply
npx csvcloak rehydrate ai-output.csv --map map.json --out restored.csv

# Decrypt an encrypted map on the fly
npx csvcloak rehydrate ai-output.csv --map map.enc.json --out restored.csv --passphrase "your-secret-phrase"
```

## Supported Auto-Detect Presets (18 + Generic)

Chase, Bank of America, Citibank, American Express, Capital One, Wells Fargo, TD Bank, Mercury, Relay Financial, Brex, Ramp, Wise (TransferWise), QuickBooks Online (QBO), Xero, Wave Accounting, Gusto, Stripe, PayPal, and generic custom CSVs.

## Privacy & Honesty Notice

- Zero network calls — runs 100% locally in Node.js 20+ with zero runtime dependencies.
- Heuristic and regex masking reduces accidental PII exposure, but free-text memos can contain unusual names. Always inspect `safe.csv` before sharing with any third-party AI tool.
- Not legal, GLBA, SOC 2, or GDPR compliance certification.

## Related Tool

- **FormTidy 1099:** https://formtidy1099.com/ — Zero-upload 2026 IRS Form 1099-NEC/MISC IRIS CSV validator & batch ZIP splitter.

## License

MIT © 2026 Hype Support (`jimmywosupport@proton.me`)
