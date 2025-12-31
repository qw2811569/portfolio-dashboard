// @ts-check
/**
 * Independent verification for the independent HPI golden oracle.
 *
 * The test intentionally does not import the oracle (or api/_lib/jcs.js). It
 * invokes the CLI as a black box and owns a second JCS/SHA/rational path.
 */
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(TEST_DIR, '../..')
const ORACLE = path.join(REPO_ROOT, 'scripts/hpi-golden-oracle.mjs')
const PINNED_ROOT = path.join(REPO_ROOT, 'tests/fixtures/hpi')
const FIXTURE_NAMES = [
  'golden-seed-v1.json',
  'golden-link-v1.json',
  'golden-chain-30d-v1.json',
  'golden-tie-v1.json',
]
const temporaryRoots = []

afterEach(() => {
  while (temporaryRoots.length > 0) rmSync(temporaryRoots.pop(), { recursive: true, force: true })
})

/** @param {string} filename */
function pinned(filename) {
  return JSON.parse(readFileSync(path.join(PINNED_ROOT, filename), 'utf8'))
}

/**
 * Test-owned RFC 8785 serialization. Keep this implementation local: sharing
 * either oracle JCS or application JCS would erase the cross-check.
 *
 * @param {unknown} value
 * @returns {string}
 */
