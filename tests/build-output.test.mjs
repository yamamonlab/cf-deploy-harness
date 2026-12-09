import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { loadBuildOutput, toWranglerShape } from '../src/build-output.mjs';
import { runPreflight } from '../src/preflight.mjs';
import { TODAY, cfProject } from './helpers.mjs';

const OUT = '.cloudflare/output/v1';
const run = (dir) => runPreflight(dir, { today: TODAY });
const dynamicWorker = (extra = {}) => ({
  name: 'demo',
  compatibilityDate: '2026-12-01',
  workersDev: false,
  previewUrls: false,
  observability: { enabled: false },
  assets: { runWorkerFirst: true },
  env: { ASSETS: { type: 'assets' } },
  manifest: { type: 'complete', mainModule: 'index.js', modules: { 'index.js': { type: 'esm' } } },
  ...extra,
});
const dynamicManifest = { profile: 'dynamic', expires: '2026-12-31' };

test('cf: 静的サイトのビルド出力を検査して合格する', () => {
  const r = run(cfProject());
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.equal(r.tool, 'cf');
  assert.match(r.info.join('\n'), /cf のビルド出力を検査します .*producer=cf 1\.0\.0/);
  assert.match(r.info.join('\n'), /assets: 1 ファイル/);
  assert.match(r.configPath, /worker\.config\.json$/);
});

test('cf: 残っている wrangler 設定は読まずに警告する', () => {
  const r = run(cfProject({ files: { 'wrangler.jsonc': '{ "name": "other", "r2_buckets": [] }' } }));
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.match(r.warnings.join(), /wrangler\.jsonc は検査していません/);
});

test('cf: ビルドしていない・古い・プレビュー用・読めない出力を止める', () => {
  assert.match(run(cfProject({ noBuild: true })).errors.join(), /cf build してから/);

  const stale = cfProject();
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(stale, OUT, 'config.json'), old, old);
  assert.match(run(stale).errors.join(), /cloudflare\.config\.ts より古い/);

  for (const root of [{ buildContext: { isPreview: true } }, { buildContext: null }, {}]) {
    assert.match(run(cfProject({ root })).errors.join(), /プレビュー用/);
  }
  assert.match(run(cfProject({ files: { [`${OUT}/config.json`]: '{' } })).errors.join(), /config\.json を読めません/);
  assert.match(run(cfProject({ files: { [`${OUT}/config.json`]: '[]' } })).errors.join(), /オブジェクトである必要/);
  assert.match(run(cfProject({ worker: [] })).errors.join(), /worker\.config\.json を読めません/);
});

test('cf: Worker が 1 つでない・worker.config.json がない出力を止める', () => {
  const two = cfProject({ files: { [`${OUT}/workers/other/worker.config.json`]: {} } });
  assert.match(run(two).errors.join(), /workers\/default の 1 つだけ.*default, other/);
  const none = cfProject({ noBuild: true, files: { [`${OUT}/config.json`]: { buildContext: { isPreview: false } } } });
  assert.match(run(none).errors.join(), /見つかったもの: なし/);
  const empty = cfProject({ noBuild: true, files: { [`${OUT}/config.json`]: { buildContext: { isPreview: false } } } });
  mkdirSync(join(empty, OUT, 'workers', 'default'), { recursive: true });
  assert.match(run(empty).errors.join(), /worker\.config\.json がありません/);
});

