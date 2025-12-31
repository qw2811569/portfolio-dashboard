// @ts-check
import { describe, it, expect } from 'vitest'
import {
  countConsecutiveL3OrWorse,
  readRecentRunLogs,
  computeRecentL3Failures,
  toRunSummary,
  sortRunsByRecencyDesc,
  collectRecentRunEntries,
  collectRecentRuns,
} from '../../scripts/lib/podcast-cron-history.mjs'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

describe('countConsecutiveL3OrWorse', () => {
  it('returns 0 when no L3 anywhere', () => {
    expect(
      countConsecutiveL3OrWorse([
        { level: 'L0', as_of: '2026-06-01T16:40:00Z' },
        { level: 'L1', as_of: '2026-06-03T13:35:00Z' },
      ])
    ).toBe(0)
  })

  it('returns count of consecutive L3/L4/BLOCK from most recent', () => {
    expect(
      countConsecutiveL3OrWorse([
        { level: 'L4', as_of: '2026-06-05T13:35:00Z' },
        { level: 'L3', as_of: '2026-06-03T13:35:00Z' },
        { level: 'L0', as_of: '2026-06-01T16:40:00Z' },
      ])
    ).toBe(2)
  })

  it('stops at first non-L3', () => {
    expect(
      countConsecutiveL3OrWorse([
        { level: 'L0', as_of: '2026-06-05T13:35:00Z' },
        { level: 'L4', as_of: '2026-06-03T13:35:00Z' },
      ])
    ).toBe(0)
  })

  it('handles BLOCK same as L3+', () => {
    expect(
      countConsecutiveL3OrWorse([
        { level: 'BLOCK', as_of: '2026-06-05T13:35:00Z' },
        { level: 'L3', as_of: '2026-06-03T13:35:00Z' },
      ])
    ).toBe(2)
  })

  it('counts same-day retries as one consecutive failed day', () => {
    expect(
      countConsecutiveL3OrWorse([
        { level: 'L3', as_of: '2026-06-05T13:31:00Z', attempt_id: '20260605-2131-a01' },
        { level: 'L4', as_of: '2026-06-05T13:35:00Z', attempt_id: '20260605-2135-a02' },
        { level: 'BLOCK', as_of: '2026-06-05T13:40:00Z', attempt_id: '20260605-2140-a03' },
        { level: 'L3', as_of: '2026-06-04T13:35:00Z', attempt_id: '20260604-2135-a01' },
        { level: 'L0', as_of: '2026-06-03T13:35:00Z', attempt_id: '20260603-2135-a01' },
      ])
    ).toBe(2)
  })

  it('uses the latest retry as the day outcome', () => {
    expect(
      countConsecutiveL3OrWorse([
        { level: 'L3', as_of: '2026-06-05T13:31:00Z', attempt_id: '20260605-2131-a01' },
        { level: 'L0', as_of: '2026-06-05T13:40:00Z', attempt_id: '20260605-2140-a02' },
        { level: 'L4', as_of: '2026-06-04T13:35:00Z', attempt_id: '20260604-2135-a01' },
      ])
    ).toBe(0)
  })

  it('uses the Taipei day encoded in attempt_id across the UTC date boundary', () => {
    expect(
      countConsecutiveL3OrWorse([
        {
          level: 'L3',
          as_of: '2026-06-04T16:05:00Z',
          attempt_id: '20260605-0005-a01',
        },
        {
          level: 'L4',
          as_of: '2026-06-05T13:40:00Z',
          attempt_id: '20260605-2140-a02',
        },
        {
          level: 'L3',
          as_of: '2026-06-03T13:40:00Z',
          attempt_id: '20260604-2140-a01',
        },
      ])
    ).toBe(2)
  })

  it('handles empty input', () => {
    expect(countConsecutiveL3OrWorse([])).toBe(0)
  })
})

