const stateEl = document.getElementById('runner-state');
const currentProductEl = document.getElementById('current-product');
const naverStatusEl = document.getElementById('naver-status');
const downloadGuideButtonEl = document.getElementById('download-guide-button');
const downloadTemplateButtonEl = document.getElementById('download-template-button');
const excelFilePathEl = document.getElementById('excel-file-path');
const chooseFileButtonEl = document.getElementById('choose-file-button');
const comparisonFilePathEl = document.getElementById('comparison-file-path');
const chooseComparisonFileButtonEl = document.getElementById('choose-comparison-file-button');
const clearComparisonFileButtonEl = document.getElementById('clear-comparison-file-button');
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
const executionSummaryEl = document.getElementById('execution-summary');
const summaryTotalCountEl = document.getElementById('summary-total-count');
const summaryComparisonSkipCountEl = document.getElementById('summary-comparison-skip-count');
const summaryDuplicateSkipCountEl = document.getElementById('summary-duplicate-skip-count');
const summaryRunnableCountEl = document.getElementById('summary-runnable-count');

const targetMarketEl = document.getElementById('target-market');
const requireSellerLabelEl = document.getElementById('require-seller-label');
const searchDelayEl = document.getElementById('search-delay');
const resultLoadDelayEl = document.getElementById('result-load-delay');
const discountRateEl = document.getElementById('discount-rate');
const chromePathEl = document.getElementById('chrome-path');
const outputDirectoryEl = document.getElementById('output-directory');
const requireSellerEl = document.getElementById('require-seller');
const requirePriceEl = document.getElementById('require-price');
const checkLowestPriceEl = document.getElementById('check-lowest-price');
const discountRateWarningEl = document.getElementById('discount-rate-warning');

let selectedFilePath = '';
let selectedComparisonFilePath = '';
let loginWindowOpened = false;
let executionSummary = null;

const MARKET_LABELS = {
  '11st': '11번가',
  gmarket: 'G마켓',
  auction: '옥션',
};

function getMarketLabel(value) {
  return MARKET_LABELS[value] || MARKET_LABELS['11st'];
}

function syncRequireSellerLabel() {
  requireSellerLabelEl.textContent = `${getMarketLabel(targetMarketEl.value)} 판매처 필수`;
}

// 로그 출력 최적화
// 기존: textContent += 방식은 누적된 전체 텍스트를 매번 새로 생성 → O(n)
//        2만개 작업 후반부에는 한 줄 추가에 수백ms 걸려서 IPC 큐가 밀림
//        같은 큐로 오는 진행 카운터도 같이 밀려서 사이트 작업과 표시가 어긋남
// 개선: 텍스트 노드 직접 추가(O(1)) + 최대 2000줄 유지(DOM 작게) + 스크롤 throttle
const MAX_LOG_LINES = 2000;
let logLineCount = 0;
let scrollPending = false;

function scheduleScroll() {
  if (scrollPending) return;
  scrollPending = true;
  requestAnimationFrame(() => {
    logOutputEl.scrollTop = logOutputEl.scrollHeight;
    scrollPending = false;
  });
}

function appendLog(message) {
  const stamp = new Date().toLocaleTimeString();
  logOutputEl.appendChild(document.createTextNode(`[${stamp}] ${message}\n`));
  logLineCount += 1;

  // 오래된 로그 잘라내기 (DOM 크기 제한)
  if (logLineCount > MAX_LOG_LINES + 200) {
    const text = logOutputEl.textContent;
    const lines = text.split('\n');
    const trimmed = lines.slice(lines.length - MAX_LOG_LINES - 1).join('\n');
    logOutputEl.textContent = trimmed;
    logLineCount = MAX_LOG_LINES;
  }

  scheduleScroll();
}

function setRunnerState(status, message) {
  stateEl.textContent = message || status;
  stateEl.className = `pill ${status}`;
}

function setNaverStatus(message) {
  naverStatusEl.textContent = message;
}

function formatCount(count) {
  return new Intl.NumberFormat('ko-KR').format(Number(count || 0)) + '건';
}

