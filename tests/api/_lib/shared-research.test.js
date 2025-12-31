import { describe, expect, it } from 'vitest'
import {
  computeSharedResearchSourceSha,
  getSharedResearchImmutableKey,
  loadSharedResearchPacket,
  publishSharedResearchPacket,
  readSharedResearchContext,
  SHARED_RESEARCH_LATEST_KEY,
  selectSharedResearchRecords,
  SharedResearchPinnedUnavailableError,
  SharedResearchValidationError,
  validateSharedResearchPacket,
} from '../../../api/_lib/shared-research.js'

// 純記憶體 store，介面照 api/_lib/hybrid-store.js 的 read/write/readWithVersion/writeIfVersion
// 語意：missing key -> null；corrupt -> throw；writeIfVersion 版本不對 -> throw VERSION_CONFLICT。
function createFakeStore({ backend = 'local' } = {}) {
  const data = new Map()
  const versions = new Map()
  const corrupted = new Set()
  let versionCounter = 0

  return {
    _data: data,
    async read(key) {
      if (corrupted.has(key)) throw new Error(`corrupt: ${key}`)
      if (!data.has(key)) return null
      return JSON.parse(JSON.stringify(data.get(key)))
    },
    // meta.source mirrors api/_lib/hybrid-store.js's readWithMeta shape — publishSharedResearchPacket's
    // readback uses this to tell PUBLISHED_REMOTE from LOCAL_ONLY. Configurable per-store so tests can
    // simulate the degraded-authority case (backend stays 'local' even though write didn't throw).
    async readWithMeta(key) {
      if (corrupted.has(key)) throw new Error(`corrupt: ${key}`)
      if (!data.has(key)) return { payload: null, meta: { source: backend } }
      return {
        payload: JSON.parse(JSON.stringify(data.get(key))),
        meta: { source: backend },
      }
    },
    async readWithVersion(key) {
      if (!data.has(key)) return { payload: null, versionToken: null }
      return {
        payload: JSON.parse(JSON.stringify(data.get(key))),
        versionToken: versions.get(key) || null,
      }
    },
    async write(key, payload) {
      data.set(key, payload)
      versionCounter += 1
      versions.set(key, `v${versionCounter}`)
      return { versionToken: versions.get(key) }
    },
    async writeIfVersion(key, payload, expectedVersionToken) {
      const current = versions.get(key) || null
      if (current !== (expectedVersionToken || null)) {
        const error = new Error('version conflict')
        error.code = 'VERSION_CONFLICT'
        throw error
      }
      return this.write(key, payload)
    },
    _corrupt(key) {
      corrupted.add(key)
    },
  }
}

function buildPacket({
  asOf = '2026-09-12',
  records = [],
  sources = [{ id: 'src-1', path: 'stock-reports/2330.md', sha256: 'b'.repeat(64), bytes: 100 }],
  gaps = [],
} = {}) {
  const core = { as_of: asOf, sources, records, gaps }
  const source_sha = computeSharedResearchSourceSha(core)
  return { schema_version: 'shared-research/v1', source_sha, ...core }
}

function buildRecord(overrides = {}) {
  return {
    id: 'rec-1',
    kind: 'company_research',
    as_of: '2026-09-12',
    available_on: '2026-09-12',
    stock_codes: ['2330'],
    chain_ids: [],
    status: 'sourced_research',
    title: '護城河',
    text: '晶圓代工龍頭，先進製程領先。',
    source_ids: ['src-1'],
    window: null,
    next_check: '2026-10-01',
    ...overrides,
  }
}

