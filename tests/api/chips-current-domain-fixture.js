// #1109 FIX1: the chips reader no longer certifies domain-less (pre-v2 aggregation)
// rows, so a cache-hit fixture must carry the exact current domain the endpoint
// requests for that snapshot date. Rows that already carry coreBuild are left as written.
import {
  buildHoldingChipDomain,
  computeStartDateForTrailingWindow,
} from '../../api/_lib/chips/build-record.js'

export function withCurrentDomain(payload) {
  if (!payload?.holdings || typeof payload.date !== 'string') return payload
  const holdings = {}
  for (const [code, rec] of Object.entries(payload.holdings)) {
    holdings[code] =
      rec && typeof rec === 'object' && !rec.coreBuild
        ? {
            ...rec,
            coreBuild: {
              domain: buildHoldingChipDomain(code, {
                date: payload.date,
                startDate: computeStartDateForTrailingWindow(payload.date, 9),
                endDate: payload.date,
                includePriceSanity: true,
              }),
            },
          }
        : rec
  }
  return { ...payload, holdings }
}
