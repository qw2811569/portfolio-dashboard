// @vitest-environment node
import { expect, it } from 'vitest'
import { witness } from '../fixtures/backfill-marker-scope/witness.mjs'

const NOW = '2026-10-09T04:00:00.000Z'
const PREVIOUS = '2026-10-09T01:00:00.000Z'
const good = { holdings: [{ code: '2330', qty: 1, cost: 100, price: 100 }] }
const empty = { holdings: [] }
const bad = 'corrupt'
// Expected values are fixed here, never derived from the implementation's classifier.

function ledger(result, expected) {
  expect(result.body).toMatchObject({
    ...expected,
    scope: {
      producer: 'api',
      mode: 'daily',
      requestedPortfolioIds: null,
      requestedDates: ['2026-10-09'],
    },
  })
  expect(result.snapshots.map((snapshot) => snapshot.portfolioId).sort()).toEqual(
    result.body.portfolioIds.slice().sort()
  )
  for (const snapshot of result.snapshots) {
    expect(snapshot).toMatchObject({
      date: '2026-10-09',
      totalValue: 120,
      holdingsCount: 1,
      pricedCount: 1,
    })
  }
}

it.each([
  ['holdings', { holdings: { me: good, other: bad } }],
  ['snapshot', { writeFailures: ['other'] }],
])('mixed %s: HTTP failure, good artifact, strict marker and real health read', (stage, config) => {
  const result = witness(config)
  expect(result.statusCode).toBe(500)
  ledger(result, {
    ok: false,
    outcome: 'partial',
    markerStatus: 'written',
    processed: 2,
    succeeded: 1,
    failed: 1,
    skipped: 0,
    portfolioIds: ['me'],
  })
  expect(result.body.errors).toEqual([expect.objectContaining({ portfolioId: 'other', stage })])
  expect(result.marker).toMatchObject({
    lastSuccessAt: PREVIOUS,
    lastAttemptAt: NOW,
    lastAttemptStatus: 'failed',
  })
  expect(result.health).toMatchObject({
    status: 'fail',
    details: { reason: 'last_attempt_failed' },
  })
})
it('allfailed: zero artifacts, failed data and failure marker', () => {
  const result = witness({
    holdings: { me: { degraded: true, holdings: good.holdings }, other: bad },
  })
  expect(result.statusCode).toBe(500)
  ledger(result, {
    ok: false,
    outcome: 'failed',
    markerStatus: 'written',
    succeeded: 0,
    failed: 2,
    skipped: 0,
    portfolioIds: [],
  })
  expect(result.marker.lastSuccessAt).toBe(PREVIOUS)
  expect(result.marker.lastAttemptStatus).toBe('failed')
  expect(result.health.status).toBe('fail')
})
it.each(['success', 'failed'])(
  'allskip preserves previous %s marker bytes and its health',
  (previousStatus) => {
    const result = witness({ previousStatus, holdings: { me: empty, other: empty } })
    expect(result.statusCode).toBe(200)
    ledger(result, {
      ok: true,
      outcome: 'noop',
      markerStatus: 'noop',
      processed: 2,
      succeeded: 0,
      failed: 0,
      skipped: 2,
      portfolioIds: [],
    })
    expect(result.markerUnchanged).toBe(true)
    expect(result.events.filter((event) => event.op === 'marker-write')).toEqual([])
    expect(result.health.status).toBe(previousStatus === 'success' ? 'pass' : 'fail')
  }
)
it('clean plus skip is success; one write advances strict marker', () => {
  const result = witness({ previousStatus: 'failed', holdings: { me: good, other: empty } })
  expect(result.statusCode).toBe(200)
  ledger(result, {
    ok: true,
    outcome: 'success',
    markerStatus: 'written',
    succeeded: 1,
    failed: 0,
    skipped: 1,
    portfolioIds: ['me'],
  })
  expect(result.marker).toMatchObject({ lastSuccessAt: NOW, lastAttemptStatus: 'success' })
  expect(result.health).toMatchObject({ status: 'pass', details: { reason: 'fresh' } })
})
for (const markerFailure of ['read', 'write']) {
  it.each([
    ['success', { me: good, other: good }, 2, 0],
    ['partial', { me: good, other: bad }, 1, 1],
    ['failed', { me: { holdings: [], degraded: true }, other: bad }, 0, 2],
  ])(
    `marker ${markerFailure} failure preserves %s data ledger`,
    (outcome, holdings, succeeded, failed) => {
      const result = witness({ markerFailure, holdings })
      expect(result.statusCode).toBe(500)
      ledger(result, {
        ok: false,
        outcome,
        markerStatus: 'failed',
        markerErrorCode: 'CRON_MARKER_WRITE_FAILED',
        succeeded,
        failed,
        skipped: 0,
      })
      expect(result.markerUnchanged).toBe(true)
      expect(result.health.status).toBe(markerFailure === 'read' ? 'fail' : 'pass')
    }
  )
}
it.each([undefined, 'write'])(
  'global registry failure + marker %s: safe receipt with no invented counts',
  (markerFailure) => {
    const result = witness({ registryCorrupt: true, markerFailure })
    expect(result.statusCode).toBe(500)
    expect(result.body).toEqual({
      ok: false,
      outcome: 'failed',
      scope: {
        producer: 'api',
        mode: 'daily',
        requestedPortfolioIds: null,
        requestedDates: ['2026-10-09'],
      },
      error: 'snapshot portfolios failed',
      code: 'REMOTE_CORRUPT',
      causeCode: 'STORED_NULL_PAYLOAD',
      markerStatus: markerFailure ? 'failed' : 'written',
      ...(markerFailure ? { markerErrorCode: 'CRON_MARKER_WRITE_FAILED' } : {}),
    })
    expect(result.snapshots).toEqual([])
  }
)
it('global price failure keeps a safe generic code and writes failed attempt', () => {
  const result = witness({ priceFailure: true })
  expect(result.statusCode).toBe(500)
  expect(result.body).toEqual({
    ok: false,
    outcome: 'failed',
    scope: {
      producer: 'api',
      mode: 'daily',
      requestedPortfolioIds: null,
      requestedDates: ['2026-10-09'],
    },
    error: 'snapshot portfolios failed',
    code: 'SNAPSHOT_FAILED',
    markerStatus: 'written',
  })
  expect(result.marker.lastAttemptStatus).toBe('failed')
  expect(result.health.status).toBe('fail')
})
it.each([
  ['auth', { noSecret: true }, 401],
  ['wrong auth', { request: { headers: { authorization: 'Bearer wrong' } } }, 401],
  ['method', { request: { method: 'PUT' } }, 405],
  ['options', { request: { method: 'OPTIONS' } }, 200],
  ['lock', { locked: true }, 409],
])('control %s does not perform snapshot or marker writes', (_name, config, status) => {
  const result = witness(config)
  expect(result.statusCode).toBe(status)
  expect(result.markerUnchanged).toBe(true)
  expect(result.snapshots).toEqual([])
  expect(
    result.events.filter((event) => ['list', 'snapshot-write', 'marker-write'].includes(event.op))
  ).toEqual([])
})