describe('api/_lib/shared-research.js — validate/publish', () => {
  it('accepts a well-formed packet and round-trips the hash', () => {
    const packet = buildPacket({ records: [buildRecord()] })
    const normalized = validateSharedResearchPacket(packet)
    expect(normalized.source_sha).toBe(packet.source_sha)
  })

  it('rejects a record whose source_ids cites an unknown source', () => {
    const packet = buildPacket({ records: [buildRecord({ source_ids: ['ghost'] })] })
    expect(() => validateSharedResearchPacket(packet)).toThrow(SharedResearchValidationError)
  })

  it('rejects a record kind outside the whitelist (no smuggling private data via a new kind)', () => {
    const packet = buildPacket({ records: [buildRecord({ kind: 'private_holding' })] })
    expect(() => validateSharedResearchPacket(packet)).toThrow(/invalid kind/)
  })

  it('rejects future-dated records (no forward leak into a frozen brief)', () => {
    const farFuture = new Date(Date.now() + 1000 * 60 * 60 * 24 * 365).toISOString().slice(0, 10)
    const packet = buildPacket({ records: [buildRecord({ as_of: farFuture, available_on: farFuture })] })
    expect(() => validateSharedResearchPacket(packet)).toThrow(/future/)
  })

  it('rejects a declared source_sha that does not match the recomputed hash', () => {
    const packet = buildPacket({ records: [buildRecord()] })
    packet.source_sha = 'f'.repeat(64)
    expect(() => validateSharedResearchPacket(packet)).toThrow(/source_sha mismatch/)
  })

  it('rejects an oversized packet', () => {
    const bigText = 'x'.repeat(3 * 1024 * 1024)
    const packet = buildPacket({ records: [buildRecord({ text: bigText })] })
    expect(() => validateSharedResearchPacket(packet)).toThrow(/exceeds max size/)
  })

  it('publishes the immutable object and advances the latest pointer', async () => {
    const store = createFakeStore()
    const packet = buildPacket({ records: [buildRecord()] })

    const result = await publishSharedResearchPacket(packet, { store })

    expect(result.latestUpdated).toBe(true)
    expect(result.key).toBe(getSharedResearchImmutableKey(packet.source_sha))
    const stored = await store.read(result.key)
    expect(stored.source_sha).toBe(packet.source_sha)
    const latest = await store.read(SHARED_RESEARCH_LATEST_KEY)
    expect(latest).toMatchObject({ source_sha: packet.source_sha, as_of: packet.as_of })
  })

  it('is idempotent when republishing the exact same packet twice', async () => {
    const store = createFakeStore()
    const packet = buildPacket({ records: [buildRecord()] })

    await publishSharedResearchPacket(packet, { store })
    const second = await publishSharedResearchPacket(packet, { store })

    expect(second.latestUpdated).toBe(false)
  })

  it('refuses to regress the latest pointer to an older as_of (CAS guard)', async () => {
    const store = createFakeStore()
    const newer = buildPacket({ asOf: '2026-09-12', records: [buildRecord({ id: 'rec-a' })] })
    const older = buildPacket({
      asOf: '2026-09-10',
      records: [buildRecord({ id: 'rec-b', as_of: '2026-09-10', available_on: '2026-09-10' })],
    })

    await publishSharedResearchPacket(newer, { store })

    await expect(publishSharedResearchPacket(older, { store })).rejects.toThrow(/regress/)
    // latest pointer must still be the newer one — the rejected publish did not silently win.
    const latest = await store.read(SHARED_RESEARCH_LATEST_KEY)
    expect(latest.source_sha).toBe(newer.source_sha)
  })

  it('refuses a same-sha collision with different stored content (tamper/hash-bug alarm)', async () => {
    const store = createFakeStore()
    const packet = buildPacket({ records: [buildRecord()] })
    await store.write(getSharedResearchImmutableKey(packet.source_sha), {
      ...packet,
      text: 'tampered',
    })

    await expect(publishSharedResearchPacket(packet, { store })).rejects.toThrow(/collision/)
  })
})

