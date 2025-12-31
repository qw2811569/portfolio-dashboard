import { describe, it, expect, vi } from 'vitest'
import {
  mergeLatestReportsByFirm,
  dedupeLatestGeminiReports,
  runAnalystReportsPipeline,
} from '../../api/analyst-reports.js'
import { buildTargetPriceSnapshot } from '../../api/_lib/target-price-snapshot.js'
import { findTargetConflicts, createTargetReportStore } from '../../src/lib/targetReportMerge.js'
import { computeTargetConsensus } from '../../src/lib/targetConsensus.js'
const row = (patch = {}) => ({
  code: 'SYNTH',
  firm: 'Firm A',
  target: 120,
  date: '2026-10-09',
  source_url: 'https://example.test/report',
  ...patch,
})
describe('API cross-source observation merge', () => {
  const conflictingSources = () => [
    row({ source: 'rss' }),
    row({ target: 140, source: 'gemini', source_url: 'https://example.test/other' }),
  ]
  it('API merge keeps both automatic values as references without a source-priority winner', () => {
    const store = createTargetReportStore({})
    // No automatic source proves its day, so two automatic days are not one proven same-day pair.
    expect(store.commitBatch(mergeLatestReportsByFirm(conflictingSources()))).toMatchObject({
      status: 'saved',
      committedCount: 2,
      conflicts: [],
    })
    const { reports, targetConflicts } = store.getState().SYNTH
    expect(targetConflicts).toBeUndefined()
    expect(reports.map((r) => r.target).sort()).toEqual([120, 140])
    expect(
      computeTargetConsensus({ code: 'SYNTH', targets: reports, today: '2026-10-11' })
    ).toBeNull()
  })

  it('keeps raw history and both conflicting values; source priority cannot select a winner', () => {
    const input = [
      row({ source: 'rss' }),
      row({ target: 140, source: 'gemini', source_url: 'https://example.test/other' }),
      row({ date: '2026-10-08', target: 110, source: 'cmoney' }),
    ]
    for (const entries of [input, [...input].reverse()]) {
      const merged = mergeLatestReportsByFirm(entries)
      expect(merged).toHaveLength(3)
      expect(merged.map((r) => r.target).sort()).toEqual([110, 120, 140])
      expect(findTargetConflicts(merged, 'SYNTH')).toEqual([])
    }
    expect(dedupeLatestGeminiReports(input)).toHaveLength(3)
  })
  it('only exact observation dedupes; null dates retain separate observations', () => {
    expect(mergeLatestReportsByFirm([row(), row()])).toHaveLength(1)
    expect(mergeLatestReportsByFirm([row({ date: null }), row({ date: null })])).toHaveLength(2)
    expect(
      mergeLatestReportsByFirm([
        row({ date: null, documentHash: 'doc' }),
        row({ date: null, documentHash: 'doc' }),
      ])
    ).toHaveLength(1)
    expect(mergeLatestReportsByFirm([row({ date: null, documentHash: 'doc' })])[0].date).toBeNull()
  })
})

it('same normalized API payload twice is unchanged including undated rows with source; no source is dropped', () => {
  const payload = [
    row({ evidence: 'same' }),
    row({ firm: 'Firm B', date: null, evidence: 'publication unknown' }),
    row({ firm: 'No Source', source_url: null }),
  ]
  const store = createTargetReportStore({})
  const first = mergeLatestReportsByFirm(payload)
  expect(first).toHaveLength(2)
  expect(first[1].date).toBeNull()
  expect(store.commitBatch(first).status).toBe('saved')
  expect(store.commitBatch(mergeLatestReportsByFirm(payload)).status).toBe('unchanged')
  expect(store.getState().SYNTH.reports).toHaveLength(2)
})

const provider = vi.hoisted(() => ({ text: vi.fn() }))
vi.mock('../../api/_lib/ai-provider.js', async () => ({
  ...(await vi.importActual('../../api/_lib/ai-provider.js')),
  ensureAiConfigured: vi.fn(),
  callGeminiGrounded: vi.fn(async () => ({})),
  extractGeminiText: provider.text,
}))
vi.mock('../../api/_lib/cnyes-target-price.js', async () => ({
  ...(await vi.importActual('../../api/_lib/cnyes-target-price.js')),
  fetchCnyesAggregate: vi.fn(async () => ({ aggregate: null })),
}))
it('actual API pipeline IDs share one deterministic normalized hash and replay without growth', async () => {
  vi.stubEnv('USE_GEMINI_GROUNDING', '1')
  provider.text.mockReturnValue(
    JSON.stringify({
      reports: [
        row({ date: '2026-10-08', reportDate: '2026-10-08', evidence: 'stable' }),
        row({ date: '2026-10-10', reportDate: '2026-10-10', evidence: 'stable' }),
        row({ date: '2026-10-08', reportDate: '2026-10-08', evidence: 'stable' }),
        row({ firm: 'Firm B', date: null, evidence: 'unknown date' }),
        row({ firm: 'No source', source_url: null }),
      ],
    })
  )
  try {
    const first = await runAnalystReportsPipeline({ code: 'SYNTH', name: 'Synthetic' })
    const second = await runAnalystReportsPipeline({ code: 'SYNTH', name: 'Synthetic' })
    expect(first.items).toHaveLength(3)
    expect(first.items.map((r) => r.rawReportDate)).toEqual(['2026-10-08', '2026-10-10', undefined])
    expect(first.items.map((r) => r.date)).toEqual([null, null, null])
    expect(second.items.map((r) => r.id)).toEqual(first.items.map((r) => r.id))
    expect(new Set(first.items.map((r) => r.id)).size).toBe(3)
    expect(first.items.every((r) => r.id === r.hash && r.url)).toBe(true)
    const snapshot = buildTargetPriceSnapshot({ stock: { code: 'SYNTH' }, analystPayload: first })
    expect(snapshot.targets.reports.map((r) => [r.rawReportDate, r.date])).toEqual([
      ['2026-10-08', null],
      ['2026-10-10', null],
      [undefined, null],
    ])
    const store = createTargetReportStore({})
    expect(store.commitBatch(first.items).status).toBe('saved')
    expect(store.commitBatch(second.items).status).toBe('unchanged')
    expect(store.getState().SYNTH.reports).toHaveLength(3)
  } finally {
    vi.unstubAllEnvs()
  }
})
