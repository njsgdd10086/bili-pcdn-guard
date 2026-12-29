/*
 * Bili PCDN Guard - service worker.
 *
 * The three numbers below the status card are lifetime totals across all
 * Bilibili pages. Pages report only increments (deltas); this worker serializes
 * read-modify-write operations so two tabs finishing a playurl at the same time
 * cannot overwrite each other's contribution.
 */
'use strict';

const BiliPcdnGuardTotals = (() => {
  const COUNTER_KEYS = Object.freeze([
    'optimizedStreams',
    'pcdnRemoved',
    'fallbackStreams',
  ]);
  const DEFAULT_TOTALS = Object.freeze({
    optimizedStreams: 0,
    pcdnRemoved: 0,
    fallbackStreams: 0,
    updatedAt: 0,
  });

  function asCount(value) {
    const count = Number(value);
    if (!Number.isFinite(count) || count <= 0) {
      return 0;
    }
    return Math.floor(count);
  }

  function normalizeTotals(raw) {
    const totals = Object.assign({}, DEFAULT_TOTALS);
    if (raw && typeof raw === 'object') {
      for (const key of COUNTER_KEYS) {
        totals[key] = asCount(raw[key]);
      }
      const updatedAt = Number(raw.updatedAt);
      totals.updatedAt = Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0;
    }
    return totals;
  }

  function addDelta(rawTotals, rawDelta) {
    const totals = normalizeTotals(rawTotals);
    let changed = false;
    for (const key of COUNTER_KEYS) {
      const increment = asCount(rawDelta && rawDelta[key]);
      if (increment > 0) {
        totals[key] += increment;
        changed = true;
      }
    }
    if (changed) {
      totals.updatedAt = Date.now();
    }
    return { totals, changed };
  }

  return Object.freeze({
    COUNTER_KEYS,
    DEFAULT_TOTALS,
    asCount,
    normalizeTotals,
    addDelta,
  });
})();

if (typeof module === 'object' && module.exports) {
  module.exports = BiliPcdnGuardTotals;
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  (() => {
    let writeQueue = Promise.resolve();

    function isBilibiliSender(sender) {
      if (!sender) {
        return false;
      }
      const url = sender.url || (sender.tab && sender.tab.url) || '';
      try {
        const host = new URL(url).hostname.toLowerCase();
        return host === 'www.bilibili.com' || host === 'player.bilibili.com';
      } catch (_error) {
        return false;
      }
    }

    async function accumulate(rawDelta) {
      const stored = await chrome.storage.local.get('totals');
      const merged = BiliPcdnGuardTotals.addDelta(stored.totals, rawDelta);
      if (merged.changed) {
        await chrome.storage.local.set({ totals: merged.totals });
      }
      return merged.totals;
    }

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!message || message.type !== 'BILI_GUARD_ACCUMULATE') {
        return undefined;
      }
      if (!isBilibiliSender(sender)) {
        return undefined;
      }

      const rawDelta = message.delta && typeof message.delta === 'object' ? message.delta : {};
      const hasPositiveDelta = BiliPcdnGuardTotals.COUNTER_KEYS.some(
        (key) => BiliPcdnGuardTotals.asCount(rawDelta[key]) > 0,
      );
      if (!hasPositiveDelta) {
        sendResponse({ ok: true, skipped: true });
        return undefined;
      }

      writeQueue = writeQueue
        .then(() => accumulate(rawDelta))
        .then((totals) => {
          try {
            sendResponse({ ok: true, totals });
          } catch (_error) {
            // The page may have navigated away before the response arrived.
          }
        })
        .catch((error) => {
          try {
            sendResponse({ ok: false, error: String(error) });
          } catch (_error) {
            // The message port is already gone.
          }
        });
      return true;
    });
  })();
}
