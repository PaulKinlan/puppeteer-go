const puppeteer = require('puppeteer');

const DEFAULT_LAUNCH_ARGS = [
  '--mute-audio',
  '--use-mock-keychain',
  '--password-store=basic',
];

const VALID_WAIT_UNTIL = new Set([
  'load',
  'domcontentloaded',
  'networkidle0',
  'networkidle2',
]);

const WS_PROTOCOLS = new Set(['ws:', 'wss:']);
const HTTP_PROTOCOLS = new Set(['http:', 'https:']);

function validateEndpointUrl(value, optionName, allowedProtocols) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`Expected "options.${optionName}" to be a non-empty URL string`);
  }
  const trimmed = value.trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new TypeError(`Expected "options.${optionName}" to be a valid URL`);
  }
  if (!allowedProtocols.has(parsed.protocol)) {
    const allowed = Array.from(allowedProtocols).join(', ');
    throw new TypeError(`Expected "options.${optionName}" protocol to be one of: ${allowed}`);
  }
  return trimmed;
}

function validateWaitUntil(waitUntil) {
  if (waitUntil === undefined) {
    return 'networkidle2';
  }
  if (typeof waitUntil === 'string') {
    if (!VALID_WAIT_UNTIL.has(waitUntil)) {
      throw new TypeError(
        `Expected "options.waitUntil" to be one of: ${Array.from(VALID_WAIT_UNTIL).join(', ')}`
      );
    }
    return waitUntil;
  }
  if (
    Array.isArray(waitUntil) &&
    waitUntil.length > 0 &&
    waitUntil.every((event) => typeof event === 'string' && VALID_WAIT_UNTIL.has(event))
  ) {
    return [...waitUntil];
  }
  throw new TypeError(
    `Expected "options.waitUntil" to be one of: ${Array.from(VALID_WAIT_UNTIL).join(', ')}`
  );
}

function mergeLaunchArgs(userArgs, includeDefaults) {
  if (
    userArgs !== undefined &&
    (!Array.isArray(userArgs) || userArgs.some((arg) => typeof arg !== 'string'))
  ) {
    throw new TypeError('Expected "options.args" to be an array of strings');
  }

  const merged = [];
  const seenExact = new Set();
  const seenKeys = new Set();

  if (userArgs) {
    for (const arg of userArgs) {
      if (!seenExact.has(arg)) {
        seenExact.add(arg);
        merged.push(arg);
      }
      seenKeys.add(arg.split('=')[0]);
    }
  }

  if (includeDefaults) {
    for (const defaultArg of DEFAULT_LAUNCH_ARGS) {
      const key = defaultArg.split('=')[0];
      if (!seenKeys.has(key) && !seenExact.has(defaultArg)) {
        seenExact.add(defaultArg);
        seenKeys.add(key);
        merged.push(defaultArg);
      }
    }
  }

  return merged;
}

/**
 * Launch a Puppeteer browser (or attach to an existing one via `browserWSEndpoint`
 * or `browserURL`), navigate to `url`, invoke `func(page, browser)`, and return
 * the result while ensuring proper cleanup (closing the browser on launch, or
 * closing only the created page and disconnecting on attach).
 *
 * @template T
 * @param {string} url - URL to open in a new page.
 * @param {(page: import('puppeteer').Page, browser: import('puppeteer').Browser) => Promise<T> | T} func - Callback executed after navigation completes.
 * @param {import('puppeteer').LaunchOptions & import('puppeteer').ConnectOptions & { waitUntil?: import('puppeteer').PuppeteerLifeCycleEvent | import('puppeteer').PuppeteerLifeCycleEvent[], defaultArgs?: boolean }} [options] - Optional Puppeteer launch/connect and navigation options.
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

  const opts = options == null ? {} : options;
  const hasWsEndpoint = opts.browserWSEndpoint !== undefined;
  const hasBrowserUrl = opts.browserURL !== undefined;

  if (hasWsEndpoint && hasBrowserUrl) {
    throw new TypeError('Options "browserWSEndpoint" and "browserURL" cannot both be set');
  }
  if (opts.defaultArgs !== undefined && typeof opts.defaultArgs !== 'boolean') {
    throw new TypeError('Expected "options.defaultArgs" to be a boolean');
  }

  const waitUntil = validateWaitUntil(opts.waitUntil);
  const includeDefaultArgs = opts.defaultArgs !== false;

  const isAttached = hasWsEndpoint || hasBrowserUrl;
  let browser;

  if (isAttached) {
    const {
      waitUntil: _waitUntil,
      defaultArgs: _defaultArgs,
      browserWSEndpoint,
      browserURL,
      ...restConnectOptions
    } = opts;
    const connectOptions = { ...restConnectOptions };
    if (hasWsEndpoint) {
      connectOptions.browserWSEndpoint = validateEndpointUrl(
        browserWSEndpoint,
        'browserWSEndpoint',
        WS_PROTOCOLS
      );
    } else {
      connectOptions.browserURL = validateEndpointUrl(
        browserURL,
        'browserURL',
        HTTP_PROTOCOLS
      );
    }
    browser = await puppeteer.connect(connectOptions);
  } else {
    const {
      waitUntil: _waitUntil,
      defaultArgs: _defaultArgs,
      args: userArgs,
      ...restLaunchOptions
    } = opts;
    const launchOptions = { ...restLaunchOptions };
    const mergedArgs = mergeLaunchArgs(userArgs, includeDefaultArgs);
    if (mergedArgs.length > 0) {
      launchOptions.args = mergedArgs;
    }
    browser = await puppeteer.launch(Object.keys(launchOptions).length > 0 ? launchOptions : undefined);
  }

  let page;
  let data;
  let primaryError;
  let hasPrimaryError = false;

  try {
    page = await browser.newPage();
    await page.goto(url, { waitUntil });
    data = await func(page, browser);
  } catch (err) {
    primaryError = err;
    hasPrimaryError = true;
  } finally {
    if (isAttached) {
      if (page && typeof page.close === 'function') {
        try {
          await page.close();
        } catch (closeErr) {
          if (!hasPrimaryError) {
            primaryError = closeErr;
            hasPrimaryError = true;
          }
        }
      }
      if (browser && typeof browser.disconnect === 'function') {
        try {
          await browser.disconnect();
        } catch (disconnectErr) {
          if (!hasPrimaryError) {
            primaryError = disconnectErr;
            hasPrimaryError = true;
          }
        }
      }
    } else if (browser && typeof browser.close === 'function') {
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
  DEFAULT_LAUNCH_ARGS,
};
