# Vendor Reconciliation Copilot

A small tool that reconciles vendor invoices against internal purchase order (PO) records,
flags discrepancies, and (optionally) generates a plain-English summary using the Claude API.

## What it does

You upload two CSV files:

1. **Vendor Invoices** — what vendors billed you
2. **Internal PO Records** — what you actually approved

The app matches them by PO number and classifies every line as one of:

| Status | Meaning |
|---|---|
| `Matched` | Invoice amount equals the approved PO amount |
| `Amount Mismatch` | PO exists, but the billed amount differs from what was approved |
| `No Matching PO` | Vendor invoiced against a PO we have no record of |
| `PO Not Invoiced` | We approved a PO but never received an invoice for it |

Results are shown in a table with a status summary, and you can optionally click
"Generate AI Summary" to have Claude write a short manager-friendly summary of the issues.

## Tech stack

- **Backend:** Node.js + Express, `multer` for file upload, `csv-parse` for CSV parsing
- **Frontend:** Plain HTML/CSS/JS (no framework, no build step)
- **AI:** Anthropic Claude API (`claude-sonnet-4-6`) for the optional summary step

## Running it locally (VS Code)

```bash
git clone <your-repo-url>
cd vendor-reconciliation-copilot
npm install
cp .env.example .env      # optional — only needed for the AI summary button
npm start
```

Then open **http://localhost:3000** in your browser.

Click **"Use Sample Data"** to instantly see it working with the bundled example
files in `/data` (which include a matched invoice, an amount mismatch, an invoice
with no matching PO, and a PO that was never invoiced — so all four states are
visible in one run).

To test with your own data, prepare two CSVs:

- Invoices CSV columns: `InvoiceID, VendorName, PONumber, Amount, InvoiceDate`
- PO CSV columns: `PONumber, VendorName, ApprovedAmount, POStatus`

## Project structure

```
vendor-reconciliation-copilot/
├── server.js              # Express app + reconciliation logic + Claude API call
├── public/
│   └── index.html          # Frontend UI
├── data/
│   ├── vendor_invoices.csv       # Sample data
│   └── internal_po_records.csv   # Sample data
├── package.json
├── .env.example
└── README.md
```

## Notes

- The AI summary step is entirely optional — the core reconciliation logic works
  without any API key.
- This was built as a focused, submission-ready example: the reconciliation logic
  itself is deterministic and testable; the AI is used only for the human-readable
  summary layer, which keeps the "why did this fail" logic reliable while still
  showing an AI-assisted UX.
