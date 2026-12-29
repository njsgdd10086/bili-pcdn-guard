/*
 * Bili PCDN Guard - shared, dependency-free rewriting logic.
 *
 * This file runs both in the browser (as a MAIN-world content script) and in
 * Node's built-in test runner, so it uses a small UMD wrapper.
 */
(function initBiliPcdnGuardCore(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.BiliPcdnGuardCore = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function buildCore() {
  'use strict';

  /*
   * PCDN hosts observed in Bilibili playurl responses (December 2026):
   *   *.mcdn.bilivideo.cn   - IP-encoded PCDN edge nodes
   *   *.edge.mountaintoys.cn - another large PCDN family
   *   *.szbdyd.com          - legacy PCDN family
   *
   * If Bilibili introduces another PCDN domain, add its registrable domain
   * here. The matcher accepts the domain itself and every subdomain.
   */
  const PCDN_DOMAINS = Object.freeze([
    'mcdn.bilivideo.cn',
    'mountaintoys.cn',
    'szbdyd.com',
  ]);

  /*
   * Fallback mirrors that were verified to accept the signed, un-prefixed
   * `/upgcxcode/...` backup paths returned by Bilibili's current scheduler.
   * In a live check (15 popular videos / 105 streams) each host served every
   * tested backup path. Existing normal-CDN URLs from Bilibili's own response
   * always come first; these hosts only add alternatives.
   *
   * Some hostnames that look like mirrors (for example hwo1/estghw) currently
   * redirect those paths to unrelated domains, so they are intentionally not
   * used here. Re-test before changing this list.
   */
  const REHOST_CDN_HOSTS = Object.freeze([
    'upos-sz-estgoss.bilivideo.com',
    'upos-sz-mirrorcos.bilivideo.com',
    'upos-sz-mirrorzos.bilivideo.com',
    'upos-sz-mirrorcoso1.bilivideo.com',
    'upos-sz-mirrorbd.bilivideo.com',
  ]);
  const REHOST_PATH_PREFIX = '/upgcxcode/';

  const STREAM_METRIC_KEYS = Object.freeze([
    'streams',
    'cleanStreams',
    'optimizedStreams',
    'fallbackStreams',
    'pcdnRemoved',
    'pcdnKept',
  ]);

  function createStats() {
    return {
      responses: 0,
      streams: 0,
      cleanStreams: 0,
      optimizedStreams: 0,
      fallbackStreams: 0,
      pcdnRemoved: 0,
      pcdnKept: 0,
    };
  }

  function parseHttpUrl(value) {
    if (typeof value !== 'string' || value.length === 0) {
      return null;
    }
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      return parsed;
    } catch (_error) {
      return null;
    }
  }

  function isPcdnUrl(value) {
    const parsed = parseHttpUrl(value);
    if (!parsed) {
      return false;
    }
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    return PCDN_DOMAINS.some((domain) => host === domain || host.endsWith('.' + domain));
  }

  /**
   * Match Bilibili's several playurl endpoints, including the WBI-signed
   * desktop endpoint and the PGC (bangumi) endpoint. Any query string is
   * ignored, so signed URLs work exactly the same way.
   */
  function isPlayurlRequest(input) {
    let raw = '';
    if (typeof input === 'string') {
      raw = input;
    } else if (input && typeof input.url === 'string') {
      raw = input.url;
    } else if (typeof URL !== 'undefined' && input instanceof URL) {
      raw = input.href;
    }
    if (!raw) {
      return false;
    }

    let parsed;
    try {
      parsed = new URL(raw, 'https://www.bilibili.com/');
    } catch (_error) {
      return false;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== 'bilibili.com' && !host.endsWith('.bilibili.com')) {
      return false;
    }
    return /\/playurl(?:\/|$)/i.test(parsed.pathname);
  }

  function asUrlArray(value) {
    if (Array.isArray(value)) {
      return value.filter((item) => typeof item === 'string' && item.length > 0);
    }
    if (typeof value === 'string' && value.length > 0) {
      return [value];
    }
    return [];
  }

  function uniqueStrings(values) {
    const seen = new Set();
    const result = [];
    for (const value of values) {
      if (!seen.has(value)) {
        seen.add(value);
        result.push(value);
      }
    }
    return result;
  }

  /*
   * A PCDN backup URL uses the same signed object path as the regular CDN,
   * minus PCDN's `/v1/resource` prefix. The signature is path-based and the
   * verified upos mirrors accept that object path. Re-hosting the backup URL
   * gives us a normal-CDN candidate even when Bilibili only returned PCDN
   * URLs for a stream (currently very common for audio).
   *
   * Only paths already in the `/upgcxcode/...` form are eligible. PCDN's
   * `/v1/resource/upgcxcode/...` primary URLs returned 403 on the mirrors and
   * are therefore never rewritten this way.
   */
  function deriveCdnCandidates(pcdnUrls) {
    const eligible = [];
    for (const rawUrl of pcdnUrls) {
      const parsed = parseHttpUrl(rawUrl);
      if (parsed && parsed.pathname.startsWith(REHOST_PATH_PREFIX)) {
        eligible.push(parsed);
      }
    }
    if (eligible.length === 0) {
      return [];
    }

    // Every backup URL in a single stream points at the same media object.
    // One eligible path is enough; generating mirrors for all duplicate PCDN
    // backups would only bloat the rewritten playurl JSON.
    const source = eligible[0];
    const derived = [];
    const seen = new Set();
    for (const host of REHOST_CDN_HOSTS) {
      const remapped = new URL(source.href);
      remapped.protocol = 'https:';
      remapped.hostname = host;
      remapped.port = '';
      if (!seen.has(remapped.href)) {
        seen.add(remapped.href);
        derived.push(remapped.href);
      }
    }
    return derived;
  }

  /**
   * Optimize one logical stream (one DASH representation or one durl segment).
   *
   * A stream is only rewritten when it has at least one normal-CDN candidate,
   * either supplied by Bilibili or derived from a verified, eligible PCDN
   * backup path. In that case the first normal-CDN URL becomes the primary URL
   * and PCDN is removed. If there is no normal-CDN candidate at all, the
   * object is left exactly as supplied by Bilibili: keeping a slow PCDN source
   * is better than leaving audio or video with no source at all.
   */
  function optimizeCandidateObject(object, primaryKeys, backupKeys, stats) {
    if (!object || typeof object !== 'object') {
      return false;
    }

    const presentPrimaryKeys = primaryKeys.filter((key) => (
      Object.prototype.hasOwnProperty.call(object, key) &&
      (typeof object[key] === 'string' || Array.isArray(object[key]))
    ));
    if (presentPrimaryKeys.length === 0) {
      return false;
    }

    const presentBackupKeys = backupKeys.filter((key) => (
      Object.prototype.hasOwnProperty.call(object, key) &&
      (typeof object[key] === 'string' || Array.isArray(object[key]))
    ));

    let urls = [];
    for (const key of presentPrimaryKeys) {
      urls.push(...asUrlArray(object[key]));
    }
    for (const key of presentBackupKeys) {
      urls.push(...asUrlArray(object[key]));
    }

    urls = uniqueStrings(urls).filter((url) => parseHttpUrl(url) !== null);
    const normal = urls.filter((url) => !isPcdnUrl(url));
    const pcdn = urls.filter((url) => isPcdnUrl(url));

    stats.streams += 1;

    if (pcdn.length === 0) {
      stats.cleanStreams += 1;
      return false;
    }

    // Prefer official URLs returned by Bilibili; add verified mirror variants
    // of the eligible PCDN backup paths. The order is deterministic: all
    // original normal URLs (in their original order), then mirror fallbacks.
    const derived = deriveCdnCandidates(pcdn);
    const preferred = uniqueStrings([...normal, ...derived]);

    if (preferred.length === 0) {
      // No usable normal-CDN alternative: keep the original primary/backups.
      stats.fallbackStreams += 1;
      stats.pcdnKept += pcdn.length;
      return false;
    }

    stats.optimizedStreams += 1;
    stats.pcdnRemoved += pcdn.length;

    for (const key of presentPrimaryKeys) {
      object[key] = preferred[0];
    }
    for (const key of presentBackupKeys) {
      object[key] = preferred.slice(1);
    }
    return true;
  }

  function optimizeArray(value, primaryKeys, backupKeys, stats) {
    if (!Array.isArray(value)) {
      return false;
    }
    let changed = false;
    for (const item of value) {
      if (optimizeCandidateObject(item, primaryKeys, backupKeys, stats)) {
        changed = true;
      }
    }
    return changed;
  }

  function optimizeOptionalContainer(container, primaryKeys, backupKeys, stats) {
    if (!container || typeof container !== 'object') {
      return false;
    }
    if (Array.isArray(container.audio)) {
      return optimizeArray(container.audio, primaryKeys, backupKeys, stats);
    }
    if (container.audio && typeof container.audio === 'object') {
      return optimizeCandidateObject(container.audio, primaryKeys, backupKeys, stats);
    }
    return false;
  }

  /**
   * Rewrite a playurl JSON payload in place.
   *
   * Returns { changed, inspected, stats }. `inspected` is false for error
   * responses and payloads without recognized stream entries.
   */
  function optimizePlayInfo(json) {
    const stats = createStats();
    let changed = false;

    if (!json || typeof json !== 'object' || json.code !== 0) {
      return { changed: false, inspected: false, stats };
    }
    const data = json.data;
    if (!data || typeof data !== 'object') {
      return { changed: false, inspected: false, stats };
    }

    const dashPrimary = ['baseUrl', 'base_url'];
    const dashBackup = ['backupUrl', 'backup_url'];
    const dash = data.dash;
    if (dash && typeof dash === 'object') {
      if (optimizeArray(dash.video, dashPrimary, dashBackup, stats)) {
        changed = true;
      }
      if (optimizeArray(dash.audio, dashPrimary, dashBackup, stats)) {
        changed = true;
      }
      if (optimizeOptionalContainer(dash.dolby, dashPrimary, dashBackup, stats)) {
        changed = true;
      }
      if (optimizeOptionalContainer(dash.flac, dashPrimary, dashBackup, stats)) {
        changed = true;
      }
    }

    if (Array.isArray(data.durl)) {
      for (const segment of data.durl) {
        if (optimizeCandidateObject(
          segment,
          ['url'],
          ['backup_url', 'backupUrl'],
          stats,
        )) {
          changed = true;
        }
      }
    }

    return {
      changed,
      inspected: stats.streams > 0,
      stats,
    };
  }

  function addStreamStats(target, source) {
    for (const key of STREAM_METRIC_KEYS) {
      target[key] += Number(source[key]) || 0;
    }
  }

  return Object.freeze({
    PCDN_DOMAINS,
    REHOST_CDN_HOSTS,
    REHOST_PATH_PREFIX,
    STREAM_METRIC_KEYS,
    createStats,
    isPcdnUrl,
    isPlayurlRequest,
    optimizePlayInfo,
    addStreamStats,
  });
}));
