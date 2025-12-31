// @ts-check
/**
 * Gate: the overview must not print a today-verdict between two portfolios (#1099).
 *
 * docs/decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md §6 and OVERVIEW LOCK
 * contract 5. Each portfolio's todayRetPct projects today's quantities back to yesterday, so comparing two
 * of them (「A 今天比 B 快」「B 今天更穩」「今日差距」) can flip the sign; the compare strip that printed
 * those lines was retired.
 *
 * What this gate catches — a fixed subset, not the whole invariant:
 *   1. the retired symbols anywhere in tracked src/ files (buildDashboardCompareStrip, compareStrip,
 *      overviewCompareStrip — comments included, so a note naming them has to be reworded);
 *   2. the known strip literals in tracked src/ files, with no exemption (the four market-proxy lines
 *      that used to be allowed were retired with their module in #1098);
 *   3. the retired symbols and the dashboard-compare-(strip|summary|insight) test ids in tests/e2e/.
 * What it does NOT catch: a reworded verdict (e.g. 今天領先), an aliased subtraction of two todayRetPct,
 * or a new renderer. Those are held by review against the decision's INVARIANT; the success message
 * says so.
 *
 * Lines are scanned whole, comments included. That is a maintenance rule, not evidence of a runtime
 * path: it keeps `git grep` for the retired names at zero in these roots and stops commented-out strip
 * code from being revived, at the cost that a note naming them has to be reworded or live in docs/.
 * A token-level scan that skips comments would be narrower (PR #1099 review, Codex Round 14).
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const LABEL = '[check-no-cross-portfolio-today-verdict]'

export const RETIRED_SYMBOL_RE = /compareStrip|CompareStrip/u
export const KNOWN_LITERAL_RE =
  /今天比|今天更穩|今日差距|節奏接近|今日對比資料還在更新|補齊後會自動切換/u
export const RETIRED_TESTID_RE = /dashboard-compare-(?:strip|summary|insight)/u

const TEXT_EXT = /\.(?:[cm]?js|jsx|ts|tsx|json|css|html|md)$/u

/**
 * @param {{ path: string, text: string }[]} files repo-relative paths with their content
 * @returns {{ violations: string[], scanned: { src: number, e2e: number } }}
 */
export function scanFiles(files) {
  /** @type {string[]} */
  const violations = []
  const scanned = { src: 0, e2e: 0 }
  for (const { path: file, text } of files) {
    const inSrc = file.startsWith('src/')
    const inE2e = file.startsWith('tests/e2e/')
    if ((!inSrc && !inE2e) || !TEXT_EXT.test(file)) continue
    if (inSrc) scanned.src += 1
    else scanned.e2e += 1
    for (const [index, raw] of text.split('\n').entries()) {
      const at = `${file}:${index + 1}`
      if (RETIRED_SYMBOL_RE.test(raw))
        violations.push(`${at} 用到退役的 compare strip symbol：${raw.trim()}`)
      if (inE2e && RETIRED_TESTID_RE.test(raw))
        violations.push(`${at} 還在找退役的 dashboard-compare-* test id：${raw.trim()}`)
      if (inSrc && KNOWN_LITERAL_RE.test(raw))
        violations.push(`${at} 印出跨組合今日比較的已知字面：${raw.trim()}`)
    }
  }
  return { violations, scanned }
}

function trackedFiles(repoRoot) {
  return execFileSync('git', ['ls-files', '-z', '--', 'src', 'tests/e2e'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean)
}

function main() {
  const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  }).trim()
  const files = trackedFiles(repoRoot)
    .filter((file) => TEXT_EXT.test(file))
    .map((file) => ({ path: file, text: readFileSync(path.join(repoRoot, file), 'utf8') }))
  const { violations, scanned } = scanFiles(files)
  if (violations.length > 0) {
    console.error(`${LABEL} FAIL: ${violations.length} 條`)
    for (const violation of violations) console.error(`  - ${violation}`)
    console.error(
      `${LABEL} 規則：docs/decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md §6；OVERVIEW LOCK 契約 5。`
    )
    console.error(
      `${LABEL} 註解也算：命中的若只是說明文字，請換個說法或把歷史說明放到 docs/；這是維護規則，不代表有執行路徑。`
    )
    process.exit(1)
  }
  console.log(
    `${LABEL} OK — 掃過 src/ ${scanned.src} 檔、tests/e2e/ ${scanned.e2e} 檔：沒有退役的 compare strip symbol 或 test id，src/ 也沒有已知字面。`
  )
  console.log(
    `${LABEL} 只擋已知字面與 symbol；換說法（例如「今天領先」）、alias 相減、新 renderer 擋不住，靠 review 對照 decision 的 INVARIANT。`
  )
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith('check-no-cross-portfolio-today-verdict.mjs')
) {
  main()
}
