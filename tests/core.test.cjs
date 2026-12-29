'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const core = require('../src/core.js');
const {
  URLS,
  streamFrom,
  derivedUrlsFor,
  makeMixedPayload,
} = require('./helpers.cjs');

test('PCDN host classification covers known families without substring false positives', () => {
  assert.equal(core.isPcdnUrl(URLS.pcdnMcdnVideo), true);
  assert.equal(core.isPcdnUrl(URLS.pcdnMcdnAudio), true);
  assert.equal(core.isPcdnUrl(URLS.pcdnMountainVideo), true);
  assert.equal(core.isPcdnUrl('https://mcdn.bilivideo.cn/v1/a'), true);
  assert.equal(core.isPcdnUrl('https://mountaintoys.cn/a'), true);
  assert.equal(core.isPcdnUrl('https://x.szbdyd.com/a'), true);

  assert.equal(core.isPcdnUrl(URLS.uposCos), false);
  assert.equal(core.isPcdnUrl(URLS.uposHw), false);
  assert.equal(core.isPcdnUrl(URLS.akamai), false);
  assert.equal(core.isPcdnUrl('https://mcdn.bilivideo.cn.evil.example/v?x=1'), false);
  assert.equal(core.isPcdnUrl('https://notmcdn.bilivideo.cn/v?x=1'), false);
  assert.equal(core.isPcdnUrl(`https://example.com/?next=${encodeURIComponent(URLS.pcdnMcdnVideo)}`), false);
  assert.equal(core.isPcdnUrl('not a url'), false);
  assert.equal(core.isPcdnUrl(undefined), false);
});

test('playurl matcher accepts Bilibili player endpoints only', () => {
  const yes = [
    'https://api.bilibili.com/x/player/playurl?bvid=BV1test&cid=123&fnval=16',
    'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1test&cid=123&w_rid=abc',
    'https://api.bilibili.com/pgc/player/web/playurl?ep_id=123',
    'https://api.bilibili.com/x/player/playurl/v2?bvid=BV1test',
    new URL('https://api.bilibili.com/x/player/playurl?x=1'),
    { url: 'https://api.bilibili.com/x/player/wbi/playurl?x=1' },
  ];
  for (const value of yes) {
    assert.equal(core.isPlayurlRequest(value), true, String(value));
  }

  const no = [
    'https://api.bilibili.com/x/player/v2?bvid=BV1test',
    'https://api.bilibili.com/x/web-interface/view?bvid=BV1test',
    'https://api.bilibili.com/x/player/playurl.evil?x=1',
    'https://api.bilibili.com/x/foo?next=/playurl',
    'https://api.bilibili.com.evil.example/x/player/playurl?x=1',
    'https://evil.example/x/player/playurl?x=1',
    'data:text/plain,playurl',
    '',
    null,
  ];
  for (const value of no) {
    assert.equal(core.isPlayurlRequest(value), false, String(value));
  }
});

test('mixed payload: promote existing CDN, remap eligible PCDN backups, keep an unusable fallback intact', () => {
  const payload = makeMixedPayload();
  const before = structuredClone(payload);
  const derivedVideo = derivedUrlsFor(URLS.pcdnMountainVideo);

  const result = core.optimizePlayInfo(payload);
  assert.equal(result.inspected, true);
  assert.equal(result.changed, true);
  assert.deepEqual(result.stats, {
    responses: 0,
    streams: 3,
    cleanStreams: 0,
    optimizedStreams: 2,
    fallbackStreams: 1,
    pcdnRemoved: 4,
    pcdnKept: 2,
  });

  const videoGood = payload.data.dash.video[0];
  assert.equal(videoGood.baseUrl, URLS.uposCos);
  assert.equal(videoGood.base_url, URLS.uposCos);
  assert.deepEqual(videoGood.backupUrl, derivedVideo);
  assert.deepEqual(videoGood.backup_url, derivedVideo);
  assert.equal(videoGood.id, 32);
  assert.equal(videoGood.codecs, 'avc1.640033');

  // The PCDN-only HEVC stream has an eligible backup path and is moved to
  // the verified official mirrors instead of being left on PCDN.
  const videoRemapped = payload.data.dash.video[1];
  assert.equal(videoRemapped.baseUrl, derivedVideo[0]);
  assert.deepEqual(videoRemapped.backupUrl, derivedVideo.slice(1));
  assert.deepEqual(videoRemapped.backup_url, derivedVideo.slice(1));
  assert.equal(videoRemapped.codecs, 'hvc1.1.6.L120.90');
  assert.notDeepEqual(videoRemapped, before.data.dash.video[1]);
  for (const url of [videoGood.baseUrl, ...videoGood.backupUrl, videoRemapped.baseUrl, ...videoRemapped.backupUrl]) {
    assert.equal(core.isPcdnUrl(url), false);
  }

  // Audio here has no usable normal candidate. It must remain byte-for-byte
  // untouched: this is the safety property that prevents another 4004.
  assert.deepEqual(payload.data.dash.audio[0], before.data.dash.audio[0]);
  assert.equal(payload.data.dash.audio[0].baseUrl, URLS.pcdnMcdnAudio);
  assert.deepEqual(payload.data.dash.audio[0].backupUrl, [URLS.pcdnMcdnAudio2]);

  // A second pass must not lose or invent any URL.
  const afterFirstPass = structuredClone(payload);
  const second = core.optimizePlayInfo(payload);
  assert.equal(second.changed, false);
  assert.deepEqual(payload, afterFirstPass);
  assert.equal(payload.data.dash.video[0].baseUrl, URLS.uposCos);
  assert.equal(payload.data.dash.audio[0].baseUrl, URLS.pcdnMcdnAudio);
});

