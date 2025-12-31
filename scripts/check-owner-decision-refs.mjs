// @ts-check
/**
 * Gate: a `D<n>` reference must name the decision it means.
 *
 * `docs/decisions/2026-08-29-redesign-owner-decisions.md` numbers eight owner
 * rulings. In one night's work every reference to two of them was written one
 * off — 分頁 as D4 instead of D5, 巨大頁名 as D7 instead of D8, 每週覆盤 as D5
 * instead of D6 — across PR titles, commit messages, a DESIGN-LOCK, source
 * comments and tests. One of those shipped to main before anyone noticed.
 *
 * A wrong number is worse than no number: the reader follows it, lands on a
 * different ruling, and believes the code implements that one.
 *
 * What this proves: every `D<n>` that appears NEXT TO a decision's own subject
 * words uses that decision's number. What it does NOT prove: that a bare `D<n>`
 * with no nearby subject is correct — nothing in the text pins those down.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const LABEL = '[check-owner-decision-refs]'
const SOURCE = 'docs/decisions/2026-08-29-redesign-owner-decisions.md'
const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()

/**
 * Subject words that identify a decision unambiguously. Taken from the headings
 * themselves, then trimmed to the phrases that do not also occur in a NEIGHBOUR
 * decision — a discriminator that matches two decisions cannot catch a
 * one-off-by-one error, which is the whole failure mode here.
 *
 * @type {Record<string, string[]>}
 */
export const DECISION_SUBJECTS = Object.freeze({
  D1: ['深色模式'],
  D2: ['投組健康度'],
  D3: ['卡片小字'],
  D4: ['重設計範圍'],
  D5: ['還他們分頁'],
  D6: ['每週研究覆盤', '自我復盤', '自我進化'],
  D7: ['跨組合'],
  D8: ['巨大頁名'],
})

/** @param {string} relative */
function tracked(relative) {
  return execFileSync('git', ['ls-files', '-z', relative], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 64,
    cwd: repoRoot,
  })
    .split('\0')
    .filter(Boolean)
}

function main() {
  const args = process.argv.slice(2)
  let contentRoot = repoRoot
  if (args.length) {
    if (args.length !== 2 || args[0] !== '--content-root' || !args[1])
      throw new Error('Usage: --content-root DIR')
    contentRoot = path.resolve(args[1])
    if (!existsSync(path.join(contentRoot, SOURCE)))
      throw new Error('content-root must contain the decision source')
  }
  // Sparse fixture overlay: git remains the file inventory authority. Missing
  // copies read the real repo; a supplied copy must be readable, never skipped.
  const readContent = (file) => {
    const copy = path.join(contentRoot, file)
    return readFileSync(existsSync(copy) ? copy : path.join(repoRoot, file), 'utf8')
  }
  const source = readContent(SOURCE)
  /** @type {string[]} */
  const violations = []

  // The subject map must stay bound to the source document: a heading that gets
  // renamed or renumbered here must break the gate rather than silently make it
  // check nothing.
  for (const [id, subjects] of Object.entries(DECISION_SUBJECTS)) {
    const heading = source.match(new RegExp(`^## ${id} · (.+)$`, 'm'))
    if (!heading) {
      violations.push(`${SOURCE} 沒有 \`## ${id} ·\` 這個標題 —— 本 gate 的對照表過期了。`)
      continue
    }
    if (!subjects.some((word) => heading[1].includes(word))) {
      violations.push(
        `${id} 的標題是「${heading[1]}」，但對照表裡的字 (${subjects.join(' / ')}) 都不在裡面 —— 改標題要同時改這裡。`
      )
    }
  }

  const files = [
    ...tracked('docs/**/*.md'),
    ...tracked('src/**/*.js'),
    ...tracked('src/**/*.jsx'),
    ...tracked('tests/**/*.js'),
    ...tracked('tests/**/*.jsx'),
  ].filter((file) => file !== SOURCE && !file.startsWith('docs/archive/'))

  let checked = 0
  for (const file of files) {
    const text = readContent(file)
    if (!/\bD[1-8]\b/.test(text)) continue
    const lines = text.split('\n')
    for (const [index, line] of lines.entries()) {
      // Two escapes, both requiring an EXPLICIT marker on the line — not a file
      // allowlist. An allowlist defaults unknown files to「don't check」; a
      // marker defaults them to「check」and makes each exemption a visible,
      // greppable claim by whoever wrote it.
      //
      //   `決議編號更正` — prose explaining a past mix-up necessarily names the
      //   wrong number beside the right subject.
      //   `decision-ref-fixture` — a test that feeds the gate a deliberately
      //   wrong reference to prove it fails.
      if (line.includes('決議編號更正') || line.includes('decision-ref-fixture')) continue
      for (const [id, subjects] of Object.entries(DECISION_SUBJECTS)) {
        for (const subject of subjects) {
          if (!line.includes(subject)) continue
          const cited = line.match(/\bD([1-8])\b/g)
          if (!cited) continue
          checked += 1
          if (!cited.includes(id)) {
            violations.push(
              `${file}:${index + 1} 提到「${subject}」（那是 ${id}）卻寫 ${[...new Set(cited)].join('/')}。`
            )
          }
        }
      }
    }
  }

  if (violations.length > 0) {
    console.error(`${LABEL} FAIL: ${violations.length} 條`)
    for (const violation of violations) console.error(`  - ${violation}`)
    process.exit(1)
  }
  console.log(
    `${LABEL} OK — 掃過 ${files.length} 個檔案，${checked} 處「決議主題 + 編號」同行的引用都對得上。`
  )
  console.log(`${LABEL} 這個 gate 不驗沒有主題字在旁邊的裸 D<n>——那種引用文字本身就釘不住。`)
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('check-owner-decision-refs.mjs')) {
  main()
}