describe('api/_lib/shared-research.js — load', () => {
  it('reports status "missing" when there is no latest pointer yet (does not block callers)', async () => {
    const store = createFakeStore()
    const loaded = await loadSharedResearchPacket({ store })
    expect(loaded).toMatchObject({ status: 'missing', source_sha: null, packet: null })
  })

  it('reports status "corrupt" when the immutable object fails its own hash check', async () => {
    const store = createFakeStore()
    const packet = buildPacket({ records: [buildRecord()] })
    await publishSharedResearchPacket(packet, { store })
    // corrupt the stored bytes directly (mutate a field the hash actually covers) —
    // hash no longer matches source_sha.
    store._data.set(getSharedResearchImmutableKey(packet.source_sha), {
      ...packet,
      records: [{ ...packet.records[0], text: 'corrupted-after-the-fact' }],
    })

    const loaded = await loadSharedResearchPacket({ store })
    expect(loaded.status).toBe('corrupt')
    expect(loaded.packet).toBeNull()
  })

  it('throws (does not silently fall back to latest) when a pinned sha is missing', async () => {
    const store = createFakeStore()
    await expect(
      loadSharedResearchPacket({ store, pinnedSha: 'a'.repeat(64) })
    ).rejects.toThrow(SharedResearchPinnedUnavailableError)
  })

  it('throws when a pinned sha resolves to corrupt content', async () => {
    const store = createFakeStore()
    const packet = buildPacket({ records: [buildRecord()] })
    await publishSharedResearchPacket(packet, { store })
    store._data.set(getSharedResearchImmutableKey(packet.source_sha), {
      ...packet,
      records: [{ ...packet.records[0], text: 'x' }],
    })

    await expect(
      loadSharedResearchPacket({ store, pinnedSha: packet.source_sha })
    ).rejects.toThrow(SharedResearchPinnedUnavailableError)
  })

  it('resolves a pinned sha to that exact version even after latest has moved on', async () => {
    const store = createFakeStore()
    const v1 = buildPacket({
      asOf: '2026-09-10',
      records: [buildRecord({ id: 'rec-v1', as_of: '2026-09-10', available_on: '2026-09-10' })],
    })
    const v2 = buildPacket({ asOf: '2026-09-12', records: [buildRecord({ id: 'rec-v2' })] })
    await publishSharedResearchPacket(v1, { store })
    await publishSharedResearchPacket(v2, { store })

    const pinned = await loadSharedResearchPacket({ store, pinnedSha: v1.source_sha })
    expect(pinned.source_sha).toBe(v1.source_sha)
    expect(pinned.packet.records[0].id).toBe('rec-v1')

    const latest = await loadSharedResearchPacket({ store })
    expect(latest.source_sha).toBe(v2.source_sha)
  })
})

