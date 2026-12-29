'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('manifest is MV3, version-synced, and references bundled files only', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, pkg.version);
  assert.ok(manifest.name.includes('Bili PCDN Guard'));
  assert.ok(!manifest.host_permissions.some((pattern) => pattern === '<all_urls>'));
  assert.deepEqual(manifest.permissions.sort(), ['activeTab', 'storage']);
  assert.equal(manifest.background.service_worker, 'src/background.js');
  assert.equal(fs.existsSync(path.join(ROOT, manifest.background.service_worker)), true);

  for (const file of [
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
  ]) {
    assert.equal(fs.existsSync(path.join(ROOT, file)), true, `missing ${file}`);
  }

  assert.equal(manifest.content_scripts.length, 2);
  assert.equal(manifest.content_scripts[0].world, 'MAIN');
  assert.equal(manifest.content_scripts[0].run_at, 'document_start');
  assert.deepEqual(manifest.content_scripts[0].js, ['src/core.js', 'src/page.js']);
  assert.equal(manifest.content_scripts[1].world, undefined);
  assert.equal(manifest.content_scripts[1].run_at, 'document_start');
  assert.deepEqual(manifest.content_scripts[1].js, ['src/content.js']);
  assert.equal(manifest.content_scripts[1].all_frames, false);
  for (const script of manifest.content_scripts) {
    for (const file of script.js) {
      assert.equal(fs.existsSync(path.join(ROOT, file)), true, `missing ${file}`);
    }
  }
});

test('every runtime script parses (catches popup syntax errors before Edge does)', () => {
  for (const file of ['src/core.js', 'src/page.js', 'src/content.js', 'src/popup.js', 'src/background.js']) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.doesNotThrow(() => new vm.Script(source, { filename: file }), file);
  }
});

test('popup contains no inline scripts or remote assets', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src/popup.html'), 'utf8');
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)];
  assert.ok(scripts.length >= 1);
  for (const [, attrs] of scripts) {
    assert.match(attrs, /\bsrc="popup\.js"/);
    assert.doesNotMatch(attrs, /\bonload\b|\bonclick\b/i);
  }
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.ok(html.includes('id="toggle"'));
  assert.ok(html.includes('id="stats"'));
  assert.ok(html.includes('id="fallbackNote"'));
  assert.ok(html.includes('class="stats-caption"'));
  assert.ok(html.includes('所有 B 站页面累计'));
  assert.equal((html.match(/class="stat(?:\s|")/g) || []).length, 3);
  assert.doesNotMatch(html, /为什么不直接把 PCDN 全封了|仅在 B 站页面生效|explain|footerText/);
  assert.doesNotMatch(html, /id="stats"[^>]*hidden/);
});

test('popup stats are three full-width horizontal rows, not one squeezed row', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/popup.css'), 'utf8');
  const statsRule = css.match(/\.stats\s*\{([^}]*)\}/);
  const statRule = css.match(/\.stat\s*\{([^}]*)\}/);
  assert.ok(statsRule, 'missing .stats rule');
  assert.match(statsRule[1], /display:\s*flex/);
  assert.match(statsRule[1], /flex-direction:\s*column/);
  assert.doesNotMatch(css, /grid-template-columns:\s*repeat\(3/);
  assert.ok(statRule, 'missing .stat rule');
  assert.match(statRule[1], /display:\s*flex/);
  assert.match(statRule[1], /align-items:\s*center/);
});
