import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { buildCnyesAggregateItem } from '../../api/_lib/cnyes-target-price.js'
import { buildTargetPriceSnapshot } from '../../api/_lib/target-price-snapshot.js'
import {
  readTargetPriceSnapshot,
  targetPricesStore,
  writeTargetPriceSnapshot,
} from '../../api/_lib/target-prices-store.js'
import handler from '../../api/target-prices.js'
import { buildOwnerTargetReport } from '../../src/lib/ownerTargetReport.js'
import { qualifyTargetAggregate, readTargetEligibility } from '../../src/lib/targetEligibility.js'
import { resolveOperationalTarget } from '../../src/lib/targetConsensus.js'
import { createTargetReportStore, projectTargetConflicts } from '../../src/lib/targetReportMerge.js'
import { createJsonStream } from './store-test-helpers.js'

async function readPublishedSnapshot(snapshot) {
  const read = vi.spyOn(targetPricesStore, 'read').mockResolvedValue(snapshot)
  const res = {
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  }
  try {
    await handler({ method: 'GET', query: { code: snapshot.code } }, res)
    expect(res.status).toHaveBeenCalledWith(200)
    return res.json.mock.calls[0][0]
  } finally {
    read.mockRestore()
  }
}

describe('api/_lib/target-prices-store.js', () => {
  it('wires target-price snapshots to the generic singleton store', async () => {
    const putImpl = vi.fn().mockResolvedValue({ ok: true })
    const getImpl = vi.fn().mockResolvedValue({
      stream: createJsonStream({ code: '2330', targets: { coverageState: 'firm-reports' } }),
    })

    // guardStale:false = the explicit unconditional write path (blob wiring under test here; the generation
    // guard / CAS is covered in snapshot-generation.test.js). A GUARDED publish requires the GCS primary and
    // fail-closes on the default vercel primary — asserted separately below.
    await writeTargetPriceSnapshot(
      '2330',
      { code: '2330' },
      { token: 'blob-token', putImpl, guardStale: false }
    )
    const payload = await readTargetPriceSnapshot('2330', { token: 'blob-token', getImpl })

    expect(putImpl).toHaveBeenCalledWith(
      'target-prices/2330.json',
      expect.any(String),
      expect.objectContaining({ access: 'private', token: 'blob-token' })
    )
    expect(getImpl).toHaveBeenCalledWith(
      'target-prices/2330.json',
      expect.objectContaining({ access: 'private', token: 'blob-token', useCache: false })
    )
    expect(payload).toMatchObject({ code: '2330', targets: { coverageState: 'firm-reports' } })
  })

  it('A1 fail-closed: a GUARDED publish on the non-GCS (vercel) default primary throws instead of a silent unconditional write', async () => {
    // The default primary is vercel (no native CAS). A guarded production publish must NOT silently downgrade to
    // a last-writer-wins write (two overlapping writers would both "succeed", the older clobbering the newer).
    const putImpl = vi.fn().mockResolvedValue({ ok: true })
    const getImpl = vi.fn().mockResolvedValue(null) // no existing snapshot → guard proceeds to the write attempt

    await expect(
      writeTargetPriceSnapshot(
        '2330',
        { code: '2330', fetchedAt: '2026-04-15T09:00:00Z' }, // valid generation → isolates the A1 fail-closed
        { token: 'blob-token', putImpl, getImpl }
      )
    ).rejects.toThrow(/CAS.*not supported|conditional write/i)
    expect(putImpl).not.toHaveBeenCalled() // fail-closed: never wrote
  })

  it('projects legacy snapshot dates as candidates before a holding display or manual registration', async () => {
    const code = 'SYNTH'
    const today = '2026-10-12'
    const { row } = buildOwnerTargetReport(
      {
        code,
        firm: 'Example Research',
        target: 140,
        date: '2026-10-11',
        sourceUrl: 'https://example.test/report',
      },
      { today }
    )
    const legacyReport = {
      firm: 'Example Research',
      target: 120,
      date: '2026-10-11',
      sourceUrl: 'https://example.test/news',
    }
    const raw = {
      code,
      targets: { source: 'rss', reports: [legacyReport] },
      analystReports: {
        items: [
          {
            target: 120,
            date: '2026-10-11',
            publishedAt: '2026-10-11',
            url: 'https://example.test/news',
          },
          { target: 125, url: 'https://example.test/undated' },
        ],
      },
    }
    const received = await readPublishedSnapshot(raw)
    const observed = projectTargetConflicts({ code, targets: received.targets.reports })
    const dossier = projectTargetConflicts(observed, { reports: [row] })
    expect(
      readTargetEligibility(dossier, { today }).contributions.map(({ value }) => value)
    ).toEqual([140])
    expect(
      resolveOperationalTarget({ code, price: 100, asOf: today }, dossier, { today })
    ).toMatchObject({ source: 'broker', value: 140, consensus: { upside: 40 } })

    const store = createTargetReportStore({})
    expect(
      store.commitBatch([row], { observedDossiersByCode: { [code]: observed } })
    ).toMatchObject({ status: 'saved', committedCount: 1, conflicts: [] })
    expect(store.getState()[code].targetConflicts).toBeUndefined()
    expect(received.targets.reports).toEqual([
      { ...legacyReport, date: null, rawReportDate: '2026-10-11' },
    ])
    expect(received.analystReports.items[0]).toMatchObject({
      date: null,
      rawReportDate: '2026-10-11',
      publishedAt: '2026-10-11',
      url: 'https://example.test/news',
    })
    expect(received.analystReports.items[1]).toEqual({
      target: 125,
      url: 'https://example.test/undated',
      date: null,
    })
    expect(raw.targets.reports[0].date).toBe('2026-10-11')

    const mixed = await readPublishedSnapshot({
      ...raw,
      targets: { ...raw.targets, reports: [legacyReport, row] },
    })
    expect(mixed.targets.reports[1]).toEqual(row)
  })

  it('hydrates cnyes statistic evidence on read from disk without persisting provenance', async () => {
    const code = '9901'
    const today = '2026-12-30'
    const baseAggregate = {
      medianTarget: 130,
      meanTarget: 120,
      min: 100,
      max: 160,
      firmsCount: 6,
      numEst: 6,
      rateDate: '2026-12-25',
    }
    const buildFile = ({
      aggregate = baseAggregate,
      itemAggregate = baseAggregate,
      url = `https://marketinfo.api.cnyes.com/mi/api/v1/financialIndicator/targetPrice/TWS:${code}:STOCK`,
      storedExtras = null,
    } = {}) => {
      const item = buildCnyesAggregateItem({ code, name: '測試股' }, itemAggregate)
      item.url = url
      const snapshot = buildTargetPriceSnapshot({
        stock: { code, name: '測試股', type: '股票' },
        analystPayload: {
          items: [item],
          aggregate,
          targetPriceSource: 'cnyes',
          fetchedAt: '2026-12-30T04:00:00Z',
        },
        now: new Date('2026-12-30T04:00:00Z'),
      })
      if (storedExtras && snapshot.targets?.aggregate) {
        snapshot.targets.aggregate = { ...snapshot.targets.aggregate, ...storedExtras }
      }
      return snapshot
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd73-store-'))
    const filePath = path.join(tmpDir, `${code}.json`)
    try {
      // Test #1: legacy 7-field file on disk has no provenance, becomes qualified on read
      const legacySnapshot = buildFile()
      fs.writeFileSync(filePath, JSON.stringify(legacySnapshot), 'utf8')
      const rawFromDisk = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      expect(rawFromDisk.targets.aggregate.provenance).toBeUndefined()

      const hydrated = await readTargetPriceSnapshot(code, {
        token: 'blob-token',
        getImpl: vi.fn().mockResolvedValue({
          stream: createJsonStream(JSON.parse(fs.readFileSync(filePath, 'utf8'))),
        }),
      })
      expect(qualifyTargetAggregate(hydrated.targets.aggregate, { code, today })).toMatchObject({
        value: 120,
        count: 6,
        date: '2026-12-25',
        evidenceKind: 'verified-statistic',
      })
      // Disk file remains untouched
      expect(
        JSON.parse(fs.readFileSync(filePath, 'utf8')).targets.aggregate.provenance
      ).toBeUndefined()

      // Test #2: mismatch value/date/code or forged stored provenance -> rejected
      const forgedUrl = `https://marketinfo.api.cnyes.com/mi/api/v1/financialIndicator/targetPrice/TWS:${code}:STOCK`
      const mismatchedCases = [
        buildFile({
          itemAggregate: { ...baseAggregate, meanTarget: 999 },
          storedExtras: {
            sourceUrl: forgedUrl,
            provenance: {
              evidenceKind: 'verified-statistic',
              ingestionChannel: 'cnyes',
              sampleScope: 'forged',
              binding: {
                code,
                source: forgedUrl,
                asOf: '2026-12-25',
                value: 120,
                sampleCount: 6,
              },
            },
          },
        }),
        buildFile({ itemAggregate: { ...baseAggregate, rateDate: '2026-12-20' } }),
        buildFile({
          url: 'https://marketinfo.api.cnyes.com/mi/api/v1/financialIndicator/targetPrice/TWS:2330:STOCK',
        }),
        buildFile({
          aggregate: { ...baseAggregate, rateDate: null },
          itemAggregate: { ...baseAggregate, rateDate: null },
        }),
        buildFile({
          aggregate: { ...baseAggregate, firmsCount: 0, numEst: 0 },
          itemAggregate: { ...baseAggregate, firmsCount: 0, numEst: 0 },
        }),
        buildFile({
          aggregate: { ...baseAggregate, meanTarget: null, medianTarget: null },
          itemAggregate: { ...baseAggregate, meanTarget: null, medianTarget: null },
        }),
        buildFile({
          aggregate: { ...baseAggregate, rateDate: '2027-01-01' },
          itemAggregate: { ...baseAggregate, rateDate: '2027-01-01' },
        }),
        (() => {
          const snap = buildFile()
          snap.analystReports.items = []
          return snap
        })(),
        (() => {
          const snap = buildFile({
            storedExtras: {
              sourceUrl: forgedUrl,
              provenance: {
                evidenceKind: 'verified-statistic',
                ingestionChannel: 'cnyes',
                sampleScope: 'forged',
                binding: {
                  code,
                  source: forgedUrl,
                  asOf: '2026-12-25',
                  value: 120,
                  sampleCount: 6,
                },
              },
            },
          })
          // Two identical cnyes_aggregate items -> ambiguous, must not attach provenance
          snap.analystReports.items = [
            snap.analystReports.items[0],
            { ...snap.analystReports.items[0] },
          ]
          return snap
        })(),
        (() => {
          const snap = buildFile()
          // Two conflicting cnyes_aggregate items -> must not pick the first one
          const otherItem = buildCnyesAggregateItem(
            { code, name: '測試股' },
            { ...baseAggregate, meanTarget: 999 }
          )
          snap.analystReports.items = [snap.analystReports.items[0], otherItem]
          return snap
        })(),
      ]
      for (const bad of mismatchedCases) {
        const received = await readPublishedSnapshot(bad)
        expect(qualifyTargetAggregate(received.targets.aggregate, { code, today })).toBeNull()
      }

      // Median-only snapshot qualifies with median value
      const medianOnly = await readPublishedSnapshot(
        buildFile({
          aggregate: { ...baseAggregate, meanTarget: null, medianTarget: 130 },
          itemAggregate: { ...baseAggregate, meanTarget: null, medianTarget: 130 },
        })
      )
      expect(qualifyTargetAggregate(medianOnly.targets.aggregate, { code, today })).toMatchObject({
        value: 130,
        count: 6,
      })
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