describe('api/_lib/shared-research.js — select', () => {
  it('excludes a record whose available_on is after the request cutoff (no future leak)', () => {
    const loaded = {
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-12',
      packet: {
        records: [
          buildRecord({ id: 'past', available_on: '2026-09-10' }),
          buildRecord({ id: 'future', available_on: '2026-09-13' }),
        ],
      },
    }
    const selection = selectSharedResearchRecords(loaded, { codes: ['2330'], asOf: '2026-09-12' })
    expect(selection.record_ids).toEqual(['past'])
    expect(selection.text).not.toContain('future')
  })

  it('covers multiple codes from a single loaded packet without re-reading the store', () => {
    const loaded = {
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-12',
      packet: {
        records: [
          buildRecord({ id: 'rec-2330', stock_codes: ['2330'] }),
          buildRecord({ id: 'rec-8227', stock_codes: ['8227'] }),
        ],
      },
    }
    const forA = selectSharedResearchRecords(loaded, { codes: ['2330'], asOf: '2026-09-12' })
    const forB = selectSharedResearchRecords(loaded, { codes: ['8227'], asOf: '2026-09-12' })
    expect(forA.record_ids).toEqual(['rec-2330'])
    expect(forB.record_ids).toEqual(['rec-8227'])
  })

  it('keeps week and 60D windows separate — never blends them into one number', () => {
    const loaded = {
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-12',
      packet: {
        records: [
          buildRecord({ id: 'week', text: '週 hit rate 60%', window: { basis: 'week' } }),
          buildRecord({ id: 'd60', text: '60D hit rate 45%', window: { basis: '60D' } }),
        ],
      },
    }
    const selection = selectSharedResearchRecords(loaded, { codes: ['2330'], asOf: '2026-09-12' })
    expect(selection.text).toContain('[week]')
    expect(selection.text).toContain('[60D]')
  })

  it('skips an oversized record with an excluded reason instead of forcing it in or breaking the loop', () => {
    // Codex R5: R4's formatter always force-included the first candidate even if its own
    // line blew the budget, then `break`, so any smaller record after it never got a chance.
    // Fixed behavior: an oversized record is skipped (with a reason, not silently dropped)
    // and the loop keeps trying — a later SMALL record can still make it in.
    const loaded = {
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-12',
      packet: {
        records: [
          buildRecord({ id: 'first', text: 'A'.repeat(80) }),
          buildRecord({ id: 'second', text: 'B'.repeat(5) }),
          buildRecord({ id: 'third', text: 'C'.repeat(80) }),
        ],
      },
    }
    // 260 chars fits the header + the small 'second' line but not either oversized 80-char line.
    const selection = selectSharedResearchRecords(loaded, {
      codes: ['2330'],
      asOf: '2026-09-12',
      maxChars: 260,
    })
    expect(selection.record_ids).toEqual(['second'])
    expect(selection.text).not.toContain('A'.repeat(10))
    expect(selection.text).not.toContain('C'.repeat(10))
    expect(selection.excluded).toEqual([
      { id: 'first', reason: 'maxChars-exceeded' },
      { id: 'third', reason: 'maxChars-exceeded' },
    ])
  })

  it('never claims an oversized record was included — excluded reason is truthful, not silent', () => {
    const loaded = {
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-12',
      packet: {
        records: [buildRecord({ id: 'only', text: 'A'.repeat(80) })],
      },
    }
    const selection = selectSharedResearchRecords(loaded, {
      codes: ['2330'],
      asOf: '2026-09-12',
      maxChars: 150,
    })
    expect(selection.record_ids).toEqual([])
    expect(selection.excluded).toEqual([{ id: 'only', reason: 'maxChars-exceeded' }])
    expect(selection.text).not.toContain('A'.repeat(10))
  })

  it('prints record.id and the packet source_sha into the formatted text (LLM must be able to cite ids)', () => {
    const loaded = {
      status: 'ok',
      source_sha: 'f'.repeat(64),
      as_of: '2026-09-12',
      packet: { records: [buildRecord({ id: 'cite-me' })] },
    }
    const selection = selectSharedResearchRecords(loaded, { codes: ['2330'], asOf: '2026-09-12' })
    expect(selection.text).toContain('id:cite-me')
    expect(selection.text).toContain('f'.repeat(64))
  })

  it('returns status "empty" with no text when the packet is valid but has no matching records', () => {
    const loaded = {
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-12',
      packet: { records: [buildRecord({ stock_codes: ['9999'] })] },
    }
    const selection = selectSharedResearchRecords(loaded, { codes: ['2330'], asOf: '2026-09-12' })
    expect(selection).toMatchObject({ status: 'empty', record_ids: [], text: '' })
  })

  it('never treats an unread packet as adopted — missing/corrupt selection carries no text', () => {
    const missing = selectSharedResearchRecords(
      { status: 'missing', source_sha: null, as_of: null, packet: null },
      { codes: ['2330'], asOf: '2026-09-12' }
    )
    expect(missing).toEqual({
      status: 'missing',
      source_sha: null,
      as_of: null,
      record_ids: [],
      excluded: [],
      text: '',
    })
  })
})

describe('api/_lib/shared-research.js — readSharedResearchContext (load+select convenience)', () => {
  it('end-to-end: publish then read back the same codes', async () => {
    const store = createFakeStore()
    const packet = buildPacket({
      records: [buildRecord({ id: 'rec-2330', stock_codes: ['2330'] })],
    })
    await publishSharedResearchPacket(packet, { store })

    const context = await readSharedResearchContext({ codes: ['2330'], asOf: '2026-09-12', store })
    expect(context.status).toBe('ok')
    expect(context.record_ids).toEqual(['rec-2330'])
    expect(context.source_sha).toBe(packet.source_sha)
  })
})

