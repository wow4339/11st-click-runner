const stateEl = document.getElementById('runner-state');
const currentProductEl = document.getElementById('current-product');
const naverStatusEl = document.getElementById('naver-status');
const excelFilePathEl = document.getElementById('excel-file-path');
const chooseFileButtonEl = document.getElementById('choose-file-button');
const prepareButtonEl = document.getElementById('prepare-button');
const startButtonEl = document.getElementById('start-button');
const stopButtonEl = document.getElementById('stop-button');
const resumeButtonEl = document.getElementById('resume-button');
const resetButtonEl = document.getElementById('reset-button');
const saveResultButtonEl = document.getElementById('save-result-button');
const saveLogButtonEl = document.getElementById('save-log-button');
const batchProgressEl = document.getElementById('batch-progress');
const itemProgressEl = document.getElementById('item-progress');
const currentNameEl = document.getElementById('current-name');
const currentPriceEl = document.getElementById('current-price');
const logOutputEl = document.getElementById('log-output');
const resumeBannerEl = document.getElementById('resume-banner');
const resumeSummaryEl = document.getElementById('resume-summary');
const clearLogEl = document.getElementById('clear-log');
const chooseOutputDirectoryEl = document.getElementById('choose-output-directory');

const searchDelayEl = document.getElementById('search-delay');
const resultLoadDelayEl = document.getElementById('result-load-delay');
const discountRateEl = document.getElementById('discount-rate');
const chromePathEl = document.getElementById('chrome-path');
const outputDirectoryEl = document.getElementById('output-directory');
const requireSellerEl = document.getElementById('require-seller');
const requirePriceEl = document.getElementById('require-price');

let selectedFilePath = '';
let loginWindowOpened = false;

function appendLog(message) {
  const stamp = new Date().toLocaleTimeString();
  logOutputEl.textContent += `[${stamp}] ${message}\n`;
  logOutputEl.scrollTop = logOutputEl.scrollHeight;
}

function setRunnerState(status, message) {
  stateEl.textContent = message || status;
  stateEl.className = `pill ${status}`;
}

function setNaverStatus(message) {
  naverStatusEl.textContent = message;
}

function readSettings() {
  return {
    searchDelayMs: Number(searchDelayEl.value || 1000),
    resultLoadDelayMs: Number(resultLoadDelayEl.value || 4000),
    discountRate: Number(discountRateEl.value || 0),
    chromeExecutablePath: chromePathEl.value.trim(),
    requireElevenStreetSeller: requireSellerEl.checked,
    requireExactPrice: requirePriceEl.checked,
    outputDirectoryPath: outputDirectoryEl.value.trim(),
  };
}

function applySettings(settings) {
  searchDelayEl.value = settings.searchDelayMs;
  resultLoadDelayEl.value = settings.resultLoadDelayMs;
  discountRateEl.value = settings.discountRate || 0;
  chromePathEl.value = settings.chromeExecutablePath || '';
  requireSellerEl.checked = settings.requireElevenStreetSeller;
  requirePriceEl.checked = settings.requireExactPrice;
  outputDirectoryEl.value = settings.outputDirectoryPath || '';
}

function renderSavedProgress(progress) {
  if (!progress) {
    resumeBannerEl.classList.add('hidden');
    resumeSummaryEl.textContent = '';
    return;
  }

  resumeBannerEl.classList.remove('hidden');
  resumeSummaryEl.textContent = `${progress.currentProductName || '상품'} / ${progress.currentRowIndex + 1}행부터 이어서 시작할 수 있습니다.`;
  if (progress.inputFilePath) {
    selectedFilePath = progress.inputFilePath;
    excelFilePathEl.value = progress.inputFilePath;
  }
}

async function boot() {
  const startup = await window.runnerApi.getStartupState();
  applySettings(startup.defaultSettings);
  renderSavedProgress(startup.savedProgress);
  if (startup.savedProgress) {
    setRunnerState(startup.savedProgress.status || 'stopped', '이어하기 가능');
  }
}

chooseFileButtonEl.addEventListener('click', async () => {
  const filePath = await window.runnerApi.chooseExcelFile();
  if (filePath) {
    selectedFilePath = filePath;
    excelFilePathEl.value = filePath;
  }
});

