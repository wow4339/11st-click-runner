const fs = require('node:fs/promises');
const path = require('node:path');
const ExcelJS = require('exceljs');

const PRODUCT_NUMBER_KEY = '\uC0C1\uD488\uBC88\uD638';
const PRODUCT_NAME_KEY = '\uC0C1\uD488\uBA85';
const PRICE_KEY = '\uAC00\uACA9';
const RESULT_VALUE_KEY = '\uACB0\uACFC\uAC12';
const LOWEST_PRICE_COMPARISON_KEY = '\uCD5C\uC800\uAC00 \uBE44\uAD50';
const PROCESS_STATUS_KEY = '\uCC98\uB9AC\uC0C1\uD0DC';

const PROCESS_STATUS_EXECUTED = '\uC2E4\uD589\uB428';
const PROCESS_STATUS_SKIPPED_EXISTING = '\uAE30\uC874 \uC791\uC5C5 \uC774\uB825\uC73C\uB85C \uC81C\uC678';
const PROCESS_STATUS_SKIPPED_DUPLICATE = '\uC0C8 \uD30C\uC77C \uB0B4\uBD80 \uC911\uBCF5\uC73C\uB85C \uC81C\uC678';

function normalizeHeader(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
}

function normalizeProductNumber(value) {
  return String(value || '').trim();
}

function findHeaderIndex(headers, matcher) {
  return headers.findIndex((header) => matcher(header));
}

async function readInputWorkbook(filePath, options = {}) {
  const { requireProductNumber = true } = options;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const worksheet = workbook.worksheets[0];

  if (!worksheet) {
    throw new Error('\uC5D1\uC140 \uC2DC\uD2B8\uB97C \uCC3E\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4.');
  }

  const headerRow = worksheet.getRow(1);
  const headers = [];
  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    headers[colNumber - 1] = normalizeHeader(cell.value);
  });

  const productNumberCol = findHeaderIndex(headers, (header) =>
    header.includes('\uC0C1\uD488\uBC88\uD638') ||
    header.includes('\uC0C1\uD488\uCF54\uB4DC') ||
    header.includes('productnumber') ||
    header.includes('productno') ||
    header === 'sku' ||
    header === 'id'
  ) + 1;
  const productCol = findHeaderIndex(headers, (header, index) =>
    index !== productNumberCol - 1 && (
      header === '\uC0C1\uD488\uBA85' ||
      header === '\uC81C\uD488\uBA85' ||
      header.endsWith('\uC0C1\uD488\uBA85') ||
      header.endsWith('\uC81C\uD488\uBA85') ||
      header === '\uD488\uBA85'
    )
  ) + 1;
  const priceCol = findHeaderIndex(headers, (header, index) =>
    index !== productNumberCol - 1 && index !== productCol - 1 && (
      header === '\uD310\uB9E4\uAC00\uACA9' ||
      header === '\uD310\uB9E4\uAC00' ||
      header === '\uAC00\uACA9' ||
      header === '\uAE08\uC561' ||
      header.includes('price')
    )
  ) + 1;

  if (requireProductNumber && !productNumberCol) {
    throw new Error('\uC785\uB825 \uC5D1\uC140\uC5D0\uB294 "\uC0C1\uD488\uBC88\uD638" \uACC4\uC5F4\uC774 \uD3EC\uD568\uB418\uC5B4 \uC788\uC5B4\uC57C \uD569\uB2C8\uB2E4.');
  }
  if (!productCol || !priceCol) {
    throw new Error('\uC785\uB825 \uC5D1\uC140\uC5D0\uB294 "\uC0C1\uD488\uBA85" \uACC4\uC5F4\uACFC "\uD310\uB9E4\uAC00\uACA9" \uACC4\uC5F4\uC774 \uD3EC\uD568\uB418\uC5B4 \uC788\uC5B4\uC57C \uD569\uB2C8\uB2E4.');
  }

  const rows = [];
  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const productNumber = productNumberCol ? normalizeProductNumber(row.getCell(productNumberCol).text || '') : '';
    const productName = String(row.getCell(productCol).text || '').trim();
    const price = String(row.getCell(priceCol).text || '').trim();

    if (!productNumber && !productName && !price) {
      continue;
    }

    if (requireProductNumber && !productNumber) {
      throw new Error(rowNumber + '\uD589\uC5D0 \uC0C1\uD488\uBC88\uD638\uAC00 \uC5C6\uC2B5\uB2C8\uB2E4.');
    }

    rows.push({
      rowNumber,
      [PRODUCT_NUMBER_KEY]: productNumber,
      [PRODUCT_NAME_KEY]: productName,
      [PRICE_KEY]: price,
    });
  }

  return {
    workbook,
    worksheetName: worksheet.name,
    rows,
  };
}

