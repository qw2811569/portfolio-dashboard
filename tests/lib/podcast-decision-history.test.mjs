// @ts-check
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  buildDecisionHistorySnapshot,
  computeDecisionStreak,
  readDecisionHistory,
  stableJson,
  writeDecisionHistorySnapshot,
} from '../../scripts/lib/podcast-decision-history.mjs'

const makeRow = (code = '8046', overrides = {}) => ({
  code,
  name: '南電',
  raw_eligibility: {
    base_action_primary: '觀望',
    decision_gate_passed: true,
    chip_accumulation: true,
    eligible_for_momentum_rerating: true,
  },
  chip: { regime: '吸籌', confidence: 'confirmed', rationale: 'test' },
  hard_stop: {
    data_quality_gate: false,
    extreme_cap: false,
    confirmed_distribution: false,
    triggered: false,
  },
  action: { primary: '觀望', secondary: null, rationale: 'test' },
  snapshot_as_of: '2026-06-01',
  snapshot_freshness_status: 'fresh',
  ...overrides,
})

const makeSnapshot = ({
  attemptId,
  level = 'L0',
  asOf,
  snapshotAsOf,
  rows = [makeRow()],
}) => ({
  schema_version: 1,
  podcast_date: asOf.slice(0, 10),
  run_id: attemptId.replace(/-a\d+$/, ''),
  attempt_id: attemptId,
  as_of: asOf,
  level,
  verdict: level === 'L0' || level === 'L1' ? 'ADOPTED' : 'REVISION',
  adopted: level === 'L0' || level === 'L1',
  snapshot_as_of: snapshotAsOf,
  decision_rows: rows,
})

const signedSnapshot = (input) => {
  const body = makeSnapshot(input)
  return {
    ...body,
    content_hash: createHash('sha256').update(stableJson(body)).digest('hex'),
  }
}

const writeSnapshot = async (root, day, snapshot) => {
  const dir = path.join(root, day, 'decision-history')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, `${snapshot.attempt_id}.json`), JSON.stringify(snapshot), 'utf8')
}