describe('readRecentRunLogs + computeRecentL3Failures', () => {
  it('returns 0 when podcastDir does not exist', async () => {
    expect(await computeRecentL3Failures('/nonexistent/path')).toBe(0)
  })

  it('aggregates run logs across multiple day dirs', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'history-test-'))
    try {
      await mkdir(path.join(tmp, '2026-06-01'), { recursive: true })
      await writeFile(
        path.join(tmp, '2026-06-01', 'run.log.jsonl'),
        JSON.stringify({ level: 'L4', as_of: '2026-06-01T16:40:00Z' }) + '\n'
      )
      await mkdir(path.join(tmp, '2026-06-03'), { recursive: true })
      await writeFile(
        path.join(tmp, '2026-06-03', 'run.log.jsonl'),
        JSON.stringify({ level: 'L3', as_of: '2026-06-03T13:35:00Z' }) + '\n'
      )
      const count = await computeRecentL3Failures(tmp)
      expect(count).toBe(2)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('breaks consecutive streak on a successful run', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'history-test-'))
    try {
      await mkdir(path.join(tmp, '2026-06-01'), { recursive: true })
      await writeFile(
        path.join(tmp, '2026-06-01', 'run.log.jsonl'),
        JSON.stringify({ level: 'L4', as_of: '2026-06-01T16:40:00Z' }) + '\n'
      )
      await mkdir(path.join(tmp, '2026-06-03'), { recursive: true })
      await writeFile(
        path.join(tmp, '2026-06-03', 'run.log.jsonl'),
        JSON.stringify({ level: 'L0', as_of: '2026-06-03T13:35:00Z' }) + '\n'
      )
      await mkdir(path.join(tmp, '2026-06-05'), { recursive: true })
      await writeFile(
        path.join(tmp, '2026-06-05', 'run.log.jsonl'),
        JSON.stringify({ level: 'L3', as_of: '2026-06-05T13:35:00Z' }) + '\n'
      )
      const count = await computeRecentL3Failures(tmp)
      expect(count).toBe(1)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('skips malformed JSON without crashing', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'history-test-'))
    try {
      await mkdir(path.join(tmp, '2026-06-01'), { recursive: true })
      await writeFile(
        path.join(tmp, '2026-06-01', 'run.log.jsonl'),
        'not json\n' + JSON.stringify({ level: 'L4', as_of: '2026-06-01T16:40:00Z' }) + '\n'
      )
      const count = await computeRecentL3Failures(tmp)
      expect(count).toBe(1)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })
})

describe('toRunSummary', () => {
  it('projects the compact last_5_runs shape', () => {
    const s = toRunSummary({
      run_id: '20260603-1335',
      attempt_id: '20260603-1335-a01',
      level: 'L0',
      verdict: 'ADOPTED',
      duration_s: 47.2,
      as_of: '2026-06-03T05:35:00Z',
      extra: 'ignored-but-not-required',
    })
    expect(s).toEqual({
      run_id: '20260603-1335',
      attempt_id: '20260603-1335-a01',
      level: 'L0',
      verdict: 'ADOPTED',
      duration_s: 47.2,
      as_of: '2026-06-03T05:35:00Z',
    })
  })
  it('guards non-numeric / null duration (no Number(null)===0 surprise crash)', () => {
    expect(toRunSummary({ duration_s: null }).duration_s).toBe(0)
    expect(toRunSummary({ duration_s: 'nope' }).duration_s).toBe(0)
    expect(toRunSummary({}).duration_s).toBe(0)
    expect(toRunSummary({}).run_id).toBe('')
  })
})