// Codex R5 finding #1: list-order slicing meant a company with several chain records would
// never surface its own company_research or selection_outcome — the first `maxRecordsPerCode`
// chain records always won on producer-write order alone. Fixed with kind-diversity slotting.
describe('api/_lib/shared-research.js — select diversity (Codex R5 #1)', () => {
  const chainRecord = (id, overrides = {}) =>
    buildRecord({
      id,
      kind: 'industry_research',
      stock_codes: ['2317'],
      chain_ids: ['ai-server'],
      title: 'AI 伺服器',
      ...overrides,
    })

  it('surfaces company_research and the latest selection_outcome even when chain records dominate list order', () => {
    const loaded = {
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-13',
      packet: {
        records: [
          chainRecord('chain-1'),
          chainRecord('chain-2'),
          chainRecord('chain-3'),
          buildRecord({ id: 'company-2317', kind: 'company_research', stock_codes: ['2317'] }),
          buildRecord({
            id: 'outcome-old',
            kind: 'selection_outcome',
            stock_codes: ['2317'],
            window: { start: '2026-06-01', end: '2026-06-05', basis: 'q1' },
          }),
          buildRecord({
            id: 'outcome-new',
            kind: 'selection_outcome',
            stock_codes: ['2317'],
            window: { start: '2026-08-01', end: '2026-08-05', basis: 'q2' },
          }),
        ],
      },
    }
    const selection = selectSharedResearchRecords(loaded, {
      codes: ['2317'],
      asOf: '2026-09-13',
      maxChars: 4000,
    })
    expect(selection.record_ids).toContain('company-2317')
    // the most recent original outcome (by window.end), not whichever selection_outcome
    // happened to be written first.
    expect(selection.record_ids).toContain('outcome-new')
    expect(selection.record_ids).not.toContain('outcome-old')
    expect(selection.record_ids).toContain('chain-1')
  })

  it('picks a chain record related via chain_ids even when it is not tagged with the stock code', () => {
    const loaded = {
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-13',
      packet: {
        records: [
          buildRecord({ id: 'company-2317', kind: 'company_research', stock_codes: ['2317'], chain_ids: ['ai-server'] }),
          buildRecord({
            id: 'chain-global',
            kind: 'industry_research',
            stock_codes: ['2382', '6669'],
            chain_ids: ['ai-server'],
          }),
        ],
      },
    }
    const selection = selectSharedResearchRecords(loaded, {
      codes: ['2317'],
      asOf: '2026-09-13',
      maxChars: 4000,
    })
    expect(selection.record_ids).toContain('chain-global')
  })

  it('round-robins across multiple requested codes so a tight budget still keeps every stock represented (Codex R5 #3 upstream fix)', () => {
    // Before this fix, per-code picks were concatenated code-by-code, so the FIRST code in
    // the list would eat the whole char budget and every later code's shared research would
    // vanish entirely. With round-robin, each code's round-0 pick outranks any code's round-1
    // pick, so a tight budget still keeps at least one record per requested code.
    const loaded = {
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-13',
      packet: {
        records: [
          buildRecord({ id: 'aaa-1', stock_codes: ['AAA'], kind: 'company_research', text: 'x'.repeat(20) }),
          buildRecord({ id: 'aaa-2', stock_codes: ['AAA'], kind: 'reference', text: 'x'.repeat(20) }),
          buildRecord({ id: 'bbb-1', stock_codes: ['BBB'], kind: 'company_research', text: 'x'.repeat(20) }),
          buildRecord({ id: 'ccc-1', stock_codes: ['CCC'], kind: 'company_research', text: 'x'.repeat(20) }),
        ],
      },
    }
    // Budget fits ~2 lines only — with code-by-code concatenation this would be
    // ['aaa-1', 'aaa-2'] (BBB/CCC entirely absent). Round-robin instead prioritizes
    // one pick per code first.
    const selection = selectSharedResearchRecords(loaded, {
      codes: ['AAA', 'BBB', 'CCC'],
      asOf: '2026-09-13',
      maxRecordsPerCode: 3,
      maxChars: 500,
    })
    expect(selection.record_ids).toEqual(['aaa-1', 'bbb-1', 'ccc-1'])
    // AAA's 2nd pick ('aaa-2') is excluded in favor of giving BBB/CCC their round-0 slot —
    // this is the fairness property under test, not a size accident.
    expect(selection.record_ids).not.toContain('aaa-2')
  })

  it('round-robins global (no stock_codes) picks across kinds instead of taking N lessons in a row', () => {
    const loaded = {
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-13',
      packet: {
        records: [
          buildRecord({ id: 'lesson-1', kind: 'lesson', stock_codes: [] }),
          buildRecord({ id: 'lesson-2', kind: 'lesson', stock_codes: [] }),
          buildRecord({ id: 'method', kind: 'reference', stock_codes: [] }),
        ],
      },
    }
    const selection = selectSharedResearchRecords(loaded, {
      codes: [],
      asOf: '2026-09-13',
      maxGlobalRecords: 2,
      maxChars: 4000,
    })
    expect(selection.record_ids).toEqual(['lesson-1', 'method'])
  })
})

