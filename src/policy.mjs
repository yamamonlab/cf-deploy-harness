// profile ごとの wrangler 設定の許可リスト。ここにないキーは、有料機能かどうかを問わず止める。
// 新しいキーを足すときは、無料プランで上限を超えたら「止まる」ことを確かめてから（DESIGN.md §3.3）。

const COMMON_KEYS = ['$schema', 'name', 'compatibility_date', 'compatibility_flags', 'assets', 'workers_dev', 'preview_urls', 'routes'];

const ALLOWED_KEYS = Object.freeze({
  static: new Set(COMMON_KEYS),
  game: new Set(COMMON_KEYS),
  dynamic: new Set([...COMMON_KEYS, 'main', 'd1_databases', 'kv_namespaces', 'ai', 'vars', 'observability', 'ratelimits']),
});

const STATIC_ASSET_KEYS = new Set(['directory', 'not_found_handling', 'html_handling']);
const DYNAMIC_ASSET_KEYS = new Set([...STATIC_ASSET_KEYS, 'binding', 'run_worker_first']);

// 止める理由を利用者に伝えるための説明。許可リストの判定には使わない。
const REASONS = Object.freeze({
  __proto__: null,
  r2_buckets: 'R2 は無料枠を超えると止まらず請求されます',
  queues: 'Queues は自己再投入で暴走した事例があり、v0.1 では止めています',
  durable_objects: 'Durable Objects はアラームの再予約で暴走した事例があり、v0.1 では止めています',
  workflows: 'Workflows は v0.1 では許可していません',
  dispatch_namespaces: 'Workers for Platforms は有料の契約です',
  hyperdrive: 'Hyperdrive は v0.1 では許可していません',
  vectorize: 'Vectorize は v0.1 では許可していません',
  browser: 'Browser Rendering は v0.1 では許可していません',
  triggers: 'Cron Triggers は呼び出し回数の見積もりが要るため v0.1 では止めています',
  usage_model: 'プラン依存の設定です',
  limits: 'プラン依存の設定です',
  placement: 'プラン依存の設定です',
  env: '環境ごとの上書きは検査をすり抜けるため v0.1 では止めています',
  main: 'static / game では Worker のコードを置けません。必要なら profile を dynamic にしてください',
});

