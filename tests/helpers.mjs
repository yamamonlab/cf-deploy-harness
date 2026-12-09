import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const TODAY = '2026-10-17';

/** files: { 相対パス: 中身（文字列）| オブジェクト（JSON として書く） } */
export function makeProject(files) {
  const root = mkdtempSync(join(tmpdir(), 'cfh-test-'));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
  return root;
}

export function staticProject(overrides = {}) {
  return makeProject({
    'cf-publish.json': { name: 'demo', profile: 'static', visibility: 'public', ...overrides.manifest },
    'wrangler.jsonc': {
      name: 'demo',
      compatibility_date: '2026-09-01',
      assets: { directory: './dist' },
      ...overrides.wrangler,
    },
    'dist/index.html': '<!doctype html><title>demo</title>',
    ...overrides.files,
  });
}

export function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { impl, calls };
}

export function captureIo(extra = {}) {
  let out = '';
  let err = '';
  return {
    io: {
      stdout: { write: (s) => { out += s; } },
      stderr: { write: (s) => { err += s; } },
      today: TODAY,
      ...extra,
    },
    get out() { return out; },
    get err() { return err; },
  };
}

const OUT = '.cloudflare/output/v1';

/** cf CLI のプロジェクト。cloudflare.config.ts と、cf build 済みの Build Output を置く */
export function cfProject(overrides = {}) {
  const files = {
    'cf-publish.json': { name: 'demo', profile: 'static', visibility: 'public', ...overrides.manifest },
    'cloudflare.config.ts': 'export default {};\n',
  };
  if (!overrides.noBuild) {
    files[`${OUT}/config.json`] = overrides.root ?? { producer: { name: 'cf', version: '1.0.0' }, buildContext: { isPreview: false } };
    files[`${OUT}/workers/default/worker.config.json`] = overrides.worker ?? {
      name: 'demo',
      compatibilityDate: '2026-12-01',
      assets: { notFoundHandling: '404-page' },
    };
    files[`${OUT}/workers/default/assets/index.html`] = '<!doctype html><title>demo</title>';
  }
  return makeProject({ ...files, ...overrides.files });
}
