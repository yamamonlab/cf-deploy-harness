import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { runCli } from '../src/cli.mjs';
import { captureIo, cfProject, makeProject, staticProject } from './helpers.mjs';

const limited = () => staticProject({
  manifest: { visibility: 'limited', access: { hostnames: ['demo.example.com'], probePaths: ['/'] } },
  wrangler: { workers_dev: false, preview_urls: false },
  files: { 'dist/_headers': '/*\n  Cache-Control: no-store\n' },
});

function setup({ code = 0, error, responses = [302, 302] } = {}) {
  const calls = [];
  let probes = 0;
  const c = captureIo({
    env: {},
    fetchImpl: async () => new Response(null, { status: responses[probes++], headers: { location: 'https://t.cloudflareaccess.com/login' } }),
    spawnImpl: (...args) => {
      calls.push(args);
      const child = new EventEmitter();
      queueMicrotask(() => error ? child.emit('error', new Error('ENOENT')) : child.emit('close', code));
      return child;
    },
  });
  return { c, calls, get probes() { return probes; } };
}

test('deploy: 検査を迂回する引数と未知の引数は検査前に拒否', async () => {
  for (const flag of ['--config', '-c', '--env', '-e', '--assets', '--route', '--routes', '--name', '--script', 'worker.js', '-cother', '-eprod']) {
    for (const arg of [flag, `${flag}=other`]) {
      const s = setup();
      assert.equal(await runCli(['deploy', '/missing', '--', arg], s.c.io), 2);
      assert.match(s.c.err, /preflight.*すり抜け/);
      assert.equal(s.c.out, '');
      assert.equal(s.calls.length, 0);
    }
  }
  for (const args of [['--wat'], ['--dry-run=wat'], ['--message'], ['--tag=']]) {
    const s = setup();
    assert.equal(await runCli(['deploy', '--', ...args], s.c.io), 2);
    assert.equal(s.calls.length, 0);
    assert.equal(s.c.out, '');
    assert.match(s.c.err, /許可されていません|値が必要/);
  }
});

test('deploy: 専用でないオプションと環境変数を拒否', async () => {
  for (const args of [['deploy', '--json'], ['deploy', '--host', 'a.example.com'], ['preflight', '--first']]) {
    const s = setup();
    assert.equal(await runCli(args, s.c.io), 2);
    assert.equal(s.calls.length, 0);
  }
  const s = setup();
  s.c.io.env.CLOUDFLARE_ENV = 'prod';
  assert.equal(await runCli(['deploy'], s.c.io), 2);
  assert.match(s.c.err, /CLOUDFLARE_ENV/);
  assert.equal(s.c.out, '');
  assert.equal(s.calls.length, 0);
});

test('deploy: preflight / 事前検証の不合格で停止', async () => {
  const s = setup();
  assert.equal(await runCli(['deploy', makeProject({})], s.c.io), 1);
  assert.equal(s.calls.length, 0);
  assert.equal(s.probes, 0);
  const bad = setup({ responses: [200] });
  assert.equal(await runCli(['deploy', limited()], bad.c.io), 1);
  assert.equal(bad.calls.length, 0);
  assert.equal(bad.probes, 1);
});

test('deploy: limited は設定を固定し、前後に検証', async () => {
  const s = setup();
  const dir = limited();
  const args = ['--message', 'demo', '--tag=v1', '--dry-run', '--message=hello', '--tag', 'v2', '--dry-run=true', '--dry-run=false'];
  assert.equal(await runCli(['deploy', dir, '--', ...args], s.c.io), 0);
  assert.equal(s.probes, 2);
  assert.deepEqual(s.calls, [['wrangler', ['deploy', '--config', join(dir, 'wrangler.jsonc'), ...args], { cwd: dir, stdio: 'inherit', shell: false, env: {} }]]);
  assert.match(s.c.out, /deploy: 合格/);
});

test('deploy: --first でも事後検証は必須', async () => {
  for (const status of [302, 200]) {
    const s = setup({ responses: [status] });
    assert.equal(await runCli(['deploy', limited(), '--first'], s.c.io), status === 302 ? 0 : 1);
    assert.equal(s.probes, 1);
    assert.equal(s.calls.length, 1);
    assert.match(s.c.out, /初回.*省略/);
    if (status === 200) assert.match(s.c.err, /直ちに停止または削除/);
  }
  const s = setup({ responses: [302, 403] });
  assert.equal(await runCli(['deploy', limited()], s.c.io), 1);
  assert.match(s.c.err, /直ちに停止または削除/);
});

test('deploy: wrangler のエラー・異常終了で停止', async () => {
  for (const options of [{ code: 3 }, { code: null }, { error: true }]) {
    const s = setup(options);
    assert.equal(await runCli(['deploy', limited()], s.c.io), 1);
    assert.equal(s.probes, 1);
    assert.match(s.c.err, /wrangler を実行できません/);
  }
});

