// docs/ledger.md（公開台帳）の読み取りと形式の検査。v0.3 の実リソースとの突き合わせが使う。
// 列はすべて形式の決まった値だけを受け付ける。自由記述の列を作らないことで、
// ホスト名・URL・トークン・メールアドレスなどが台帳に紛れ込まないようにする。
// 表の外も同じ理由で、決まった見出しと説明文と空行だけを許す。

import { isProfile, isValidDate, isValidWorkerName, isVisibility } from './manifest.mjs';

export const PROJECTS_HEADING = '## 公開中のプロジェクト';
export const CHECKS_HEADING = '## 契約の確認記録';
const PROJECT_COLUMNS = ['name', 'profile', 'visibility', 'expires', 'repository', 'published'];
const CHECK_COLUMNS = ['checked', 'zeroTrustUsers'];
const ALLOWED_PROSE = new Set([
  '# 公開台帳',
  PROJECTS_HEADING,
  CHECKS_HEADING,
  'Cloudflare に公開しているプロジェクトと、契約の確認の記録。形式と運用は [DESIGN.md §2.4](DESIGN.md)。',
  'v0.3 で、この台帳と Cloudflare の実リソースを突き合わせる。`npm test` が形式を検査する。',
  'ホスト名、URL、アカウント ID、API トークン、Access の Cookie、許可した人のメールアドレス、限定公開の中身は書かない。',
]);

// Access の無料枠は 50 人。80% を超えたら判断する（DESIGN.md §2.3）
const ZERO_TRUST_FREE_USERS = 50;
const ZERO_TRUST_WARN_USERS = 40;

const REPOSITORY_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const SEPARATOR_RE = /^\|(?:\s*:?-+:?\s*\|)+$/;

/**
 * @param {string} text docs/ledger.md の中身
 * @returns {{ projects: object[], checks: object[], errors: string[], warnings: string[] }}
 */
export function parseLedger(text) {
  const lines = text.split(/\r?\n/);
  const errors = [];
  const warnings = [];

  const tableLines = new Set();
  const projectRows = readTable(lines, PROJECTS_HEADING, PROJECT_COLUMNS, errors, tableLines);
  const checkRows = readTable(lines, CHECKS_HEADING, CHECK_COLUMNS, errors, tableLines);
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (tableLines.has(i) || trimmed === '' || ALLOWED_PROSE.has(trimmed)) return;
    // 書かれた中身は出力しない（秘密が入っているかもしれないため）
    errors.push(`${i + 1} 行目: 表の外に書けるのは決まった見出しと説明文だけです。自由記述は書かないでください`);
  });

  const projects = [];
  const seen = new Set();
  projectRows.forEach((row, i) => {
    const at = `${PROJECTS_HEADING.slice(3)} ${i + 1} 行目`;
    const [name, profile, visibility, expires, repository, published] = row;
    if (!isValidWorkerName(name)) errors.push(`${at}: name "${name}" は Worker 名ではありません`);
    else if (seen.has(name)) errors.push(`${at}: name "${name}" が重複しています`);
    seen.add(name);
    if (!isProfile(profile)) errors.push(`${at}: profile "${profile}" は static / game / dynamic のいずれかです`);
    if (!isVisibility(visibility)) errors.push(`${at}: visibility "${visibility}" は public / limited のいずれかです`);
    if (expires === '-') {
      if (profile === 'dynamic') errors.push(`${at}: dynamic は expires が必須です`);
    } else if (!isValidDate(expires)) {
      errors.push(`${at}: expires は YYYY-MM-DD か - です`);
    }
    if (!REPOSITORY_RE.test(repository)) errors.push(`${at}: repository は owner/repo の形式です`);
    if (!isValidDate(published)) errors.push(`${at}: published は YYYY-MM-DD です`);
    projects.push({ name, profile, visibility, expires: expires === '-' ? null : expires, repository, published });
  });

  const checks = [];
  checkRows.forEach((row, i) => {
    const at = `${CHECKS_HEADING.slice(3)} ${i + 1} 行目`;
    const [checked, users] = row;
    if (!isValidDate(checked)) errors.push(`${at}: checked は YYYY-MM-DD です`);
    else if (checks.length > 0 && checked <= checks[checks.length - 1].checked) {
      errors.push(`${at}: checked は古い順に並べてください`);
    }
    const count = /^\d+$/.test(users) ? Number(users) : NaN;
    if (!(count <= ZERO_TRUST_FREE_USERS)) {
      errors.push(`${at}: zeroTrustUsers は 0〜${ZERO_TRUST_FREE_USERS} の整数です`);
    }
    checks.push({ checked, zeroTrustUsers: count });
  });

  const latest = checks[checks.length - 1];
  if (latest && latest.zeroTrustUsers > ZERO_TRUST_WARN_USERS) {
    warnings.push(
      `Zero Trust の利用ユーザー数が ${latest.zeroTrustUsers} 人です（無料枠 ${ZERO_TRUST_FREE_USERS} 人の 80% 超）。有料プランか別の方法を判断してください`,
    );
  }

  return { projects, checks, errors, warnings };
}

function readTable(lines, heading, columns, errors, tableLines) {
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) {
    errors.push(`見出し "${heading}" がありません`);
    return [];
  }
  let i = start + 1;
  while (i < lines.length && !lines[i].trim().startsWith('|') && !lines[i].startsWith('## ')) i++;
  const table = [];
  while (i < lines.length && lines[i].trim().startsWith('|')) {
    tableLines.add(i);
    table.push(lines[i++].trim());
  }
  if (table.length === 0) {
    errors.push(`"${heading}" の下に表がありません`);
    return [];
  }
  const label = heading.slice(3);
  let interrupted = false;
  for (; i < lines.length && !lines[i].startsWith('## '); i++) {
    if (lines[i].trim().startsWith('|')) {
      tableLines.add(i);
      interrupted = true;
    }
  }
  if (interrupted) {
    errors.push(`${label} の表が空行などで途切れています。行は表に続けて書いてください`);
    return [];
  }
  if (cells(table[0]).join('|') !== columns.join('|')) {
    errors.push(`${label} の列は ${columns.join(' | ')} の順にしてください`);
    return [];
  }
  if (table.length < 2 || !SEPARATOR_RE.test(table[1]) || cells(table[1]).length !== columns.length) {
    errors.push(`${label} の 2 行目は区切り行（|---|）にしてください`);
    return [];
  }
  const rows = [];
  table.slice(2).forEach((line, n) => {
    const row = cells(line);
    if (row.length !== columns.length) {
      errors.push(`${label} ${n + 1} 行目: 列の数が ${columns.length} ではありません`);
    } else {
      rows.push(row);
    }
  });
  return rows;
}

function cells(line) {
  return line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}
