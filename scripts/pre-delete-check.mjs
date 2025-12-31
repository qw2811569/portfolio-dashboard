#!/usr/bin/env node
// @ts-check
/**
 * Gate for destructive verdicts: 鐵律 17 (cross-model review) + the deletion
 * oracle that `docs/decisions/2026-08-08-destructive-verdicts-and-verifier-environments.md`
 * §3.3 named but left unimplemented.
 *
 * That decision doc calls this file `scripts/pre-delete-check.sh`; it is a `.mjs`
 * here because every other gate in this repo is (`scripts/check-*.mjs` + a
 * `tests/scripts/*.test.mjs`), and a lone shell gate would be the odd one out.
 *
 * Why this gate exists (2026-08-08, two losses on record):
 *   1. P9 誤判 — a cleanup packet judged three `.agents/skills/<name>/SKILL.md` files
 *      "non-authoritative duplicates" and marked them for deletion. All three
 *      SHAs differed; two were Codex-facing adapters. Deleting them would have
 *      silently removed Codex's access to those skills. No cross-model review.
 *   2. 矽晶圓 12 檔刪除 — the one destructive action in that段落 that actually
 *      ran, on a P11 → P11b same-model self-correction. Same-model correction
 *      rounds do not count as review. `.tmp/model-builder-wafer/venv` is gone
 *      and those models can never be re-run.
 *   The one packet that DID get cross-model review (P1–P3, Qwen 敵意複審) turned
 *   up 3 real defects. The highest-risk action got the least diverse review.
 *
 * Two doors, both must open:
 *
 *   Door 1 — cross-model review. The receipt must carry `cross_model_review`
 *   naming an agent whose PROVIDER differs from the executor's. Provider, not
 *   agent name: two Claude sessions reviewing each other is the same model
 *   twice, which is exactly the failure 鐵律 17 describes ("同模型修正輪（Xb）
 *   不算複審").
 *
 *   Door 2 — discovery smoke. §3.3's finding: 列舉式 discovery 消費者對 grep
 *   結構性失明. The skill loaders glob a directory; nothing in the repo
 *   references those files by path, so a reference grep returns zero and reads
 *   as "unused". Any target sitting on such a surface therefore needs positive
 *   evidence in the receipt, because absence-of-references proves nothing there.
 *
 * Deliberately NOT keyword-based. §3.2 killed the "completeness-claim keyword"
 * gate with numbers: 12/12 non-QA deliverables contained such claims (the gate
 * was coextensive with the whole set) and it still missed three. The only
 * bindable trigger is 下一步動作會不會縮小回復空間 — so this binds to deletion,
 * not to how the verdict was phrased.
 *
 * 2026-08-20 hardening, after an adversarial review round found the first cut
 * had holes big enough to drive the original incident through:
 *   - rename detection was ON, so "skill moved off the glob surface" — the exact
 *     P9 shape — was classified R and never reached the gate. Now `--no-renames`.
 *     History justifies it: 0 deletions and 0 renames under `.agents/skills`,
 *     `.claude/skills`, `.github/workflows` across 3629 commits, so the strictness
 *     costs no routine noise.
 *   - CI mode could never be satisfied: it passed no receipt, so any surface
 *     deletion was a permanent red with no path to green, and the only way out
 *     was to route around the gate. A gate with no achievable pass state trains
 *     people to disable it. Receipts now live in `--receipt-dir` (default
 *     `.receipts/pre-delete/`) and CI reads them.
 *   - paths were compared with a single `./` strip and a case-sensitive prefix,
 *     so `.Agents/skills/x`, `./ /` doubles, `..` segments and absolute paths all
 *     missed the surface and skipped Door 2 entirely.
 *   - the surface directory itself did not match its own prefix, so expressing a
 *     deletion as `--targets deploy` cleared the gate.
 *
 * What this gate CANNOT do (state it here rather than let the green mislead):
 *   - Door 2 accepts any non-blank evidence string. "我看過了" passes. The
 *     requirement is positive output from the enumerating consumer, and whether
 *     a given string is that output cannot be decided mechanically — the same
 *     open-set problem §3.2 hit. The gate forces the question to be answered in
 *     writing and puts the answer in version control where a reviewer sees it;
 *     judging the answer is still a human job.
 *   - It binds to deletion. A file emptied, or replaced with a stub, is not a
 *     deletion in git's eyes and does not reach this gate.
 *   - CI mode only demands receipts for discovery surfaces. Deleting an ordinary
 *     source file gets no cross-model review from this gate, by design: a gate
 *     that fires on every PR gets routed around rather than satisfied.
 *
 * Usage:
 *   node scripts/pre-delete-check.mjs --receipt <path> --targets <path,...>
 *   node scripts/pre-delete-check.mjs --from-git origin/main [--receipt-dir <dir>]
 *
 * Exit 0 clean, 1 on any violation, 2 on usage error.
 *
 * Tests: tests/scripts/pre-delete-check.test.mjs
 */

