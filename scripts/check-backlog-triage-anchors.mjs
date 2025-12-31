// @ts-check
/**
 * Gate: the backlog ledger's `already-fixed` receipts must point at code that
 * still exists.
 *
 * `docs/audits/2026-07-project-backlog/outside-worklist-triage.json` is what
 * makes「backlog clear」true: 249 findings, 86 of them closed by a verdict of
 * `already-fixed` carrying a `file:line` anchor and prose evidence. Nothing read
 * those anchors. A receipt whose anchor has drifted off the end of its file — or
 * whose file was deleted — still counts as a closed finding in every summary,
 * which is the ledger version of a gate with no teeth: the number stays green
 * while the thing it vouches for is gone.
 *
 * What this proves: every anchor names a git-TRACKED file (the working tree is
 * not the oracle — an untracked file resolves for the author and for nobody
 * else) and every line it cites is inside that file.
 *
 * What this does NOT prove: that the code at the anchor actually implements the
 * fix. That is a semantic claim and needs a reader. This gate only kills the
 * mechanical failure mode — a receipt pointing at nothing.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'

const LEDGER_DIR = 'docs/audits/2026-07-project-backlog'
const TRIAGE_PATH = `${LEDGER_DIR}/outside-worklist-triage.json`
const FINDINGS_PATH = `${LEDGER_DIR}/all-findings-249.json`
const LABEL = '[check-backlog-triage-anchors]'

const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()

/**
 * Content comes from the WORKING TREE; tracked-ness comes from `git ls-files`.
 *
 * Splitting the two matters. If content came from `HEAD:` instead, a commit that
 * fixes a drifted anchor would still fail its own gate until it was committed —
 * the author cannot see their own fix. And if tracked-ness came from the file
 * system instead, an anchor pointing at an untracked scratch file would resolve
 * for the author and for nobody else.
 *
 * @param {string} relative
 */
function readWorkingTree(relative) {
  return readFileSync(path.join(repoRoot, relative), 'utf8')
}

const trackedFiles = new Set(
  execFileSync('git', ['ls-files'], { encoding: 'utf8', maxBuffer: 1024 * 1024 * 128, cwd: repoRoot })
    .split('\n')
    .filter(Boolean)
)

/** @type {Map<string, number>} */
const lineCounts = new Map()
/** @param {string} relative */
function trackedLineCount(relative) {
  const cached = lineCounts.get(relative)
  if (cached !== undefined) return cached
  const count = readWorkingTree(relative).split('\n').length
  lineCounts.set(relative, count)
  return count
}

/**
 * An anchor is one or more `path:ranges` segments joined by `;`, where ranges is
 * a comma-separated list of `N` or `N-M`. Anything else is REJECTED rather than
 * skipped: a segment this parser cannot read is a segment it cannot verify, and
 * silently passing unknown shapes is how a checker loses its teeth.
 *
 * @param {string} anchor
 * @returns {{ ok: true, segments: Array<{ file: string, lines: number[] }> } | { ok: false, bad: string }}
 */
export function parseAnchor(anchor) {
  /** @type {Array<{ file: string, lines: number[] }>} */
  const segments = []
  for (const rawSegment of String(anchor || '').split(';')) {
    const segment = rawSegment.trim()
    if (!segment) continue
    const match = segment.match(/^(.*?):((?:\d+(?:-\d+)?)(?:,\d+(?:-\d+)?)*)$/)
    if (!match) return { ok: false, bad: segment }
    const file = match[1].trim()
    if (!file) return { ok: false, bad: segment }
    /** @type {number[]} */
    const lines = []
    for (const range of match[2].split(',')) {
      const [start, end] = range.split('-')
      const high = Number(end || start)
      const low = Number(start)
      if (!Number.isInteger(low) || !Number.isInteger(high) || low < 1 || high < low) {
        return { ok: false, bad: segment }
      }
      lines.push(high)
    }
    segments.push({ file, lines })
  }
  if (segments.length === 0) return { ok: false, bad: String(anchor || '') }
  return { ok: true, segments }
}

