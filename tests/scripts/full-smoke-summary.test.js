// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output, A): the restore rehearsal persists exactly one full-smoke run — the
// one its fixed-path summary lists — and fails instead of guessing. Isolated temp roots; expected paths are written
// out here, not derived from the module.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  FULL_SMOKE_SUMMARY_SCHEMA,
  fullSmokeSummaryPath,
  persistFullSmokeEvidence,
  readFullSmokeSummary,
} from '../../scripts/lib/full-smoke-summary.mjs'

let stage = ''
let persistent = ''
beforeEach(() => {
  stage = mkdtempSync(path.join(os.tmpdir(), 'full-smoke-stage-'))
  persistent = path.join(
    mkdtempSync(path.join(os.tmpdir(), 'full-smoke-keep-')),
    'restore-rehearsal-2026-10'
  )
})
afterEach(() => {
  rmSync(stage, { recursive: true, force: true })
  rmSync(path.dirname(persistent), { recursive: true, force: true })
})

const SHA = 'a'.repeat(40)
const put = (rel, body) => {
  const file = path.join(stage, rel)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, body)
  return file
}
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

/** one run: a report, one receipt citing two nested screenshots, and the summary listing them */
function stageRun({ omit = null } = {}) {
  put('.playwright-artifacts/full-smoke/playwright-report/index.html', '<html>THIS RUN</html>')
  const shots = [
    '.playwright-artifacts/golden-path-home-chromium/screenshots/01-home.png',
    '.playwright-artifacts/golden-path-home-chromium/screenshots/ux-06-verify/me-daily.png',
  ]
  for (const shot of shots) if (shot !== omit) put(shot, `PNG ${shot}`)
  const receipt = '.playwright-artifacts/evidence/chromium-golden-path.json'
  put(receipt, JSON.stringify({ project: 'chromium', screenshots: shots }))
  const summary = {
    schema: FULL_SMOKE_SUMMARY_SCHEMA,
    runId: '2026-10-03T150000000Z',
    startedAt: '2026-10-03T15:00:00.000Z',
    sourceSha: SHA,
    playwright: { total: 1, passed: 1, failed: 0, skipped: 0, exitStatus: 0 },
    reportDir: '.playwright-artifacts/full-smoke/playwright-report',
    receipts: [receipt],
    screenshots: shots.map((shot) => ({ path: shot, receipt })),
  }
  put('.playwright-artifacts/full-smoke/summary.json', JSON.stringify(summary))
  return summary
}

describe('readFullSmokeSummary', () => {
  it('reads the run made from the staged source', () => {
    stageRun()
    expect(readFullSmokeSummary(stage, { expectedSourceSha: SHA })).toMatchObject({
      runId: '2026-10-03T150000000Z',
    })
    expect(fullSmokeSummaryPath(stage)).toBe(
      path.join(stage, '.playwright-artifacts/full-smoke/summary.json')
    )
  })

  it('no summary → fails (the run left no evidence list); never falls back to a report it can find', () => {
    put('docs/qa/playwright-report-2026-04-18/index.html', '<html>OLD</html>')
    expect(() => readFullSmokeSummary(stage, { expectedSourceSha: SHA })).toThrow(/no summary/u)
  })

  it('a summary made from another source → fails', () => {
    stageRun()
    expect(() => readFullSmokeSummary(stage, { expectedSourceSha: 'b'.repeat(40) })).toThrow(
      /not the staged source/u
    )
  })

  it('a summary of another schema → fails', () => {
    put(
      '.playwright-artifacts/full-smoke/summary.json',
      JSON.stringify({ schema: 'something-else' })
    )
    expect(() => readFullSmokeSummary(stage)).toThrow(/schema/u)
  })
})

describe('persistFullSmokeEvidence', () => {
  it('with an old docs/qa report beside it, only THIS run’s report is persisted', () => {
    const summary = stageRun()
    put('docs/qa/playwright-report-2026-12-31/index.html', '<html>OLD BUT SORTS LAST</html>')
    persistFullSmokeEvidence({ rootDir: stage, persistentDir: persistent, summary })
    expect(readFileSync(path.join(persistent, 'playwright-report/index.html'), 'utf8')).toBe(
      '<html>THIS RUN</html>'
    )
  })

  it('nested screenshots and the receipt stay readable after the staging tree is deleted, byte for byte', () => {
    const summary = stageRun()
    const before = {
      home: sha(path.join(stage, summary.screenshots[0].path)),
      daily: sha(path.join(stage, summary.screenshots[1].path)),
    }
    const out = persistFullSmokeEvidence({ rootDir: stage, persistentDir: persistent, summary })
    rmSync(stage, { recursive: true, force: true })

    const home = path.join(
      persistent,
      'screenshots/golden-path-home-chromium/screenshots/01-home.png'
    )
    const daily = path.join(
      persistent,
      'screenshots/golden-path-home-chromium/screenshots/ux-06-verify/me-daily.png'
    )
    expect(out.screenshots).toEqual([home, daily].sort())
    expect(sha(home)).toBe(before.home)
    expect(sha(daily)).toBe(before.daily)
    const receipt = JSON.parse(
      readFileSync(path.join(persistent, 'evidence/chromium-golden-path.json'), 'utf8')
    )
    expect(receipt.screenshots).toEqual([
      'screenshots/golden-path-home-chromium/screenshots/01-home.png',
      'screenshots/golden-path-home-chromium/screenshots/ux-06-verify/me-daily.png',
    ])
    for (const cited of receipt.screenshots)
      expect(existsSync(path.join(persistent, cited))).toBe(true)
  })

  it('a cited screenshot that is missing → fails (no silent partial evidence)', () => {
    const summary = stageRun({
      omit: '.playwright-artifacts/golden-path-home-chromium/screenshots/ux-06-verify/me-daily.png',
    })
    expect(() =>
      persistFullSmokeEvidence({ rootDir: stage, persistentDir: persistent, summary })
    ).toThrow(/cited screenshot is missing: .*me-daily\.png/u)
  })

  it('the run’s report missing → fails', () => {
    const summary = stageRun()
    rmSync(path.join(stage, '.playwright-artifacts/full-smoke/playwright-report'), {
      recursive: true,
    })
    expect(() =>
      persistFullSmokeEvidence({ rootDir: stage, persistentDir: persistent, summary })
    ).toThrow(/report .* is missing/u)
  })

  it('a receipt citing a screenshot the summary does not list → fails', () => {
    const summary = stageRun()
    summary.screenshots = summary.screenshots.slice(0, 1)
    expect(() =>
      persistFullSmokeEvidence({ rootDir: stage, persistentDir: persistent, summary })
    ).toThrow(/which the summary does not list/u)
  })

  it('an output outside the run root (an explicit /tmp --output) is kept under screenshots/external', () => {
    const summary = stageRun()
    const external = path.join(mkdtempSync(path.join(os.tmpdir(), 'full-smoke-ext-')), 'shot.png')
    writeFileSync(external, 'EXT')
    summary.screenshots.push({ path: external, receipt: summary.receipts[0] })
    const out = persistFullSmokeEvidence({ rootDir: stage, persistentDir: persistent, summary })
    const kept = out.screenshots.find((file) => file.includes(`${path.sep}external${path.sep}`))
    expect(kept && readFileSync(kept, 'utf8')).toBe('EXT')
    rmSync(path.dirname(external), { recursive: true, force: true })
  })
})