import { readFileSync, existsSync, readdirSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, relative, isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { argv, exit, cwd } from 'node:process'

/**
 * Agent → provider. Kept local rather than imported from
 * `scripts/lib/model-handoff-contract.mjs`: that module is untracked
 * work-in-progress and its exports are not settled, and this gate must not break
 * when it churns.
 *
 * The two maps are NOT identical and deliberately so — contract carries
 * claude/codex/qwen (the consensus-round roster) while this gate also knows
 * `gemini`, because a deletion can be reviewed by an agent that never sits a
 * consensus round. `tests/scripts/pre-delete-check.test.mjs` asserts the overlap
 * agrees and pins the extra key, so a silent divergence on a SHARED agent fails
 * loudly while the intentional extra does not read as drift.
 */
export const AGENT_PROVIDER = Object.freeze({
  claude: 'anthropic',
  codex: 'openai',
  qwen: 'qwen',
  gemini: 'google',
})

/** @param {string} agent @returns {boolean} own-property membership, not truthiness */
export function isKnownAgent(agent) {
  return Object.prototype.hasOwnProperty.call(AGENT_PROVIDER, agent)
}

/**
 * Paths whose consumers enumerate a directory instead of referencing a path.
 * A reference grep over these returns zero for a file that is very much in use,
 * so "no references found" is not evidence of deadness here.
 *
 * Each entry is a prefix match against a normalized repo-relative POSIX path.
 * `why` is printed in the failure so the reader knows which consumer is blind —
 * it must name a consumer that actually exists. The first cut of this list
 * asserted `backlog-tracker.mjs` scans `docs/audits/` (it reads six named files)
 * and that the systemd installer walks `deploy/` (it iterates a hard-coded
 * array); a reader who verified those would have found the cited consumer was
 * not one, which is the same declared-but-unwired shape this gate guards.
 *
 * `tests/` is deliberately NOT here even though vitest globs it. Test deletions
 * are the one category here with real history (10 of 3629 commits), and the risk
 * of deleting a test is lost coverage — visible in review — not a silently
 * broken consumer. Scope stays on surfaces where "grep found nothing" has
 * actually been mistaken for "unused".
 */
export const DISCOVERY_SURFACES = Object.freeze([
  { prefix: '.claude/skills/', why: 'Claude Code 靠列舉這個目錄載入 skill；repo 內沒有任何檔案用路徑引用它們' },
  { prefix: '.agents/skills/', why: 'Codex 靠列舉這個目錄載入 skill（見 check-agent-skill-adapters.mjs — P9 誤判就發生在這裡）' },
  { prefix: '.github/workflows/', why: 'GitHub Actions 靠列舉這個目錄找 workflow；repo 內沒有清單，charter-owner-ledger-lint.yml 的外部引用數是 0' },
  { prefix: '.husky/', why: 'git 靠 core.hooksPath 下的檔名慣例找 hook；沒有任何檔案引用 .husky/pre-commit，刪掉會靜默停用它掛的所有 pre-commit gate' },
  { prefix: 'docs/decisions/', why: '規則以檔名在散文中引用 decision doc，且 index.md 逐條列舉；靜態 import 圖看不到這種引用' },
  { prefix: 'docs/audits/', why: 'backlog 的權威來源，CLAUDE.md 指定它是待修 bug 的唯一入口；backlog-tracker.mjs 讀其下具名檔案，刪除會讓 tracker 直接失去輸入' },
  { prefix: 'deploy/', why: 'systemd unit 檔由 install-cron-systemd.sh 依 TIMERS 陣列逐名安裝；unit 檔本身不被任何程式 import，grep 引用數為 0' },
])

/**
 * Canonicalize a path for surface matching.
 *
 * Every spelling of the same location must land on the same string, or Door 2 is
 * silently skipped: the first cut only stripped one leading `./`, so `.//x`,
 * `a/../.agents/skills/x`, an absolute path, and a case variant each returned
 * null and passed the gate.
 *
 * @param {string} p
 * @param {string} [root] repo root, used to relativize absolute paths
 * @returns {string} normalized repo-relative POSIX path (no trailing slash)
 */
export function normalizeTarget(p, root) {
  let s = String(p ?? '').replace(/\\/g, '/').trim()
  if (!s) return ''
  if (isAbsolute(s) && root) {
    const rel = relative(root, s).replace(/\\/g, '/')
    // A path outside the root stays absolute; it cannot be on a repo surface.
    if (rel && !rel.startsWith('../')) s = rel
  }
  const absolutePrefix = s.startsWith('/') ? '/' : ''
  /** @type {string[]} */
  const out = []
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') { out.pop(); continue }
    out.push(seg)
  }
  return absolutePrefix + out.join('/')
}

