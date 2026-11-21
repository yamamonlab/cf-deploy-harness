import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSP = 'content-security-policy';
const CACHE = 'cache-control';
const EDGE_CACHE = new Set(['cdn-cache-control', 'cloudflare-cdn-cache-control', 'surrogate-control']);
const FIELD = /^[!#$%&'*+.^_`|~0-9a-z-]+$/i;
const AGE = new Set(['max-age', 's-maxage', 'stale-while-revalidate', 'stale-if-error']);
const FLAG = new Set(['public', 'private', 'no-store', 'no-cache', 'must-revalidate', 'proxy-revalidate', 'no-transform', 'immutable']);
const SCRIPT = new Set(['default-src', 'script-src', 'script-src-elem', 'script-src-attr']);

export function checkHeaders(dir, { profile, visibility }) {
  const errors = [];
  const warnings = [];
  const game = profile === 'game';
  const limited = visibility === 'limited';
  let rules = [];
  try {
    const file = join(dir, '_headers');
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) return { errors: ['_headers は通常のファイルである必要があります'], warnings };
    if (stat) rules = parseHeaders(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file)), errors);
  } catch {
    return { errors: ['_headers を UTF-8 のテキストとして読めません'], warnings };
  }

  const cacheRules = [];
  let hasGameCsp = false;
  let hasLimitedCache = false;
  for (const rule of rules) {
    let cacheSet = false;
    let cacheReset = false;
    for (const { name, value, line } of rule.headers) {
      const fail = (message) => errors.push(`_headers:${line}: ${message}`);
      if (EDGE_CACHE.has(name) && value !== undefined) {
        fail('Cache-Control を上書きする CDN キャッシュヘッダーは未対応です');
      }
      if (name !== CSP && name !== CACHE) continue;
      if (value === undefined) {
        if (name === CSP || limited || cacheSet || cacheReset) {
          fail('このヘッダーは削除できません（公開時の Cache-Control は同じルールで設定し直せます）');
        } else {
          cacheReset = true;
        }
        continue;
      }
      if (/[^\x20-\x7e\t]/.test(value)) {
        fail('CSP / Cache-Control の値には ASCII の文字だけを使ってください');
        continue;
      }
      if (rule.variables.some((key) => value.includes(`:${key}`))) {
        fail('CSP / Cache-Control の値には URL のプレースホルダーを使えません');
        continue;
      }
      if (name === CSP) {
        if (!safeCsp(value)) fail('Content-Security-Policy に安全な script-src または default-src が必要です');
        else if (rule.catchAll) hasGameCsp = true;
      } else {
        if (!safeCache(value, limited)) {
          fail(limited ? '限定公開の Cache-Control は no-store（任意で private）にしてください'
            : 'Cache-Control に未対応、重複、または矛盾するディレクティブがあります');
        }
        if (cacheSet || (!cacheReset && cacheRules.some((previous) => mayOverlap(previous, rule)))) {
          fail('重なるルールの Cache-Control は結合されます。重なりをなくすか、設定の前に ! Cache-Control を書いてください');
        }
        if (rule.catchAll) hasLimitedCache = true;
        cacheSet = true;
      }
    }
    if (cacheReset && !cacheSet) errors.push(`_headers:${rule.line}: ! Cache-Control の後に Cache-Control を設定してください`);
    if (cacheSet) cacheRules.push(rule);
  }
  if (game && !hasGameCsp) errors.push('_headers の /* に Content-Security-Policy が必要です（Report-Only は不可）');
  if (limited && !hasLimitedCache) errors.push('_headers の /* に Cache-Control: no-store が必要です（限定公開の静的アセット）');
  if (profile === 'dynamic') warnings.push('_headers の検査は静的アセットのみです。Worker が生成する応答は別途確認してください');
  return { errors, warnings };
}

