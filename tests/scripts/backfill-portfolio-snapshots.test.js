import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { calculateMDD, writePortfolioSnapshot } from '../../api/_lib/portfolio-snapshots.js'
import {
  backfillPortfolioSnapshots,
  parseArgs,
} from '../../scripts/backfill-portfolio-snapshots.mjs'

function createPortfolioStateListImpl(keys = []) {
  return vi.fn(async ({ prefix }) => {
    const normalizedPrefix = String(prefix || '').startsWith('snapshot/portfolio-state/')
      ? String(prefix)
      : `snapshot/portfolio-state/${String(prefix || '').replace(/^\/+/, '')}`
    return {
      items: keys
        .filter((key) => key.startsWith(normalizedPrefix))
        .map((key) => ({ key, pathname: key })),
      hasMore: false,
      nextCursor: null,
    }
  })
}

function createCanonicalReadImpl(existingKeys = []) {
  const existing = new Set(existingKeys)
  return vi.fn(async (key) => (existing.has(key) ? { date: '2026-06-15' } : null))
}

function createReadPortfolioStateObjectImpl(payloads = {}) {
  return vi.fn(async (key) => {
    const payload = payloads[key]
    if (payload instanceof Error) throw payload
    return payload ?? null
  })
}

const originalEnv = { ...process.env }
let tmpDir = ''

