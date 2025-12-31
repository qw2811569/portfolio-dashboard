import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'
import {
  computeValuationRulers,
  projectRulerPosition,
  resolveMultipleWindow,
} from '../../src/lib/valuationRulers.js'
import * as rulers from '../../src/lib/valuationRulers.js'
import { percentile } from '../../src/lib/valuationEngine.js'

const asOf = '2026-09-16'
const meta = (date = asOf, period = '2026Q2') => ({
  source: 'synthetic-qualified-fixture',
  asOf: date,
  period,
  latestAnnouncedPeriod: period,
  announcedAt: date,
  verified: true,
})
const datum = (value, date = asOf) => ({ ...meta(date), value })
const quarters = ['2025Q3', '2025Q4', '2026Q1', '2026Q2']
const eps = (value = 10) => ({
  ...datum(value),
  basis: 'actual-ttm',
  quarters: quarters.map((quarter) => ({ ...datum(value / 4), period: quarter, quarter })),
})
const days = (n = 240) =>
  Array.from({ length: n }, (_, i) => new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10))
const history = (n = 240, value = 10) => ({
  provenance: meta(),
  coverageComplete: true,
  rows: days(n).map((date) => ({ ...datum(value, date), date })),
})
const months = Array.from(
  { length: 12 },
  (_, i) => `${i < 4 ? 2025 : 2026}-${String(((i + 8) % 12) + 1).padStart(2, '0')}`
)
const input = () => ({
  requestedAsOf: asOf,
  resolvedAsOf: asOf,
  identity: {
    market: 'TWSE',
    code: 'fixture',
    kind: 'stock',
    industryCode: datum('20'),
    listingDate: datum('2001-01-01'),
  },
  officialPe: datum(60),
  fundamentals: {
    eps: eps(),
    bookValue: datum(8),
    revenuePerShare: {
      ...datum(50),
      period: '2026-08',
      latestAnnouncedPeriod: '2026-08',
      months: [...months],
      unitsMatched: true,
      currency: 'TWD',
      priceBasis: 'unadjusted',
      sharesBasis: 'unadjusted',
    },
  },
  histories: { PE: history(), PB: history(240, 2), PS: history(240, 3) },
  currentPrice: datum(100),
})
const peers = (n = 3, ruler = 'PE') => ({
  registry: { ...meta(), version: 'synthetic-v1', hash: 'synthetic-hash' },
  complete: true,
  rows: Array.from({ length: n }, (_, i) => ({
    market: 'TWSE',
    code: `peer${i}`,
    ruler,
    multiple: datum(10 + i),
  })),
})
const forward = () => ({
  modelId: 'synthetic-model',
  version: 'v1',
  qualified: true,
  stressQualified: true,
  eps: {
    ...datum(12),
    period: '2026Q3-2027Q2',
    basis: 'forecast-4q',
    quarters: ['2026Q3', '2026Q4', '2027Q1', '2027Q2'],
  },
  pe: { ...datum(15), period: '2026Q3-2027Q2' },
})
const result = (change) => {
  const i = input()
  change?.(i)
  return computeValuationRulers(i)
}

const monthlyDatum = (value, end = '2026-08') => ({
  ...datum(value),
  period: end,
  latestAnnouncedPeriod: end,
  months: Array.from({ length: 12 }, (_, i) => {
    const date = new Date(`${end}-01T00:00:00Z`)
    date.setUTCMonth(date.getUTCMonth() - 11 + i)
    return date.toISOString().slice(0, 7)
  }),
})

const identityTable = [
  ['TWSE', '3231', ['TWSE', 'twse', 'TSE', 'tse', 'LISTED', 'listed', '上市']],
  ['TWSE', '0050', ['TWSE', 'twse', 'TSE', 'tse', 'LISTED', 'listed', '上市']],
  ['TWSE', '050123', ['TWSE', 'twse', 'TSE', 'tse', 'LISTED', 'listed', '上市']],
  ['TWSE', '00631L', ['TWSE', 'twse', 'TSE', 'tse', 'LISTED', 'listed', '上市']],
  ['TPEx', '8069', ['TPEx', 'TPEX', 'tpex', 'OTC', 'otc', 'TWO', 'two', '上櫃']],
  ['TPEx', '00679B', ['TPEx', 'TPEX', 'tpex', 'OTC', 'otc', 'TWO', 'two', '上櫃']],
]
const spellings = (code, markets) =>
  markets.flatMap((market) => [
    [market, code],
    [` ${market.toLowerCase()} `, ` ${code.toLowerCase()} `],
    [`　${market.toUpperCase()}　`, `　${code.toLowerCase()}　`],
    [` \t${market}　`, `　${code}\n `],
  ])