function buildExecutionPlan({ inputRows, comparisonRows = [] }) {
  const comparisonNumbers = new Set(
    (comparisonRows || [])
      .map((row) => normalizeProductNumber(row[PRODUCT_NUMBER_KEY]))
      .filter(Boolean)
  );
  const seenInputNumbers = new Set();
  const rowsToRun = [];
  const skippedResults = {};
  let skippedByComparisonCount = 0;
  let skippedByDuplicateCount = 0;

  for (const row of inputRows || []) {
    const productNumber = normalizeProductNumber(row[PRODUCT_NUMBER_KEY]);
    if (comparisonNumbers.has(productNumber)) {
      skippedByComparisonCount += 1;
      skippedResults[String(row.rowNumber)] = {
        [PROCESS_STATUS_KEY]: PROCESS_STATUS_SKIPPED_EXISTING,
      };
      continue;
    }

    if (seenInputNumbers.has(productNumber)) {
      skippedByDuplicateCount += 1;
      skippedResults[String(row.rowNumber)] = {
        [PROCESS_STATUS_KEY]: PROCESS_STATUS_SKIPPED_DUPLICATE,
      };
      continue;
    }

    seenInputNumbers.add(productNumber);
    rowsToRun.push(row);
  }

  return {
    rowsToRun,
    skippedResults,
    summary: {
      inputTotalCount: (inputRows || []).length,
      comparisonRowCount: (comparisonRows || []).length,
      comparisonProductCount: comparisonNumbers.size,
      skippedByComparisonCount,
      skippedByDuplicateCount,
      runnableCount: rowsToRun.length,
    },
  };
}

function sanitizeFilePart(value) {
  return String(value || 'result')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80);
}

function formatTimestamp(dateLike) {
  const date = new Date(dateLike);
  const pad = (num) => String(num).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function resolveOutputDirectory(inputFilePath, outputDirectoryPath) {
  const trimmed = String(outputDirectoryPath || '').trim();
  if (trimmed) {
    return trimmed;
  }
  return path.dirname(inputFilePath);
}

async function writeResultWorkbook(inputFilePath, outputDirectoryPath, resultsByRowNumber, suffix = 'result', options = {}) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(inputFilePath);
  const worksheet = workbook.worksheets[0];
  const finalOutputDirectory = resolveOutputDirectory(inputFilePath, outputDirectoryPath);
  const includeLowestPriceColumn = options.includeLowestPriceColumn !== false;

  await fs.mkdir(finalOutputDirectory, { recursive: true });

  const startColumn = worksheet.columnCount + 1;
  const resultHeaderCell = worksheet.getCell(1, startColumn);
  resultHeaderCell.value = RESULT_VALUE_KEY;
  resultHeaderCell.font = { bold: true };

  let processStatusColumn = startColumn + 1;
  if (includeLowestPriceColumn) {
    const lowestPriceHeaderCell = worksheet.getCell(1, startColumn + 1);
    lowestPriceHeaderCell.value = LOWEST_PRICE_COMPARISON_KEY;
    lowestPriceHeaderCell.font = { bold: true };
    processStatusColumn = startColumn + 2;
  }

  const processStatusHeaderCell = worksheet.getCell(1, processStatusColumn);
  processStatusHeaderCell.value = PROCESS_STATUS_KEY;
  processStatusHeaderCell.font = { bold: true };

  for (const [rowNumberText, result] of Object.entries(resultsByRowNumber || {})) {
    const rowNumber = Number(rowNumberText);
    const row = worksheet.getRow(rowNumber);
    row.getCell(startColumn).value = result[RESULT_VALUE_KEY] || '';
    if (includeLowestPriceColumn) {
      row.getCell(startColumn + 1).value = result[LOWEST_PRICE_COMPARISON_KEY] || '';
    }
    row.getCell(processStatusColumn).value = result[PROCESS_STATUS_KEY] || '';
  }

  const parsedPath = path.parse(inputFilePath);
  const outputFilePath = path.join(
    finalOutputDirectory,
    `${sanitizeFilePart(parsedPath.name)}_${sanitizeFilePart(suffix)}_${formatTimestamp(new Date())}.xlsx`
  );

  await workbook.xlsx.writeFile(outputFilePath);
  return outputFilePath;
}

async function writeLogText(inputFilePath, outputDirectoryPath, logEntries, suffix = 'log') {
  const finalOutputDirectory = resolveOutputDirectory(inputFilePath, outputDirectoryPath);
  await fs.mkdir(finalOutputDirectory, { recursive: true });

  const parsedPath = path.parse(inputFilePath || 'log');
  const outputFilePath = path.join(
    finalOutputDirectory,
    `${sanitizeFilePart(parsedPath.name)}_${sanitizeFilePart(suffix)}_${formatTimestamp(new Date())}.txt`
  );

  const lines = (logEntries || []).map((entry) => `[${entry.timestamp}] ${entry.message}`);
  await fs.writeFile(outputFilePath, lines.join('\r\n'), 'utf8');
  return outputFilePath;
}

module.exports = {
  PRODUCT_NUMBER_KEY,
  PRODUCT_NAME_KEY,
  PRICE_KEY,
  RESULT_VALUE_KEY,
  LOWEST_PRICE_COMPARISON_KEY,
  PROCESS_STATUS_KEY,
  PROCESS_STATUS_EXECUTED,
  PROCESS_STATUS_SKIPPED_EXISTING,
  PROCESS_STATUS_SKIPPED_DUPLICATE,
  readInputWorkbook,
  buildExecutionPlan,
  writeResultWorkbook,
  writeLogText,
  resolveOutputDirectory,
};
