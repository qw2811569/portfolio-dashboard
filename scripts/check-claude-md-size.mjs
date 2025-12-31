// @ts-check
import { readdirSync, readFileSync, statSync } from 'node:fs';

// 層1 (auto-load 規則檔) 行數 hard cap（200 = 三方共識 D4/D5 的 hard cap；
// 現況 ~100 行）。新規則寫一行 trigger+pointer，全文放 docs/decisions/。
// 共識：docs/decisions/2026-07-25-claude-md-three-layer-slim.md
export const LIMIT = 200;

const CANDIDATE_NAMES = new Set(['CLAUDE.md', 'claude.md']);

// readdirSync 取實際 directory entry：macOS case-insensitive 下 readFileSync('CLAUDE.md')
// 會靜默命中小寫檔且 log 顯示錯 casing；Linux 可雙檔並存繞過檢查。exact-entry 兩者都守。
export function resolveRuleFiles(dir = '.') {
  return readdirSync(dir)
    .filter((name) => CANDIDATE_NAMES.has(name))
    .filter((name) => {
      try {
        return statSync(`${dir}/${name}`).isFile();
      } catch {
        return false;
      }
    });
}

// wc -l 同口徑（計 newline 數）：trailing newline 不多算一行，
// PR-B 的 LIMIT=200 才是真 200 而非 effective 199。
export function countLines(text) {
  if (text === '') return 0;
  return text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
}

export function check(dir = '.') {
  const files = resolveRuleFiles(dir);
  if (files.length === 0) {
    return { ok: false, reason: 'missing', message: 'check:claude-md-size — repo root 沒有 CLAUDE.md / claude.md' };
  }
  if (files.length > 1) {
    return {
      ok: false,
      reason: 'ambiguous',
      message: `check:claude-md-size — 大小寫雙檔並存（${files.join(' + ')}）：規則檔只能有一個`,
    };
  }
  const target = files[0];
  // 2026-07-26 起大寫 CLAUDE.md 是唯一 canonical（Linux loader 只認大寫）。
  // 退回小寫 = loader 在 VM/CI 靜默不載入，必須紅。
  if (target !== 'CLAUDE.md') {
    return {
      ok: false,
      reason: 'wrong-case',
      message: `check:claude-md-size — 規則檔是 ${target}，canonical 是大寫 CLAUDE.md（Linux loader 不認小寫）`,
    };
  }
  const text = readFileSync(`${dir}/${target}`, 'utf8');
  if (text.trim().length === 0) {
    return {
      ok: false,
      reason: 'empty',
      message: `check:claude-md-size — ${target} 是空檔/全空白：規則檔內容不見了`,
    };
  }
  const lines = countLines(text);
  if (lines > LIMIT) {
    return {
      ok: false,
      reason: 'over-limit',
      message:
        `check:claude-md-size — ${target} ${lines} 行 (> ${LIMIT})。` +
        '層1 是 auto-load 索引：新規則寫一行 trigger+pointer 進本檔，全文放 docs/decisions/ 或 .claude/skills/。',
    };
  }
  return { ok: true, reason: 'ok', message: `check:claude-md-size — ${target} ${lines} 行 (≤ ${LIMIT}) OK` };
}

if (process.argv[1] && process.argv[1].endsWith('check-claude-md-size.mjs')) {
  const result = check('.');
  if (result.ok) {
    console.log(result.message);
  } else {
    console.error(result.message);
    process.exit(1);
  }
}