/**
 * @param {string} p
 * @param {string} [root]
 * @returns {{prefix: string, why: string} | null}
 */
export function discoverySurfaceFor(p, root) {
  const norm = normalizeTarget(p, root)
  if (!norm) return null
  // macOS is case-insensitive by default, so `.Agents/skills/x` and
  // `.agents/skills/x` are the same directory on disk while git treats them as
  // distinct paths. Matching case-insensitively means a case-variant spelling
  // cannot skip Door 2.
  const lower = norm.toLowerCase()
  return (
    DISCOVERY_SURFACES.find((s) => {
      const sp = s.prefix.toLowerCase()
      // The surface directory itself counts: deleting `deploy` is deleting every
      // unit file under it, and `'deploy'.startsWith('deploy/')` is false.
      return lower.startsWith(sp) || lower === sp.replace(/\/$/, '')
    }) ?? null
  )
}

/**
 * @typedef {Object} Receipt
 * @property {string} [executor] agent that performed / will perform the deletion
 * @property {{reviewer?: string, verdict?: string, round?: string}} [cross_model_review]
 * @property {Record<string, string>} [discovery_smoke] target path → evidence line
 */

/**
 * @param {Receipt} receipt
 * @param {string[]} targets repo-relative paths being deleted
 * @param {string} [root]
 * @returns {{violations: string[], notes: string[]}}
 */
