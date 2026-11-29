const test = require('node:test');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { go, DEFAULT_LAUNCH_ARGS } = require('../index.js');

/**
 * Create a mock browser/page pair and record lifecycle calls for assertions.
 */
function createMockBrowser(overrides = {}) {
  const calls = [];
  const page = {
    async goto(url, gotoOptions) {
      calls.push({ step: 'goto', url, gotoOptions });
      if (overrides.onGoto) {
        return overrides.onGoto(url, gotoOptions);
      }
      return null;
    },
    async close() {
      calls.push({ step: 'page.close' });
      if (overrides.onPageClose) {
        return overrides.onPageClose();
      }
    },
  };

  const browser = {
    async newPage() {
      calls.push({ step: 'newPage' });
      if (overrides.onNewPage) {
        return overrides.onNewPage();
      }
      return page;
    },
    async close() {
      calls.push({ step: 'close' });
      if (overrides.onClose) {
        return overrides.onClose();
      }
    },
    async disconnect() {
      calls.push({ step: 'disconnect' });
      if (overrides.onDisconnect) {
        return overrides.onDisconnect();
      }
    },
  };

  return { browser, page, calls };
}

test('go launches browser with safe default args, navigates with networkidle2, runs async callback, closes browser, and returns data', async (t) => {
  const { browser, page, calls } = createMockBrowser();
  const launchMock = t.mock.method(puppeteer, 'launch', async (opts) => {
    calls.push({ step: 'launch', opts });
    return browser;
  });

  const result = await go('https://example.com', async (receivedPage, receivedBrowser) => {
    assert.equal(receivedPage, page);
    assert.equal(receivedBrowser, browser);
    calls.push({ step: 'callback' });
    return { title: 'Example Domain' };
  });

  assert.deepEqual(result, { title: 'Example Domain' });
  assert.equal(launchMock.mock.callCount(), 1);
  assert.deepEqual(calls, [
    { step: 'launch', opts: { args: DEFAULT_LAUNCH_ARGS } },
    { step: 'newPage' },
    { step: 'goto', url: 'https://example.com', gotoOptions: { waitUntil: 'networkidle2' } },
    { step: 'callback' },
    { step: 'close' },
  ]);
});

test('go supports synchronous callbacks', async (t) => {
  const { browser } = createMockBrowser();
  t.mock.method(puppeteer, 'launch', async () => browser);

  const result = await go('https://example.com', () => 42);
  assert.equal(result, 42);
});

test('go merges safe launch args without mutating caller options, deduplicates, and supports defaultArgs opt-out', async (t) => {
  const receivedOptions = [];
  t.mock.method(puppeteer, 'launch', async (opts) => {
    receivedOptions.push(opts);
    return createMockBrowser().browser;
  });

  const userOptions = {
    headless: false,
    args: ['--no-sandbox', '--mute-audio', '--no-sandbox', '--password-store=gnome-libsecret'],
  };
  const snapshot = structuredClone(userOptions);

  await go('https://example.com', async () => 'a', userOptions);
  await go('https://example.com', async () => 'b', null);
  await go('https://example.com', async () => 'c', { defaultArgs: false });
  await go('https://example.com', async () => 'd', {
    defaultArgs: false,
    headless: true,
    args: ['--no-sandbox'],
  });

  assert.deepEqual(userOptions, snapshot);
  assert.deepEqual(receivedOptions[0], {
    headless: false,
    args: [
      '--no-sandbox',
      '--mute-audio',
      '--password-store=gnome-libsecret',
      '--use-mock-keychain',
    ],
  });
  assert.deepEqual(receivedOptions[1], { args: DEFAULT_LAUNCH_ARGS });
  assert.equal(receivedOptions[2], undefined);
  assert.deepEqual(receivedOptions[3], {
    headless: true,
    args: ['--no-sandbox'],
  });
});

test('go forwards waitUntil to page.goto and strips it from launch and connect options', async (t) => {
  const launchOpts = [];
  const connectOpts = [];
  const launchMock = createMockBrowser();
  const connectMock = createMockBrowser();

  t.mock.method(puppeteer, 'launch', async (opts) => {
    launchOpts.push(opts);
    return launchMock.browser;
  });
  t.mock.method(puppeteer, 'connect', async (opts) => {
    connectOpts.push(opts);
    return connectMock.browser;
  });

  await go('https://example.com/a', async () => 'ok', { waitUntil: 'load' });
  await go('https://example.com/b', async () => 'ok', {
    browserURL: 'http://127.0.0.1:9222',
    waitUntil: ['domcontentloaded', 'networkidle0'],
  });

  assert.equal('waitUntil' in launchOpts[0], false);
  assert.equal('waitUntil' in connectOpts[0], false);
  assert.deepEqual(
    launchMock.calls.find((c) => c.step === 'goto').gotoOptions,
    { waitUntil: 'load' }
  );
  assert.deepEqual(
    connectMock.calls.find((c) => c.step === 'goto').gotoOptions,
    { waitUntil: ['domcontentloaded', 'networkidle0'] }
  );
});

