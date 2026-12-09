// cf CLI（Cloudflare CLI 1.0）のプロジェクトの読み込み。
// cloudflare.config.ts は TypeScript でロジックを持てるので、静的には読まない。
// 代わりに `cf build` が書く Build Output（.cloudflare/output/v1/）を読み、wrangler 設定と同じ形に読み替えて
// policy.mjs の許可リストで検査する。`cfh deploy` は同じ Build Output を `cf deploy --prebuilt` でアップロードするので、
// 検査したものとデプロイするものが一致する（DESIGN.md §4.7）。

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export const CF_CONFIG_FILE = 'cloudflare.config.ts';
export const BUILD_OUTPUT_DIR = join('.cloudflare', 'output', 'v1');

// cf のバインディングの type と、読み替え先の wrangler 設定のキー。
// ここにない type は、読み替えずに許可リスト外として止める（fail-closed）。
const DENIED_BINDINGS = {
  r2: 'r2_buckets',
  queue: 'queues',
  'durable-object': 'durable_objects',
  workflow: 'workflows',
  'dispatch-namespace': 'dispatch_namespaces',
  hyperdrive: 'hyperdrive',
  vectorize: 'vectorize',
  browser: 'browser',
  worker: 'services',
  secret: 'secrets',
};

// worker.config.json のキーのうち、名前だけが違うもの
const RENAMED_KEYS = {
  name: 'name',
  compatibilityDate: 'compatibility_date',
  compatibilityFlags: 'compatibility_flags',
  workersDev: 'workers_dev',
  previewUrls: 'preview_urls',
  observability: 'observability',
};

// 読み替え先を持たないキーには、この接頭辞を付けて許可リストと衝突させない。
// 名前をそのまま残すと、worker.config.json に "preview_urls" や "routes" などの wrangler 名のキーを書くだけで許可リストに入ってしまう
const UNMAPPED = 'cf:';

// Build Output のうち、読み方を確かめたものだけを許す。それ以外のキーやファイルがあれば止める（fail-closed）
const ROOT_KEYS = new Set(['producer', 'buildContext', 'settings']);
const BUILD_CONTEXT_KEYS = new Set(['isPreview', 'mode']);
// cloudflare.config.ts の accountId はここに記録される。デプロイ先の選択だけで、課金や公開範囲は変えない
const SETTINGS_KEYS = new Set(['accountId']);
const OUTPUT_ENTRIES = new Set(['config.json', 'workers']);
const WORKER_ENTRIES = new Set(['worker.config.json', 'assets', 'bundle']);
// cf deploy --prebuilt は --worker がなければ default の Worker を出す
const WORKER_DIR = 'default';

const ASSET_KEYS = {
  notFoundHandling: 'not_found_handling',
  htmlHandling: 'html_handling',
  runWorkerFirst: 'run_worker_first',
};

/** @param {string} dir */
export function hasCfConfig(dir) {
  return existsSync(join(dir, CF_CONFIG_FILE));
}

/**
 * @param {string} dir プロジェクトのディレクトリ
 * @returns {{ path: string | null, config: Record<string, unknown> | null, errors: string[], info: string[], digest?: string }}
 */