function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite JSON number')
    return JSON.stringify(Object.is(value, -0) ? 0 : value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object') {
    const object = /** @type {Record<string, unknown>} */ (value)
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
      .join(',')}}`
  }
  throw new Error(`unsupported JCS type: ${typeof value}`)
}

/** @param {unknown} value */
function hashCanonical(value) {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')
}

/** @typedef {{ numerator: bigint, denominator: bigint }} Rational */

/** @param {bigint} value */
function absolute(value) {
  return value < 0n ? -value : value
}

/** @param {bigint} left @param {bigint} right */
function greatestCommonDivisor(left, right) {
  let a = absolute(left)
  let b = absolute(right)
  while (b !== 0n) [a, b] = [b, a % b]
  return a
}

/** @param {bigint} numerator @param {bigint} [denominator] @returns {Rational} */
function fraction(numerator, denominator = 1n) {
  if (denominator === 0n) throw new Error('zero denominator')
  const sign = denominator < 0n ? -1n : 1n
  const divisor = greatestCommonDivisor(numerator, denominator)
  return {
    numerator: (numerator / divisor) * sign,
    denominator: absolute(denominator / divisor),
  }
}

/** @param {Rational} left @param {Rational} right */
function plus(left, right) {
  return fraction(
    left.numerator * right.denominator + right.numerator * left.denominator,
    left.denominator * right.denominator
  )
}

/** @param {Rational} left @param {Rational} right */
function times(left, right) {
  return fraction(left.numerator * right.numerator, left.denominator * right.denominator)
}

/** @param {Rational} left @param {Rational} right */
function over(left, right) {
  return fraction(left.numerator * right.denominator, left.denominator * right.numerator)
}

/** @param {string} input @returns {Rational} */
function decimalFraction(input) {
  const match = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/u.exec(input)
  if (!match) throw new Error(`bad decimal ${input}`)
  const tail = match[3] ?? ''
  return fraction(
    (match[1] === '-' ? -1n : 1n) * BigInt(`${match[2]}${tail}`),
    10n ** BigInt(tail.length)
  )
}

/** @param {Rational} value @param {number} scale */
function testRoundHalfEven(value, scale) {
  const negative = value.numerator < 0n
  const scaled = absolute(value.numerator) * 10n ** BigInt(scale)
  let rounded = scaled / value.denominator
  const remainder = scaled % value.denominator
  if (
    remainder * 2n > value.denominator ||
    (remainder * 2n === value.denominator && rounded % 2n === 1n)
  ) {
    rounded += 1n
  }
  const digits = rounded.toString().padStart(scale + 1, '0')
  return `${negative && rounded !== 0n ? '-' : ''}${digits.slice(0, -scale) || '0'}.${digits.slice(-scale)}`
}

/** @param {Rational} value */
function terminatingDecimal(value) {
  let denominator = value.denominator
  let twos = 0
  let fives = 0
  while (denominator % 2n === 0n) {
    denominator /= 2n
    twos += 1
  }
  while (denominator % 5n === 0n) {
    denominator /= 5n
    fives += 1
  }
  if (denominator !== 1n) throw new Error('fraction has no terminating decimal')
  const scale = Math.max(twos, fives)
  const scaledNumerator =
    value.numerator * 2n ** BigInt(scale - twos) * 5n ** BigInt(scale - fives)
  const negative = scaledNumerator < 0n
  const digits = absolute(scaledNumerator).toString().padStart(scale + 1, '0')
  const decimal = `${negative ? '-' : ''}${digits.slice(0, -scale) || '0'}.${digits.slice(-scale)}`
  return decimal.replace(/\.([0-9]*?[1-9])0+$/u, '.$1').replace(/\.0+$/u, '')
}

/** @param {any} fixture */
function fixtureRecords(fixture) {
  if (Array.isArray(fixture.observations)) return fixture.observations
  const records = []
  if (fixture.predecessor?.expectedRecord) records.push(fixture.predecessor)
  records.push(fixture)
  return records
}

const INDEX_LEVEL = /^(0|[1-9][0-9]*)\.[0-9]{12}$/u
const DAILY_RETURN = /^-?(0|[1-9][0-9]*)\.[0-9]{8}$/u
const POSITIVE_INTEGER = /^[1-9][0-9]*$/u
const FIXED_CLOSE = /^(0|[1-9][0-9]*)\.[0-9]{4}$/u
const HASH = /^[0-9a-f]{64}$/u

function isIndexLevel(value) {
  return INDEX_LEVEL.test(value) && value !== '0.000000000000'
}

function isDailyReturn(value) {
  return DAILY_RETURN.test(value) && value !== '-0.00000000'
}

/** @param {bigint} scaled */
function testFixed4(scaled) {
  const digits = scaled.toString().padStart(5, '0')
  return `${digits.slice(0, -4)}.${digits.slice(-4)}`
}

/** @param {any} expectedRecord */
function expectRecordGrammar(expectedRecord) {
  expect(Object.keys(expectedRecord)).toEqual(['kind', 'inputHash', 'recordHash', 'payload'])
  expect(expectedRecord.kind).toBe('candidate')
  expect(expectedRecord.inputHash).toMatch(HASH)
  expect(expectedRecord.recordHash).toMatch(HASH)
  const payload = expectedRecord.payload
  expect(Object.keys(payload)).toEqual([
    'seriesId',
    'policyHash',
    'calcVersion',
    'observationDate',
    'previousDate',
    'linked',
    'indexLevel',
    'dailyReturnPct',
    'weights',
    'coverage',
  ])
  expect(payload.seriesId).toMatch(/^[0-9a-f]{16}$/u)
  expect(payload.policyHash).toMatch(HASH)
  expect(payload.calcVersion).toBe('hpi-v1')
  expect(payload.observationDate).toMatch(/^\d{4}-\d{2}-\d{2}$/u)
  expect(payload.previousDate === null || /^\d{4}-\d{2}-\d{2}$/u.test(payload.previousDate)).toBe(
    true
  )
  expect(typeof payload.linked).toBe('boolean')
  expect(isIndexLevel(payload.indexLevel)).toBe(true)
  expect(payload.dailyReturnPct === null || isDailyReturn(payload.dailyReturnPct)).toBe(true)
  const codes = payload.weights.map((weight) => weight.code)
  expect(codes).toEqual([...codes].sort())
  for (const weight of payload.weights) {
    expect(Object.keys(weight)).toEqual([
      'code',
      'qty',
      'numerator',
      'denominator',
      'prevClose',
      'close',
    ])
    expect(weight.qty).toMatch(POSITIVE_INTEGER)
    expect(weight.numerator).toMatch(POSITIVE_INTEGER)
    expect(weight.denominator).toMatch(POSITIVE_INTEGER)
    expect(greatestCommonDivisor(BigInt(weight.numerator), BigInt(weight.denominator))).toBe(1n)
    expect(weight.prevClose).toMatch(FIXED_CLOSE)
    expect(weight.close).toMatch(FIXED_CLOSE)
  }
  expect(Object.keys(payload.coverage)).toEqual([
    'heldCount',
    'eligibleCount',
    'pricedCount',
    'excludedCount',
    'excluded',
  ])
  for (const key of ['heldCount', 'eligibleCount', 'pricedCount', 'excludedCount']) {
    expect(Number.isSafeInteger(payload.coverage[key])).toBe(true)
    expect(payload.coverage[key]).toBeGreaterThanOrEqual(0)
  }
  expect(Array.isArray(payload.coverage.excluded)).toBe(true)
}

describe('HPI golden oracle CLI', () => {
  it('regenerates all four pinned fixtures byte-for-byte in a clean root', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hpi-golden-clean-'))
    temporaryRoots.push(root)
    execFileSync(process.execPath, [ORACLE, '--write', root], { cwd: REPO_ROOT, stdio: 'pipe' })
    for (const filename of FIXTURE_NAMES) {
      expect(readFileSync(path.join(root, filename))).toEqual(readFileSync(path.join(PINNED_ROOT, filename)))
    }
    expect(() =>
      execFileSync(process.execPath, [ORACLE, '--check', root], { cwd: REPO_ROOT, stdio: 'pipe' })
    ).not.toThrow()
  })

  it('--check exits 1 when even one pinned byte differs', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hpi-golden-mismatch-'))
    temporaryRoots.push(root)
    execFileSync(process.execPath, [ORACLE, '--write', root], { cwd: REPO_ROOT, stdio: 'pipe' })
    const target = path.join(root, FIXTURE_NAMES[0])
    writeFileSync(target, `${readFileSync(target, 'utf8')} `, 'utf8')
    const result = spawnSync(process.execPath, [ORACLE, '--check', root], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/fixture byte mismatch/u)
  })
})

describe('pinned hashes use a test-owned canonicalization path', () => {
  it.each(FIXTURE_NAMES)('%s has independently reproducible inputHash and recordHash', (filename) => {
    for (const item of fixtureRecords(pinned(filename))) {
      const inputHash = hashCanonical(item.envelope)
      expect(inputHash).toBe(item.inputHashJcsSha256)
      expect(item.expectedRecord.inputHash).toBe(inputHash)
      const recordHash = hashCanonical({
        kind: item.expectedRecord.kind,
        inputHash,
        payload: item.expectedRecord.payload,
      })
      expect(recordHash).toBe(item.expectedRecordHash)
      expect(item.expectedRecord.recordHash).toBe(recordHash)
    }
  })

  it('keeps the oracle independent from application JCS and builder modules', () => {
    const source = readFileSync(ORACLE, 'utf8')
    expect(source).not.toMatch(/from\s+['"][^'"]*api\/_lib\//u)
    expect(source).not.toMatch(/parseFloat|\.toFixed\(/u)
  })
})

describe('§3.3 output byte grammar', () => {
  it.each(FIXTURE_NAMES)('%s validates every emitted output field', (filename) => {
    for (const item of fixtureRecords(pinned(filename))) expectRecordGrammar(item.expectedRecord)
  })

  it.each([
    ['indexLevel', isIndexLevel, ['1.000000000000', '0.000000000001'], ['0.000000000000', '01.000000000000', '1.0', '1e0']],
    ['dailyReturnPct', isDailyReturn, ['0.00000000', '-12.34567890'], ['-0.00000000', '+1.00000000', '01.00000000', '1.0000000']],
    ['weights.qty', (value) => POSITIVE_INTEGER.test(value), ['1', '1000'], ['0', '01', '-1', '1.0']],
    ['weights.numerator', (value) => POSITIVE_INTEGER.test(value), ['1', '2'], ['0', '+1', '1.0', '1e0']],
    ['weights.denominator', (value) => POSITIVE_INTEGER.test(value), ['1', '3'], ['0', '03', '-1', '1.0']],
    ['weights.prevClose', (value) => FIXED_CLOSE.test(value), ['0.0000', '2000000.0000'], ['00.0000', '+1.0000', '1.000', '1e0']],
    ['weights.close', (value) => FIXED_CLOSE.test(value), ['1.0000', '2000000.0001'], ['01.0000', '-1.0000', '1.00000', '1']],
  ])('%s accepts positive examples and refuses negative examples', (_field, validator, accepted, rejected) => {
    for (const value of accepted) expect(validator(value)).toBe(true)
    for (const value of rejected) expect(validator(value)).toBe(false)
  })
})

describe('tie proof and 30-date vector', () => {
  it('recomputes the exact ninth-place tie and both half-even output byte strings with BigInt', () => {
    const fixture = pinned('golden-tie-v1.json')
    const proof = fixture.rationalProof
    let previousValue = fraction(0n)
    let currentValue = fraction(0n)
    for (const weight of fixture.expectedRecord.payload.weights) {
      previousValue = plus(
        previousValue,
        times(fraction(BigInt(weight.qty)), decimalFraction(weight.prevClose))
      )
      currentValue = plus(
        currentValue,
        times(
          times(
            fraction(BigInt(weight.qty)),
            fraction(BigInt(weight.numerator), BigInt(weight.denominator))
          ),
          decimalFraction(weight.close)
        )
      )
    }
    const dailyReturn = plus(over(currentValue, previousValue), fraction(-1n))
    const percentReturn = times(dailyReturn, fraction(100n))
    expect(percentReturn).toEqual(
      fraction(BigInt(proof.numerator), BigInt(proof.denominator))
    )
    expect(terminatingDecimal(percentReturn)).toBe(proof.exactDecimalExpansion)
    const fractionalDigits = proof.exactDecimalExpansion.split('.')[1].padEnd(24, '0')
    expect(fractionalDigits[8]).toBe('5')
    expect([...fractionalDigits.slice(9)].every((digit) => digit === '0')).toBe(true)
    expect(testRoundHalfEven(percentReturn, Number(proof.halfEvenScale))).toBe(
      proof.expectedDailyReturnPctBytes
    )
    expect(fixture.expectedRecord.payload.dailyReturnPct).toBe(proof.expectedDailyReturnPctBytes)
    const exactIndex = times(
      decimalFraction(fixture.envelope.predecessor.indexLevel),
      plus(fraction(1n), dailyReturn)
    )
    expect(terminatingDecimal(exactIndex)).toBe(proof.exactIndexLevel)
    expect(testRoundHalfEven(exactIndex, 12)).toBe(proof.expectedIndexLevelBytes)
    expect(fixture.expectedRecord.payload.indexLevel).toBe(proof.expectedIndexLevelBytes)
  })

  it('pins exactly the decision §3.3 30 economic dates', () => {
    const fixture = pinned('golden-chain-30d-v1.json')
    const expectedDates = [
      '2026-06-01',
      '2026-06-02',
      '2026-06-03',
      '2026-06-04',
      '2026-06-05',
      '2026-06-08',
      '2026-06-09',
      '2026-06-10',
      '2026-06-11',
      '2026-06-12',
      '2026-06-15',
      '2026-06-16',
      '2026-06-17',
      '2026-06-18',
      '2026-06-22',
      '2026-06-23',
      '2026-06-24',
      '2026-06-25',
      '2026-06-26',
      '2026-06-29',
      '2026-06-30',
      '2026-07-01',
      '2026-07-02',
      '2026-07-03',
      '2026-07-06',
      '2026-07-07',
      '2026-07-08',
      '2026-07-09',
      '2026-07-10',
      '2026-07-13',
    ]
    expect(fixture.economicDates).toEqual(expectedDates)
    expect(fixture.observations).toHaveLength(30)
    expect(fixture.observations.map((item) => item.envelope.observationDate)).toEqual(expectedDates)
    expect(fixture.economicDates).not.toContain('2026-06-19')
  })

  it('pins every §3.3 policy, identity, holdings, close, certificate, and action vector', () => {
    const fixture = pinned('golden-chain-30d-v1.json')
    const policy = {
      rebalanceTiming: 'previous-close',
      instrumentScope: ['equity', 'etf'],
      dividendTreatment: 'raw-price-drop',
      corporateActionTreatment: 'certified-quantity-factor',
      coveragePolicy: 'all-eligible-or-break',
      indexBase: '1',
      drawdownDefinition: 'max-drawdown-whole-series',
    }
    const envelopeKeys = [
      'hashSchema',
      'calcVersion',
      'portfolioId',
      'observationDate',
      'policy',
      'predecessor',
      'holdings',
      'prices',
      'instrumentIdentities',
      'corporateActions',
      'coverageCertificates',
    ].sort()
    for (const [t, item] of fixture.observations.entries()) {
      const envelope = item.envelope
      expect(Object.keys(envelope).sort()).toEqual(envelopeKeys)
      expect(envelope.portfolioId).toBe('golden')
      expect(envelope.policy).toEqual(policy)
      expect(
        envelope.instrumentIdentities.map(({ code, market, instrumentType }) => ({
          code,
          market,
          instrumentType,
        }))
      ).toEqual([
        { code: '0050', market: 'twse', instrumentType: 'etf' },
        { code: '2330', market: 'twse', instrumentType: 'equity' },
      ])
      expect(
        envelope.coverageCertificates.map(
          ({ domain, code, market, periodStart, periodEnd, status, sources }) => ({
            domain,
            code,
            market,
            periodStart,
            periodEnd,
            status,
            sourceCount: sources.length,
          })
        )
      ).toEqual([
        {
          domain: 'quantity-actions',
          code: '0050',
          market: 'twse',
          periodStart: '2026-06-01',
          periodEnd: '2026-07-31',
          status: 'complete',
          sourceCount: 2,
        },
        {
          domain: 'quantity-actions',
          code: '2330',
          market: 'twse',
          periodStart: '2026-06-01',
          periodEnd: '2026-07-31',
          status: 'complete',
          sourceCount: 2,
        },
      ])
      expect(envelope.holdings.current.rows).toEqual([
        { code: '0050', qty: t >= 10 ? '4000' : '2000' },
        { code: '2330', qty: '1000' },
      ])
      const time = BigInt(t)
      const expected2330 = (1000n + 3n * time - (t >= 20 ? 10n : 0n)) * 10000n
      const expected0050 = t <= 9 ? (200n - time) * 10000n : (200n - time) * 5000n
      expect(envelope.prices.current.rows).toEqual([
        { code: '0050', close: testFixed4(expected0050) },
        { code: '2330', close: testFixed4(expected2330) },
      ])
      if (t === 0) {
        expect(envelope.predecessor).toBeNull()
        expect(envelope.holdings.previous).toBeNull()
        expect(envelope.prices.previous).toBeNull()
      } else {
        expect(envelope.predecessor.observationDate).toBe(fixture.economicDates[t - 1])
        expect(envelope.holdings.previous.economicDate).toBe(fixture.economicDates[t - 1])
        expect(envelope.prices.previous.marketDate).toBe(fixture.economicDates[t - 1])
      }
      if (t === 10) {
        expect(envelope.corporateActions).toHaveLength(1)
        expect(envelope.corporateActions[0]).toMatchObject({
          eventId: 'twse:0050:split:2026-06-15:ae1f249450af',
          code: '0050',
          market: 'twse',
          family: 'split',
          effectiveDate: '2026-06-15',
          numerator: '2',
          denominator: '1',
        })
      } else expect(envelope.corporateActions).toEqual([])
    }
  })
})
