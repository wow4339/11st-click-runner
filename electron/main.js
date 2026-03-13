const fs = require('node:fs/promises');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { createProgressStore } = require('../src/progress-store');
const { createAutomationEngine } = require('../src/automation-engine');
const { readInputWorkbook, buildExecutionPlan, writeResultWorkbook, writeLogText } = require('../src/log-writer');

let mainWindow;
let engine;
let progressStore;
let latestProgress = null;
let latestLogEntries = [];
let latestInputFilePath = '';

function getDefaultOutputDirectory() {
  return path.join(app.getPath('documents'), '11st Click Runner', 'results');
}


function getBundledAssetPath(fileName) {
  return path.join(__dirname, fileName);
}

async function saveBundledAsset(fileName, title, filters) {
  const sourcePath = getBundledAssetPath(fileName);
  const saveResult = await dialog.showSaveDialog({
    title,
    defaultPath: path.join(app.getPath('downloads'), fileName),
    filters,
  });

  if (saveResult.canceled || !saveResult.filePath) {
    return { canceled: true, outputPath: '' };
  }

  const buffer = await fs.readFile(sourcePath);
  await fs.writeFile(saveResult.filePath, buffer);
  return { canceled: false, outputPath: saveResult.filePath };
}

async function buildPreviewSummary(filePath, comparisonFilePath = '') {
  if (!filePath) {
    return null;
  }

  const inputWorkbook = await readInputWorkbook(filePath);
  const comparisonWorkbook = comparisonFilePath ? await readInputWorkbook(comparisonFilePath) : { rows: [] };
  return buildExecutionPlan({
    inputRows: inputWorkbook.rows,
    comparisonRows: comparisonWorkbook.rows,
  }).summary;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 760,
    height: 640,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function recordLog(message) {
  latestLogEntries.push({
    timestamp: new Date().toLocaleTimeString('ko-KR', { hour12: false }),
    message,
  });
}

function buildCallbacks() {
  return {
    onLog: (message) => {
      recordLog(message);
      sendToRenderer('runner:log', message);
    },
    onProgress: (progress) => {
      latestProgress = progress;
      if (progress && progress.inputFilePath) {
        latestInputFilePath = progress.inputFilePath;
      }
      sendToRenderer('runner:progress', progress);
    },
    onState: (state) => sendToRenderer('runner:state', state),
    onBatchProgress: (status) => sendToRenderer('runner:batch-progress', status),
    onItemProgress: (status) => sendToRenderer('runner:item-progress', status),
  };
}

function resetRunBuffers(filePath = '') {
  latestLogEntries = [];
  latestProgress = null;
  latestInputFilePath = filePath;
}

app.whenReady().then(() => {
  const stateDir = path.join(app.getPath('userData'), 'state');
  progressStore = createProgressStore(stateDir);
  engine = createAutomationEngine({ progressStore });
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

ipcMain.handle('app:get-startup-state', async () => {
  const savedProgress = await progressStore.loadProgress();
  return {
    savedProgress,
    defaultSettings: {
      targetMarket: '11st',
      searchDelayMs: 1000,
      resultLoadDelayMs: 4000,
      discountRate: '',
      chromeExecutablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      requireTargetSeller: true,
      requireExactPrice: true,
      checkLowestPrice: true,
      outputDirectoryPath: getDefaultOutputDirectory(),
    },
  };
});

ipcMain.handle('app:prepare-naver', async (_event, payload) => engine.prepareNaverSession(payload.settings));
ipcMain.handle('app:recheck-naver', async () => engine.recheckPreparedSession());
ipcMain.handle('app:preview-execution-plan', async (_event, payload) => {
  return buildPreviewSummary(payload.filePath, payload.comparisonFilePath || '');
});

ipcMain.handle('app:start', async (_event, payload) => {
  if (!payload.filePath) {
    throw new Error('새 작업 엑셀 파일을 선택해 주세요.');
  }

  resetRunBuffers(payload.filePath);
  await engine.runBatchFromExcel({
    filePath: payload.filePath,
    comparisonFilePath: payload.comparisonFilePath || '',
    settings: {
      ...payload.settings,
      outputDirectoryPath: payload.settings.outputDirectoryPath || getDefaultOutputDirectory(),
    },
    callbacks: buildCallbacks(),
  });

  return true;
});

ipcMain.handle('app:resume', async (_event, payload) => {
  const savedProgress = await progressStore.loadProgress();
  if (!savedProgress || !savedProgress.inputFilePath) {
    throw new Error('이어할 진행 상태가 없습니다.');
  }

  resetRunBuffers(savedProgress.inputFilePath);
  latestProgress = savedProgress;
  await engine.resumeBatch({
    filePath: savedProgress.inputFilePath,
    comparisonFilePath: savedProgress.comparisonFilePath || payload.comparisonFilePath || '',
    settings: {
      ...savedProgress.settingsSnapshot,
      ...payload.settings,
      outputDirectoryPath: payload.settings.outputDirectoryPath || getDefaultOutputDirectory(),
    },
    resumeProgress: savedProgress,
    callbacks: buildCallbacks(),
  });

  return true;
});

ipcMain.handle('app:save-result', async (_event, payload) => {
  const filePath = latestInputFilePath || payload.filePath;
  const results = (latestProgress && latestProgress.results) || {};
  if (!filePath) {
    throw new Error('저장할 원본 엑셀 파일 정보가 없습니다.');
  }
  if (!Object.keys(results).length) {
    throw new Error('저장할 결과가 없습니다.');
  }

  const outputPath = await writeResultWorkbook(
    filePath,
    payload.outputDirectoryPath || getDefaultOutputDirectory(),
    results,
    'result',
    { includeLowestPriceColumn: latestProgress?.settingsSnapshot?.checkLowestPrice !== false }
  );
  recordLog(`결과 파일 저장 완료: ${outputPath}`);
  return { outputPath };
});

ipcMain.handle('app:save-log', async (_event, payload) => {
  const filePath = latestInputFilePath || payload.filePath || 'log';
  if (!latestLogEntries.length) {
    throw new Error('저장할 로그가 없습니다.');
  }

  const outputPath = await writeLogText(
    filePath,
    payload.outputDirectoryPath || getDefaultOutputDirectory(),
    latestLogEntries,
    'log'
  );
  recordLog(`로그 파일 저장 완료: ${outputPath}`);
  return { outputPath };
});

ipcMain.handle('app:stop', async () => ({ stopped: engine.stopBatch() }));
ipcMain.handle('app:reset-progress', async () => {
  await progressStore.clearProgress();
  resetRunBuffers('');
  return true;
});

ipcMain.handle('app:choose-output-directory', async () => {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
  return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
});

ipcMain.handle('app:download-guide-file', async () => {
  return saveBundledAsset('사용방법.txt', '사용방법 저장', [{ name: 'Text', extensions: ['txt'] }]);
});

ipcMain.handle('app:download-template-file', async () => {
  return saveBundledAsset('엑셀양식.xlsx', '엑셀양식 저장', [{ name: 'Excel', extensions: ['xlsx'] }]);
});

ipcMain.handle('app:choose-excel-file', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Excel', extensions: ['xlsx'] }],
  });
  return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
});





