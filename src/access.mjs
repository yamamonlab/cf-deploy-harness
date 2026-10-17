// 限定公開が Access で閉じているかを、Cookie なしのリクエストで確かめる。
// 合格は「*.cloudflareaccess.com へのリダイレクト」だけ。それ以外は保護を確認できないので不合格にする。

import { isValidHostname } from './manifest.mjs';

export const DEFAULT_PROBE_PATHS = Object.freeze(['/', '/index.html', '/__cfh_probe__/not-found']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ACCESS_SUFFIX = '.cloudflareaccess.com';

/**
 * @param {{ hostnames: string[], probePaths?: string[] }} target
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 * @returns {Promise<{ ok: boolean, results: { url: string, ok: boolean, status: number | null, detail: string }[] }>}
 */
export async function verifyAccess(target, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  const paths = target.probePaths ?? DEFAULT_PROBE_PATHS;
  const results = [];
  for (const host of target.hostnames) {
    if (!isValidHostname(host)) {
      results.push({ url: String(host), ok: false, status: null, detail: 'ホスト名として不正です' });
      continue;
    }
    for (const path of paths) {
      const url = `https://${host}${path}`;
      results.push(await probe(url, fetchImpl, timeoutMs));
    }
  }
  return { ok: results.length > 0 && results.every((r) => r.ok), results };
}

async function probe(url, fetchImpl, timeoutMs) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': 'cf-deploy-harness/verify-access' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { url, ok: false, status: null, detail: `接続できません: ${err.message}` };
  }
  // 本文は読まない（限定公開の中身をログに出さないため）。接続だけ解放する
  await res.body?.cancel().catch(() => {});

  if (!REDIRECT_STATUSES.has(res.status)) {
    const exposed = res.status >= 200 && res.status < 300;
    return {
      url,
      ok: false,
      status: res.status,
      detail: exposed ? '中身が返っています。Access で保護されていません' : 'Access の保護を確認できません',
    };
  }
  const location = res.headers.get('location');
  let redirectHost = null;
  try {
    redirectHost = location ? new URL(location, url).hostname : null;
  } catch {
    redirectHost = null;
  }
  if (redirectHost && redirectHost.endsWith(ACCESS_SUFFIX) && redirectHost.length > ACCESS_SUFFIX.length) {
    return { url, ok: true, status: res.status, detail: `Access のログインへ転送 (${redirectHost})` };
  }
  return {
    url,
    ok: false,
    status: res.status,
    detail: `Access 以外へ転送しています (${redirectHost ?? 'Location なし'})`,
  };
}
