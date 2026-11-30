import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { runCli } from '../src/cli.mjs';
import { runReconcile } from '../src/reconcile.mjs';
import { captureIo, makeProject, TODAY } from './helpers.mjs';

const ledger = (rows = '') => `## 公開中のプロジェクト
| name | profile | visibility | expires | repository | published |
|---|---|---|---|---|---|
${rows}
## 契約の確認記録
| checked | zeroTrustUsers |
|---|---|
`;
const row = (name = 'demo', expires = '-') => `| ${name} | static | public | ${expires} | owner/repo | 2026-01-01 |`;
function fixture(resources = ['demo'], rows = row(), files = {}) {
  const dir = makeProject({ 'ledger.md': ledger(rows), 'resources.json': resources, ...files });
  const options = { ledgerPath: join(dir, 'ledger.md'), resourcesPath: join(dir, 'resources.json'), today: TODAY };
  return { dir, options, run: (extra = {}) => runReconcile(dir, { ...options, ...extra }) };
}

test('一致・空の一覧・name / id オブジェクト', () => {
  assert.equal(fixture(['demo', { name: 'demo', secret: 'hidden' }, { id: 'demo' }]).run().ok, true);
  assert.equal(fixture([], '').run().ok, true);
  assert.match(fixture().run().info[0], /リソース 1 件 \/ 台帳 1 件 \/ manifest 0 件/);
});

test('台帳にない・期限切れ・存在しないリソース、当日は有効', () => {
  assert.match(fixture(['other']).run().errors[0], /other: 台帳にない/);
  assert.match(fixture([], row('demo', '2026-10-16')).run().errors[0], /期限切れ、削除するか延長/);
  const missing = fixture([]).run();
  assert.equal(missing.ok, true);
  assert.match(missing.warnings[0], /Cloudflare にない。削除済みなら行を消す/);
  assert.equal(fixture(['demo'], row('demo', TODAY)).run().ok, true);
});

test('manifest 照合は全フィールドを比較し、期限切れを二重報告しない', () => {
  const f = fixture(['demo'], row('demo', '2026-10-16'), {
    'same.json': { name: 'demo', profile: 'static', visibility: 'public', expires: '2026-10-16' },
    'different.json': { name: 'demo', profile: 'dynamic', visibility: 'limited', expires: TODAY, access: { hostnames: ['private.example.com'] } },
    'unknown.json': { name: 'unknown', profile: 'static', visibility: 'public' },
  });
  assert.equal(f.run({ manifestPaths: ['same.json'] }).errors.length, 1);
  const mismatch = f.run({ manifestPaths: ['different.json', 'unknown.json'] });
  for (const field of ['profile', 'visibility', 'expires']) assert.ok(mismatch.errors.some((s) => s.includes(`${field} が台帳と異なります`)));
  assert.ok(mismatch.errors.some((s) => /unknown.*台帳にない/.test(s)));
  assert.equal(fixture(['demo'], row(), { 'same.json': { name: 'demo', profile: 'static', visibility: 'public' } }).run({ manifestPaths: ['same.json'] }).ok, true);
});

test('不正なリソースは内容を出力しない（index のみ）', () => {
  for (const resources of ['SECRET not JSON', { SECRET: 'hidden' }, [null, 42, [], { name: 1, id: 'demo' }, { SECRET: 'hidden' }, 'SECRET.example.com']]) {
    const result = fixture(resources).run();
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /SECRET|hidden/);
    if (Array.isArray(resources)) assert.equal(result.errors.filter((s) => /index \d/.test(s)).length, 6);
  }
});

test('台帳・ファイル・manifest の形式エラーは安全に報告する', () => {
  const f = fixture([], '', { 'bad.json': '{SECRET', 'invalid.json': { name: 'SECRET', access: { hostnames: ['SECRET'] } }, 'ledger.md': ledger(row('SECRET')) });
  for (const extra of [{}, { ledgerPath: join(f.dir, 'missing') }, { resourcesPath: join(f.dir, 'missing') }, { manifestPaths: ['bad.json', 'invalid.json', 'missing.json'] }]) {
    const result = f.run(extra);
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  }
});

test('不正・読めない台帳ではリソースと manifest の台帳照合をしない', () => {
  const f = fixture(['unlisted'], row(), {
    'bad-ledger.md': 'broken',
    'manifest.json': { name: 'unknown', profile: 'static', visibility: 'public' },
    'mismatch.json': { name: 'demo', profile: 'game', visibility: 'public' },
  });
  for (const file of ['bad-ledger.md', 'missing-ledger.md']) {
    const result = f.run({ ledgerPath: join(f.dir, file), manifestPaths: ['manifest.json', 'mismatch.json'] });
    assert.equal(result.ok, false);
    assert.ok(result.errors.length > 0);
    assert.ok(result.errors.every((error) => error.startsWith('台帳')));
    assert.deepEqual(result.warnings, []);
  }
});

test('不正・読めないリソースでは不存在の警告を出さず、台帳の期限は検査する', () => {
  for (const resources of ['broken JSON', {}, ['other', null]]) {
    const f = fixture(resources, row('demo', '2026-10-16'));
    for (const extra of [{}, { resourcesPath: join(f.dir, 'missing.json') }]) {
      const result = f.run(extra);
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((error) => error.startsWith('resources')));
      assert.ok(result.errors.some((error) => error.includes('期限切れ')));
      assert.deepEqual(result.warnings, []);
    }
  }
});

test('既定の台帳はプロジェクトの docs/ledger.md ではなくハーネスの台帳', () => {
  const f = fixture([], '', { 'docs/ledger.md': 'broken' });
  const result = runReconcile(f.dir, { resourcesPath: f.options.resourcesPath, today: TODAY });
  assert.equal(result.ok, true);
});

test('CLI: JSON・繰り返す manifest・通常出力・usage', async () => {
  const f = fixture(['demo'], row(), { 'a.json': { name: 'demo', profile: 'static', visibility: 'public' } });
  const args = ['reconcile', f.dir, '--resources', f.options.resourcesPath, '--ledger', f.options.ledgerPath];
  const c = captureIo();
  assert.equal(await runCli([...args, '--manifest', 'a.json', '--manifest', 'a.json', '--json'], c.io), 0);
  assert.equal(JSON.parse(c.out).command, 'reconcile');
  const text = captureIo();
  assert.equal(await runCli([...args, '--resources', join(f.dir, 'missing')], text.io), 1);
  assert.match(text.out, /ERROR.*resources を読めません/);
  for (const argv of [['reconcile'], [...args, '--host', 'secret.example.com'], [...args, '--first'], ['reconcile', '--resources'], ['preflight', '--ledger', 'x'], ['preflight', '--resources', 'x'], ['preflight', '--manifest', 'a', '--manifest', 'b']]) {
    assert.equal(await runCli(argv, captureIo().io), 2);
  }
});