describe('scripts/backfill-portfolio-snapshots.mjs', () => {
  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'backfill-portfolio-snapshots-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
  })

  afterEach(async () => {
    process.env = { ...originalEnv }
    await rm(tmpDir, { recursive: true, force: true })
    tmpDir = ''
  })

  it('parses bounded CLI flags', () => {
    expect(
      parseArgs(['--days', '7', '--portfolio=me', '--dry-run', '--force', '--json'])
    ).toMatchObject({
      days: 7,
      portfolioId: 'me',
      dryRun: true,
      force: true,
      json: true,
    })
    expect(() => parseArgs(['--days', '61'])).toThrow('--days must be <= 60')
  })

  it('writes canonical snapshots for the recent N portfolio-state dates using stored holdings prices', async () => {
    const keys = [
      'snapshot/portfolio-state/2026-06-13/me/holdings.json',
      'snapshot/portfolio-state/2026-06-14/me/holdings.json',
      'snapshot/portfolio-state/2026-06-15/me/holdings.json',
      'snapshot/portfolio-state/2026-06-15/me/tradeLog.json',
    ]
    const holdingsByKey = {
      'snapshot/portfolio-state/2026-06-15/me/holdings.json': [
        { code: '2330', name: 'TSMC', qty: 2, cost: 500, price: 600 },
        { code: '2317', name: 'Hon Hai', qty: 3, cost: 100, value: 900 },
      ],
      'snapshot/portfolio-state/2026-06-14/me/holdings.json': [
        { code: '2330', qty: 1, cost: 500, price: 550 },
      ],
      'snapshot/portfolio-state/2026-06-13/me/holdings.json': [
        { code: '2330', qty: 1, cost: 500, price: 500 },
      ],
    }
    const writePortfolioSnapshotImpl = vi.fn(async () => {})
    const markCronSuccessImpl = vi.fn(async () => {})

    const summary = await backfillPortfolioSnapshots(
      { days: 2 },
      {
        token: 'blob-token',
        listPortfolioStateObjectsImpl: createPortfolioStateListImpl(keys),
        readCanonicalSnapshotImpl: createCanonicalReadImpl(),
        readPortfolioStateObjectImpl: createReadPortfolioStateObjectImpl(holdingsByKey),
        writePortfolioSnapshotImpl,
        markCronSuccessImpl,
      }
    )

    expect(summary.dates).toEqual(['2026-06-15', '2026-06-14'])
    expect(summary.written).toBe(2)
    expect(writePortfolioSnapshotImpl).toHaveBeenCalledTimes(2)
    expect(writePortfolioSnapshotImpl.mock.calls[0][0]).toBe('me')
    expect(writePortfolioSnapshotImpl.mock.calls[0][1]).toMatchObject({
      portfolioId: 'me',
      date: '2026-06-15',
      totalValue: 2100,
      totalCost: 1300,
      holdingsCount: 2,
      pricedCount: 2,
      missingPriceCount: 0,
    })
    expect(writePortfolioSnapshotImpl.mock.calls[0][2]).toEqual({})
    expect(markCronSuccessImpl).not.toHaveBeenCalled()
    expect(summary).toMatchObject({ outcome: 'success', markerStatus: 'suppressed_scope' })
  })

  it('skips existing canonical snapshots unless force is enabled', async () => {
    const keys = ['snapshot/portfolio-state/2026-06-15/me/holdings.json']
    const holdingsByKey = {
      'snapshot/portfolio-state/2026-06-15/me/holdings.json': [
        { code: '2330', qty: 1, cost: 500, price: 600 },
      ],
    }
    const existing = ['portfolios/me/snapshots/2026-06-15.json']
    const deps = {
      token: 'blob-token',
      listPortfolioStateObjectsImpl: createPortfolioStateListImpl(keys),
      readCanonicalSnapshotImpl: createCanonicalReadImpl(existing),
      readPortfolioStateObjectImpl: createReadPortfolioStateObjectImpl(holdingsByKey),
      writePortfolioSnapshotImpl: vi.fn(async () => {}),
      markCronSuccessImpl: vi.fn(async () => {}),
    }

    const skipped = await backfillPortfolioSnapshots({ days: 1 }, deps)
    expect(skipped.written).toBe(0)
    expect(skipped.skippedSnapshots).toEqual([
      expect.objectContaining({
        date: '2026-06-15',
        portfolioId: 'me',
        reason: 'canonical_exists',
      }),
    ])
    expect(deps.writePortfolioSnapshotImpl).not.toHaveBeenCalled()

    const forced = await backfillPortfolioSnapshots({ days: 1, force: true }, deps)
    expect(forced.written).toBe(1)
    expect(deps.writePortfolioSnapshotImpl).toHaveBeenCalledTimes(1)
  })

  it('does not call the writer during dry-run', async () => {
    const keys = ['snapshot/portfolio-state/2026-06-15/me/holdings.json']
    const writePortfolioSnapshotImpl = vi.fn(async () => {})
    const markCronSuccessImpl = vi.fn(async () => {})

    const summary = await backfillPortfolioSnapshots(
      { days: 1, dryRun: true },
      {
        token: 'blob-token',
        listPortfolioStateObjectsImpl: createPortfolioStateListImpl(keys),
        readCanonicalSnapshotImpl: createCanonicalReadImpl(),
        readPortfolioStateObjectImpl: createReadPortfolioStateObjectImpl({
          'snapshot/portfolio-state/2026-06-15/me/holdings.json': [
            { code: '2330', qty: 1, cost: 500, price: 600 },
          ],
        }),
        writePortfolioSnapshotImpl,
        markCronSuccessImpl,
      }
    )

    expect(summary.wouldWrite).toBe(1)
    expect(summary.written).toBe(0)
    expect(writePortfolioSnapshotImpl).not.toHaveBeenCalled()
    expect(markCronSuccessImpl).not.toHaveBeenCalled()
  })

  it('gracefully skips missing or bad holdings without crashing the batch', async () => {
    const readPortfolioStateObjectImpl = createReadPortfolioStateObjectImpl({
      'snapshot/portfolio-state/2026-06-15/me/holdings.json': null,
      'snapshot/portfolio-state/2026-06-14/me/holdings.json': { not: 'an array' },
      'snapshot/portfolio-state/2026-06-13/me/holdings.json': new Error('corrupt holdings json'),
    })
    const writePortfolioSnapshotImpl = vi.fn(async () => {})

    const summary = await backfillPortfolioSnapshots(
      {
        dates: ['2026-06-15', '2026-06-14', '2026-06-13'],
        portfolioId: 'me',
        markSuccess: false,
      },
      {
        token: 'blob-token',
        readCanonicalSnapshotImpl: createCanonicalReadImpl(),
        readPortfolioStateObjectImpl,
        writePortfolioSnapshotImpl,
      }
    )

    expect(summary.written).toBe(0)
    expect(summary.skipped).toBe(2)
    expect(summary.failed).toBe(1)
    expect(summary.skippedSnapshots).toEqual([
      expect.objectContaining({ date: '2026-06-15', reason: 'missing_or_empty_holdings' }),
      expect.objectContaining({ date: '2026-06-14', reason: 'missing_or_empty_holdings' }),
    ])
    expect(summary.errors).toEqual([
      expect.objectContaining({
        date: '2026-06-13',
        portfolioId: 'me',
        stage: 'backfill_snapshot',
        error: 'corrupt holdings json',
      }),
    ])
    expect(writePortfolioSnapshotImpl).not.toHaveBeenCalled()
  })

  it('emits readable positive snapshots that MDD rejects for lacking a cash-flow-adjusted basis', async () => {
    const values = [100, 120, 90, 95, 130, 125, 140]
    const dates = values.map((_, index) => `2026-06-${String(index + 1).padStart(2, '0')}`)
    const keys = dates.map((date) => `snapshot/portfolio-state/${date}/me/holdings.json`)
    const holdingsByKey = Object.fromEntries(
      values.map((value, index) => [
        keys[index],
        [{ code: '2330', qty: 1, cost: 80, price: value }],
      ])
    )
    const writePortfolioSnapshotImpl = vi.fn((portfolioId, snapshot) =>
      writePortfolioSnapshot(portfolioId, snapshot)
    )

    const summary = await backfillPortfolioSnapshots(
      { days: 7, markSuccess: false },
      {
        token: 'blob-token',
        listPortfolioStateObjectsImpl: createPortfolioStateListImpl(keys),
        readCanonicalSnapshotImpl: createCanonicalReadImpl(),
        readPortfolioStateObjectImpl: createReadPortfolioStateObjectImpl(holdingsByKey),
        writePortfolioSnapshotImpl,
      }
    )

    expect(summary.written).toBe(7)
    const result = await calculateMDD('me', {
      fromDate: '2026-06-01',
      toDate: '2026-06-07',
    })

    // This manual backfill (not an active pipeline) rebuilds positive holdings
    // snapshots without cash, external-flow timing, or a producer-owned TWR wealth
    // index. Missing close-price provenance is an additional defect, but it cannot
    // hide the more fundamental performance-basis gap. The rows remain readable;
    // they are not eligible for numeric MDD.
    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 0,
    })
  })
})