/**
 * @param {Record<string, unknown>} config wrangler 設定
 * @param {{ name: string, profile: 'static'|'game'|'dynamic', visibility: 'public'|'limited', access?: { hostnames: string[] } }} manifest
 * @param {{ label?: string }} [options] エラー文に出す設定の呼び名（cf のビルド出力も wrangler の形に読み替えて検査する）
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function checkWranglerConfig(config, manifest, { label = 'wrangler 設定' } = {}) {
  const errors = [];
  const warnings = [];
  const allowed = ALLOWED_KEYS[manifest.profile];

  if (config.name !== manifest.name) {
    errors.push(`${label}の name (${String(config.name)}) と cf-publish.json の name (${manifest.name}) が一致しません`);
  }

  for (const key of Object.keys(config)) {
    if (!allowed.has(key)) {
      const reason = REASONS[key.replace(/^cf:/, '')] ?? '許可リストにないキーです';
      errors.push(`${label}の "${key}" は profile ${manifest.profile} では使えません: ${reason}`);
    }
  }

  errors.push(...checkAssets(config.assets, manifest.profile));

  if (allowed.has('ratelimits') && config.ratelimits !== undefined) {
    errors.push(...checkRatelimits(config.ratelimits));
  }

  if (manifest.visibility === 'limited') {
    errors.push(...checkLimited(config, manifest));
  }

  if (manifest.profile === 'dynamic' && config.observability !== undefined) {
    warnings.push('observability はログの件数に無料枠があります。超えた時の挙動を Cloudflare で確かめてください');
  }

  return { errors, warnings };
}

function checkAssets(assets, profile) {
  if (assets === undefined) {
    return profile === 'dynamic' ? [] : ['static / game では assets.directory が必要です'];
  }
  if (assets === null || typeof assets !== 'object' || Array.isArray(assets)) {
    return ['assets はオブジェクトである必要があります'];
  }
  const errors = [];
  const allowedAssetKeys = profile === 'dynamic' ? DYNAMIC_ASSET_KEYS : STATIC_ASSET_KEYS;
  for (const key of Object.keys(assets)) {
    if (!allowedAssetKeys.has(key)) {
      errors.push(`assets の "${key}" は profile ${profile} では使えません`);
    }
  }
  if (typeof assets.directory !== 'string' || assets.directory.length === 0) {
    errors.push('assets.directory が必要です');
  }
  return errors;
}

// Workers Rate Limiting バインディング（DESIGN.md §3.1）。保存も課金メーターもないカウンターなので dynamic で許可する。
// 形が崩れていると検査をすり抜ける余地が出るため、キーと値も許可リストで確かめる。
const RATELIMIT_KEYS = new Set(['name', 'namespace_id', 'simple']);
const RATELIMIT_SIMPLE_KEYS = new Set(['limit', 'period']);
// 公式ドキュメントで period は 10 か 60 のどちらか（2026-12-08 確認）
const RATELIMIT_PERIODS = new Set([10, 60]);

function checkRatelimits(ratelimits) {
  if (!Array.isArray(ratelimits)) return ['ratelimits は配列である必要があります'];
  const errors = [];
  ratelimits.forEach((entry, i) => {
    const at = `ratelimits[${i}]`;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${at} はオブジェクトである必要があります`);
      return;
    }
    for (const key of Object.keys(entry)) {
      if (!RATELIMIT_KEYS.has(key)) errors.push(`${at} の "${key}" は許可していません`);
    }
    if (typeof entry.name !== 'string' || entry.name.length === 0) {
      errors.push(`${at}.name が必要です`);
    }
    if (typeof entry.namespace_id !== 'string' || !/^[1-9]\d*$/.test(entry.namespace_id)) {
      errors.push(`${at}.namespace_id は正の整数を文字列で指定してください`);
    }
    const simple = entry.simple;
    if (simple === null || typeof simple !== 'object' || Array.isArray(simple)) {
      errors.push(`${at}.simple が必要です`);
      return;
    }
    for (const key of Object.keys(simple)) {
      if (!RATELIMIT_SIMPLE_KEYS.has(key)) errors.push(`${at}.simple の "${key}" は許可していません`);
    }
    if (!Number.isInteger(simple.limit) || simple.limit < 1) {
      errors.push(`${at}.simple.limit は 1 以上の整数で指定してください`);
    }
    if (!RATELIMIT_PERIODS.has(simple.period)) {
      errors.push(`${at}.simple.period は 10 か 60 で指定してください`);
    }
  });
  return errors;
}

function checkLimited(config, manifest) {
  const errors = [];
  const hostnames = manifest.access?.hostnames ?? [];
  if (config.preview_urls !== false) {
    errors.push('限定公開では "preview_urls": false が必要です（バージョンごとのプレビュー URL は Access の保護から漏れるため）');
  }
  // workers_dev は既定で有効。明示的に false でない限り *.workers.dev で公開される
  if (config.workers_dev !== false) {
    const own = new RegExp(`^${escapeRegExp(manifest.name)}\\.[a-z0-9-]+\\.workers\\.dev$`);
    if (!hostnames.some((h) => own.test(h))) {
      errors.push(
        `workers_dev が有効なので ${manifest.name}.<サブドメイン>.workers.dev でも公開されます。` +
          'access.hostnames に入れて Access で保護するか、"workers_dev": false にしてください',
      );
    }
  }
  errors.push(...checkLimitedRoutes(config.routes, hostnames));
  return errors;
}

const ROUTE_KEYS = new Set(['pattern', 'custom_domain', 'zone_name', 'zone_id']);

// 限定公開では、配信先のホスト名がすべて access.hostnames に入っている必要がある。
// verify-access は宣言されたホストしか調べないので、宣言漏れのルートは素通りになる。
function checkLimitedRoutes(routes, hostnames) {
  if (routes === undefined) return [];
  if (!Array.isArray(routes)) return ['routes は配列である必要があります'];
  const errors = [];
  for (const route of routes) {
    const isObject = route !== null && typeof route === 'object' && !Array.isArray(route);
    const pattern = typeof route === 'string' ? route : isObject ? route.pattern : undefined;
    if (typeof pattern !== 'string') {
      errors.push('routes の各要素は文字列か { "pattern": ... } である必要があります');
      continue;
    }
    if (isObject) {
      for (const key of Object.keys(route)) {
        if (!ROUTE_KEYS.has(key)) errors.push(`routes の "${key}" は許可していません`);
      }
    }
    const { host, path } = splitPattern(pattern);
    if (host.includes('*')) {
      errors.push(`限定公開ではワイルドカードのルート (${pattern}) を使えません。ホスト名を 1 つずつ書いてください`);
    } else if (path !== '' && path !== '*') {
      errors.push(`限定公開ではパス付きのルート (${pattern}) を使えません。verify-access で閉じていることを確かめられないためです`);
    } else if (!hostnames.includes(host)) {
      errors.push(`ルート ${pattern} のホスト名 ${host} が access.hostnames にありません。Access で保護されていない可能性があります`);
    }
  }
  return errors;
}

function splitPattern(pattern) {
  const withoutScheme = pattern.replace(/^https?:\/\//, '');
  const slash = withoutScheme.indexOf('/');
  if (slash === -1) return { host: withoutScheme.toLowerCase(), path: '' };
  return { host: withoutScheme.slice(0, slash).toLowerCase(), path: withoutScheme.slice(slash + 1) };
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