export function evaluate(receipt, targets, root, providerMap = AGENT_PROVIDER) {
  /** @param {string} a @returns {boolean} */
  const known = (a) => Object.prototype.hasOwnProperty.call(providerMap, a)
  /** @type {string[]} */
  const violations = []
  /** @type {string[]} */
  const notes = []

  // ---- Door 1: cross-model review -----------------------------------------
  const executor = receipt.executor
  const review = receipt.cross_model_review

  if (!executor) {
    violations.push('receipt 缺 `executor` 欄：無法判定複審者是否為非執行模型')
  } else if (!known(executor)) {
    violations.push(`receipt.executor 未知 agent：${executor}（已知：${Object.keys(providerMap).join('、')}）`)
  }

  if (!review) {
    // This is the literal words of 鐵律 17: receipt 缺 cross_model_review 欄＝fail closed.
    violations.push('receipt 缺 `cross_model_review` 欄＝fail closed（鐵律 17）')
  } else {
    const reviewer = review.reviewer
    if (!reviewer) {
      violations.push('cross_model_review 缺 `reviewer`')
    } else if (!known(reviewer)) {
      violations.push(`cross_model_review.reviewer 未知 agent：${reviewer}`)
    } else if (executor && known(executor) && providerMap[executor] === providerMap[reviewer]) {
      // The failure 鐵律 17 is named after: P11 → P11b was the same model twice.
      violations.push(
        `複審者與執行者同 provider（${executor}→${providerMap[executor]} vs ` +
          `${reviewer}→${providerMap[reviewer]}）：同模型修正輪不算複審`
      )
    }
    const verdict = review.verdict
    if (verdict === undefined || verdict === null || verdict === '') {
      violations.push('cross_model_review 缺 `verdict`（approve / approve_with_findings / block）')
    } else if (typeof verdict !== 'string') {
      // Without this the gate threw a TypeError on `"verdict": true`. It still
      // failed closed, but the operator got a stack trace instead of the reason.
      violations.push(`cross_model_review.verdict 必須是字串，收到 ${typeof verdict}`)
    } else if (!/^(approve|approve_with_findings|block)$/i.test(verdict.trim())) {
      violations.push(`cross_model_review.verdict 無法解析：${verdict}`)
    } else if (/^block$/i.test(verdict.trim())) {
      violations.push('cross_model_review.verdict = BLOCK：不得執行刪除')
    }
  }

  // ---- Door 2: discovery smoke --------------------------------------------
  // Both sides are normalized before comparison. The first cut matched the
  // surface on a normalized path but looked the evidence up under the raw
  // string, so a receipt keyed by canonical path failed the moment the caller
  // passed a `./`-prefixed target.
  const smokeRaw = receipt.discovery_smoke ?? {}
  /** @type {Record<string, string>} */
  const smoke = {}
  for (const [k, v] of Object.entries(smokeRaw)) {
    smoke[normalizeTarget(k, root)] = v
  }

  for (const target of targets) {
    const surface = discoverySurfaceFor(target, root)
    if (!surface) continue
    const evidence = smoke[normalizeTarget(target, root)]
    // Type-checked, not just truthy: `true`, `42` and `{}` all stringify to a
    // non-blank value, so a receipt could satisfy door 2 with a boolean.
    if (typeof evidence !== 'string' || !evidence.trim()) {
      violations.push(
        `${target} 位於 discovery surface（${surface.prefix}）但 receipt.discovery_smoke 無證據。\n` +
          `      ${surface.why}\n` +
          `      reference grep 在這裡回 0 不代表沒人用 —— 需要列舉式消費者的實際輸出`
      )
    } else {
      notes.push(`${target} discovery 證據：${String(evidence).trim()}`)
    }
  }

  return { violations, notes }
}

/**
 * @param {string} base @param {string} root @returns {string[]}
 * @throws {Error} tagged `usage` when the base ref is unresolvable, so the caller
 *   can exit 2 (misconfiguration) instead of 1 (violation). A stale or unfetched
 *   `origin/main` is a setup problem; reporting it as a gate failure trains the
 *   reader to ignore the gate.
 */