// Codex R5 finding #4: date handling had four holes — Date.parse silently rolls 2026-02-31
// forward instead of rejecting it, available_on could fall back to as_of at read time,
// nothing checked record dates against the packet's own as_of, and window.start/end were
// never validated for real dates or ordering.
describe('api/_lib/shared-research.js — date integrity (Codex R5 #4)', () => {
  it('rejects an as_of that overflows the calendar (2026-02-31 silently becomes 2026-03-03)', () => {
    const packet = buildPacket({
      asOf: '2026-09-12',
      records: [buildRecord({ as_of: '2026-02-31', available_on: '2026-09-12' })],
    })
    expect(() => validateSharedResearchPacket(packet)).toThrow(/invalid as_of/)
  })

  it('rejects a packet-level as_of that overflows the calendar', () => {
    const packet = buildPacket({ asOf: '2026-02-31', records: [] })
    expect(() => validateSharedResearchPacket(packet)).toThrow(/invalid as_of/)
  })

  it('requires available_on — no publish-time or read-time fallback to the record\'s own as_of', () => {
    const packet = buildPacket({
      records: [buildRecord({ available_on: undefined })],
    })
    delete packet.records[0].available_on
    expect(() => validateSharedResearchPacket(packet)).toThrow(/missing required available_on/)
  })

  it('rejects a record dated after the packet\'s own as_of', () => {
    const packet = buildPacket({
      asOf: '2026-09-10',
      records: [buildRecord({ as_of: '2026-09-12', available_on: '2026-09-12' })],
    })
    expect(() => validateSharedResearchPacket(packet)).toThrow(/newer than packet.as_of/)
  })

  it('rejects available_on earlier than the record\'s own as_of (available before it happened)', () => {
    const packet = buildPacket({
      asOf: '2026-09-12',
      records: [buildRecord({ as_of: '2026-09-12', available_on: '2026-09-01' })],
    })
    expect(() => validateSharedResearchPacket(packet)).toThrow(/earlier than as_of/)
  })

  it('rejects window.start after window.end', () => {
    const packet = buildPacket({
      records: [
        buildRecord({ window: { start: '2026-08-05', end: '2026-08-01', basis: 'q2' } }),
      ],
    })
    expect(() => validateSharedResearchPacket(packet)).toThrow(/window.start.*after.*window.end/)
  })

  it('rejects a non-roundtripping window.end date', () => {
    const packet = buildPacket({
      records: [
        buildRecord({ window: { start: '2026-08-01', end: '2026-02-31', basis: 'q2' } }),
      ],
    })
    expect(() => validateSharedResearchPacket(packet)).toThrow(/invalid window.end/)
  })

  it('select: excludes a record whose as_of is after cutoff even if available_on is within cutoff', () => {
    // Malformed-but-hash-valid data (published before this rule existed, or corrupted in transit):
    // as_of in the future relative to cutoff must be excluded independently of available_on.
    const loaded = {
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-13',
      packet: {
        records: [buildRecord({ id: 'weird', as_of: '2026-09-20', available_on: '2026-09-12' })],
      },
    }
    const selection = selectSharedResearchRecords(loaded, { codes: ['2330'], asOf: '2026-09-13' })
    expect(selection.record_ids).toEqual([])
  })

  it('select: excludes a record missing available_on instead of falling back to as_of', () => {
    const loaded = {
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-13',
      packet: {
        records: [(() => {
          const r = buildRecord({ id: 'no-available-on' })
          delete r.available_on
          return r
        })()],
      },
    }
    const selection = selectSharedResearchRecords(loaded, { codes: ['2330'], asOf: '2026-09-13' })
    expect(selection.record_ids).toEqual([])
  })
})