export function loadBuildOutput(dir) {
  const fail = (message) => ({ path: null, config: null, errors: [message], info: [] });
  const outputDir = join(dir, BUILD_OUTPUT_DIR);
  // 読む前に要約を取る。preflight の最後にもう一度取り、検査の途中で書き換わっていないことを確かめる
  const digest = digestOutput(dir);
  // シンボリックリンクがあると、要約が変わらないままリンク先を差し替えられる。assets/ の中は scanAssets が止める
  const links = findLinks(dir);
  if (links.length > 0) {
    return fail(`ビルド出力にシンボリックリンクなど、普通のファイルでもディレクトリでもないものがあります: ${links.join(', ')}`);
  }
  const rootConfigPath = join(outputDir, 'config.json');
  if (!existsSync(rootConfigPath)) {
    return fail(`${CF_CONFIG_FILE} がありますが、ビルド出力 (${join(BUILD_OUTPUT_DIR, 'config.json')}) がありません。cf build してから実行してください`);
  }
  const root = readJsonObject(rootConfigPath);
  if (root.error) return fail(`${join(BUILD_OUTPUT_DIR, 'config.json')} を読めません: ${root.error}`);

  // 設定を直したあとにビルドし直していないと、検査する出力が古いままになる
  if (statSync(join(dir, CF_CONFIG_FILE)).mtimeMs > statSync(rootConfigPath).mtimeMs) {
    return fail(`ビルド出力が ${CF_CONFIG_FILE} より古いです。cf build し直してから実行してください`);
  }

  const context = root.value.buildContext;
  if (context === null || typeof context !== 'object' || context.isPreview !== false) {
    return fail('ビルド出力がプレビュー用か、種類を確かめられません。プレビュー用のビルドは検査の対象外です（cf build で作り直してください）');
  }
  const unknown = [
    ...Object.keys(root.value).filter((key) => !ROOT_KEYS.has(key)).map((key) => `config.json の "${key}"`),
    ...Object.keys(context).filter((key) => !BUILD_CONTEXT_KEYS.has(key)).map((key) => `config.json の "buildContext.${key}"`),
    ...settingsProblems(root.value.settings),
    ...unknownEntries(outputDir, OUTPUT_ENTRIES).map((name) => join(BUILD_OUTPUT_DIR, name)),
  ];
  if (unknown.length > 0) return fail(`ビルド出力に、読み方を確かめていないものがあります: ${unknown.join(', ')}`);

  // workers/ の下は、本物のディレクトリの default が 1 つだけであること。シンボリックリンクやファイルも数える
  const workersDir = join(outputDir, 'workers');
  const workers = existsSync(workersDir) && lstatSync(workersDir).isDirectory() ? readdirSync(workersDir) : [];
  if (workers.length !== 1 || workers[0] !== WORKER_DIR || !lstatSync(join(workersDir, WORKER_DIR)).isDirectory()) {
    return fail(`ビルド出力の Worker は ${join(BUILD_OUTPUT_DIR, 'workers', WORKER_DIR)} の 1 つだけである必要があります（見つかったもの: ${workers.join(', ') || 'なし'}）`);
  }
  const workerRel = join(BUILD_OUTPUT_DIR, 'workers', WORKER_DIR);
  const strayInWorker = unknownEntries(join(dir, workerRel), WORKER_ENTRIES);
  if (strayInWorker.length > 0) {
    return fail(`ビルド出力に、読み方を確かめていないものがあります: ${strayInWorker.map((name) => join(workerRel, name)).join(', ')}`);
  }
  const workerConfigPath = join(dir, workerRel, 'worker.config.json');
  if (!existsSync(workerConfigPath)) return fail(`${join(workerRel, 'worker.config.json')} がありません`);
  const worker = readJsonObject(workerConfigPath);
  if (worker.error) return fail(`${join(workerRel, 'worker.config.json')} を読めません: ${worker.error}`);

  const { config, errors } = toWranglerShape(worker.value, {
    assetDir: existsSync(join(dir, workerRel, 'assets')) ? `./${join(workerRel, 'assets')}` : undefined,
    hasBundle: existsSync(join(dir, workerRel, 'bundle')),
  });
  const producer = root.value.producer;
  const info = [
    `cf のビルド出力を検査します (${workerRel}${typeof context.mode === 'string' ? `, mode=${context.mode}` : ''}` +
      `${producer && typeof producer.name === 'string' ? `, producer=${producer.name} ${String(producer.version)}` : ''})`,
  ];
  return { path: workerConfigPath, config, errors, info, digest };
}