export function deletedFilesSince(base, root) {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'ignore', 'ignore'],
    })
  } catch {
    const err = new Error(`base ref 無法解析：${base}（是否需要先 git fetch origin？）`)
    // @ts-expect-error tag for the caller's exit-code decision
    err.kind = 'usage'
    throw err
  }
  // `--no-renames` is load-bearing, not a style choice. With git's default
  // rename detection a file removed from a glob surface while a similar file is
  // added elsewhere is reported as R and never appears here — that is precisely
  // the P9 shape (a skill moved off the surface Codex enumerates), so the gate
  // would go blind on the incident it was written for. The strictness is free:
  // 0 renames under any skills/workflows surface in 3629 commits.
  // `-z` (NUL-delimited) is required, not cosmetic. With the default
  // `core.quotePath=true`, `--name-only` renders a non-ASCII path as a quoted,
  // backslash-escaped string — `"docs/decisions/\\344\\270\\255..."` — which
  // matches no surface prefix, so deleting a Chinese-named decision doc cleared
  // the gate with exit 0. Setting `core.quotePath=false` would not be enough
  // either: a filename containing a newline or tab still breaks line splitting.
  const out = execFileSync(
    'git',
    ['diff', '--diff-filter=D', '--no-renames', '-z', '--name-only', `${base}...HEAD`],
    { cwd: root, encoding: 'utf8' }
  )
  return out.split('\0').filter((p) => p.length > 0)
}

/**
 * Paths whose deletion is introduced by THIS diff's receipt directory changes.
 *
 * Without this, receipts were replayable: a receipt committed on base covered
 * any later deletion of the same path forever, and a receipt-only PR (no
 * deletions, so `targets.length === 0` and an early exit 0) could pre-seed
 * approval for a deletion that had not been reviewed yet. A cross-model review
 * is evidence about a specific removal, not a standing permission.
 *
 * @param {string} base @param {string} root @param {string} receiptDir
 * @returns {Set<string>} receipt files added or modified in this diff
 */
export function receiptsTouchedInDiff(base, root, receiptDir) {
  try {
    const out = execFileSync(
      'git',
      ['diff', '--diff-filter=AM', '-z', '--name-only', `${base}...HEAD`, '--', receiptDir],
      { cwd: root, encoding: 'utf8' }
    )
    return new Set(out.split('\0').filter((p) => p.length > 0))
  } catch {
    return new Set()
  }
}

/**
 * Load every receipt in the receipt directory and merge them.
 *
 * CI has no way to pass `--receipt`, so without this the gate had no reachable
 * pass state for a surface deletion: it printed "補一份 receipt 後重跑" at a run
 * that could not accept one. Receipts are committed files, which also makes the
 * cross-model review itself reviewable in the PR.
 *
 * @param {string} dir @param {string} root
 * @returns {{receipts: Array<{file: string, receipt: Receipt}>, errors: string[]}}
 */
export function loadReceiptDir(dir, root) {
  const abs = isAbsolute(dir) ? dir : resolve(root, dir)
  /** @type {Array<{file: string, receipt: Receipt}>} */
  const receipts = []
  /** @type {string[]} */
  const errors = []
  if (!existsSync(abs)) return { receipts, errors }
  for (const name of readdirSync(abs).sort()) {
    if (!name.endsWith('.json')) continue
    const full = join(abs, name)
    try {
      receipts.push({ file: join(dir, name), receipt: JSON.parse(readFileSync(full, 'utf8')) })
    } catch (err) {
      errors.push(`${join(dir, name)}: 不是合法 JSON（${err instanceof Error ? err.message : String(err)}）`)
    }
  }
  return { receipts, errors }
}

/** @param {string[]} args */
function parseArgs(args) {
  /** @type {{receipt?: string, targets?: string, fromGit?: string, receiptDir: string, root: string}} */
  const opts = { root: cwd(), receiptDir: '.receipts/pre-delete' }
  for (let i = 0; i < args.length; i += 1) {
    switch (args[i]) {
      case '--receipt': opts.receipt = args[i + 1]; i += 1; break
      case '--targets': opts.targets = args[i + 1]; i += 1; break
      case '--from-git': opts.fromGit = args[i + 1]; i += 1; break
      case '--receipt-dir': opts.receiptDir = args[i + 1]; i += 1; break
      case '--root': opts.root = args[i + 1]; i += 1; break
      default:
        throw new Error(`unknown argument: ${args[i]}`)
    }
  }
  return opts
}

