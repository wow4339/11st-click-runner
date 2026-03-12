const { chromium } = require('playwright');
const { readInputWorkbook } = require('./log-writer');

class StopRequestedError extends Error {
  constructor() {
    super('Stop requested');
    this.name = 'StopRequestedError';
  }
}

const NAVER_SEARCH_URL = 'https://search.shopping.naver.com/search/all?query=';
const NAVER_LOGIN_URL = 'https://nid.naver.com/nidlogin.login';
const VIEWPORT = { width: 1440, height: 1200 };
const PRODUCT_LINK_SELECTOR = 'a.product_link__aFnaq[href], a[href][data-shp-contents-id], a[href][title]';
const POPUP_KEEP_OPEN_MS = 30000;
const DEFAULTS = {
  searchDelayMs: 1000,
  resultLoadDelayMs: 4000,
  requireElevenStreetSeller: true,
  requireExactPrice: true,
  discountRate: 0,
  priceTolerance: 10,
  chromeExecutablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  outputDirectoryPath: '',
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeSettings(settings) {
  return {
    ...DEFAULTS,
    ...settings,
    searchDelayMs: Number(settings.searchDelayMs || DEFAULTS.searchDelayMs),
    resultLoadDelayMs: Number(settings.resultLoadDelayMs || DEFAULTS.resultLoadDelayMs),
    discountRate: Number(settings.discountRate || DEFAULTS.discountRate),
    priceTolerance: Number(settings.priceTolerance || DEFAULTS.priceTolerance),
    requireElevenStreetSeller: settings.requireElevenStreetSeller !== false,
    requireExactPrice: settings.requireExactPrice !== false,
  };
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
    .replace(/[\[\](){}.,/\\+\-_=~!@#$%^&*'"`:;?<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp = Array.from({ length: rows }, () => Array(cols).fill(0));

  for (let i = 0; i < rows; i += 1) dp[i][0] = i;
  for (let j = 0; j < cols; j += 1) dp[0][j] = j;

  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }

  return dp[a.length][b.length];
}

function namesMatch(inputName, candidateName) {
  const left = normalizeName(inputName);
  const right = normalizeName(candidateName);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.includes(right) || right.includes(left)) {
    const longerLength = Math.max(left.length, right.length);
    return Math.abs(left.length - right.length) / Math.max(longerLength, 1) <= 0.05;
  }

  const distance = levenshtein(left, right);
  const ratio = distance / Math.max(left.length, right.length, 1);
  return ratio <= 0.05;
}

function createFreshProgress(filePath, rows, settings) {
  return {
    inputFilePath: filePath,
    inputRows: rows,
    currentRowIndex: 0,
    currentProductName: '',
    currentPrice: '',
    results: {},
    status: 'idle',
    settingsSnapshot: settings,
    updatedAt: new Date().toISOString(),
  };
}

function isContextDestroyed(error) {
  const message = String(error && error.message ? error.message : error);
  return message.includes('Execution context was destroyed') || message.includes('Target closed');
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

  return Math.abs(expectedPrice - candidatePrice) <= settings.priceTolerance;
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

  async function safeEvaluate(page, fn, arg) {
    try {
      return await page.evaluate(fn, arg);
    } catch (error) {
      if (!isContextDestroyed(error)) {
        throw error;
      }

      await page.waitForLoadState('domcontentloaded').catch(() => {});
      await sleep(200);
      return await page.evaluate(fn, arg);
    }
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
    await page.goto(`${NAVER_SEARCH_URL}${encodedQuery}`, { waitUntil: 'domcontentloaded' });
    await sleep(800);
  }

  async function gotoNaverLogin(page) {
    const returnUrl = encodeURIComponent(NAVER_SEARCH_URL);
    await page.goto(`${NAVER_LOGIN_URL}?mode=form&url=${returnUrl}`, { waitUntil: 'domcontentloaded' });
    await sleep(800);
  }

  async function prepareNaverSession(settings) {
    const normalized = normalizeSettings(settings || {});
    await closePreparedSession();

    const browser = await chromium.launch({
      executablePath: normalized.chromeExecutablePath,
      headless: false,
      slowMo: 0,
      args: ['--incognito'],
    });
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    await gotoNaverLogin(page);

    preparedSession = {
      browser,
      context,
      page,
      settings: normalized,
    };

    return { opened: true };
  }

  async function recheckPreparedSession() {
    if (!preparedSession) {
      return { opened: false };
    }

    const page = preparedSession.page;
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    return {
      opened: true,
      url: page.url(),
    };
  }

  async function extractCandidates(page) {
    return safeEvaluate(page, ({ selector }) => {
      function compactText(value) {
        return String(value || '').replace(/\s+/g, ' ').trim();
      }

      function parseKeyValueArray(raw) {
        if (!raw) {
          return {};
        }

        try {
          const parsed = JSON.parse(raw);
          if (!Array.isArray(parsed)) {
            return {};
          }
          return parsed.reduce((acc, item) => {
            if (item && item.key) {
              acc[item.key] = item.value;
            }
            return acc;
          }, {});
        } catch (_error) {
          return {};
        }
      }

      function findCardElement(anchor) {
        let current = anchor;
        for (let depth = 0; current && depth < 8; depth += 1) {
          const text = compactText(current.innerText || current.textContent || '');
          if (text.length > 20 && (text.includes('11번가') || text.includes('원') || text.includes(anchor.title || ''))) {
            return current;
          }
          current = current.parentElement;
        }
        return anchor.parentElement || anchor;
      }

      const anchors = [...document.querySelectorAll(selector)];
      return anchors.map((anchor, anchorIndex) => {
        const card = findCardElement(anchor);
        const cardText = compactText(card && (card.innerText || card.textContent || ''));
        const details = parseKeyValueArray(anchor.getAttribute('data-shp-contents-dtl'));
        const providerDetails = parseKeyValueArray(anchor.getAttribute('data-shp-contents-provider-dtl'));
        const title = compactText(anchor.getAttribute('title') || anchor.textContent || '');
        const href = anchor.href || '';
        const dataPrice = details.price || '';
        const nearbyPrice = compactText((cardText.match(/\b[0-9][0-9,]{2,}\b/) || [])[0] || '');
        const sellerImageText = compactText([...((card && card.querySelectorAll('img[alt]')) || [])].map((img) => img.getAttribute('alt') || '').join(' '));
        const sellerText = compactText([
          cardText,
          sellerImageText,
          anchor.getAttribute('data-shp-contents-provider-id') || '',
          providerDetails.adsr_type || '',
          providerDetails.brandstore_type || '',
        ].join(' '));

        return {
          anchorIndex,
          href,
          title,
          text: compactText(anchor.textContent || ''),
          cardText,
          sellerText,
          priceText: dataPrice || nearbyPrice,
          productName: details.prod_nm || title,
        };
      });
    }, { selector: PRODUCT_LINK_SELECTOR });
  }

  function findMatchingOffer(candidates, row, settings) {
    const inputName = row.상품명;
    const comparisonPrice = computeComparisonPrice(row.가격, settings);

    for (const candidate of candidates) {
      const sellerMatches = /11번가/.test(candidate.sellerText) || /11st/.test(candidate.href);
      if (settings.requireElevenStreetSeller && !sellerMatches) {
        continue;
      }

      const candidatePrice = stripPrice(candidate.priceText || candidate.cardText);
      if (!pricesMatch(row.가격, candidatePrice, settings)) {
        continue;
      }

      const candidateName = candidate.productName || candidate.title || candidate.text;
      if (!namesMatch(inputName, candidateName)) {
        continue;
      }

      return {
        ...candidate,
        name: candidateName,
        price: candidatePrice,
        comparisonPrice,
        seller: sellerMatches ? '11번가' : '',
      };
    }

    return null;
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
        emit(callbacks, 'onLog', `새 탭 유지 시작: ${label} (30초)`);
        await sleep(POPUP_KEEP_OPEN_MS);
        if (!newPage.isClosed()) {
          await newPage.close().catch(() => {});
        }
        emit(callbacks, 'onLog', `새 탭 닫힘: ${label}`);
        await bringMainPageToFront(mainPage);
      } catch (error) {
        emit(callbacks, 'onLog', `탭 정리 오류: ${String(error.message || error)}`);
      }
    })();

    pendingPopupTasks.add(task);
    task.finally(() => pendingPopupTasks.delete(task));
  }

  async function clickOffer(page, context, candidate, settings, callbacks, pendingPopupTasks) {
    let locator = page.locator(PRODUCT_LINK_SELECTOR).nth(candidate.anchorIndex);
    let visible = await locator.isVisible().catch(() => false);

    if (!visible && candidate.href) {
      locator = page.locator(`a[href="${candidate.href}"]`).first();
      visible = await locator.isVisible().catch(() => false);
    }

    if (!visible && candidate.name) {
      locator = page.getByRole('link', { name: candidate.name, exact: true }).first();
      visible = await locator.isVisible().catch(() => false);
    }

    if (!visible) {
      return false;
    }

    await locator.evaluate((element) => {
      if (element instanceof HTMLAnchorElement) {
        element.setAttribute('target', '_blank');
        element.setAttribute('rel', 'noopener');
      }
    }).catch(() => {});

    const popupPromise = context.waitForEvent('page', { timeout: 7000 }).catch(() => null);
    const oldUrl = page.url();
    const clicked = await mouseClickLocator(page, locator, {
      clickDelayMs: Math.min(settings.searchDelayMs, 500),
      uiWaitMs: 180,
      holdControlKey: true,
    });

    if (!clicked) {
      return false;
    }

    const newPage = await popupPromise;
    if (newPage) {
      await newPage.waitForLoadState('domcontentloaded').catch(() => {});
      trackPopupAutoClose(newPage, page, callbacks, candidate.name || candidate.href || '상품 탭', pendingPopupTasks);
      await bringMainPageToFront(page);
      return true;
    }

    await sleep(1200);
    if (page.url() !== oldUrl) {
      await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
      await sleep(900);
      await bringMainPageToFront(page);
      emit(callbacks, 'onLog', '새 탭으로 열리지 않아 같은 탭 이동 후 복귀했습니다.');
      return true;
    }

    await bringMainPageToFront(page);
    emit(callbacks, 'onLog', '클릭은 시도했지만 새 탭이 열리지 않았습니다.');
    return false;
  }

  async function performSearch(page, productName, settings) {
    await gotoNaverSearch(page, productName);
    await sleep(settings.searchDelayMs);
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await sleep(settings.resultLoadDelayMs);
  }

  async function runBatchInternal({ filePath, settings: rawSettings, resumeProgress, callbacks }) {
    if (currentRun) {
      throw new Error('이미 실행 중인 작업이 있습니다.');
    }

    const settings = normalizeSettings(rawSettings || {});
    const workbookData = await readInputWorkbook(filePath);
    const rows = workbookData.rows;
    if (!rows.length) {
      throw new Error('처리할 상품 행이 없습니다.');
    }

    const canResume = Boolean(
      resumeProgress &&
      resumeProgress.inputFilePath === filePath &&
      arraysEqual(resumeProgress.inputRows, rows)
    );

    const progress = canResume
      ? { ...resumeProgress, settingsSnapshot: settings, status: 'resuming' }
      : createFreshProgress(filePath, rows, settings);
    await saveAndEmitProgress(progress, callbacks);
    emit(callbacks, 'onState', { status: canResume ? 'resuming' : 'running' });

    const controller = { stopRequested: false };
    const pendingPopupTasks = new Set();
    currentRun = controller;

    let browser;
    let context;
    let page;

    try {
      if (preparedSession && preparedSession.settings.chromeExecutablePath === settings.chromeExecutablePath) {
        browser = preparedSession.browser;
        context = preparedSession.context;
        page = preparedSession.page;
        preparedSession = null;
      } else {
        throw new Error('먼저 네이버 로그인 안내 버튼을 눌러 로그인 세션을 열어 주세요.');
      }

      for (let index = progress.currentRowIndex || 0; index < rows.length; index += 1) {
        if (controller.stopRequested) {
          throw new StopRequestedError();
        }

        const row = rows[index];
        const comparisonPrice = computeComparisonPrice(row.가격, settings);
        progress.currentRowIndex = index;
        progress.currentProductName = row.상품명;
        progress.currentPrice = comparisonPrice === null ? String(row.가격 || '') : `${row.가격} -> ${comparisonPrice}`;
        progress.status = 'running';
        await saveAndEmitProgress(progress, callbacks);
        emit(callbacks, 'onBatchProgress', { current: index + 1, total: rows.length, productName: row.상품명 });
        emit(callbacks, 'onLog', `검색 시작: ${row.상품명}`);
        if (comparisonPrice !== null) {
          emit(callbacks, 'onLog', `가격 비교 기준: 원본 ${row.가격} -> 할인적용 ${comparisonPrice} (허용오차 ${settings.priceTolerance}원)`);
        }

        let result;
        try {
          const searchQueries = buildSearchQueries(row.상품명, 3);
          let match = null;
          let sawCandidates = false;

          for (let searchIndex = 0; searchIndex < searchQueries.length; searchIndex += 1) {
            const query = searchQueries[searchIndex];
            if (searchIndex === 0) {
              emit(callbacks, 'onLog', `검색어 시도 1/${searchQueries.length}: ${query}`);
            } else {
              emit(callbacks, 'onLog', `후보군이 없어 뒤 단어를 줄여 재시도 ${searchIndex + 1}/${searchQueries.length}: ${query}`);
            }

            await performSearch(page, query, settings);
            const candidates = await extractCandidates(page);
            if (candidates.length > 0) {
              sawCandidates = true;
              emit(callbacks, 'onLog', `후보군 발견: ${candidates.length}개`);
              match = findMatchingOffer(candidates, row, settings);
              break;
            }
          }

          if (!match) {
            result = {
              결과값: '클릭실패(일치하는 상품 찾지 못함)',
            };
            emit(callbacks, 'onLog', sawCandidates ? '후보군은 있었지만 일치 상품이 없어 다음 상품으로 넘어갑니다.' : '후보군이 없어 최대 4번까지 검색했지만 찾지 못했습니다.');
          } else {
            emit(callbacks, 'onLog', `후보 발견: ${match.name} / 후보가 ${match.price || ''} / 비교가 ${match.comparisonPrice || ''}`);
            const didClick = await clickOffer(page, context, match, settings, callbacks, pendingPopupTasks);
            result = {
              결과값: didClick ? '클릭성공' : '클릭실패(일치하는 상품 찾지 못함)',
            };
          }
        } catch (error) {
          result = {
            결과값: '클릭실패(일치하는 상품 찾지 못함)',
          };
          emit(callbacks, 'onLog', `오류: ${String(error.message || error)}`);
        }

        progress.results[String(row.rowNumber)] = result;
        progress.currentRowIndex = index + 1;
        await saveAndEmitProgress(progress, callbacks);
        emit(callbacks, 'onItemProgress', { current: index + 1, total: rows.length });
        emit(callbacks, 'onLog', `${row.상품명} -> ${result.결과값}`);
      }

      if (pendingPopupTasks.size) {
        emit(callbacks, 'onLog', `열린 탭 ${pendingPopupTasks.size}개가 정리될 때까지 대기합니다.`);
        await Promise.allSettled([...pendingPopupTasks]);
      }

      progress.status = 'completed';
      await progressStore.clearProgress();
      emit(callbacks, 'onState', { status: 'completed', message: '작업 완료' });
      emit(callbacks, 'onLog', '작업이 끝났습니다. 저장 버튼으로 결과 파일과 로그 파일을 저장할 수 있습니다.');
    } catch (error) {
      if (error instanceof StopRequestedError) {
        progress.status = 'stopped';
        await saveAndEmitProgress(progress, callbacks);
        emit(callbacks, 'onState', { status: 'stopped', message: '중지됨' });
        emit(callbacks, 'onLog', '중지 요청이 반영되었습니다.');
      } else {
        progress.status = 'error';
        await saveAndEmitProgress(progress, callbacks);
        emit(callbacks, 'onState', { status: 'error', message: String(error.message || error) });
        throw error;
      }
    } finally {
      currentRun = null;
      if (browser) {
        await browser.close().catch(() => {});
      }
    }
  }

  async function runBatchFromExcel({ filePath, settings, callbacks }) {
    return runBatchInternal({ filePath, settings, callbacks });
  }

  async function resumeBatch({ filePath, settings, resumeProgress, callbacks }) {
    return runBatchInternal({ filePath, settings, resumeProgress, callbacks });
  }

  return {
    runBatchFromExcel,
    resumeBatch,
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
  };
}

module.exports = {
  createAutomationEngine,
};
