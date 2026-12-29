/*
 * Bili PCDN Guard - isolated-world bridge.
 *
 * The rewriting logic runs in the page's MAIN world so it can see the player's
 * fetch/XHR responses. This small bridge lets the popup read the current status,
 * controls the enabled flag, and mirrors that flag to localStorage so a page
 * reload applies a previously chosen "off" setting immediately.
 */
(function installBiliPcdnGuardBridge() {
  'use strict';

  const PAGE_SOURCE = 'bili-pcdn-guard:page';
  const CONTROL_SOURCE = 'bili-pcdn-guard:control';
  const ENABLED_STORAGE_KEY = 'bili-pcdn-guard:enabled';
  const VIDEO_PATH = /^\/(?:video\/|bangumi\/play\/|cheese\/play\/|list\/|medialist\/play\/|festival\/|watchlater(?:\/|$))/;
  const COUNTED_KEYS = ['optimizedStreams', 'pcdnRemoved', 'fallbackStreams'];

  let enabled = true;
  let stats = null;
  let pageReady = false;
  const reportedCounts = {
    optimizedStreams: 0,
    pcdnRemoved: 0,
    fallbackStreams: 0,
  };

  function isVideoPage(href) {
    try {
      const url = new URL(href);
      const host = url.hostname.toLowerCase();
      if (host === 'player.bilibili.com') {
        return true;
      }
      if (host !== 'bilibili.com' && !host.endsWith('.bilibili.com')) {
        return false;
      }
      return VIDEO_PATH.test(url.pathname);
    } catch (_error) {
      return false;
    }
  }

  function sendToPage(message) {
    try {
      window.postMessage(Object.assign({ source: CONTROL_SOURCE }, message), '*');
    } catch (_error) {
      // The top document should always accept postMessage.
    }
  }

  function mirrorEnabledFlag() {
    try {
      window.localStorage.setItem(ENABLED_STORAGE_KEY, enabled ? '1' : '0');
    } catch (_error) {
      // localStorage can be unavailable in privacy/sandboxed contexts.
    }
  }

  function syncEnabled() {
    mirrorEnabledFlag();
    sendToPage({ type: 'SET_ENABLED', enabled });
  }

  function pingPage() {
    sendToPage({ type: 'PING' });
  }

  /*
   * The page reports its own running totals. Convert each newly observed
   * increase into a delta and hand only that delta to the background worker,
   * which owns the lifetime totals. READY snapshots after the handshake are
   * included here too, covering stats emitted before this listener existed.
   */
  function reportNewStats(nextStats) {
    if (!nextStats || typeof nextStats !== 'object') {
      return;
    }
    const delta = {};
    let hasDelta = false;
    for (const key of COUNTED_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(nextStats, key)) {
        continue;
      }
      const current = Math.max(0, Math.floor(Number(nextStats[key]) || 0));
      const previous = reportedCounts[key];
      if (current > previous) {
        delta[key] = current - previous;
        hasDelta = true;
      }
      // If the page ever resets its own counters, follow it down so the next
      // increase is counted from the new baseline instead of being lost.
      reportedCounts[key] = current;
    }
    if (!hasDelta) {
      return;
    }
    try {
      const request = chrome.runtime.sendMessage({ type: 'BILI_GUARD_ACCUMULATE', delta });
      if (request && typeof request.catch === 'function') {
        request.catch(() => {});
      }
    } catch (_error) {
      // Extension reloaded while this page was open; skip this delta.
    }
  }

  async function init() {
    try {
      const stored = await chrome.storage.local.get({ enabled: true });
      enabled = stored.enabled !== false;
    } catch (_error) {
      enabled = true;
    }
    syncEnabled();
    pingPage();
    // Handshake retries cover the tiny race between the MAIN-world and
    // isolated-world document_start scripts.
    window.setTimeout(pingPage, 250);
    window.setTimeout(pingPage, 900);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) {
      return;
    }
    const message = event.data;
    if (!message || message.source !== PAGE_SOURCE) {
      return;
    }
    if (message.type === 'STATS') {
      stats = message.stats || stats;
      reportNewStats(message.stats);
    } else if (message.type === 'READY') {
      pageReady = true;
      stats = message.stats || stats;
      reportNewStats(message.stats);
      if ((message.enabled !== false) !== enabled) {
        syncEnabled();
      }
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes.enabled) {
      enabled = changes.enabled.newValue !== false;
      syncEnabled();
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== 'BILI_GUARD_GET_STATUS') {
      return;
    }
    sendResponse({
      ok: true,
      enabled,
      stats,
      pageReady,
      isVideoPage: isVideoPage(window.location.href),
      url: window.location.href,
    });
  });

  init();
}());
