import assert from 'node:assert/strict';
import { symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { runCli } from '../src/cli.mjs';
import { runPreflight } from '../src/preflight.mjs';
import { TODAY, captureIo, staticProject } from './helpers.mjs';

const CSP = "  Content-Security-Policy: default-src 'self'; script-src 'self'";
const NO_STORE = '  Cache-Control: no-store';
const limited = {
  manifest: { visibility: 'limited', access: { hostnames: ['demo.example.com'] } },
  wrangler: { preview_urls: false, workers_dev: false },
};

function preflight(headers, { profile = 'static', visibility = 'public' } = {}) {
  const options = visibility === 'limited' ? limited : {};
  const files = headers === undefined ? {} : { 'dist/_headers': headers };
  const dir = staticProject({ ...options, manifest: { ...options.manifest, profile, visibility }, files });
  return runPreflight(dir, { today: TODAY });
}

test('ゲームはビルド出力の /* に強制 CSP が必要', () => {
  for (const headers of [undefined, '# comment only', `/index.html\n${CSP}`, `https://example.com/*\n${CSP}`,
    "/*\n  Content-Security-Policy-Report-Only: script-src 'none'"]) {
    assert.match(preflight(headers, { profile: 'game' }).errors.join(), /\/\* に Content-Security-Policy/);
  }
  const dir = staticProject({ manifest: { profile: 'game' }, files: { 'public/_headers': `/*\n${CSP}` } });
  assert.equal(runPreflight(dir, { today: TODAY }).ok, false);
  assert.equal(preflight(undefined).ok, true);
  assert.deepEqual(preflight(`# comment\r\n\r\n/*\r\n\tCONTENT-SECURITY-POLICY: Script-Src 'self' https://cdn.example.com/js/; style-src 'unsafe-inline'; worker-src blob:\r\n`,
    { profile: 'game' }).errors, []);
});

test('強制 CSP は緩すぎる、壊れている、削除される場合に止める', () => {
  for (const value of [
    "frame-ancestors 'none'", 'script-src', 'script-src *', 'default-src https:', 'script-src https://*.example.com',
    "script-src 'unsafe-inline'", "script-src 'self' 'unsafe-eval'", "default-src 'self'; script-src data:",
    "default-src 'self'; script-src-elem blob:", "script-src 'self'; script-src-attr 'unsafe-inline'",
    "script-src 'none' 'self'", "script-src 'self'; script-src 'self'", "script-src 'self', script-src https:",
    "script-src 'self'; invalid_directive",
  ]) {
    assert.match(preflight(`/*\n  Content-Security-Policy: ${value}`).errors.join(), /_headers:2: Content-Security-Policy/, value);
  }
  assert.match(preflight(`/*\n${CSP}\n/path\n  ! Content-Security-Policy`).errors.join(), /_headers:4: .*削除/);
  assert.match(preflight("/assets/:id\n  Content-Security-Policy: script-src 'none'; report-uri /logs/:idSuffix").errors.join(), /プレースホルダー/);
  assert.equal(preflight("/*\n  Content-Security-Policy: script-src 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='").ok, true);
});

test('インデントした HTTPS ルールの CSP と no-store は全ホストに適用されない', () => {
  const headers = `/*\n  X-Content-Type-Options: nosniff\n  https://example.com/*\n${CSP}\n${NO_STORE}`;
  const result = preflight(headers, { profile: 'game', visibility: 'limited' });
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0], /\/\* に Content-Security-Policy/);
  assert.match(result.errors[1], /\/\* に Cache-Control: no-store/);
});

test('限定公開は全パスで no-store を要求し、キャッシュを上書きする設定を止める', () => {
  const options = { visibility: 'limited' };
  for (const headers of [undefined, `/index.html\n${NO_STORE}`, `https://example.com/*\n${NO_STORE}`]) {
    assert.match(preflight(headers, options).errors.join(), /\/\* に Cache-Control: no-store/);
  }
  assert.deepEqual(preflight(`/*\n${NO_STORE}, PRIVATE`, options).errors, []);
  for (const value of ['private', 'no-cache', 'public, max-age=0, must-revalidate', 'no-store, max-age=1']) {
    assert.match(preflight(`/*\n${NO_STORE}\n/picture\n  Cache-Control: ${value}`, options).errors.join(), /_headers:4: 限定公開の Cache-Control/);
  }
  for (const name of ['CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control', 'Surrogate-Control']) {
    assert.match(preflight(`/*\n${NO_STORE}\n  ${name}: max-age=600`, options).errors.join(), /CDN キャッシュヘッダー/);
  }
  assert.match(preflight(`/*\n${NO_STORE}\n/something\n  ! CACHE-CONTROL`, options).errors.join(), /削除できません/);
});

test('公開キャッシュは正常な TTL を受け入れ、不明・矛盾・重複を止める', () => {
  const valid = 'public, max-age=31536000, immutable';
  assert.deepEqual(preflight(`/index.html\n  Cache-Control: no-cache\n/assets/*\n  Cache-Control: ${valid}`).errors, []);
  assert.deepEqual(preflight('https://a.example.com/*\n  Cache-Control: no-cache\nhttps://b.example.com/*\n  Cache-Control: max-age=30').errors, []);
  assert.match(preflight('/*\n  CDN-Cache-Control: max-age=60').errors.join(), /CDN キャッシュヘッダー/);
  for (const value of [
    'no-cache,', 'max-age=-1', 'max-age=1.5', 'max-age=9007199254740992', 'max-age', 'x-extension', 'no-store=2',
    'public, private', 'private, s-maxage=3', 'immutable', 'immutable, max-age=0', 'immutable, max-age=3, no-cache',
    'no-store, public', 'max-age=8, MAX-AGE=7',
  ]) {
    assert.match(preflight(`/assets/*\n  Cache-Control: ${value}`).errors.join(), /_headers:2: Cache-Control/, value);
  }
});