function main() {
  let opts
  try {
    opts = parseArgs(argv.slice(2))
  } catch (err) {
    console.error(`pre-delete-check: ${err instanceof Error ? err.message : String(err)}`)
    console.error('usage: node scripts/pre-delete-check.mjs --receipt <path> (--targets a,b | --from-git <base>)')
    exit(2)
    return
  }

  if (!opts.targets && !opts.fromGit) {
    console.error('pre-delete-check: one of --targets or --from-git is required')
    exit(2)
    return
  }
  if (opts.targets && opts.fromGit) {
    // Previously --targets silently won, so `--from-git base --targets harmless.js`
    // reported on the harmless file and ignored every real deletion in the diff.
    console.error('pre-delete-check: --targets and --from-git are mutually exclusive')
    exit(2)
    return
  }
  if (!opts.receipt && !opts.fromGit) {
    console.error('pre-delete-check: --receipt is required unless --from-git is used')
    exit(2)
    return
  }
  if (opts.receipt && !existsSync(opts.receipt)) {
    console.error(`pre-delete-check: receipt not found: ${opts.receipt}`)
    exit(2)
    return
  }

  /** @type {string[]} */
  let targets
  try {
    targets = opts.targets
      ? opts.targets.split(',').map((t) => t.trim()).filter(Boolean)
      : deletedFilesSince(/** @type {string} */ (opts.fromGit), opts.root)
  } catch (err) {
    console.error(`pre-delete-check: ${err instanceof Error ? err.message : String(err)}`)
    exit(2)
    return
  }

  if (targets.length === 0) {
    console.log('=== 破壞性裁決 gate：0 個刪除目標，gate 不適用 ===')
    exit(0)
    return
  }

  const surfaceTargets = targets.filter((t) => discoverySurfaceFor(t, opts.root))

  // Explicit receipt: check every target, surface or not.
  if (opts.receipt) {
    /** @type {Receipt} */
    let receipt
    try {
      receipt = JSON.parse(readFileSync(opts.receipt, 'utf8'))
    } catch (err) {
      console.error(`pre-delete-check: receipt is not valid JSON: ${err instanceof Error ? err.message : String(err)}`)
      exit(2)
      return
    }
    if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) {
      console.error('pre-delete-check: receipt must be a JSON object')
      exit(2)
      return
    }
    report(receipt, targets, opts.root)
    return
  }

  // CI mode: scope the demand to the surfaces where "grep found nothing" has
  // actually been mistaken for "unused". Requiring a cross-model receipt for
  // every ordinary file deletion would fire on almost every PR, and a gate that
  // fires on everything gets routed around instead of satisfied.
  console.log(`=== 破壞性裁決 gate：${targets.length} 個刪除目標，${surfaceTargets.length} 個落在 discovery surface ===`)
  if (surfaceTargets.length === 0) {
    console.log('無需 receipt。')
    exit(0)
    return
  }

  const { receipts: allReceipts, errors } = loadReceiptDir(opts.receiptDir, opts.root)

  // A malformed receipt must fail the run, not merely print. Previously a broken
  // file printed ❌ and the run still exited 0 as long as some other receipt
  // covered the targets — so a receipt that silently stopped parsing (a bad
  // merge, a truncated write) degraded coverage without ever going red.
  if (errors.length > 0) {
    for (const e of errors) console.error(`❌ ${e}`)
    console.error('\nreceipt 目錄有無法解析的檔案，fail closed。')
    exit(1)
    return
  }

  // Only receipts this diff actually added or modified count. A receipt already
  // on base is a standing permission, not evidence about this removal — and
  // because a receipt-only PR has zero deletions and exits early, one could be
  // pre-seeded for a deletion nobody had reviewed yet.
  const touched = receiptsTouchedInDiff(/** @type {string} */ (opts.fromGit), opts.root, opts.receiptDir)
  const stale = allReceipts.filter((r) => !touched.has(r.file.replace(/\\/g, '/')))
  const receipts = allReceipts.filter((r) => touched.has(r.file.replace(/\\/g, '/')))
  for (const r of stale) {
    console.log(`  · 略過 ${r.file}：不是本次 diff 新增或修改的 receipt`)
  }

  if (receipts.length === 0) {
    console.error('')
    for (const t of surfaceTargets) {
      const s = discoverySurfaceFor(t, opts.root)
      console.error(`❌ ${t}（${s?.prefix}）`)
    }
    console.error(`\n這些位置的消費者靠列舉目錄，reference grep 回 0 不代表沒人用。`)
    console.error(`鐵律 17：破壞性裁決必須跨模型複審。在 ${opts.receiptDir}/ 放一份 receipt 並 commit：`)
    console.error('  {"executor":"<agent>","cross_model_review":{"reviewer":"<另一 provider 的 agent>","verdict":"approve"},')
    console.error('   "discovery_smoke":{"<刪除路徑>":"<列舉式消費者的實際輸出>"}}')
    exit(1)
    return
  }

  // Any receipt in the directory may cover a given target; a target is satisfied
  // when at least one receipt clears both doors for it.
  /** @type {string[]} */
  const unsatisfied = []
  /** @type {string[]} */
  const allNotes = []
  /** @type {string[]} */
  const lastViolations = []
  for (const t of surfaceTargets) {
    let ok = false
    for (const { receipt } of receipts) {
      const { violations, notes } = evaluate(receipt, [t], opts.root)
      if (violations.length === 0) { ok = true; allNotes.push(...notes); break }
      lastViolations.push(...violations.map((v) => `${v}`))
    }
    if (!ok) unsatisfied.push(t)
  }

  for (const n of allNotes) console.log(`  · ${n}`)

  if (unsatisfied.length === 0) {
    console.log(`✅ ${surfaceTargets.length} 個 surface 刪除都有跨模型複審 receipt（${opts.receiptDir}/，${receipts.length} 份）`)
    exit(0)
    return
  }

  console.error('')
  for (const t of unsatisfied) console.error(`❌ ${t} 沒有任何 receipt 同時通過兩道門`)
  for (const v of [...new Set(lastViolations)]) console.error(`   ${v}`)
  console.error(`\n鐵律 17：破壞性裁決必須跨模型複審；缺欄＝fail closed。`)
  console.error('全文：docs/decisions/2026-08-08-destructive-verdicts-and-verifier-environments.md')
  exit(1)
}