describe('sortRunsByRecencyDesc', () => {
  it('newest first, attempt_id tiebreaker on equal as_of, pure (no mutation)', () => {
    const input = [
      { as_of: '2026-06-01T00:00:00Z', attempt_id: '20260601-1640-a01' },
      { as_of: '2026-06-03T00:00:00Z', attempt_id: '20260603-1335-a01' },
      { as_of: '2026-06-03T00:00:00Z', attempt_id: '20260603-1335-a02' },
    ]
    const out = sortRunsByRecencyDesc(input)
    expect(out.map((e) => e.attempt_id)).toEqual([
      '20260603-1335-a02',
      '20260603-1335-a01',
      '20260601-1640-a01',
    ])
    // input not mutated
    expect(input[0].attempt_id).toBe('20260601-1640-a01')
  })

  // #1421: attempt 序號無上限（§4.3），同一 run_id 內要比數值，a100 比 a99 新。
  it('same as_of, same run_id: a100 sorts before a99 regardless of input order', () => {
    const asOf = '2026-06-03T05:35:00Z'
    const a99 = { as_of: asOf, attempt_id: '20260603-1335-a99' }
    const a100 = { as_of: asOf, attempt_id: '20260603-1335-a100' }
    expect(sortRunsByRecencyDesc([a99, a100]).map((e) => e.attempt_id)).toEqual([
      '20260603-1335-a100',
      '20260603-1335-a99',
    ])
    expect(sortRunsByRecencyDesc([a100, a99]).map((e) => e.attempt_id)).toEqual([
      '20260603-1335-a100',
      '20260603-1335-a99',
    ])
  })

  it('same as_of, same run_id: a01 sorts before a00 (bootstrap)', () => {
    const asOf = '2026-06-03T05:35:00Z'
    const out = sortRunsByRecencyDesc([
      { as_of: asOf, attempt_id: '20260603-1335-a00' },
      { as_of: asOf, attempt_id: '20260603-1335-a01' },
    ])
    expect(out.map((e) => e.attempt_id)).toEqual(['20260603-1335-a01', '20260603-1335-a00'])
  })

  it('same as_of, different run_id: keeps whole-id string order (sequence numbers not compared)', () => {
    const asOf = '2026-06-03T05:40:00Z'
    const out = sortRunsByRecencyDesc([
      { as_of: asOf, attempt_id: '20260603-1335-a05' },
      { as_of: asOf, attempt_id: '20260603-1340-a01' },
    ])
    expect(out.map((e) => e.attempt_id)).toEqual(['20260603-1340-a01', '20260603-1335-a05'])
  })

  it('same as_of: valid → invalid → missing buckets; missing as_of sorts last', () => {
    const asOf = '2026-06-03T05:35:00Z'
    const out = sortRunsByRecencyDesc([
      { as_of: asOf, attempt_id: '20260603-1335-a01', tag: 'valid' },
      { as_of: asOf, tag: 'no-attempt' },
      { as_of: asOf, attempt_id: 'garbage', tag: 'invalid' },
      { attempt_id: '20260604-1335-a01', tag: 'no-as_of' },
      { as_of: '2026-06-02T05:35:00Z', attempt_id: '20260602-1335-a01', tag: 'older' },
    ])
    expect(out.map((e) => e.tag)).toEqual(['valid', 'invalid', 'no-attempt', 'older', 'no-as_of'])
  })
})

describe('#1421 a99/a100 same as_of — downstream consumers', () => {
  const asOf = '2026-06-03T05:35:00Z'

  it('countConsecutiveL3OrWorse: a99=L3, a100=L0 → 0 (newest attempt recovered)', () => {
    expect(
      countConsecutiveL3OrWorse([
        { level: 'L0', as_of: asOf, attempt_id: '20260603-1335-a100' },
        { level: 'L3', as_of: asOf, attempt_id: '20260603-1335-a99' },
      ])
    ).toBe(0)
  })

  it('countConsecutiveL3OrWorse: a99=L0, a100=L3 → 1 (control)', () => {
    expect(
      countConsecutiveL3OrWorse([
        { level: 'L3', as_of: asOf, attempt_id: '20260603-1335-a100' },
        { level: 'L0', as_of: asOf, attempt_id: '20260603-1335-a99' },
      ])
    ).toBe(1)
  })

  it('collectRecentRunEntries / collectRecentRuns: first entry is a100', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'podcast-a100-'))
    try {
      const dir = path.join(tmp, 'docs', 'podcast')
      await mkdir(path.join(dir, '2026-06-03'), { recursive: true })
      const row = (seq, level) =>
        JSON.stringify({
          run_id: '20260603-1335',
          attempt_id: `20260603-1335-a${seq}`,
          as_of: asOf,
          level,
          verdict: 'REVISION',
          duration_s: 1,
        })
      await writeFile(
        path.join(dir, '2026-06-03', 'run.log.jsonl'),
        `${row('100', 'L0')}\n${row('99', 'L3')}\n`,
        'utf8'
      )
      const entries = await collectRecentRunEntries(dir, { limit: 5 })
      expect(entries.map((e) => e.attempt_id)).toEqual(['20260603-1335-a100', '20260603-1335-a99'])
      const summaries = await collectRecentRuns(dir, { limit: 5 })
      expect(summaries[0].attempt_id).toBe('20260603-1335-a100')
      expect(summaries[0].level).toBe('L0')
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })
})