function showDiscountRateWarning() {
  discountRateWarningEl.classList.remove('hidden');
}

function hideDiscountRateWarning() {
  discountRateWarningEl.classList.add('hidden');
}

function ensureDiscountRateEntered() {
  if (discountRateEl.value.trim() !== '') {
    hideDiscountRateWarning();
    return true;
  }

  showDiscountRateWarning();
  window.setTimeout(() => {
    discountRateEl.focus();
    discountRateEl.select();
  }, 0);
  return false;
}

function normalizeDiscountRateInput() {
  const sanitized = discountRateEl.value
    .replace(/[^0-9.]/g, '')
    .replace(/(\..*)\./g, '$1');

  if (discountRateEl.value !== sanitized) {
    discountRateEl.value = sanitized;
  }

  if (discountRateEl.value.trim() !== '') {
    hideDiscountRateWarning();
  }
}

function readSettings() {
  return {
    targetMarket: targetMarketEl.value || '11st',
    searchDelayMs: Number(searchDelayEl.value || 1000),
    resultLoadDelayMs: Number(resultLoadDelayEl.value || 4000),
    discountRate: Number(discountRateEl.value || 0),
    chromeExecutablePath: chromePathEl.value.trim(),
    requireTargetSeller: requireSellerEl.checked,
    requireExactPrice: requirePriceEl.checked,
    checkLowestPrice: checkLowestPriceEl.checked,
    outputDirectoryPath: outputDirectoryEl.value.trim(),
  };
}

function applySettings(settings) {
  targetMarketEl.value = settings.targetMarket || '11st';
  searchDelayEl.value = settings.searchDelayMs;
  resultLoadDelayEl.value = settings.resultLoadDelayMs;
  discountRateEl.value = settings.discountRate ?? '';
  chromePathEl.value = settings.chromeExecutablePath || '';
  requireSellerEl.checked = settings.requireTargetSeller ?? settings.requireElevenStreetSeller !== false;
  requirePriceEl.checked = settings.requireExactPrice;
  checkLowestPriceEl.checked = settings.checkLowestPrice !== false;
  outputDirectoryEl.value = settings.outputDirectoryPath || '';
  hideDiscountRateWarning();
  syncRequireSellerLabel();
}

function renderExecutionSummary(summary) {
  executionSummary = summary || null;
  if (!summary) {
    executionSummaryEl.classList.add('hidden');
    summaryTotalCountEl.textContent = formatCount(0);
    summaryComparisonSkipCountEl.textContent = formatCount(0);
    summaryDuplicateSkipCountEl.textContent = formatCount(0);
    summaryRunnableCountEl.textContent = formatCount(0);
    return;
  }

  executionSummaryEl.classList.remove('hidden');
  summaryTotalCountEl.textContent = formatCount(summary.inputTotalCount);
  summaryComparisonSkipCountEl.textContent = formatCount(summary.skippedByComparisonCount);
  summaryDuplicateSkipCountEl.textContent = formatCount(summary.skippedByDuplicateCount);
  summaryRunnableCountEl.textContent = formatCount(summary.runnableCount);
}

async function refreshExecutionPreview() {
  if (!selectedFilePath) {
    renderExecutionSummary(null);
    return;
  }

  const summary = await window.runnerApi.previewExecutionPlan({
    filePath: selectedFilePath,
    comparisonFilePath: selectedComparisonFilePath,
  });
  renderExecutionSummary(summary);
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
  selectedComparisonFilePath = progress.comparisonFilePath || '';
  comparisonFilePathEl.value = selectedComparisonFilePath;
  renderExecutionSummary(progress.executionSummary || executionSummary);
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
    await refreshExecutionPreview();
  }
});

chooseComparisonFileButtonEl.addEventListener('click', async () => {
  const filePath = await window.runnerApi.chooseExcelFile();
  if (filePath) {
    selectedComparisonFilePath = filePath;
    comparisonFilePathEl.value = filePath;
    await refreshExecutionPreview();
  }
});

clearComparisonFileButtonEl.addEventListener('click', async () => {
  selectedComparisonFilePath = '';
  comparisonFilePathEl.value = '';
  await refreshExecutionPreview();
});