describe('Claude R3 FIX3 identity regressions', () => {
  it.each(identityTable)(
    '%s:%s has one key for every supported spelling',
    (market, code, aliases) => {
      // Each call normalizes only its two inputs; there is no state shared between spellings.
      for (const spelling of spellings(code, aliases)) {
        expect(rulers.canonicalSecurityId(...spelling), JSON.stringify(spelling)).toEqual({
          key: code,
          market,
        })
      }
    }
  )
  it('distinct codes never collide; board transfer retains identity, leading zeros and suffixes', () => {
    const ids = [
      '0050',
      '50',
      '000050',
      '050123',
      '50123',
      '00631L',
      '00631',
      '00631R',
      '00679B',
      '3231',
    ]
    const keys = ['TWSE', 'TPEx'].flatMap((market) =>
      ids.map((code) => rulers.canonicalSecurityId(market, code)?.key)
    )
    expect(keys.every((key) => key != null)).toBe(true)
    expect(new Set(keys).size).toBe(ids.length)
    expect(keys.slice(0, ids.length)).toEqual(keys.slice(ids.length))
  })
  it('G1 padded self is excluded before arithmetic', () => {
    const i = input()
    i.identity.code = '3231'
    i.peers = peers()
    i.peers.rows.push({ market: 'TWSE', code: '　3231 ', ruler: 'PE', multiple: datum(99) })
    const r = computeValuationRulers(i)
    expect(r.stations.status).toBe('ok')
    expect(r.peer).toMatchObject({ status: 'ok', validCount: 3, multiple: 11 })
  })
  it.each(identityTable)(
    'G1 excludes %s:%s in both evaluated and peer spelling positions',
    (market, code, aliases) => {
      for (const variant of spellings(code, aliases))
        for (const reverse of [false, true]) {
          const i = input()
          const self = reverse ? variant : [market, code]
          const row = reverse ? [market, code] : variant
          i.identity.market = self[0]
          i.identity.code = self[1]
          i.peers = peers()
          i.peers.rows.push({ market: row[0], code: row[1], ruler: 'PE', multiple: datum(99) })
          const r = computeValuationRulers(i)
          expect(r.stations.status).toBe('ok')
          expect(r.peer).toMatchObject({
            status: 'ok',
            validCount: 3,
            multiple: 11,
            members: ['PEER0', 'PEER1', 'PEER2'],
          })
        }
    }
  )
  it.each(identityTable)(
    'G1 deduplicates %s:%s spellings and detects conflicting values in both orders',
    (market, code, aliases) => {
      for (const variant of spellings(code, aliases))
        for (const conflicting of [false, true])
          for (const reverse of [false, true]) {
            const i = input()
            i.peers = peers()
            i.peers.rows[0] = { ...i.peers.rows[0], market, code }
            const duplicate = {
              market: variant[0],
              code: variant[1],
              ruler: 'PE',
              multiple: datum(conflicting ? 99 : 10),
            }
            i.peers.rows = reverse ? [duplicate, ...i.peers.rows] : [...i.peers.rows, duplicate]
            const r = computeValuationRulers(i)
            expect(r.stations.status).toBe('ok')
            expect(r.peer).toMatchObject(
              conflicting
                ? { status: 'conflict', reason: 'source-conflict' }
                : {
                    status: 'ok',
                    validCount: 3,
                    multiple: 11,
                    members: [code, 'PEER1', 'PEER2'],
                  }
            )
          }
    }
  )
  it.each([
    undefined,
    null,
    3231,
    {},
    [],
    '',
    '　 ',
    '32 31',
    '32　31',
    'peer-0',
    'TWSE:3231',
    '３２３１',
    '00631ℓ',
    '00631ı',
    '00631ſ',
    '00631ß',
  ])('G1 invalid code %j fails locally at either identity boundary', (code) => {
    expect(rulers.canonicalSecurityId('TWSE', code)).toBeNull()
    for (const self of [true, false]) {
      const i = input()
      i.peers = peers()
      if (self) i.identity.code = code
      else i.peers.rows[0].code = code
      const r = computeValuationRulers(i)
      expect(r.stations.status).toBe('ok')
      expect(r.peer).toMatchObject({
        status: 'incomplete',
        reason: 'peer-data-unavailable',
        members: [],
        validCount: null,
      })
    }
  })
  it.each(['lısted', 'liſted', 'ＴＷＳＥ', 'ＴＰＥＸ', 'TW SE', '上市x', 'NASDAQ', 'auto'])(
    'G1 invalid market %s cannot enter through Unicode uppercase',
    (market) => {
      expect(rulers.canonicalSecurityId(market, '3231')).toBeNull()
      for (const self of [true, false]) {
        const i = input()
        i.peers = peers()
        if (self) i.identity.market = market
        else i.peers.rows[0].market = market
        const r = computeValuationRulers(i)
        expect(r.stations.status).toBe('ok')
        expect(r.peer).toMatchObject({ status: 'incomplete', reason: 'peer-data-unavailable' })
      }
    }
  )
  it('Y16 ignores even structurally invalid self multiples and self duplicate conflicts', () => {
    for (const multiple of [null, undefined, 'bad', datum(99), datum('garbled')]) {
      const i = input()
      i.peers = peers()
      i.peers.rows.push(
        { market: i.identity.market, code: i.identity.code, ruler: 'PE', multiple: datum(10) },
        { market: ' tse ', code: '　fixture ', ruler: 'PE', multiple }
      )
      expect(computeValuationRulers(i).peer).toMatchObject({
        status: 'ok',
        validCount: 3,
        multiple: 11,
      })
    }
  })
  it('Q2 malformed rows and missing multiple only close the peer section', () => {
    for (const row of [
      null,
      undefined,
      [],
      {},
      { market: 'TWSE', code: '3231', ruler: 'PE', multiple: null },
      { market: 'TWSE', code: '3231', ruler: 'PE', multiple: 'bad' },
    ]) {
      const i = input()
      i.peers = peers()
      i.peers.rows.push(row)
      const r = computeValuationRulers(i)
      expect(r.stations.status).toBe('ok')
      expect(r.peer).toMatchObject({ status: 'incomplete', reason: 'peer-data-unavailable' })
    }
  })
  it('the engine reads raw market/code only at its two canonical boundaries', () => {
    const source = readFileSync(resolve('src/lib/valuationRulers.js'), 'utf8')
    const rawReads = source
      .split('\n')
      .filter((line) => /(?:input\.identity|row)\.(?:market|code)\b/.test(line))
      .map((line) => line.trim())
    expect(rawReads).toEqual([
      'const self = canonicalSecurityId(input.identity.market, input.identity.code)',
      'const identity = canonicalSecurityId(row.market, row.code)',
    ])
    expect(source.match(/function canonicalSecurityId\(/g)).toHaveLength(1)
    expect(source).toContain('return { key: canonicalCode, market: canonicalMarket }')
    expect(source).not.toMatch(/\$\{[^}]*\}:\$\{[^}]*\}/)
    expect(source).not.toMatch(/\[\s*['"](?:market|code)['"]\s*\]/)
    expect(source).not.toMatch(/(?:const|let|var)\s*\{[^}]*\b(?:market|code)\b/)
  })
})

describe('Claude R4 FIX4 code identity and market attributes', () => {
  it('G3 TWSE:6446 and TPEx:6446 are the same identity with different attributes', () => {
    const listed = rulers.canonicalSecurityId(' TWSE ', ' 6446 ')
    const otc = rulers.canonicalSecurityId(' otc ', '　6446　')
    expect(listed).toEqual({ key: '6446', market: 'TWSE' })
    expect(otc).toEqual({ key: '6446', market: 'TPEx' })
    expect(listed.key).toBe(otc.key)
  })
  it.each([
    ['TWSE', 'TPEx'],
    ['TPEx', 'TWSE'],
    ['上市', ' otc '],
    [' two ', 'listed'],
  ])('G3 / Z21 self %s listed under %s closes peers before exclusion', (market, oldMarket) => {
    for (const reverse of [false, true])
      for (const multiple of [datum(99), datum('garbled'), null]) {
        const i = input()
        i.identity.market = market
        i.identity.code = '6446'
        i.peers = peers()
        i.peers.rows.push({ market: oldMarket, code: '　6446 ', ruler: 'PE', multiple })
        if (reverse) i.peers.rows.reverse()
        const r = computeValuationRulers(i)
        expect(r.stations).toEqual(computeValuationRulers(input()).stations)
        expect(r.peer).toMatchObject({
          status: 'incomplete',
          reason: 'market-conflict',
          validCount: null,
          members: [],
          multiple: null,
          value: null,
          inputs: [],
        })
      }
  })
  it.each([
    ['TPEx', 'TWSE', 14],
    ['TPEx', 'TWSE', 30],
    ['TWSE', 'TPEx', 14],
    ['TWSE', 'TPEx', 30],
  ])('G3 peer 6472 on %s and %s (duplicate %s) closes in both orders', (a, b, value) => {
    const i = input()
    i.peers = peers()
    i.peers.rows.push(
      { market: a, code: '6472', ruler: 'PE', multiple: datum(14) },
      { market: b, code: ' 6472　', ruler: 'PE', multiple: datum(value) }
    )
    const rows = i.peers.rows
    const results = [rows, [...rows].reverse()].map((ordered) => {
      i.peers.rows = ordered
      return computeValuationRulers(i)
    })
    for (const r of results) {
      expect(r.stations.status).toBe('ok')
      expect(r.peer).toMatchObject({
        status: 'incomplete',
        reason: 'market-conflict',
        validCount: null,
        multiple: null,
        value: null,
        members: [],
      })
    }
    expect(results[0].peer).toEqual(results[1].peer)
  })
  it.each(['same', 'other-ruler', 'other-day', 'unverified', 'missing-multiple'])(
    'G3 every registry identity participates in market consistency: %s',
    (scope) => {
      const i = input()
      i.peers = peers()
      const row = { ...i.peers.rows[0], market: 'TPEx', multiple: datum(10) }
      if (scope === 'other-ruler') row.ruler = 'PB'
      if (scope === 'other-day') row.multiple.asOf = '2026-09-15'
      if (scope === 'unverified') row.multiple.verified = false
      if (scope === 'missing-multiple') row.multiple.value = '-'
      i.peers.rows.push(row)
      for (const rows of [i.peers.rows, [...i.peers.rows].reverse()]) {
        i.peers.rows = rows
        const r = computeValuationRulers(i)
        expect(r.stations.status).toBe('ok')
        expect(r.peer).toMatchObject({ status: 'incomplete', reason: 'market-conflict' })
      }
    }
  )
  it('G3 board conflict precedes value conflict and anomaly, independent of row order', () => {
    const i = input()
    i.peers = peers()
    i.peers.rows.push(
      { ...i.peers.rows[0], market: 'TPEx' },
      { ...i.peers.rows[1], multiple: datum(99) },
      { market: 'TWSE', code: 'noise', ruler: 'PE', multiple: datum('garbled') }
    )
    const rows = i.peers.rows
    const results = [rows, [...rows].reverse()].map((ordered) => {
      i.peers.rows = ordered
      return computeValuationRulers(i)
    })
    expect(results[0].peer).toMatchObject({ status: 'incomplete', reason: 'market-conflict' })
    expect(results[0].peer).toEqual(results[1].peer)
    expect(results.every((r) => r.stations.status === 'ok')).toBe(true)
  })
  it('G3 invalid identity or structure still closes peers in either conflict order', () => {
    for (const invalid of [
      null,
      { market: 'auto', code: 'invalid' },
      { market: 'TWSE', code: 6446 },
    ]) {
      const i = input()
      i.peers = peers()
      i.peers.rows.push({ ...i.peers.rows[0], market: 'TPEx' }, invalid)
      const rows = i.peers.rows
      const results = [rows, [...rows].reverse()].map((ordered) => {
        i.peers.rows = ordered
        return computeValuationRulers(i)
      })
      expect(results[0].peer).toMatchObject({
        status: 'incomplete',
        reason: 'peer-data-unavailable',
      })
      expect(results[0].peer).toEqual(results[1].peer)
      expect(results.every((r) => r.stations.status === 'ok')).toBe(true)
    }
  })
  it.each([
    ['TWSE', ' tse '],
    ['TPEx', ' OTC '],
  ])('G3 same-market aliases for %s and %s dedupe without market conflict', (market, alias) => {
    const i = input()
    i.peers = peers()
    i.peers.rows[0] = { ...i.peers.rows[0], market, code: '6446' }
    i.peers.rows.push({ ...i.peers.rows[0], market: alias, code: '　6446 ' })
    const r = computeValuationRulers(i)
    expect(r.stations.status).toBe('ok')
    expect(r.peer).toMatchObject({
      status: 'ok',
      validCount: 3,
      multiple: 11,
      members: ['6446', 'PEER1', 'PEER2'],
    })
  })
  it.each([undefined, null, {}, 3, 'abc'])(
    'G4 / Z18 non-array rows %j close only peers and preserve stations',
    (rows) => {
      const i = input()
      i.peers = peers()
      i.peers.rows = rows
      const r = computeValuationRulers(i)
      expect(r.stations).toEqual(computeValuationRulers(input()).stations)
      expect(r.peer).toMatchObject({
        status: 'incomplete',
        reason: 'peer-data-unavailable',
        validCount: null,
        members: [],
        multiple: null,
        value: null,
      })
    }
  )
  it('G4 an empty array has known zero peers, distinct from an invalid container', () => {
    const i = input()
    i.peers = peers(0)
    const r = computeValuationRulers(i)
    expect(r.stations.status).toBe('ok')
    expect(r.peer).toMatchObject({
      status: 'incomplete',
      reason: 'insufficient-peers',
      validCount: 0,
      members: [],
    })
  })
})

describe('Claude R3 FIX3 priority regressions', () => {
  it('Y14 source-conflict precedes source-anomaly in both orders', () => {
    const i = input()
    i.peers = peers(4)
    i.peers.rows[0].multiple.value = 'garbled'
    const conflicting = { ...i.peers.rows[1], multiple: datum(99) }
    const rows = [...i.peers.rows, conflicting]
    const results = [rows, [...rows].reverse()].map((ordered) => {
      i.peers.rows = ordered
      return computeValuationRulers(i)
    })
    for (const r of results) {
      expect(r.stations.status).toBe('ok')
      expect(r.peer).toMatchObject({ status: 'conflict', reason: 'source-conflict' })
    }
    expect(results[0].peer).toEqual(results[1].peer)
  })
  it('Y16 excludes malformed self multiples before anomaly checks', () => {
    const i = input()
    i.peers = peers()
    i.peers.rows.push({
      market: 'TWSE',
      code: i.identity.code,
      ruler: 'PE',
      multiple: datum('garbled'),
    })
    expect(computeValuationRulers(i).peer).toMatchObject({
      status: 'ok',
      validCount: 3,
      multiple: 11,
    })
  })
  it.each([' - ', '　-　'])(
    'Y17 treats padded history sentinel %j as normal missing data',
    (value) => {
      const h = history(241)
      h.rows[120].value = value
      expect(resolveMultipleWindow(h, asOf)).toMatchObject({
        status: 'ok',
        sampleSize: 240,
        excluded: { invalid: 1, anomaly: 0 },
      })
    }
  )
  it.each([' - ', '　-　'])(
    'Y17 treats padded peer sentinel %j as normal missing data',
    (value) => {
      const i = input()
      i.peers = peers(4)
      i.peers.rows[0].multiple.value = value
      expect(computeValuationRulers(i).peer).toMatchObject({
        status: 'ok',
        validCount: 3,
        multiple: 12,
      })
    }
  )
})

describe('Claude R2 FIX2 regressions', () => {
  it.each([undefined, null, 17, {}, '', 'auto', 'NASDAQ'])(
    'F6 rejects invalid peer market %j locally without hiding stations',
    (market) => {
      const i = input()
      i.peers = peers(4)
      i.peers.rows[0].market = market
      const r = computeValuationRulers(i)
      expect(r.stations.status).toBe('ok')
      expect(r.peer).toMatchObject({
        status: 'incomplete',
        reason: 'peer-data-unavailable',
        value: null,
        validCount: null,
      })
    }
  )
  it.each([undefined, null, 17, {}, '', 'auto', 'NASDAQ'])(
    'F6 rejects invalid evaluated market %j locally without hiding stations',
    (market) => {
      const i = input()
      i.identity.market = market
      i.peers = peers(4)
      const r = computeValuationRulers(i)
      expect(r.stations.status).toBe('ok')
      expect(r.peer).toMatchObject({ status: 'incomplete', reason: 'peer-data-unavailable' })
    }
  )
  it('F6 accepts trimmed canonical markets and still excludes self', () => {
    const i = input()
    i.identity.market = ' tPeX '
    i.peers = peers(4)
    i.peers.rows[0] = { ...i.peers.rows[0], market: ' TPEX ', code: i.identity.code }
    i.peers.rows[1].market = ' twse '
    expect(computeValuationRulers(i).peer).toMatchObject({ status: 'ok', validCount: 3 })
  })
  it.each([
    ['verified', false],
    ['source', null],
    ['announcedAt', '2026-09-17'],
  ])('F7a rejects duplicate availability mismatch from %s in both orders', (field, value) => {
    const i = input()
    i.peers = peers(4)
    const duplicate = {
      ...i.peers.rows[0],
      multiple: { ...i.peers.rows[0].multiple, [field]: value },
    }
    const outcomes = [false, true].map((first) => {
      const rows = i.peers.rows
      i.peers.rows = first ? [duplicate, ...rows] : [...rows, duplicate]
      const r = computeValuationRulers(i)
      i.peers.rows = rows
      expect(r.stations.status).toBe('ok')
      return r.peer
    })
    outcomes.forEach((p) =>
      expect(p).toMatchObject({ status: 'conflict', reason: 'source-conflict' })
    )
    expect(outcomes[0]).toEqual(outcomes[1])
  })
  it('F7a deduplicates equal usable values despite different qualified provenance', () => {
    const i = input()
    i.peers = peers(4)
    const duplicate = {
      ...i.peers.rows[0],
      multiple: {
        ...i.peers.rows[0].multiple,
        value: '10.00',
        source: 'other-qualified-source',
        announcedAt: null,
      },
    }
    for (const first of [false, true]) {
      const rows = i.peers.rows
      i.peers.rows = first ? [duplicate, ...rows] : [...rows, duplicate]
      expect(computeValuationRulers(i).peer).toMatchObject({
        status: 'ok',
        validCount: 4,
        multiple: 11.5,
      })
      i.peers.rows = rows
    }
  })
  it.each(['garbled', '－', '--', '1,23.00'])(
    'F7b isolates qualified malformed peer %s without hiding stations',
    (value) => {
      const r = result((i) => {
        i.peers = peers(4)
        i.peers.rows[0].multiple.value = value
      })
      expect(r.stations.status).toBe('ok')
      expect(r.peer).toMatchObject({ status: 'incomplete', reason: 'source-anomaly', value: null })
    }
  )
  it.each(['-', '', '0.00', 0, -1])('F7b keeps normal exclusion for %j', (value) => {
    const r = result((i) => {
      i.peers = peers(4)
      i.peers.rows[0].multiple.value = value
    })
    expect(r.peer).toMatchObject({ status: 'ok', validCount: 3, multiple: 12 })
  })
  it.each(['unverified', 'other-day', 'other-ruler'])(
    'F7b does not quarantine malformed peers outside qualified scope: %s',
    (scope) => {
      const r = result((i) => {
        i.peers = peers(4)
        const p = i.peers.rows[0]
        p.multiple.value = 'garbled'
        if (scope === 'unverified') p.multiple.verified = false
        if (scope === 'other-day') p.multiple.asOf = '2026-09-15'
        if (scope === 'other-ruler') p.ruler = 'PB'
      })
      expect(r.peer).toMatchObject({ status: 'ok', validCount: 3 })
    }
  )
  it('F7b a sentinel duplicate cannot hide a malformed qualified row in either order', () => {
    const i = input()
    i.peers = peers(4)
    i.peers.rows[0].multiple.value = 'garbled'
    const duplicate = { ...i.peers.rows[0], multiple: datum('-') }
    for (const first of [false, true]) {
      const rows = i.peers.rows
      i.peers.rows = first ? [duplicate, ...rows] : [...rows, duplicate]
      expect(computeValuationRulers(i).peer).toMatchObject({
        status: 'incomplete',
        reason: 'source-anomaly',
      })
      i.peers.rows = rows
    }
  })
  it('F8 blocks growth claiming August when its twelve months end in July', () => {
    const r = result((i) => {
      i.officialPe = datum('-')
      i.revenueGrowth = {
        ...monthlyDatum(0.3, '2026-07'),
        period: '2026-08',
        latestAnnouncedPeriod: '2026-08',
      }
    })
    expect(r.selection).toMatchObject({
      status: 'incomplete',
      reason: 'revenue-growth-unavailable',
    })
    expect(r.stations.status).toBe('incomplete')
  })
  it('F8 blocks PS denominator claiming August when its twelve months end in July', () => {
    const r = result((i) => {
      i.officialPe = datum('-')
      i.revenueGrowth = monthlyDatum(0.3)
      i.fundamentals.revenuePerShare = {
        ...i.fundamentals.revenuePerShare,
        ...monthlyDatum(50, '2026-07'),
        period: '2026-08',
        latestAnnouncedPeriod: '2026-08',
      }
    })
    expect(r.selection).toMatchObject({ status: 'ok', ruler: 'PS' })
    expect(r.stations).toMatchObject({ status: 'incomplete', reason: 'fundamental-unavailable' })
  })
})

describe('Claude R1 FIX1 regressions', () => {
  const raw = JSON.parse(
    readFileSync(
      resolve('tests/fixtures/valuation-rulers/wistron/bwibbu_d-20260916-all.json'),
      'utf8'
    )
  )
  const rawPe = (code) =>
    raw.data.find((row) => row[raw.fields.indexOf('證券代號')] === code)[
      raw.fields.indexOf('本益比')
    ]

  it('F1 retains the sealed official thousands string in the historical window', () => {
    expect(rawPe('1516')).toBe('1,450.00')
    const h = history(241)
    h.rows[120].value = rawPe('1516')
    const w = resolveMultipleWindow(h, asOf)
    expect(w).toMatchObject({
      status: 'ok',
      sampleSize: 240,
      startDate: days(241)[1],
      excluded: { invalid: 0 },
    })
    expect(w.values).toContain(1450)
  })
  it('F1 includes the sealed official thousands string in peer arithmetic', () => {
    expect(rawPe('6477')).toBe('1,131.67')
    const r = result((i) => {
      i.peers = peers()
      i.peers.rows[2].multiple.value = rawPe('6477')
    })
    expect(r.peer).toMatchObject({ status: 'ok', validCount: 3 })
    expect(r.peer.multiple).toBeCloseTo((10 + 11 + 1131.67) / 3, 12)
  })
  it('F1 selects PS for the sealed official thousands PE above 60', () => {
    expect(rawPe('6830')).toBe('2,116.00')
    expect(
      result((i) => {
        i.officialPe.value = rawPe('6830')
        i.revenueGrowth = monthlyDatum(0.3)
      }).selection.ruler
    ).toBe('PS')
  })
  it.each(['garbled', '14,50.00', '1,00', 'NaN'])(
    'F1 malformed %s occupies its date and cannot extend the window',
    (value) => {
      const h = history(241)
      h.rows[120].value = value
      const w = resolveMultipleWindow(h, asOf)
      expect(w).toMatchObject({
        status: 'incomplete',
        reason: 'source-anomaly',
        sampleSize: 239,
        startDate: days(241)[1],
        excluded: { anomaly: 1, invalid: 0 },
      })
      expect(w.dates).not.toContain(days(241)[0])
      expect(w.multiples).toBeNull()
    }
  )
  it('F2 rejects old consecutive EPS quarters', () => {
    expect(
      result((i) => {
        const old = ['2023Q1', '2023Q2', '2023Q3', '2023Q4']
        i.fundamentals.eps = {
          ...eps(),
          period: '2023Q4',
          latestAnnouncedPeriod: '2023Q4',
          quarters: old.map((quarter) => ({ ...datum(2.5), period: quarter, quarter })),
        }
      }).selection.reason
    ).toBe('eps-unavailable')
  })
  it.each(['2023Q4', '2025Q4'])(
    'F2 rejects stale PB %s in both direct and derived inputs',
    (period) => {
      for (const derived of [false, true]) {
        const r = result((i) => {
          i.identity.industryCode.value = 17
          i.fundamentals.bookValue = { ...datum(8), period, latestAnnouncedPeriod: period }
          if (derived) {
            delete i.fundamentals.bookValue
            i.fundamentals.bookValueDerivation = {
              price: datum(100),
              pbr: { ...datum(2), period, latestAnnouncedPeriod: period, roundingDigits: 2 },
              priceBasis: 'u',
              pbrPriceBasis: 'u',
            }
          }
        })
        expect(r.stations.reason).toBe('fundamental-unavailable')
      }
    }
  )
  it.each(['2026-09', '2026-06', '2023-08'])(
    'F2 rejects unfinished or stale PS ending %s',
    (end) => {
      const r = result((i) => {
        i.officialPe.value = '-'
        i.revenueGrowth = monthlyDatum(0.3)
        i.fundamentals.revenuePerShare = {
          ...i.fundamentals.revenuePerShare,
          ...monthlyDatum(50, end),
        }
      })
      expect(r.selection.ruler).toBe('PS')
      expect(r.stations.reason).toBe('fundamental-unavailable')
    }
  )
  it.each(['2026-09', '2026-06', '2023-08'])(
    'F2 rejects unfinished or stale growth ending %s',
    (end) => {
      expect(
        result((i) => {
          i.officialPe.value = '-'
          i.revenueGrowth = monthlyDatum(0.3, end)
        }).selection.reason
      ).toBe('revenue-growth-unavailable')
    }
  )
  it('F2 rejects growth without a monthly period', () => {
    expect(
      result((i) => {
        i.officialPe.value = '-'
        i.revenueGrowth = datum(0.3)
      }).selection.reason
    ).toBe('revenue-growth-unavailable')
  })
  it('F2 checks latest-announced-period assertions instead of accepting an older label', () => {
    expect(
      result((i) => {
        i.fundamentals.eps.latestAnnouncedPeriod = '2026Q1'
      }).selection.reason
    ).toBe('eps-unavailable')
    expect(
      result((i) => {
        i.identity.industryCode.value = 17
        delete i.fundamentals.bookValue.latestAnnouncedPeriod
      }).stations.reason
    ).toBe('fundamental-unavailable')
    expect(
      result((i) => {
        i.officialPe.value = '-'
        i.revenueGrowth = monthlyDatum(0.3)
        i.revenueGrowth.latestAnnouncedPeriod = '2026-07'
      }).selection.reason
    ).toBe('revenue-growth-unavailable')
    expect(
      result((i) => {
        i.officialPe.value = '-'
        i.revenueGrowth = monthlyDatum(0.3)
        i.fundamentals.revenuePerShare.latestAnnouncedPeriod = '2026-07'
      }).stations.reason
    ).toBe('fundamental-unavailable')
  })
  it.each(['anomaly', 'conflict', 'malformed'])(
    'F3 isolates %s before the window and keeps diagnostics',
    (kind) => {
      const h = history(260)
      if (kind === 'anomaly') h.rows[0].anomaly = true
      if (kind === 'conflict') h.rows.push({ ...h.rows[0], value: 99 })
      if (kind === 'malformed') h.rows[0].value = 'garbled'
      const w = resolveMultipleWindow(h, asOf)
      expect(w).toMatchObject({ status: 'ok', sampleSize: 240, startDate: days(260)[20] })
      expect(w.excluded[kind === 'conflict' ? 'duplicate' : 'anomaly']).toBe(1)
    }
  )
  it.each(['anomaly', 'conflict'])(
    'F3 %s at the window boundary occupies a slot and fails closed',
    (kind) => {
      const h = history(241)
      if (kind === 'anomaly') h.rows[1].anomaly = true
      else h.rows.push({ ...h.rows[1], value: 99 })
      const w = resolveMultipleWindow(h, asOf)
      expect(w).toMatchObject({
        status: kind === 'conflict' ? 'conflict' : 'incomplete',
        reason: kind === 'conflict' ? 'source-conflict' : 'source-anomaly',
        startDate: days(241)[1],
        sampleSize: 239,
      })
      expect(w.dates).not.toContain(days(241)[0])
    }
  )
  it.each([{ verified: false }, { source: null }, { announcedAt: '2026-09-20' }])(
    'F4 rejects price with bad provenance %j',
    (change) => {
      const st = result().stations
      expect(projectRulerPosition(st, { ...datum(100), ...change }, asOf)).toMatchObject({
        status: 'incomplete',
        reason: 'current-price-unavailable',
        label: null,
      })
    }
  )
  it.each(['twse', 'tWsE'])('F5 excludes self across market case alias %s', (market) => {
    const r = result((i) => {
      i.peers = peers()
      i.peers.rows[2] = { ...i.peers.rows[2], market, code: i.identity.code }
    })
    expect(r.peer).toMatchObject({ reason: 'insufficient-peers', validCount: 2 })
  })
  it('F5 deduplicates TPEx aliases and detects conflicting alias values', () => {
    const i = input()
    i.peers = peers()
    i.peers.rows[0].market = 'TPEx'
    i.peers.rows.push({ ...i.peers.rows[0], market: 'tpex' })
    expect(computeValuationRulers(i).peer).toMatchObject({ status: 'ok', validCount: 3 })
    i.peers.rows.at(-1).multiple = datum(99)
    expect(computeValuationRulers(i).peer.status).toBe('conflict')
  })
  it('F3 latest valid date excludes a newest anomaly and remains row-order independent', () => {
    const i = input()
    i.histories.PE = history(241)
    i.histories.PE.rows.at(-1).anomaly = true
    const r = computeValuationRulers(i)
    expect(r.stations.reason).toBe('source-anomaly')
    expect(r.stations.endDate).toBe(days(241).at(-1))
    expect(r.latestValidMultipleDate).toBe(days(241).at(-2))
    i.histories.PE.rows.reverse()
    expect(computeValuationRulers(i).stations).toEqual(r.stations)
  })
  it('F3 a clean duplicate cannot rehabilitate an anomaly date in either order', () => {
    const h = history(241)
    const clean = { ...h.rows[120] }
    h.rows[120].anomaly = true
    h.rows.push(clean)
    const w = resolveMultipleWindow(h, asOf)
    expect(w).toMatchObject({ reason: 'source-anomaly', sampleSize: 239 })
    h.rows.reverse()
    expect(resolveMultipleWindow(h, asOf).dates).toEqual(w.dates)
    expect(resolveMultipleWindow(h, asOf).reason).toBe('source-anomaly')
  })
  it.each(['2026-07', '2026-08'])('F2 accepts the inclusive monthly recency boundary %s', (end) => {
    const r = result((i) => {
      i.officialPe.value = '-'
      i.revenueGrowth = monthlyDatum(0.3, end)
      i.fundamentals.revenuePerShare = {
        ...i.fundamentals.revenuePerShare,
        ...monthlyDatum(50, end),
      }
    })
    expect(r.selection.ruler).toBe('PS')
    expect(r.stations.status).toBe('ok')
  })
  it.each(['2026Q1', '2026Q2'])(
    'F2 accepts the inclusive quarterly recency boundary %s',
    (period) => {
      expect(
        result((i) => {
          i.identity.industryCode.value = 17
          i.fundamentals.bookValue = { ...datum(8), period, latestAnnouncedPeriod: period }
        }).stations.status
      ).toBe('ok')
    }
  )
  it('F2 recency bounds work across calendar years', () => {
    const i = input()
    i.requestedAsOf = i.resolvedAsOf = '2026-01-15'
    i.identity.industryCode = datum(17, i.resolvedAsOf)
    i.identity.listingDate = datum('2001-01-01', i.resolvedAsOf)
    i.histories.PB.provenance = meta(i.resolvedAsOf)
    i.fundamentals.bookValue = {
      ...datum(8, i.resolvedAsOf),
      period: '2025Q3',
      latestAnnouncedPeriod: '2025Q3',
    }
    expect(computeValuationRulers(i).stations.status).toBe('ok')
    i.fundamentals.bookValue.period = i.fundamentals.bookValue.latestAnnouncedPeriod = '2025Q2'
    expect(computeValuationRulers(i).stations.reason).toBe('fundamental-unavailable')
    i.identity.industryCode.value = 20
    i.officialPe = datum('-', i.resolvedAsOf)
    i.revenueGrowth = {
      ...monthlyDatum(0.3, '2025-11'),
      asOf: i.resolvedAsOf,
      announcedAt: i.resolvedAsOf,
    }
    expect(computeValuationRulers(i).selection.ruler).toBe('PS')
    i.revenueGrowth = {
      ...monthlyDatum(0.3, '2025-10'),
      asOf: i.resolvedAsOf,
      announcedAt: i.resolvedAsOf,
    }
    expect(computeValuationRulers(i).selection.reason).toBe('revenue-growth-unavailable')
  })
  it('F5 normalizes the evaluated market as well as peer markets', () => {
    expect(
      result((i) => {
        i.identity.market = 'twse'
        i.peers = peers()
        i.peers.rows[2].code = i.identity.code
      }).peer.validCount
    ).toBe(2)
  })
})

describe('selection is one ruler with qualified branch inputs', () => {
  it('financial industry 17 takes PB even with loss or absent EPS/growth', () => {
    const r = result((i) => {
      i.identity.industryCode.value = '17'
      delete i.fundamentals.eps
      i.officialPe.value = '-'
    })
    expect(r.selection).toEqual({ status: 'ok', reason: null, ruler: 'PB' })
    expect(r.stations.status).toBe('ok')
  })
  it('official financial identity overrides contradictory positive PE and actual losses', () => {
    expect(
      result((i) => {
        i.identity.industryCode.value = 17
        i.fundamentals.eps = eps(-4)
      }).selection.ruler
    ).toBe('PB')
  })
  it('PE exactly 60 stays PE; just above needs revenue growth', () => {
    expect(result().selection.ruler).toBe('PE')
    expect(
      result((i) => {
        i.officialPe.value = 60.0000001
      }).selection.reason
    ).toBe('revenue-growth-unavailable')
    expect(
      result((i) => {
        i.officialPe.value = 60.0000001
        i.revenueGrowth = monthlyDatum(0.2000001)
      }).selection.ruler
    ).toBe('PS')
  })
  it.each(['-', 0, '0.00'])('official %s cannot become a usable PE', (value) => {
    expect(
      result((i) => {
        i.officialPe.value = value
        i.revenueGrowth = monthlyDatum(0.2)
      }).selection.ruler
    ).toBe('PB')
  })
  it('growth exactly 20% is PB; unknown only blocks PS/PB branch', () => {
    expect(result().selection.status).toBe('ok')
    expect(
      result((i) => {
        i.officialPe.value = '-'
        i.revenueGrowth = monthlyDatum(0.2)
      }).selection.ruler
    ).toBe('PB')
    expect(
      result((i) => {
        i.officialPe.value = '-'
      }).selection.reason
    ).toBe('revenue-growth-unavailable')
    expect(
      result((i) => {
        i.officialPe.value = '-'
        i.revenueGrowth = monthlyDatum(0.21)
        delete i.fundamentals.eps
      }).selection.ruler
    ).toBe('PS')
  })
  it('loss with usable official PE conflicts; consistent loss with - takes PS/PB', () => {
    expect(
      result((i) => {
        i.fundamentals.eps = eps(-2)
      }).selection.status
    ).toBe('conflict')
    expect(
      result((i) => {
        i.fundamentals.eps = eps(0)
        i.officialPe.value = '-'
        i.revenueGrowth = monthlyDatum(0.1)
      }).selection.ruler
    ).toBe('PB')
  })
  it('PS missing fundamental never downgrades to PB', () => {
    const r = result((i) => {
      i.officialPe.value = '-'
      i.revenueGrowth = monthlyDatum(0.3)
      delete i.fundamentals.revenuePerShare
    })
    expect(r.selection.ruler).toBe('PS')
    expect(r.stations.reason).toBe('fundamental-unavailable')
  })
  it.each([null, '-', true, [17], Infinity])(
    'unknown classification is not inferred from code/name: %s',
    (value) => {
      expect(
        result((i) => {
          i.identity.industryCode.value = value
        }).selection.reason
      ).toBe('classification-unknown')
    }
  )
  it('20 is not treated as finance; unsuitable instrument has applicability', () => {
    expect(result().selection.ruler).toBe('PE')
    expect(
      result((i) => {
        i.identity.kind = 'etf'
      }).selection.status
    ).toBe('not-applicable')
    expect(
      result((i) => {
        i.identity.kind = 'unknown'
      }).selection.reason
    ).toBe('applicability-unknown')
  })
  it('official PE must be same day, finite and source verified', () => {
    for (const change of [
      (i) => {
        i.officialPe.asOf = '2026-09-15'
      },
      (i) => {
        i.officialPe.verified = false
      },
      (i) => {
        i.officialPe.value = Infinity
      },
      (i) => {
        i.officialPe.value = true
      },
    ])
      expect(result(change).selection.reason).toBe('official-pe-unavailable')
  })
})

describe('last 240 valid distinct dates with no calendar cap', () => {
  it('239 is insufficient and 240 succeeds', () => {
    expect(
      result((i) => {
        i.histories.PE = history(239)
      }).stations.reason
    ).toBe('insufficient-valid-multiples')
    expect(result().stations).toMatchObject({
      status: 'ok',
      sampleSize: 240,
      multiples: [10, 10, 10],
      values: [100, 100, 100],
    })
  })
  it('extends across suspensions and -, zero, nonfinite without an annual cap', () => {
    const h = history()
    h.rows.push(
      ...['-', 0, '0.00', null, Infinity, true, [10]].map((value, index) => ({
        ...datum(value, `2026-08-${String(index + 1).padStart(2, '0')}`),
        date: `2026-08-${String(index + 1).padStart(2, '0')}`,
      }))
    )
    const r = result((i) => {
      i.histories.PE = h
    })
    expect(r.stations.status).toBe('ok')
    expect(r.stations.startDate).toBe('2025-01-01')
    expect(r.stations.excluded.invalid).toBe(7)
  })
  it('excludes future and retains PE above legacy cap 500', () => {
    const h = history(240, 600)
    h.rows.push({ ...datum(1, '2026-09-17'), date: '2026-09-17' })
    expect(
      result((i) => {
        i.histories.PE = h
      }).stations
    ).toMatchObject({
      status: 'ok',
      multiples: [600, 600, 600],
      endDate: days().at(-1),
      excluded: { future: 1 },
    })
  })
  it('identical duplicates count once; conflicting dates fail closed', () => {
    const h = history()
    h.rows.push({ ...h.rows[0] })
    expect(
      result((i) => {
        i.histories.PE = h
      }).stations.sampleSize
    ).toBe(240)
    h.rows.push({ ...h.rows[0], value: 11 })
    expect(
      result((i) => {
        i.histories.PE = h
      }).stations.reason
    ).toBe('source-conflict')
    h.rows[h.rows.length - 1].value = '-'
    expect(
      result((i) => {
        i.histories.PE = h
      }).stations.status
    ).toBe('conflict')
  })
  it('unknown fetch coverage cannot skip holes to manufacture a window', () => {
    expect(
      result((i) => {
        i.histories.PE.coverageComplete = false
      }).stations.reason
    ).toBe('history-unavailable')
    expect(
      result((i) => {
        delete i.histories.PE
      }).stations.reason
    ).toBe('history-unavailable')
  })
  it('source anomaly is isolated and counted, never used as a sample', () => {
    const h = history()
    h.rows[0].anomaly = true
    const r = result((i) => {
      i.histories.PE = h
    })
    expect(r.stations.excluded.anomaly).toBe(1)
    expect(r.stations.reason).toBe('source-anomaly')
    expect(r.stations.sampleSize).toBe(239)
  })
  it('IPO age is separate from sample insufficiency; exact anniversary succeeds', () => {
    expect(
      result((i) => {
        i.identity.listingDate.value = '2025-09-17'
      }).stations.reason
    ).toBe('listed-under-1y')
    expect(
      result((i) => {
        i.identity.listingDate.value = '2025-09-16'
      }).stations.status
    ).toBe('ok')
    expect(
      result((i) => {
        i.histories.PE = history(239)
      }).stations.reason
    ).toBe('insufficient-valid-multiples')
    expect(
      result((i) => {
        i.identity.listingDate.value = null
      }).stations.reason
    ).toBe('listing-date-unavailable')
  })
  it('validates snapshot and calendar date without consulting today', () => {
    expect(
      result((i) => {
        i.resolvedAsOf = '2026-09-17'
      }).selection.reason
    ).toBe('snapshot-date-unavailable')
    expect(
      result((i) => {
        i.resolvedAsOf = '2026-02-30'
      }).selection.reason
    ).toBe('snapshot-date-unavailable')
    expect(
      result((i) => {
        i.requestedAsOf = '2026-09-18'
      }).resolvedAsOf
    ).toBe(asOf)
  })
})

describe('fundamentals carry qualification and derivation', () => {
  it('actual EPS requires four consecutive, known, verified quarters and matching total', () => {
    for (const change of [
      (i) => {
        i.fundamentals.eps.quarters.pop()
      },
      (i) => {
        i.fundamentals.eps.quarters[1].quarter = '2025Q2'
      },
      (i) => {
        i.fundamentals.eps.quarters[1].announcedAt = '2026-09-17'
      },
      (i) => {
        i.fundamentals.eps.quarters[1].verified = false
      },
      (i) => {
        i.fundamentals.eps.quarters[1].announcedAt = null
      },
    ])
      expect(result(change).selection.reason).toBe('eps-unavailable')
    expect(
      result((i) => {
        i.fundamentals.eps.value = 11
      }).selection.reason
    ).toBe('source-conflict')
  })
  it('PB direct value wins; same-day PBR derivation carries two-digit error interval', () => {
    const r = result((i) => {
      i.identity.industryCode.value = 17
      i.fundamentals.bookValueDerivation = {
        price: datum(100),
        pbr: { ...datum(2), roundingDigits: 2 },
        priceBasis: 'unadjusted',
        pbrPriceBasis: 'unadjusted',
      }
    })
    expect(r.stations.fundamental.value).toBe(8)
    const d = result((i) => {
      i.identity.industryCode.value = 17
      delete i.fundamentals.bookValue
      i.fundamentals.bookValueDerivation = {
        price: datum(100),
        pbr: { ...datum(2), roundingDigits: 2 },
        priceBasis: 'unadjusted',
        pbrPriceBasis: 'unadjusted',
      }
    })
    expect(d.stations.fundamental).toMatchObject({
      status: 'ok',
      value: 50,
      provenance: { derived: true, roundingDigits: 2 },
    })
    expect(d.stations.fundamental.roundingRange).toEqual([100 / 2.005, 100 / 1.995])
  })
  it.each(['day', 'basis', 'zero', 'unqualified'])(
    'rejects unsuitable PB derivation: %s',
    (failure) => {
      const r = result((i) => {
        i.identity.industryCode.value = 17
        delete i.fundamentals.bookValue
        const d = {
          price: datum(100),
          pbr: { ...datum(2), roundingDigits: 2 },
          priceBasis: 'unadjusted',
          pbrPriceBasis: 'unadjusted',
        }
        if (failure === 'day') d.pbr.asOf = '2026-09-15'
        if (failure === 'basis') d.pbrPriceBasis = 'adjusted'
        if (failure === 'zero') d.pbr.value = 0
        if (failure === 'unqualified') d.pbr.verified = false
        i.fundamentals.bookValueDerivation = d
      })
      expect(r.stations.reason).toBe('fundamental-unavailable')
    }
  )
  it('negative PB rejects stations while selection is preserved', () => {
    expect(
      result((i) => {
        i.identity.industryCode.value = 17
        i.fundamentals.bookValue.value = -1
      }).stations.reason
    ).toBe('fundamental-nonpositive')
  })
  it('PS is per-share revenue with 12 months and matched currency/unit/share basis', () => {
    const ps = (change) =>
      result((i) => {
        i.officialPe.value = '-'
        i.revenueGrowth = monthlyDatum(0.3)
        change?.(i)
      })
    expect(ps().stations).toMatchObject({ status: 'ok', values: [150, 150, 150] })
    for (const change of [
      (i) => {
        i.fundamentals.revenuePerShare.unitsMatched = false
      },
      (i) => {
        i.fundamentals.revenuePerShare.sharesBasis = 'adjusted'
      },
      (i) => {
        i.fundamentals.revenuePerShare.months.pop()
      },
      (i) => {
        i.fundamentals.revenuePerShare.announcedAt = '2026-09-17'
      },
      (i) => {
        i.fundamentals.revenuePerShare.currency = ''
      },
      (i) => {
        i.fundamentals.revenuePerShare.months[0] = '2025-13'
      },
    ])
      expect(ps(change).stations.reason).toBe('fundamental-unavailable')
  })
  it('multiplication overflow never emits nonfinite stations', () => {
    expect(
      result((i) => {
        i.identity.industryCode.value = 17
        i.fundamentals.bookValue.value = 1e308
        i.histories.PB = history(240, 10)
      }).stations
    ).toMatchObject({ status: 'incomplete', reason: 'nonfinite-result', values: null })
  })
})

describe('independent peer, forward and stress sections', () => {
  it('2 peers fails locally; 3 succeeds with arithmetic mean', () => {
    expect(
      result((i) => {
        i.peers = peers(2)
      })
    ).toMatchObject({
      peer: { reason: 'insufficient-peers', validCount: 2 },
      stations: { status: 'ok' },
    })
    expect(
      result((i) => {
        i.peers = peers()
      }).peer
    ).toMatchObject({ status: 'ok', multiple: 11, value: 110, validCount: 3 })
  })
  it('deduplicates by code and excludes self; a board transfer is never another peer', () => {
    const p = peers(2)
    p.rows.push(
      { ...p.rows[0] },
      { market: 'TWSE', code: 'fixture', ruler: 'PE', multiple: datum(100) }
    )
    expect(
      result((i) => {
        i.peers = p
      }).peer.validCount
    ).toBe(2)
    p.rows.push({ ...p.rows[0], market: 'TPEx' })
    expect(
      result((i) => {
        i.peers = p
      })
    ).toMatchObject({
      stations: { status: 'ok' },
      peer: { status: 'incomplete', reason: 'market-conflict', validCount: null, members: [] },
    })
  })
  it('conflicting duplicate peers fail closed, same-day and same-ruler filters apply', () => {
    const p = peers()
    p.rows.push({ ...p.rows[0], multiple: datum(99) })
    expect(
      result((i) => {
        i.peers = p
      }).peer.reason
    ).toBe('source-conflict')
    for (const change of [
      (p) => {
        p.rows[0].ruler = 'PB'
      },
      (p) => {
        p.rows[0].multiple.asOf = '2026-09-15'
      },
      (p) => {
        p.rows[0].multiple.value = 0
      },
      (p) => {
        p.rows[0].multiple.verified = false
      },
    ]) {
      const p = peers()
      change(p)
      expect(
        result((i) => {
          i.peers = p
        }).peer.validCount
      ).toBe(2)
    }
  })
  it('unknown N is null, distinct from known too few', () => {
    expect(result().peer).toMatchObject({ reason: 'missing-registry', validCount: null })
    expect(
      result((i) => {
        i.peers = peers()
        i.peers.complete = false
      }).peer
    ).toMatchObject({ reason: 'peer-data-unavailable', validCount: null })
  })
  it('peer remains usable with insufficient stations', () => {
    expect(
      result((i) => {
        i.histories.PE = history(239)
        i.peers = peers()
      })
    ).toMatchObject({ stations: { status: 'incomplete' }, peer: { status: 'ok' } })
  })
  it('no model is not-modeled; model existence alone never qualifies', () => {
    expect(result()).toMatchObject({
      forward: { status: 'not-modeled', reason: 'no-model' },
      stress: { status: 'not-modeled' },
    })
    expect(
      result((i) => {
        i.forward = forward()
        i.forward.qualified = false
      })
    ).toMatchObject({
      forward: { reason: 'forward-unqualified', value: null },
      stress: { reason: 'forward-unavailable', value: null },
    })
  })
  it('forward requires aligned four quarters/basis/period/asOf/source, never broker target inversion', () => {
    for (const change of [
      (m) => {
        m.modelId = ''
      },
      (m) => {
        m.version = ''
      },
      (m) => {
        m.eps.quarters.pop()
      },
      (m) => {
        m.eps.quarters[0] = '2026Q1'
      },
      (m) => {
        m.eps.basis = 'actual-ttm'
      },
      (m) => {
        m.pe.period = '2027Q1-2027Q4'
      },
      (m) => {
        m.pe.asOf = '2026-09-17'
      },
      (m) => {
        m.pe.verified = false
      },
      (m) => {
        m.eps.announcedAt = '2026-09-17'
      },
      (m) => {
        m.eps.value = 0
      },
    ]) {
      expect(
        result((i) => {
          i.forward = forward()
          change(i.forward)
        }).forward.reason
      ).toBe('forward-unqualified')
    }
  })
  it('forward/stress use the same EPS/PE and are independent of primary ruler and stations', () => {
    expect(
      result((i) => {
        i.identity.industryCode.value = 17
        i.histories.PB = history(239)
        i.forward = forward()
      })
    ).toMatchObject({
      stations: { status: 'incomplete' },
      forward: { status: 'ok', value: 180 },
      stress: { status: 'ok', value: 12 * 0.8 * 15 },
    })
    expect(
      result((i) => {
        i.forward = forward()
        i.forward.stressQualified = false
      })
    ).toMatchObject({
      forward: { status: 'ok' },
      stress: { reason: 'stress-unqualified', value: null },
    })
  })
  it('finite guards apply to peer mean and forward products', () => {
    expect(
      result((i) => {
        i.peers = peers()
        i.peers.rows.forEach((p) => {
          p.multiple.value = 1e308
        })
      }).peer.reason
    ).toBe('nonfinite-result')
    expect(
      result((i) => {
        i.forward = forward()
        i.forward.eps.value = 1e308
      }).forward.reason
    ).toBe('nonfinite-result')
  })
})

describe('single position projection, full precision and ties', () => {
  const projection = (values, value, date = asOf) =>
    projectRulerPosition({ ...result().stations, values }, datum(value, date), asOf)
  const below = '低於上車站',
    first = '上車站～下車安全帶',
    second = '下車安全帶～高壓站',
    above = '高於高壓站'
  it.each([
    [10 - 1e-10, below],
    [10, first],
    [10 + 1e-10, first],
    [20 - 1e-10, first],
    [20, second],
    [20 + 1e-10, second],
    [30 - 1e-10, second],
    [30, second],
    [30 + 1e-10, above],
  ])('P=%s maps equality boundaries', (p, label) => {
    expect(projection([10, 20, 30], p).label).toBe(label)
  })
  it.each([
    [[10, 10, 30], 10, second],
    [[10, 20, 20], 20, second],
    [[10, 10, 10], 10, second],
    [[10, 10, 10], 10 - 1e-10, below],
    [[10, 10, 10], 10 + 1e-10, above],
  ])('empty intervals never match: %s', (values, p, label) => {
    expect(projection(values, p).label).toBe(label)
  })
  it.each([null, undefined, 0, -1, Infinity, NaN, true, [10]])(
    'invalid current price does not negate stations: %s',
    (value) => {
      const r = result((i) => {
        i.currentPrice.value = value
      })
      expect(r.stations.status).toBe('ok')
      expect(r.position.reason).toBe('current-price-unavailable')
    }
  )
  it('missing current price and cross-day current price are unavailable', () => {
    expect(
      result((i) => {
        delete i.currentPrice
      }).position.reason
    ).toBe('current-price-unavailable')
    expect(projection([10, 20, 30], 20, '2026-09-15').reason).toBe('current-price-unavailable')
    expect(projection([30, 20, 10], 20).reason).toBe('station-order-conflict')
  })
})

describe('sealed STD anchor, ordered method acceptance', () => {
  const root = resolve('tests/fixtures/valuation-rulers/wistron')
  const load = (name) => JSON.parse(readFileSync(join(root, name), 'utf8'))
  const expected = load('expected.json')
  const manifest = load('manifest.json')
  it('raw hashes -> unique valid dates -> window -> precision -> derived arithmetic -> rounding', () => {
    // 1. Raw bytes BEFORE normalization. URLs/timestamps aren't market qualification.
    for (const file of manifest.files) {
      expect(
        createHash('sha256')
          .update(readFileSync(join(root, file.path)))
          .digest('hex')
      ).toBe(file.sha256)
      expect(file.sourceUrl).toMatch(/^https:\/\/www.twse.com.tw\/exchangeReport\/BWIBBU/)
      expect(file.fetchedAt).toBeNull()
      expect(file.fetchedAtReason).toMatch(/unknown|not preserved/)
    }
    const rows = manifest.files
      .filter((f) => f.path.startsWith('bwibbu-3231/'))
      .flatMap((file) => {
        const raw = load(file.path)
        const peIndex = raw.fields.indexOf('本益比')
        return raw.data.map((row) => {
          const parts = row[0].match(/(\d+)年(\d+)月(\d+)日/)
          const date = `${Number(parts[1]) + 1911}-${parts[2].padStart(2, '0')}-${parts[3].padStart(2, '0')}`
          return { ...datum(row[peIndex], date), date }
        })
      })
    // 2. No duplicate dates; invalid reports are not silently treated as trades.
    expect(new Set(rows.map((row) => row.date)).size).toBe(rows.length)
    expect(rows.every((row) => Number(row.value) > 0 && Number.isFinite(Number(row.value)))).toBe(
      true
    )
    // 3. Window is inclusive, never uses later rows still present in September raw.
    const window = resolveMultipleWindow(
      { provenance: meta(), coverageComplete: true, rows },
      expected.asOf
    )
    expect(window).toMatchObject({
      status: 'ok',
      sampleSize: expected.validCount,
      startDate: expected.windowStart,
      endDate: expected.windowEnd,
    })
    expect(window.dates).toHaveLength(240)
    // 4. Literal expected is from STD/PR0, not generated by this engine.
    expected.multiples.forEach((multiple, index) =>
      expect(window.multiples[index]).toBeCloseTo(multiple, 12)
    )
    const rawPeers = load('bwibbu_d-20260916-all.json')
    const codeIndex = rawPeers.fields.indexOf('證券代號'),
      peIndex = rawPeers.fields.indexOf('本益比')
    const peerRows = rawPeers.data.filter((row) => expected.peerCodes.includes(row[codeIndex]))
    expect(peerRows).toHaveLength(7)
    const i = input()
    i.histories.PE = { provenance: meta(), coverageComplete: true, rows }
    i.officialPe = datum(expected.derivedEps.officialPe)
    i.peers = peers()
    i.peers.rows = peerRows.map((row) => ({
      market: 'TWSE',
      code: row[codeIndex],
      ruler: 'PE',
      multiple: datum(row[peIndex]),
    }))
    // Sealed history + explicitly synthetic qualified actual EPS exercises the
    // non-equal full-precision engine stations without claiming company actual.
    const integrated = computeValuationRulers(i)
    expect(integrated.stations.status).toBe('ok')
    expected.multiples.forEach((multiple, index) => {
      expect(integrated.stations.values[index]).toBeCloseTo(multiple * 10, 12)
    })
    const reference = integrated.peer
    expect(Number(reference.multiple.toFixed(4))).toBe(expected.peerMeanRounded4)
    // 5. This is STD arithmetic, not fabricated verified actual EPS.
    const derivedEps = expected.derivedEps.price / expected.derivedEps.officialPe
    expect(expected.derivedEps.verifiedActual).toBe(false)
    // 6. Round only for comparison to STD's approximate display.
    expect(window.multiples.map((multiple) => Math.round(multiple * derivedEps))).toEqual(
      expected.stationsRounded0
    )
    expect(Math.round(reference.multiple * derivedEps)).toBe(expected.peerRounded0)
    // BWIBBU-only input cannot qualify as four-quarter actual in the pure engine.
    i.fundamentals.eps = {
      ...datum(derivedEps),
      verified: false,
      derived: true,
      basis: 'actual-ttm',
      quarters: [],
    }
    expect(computeValuationRulers(i).stations.status).toBe('incomplete')
  })
})

it('shared type-7 helper handles endpoints; pure engine does not mutate input', () => {
  expect(percentile([], 0.2)).toBeNull()
  expect(percentile([10], 0.8)).toBe(10)
  expect(percentile([10, 20, 30, 40], 0.2)).toBeCloseTo(16, 12)
  const i = input(),
    before = structuredClone(i)
  const freeze = (object) => {
    Object.values(object).forEach((v) => {
      if (v && typeof v === 'object') freeze(v)
    })
    Object.freeze(object)
  }
  freeze(i)
  expect(computeValuationRulers(i)).toEqual(computeValuationRulers(before))
  expect(i).toEqual(before)
})

it('does not read the clock, network or storage at execution time', () => {
  const i = input()
  i.fundamentals.eps.quarters[0].announcedAt = '2026-09-16T15:59:00Z'
  const originalDate = globalThis.Date,
    originalFetch = globalThis.fetch
  const descriptors = ['localStorage', 'sessionStorage'].map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ])
  try {
    globalThis.Date = new Proxy(originalDate, {
      apply() {
        throw new Error('clock read')
      },
      construct(target, args) {
        if (!args.length) throw new Error('clock read')
        return Reflect.construct(target, args)
      },
      get(target, key) {
        if (key === 'now')
          return () => {
            throw new Error('clock read')
          }
        return Reflect.get(target, key)
      },
    })
    globalThis.fetch = () => {
      throw new Error('network')
    }
    for (const [key] of descriptors)
      Object.defineProperty(globalThis, key, {
        configurable: true,
        get() {
          throw new Error('storage')
        },
      })
    expect(computeValuationRulers(i).stations.status).toBe('ok')
  } finally {
    globalThis.Date = originalDate
    globalThis.fetch = originalFetch
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
})

it('uses Taipei announcement day, validates instants and EPS period', () => {
  expect(
    result((i) => {
      i.fundamentals.eps.quarters[0].announcedAt = '2026-09-16T16:01:00Z'
    }).selection.reason
  ).toBe('eps-unavailable')
  expect(
    result((i) => {
      i.fundamentals.eps.quarters[0].announcedAt = '2026-09-16T15:59:00Z'
    }).selection.status
  ).toBe('ok')
  expect(
    result((i) => {
      i.fundamentals.eps.quarters[0].announcedAt = '2026-09-16T99:00:00Z'
    }).selection.reason
  ).toBe('eps-unavailable')
  expect(
    result((i) => {
      i.fundamentals.eps.period = '2026Q1'
    }).selection.reason
  ).toBe('eps-unavailable')
})

it('forward rejects expired or mismatched quarter horizons', () => {
  for (const change of [
    (model) => {
      model.eps.quarters = ['2025Q3', '2025Q4', '2026Q1', '2026Q2']
    },
    (model) => {
      model.eps.quarters = ['2025Q3', '2025Q4', '2026Q1', '2026Q2']
      model.eps.period = model.pe.period = '2025Q3-2026Q2'
    },
    (model) => {
      model.eps.period = model.pe.period = '2026Q4-2027Q3'
    },
    (model) => {
      model.eps.quarters = ['2027Q1', '2027Q2', '2027Q3', '2027Q4']
      model.eps.period = model.pe.period = '2027Q1-2027Q4'
    },
  ])
    expect(
      result((i) => {
        i.forward = forward()
        change(i.forward)
      })
    ).toMatchObject({
      forward: { reason: 'forward-unqualified', value: null },
      stress: { reason: 'forward-unavailable', value: null },
    })
  expect(
    result((i) => {
      i.forward = forward()
      i.forward.eps.quarters = ['2026Q4', '2027Q1', '2027Q2', '2027Q3']
      i.forward.eps.period = i.forward.pe.period = '2026Q4-2027Q3'
    }).forward.status
  ).toBe('ok')
})

it('PB derivation rejects future or malformed financial periods', () => {
  for (const period of ['2026Q3', '2027Q1', '2026Q5', 'unknown']) {
    expect(
      result((i) => {
        i.identity.industryCode.value = 17
        delete i.fundamentals.bookValue
        i.fundamentals.bookValueDerivation = {
          price: datum(100),
          pbr: { ...datum(2), period, roundingDigits: 2 },
          priceBasis: 'unadjusted',
          pbrPriceBasis: 'unadjusted',
        }
      }).stations.reason
    ).toBe('fundamental-unavailable')
  }
})

it.each(['etf', 'fund', 'warrant'])(
  'instrument applicability stops all ruler outputs for %s',
  (kind) => {
    const r = result((i) => {
      i.identity.kind = kind
      i.peers = peers()
      i.forward = forward()
    })
    for (const key of ['selection', 'stations', 'peer', 'forward', 'stress'])
      expect(r[key]).toMatchObject({
        status: 'not-applicable',
        reason: 'instrument-not-applicable',
      })
    expect(r.peer.value).toBeNull()
    expect(r.forward.value).toBeNull()
    expect(r.stress.value).toBeNull()
  }
)

it('preserves unknown announcements for dated non-report inputs', () => {
  const r = result((i) => {
    i.identity.industryCode.announcedAt = null
    i.identity.listingDate.announcedAt = null
    i.officialPe.announcedAt = null
    i.histories.PE.provenance.announcedAt = null
    i.histories.PE.rows.forEach((row) => {
      row.announcedAt = null
    })
    i.peers = peers()
    i.peers.registry.announcedAt = null
    i.peers.rows.forEach((row) => {
      row.multiple.announcedAt = null
    })
    i.forward = forward()
    i.forward.eps.announcedAt = null
    i.forward.pe.announcedAt = null
  })
  expect(r.selection.status).toBe('ok')
  expect(r.stations.status).toBe('ok')
  expect(r.peer.status).toBe('ok')
  expect(r.forward.status).toBe('ok')
  expect(r.inputs.identity.industryCode.announcedAt).toBeNull()
  expect(r.forward.model.eps.announcedAt).toBeNull()
  expect(
    result((i) => {
      i.identity.industryCode.value = 17
      i.identity.industryCode.announcedAt = null
      i.fundamentals.eps = eps(-2)
    }).selection.ruler
  ).toBe('PB')
})

it('actual financial announcements remain mandatory and future announcements are never ignored', () => {
  expect(
    result((i) => {
      i.fundamentals.eps.quarters[0].announcedAt = null
    }).selection.reason
  ).toBe('eps-unavailable')
  expect(
    result((i) => {
      i.identity.industryCode.value = 17
      i.fundamentals.bookValue.announcedAt = null
    }).stations.reason
  ).toBe('fundamental-unavailable')
  expect(
    result((i) => {
      i.officialPe.value = '-'
      i.revenueGrowth = monthlyDatum(0.3)
      i.revenueGrowth.announcedAt = null
    }).selection.reason
  ).toBe('revenue-growth-unavailable')
  expect(
    result((i) => {
      i.officialPe.value = '-'
      i.revenueGrowth = monthlyDatum(0.3)
      i.fundamentals.revenuePerShare.announcedAt = null
    }).stations.reason
  ).toBe('fundamental-unavailable')
  expect(
    result((i) => {
      i.identity.industryCode.announcedAt = '2026-09-17'
    }).selection.reason
  ).toBe('classification-unknown')
})

it('forward uses matching periods with independent source dates', () => {
  const r = result((i) => {
    i.forward = forward()
    i.forward.pe.asOf = i.forward.pe.announcedAt = '2026-09-15'
  })
  expect(r.forward.status).toBe('ok')
  expect(r.stress.status).toBe('ok')
  expect(r.forward.model.eps.asOf).toBe(asOf)
  expect(r.forward.model.pe.asOf).toBe('2026-09-15')
  expect(
    result((i) => {
      i.forward = forward()
      i.forward.pe.asOf = '2026-09-17'
    }).forward.reason
  ).toBe('forward-unqualified')
})

it('missing fundamentals are distinct from real zero/negative and PB missing direct value allows qualified derivation', () => {
  expect(
    result((i) => {
      i.fundamentals.eps.value = null
    }).selection
  ).toMatchObject({ status: 'incomplete', reason: 'eps-unavailable' })
  for (const value of [null, '-']) {
    const r = result((i) => {
      i.identity.industryCode.value = 17
      i.fundamentals.bookValue.value = value
      i.fundamentals.bookValueDerivation = {
        price: { ...datum(100), announcedAt: null },
        pbr: { ...datum(2), announcedAt: null, roundingDigits: 2 },
        priceBasis: 'unadjusted',
        pbrPriceBasis: 'unadjusted',
      }
    })
    expect(r.stations.fundamental).toMatchObject({
      status: 'ok',
      value: 50,
      provenance: { derived: true },
    })
  }
  expect(
    result((i) => {
      i.identity.industryCode.value = 17
      i.fundamentals.bookValue.value = null
    }).stations.reason
  ).toBe('fundamental-unavailable')
  expect(
    result((i) => {
      i.identity.industryCode.value = 17
      i.fundamentals.bookValue.value = 0
    }).stations.reason
  ).toBe('fundamental-nonpositive')
})

// FIX5: literal contract reasons, with R5 sweep IDs retained for red-evidence lookup.
// These are synthetic malformed inputs, not copied outputs from an engine run.
describe('Claude R5 FIX5 guard contracts and peer priority', () => {
  const ps = (i) => {
    i.officialPe = datum('-')
    i.revenueGrowth = monthlyDatum(0.3)
  }
  const pb = (i) => {
    i.identity.industryCode = datum(17)
  }
  const derivedPb = (i) => {
    pb(i)
    i.fundamentals.bookValue = datum('-')
    i.fundamentals.bookValueDerivation = {
      price: datum(100),
      pbr: { ...datum(2.5), roundingDigits: 2 },
      priceBasis: 'unadjusted',
      pbrPriceBasis: 'unadjusted',
    }
  }
  const unavailableFundamental = (r, ruler) => {
    expect(r.selection).toEqual({ status: 'ok', reason: null, ruler })
    expect(r.stations).toMatchObject({
      status: 'incomplete',
      reason: 'fundamental-unavailable',
      values: null,
      fundamental: {
        status: 'incomplete',
        reason: 'fundamental-unavailable',
        value: null,
        roundingRange: null,
      },
    })
  }
  const unavailableEps = (r) => {
    expect(r.selection).toEqual({ status: 'incomplete', reason: 'eps-unavailable', ruler: null })
    expect(r.stations).toMatchObject({
      status: 'incomplete',
      reason: 'eps-unavailable',
      values: null,
    })
  }
  const unavailablePeer = (r, status, reason) => {
    expect(r.peer).toMatchObject({
      status,
      reason,
      validCount: null,
      multiple: null,
      value: null,
      members: [],
      inputs: [],
    })
  }

  it('PS control remains qualified after earlier malformed monthly evidence', () => {
    const r = result(ps)
    expect(r.selection).toEqual({ status: 'ok', reason: null, ruler: 'PS' })
    expect(r.stations).toMatchObject({
      status: 'ok',
      reason: null,
      values: [150, 150, 150],
      fundamental: { status: 'ok', reason: null, value: 50 },
    })
  })

  it.each([
    [
      'D-del-L321',
      (i) => {
        i.fundamentals.eps.basis = 'forecast-ttm'
      },
    ],
    [
      'D-del-L322',
      (i) => {
        i.fundamentals.eps.quarters[0] = { ...datum(2.5), quarter: '2025Q2', period: '2025Q2' }
      },
    ],
    [
      'D-del-L323',
      (i) => {
        i.fundamentals.eps.quarters = ['2025Q2', '2025Q3', '2025Q4', '2026Q1'].map((quarter) => ({
          ...datum(2.5),
          period: quarter,
          quarter,
        }))
      },
    ],
    [
      'G-del-L159',
      (i) => {
        i.fundamentals.eps.value = 9
        i.fundamentals.eps.quarters = i.fundamentals.eps.quarters
          .slice(1)
          .map((q) => ({ ...q, value: 3 }))
      },
    ],
    [
      'D-op-L159-||0',
      (i) => {
        i.fundamentals.eps.value = 9
        i.fundamentals.eps.quarters = i.fundamentals.eps.quarters
          .slice(1)
          .map((q) => ({ ...q, value: 3 }))
      },
    ],
    [
      'G-del2-L125',
      (i) => {
        i.fundamentals.eps.announcedAt = '2026-08-10T10:00:00'
      },
    ],
    [
      'G-del-L128',
      (i) => {
        i.fundamentals.eps.announcedAt = '2026-02-30T10:00:00Z'
      },
    ],
    [
      'D-del-L149',
      (i) => {
        i.fundamentals.eps.quarters[0].asOf = '2026-02-30'
      },
    ],
    [
      'D-del-L328',
      (i) => {
        i.fundamentals.eps.quarters[0].period = '2025Q2'
      },
    ],
    [
      'D-del-L266',
      (i) => {
        i.fundamentals.eps = eps(-4)
        i.fundamentals.eps.quarters[0].quarter = '2025Q2'
      },
    ],
  ])('%s rejects unqualified actual TTM before selecting PE', (_id, change) => {
    unavailableEps(result(change))
  })

  it('G-del2-L256 EPS self-conflict is not hidden by official missing PE', () => {
    const r = result((i) => {
      ps(i)
      i.fundamentals.eps.value = 11
    })
    expect(r.selection).toEqual({ status: 'conflict', reason: 'source-conflict', ruler: null })
    expect(r.stations).toMatchObject({
      status: 'conflict',
      reason: 'source-conflict',
      values: null,
    })
  })

  it.each([
    [
      'D-del-L182',
      'PB',
      (i) => {
        pb(i)
        i.fundamentals.bookValue.period = '2026Q3'
        i.fundamentals.bookValue.latestAnnouncedPeriod = '2026Q3'
      },
    ],
    [
      'D-del-L193',
      'PS',
      (i) => {
        ps(i)
        i.fundamentals.revenuePerShare = {
          ...i.fundamentals.revenuePerShare,
          ...monthlyDatum(50, '2026-04'),
        }
        i.fundamentals.revenuePerShare.months.shift()
      },
    ],
    [
      'D-del-L351',
      'PS',
      (i) => {
        ps(i)
        delete i.fundamentals.revenuePerShare.currency
      },
    ],
    [
      'D-del-L352',
      'PS',
      (i) => {
        ps(i)
        delete i.fundamentals.revenuePerShare.priceBasis
        delete i.fundamentals.revenuePerShare.sharesBasis
      },
    ],
    [
      'D-del-L359',
      'PS',
      (i) => {
        derivedPb(i)
        ps(i)
        i.identity.industryCode = datum(20)
        i.fundamentals.revenuePerShare.value = null
      },
    ],
    [
      'D-del-L370',
      'PB',
      (i) => {
        derivedPb(i)
        i.fundamentals.bookValueDerivation.price.verified = false
      },
    ],
    [
      'D-del-L372',
      'PB',
      (i) => {
        derivedPb(i)
        i.fundamentals.bookValueDerivation.price = datum(90, '2026-09-15')
      },
    ],
    [
      'D-del-L374',
      'PB',
      (i) => {
        derivedPb(i)
        delete i.fundamentals.bookValueDerivation.priceBasis
        delete i.fundamentals.bookValueDerivation.pbrPriceBasis
      },
    ],
    [
      'D-del-L378',
      'PB',
      (i) => {
        derivedPb(i)
        i.fundamentals.bookValueDerivation.pbr.roundingDigits = 1
      },
    ],
    [
      'D-op-L388-||1',
      'PB',
      (i) => {
        derivedPb(i)
        i.fundamentals.bookValueDerivation.pbr.value = '0.004'
      },
    ],
    [
      'G-del2-L388',
      'PB',
      (i) => {
        derivedPb(i)
        i.fundamentals.bookValueDerivation.pbr.value = '0.004'
      },
    ],
    [
      'G-del-L405',
      'PB',
      (i) => {
        pb(i)
        i.fundamentals.bookValue.value = '8..0'
      },
    ],
    [
      'G-del-L200',
      'PS',
      (i) => {
        ps(i)
        const revenue = i.fundamentals.revenuePerShare
        revenue.months = revenue.months.map((m) => m.replace('-0', '-'))
        revenue.period = revenue.latestAnnouncedPeriod = revenue.months.at(-1)
      },
    ],
  ])('%s closes %s stations without substituting another fundamental', (_id, ruler, change) => {
    unavailableFundamental(result(change), ruler)
  })

  it.each([
    [
      'D-del-L506 unverified',
      (i) => {
        i.peers.registry.verified = false
      },
    ],
    [
      'D-del-L506 future registry',
      (i) => {
        i.peers.registry.asOf = '2026-09-17'
      },
    ],
    [
      'D-del-L507',
      (i) => {
        delete i.peers.registry.version
      },
    ],
    [
      'D-del-L508',
      (i) => {
        delete i.peers.registry.hash
      },
    ],
  ])('%s keeps peer count unknown and preserves stations', (_id, change) => {
    const r = result((i) => {
      i.peers = peers()
      change(i)
    })
    unavailablePeer(r, 'incomplete', 'peer-data-unavailable')
    expect(r.stations.status).toBe('ok')
  })

  it('G-del-L562 unavailable selection cannot invent zero valid peers', () => {
    const r = result((i) => {
      i.identity.industryCode.value = null
      i.peers = peers()
    })
    expect(r.selection.reason).toBe('classification-unknown')
    unavailablePeer(r, 'incomplete', 'selection-unavailable')
  })
  it('G-del-L310 unavailable selection cannot expose a PS fundamental', () => {
    const r = result((i) => {
      i.identity.industryCode.value = null
    })
    expect(r.stations.fundamental).toEqual({
      status: 'incomplete',
      reason: 'fundamental-unavailable',
      value: null,
      provenance: null,
      roundingRange: null,
    })
  })
  it('D-del-L246 fractional official industry code stays unknown', () => {
    expect(
      result((i) => {
        i.identity.industryCode.value = 20.5
      }).selection
    ).toEqual({
      status: 'incomplete',
      reason: 'classification-unknown',
      ruler: null,
    })
  })
  it('D-op-L114-||1 listing date must be a zero-padded ISO calendar date', () => {
    expect(
      result((i) => {
        i.identity.listingDate.value = '2001-1-1'
      }).stations
    ).toMatchObject({
      status: 'incomplete',
      reason: 'listing-date-unavailable',
      values: null,
    })
  })
  it('D-del-L661 requestedAsOf must be an explicit calendar date', () => {
    const r = result((i) => {
      i.requestedAsOf = 'latest'
      i.forward = forward()
    })
    expect(r.selection).toEqual({
      status: 'incomplete',
      reason: 'snapshot-date-unavailable',
      ruler: null,
    })
    expect(r.forward).toMatchObject({
      status: 'incomplete',
      reason: 'snapshot-date-unavailable',
      value: null,
    })
  })

  it.each([
    ['D-del-L616', ['2026Q3', '2026Q4', '2027Q2', '2027Q2']],
    ['D-op-L159-||1', ['2026X3', '2026X4', '2027X1', '2027X2']],
  ])('%s requires four grammatical consecutive forecast quarters', (_id, qs) => {
    const r = result((i) => {
      i.forward = forward()
      i.forward.eps.quarters = qs
      i.forward.eps.period = i.forward.pe.period = `${qs[0]}-${qs.at(-1)}`
    })
    expect(r.forward).toMatchObject({
      status: 'incomplete',
      reason: 'forward-unqualified',
      value: null,
    })
    expect(r.stress).toMatchObject({
      status: 'incomplete',
      reason: 'forward-unavailable',
      value: null,
    })
    expect(r.stations.status).toBe('ok')
  })
  it('D-op-L626-||1 missing forward PE is unqualified, not a calculation overflow', () => {
    expect(
      result((i) => {
        i.forward = forward()
        i.forward.pe.value = null
      }).forward
    ).toMatchObject({
      status: 'incomplete',
      reason: 'forward-unqualified',
      value: null,
    })
  })
  it.each([
    [
      'D-op-L584-||1',
      (i) => {
        i.peers.rows.forEach((p) => {
          p.multiple.value = 2e307
        })
      },
    ],
    [
      'D-op-L584-||2',
      (i) => {
        i.fundamentals.eps = eps(Number.MIN_VALUE)
        i.peers.rows.forEach((p) => {
          p.multiple.value = 0.1
        })
      },
    ],
  ])('%s rejects a nonfinite or nonpositive peer product', (_id, change) => {
    const r = result((i) => {
      i.peers = peers()
      change(i)
    })
    expect(r.peer).toMatchObject({
      status: 'incomplete',
      reason: 'nonfinite-result',
      validCount: 3,
      multiple: null,
      value: null,
    })
    expect(r.stations.status).toBe('ok')
  })
  it('D-del-L554 inconsistent stale peer dates remain source-conflict', () => {
    const r = result((i) => {
      i.peers = peers()
      i.peers.rows[0].multiple = datum(10, '2026-09-14')
      i.peers.rows.push({ ...i.peers.rows[0], multiple: datum(10, '2026-09-15') })
    })
    unavailablePeer(r, 'conflict', 'source-conflict')
    expect(r.stations.status).toBe('ok')
  })
  it.each([
    ['W20', 'TPEx', 10, 'incomplete', 'market-conflict'],
    ['W24', 'TWSE', 20, 'conflict', 'source-conflict'],
  ])('%s peer conflict precedes unavailable selection', (_id, market, value, status, reason) => {
    const r = result((i) => {
      i.identity.industryCode.value = null
      i.peers = peers()
      i.peers.rows.push({ ...i.peers.rows[0], market, multiple: datum(value) })
    })
    expect(r.selection.reason).toBe('classification-unknown')
    unavailablePeer(r, status, reason)
  })
  it('V07 preserves the qualified peer mean when the fundamental is unavailable', () => {
    const r = result((i) => {
      pb(i)
      i.fundamentals.bookValue.value = '-'
      i.peers = peers(3, 'PB')
    })
    expect(r.peer).toMatchObject({
      status: 'incomplete',
      reason: 'fundamental-unavailable',
      validCount: 3,
      multiple: 11,
      value: null,
    })
  })
  it.each([
    ['D-del-L639', 'incomplete', [10, 20, 30], 'incomplete', 'stations-unavailable'],
    ['D-op-L646-||0', 'ok', [20, 10, 30], 'conflict', 'station-order-conflict'],
    ['D-op-L646-||1', 'ok', [10, 30, 20], 'conflict', 'station-order-conflict'],
  ])(
    '%s direct position API rejects unavailable or unordered stations',
    (_id, inputStatus, values, status, reason) => {
      expect(
        projectRulerPosition({ ...result().stations, status: inputStatus, values }, datum(15), asOf)
      ).toEqual({ status, reason, label: null })
    }
  )
})

describe('Claude R6 FIX6 extended guard contracts', () => {
  // Decision §3.2/§9: unknown YoY only blocks the non-PE PS/PB branch.
  it.each([null, '-'])(
    'X-last-L284 unknown YoY value %s with qualified metadata blocks PS/PB only',
    (value) => {
      const i = input()
      i.officialPe = datum('-')
      i.revenueGrowth = monthlyDatum(value)
      const r = computeValuationRulers(i)
      expect(r.selection).toEqual({
        status: 'incomplete',
        reason: 'revenue-growth-unavailable',
        ruler: null,
      })
      expect(r.stations).toMatchObject({
        status: 'incomplete',
        reason: 'revenue-growth-unavailable',
        values: null,
      })
      i.officialPe = datum(20)
      expect(computeValuationRulers(i).selection).toEqual({
        status: 'ok',
        reason: null,
        ruler: 'PE',
      })
      i.identity.industryCode = datum('17')
      i.officialPe = datum('-')
      expect(computeValuationRulers(i).selection).toEqual({
        status: 'ok',
        reason: null,
        ruler: 'PB',
      })
    }
  )

  // Decision §5 and STD appendix 1 require twelve consecutive completed months.
  it.each(['fundamental', 'growth'])(
    'X-ret-L206-&&0 twelve entries with a skipped month reject %s',
    (surface) => {
      const i = input()
      i.officialPe = datum('-')
      i.revenueGrowth = monthlyDatum(0.3)
      const target = surface === 'growth' ? i.revenueGrowth : i.fundamentals.revenuePerShare
      target.months = [
        '2025-08',
        '2025-09',
        '2025-10',
        '2025-11',
        '2026-01',
        '2026-02',
        '2026-03',
        '2026-04',
        '2026-05',
        '2026-06',
        '2026-07',
        '2026-08',
      ]
      const r = computeValuationRulers(i)
      const reason = surface === 'growth' ? 'revenue-growth-unavailable' : 'fundamental-unavailable'
      expect(r.stations).toMatchObject({ status: 'incomplete', reason, values: null })
      expect(r.selection).toEqual(
        surface === 'growth'
          ? { status: 'incomplete', reason, ruler: null }
          : { status: 'ok', reason: null, ruler: 'PS' }
      )
    }
  )

  it('X-rel-L268-0 zero TTM EPS with positive official PE is a source conflict (§3.2/3.4)', () => {
    const r = result((i) => {
      i.fundamentals.eps = eps(0)
      i.officialPe = datum(20)
      i.revenueGrowth = monthlyDatum(0.1)
    })
    expect(r.selection).toEqual({ status: 'conflict', reason: 'source-conflict', ruler: null })
    expect(r.stations).toMatchObject({
      status: 'conflict',
      reason: 'source-conflict',
      values: null,
    })
  })

  it.each([
    ['X-last-L270', 0],
    ['X-rel-L270-0', '0.00'],
  ])('%s loss with official PE %s is inapplicable PE, not a conflict (§3.2)', (_, value) => {
    const r = result((i) => {
      i.fundamentals.eps = eps(-2)
      i.officialPe = datum(value)
      i.revenueGrowth = monthlyDatum(0.1)
    })
    expect(r.selection).toEqual({ status: 'ok', reason: null, ruler: 'PB' })
    expect(r.stations).toMatchObject({ status: 'ok', reason: null, values: [16, 16, 16] })
  })

  it('X-last-L330 one missing EPS quarter cannot become four actual quarters (§5)', () => {
    const r = result((i) => {
      i.fundamentals.eps.quarters[0].value = null
      i.fundamentals.eps.value = 7.5
    })
    expect(r.selection).toEqual({ status: 'incomplete', reason: 'eps-unavailable', ruler: null })
    expect(r.stations).toMatchObject({
      status: 'incomplete',
      reason: 'eps-unavailable',
      values: null,
    })
  })

  it.each([
    ['2026Q2', ['2026Q2', '2026Q3', '2026Q4', '2027Q1'], 'incomplete', 'forward-unqualified', null],
    ['2026Q4', ['2026Q4', '2027Q1', '2027Q2', '2027Q3'], 'ok', null, 180],
  ])(
    'X-man-forward-current-floor at 2026-08-14 forward starting %s respects future-four-quarter horizon (§6)',
    (_, qs, status, reason, value) => {
      const i = input()
      i.requestedAsOf = i.resolvedAsOf = '2026-08-14'
      i.forward = forward()
      i.forward.eps.asOf = i.forward.pe.asOf = '2026-08-14'
      i.forward.eps.announcedAt = i.forward.pe.announcedAt = '2026-08-14'
      i.forward.eps.quarters = qs
      i.forward.eps.period = i.forward.pe.period = `${qs[0]}-${qs.at(-1)}`
      expect(computeValuationRulers(i).forward).toMatchObject({ status, reason, value })
    }
  )

  it('X-man-history-provenance-ignored unverified history cannot supply stations (§2/5)', () => {
    const r = result((i) => {
      i.histories.PE.provenance.verified = false
    })
    expect(r.selection.ruler).toBe('PE')
    expect(r.stations).toMatchObject({
      status: 'incomplete',
      reason: 'history-unavailable',
      values: null,
    })
  })

  it.each([false, true])(
    'X-man-window-slot-conflict-dropped conflicting duplicate with missing row first=%s occupies the window (§4)',
    (missingFirst) => {
      const r = result((i) => {
        i.histories.PE = history(241)
        const row = { ...i.histories.PE.rows.at(-1), value: '-' }
        if (missingFirst) i.histories.PE.rows.unshift(row)
        else i.histories.PE.rows.push(row)
      })
      expect(r.stations).toMatchObject({
        status: 'conflict',
        reason: 'source-conflict',
        values: null,
        sampleSize: 239,
      })
      expect(r.stations.startDate).toBe('2025-01-02')
    }
  )

  it('Y-arr-L695-0 one finite station cannot qualify two overflowing stations (§4 finite results)', () => {
    const r = result((i) => {
      i.identity.industryCode = datum('17')
      i.fundamentals.bookValue = datum(1.5e306)
      i.histories.PB.rows.forEach((row, k) => {
        row.value = k + 1
      })
    })
    // Type 7 on 1..240: [48.8, 120.5, 192.2]; only 48.8 × 1.5e306 is finite.
    expect(r.stations.multiples[0]).toBeCloseTo(48.8, 10)
    expect(r.stations).toMatchObject({
      status: 'incomplete',
      reason: 'nonfinite-result',
      values: null,
    })
  })

  it.each(['Y-eq-L116-0', 'Y-eq-L116-1'])(
    '%s real 2024-02-29 stays in the last 240 valid dates (§4)',
    () => {
      const r = result((i) => {
        i.histories.PE.rows = Array.from({ length: 241 }, (_, k) => {
          const date = new Date(Date.UTC(2024, 0, k + 1)).toISOString().slice(0, 10)
          return { ...datum(10 + k / 100, date), date }
        })
      })
      expect(r.stations).toMatchObject({
        status: 'ok',
        reason: null,
        sampleSize: 240,
        startDate: '2024-01-02',
        excluded: { invalid: 0 },
      })
      expect(r.stations.dates).toContain('2024-02-29')
      // 241 increasing samples, discard index 0; p20 = 10.01 + 239×.2×.01.
      expect(r.stations.multiples[0]).toBeCloseTo(10.488, 12)
      expect(r.stations.values[0]).toBeCloseTo(104.88, 10)
    }
  )

  it.each(['2024-02-29', '2000-02-29'])(
    'Y-eq-L116-0 Y-eq-L116-1 Y-eq-L116-2 valid leap listing date %s remains usable',
    (date) => {
      const r = result((i) => {
        i.identity.listingDate = datum(date)
      })
      expect(r.stations).toMatchObject({ status: 'ok', reason: null, values: [100, 100, 100] })
    }
  )
  it('Y-eq-L116-0 Y-eq-L116-1 non-leap 2025-02-29 is rejected', () => {
    const r = result((i) => {
      i.identity.listingDate = datum('2025-02-29')
    })
    expect(r.stations).toMatchObject({
      status: 'incomplete',
      reason: 'listing-date-unavailable',
      values: null,
    })
  })

  // Remaining frozen R6 LOW operators: source grammar and public projection boundaries.
  it('X-blk-L426 impossible history date is counted, never a sample', () => {
    const i = input()
    i.histories.PE.rows.push({ ...datum(10, '2026-02-30'), date: '2026-02-30' })
    expect(() => computeValuationRulers(i)).not.toThrow()
    const r = computeValuationRulers(i)
    expect(r.stations).toMatchObject({
      status: 'ok',
      reason: null,
      sampleSize: 240,
      excluded: { invalid: 1 },
    })
  })
  it('X-last-L247 X-rel-L247-0 zero industry is unknown, never a guessed classification (§3.1)', () => {
    const r = result((i) => {
      i.identity.industryCode = datum(0)
    })
    expect(r.selection).toEqual({
      status: 'incomplete',
      reason: 'classification-unknown',
      ruler: null,
    })
  })
  it.each(['0000-01-01', '2001-01-00'])(
    'X-rel-L118-0 X-ret-L118-&&0 X-ret-L118-&&3 invalid listing date %s cannot qualify stations',
    (date) => {
      const r = result((i) => {
        i.identity.listingDate = datum(date)
      })
      expect(r.stations).toMatchObject({
        status: 'incomplete',
        reason: 'listing-date-unavailable',
        values: null,
      })
    }
  )
  it.each([
    [10, Infinity, 30],
    [0, 20, 30],
  ])(
    'X-last-L641 X-rel-L641-0 Y-arr-L641-0 every projected station must be finite and positive: %j (§2)',
    (...values) => {
      expect(projectRulerPosition({ status: 'ok', values }, datum(15), asOf)).toEqual({
        status: 'incomplete',
        reason: 'stations-unavailable',
        label: null,
      })
    }
  )
  it('Y-arr-L159-0 one malformed forecast quarter cannot count as four consecutive quarters (§6)', () => {
    const r = result((i) => {
      i.forward = forward()
      i.forward.eps.quarters[2] = '2027X1'
    })
    expect(r.forward).toMatchObject({
      status: 'incomplete',
      reason: 'forward-unqualified',
      value: null,
    })
  })

  // Compatibility only: decision text does not specify these two equality boundaries.
  it('X-rel-L170-0 preserves existing inclusive quarter-end qualification', () => {
    const r = result((i) => {
      i.requestedAsOf = i.resolvedAsOf = '2026-06-30'
      i.officialPe = datum(20, '2026-06-30')
      i.identity.industryCode = datum('20', '2026-06-30')
      i.fundamentals.eps.asOf = i.fundamentals.eps.announcedAt = '2026-06-30'
      i.fundamentals.eps.quarters.forEach((q) => {
        q.asOf = q.announcedAt = '2026-06-30'
      })
    })
    expect(r.selection).toEqual({ status: 'ok', reason: null, ruler: 'PE' })
  })
  it('X-rel-L341-0 preserves existing inclusive EPS sum tolerance at exactly 1e-9', () => {
    const r = result((i) => {
      i.fundamentals.eps = eps(0)
      i.fundamentals.eps.quarters[0].value = 1e-9
      i.officialPe = datum('-')
      i.revenueGrowth = monthlyDatum(0.1)
    })
    expect(r.selection).toEqual({ status: 'ok', reason: null, ruler: 'PB' })
  })

  // Finite positive output policy (§2/4/6) includes products/divisions that underflow to zero.
  it('X-rel-L388-0 zero derived PB rounding endpoints cannot qualify a positive fundamental', () => {
    const r = result((i) => {
      i.identity.industryCode = datum('17')
      delete i.fundamentals.bookValue
      i.fundamentals.bookValueDerivation = {
        price: datum(Number.MIN_VALUE),
        pbr: { ...datum(2), roundingDigits: 2 },
        priceBasis: 'unadjusted',
        pbrPriceBasis: 'unadjusted',
      }
    })
    expect(r.stations.fundamental).toMatchObject({
      status: 'incomplete',
      reason: 'fundamental-unavailable',
      value: null,
    })
    expect(r.stations).toMatchObject({
      status: 'incomplete',
      reason: 'fundamental-unavailable',
      values: null,
    })
  })
  it('X-rel-L628-0 X-ret-L628-&&1 zero forecast product stays unavailable', () => {
    const r = result((i) => {
      i.forward = forward()
      i.forward.eps.value = Number.MIN_VALUE
      i.forward.pe.value = 0.5
    })
    expect(r.forward).toMatchObject({
      status: 'incomplete',
      reason: 'nonfinite-result',
      value: null,
    })
  })
  it('X-rel-L695-0 zero station products stay unavailable', () => {
    const r = result((i) => {
      i.identity.industryCode = datum('17')
      i.fundamentals.bookValue = datum(Number.MIN_VALUE)
      i.histories.PB.rows.forEach((row) => {
        row.value = 0.5
      })
    })
    expect(r.stations).toMatchObject({
      status: 'incomplete',
      reason: 'nonfinite-result',
      values: null,
    })
  })
  it('X-rel-L743-0 X-rel-L755-0 X-rel-L759-0 X-man-stress-reason-nonfinite-ignored stress underflow preserves status reason and null value', () => {
    const r = result((i) => {
      i.forward = forward()
      i.forward.eps.value = 3 * Number.MIN_VALUE
      i.forward.pe.value = 0.2
    })
    expect(r.forward).toMatchObject({ status: 'ok', reason: null, value: Number.MIN_VALUE })
    expect(r.stress).toMatchObject({
      status: 'incomplete',
      reason: 'nonfinite-result',
      value: null,
    })
  })
  it('X-man-prices-status-ignored unqualified history reason survives even when hypothetical products overflow', () => {
    const r = result((i) => {
      i.identity.industryCode = datum('17')
      i.fundamentals.bookValue = datum(1.5e306)
      i.histories.PB.coverageComplete = false
      i.histories.PB.rows.forEach((row) => {
        row.value = 200
      })
    })
    expect(r.stations).toMatchObject({
      status: 'incomplete',
      reason: 'history-unavailable',
      values: null,
    })
  })
})
