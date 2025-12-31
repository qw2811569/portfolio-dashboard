// @ts-check
/**
 * Instrument identity certificates (PR-HPI-2, decision §1 gate 2 / §2.4 v20).
 *
 * The HPI observation asks, for every code in `H_{t−1} ∪ H_t`, whether the security master
 * certifies `{ code, market, instrumentType }`. Any code the master cannot certify — not
 * in a source, a cross-source conflict, a type outside `{equity, etf, warrant, index,
 * bond}` — makes the observation `instrument_identity_uncertified` with the codes listed;
 * the identity gate runs over ALL holdings (warrants included) BEFORE `instrumentScope`
 * removes warrants from the price participation. A source that could not be fetched is
 * `identity_source_unavailable` for the whole run.
 *
 * Pure over already-loaded sources: `loadSecurityMaster` (adapters/security-master.js) is
 * the only I/O and is injected by the collector / runner.
 */
import {
  IDENTITY_SOURCE_UNAVAILABLE,
  IDENTITY_UNCERTIFIED,
  INSTRUMENT_TYPES,
  MARKETS,
  buildInstrumentIdentities,
  loadSecurityMaster,
  isCanonicalInstrumentCode,
  normalizeInstrumentId,
} from './adapters/security-master.js'
import { hashRecord } from './jcs.js'

export { IDENTITY_SOURCE_UNAVAILABLE, IDENTITY_UNCERTIFIED, INSTRUMENT_TYPES, MARKETS }

const IDENTITY_KEYS = Object.freeze([
  'code',
  'market',
  'instrumentType',
  'sourceKey',
  'sourceRecordHash',
])

/** exact §2.4 row grammar for a certified identity */
export function assertInstrumentIdentity(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row))
    throw invalid('identity must be an object')
  const keys = Object.keys(row).sort()
  const expected = [...IDENTITY_KEYS].sort()
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index]))
    throw invalid(`identity keys must be exactly [${expected.join(', ')}]`)
  if (!INSTRUMENT_TYPES.includes(row.instrumentType))
    throw invalid(`identity instrumentType must be one of ${INSTRUMENT_TYPES.join(' | ')}`)
  if (!isCanonicalInstrumentCode(row.code, row.instrumentType))
    throw invalid(
      `identity code ${JSON.stringify(row.code)} is not a canonical ${row.instrumentType} id`
    )
  if (!MARKETS.includes(row.market))
    throw invalid(`identity market must be one of ${MARKETS.join(' | ')}`)
  if (typeof row.sourceKey !== 'string' || !row.sourceKey.trim())
    throw invalid('identity sourceKey must be a non-empty string')
  if (!/^[0-9a-f]{64}$/u.test(String(row.sourceRecordHash)))
    throw invalid('identity sourceRecordHash must be sha256 hex')
  return row
}

function invalid(detail) {
  const error = new Error(`[instrument-identity] ${detail}`)
  // @ts-ignore
  error.code = 'instrument_identity_invalid'
  return error
}

/**
 * The union of holdings codes the gate must certify (`H_{t−1} ∪ H_t`), canonical and sorted.
 * @param {Array<{ code?: unknown }> | null | undefined} previousRows
 * @param {Array<{ code?: unknown }> | null | undefined} currentRows
 */
export function holdingsCodeUnion(previousRows, currentRows) {
  const codes = new Set()
  for (const rows of [previousRows, currentRows]) {
    for (const row of Array.isArray(rows) ? rows : []) {
      const code = normalizeInstrumentId(row?.code)
      codes.add(code || String(row?.code ?? ''))
    }
  }
  return [...codes].filter(Boolean).sort()
}

/**
 * Certify a set of codes against loaded sources (pure).
 * @param {string[]} codes
 * @param {{ stockInfoRows: any[], warrantRows: any[], twseCatalogRows: any[] }} sources
 * @returns {{ status: 'certified', instrumentIdentities: ReadonlyArray<{ code: string, market: string, instrumentType: string, sourceKey: string, sourceRecordHash: string }>, certificateHash: string } | { status: 'uncertified', reason: string, details: { codes: string[], why: Record<string, string> }, instrumentIdentities: ReadonlyArray<any> }}
 */
export function certifyInstrumentIdentities(codes, sources) {
  const batch = buildInstrumentIdentities(codes, sources)
  for (const row of batch.identities) assertInstrumentIdentity(row)
  if (batch.uncertified.length > 0) {
    return {
      status: 'uncertified',
      reason: IDENTITY_UNCERTIFIED,
      details: {
        codes: batch.uncertified.map((row) => row.code),
        why: Object.fromEntries(batch.uncertified.map((row) => [row.code, row.why])),
      },
      instrumentIdentities: batch.identities,
    }
  }
  return {
    status: 'certified',
    instrumentIdentities: batch.identities,
    certificateHash: hashRecord(batch.identities),
  }
}

/**
 * The runner entry: load the sources, certify the union. A transient load failure is
 * `identity_source_unavailable` (never per-code missing); a permanent one is thrown by the loader as
 * `SecurityMasterContractError` and passes through untouched (#15: the runner's bug, not an outage).
 * @param {{ previousRows?: any[] | null, currentRows?: any[] | null, deps: Parameters<typeof loadSecurityMaster>[0], loadSecurityMasterImpl?: typeof loadSecurityMaster }} input
 */
export async function certifyHoldingsIdentities({
  previousRows,
  currentRows,
  deps,
  loadSecurityMasterImpl = loadSecurityMaster,
}) {
  const codes = holdingsCodeUnion(previousRows, currentRows)
  const loaded = await loadSecurityMasterImpl(deps)
  if (!loaded.ok)
    return {
      status: 'unavailable',
      reason: IDENTITY_SOURCE_UNAVAILABLE,
      details: { why: loaded.why, codes },
    }
  return { ...certifyInstrumentIdentities(codes, loaded.sources), codes }
}
