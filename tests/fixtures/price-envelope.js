import { buildCloseEvidence } from '../../api/_lib/close-price-evidence.js'

// Synthetic future QS-R approval, passed only to the pure QS fixture builder.
// The shipped QS provider policy remains disabled.
const policy = {
  enabled: true,
  version: 1,
  rules: [{ id: 'synthetic-final', evidenceRef: 'test-only-oracle', accepts: () => true }],
}
export function officialFixture(prices = { 2330: 111 }, date = '2026-10-07') {
  const rows = Object.fromEntries(
    Object.entries(prices).map(([code, close]) => [
      code,
      {
        close,
        ts: `${date}T13:30:00+08:00`,
      },
    ])
  )
  const evidence = {
    schemaVersion: 1,
    rows: Object.fromEntries(
      Object.entries(rows).map(([code, row]) => {
        const proof = buildCloseEvidence(
          code,
          row,
          date,
          {
            rawTimestampIdentity: { kind: 'string', value: `${date} 13:30:00` },
            timestampPrecision: 'second',
            normalizedTimestamp: row.ts,
            requestedFrom: date,
            requestedTo: date,
            requestStartedAt: `${date}T22:00:00+08:00`,
            requestFinishedAt: `${date}T22:00:01+08:00`,
          },
          policy
        )
        return [code, { proof, eligibility: { status: 'verified', reason: 'APPROVED_RULE' } }]
      })
    ),
  }
  return { status: 'resolved', asOf: date, prices: rows, evidence }
}
export const mis = (code = '2330', d = '20261007', extra = {}) => ({
  c: code,
  d,
  t: '13:31:00',
  z: '110',
  y: '100',
  ...extra,
})
export const response = (data, ok = true) => ({
  ok,
  status: ok ? 200 : 503,
  json: async () => data,
})
