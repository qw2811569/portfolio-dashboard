// @vitest-environment node
import { expect, it } from 'vitest'
import { witness } from '../fixtures/backfill-marker-scope/witness.mjs'
const good = { holdings: [{ code: '2330', qty: 1, cost: 100, price: 100 }] }
const empty = { holdings: [] }
function unchanged(result, previousStatus = 'success') {
  expect(result.markerUnchanged).toBe(true)
  expect(result.events.filter((event) => event.op === 'marker-write')).toEqual([])
  expect(result.health.status).toBe(previousStatus === 'success' ? 'pass' : 'fail')
  const problems = result.deepScan.problems.filter(
    (p) => p.evidence.checkId === 'cron-marker-snapshot-portfolios'
  )
  expect(problems).toHaveLength(previousStatus === 'success' ? 0 : 1)
  if (previousStatus !== 'success')
    expect(problems[0]).toMatchObject({ severity: 'P1', blocksDeploy: false })
}

it.each([
  [
    'mixed holdings',
    { holdings: { me: good, other: 'corrupt' }, expectFailure: true },
    'partial',
    1,
    1,
  ],
  [
    'mixed transport',
    { holdings: { me: good, other: 'transport' }, expectFailure: true },
    'partial',
    1,
    1,
  ],
  ['mixed write', { writeFailures: ['other'], expectFailure: true }, 'partial', 1, 1],
  [
    'allfailed',
    { holdings: { me: 'corrupt', other: 'corrupt' }, expectFailure: true },
    'failed',
    0,
    2,
  ],
  ['clean historical', {}, 'success', 2, 0],
  ['partial portfolio', { args: ['--portfolio=me'] }, 'success', 1, 0, ['me']],
  ['allskip', { holdings: { me: empty, other: empty } }, 'noop', 0, 0],
  ['already exists', { existing: true }, 'noop', 0, 0],
  ['force', { existing: true, args: ['--force'] }, 'success', 2, 0],
])(
  'backfill real CLI %s never updates daily success/attempt bytes',
  (_name, config, outcome, written, failed, requestedPortfolioIds = null) => {
    const result = witness({ backfill: true, ...config })
    unchanged(result)
    expect(result.body).toMatchObject({
      outcome,
      written,
      failed,
      markerStatus: 'suppressed_scope',
      marker: { attempted: false, succeeded: false, error: null },
      scope: {
        producer: 'backfill',
        mode: 'repair',
        requestedPortfolioIds,
        requestedDates: ['2026-06-15'],
      },
    })
    expect(result.snapshots).toHaveLength(written)
    for (const snapshot of result.snapshots)
      expect(snapshot).toMatchObject({ date: '2026-06-15', totalValue: 100 })
  }
)
it.each([
  [['--dry-run'], 'dry_run', 0, 2],
  [['--no-mark-success'], 'not_requested', 2, 0],
  [['--dry-run', '--no-mark-success'], 'dry_run', 0, 2],
])('backfill control %j reports suppression reason', (args, markerStatus, written, wouldWrite) => {
  const result = witness({ backfill: true, args })
  expect(result.body).toMatchObject({ markerStatus, written, wouldWrite })
  expect(result.events.filter((event) => event.op === 'snapshot-write')).toHaveLength(written)
  unchanged(result)
})
it.each(['success', 'failed'])(
  'backfill retains canonical daily %s health after opposite repair result',
  (previousStatus) => {
    const failed = previousStatus === 'success'
    const result = witness({
      backfill: true,
      previousStatus,
      expectFailure: failed,
      ...(failed ? { holdings: { me: 'corrupt', other: 'corrupt' } } : {}),
    })
    expect(result.body.outcome).toBe(failed ? 'failed' : 'success')
    unchanged(result, previousStatus)
  }
)
it.each([
  ['body subset', { body: { portfolioIds: [' other ', 'other'] } }, ['other']],
  ['query subset', { query: { portfolioIds: 'other,other' } }, ['other']],
  ['explicit all IDs', { body: { portfolioIds: ['me', 'other'] } }, ['me', 'other']],
  ['empty body wins over query', { body: { portfolioIds: [] }, query: { portfolioIds: 'me' } }, []],
  ['empty query', { query: { portfolioIds: '' } }, []],
  ['blank query', { query: { portfolioIds: ' , ' } }, []],
])('API %s is repair scope and never falls back to registry', (_name, request, ids) => {
  const result = witness({ request, registryCorrupt: true, previousStatus: 'failed' })
  unchanged(result, 'failed')
  expect(result.statusCode).toBe(200)
  expect(result.body).toMatchObject({
    outcome: ids.length ? 'success' : 'noop',
    processed: ids.length,
    succeeded: ids.length,
    failed: 0,
    markerStatus: 'suppressed_scope',
    scope: { producer: 'api', mode: 'repair', requestedPortfolioIds: ids },
  })
  expect(result.snapshots.map((s) => s.portfolioId).sort()).toEqual(ids.slice().sort())
  expect(
    result.events.filter(
      (event) => event.op === 'list' && event.prefix === 'portfolios/active.json'
    )
  ).toEqual([])
  unchanged(result, 'failed')
})
it.each([
  ['partial holdings', { holdings: { me: good, other: 'corrupt' } }, 'partial', 1, 1],
  ['partial write', { writeFailures: ['other'] }, 'partial', 1, 1],
  ['allfailed', { holdings: { me: 'corrupt', other: 'corrupt' } }, 'failed', 0, 2],
  ['allskip', { holdings: { me: empty, other: empty } }, 'noop', 0, 0],
])(
  'API repair %s keeps four-state HTTP result without touching daily marker',
  (_name, config, outcome, succeeded, failed) => {
    const result = witness({ request: { body: { portfolioIds: ['me', 'other'] } }, ...config })
    expect(result.statusCode).toBe(failed ? 500 : 200)
    expect(result.body).toMatchObject({
      ok: !failed,
      outcome,
      succeeded,
      failed,
      markerStatus: 'suppressed_scope',
    })
    expect(result.snapshots).toHaveLength(succeeded)
    unchanged(result)
  }
)
it('API repair global price exception preserves healthy daily marker and safe scope receipt', () => {
  const result = witness({ request: { body: { portfolioIds: ['other'] } }, priceFailure: true })
  expect(result.statusCode).toBe(500)
  expect(result.body).toEqual({
    ok: false,
    outcome: 'failed',
    error: 'snapshot portfolios failed',
    code: 'SNAPSHOT_FAILED',
    markerStatus: 'suppressed_scope',
    scope: {
      producer: 'api',
      mode: 'repair',
      requestedPortfolioIds: ['other'],
      requestedDates: ['2026-10-09'],
    },
  })
  unchanged(result)
})
it.each([
  { body: { portfolioIds: null } },
  { body: { portfolioIds: 'me' } },
  { body: { portfolioIds: [42] } },
  { query: { portfolioIds: ['me'] } },
  { query: { portfolioIds: null } },
])('malformed explicit scope %j cannot become a daily attempt', (request) => {
  const result = witness({ request })
  expect(result.statusCode).toBe(400)
  expect(result.body.code).toBe('INVALID_PORTFOLIO_IDS')
  expect(result.events.filter((event) => ['snapshot-write', 'list'].includes(event.op))).toEqual([])
  unchanged(result)
})
it('API daily fail then clean subset preserves failed daily authority', () => {
  const daily = witness({ holdings: { me: good, other: 'corrupt' } })
  expect(daily.body).toMatchObject({ outcome: 'partial', markerStatus: 'written' })
  const repair = witness({
    initialMarker: daily.marker,
    request: { body: { portfolioIds: ['me'] } },
  })
  unchanged(repair, 'failed')
})
it('API daily success then failed subset preserves healthy daily authority', () => {
  const daily = witness()
  expect(daily.body).toMatchObject({ outcome: 'success', markerStatus: 'written' })
  const repair = witness({
    initialMarker: daily.marker,
    request: { query: { portfolioIds: 'other' } },
    holdings: { me: good, other: 'corrupt' },
  })
  unchanged(repair)
})