function parseHeaders(source, errors) {
  const rules = [];
  const patterns = new Set();
  let rule;
  for (const [i, raw] of source.split(/\r?\n/).entries()) {
    const line = i + 1;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (raw.length > 2000) {
      errors.push(`_headers:${line}: 1 行の上限 2,000 文字を超えています`);
      continue;
    }
    // Cloudflare はインデントに関係なく、URL らしい行をヘッダーより先に判定する。
    if (/^(?:[^\s]+:\/\/|\/)/.test(trimmed) || !/^[ \t]/.test(raw)) {
      if (rules.length === 100) {
        errors.push(`_headers:${line}: ルールの上限 100 件を超えています`);
        break;
      }
      rule = parsePattern(trimmed, line);
      if (!rule) errors.push(`_headers:${line}: パスまたは HTTPS の URL パターンが不正です`);
      else {
        if (patterns.has(trimmed)) errors.push(`_headers:${line}: 同じ URL パターンは 1 つのルールにまとめてください`);
        patterns.add(trimmed);
        rules.push(rule);
      }
      continue;
    }
    const match = /^! ([^\s]+)$/.exec(trimmed) ?? /^([^:]+):[ \t]*(.+)$/.exec(trimmed);
    if (!rule || !match || !FIELD.test(match[1]) || /[\x00-\x08\x0a-\x1f\x7f]|[^\x00-\xff]/.test(trimmed)) {
      errors.push(`_headers:${line}: ルールの下に「ヘッダー名: 値」または「! ヘッダー名」を書いてください`);
      continue;
    }
    rule.headers.push({ name: match[1].toLowerCase(), value: match[2], line });
  }
  for (const { line, headers } of rules) {
    if (!headers.length) errors.push(`_headers:${line}: ルールにヘッダーがありません`);
  }
  return rules;
}

function parsePattern(pattern, line) {
  const match = /^(?:https:\/\/([^/]+))?(\/[^\s?#\\]*)$/.exec(pattern);
  if (!match) return null;
  const [, host, path] = match;
  if (path.startsWith('//') || new URL(`https://example.invalid${path}`).pathname !== path) return null;
  if (host && !/^(?:[a-z0-9*-]+|:[a-zA-Z]\w*)(?:\.(?:[a-z0-9*-]+|:[a-zA-Z]\w*))*$/.test(host)) return null;
  const variables = references(pattern);
  const splats = pattern.match(/\*/g) ?? [];
  if (splats.length) variables.push('splat');
  if (splats.length > 1 || new Set(variables).size !== variables.length) return null;
  return { line, host, path, catchAll: pattern === '/*', variables, headers: [] };
}

function references(value) {
  return [...value.matchAll(/:([a-z]\w*)/gi)].map(([, name]) => name);
}

// パターンの固定部分で非重複を証明できない場合は、重複しうるものとする。
function mayOverlap(a, b) {
  const fixedHost = (host) => host && !/[:*]/.test(host);
  if (fixedHost(a.host) && fixedHost(b.host) && a.host !== b.host) return false;
  const prefix = (path) => path.split(/[:*%]/, 1)[0];
  const left = prefix(a.path);
  const right = prefix(b.path);
  if (left === a.path && right === b.path) return left === right;
  if (left === a.path) return left.startsWith(right);
  if (right === b.path) return right.startsWith(left);
  return left.startsWith(right) || right.startsWith(left);
}

function safeCache(value, limited) {
  const directives = new Map();
  for (const part of value.toLowerCase().split(',')) {
    const match = /^([a-z-]+)(?:=(\d+))?$/.exec(part.trim());
    if (!match) return false;
    const [, name, age] = match;
    if (directives.has(name) || (age === undefined ? !FLAG.has(name) : !AGE.has(name) || !Number.isSafeInteger(Number(age)))) return false;
    directives.set(name, age);
  }
  if (limited) return directives.has('no-store') && [...directives.keys()].every((name) => name === 'no-store' || name === 'private');
  const has = (name) => directives.has(name);
  if (has('private') && (has('public') || has('s-maxage'))) return false;
  const cacheable = has('public') || has('immutable') || [...AGE].some(has);
  if (has('no-store') && cacheable) return false;
  return !has('immutable') || (Number(directives.get('max-age')) > 0 && !has('no-cache'));
}

function safeCsp(value) {
  if (value.includes(',')) return false;
  const directives = new Set();
  for (const part of value.toLowerCase().split(';')) {
    if (!part.trim()) continue;
    const [name, ...sources] = part.trim().split(/[ \t]+/);
    if (!/^[a-z][a-z0-9-]*$/.test(name) || directives.has(name)) return false;
    if (SCRIPT.has(name) && (!sources.length || !sources.every(safeScriptSource))) return false;
    if (sources.includes("'none'") && sources.length > 1) return false;
    directives.add(name);
  }
  return directives.has('script-src') || directives.has('default-src');
}

function safeScriptSource(source) {
  return source === "'self'" || source === "'none'"
    || /^'sha(?:256|384|512)-[a-z\d+/_-]+={0,2}'$/.test(source)
    || /^https:\/\/[a-z\d-]+(?:\.[a-z\d-]+)*(?::\d+)?(?:\/[^\s*]*)?$/.test(source);
}