test('go attaches via browserWSEndpoint or browserURL, closes only created page, and disconnects without closing browser', async (t) => {
  const wsMock = createMockBrowser();
  const urlMock = createMockBrowser();
  const connectCalls = [];

  const launchMock = t.mock.method(puppeteer, 'launch', async () => {
    throw new Error('launch must not be called when attaching');
  });
  let idx = 0;
  t.mock.method(puppeteer, 'connect', async (opts) => {
    connectCalls.push(opts);
    return idx++ === 0 ? wsMock.browser : urlMock.browser;
  });

  const wsResult = await go(
    'https://example.com/ws',
    async (page, browser) => {
      assert.equal(page, wsMock.page);
      assert.equal(browser, wsMock.browser);
      return 'ws-ok';
    },
    {
      browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/123',
      defaultViewport: null,
    }
  );

  const urlResult = await go(
    'https://example.com/http',
    async () => 'url-ok',
    {
      browserURL: 'http://127.0.0.1:9222',
      slowMo: 10,
    }
  );

  assert.equal(launchMock.mock.callCount(), 0);
  assert.equal(wsResult, 'ws-ok');
  assert.equal(urlResult, 'url-ok');
  assert.deepEqual(connectCalls, [
    {
      browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/123',
      defaultViewport: null,
    },
    {
      browserURL: 'http://127.0.0.1:9222',
      slowMo: 10,
    },
  ]);
  assert.deepEqual(wsMock.calls, [
    { step: 'newPage' },
    { step: 'goto', url: 'https://example.com/ws', gotoOptions: { waitUntil: 'networkidle2' } },
    { step: 'page.close' },
    { step: 'disconnect' },
  ]);
  assert.deepEqual(urlMock.calls, [
    { step: 'newPage' },
    { step: 'goto', url: 'https://example.com/http', gotoOptions: { waitUntil: 'networkidle2' } },
    { step: 'page.close' },
    { step: 'disconnect' },
  ]);
});

test('go attached cleanup closes page and disconnects on errors without calling browser.close', async (t) => {
  const navErr = new Error('nav failed');
  const pageCloseErr = new Error('page close failed');
  const disconnectErr = new Error('disconnect failed');

  const navFail = createMockBrowser({
    onGoto: async () => {
      throw navErr;
    },
    onPageClose: async () => {
      throw pageCloseErr;
    },
  });
  const pageCloseFailOnly = createMockBrowser({
    onPageClose: async () => {
      throw pageCloseErr;
    },
  });
  const disconnectFailOnly = createMockBrowser({
    onDisconnect: async () => {
      throw disconnectErr;
    },
  });

  const mocks = [navFail.browser, pageCloseFailOnly.browser, disconnectFailOnly.browser];
  let idx = 0;
  t.mock.method(puppeteer, 'connect', async () => mocks[idx++]);

  await assert.rejects(
    () =>
      go('https://example.com', async () => 'never', {
        browserURL: 'http://127.0.0.1:9222',
      }),
    (err) => err === navErr
  );
  assert.deepEqual(navFail.calls.map((c) => c.step), [
    'newPage',
    'goto',
    'page.close',
    'disconnect',
  ]);

  await assert.rejects(
    () =>
      go('https://example.com', async () => 'ok', {
        browserURL: 'http://127.0.0.1:9222',
      }),
    (err) => err === pageCloseErr
  );
  assert.deepEqual(pageCloseFailOnly.calls.map((c) => c.step), [
    'newPage',
    'goto',
    'page.close',
    'disconnect',
  ]);

  await assert.rejects(
    () =>
      go('https://example.com', async () => 'ok', {
        browserURL: 'http://127.0.0.1:9222',
      }),
    (err) => err === disconnectErr
  );
  assert.deepEqual(disconnectFailOnly.calls.map((c) => c.step), [
    'newPage',
    'goto',
    'page.close',
    'disconnect',
  ]);
});

test('go closes browser when browser.newPage rejects', async (t) => {
  const newPageErr = new Error('failed to open page');
  const { browser, calls } = createMockBrowser({
    onNewPage: async () => {
      throw newPageErr;
    },
  });
  t.mock.method(puppeteer, 'launch', async () => browser);

  let callbackCalled = false;
  await assert.rejects(
    () =>
      go('https://example.com', async () => {
        callbackCalled = true;
      }),
    (err) => err === newPageErr
  );

  assert.equal(callbackCalled, false);
  assert.deepEqual(calls, [{ step: 'newPage' }, { step: 'close' }]);
});

test('go closes browser and skips callback when page.goto rejects', async (t) => {
  const navErr = new Error('net::ERR_NAME_NOT_RESOLVED');
  const { browser, calls } = createMockBrowser({
    onGoto: async () => {
      throw navErr;
    },
  });
  t.mock.method(puppeteer, 'launch', async () => browser);

  let callbackCalled = false;
  await assert.rejects(
    () =>
      go('https://nonexistent.invalid', async () => {
        callbackCalled = true;
      }),
    (err) => err === navErr
  );

  assert.equal(callbackCalled, false);
  assert.deepEqual(calls, [
    { step: 'newPage' },
    {
      step: 'goto',
      url: 'https://nonexistent.invalid',
      gotoOptions: { waitUntil: 'networkidle2' },
    },
    { step: 'close' },
  ]);
});

