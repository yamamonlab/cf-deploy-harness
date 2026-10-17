import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkWranglerConfig } from '../src/policy.mjs';

const manifest = (over = {}) => ({ name: 'demo', profile: 'static', visibility: 'public', ...over });
const config = (over = {}) => ({ name: 'demo', compatibility_date: '2026-09-01', assets: { directory: './dist' }, ...over });

test('静的配信だけの設定は通る', () => {
  assert.deepEqual(checkWranglerConfig(config(), manifest()), { errors: [], warnings: [] });
});

test('name の不一致を止める', () => {
  assert.match(checkWranglerConfig(config({ name: 'other' }), manifest()).errors.join(), /一致しません/);
});

test('有料・暴走リスクのあるバインディングは理由付きで止める', () => {
  const { errors } = checkWranglerConfig(
    config({ r2_buckets: [], queues: {}, durable_objects: {}, triggers: {}, env: {} }),
    manifest({ profile: 'dynamic', expires: '2026-12-31' }),
  );
  assert.equal(errors.length, 5);
  assert.match(errors.join('\n'), /R2 は無料枠を超えると止まらず/);
});

test('許可リストにない未知のキーも止める', () => {
  assert.match(checkWranglerConfig(config({ new_paid_feature: true }), manifest()).errors.join(), /許可リストにないキー/);
});

test('static / game では Worker のコードを置けない。dynamic では置ける', () => {
  assert.match(checkWranglerConfig(config({ main: 'src/index.ts' }), manifest({ profile: 'game' })).errors.join(), /profile を dynamic/);
  const dyn = checkWranglerConfig(
    config({ main: 'src/index.ts', d1_databases: [], kv_namespaces: [], ai: { binding: 'AI' }, vars: {} }),
    manifest({ profile: 'dynamic' }),
  );
  assert.deepEqual(dyn.errors, []);
});

test('assets の検査', () => {
  assert.match(checkWranglerConfig(config({ assets: undefined }), manifest()).errors.join(), /assets.directory が必要/);
  assert.match(checkWranglerConfig(config({ assets: 'dist' }), manifest()).errors.join(), /オブジェクト/);
  assert.match(checkWranglerConfig(config({ assets: {} }), manifest()).errors.join(), /assets.directory が必要/);
  assert.match(
    checkWranglerConfig(config({ assets: { directory: 'dist', run_worker_first: true } }), manifest()).errors.join(),
    /assets の "run_worker_first"/,
  );
  // dynamic は API だけの Worker もありうるので assets を必須にしない
  assert.deepEqual(
    checkWranglerConfig({ name: 'demo', main: 'src/index.ts' }, manifest({ profile: 'dynamic' })).errors,
    [],
  );
});

test('限定公開: プレビュー URL を無効にしていないと止める', () => {
  const m = manifest({ visibility: 'limited', access: { hostnames: ['demo.example.com'] } });
  const { errors } = checkWranglerConfig(config({ workers_dev: false }), m);
  assert.match(errors.join(), /preview_urls/);
});

test('限定公開: workers.dev が有効なら、そのホスト名を Access の対象に入れる必要がある', () => {
  const custom = manifest({ visibility: 'limited', access: { hostnames: ['demo.example.com'] } });
  assert.match(checkWranglerConfig(config({ preview_urls: false }), custom).errors.join(), /workers_dev が有効/);

  const covered = manifest({ visibility: 'limited', access: { hostnames: ['demo.yamamon.workers.dev'] } });
  assert.deepEqual(checkWranglerConfig(config({ preview_urls: false }), covered).errors, []);

  assert.deepEqual(checkWranglerConfig(config({ preview_urls: false, workers_dev: false }), custom).errors, []);
});

test('dynamic の observability には注意を出す', () => {
  const r = checkWranglerConfig(config({ main: 'a.ts', observability: { enabled: true } }), manifest({ profile: 'dynamic' }));
  assert.equal(r.warnings.length, 1);
});
