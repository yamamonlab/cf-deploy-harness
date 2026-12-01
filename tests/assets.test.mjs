import assert from 'node:assert/strict';
import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { LIMITS, checkAssetLimits, scanAssets } from '../src/assets.mjs';
import { makeProject } from './helpers.mjs';

const emptyScan = { fileCount: 1, totalBytes: 10, largest: { path: 'a', bytes: 10 }, oversized: [], codeFiles: [], symlinks: [] };

test('ファイル数とサイズを数え、_worker.js とシンボリックリンクを拾う', () => {
  const root = makeProject({
    'dist/index.html': 'abc',
    'dist/voice/a.ogg': '12345',
    'dist/_worker.js': 'export default {}',
    'dist/.assetsignore': '_worker.js',
  });
  symlinkSync('/etc', join(root, 'dist/link'));
  const scan = scanAssets(join(root, 'dist'));
  assert.equal(scan.fileCount, 3);
  assert.equal(scan.largest.path, '_worker.js');
  assert.deepEqual(scan.codeFiles, ['_worker.js']);
  assert.deepEqual(scan.symlinks, ['link']);

  const { errors } = checkAssetLimits(scan);
  assert.match(errors.join(), /_worker.js があります/);
  assert.match(errors.join(), /シンボリックリンク link/);
});

test('上限以内なら何も出さない', () => {
  assert.deepEqual(checkAssetLimits(emptyScan), { errors: [], warnings: [] });
});

test('.assetsignore は root _headers を再追加しうる否定だけ安全側で数える', (t) => {
  const dir = makeProject({ '_headers': 'metadata', '.assetsignore': '*.map\n' });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(scanAssets(dir).fileCount, 0);

  for (const pattern of ['!foo', '!foo.txt', ' !_headers', '\t!_headers', '\uFEFF !_headers']) {
    writeFileSync(join(dir, '.assetsignore'), `${pattern}\n`);
    assert.equal(scanAssets(dir).fileCount, 0, pattern);
  }
  for (const pattern of ['!/_headers', '!_headers', '!_HEADERS', '!*/_headers', '!nested/_headers', '!foo\\.txt']) {
    writeFileSync(join(dir, '.assetsignore'), `\uFEFF${pattern}\n`);
    assert.equal(scanAssets(dir).fileCount, 1, pattern);
  }
});

test('ファイル数: 80% で警告、上限超えで止める', () => {
  assert.match(checkAssetLimits({ ...emptyScan, fileCount: 16_001 }).warnings.join(), /80%/);
  assert.match(checkAssetLimits({ ...emptyScan, fileCount: LIMITS.maxFiles + 1 }).errors.join(), /上限 20000 を超えて/);
});

test('ファイルサイズ: 80% で警告、25 MiB 超えで止める', () => {
  const big = LIMITS.maxFileBytes * 0.9;
  assert.match(checkAssetLimits({ ...emptyScan, largest: { path: 'bgm.ogg', bytes: big } }).warnings.join(), /bgm.ogg/);
  const over = { path: 'movie.mp4', bytes: LIMITS.maxFileBytes + 1 };
  const r = checkAssetLimits({ ...emptyScan, largest: over, oversized: [over] });
  assert.match(r.errors.join(), /movie.mp4 が 25.0 MiB/);
  assert.deepEqual(r.warnings, []);
});
