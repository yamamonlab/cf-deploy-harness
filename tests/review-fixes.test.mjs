// 独立レビュー（2026-10-17）で見つかった「誤って合格する」経路の回帰テスト
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { runCli } from '../src/cli.mjs';
import { validateManifest } from '../src/manifest.mjs';
import { checkWranglerConfig } from '../src/policy.mjs';
import { runPreflight } from '../src/preflight.mjs';
import { loadWranglerConfig, stripJsonc } from '../src/wrangler-config.mjs';
import { TODAY, captureIo, makeProject, staticProject } from './helpers.mjs';

const limited = (hostnames) => ({ name: 'g', profile: 'game', visibility: 'limited', access: { hostnames } });
const cfg = (routes) => ({ name: 'g', assets: { directory: 'dist' }, workers_dev: false, preview_urls: false, routes });

test('限定公開: access.hostnames にないルートを止める（文字列・custom_domain の両方）', () => {
  const { errors } = checkWranglerConfig(
    cfg([{ pattern: 'g.example.com', custom_domain: true }, { pattern: 'open.example.com', custom_domain: true }, 'example.org/*']),
    limited(['g.example.com']),
  );
  assert.equal(errors.length, 2);
  assert.match(errors.join('\n'), /open.example.com が access.hostnames にありません/);
  assert.match(errors.join('\n'), /example.org が access.hostnames にありません/);
});

test('限定公開: ワイルドカード・パス付き・不正な形のルートを止める。全パスのルートは通す', () => {
  const m = limited(['g.example.com']);
  assert.match(checkWranglerConfig(cfg(['*.example.com/*']), m).errors.join(), /ワイルドカード/);
  assert.match(checkWranglerConfig(cfg(['g.example.com/game/*']), m).errors.join(), /パス付き/);
  assert.match(checkWranglerConfig(cfg([{ pattern: 'g.example.com', extra: 1 }]), m).errors.join(), /"extra"/);
  assert.match(checkWranglerConfig(cfg([1]), m).errors.join(), /文字列か/);
  assert.match(checkWranglerConfig(cfg('g.example.com'), m).errors.join(), /配列/);
  assert.deepEqual(checkWranglerConfig(cfg(['https://G.example.com/*', { pattern: 'g.example.com', zone_name: 'example.com' }]), m).errors, []);
});

test('限定公開: 別の Worker 名の workers.dev では保護したことにならない', () => {
  const m = limited(['g.evil.example.workers.dev']);
  assert.match(checkWranglerConfig({ name: 'g', assets: { directory: 'd' }, preview_urls: false }, m).errors.join(), /workers_dev が有効/);
});

test('\\r や U+2028 で終わる行コメントの後ろのキーを読み落とさない', () => {
  assert.deepEqual(JSON.parse(stripJsonc('{"a":1, // c\r"r2_buckets":[]}')), { a: 1, r2_buckets: [] });
  assert.throws(() => JSON.parse(stripJsonc('{"a":1, // c "b":2}')));
  const dir = makeProject({
    'cf-publish.json': { name: 'g', profile: 'game', visibility: 'public' },
    'wrangler.jsonc': '{"name":"g", // note\r"r2_buckets":[{"binding":"B","bucket_name":"b"}],\n"assets":{"directory":"./dist"}}',
    'dist/index.html': 'x',
  });
  assert.match(runPreflight(dir, { today: TODAY }).errors.join(), /r2_buckets/);
});

test('.wrangler/deploy/config.json（生成済み設定への切り替え）があれば止める', () => {
  const dir = staticProject({ files: { '.wrangler/deploy/config.json': '{"configPath":"../../dist/g/wrangler.json"}' } });
  assert.match(loadWranglerConfig(dir).errors.join(), /生成済みの設定/);
});

test('アセット内のシンボリックリンクと、ディレクトリ形式の _worker.js を止める', () => {
  const dir = staticProject({ files: { 'dist/_worker.js/index.js': 'export default {}' } });
  symlinkSync('/etc/hosts', join(dir, 'dist/hosts.txt'));
  const errors = runPreflight(dir, { today: TODAY }).errors.join('\n');
  assert.match(errors, /_worker.js\/ があります/);
  assert.match(errors, /シンボリックリンク hosts.txt/);
});

test('assets.directory の途中がプロジェクト外へのシンボリックリンクなら止める', () => {
  const outside = mkdtempSync(join(tmpdir(), 'cfh-outside-'));
  mkdirSync(join(outside, 'dist'));
  writeFileSync(join(outside, 'dist/index.html'), 'x');
  const dir = staticProject({ wrangler: { assets: { directory: './link/dist' } } });
  symlinkSync(outside, join(dir, 'link'));
  assert.match(runPreflight(dir, { today: TODAY }).errors.join(), /実体がプロジェクトの外/);
});

test('expires は今日から 90 日以内', () => {
  const base = { name: 'g', profile: 'dynamic', visibility: 'public' };
  assert.deepEqual(validateManifest({ ...base, expires: '2027-01-15' }, { today: TODAY }).errors, []);
  assert.match(validateManifest({ ...base, expires: '2027-01-16' }, { today: TODAY }).errors.join(), /90 日以内/);
  assert.match(validateManifest({ ...base, expires: '9999-12-31' }, { today: TODAY }).errors.join(), /90 日以内/);
});

test('preflight に --host を渡したら使い方の誤りにする', async () => {
  const c = captureIo();
  assert.equal(await runCli(['preflight', staticProject(), '--host', 'a.example.com'], c.io), 2);
});

test('想定外の例外も不合格（終了コード 1）にし、--json の形を保つ', async () => {
  const c = captureIo({ fetchImpl: () => { throw new Error('unused'); } });
  // verifyAccess は fetch の例外を拾うので、hostnames を壊して例外を起こす
  const dir = makeProject({});
  const io = { ...c.io, fetchImpl: undefined };
  Object.defineProperty(io, 'fetchImpl', { get() { throw new Error('boom'); } });
  assert.equal(await runCli(['verify-access', dir, '--host', 'a.example.com', '--json'], io), 1);
  const json = JSON.parse(c.out);
  assert.equal(json.ok, false);
  assert.match(json.errors.join(), /想定外のエラー: boom/);
});