test('deploy: public とローカル wrangler 優先', async () => {
  const dir = staticProject({ files: { 'node_modules/.bin/wrangler': '' } });
  const s = setup();
  assert.equal(await runCli(['deploy', dir], s.c.io), 0);
  assert.equal(s.probes, 0);
  assert.equal(s.calls[0][0], join(dir, 'node_modules/.bin/wrangler'));
  assert.match(s.c.out, /public.*省略/);
});

test('deploy(cf): cf build → preflight → cf deploy --prebuilt --no-provision の順に実行する', async () => {
  const dir = cfProject({ files: { 'node_modules/.bin/cf': '' } });
  const s = setup();
  assert.equal(await runCli(['deploy', dir, '--', '--message', 'demo', '--dry-run'], s.c.io), 0);
  const cf = join(dir, 'node_modules/.bin/cf');
  const opts = { cwd: dir, stdio: 'inherit', shell: false, env: {} };
  assert.deepEqual(s.calls, [
    [cf, ['build'], opts],
    [cf, ['deploy', '--prebuilt', '--no-provision', '--message', 'demo', '--dry-run'], opts],
  ]);
  assert.match(s.c.out, /== 1\/5 cf build[\s\S]*== 2\/5 preflight[\s\S]*== 4\/5 cf deploy --prebuilt[\s\S]*== 5\/5/);
  assert.match(s.c.out, /deploy: 合格/);
});

test('deploy(cf): cf build の失敗で検査もデプロイもしない', async () => {
  const s = setup({ code: 1 });
  assert.equal(await runCli(['deploy', cfProject()], s.c.io), 1);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0][0], 'cf');
  assert.match(s.c.err, /cf を実行できません/);
  assert.doesNotMatch(s.c.out, /preflight/);
});

test('deploy(cf): preflight 不合格なら cf deploy を実行しない', async () => {
  const s = setup();
  const dir = cfProject({ worker: { name: 'demo', compatibilityDate: '2026-12-01', env: { R2: { type: 'r2', name: 'bucket' } } } });
  assert.equal(await runCli(['deploy', dir], s.c.io), 1);
  assert.deepEqual(s.calls.map((c) => c[1][0]), ['build']);
  assert.match(s.c.out, /r2_buckets/);
});

test('deploy(cf): limited は前後に検証し、検査を迂回する引数は拒否する', async () => {
  const dir = cfProject({
    manifest: { visibility: 'limited', access: { hostnames: ['demo.example.com'], probePaths: ['/'] } },
    worker: { name: 'demo', compatibilityDate: '2026-12-01', workersDev: false, previewUrls: false, domains: ['demo.example.com'], assets: {} },
    files: { '.cloudflare/output/v1/workers/default/assets/_headers': '/*\n  Cache-Control: no-store\n' },
  });
  const s = setup();
  assert.equal(await runCli(['deploy', dir], s.c.io), 0);
  assert.equal(s.probes, 2);
  for (const arg of ['--mode', '--worker=x', '--force', '--secrets-file', '--provision', 'dist']) {
    const r = setup();
    assert.equal(await runCli(['deploy', dir, '--', arg], r.c.io), 2);
    assert.equal(r.calls.length, 0);
  }
});

test('deploy(cf): preflight の後にビルド出力が変わったら cf deploy を実行しない', async () => {
  const dir = cfProject({
    manifest: { visibility: 'limited', access: { hostnames: ['demo.example.com'], probePaths: ['/'] } },
    worker: { name: 'demo', compatibilityDate: '2026-12-01', workersDev: false, previewUrls: false, domains: ['demo.example.com'], assets: {} },
    files: { '.cloudflare/output/v1/workers/default/assets/_headers': '/*\n  Cache-Control: no-store\n' },
  });
  const s = setup();
  // 事前検証の通信の間に、検査済みの出力へファイルが足される
  s.c.io.fetchImpl = async () => {
    writeFileSync(join(dir, '.cloudflare/output/v1/workers/default/assets/secret.html'), 'x');
    return new Response(null, { status: 302, headers: { location: 'https://t.cloudflareaccess.com/login' } });
  };
  assert.equal(await runCli(['deploy', dir], s.c.io), 1);
  assert.deepEqual(s.calls.map((c) => c[1][0]), ['build']);
  assert.match(s.c.err, /preflight の後にビルド出力が変わりました/);
});

test('deploy(cf): --message の値はそのまま cf に渡す（cf 1.0.0 は値として読む）', async () => {
  const s = setup();
  const dir = cfProject();
  assert.equal(await runCli(['deploy', dir, '--', '--message', 'dist'], s.c.io), 0);
  assert.deepEqual(s.calls[1][1], ['deploy', '--prebuilt', '--no-provision', '--message', 'dist']);
});