// #1421 R2：每筆獨立算排序 key，comparator 只比 key；同 as_of 時 valid → invalid → missing。
describe('#1421 R2 per-entry sort key — consistent order', () => {
  const asOf = '2026-06-03T05:35:00Z'

  /** @param {any[]} arr */
  function* permutations(arr) {
    if (arr.length <= 1) {
      yield [...arr]
      return
    }
    for (let i = 0; i < arr.length; i += 1) {
      const rest = [...arr.slice(0, i), ...arr.slice(i + 1)]
      for (const tail of permutations(rest)) yield [arr[i], ...tail]
    }
  }

  /**
   * Capture the comparator sortRunsByRecencyDesc actually hands to Array#sort,
   * plus the elements it sorts (same index order as `items`).
   *
   * @param {any[]} items
   */
  function captureComparator(items) {
    const proto = /** @type {any} */ (Array.prototype)
    const orig = proto.sort
    /** @type {{ fn: (a: any, b: any) => number, elems: any[] } | null} */
    let captured = null
    proto.sort = function (/** @type {any} */ fn) {
      if (!captured) captured = { fn, elems: [...this] }
      return orig.call(this, fn)
    }
    try {
      sortRunsByRecencyDesc(items)
    } finally {
      proto.sort = orig
    }
    if (!captured) throw new Error('sort comparator not captured')
    return captured
  }

  // Codex R1 F1 反例：A/B 合法同 run_id，C 是 loader 會收的 invalid id。
  const A = { tag: 'A', level: 'L0', as_of: asOf, attempt_id: '20260603-1335-a100' }
  const B = { tag: 'B', level: 'L3', as_of: asOf, attempt_id: '20260603-1335-a99' }
  const C = { tag: 'C', level: 'L3', as_of: asOf, attempt_id: '20260603-1335-a50x' }

  it('A/B/C: all six input orders sort to [A, B, C]', () => {
    for (const perm of permutations([A, B, C])) {
      expect(sortRunsByRecencyDesc(perm).map((e) => e.tag)).toEqual(['A', 'B', 'C'])
    }
  })

  it('A/B/C: countConsecutiveL3OrWorse is 0 for all six input orders (valid a100=L0 leads the day)', () => {
    for (const perm of permutations([A, B, C])) {
      expect(countConsecutiveL3OrWorse(perm)).toBe(0)
    }
  })

  it('A/B/C: loader → collectRecentRuns gives [A, B, C] for every JSONL line order', async () => {
    for (const perm of permutations([A, B, C])) {
      const tmp = await mkdtemp(path.join(tmpdir(), 'podcast-abc-'))
      try {
        const dir = path.join(tmp, 'docs', 'podcast')
        await mkdir(path.join(dir, '2026-06-03'), { recursive: true })
        const lines = perm.map((e) =>
          JSON.stringify({
            run_id: '20260603-1335',
            attempt_id: e.attempt_id,
            as_of: e.as_of,
            level: e.level,
            verdict: 'REVISION',
            duration_s: 1,
          })
        )
        await writeFile(
          path.join(dir, '2026-06-03', 'run.log.jsonl'),
          `${lines.join('\n')}\n`,
          'utf8'
        )
        const all = await collectRecentRuns(dir, { limit: 5 })
        expect(all.map((r) => r.attempt_id)).toEqual([
          '20260603-1335-a100',
          '20260603-1335-a99',
          '20260603-1335-a50x',
        ])
        const first = await collectRecentRuns(dir, { limit: 1 })
        expect(first.map((r) => r.attempt_id)).toEqual(['20260603-1335-a100'])
        expect(await computeRecentL3Failures(dir)).toBe(0)
      } finally {
        await rm(tmp, { recursive: true, force: true })
      }
    }
  })

  it('compatibility: a digit-leading invalid id no longer sits between valid ids', () => {
    // 舊的整串字串序會是 1340-a01 > 1336-x > 1335-a01；新契約 invalid 一律排在 valid 後。
    const out = sortRunsByRecencyDesc([
      { as_of: asOf, attempt_id: '20260603-1335-a01' },
      { as_of: asOf, attempt_id: '20260603-1340-a01' },
      { as_of: asOf, attempt_id: '20260603-1336-x' },
    ])
    expect(out.map((e) => e.attempt_id)).toEqual([
      '20260603-1340-a01',
      '20260603-1335-a01',
      '20260603-1336-x',
    ])
  })

  it('equal sequence value, different padding: raw string breaks the tie (a01 before a001, a000 before a00)', () => {
    const ids = ['20260603-1335-a01', '20260603-1335-a001']
    for (const perm of permutations(ids)) {
      const out = sortRunsByRecencyDesc(perm.map((id) => ({ as_of: asOf, attempt_id: id })))
      expect(out.map((e) => e.attempt_id)).toEqual(['20260603-1335-a01', '20260603-1335-a001'])
    }
    const zeros = ['20260603-1335-a00', '20260603-1335-a000']
    for (const perm of permutations(zeros)) {
      const out = sortRunsByRecencyDesc(perm.map((id) => ({ as_of: asOf, attempt_id: id })))
      expect(out.map((e) => e.attempt_id)).toEqual(['20260603-1335-a000', '20260603-1335-a00'])
    }
  })

  it('sequence above Number.MAX_SAFE_INTEGER compares exactly (no Number/BigInt)', () => {
    const ids = [
      '20260603-1335-a9007199254740992',
      '20260603-1335-a09007199254740993',
      '20260603-1335-a9007199254740993',
    ]
    for (const perm of permutations(ids)) {
      const out = sortRunsByRecencyDesc(perm.map((id) => ({ as_of: asOf, attempt_id: id })))
      expect(out.map((e) => e.attempt_id)).toEqual([
        '20260603-1335-a9007199254740993',
        '20260603-1335-a09007199254740993',
        '20260603-1335-a9007199254740992',
      ])
    }
  })

  // 混合輸入：字面期望順序。三個 missing（缺欄、非字串、空字串）key 相同，彼此 tie。
  const MIXED_EXPECTED = [
    { tag: 'v-1340-a01', as_of: asOf, attempt_id: '20260603-1340-a01' },
    { tag: 'v-big993', as_of: asOf, attempt_id: '20260603-1335-a9007199254740993' },
    { tag: 'v-big0993', as_of: asOf, attempt_id: '20260603-1335-a09007199254740993' },
    { tag: 'v-big992', as_of: asOf, attempt_id: '20260603-1335-a9007199254740992' },
    { tag: 'v-a100', as_of: asOf, attempt_id: '20260603-1335-a100' },
    { tag: 'v-a99', as_of: asOf, attempt_id: '20260603-1335-a99' },
    { tag: 'v-a01', as_of: asOf, attempt_id: '20260603-1335-a01' },
    { tag: 'v-a001', as_of: asOf, attempt_id: '20260603-1335-a001' },
    { tag: 'v-a000', as_of: asOf, attempt_id: '20260603-1335-a000' },
    { tag: 'v-a00', as_of: asOf, attempt_id: '20260603-1335-a00' },
    { tag: 'inv-garbage', as_of: asOf, attempt_id: 'garbage' },
    { tag: 'inv-a50x', as_of: asOf, attempt_id: '20260603-1335-a50x' },
    { tag: 'inv-a', as_of: asOf, attempt_id: '20260603-1335-a' },
    { tag: 'm-absent', cls: 'missing', as_of: asOf },
    { tag: 'm-number', cls: 'missing', as_of: asOf, attempt_id: 42 },
    { tag: 'm-empty', cls: 'missing', as_of: asOf, attempt_id: '' },
    { tag: 'older', as_of: '2026-06-02T05:35:00Z', attempt_id: '20260602-1335-a999' },
  ]
  /** @param {any} e */
  const cls = (e) => e.cls ?? e.tag
  /** @param {any[]} items */
  const expectedFor = (items) => MIXED_EXPECTED.filter((e) => items.includes(e)).map(cls)

  it('mixed set: comparator is antisymmetric and transitive over all pairs and triples', () => {
    const { fn, elems } = captureComparator(MIXED_EXPECTED)
    const n = elems.length
    const s = (/** @type {number} */ i, /** @type {number} */ j) =>
      Math.sign(fn(elems[i], elems[j]))
    let antisymmetryViolations = 0
    let transitivityViolations = 0
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) {
        if (s(i, j) !== -s(j, i)) antisymmetryViolations += 1
        for (let k = 0; k < n; k += 1) {
          if (s(i, j) <= 0 && s(j, k) <= 0 && s(i, k) > 0) transitivityViolations += 1
        }
      }
    }
    expect(antisymmetryViolations).toBe(0)
    expect(transitivityViolations).toBe(0)
  })

  it('mixed set: every pair and triple sorts to the literal order under every input order', () => {
    const n = MIXED_EXPECTED.length
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const pair = [MIXED_EXPECTED[i], MIXED_EXPECTED[j]]
        for (const perm of permutations(pair)) {
          expect(sortRunsByRecencyDesc(perm).map(cls)).toEqual(expectedFor(pair))
        }
        for (let k = j + 1; k < n; k += 1) {
          const triple = [MIXED_EXPECTED[i], MIXED_EXPECTED[j], MIXED_EXPECTED[k]]
          for (const perm of permutations(triple)) {
            expect(sortRunsByRecencyDesc(perm).map(cls)).toEqual(expectedFor(triple))
          }
        }
      }
    }
  })

  it('mixed subset of 8: all 40320 input orders give one output, equal to the literal order', () => {
    const tags = [
      'inv-garbage',
      'inv-a50x',
      'v-a100',
      'v-a99',
      'v-a01',
      'v-a001',
      'v-big992',
      'm-absent',
    ]
    const subset = MIXED_EXPECTED.filter((e) => tags.includes(e.tag))
    const outputs = new Set()
    for (const perm of permutations(subset)) {
      outputs.add(sortRunsByRecencyDesc(perm).map(cls).join(','))
    }
    expect([...outputs]).toEqual([
      'v-big992,v-a100,v-a99,v-a01,v-a001,inv-garbage,inv-a50x,missing',
    ])
  })

  it('full mixed set: reversed and rotated inputs give the literal order; tied missing keep input order', () => {
    const literal = [
      'v-1340-a01',
      'v-big993',
      'v-big0993',
      'v-big992',
      'v-a100',
      'v-a99',
      'v-a01',
      'v-a001',
      'v-a000',
      'v-a00',
      'inv-garbage',
      'inv-a50x',
      'inv-a',
      'missing',
      'missing',
      'missing',
      'older',
    ]
    const n = MIXED_EXPECTED.length
    for (const base of [MIXED_EXPECTED, [...MIXED_EXPECTED].reverse()]) {
      for (let r = 0; r < n; r += 1) {
        const input = [...base.slice(r), ...base.slice(0, r)]
        const out = sortRunsByRecencyDesc(input)
        expect(out.map(cls)).toEqual(literal)
        const missingIn = input.filter((e) => e.cls === 'missing').map((e) => e.tag)
        const missingOut = out.filter((e) => e.cls === 'missing').map((e) => e.tag)
        expect(missingOut).toEqual(missingIn)
      }
    }
  })
})