/**
 * worker.config.json（camelCase、バインディングは env に type 付きで並ぶ）を wrangler 設定の形に読み替える。
 * 名前の対応がわからないキーは `cf:` を付けて、policy.mjs の許可リストで止める。
 * @param {Record<string, unknown>} worker
 * @param {{ assetDir?: string, hasBundle: boolean }} output
 */
export function toWranglerShape(worker, { assetDir, hasBundle }) {
  const config = {};
  const errors = [];
  const routes = [];

  for (const [key, value] of Object.entries(worker)) {
    if (Object.hasOwn(RENAMED_KEYS, key)) config[RENAMED_KEYS[key]] = value;
    else if (key === 'assets' || key === 'env' || key === 'manifest') continue;
    else if (key === 'domains') readDomains(value, routes, config);
    else if (key === 'triggers') readTriggers(value, routes, config);
    else config[UNMAPPED + key] = value;
  }
  if (routes.length > 0) config.routes = routes;

  // Worker のコードがあれば wrangler の main に当たる（static / game では止まる）
  if (worker.manifest !== undefined || hasBundle) {
    const main = worker.manifest?.mainModule;
    config.main = typeof main === 'string' ? main : '(bundle)';
  }

  const assets = readAssets(worker.assets, assetDir);
  if (assets !== undefined) config.assets = assets;

  if (worker.env !== undefined) {
    if (worker.env === null || typeof worker.env !== 'object' || Array.isArray(worker.env)) {
      errors.push('ビルド出力の env はオブジェクトである必要があります');
    } else {
      readBindings(worker.env, config, errors);
    }
  }
  return { config, errors };
}

function readAssets(assets, assetDir) {
  if (assets === undefined && assetDir === undefined) return undefined;
  if (assets !== undefined && (assets === null || typeof assets !== 'object' || Array.isArray(assets))) return assets;
  const out = {};
  for (const [key, value] of Object.entries(assets ?? {})) {
    out[Object.hasOwn(ASSET_KEYS, key) ? ASSET_KEYS[key] : UNMAPPED + key] = value;
  }
  // 走査するのは、実際にアップロードする出力の assets/ だけ。worker.config.json の値では決めない
  if (assetDir !== undefined) out.directory = assetDir;
  return out;
}

// 文字列のカスタムドメインだけ読み替える。オブジェクト形式（プレビュー向けの指定など）は形が崩れたルートとして止める
function readDomains(domains, routes, config) {
  if (!Array.isArray(domains)) {
    config[`${UNMAPPED}domains`] = domains;
    return;
  }
  for (const domain of domains) {
    routes.push(typeof domain === 'string' ? { pattern: domain, custom_domain: true } : domain);
  }
}

// fetch のトリガーだけがルートに当たる。cron やキューなどは wrangler の triggers 相当として止める
function readTriggers(triggers, routes, config) {
  if (!Array.isArray(triggers)) {
    config.triggers = triggers;
    return;
  }
  const others = [];
  for (const trigger of triggers) {
    if (trigger !== null && typeof trigger === 'object' && trigger.type === 'fetch') {
      // pattern と zone 以外は読み替えず、ルートの未知のキーとして止める
      const route = {};
      for (const [key, value] of Object.entries(trigger)) {
        if (key === 'type') continue;
        route[key === 'pattern' ? 'pattern' : key === 'zone' ? 'zone_name' : UNMAPPED + key] = value;
      }
      routes.push(route);
    } else {
      others.push(trigger);
    }
  }
  if (others.length > 0) config.triggers = others;
}

