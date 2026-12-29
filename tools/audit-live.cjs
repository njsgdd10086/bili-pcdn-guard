#!/usr/bin/env node
/*
 * Optional live audit: pull a handful of current popular Bilibili videos and
 * verify that optimizePlayInfo() only switches streams that have a normal-CDN
 * candidate and never empties a video/audio source list.
 *
 * Usage: node tools/audit-live.cjs [videoCount]
 * Requires internet access to api.bilibili.com. No login/cookies are used.
 */
'use strict';

const core = require('../src/core.js');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Referer: 'https://www.bilibili.com/',
};

async function getJson(url) {
  const response = await fetch(url, {
    headers: HEADERS,
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return response.json();
}

function urlsOf(stream) {
  if (!stream || typeof stream !== 'object') {
    return [];
  }
  const result = [];
  for (const key of ['baseUrl', 'base_url', 'backupUrl', 'backup_url', 'url']) {
    const value = stream[key];
    if (typeof value === 'string' && value) {
      result.push(value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && item) {
          result.push(item);
        }
      }
    }
  }
  return [...new Set(result)];
}

function streamObjects(data) {
  const result = [];
  const dash = data && data.dash;
  if (dash && typeof dash === 'object') {
    for (const key of ['video', 'audio']) {
      if (Array.isArray(dash[key])) {
        result.push(...dash[key]);
      }
    }
    for (const key of ['dolby', 'flac']) {
      const audio = dash[key] && dash[key].audio;
      if (Array.isArray(audio)) {
        result.push(...audio);
      } else if (audio && typeof audio === 'object') {
        result.push(audio);
      }
    }
  }
  if (data && Array.isArray(data.durl)) {
    result.push(...data.durl);
  }
  return result.filter((item) => item && typeof item === 'object');
}

function verifyInvariants(beforeData, afterData) {
  const before = streamObjects(beforeData);
  const after = streamObjects(afterData);
  if (before.length !== after.length) {
    throw new Error(`stream count changed: ${before.length} -> ${after.length}`);
  }
  for (let i = 0; i < before.length; i += 1) {
    const oldUrls = urlsOf(before[i]);
    const newUrls = urlsOf(after[i]);
    const hadNormal = oldUrls.some((url) => !core.isPcdnUrl(url));
    const canDerive = oldUrls.some((url) => {
      if (!core.isPcdnUrl(url)) {
        return false;
      }
      try {
        return new URL(url).pathname.startsWith(core.REHOST_PATH_PREFIX);
      } catch (_error) {
        return false;
      }
    });
    if (hadNormal || canDerive) {
      if (newUrls.length === 0) {
        throw new Error(`stream #${i} was emptied`);
      }
      if (newUrls.some((url) => core.isPcdnUrl(url))) {
        throw new Error(`stream #${i} still has PCDN despite having a normal/derivable candidate`);
      }
    } else if (JSON.stringify(before[i]) !== JSON.stringify(after[i])) {
      throw new Error(`PCDN-only stream #${i} was modified`);
    }
  }
}

async function main() {
  const videoCount = Math.max(1, Math.min(30, Number(process.argv[2] || 15)));
  const list = await getJson(
    `https://api.bilibili.com/x/web-interface/popular?ps=${videoCount}&pn=1`,
  );
  if (list.code !== 0 || !list.data || !Array.isArray(list.data.list)) {
    throw new Error(`popular API returned code ${list.code}: ${list.message}`);
  }

  const totals = core.createStats();
  let checkedVideos = 0;
  let skipped = 0;
  let slotsBefore = 0;
  let pcdnSlotsBefore = 0;
  let normalSlotsBefore = 0;
  let slotsAfter = 0;
  let pcdnSlotsAfter = 0;

  for (const video of list.data.list) {
    let payload;
    try {
      payload = await getJson(
        'https://api.bilibili.com/x/player/playurl'
        + `?bvid=${encodeURIComponent(video.bvid)}&cid=${video.cid}`
        + '&qn=80&fnval=16&fourk=1',
      );
    } catch (_error) {
      skipped += 1;
      continue;
    }
    if (payload.code !== 0 || !payload.data || !payload.data.dash) {
      skipped += 1;
      continue;
    }

    const beforeData = structuredClone(payload.data);
    const beforeSlots = streamObjects(beforeData).flatMap(urlsOf);
    slotsBefore += beforeSlots.length;
    pcdnSlotsBefore += beforeSlots.filter(core.isPcdnUrl).length;
    normalSlotsBefore += beforeSlots.filter((url) => !core.isPcdnUrl(url)).length;

    const result = core.optimizePlayInfo(payload);
    verifyInvariants(beforeData, payload.data);
    if (result.inspected) {
      totals.responses += 1;
      core.addStreamStats(totals, result.stats);
    }

    const afterSlots = streamObjects(payload.data).flatMap(urlsOf);
    slotsAfter += afterSlots.length;
    pcdnSlotsAfter += afterSlots.filter(core.isPcdnUrl).length;
    checkedVideos += 1;
  }

  const out = {
    checkedVideos,
    skipped,
    urlSlots: {
      before: { total: slotsBefore, pcdn: pcdnSlotsBefore, normal: normalSlotsBefore },
      after: { total: slotsAfter, pcdn: pcdnSlotsAfter, normal: slotsAfter - pcdnSlotsAfter },
    },
    streams: {
      total: totals.streams,
      alreadyNormal: totals.cleanStreams,
      switchedToNormal: totals.optimizedStreams,
      safePcdnFallback: totals.fallbackStreams,
    },
    pcdnUrlsRemoved: totals.pcdnRemoved,
    pcdnUrlsKeptForFallback: totals.pcdnKept,
    invariants: 'PASS (no stream emptied; non-derivable PCDN-only streams untouched; rewritten streams have no PCDN left)',
  };
  console.log(JSON.stringify(out, null, 2));
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
