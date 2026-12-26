// @ts-check
/**
 * Production wiring for the quantity-action certificate: realSources.certificateFor → the real
 * builder → the real FinMind governor → a stubbed global fetch. Only the network and the manifest
 * store's GCS calls are faked. The unit tests inject `queryFinMindDatasetImpl`, which is the layer
 * that hid the security master's dataset-name bug (`Unsupported FinMind dataset: TaiwanStockInfo`,
 * first scheduled run 2026-09-30); this path had not run in production yet either.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { realSources } from '../../../../api/_lib/hpi-runner/sources.js'
import {
  __resetCorporateActionManifestsStoreForTest,
  publishManifest,
  putRawObject,
  readManifestHead,
} from '../../../../api/_lib/corporate-action-manifests-store.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const FIX = path.resolve(here, '../../../fixtures/corporate-actions')
const readText = (rel) => readFileSync(path.join(FIX, rel), 'utf8')
const readJson = (rel) => JSON.parse(readText(rel))

function createFakeGcs() {
  const objects = new Map()
  let generation = 1000
  return {
    gcsWriteIfGenerationImpl: vi.fn(async (_bucket, key, body, expected) => {
      const current = objects.get(key)?.generation ?? 0
      if (Number(expected) !== current) {
        const error = new Error(`412 ${key}`)
        // @ts-ignore
        error.code = 412
        throw error
      }
      generation += 1
      objects.set(key, { body: String(body), generation })
      return { generation }
    }),
    gcsReadWithVersionImpl: vi.fn(async (_bucket, key) => {
      const existing = objects.get(key)
      return existing ? { body: Buffer.from(existing.body), generation: existing.generation } : null
    }),
  }
}

/** the builder's store with every call routed to the fake GCS (realSources only passes `{ signal }`) */
function isolatedStore() {
  const gcs = createFakeGcs()
  const options = {
    storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false },
    gcsWriteIfGenerationImpl: gcs.gcsWriteIfGenerationImpl,
    gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
  }
  return {
    putRawObject: (raw, o = {}) => putRawObject(raw, { ...o, ...options }),
    readManifestHead: (key, o = {}) => readManifestHead(key, { ...o, ...options }),
    publishManifest: (manifest, o = {}) => publishManifest(manifest, { ...o, ...options }),
  }
}

const FINMIND_HOST = 'api.finmindtrade.com'
const finmindRows = {
  TaiwanStockDividend: () => readJson('finmind/TaiwanStockDividend-5543.json').data,
  TaiwanStockSplitPrice: () => readJson('finmind/TaiwanStockSplitPrice-0050.json').data,
}

/** one global fetch for FinMind (by `dataset`, honouring start/end on `date`) and the official endpoints */
function stubNetwork({ failFinMind = null } = {}) {
  const finmindDatasets = []
  const revivt = readJson('tpex/revivt-2024.json')
  const pvchg = readJson('tpex/pvchgrslt-2020-2026.json')
  const twtcau = readJson('twse/twtcau-2025-05-06.json')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      const href = String(url)
      if (href.includes(FINMIND_HOST)) {
        const params = new URL(href).searchParams
        const dataset = params.get('dataset')
        finmindDatasets.push(dataset)
        if (dataset === failFinMind) return new Response('upstream down', { status: 500 })
        const start = params.get('start_date')
        const end = params.get('end_date')
        const rows = (finmindRows[dataset]?.() ?? []).filter(
          (row) => (!start || row.date >= start) && (!end || row.date <= end)
        )
        return new Response(JSON.stringify({ status: 200, msg: 'success', data: rows }), {
          status: 200,
        })
      }
      if (href.includes('exDailyQ'))
        return new Response(
          readText('tpex/exdailyq-2024-12-26.json').replace(
            '20241226~20241226',
            '20241225~20241226'
          ),
          { status: 200 }
        )
      if (href.includes('revivt'))
        return new Response(JSON.stringify({ ...revivt, date: '20241225~20241226' }), {
          status: 200,
        })
      if (href.includes('pvChgRslt'))
        return new Response(JSON.stringify({ ...pvchg, date: '20241225~20241226' }), {
          status: 200,
        })
      if (href.includes('TWTCAU'))
        return new Response(
          JSON.stringify({ ...twtcau, startDate: '20250617', endDate: '20250618' }),
          { status: 200 }
        )
      return new Response('not stubbed', { status: 404 })
    })
  )
  return finmindDatasets
}

const signal = () => new AbortController().signal

describe('realSources.certificateFor · production wiring through the real governor', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    process.env.STORAGE_LOCAL_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'hpi-cert-wiring-'))
    __resetCorporateActionManifestsStoreForTest()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.GCS_BUCKET_PRIVATE
    if (process.env.STORAGE_LOCAL_DATA_DIR)
      rmSync(process.env.STORAGE_LOCAL_DATA_DIR, { recursive: true, force: true })
    delete process.env.STORAGE_LOCAL_DATA_DIR
  })

  it('TPEx equity 5543: complete, and the governor requested the three equity datasets by name', async () => {
    const requested = stubNetwork()
    const result = await realSources.certificateFor(
      {
        code: '5543',
        market: 'tpex',
        instrumentType: 'equity',
        periodStart: '2024-12-25',
        periodEnd: '2024-12-26',
        store: isolatedStore(),
      },
      { signal: signal() }
    )
    expect(result.problems).toEqual([])
    expect(result.status).toBe('complete')
    expect([...new Set(requested)].sort()).toEqual([
      'TaiwanStockCapitalReductionReferencePrice',
      'TaiwanStockDividend',
      'TaiwanStockParValueChange',
    ])
  })

  it('ETF 0050: the split dataset reaches FinMind (the certificate is incomplete for its own v20 reason)', async () => {
    const requested = stubNetwork()
    const result = await realSources.certificateFor(
      {
        code: '0050',
        market: 'twse',
        instrumentType: 'etf',
        periodStart: '2025-06-17',
        periodEnd: '2025-06-18',
        store: isolatedStore(),
      },
      { signal: signal() }
    )
    expect([...new Set(requested)]).toEqual(['TaiwanStockSplitPrice'])
    expect(result.status).toBe('incomplete')
    expect(result.problems.join('\n')).not.toMatch(/Unsupported FinMind dataset|fetch failed/u)
    expect(result.problems.join('\n')).toMatch(/no preannouncement archive ratio/u)
  })

  it('a FinMind source failure is unavailable (not sealed) naming the dataset, never a complete certificate', async () => {
    stubNetwork({ failFinMind: 'TaiwanStockDividend' })
    const result = await realSources.certificateFor(
      {
        code: '5543',
        market: 'tpex',
        instrumentType: 'equity',
        periodStart: '2024-12-25',
        periodEnd: '2024-12-26',
        store: isolatedStore(),
      },
      { signal: signal() }
    )
    expect(result.status).toBe('unavailable')
    expect(result.certificate).toBeNull()
    expect(result.problems.join('\n')).toMatch(/stockDividend\/TaiwanStockDividend: fetch failed/u)
    expect(result.problems.join('\n')).not.toMatch(/Unsupported FinMind dataset/u)
  })
})