test('go closes browser when callback throws synchronously or rejects asynchronously', async (t) => {
  const syncErr = new Error('sync failure');
  const syncMock = createMockBrowser();
  const asyncErr = new Error('async failure');
  const asyncMock = createMockBrowser();

  let callIndex = 0;
  t.mock.method(puppeteer, 'launch', async () => {
    return callIndex++ === 0 ? syncMock.browser : asyncMock.browser;
  });

  await assert.rejects(
    () =>
      go('https://example.com', () => {
        throw syncErr;
      }),
    (err) => err === syncErr
  );
  assert.equal(
    syncMock.calls.filter((c) => c.step === 'close').length,
    1
  );

  await assert.rejects(
    () =>
      go('https://example.com', async () => {
        throw asyncErr;
      }),
    (err) => err === asyncErr
  );
  assert.equal(
    asyncMock.calls.filter((c) => c.step === 'close').length,
    1
  );
});

test('go preserves primary error if browser.close also throws, and propagates close error when body succeeds', async (t) => {
  const callbackErr = new Error('callback exploded');
  const closeErr = new Error('close failed');

  const bothFail = createMockBrowser({
    onClose: async () => {
      throw closeErr;
    },
  });
  const onlyCloseFails = createMockBrowser({
    onClose: async () => {
      throw closeErr;
    },
  });

  let idx = 0;
  t.mock.method(puppeteer, 'launch', async () => {
    return idx++ === 0 ? bothFail.browser : onlyCloseFails.browser;
  });

  await assert.rejects(
    () =>
      go('https://example.com', async () => {
        throw callbackErr;
      }),
    (err) => err === callbackErr
  );

  await assert.rejects(
    () => go('https://example.com', async () => 'ok'),
    (err) => err === closeErr
  );
});

test('go propagates puppeteer.launch failures', async (t) => {
  const launchErr = new Error('Could not find Chrome');
  t.mock.method(puppeteer, 'launch', async () => {
    throw launchErr;
  });

  await assert.rejects(
    () => go('https://example.com', async () => 'never'),
    (err) => err === launchErr
  );
});

test('go rejects with TypeError on invalid arguments and options without launching or connecting', async (t) => {
  const launchMock = t.mock.method(puppeteer, 'launch', async () => {
    throw new Error('launch must not be called');
  });
  const connectMock = t.mock.method(puppeteer, 'connect', async () => {
    throw new Error('connect must not be called');
  });

  const invalidCalls = [
    () => go(),
    () => go(undefined, () => {}),
    () => go(null, () => {}),
    () => go('', () => {}),
    () => go('   ', () => {}),
    () => go(123, () => {}),
    () => go('https://example.com'),
    () => go('https://example.com', null),
    () => go('https://example.com', 'not a function'),
    () => go('https://example.com', () => {}, 'invalid-options'),
    () => go('https://example.com', () => {}, 42),
    () => go('https://example.com', () => {}, ['bad']),
    () => go('https://example.com', () => {}, { waitUntil: 'networkidle1' }),
    () => go('https://example.com', () => {}, { waitUntil: [] }),
    () => go('https://example.com', () => {}, { waitUntil: ['load', 'bogus'] }),
    () => go('https://example.com', () => {}, { waitUntil: 123 }),
    () => go('https://example.com', () => {}, { args: '--no-sandbox' }),
    () => go('https://example.com', () => {}, { args: [123] }),
    () => go('https://example.com', () => {}, { defaultArgs: 'no' }),
    () => go('https://example.com', () => {}, {
      browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/1',
      browserURL: 'http://127.0.0.1:9222',
    }),
    () => go('https://example.com', () => {}, { browserWSEndpoint: 'http://127.0.0.1:9222' }),
    () => go('https://example.com', () => {}, { browserWSEndpoint: '' }),
    () => go('https://example.com', () => {}, { browserURL: 'ws://127.0.0.1:9222' }),
    () => go('https://example.com', () => {}, { browserURL: 'not-a-url' }),
  ];

  for (const invoke of invalidCalls) {
    await assert.rejects(invoke, TypeError);
  }

  assert.equal(launchMock.mock.callCount(), 0);
  assert.equal(connectMock.mock.callCount(), 0);
});

test('go handles callback closing the browser itself when close is idempotent', async (t) => {
  const { browser, calls } = createMockBrowser();
  t.mock.method(puppeteer, 'launch', async () => browser);

  const result = await go('https://example.com', async (_page, b) => {
    await b.close();
    return 'closed-early';
  });

  assert.equal(result, 'closed-early');
  assert.equal(calls.filter((c) => c.step === 'close').length, 2);
});

test('module supports ESM named import', async () => {
  const mod = await import('../index.js');
  assert.equal(typeof mod.go, 'function');
  assert.equal(mod.go, go);
});