test('cf: Worker のコードがあれば static では止め、dynamic では許可する', () => {
  const r = run(cfProject({ worker: dynamicWorker() }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join('\n'), /cf のビルド出力の "main" は profile static では使えません/);
  const bundleOnly = run(cfProject({ files: { [`${OUT}/workers/default/bundle/index.js`]: '' } }));
  assert.match(bundleOnly.errors.join('\n'), /"main"/);

  const ok = run(cfProject({ manifest: dynamicManifest, worker: dynamicWorker() }));
  assert.equal(ok.ok, true, ok.errors.join('\n'));
});

test('cf: d1 / kv / ai / text / json / rate-limit を wrangler の形に読み替える', () => {
  const env = {
    ASSETS: { type: 'assets' },
    GATE: { type: 'text', value: 'true' },
    CONF: { type: 'json', value: { a: 1 } },
    DB: { type: 'd1', id: 'db' },
    KV: { type: 'kv', id: 'kv' },
    AI: { type: 'ai' },
    LIMIT: { type: 'rate-limit', namespace: '4101', simple: { limit: 20, period: 60 } },
  };
  const { config, errors } = toWranglerShape(dynamicWorker({ env }), { assetDir: './a', hasBundle: true });
  assert.deepEqual(errors, []);
  assert.deepEqual(config.vars, { GATE: 'true', CONF: { a: 1 } });
  assert.deepEqual(config.d1_databases, [{ binding: 'DB', id: 'db' }]);
  assert.deepEqual(config.kv_namespaces, [{ binding: 'KV', id: 'kv' }]);
  assert.deepEqual(config.ai, { binding: 'AI' });
  assert.deepEqual(config.ratelimits, [{ name: 'LIMIT', namespace_id: '4101', simple: { limit: 20, period: 60 } }]);
  assert.deepEqual(config.assets, { directory: './a', run_worker_first: true, binding: 'ASSETS' });
  assert.equal(config.main, 'index.js');

  const r = run(cfProject({ manifest: dynamicManifest, worker: dynamicWorker({ env }) }));
  assert.equal(r.ok, true, r.errors.join('\n'));

  const badLimit = run(cfProject({ manifest: dynamicManifest, worker: dynamicWorker({ env: { L: { type: 'rate-limit', namespace: 'x', simple: { limit: 1, period: 30 }, extra: 1 } } }) }));
  assert.match(badLimit.errors.join('\n'), /namespace_id.*正の整数/);
  assert.match(badLimit.errors.join('\n'), /period は 10 か 60/);
  assert.match(badLimit.errors.join('\n'), /"extra" は許可していません/);
});

test('cf: 禁止・未知のバインディングと形の崩れた env を止める', () => {
  const env = {
    R2: { type: 'r2', name: 'b' },
    Q: { type: 'queue', name: 'q' },
    SECRET: { type: 'secret' },
    SVC: { type: 'worker', worker: 'other' },
    NEW: { type: 'agent-memory' },
    BAD: 'x',
  };
  const r = run(cfProject({ manifest: dynamicManifest, worker: dynamicWorker({ env }) }));
  const text = r.errors.join('\n');
  assert.equal(r.ok, false);
  assert.match(text, /"r2_buckets".*R2 は無料枠を超えると/);
  assert.match(text, /"queues"/);
  assert.match(text, /"secrets"/);
  assert.match(text, /"services"/);
  assert.match(text, /"agent-memory バインディング"/);
  assert.match(text, /env\.BAD の形を読めません/);

  assert.match(run(cfProject({ worker: { ...dynamicWorker(), env: [] } })).errors.join(), /env はオブジェクト/);
  const dupes = toWranglerShape({ env: { A: { type: 'assets' }, B: { type: 'assets' }, C: { type: 'ai' }, D: { type: 'ai' } } }, { hasBundle: false });
  assert.match(dupes.errors.join(), /assets のバインディングが複数/);
  assert.match(dupes.errors.join(), /ai のバインディングが複数/);
});

test('cf: 未知のキーとプラン依存の設定を止める', () => {
  const r = run(cfProject({ worker: { name: 'demo', compatibilityDate: '2026-12-01', limits: { cpuMs: 10 }, cache: { enabled: true }, assets: { basePath: '/x' } } }));
  const text = r.errors.join('\n');
  assert.match(text, /"cf:limits".*プラン依存/);
  assert.match(text, /"cf:cache".*許可リストにない/);
  assert.match(text, /assets の "cf:basePath"/);
  assert.match(run(cfProject({ worker: { name: 'other', compatibilityDate: '2026-12-01' } })).errors.join(), /cf のビルド出力の name \(other\)/);
  const notObject = toWranglerShape({ assets: 'x' }, { assetDir: './a', hasBundle: false });
  assert.equal(notObject.config.assets, 'x');
});

test('cf: 限定公開はカスタムドメインと fetch トリガーを access.hostnames と照合する', () => {
  const manifest = { visibility: 'limited', access: { hostnames: ['lab.example.com', 'app.example.com'] } };
  const worker = {
    name: 'demo',
    compatibilityDate: '2026-12-01',
    workersDev: false,
    previewUrls: false,
    domains: ['lab.example.com'],
    triggers: [{ type: 'fetch', pattern: 'app.example.com/*', zone: 'example.com' }, { type: 'fetch', pattern: 'app.example.com' }],
    assets: {},
  };
  const headers = { [`${OUT}/workers/default/assets/_headers`]: '/*\n  Cache-Control: no-store\n' };
  const ok = run(cfProject({ manifest, worker, files: headers }));
  assert.equal(ok.ok, true, ok.errors.join('\n'));

  const leaky = run(cfProject({ manifest, worker: { ...worker, previewUrls: undefined, workersDev: true, domains: ['other.example.com', { hostname: 'x' }] }, files: headers }));
  const text = leaky.errors.join('\n');
  assert.match(text, /preview_urls/);
  assert.match(text, /workers_dev が有効/);
  assert.match(text, /other\.example\.com が access\.hostnames にありません/);
  assert.match(text, /routes の各要素は/);
});

test('cf: cron などの fetch 以外のトリガーと、配列でない domains / triggers を止める', () => {
  const cron = run(cfProject({ worker: { name: 'demo', compatibilityDate: '2026-12-01', assets: {}, triggers: [{ type: 'scheduled', schedule: '0 * * * *' }] } }));
  assert.match(cron.errors.join(), /"triggers".*Cron Triggers/);
  const shape = toWranglerShape({ domains: 'x', triggers: 'y' }, { hasBundle: false });
  assert.equal(shape.config['cf:domains'], 'x');
  assert.equal(shape.config.triggers, 'y');
});

test('cf: loadBuildOutput は mode と producer を info に出す', () => {
  const dir = cfProject({ root: { buildContext: { isPreview: false, mode: 'production' }, producer: { name: 'wrangler', version: '4.171.1' } } });
  const r = loadBuildOutput(dir);
  assert.deepEqual(r.errors, []);
  assert.match(r.info.join(), /mode=production, producer=wrangler 4\.171\.1/);
  const bare = loadBuildOutput(cfProject({ root: { buildContext: { isPreview: false } } }));
  assert.doesNotMatch(bare.info.join(), /mode=|producer=/);
});

test('cf: wrangler 名のキーを書いても許可リストに入らない（camelCase の上書き・snake_case だけ）', () => {
  const manifest = { visibility: 'limited', access: { hostnames: ['lab.example.com'] } };
  const headers = { [`${OUT}/workers/default/assets/_headers`]: '/*\n  Cache-Control: no-store\n' };
  const base = { name: 'demo', compatibilityDate: '2026-12-01', domains: ['lab.example.com'], assets: {} };
  const collide = run(cfProject({ manifest, files: headers, worker: { ...base, previewUrls: true, workersDev: true, preview_urls: false, workers_dev: false } }));
  assert.equal(collide.ok, false);
  assert.match(collide.errors.join('\n'), /"preview_urls": false が必要/);
  assert.match(collide.errors.join('\n'), /"cf:preview_urls"/);
  const snakeOnly = run(cfProject({ manifest, files: headers, worker: { ...base, preview_urls: false, workers_dev: false, routes: [] } }));
  assert.equal(snakeOnly.ok, false);
  assert.match(snakeOnly.errors.join('\n'), /"cf:routes"/);
  assert.match(snakeOnly.errors.join('\n'), /workers_dev が有効/);
});

test('cf: assets.directory は出力の assets/ に固定し、worker.config.json の値を使わない', () => {
  const dir = cfProject({
    worker: { name: 'demo', compatibilityDate: '2026-12-01', assets: { directory: './clean' } },
    files: { 'clean/index.html': 'ok', [`${OUT}/workers/default/assets/_worker.js`]: '' },
  });
  const r = run(dir);
  assert.equal(r.ok, false);
  assert.match(r.errors.join('\n'), /assets の "cf:directory"/);
  assert.match(r.errors.join('\n'), /_worker\.js/);
});

test('cf: 読み方を確かめていないキー・ファイル・リンクがあれば止める', () => {
  const stray = (files) => run(cfProject({ files })).errors.join('\n');
  assert.match(stray({ [`${OUT}/config.json`]: { buildContext: { isPreview: false }, crons: [] } }), /config\.json の "crons"/);
  assert.match(stray({ [`${OUT}/config.json`]: { buildContext: { isPreview: false, routes: [] } } }), /buildContext\.routes/);
  assert.match(stray({ [`${OUT}/containers/a.json`]: '{}' }), /output\/v1\/containers/);
  assert.match(stray({ [`${OUT}/workers/default/extra/x`]: '' }), /workers\/default\/extra/);
  assert.match(stray({ [`${OUT}/workers/README`]: '' }), /見つかったもの: README, default|見つかったもの: default, README/);

  const linked = cfProject();
  symlinkSync(join(linked, OUT, 'workers', 'default'), join(linked, OUT, 'workers', 'evil'));
  assert.match(run(linked).errors.join(), /シンボリックリンク.*workers\/evil/);

  const renamed = cfProject({ noBuild: true, files: { [`${OUT}/config.json`]: { buildContext: { isPreview: false } }, [`${OUT}/workers/demo/worker.config.json`]: {} } });
  assert.match(run(renamed).errors.join(), /見つかったもの: demo/);

  const notDir = cfProject({ noBuild: true, files: { [`${OUT}/config.json`]: { buildContext: { isPreview: false } }, [`${OUT}/workers/default`]: '' } });
  assert.match(run(notDir).errors.join(), /見つかったもの: default/);
});

test('cf: __proto__ や constructor のキーは読み替えずに止める', () => {
  const worker = JSON.parse('{"name":"demo","compatibilityDate":"2026-12-01","__proto__":{"x":1},"constructor":1,"assets":{"__proto__":1,"toString":1},"env":{"A":{"type":"constructor"},"B":{"type":"__proto__"}}}');
  const { config } = toWranglerShape(worker, { assetDir: './a', hasBundle: false });
  assert.equal(Object.getPrototypeOf(config), Object.prototype);
  assert.ok(Object.hasOwn(config, 'cf:__proto__'));
  assert.ok(Object.hasOwn(config, 'cf:constructor'));
  assert.ok(Object.hasOwn(config.assets, 'cf:__proto__'));
  assert.ok(Object.hasOwn(config.assets, 'cf:toString'));
  assert.ok(Object.hasOwn(config, 'constructor バインディング'));
  assert.ok(Object.hasOwn(config, '__proto__ バインディング'));
  const r = run(cfProject({ worker }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join('\n'), /"cf:__proto__"/);
});

test('cf: fetch トリガーの pattern / zone 以外のキーは止める', () => {
  const manifest = { visibility: 'limited', access: { hostnames: ['app.example.com'] } };
  const worker = { name: 'demo', compatibilityDate: '2026-12-01', workersDev: false, previewUrls: false, assets: {}, triggers: [{ type: 'fetch', pattern: 'app.example.com', custom_domain: true }] };
  const r = run(cfProject({ manifest, worker, files: { [`${OUT}/workers/default/assets/_headers`]: '/*\n  Cache-Control: no-store\n' } }));
  assert.match(r.errors.join('\n'), /routes の "cf:custom_domain" は許可していません/);
});

test('cf: 実際の cf build の出力（静的・限定公開の dynamic）で判定が wrangler と一致する', () => {
  // 2026-12-09、cf 1.0.0 / wrangler 4.171.1 の cf build の出力をそのまま写したもの
  const staticOut = cfProject({
    root: { producer: { name: 'cf', version: '1.0.0' }, buildContext: { isPreview: false } },
    worker: { name: 'demo', compatibilityDate: '2026-12-01', assets: { notFoundHandling: 'single-page-application' } },
  });
  assert.equal(run(staticOut).ok, true);
  const idor = cfProject({
    manifest: { profile: 'dynamic', visibility: 'limited', expires: '2026-12-31', access: { hostnames: ['demo.example.workers.dev'] } },
    root: { producer: { name: 'wrangler', version: '4.171.1' }, buildContext: { isPreview: false } },
    worker: JSON.parse('{"name":"demo","compatibilityDate":"2026-12-01","assets":{"runWorkerFirst":true},"observability":{"enabled":false},"previewUrls":false,"env":{"ASSETS":{"type":"assets"},"GATE_ENABLED":{"type":"text","value":"true"},"LAB_EXPIRES_AT":{"type":"text","value":"2027-03-06T23:59:59+09:00"},"LOGIN_LIMITER":{"type":"rate-limit","namespace":"4101","simple":{"limit":20,"period":60}},"API_LIMITER":{"type":"rate-limit","namespace":"4102","simple":{"limit":120,"period":60}}},"manifest":{"type":"complete","mainModule":"index.js","modules":{"index.js":{"type":"esm"}}}}'),
    files: { [`${OUT}/workers/default/bundle/index.js`]: '', [`${OUT}/workers/default/assets/_headers`]: '/*\n  Cache-Control: no-store\n' },
  });
  const r = run(idor);
  assert.equal(r.ok, true, r.errors.join('\n'));
});

test('cf: ビルド出力の中のシンボリックリンクを止める（worker.config.json / config.json / bundle / 出力ディレクトリ自体）', () => {
  const link = (rel) => {
    const dir = cfProject({ files: { 'elsewhere/x.json': { buildContext: { isPreview: false } }, 'elsewhere/bundle/index.js': '' } });
    const target = join(dir, rel);
    const source = rel.endsWith('bundle') ? join(dir, 'elsewhere/bundle') : join(dir, 'elsewhere/x.json');
    rmSync(target, { recursive: true, force: true });
    symlinkSync(source, target);
    return run(dir).errors.join('\n');
  };
  assert.match(link(`${OUT}/workers/default/worker.config.json`), /シンボリックリンク.*worker\.config\.json/);
  assert.match(link(`${OUT}/config.json`), /シンボリックリンク.*config\.json/);
  assert.match(link(`${OUT}/workers/default/bundle`), /シンボリックリンク.*bundle/);

  const whole = cfProject();
  const real = join(whole, 'real-output');
  renameSync(join(whole, '.cloudflare/output'), real);
  symlinkSync(real, join(whole, '.cloudflare/output'));
  assert.match(run(whole).errors.join(), /シンボリックリンク.*\.cloudflare\/output/);
});

test('cf: 検査の途中でビルド出力が変わったら止める', async () => {
  const { digestOutput } = await import('../src/build-output.mjs');
  const dir = cfProject();
  const before = digestOutput(dir);
  writeFileSync(join(dir, OUT, 'workers/default/assets/new.html'), 'x');
  assert.notEqual(digestOutput(dir), before);
});

test('cf: accountId を固定した出力（settings.accountId）は合格し、それ以外の settings は止める', () => {
  const pinned = cfProject({ root: { producer: { name: 'wrangler', version: '4.171.1' }, settings: { accountId: '0123456789abcdef0123456789abcdef' }, buildContext: { isPreview: false } } });
  assert.equal(run(pinned).ok, true, run(pinned).errors.join('\n'));
  const stray = cfProject({ root: { settings: { accountId: 'x', complianceRegion: 'fedramp-high' }, buildContext: { isPreview: false } } });
  assert.match(run(stray).errors.join(), /settings\.complianceRegion/);
  for (const settings of [null, [], 'x']) {
    assert.match(run(cfProject({ root: { settings, buildContext: { isPreview: false } } })).errors.join(), /"settings"（オブジェクトでない）/);
  }
});
