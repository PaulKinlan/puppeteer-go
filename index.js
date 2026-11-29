const puppeteer = require('puppeteer');

/**
 * Launch a Puppeteer browser, navigate to `url`, invoke `func(page, browser)`,
 * and return the result while ensuring the browser is always closed.
 *
 * @template T
 * @param {string} url - URL to open in a new page.
 * @param {(page: import('puppeteer').Page, browser: import('puppeteer').Browser) => Promise<T> | T} func - Callback executed after navigation completes.
 * @param {import('puppeteer').LaunchOptions} [options] - Optional Puppeteer launch options.
 * @returns {Promise<T>} Promise resolving to the return value of `func`.
 */
const go = async (url, func, options) => {
  if (typeof url !== 'string' || url.trim() === '') {
    throw new TypeError('Expected "url" to be a non-empty string');
  }
  if (typeof func !== 'function') {
    throw new TypeError('Expected "func" to be a function');
  }
  if (
    options !== undefined &&
    options !== null &&
    (typeof options !== 'object' || Array.isArray(options))
  ) {
    throw new TypeError('Expected "options" to be an object');
  }

  const launchOptions = options == null ? undefined : options;
  const browser = await puppeteer.launch(launchOptions);

  let data;
  let primaryError;
  let hasPrimaryError = false;

  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'networkidle2' });
    data = await func(page, browser);
  } catch (err) {
    primaryError = err;
    hasPrimaryError = true;
  } finally {
    if (browser && typeof browser.close === 'function') {
      try {
        await browser.close();
      } catch (closeErr) {
        if (!hasPrimaryError) {
          primaryError = closeErr;
          hasPrimaryError = true;
        }
      }
    }
  }

  if (hasPrimaryError) {
    throw primaryError;
  }

  return data;
};

module.exports = {
  go,
};
