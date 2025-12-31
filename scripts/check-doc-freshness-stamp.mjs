// @ts-check
/**
 * 文件自稱更新日 vs git 實際最後改動日（2026-08-23）。
 *
 * 事故：`docs/NOW.md` 是 CLAUDE.md 規定「每個 session 開頭第一個讀」的檔。它的檔頭寫
 * `Last updated: 2026-05-14`，而 git 上它最後被改是 2026-07-26 —— 有人改了內容卻沒動戳記。
 * 讀的人（人或 LLM）看到 05-14 會以為「這份是那天的快照」，實際上它是一份被零星改過、
 * 沒有任何一個時點是真的的混合體。同一形狀在 6 份 live 文件上成立，最久的落後 115 天。
 *
 * **這支 gate 檢查的是「戳記有沒有跟著改動走」，不是「內容有沒有過期」。**
 * 沒有機械訊號能判斷一段散文是否仍然成立；能機械檢查的只有「宣告 vs 事實」。
 * 別把綠燈讀成「這份文件是最新的」。
 *
 * `docs/archive/**` 全部排除：那批是 2026-04-19 一次性搬檔，戳記落後是搬檔造成的，不是漂移。
 *
 * Run: node scripts/check-doc-freshness-stamp.mjs   (exit 0 = 一致, 1 = 漂移)
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { formatTaipeiDate } from '../src/lib/datetime.js'

/** 提交／整合與戳記可能跨日；容許值不因日期 authority 修正而放寬。 */
export const MAX_DRIFT_DAYS = 7

const STAMP_RE = /(?:Last updated|最後更新)[:：][ \t]*(\d{4}-\d{2}-\d{2})/u
const EXCLUDED_PREFIXES = ['docs/archive/']

/** 一定要有戳記的檔：session 開頭必讀。掉了戳記＝這支 gate 對它失效，所以 fail-closed。 */
export const STAMP_REQUIRED = ['docs/NOW.md', 'CLAUDE.md']

/**
 * 戳記是作者寫的台北日期（repo 的日曆權威，見 CLAUDE.md §盤後新鮮度 R5）。「今天」與 git 日期也要換成
 * 台北日曆才可以比：原本今天用 UTC（`toISOString`），台北 00:00–08:00 改文件、戳記寫當天，會被判成
 * 「在未來」；git 日期用 `--date=short` 取 commit 自己記的時區，commit 若記在別的時區（例如在 UTC 的
 * 機器上 commit），落後天數在 7 天邊界會差一天。main 上的 squash commit 目前記 +08:00，這裡是防禦。
 */
// 使用文件最後一筆 commit 的 committer 日期；author 日期可能保留舊值，squash 才重寫。
// 這不是伺服器收件時間；延遲整合超過七天仍可能要求更新 stamp。
// 決策：docs/decisions/2026-10-23-doc-stamp-committer-date.md
export const GIT_TAIPEI_DATE_ARGS = ['--date=format-local:%Y-%m-%d']
export const GIT_TAIPEI_ENV = { TZ: 'Asia/Taipei' }

const daysBetween = (fromIso, toIso) =>
  Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86400000)

/** @param {string} repoRoot */
export function runCheck(repoRoot, deps = {}) {
  const git =
    deps.git ||
    ((args) =>
      execFileSync('git', args, {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...process.env, ...GIT_TAIPEI_ENV },
      }))
  const read = deps.read || ((file) => readFileSync(path.join(repoRoot, file), 'utf8'))
  const todayIso = formatTaipeiDate(deps.now || new Date())
  const errors = []

  // shallow clone 會讓 `git log -1 -- <file>` 對每個檔都回同一個 commit，
  // 於是每一份都「差 0 天」而全綠 —— gate 量到的東西整個換掉了卻不會有人發現。
  // 寧可紅在這裡，也不要 fail-open。
  if (String(git(['rev-parse', '--is-shallow-repository'])).trim() === 'true') {
    return {
      ok: false,
      errors: [
        'shallow clone：`git log -1 -- <file>` 在 shallow repo 會對每個檔回同一個 commit，' +
          '這支 gate 會全綠而什麼都沒驗到。CI 請設 `fetch-depth: 0`。',
      ],
      scanned: 0,
    }
  }

  const tracked = String(git(['ls-files', '*.md']))
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((file) => !EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix)))

  const missingStamp = []
  const drifted = []
  const future = []
  let scanned = 0

  for (const file of tracked) {
    let text = ''
    try {
      text = read(file)
    } catch {
      continue
    }
    const match = text.match(STAMP_RE)
    if (!match) {
      if (STAMP_REQUIRED.includes(file)) missingStamp.push(file)
      continue
    }
    const declared = match[1]
    const lastCommit = String(
      git(['log', '-1', '--format=%cd', ...GIT_TAIPEI_DATE_ARGS, '--', file])
    ).trim()
    if (!lastCommit) continue // 新檔還沒 commit
    scanned += 1
    // 只比對「commit 日期跑在戳記前面」這個方向。戳記比最後一個 commit 新是正常的：
    // 尚未 commit 的本機編輯就是這樣，拿它報紅會讓每一次編輯中的 verify 都假紅，
    // gate 被誤報殺掉比沒有 gate 更糟。真正的說謊是宣告一個還沒到的日期。
    if (daysBetween(todayIso, declared) > 0) {
      future.push({ file, declared, today: todayIso })
      continue
    }
    const drift = daysBetween(declared, lastCommit)
    if (drift > MAX_DRIFT_DAYS) drifted.push({ file, declared, lastCommit, drift })
  }

  if (missingStamp.length > 0) {
    errors.push(
      `這些檔必須帶「Last updated: YYYY-MM-DD」或「最後更新：YYYY-MM-DD」戳記（session 開頭必讀）：\n` +
        missingStamp.map((f) => `  - ${f}`).join('\n')
    )
  }
  if (future.length > 0) {
    errors.push(
      `${future.length} 份文件的自稱更新日在未來（今天 ${todayIso}，台北日期）：\n` +
        future.map((f) => `  自稱 ${f.declared}  ${f.file}`).join('\n')
    )
  }
  if (drifted.length > 0) {
    errors.push(
      `${drifted.length} 份文件的自稱更新日與 git 實際最後改動日對不上（容許 ${MAX_DRIFT_DAYS} 天）：\n` +
        drifted
          .map((d) => `  自稱 ${d.declared} / git ${d.lastCommit}（落後 ${d.drift} 天）  ${d.file}`)
          .join('\n') +
        `\n\n改了內容就把戳記一起改成當天。戳記說謊的成本：讀的人會以為那份是某一天的快照，` +
        `實際上是被零星改過、沒有任何一個時點為真的混合體。\n` +
        `（本 gate 只驗「戳記有沒有跟著改動走」，不驗內容是否仍然成立——綠燈不代表這份是最新的。）`
    )
  }

  return { ok: errors.length === 0, errors, scanned }
}

const isMain = process.argv[1] && process.argv[1].endsWith('check-doc-freshness-stamp.mjs')
if (isMain) {
  const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
  const result = runCheck(repoRoot)
  if (!result.ok) {
    console.error(`[check-doc-freshness-stamp] ${result.errors.join('\n\n')}`)
    process.exit(1)
  }
  console.log(
    `[check-doc-freshness-stamp] OK — ${result.scanned} 份有戳記的文件，自稱更新日與 git 實際改動日一致（容許 ${MAX_DRIFT_DAYS} 天）。`
  )
}
