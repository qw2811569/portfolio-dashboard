// @ts-check
import { describe, it, expect } from 'vitest'
import {
  buildPortfolioHeadlineDisplay,
  headlineTargetSession,
} from '../../src/lib/portfolioHeadlineEnvelope.js'
import { createPriceAttempt, reconcilePriceEnvelope } from '../../src/lib/priceEnvelope.js'
import {
  createPortfolioReadingsOwner,
  createPortfolioEventOutcome,
  composePortfolioReadingsTransport,
} from '../../src/hooks/usePortfolioReadingsRuntime.js'
import { officialFixture } from '../fixtures/price-envelope.js'

const holding = (code = '2330', qty = 2, cost = 100) => ({
  code,
  qty,
  cost,
  price: 999,
  value: 9999,
  pnl: 8888,
  pct: 777,
})
export function evidence(prices = { 2330: 110 }, date = '2026-10-07', id = 'q1') {
  const fixture = officialFixture(prices, date)
  const identity = { requestId: id, generation: id }
  const rows = Object.fromEntries(
    Object.entries(prices).map(([code, price]) => [
      code,
      {
        code,
        price,
        asOf: date,
        source: 'shioaji-raw',
        priceKind: 'close',
        evidenceVersion: 'v1',
        evidence: fixture.evidence.rows[code],
      },
    ])
  )
  return reconcilePriceEnvelope(
    null,
    createPriceAttempt({
      ...identity,
      requestedCodes: Object.keys(prices),
      rows,
      settledAt: `${date}T22:00:00+08:00`,
    }),
    identity
  )
}
function setup(rows = [holding()]) {
  const owner = createPortfolioReadingsOwner()
  const token = owner.begin('me', ['holdings'], { foreground: true })
  owner.settle(token, { holdings: createPortfolioEventOutcome('me', 'holdings', rows, 'test') })
  const show = (price = evidence(), options = {}) =>
    buildPortfolioHeadlineDisplay({
      readings: composePortfolioReadingsTransport(owner.getSnapshot(), {
        priceEvidence: price,
        priceRead: options.priceRead,
      }),
      activePortfolioId: 'me',
      targetSession: '2026-10-07',
      ...options,
    })
  return { owner, show }
}
describe('QD synthetic verified evidence only: 2026-10-07(Wed)', () => {
  it('recomputes current qty/cost from retained prices; never reuses stored P&L', () => {
    const { owner, show } = setup()
    const prices = evidence()
    expect(show(prices)).toMatchObject({
      money: 20,
      percent: 10,
      asOf: '2026-10-07',
      freshness: 'fresh',
      holdingsRevision: 0,
      priceVersion: { requestId: 'q1' },
    })
    owner.edit('me', 'holdings', [holding('2330', 3, 120)])
    expect(show(prices)).toMatchObject({
      money: -30,
      percent: expect.closeTo(-8.3333333333333, 10),
      holdingsRevision: 1,
      holdingsVersion: 2,
    })
  })
  it('skips a future partial candidate and values current holdings with the older eligible complete packet', () => {
    const { show } = setup()
    const old = evidence()
    const future = evidence({ 2330: 120 }, '2026-10-08', 'future')
    const record = {
      ...old,
      latestAttempt: {
        ...future.latestAttempt,
        status: 'partial',
        requestedCodes: ['2330', '2317'],
      },
      lastVerifiedCandidate: future.lastComplete,
    }
    expect(show(record)).toMatchObject({
      money: 20,
      asOf: '2026-10-07',
      freshness: 'fresh',
      updateFailure: true,
    })
  })
  it('new code invalidates captured old scope; stored price and value/qty cannot certify it', () => {
    const { owner, show } = setup()
    owner.edit('me', 'holdings', [holding(), holding('2317')])
    expect(show()).toMatchObject({
      money: null,
      percent: null,
      asOf: null,
      state: 'incomplete',
      priceComplete: false,
    })
  })
  it('watchlist partial still covers holdings; late failure keeps LKG but recomputes edited cost', () => {
    const { owner, show } = setup()
    const prices = evidence()
    const partial = {
      ...prices,
      latestAttempt: {
        ...prices.latestAttempt,
        requestedCodes: ['2330', '9999'],
        status: 'partial',
      },
    }
    expect(show(partial)).toMatchObject({ money: 20, updateFailure: true })
    owner.edit('me', 'holdings', [holding('2330', 4, 120)])
    const failed = { ...partial, latestAttempt: { status: 'failed', rows: {}, requestId: 'q2' } }
    expect(show(failed, { priceRead: { status: 'failed', requestId: 'q2' } })).toMatchObject({
      money: -40,
      percent: expect.closeTo(-8.3333333333333, 10),
      asOf: '2026-10-07',
      updateFailure: true,
      priceVersion: { requestId: 'q1' },
    })
    expect(show(failed, { targetSession: '2026-10-08' })).toMatchObject({
      fallback: true,
      asOf: '2026-10-07',
      freshness: 'fallback',
    })
  })
  it('zero-cost mix keeps money positive and matched costed return negative; each coverage independent', () => {
    const { show } = setup([holding('2330', 1, 120), holding('2317', 1, 0)])
    expect(show(evidence({ 2330: 110, 2317: 100 }))).toMatchObject({
      money: 90,
      percent: expect.closeTo(-8.3333333333333, 10),
      moneyCoverage: { complete: true },
      percentCoverage: {
        complete: true,
        excludedCount: 1,
        zeroCostCount: 1,
        missingCostCount: 0,
        hasIncompleteReturnBasis: true,
      },
    })
    const allZero = setup([holding('2330', 2, 0)]).show()
    expect(allZero).toMatchObject({
      money: 220,
      percent: null,
      asOf: '2026-10-07',
      percentCoverage: { reason: 'no-return-basis', excludedCount: 1 },
    })
    expect(setup([holding('2330', 1, null)]).show()).toMatchObject({
      money: null,
      percent: null,
      asOf: null,
      state: 'unavailable',
    })
  })
  it('missing-cost row blocks money but keeps independently covered costed return', () => {
    const { show } = setup([holding(), holding('2317', 1, null)])
    expect(show(evidence({ 2330: 110, 2317: 100 }))).toMatchObject({
      money: null,
      percent: 10,
      asOf: '2026-10-07',
      moneyCoverage: { complete: false },
      percentCoverage: {
        complete: true,
        excludedCount: 1,
        zeroCostCount: 0,
        missingCostCount: 1,
        hasIncompleteReturnBasis: true,
      },
    })
  })
  it('missing proof,異日 and future date cannot borrow a global date', () => {
    const { show } = setup([holding(), holding('2317')])
    const prices = evidence({ 2330: 110, 2317: 100 })
    const bad = structuredClone(prices)
    for (const candidate of [bad.latestAttempt, bad.lastComplete, bad.lastVerifiedCandidate])
      candidate.rows['2317'].evidence.proof.certification.status = 'unverified'
    expect(show(bad)).toMatchObject({ money: null, asOf: null })
    const mixed = {
      ...prices,
      lastComplete: null,
      lastVerifiedCandidate: null,
      latestAttempt: {
        ...prices.latestAttempt,
        rows: {
          ...prices.latestAttempt.rows,
          ...evidence({ 2317: 100 }, '2026-10-06').latestAttempt.rows,
        },
      },
    }
    expect(show(mixed)).toMatchObject({ money: null, asOf: null })
    expect(show(prices, { targetSession: '2026-10-06' })).toMatchObject({ money: null, asOf: null })
  })
  it('read states have no fabricated date; holdings loading takes priority over retained prices', () => {
    const { owner, show } = setup()
    const token = owner.begin('me', ['holdings'], { foreground: true })
    expect(show()).toMatchObject({ state: 'loading', money: null, asOf: null })
    owner.fail(token, 'offline')
    expect(show()).toMatchObject({ state: 'available', money: 20, holdingsFailure: true })
    expect(show(null)).toMatchObject({ state: 'failed', asOf: null })
    expect(setup([]).show()).toMatchObject({ state: 'empty', money: null, asOf: null })
    expect(setup().show(null, { priceRead: { status: 'loading' } })).toMatchObject({
      state: 'loading',
      asOf: null,
    })
  })
  it('overview requires every component complete and same day; zero-cost component retains complete money', () => {
    const { owner, show } = setup()
    owner.edit('b', 'holdings', [holding('2317', 1, 0)])
    const options = { overview: true, portfolioIds: ['me', 'b'] }
    expect(show(evidence({ 2330: 110, 2317: 100 }), options)).toMatchObject({
      money: 120,
      percent: 10,
      asOf: '2026-10-07',
    })
    expect(show(evidence(), options)).toMatchObject({
      money: null,
      percent: null,
      asOf: null,
      state: 'incomplete',
    })
    const different = {
      ...evidence(),
      lastComplete: evidence({ 2317: 100 }, '2026-10-06').lastComplete,
    }
    expect(show(different, options)).toMatchObject({
      money: null,
      percent: null,
      asOf: null,
      state: 'different-dates',
    })
    owner.edit('b', 'holdings', [])
    expect(show(evidence(), options)).toMatchObject({ money: 20, percent: 10, asOf: '2026-10-07' })
    owner.edit('me', 'holdings', [])
    expect(show(evidence(), options)).toMatchObject({
      money: null,
      percent: null,
      asOf: null,
      state: 'empty',
    })
  })
  it('overview percentages are weighted by matched bases and stay independent of missing-cost money', () => {
    const { owner, show } = setup([holding('2330', 1, 100)])
    owner.edit('b', 'holdings', [holding('2317', 1, 50), holding('2454', 1, null)])
    const result = show(evidence({ 2330: 110, 2317: 100, 2454: 300 }), {
      overview: true,
      portfolioIds: ['me', 'b'],
    })
    expect(result).toMatchObject({
      money: null,
      percent: 40,
      asOf: '2026-10-07',
      moneyCoverage: { complete: false },
      percentCoverage: { complete: true, excludedCount: 1 },
    })
  })
  it('zero qty and sold rows do not require prices; nonfinite money cannot hide finite return', () => {
    expect(setup([holding(), holding('sold', 0)]).show()).toMatchObject({ money: 20, percent: 10 })
    const result = setup([holding(), holding('2317', 1e308, 0)]).show(
      evidence({ 2330: 110, 2317: 100 })
    )
    expect(result).toMatchObject({
      money: null,
      percent: 10,
      asOf: '2026-10-07',
      moneyCoverage: { complete: false },
      percentCoverage: { complete: true },
    })
  })
  it('partial unverified fetch is incomplete, not failed, without an applicable complete set', () => {
    const { show } = setup()
    const prices = evidence()
    const row = {
      code: '2330',
      price: 100,
      asOf: '2026-10-07',
      source: 'twse-mis',
      priceKind: 'intraday',
    }
    const partial = {
      ...prices,
      lastComplete: null,
      lastVerifiedCandidate: null,
      latestAttempt: { status: 'partial', rows: { 2330: row }, requestedCodes: ['2330', '9999'] },
    }
    expect(show(partial, { priceRead: { status: 'partial' } })).toMatchObject({
      state: 'incomplete',
      money: null,
      asOf: null,
      updateFailure: true,
    })
  })
  it('normalizes code lookups and rejects unidentified or invalid-quantity holdings without crashing or dropping them', () => {
    expect(() =>
      setup([holding(), holding('2317 ')]).show(evidence({ 2330: 110, 2317: 60 }))
    ).not.toThrow()
    expect(
      setup([holding(), holding('2317 ')]).show(evidence({ 2330: 110, 2317: 60 }))
    ).toMatchObject({ money: -60, priceComplete: true })
    expect(() => setup([holding(), holding('   ')]).show()).not.toThrow()
    expect(setup([holding(), holding('   ')]).show()).toMatchObject({
      state: 'incomplete',
      money: null,
      asOf: null,
    })
    expect(setup([holding(), { qty: 1, cost: 50 }]).show()).toMatchObject({
      money: null,
      asOf: null,
      state: 'incomplete',
    })
    expect(
      setup([holding(), holding('2317', '1000')]).show(evidence({ 2330: 110, 2317: 60 }))
    ).toMatchObject({
      state: 'available',
      money: -39980,
      percent: expect.closeTo((-39980 / 100200) * 100, 10),
      asOf: '2026-10-07',
      priceComplete: true,
    })
    expect(setup([holding('2330', '1000')]).show()).toMatchObject({
      state: 'available',
      money: 10000,
      percent: 10,
      asOf: '2026-10-07',
      priceComplete: true,
    })
    expect(
      setup([holding(), holding('2317', '—')]).show(evidence({ 2330: 110, 2317: 60 }))
    ).toMatchObject({
      money: null,
      asOf: null,
      state: 'unavailable',
      moneyCoverage: { reason: 'invalid-quantity' },
    })
    expect(setup([holding('2330', '—')]).show()).toMatchObject({
      state: 'unavailable',
      money: null,
      asOf: null,
      moneyCoverage: { reason: 'invalid-quantity' },
    })
  })
  it('overview overflow keeps a reason and fallback transports target session and trading-day lag', () => {
    const { owner, show } = setup([holding('2330', 1e306, 0)])
    owner.edit('b', 'holdings', [holding('2317', 1e306, 0)])
    expect(
      show(evidence({ 2330: 110, 2317: 110 }), { overview: true, portfolioIds: ['me', 'b'] })
    ).toMatchObject({
      money: null,
      asOf: null,
      state: 'unavailable',
      moneyCoverage: { complete: false, reason: 'nonfinite' },
    })
    expect(setup().show(evidence({ 2330: 110 }, '2026-10-05'))).toMatchObject({
      targetSession: '2026-10-07',
      fallbackLag: 2,
      fallback: true,
      asOf: '2026-10-05',
    })
  })
  it('nonfinite return distinguishes overflow from a zero return basis', () => {
    expect(setup([holding('2330', 1, 1e-100)]).show(evidence({ 2330: 1e308 }))).toMatchObject({
      money: 1e308,
      percent: null,
      percentCoverage: { reason: 'nonfinite' },
    })
  })
  it('overview preserves component loading and terminal failure, with no total/date', () => {
    const { owner, show } = setup()
    owner.begin('b', ['portfolioNotes'])
    const options = { overview: true, portfolioIds: ['me', 'b'] }
    expect(show(evidence(), options)).toMatchObject({
      state: 'unconfirmed',
      money: null,
      asOf: null,
    })
    const token = owner.begin('b', ['holdings'], { foreground: false })
    expect(show(evidence(), options)).toMatchObject({ state: 'loading', money: null, asOf: null })
    owner.fail(token, 'offline')
    expect(show(evidence(), options)).toMatchObject({ state: 'failed', money: null, asOf: null })
  })
  it('an absent overview registry is unconfirmed, not confirmed-empty', () => {
    expect(
      buildPortfolioHeadlineDisplay({ readings: null, overview: true, targetSession: '2026-10-07' })
    ).toMatchObject({ state: 'unconfirmed', money: null, asOf: null })
  })
  it('cached serverToday cannot make an old complete close fresh on the next session', () => {
    expect(
      headlineTargetSession({ marketDate: '2026-10-08', minutes: 1000 }, '2026-10-07', 815)
    ).toBe('2026-10-08')
  })
  it('a newer server session is conservative when the client clock lags', () => {
    expect(
      headlineTargetSession({ marketDate: '2026-10-07', minutes: 1000 }, '2026-10-08', 815)
    ).toBe('2026-10-08')
  })
  it('canonical trading calendar resolves weekend/holiday and preclose target, not evidence/global date', () => {
    expect(
      headlineTargetSession({ marketDate: '2026-10-07', minutes: 600 }, '2026-10-07', 815)
    ).toBe('2026-10-06')
    expect(headlineTargetSession({ marketDate: '2026-10-10', minutes: 1000 }, null, 815)).toBe(
      '2026-10-08'
    )
  })
  it('a foreground scope transition suppresses old numbers until display id catches up, including terminal failure', () => {
    const { owner, show } = setup()
    const pending = owner.begin('b', ['holdings'], { foreground: true })
    expect(show()).toMatchObject({
      portfolioId: 'b',
      displayPortfolioId: 'me',
      readingsActivePortfolioId: 'b',
      state: 'loading',
      money: null,
      percent: null,
      asOf: null,
      priceComplete: false,
    })
    owner.settle(pending, {
      holdings: createPortfolioEventOutcome('b', 'holdings', [holding('2330', 3, 120)], 'test'),
    })
    expect(show()).toMatchObject({
      portfolioId: 'b',
      displayPortfolioId: 'me',
      readingsActivePortfolioId: 'b',
      state: 'loading',
      money: null,
      percent: null,
      costBasis: null,
      costedPnl: null,
      asOf: null,
      priceComplete: false,
      priceVersion: null,
      priceAsOf: null,
      moneyCoverage: { complete: false, reason: 'scope-transition', excludedCount: 0 },
      percentCoverage: { complete: false, reason: 'scope-transition', excludedCount: 0 },
      fallback: null,
      fallbackLag: null,
      freshness: 'unknown',
    })
    expect(show(evidence(), { activePortfolioId: 'b' })).toMatchObject({
      portfolioId: 'b',
      money: -30,
    })
    const rejected = owner.begin('c', ['holdings'], { foreground: true })
    owner.fail(rejected)
    expect(show()).toMatchObject({ portfolioId: 'c', state: 'failed', money: null, asOf: null })
  })
  it('a current retry outcome supersedes persisted failure while retaining the same LKG valuation', () => {
    const { show } = setup()
    const retained = {
      ...evidence(),
      latestAttempt: { status: 'failed', requestId: 'old-failed', rows: {} },
    }
    expect(show(retained, { priceRead: { status: 'idle' } })).toMatchObject({
      money: 20,
      updateFailure: true,
    })
    expect(show(retained, { priceRead: { status: 'loading', requestId: 'retry' } })).toMatchObject({
      money: 20,
      percent: 10,
      asOf: '2026-10-07',
      state: 'available',
      updateFailure: false,
      priceRead: { status: 'loading', requestId: 'retry' },
      priceVersion: { requestId: 'q1' },
    })
    expect(show(retained, { priceRead: { status: 'success', requestId: 'retry' } })).toMatchObject({
      updateFailure: false,
    })
  })
})
