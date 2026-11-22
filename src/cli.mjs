// 引数の解釈と出力。判定そのものは preflight.mjs / access.mjs に置く。

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { verifyAccess } from './access.mjs';
import { runDeploy } from './deploy.mjs';
import { validateManifest } from './manifest.mjs';
import { MANIFEST_FILE, runPreflight } from './preflight.mjs';
import { runReconcile } from './reconcile.mjs';

const USAGE = `使い方:
  cfh preflight [プロジェクトのディレクトリ] [--manifest <path>] [--json]
  cfh verify-access [プロジェクトのディレクトリ] [--manifest <path>] [--host <hostname>]... [--json]
  cfh deploy [プロジェクトのディレクトリ] [--manifest <path>] [--first] [-- <wrangler args>]
  cfh reconcile [プロジェクトのディレクトリ] --resources <file> [--ledger <path>] [--manifest <path>]... [--json]

終了コード: 0 = 合格 / 1 = 不合格 / 2 = 使い方の誤り`;

/**
 * @param {string[]} argv
 * @param {{ stdout: { write(s: string): unknown }, stderr: { write(s: string): unknown },
 *           fetchImpl?: typeof fetch, today?: string }} io
 * @returns {Promise<number>}
 */
export async function runCli(argv, io) {
  // `--` 以降を wrangler に渡すのは deploy だけ。他のコマンドでは従来どおりオプションの終端として扱う
  const separator = argv.indexOf('--');
  let deployArgs = [];
  let parsed;
  try {
    parsed = parseCliArgs(separator < 0 ? argv : argv.slice(0, separator));
    if (separator >= 0) {
      if (parsed.positionals[0] === 'deploy') deployArgs = argv.slice(separator + 1);
      else parsed = parseCliArgs(argv);
    }
  } catch (err) {
    io.stderr.write(`${err.message}\n\n${USAGE}\n`);
    return 2;
  }
  const { values, positionals } = parsed;
  const [command, dirArg = '.', ...rest] = positionals;
  if (values.help || !command) {
    io.stdout.write(`${USAGE}\n`);
    return values.help ? 0 : 2;
  }
  if (rest.length > 0) {
    io.stderr.write(`余分な引数があります: ${rest.join(' ')}\n\n${USAGE}\n`);
    return 2;
  }
  const projectDir = resolve(dirArg);
  if (command !== 'reconcile') {
    if (values.resources || values.ledger || values.manifest?.length > 1) {
      io.stderr.write('複数の --manifest / --resources / --ledger は reconcile 専用です\n');
      return 2;
    }
    values.manifest = values.manifest?.[0];
  }
  const today = io.today ?? localToday();
  if (command !== 'deploy' && values.first) {
    io.stderr.write(`--first は deploy 専用です\n`);
    return 2;
  }

  try {
    if (command === 'deploy') {
      if (values.json || values.host) {
        io.stderr.write('deploy では --json / --host は使えません\n');
        return 2;
      }
      return await runDeploy(projectDir, { ...values, today, args: deployArgs }, io, printReport);
    }
    return await dispatch(io, command, projectDir, values, today);
  } catch (err) {
    // 想定外の失敗（読めないディレクトリなど）も不合格として扱い、出力の形は保つ
    printReport(io, values.json, command, { ok: false, errors: [`想定外のエラー: ${err.message}`], warnings: [], info: [] });
    return 1;
  }
}

function parseCliArgs(args) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      manifest: { type: 'string', multiple: true },
      resources: { type: 'string' },
      ledger: { type: 'string' },
      first: { type: 'boolean', default: false },
      host: { type: 'string', multiple: true },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
}

async function dispatch(io, command, projectDir, values, today) {
  if (command === 'reconcile') {
    if (!values.resources || values.host) {
      io.stderr.write('reconcile は --resources が必須です。--host は使えません\n');
      return 2;
    }
    const result = runReconcile(projectDir, { resourcesPath: values.resources, ledgerPath: values.ledger, manifestPaths: values.manifest, today });
    printReport(io, values.json, 'reconcile', result);
    return result.ok ? 0 : 1;
  }
  if (command === 'preflight') {
    if (values.host) {
      io.stderr.write(`--host は verify-access でだけ使えます\n\n${USAGE}\n`);
      return 2;
    }
    const result = runPreflight(projectDir, { manifestPath: values.manifest, today });
    printReport(io, values.json, 'preflight', result);
    return result.ok ? 0 : 1;
  }
  if (command === 'verify-access') {
    return verifyAccessCommand(io, projectDir, values, today);
  }
  io.stderr.write(`不明なコマンドです: ${command}\n\n${USAGE}\n`);
  return 2;
}

async function verifyAccessCommand(io, projectDir, values, today) {
  let hostnames = values.host;
  let probePaths;
  if (!hostnames) {
    const loaded = loadAccessTarget(values.manifest ?? join(projectDir, MANIFEST_FILE), today);
    if (loaded.errors.length > 0) {
      printReport(io, values.json, 'verify-access', { ok: false, errors: loaded.errors, warnings: [], info: [] });
      return 1;
    }
    ({ hostnames, probePaths } = loaded);
  }
  const { ok, results } = await verifyAccess({ hostnames, probePaths }, { fetchImpl: io.fetchImpl });
  if (values.json) {
    io.stdout.write(`${JSON.stringify({ command: 'verify-access', ok, results }, null, 2)}\n`);
  } else {
    for (const r of results) {
      io.stdout.write(`${r.ok ? 'PASS' : 'FAIL'}  ${r.url}  [${r.status ?? '-'}] ${r.detail}\n`);
    }
    io.stdout.write(ok ? '\n限定公開は閉じています\n' : '\n不合格: 公開してはいけない状態です。Access の設定を確かめてください\n');
  }
  return ok ? 0 : 1;
}

function loadAccessTarget(path, today) {
  if (!existsSync(path)) return { errors: [`${MANIFEST_FILE} が見つかりません (${path})。--host で指定することもできます`] };
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    return { errors: [`${MANIFEST_FILE} を読めません: ${err.message}`] };
  }
  const { manifest, errors } = validateManifest(raw, { today });
  if (!manifest) return { errors };
  if (manifest.visibility !== 'limited') {
    return { errors: ['visibility が limited ではないので、検証する対象がありません'] };
  }
  return { errors: [], hostnames: manifest.access.hostnames, probePaths: manifest.access.probePaths };
}

function printReport(io, asJson, command, result) {
  if (asJson) {
    io.stdout.write(`${JSON.stringify({ command, ...result }, null, 2)}\n`);
    return;
  }
  for (const line of result.info) io.stdout.write(`INFO   ${line}\n`);
  for (const line of result.warnings) io.stdout.write(`WARN   ${line}\n`);
  for (const line of result.errors) io.stdout.write(`ERROR  ${line}\n`);
  io.stdout.write(result.ok ? `\n${command}: 合格\n` : `\n${command}: 不合格 (${result.errors.length} 件)\n`);
}

// 期限はローカルの日付で判定する（UTC だと日本時間の朝 9 時まで前日扱いになる）
function localToday() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
