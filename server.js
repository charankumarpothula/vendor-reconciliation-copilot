require('dotenv').config();

const express = require('express');
const cors = require('cors');
const multer = require('multer');
const { parse } = require('csv-parse/sync');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024
  }
});

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const SAMPLE_INVOICES = path.join(
  __dirname,
  'data',
  'vendor_invoices.csv'
);

const SAMPLE_PO = path.join(
  __dirname,
  'data',
  'internal_po_records.csv'
);

const REQUIRED_INVOICE_COLUMNS = [
  'InvoiceID',
  'PONumber',
  'VendorName',
  'Amount'
];

const REQUIRED_PO_COLUMNS = [
  'PONumber',
  'VendorName',
  'ApprovedAmount'
];

function parseCsv(buffer, fileName = 'CSV file') {
  if (!buffer || buffer.length === 0) {
    throw new Error(`${fileName} is empty.`);
  }

  let rows;

  try {
    rows = parse(buffer, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      bom: true
    });
  } catch (error) {
    throw new Error(
      `${fileName} could not be parsed. Please make sure it is a valid CSV file.`
    );
  }

  if (!rows || rows.length === 0) {
    throw new Error(`${fileName} does not contain any data.`);
  }

  return rows;
}

function validateColumns(rows, requiredColumns, fileName) {
  if (!rows || rows.length === 0) {
    throw new Error(`${fileName} contains no records.`);
  }

  const actualColumns = Object.keys(rows[0]);

  const missingColumns = requiredColumns.filter(
    column => !actualColumns.includes(column)
  );

  if (missingColumns.length > 0) {
    throw new Error(
      `${fileName} is missing required columns: ${missingColumns.join(', ')}`
    );
  }
}

function parseAmount(value, fieldName) {
  if (
    value === undefined ||
    value === null ||
    String(value).trim() === ''
  ) {
    throw new Error(`${fieldName} contains an empty amount.`);
  }

  const cleanedValue = String(value).replace(/[$,\s]/g, '');
  const amount = Number(cleanedValue);

  if (!Number.isFinite(amount)) {
    throw new Error(
      `Invalid amount "${value}" found in ${fieldName}.`
    );
  }

  return amount;
}

function normalizeInvoices(rows) {
  return rows.map((row, index) => {
    const invoiceId = String(row.InvoiceID || '').trim();
    const poNumber = String(row.PONumber || '').trim();
    const vendorName = String(row.VendorName || '').trim();

    if (!invoiceId) {
      throw new Error(
        `Invoice row ${index + 2} is missing InvoiceID.`
      );
    }

    if (!poNumber) {
      throw new Error(
        `Invoice ${invoiceId} is missing PONumber.`
      );
    }

    if (!vendorName) {
      throw new Error(
        `Invoice ${invoiceId} is missing VendorName.`
      );
    }

    return {
      InvoiceID: invoiceId,
      PONumber: poNumber,
      VendorName: vendorName,
      Amount: parseAmount(
        row.Amount,
        `Invoice ${invoiceId}`
      )
    };
  });
}

function normalizePurchaseOrders(rows) {
  return rows.map((row, index) => {
    const poNumber = String(row.PONumber || '').trim();
    const vendorName = String(row.VendorName || '').trim();

    if (!poNumber) {
      throw new Error(
        `PO row ${index + 2} is missing PONumber.`
      );
    }

    if (!vendorName) {
      throw new Error(
        `PO ${poNumber} is missing VendorName.`
      );
    }

    return {
      PONumber: poNumber,
      VendorName: vendorName,
      ApprovedAmount: parseAmount(
        row.ApprovedAmount,
        `PO ${poNumber}`
      )
    };
  });
}

