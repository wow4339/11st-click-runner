const { chromium } = require('playwright');
const { readInputWorkbook, buildExecutionPlan, PROCESS_STATUS_KEY, PROCESS_STATUS_EXECUTED } = require('./log-writer');

class StopRequestedError extends Error {
  constructor() {
    super('Stop requested');
    this.name = 'StopRequestedError';
  }
}

const PRODUCT_NAME_KEY = '\uC0C1\uD488\uBA85';
const PRICE_KEY = '\uAC00\uACA9';
const RESULT_VALUE_KEY = '\uACB0\uACFC\uAC12';
const LOWEST_PRICE_COMPARISON_KEY = '\uCD5C\uC800\uAC00 \uBE44\uAD50';

const RESULT_SUCCESS = '\uD074\uB9AD\uC131\uACF5';
const RESULT_FAIL = '\uD074\uB9AD\uC2E4\uD328(\uC77C\uCE58\uD558\uB294 \uC0C1\uD488\uC744 \uCC3E\uC9C0 \uBABB\uD568)';
const LOWEST_PRICE_RESULT = '\uCD5C\uC800\uAC00';
const LOWEST_PRICE_UNAVAILABLE = '\uBE44\uAD50 \uBD88\uAC00';
const LOWEST_PRICE_SIMILARITY_THRESHOLD = 0.95;
const SUMMARY_LOG_INPUT = '\uC0C8 \uD30C\uC77C';
const SUMMARY_LOG_COMPARISON = '\uAE30\uC874 \uD30C\uC77C \uAE30\uC900 \uC911\uBCF5';
const SUMMARY_LOG_DUPLICATE = '\uC0C8 \uD30C\uC77C \uB0B4\uBD80 \uC911\uBCF5';
const SUMMARY_LOG_RUNNABLE = '\uCD5C\uC885 \uC2E4\uD589 \uB300\uC0C1';

const NAVER_SEARCH_URL = 'https://search.shopping.naver.com/search/all?query=';
const NAVER_LOGIN_URL = 'https://nid.naver.com/nidlogin.login';
const VIEWPORT = { width: 1440, height: 1200 };
const PRODUCT_LINK_SELECTOR = 'a.product_link__aFnaq[href], a[href][data-shp-contents-id], a[href][title]';
const POPUP_KEEP_OPEN_MS = 30000;
const MAX_CONCURRENT_POPUPS = 6;
// progress.json 파일 저장 간격 (N개 상품마다 1회 저장)
// 매 상품마다 저장하면 결과가 쌓일수록 JSON 변환+파일쓰기가 느려짐
// 50개마다 저장하면 쓰기 횟수가 1/50로 줄어 대량 작업 시 부담 감소
// 중지/에러 시에는 간격과 무관하게 즉시 저장하므로 재개 기능에 영향 없음
// 최악의 경우 마지막 저장 이후 49개까지 재작업할 수 있음
const PROGRESS_SAVE_INTERVAL = 50;

const MARKET_CONFIGS = {
  '11st': { label: '\u0031\u0031\uBC88\uAC00', priceTolerance: 20 },
  gmarket: { label: 'G\uB9C8\uCF13', priceTolerance: 150 },
  auction: { label: '\uC625\uC158', priceTolerance: 150 },
};

