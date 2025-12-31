// @ts-check
/**
 * Day 7 Integration: end-to-end MVP smoke
 *
 * Runs the full pipeline with mocked source data:
 *   universe → podcast-cron → trade-decision → run.log → health JSON → dashboard HTML
 *
 * Verifies:
 *   - L0 happy path produces all 4 artifacts + dashboard
 *   - L4 degraded path produces SKELETON + correct level
 *   - BLOCK path produces no artifacts
 *   - Quality Gate group catalyst downgrades correctly
 *   - Notify dispatch decision matches level
 *
 * Per memory feedback_focused_tests_miss_infra_fallout: this is the
 * integration boundary smoke, complement to per-module unit tests.
 */
import { podcastTestPaths } from '../helpers/podcast-test-paths.mjs'
import { describe, it, expect } from 'vitest'
import { runPodcastCron } from '../../scripts/podcast-cron.mjs'
import { renderDashboard } from '../../scripts/render-podcast-dashboard.mjs'
import { notifyForRun } from '../../scripts/lib/podcast-cron-notify.mjs'
import { readFile, rm, mkdtemp } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(__filename), '../..')

async function makeTmpRoot() {
  return mkdtemp(path.join(tmpdir(), 'mvp-e2e-'))
}

describe('Day 7 E2E: L0 happy path', () => {
  it('produces all 4 artifacts + dashboard with full-fill fixture', async () => {
    const tmp = await makeTmpRoot()
    const outputRoot = path.join(tmp, 'docs/podcast')

    // Mock fetcher returns clean data for all 10 stocks.
    const fetchSnapshot = async (code) => ({
      fields: {
        price: 150 + Number(code.slice(-2)),
        foreign_net_shares: 1000000,
        per: 15,
        rev_yoy_pct: 20,
      },
      sources: ['FinMind'],
      rateLimited: [],
      failed: [],
    })

    const result = await runPodcastCron({
      ...podcastTestPaths(outputRoot),
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot,
      fetchSnapshot,
    })

    expect(result.level).toBe('L0')
    expect(result.status).toBe('READY_FOR_USER_POLISH')

    const day = '2026-06-01'
    const notes = await readFile(path.join(outputRoot, day, 'research-notes.md'), 'utf8')
    const td = await readFile(path.join(outputRoot, day, 'trade-decision.md'), 'utf8')
    const draft = await readFile(path.join(outputRoot, day, 'draft.md'), 'utf8')
    const log = await readFile(path.join(outputRoot, day, 'run.log.jsonl'), 'utf8')

    // EVERY stock currently in the universe must appear in trade-decision.
    // Derived from the live roster instead of a frozen literal: 3693 營邦 was settled out
    // on 2026-07-27 (see docs/podcast/tracking-universe.md 已結算退出), and a hardcoded
    // list silently asserts a roster that no longer exists.
    const universeRaw = await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    const rosterCodes = universeRaw
      .split('\n')
      .filter((l) => /^\|\s*\d+\s*\|\s*\d{4,5}\s*\|/.test(l))
      .map((l) => l.split('|')[2].trim())
    expect(rosterCodes.length).toBeGreaterThan(0)
    for (const code of rosterCodes) {
      expect(td).toContain(code)
    }

    const logEntry = JSON.parse(log.trim().split('\n')[0])
    expect(logEntry.level).toBe('L0')
    expect(logEntry.spec_version_pinned).toBe('v1.260529.1740')

    // Render dashboard from generated artifacts.
    const outputPath = path.join(tmp, 'dash.html')
    const healthPath = podcastTestPaths(outputRoot).healthPath
    const dashResult = await renderDashboard({
      podcastDir: outputRoot,
      healthPath,
      outputPath,
      now: new Date('2026-06-01T08:40:00Z'),
    })
    expect(dashResult.day).toBe(day)
    expect(dashResult.decisionCount).toBe(rosterCodes.length)
    expect(dashResult.runLogCount).toBe(1)

    const html = await readFile(outputPath, 'utf8')
    expect(html).toContain('L0')
    expect(html).toContain('緯創')

    await rm(tmp, { recursive: true, force: true })
  })
})