prepareButtonEl.addEventListener('click', async () => {
  try {
    appendLog('네이버 로그인 창을 엽니다. 로그인 완료 후 바로 시작할 수 있습니다.');
    await window.runnerApi.prepareNaver({ settings: readSettings() });
    loginWindowOpened = true;
    setNaverStatus('네이버 로그인 창 열림 - 로그인 완료 후 시작 가능');
    appendLog('네이버 로그인 창이 열렸습니다. 로그인 완료 후 바로 시작할 수 있습니다.');
  } catch (error) {
    appendLog(`네이버 로그인 창 열기 오류: ${error.message || error}`);
    setNaverStatus('네이버 로그인 창을 열지 못했습니다.');
    setRunnerState('error', '오류');
  }
});

downloadGuideButtonEl.addEventListener('click', async () => {
  try {
    const result = await window.runnerApi.downloadGuideFile();
    if (result && result.outputPath) {
      appendLog('사용방법 저장 완료: ' + result.outputPath);
    }
  } catch (error) {
    appendLog('사용방법 저장 오류: ' + (error.message || error));
  }
});

downloadTemplateButtonEl.addEventListener('click', async () => {
  try {
    const result = await window.runnerApi.downloadTemplateFile();
    if (result && result.outputPath) {
      appendLog('엑셀양식 저장 완료: ' + result.outputPath);
    }
  } catch (error) {
    appendLog('엑셀양식 저장 오류: ' + (error.message || error));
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
    if (!selectedFilePath) {
      throw new Error('새 작업 파일을 먼저 선택해 주세요.');
    }
    if (!ensureDiscountRateEntered()) {
      return;
    }
    await refreshExecutionPreview();
    if (!loginWindowOpened && executionSummary && executionSummary.runnableCount > 0) {
      appendLog('네이버 로그인 창이 아직 열리지 않았습니다. 먼저 로그인 창을 열어 주세요.');
    }

    setRunnerState('running', '실행 중');
    await window.runnerApi.start({
      filePath: selectedFilePath,
      comparisonFilePath: selectedComparisonFilePath,
      settings: readSettings(),
    });
  } catch (error) {
    appendLog(`오류: ${error.message || error}`);
    setRunnerState('error', '오류');
  }
});

resumeButtonEl.addEventListener('click', async () => {
  try {
    if (!ensureDiscountRateEntered()) {
      return;
    }
    if (!loginWindowOpened) {
      appendLog('네이버 로그인 창이 아직 열리지 않았습니다. 먼저 로그인 창을 열어 주세요.');
    }

    setRunnerState('resuming', '재개 중');
    await window.runnerApi.resume({
      comparisonFilePath: selectedComparisonFilePath,
      settings: readSettings(),
    });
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
    appendLog(`결과 파일 저장 완료: ${result.outputPath}`);
  } catch (error) {
    appendLog(`결과 파일 저장 오류: ${error.message || error}`);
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
  setNaverStatus('네이버 로그인 창을 다시 열어 주세요.');
  loginWindowOpened = false;
  setRunnerState('idle', '대기 중');
});

clearLogEl.addEventListener('click', () => {
  logOutputEl.textContent = '';
  logLineCount = 0;
});

discountRateEl.addEventListener('input', () => {
  normalizeDiscountRateInput();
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
    setNaverStatus('작업 완료 - 저장 버튼으로 파일을 저장할 수 있습니다.');
  }
});

window.runnerApi.onBatchProgress((payload) => {
  batchProgressEl.textContent = `${payload.current} / ${payload.total}`;
  currentProductEl.textContent = payload.productName || '현재 상품 없음';
});

window.runnerApi.onItemProgress((payload) => {
  itemProgressEl.textContent = `${payload.current} / ${payload.total}`;
});

targetMarketEl.addEventListener('change', () => {
  syncRequireSellerLabel();
});

boot().catch((error) => {
  appendLog(`초기화 실패: ${error.message || error}`);
  setRunnerState('error', '초기화 실패');
});