function main() {
  const args = process.argv.slice(2)
  let triagePath = path.join(repoRoot, TRIAGE_PATH)
  if (args.length) {
    if (args.length !== 2 || args[0] !== '--triage-path' || !args[1])
      throw new Error('Usage: --triage-path FILE')
    triagePath = path.resolve(args[1])
  }
  /** @type {string[]} */
  const violations = []
  /** @type {string[]} */
  const notices = []

  const triage = JSON.parse(readFileSync(triagePath, 'utf8'))
  const entries = Object.entries(triage.entries || {})

  // Ledger self-consistency: the declared count is what every summary line
  // repeats, so it must equal what the file actually holds.
  if (Number(triage.count) !== entries.length) {
    violations.push(
      `${TRIAGE_PATH} 宣告 count=${triage.count}，實際有 ${entries.length} 筆 —— 摘要行引用的就是這個數字。`
    )
  }

  const findings = JSON.parse(readWorkingTree(FINDINGS_PATH))
  const findingCount = Array.isArray(findings) ? findings.length : -1
  if (findingCount !== entries.length) {
    violations.push(
      `${TRIAGE_PATH} 有 ${entries.length} 筆 disposition，但 ${path.basename(FINDINGS_PATH)} 有 ${findingCount} 條 finding —— 有 finding 沒有裁決，或有裁決沒有 finding。`
    )
  }

  let fixedCount = 0
  for (const [id, entry] of entries) {
    const verdict = String(entry?.verdict || '')
    if (verdict !== 'already-fixed') continue
    fixedCount += 1

    const anchor = String(entry?.anchor || '').trim()
    if (!anchor) {
      violations.push(`#${id} 判為 already-fixed 但沒有 anchor —— 沒有錨點的「已修」是無法反證的宣稱。`)
      continue
    }
    const parsed = parseAnchor(anchor)
    if (!parsed.ok) {
      violations.push(`#${id} 的 anchor 這一段讀不懂：\`${parsed.bad}\` —— 讀不懂就驗不了。`)
      continue
    }
    for (const segment of parsed.segments) {
      if (!trackedFiles.has(segment.file)) {
        violations.push(
          `#${id} 的 anchor 指向 \`${segment.file}\`，但它不在版控裡 —— 收據指著一個不存在的東西。`
        )
        continue
      }
      const total = trackedLineCount(segment.file)
      for (const line of segment.lines) {
        if (line > total) {
          violations.push(
            `#${id} 的 anchor \`${segment.file}:${line}\` 超出檔尾（該檔 ${total} 行）—— 行號漂掉了。`
          )
        }
      }
    }
  }

  // The triage file carries a `sha256`. It matches neither the raw bytes of
  // all-findings-249.json nor any canonical re-serialisation of it, so what it
  // binds cannot be determined from the repo. It is reported, never silently
  // accepted: a hash that nothing checks reads as integrity that does not exist.
  // Deciding whether to re-bind or delete it is a destructive verdict on someone
  // else's receipt (鐵律 17) and belongs to a cross-model round, not to this gate.
  const findingsDigest = createHash('sha256').update(readWorkingTree(FINDINGS_PATH)).digest('hex')
  if (triage.sha256 && triage.sha256 !== findingsDigest) {
    notices.push(
      `⚠️ ${TRIAGE_PATH} 的 \`sha256\` 綁不到任何可重現的來源（宣告 ${String(triage.sha256).slice(0, 12)}…，` +
        `${path.basename(FINDINGS_PATH)} 實際是 ${findingsDigest.slice(0, 12)}…）。` +
        `這個 gate 不會因此變紅——改寫或刪掉別人的收據是破壞性裁決，要跨模型複審。`
    )
  }

  if (violations.length > 0) {
    console.error(`${LABEL} FAIL: ${violations.length} 條`)
    for (const violation of violations) console.error(`  - ${violation}`)
    for (const notice of notices) console.error(`  ${notice}`)
    process.exit(1)
  }

  console.log(
    `${LABEL} OK — ${entries.length} 筆 disposition 與 ${findingCount} 條 finding 對齊；` +
      `${fixedCount} 筆 already-fixed 的 anchor 都指向版控裡真的存在、行號也在檔內的位置。`
  )
  console.log(
    `${LABEL} 這個 gate 不證明 anchor 處的程式真的實作了那個修法——那是語意宣稱，需要人讀。`
  )
  for (const notice of notices) console.log(`  ${notice}`)
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('check-backlog-triage-anchors.mjs')) {
  main()
}