describe('backfill-portfolio-state-corrupt', () => {
  it.each(['{bad', 'null'])(
    'native parser %s produces failed/code/causeCode, write0 and all-bad marker0',
    async (raw) => {
      const saved = { ...process.env }
      process.env.STORAGE_PRIMARY_SNAPSHOT_PORTFOLIO_STATE = 'vercel'
      process.env.STORAGE_SHADOW_READ_SNAPSHOT_PORTFOLIO_STATE = 'false'
      const build = vi.fn()
      const write = vi.fn()
      const mark = vi.fn()
      try {
        const summary = await backfillPortfolioSnapshots(
          { dates: ['2026-06-15'], portfolioId: 'me' },
          {
            token: 'fixture',
            readCanonicalSnapshotImpl: async () => null,
            getPortfolioStateObjectImpl: async () => ({ stream: new Response(raw).body }),
            buildPortfolioSnapshotImpl: build,
            writePortfolioSnapshotImpl: write,
            markCronSuccessImpl: mark,
          }
        )
        expect(summary).toMatchObject({
          processed: 1,
          failed: 1,
          skipped: 0,
          written: 0,
          wouldWrite: 0,
          marker: { attempted: false },
        })
        expect(summary.errors).toEqual([
          expect.objectContaining({
            code: 'REMOTE_CORRUPT',
            causeCode: raw === 'null' ? 'STORED_NULL_PAYLOAD' : null,
          }),
        ])
        expect(summary.skippedSnapshots).toEqual([])
        expect(build).not.toHaveBeenCalled()
        expect(write).not.toHaveBeenCalled()
        expect(mark).not.toHaveBeenCalled()
      } finally {
        process.env = saved
      }
    }
  )

  it('backfill-control: genuine miss and [] still skip; valid native bytes write without marking', async () => {
    const saved = { ...process.env }
    process.env.STORAGE_PRIMARY_SNAPSHOT_PORTFOLIO_STATE = 'vercel'
    process.env.STORAGE_SHADOW_READ_SNAPSHOT_PORTFOLIO_STATE = 'false'
    try {
      for (const raw of [undefined, '[]', '[{"code":"2330","qty":1,"price":600}]']) {
        const write = vi.fn()
        const mark = vi.fn()
        const summary = await backfillPortfolioSnapshots(
          { dates: ['2026-06-15'], portfolioId: 'me' },
          {
            token: 'fixture',
            readCanonicalSnapshotImpl: async () => null,
            getPortfolioStateObjectImpl: async () =>
              raw === undefined ? null : { stream: new Response(raw).body },
            buildPortfolioSnapshotImpl: () => ({ totalValue: 600 }),
            writePortfolioSnapshotImpl: write,
            markCronSuccessImpl: mark,
          }
        )
        const valid = raw?.startsWith('[{') ?? false
        expect(summary.failed).toBe(0)
        expect(summary.skipped).toBe(valid ? 0 : 1)
        expect(write).toHaveBeenCalledTimes(valid ? 1 : 0)
        expect(mark).not.toHaveBeenCalled()
      }
    } finally {
      process.env = saved
    }
  })

  it('backfill-safe-codes: scalar bounded machine codes retained, diagnostics dropped and message redaction preserved', async () => {
    for (const code of [
      'REMOTE_CORRUPT',
      'ECONNRESET',
      {},
      'https://secret.example/token',
      'A'.repeat(65),
    ]) {
      const error = Object.assign(new Error('authorization: Bearer private-token'), {
        code,
        cause: { code },
      })
      const summary = await backfillPortfolioSnapshots(
        { dates: ['2026-06-15'], portfolioId: 'me' },
        {
          token: 'fixture',
          readCanonicalSnapshotImpl: async () => null,
          readPortfolioStateObjectImpl: async () => {
            throw error
          },
        }
      )
      const safe = typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : null
      expect(summary.errors[0]).toMatchObject({ code: safe, causeCode: safe })
      expect(summary.errors[0].error).not.toContain('private-token')
    }
  })

  it.each(['{bad', 'null'])(
    'backfill-cli: real main subprocess returns exit1 and JSON typed ledger for %s',
    async (raw) => {
      const { spawnSync } = await import('node:child_process')
      const child = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
      import { main } from './scripts/backfill-portfolio-snapshots.mjs';
      const raw=${JSON.stringify(raw)};
      await main(['--json','--portfolio=me','--days=1'], {
        token:'fixture', listPortfolioStateObjectsImpl:async()=>({items:[{key:'snapshot/portfolio-state/2026-06-15/me/holdings.json'}],hasMore:false}),
        readCanonicalSnapshotImpl:async()=>null,
        getPortfolioStateObjectImpl:async()=>({stream:new Response(raw).body}),
        buildPortfolioSnapshotImpl:()=>{throw new Error('unexpected build')},
        writePortfolioSnapshotImpl:()=>{throw new Error('unexpected write')},
        markCronSuccessImpl:()=>{throw new Error('unexpected marker')},
      });
    `,
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            STORAGE_PRIMARY_SNAPSHOT_PORTFOLIO_STATE: 'vercel',
            STORAGE_SHADOW_READ_SNAPSHOT_PORTFOLIO_STATE: 'false',
          },
        }
      )
      expect(child.status, child.stderr).toBe(1)
      const ledger = JSON.parse(child.stdout)
      expect(ledger).toMatchObject({
        failed: 1,
        skipped: 0,
        written: 0,
        marker: { attempted: false },
      })
      expect(ledger.errors[0]).toMatchObject({
        code: 'REMOTE_CORRUPT',
        causeCode: raw === 'null' ? 'STORED_NULL_PAYLOAD' : null,
      })
    }
  )
})
