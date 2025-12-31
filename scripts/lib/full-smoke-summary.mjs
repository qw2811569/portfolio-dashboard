// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output, D5a + A): the full-smoke run summary — written by
// scripts/full-smoke.mjs at a FIXED path, read by the monthly restore rehearsal — and the copy of ONE run's evidence
// (report, receipts, the screenshots they cite) into a persistent directory. No fallback to "the latest report":
// a missing or foreign summary, or a cited file that is not there, fails.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const FULL_SMOKE_SUMMARY_SCHEMA = 'full-smoke-summary-v1'

/** @param {string} rootDir */
export const fullSmokeDir = (rootDir) => path.join(rootDir, '.playwright-artifacts', 'full-smoke')
/** @param {string} rootDir */
export const fullSmokeSummaryPath = (rootDir) => path.join(fullSmokeDir(rootDir), 'summary.json')

/**
 * @typedef {{ schema: string, runId: string, startedAt: string, sourceSha: string, reportDir: string,
 *   receipts: string[], screenshots: Array<{ path: string, receipt: string }>, playwright: Record<string, number> }} FullSmokeSummary
 */

/**
 * Read and check the summary of the run that just finished in `rootDir`.
 * @param {string} rootDir
 * @param {{ expectedSourceSha?: string }} [options] the source the run must have been made from
 * @returns {FullSmokeSummary}
 */
export function readFullSmokeSummary(rootDir, { expectedSourceSha } = {}) {
  const file = fullSmokeSummaryPath(rootDir)
  if (!existsSync(file))
    throw new Error(`[full-smoke-summary] no summary at ${file}: the run left no evidence list`)
  const summary = JSON.parse(readFileSync(file, 'utf8'))
  if (summary?.schema !== FULL_SMOKE_SUMMARY_SCHEMA)
    throw new Error(
      `[full-smoke-summary] ${file}: schema ${summary?.schema} is not ${FULL_SMOKE_SUMMARY_SCHEMA}`
    )
  for (const key of ['runId', 'startedAt', 'sourceSha', 'reportDir'])
    if (typeof summary[key] !== 'string' || summary[key] === '')
      throw new Error(`[full-smoke-summary] ${file}: ${key} missing`)
  if (!Array.isArray(summary.receipts) || !Array.isArray(summary.screenshots))
    throw new Error(`[full-smoke-summary] ${file}: receipts / screenshots must be lists`)
  if (expectedSourceSha && summary.sourceSha !== expectedSourceSha)
    throw new Error(
      `[full-smoke-summary] ${file}: made from ${summary.sourceSha}, not the staged source ${expectedSourceSha}`
    )
  return summary
}

/** @param {string} file */
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

/**
 * Where a cited evidence path goes under `target`: inside the repo it keeps its repo path minus the leading
 * `.playwright-artifacts/` (so per-test grouping survives); outside, `external/<hash>-<basename>`.
 * @param {string} rootDir
 * @param {string} cited a receipt path: repo-relative, or absolute for an output outside the repo
 */
function persistedName(rootDir, cited) {
  if (path.isAbsolute(cited)) {
    const rel = path.relative(rootDir, cited)
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      const tag = createHash('sha256').update(cited).digest('hex').slice(0, 12)
      return path.join('external', `${tag}-${path.basename(cited)}`)
    }
    cited = rel
  }
  const parts = cited.split(/[\\/]/u)
  if (parts.includes('..'))
    throw new Error(`[full-smoke-summary] cited path escapes the run: ${cited}`)
  return path.join(...(parts[0] === '.playwright-artifacts' ? parts.slice(1) : parts))
}

/**
 * Copy one run's report, receipts and the screenshots they cite from `rootDir` into `persistentDir`, rewrite each
 * persisted receipt's `screenshots` to the persisted copies, and verify every copy byte for byte.
 * @param {{ rootDir: string, persistentDir: string, summary: FullSmokeSummary }} input
 * @returns {{ reportDir: string, receipts: string[], screenshots: string[] }} absolute persisted paths
 */
export function persistFullSmokeEvidence({ rootDir, persistentDir, summary }) {
  const resolveCited = (cited) => (path.isAbsolute(cited) ? cited : path.join(rootDir, cited))
  const reportSource = resolveCited(summary.reportDir)
  if (!existsSync(reportSource) || !statSync(reportSource).isDirectory())
    throw new Error(`[full-smoke-summary] the run's report ${summary.reportDir} is missing`)
  const reportDir = path.join(persistentDir, 'playwright-report')
  mkdirSync(persistentDir, { recursive: true })
  cpSync(reportSource, reportDir, { recursive: true })

  /** @type {Map<string, string>} cited → persisted absolute */
  const shotMap = new Map()
  for (const { path: cited } of summary.screenshots) {
    if (shotMap.has(cited)) continue
    const source = resolveCited(cited)
    if (!existsSync(source))
      throw new Error(`[full-smoke-summary] cited screenshot is missing: ${cited}`)
    const target = path.join(persistentDir, 'screenshots', persistedName(rootDir, cited))
    mkdirSync(path.dirname(target), { recursive: true })
    cpSync(source, target)
    if (sha256(source) !== sha256(target))
      throw new Error(`[full-smoke-summary] persisted copy differs from ${cited}`)
    shotMap.set(cited, target)
  }

  const receipts = []
  for (const cited of summary.receipts) {
    const source = resolveCited(cited)
    if (!existsSync(source))
      throw new Error(`[full-smoke-summary] cited receipt is missing: ${cited}`)
    const payload = JSON.parse(readFileSync(source, 'utf8'))
    payload.screenshots = (payload.screenshots ?? []).map((shot) => {
      const persisted = shotMap.get(shot)
      if (!persisted)
        throw new Error(
          `[full-smoke-summary] ${cited} cites ${shot}, which the summary does not list`
        )
      return path.relative(persistentDir, persisted).split(path.sep).join('/')
    })
    const target = path.join(persistentDir, 'evidence', path.basename(source))
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`)
    receipts.push(target)
  }

  return { reportDir, receipts, screenshots: [...shotMap.values()].sort() }
}
