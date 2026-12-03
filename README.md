Puppeteer Go
============

Just a simple API to script puppeteer, all it does is load a URL and then let you run a function against the page once it has loaded. 

That is all.

Usage
-----

1. Install

`npm i puppeteer-go`

2. Include

`const {go} = require('puppeteer-go');`

3. Use

``` JavaScript
/*
 page - the Page instance returned from puppeteer
 browser - the Browser instance returned from puppeteer
 options - optional LaunchOptions / ConnectOptions plus:
   - browserWSEndpoint: ws:// or wss:// DevTools endpoint to attach to
   - browserURL: http:// or https:// DevTools endpoint to attach to
   - waitUntil: Puppeteer waitUntil value (default: 'networkidle2')
   - defaultArgs: set false to opt out of default launch flags
*/
const callback = async (page, browser) => { ... };

const result = await go(url, callback, options);
```

`go` returns a Promise resolving to the value returned by `callback`. When launching a new browser, it merges `--mute-audio`, `--use-mock-keychain`, and `--password-store=basic` into `args` by default (opt out with `defaultArgs: false`) and closes the browser when done. When attaching via `browserWSEndpoint` or `browserURL`, it opens a new page, closes only that page, and calls `browser.disconnect()` without closing your running browser.

### Options

- `waitUntil`: `'load' | 'domcontentloaded' | 'networkidle0' | 'networkidle2'` or an array of those events (default `'networkidle2'`). Forwarded to `page.goto()` and not passed to `puppeteer.launch()`/`puppeteer.connect()`.
- `browserWSEndpoint` / `browserURL`: Attach to an existing Chrome instance via `puppeteer.connect()` (mutually exclusive).
- `defaultArgs`: Defaults to `true` on launch; set to `false` to skip merging `--mute-audio`, `--use-mock-keychain`, and `--password-store=basic`.

### Connect to a hosted browser

`browserWSEndpoint` can also be a hosted browser-level `wss://` URL. Keep the full path and query string unchanged, and read the credential-bearing URL from the environment rather than committing it:

```JavaScript
const {go} = require('puppeteer-go');

const title = await go('https://example.com', async (page) => page.title(), {
  browserWSEndpoint: process.env.BROWSER_WS_ENDPOINT,
  waitUntil: 'domcontentloaded'
});
```

The [Cloudbrowser connection guide](https://cloudbrowser.tv/docs/connections) shows how to obtain this kind of endpoint from a hosted Chrome instance. `puppeteer-go` closes the page it created and disconnects, leaving the hosted browser running.

Requirements
------------

- Node.js `>=18` (required by Puppeteer `^24.12.0`)

Why does this exist?
--------------------

I like building little scripts to automate actions on the web with puppeteer but I kept forgetting the stanza to start a session, browser to a page ... that and my fingers kept getting tired.

Examples
--------

1. Screen shotting elements on a page

```JavaScript
const {go} = require('puppeteer-go');

go('https://paul.kinlan.me', async (page) => {
    const elements = await page.$$("h1");
    let count = 0;
    for(let element of elements) {
      try {
        await element.screenshot({ path: `${count++}.png`});
      } catch (err) {
        console.log(count, err);
      }
    }
});
```
