import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { runPreflight } from '../src/preflight.mjs';
import { TODAY, makeProject, staticProject } from './helpers.mjs';

const run = (dir, opts = {}) => runPreflight(dir, { today: TODAY, ...opts });

test('静的サイトは合格し、アセットの集計を出す', () => {
  const r = run(staticProject());
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.match(r.info.join('\n'), /assets: 1 ファイル/);
});

test('ゲームはルートの _headers をアセット数に含めず、20,000 ファイルまで合格する', (t) => {
  const dir = staticProject({
    manifest: { profile: 'game' },
    files: {
      'dist/_headers': "/*\n  Content-Security-Policy: default-src 'self'\n",
      'dist/nested/_headers': 'ordinary asset',
    },
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (let i = 0; i < 19_998; i += 1) writeFileSync(join(dir, 'dist', `asset-${i}.txt`), '');

  const atLimit = run(dir);
  assert.equal(atLimit.ok, true, atLimit.errors.join('\n'));
  assert.match(atLimit.info.join('\n'), /assets: 20000 ファイル/);

  writeFileSync(join(dir, 'dist', 'extra.txt'), '');
  const overLimit = run(dir);
  assert.equal(overLimit.ok, false);
  assert.match(overLimit.errors.join('\n'), /20001 ファイル.*上限 20000/);
});

test('cf-publish.json がない・壊れている・不正なら止める', () => {
  assert.match(run(makeProject({ 'wrangler.json': '{}' })).errors.join(), /cf-publish.json が見つかりません/);
  assert.match(run(makeProject({ 'cf-publish.json': '{', 'wrangler.json': '{}' })).errors.join(), /読めません/);
  assert.match(run(staticProject({ manifest: { profile: 'ssr' } })).errors.join(), /profile は/);
});

test('--manifest で別の場所の宣言を使える', () => {
  const dir = staticProject({ files: { 'dist/_headers': "/*\n  Content-Security-Policy: default-src 'self'\n" } });
  const other = makeProject({ 'm.json': { name: 'demo', profile: 'game', visibility: 'public' } });
  const r = run(dir, { manifestPath: join(other, 'm.json') });
  assert.equal(r.ok, true);
  assert.match(r.info.join(), /profile=game/);
});

test('ビルドしていない・プロジェクト外を指す assets.directory を止める', () => {
  assert.match(run(staticProject({ wrangler: { assets: { directory: './build' } } })).errors.join(), /ビルドしてから/);
  assert.match(run(staticProject({ wrangler: { assets: { directory: '../' } } })).errors.join(), /プロジェクトの外/);
});

test('禁止バインディングとアセット内のコードをまとめて報告する', () => {
  const r = run(staticProject({ wrangler: { r2_buckets: [{ binding: 'A', bucket_name: 'a' }] }, files: { 'dist/_worker.js': '' } }));
  assert.equal(r.ok, false);
  assert.equal(r.errors.length, 2);
});

test('限定公開は verify-access の実行を案内する', () => {
  const r = run(
    staticProject({
      manifest: { visibility: 'limited', access: { hostnames: ['demo.example.com'] } },
      wrangler: { preview_urls: false, workers_dev: false },
      files: { 'dist/_headers': '/*\n  Cache-Control: no-store\n' },
    }),
  );
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.match(r.info.join(), /verify-access/);
});