test('CSP / Cache-Control は非 ASCII の空白をディレクティブの区切りとして扱わない', () => {
  assert.match(preflight("/*\n  Content-Security-Policy: object-src 'none';\u00a0script-src 'self'").errors.join(), /ASCII/);
  assert.match(preflight('/*\n  Cache-Control: private,\u00a0no-store', { visibility: 'limited' }).errors.join(), /ASCII/);
});

test('重なる Cache-Control は後のルールで明示的に削除してから設定する', () => {
  const broad = '/*\n  Cache-Control: no-cache\n/assets/*\n';
  const narrow = '  Cache-Control: max-age=60\n';
  assert.match(preflight(broad + narrow).errors.join(), /結合されます/);
  assert.match(preflight(broad + narrow + '  ! Cache-Control').errors.join(), /削除できません/);
  assert.match(preflight(broad + '  ! Cache-Control').errors.join(), /の後に Cache-Control/);
  assert.match(preflight(broad + '  ! Cache-Control\n  ! Cache-Control\n' + narrow).errors.join(), /削除できません/);
  assert.deepEqual(preflight(broad + '  ! Cache-Control\n' + narrow).errors, []);
  assert.match(preflight('/*\n' + narrow + narrow).errors.join(), /結合されます/);
  assert.match(preflight('/assets/:folder/*\n' + narrow + '/assets/img/1.jpg\n' + narrow).errors.join(), /結合されます/);
  assert.match(preflight('/assets/img/1.jpg\n' + narrow + '/assets/:folder/*\n' + narrow).errors.join(), /結合されます/);
  assert.match(preflight('/assets/:folder/*\n' + narrow + '/assets/img/*\n' + narrow).errors.join(), /結合されます/);
  assert.deepEqual(preflight('/index.html\n' + narrow + '/sw.js\n' + narrow).errors, []);
});

test('_headers の構文、ファイル型、Cloudflare の上限を検査する', () => {
  const header = '  Referrer-Policy: no-referrer';
  for (const pattern of ['http://example.com/*', 'https://example.com:8443/*', '//example.com/*', '/bad/../*',
    '/a/*/b/*', '/*/:splat', '/:name/:name', '/path?q=1', 'example.com/*']) {
    assert.match(preflight(`${pattern}\n${header}`).errors[0], /_headers:1: パス/, pattern);
  }
  for (const content of ['  Cache-Control: no-cache', '/*\n  invalid header: x', '/*\n  X-Example:', '/*\n  X-Example: a\x00b']) {
    assert.match(preflight(content).errors[0], /ヘッダー名: 値/);
  }
  assert.match(preflight(`/*\n${header}\n/*\n${header}`).errors.join(), /同じ URL パターン/);
  assert.match(preflight('/assets/*').errors.join(), /ルールにヘッダーがありません/);
  const exactly = '  X-Example: '.padEnd(2000, 'x');
  assert.equal(preflight(`/*\n${exactly}`).ok, true);
  assert.match(preflight(`/*\n${exactly}x`).errors.join(), /2,000 文字/);
  const rules = Array.from({ length: 100 }, (_, i) => `/${i}\n${header}`).join('\n');
  assert.equal(preflight(rules).ok, true);
  assert.match(preflight(`${rules}\n/*\n${header}`).errors.join(), /100 件/);

  const directory = staticProject({ files: { 'dist/_headers/child': 'x' } });
  assert.match(runPreflight(directory, { today: TODAY }).errors.join(), /通常のファイル/);
  const malformed = staticProject();
  writeFileSync(join(malformed, 'dist/_headers'), Buffer.from([0xff]));
  assert.match(runPreflight(malformed, { today: TODAY }).errors.join(), /UTF-8/);
  const link = staticProject();
  symlinkSync('index.html', join(link, 'dist/_headers'));
  assert.match(runPreflight(link, { today: TODAY }).errors.join(), /シンボリックリンク.*_headers/);
});

test('dynamic の _headers は静的アセットだけを検査する', () => {
  const dir = staticProject({
    manifest: { profile: 'dynamic', expires: '2026-11-01' },
    wrangler: { main: 'src/index.mjs', assets: { directory: './build' } },
    files: { 'build/index.html': '<title>demo</title>', 'build/_headers': `/*\n${CSP}`, 'dist/_headers': 'bad' },
  });
  const result = runPreflight(dir, { today: TODAY });
  assert.deepEqual(result.errors, []);
  assert.match(result.warnings.join(), /Worker が生成する応答は別途確認/);
});

test('preflight --json はヘッダーで不合格になり、設定値を出力しない', async () => {
  const dir = staticProject({ files: { 'dist/_headers': "/*\n  Content-Security-Policy: script-src 'unsafe-inline' https://sample.invalid/private" } });
  const capture = captureIo();
  assert.equal(await runCli(['preflight', dir, '--json'], capture.io), 1);
  const result = JSON.parse(capture.out);
  assert.equal(result.ok, false);
  assert.match(result.errors.join(), /_headers:2:/);
  assert.doesNotMatch(capture.out, /sample\.invalid/);
});
