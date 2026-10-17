import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateManifest } from '../src/manifest.mjs';
import { TODAY } from './helpers.mjs';

const check = (raw) => validateManifest(raw, { today: TODAY });
const base = { name: 'demo', profile: 'static', visibility: 'public' };

test('公開の static は最小の宣言で通る', () => {
  const { manifest, errors } = check(base);
  assert.deepEqual(errors, []);
  assert.equal(manifest.name, 'demo');
});

test('オブジェクト以外は止める', () => {
  for (const raw of [null, [], 'x', 1]) {
    assert.equal(check(raw).manifest, null);
  }
});

test('未知のキー・不正な name / profile / visibility を止める', () => {
  const { errors } = check({ name: 'Demo_App', profile: 'ssr', visibility: 'secret', extra: 1 });
  assert.equal(errors.length, 4);
  assert.match(errors.join('\n'), /未知のキー "extra"/);
});

test('dynamic は expires が必須', () => {
  assert.match(check({ ...base, profile: 'dynamic' }).errors.join(), /expires（使用期限）が必須/);
  assert.deepEqual(check({ ...base, profile: 'dynamic', expires: '2026-12-31' }).errors, []);
});

test('期限切れと実在しない日付を止める。当日はまだ有効', () => {
  assert.match(check({ ...base, expires: '2026-10-16' }).errors.join(), /過ぎています/);
  assert.match(check({ ...base, expires: '2026-02-30' }).errors.join(), /実在する日付/);
  assert.match(check({ ...base, expires: '2026/12/01' }).errors.join(), /実在する日付/);
  assert.deepEqual(check({ ...base, expires: TODAY }).errors, []);
});

test('limited は access.hostnames が必須', () => {
  assert.match(check({ ...base, visibility: 'limited' }).errors.join(), /access.hostnames が必須/);
  const ok = check({ ...base, visibility: 'limited', access: { hostnames: ['demo.example.workers.dev'] } });
  assert.deepEqual(ok.errors, []);
});

test('access の中身を検証する', () => {
  const limited = { ...base, visibility: 'limited' };
  assert.match(check({ ...limited, access: [] }).errors.join(), /オブジェクト/);
  assert.match(check({ ...limited, access: { hostnames: [] } }).errors.join(), /1 つ以上/);
  assert.match(check({ ...limited, access: { hostnames: ['https://a.example.com/'] } }).errors.join(), /ホスト名ではありません/);
  assert.match(check({ ...limited, access: { hostnames: ['a.example.com'], x: 1 } }).errors.join(), /未知のキー "x"/);
  assert.match(check({ ...limited, access: { hostnames: ['a.example.com'], probePaths: [] } }).errors.join(), /1 つ以上のパス/);
  assert.match(
    check({ ...limited, access: { hostnames: ['a.example.com'], probePaths: ['//evil.example.com'] } }).errors.join(),
    /で始まるパス/,
  );
  assert.deepEqual(check({ ...limited, access: { hostnames: ['a.example.com'], probePaths: ['/game/'] } }).errors, []);
});

test('public なのに access がある宣言は取り違えとして止める', () => {
  const { errors } = check({ ...base, access: { hostnames: ['a.example.com'] } });
  assert.match(errors.join(), /limited にしてください/);
});