describe('collectRecentRunEntries + collectRecentRuns (cross-day View 2 fix)', () => {
  it('aggregates across day dirs, newest first, limited — full entries keep version/quality_gate', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'podcast-recent-'))
    try {
      const dir = path.join(tmp, 'docs', 'podcast')
      // Monday run
      await mkdir(path.join(dir, '2026-06-01'), { recursive: true })
      await writeFile(
        path.join(dir, '2026-06-01', 'run.log.jsonl'),
        JSON.stringify({
          run_id: '20260601-1640',
          attempt_id: '20260601-1640-a01',
          as_of: '2026-06-01T08:40:00Z',
          level: 'L0',
          verdict: 'ADOPTED',
          duration_s: 5,
          version: 'V1',
          quality_gate: { passed: true, gates_failed: [] },
        }) + '\n',
        'utf8'
      )
      // Wednesday run
      await mkdir(path.join(dir, '2026-06-03'), { recursive: true })
      await writeFile(
        path.join(dir, '2026-06-03', 'run.log.jsonl'),
        JSON.stringify({
          run_id: '20260603-1335',
          attempt_id: '20260603-1335-a01',
          as_of: '2026-06-03T05:35:00Z',
          level: 'L4',
          verdict: 'REVISION',
          duration_s: 9,
          version: 'V2',
          quality_gate: { passed: false, gates_failed: ['freshness'] },
        }) + '\n',
        'utf8'
      )
      const entries = await collectRecentRunEntries(dir, { limit: 5 })
      expect(entries).toHaveLength(2)
      // Cross-day: this is exactly what the old per-day-only View 2 could NOT show.
      expect(entries[0].attempt_id).toBe('20260603-1335-a01') // Wed first
      expect(entries[1].attempt_id).toBe('20260601-1640-a01') // Mon second
      expect(entries[0].quality_gate.passed).toBe(false) // full entry preserved

      const summaries = await collectRecentRuns(dir, { limit: 5 })
      expect(summaries[0]).toEqual({
        run_id: '20260603-1335',
        attempt_id: '20260603-1335-a01',
        level: 'L4',
        verdict: 'REVISION',
        duration_s: 9,
        as_of: '2026-06-03T05:35:00Z',
      })
      expect(summaries[0].quality_gate).toBeUndefined() // compact shape
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('missing podcast dir → empty (no throw)', async () => {
    expect(await collectRecentRunEntries('/no/such/dir')).toEqual([])
    expect(await collectRecentRuns('/no/such/dir')).toEqual([])
  })

  it('edge cases: empty dir, malformed lines skipped, >5 truncated newest-first', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'podcast-edge-'))
    try {
      const dir = path.join(tmp, 'docs', 'podcast')
      // Empty podcast dir (exists, no day dirs)
      await mkdir(dir, { recursive: true })
      expect(await collectRecentRuns(dir)).toEqual([])

      // One day dir with 7 entries, two of them malformed JSON lines.
      await mkdir(path.join(dir, '2026-06-03'), { recursive: true })
      const lines = []
      for (let i = 1; i <= 7; i++) {
        lines.push(
          JSON.stringify({
            run_id: '20260603-1335',
            attempt_id: `20260603-1335-a${String(i).padStart(2, '0')}`,
            as_of: `2026-06-03T0${i}:00:00Z`,
            level: 'L0',
            verdict: 'ADOPTED',
            duration_s: i,
          })
        )
      }
      lines.splice(2, 0, 'not-json-garbage')
      lines.push('{ broken')
      await writeFile(
        path.join(dir, '2026-06-03', 'run.log.jsonl'),
        lines.join('\n') + '\n',
        'utf8'
      )

      const out = await collectRecentRuns(dir, { limit: 5 })
      expect(out).toHaveLength(5) // truncated to 5
      expect(out[0].attempt_id).toBe('20260603-1335-a07') // newest (highest as_of) first
      expect(out[4].attempt_id).toBe('20260603-1335-a03') // malformed lines skipped, not counted
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })
})
