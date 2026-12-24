import { JSDOM } from 'jsdom'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createPortfolioReadingsOwner,
  createPortfolioEventOutcome,
  composePortfolioReadingsTransport,
  projectReadingStatus,
  usePortfolioReadingsRuntime,
  projectPortfolioOverviewSnapshot,
} from '../../src/hooks/usePortfolioReadingsRuntime.js'

const cloud = (owner, pid, field, value, options = {}) => {
  const token = owner.begin(pid, [field], options)
  owner.acceptEvent(token, field, value)
  return token
}
const deferred = () => {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('R2 readings owner', () => {
  let dom
  beforeEach(() => {
    dom = new JSDOM('', { url: 'https://portfolio.test' })
    vi.stubGlobal('localStorage', dom.window.localStorage)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    dom.window.close()
  })
  it('natural typed read separates missing/corrupt/seed from source-confirmed empty', async () => {
    localStorage.setItem('pf-a-holdings-v2', '[]')
    localStorage.setItem('pf-a-log-v2', '{')
    localStorage.setItem('pf-a-analysis-history-v1', '[{"__seedFallback":true}]')
    const owner = createPortfolioReadingsOwner()
    await owner.load('a', { foreground: true })
    const p = owner.getPortfolio('a')
    expect(p.fields.holdings.selected).toMatchObject({
      status: 'confirmed',
      source: 'plaintext',
      value: [],
    })
    for (const field of ['tradeLog', 'analysisHistory', 'newsEvents']) {
      expect(p.fields[field].selected).toBeUndefined()
      expect(p.fields[field].latestAttempt.status).toBe('failed')
    }
    expect(p.effectiveHoldings).toEqual([])
    expect(p.cohort).toBe('unknown')
  })
  it('failed refresh keeps confirmed selected and records its own failure', () => {
    const owner = createPortfolioReadingsOwner()
    cloud(owner, 'a', 'analysisHistory', [{ id: 'local' }])
    const previous = owner.getPortfolio('a').fields.analysisHistory.selected
    const token = owner.begin('a', ['analysisHistory'])
    expect(projectReadingStatus(owner.getPortfolio('a').fields.analysisHistory).status).toBe(
      'loading'
    )
    owner.fail(token, 'http-503')
    expect(owner.getPortfolio('a').fields.analysisHistory.selected).toBe(previous)
    expect(owner.getPortfolio('a').fields.analysisHistory.latestAttempt.errorCode).toBe('http-503')
    expect(owner.canPersist('a', 'analysisHistory')).toBe(true)
    expect(projectReadingStatus(owner.getPortfolio('a').fields.analysisHistory).status).toBe(
      'error'
    )
  })
  it('failed seed carrier cannot replace retained confirmed selection or its legacy projection', () => {
    const owner = createPortfolioReadingsOwner()
    const original = [{ code: 'original', qty: 1 }]
    cloud(owner, 'a', 'holdings', original)
    const selected = owner.getPortfolio('a').fields.holdings.selected
    cloud(owner, 'a', 'holdings', [
      { code: 'seed', qty: 1, __seedFallback: true },
      { code: 'unconfirmed-user', qty: 1 },
    ])
    expect(owner.getPortfolio('a').fields.holdings.selected).toBe(selected)
    expect(owner.getPortfolio('a').legacy.holdings.map((row) => [row.code, row.qty])).toEqual([
      ['original', 1],
    ])
    expect(owner.getPortfolio('a').fields.holdings.latestAttempt.status).toBe('failed')
    expect(owner.getPortfolio('a').fields.holdings.projectionKind).toBe('failed-projection')
    expect(owner.canPersist('a', 'holdings')).toBe(false)
  })

  it.each(['failed-projection', 'external'])(
    'a no-bytes failure cannot restore revoked %s write permission',
    (projectionKind) => {
      const owner = createPortfolioReadingsOwner()
      cloud(owner, 'a', 'holdings', [{ code: 'original', qty: 1 }])
      const selected = owner.getPortfolio('a').fields.holdings.selected
      const token = owner.begin('a', ['holdings'])
      owner.settle(
        token,
        {
          holdings: createPortfolioEventOutcome('a', 'holdings', [
            { code: 'seed', qty: 1, __seedFallback: true },
            { code: 'user', qty: 1 },
          ]),
        },
        { projectionKind }
      )
      expect(owner.canPersist('a', 'holdings')).toBe(false)
      owner.fail(owner.begin('a', ['holdings']), 'http-503')
      expect(owner.getPortfolio('a').fields.holdings.selected).toBe(selected)
      expect(owner.getPortfolio('a').fields.holdings.latestAttempt.errorCode).toBe('http-503')
      expect(owner.canPersist('a', 'holdings')).toBe(false)
    }
  )

  it('a failed cloud carrier cannot inherit an earlier explicit edit permission', () => {
    const owner = createPortfolioReadingsOwner()
    owner.edit('a', 'holdings', [{ code: 'original', qty: 1, __seedFallback: true }])
    expect(owner.canPersist('a', 'holdings')).toBe(true)
    cloud(owner, 'a', 'holdings', [
      { code: 'new-seed', qty: 1, __seedFallback: true },
      { code: 'new-user', qty: 1 },
    ])
    expect(owner.getPortfolio('a').legacy.holdings.map((row) => row.code)).toEqual([
      'new-seed',
      'new-user',
    ])
    expect(owner.getPortfolio('a').fields.holdings.selected).toBeUndefined()
    expect(owner.getPortfolio('a').fields.holdings.projectionKind).toBe('failed-projection')
    expect(owner.canPersist('a', 'holdings')).toBe(false)
  })

  it('a successful wrong-root response cannot become confirmed empty', () => {
    const owner = createPortfolioReadingsOwner()
    cloud(owner, 'a', 'analysisHistory', null)
    expect(owner.getPortfolio('a').fields.analysisHistory.selected).toBeUndefined()
    expect(owner.getPortfolio('a').fields.analysisHistory.latestAttempt.status).toBe('failed')
    cloud(owner, 'a', 'analysisHistory', [])
    expect(owner.getPortfolio('a').fields.analysisHistory.selected.value).toEqual([])
  })
  it('a transport failure preserves the previous corrupt-storage legacy projection', async () => {
    localStorage.setItem('pf-me-holdings-v2', '{}')
    const owner = createPortfolioReadingsOwner()
    await owner.load('me', { foreground: true })
    expect(owner.getPortfolio('me').legacy.holdings).toEqual([])
    owner.fail(owner.begin('me', ['holdings']), 'http-503')
    expect(owner.getPortfolio('me').legacy.holdings).toEqual([])
    expect(owner.getPortfolio('me').fields.holdings.selected).toBeUndefined()
  })
  it('requestId rejects out-of-order responses for the same pid/field', () => {
    const owner = createPortfolioReadingsOwner()
    const old = owner.begin('a', ['holdings'])
    const current = owner.begin('a', ['holdings'])
    expect(owner.acceptEvent(current, 'holdings', [{ code: 'new', qty: 1 }])).toBe(true)
    expect(owner.acceptEvent(old, 'holdings', [{ code: 'old', qty: 1 }])).toBe(false)
    expect(owner.getPortfolio('a').fields.holdings.selected.value[0].code).toBe('new')
  })
  it('baseRevision rejects a cloud reply after live edit, even for a different field', () => {
    const owner = createPortfolioReadingsOwner()
    cloud(owner, 'a', 'holdings', [{ code: '2330', qty: 1 }])
    const old = owner.begin('a', ['analysisHistory'])
    owner.edit('a', 'holdings', [{ code: '2330', qty: 2 }])
    expect(owner.getPortfolio('a').revision).toBe(1)
    expect(owner.acceptEvent(old, 'analysisHistory', [])).toBe(false)
    expect(owner.getPortfolio('a').fields.analysisHistory.latestAttempt.status).toBe('failed')
    expect(owner.getPortfolio('a').effectiveHoldings[0].qty).toBe(2)
  })
  it('pid/epoch reject a→b→a late foreground responses', () => {
    const owner = createPortfolioReadingsOwner()
    const old = owner.begin('a', ['holdings'], { foreground: true })
    cloud(owner, 'b', 'holdings', [], { foreground: true })
    expect(owner.getPortfolio('a').fields.holdings.latestAttempt).toMatchObject({
      status: 'failed',
      errorCode: 'superseded-by-navigation',
    })
    cloud(owner, 'a', 'tradeLog', [], { foreground: true })
    expect(owner.acceptEvent(old, 'holdings', [{ code: 'late', qty: 1 }])).toBe(false)
    expect(owner.getSnapshot().activePortfolioId).toBe('a')
    expect(owner.getPortfolio('b').fields.holdings.selected.value).toEqual([])
  })
  it('cannot settle outcomes bearing another pid or missing identity', () => {
    const owner = createPortfolioReadingsOwner()
    const token = owner.begin('a', ['holdings'])
    expect(
      owner.settle(token, { holdings: createPortfolioEventOutcome('b', 'holdings', [], 'cloud') })
    ).toBe(false)
    expect(owner.getPortfolio('a').dataVersion).toBe(0)
    expect(owner.getPortfolio('a').fields.holdings.selected).toBeUndefined()
  })
  it('same request never invents a trading cohort; complete scope keeps missing-price rows', async () => {
    localStorage.setItem(
      'pf-a-holdings-v2',
      JSON.stringify([
        { code: '2330', qty: 1 },
        { code: 'no-price', qty: 2 },
        { code: 'sold', qty: 0 },
        { code: 'text', qty: '2' },
        { code: 'bad', qty: '—' },
      ])
    )
    localStorage.setItem('pf-a-log-v2', '[]')
    const owner = createPortfolioReadingsOwner()
    await owner.load('a')
    expect(owner.getPortfolio('a').effectiveHoldings.map((h) => h.code)).toEqual([
      '2330',
      'no-price',
      'text',
    ])
    expect(owner.getPortfolio('a').cohort).toBe('unknown')
    expect(owner.getPortfolio('a').fields.holdings.selected.cohort).toBe('unknown')
  })
  it('reject settles loading without converting legacy fallback to confirmation', async () => {
    const owner = createPortfolioReadingsOwner({
      readSnapshot: async () => {
        throw new Error('decrypt-reject')
      },
    })
    await expect(owner.load('me', { foreground: true })).rejects.toThrow('decrypt-reject')
    expect(owner.getPortfolio('me').fields.holdings.selected).toBeUndefined()
    expect(owner.getPortfolio('me').fields.holdings.latestAttempt).toMatchObject({
      status: 'failed',
      errorCode: 'decrypt-reject',
    })
    expect(owner.getPortfolio('me').legacy.holdings.length).toBeGreaterThan(0)
  })
  it('hook publishes loading then completed read, with stable owner functions', async () => {
    localStorage.setItem('pf-a-holdings-v2', '[]')
    const { result } = renderHook(() => usePortfolioReadingsRuntime())
    const first = result.current.owner
    await act(async () => {
      await result.current.owner.load('a', { foreground: true })
    })
    expect(result.current.owner).toBe(first)
    expect(result.current.activePortfolioId).toBe('a')
    expect(result.current.fields.holdings.selected.value).toEqual([])
  })
  it('late read after edit cannot apply fallback over the explicit edit', async () => {
    const pending = deferred()
    const owner = createPortfolioReadingsOwner({ readSnapshot: () => pending.promise })
    const read = owner.load('a', { foreground: true })
    owner.edit('a', 'holdings', [{ code: 'edit', qty: 3 }])
    pending.resolve({
      fields: Object.fromEntries(
        [
          'holdings',
          'tradeLog',
          'analysisHistory',
          'newsEvents',
          'researchHistory',
          'portfolioNotes',
        ].map((field) => [
          field,
          createPortfolioEventOutcome(
            'a',
            field,
            field === 'portfolioNotes' ? {} : [],
            'plaintext'
          ),
        ])
      ),
    })
    expect(await read).toBeNull()
    expect(owner.getPortfolio('a').effectiveHoldings[0].code).toBe('edit')
  })
  it('QP seam transports explicit identities unchanged and never infers legacy success', () => {
    const readings = { activePortfolioId: 'a', dataVersion: 3, fields: {} }
    const stub = {
      priceEvidence: { dataVersion: 7 },
      priceRead: { portfolioId: 'a', requestId: 42, baseRevision: 2, status: 'loading' },
    }
    expect(composePortfolioReadingsTransport(readings, stub)).toMatchObject(stub)
    expect(
      composePortfolioReadingsTransport(readings, {
        refreshing: true,
        marketPriceSync: { status: 'success' },
      })
    ).toMatchObject({ priceEvidence: null, priceRead: null })
  })
  it('a read started between edit reservation and React commit cannot supersede the edit', () => {
    const owner = createPortfolioReadingsOwner()
    const reservation = owner.reserveEdit('a', 'holdings')
    const read = owner.begin('a', ['holdings'])
    expect(read.blockedByEdit).toBe(true)
    expect(owner.acceptEvent(read, 'holdings', [])).toBe(false)
    expect(owner.finishEdit(reservation, [{ code: 'committed', qty: 1 }])).toBe(true)
    expect(owner.getPortfolio('a').effectiveHoldings[0].code).toBe('committed')
    expect(owner.getPortfolio('a').revision).toBe(1)
  })

  it('matching field request still requires the captured base revision', () => {
    const owner = createPortfolioReadingsOwner()
    owner.edit('a', 'holdings', [{ code: 'edited', qty: 2 }])
    const token = owner.begin('a', ['analysisHistory'])
    expect(owner.acceptEvent({ ...token, baseRevision: 0 }, 'analysisHistory', [])).toBe(false)
  })
  it('old request cannot land while its newer replacement is still loading', () => {
    const owner = createPortfolioReadingsOwner()
    const old = owner.begin('a', ['holdings'])
    const latest = owner.begin('a', ['holdings'])
    expect(owner.acceptEvent(old, 'holdings', [])).toBe(false)
    expect(owner.acceptEvent(latest, 'holdings', [])).toBe(true)
  })
  it('overview projection uses typed selection despite stale plaintext and has no price hints', () => {
    localStorage.setItem(
      'pf-b-holdings-v2',
      JSON.stringify([{ code: 'raw-stale', qty: 1, price: 4 }])
    )
    const owner = createPortfolioReadingsOwner()
    cloud(owner, 'b', 'holdings', [{ code: 'typed', qty: 1, price: 7 }])
    const projection = projectPortfolioOverviewSnapshot(owner.getSnapshot().byPortfolio, 'b')
    expect(projection.holdings).toEqual([{ code: 'typed', qty: 1, price: 7 }])
  })
  it('published snapshots keep previous field identities unchanged across attempts', () => {
    const owner = createPortfolioReadingsOwner()
    cloud(owner, 'a', 'holdings', [])
    const previous = owner.getSnapshot()
    owner.begin('a', ['holdings'])
    expect(previous.byPortfolio.a.fields.holdings.latestAttempt.status).toBe('confirmed')
    expect(owner.getSnapshot().byPortfolio.a.fields.holdings.latestAttempt.status).toBe('loading')
  })
})
