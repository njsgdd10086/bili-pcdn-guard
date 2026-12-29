'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { URLS, makeMixedPayload, assertSafeRewrite } = require('./helpers.cjs');

const ROOT = path.resolve(__dirname, '..');
const coreSource = fs.readFileSync(path.join(ROOT, 'src', 'core.js'), 'utf8');
const pageSource = fs.readFileSync(path.join(ROOT, 'src', 'page.js'), 'utf8');

function createEnv(options = {}) {
  // A real document gets a fresh XMLHttpRequest prototype. Create one class per
  // environment too: page.js patches that prototype, and tests must not let
  // one environment's patched methods leak into the next environment.
  class FakeXHR {
    constructor() {
      this.readyState = 0;
      this.responseType = '';
      this._text = '';
      this._json = null;
      this._payload = null;
      this.onreadystatechange = null;
      this.onload = null;
    }

    open(method, url) {
      this._method = method;
      this._requestUrl = String(url);
      this.readyState = 1;
    }

    send() {
      const payload = this._payload;
      this._text = JSON.stringify(payload);
      this._json = JSON.parse(this._text);
      this.readyState = 4;
      if (typeof this.onreadystatechange === 'function') {
        this.onreadystatechange.call(this);
      }
      if (typeof this.onload === 'function') {
        this.onload.call(this);
      }
    }

    get responseText() {
      if (this.responseType === 'json') {
        throw new Error('InvalidStateError');
      }
      return this._text;
    }

    get response() {
      if (this.responseType === 'json') {
        return this._json;
      }
      return this._text;
    }
  }

  const pageMessages = [];
  const messageHandlers = [];
  const fetchCalls = [];
  let localFlag = options.localDisabled ? '0' : null;
  let nextPayload = options.payload || makeMixedPayload();
  let nextRaw = null;

  function makeResponse(body, url) {
    const response = new Response(body, {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-encoding': 'identity',
        'content-length': '999',
      },
    });
    try {
      Object.defineProperty(response, 'url', { value: url, configurable: true });
    } catch (_error) {
      // Node's Response is not required to allow shadowing `url`.
    }
    return response;
  }

  async function mockFetch(input) {
    const url = typeof input === 'string' ? input : input.url;
    fetchCalls.push(url);
    if (nextRaw !== null) {
      return new Response(nextRaw, { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    return makeResponse(JSON.stringify(nextPayload), url);
  }

  const sandbox = {
    console,
    URL,
    URLSearchParams,
    Response,
    Headers,
    DOMException,
    setTimeout,
    clearTimeout,
    fetch: mockFetch,
    XMLHttpRequest: FakeXHR,
    localStorage: {
      getItem(key) {
        return key === 'bili-pcdn-guard:enabled' ? localFlag : null;
      },
      setItem(key, value) {
        if (key === 'bili-pcdn-guard:enabled') {
          localFlag = String(value);
        }
      },
    },
    addEventListener(type, handler) {
      if (type === 'message') {
        messageHandlers.push(handler);
      }
    },
    postMessage(message) {
      pageMessages.push(message);
    },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext('window = globalThis;', context);
  vm.runInContext(coreSource, context, { filename: 'src/core.js' });
  vm.runInContext(pageSource, context, { filename: 'src/page.js' });
  const windowObject = vm.runInContext('window', context);

  return {
    context,
    window: windowObject,
    pageMessages,
    fetchCalls,
    setNextPayload(payload) {
      nextPayload = payload;
      nextRaw = null;
    },
    setNextRaw(raw) {
      nextRaw = raw;
    },
    sendControl(message) {
      const event = {
        source: windowObject,
        data: { source: 'bili-pcdn-guard:control', ...message },
      };
      for (const handler of messageHandlers) {
        handler(event);
      }
    },
    lastStats() {
      const messages = pageMessages.filter((message) => (
        message && message.source === 'bili-pcdn-guard:page' && message.type === 'STATS'
      ));
      return messages.length
        ? JSON.parse(JSON.stringify(messages[messages.length - 1].stats))
        : null;
    },
  };
}

test('fetch wrapper rewrites playurl JSON, keeps fallback audio, and fixes response headers', async () => {
  const env = createEnv();
  assert.ok(env.pageMessages.some((message) => message.type === 'READY'));

  const target = 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1test&cid=1&fnval=16';
  const response = await env.window.fetch(target, { credentials: 'include' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(response.headers.get('content-encoding'), null);
  assert.equal(response.headers.get('content-length'), null);
  assert.equal(response.url, target);
  assertSafeRewrite(await response.json());
  assert.deepEqual(env.fetchCalls, [target]);

  assert.deepEqual(env.lastStats(), {
    responses: 1,
    streams: 3,
    cleanStreams: 0,
    optimizedStreams: 2,
    fallbackStreams: 1,
    pcdnRemoved: 4,
    pcdnKept: 2,
  });
});

test('fetch wrapper ignores unrelated endpoints and malformed bodies', async () => {
  const env = createEnv();

  const untouchedUrl = 'https://api.bilibili.com/x/web-interface/view?bvid=BV1test';
  const untouched = await env.window.fetch(untouchedUrl);
  const untouchedBody = await untouched.json();
  assert.equal(untouchedBody.data.dash.video[0].baseUrl, URLS.pcdnMcdnVideo);
  assert.equal(env.lastStats(), null);

  env.setNextPayload(makeMixedPayload());
  await env.window.fetch('https://api.bilibili.com/x/player/playurl?bvid=BV1test');
  const statsBefore = env.lastStats();
  assert.equal(statsBefore.responses, 1);

  env.setNextRaw('not-json-at-all');
  const bad = await env.window.fetch('https://api.bilibili.com/x/player/playurl?bvid=BV1test&bad=1');
  assert.equal(await bad.text(), 'not-json-at-all');
  assert.deepEqual(env.lastStats(), statsBefore);
});

test('a successful switch is deterministic and does not mutate caller options', async () => {
  const env = createEnv();
  const options = { method: 'GET', headers: { Accept: 'application/json' } };
  const originalOptions = structuredClone(options);
  const response = await env.window.fetch(
    'https://api.bilibili.com/x/player/playurl?bvid=BV1test',
    options,
  );
  assertSafeRewrite(await response.json());
  assert.deepEqual(options, originalOptions);
});

test('control messages disable rewriting and re-enable it without reloading', async () => {
  const env = createEnv();
  const target = 'https://api.bilibili.com/x/player/playurl?bvid=BV1test';

  env.sendControl({ type: 'SET_ENABLED', enabled: false });
  const disabled = await env.window.fetch(target);
  const disabledBody = await disabled.json();
  assert.equal(disabledBody.data.dash.video[0].baseUrl, URLS.pcdnMcdnVideo);
  assert.equal(env.lastStats(), null);

  env.sendControl({ type: 'PING' });
  const ready = env.pageMessages.filter((message) => message.type === 'READY').at(-1);
  assert.equal(ready.enabled, false);

  env.sendControl({ type: 'SET_ENABLED', enabled: true });
  env.setNextPayload(makeMixedPayload());
  const enabled = await env.window.fetch(target);
  assertSafeRewrite(await enabled.json());
  assert.equal(env.lastStats().responses, 1);
});

test('localStorage off flag also starts the page handler disabled', async () => {
  const env = createEnv({ localDisabled: true });
  const response = await env.window.fetch('https://api.bilibili.com/x/player/playurl?bvid=BV1test');
  const body = await response.json();
  assert.equal(body.data.dash.video[0].baseUrl, URLS.pcdnMcdnVideo);
  assert.equal(env.lastStats(), null);
});

test('inline window.__playinfo__ assignment is rewritten in place', () => {
  const env = createEnv();
  const payload = makeMixedPayload();
  env.window.__playinfo__ = payload;

  assert.equal(env.window.__playinfo__, payload);
  assertSafeRewrite(payload);
  assert.equal(env.lastStats().responses, 1);
  assert.equal(env.lastStats().optimizedStreams, 2);
  assert.equal(env.lastStats().fallbackStreams, 1);
  assert.equal(env.lastStats().pcdnRemoved, 4);
});

test('inline window.__playinfo__ is left untouched when disabled', () => {
  const env = createEnv({ localDisabled: true });
  const payload = makeMixedPayload();
  env.window.__playinfo__ = payload;

  assert.equal(env.window.__playinfo__, payload);
  assert.equal(payload.data.dash.video[0].baseUrl, URLS.pcdnMcdnVideo);
  assert.equal(env.lastStats(), null);
});

test('XHR text response is rewritten lazily before the page handler reads it', () => {
  const env = createEnv();
  const xhr = new env.window.XMLHttpRequest();
  xhr.open('GET', 'https://api.bilibili.com/x/player/playurl?bvid=BV1test&cid=1');
  xhr._payload = makeMixedPayload();
  let seen = null;
  xhr.onreadystatechange = function onReadyStateChange() {
    if (this.readyState === 4) {
      seen = JSON.parse(this.responseText);
    }
  };
  xhr.send();

  assertSafeRewrite(seen);
  assert.equal(env.pageMessages.filter((message) => message.type === 'STATS').length, 1);
  assert.equal(env.lastStats().optimizedStreams, 2);
  assert.equal(env.lastStats().fallbackStreams, 1);
});

test('XHR JSON response type is supported and unrelated XHR stays untouched', () => {
  const env = createEnv();

  const jsonXhr = new env.window.XMLHttpRequest();
  jsonXhr.open('GET', 'https://api.bilibili.com/pgc/player/web/playurl?ep_id=1');
  jsonXhr.responseType = 'json';
  jsonXhr._payload = makeMixedPayload();
  let seenJson = null;
  jsonXhr.onload = function onLoad() {
    seenJson = this.response;
  };
  jsonXhr.send();
  assertSafeRewrite(seenJson);
  assert.equal(env.lastStats().responses, 1);

  const unrelated = new env.window.XMLHttpRequest();
  unrelated.open('GET', 'https://api.bilibili.com/x/web-interface/view?bvid=BV1test');
  unrelated._payload = makeMixedPayload();
  let seenUnrelated = null;
  unrelated.onload = function onLoad() {
    seenUnrelated = JSON.parse(this.responseText);
  };
  unrelated.send();
  assert.equal(seenUnrelated.data.dash.video[0].baseUrl, URLS.pcdnMcdnVideo);
  assert.equal(env.lastStats().responses, 1);
});

test('XHR is also left untouched while disabled', () => {
  const env = createEnv();
  env.sendControl({ type: 'SET_ENABLED', enabled: false });
  const xhr = new env.window.XMLHttpRequest();
  xhr.open('GET', 'https://api.bilibili.com/x/player/playurl?bvid=BV1test');
  xhr._payload = makeMixedPayload();
  let seen = null;
  xhr.onload = function onLoad() {
    seen = JSON.parse(this.responseText);
  };
  xhr.send();
  assert.equal(seen.data.dash.video[0].baseUrl, URLS.pcdnMcdnVideo);
  assert.equal(env.lastStats(), null);
});
