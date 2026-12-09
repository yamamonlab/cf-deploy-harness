// wrangler 設定の読み込み。jsonc / json だけを扱い、toml は止める（キーの解釈を自前で持たないため）。

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const WRANGLER_CANDIDATES = ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml'];
const LINE_TERMINATORS = new Set(['\n', '\r', '\u2028', '\u2029']);
// wrangler はこれがあると、ソースの設定ではなく生成済みの設定（Vite プラグインの出力など）でデプロイする
const DEPLOY_REDIRECT = join('.wrangler', 'deploy', 'config.json');

/**
 * @param {string} dir
 * @returns {{ path: string | null, config: Record<string, unknown> | null, errors: string[] }}
 */
export function loadWranglerConfig(dir) {
  if (existsSync(join(dir, DEPLOY_REDIRECT))) {
    return {
      path: null,
      config: null,
      errors: [`${DEPLOY_REDIRECT} があります。wrangler は生成済みの設定でデプロイするため、検査した設定と食い違います（v0.1 は未対応）`],
    };
  }
  const found = WRANGLER_CANDIDATES.filter((name) => existsSync(join(dir, name)));
  if (found.length === 0) {
    return { path: null, config: null, errors: ['wrangler.jsonc / wrangler.json が見つかりません'] };
  }
  if (found.length > 1) {
    return {
      path: null,
      config: null,
      errors: [`wrangler の設定ファイルが複数あります (${found.join(', ')})。1 つにしてください`],
    };
  }
  const path = join(dir, found[0]);
  if (found[0].endsWith('.toml')) {
    return { path, config: null, errors: ['wrangler.toml は未対応です。wrangler.jsonc に移してください'] };
  }
  try {
    const parsed = JSON.parse(stripJsonc(readFileSync(path, 'utf8')));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { path, config: null, errors: [`${found[0]} のトップレベルはオブジェクトである必要があります`] };
    }
    return { path, config: parsed, errors: [] };
  } catch (err) {
    return { path, config: null, errors: [`${found[0]} を読めません: ${err.message}`] };
  }
}

/**
 * JSONC のコメントと末尾カンマを取り除く。文字列の中は触らない。
 * @param {string} text
 */
export function stripJsonc(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      const end = endOfString(text, i);
      out += text.slice(i, end);
      i = end;
    } else if (ch === '/' && text[i + 1] === '/') {
      // jsonc-parser と同じく \r や U+2028/2029 でも行が終わる。\n だけを見ると後ろのキーを読み落とす
      while (i < text.length && !LINE_TERMINATORS.has(text[i])) i += 1;
    } else if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      if (close === -1) throw new Error('閉じられていないコメントがあります');
      out += ' ';
      i = close + 2;
    } else {
      out += ch;
      i += 1;
    }
  }
  return removeTrailingCommas(out);
}

function removeTrailingCommas(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      const end = endOfString(text, i);
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j += 1;
      if (text[j] === '}' || text[j] === ']') {
        i += 1;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function endOfString(text, start) {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === '\\') i += 2;
    else if (text[i] === '"') return i + 1;
    else i += 1;
  }
  throw new Error('閉じられていない文字列があります');
}