const DEFAULTS = {
  targetMarket: '11st',
  searchDelayMs: 1000,
  resultLoadDelayMs: 4000,
  requireTargetSeller: true,
  requireExactPrice: true,
  discountRate: 0,
  priceTolerance: 10,
  chromeExecutablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  outputDirectoryPath: '',
  checkLowestPrice: true,
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeSettings(settings) {
  const source = settings || {};
  return {
    ...DEFAULTS,
    ...source,
    targetMarket: MARKET_CONFIGS[source.targetMarket] ? source.targetMarket : DEFAULTS.targetMarket,
    searchDelayMs: Number(source.searchDelayMs ?? DEFAULTS.searchDelayMs),
    resultLoadDelayMs: Number(source.resultLoadDelayMs ?? DEFAULTS.resultLoadDelayMs),
    discountRate: Number(source.discountRate ?? DEFAULTS.discountRate),
    priceTolerance: Number(source.priceTolerance ?? DEFAULTS.priceTolerance),
    requireTargetSeller: source.requireTargetSeller ?? source.requireElevenStreetSeller !== false,
    requireExactPrice: source.requireExactPrice !== false,
  };
}

function getMarketConfig(targetMarket) {
  return MARKET_CONFIGS[targetMarket] || MARKET_CONFIGS[DEFAULTS.targetMarket];
}

function getEffectivePriceTolerance(settings) {
  return getMarketConfig(settings && settings.targetMarket).priceTolerance;
}

function candidateMatchesTargetMarket(candidate, targetMarket) {
  if (!candidate) {
    return false;
  }

  if (targetMarket === 'gmarket') {
    return candidate.isGmarket;
  }
  if (targetMarket === 'auction') {
    return candidate.isAuction;
  }
  return candidate.isElevenStreet;
}

function arraysEqual(left, right) {
  return JSON.stringify(left || []) === JSON.stringify(right || []);
}

function stripPrice(value) {
  const numeric = String(value || '').replace(/[^0-9]/g, '');
  return numeric ? Number(numeric) : null;
}

function normalizeName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getWordSet(value) {
  return new Set(normalizeName(value).split(' ').filter(Boolean));
}

function computeWordSimilarity(leftValue, rightValue) {
  const left = getWordSet(leftValue);
  const right = getWordSet(rightValue);
  if (!left.size || !right.size) {
    return 0;
  }

  let intersection = 0;
  for (const word of left) {
    if (right.has(word)) {
      intersection += 1;
    }
  }

  return intersection / Math.max(left.size, right.size);
}

function computeComparisonPrice(originalPrice, settings) {
  const numericPrice = stripPrice(originalPrice);
  if (numericPrice === null) {
    return null;
  }

  const rate = Math.max(0, Number(settings.discountRate || 0));
  if (!rate) {
    return numericPrice;
  }

  return Math.floor(numericPrice * (1 - rate / 100));
}

function pricesMatch(rowPrice, candidatePrice, settings) {
  if (!settings.requireExactPrice) {
    return true;
  }

  const expectedPrice = computeComparisonPrice(rowPrice, settings);
  if (expectedPrice === null || candidatePrice === null) {
    return false;
  }

  return Math.abs(expectedPrice - candidatePrice) <= getEffectivePriceTolerance(settings);
}

function createFreshProgress(filePath, rows, settings, comparisonFilePath = '', executionSummary = null, initialResults = {}) {
  return {
    inputFilePath: filePath,
    comparisonFilePath,
    inputRows: rows,
    currentRowIndex: 0,
    currentProductName: '',
    currentPrice: '',
    results: { ...initialResults },
    status: 'idle',
    settingsSnapshot: settings,
    executionSummary,
    updatedAt: new Date().toISOString(),
  };
}

function buildSearchQueries(productName, maxRetries = 3) {
  const queries = [];
  let current = String(productName || '').replace(/\s+/g, ' ').trim();
  if (!current) {
    return queries;
  }

  queries.push(current);
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    const parts = current.split(' ').filter(Boolean);
    if (parts.length <= 1) {
      break;
    }
    parts.pop();
    current = parts.join(' ').trim();
    if (!current) {
      break;
    }
    queries.push(current);
  }

  return [...new Set(queries)];
}

