// 静的アセットのディレクトリを走査し、Workers Free の上限と比べる。
// 上限は 2026-10-17 に developers.cloudflare.com/workers/platform/limits で確認した値。

import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

export const LIMITS = Object.freeze({
  maxFiles: 20_000,
  maxFileBytes: 25 * 1024 * 1024,
  warnRatio: 0.8,
});

// 静的アセットのディレクトリに置くと、Worker のコードとして実行されうるもの
const CODE_FILES = new Set(['_worker.js']);

/**
 * @param {string} dir
 * @returns {{ fileCount: number, totalBytes: number, largest: { path: string, bytes: number } | null,
 *             oversized: { path: string, bytes: number }[], codeFiles: string[], symlinks: string[] }}
 */
export function scanAssets(dir) {
  const result = { fileCount: 0, totalBytes: 0, largest: null, oversized: [], codeFiles: [], symlinks: [] };
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of readdirSync(current)) {
      const full = join(current, entry);
      const rel = relative(dir, full);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        // 追わない（ループと、ディレクトリ外のファイルを公開する事故を避ける）
        result.symlinks.push(rel);
      } else if (stat.isDirectory()) {
        if (CODE_FILES.has(entry)) result.codeFiles.push(`${rel}/`);
        stack.push(full);
      } else if (stat.isFile()) {
        if (entry === '.assetsignore') continue;
        if (rel !== '_headers' || mayUploadHeaders(dir)) result.fileCount += 1;
        result.totalBytes += stat.size;
        if (!result.largest || stat.size > result.largest.bytes) result.largest = { path: rel, bytes: stat.size };
        if (stat.size > LIMITS.maxFileBytes) result.oversized.push({ path: rel, bytes: stat.size });
        if (CODE_FILES.has(entry)) result.codeFiles.push(rel);
      }
    }
  }
  return result;
}

function mayUploadHeaders(dir) {
  // Wrangler はルートの _headers を除外するが、.assetsignore の否定パターンで再追加できる。
  const file = join(dir, '.assetsignore');
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isFile() || stat.size > LIMITS.maxFileBytes) return true;
    return readFileSync(file, 'utf8').split(/\r?\n/).some((line) => mayReincludeHeaders(line));
  } catch {
    return true;
  }
}

function mayReincludeHeaders(line) {
  const pattern = line.trimEnd().replace(/^\uFEFF/, '');
  if (!pattern.startsWith('!')) return false;
  const target = pattern.slice(1);
  // A root-level, literal filename other than _headers cannot reinclude the
  // root metadata file. Nested paths, escapes, globs, and casing stay
  // conservative because Wrangler's matching semantics can differ by host.
  return !/^[A-Za-z0-9._-]+$/.test(target) || target.toLowerCase() === '_headers';
}

/**
 * @param {ReturnType<typeof scanAssets>} scan
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function checkAssetLimits(scan) {
  const errors = [];
  const warnings = [];
  if (scan.fileCount > LIMITS.maxFiles) {
    errors.push(`アセットが ${scan.fileCount} ファイルあり、Workers Free の上限 ${LIMITS.maxFiles} を超えています`);
  } else if (scan.fileCount > LIMITS.maxFiles * LIMITS.warnRatio) {
    warnings.push(`アセットが ${scan.fileCount} ファイルで、上限 ${LIMITS.maxFiles} の 80% を超えました`);
  }
  for (const f of scan.oversized) {
    errors.push(`${f.path} が ${mib(f.bytes)} MiB あり、1 ファイルの上限 25 MiB を超えています`);
  }
  if (scan.largest && scan.oversized.length === 0 && scan.largest.bytes > LIMITS.maxFileBytes * LIMITS.warnRatio) {
    warnings.push(`${scan.largest.path} が ${mib(scan.largest.bytes)} MiB で、1 ファイルの上限の 80% を超えました`);
  }
  for (const f of scan.codeFiles) {
    errors.push(`アセットに ${f} があります。静的配信の範囲から出るため止めます`);
  }
  for (const s of scan.symlinks) {
    errors.push(`アセットにシンボリックリンク ${s} があります。リンク先（プロジェクト外のこともある）が公開されうるため止めます`);
  }
  return { errors, warnings };
}

function mib(bytes) {
  return (bytes / 1024 / 1024).toFixed(1);
}
