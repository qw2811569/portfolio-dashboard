// PD-8 UI tests: route payloads PROJECTED from backend #1849 candidate b6bf01a75 (tree 0b70aa29), generated
// offline from a git archive of that commit (source: SSD tmp/pd8/ui-projection-b6bf01a7/projection.json,
// sha256 e0c41b43…; independently regenerated, identical except capture timestamps; see provenance), turned into client state by the REAL client normalizer
// (src/lib/dataAdapters/finmindClient.js, unchanged by this PR). Nothing here invents a maintenance state.
import projection from './backend-b6bf01a7-projection.json'

export { projection }

/** run the real client route-scope fetch against one projected /api/finmind payload */
export async function clientStateFromRoutePayload(payload, { dataset, code, startDate, endDate }) {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => structuredClone(payload),
  })
  try {
    const client = await import('../../../src/lib/dataAdapters/finmindClient.js')
    return await client.fetchFinMindDatasetState(
      dataset,
      code,
      { startDate, endDate },
      { forceFresh: 'unconditional' }
    )
  } finally {
    globalThis.fetch = originalFetch
  }
}

/** a dossier shaped the way usePortfolioDerivedData builds it from one dataset state */
export function dossierFrom({ code, dataset, baseRows, state, mergeFinmindHistory }) {
  return {
    code,
    freshness: { fundamentals: 'stale' },
    finmindDegraded: state?.error?.reason ? { reason: state.error.reason } : null,
    finmind: mergeFinmindHistory(
      { [dataset]: baseRows },
      { [dataset]: state?.data || [] },
      { [dataset]: state },
      code
    ),
  }
}
