import assert from 'node:assert/strict';
import { test } from 'node:test';

import { runCli } from '../src/cli.mjs';
import { captureIo, fakeFetch, makeProject, staticProject } from './helpers.mjs';

const accessOk = () => new Response(null, { status: 302, headers: { location: 'https://t.cloudflareaccess.com/l' } });

test('preflight: 合格は 0、不合格は 1', async () => {
  const ok = captureIo();
  assert.equal(await runCli(['preflight', staticProject()], ok.io), 0);
  assert.match(ok.out, /preflight: 合格/);

  const ng = captureIo();
  assert.equal(await runCli(['preflight', staticProject({ wrangler: { queues: {} } })], ng.io), 1);
  assert.match(ng.out, /ERROR {2}wrangler 設定の "queues"/);
});

test('preflight --json', async () => {
  const c = captureIo();
  await runCli(['preflight', staticProject(), '--json'], c.io);
  const json = JSON.parse(c.out);
  assert.equal(json.command, 'preflight');
  assert.equal(json.ok, true);
});

test('使い方の誤りは 2', async () => {
  for (const argv of [[], ['unknown'], ['preflight', '.', 'extra'], ['preflight', '--unknown']]) {
    const c = captureIo();
    assert.equal(await runCli(argv, c.io), 2, argv.join(' '));
  }
  const help = captureIo();
  assert.equal(await runCli(['--help'], help.io), 0);
  assert.match(help.out, /使い方/);
});

test('verify-access: cf-publish.json のホスト名を使う', async () => {
  const dir = staticProject({ manifest: { visibility: 'limited', access: { hostnames: ['demo.example.com'], probePaths: ['/'] } } });
  const { impl, calls } = fakeFetch(accessOk);
  const c = captureIo({ fetchImpl: impl });
  assert.equal(await runCli(['verify-access', dir], c.io), 0);
  assert.equal(calls.length, 1);
  assert.match(c.out, /PASS {2}https:\/\/demo.example.com\//);
});

test('verify-access: --host で直接指定でき、--json も使える', async () => {
  const { impl } = fakeFetch(() => new Response('x', { status: 200 }));
  const c = captureIo({ fetchImpl: impl });
  assert.equal(await runCli(['verify-access', makeProject({}), '--host', 'a.example.com', '--json'], c.io), 1);
  const json = JSON.parse(c.out);
  assert.equal(json.ok, false);
  assert.equal(json.results.length, 3);
});

test('verify-access: 宣言がない・壊れている・公開設定のときは止める', async () => {
  const cases = [
    [makeProject({}), /見つかりません/],
    [makeProject({ 'cf-publish.json': '{' }), /読めません/],
    [staticProject({ manifest: { profile: 'x' } }), /profile は/],
    [staticProject(), /limited ではない/],
  ];
  for (const [dir, pattern] of cases) {
    const c = captureIo({ fetchImpl: fakeFetch(accessOk).impl });
    assert.equal(await runCli(['verify-access', dir], c.io), 1);
    assert.match(c.out, pattern);
  }
});

test('verify-access: 不合格の案内を出す', async () => {
  const { impl } = fakeFetch(() => new Response('x', { status: 200 }));
  const c = captureIo({ fetchImpl: impl });
  await runCli(['verify-access', makeProject({}), '--host', 'a.example.com'], c.io);
  assert.match(c.out, /不合格: 公開してはいけない状態/);
});

test('deploy 以外では -- をオプションの終端として扱う', async () => {
  const ok = captureIo();
  assert.equal(await runCli(['preflight', '--', staticProject()], ok.io), 0);
  assert.match(ok.out, /preflight: 合格/);

  const dir = staticProject({ manifest: { visibility: 'limited', access: { hostnames: ['demo.example.com'], probePaths: ['/'] } } });
  const c = captureIo({ fetchImpl: fakeFetch(accessOk).impl });
  assert.equal(await runCli(['verify-access', '--', dir], c.io), 0);

  const first = captureIo();
  assert.equal(await runCli(['preflight', staticProject(), '--first'], first.io), 2);
});