function reconcile(invoiceRows, poRows) {
  const poMap = new Map();

  for (const po of poRows) {
    if (poMap.has(po.PONumber)) {
      throw new Error(
        `Duplicate PONumber found: ${po.PONumber}`
      );
    }

    poMap.set(po.PONumber, po);
  }

  const invoicedPOs = new Set();
  const results = [];

  for (const invoice of invoiceRows) {
    const po = poMap.get(invoice.PONumber);

    invoicedPOs.add(invoice.PONumber);

    if (!po) {
      results.push({
        invoiceId: invoice.InvoiceID,
        poNumber: invoice.PONumber,
        vendor: invoice.VendorName,
        invoiceAmount: invoice.Amount,
        approvedAmount: null,
        difference: null,
        status: 'No Matching PO',
        detail:
          `Invoice ${invoice.InvoiceID} references ${invoice.PONumber}, ` +
          `but no matching purchase order was found in the internal records.`
      });

      continue;
    }

    const difference = Number(
      (invoice.Amount - po.ApprovedAmount).toFixed(2)
    );

    if (difference === 0) {
      results.push({
        invoiceId: invoice.InvoiceID,
        poNumber: invoice.PONumber,
        vendor: invoice.VendorName,
        invoiceAmount: invoice.Amount,
        approvedAmount: po.ApprovedAmount,
        difference: 0,
        status: 'Matched',
        detail:
          'Invoice amount matches the approved PO amount.'
      });
    } else {
      results.push({
        invoiceId: invoice.InvoiceID,
        poNumber: invoice.PONumber,
        vendor: invoice.VendorName,
        invoiceAmount: invoice.Amount,
        approvedAmount: po.ApprovedAmount,
        difference,
        status: 'Amount Mismatch',
        detail:
          `Invoice amount is $${invoice.Amount.toFixed(2)}, ` +
          `while the approved PO amount is $${po.ApprovedAmount.toFixed(2)}. ` +
          `Difference: $${difference.toFixed(2)}.`
      });
    }
  }

  for (const po of poRows) {
    if (!invoicedPOs.has(po.PONumber)) {
      results.push({
        invoiceId: null,
        poNumber: po.PONumber,
        vendor: po.VendorName,
        invoiceAmount: null,
        approvedAmount: po.ApprovedAmount,
        difference: null,
        status: 'PO Not Invoiced',
        detail:
          `PO ${po.PONumber} was approved for $${po.ApprovedAmount.toFixed(2)}, ` +
          `but no vendor invoice has been received.`
      });
    }
  }

  const summary = {
    Matched: 0,
    'Amount Mismatch': 0,
    'No Matching PO': 0,
    'PO Not Invoiced': 0
  };

  for (const result of results) {
    if (summary[result.status] !== undefined) {
      summary[result.status]++;
    }
  }

  const vendorTotal = invoiceRows.reduce(
    (total, invoice) => total + invoice.Amount,
    0
  );

  const approvedTotal = poRows.reduce(
    (total, po) => total + po.ApprovedAmount,
    0
  );

  const totalDifference = Number(
    (vendorTotal - approvedTotal).toFixed(2)
  );

  const reconciled =
    summary['Amount Mismatch'] === 0 &&
    summary['No Matching PO'] === 0 &&
    summary['PO Not Invoiced'] === 0;

  const plainEnglishSummary = reconciled
    ? `Reconciliation is successful. ${summary.Matched} transaction(s) matched successfully between the vendor invoices and internal purchase orders. No discrepancies were found.`
    : `${invoiceRows.length} vendor invoice(s) and ${poRows.length} purchase order(s) were reviewed. ${summary.Matched} transaction(s) matched successfully. ${summary['Amount Mismatch']} amount mismatch(es), ${summary['No Matching PO']} invoice(s) without a matching PO, and ${summary['PO Not Invoiced']} PO(s) without an invoice were identified. The overall difference between vendor invoice totals and approved PO totals is $${totalDifference.toFixed(2)}. The flagged items should be reviewed by the finance team.`;

  return {
    results,
    summary,
    totals: {
      vendorTotal: Number(vendorTotal.toFixed(2)),
      approvedTotal: Number(approvedTotal.toFixed(2)),
      difference: totalDifference
    },
    reconciled,
    plainEnglishSummary
  };
}

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    message: 'Vendor Reconciliation Copilot backend is running.'
  });
});

app.post(
  '/api/reconcile',
  upload.fields([
    {
      name: 'invoices',
      maxCount: 1
    },
    {
      name: 'purchaseOrders',
      maxCount: 1
    }
  ]),
  (req, res) => {
    try {
      const invoiceBuffer =
        req.files?.invoices?.[0]?.buffer ||
        fs.readFileSync(SAMPLE_INVOICES);

      const poBuffer =
        req.files?.purchaseOrders?.[0]?.buffer ||
        fs.readFileSync(SAMPLE_PO);

      const invoiceRows = parseCsv(
        invoiceBuffer,
        'Vendor invoices CSV'
      );

      const poRows = parseCsv(
        poBuffer,
        'Internal PO CSV'
      );

      validateColumns(
        invoiceRows,
        REQUIRED_INVOICE_COLUMNS,
        'Vendor invoices CSV'
      );

      validateColumns(
        poRows,
        REQUIRED_PO_COLUMNS,
        'Internal PO CSV'
      );

      const normalizedInvoices =
        normalizeInvoices(invoiceRows);

      const normalizedPOs =
        normalizePurchaseOrders(poRows);

      const result = reconcile(
        normalizedInvoices,
        normalizedPOs
      );

      res.json(result);

    } catch (error) {
      console.error(
        'Reconciliation error:',
        error
      );

      res.status(400).json({
        error:
          error.message ||
          'Unable to process the reconciliation.',
        results: [],
        summary: {}
      });
    }
  }
);

app.use((err, req, res, next) => {
  console.error(
    'Server error:',
    err
  );

  res.status(500).json({
    error:
      'An unexpected server error occurred.'
  });
});

app.listen(PORT, () => {
  console.log(
    `Vendor Reconciliation Copilot running at http://localhost:${PORT}`
  );

  console.log(
    `Health check: http://localhost:${PORT}/api/health`
  );
});