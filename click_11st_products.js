const { chromium } = require('playwright');

const STORE_URL =
  'https://shop.11st.co.kr/stores/1187859?pdpPrdNo=9043522727&deliveryType=01';
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const VIEWPORT = { width: 1440, height: 1200 };
const CLICK_DELAY_MS = 250;
const UI_WAIT_MS = 1200;
const NAV_WAIT_MS = 2500;
const FAST_CLICK_DELAY_MS = 10;
const FAST_UI_WAIT_MS = 20;
const FAST_EXPAND_WAIT_MS = 120;
const FAST_SCROLL_WAIT_MS = 60;
const OPEN_IN_NEW_TAB = true;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isContextDestroyed(error) {
  const message = String(error && error.message ? error.message : error);
  return message.includes('Execution context was destroyed') || message.includes('Target closed');
}

async function safeEvaluate(page, fn, arg) {
  try {
    return await page.evaluate(fn, arg);
  } catch (error) {
    if (!isContextDestroyed(error)) {
      throw error;
    }

    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await sleep(FAST_EXPAND_WAIT_MS);
    return await page.evaluate(fn, arg);
  }
}

async function blockHeavyResources(page) {
  await page.route('**/*', async (route) => {
    const type = route.request().resourceType();

    if (type === 'image' || type === 'media' || type === 'font') {
      await route.abort();
      return;
    }

    await route.continue();
  });
}

async function fastDomClickByText(page, regexSource) {
  return safeEvaluate(page, (source) => {
    const regex = new RegExp(source);
    const candidates = document.querySelectorAll('button, a, div[role="button"], span[role="button"]');

    for (const el of candidates) {
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!regex.test(text)) continue;

      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      const visible = rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      if (!visible) continue;

      el.click();
      return text;
    }

    return null;
  }, regexSource);
}

async function scrollNearBottom(page, waitMs = FAST_SCROLL_WAIT_MS) {
  await safeEvaluate(page, () => {
    const target = Math.max(0, document.documentElement.scrollHeight - window.innerHeight * 1.2);
    window.scrollTo(0, target);
  });
  await sleep(waitMs);
}

async function scrollDownFast(page, waitMs = FAST_SCROLL_WAIT_MS) {
  await safeEvaluate(page, () => {
    window.scrollBy(0, Math.floor(window.innerHeight * 1.2));
  });
  await sleep(waitMs);
}

async function mouseClickLocator(page, locator, options = {}) {
  const {
    modifiers = [],
    uiWaitMs = UI_WAIT_MS,
    clickDelayMs = CLICK_DELAY_MS,
  } = options;

  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await sleep(uiWaitMs);

  const box = await locator.boundingBox().catch(() => null);
  if (!box) {
    return false;
  }

  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;

  for (const key of modifiers) {
    await page.keyboard.down(key);
  }

  try {
    await page.mouse.move(x, y);
    await sleep(clickDelayMs);
    await page.mouse.down();
    await sleep(clickDelayMs);
    await page.mouse.up();
  } finally {
    for (const key of [...modifiers].reverse()) {
      await page.keyboard.up(key).catch(() => {});
    }
  }

  return true;
}

async function closeExtraPages(context, mainPage) {
  const pages = context.pages();

  for (const currentPage of pages) {
    if (currentPage === mainPage || currentPage.isClosed()) {
      continue;
    }

    await currentPage.close().catch(() => {});
  }

  await mainPage.bringToFront().catch(() => {});
}

async function clickInitialAllProductsButton(page) {
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    const clickedText = await fastDomClickByText(page, '전체\\s*상품\\s*보기|전체상품보기');

    if (clickedText) {
      console.log(`[init] clicked ${clickedText} on attempt ${attempt}`);
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      await sleep(FAST_EXPAND_WAIT_MS);
      return true;
    }

    await scrollDownFast(page, FAST_EXPAND_WAIT_MS);
  }

  console.log('[init] 전체상품보기 button not found, continuing');
  return false;
}

async function expandAllProducts(page) {
  let moreClicks = 0;
  let noButtonLoops = 0;

  while (noButtonLoops < 14) {
    await scrollNearBottom(page, FAST_SCROLL_WAIT_MS);

    const clickedText = await fastDomClickByText(page, '더보기|더 보기|상품 더보기|더 많은 상품');

    if (clickedText) {
      moreClicks += 1;
      noButtonLoops = 0;
      console.log(`[more] clicked ${moreClicks} times`);
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      await sleep(FAST_EXPAND_WAIT_MS);
      continue;
    }

    noButtonLoops += 1;
    await scrollDownFast(page, FAST_SCROLL_WAIT_MS);
  }

  await safeEvaluate(page, () => window.scrollTo(0, 0));
  await sleep(300);
  return moreClicks;
}

async function collectProductUrls(page) {
  return safeEvaluate(page, () => {
    const urls = [...document.querySelectorAll('a[href]')]
      .map((element) => element.href)
      .filter((href) => href && href.includes('11st.co.kr') && /\/products?\//.test(href));

    return [...new Set(urls)];
  });
}

async function waitForNewPage(context, timeoutMs) {
  return context.waitForEvent('page', { timeout: timeoutMs }).catch(() => null);
}

async function clickProduct(page, context, href, index, total) {
  await closeExtraPages(context, page);

  const locator = page.locator(`a[href="${href}"]`).first();
  const visible = await locator.isVisible().catch(() => false);

  if (!visible) {
    console.log(`[${index}/${total}] not visible, skipped: ${href}`);
    return;
  }

  console.log(`[${index}/${total}] trying click: ${href}`);

  const popupPromise = waitForNewPage(context, 5000);
  const oldUrl = page.url();

  const clickOptions = OPEN_IN_NEW_TAB
    ? { modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] }
    : {};

  const clicked = await mouseClickLocator(page, locator, clickOptions);
  if (!clicked) {
    console.log(`[${index}/${total}] no bounding box, skipped`);
    return;
  }

  const newPage = await popupPromise;

  if (newPage) {
    await newPage.waitForLoadState('domcontentloaded').catch(() => {});
    await sleep(400);
    console.log(`[${index}/${total}] opened in new tab`);
    await closeExtraPages(context, page);
    await sleep(250);
    return;
  }

  await sleep(900);

  if (page.url() !== oldUrl) {
    console.log(`[${index}/${total}] same-tab navigation detected, going back`);
    await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await sleep(NAV_WAIT_MS);
    await closeExtraPages(context, page);
    return;
  }

  await closeExtraPages(context, page);
  console.log(`[${index}/${total}] click finished but navigation was not confirmed`);
}

async function main() {
  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: false,
    slowMo: 150,
  });

  const context = await browser.newContext({
    viewport: VIEWPORT,
  });

  const page = await context.newPage();
  await blockHeavyResources(page);

  await page.goto(STORE_URL, { waitUntil: 'domcontentloaded' });
  await sleep(600);

  console.log('store page loaded');

  await clickInitialAllProductsButton(page);
  await expandAllProducts(page);

  const productUrls = await collectProductUrls(page);
  console.log(`products found: ${productUrls.length}`);

  for (let i = 0; i < productUrls.length; i += 1) {
    await clickProduct(page, context, productUrls[i], i + 1, productUrls.length);
  }

  await closeExtraPages(context, page);
  console.log('all products processed');
  console.log('browser stays open. press Ctrl+C in terminal to stop the script.');
}

main().catch((error) => {
  console.error('runtime error:', error);
  process.exit(1);
});