// Codex R5 finding #5: `store.write` not throwing only means the abstraction accepted the
// payload — it does not mean the payload actually reached a remote backend other machines
// can see. publishSharedResearchPacket must read back what it just wrote and report which
// backend actually served that read.
describe('api/_lib/shared-research.js — publish readback / backend honesty (Codex R5 #5)', () => {
  it('reports PUBLISHED_REMOTE when the readback of both immutable and latest keys comes from remote', async () => {
    const store = createFakeStore({ backend: 'remote' })
    const packet = buildPacket({ records: [buildRecord()] })
    const result = await publishSharedResearchPacket(packet, { store })
    expect(result.publishStatus).toBe('PUBLISHED_REMOTE')
    expect(result.readback.immutableBackend).toBe('remote')
    expect(result.readback.latestBackend).toBe('remote')
  })

  it('reports LOCAL_ONLY when the write succeeded but readback only comes from local (degraded authority)', async () => {
    // This is the exact scenario seen live this round: authoritySource=remote but
    // STORAGE_PRIMARY_RESEARCH!=gcs — write does not throw, but reads stay local-first.
    const store = createFakeStore({ backend: 'local' })
    const packet = buildPacket({ records: [buildRecord()] })
    const result = await publishSharedResearchPacket(packet, { store })
    expect(result.publishStatus).toBe('LOCAL_ONLY')
    expect(result.readback.immutableBackend).toBe('local')
  })

  // Codex R5 caught this in the first draft of verifyPublishReadback (read live off disk
  // mid-session, before this fix): a null/unreadable latest-pointer readback made
  // `latestPointsHere` compute to `false`, and `!latestPointsHere` was read as "superseded
  // by a newer publish" (a legitimate, harmless case) instead of "we can't confirm" — so a
  // write whose OWN pointer update silently failed to be readable back still reported
  // PUBLISHED_REMOTE as long as the immutable object's backend was remote.
  it('reports PENDING — not PUBLISHED_REMOTE — when the latest pointer readback comes back null after a successful write', async () => {
    const store = createFakeStore({ backend: 'remote' })
    const packet = buildPacket({ records: [buildRecord()] })
    const originalReadWithMeta = store.readWithMeta.bind(store)
    store.readWithMeta = async (key) => {
      if (key === SHARED_RESEARCH_LATEST_KEY) return { payload: null, meta: { source: 'remote' } }
      return originalReadWithMeta(key)
    }
    const result = await publishSharedResearchPacket(packet, { store })
    expect(result.publishStatus).toBe('PENDING')
    expect(result.readback.reason).toBe('latest-pointer-unreadable')
    expect(result.readback.latestPointsHere).toBeNull()
    // the write itself still succeeded — this is a readback-confidence gap, not data loss.
    const stored = await store.read(result.key)
    expect(stored.source_sha).toBe(packet.source_sha)
  })

  // Codex R5's second half of the same finding: comparing only the declared `source_sha`
  // field is not enough — a readback whose sha string survived but whose records/sources
  // content got corrupted underneath it would still "match" on naive field comparison.
  it('reports PENDING when the immutable readback content does not re-hash to its own declared source_sha', async () => {
    const store = createFakeStore({ backend: 'remote' })
    const packet = buildPacket({ records: [buildRecord()] })
    const originalReadWithMeta = store.readWithMeta.bind(store)
    store.readWithMeta = async (key) => {
      const real = await originalReadWithMeta(key)
      if (key === getSharedResearchImmutableKey(packet.source_sha) && real.payload) {
        // sha field intact, content underneath silently changed (simulated storage bit rot).
        return { ...real, payload: { ...real.payload, records: [] } }
      }
      return real
    }
    const result = await publishSharedResearchPacket(packet, { store })
    expect(result.publishStatus).toBe('PENDING')
    expect(result.readback.reason).toMatch(/^immutable-readback-failed:/)
  })

  it('reports PENDING when the post-write readback throws instead of claiming success', async () => {
    const store = createFakeStore({ backend: 'remote' })
    const packet = buildPacket({ records: [buildRecord()] })
    const originalReadWithMeta = store.readWithMeta.bind(store)
    let callCount = 0
    store.readWithMeta = async (key) => {
      callCount += 1
      if (callCount === 1) throw new Error('simulated readback failure')
      return originalReadWithMeta(key)
    }
    const result = await publishSharedResearchPacket(packet, { store })
    expect(result.publishStatus).toBe('PENDING')
    // the write itself still succeeded — this is a readback-confidence signal, not a publish failure.
    const stored = await store.read(result.key)
    expect(stored.source_sha).toBe(packet.source_sha)
  })
})