function readBindings(env, config, errors) {
  const push = (key, entry) => {
    config[key] = [...(config[key] ?? []), entry];
  };
  for (const [name, binding] of Object.entries(env)) {
    if (binding === null || typeof binding !== 'object' || typeof binding.type !== 'string') {
      errors.push(`ビルド出力の env.${name} の形を読めません`);
      continue;
    }
    const { type, ...props } = binding;
    if (type === 'assets') {
      if (config.assets?.binding !== undefined) errors.push('assets のバインディングが複数あります');
      config.assets = { ...(config.assets ?? {}), binding: name };
    } else if (type === 'text' || type === 'json') {
      config.vars = { ...(config.vars ?? {}), [name]: props.value };
    } else if (type === 'd1') {
      push('d1_databases', { binding: name, ...props });
    } else if (type === 'kv') {
      push('kv_namespaces', { binding: name, ...props });
    } else if (type === 'ai') {
      if (config.ai !== undefined) errors.push('ai のバインディングが複数あります');
      config.ai = { binding: name, ...props };
    } else if (type === 'rate-limit') {
      // namespace の名前だけ wrangler（namespace_id）と違う。他のキーは checkRatelimits の許可リストで確かめる
      const { namespace, ...rest } = props;
      push('ratelimits', { name, namespace_id: namespace, ...rest });
    } else if (Object.hasOwn(DENIED_BINDINGS, type)) {
      push(DENIED_BINDINGS[type], { binding: name });
    } else {
      // 読み替え先を持たない type。キー名に type を残して、許可リストにないキーとして止める
      push(`${type} バインディング`, { binding: name });
    }
  }
}

function readJsonObject(path) {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { error: 'トップレベルはオブジェクトである必要があります' };
    }
    return { value };
  } catch (err) {
    return { error: err.message };
  }
}

function settingsProblems(settings) {
  if (settings === undefined) return [];
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) return ['config.json の "settings"（オブジェクトでない）'];
  return Object.keys(settings).filter((key) => !SETTINGS_KEYS.has(key)).map((key) => `config.json の "settings.${key}"`);
}

function unknownEntries(dir, allowed) {
  // .DS_Store なども止める（Finder で開くと作られる）。エラー文には名前が出るので、消して cf build し直せばよい
  return readdirSync(dir).filter((name) => !allowed.has(name));
}

// .cloudflare/ から出力の中までを歩き、assets/ の外にあるリンクなどを集める
function findLinks(dir) {
  const found = [];
  const parts = BUILD_OUTPUT_DIR.split(/[\\/]/);
  for (let i = 1; i <= parts.length; i += 1) {
    const rel = join(...parts.slice(0, i));
    if (existsSync(join(dir, rel)) && lstatSync(join(dir, rel)).isSymbolicLink()) return [rel];
  }
  const walk = (current) => {
    if (!existsSync(join(dir, current))) return;
    for (const name of readdirSync(join(dir, current))) {
      const rel = join(current, name);
      const stat = lstatSync(join(dir, rel));
      if (stat.isDirectory()) {
        if (name !== 'assets' || current !== join(BUILD_OUTPUT_DIR, 'workers', WORKER_DIR)) walk(rel);
      } else if (!stat.isFile()) {
        found.push(rel);
      }
    }
  };
  walk(BUILD_OUTPUT_DIR);
  return found;
}

/**
 * ビルド出力の全ファイルのパスと中身から作る要約。preflight の後、cf deploy の直前にもう一度計算し、
 * 検査からデプロイまでの間に出力が書き換わっていないことを確かめる（cfh deploy が使う）。
 * @param {string} dir プロジェクトのディレクトリ
 */
export function digestOutput(dir) {
  const root = join(dir, BUILD_OUTPUT_DIR);
  const hash = createHash('sha256');
  const walk = (current) => {
    for (const name of readdirSync(current).sort()) {
      const full = join(current, name);
      const stat = lstatSync(full);
      hash.update(`${relative(root, full)}\0${stat.isDirectory() ? 'd' : stat.isSymbolicLink() ? 'l' : 'f'}\0`);
      if (stat.isDirectory()) walk(full);
      else if (stat.isFile()) hash.update(readFileSync(full));
    }
  };
  if (existsSync(root)) walk(root);
  return hash.digest('hex');
}
