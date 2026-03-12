const fs = require('node:fs/promises');
const path = require('node:path');
const ExcelJS = require('exceljs');

function normalizeHeader(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
}

function findHeaderIndex(headers, matcher) {
  return headers.findIndex((header) => matcher(header));
}

async function readInputWorkbook(filePath) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const worksheet = workbook.worksheets[0];

  if (!worksheet) {
    throw new Error('엑셀 시트를 찾을 수 없습니다.');
  }

  const headerRow = worksheet.getRow(1);
  const headers = [];
  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    headers[colNumber - 1] = normalizeHeader(cell.value);
  });

  const productCol = findHeaderIndex(headers, (header) =>
    header.includes('상품명') ||
    header.includes('제품명') ||
    header.includes('품명') ||
    header.includes('상품')
  ) + 1;
  const priceCol = findHeaderIndex(headers, (header) =>
    header.includes('가격') ||
    header.includes('판매가') ||
    header.includes('금액') ||
    header.includes('price')
  ) + 1;

  if (!productCol || !priceCol) {
    throw new Error('입력 엑셀에는 "상품명" 계열 열과 "가격" 계열 열이 포함되어 있어야 합니다.');
  }

  const rows = [];
  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const productName = String(row.getCell(productCol).text || '').trim();
    const price = String(row.getCell(priceCol).text || '').trim();

    if (!productName && !price) {
      continue;
    }

    rows.push({
      rowNumber,
      상품명: productName,
      가격: price,
    });
  }

  return {
    workbook,
    worksheetName: worksheet.name,
    rows,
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

async function writeResultWorkbook(inputFilePath, outputDirectoryPath, resultsByRowNumber, suffix = 'result') {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(inputFilePath);
  const worksheet = workbook.worksheets[0];
  const finalOutputDirectory = resolveOutputDirectory(inputFilePath, outputDirectoryPath);

  await fs.mkdir(finalOutputDirectory, { recursive: true });

  const startColumn = worksheet.columnCount + 1;
  const headerCell = worksheet.getCell(1, startColumn);
  headerCell.value = '결과값';
  headerCell.font = { bold: true };

  for (const [rowNumberText, result] of Object.entries(resultsByRowNumber || {})) {
    const rowNumber = Number(rowNumberText);
    const row = worksheet.getRow(rowNumber);
    row.getCell(startColumn).value = result.결과값 || '';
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
  readInputWorkbook,
  writeResultWorkbook,
  writeLogText,
  resolveOutputDirectory,
};
