// @ts-check
/**
 * 週報匯出不能把「目前持股的累計數字」標成「本週」（#1187，2026-10-01）。
 *
 * 事故：週報 PDF 的 KPI 寫「本週市值／本週損益」，實際是目前持股的市值與持有至今的未實現損益；
 * 排名標題「Top contributors／Top drags」也沒說它排的是累計損益。insider 區塊的「本週有 N 件待追蹤事件」
 * 數的是全部事件，沒有按週篩。改名之後，這支 gate 擋那幾個已知字面與句型回來。
 *
 * 只掃四支週報匯出檔的**字串與模板字面**（TypeScript AST 取 StringLiteral／Template；註解是 trivia，
 * 不會被掃到，所以歷史說明可以照寫）。模板裡的 `${…}` 以 `${}` 代入後再比對句型。
 *
 * ❌ 只擋已知字面與句型；換一種說法（例如「這週市值」）擋不住，那要靠輸出測試。
 * ❌ 不掃其他畫面，只管週報匯出。
 *
 * Run: node scripts/check-weekly-export-cumulative-labels.mjs   (exit 0 = 乾淨, 1 = 有違規)
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export const WEEKLY_EXPORT_FILES = [
  'src/lib/weeklyPdfBuilder.js',
  'src/lib/weeklyExportAdapters.js',
  'src/lib/promptTemplateCatalog.js',
  'src/lib/weeklyReportExport.js',
]

export const FORBIDDEN = [
  { id: 'weekly-market-value', re: /本週市值/u, why: '那是目前持股的市值，改寫「持股市值」' },
  { id: 'weekly-pnl', re: /本週損益/u, why: '那是持有至今的未實現損益，改寫「未實現損益」' },
  { id: 'weekly-portfolio', re: /本週組合/u, why: '從累計損益推論本週表現；改用持股口徑的提示' },
  { id: 'ranking-gains', re: /Top contributors/u, why: '排的是累計損益，改寫「未實現獲利前 5」' },
  { id: 'ranking-losses', re: /Top drags/u, why: '排的是累計損益，改寫「未實現虧損前 5」' },
  {
    id: 'weekly-holdings-count',
    re: /本週有?\s*\$\{\}\s*檔持股/u,
    why: '缺價／缺成本是本次匯出估值資料的狀態，不是本週狀態',
  },
  {
    id: 'weekly-event-count',
    re: /本週有?\s*\$\{\}\s*件(?:待追蹤)?事件/u,
    why: '事件數是全部事件，沒有按週篩；改寫「目前有／已結束」',
  },
]

/**
 * @param {string} text source text
 * @param {string} file for messages
 * @returns {{ file: string, line: number, id: string, text: string, why: string }[]}
 */
export function scanSource(text, file) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
  /** @type {{ node: ts.Node, text: string }[]} */
  const literals = []
  const visit = (/** @type {ts.Node} */ node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      literals.push({ node, text: node.text })
    } else if (ts.isTemplateExpression(node)) {
      literals.push({
        node,
        text:
          node.head.text + node.templateSpans.map((span) => `\${}${span.literal.text}`).join(''),
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  const violations = []
  for (const literal of literals) {
    for (const rule of FORBIDDEN) {
      if (!rule.re.test(literal.text)) continue
      const { line } = source.getLineAndCharacterOfPosition(literal.node.getStart(source))
      violations.push({ file, line: line + 1, id: rule.id, text: literal.text, why: rule.why })
    }
  }
  return violations
}

/** @param {string} repoRoot */
export function runCheck(repoRoot, deps = {}) {
  const read = deps.read || ((file) => readFileSync(path.join(repoRoot, file), 'utf8'))
  const violations = WEEKLY_EXPORT_FILES.flatMap((file) => scanSource(read(file), file))
  return { ok: violations.length === 0, violations }
}

const isMain =
  process.argv[1] && process.argv[1].endsWith('check-weekly-export-cumulative-labels.mjs')
if (isMain) {
  const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
  const { ok, violations } = runCheck(repoRoot)
  if (!ok) {
    console.error(
      `[check-weekly-export-cumulative-labels] ${violations.length} 處把累計數字標成「本週」或沿用舊排名標題：\n` +
        violations
          .map((v) => `  ${v.file}:${v.line}  [${v.id}] ${v.why}\n    「${v.text}」`)
          .join('\n')
    )
    process.exit(1)
  }
  console.log(
    `[check-weekly-export-cumulative-labels] OK — ${WEEKLY_EXPORT_FILES.length} 支週報匯出檔的字串與模板字面沒有已知的「本週」累計標籤、舊排名標題與本週計數句型。` +
      '只擋已知字面與句型（換說法擋不住，靠輸出測試）；註解不掃。'
  )
}
