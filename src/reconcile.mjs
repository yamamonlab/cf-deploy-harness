import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseLedger } from './ledger.mjs';
import { isValidDate, isValidWorkerName, validateManifest } from './manifest.mjs';

const DEFAULT_LEDGER = fileURLToPath(new URL('../docs/ledger.md', import.meta.url));

export function runReconcile(projectDir, { resourcesPath, ledgerPath = DEFAULT_LEDGER, manifestPaths = [], today }) {
  const errors = [];
  const warnings = [];
  const info = [];
  const readJson = (path, label) => {
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      errors.push(`${label} を読めません（JSON ファイルを指定してください）`);
      return undefined;
    }
  };
  let projects = [];
  let ledgerValid = false;
  try {
    const ledger = parseLedger(readFileSync(ledgerPath, 'utf8'));
    ledger.errors.forEach((_, i) => errors.push(`台帳の形式エラー ${i + 1} 件目。台帳を確認してください`));
    warnings.push(...ledger.warnings);
    if (ledger.errors.length === 0) {
      projects = ledger.projects;
      ledgerValid = true;
    }
  } catch {
    errors.push('台帳を読めません');
  }
  const resources = readJson(resourcesPath, 'resources');
  const names = new Set();
  let resourcesValid = Array.isArray(resources);
  if (resources !== undefined) {
    if (!Array.isArray(resources)) errors.push('resources は配列で指定してください');
    else resources.forEach((item, i) => {
      const name = typeof item === 'string' ? item
        : item && typeof item === 'object' && !Array.isArray(item)
          ? ('name' in item ? item.name : item.id) : undefined;
      if (!isValidWorkerName(name)) {
        errors.push(`resources の項目 index ${i} が不正です`);
        resourcesValid = false;
      }
      else names.add(name);
    });
  }
  const byName = new Map(projects.map((row) => [row.name, row]));
  for (const name of names) {
    if (ledgerValid && !byName.has(name)) errors.push(`${name}: 台帳にないリソースです`);
  }
  for (const row of projects) {
    if (row.expires && row.expires < today) errors.push(`${row.name}: 期限切れ、削除するか延長してください (${row.expires})`);
    if (resourcesValid && !names.has(row.name)) warnings.push(`${row.name}: Cloudflare にない。削除済みなら行を消す`);
  }
  manifestPaths.forEach((path, i) => {
    const label = `manifest index ${i}`;
    const raw = readJson(resolve(projectDir, path), label);
    if (raw === undefined) return;
    const validationToday = isValidDate(raw?.expires) && raw.expires < today ? raw.expires : today;
    const validated = validateManifest(raw, { today: validationToday });
    if (!validated.manifest) {
      errors.push(`${label}: cf-publish.json の形式が不正です`);
      return;
    }
    const manifest = validated.manifest;
    if (!ledgerValid) return;
    const row = byName.get(manifest.name);
    if (!row) {
      errors.push(`${manifest.name}: manifest の name が台帳にないプロジェクトです`);
      return;
    }
    for (const field of ['profile', 'visibility', 'expires']) {
      if ((manifest[field] ?? null) !== row[field]) errors.push(`${manifest.name}: ${field} が台帳と異なります (manifest: ${manifest[field] ?? '-'}, 台帳: ${row[field] ?? '-'})`);
    }
  });
  info.push(`リソース ${names.size} 件 / 台帳 ${projects.length} 件 / manifest ${manifestPaths.length} 件`);
  return { ok: errors.length === 0, info, warnings, errors };
}
