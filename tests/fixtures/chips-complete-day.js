// Synthetic, independently specified DC fixture. Never used by production.
export const FIXTURE_CLOCK = 'jcv-runtime-utc-v1:11111111-1111-1111-1111-111111111111'
export const FIXTURE_STAMP = '2026-01-01T00:00:00.000Z'
export const fixtureCompletion = () => ({
  clockAuthority: FIXTURE_CLOCK,
  builtCompletedAt: FIXTURE_STAMP,
})
export function fixtureSource(value, metric, code) {
  return {
    ...value,
    coreObservations: value.data.map((raw) => ({
      schemaVersion: 1,
      provider: value.provenance.source,
      usedDate: raw.date,
      component: `${value.provenance.source}:${metric}`,
      stockCode: code,
      observedAt: FIXTURE_STAMP,
      clockAuthority: FIXTURE_CLOCK,
      value: JSON.stringify(raw),
    })),
  }
}
export function completeFixture(row, day) {
  const before = (count) => {
    const d = new Date(`${day}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() - count)
    return d.toISOString().slice(0, 10)
  }
  const code = row.code
  const windows = { inst: [day], margin: [day, before(1)] }
  const source = { status: 'ok', source: 'twse', isPartial: false, errors: [], freshness: 'live' }
  return {
    ...row,
    status: Number.isFinite(row.big) ? row.status : 'partial',
    asOf: { ...row.asOf, inst: day, margin: day, big: row.asOf?.big ?? null },
    asOfWindow: windows,
    sources: { ...row.sources, institutional: { ...source }, margin: { ...source } },
    coreBuild: {
      domain: {
        schemaVersion: 1,
        snapshotDay: day,
        code,
        requestedStartDate: before(9),
        requestedEndDate: day,
        aggregationVersion: 'chips-core-v2',
        includePriceSanity: true,
        priceStartDate: before(14),
        priceEndDate: day,
        priceAggregationVersion: 'chips-price-sanity-v1',
      },
      market: 'listed',
      ...fixtureCompletion(),
      observations: Object.fromEntries(
        [
          ['institutional', windows.inst],
          ['margin', windows.margin],
        ].map(([metric, days]) => [
          metric,
          days.map((usedDate) => ({
            usedDate,
            evidence: [
              {
                schemaVersion: 1,
                provider: 'twse',
                usedDate,
                component: `twse:${metric}`,
                stockCode: code,
                value: 'synthetic raw fixture',
                observedAt: FIXTURE_STAMP,
                clockAuthority: FIXTURE_CLOCK,
              },
            ],
          })),
        ])
      ),
    },
  }
}
export function completeSnapshot(payload) {
  if (!payload?.holdings) return payload
  return {
    ...payload,
    holdings: Object.fromEntries(
      Object.entries(payload.holdings).map(([code, row]) => [
        code,
        row && !row.coreBuild && Number.isFinite(row.inst) && Number.isFinite(row.margin)
          ? completeFixture(row, payload.date)
          : row,
      ])
    ),
  }
}

// Upgrade only old positive UI fixtures with an explicitly declared owning day.
// Deliberate coreBuild/partial/source-error counterexamples are left untouched.
export function completeResponse(payload) {
  if (!Array.isArray(payload?.holdings)) return payload
  const day = payload.provenance?.resolvedTradingDay ?? payload.meta?.snapshotDate
  if (
    typeof day !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    !Number.isFinite(Date.parse(`${day}T00:00:00Z`))
  )
    return payload
  return {
    ...payload,
    holdings: payload.holdings.map((row) => {
      const sources = [row?.sources?.institutional, row?.sources?.margin]
      const explicitGap = sources.some(
        (source) =>
          source &&
          typeof source === 'object' &&
          (['partial', 'empty', 'failed', 'fallback'].includes(source.status) ||
            source.isPartial === true ||
            source.errors?.length > 0 ||
            (source.source && source.source !== 'twse'))
      )
      return row &&
        !row.coreBuild &&
        Number.isFinite(row.inst) &&
        Number.isFinite(row.margin) &&
        !explicitGap
        ? completeFixture(row, day)
        : row
    }),
  }
}