test('a PCDN-only audio stream with an eligible backup is re-hosted to official mirrors', () => {
  const payload = {
    code: 0,
    data: {
      dash: {
        audio: [
          streamFrom([URLS.pcdnMcdnAudio, URLS.pcdnMountainAudio]),
        ],
      },
    },
  };
  const derivedAudio = derivedUrlsFor(URLS.pcdnMountainAudio);
  const result = core.optimizePlayInfo(payload);
  assert.equal(result.inspected, true);
  assert.equal(result.changed, true);
  assert.deepEqual(result.stats, {
    responses: 0,
    streams: 1,
    cleanStreams: 0,
    optimizedStreams: 1,
    fallbackStreams: 0,
    pcdnRemoved: 2,
    pcdnKept: 0,
  });

  const audio = payload.data.dash.audio[0];
  assert.equal(audio.baseUrl, derivedAudio[0]);
  assert.deepEqual(audio.backupUrl, derivedAudio.slice(1));
  assert.deepEqual(audio.backup_url, derivedAudio.slice(1));
  for (const url of [audio.baseUrl, ...audio.backupUrl]) {
    assert.equal(core.isPcdnUrl(url), false);
  }
  const primary = new URL(audio.baseUrl);
  const source = new URL(URLS.pcdnMountainAudio);
  assert.equal(primary.pathname, source.pathname);
  assert.equal(primary.search, source.search);
  assert.equal(primary.protocol, 'https:');
  assert.equal(primary.port, '');
});

test('a normal primary with PCDN backups becomes clean and deduplicated', () => {
  const payload = {
    code: 0,
    data: {
      dash: {
        video: [
          streamFrom([URLS.uposCos, URLS.uposBd, URLS.pcdnMountainVideo, URLS.uposBd, URLS.uposCos]),
        ],
      },
    },
  };
  const result = core.optimizePlayInfo(payload);
  assert.equal(result.changed, true);
  assert.equal(result.stats.optimizedStreams, 1);
  assert.equal(result.stats.pcdnRemoved, 1);
  assert.equal(result.stats.cleanStreams, 0);
  assert.equal(result.stats.fallbackStreams, 0);
  assert.equal(payload.data.dash.video[0].baseUrl, URLS.uposCos);
  const expectedBackups = [URLS.uposBd, ...derivedUrlsFor(URLS.pcdnMountainVideo)];
  assert.deepEqual(payload.data.dash.video[0].backupUrl, expectedBackups);
  assert.deepEqual(payload.data.dash.video[0].backup_url, expectedBackups);
});

test('PCDN-only streams are never emptied', () => {
  const payload = {
    code: 0,
    data: {
      dash: {
        audio: [
          streamFrom([URLS.pcdnMcdnAudio, URLS.pcdnMcdnAudio2, URLS.pcdnMcdnAudio]),
        ],
      },
    },
  };
  const before = structuredClone(payload);
  const result = core.optimizePlayInfo(payload);
  assert.equal(result.inspected, true);
  assert.equal(result.changed, false);
  assert.equal(result.stats.fallbackStreams, 1);
  assert.equal(result.stats.pcdnKept, 2);
  assert.equal(result.stats.pcdnRemoved, 0);
  assert.deepEqual(payload, before);
});

