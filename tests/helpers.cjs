'use strict';

const core = require('../src/core.js');

const URLS = Object.freeze({
  pcdnMcdnVideo: 'https://xy118x213x140x137xy.mcdn.bilivideo.cn:4483/v1/resource/upgcxcode/video-1-30032.m4s?e=abc123&mid=1&upsig=pc1',
  pcdnMcdnVideo2: 'https://xy118x213x140x137xy.mcdn.bilivideo.cn:4483/v1/resource/upgcxcode/video-1-30080.m4s?e=abc123&mid=1&upsig=pc1b',
  pcdnMcdnAudio: 'https://xy222x73x154x158xy.mcdn.bilivideo.cn:8082/v1/resource/upgcxcode/audio-1-30232.m4s?e=abc123&mid=1&upsig=pc2',
  pcdnMcdnAudio2: 'https://xy222x73x154x161xy.mcdn.bilivideo.cn:8082/v1/resource/upgcxcode/audio-1-30216.m4s?e=abc123&mid=1&upsig=pc3',
  // Real PCDN backup URLs use the shorter /upgcxcode/... path (no /v1/resource).
  pcdnMountainVideo: 'https://b-baaa17kj3hqt7alg4aut3nmqpbk37j.edge.mountaintoys.cn:4483/upgcxcode/video-1-30032.m4s?e=abc123&mid=1&upsig=mt1',
  pcdnMountainAudio: 'https://b-baaa9hoa0255d3c4bi3ygwqsbqj4b.edge.mountaintoys.cn:4483/upgcxcode/audio-1-30232.m4s?e=abc123&mid=1&upsig=mt2',
  uposCos: 'https://upos-sz-mirrorcoso1.bilivideo.com/upgcxcode/video-1-30032.m4s?e=abc123&mid=1&upsig=cd1',
  uposBd: 'https://upos-sz-mirrorbd.bilivideo.com/upgcxcode/video-1-30032.m4s?e=abc123&mid=1&upsig=cd2',
  uposHw: 'https://upos-sz-mirrorhwo1.bilivideo.com/upgcxcode/video-1-30080.m4s?e=abc123&mid=1&upsig=cd3',
  akamai: 'https://upos-hz-mirrorakam.akamaized.net/upgcxcode/video-1-30080.m4s?e=abc123&mid=1&upsig=cd4',
});

function rehostUrl(urlString, host) {
  const url = new URL(urlString);
  url.protocol = 'https:';
  url.hostname = host;
  url.port = '';
  return url.href;
}

function derivedUrlsFor(urlString) {
  return core.REHOST_CDN_HOSTS.map((host) => rehostUrl(urlString, host));
}

function streamFrom(urls, extra = {}) {
  return {
    id: 32,
    codecs: 'avc1.640033',
    baseUrl: urls[0],
    base_url: urls[0],
    backupUrl: urls.slice(1),
    backup_url: urls.slice(1),
    ...extra,
  };
}

/**
 * A small DASH payload that exercises:
 * - an existing upos backup being promoted,
 * - a PCDN-only HEVC stream being moved to official mirrors,
 * - an audio stream with no eligible path staying untouched as a safety fallback.
 */
function makeMixedPayload() {
  return {
    code: 0,
    message: '0',
    data: {
      quality: 64,
      format: 'dash',
      dash: {
        video: [
          streamFrom([URLS.pcdnMcdnVideo, URLS.pcdnMountainVideo, URLS.uposCos], { id: 32 }),
          streamFrom([URLS.pcdnMcdnVideo, URLS.pcdnMountainVideo], { id: 16, codecs: 'hvc1.1.6.L120.90' }),
        ],
        audio: [
          streamFrom([URLS.pcdnMcdnAudio, URLS.pcdnMcdnAudio2], { id: 30232 }),
        ],
        dolby: { audio: null },
        flac: { audio: null },
      },
      durl: null,
    },
  };
}

/** Shared assertion for the smoke-test response body. */
function assertSafeRewrite(input) {
  const { strictEqual, deepStrictEqual, ok } = require('node:assert/strict');
  // Results produced inside node:vm have that realm's prototypes. Normalize
  // before deepStrictEqual so the assertion compares values, not realm identity.
  const body = JSON.parse(JSON.stringify(input));
  const dash = body.data.dash;
  const derivedVideo = derivedUrlsFor(URLS.pcdnMountainVideo);
  strictEqual(dash.video[0].baseUrl, URLS.uposCos);
  strictEqual(dash.video[0].base_url, URLS.uposCos);
  deepStrictEqual(dash.video[0].backupUrl, derivedVideo);
  deepStrictEqual(dash.video[0].backup_url, derivedVideo);
  // This HEVC representation had only PCDN URLs. Its backup path is eligible
  // for the verified official-mirror re-host, so it must become normal CDN.
  strictEqual(dash.video[1].baseUrl, derivedVideo[0]);
  deepStrictEqual(dash.video[1].backupUrl, derivedVideo.slice(1));
  deepStrictEqual(dash.video[1].backup_url, derivedVideo.slice(1));
  for (const url of [dash.video[0].baseUrl, ...dash.video[0].backupUrl, dash.video[1].baseUrl, ...dash.video[1].backupUrl]) {
    ok(!core.isPcdnUrl(url));
  }
  // Audio here has no eligible normal candidate; it must remain playable through PCDN.
  strictEqual(dash.audio[0].baseUrl, URLS.pcdnMcdnAudio);
  deepStrictEqual(dash.audio[0].backupUrl, [URLS.pcdnMcdnAudio2]);
  ok(body.code === 0);
}

module.exports = {
  URLS,
  streamFrom,
  rehostUrl,
  derivedUrlsFor,
  makeMixedPayload,
  assertSafeRewrite,
};
