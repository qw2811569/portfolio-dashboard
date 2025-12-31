import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  readEvidence: vi.fn(),
  readEvidenceSup: vi.fn(),
  readClose: vi.fn(),
  readCloseSup: vi.fn(),
  certify: vi.fn(),
  certificate: vi.fn(),
  finmind: vi.fn(),
  catalog: vi.fn(),
}))
vi.mock('../../../../api/_lib/holdings-evidence-store.js', () => ({
  readHoldingsEvidence: mocks.readEvidence,
  readHoldingsEvidenceSupersession: mocks.readEvidenceSup,
}))
vi.mock('../../../../api/_lib/close-price-store.js', () => ({
  readClosePricesWithHash: mocks.readClose,
  readClosePriceSupersession: mocks.readCloseSup,
}))
vi.mock('../../../../api/_lib/instrument-identity-certificates.js', () => ({
  certifyHoldingsIdentities: mocks.certify,
}))
vi.mock('../../../../api/_lib/quantity-action-certificates.js', () => ({
  buildQuantityActionCertificate: mocks.certificate,
}))
vi.mock('../../../../api/_lib/finmind-governor.js', () => ({ queryFinMindDataset: mocks.finmind }))
vi.mock('../../../../api/_lib/twse-market-data.js', () => ({
  fetchListedStocksCatalog: mocks.catalog,
}))

import { realSources } from '../../../../api/_lib/hpi-runner/sources.js'

describe('HPI real envelope sources adapter', () => {
  it('passes the caller signal through every evidence, close, identity, and certificate source', async () => {
    const signal = new AbortController().signal
    mocks.readEvidence.mockResolvedValue('evidence')
    mocks.readEvidenceSup.mockResolvedValue('evidence-sup')
    mocks.readClose.mockResolvedValue('close')
    mocks.readCloseSup.mockResolvedValue('close-sup')
    mocks.certify.mockResolvedValue({ status: 'certified' })
    mocks.certificate.mockResolvedValue({ certificate: {}, corporateActions: [] })
    expect(await realSources.readEvidence('me', '2026-09-24', { signal })).toBe('evidence')
    expect(await realSources.readEvidenceSupersession('me', '2026-09-24', { signal })).toBe(
      'evidence-sup'
    )
    expect(await realSources.readClose('2026-09-24', { signal })).toBe('close')
    expect(await realSources.readCloseSupersession('2026-09-24', { signal })).toBe('close-sup')
    expect(mocks.readEvidence).toHaveBeenCalledWith('me', '2026-09-24', { signal })
    expect(mocks.readEvidenceSup).toHaveBeenCalledWith('me', '2026-09-24', { signal })
    expect(mocks.readClose).toHaveBeenCalledWith('2026-09-24', { signal })
    expect(mocks.readCloseSup).toHaveBeenCalledWith('2026-09-24', { signal })

    await realSources.certifyIdentities({ previousRows: [], currentRows: [] }, { signal })
    const identityDeps = mocks.certify.mock.lastCall[0].deps
    await identityDeps.queryFinMindDatasetImpl('TaiwanStockInfo')
    expect(mocks.finmind.mock.lastCall[1].signal).toBe(signal)
    await identityDeps.fetchListedStocksCatalogImpl()
    expect(mocks.catalog.mock.lastCall[0].fetchImpl).toBeTypeOf('function')
    // #15: the catalog gets the caller signal itself (a cancel stops its retries); strict parsing is fixed
    // inside the producer (#1109), so no caller option is passed for it
    expect(mocks.catalog.mock.lastCall[0]).toMatchObject({ signal })
    expect(mocks.catalog.mock.lastCall[0]).not.toHaveProperty('strictShape')
    expect(identityDeps.signal).toBe(signal)

    await realSources.certificateFor(
      {
        code: '2330',
        market: 'twse',
        instrumentType: 'equity',
        periodStart: '2026-09-23',
        periodEnd: '2026-09-24',
      },
      { signal }
    )
    const certInput = mocks.certificate.mock.lastCall[0]
    expect(certInput.storeOptions.signal).toBe(signal)
    await certInput.queryFinMindDatasetImpl('TaiwanStockPrice')
    expect(mocks.finmind.mock.lastCall[1].signal).toBe(signal)
  })

  it('#15: the wrapped fetch keeps the signal the adapter put on the request AND adds the caller signal (identity + certificate)', async () => {
    const seen = []
    vi.stubGlobal('fetch', async (_url, init) => {
      seen.push(init.signal)
      return { ok: true }
    })
    try {
      mocks.certify.mockResolvedValue({ status: 'certified' })
      mocks.certificate.mockResolvedValue({ certificate: {}, corporateActions: [] })
      for (const pick of ['identity', 'certificate']) {
        const caller = new AbortController()
        const adapter = new AbortController()
        let fetchImpl
        if (pick === 'identity') {
          await realSources.certifyIdentities(
            { previousRows: [], currentRows: [] },
            { signal: caller.signal }
          )
          fetchImpl = mocks.certify.mock.lastCall[0].deps.fetchImpl
        } else {
          await realSources.certificateFor(
            {
              code: '2330',
              market: 'twse',
              instrumentType: 'equity',
              periodStart: '2026-09-23',
              periodEnd: '2026-09-24',
            },
            { signal: caller.signal }
          )
          fetchImpl = mocks.certificate.mock.lastCall[0].fetchImpl
        }
        // the adapter's own timeout fires while the caller is still live: the request must see it
        await fetchImpl('https://example.invalid/a', { signal: adapter.signal })
        const first = seen.at(-1)
        expect(first.aborted).toBe(false)
        adapter.abort('adapter timeout')
        expect(first.aborted).toBe(true)
        expect(first.reason).toBe('adapter timeout')
        // and the caller's cancel reaches a request whose adapter signal is still live
        await fetchImpl('https://example.invalid/b', { signal: new AbortController().signal })
        const second = seen.at(-1)
        caller.abort('caller cancel')
        expect(second.aborted).toBe(true)
        expect(second.reason).toBe('caller cancel')
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