describe('podcast decision history', () => {
  it('writer atomically preserves no partial destination when rename fails', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'podcast-history-atomic-'))
    const snapshot = buildDecisionHistorySnapshot({
      podcastDate: '2026-06-01',
      runId: '20260601-1640',
      attemptId: '20260601-1640-a01',
      asOf: '2026-06-01T08:40:00.000Z',
      level: 'L0',
      verdict: 'ADOPTED',
      snapshotAsOf: '2026-06-01',
      tradeDecisions: [],
    })
    const target = path.join(root, '2026-06-01', 'decision-history', '20260601-1640-a01.json')

    try {
      await expect(
        writeDecisionHistorySnapshot({
          outputRoot: root,
          podcastDate: '2026-06-01',
          snapshot,
          fsOps: {
            rename: async () => {
              throw new Error('simulated rename failure')
            },
          },
        })
      ).rejects.toThrow('simulated rename failure')
      expect(existsSync(target)).toBe(false)
      const files = await readdir(path.dirname(target))
      expect(files.some((file) => file.includes('.tmp-'))).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reader takes only the final adopted attempt for a day and requires advancing as-of', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'podcast-history-reader-'))
    try {
      await writeSnapshot(
        root,
        '2026-06-01',
        signedSnapshot({
          attemptId: '20260601-1600-a01',
          asOf: '2026-06-01T08:00:00.000Z',
          snapshotAsOf: '2026-05-30',
        })
      )
      await writeSnapshot(
        root,
        '2026-06-01',
        signedSnapshot({
          attemptId: '20260601-1640-a02',
          level: 'L1',
          asOf: '2026-06-01T08:40:00.000Z',
          snapshotAsOf: '2026-06-01',
        })
      )
      await writeSnapshot(
        root,
        '2026-06-02',
        signedSnapshot({
          attemptId: '20260602-1600-a01',
          asOf: '2026-06-02T08:00:00.000Z',
          snapshotAsOf: '2026-06-02',
        })
      )
      await writeSnapshot(
        root,
        '2026-06-03',
        signedSnapshot({
          attemptId: '20260603-1600-a01',
          asOf: '2026-06-03T08:00:00.000Z',
          snapshotAsOf: '2026-06-02',
        })
      )

      const days = await readDecisionHistory(root)
      expect(days).toHaveLength(3)
      expect(days[0]).toMatchObject({ day: '2026-06-01', attempt_id: '20260601-1640-a02', reason: null })
      expect(days[1]).toMatchObject({ day: '2026-06-02', attempt_id: '20260602-1600-a01', reason: null })
      expect(days[2]).toMatchObject({ day: '2026-06-03', snapshot: null, reason: 'non_increasing_snapshot_as_of' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('streak is interrupted by a missing stock row instead of borrowing older state', () => {
    const days = [
      { day: '2026-06-01', snapshot: signedSnapshot({ attemptId: 'a01', asOf: '2026-06-01T08:00:00Z', snapshotAsOf: '2026-06-01' }) },
      { day: '2026-06-02', snapshot: signedSnapshot({ attemptId: 'a02', asOf: '2026-06-02T08:00:00Z', snapshotAsOf: '2026-06-02', rows: [] }) },
      { day: '2026-06-03', snapshot: signedSnapshot({ attemptId: 'a03', asOf: '2026-06-03T08:00:00Z', snapshotAsOf: '2026-06-03' }) },
    ]

    expect(computeDecisionStreak(days, { code: '8046' })).toMatchObject({
      count: 1,
      interrupted_by: { day: '2026-06-02', reason: 'missing_row' },
    })
  })

  it('streak is interrupted by a stale row even when its raw eligibility remains true', () => {
    const days = [
      { day: '2026-06-01', snapshot: signedSnapshot({ attemptId: 'a01', asOf: '2026-06-01T08:00:00Z', snapshotAsOf: '2026-06-01' }) },
      {
        day: '2026-06-02',
        snapshot: signedSnapshot({
          attemptId: 'a02',
          asOf: '2026-06-02T08:00:00Z',
          snapshotAsOf: '2026-06-02',
          rows: [makeRow('8046', { snapshot_freshness_status: 'stale' })],
        }),
      },
      { day: '2026-06-03', snapshot: signedSnapshot({ attemptId: 'a03', asOf: '2026-06-03T08:00:00Z', snapshotAsOf: '2026-06-03' }) },
    ]

    expect(computeDecisionStreak(days, { code: '8046' })).toMatchObject({
      count: 1,
      interrupted_by: { day: '2026-06-02', reason: 'stale_row' },
    })
  })

  it('REJECTS a tampered content_hash on the read path — immutability has teeth (Qwen F-1)', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'podcast-history-tamper-'))
    try {
      const tampered = {
        ...signedSnapshot({ attemptId: '20260601-1600-a01', asOf: '2026-06-01T08:00:00Z', snapshotAsOf: '2026-06-01' }),
        content_hash: 'deadbeef'.repeat(8),
      }
      await writeSnapshot(root, '2026-06-01', tampered)
      const days = await readDecisionHistory(root)
      expect(days).toHaveLength(1)
      expect(days[0]).toMatchObject({ day: '2026-06-01', snapshot: null, reason: 'no_adopted_l0_l1' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('streak breaks across a WHOLE missing trading day even when the caller omits knownDays (Qwen F-2)', () => {
    // 2026-06-02 (Tue) never ran and has no directory at all — the days array
    // simply lacks it. Counting across that hole would fabricate continuity.
    const days = [
      { day: '2026-06-01', snapshot: signedSnapshot({ attemptId: 'a01', asOf: '2026-06-01T08:00:00Z', snapshotAsOf: '2026-06-01' }) },
      { day: '2026-06-03', snapshot: signedSnapshot({ attemptId: 'a03', asOf: '2026-06-03T08:00:00Z', snapshotAsOf: '2026-06-03' }) },
    ]
    expect(computeDecisionStreak(days, { code: '8046' })).toMatchObject({
      count: 1,
      interrupted_by: { day: '2026-06-01', reason: 'calendar_gap' },
    })
  })

  it('streak survives weekends: Friday and Monday are adjacent trading days', () => {
    const days = [
      { day: '2026-06-05', snapshot: signedSnapshot({ attemptId: 'a05', asOf: '2026-06-05T08:00:00Z', snapshotAsOf: '2026-06-05' }) },
      { day: '2026-06-08', snapshot: signedSnapshot({ attemptId: 'a08', asOf: '2026-06-08T08:00:00Z', snapshotAsOf: '2026-06-08' }) },
    ]
    expect(computeDecisionStreak(days, { code: '8046' })).toMatchObject({ count: 2, interrupted_by: null })
  })

  it('writes a content hash over the immutable snapshot body', async () => {
    const snapshot = buildDecisionHistorySnapshot({
      podcastDate: '2026-06-01',
      runId: '20260601-1640',
      attemptId: '20260601-1640-a01',
      asOf: '2026-06-01T08:40:00.000Z',
      level: 'L0',
      verdict: 'ADOPTED',
      snapshotAsOf: '2026-06-01',
      tradeDecisions: [],
    })
    const { content_hash: contentHash, ...body } = snapshot
    expect(contentHash).toMatch(/^[a-f0-9]{64}$/)
    expect(stableJson(body)).not.toContain('content_hash')
    expect(contentHash).toBe(createHash('sha256').update(stableJson(body)).digest('hex'))
  })
})
