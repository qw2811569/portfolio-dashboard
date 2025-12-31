// Local payload fixtures only: real producers -> computeSectorFlow -> snapshot adapter.
// No upstream requests, storage writes, credentials, or evidence of live market data.
import { queryFinMindDataset } from '../../api/_lib/finmind-governor.js'
import { fetchInstitutionalInvestors } from '../../api/_lib/twse-market-data.js'
import {
  computeSectorFlow,
  fetchFinMindListedClosesForDate,
} from '../../api/_lib/chips/sector-flow-builder.js'
import { sectorFlowCandidateFromSnapshot } from '../../api/_lib/chips/sector-flow-resolver.js'
import { disclosurePayload } from './chipsFlowDisclosure.mjs'

export const WINDOW = ['2026-06-04', '2026-06-05', '2026-06-08', '2026-06-09', '2026-06-10']
export async function reasonProductionPayload(reason) {
  const day = WINDOW.at(-1),
    bad = WINDOW[0]
  const catalog = [{ code: '2330', name: 'fixture', industryCode: '24' }]
  if (reason === 'no_joined_rows')
    catalog.push({ code: '2454', name: 'fixture2', industryCode: '24' })
  const closes = () => new Map(catalog.map((row) => [row.code, 100]))
  const t86 = () => catalog.map((row) => ({ code: row.code, totalNet: 2_000_000 }))
  const result = await computeSectorFlow({
    targetDates: WINDOW,
    listedCatalog: catalog,
    now: () => new Date('2026-06-10T10:00:00Z'),
    fetchCloses: async (date) => {
      if (date !== bad) return closes()
      if (reason === 'missing_close') return new Map()
      if (reason === 'no_joined_rows') return new Map([['2330', 100]])
      if (['upstream_payload_malformed', 'upstream_schema_error'].includes(reason)) {
        return fetchFinMindListedClosesForDate(date, {
          listedByCode: new Map(catalog.map((row) => [row.code, row])),
          query: (key, options) =>
            queryFinMindDataset(key, {
              ...options,
              silentDropRecorder: async () => {},
              fetchImpl: async () => ({
                ok: true,
                status: 200,
                json: async () =>
                  reason === 'upstream_payload_malformed'
                    ? { msg: 'fixture rejection' }
                    : { status: 200, msg: 'success', data: { bad: true } },
              }),
            }),
        })
      }
      if (reason === 'future_runtime_code')
        throw Object.assign(new Error('fixture'), { code: reason })
      return closes()
    },
    fetchT86: async (date) => {
      if (date !== bad) return t86()
      if (reason === 'missing_t86') return []
      if (reason === 'no_joined_rows') return [{ code: '2454', totalNet: 1 }]
      if (reason === 'shape_mismatch')
        return fetchInstitutionalInvestors(date, {
          silentDropRecorder: async () => {},
          fetchImpl: async () => ({ ok: true, json: async () => ({ unexpected: true }) }),
        })
      return t86()
    },
  })
  const candidate = sectorFlowCandidateFromSnapshot({ date: day, sectorFlow: result }, day)
  const payload = disclosurePayload({
    tier: 'tier1',
    status: 'partial',
    coverage: result.provenance.coverage,
  })
  // Calendar certification is a separate fixture authority, not supplied by payload shape.
  payload.sectorFlow = {
    ...candidate,
    heldHero: { inflow: 1, total: 1 },
    provenance: {
      ...candidate.provenance,
      tier: 'tier1',
      status: 'live',
      calendarUnknownDates: [],
    },
  }
  payload.meta.sections.sectorFlow = payload.sectorFlow.provenance
  return payload
}