test('streams without any PCDN URL remain clean and unchanged', () => {
  const payload = {
    code: 0,
    data: {
      dash: {
        video: [
          streamFrom([URLS.uposCos, URLS.uposBd, URLS.akamai]),
        ],
      },
    },
  };
  const before = structuredClone(payload);
  const result = core.optimizePlayInfo(payload);
  assert.equal(result.inspected, true);
  assert.equal(result.changed, false);
  assert.equal(result.stats.cleanStreams, 1);
  assert.equal(result.stats.optimizedStreams, 0);
  assert.equal(result.stats.fallbackStreams, 0);
  assert.equal(result.stats.pcdnRemoved, 0);
  assert.deepEqual(payload, before);
});

test('durl segments, Dolby and FLAC entries are handled independently', () => {
  const derivedVideo = derivedUrlsFor(URLS.pcdnMountainVideo);
  const derivedAudio = derivedUrlsFor(URLS.pcdnMountainAudio);
  const payload = {
    code: 0,
    data: {
      dash: {
        dolby: {
          audio: [{ baseUrl: URLS.pcdnMcdnAudio, backupUrl: [URLS.uposBd] }],
        },
        flac: {
          audio: { baseUrl: URLS.pcdnMountainAudio, backupUrl: [] },
        },
      },
      durl: [
        { order: 1, url: URLS.pcdnMcdnVideo, backup_url: [URLS.pcdnMountainVideo], backupUrl: [URLS.pcdnMountainVideo] },
        { order: 2, url: URLS.pcdnMcdnVideo, backup_url: [URLS.pcdnMcdnVideo2] },
        { order: 3, url: URLS.uposCos, backup_url: [URLS.pcdnMcdnVideo2], length: 1234 },
      ],
    },
  };
  const result = core.optimizePlayInfo(payload);
  assert.equal(result.changed, true);
  assert.equal(result.inspected, true);
  assert.equal(result.stats.streams, 5);
  assert.equal(result.stats.optimizedStreams, 4);
  assert.equal(result.stats.fallbackStreams, 1);
  assert.equal(result.stats.pcdnRemoved, 5);
  assert.equal(result.stats.pcdnKept, 2);

  const durl = payload.data.durl;
  assert.equal(durl[0].url, derivedVideo[0]);
  assert.deepEqual(durl[0].backupUrl, derivedVideo.slice(1));
  assert.deepEqual(durl[0].backup_url, derivedVideo.slice(1));
  assert.deepEqual(durl[1], {
    order: 2,
    url: URLS.pcdnMcdnVideo,
    backup_url: [URLS.pcdnMcdnVideo2],
  });
  assert.equal(durl[2].url, URLS.uposCos);
  assert.deepEqual(durl[2].backup_url, []);
  // `backupUrl` was not present in the input, so the rewriter does not invent it.
  assert.equal(Object.prototype.hasOwnProperty.call(durl[2], 'backupUrl'), false);
  assert.equal(durl[2].length, 1234);
  assert.equal(payload.data.dash.dolby.audio[0].baseUrl, URLS.uposBd);
  assert.deepEqual(payload.data.dash.dolby.audio[0].backupUrl, []);
  assert.equal(payload.data.dash.flac.audio.baseUrl, derivedAudio[0]);
  assert.deepEqual(payload.data.dash.flac.audio.backupUrl, derivedAudio.slice(1));
});

test('error and empty payloads are treated as non-inspected and unchanged', () => {
  for (const payload of [
    null,
    {},
    { code: -400, message: '请求错误', data: null },
    { code: 0, data: {} },
    { code: 0, data: { dash: { video: [], audio: [] } } },
  ]) {
    const before = JSON.stringify(payload);
    const result = core.optimizePlayInfo(payload);
    assert.equal(result.inspected, false);
    assert.equal(result.changed, false);
    assert.equal(JSON.stringify(payload), before);
  }
});

test('aggregate stats add only stream metrics and can count responses separately', () => {
  const total = core.createStats();
  for (let i = 0; i < 2; i += 1) {
    const result = core.optimizePlayInfo(makeMixedPayload());
    total.responses += 1;
    core.addStreamStats(total, result.stats);
  }
  assert.equal(total.responses, 2);
  assert.equal(total.streams, 6);
  assert.equal(total.cleanStreams, 0);
  assert.equal(total.optimizedStreams, 4);
  assert.equal(total.fallbackStreams, 2);
  assert.equal(total.pcdnRemoved, 8);
  assert.equal(total.pcdnKept, 4);
});
