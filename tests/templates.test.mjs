import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { validateManifest } from '../src/manifest.mjs';
import { checkWranglerConfig } from '../src/policy.mjs';
import { stripJsonc } from '../src/wrangler-config.mjs';
import { TODAY } from './helpers.mjs';

const read = (name) => readFileSync(new URL(`../templates/${name}`, import.meta.url), 'utf8');

test('雛形の cf-publish.json はそのまま検査を通る', () => {
  for (const name of ['static.cf-publish.json', 'game-limited.cf-publish.json', 'dynamic.cf-publish.json']) {
    assert.deepEqual(validateManifest(JSON.parse(read(name)), { today: TODAY }).errors, [], name);
  }
});

test('限定公開ゲームの wrangler 雛形は、対応する cf-publish.json と組み合わせて通る', () => {
  const manifest = JSON.parse(read('game-limited.cf-publish.json'));
  const config = JSON.parse(stripJsonc(read('game-limited.wrangler.jsonc')));
  assert.deepEqual(checkWranglerConfig(config, manifest).errors, []);
});
