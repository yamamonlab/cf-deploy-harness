import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { verifyAccess } from './access.mjs';
import { runPreflight } from './preflight.mjs';

const BYPASS = new Set(['--config', '-c', '--env', '-e', '--assets', '--route', '--routes', '--name', '--script']);

function argumentError(args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const [key] = arg.split('=');
    if (BYPASS.has(key) || /^-[ce].+/.test(key) || !arg.startsWith('-')) {
      return `${arg} は preflight の検査をすり抜けるため拒否します（DESIGN §5.3）`;
    }
    if (key === '--message' || key === '--tag') {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i];
      if (!value || value.startsWith('-')) return `${key} には値が必要です`;
    } else if (arg !== '--dry-run' && arg !== '--dry-run=true' && arg !== '--dry-run=false') {
      return `${arg} は許可されていません`;
    }
  }
  return null;
}

export async function runDeploy(projectDir, options, io, printReport) {
  const env = io.env ?? process.env;
  const error = argumentError(options.args) || (env.CLOUDFLARE_ENV ? 'CLOUDFLARE_ENV は --env と同様に preflight の検査をすり抜けるため拒否します' : null);
  if (error) {
    io.stderr.write(`${error}\n`);
    return 2;
  }
  io.stdout.write('== 1/4 preflight\n');
  const checked = runPreflight(projectDir, { manifestPath: options.manifest, today: options.today });
  printReport(io, false, 'preflight', checked);
  if (!checked.ok) return 1;
  const limited = checked.manifest.visibility === 'limited';
  const verify = async () => {
    const result = await verifyAccess(checked.manifest.access, { fetchImpl: io.fetchImpl });
    for (const r of result.results) io.stdout.write(`${r.ok ? 'PASS' : 'FAIL'}  ${r.url}  [${r.status ?? '-'}] ${r.detail}\n`);
    return result.ok;
  };
  io.stdout.write('== 2/4 verify-access (デプロイ前)\n');
  if (!limited) io.stdout.write('visibility が public のため verify-access を省略します\n');
  else if (options.first) io.stdout.write('--first: 初回はホストがまだないため事前検証を省略します。事後検証は必須です（DESIGN §5.1）\n');
  else if (!await verify()) {
    io.stderr.write('不合格: Access の設定を確かめてください。デプロイを中止します\n');
    return 1;
  }
  io.stdout.write('== 3/4 wrangler deploy\n');
  const local = join(projectDir, 'node_modules', '.bin', 'wrangler');
  try {
    const code = await new Promise((resolveExit, reject) => {
      const child = (io.spawnImpl ?? spawn)(existsSync(local) ? local : 'wrangler',
        ['deploy', '--config', resolve(checked.configPath), ...options.args],
        { cwd: projectDir, stdio: 'inherit', shell: false, env });
      child.once('error', reject);
      child.once('close', resolveExit);
    });
    if (code !== 0) throw new Error(`終了コード ${code}`);
  } catch (err) {
    io.stderr.write(`不合格: wrangler を実行できません: ${err.message}\n`);
    return 1;
  }
  io.stdout.write('== 4/4 verify-access (デプロイ後)\n');
  if (limited && !await verify()) {
    io.stderr.write('重大: 不合格。Worker を直ちに停止または削除してください（DESIGN §5.1）\n');
    return 1;
  }
  if (!limited) io.stdout.write('visibility が public のため verify-access を省略します\n');
  io.stdout.write('\ndeploy: 合格\n');
  return 0;
}
