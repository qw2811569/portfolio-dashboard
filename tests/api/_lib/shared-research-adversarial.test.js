import { describe, expect, it } from 'vitest'
import { computeSharedResearchSourceSha, publishSharedResearchPacket,
  selectSharedResearchRecords, validateSharedResearchPacket } from '../../../api/_lib/shared-research.js'

function packet() {
  const core = {
    as_of: '2026-09-13',
    sources: [{ id: 'source', path: 'source.json', sha256: 'b'.repeat(64), bytes: 10 }],
    records: [{ id: 'outcome:fixture', kind: 'selection_outcome', as_of: '2026-09-13', available_on: '2026-09-13',
      stock_codes: ['2317'], chain_ids: [], status: 'historical-comparable', title: 'test', text: 'reviewed result',
      source_ids: ['source'], window: { start: '2026-09-07', end: '2026-09-11', basis: 'weekly' }, next_check: 'verify' }],
    gaps: [],
  }
  return { schema_version: 'shared-research/v1', ...core, source_sha: computeSharedResearchSourceSha(core) }
}

function storeWithReadback(fault) {
  const values = new Map()
  return {
    read: async key => values.get(key) || null,
    write: async (key, value) => { values.set(key, structuredClone(value)) },
    readWithVersion: async key => ({ payload: values.get(key) || null, versionToken: null }),
    writeIfVersion: async (key, value) => { values.set(key, structuredClone(value)) },
    readWithMeta: async key => {
      let payload = structuredClone(values.get(key))
      if (fault === 'missing-latest' && key.endsWith('/latest.json')) payload = null
      if (fault === 'invalid-latest' && key.endsWith('/latest.json')) payload = { source_sha: 'NOT_A_VALID_SHA' }
      if (fault === 'corrupt-body' && !key.endsWith('/latest.json')) payload.gaps.push('CORRUPTED')
      return { payload, meta: { source: 'remote' } }
    },
  }
}

describe('shared research independent negative controls', () => {
  it('keeps the original observation dates visible in the model input', () => {
    const p = packet()
    const selected = selectSharedResearchRecords({ status: 'ok', packet: p, source_sha: p.source_sha, as_of: p.as_of },
      { codes: ['2317'], asOf: p.as_of })
    expect(selected.text).toContain('2026-09-07→2026-09-11')
  })
  for (const fault of ['missing-latest', 'invalid-latest', 'corrupt-body']) {
    it(`does not claim remote publication with ${fault}`, async () => {
      const result = await publishSharedResearchPacket(packet(), { store: storeWithReadback(fault) })
      expect(result.publishStatus).toBe('PENDING')
    })
  }
  it('rejects a future outcome window at publish and excludes it from current selection', () => {
    const bad = packet()
    bad.records[0].window = { start: '2099-01-01', end: '2099-01-02', basis: 'weekly' }
    bad.source_sha = computeSharedResearchSourceSha(bad)
    expect(() => validateSharedResearchPacket(bad)).toThrow()
    const selected = selectSharedResearchRecords({ status: 'ok', packet: bad, source_sha: bad.source_sha, as_of: bad.as_of },
      { codes: ['2317'], asOf: '2026-09-13' })
    expect(selected.record_ids).not.toContain('outcome:fixture')
  })
})