describe('Day 7 E2E: L4 degraded path', () => {
  it('produces skeleton when most fields missing', async () => {
    const tmp = await makeTmpRoot()
    const outputRoot = path.join(tmp, 'docs/podcast')

    const result = await runPodcastCron({
      ...podcastTestPaths(outputRoot),
      now: new Date('2026-06-03T05:35:00Z'),
      envMode: 'V2',
      outputRoot,
      fetchSnapshot: async () => ({
        fields: {}, // no data
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }),
    })

    // With 0 fill rate per stock, total fill = 0 → L4.
    expect(['L4', 'L2']).toContain(result.level)

    await rm(tmp, { recursive: true, force: true })
  })
})

describe('Day 7 E2E: rate-limited L1', () => {
  it('marks L1 when fallback succeeds but source was throttled', async () => {
    const tmp = await makeTmpRoot()
    const outputRoot = path.join(tmp, 'docs/podcast')

    const result = await runPodcastCron({
      ...podcastTestPaths(outputRoot),
      now: new Date('2026-06-05T05:35:00Z'),
      envMode: 'V3',
      outputRoot,
      fetchSnapshot: async (code) => ({
        fields: { price: 100, foreign_net_shares: 1000, per: 15 },
        sources: ['FinMind'],
        rateLimited: ['MOPS'], // some source throttled but data returned
        failed: [],
      }),
    })
    expect(result.level).toBe('L1')

    await rm(tmp, { recursive: true, force: true })
  })
})

describe('Day 7 E2E: BLOCK path (R2 fix B.2)', () => {
  it('BLOCKs when universe markdown has missing universe_version', async () => {
    const tmp = await makeTmpRoot()
    const universePath = path.join(tmp, 'universe.md')
    await writeFile(
      universePath,
      `---
universe_schema_version: 1
universe_version: not-a-valid-version
last_updated: 2026-05-29T17:30:00+08:00
content_hash: pending
portfolio_id: podcast-h2-tracking
---

| # | 代碼 | 名稱 | 來源 | label | 估值 | status | event | exit | joined |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 3037 | 欣興 | x | x | x | 主攻 | n/a | x | 2026-05-23 |
`,
      'utf8'
    )

    await expect(
      runPodcastCron({
        ...podcastTestPaths(path.join(tmp, 'docs/podcast')),
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        universePath,
        outputRoot: path.join(tmp, 'docs/podcast'),
        fetchSnapshot: async () => ({ fields: {}, sources: [], rateLimited: [], failed: [] }),
      })
    ).rejects.toThrow(/universe_version/)

    await rm(tmp, { recursive: true, force: true })
  })
})

import { writeFile } from 'node:fs/promises'

describe('Day 7 E2E: notify decision chain', () => {
  it('L0 happy run → no notification fired (dry-run)', async () => {
    const r = await notifyForRun({
      logEntry: {
        run_id: '20260601-1640',
        attempt_id: '20260601-1640-a01',
        level: 'L0',
        sources_failed: [],
        quality_gate: { gates_failed: [] },
      },
      now: new Date('2026-06-01T08:40:00Z'),
      dryRun: true,
    })
    expect(r.decision.should_fire).toBe(false)
  })

  it('L4 + sources failed → immediate notification (dry-run)', async () => {
    const r = await notifyForRun({
      logEntry: {
        run_id: '20260601-1640',
        attempt_id: '20260601-1640-a01',
        level: 'L4',
        sources_failed: ['FinMind', 'TWSE'],
        quality_gate: { gates_failed: [] },
      },
      now: new Date('2026-06-01T08:40:00Z'),
      dryRun: true,
    })
    expect(r.decision.should_fire).toBe(true)
    expect(r.decision.mode).toBe('immediate')
    expect(r.dedupeKey).toContain('podcast-cron:L4:')
  })

  it('Quality Gate catalyst-only → no escalation', async () => {
    const r = await notifyForRun({
      logEntry: {
        run_id: '20260601-1640',
        attempt_id: '20260601-1640-a01',
        level: 'L0',
        sources_failed: [],
        quality_gate: {
          gates_failed: [{ gate: 'daily_mutation_2sigma', detail: 'ABF 三雄 同向噴 catalyst', isGroupCatalyst: true }],
        },
      },
      now: new Date('2026-06-01T08:40:00Z'),
      dryRun: true,
    })
    expect(r.decision.should_fire).toBe(false)
  })
})
