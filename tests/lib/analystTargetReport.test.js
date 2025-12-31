import { describe, expect, it } from 'vitest'
import { buildTargetPriceSnapshot } from '../../api/_lib/target-price-snapshot.js'
import { normalizeAnalystTargetItems } from '../../api/_lib/analyst-target-report.js'
import { buildAnalystTargetUpserts } from '../../src/lib/reportRefreshRuntime.js'
import { readTargetEligibility } from '../../src/lib/targetEligibility.js'
import { computeTargetConsensus, resolveOperationalTarget } from '../../src/lib/targetConsensus.js'

const stock = { code: 'SYNTH', name: 'Synthetic', type: '股票' }
const now = new Date('2026-10-12T01:00:00Z')
const item = {
  id: 'feed-observation-1',
  firm: 'Example Research',
  target: 120,
  targetType: 'price-target',
  url: 'https://example.test/observation',
}

function snapshotOf(items) {
  return buildTargetPriceSnapshot({ stock, analystPayload: { items }, now })
}

function portfolioUpserts(items) {
  return buildAnalystTargetUpserts(stock.code, normalizeAnalystTargetItems({ items }).items)
}

describe('analyst target report write boundaries', () => {
  it.each([
    ['missing date', {}, 'analyst-reports', undefined],
    ['news publication only', { publishedAt: '2026-10-11' }, 'analyst-reports', undefined],
    [
      'update date',
      { date: '2026-10-11', updatedAt: '2026-10-11' },
      'analyst-reports',
      '2026-10-11',
    ],
    ['invalid calendar day', { reportDate: '2026-02-30' }, 'analyst-reports', '2026-02-30'],
    [
      'timestamp',
      { reportDate: '2026-10-09T12:00:00Z' },
      'analyst-reports',
      '2026-10-09T12:00:00Z',
    ],
    [
      'legacy CMoney article day',
      { date: '2026-10-11', tags: ['cmoney-merged'] },
      'cmoney',
      '2026-10-11',
    ],
    [
      'legacy Gemini candidate day',
      { date: '2026-10-11', tags: ['gemini-merged'] },
      'gemini',
      '2026-10-11',
    ],
    ['legacy RSS item', { date: '2026-10-11', tags: ['rss-merged'] }, 'rss', '2026-10-11'],
  ])(
    'writes %s consistently in the portfolio and cron paths',
    (_label, fields, ingestionChannel, rawReportDate) => {
      const observation = { ...item, ...fields }
      const snapshot = snapshotOf([observation])
      const reports = snapshot.targets.reports
      expect(reports[0].rawReportDate).toBe(rawReportDate)
      const [nested] = snapshot.analystReports.items
      expect(nested.date).toBeNull()
      expect(nested.rawReportDate).toBe(rawReportDate)
      expect(nested.publishedAt).toBe(observation.publishedAt)
      expect(nested).not.toHaveProperty('reportDate')
      const expected = {
        firm: 'Example Research',
        target: 120,
        date: null,
        sourceUrl: 'https://example.test/observation',
        observationId: 'feed-observation-1',
        provenance: { evidenceKind: 'unknown', ingestionChannel },
      }
      expect(portfolioUpserts([observation])).toMatchObject([expected])
      expect(reports).toMatchObject([expected])
    }
  )

  it.each([null, 'https://%'])('keeps a report without a usable source as undated (%s)', (url) => {
    const observation = { ...item, url, reportDate: '2026-10-09' }
    expect(portfolioUpserts([observation])[0].date).toBeNull()
    expect(snapshotOf([observation]).targets.reports[0].date).toBeNull()
  })

  it('retains a document ID when the known URL aliases cannot be parsed', () => {
    const observation = {
      ...item,
      sourceUrl: 'https://%',
      source_url: 'https://%',
      reportUrl: 'https://%',
      url: 'https://%',
      sourceDocumentId: 'fixture-document-001',
    }
    const targets = portfolioUpserts([observation])
    expect(targets[0]).toMatchObject({
      sourceUrl: null,
      source_url: null,
      reportUrl: null,
      url: null,
    })
    expect(
      readTargetEligibility({ code: stock.code, targets }, { today: '2026-10-12' }).rows[0].source
    ).toBe('fixture-document-001')
  })

  it('retains distinct source observations and treats a replay as one row', () => {
    const other = { ...item, id: 'feed-observation-2', url: 'https://other.test/observation' }
    const { reports } = snapshotOf([item, other, item]).targets
    expect(reports.map((row) => [row.date, row.sourceUrl])).toEqual([
      [null, 'https://example.test/observation'],
      [null, 'https://other.test/observation'],
    ])
  })

  it('provides the number and source to the existing read side without a consensus or distance', () => {
    const targets = snapshotOf([{ ...item, publishedAt: '2026-10-11' }]).targets.reports
    const today = '2026-10-12'
    expect(readTargetEligibility({ code: 'SYNTH', targets }, { today })).toMatchObject({
      targetPresence: 'reference-only',
      rows: [
        {
          value: 120,
          date: null,
          dateStatus: 'unknown',
          source: 'https://example.test/observation',
        },
      ],
      contributions: [],
    })
    expect(computeTargetConsensus({ code: 'SYNTH', targets, currentPrice: 100, today })).toBeNull()
    expect(
      resolveOperationalTarget(
        { code: 'SYNTH', price: 100, asOf: '2026-10-12' },
        { code: 'SYNTH', targets },
        { today }
      )
    ).toBeNull()
  })
})
