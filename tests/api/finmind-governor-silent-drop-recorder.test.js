// @ts-check
// #1118 F1: queryFinMindDataset takes an injectable silent-drop recorder so the read-only history export can
// keep a failed query out of the log store. Every existing caller passes none, so the HPI runner's failures
// must still reach recordSilentDrop (the log store), unchanged.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  recordSilentDrop: vi.fn(async () => undefined),
}))
vi.mock('../../api/_lib/silentDropLog.js', async (importOriginal) => ({
  .../** @type {object} */ (await importOriginal()),
  recordSilentDrop: mocks.recordSilentDrop,
}))
// The runner's two governor wirings, driven straight into the governor: the security master through the
// real loader, the certificate builder through one dataset query.
vi.mock('../../api/_lib/instrument-identity-certificates.js', async () => {
  const { loadSecurityMaster } = await import('../../api/_lib/adapters/security-master.js')
  return { certifyHoldingsIdentities: async ({ deps }) => loadSecurityMaster(deps) }
})
vi.mock('../../api/_lib/quantity-action-certificates.js', () => ({
  buildQuantityActionCertificate: async ({ queryFinMindDatasetImpl }) =>
    queryFinMindDatasetImpl('dividend', {
      code: '5543',
      startDate: '2025-01-01',
      endDate: '2025-06-30',
    }),
}))

import { queryFinMindDataset } from '../../api/_lib/finmind-governor.js'
import { createRealSources, realSources } from '../../api/_lib/hpi-runner/sources.js'

const CATALOG_ROW = {
  公司代號: '1773',
  公司名稱: 'fixture',
  公司簡稱: 'fixture',
  出表日期: '1150101',
  產業別: '01',
  上市日期: '19900101',
}
const unavailable = () => new Response('{"message":"synthetic upstream failure"}', { status: 503 })
const recorded = () =>
  mocks.recordSilentDrop.mock.calls.map(([entry]) => ({
    context: entry.context,
    reason: entry.reason,
    dataset: entry.dataset,
  }))

beforeEach(() => {
  mocks.recordSilentDrop.mockClear()
  // FinMind fails; the TWSE catalog answers so the security master settles without retries
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) =>
      new URL(String(input)).hostname === 'api.finmindtrade.com'
        ? unavailable()
        : Response.json([CATALOG_ROW])
    )
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('HPI runner FinMind failures still reach the silent-drop log store', () => {
  it('certifyIdentities (security master) records each failed FinMind dataset', async () => {
    const loaded = await realSources.certifyIdentities({}, { signal: new AbortController().signal })
    expect(loaded).toMatchObject({ ok: false })
    expect(recorded().sort((a, b) => (a.dataset < b.dataset ? -1 : 1))).toEqual([
      {
        context: 'finmind-governor.queryFinMindDataset',
        reason: 'upstream_error',
        dataset: 'TaiwanStockInfo',
      },
      {
        context: 'finmind-governor.queryFinMindDataset',
        reason: 'upstream_error',
        dataset: 'TaiwanStockInfoWithWarrant',
      },
    ])
  })
  it('certificateFor records a failed FinMind query', async () => {
    await expect(
      createRealSources().certificateFor({}, { signal: new AbortController().signal })
    ).rejects.toThrow(/failed \(503\)/)
    expect(recorded()).toEqual([
      {
        context: 'finmind-governor.queryFinMindDataset',
        reason: 'upstream_error',
        dataset: 'TaiwanStockDividend',
      },
    ])
  })
})

describe('queryFinMindDataset silentDropRecorder option', () => {
  it('an injected recorder gets the same entry and the log store recorder is not called', async () => {
    const recorder = vi.fn(async () => undefined)
    await expect(
      queryFinMindDataset('stockInfo', { silentDropRecorder: recorder })
    ).rejects.toThrow(/failed \(503\)/)
    expect(mocks.recordSilentDrop).not.toHaveBeenCalled()
    expect(recorder).toHaveBeenCalledTimes(1)
    expect(recorder.mock.calls[0][0]).toMatchObject({
      context: 'finmind-governor.queryFinMindDataset',
      reason: 'upstream_error',
      dataset: 'TaiwanStockInfo',
      code: null,
    })
  })
  it('a success records nothing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ status: 200, msg: 'success', data: [] }))
    )
    const recorder = vi.fn(async () => undefined)
    await expect(queryFinMindDataset('stockInfo')).resolves.toEqual([])
    await expect(
      queryFinMindDataset('stockInfo', { silentDropRecorder: recorder })
    ).resolves.toEqual([])
    expect(mocks.recordSilentDrop).not.toHaveBeenCalled()
    expect(recorder).not.toHaveBeenCalled()
  })
  it('a recorder that is not a function is rejected before any request (no silent opt-out)', async () => {
    await expect(
      queryFinMindDataset('stockInfo', { silentDropRecorder: /** @type {any} */ (null) })
    ).rejects.toThrow(TypeError)
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
    expect(mocks.recordSilentDrop).not.toHaveBeenCalled()
  })
})
