import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parseLedger } from '../src/ledger.mjs';

const PROJECTS_HEADER = '| name | profile | visibility | expires | repository | published |\n|---|---|---|---|---|---|';
const CHECKS_HEADER = '| checked | zeroTrustUsers |\n|---|---|';

const ledger = ({ projects = [], checks = [] } = {}) =>
  [
    '# 公開台帳',
    '',
    '## 公開中のプロジェクト',
    '',
    PROJECTS_HEADER,
    ...projects,
    '',
    '## 契約の確認記録',
    '',
    CHECKS_HEADER,
    ...checks,
    '',
  ].join('\n');

test('リポジトリの docs/ledger.md は形式を満たす', () => {
  const text = readFileSync(new URL('../docs/ledger.md', import.meta.url), 'utf8');
  assert.deepEqual(parseLedger(text).errors, []);
});

test('正しい行を読み取る', () => {
  const result = parseLedger(
    ledger({
      projects: [
        '| my-site | static | public | - | yamamonlab/my-site | 2026-10-20 |',
        '| poc-app | dynamic | limited | 2026-12-31 | yamamonlab/labs | 2026-11-01 |',
      ],
      checks: ['| 2026-10-17 | 3 |', '| 2027-04-17 | 12 |'],
    }),
  );
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.projects, [
    { name: 'my-site', profile: 'static', visibility: 'public', expires: null, repository: 'yamamonlab/my-site', published: '2026-10-20' },
    { name: 'poc-app', profile: 'dynamic', visibility: 'limited', expires: '2026-12-31', repository: 'yamamonlab/labs', published: '2026-11-01' },
  ]);
  assert.deepEqual(result.checks, [
    { checked: '2026-10-17', zeroTrustUsers: 3 },
    { checked: '2027-04-17', zeroTrustUsers: 12 },
  ]);
});

test('プロジェクトの行の誤りを止める', () => {
  const { errors } = parseLedger(
    ledger({
      projects: [
        '| My_Site | ssr | secret | 2026-02-30 | https://example.com | yesterday |',
        '| poc | dynamic | public | - | yamamonlab/poc | 2026-11-01 |',
        '| poc | static | public | - | yamamonlab/poc | 2026-11-01 |',
        '| short | static | public |',
      ],
    }),
  );
  const all = errors.join('\n');
  for (const re of [
    /1 行目: name "My_Site"/,
    /1 行目: profile "ssr"/,
    /1 行目: visibility "secret"/,
    /1 行目: expires は YYYY-MM-DD か -/,
    /1 行目: repository は owner\/repo/,
    /1 行目: published は YYYY-MM-DD/,
    /2 行目: dynamic は expires が必須/,
    /3 行目: name "poc" が重複/,
    /4 行目: 列の数が 6 ではありません/,
  ]) {
    assert.match(all, re);
  }
  assert.equal(errors.length, 9);
});

test('確認記録の誤りを止める', () => {
  const { errors } = parseLedger(
    ledger({ checks: ['| 2026-10-17 | 3 |', '| 2026-10-01 | many |', '| 2026/12/01 | 51 |'] }),
  );
  assert.deepEqual(errors, [
    '契約の確認記録 2 行目: checked は古い順に並べてください',
    '契約の確認記録 2 行目: zeroTrustUsers は 0〜50 の整数です',
    '契約の確認記録 3 行目: checked は YYYY-MM-DD です',
    '契約の確認記録 3 行目: zeroTrustUsers は 0〜50 の整数です',
  ]);
});

test('最新の確認で Zero Trust の利用ユーザーが 40 人を超えたら警告する', () => {
  assert.equal(parseLedger(ledger({ checks: ['| 2026-10-17 | 41 |'] })).warnings.length, 1);
  assert.deepEqual(parseLedger(ledger({ checks: ['| 2026-10-17 | 41 |', '| 2027-04-17 | 40 |'] })).warnings, []);
});

test('見出し・表・列・区切り行がなければ止める', () => {
  assert.deepEqual(parseLedger('# 公開台帳\n').errors, [
    '見出し "## 公開中のプロジェクト" がありません',
    '見出し "## 契約の確認記録" がありません',
  ]);
  assert.deepEqual(parseLedger('## 公開中のプロジェクト\n\nまだない\n\n## 契約の確認記録\n').errors, [
    '"## 公開中のプロジェクト" の下に表がありません',
    '"## 契約の確認記録" の下に表がありません',
    '3 行目: 表の外に書けるのは決まった見出しと説明文だけです。自由記述は書かないでください',
  ]);
  const text = [
    '## 公開中のプロジェクト',
    '| name | profile |',
    '|---|---|',
    '## 契約の確認記録',
    '| checked | zeroTrustUsers |',
    '| 2026-10-17 | 3 |',
  ].join('\n');
  assert.deepEqual(parseLedger(text).errors, [
    '公開中のプロジェクト の列は name | profile | visibility | expires | repository | published の順にしてください',
    '契約の確認記録 の 2 行目は区切り行（|---|）にしてください',
  ]);
});

test('表の途中で途切れた行を読み落とさず止める', () => {
  const text = ledger({ checks: ['| 2026-10-17 | 3 |', '', '| 2027-04-17 | 45 |'] });
  assert.deepEqual(parseLedger(text).errors, [
    '契約の確認記録 の表が空行などで途切れています。行は表に続けて書いてください',
  ]);
});

test('区切り行の列数が見出しと違えば止める', () => {
  const text = ledger().replace('|---|---|---|---|---|---|', '|---|');
  assert.deepEqual(parseLedger(text).errors, ['公開中のプロジェクト の 2 行目は区切り行（|---|）にしてください']);
});

test('表の外の自由記述を止め、中身は出力しない', () => {
  const text = ledger({ checks: ['| 2026-10-17 | 3 |'] })
    .replace('# 公開台帳\n', '# 公開台帳\n\nhttps://secret.example.com\n')
    .concat('連絡先: me@example.com\n<!-- token -->\n### メモ\n');
  const { errors } = parseLedger(text);
  assert.deepEqual(errors, [
    '3 行目: 表の外に書けるのは決まった見出しと説明文だけです。自由記述は書かないでください',
    '15 行目: 表の外に書けるのは決まった見出しと説明文だけです。自由記述は書かないでください',
    '16 行目: 表の外に書けるのは決まった見出しと説明文だけです。自由記述は書かないでください',
    '17 行目: 表の外に書けるのは決まった見出しと説明文だけです。自由記述は書かないでください',
  ]);
  assert.ok(errors.every((e) => !e.includes('example.com') && !e.includes('token')));
});

test('見出しより前の表も自由記述として止める', () => {
  const text = `| host |\n|---|\n| secret.example.com |\n${ledger()}`;
  assert.deepEqual(parseLedger(text).errors, [
    '1 行目: 表の外に書けるのは決まった見出しと説明文だけです。自由記述は書かないでください',
    '2 行目: 表の外に書けるのは決まった見出しと説明文だけです。自由記述は書かないでください',
    '3 行目: 表の外に書けるのは決まった見出しと説明文だけです。自由記述は書かないでください',
  ]);
});