function createAutomationEngine({ progressStore }) {
  let currentRun = null;
  let preparedSession = null;

  function emit(callbacks, type, payload) {
    const fn = callbacks && callbacks[type];
    if (typeof fn === 'function') {
      fn(payload);
    }
  }

  async function saveAndEmitProgress(progress, callbacks) {
    progress.updatedAt = new Date().toISOString();
    await progressStore.saveProgress(progress);
    emit(callbacks, 'onProgress', progress);
  }

  async function bringMainPageToFront(page) {
    await page.bringToFront().catch(() => {});
  }

  async function closePreparedSession() {
    if (preparedSession && preparedSession.browser) {
      await preparedSession.browser.close().catch(() => {});
    }
    preparedSession = null;
  }

  async function gotoNaverSearch(page, query = '') {
    const encodedQuery = encodeURIComponent(query);
    await page.goto(NAVER_SEARCH_URL + encodedQuery, { waitUntil: 'domcontentloaded' });
    await sleep(800);
  }

  async function gotoNaverLogin(page) {
    const returnUrl = encodeURIComponent(NAVER_SEARCH_URL);
    await page.goto(NAVER_LOGIN_URL + '?mode=form&url=' + returnUrl, { waitUntil: 'domcontentloaded' });
    await sleep(800);
  }

  async function prepareNaverSession(settings) {
    const normalized = normalizeSettings(settings || {});
    await closePreparedSession();

    const executablePath = normalized.chromeExecutablePath || DEFAULTS.chromeExecutablePath;
    const browser = await chromium.launch({
      executablePath,
      headless: false,
      slowMo: 0,
    });
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    await gotoNaverLogin(page);

    preparedSession = { browser, context, page, settings: normalized };
    return { opened: true };
  }

  async function recheckPreparedSession() {
    if (!preparedSession) {
      return { opened: false };
    }

    const page = preparedSession.page;
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    return { opened: true, url: page.url() };
  }

  async function extractCandidates(page) {
    return page.evaluate(({ selector }) => {
      const compactText = (value) => String(value || '').replace(/\s+/g, ' ').trim();

      const parseDetailJson = (raw) => {
        if (!raw) {
          return [];
        }
        try {
          const parsed = JSON.parse(raw);
          return Array.isArray(parsed) ? parsed : [];
        } catch (_error) {
          return [];
        }
      };

      const getDetailValue = (anchor, key) => {
        const details = parseDetailJson(anchor.getAttribute('data-shp-contents-dtl'));
        const entry = details.find((item) => item && item.key === key && item.value);
        return entry ? compactText(entry.value) : '';
      };

      const parsePrice = (scope, anchor) => {
        const detailPrice = getDetailValue(anchor, 'price');
        if (detailPrice) {
          const numeric = detailPrice.replace(/[^0-9]/g, '');
          if (numeric) {
            return Number(numeric);
          }
        }

        const priceNode = scope.querySelector('em') || scope.querySelector('[class*="price"] em') || scope.querySelector('[class*="price"]');
        const priceText = compactText(priceNode ? priceNode.textContent : scope.textContent);
        const numeric = String(priceText || '').replace(/[^0-9]/g, '');
        return numeric ? Number(numeric) : null;
      };

      const parseProductName = (anchor) => {
        return getDetailValue(anchor, 'prod_nm') || compactText(anchor.getAttribute('title') || anchor.textContent || '');
      };

      return Array.from(document.querySelectorAll(selector)).map((anchor) => {
        let scope = anchor.parentElement || anchor;
        let cursor = anchor.parentElement;
        while (cursor && cursor !== document.body) {
          const hasSellerBadge = !!cursor.querySelector('img[alt], button, [class*="mall"]');
          const hasPrice = !!cursor.querySelector('em, [class*="price"]');
          if (hasSellerBadge || hasPrice) {
            scope = cursor;
          }
          if (cursor.matches('li, [class*="product_item"], [class*="basicList_item"], [class*="product_info"]')) {
            scope = cursor;
            break;
          }
          cursor = cursor.parentElement;
        }

        const sellerImageAltText = compactText(Array.from(scope.querySelectorAll('img[alt]')).map((node) => node.getAttribute('alt') || '').join(' '));
        const sellerText = compactText(Array.from(scope.querySelectorAll('img[alt], button, span, a, div')).map((node) => node.getAttribute('alt') || node.textContent || '').join(' '));
        const productName = parseProductName(anchor);
        const isForeign = Array.from(scope.querySelectorAll('button')).some((button) => compactText(button.textContent) === '해외');
        const price = parsePrice(scope, anchor);
        const providerId = compactText(anchor.getAttribute('data-shp-contents-provider-id'));

        const normalizedSellerText = compactText(sellerText + ' ' + sellerImageAltText).toLowerCase();

        return {
          href: anchor.href,
          productName,
          sellerText,
          sellerImageAltText,
          providerId,
          isElevenStreet: sellerText.includes('11번가'),
          isGmarket: normalizedSellerText.includes('g\uB9C8\uCF13') || normalizedSellerText.includes('gmarket'),
          isAuction: normalizedSellerText.includes('옥션') || normalizedSellerText.includes('auction'),
          isForeign,
          price,
        };
      }).filter((item) => item.href && item.productName);
    }, { selector: PRODUCT_LINK_SELECTOR });
  }

  function rankCandidates(candidates, row, settings) {
    const targetName = row[PRODUCT_NAME_KEY];
    const targetPrice = computeComparisonPrice(row[PRICE_KEY], settings);

    return candidates.map((candidate) => {
      const similarity = computeWordSimilarity(targetName, candidate.productName);
      const priceDiff = targetPrice === null || candidate.price === null ? Number.POSITIVE_INFINITY : Math.abs(targetPrice - candidate.price);
      return {
        ...candidate,
        similarity,
        priceDiff,
      };
    });
  }

  function evaluateCandidate(candidate, row, settings) {
    const rejectionReasons = [];
    if (settings.requireTargetSeller && !candidateMatchesTargetMarket(candidate, settings.targetMarket)) {
      rejectionReasons.push('\uD310\uB9E4\uCC98 \uBD88\uC77C\uCE58');
    }
    if (candidate.similarity < 0.9) {
      rejectionReasons.push('\uC0C1\uD488\uBA85 \uC720\uC0AC\uB3C4 \uBD80\uC871');
    }
    if (candidate.price === null || candidate.price === undefined) {
      rejectionReasons.push('\uAC00\uACA9 \uC5C6\uC74C');
    } else if (!pricesMatch(row[PRICE_KEY], candidate.price, settings)) {
      rejectionReasons.push('\uAC00\uACA9 \uC624\uCC28 \uCD08\uACFC');
    }

    return {
      ...candidate,
      rejectionReasons,
      isMatchCandidate: rejectionReasons.length === 0,
    };
  }

  function buildCandidateDiagnostics(candidates, row, settings) {
    return rankCandidates(candidates, row, settings).map((candidate) => evaluateCandidate(candidate, row, settings));
  }

  function findMatchingOffer(candidateDiagnostics) {
    return candidateDiagnostics
      .filter((candidate) => candidate.isMatchCandidate)
      .sort((left, right) => {
        if (left.priceDiff !== right.priceDiff) {
          return left.priceDiff - right.priceDiff;
        }
        return right.similarity - left.similarity;
      })[0] || null;
  }

  function formatCandidateDebugLine(candidate, settings) {
    const marketConfig = getMarketConfig(settings.targetMarket);
    const sellerLabel = candidate.sellerImageAltText || candidate.sellerText || '\uD310\uB9E4\uCC98 \uC815\uBCF4 \uC5C6\uC74C';
    const reasons = candidate.rejectionReasons.length ? candidate.rejectionReasons.join(', ') : '\uD1B5\uACFC';
    const priceText = candidate.price == null ? LOWEST_PRICE_UNAVAILABLE : formatPrice(candidate.price);
    const priceDiffText = Number.isFinite(candidate.priceDiff) ? formatPrice(candidate.priceDiff) : LOWEST_PRICE_UNAVAILABLE;
    return [
      sellerLabel,
      priceText,
      'similarity=' + candidate.similarity.toFixed(3),
      'priceDiff=' + priceDiffText,
      'providerId=' + (candidate.providerId || '-'),
      'target=' + marketConfig.label,
      'reasons=' + reasons,
      candidate.isForeign ? '\uD574\uC678' : '\uAD6D\uB0B4',
      candidate.productName,
    ].join(' / ');
  }

  function formatPrice(value) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) {
      return '';
    }

    return new Intl.NumberFormat('ko-KR').format(Number(value)) + '\uC6D0';
  }

  function analyzeLowestPrice(candidates, matchedCandidate, row) {
    if (!matchedCandidate || matchedCandidate.price === null || matchedCandidate.price === undefined) {
      return {
        value: LOWEST_PRICE_UNAVAILABLE,
        comparableCandidates: [],
        lowestPrice: null,
        targetPrice: matchedCandidate && matchedCandidate.price != null ? matchedCandidate.price : null,
      };
    }

    const comparableCandidates = rankCandidates(candidates, row, DEFAULTS).filter((candidate) =>
      !candidate.isForeign &&
      candidate.price !== null &&
      candidate.price !== undefined &&
      candidate.similarity >= LOWEST_PRICE_SIMILARITY_THRESHOLD
    );

    if (!comparableCandidates.length) {
      return {
        value: LOWEST_PRICE_UNAVAILABLE,
        comparableCandidates,
        lowestPrice: null,
        targetPrice: matchedCandidate.price,
      };
    }

    const lowestPrice = comparableCandidates.reduce((min, candidate) => Math.min(min, candidate.price), Number.POSITIVE_INFINITY);
    if (!Number.isFinite(lowestPrice)) {
      return {
        value: LOWEST_PRICE_UNAVAILABLE,
        comparableCandidates,
        lowestPrice: null,
        targetPrice: matchedCandidate.price,
      };
    }

    if (matchedCandidate.price <= lowestPrice) {
      return {
        value: LOWEST_PRICE_RESULT,
        comparableCandidates,
        lowestPrice,
        targetPrice: matchedCandidate.price,
      };
    }

    const gap = matchedCandidate.price - lowestPrice;
    return {
      value: `\uCD5C\uC800\uAC00 \uC544\uB2D8 (\uCD5C\uC800\uAC00 ${formatPrice(lowestPrice)} / +${formatPrice(gap)})`,
      comparableCandidates,
      lowestPrice,
      targetPrice: matchedCandidate.price,
    };
  }

  async function performSearch(page, query, settings) {
    await gotoNaverSearch(page, query);
    await sleep(settings.searchDelayMs);
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await sleep(settings.resultLoadDelayMs);
  }

  async function mouseClickLocator(page, locator, options = {}) {
    const { clickDelayMs = 200, uiWaitMs = 200, holdControlKey = false } = options;
    await locator.scrollIntoViewIfNeeded().catch(() => {});
    await sleep(uiWaitMs);
    const box = await locator.boundingBox().catch(() => null);
    if (!box) {
      return false;
    }

    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    if (holdControlKey) {
      await page.keyboard.down('Control').catch(() => {});
    }

    try {
      await page.mouse.move(x, y);
      await sleep(clickDelayMs);
      await page.mouse.down();
      await sleep(clickDelayMs);
      await page.mouse.up();
      return true;
    } finally {
      if (holdControlKey) {
        await page.keyboard.up('Control').catch(() => {});
      }
    }
  }

  function trackPopupAutoClose(newPage, mainPage, callbacks, label, pendingPopupTasks) {
    const task = (async () => {
      try {
        emit(callbacks, 'onLog', 'Popup opened: ' + label + ' (holding for 30s)');
        await sleep(POPUP_KEEP_OPEN_MS);
        if (!newPage.isClosed()) {
          await newPage.close().catch(() => {});
        }
        // 닫기 실패 시 한번 더 시도
        await sleep(1000);
        if (!newPage.isClosed()) {
          emit(callbacks, 'onLog', 'Popup close retry: ' + label);
          await newPage.close().catch(() => {});
        }
        emit(callbacks, 'onLog', 'Popup closed: ' + label);
        await bringMainPageToFront(mainPage);
      } catch (error) {
        emit(callbacks, 'onLog', 'Popup auto-close error: ' + String(error.message || error));
      }
    })();

    pendingPopupTasks.add(task);
    task.finally(() => pendingPopupTasks.delete(task));
  }

  async function closeOrphanedTabs(context, mainPage, callbacks) {
    const pages = context.pages();
    const orphaned = pages.filter((p) => p !== mainPage && !p.isClosed());
    if (orphaned.length > MAX_CONCURRENT_POPUPS) {
      const toClose = orphaned.slice(0, orphaned.length - MAX_CONCURRENT_POPUPS);
      for (const p of toClose) {
        emit(callbacks, 'onLog', 'Closing orphaned tab (' + orphaned.length + ' open)');
        await p.close().catch(() => {});
      }
    }
  }

  async function clickOffer(page, context, candidate, callbacks, pendingPopupTasks) {
    await waitForPopupSlot(pendingPopupTasks, callbacks);

    let locator = null;
    if (candidate.href) {
      locator = page.locator('a[href="' + candidate.href + '"]').first();
    }
    if (!locator || !await locator.count()) {
      locator = page.locator(PRODUCT_LINK_SELECTOR).filter({ hasText: candidate.productName }).first();
    }
    if (!locator || !await locator.count()) {
      return false;
    }

    await locator.evaluate((node) => node.setAttribute('target', '_blank')).catch(() => {});
    const popupPromise = context.waitForEvent('page', { timeout: 10000 }).catch(() => null);
    const clicked = await mouseClickLocator(page, locator, { holdControlKey: true, clickDelayMs: 120, uiWaitMs: 200 });
    if (!clicked) {
      return false;
    }

    const newPage = await popupPromise;
    if (!newPage) {
      return false;
    }

    await newPage.waitForLoadState('domcontentloaded').catch(() => {});
    trackPopupAutoClose(newPage, page, callbacks, candidate.productName || 'matched item', pendingPopupTasks);
    return true;
  }

  async function runBatchInternal({ filePath, comparisonFilePath = '', settings, callbacks, resumeProgress }) {
    const normalizedSettings = normalizeSettings(settings);
    const workbookData = await readInputWorkbook(filePath);
    const sourceRows = workbookData.rows;
    const comparisonWorkbookData = comparisonFilePath ? await readInputWorkbook(comparisonFilePath) : { rows: [] };
    const executionPlan = buildExecutionPlan({
      inputRows: sourceRows,
      comparisonRows: comparisonWorkbookData.rows,
    });
    const rows = executionPlan.rowsToRun;
    const resumeRows = resumeProgress && resumeProgress.inputRows;
    const initialResults = { ...executionPlan.skippedResults };

    let progress = resumeProgress && arraysEqual(resumeRows, rows)
      ? {
          ...resumeProgress,
          inputRows: rows,
          comparisonFilePath,
          settingsSnapshot: normalizedSettings,
          executionSummary: executionPlan.summary,
          results: {
            ...initialResults,
            ...(resumeProgress.results || {}),
          },
        }
      : createFreshProgress(filePath, rows, normalizedSettings, comparisonFilePath, executionPlan.summary, initialResults);

    const controller = { stopRequested: false };
    currentRun = controller;
    emit(callbacks, 'onState', { status: 'running', message: '\uC2E4\uD589 \uC911' });
    emit(callbacks, 'onProgress', progress);

    let browser;
    let context;
    let page;    const pendingPopupTasks = new Set();

    emit(callbacks, 'onLog', SUMMARY_LOG_INPUT + ' ' + String(executionPlan.summary.inputTotalCount) + '건 읽음');
    emit(callbacks, 'onLog', SUMMARY_LOG_COMPARISON + ' ' + String(executionPlan.summary.skippedByComparisonCount) + '건 제외');
    if (executionPlan.summary.skippedByDuplicateCount) {
      emit(callbacks, 'onLog', SUMMARY_LOG_DUPLICATE + ' ' + String(executionPlan.summary.skippedByDuplicateCount) + '건 제외');
    }
    emit(callbacks, 'onLog', SUMMARY_LOG_RUNNABLE + ' ' + String(executionPlan.summary.runnableCount) + '건');

    try {
      if (!rows.length) {
        progress.status = 'completed';
        progress.currentRowIndex = 0;
        progress.currentProductName = '';
        progress.currentPrice = '';
        await progressStore.clearProgress();
        emit(callbacks, 'onBatchProgress', { current: 0, total: 0, productName: '' });
        emit(callbacks, 'onItemProgress', { current: 0, total: 0 });
        emit(callbacks, 'onState', { status: 'completed', message: '새로 실행할 상품이 없습니다.' });
        emit(callbacks, 'onProgress', progress);
        return;
      }
      if (preparedSession) {
        browser = preparedSession.browser;
        context = preparedSession.context;
        page = preparedSession.page;
        preparedSession = null;
      } else {
        throw new Error('\uC77C\uBC18 \uD06C\uB86C \uB85C\uADF8\uC778 \uCC3D\uC744 \uBA3C\uC800 \uC5F4\uC5B4 \uC8FC\uC138\uC694.');
      }

      for (let index = progress.currentRowIndex || 0; index < rows.length; index += 1) {
        if (controller.stopRequested) {
          throw new StopRequestedError();
        }

        await closeOrphanedTabs(context, page, callbacks);

        const row = rows[index];
        const productName = row[PRODUCT_NAME_KEY] || '';
        const comparisonPrice = computeComparisonPrice(row[PRICE_KEY], normalizedSettings);

        progress.currentRowIndex = index;
        progress.currentProductName = productName;
        progress.currentPrice = comparisonPrice === null ? String(row[PRICE_KEY] || '') : String(row[PRICE_KEY]) + ' -> ' + String(comparisonPrice);
        progress.status = 'running';
        await saveAndEmitProgress(progress, callbacks);
        emit(callbacks, 'onBatchProgress', { current: index + 1, total: rows.length, productName });
        emit(callbacks, 'onLog', 'Processing: ' + productName);

        let result = {
          [RESULT_VALUE_KEY]: RESULT_FAIL,
          [LOWEST_PRICE_COMPARISON_KEY]: LOWEST_PRICE_UNAVAILABLE,
          [PROCESS_STATUS_KEY]: PROCESS_STATUS_EXECUTED,
        };

        try {
          const targetMarketConfig = getMarketConfig(normalizedSettings.targetMarket);
          const searchQueries = buildSearchQueries(productName, 3);
          let comparedCandidates = [];
          let match = null;

          for (let searchIndex = 0; searchIndex < searchQueries.length; searchIndex += 1) {
            const query = searchQueries[searchIndex];
            emit(callbacks, 'onLog', 'Search ' + (searchIndex + 1) + '/' + searchQueries.length + ': ' + query);
            await performSearch(page, query, normalizedSettings);
            const candidates = await extractCandidates(page);
            if (!candidates.length) {
              continue;
            }

            comparedCandidates = buildCandidateDiagnostics(candidates, row, normalizedSettings);
            const targetMarketCount = comparedCandidates.filter((candidate) => candidateMatchesTargetMarket(candidate, normalizedSettings.targetMarket)).length;
            emit(callbacks, 'onLog', 'Candidates found: ' + candidates.length + ' / ' + targetMarketConfig.label + ' candidates: ' + targetMarketCount + ' / tolerance: ' + getEffectivePriceTolerance(normalizedSettings) + '\uC6D0');
            match = findMatchingOffer(comparedCandidates);
            if (match) {
              break;
            }
          }

          if (match) {
            if (normalizedSettings.checkLowestPrice !== false) {
              const lowestPriceAnalysis = analyzeLowestPrice(comparedCandidates, match, row);
              result[LOWEST_PRICE_COMPARISON_KEY] = lowestPriceAnalysis.value;
              emit(callbacks, 'onLog', 'Lowest price candidates: ' + String(lowestPriceAnalysis.comparableCandidates.length));
              emit(
                callbacks,
                'onLog',
                'Matched price: ' + (lowestPriceAnalysis.targetPrice == null ? LOWEST_PRICE_UNAVAILABLE : formatPrice(lowestPriceAnalysis.targetPrice))
              );
              emit(
                callbacks,
                'onLog',
                'Page lowest price: ' + (lowestPriceAnalysis.lowestPrice == null ? LOWEST_PRICE_UNAVAILABLE : formatPrice(lowestPriceAnalysis.lowestPrice))
              );
              emit(callbacks, 'onLog', 'Lowest price result: ' + lowestPriceAnalysis.value);
            }

            const didClick = await clickOffer(page, context, match, callbacks, pendingPopupTasks);
            result = {
              ...result,
              [RESULT_VALUE_KEY]: didClick ? RESULT_SUCCESS : RESULT_FAIL,
            };
            emit(callbacks, 'onLog', 'Matched ' + targetMarketConfig.label + ' item: ' + match.productName + ' / ' + String(match.price || '') + ' / similarity=' + String(match.similarity));
          } else {
            emit(callbacks, 'onLog', 'No matching ' + targetMarketConfig.label + ' item found.');
            comparedCandidates
              .slice()
              .sort((left, right) => {
                if (left.priceDiff !== right.priceDiff) {
                  return left.priceDiff - right.priceDiff;
                }
                return right.similarity - left.similarity;
              })
              .slice(0, 3)
              .forEach((candidate, candidateIndex) => {
                emit(callbacks, 'onLog', 'Candidate review ' + (candidateIndex + 1) + ': ' + formatCandidateDebugLine(candidate, normalizedSettings));
              });
          }
        } catch (error) {
          emit(callbacks, 'onLog', 'Row error: ' + String(error.message || error));
        }

        progress.results[String(row.rowNumber)] = result;
        progress.currentRowIndex = index + 1;
        if ((index + 1) % PROGRESS_SAVE_INTERVAL === 0 || index + 1 === rows.length) {
          await saveAndEmitProgress(progress, callbacks);
        } else {
          emit(callbacks, 'onProgress', progress);
        }
        emit(callbacks, 'onItemProgress', { current: index + 1, total: rows.length });
        emit(callbacks, 'onLog', productName + ' -> ' + result[RESULT_VALUE_KEY]);
      }

      if (pendingPopupTasks.size) {
        emit(callbacks, 'onLog', 'Waiting for remaining popup tabs to close: ' + pendingPopupTasks.size);
        await Promise.allSettled([...pendingPopupTasks]);
      }

      progress.status = 'completed';
      await progressStore.clearProgress();
      emit(callbacks, 'onState', { status: 'completed', message: '\uC791\uC5C5 \uC644\uB8CC' });
      emit(callbacks, 'onProgress', progress);
    } catch (error) {
      if (error instanceof StopRequestedError) {
        progress.status = 'stopped';
        await saveAndEmitProgress(progress, callbacks);
        emit(callbacks, 'onState', { status: 'stopped', message: '\uC911\uC9C0\uB428' });
      } else {
        progress.status = 'error';
        await saveAndEmitProgress(progress, callbacks);
        emit(callbacks, 'onState', { status: 'error', message: String(error.message || error) });
        throw error;
      }
    } finally {
      currentRun = null;
      if (browser && !browser.isConnected()) {
        preparedSession = null;
      } else if (browser && context && page) {
        preparedSession = { browser, context, page, settings: normalizedSettings };
      }
    }
  }

  return {
    prepareNaverSession,
    recheckPreparedSession,
    stopBatch: () => {
      if (currentRun) {
        currentRun.stopRequested = true;
        return true;
      }
      return false;
    },
    loadProgress: progressStore.loadProgress,
    clearProgress: progressStore.clearProgress,
    runBatchFromExcel: ({ filePath, comparisonFilePath, settings, callbacks }) => runBatchInternal({ filePath, comparisonFilePath, settings, callbacks, resumeProgress: null }),
    resumeBatch: ({ filePath, comparisonFilePath, settings, resumeProgress, callbacks }) => runBatchInternal({ filePath, comparisonFilePath, settings, callbacks, resumeProgress }),
  };
}

module.exports = {
  createAutomationEngine,
};