prepareButtonEl.addEventListener('click', async () => {
  try {
    appendLog('일반 크롬 로그인 창을 엽니다. 로그인 후 이 앱으로 돌아와 시작을 누르세요.');
    await window.runnerApi.prepareNaver({ settings: readSettings() });
    loginWindowOpened = true;
    setNaverStatus('일반 크롬 로그인 창 열림 - 로그인 후 시작 가능');
    appendLog('일반 크롬 로그인 창이 열렸습니다. 로그인 완료 후 바로 시작할 수 있습니다.');
  } catch (error) {
    appendLog(`일반 크롬 로그인 창 열기 오류: ${error.message || error}`);
    setNaverStatus('로그인 창을 열지 못했습니다');
    setRunnerState('error', '오류');
  }
});

chooseOutputDirectoryEl.addEventListener('click', async () => {
  const dir = await window.runnerApi.chooseOutputDirectory();
  if (dir) {
    outputDirectoryEl.value = dir;
  }
});

startButtonEl.addEventListener('click', async () => {
  try {
    if (!loginWindowOpened) {
      appendLog('로그인 창이 아직 열리지 않았습니다. 먼저 일반 크롬 로그인 창을 열어 주세요.');
    }

    setRunnerState('running', '실행 중');
    await window.runnerApi.start({
      filePath: selectedFilePath,
      settings: readSettings(),
    });
  } catch (error) {
    appendLog(`오류: ${error.message || error}`);
    setRunnerState('error', '오류');
  }
});

resumeButtonEl.addEventListener('click', async () => {
  try {
    if (!loginWindowOpened) {
      appendLog('로그인 창이 아직 열리지 않았습니다. 먼저 일반 크롬 로그인 창을 열어 주세요.');
    }

    setRunnerState('resuming', '재개 중');
    await window.runnerApi.resume({ settings: readSettings() });
  } catch (error) {
    appendLog(`오류: ${error.message || error}`);
    setRunnerState('error', '오류');
  }
});

saveResultButtonEl.addEventListener('click', async () => {
  try {
    const result = await window.runnerApi.saveResult({
      filePath: selectedFilePath,
      outputDirectoryPath: outputDirectoryEl.value.trim(),
    });
    appendLog(`결과 엑셀 저장 완료: ${result.outputPath}`);
  } catch (error) {
    appendLog(`결과 엑셀 저장 오류: ${error.message || error}`);
  }
});

saveLogButtonEl.addEventListener('click', async () => {
  try {
    const result = await window.runnerApi.saveLog({
      filePath: selectedFilePath,
      outputDirectoryPath: outputDirectoryEl.value.trim(),
    });
    appendLog(`로그 파일 저장 완료: ${result.outputPath}`);
  } catch (error) {
    appendLog(`로그 파일 저장 오류: ${error.message || error}`);
  }
});

stopButtonEl.addEventListener('click', async () => {
  const result = await window.runnerApi.stop();
  appendLog(result.stopped ? '중지 요청을 보냈습니다.' : '현재 실행 중인 작업이 없습니다.');
});

resetButtonEl.addEventListener('click', async () => {
  await window.runnerApi.resetProgress();
  renderSavedProgress(null);
  appendLog('저장된 진행 상태를 삭제했습니다.');
  batchProgressEl.textContent = '0 / 0';
  itemProgressEl.textContent = '0 / 0';
  currentNameEl.textContent = '-';
  currentPriceEl.textContent = '-';
  currentProductEl.textContent = '현재 상품 없음';
  setNaverStatus('일반 크롬 로그인 창을 다시 열어 주세요');
  loginWindowOpened = false;
  setRunnerState('idle', '대기 중');
});

clearLogEl.addEventListener('click', () => {
  logOutputEl.textContent = '';
});

window.runnerApi.onLog((message) => {
  appendLog(message);
});

window.runnerApi.onProgress((progress) => {
  renderSavedProgress(progress.status === 'completed' ? null : progress);
  currentNameEl.textContent = progress.currentProductName || '-';
  currentPriceEl.textContent = progress.currentPrice || '-';
});

window.runnerApi.onState((payload) => {
  setRunnerState(payload.status || 'idle', payload.message || payload.status || '대기 중');
  if (payload.status === 'completed') {
    renderSavedProgress(null);
    loginWindowOpened = false;
    setNaverStatus('작업 완료 - 저장 버튼으로 파일 저장 가능');
  }
});

window.runnerApi.onBatchProgress((payload) => {
  batchProgressEl.textContent = `${payload.current} / ${payload.total}`;
  currentProductEl.textContent = payload.productName || '현재 상품 없음';
});

window.runnerApi.onItemProgress((payload) => {
  itemProgressEl.textContent = `${payload.current} / ${payload.total}`;
});

boot().catch((error) => {
  appendLog(`초기화 실패: ${error.message || error}`);
  setRunnerState('error', '초기화 실패');
});