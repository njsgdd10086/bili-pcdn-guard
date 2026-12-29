'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const BACKGROUND = path.resolve(__dirname, '..', 'src', 'background.js');
const totalsApi = require(BACKGROUND);

test('totals normalization discards invalid values and keeps positive integers', () => {
  assert.equal(totalsApi.asCount('7.9'), 7);
  assert.equal(totalsApi.asCount(-3), 0);
  assert.equal(totalsApi.asCount('not-a-number'), 0);
  assert.equal(totalsApi.asCount(undefined), 0);

  const normalized = totalsApi.normalizeTotals({
    optimizedStreams: '12.8',
    pcdnRemoved: -4,
    fallbackStreams: 'nope',
    updatedAt: '12345',
    ignored: 999,
  });
  assert.deepEqual(normalized, {
    optimizedStreams: 12,
    pcdnRemoved: 0,
    fallbackStreams: 0,
    updatedAt: 12345,
  });
  assert.equal('ignored' in normalized, false);
});

test('addDelta adds all three counters without mutating its input or defaults', () => {
  const input = {
    optimizedStreams: 4,
    pcdnRemoved: 9,
    fallbackStreams: 1,
    updatedAt: 100,
  };
  const before = structuredClone(input);
  const merged = totalsApi.addDelta(input, {
    optimizedStreams: 2,
    pcdnRemoved: 5,
    fallbackStreams: 3,
  });
  assert.equal(merged.changed, true);
  assert.equal(merged.totals.optimizedStreams, 6);
  assert.equal(merged.totals.pcdnRemoved, 14);
  assert.equal(merged.totals.fallbackStreams, 4);
  assert.ok(merged.totals.updatedAt > 100);
  assert.deepEqual(input, before);
  assert.equal(merged.totals.updatedAt > 0, true);
  assert.equal(totalsApi.DEFAULT_TOTALS.optimizedStreams, 0);
  assert.equal(Object.isFrozen(totalsApi.DEFAULT_TOTALS), true);
});

function createWorkerHarness(initialStore = {}) {
  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const store = clone(initialStore);
  let listener = null;
  global.chrome = {
    runtime: {
      onMessage: {
        addListener(fn) {
          listener = fn;
        },
      },
    },
    storage: {
      local: {
        async get(key) {
          await new Promise((resolve) => setTimeout(resolve, 3));
          if (typeof key === 'string') {
            return { [key]: clone(store[key]) };
          }
          return clone(store);
        },
        async set(values) {
          await new Promise((resolve) => setTimeout(resolve, 3));
          Object.assign(store, clone(values));
        },
      },
    },
  };
  delete require.cache[require.resolve(BACKGROUND)];
  require(BACKGROUND);
  return {
    store,
    get listener() {
      return listener;
    },
    send(message, sender) {
      return new Promise((resolve) => {
        let responded = false;
        const returned = listener(message, sender, (response) => {
          responded = true;
          resolve(response);
        });
        if (returned !== true && !responded) {
          resolve({ noResponse: true, returned });
        }
      });
    },
  };
}

test('service worker serializes concurrent tab deltas into persistent totals', async () => {
  const previousChrome = global.chrome;
  const harness = createWorkerHarness({
    totals: { optimizedStreams: 10, pcdnRemoved: 20, fallbackStreams: 1, updatedAt: 5 },
  });
  try {
    const senderA = { id: 'self', url: 'https://www.bilibili.com/video/BV1one' };
    const senderB = { id: 'self', url: 'https://www.bilibili.com/video/BV1two' };
    const results = await Promise.all([
      harness.send({
        type: 'BILI_GUARD_ACCUMULATE',
        delta: { optimizedStreams: 4, pcdnRemoved: 10, fallbackStreams: 1 },
      }, senderA),
      harness.send({
        type: 'BILI_GUARD_ACCUMULATE',
        delta: { optimizedStreams: 6, pcdnRemoved: 7, fallbackStreams: 2 },
      }, senderB),
    ]);
    assert.equal(results.every((result) => result.ok === true), true);
    assert.deepEqual(
      {
        optimizedStreams: harness.store.totals.optimizedStreams,
        pcdnRemoved: harness.store.totals.pcdnRemoved,
        fallbackStreams: harness.store.totals.fallbackStreams,
      },
      { optimizedStreams: 20, pcdnRemoved: 37, fallbackStreams: 4 },
    );
    assert.ok(harness.store.totals.updatedAt > 5);

    // A later delta (a new page or browser session) continues from storage.
    const later = await harness.send({
      type: 'BILI_GUARD_ACCUMULATE',
      delta: { optimizedStreams: 1, pcdnRemoved: 2, fallbackStreams: 0 },
    }, senderA);
    assert.equal(later.ok, true);
    assert.deepEqual(
      {
        optimizedStreams: harness.store.totals.optimizedStreams,
        pcdnRemoved: harness.store.totals.pcdnRemoved,
        fallbackStreams: harness.store.totals.fallbackStreams,
      },
      { optimizedStreams: 21, pcdnRemoved: 39, fallbackStreams: 4 },
    );
  } finally {
    global.chrome = previousChrome;
    delete require.cache[require.resolve(BACKGROUND)];
  }
});

test('service worker ignores non-Bilibili senders and no-op messages', async () => {
  const previousChrome = global.chrome;
  const harness = createWorkerHarness();
  try {
    assert.equal(harness.listener({
      type: 'BILI_GUARD_ACCUMULATE',
      delta: { optimizedStreams: 5 },
    }, { url: 'https://evil.example/video' }, () => {}), undefined);
    assert.equal(harness.store.totals, undefined);

    const skipped = await harness.send({
      type: 'BILI_GUARD_ACCUMULATE',
      delta: { optimizedStreams: 0, pcdnRemoved: -2, fallbackStreams: 'bad' },
    }, { url: 'https://player.bilibili.com/player.html?bvid=BV1test' });
    assert.deepEqual(skipped, { ok: true, skipped: true });
    assert.equal(harness.store.totals, undefined);

    assert.equal(harness.listener({ type: 'SOMETHING_ELSE' }, {}, () => {}), undefined);
  } finally {
    global.chrome = previousChrome;
    delete require.cache[require.resolve(BACKGROUND)];
  }
});
