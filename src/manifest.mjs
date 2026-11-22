// cf-publish.json の検証。未知のキーは止める（許可リスト方式）。

export const PROFILES = Object.freeze(['static', 'game', 'dynamic']);
export const VISIBILITIES = Object.freeze(['public', 'limited']);

const TOP_KEYS = new Set(['$schema', 'name', 'profile', 'visibility', 'expires', 'access']);
const ACCESS_KEYS = new Set(['hostnames', 'probePaths']);

// wrangler の Worker 名と同じ制約（英小文字・数字・ハイフン、63 文字まで）
const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// 期限を遠くに置けば実質無期限になるので、延長は最長 90 日ずつにする
export const MAX_EXPIRES_DAYS = 90;

/**
 * @param {unknown} raw cf-publish.json を JSON.parse した値
 * @param {{ today: string }} options today は YYYY-MM-DD
 * @returns {{ manifest: object | null, errors: string[] }}
 */
export function validateManifest(raw, { today }) {
  const errors = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { manifest: null, errors: ['cf-publish.json はオブジェクトである必要があります'] };
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);

  for (const key of Object.keys(obj)) {
    if (!TOP_KEYS.has(key)) errors.push(`cf-publish.json に未知のキー "${key}" があります`);
  }

  if (typeof obj.name !== 'string' || !NAME_RE.test(obj.name)) {
    errors.push('name は英小文字・数字・ハイフンの Worker 名で指定してください');
  }
  if (typeof obj.profile !== 'string' || !PROFILES.includes(obj.profile)) {
    errors.push(`profile は ${PROFILES.join(' / ')} のいずれかです`);
  }
  if (typeof obj.visibility !== 'string' || !VISIBILITIES.includes(obj.visibility)) {
    errors.push(`visibility は ${VISIBILITIES.join(' / ')} のいずれかです`);
  }

  if (obj.expires !== undefined) {
    if (!isValidDate(obj.expires)) {
      errors.push('expires は実在する日付を YYYY-MM-DD で指定してください');
    } else if (obj.expires < today) {
      errors.push(`expires (${obj.expires}) を過ぎています。延長するか、Cloudflare から削除してください`);
    } else if (daysBetween(today, obj.expires) > MAX_EXPIRES_DAYS) {
      errors.push(`expires は今日から ${MAX_EXPIRES_DAYS} 日以内にしてください（続けるなら期限が来た時に延長する）`);
    }
  } else if (obj.profile === 'dynamic') {
    errors.push('profile が dynamic のときは expires（使用期限）が必須です');
  }

  errors.push(...validateAccess(obj.access, obj.visibility));

  return { manifest: errors.length === 0 ? obj : null, errors };
}

function validateAccess(access, visibility) {
  if (access === undefined) {
    return visibility === 'limited' ? ['visibility が limited のときは access.hostnames が必須です'] : [];
  }
  if (access === null || typeof access !== 'object' || Array.isArray(access)) {
    return ['access はオブジェクトである必要があります'];
  }
  const errors = [];
  for (const key of Object.keys(access)) {
    if (!ACCESS_KEYS.has(key)) errors.push(`access に未知のキー "${key}" があります`);
  }
  const { hostnames, probePaths } = /** @type {Record<string, unknown>} */ (access);
  if (!Array.isArray(hostnames) || hostnames.length === 0) {
    errors.push('access.hostnames には 1 つ以上のホスト名が必要です');
  } else {
    for (const host of hostnames) {
      if (typeof host !== 'string' || !HOSTNAME_RE.test(host)) {
        errors.push(`access.hostnames の "${String(host)}" はホスト名ではありません（https:// やパスを付けない）`);
      }
    }
  }
  if (probePaths !== undefined) {
    if (!Array.isArray(probePaths) || probePaths.length === 0) {
      errors.push('access.probePaths は 1 つ以上のパスの配列です');
    } else {
      for (const p of probePaths) {
        if (typeof p !== 'string' || !p.startsWith('/') || p.startsWith('//')) {
          errors.push(`access.probePaths の "${String(p)}" は / で始まるパスにしてください`);
        }
      }
    }
  }
  if (visibility === 'public') {
    errors.push('visibility が public なのに access があります。限定公開なら limited にしてください');
  }
  return errors;
}

export function isValidHostname(host) {
  return typeof host === 'string' && HOSTNAME_RE.test(host);
}

export function isValidWorkerName(name) {
  return typeof name === 'string' && NAME_RE.test(name);
}

export function isProfile(value) {
  return PROFILES.includes(value);
}

export function isVisibility(value) {
  return VISIBILITIES.includes(value);
}

export function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
