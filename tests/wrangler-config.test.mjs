import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadWranglerConfig, stripJsonc } from '../src/wrangler-config.mjs';
import { makeProject } from './helpers.mjs';

test('コメントと末尾カンマを取り除き、文字列の中は残す', () => {
  const text = `{
    // 行コメント
    "url": "https://example.com/a,}", /* ブロック */
    "list": ["//x", "a\\"b",],
  }`;
  assert.deepEqual(JSON.parse(stripJsonc(text)), { url: 'https://example.com/a,}', list: ['//x', 'a"b'] });
});

test('閉じていないコメント・文字列はエラーにする', () => {
  assert.throws(() => stripJsonc('{ /* x '), /閉じられていないコメント/);
  assert.throws(() => stripJsonc('{ "a'), /閉じられていない文字列/);
});

test('jsonc を読む', () => {
  const dir = makeProject({ 'wrangler.jsonc': '{ "name": "demo", // c\n }' });
  const { config, errors } = loadWranglerConfig(dir);
  assert.deepEqual(errors, []);
  assert.equal(config.name, 'demo');
});

test('トークンの途中にブロックコメントがある設定は読まない', () => {
  const dir = makeProject({ 'wrangler.jsonc': '{ "workers_dev": tr/**/ue }' });
  const { config, errors } = loadWranglerConfig(dir);
  assert.equal(config, null);
  assert.match(errors.join(), /wrangler\.jsonc を読めません/);
});

test('設定がない・複数ある・toml・壊れている・配列のときは止める', () => {
  assert.match(loadWranglerConfig(makeProject({ 'x.txt': '' })).errors.join(), /見つかりません/);
  assert.match(
    loadWranglerConfig(makeProject({ 'wrangler.jsonc': '{}', 'wrangler.json': '{}' })).errors.join(),
    /複数あります/,
  );
  assert.match(loadWranglerConfig(makeProject({ 'wrangler.toml': 'name="x"' })).errors.join(), /toml は未対応/);
  assert.match(loadWranglerConfig(makeProject({ 'wrangler.json': '{ name: ' })).errors.join(), /読めません/);
  assert.match(loadWranglerConfig(makeProject({ 'wrangler.json': '[]' })).errors.join(), /オブジェクト/);
});
