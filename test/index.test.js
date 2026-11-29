const test = require('node:test');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { go } = require('../index.js');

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
  };

  return { browser, page, calls };
}

test('go launches browser, navigates with networkidle2, runs async callback, closes browser, and returns data', async (t) => {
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
    { step: 'launch', opts: undefined },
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

test('go forwards launch options without mutation and normalizes null options to undefined', async (t) => {
  const receivedOptions = [];
  t.mock.method(puppeteer, 'launch', async (opts) => {
    receivedOptions.push(opts);
    return createMockBrowser().browser;
  });

  const userOptions = { headless: false, args: ['--no-sandbox'] };
  const snapshot = structuredClone(userOptions);

  await go('https://example.com', async () => 'a', userOptions);
  await go('https://example.com', async () => 'b', null);

  assert.deepEqual(userOptions, snapshot);
  assert.equal(receivedOptions[0], userOptions);
  assert.equal(receivedOptions[1], undefined);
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

test('go rejects with TypeError on invalid arguments without launching puppeteer', async (t) => {
  const launchMock = t.mock.method(puppeteer, 'launch', async () => {
    throw new Error('launch must not be called');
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
  ];

  for (const invoke of invalidCalls) {
    await assert.rejects(invoke, TypeError);
  }

  assert.equal(launchMock.mock.callCount(), 0);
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
