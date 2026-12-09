// デプロイ前の検査をまとめる。ERROR が 1 つでもあれば ok: false。

import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { checkAssetLimits, scanAssets } from './assets.mjs';
import { digestOutput, hasCfConfig, loadBuildOutput } from './build-output.mjs';
import { checkHeaders } from './headers.mjs';
import { validateManifest } from './manifest.mjs';
import { checkWranglerConfig } from './policy.mjs';
import { WRANGLER_CANDIDATES, loadWranglerConfig } from './wrangler-config.mjs';

export const MANIFEST_FILE = 'cf-publish.json';

/**
 * @param {string} projectDir
 * @param {{ manifestPath?: string, today: string }} options
 * @returns {{ ok: boolean, errors: string[], warnings: string[], info: string[] }}
 */
export function runPreflight(projectDir, { manifestPath, today }) {
  const errors = [];
  const warnings = [];
  const info = [];

  const loaded = loadManifest(manifestPath ?? join(projectDir, MANIFEST_FILE), today);
  errors.push(...loaded.errors);

  // cloudflare.config.ts があれば cf CLI のプロジェクト。cf のビルド出力を検査し、残っている wrangler 設定は読まない
  const tool = hasCfConfig(projectDir) ? 'cf' : 'wrangler';
  const wrangler = tool === 'cf' ? loadBuildOutput(projectDir) : loadWranglerConfig(projectDir);
  errors.push(...wrangler.errors);
  info.push(...(wrangler.info ?? []));
  if (tool === 'cf') {
    const leftover = WRANGLER_CANDIDATES.filter((name) => existsSync(join(projectDir, name)));
    if (leftover.length > 0) {
      warnings.push(`${leftover.join(', ')} は検査していません。cf でデプロイできたら消してください（wrangler deploy で使うと、検査していない設定で公開されます）`);
    }
  }

  if (!loaded.manifest || !wrangler.config) {
    return done(errors, warnings, info);
  }
  const { manifest } = loaded;
  info.push(`profile=${manifest.profile} visibility=${manifest.visibility}${manifest.expires ? ` expires=${manifest.expires}` : ''}`);

  const policy = checkWranglerConfig(wrangler.config, manifest, { label: tool === 'cf' ? 'cf のビルド出力' : 'wrangler 設定' });
  errors.push(...policy.errors);
  warnings.push(...policy.warnings);

  const assetDir = wrangler.config.assets?.directory;
  if (typeof assetDir === 'string' && assetDir.length > 0) {
    const assets = checkAssetDirectory(projectDir, assetDir, manifest);
    errors.push(...assets.errors);
    warnings.push(...assets.warnings);
    info.push(...assets.info);
  }

  if (tool === 'cf' && digestOutput(projectDir) !== wrangler.digest) {
    errors.push('検査の途中でビルド出力が変わりました。cf build が終わってから実行し直してください');
  }

  if (manifest.visibility === 'limited') {
    info.push('限定公開です。デプロイの前と後に cfh verify-access を実行してください');
  }
  return { ...done(errors, warnings, info), manifest, configPath: wrangler.path, tool, outputDigest: wrangler.digest };
}

function loadManifest(path, today) {
  if (!existsSync(path)) {
    return { manifest: null, errors: [`${MANIFEST_FILE} が見つかりません (${path})`] };
  }
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    return { manifest: null, errors: [`${MANIFEST_FILE} を読めません: ${err.message}`] };
  }
  return validateManifest(raw, { today });
}

function checkAssetDirectory(projectDir, assetDir, manifest) {
  const root = resolve(projectDir);
  const dir = resolve(root, assetDir);
  const rel = relative(root, dir);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { errors: [`assets.directory (${assetDir}) がプロジェクトの外を指しています`], warnings: [], info: [] };
  }
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) {
    return {
      errors: [`assets.directory (${assetDir}) がありません。ビルドしてから実行してください`],
      warnings: [],
      info: [],
    };
  }
  // 途中のパス要素がシンボリックリンクでも外へ出ないよう、実体のパスでも比べる
  const realRel = relative(realpathSync(root), realpathSync(dir));
  if (realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
    return { errors: [`assets.directory (${assetDir}) の実体がプロジェクトの外にあります`], warnings: [], info: [] };
  }
  const scan = scanAssets(dir);
  const limits = checkAssetLimits(scan);
  if (limits.errors.length === 0) {
    const headers = checkHeaders(dir, manifest);
    limits.errors.push(...headers.errors);
    limits.warnings.push(...headers.warnings);
  }
  const mib = (scan.totalBytes / 1024 / 1024).toFixed(1);
  return { ...limits, info: [`assets: ${scan.fileCount} ファイル / 合計 ${mib} MiB`] };
}

function done(errors, warnings, info) {
  return { ok: errors.length === 0, errors, warnings, info };
}