/** @param {Receipt} receipt @param {string[]} targets @param {string} root */
function report(receipt, targets, root) {
  console.log(`=== 破壞性裁決 gate：${targets.length} 個刪除目標 ===`)
  const { violations, notes } = evaluate(receipt, targets, root)
  for (const note of notes) console.log(`  · ${note}`)
  if (violations.length === 0) {
    console.log(`✅ 跨模型複審與 discovery smoke 齊備（executor=${receipt.executor}, reviewer=${receipt.cross_model_review?.reviewer}）`)
    exit(0)
    return
  }
  console.error('')
  for (const v of violations) console.error(`❌ ${v}`)
  console.error(`\n${violations.length} 項未過。鐵律 17：破壞性裁決必須跨模型複審；缺欄＝fail closed。`)
  console.error('全文：docs/decisions/2026-08-08-destructive-verdicts-and-verifier-environments.md')
  exit(1)
}

// Only run when invoked directly, so the test can import the pure functions.
// Compared as resolved file URLs: the previous `file://${argv[1]}` string compare
// silently no-opped (exit 0, no output) whenever the path needed percent-encoding
// — a space, `#`, or CJK character in the checkout path — or was reached through
// a symlink. A gate that prints nothing and exits 0 reads exactly like a pass.
const invokedPath = argv[1] ? (() => { try { return realpathSync(argv[1]) } catch { return argv[1] } })() : ''
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) main()
