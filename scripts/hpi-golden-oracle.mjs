#!/usr/bin/env node
// @ts-check
/**
 * Independent golden oracle for the HPI v1 record contract.
 *
 * This file deliberately imports no application or api/_lib code. RFC 8785
 * canonicalization, SHA-256, decimal parsing, rational arithmetic, and rounding
 * all live here so the future builder cannot share an implementation with its
 * byte oracle.
 *
 * Usage:
 *   node scripts/hpi-golden-oracle.mjs --write tests/fixtures/hpi/
 *   node scripts/hpi-golden-oracle.mjs --check tests/fixtures/hpi/
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DECISION = 'docs/decisions/2026-09-09-holdings-price-index.md'
const CALC_VERSION = 'hpi-v1'
const HASH_SCHEMA = 'hpi-envelope-v1'
const PORTFOLIO_ID = 'golden'

const POLICY = Object.freeze({
  rebalanceTiming: 'previous-close',
  instrumentScope: ['equity', 'etf'],
  dividendTreatment: 'raw-price-drop',
  corporateActionTreatment: 'certified-quantity-factor',
  coveragePolicy: 'all-eligible-or-break',
  indexBase: '1',
  drawdownDefinition: 'max-drawdown-whole-series',
})

const ECONOMIC_DATES = Object.freeze([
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
])

/** @typedef {{ numerator: bigint, denominator: bigint }} Rational */

/** @param {bigint} value */
function abs(value) {
  return value < 0n ? -value : value
}

/** @param {bigint} left @param {bigint} right */
function gcd(left, right) {
  let a = abs(left)
  let b = abs(right)
  while (b !== 0n) {
    const remainder = a % b
    a = b
    b = remainder
  }
  return a
}

/** @param {bigint} numerator @param {bigint} [denominator] @returns {Rational} */
function rational(numerator, denominator = 1n) {
  if (denominator === 0n) throw new Error('rational denominator must not be zero')
  const sign = denominator < 0n ? -1n : 1n
  const divisor = gcd(numerator, denominator)
  return {
    numerator: (numerator / divisor) * sign,
    denominator: abs(denominator / divisor),
  }
}

/** @param {Rational} left @param {Rational} right */
function add(left, right) {
  return rational(
    left.numerator * right.denominator + right.numerator * left.denominator,
    left.denominator * right.denominator
  )
}

/** @param {Rational} left @param {Rational} right */
function subtract(left, right) {
  return add(left, rational(-right.numerator, right.denominator))
}

/** @param {Rational} left @param {Rational} right */
function multiply(left, right) {
  return rational(left.numerator * right.numerator, left.denominator * right.denominator)
}

/** @param {Rational} left @param {Rational} right */
function divide(left, right) {
  if (right.numerator === 0n) throw new Error('division by zero')
  return rational(left.numerator * right.denominator, left.denominator * right.numerator)
}

/** @param {string} value @returns {Rational} */
function decimalRational(value) {
  const match = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/u.exec(value)
  if (!match) throw new Error(`non-canonical decimal: ${value}`)
  const fraction = match[3] ?? ''
  const sign = match[1] === '-' ? -1n : 1n
  const digits = BigInt(`${match[2]}${fraction}`)
  return rational(sign * digits, 10n ** BigInt(fraction.length))
}

/**
 * §1.2 line 53 and §3.3 lines 123-124: rational results round half-even only
 * once, at their declared output scale. A rounded negative zero is normalized.
 *
 * @param {Rational} value
 * @param {number} scale
 */
function roundHalfEven(value, scale) {
  const negative = value.numerator < 0n
  const scaledNumerator = abs(value.numerator) * 10n ** BigInt(scale)
  let quotient = scaledNumerator / value.denominator
  const remainder = scaledNumerator % value.denominator
  const comparison = remainder * 2n - value.denominator
  if (comparison > 0n || (comparison === 0n && quotient % 2n === 1n)) quotient += 1n
  const digits = quotient.toString().padStart(scale + 1, '0')
  const integer = digits.slice(0, -scale) || '0'
  const fraction = scale === 0 ? '' : `.${digits.slice(-scale)}`
  return `${negative && quotient !== 0n ? '-' : ''}${integer}${fraction}`
}

/**
 * Minimal, independent RFC 8785 serializer for the JSON value domain used by
 * these fixtures. Object keys use ECMAScript/UTF-16 lexical order. Numbers are
 * limited to finite JSON numbers; hashed HPI numeric values themselves are
 * strings except the coverage counters required by §3.3 line 127.
 *
 * @param {unknown} value
 * @returns {string}
 */
function jcs(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('JCS refuses a non-finite number')
    return JSON.stringify(Object.is(value, -0) ? 0 : value)
  }
  if (Array.isArray(value)) return `[${value.map((item) => jcs(item)).join(',')}]`
  if (typeof value === 'object') {
    const object = /** @type {Record<string, unknown>} */ (value)
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${jcs(object[key])}`)
      .join(',')}}`
  }
  throw new Error(`JCS refuses ${typeof value}`)
}

/** @param {string} bytes */
function sha256(bytes) {
  return createHash('sha256').update(bytes, 'utf8').digest('hex')
}

/** @param {unknown} value */
function hashJcs(value) {
  return sha256(jcs(value))
}

const POLICY_HASH = hashJcs(POLICY)

/** @param {string} label */
function syntheticHash(label) {
  return sha256(`hpi-golden-v1:${label}`)
}

/** @param {string} date @param {Array<{code: string, qty: string}>} rows */
function holdingsSnapshot(date, rows) {
  return {
    economicDate: date,
    sealedAt: `${date}T14:00:00.000Z`,
    sourceKey: `holdings-evidence/portfolios/${PORTFOLIO_ID}/${date}.json`,
    sourceRecordHash: syntheticHash(`holdings:${date}:${jcs(rows)}`),
    supersession: null,
    rows,
  }
}

/** @param {string} date @param {Array<{code: string, close: string}>} rows */
function priceSnapshot(date, rows) {
  return {
    marketDate: date,
    sourceKey: `close-price/${date}.json`,
    sourceRecordHash: syntheticHash(`prices:${date}:${jcs(rows)}`),
    supersession: null,
    rows,
  }
}

const IDENTITIES = Object.freeze([
  {
    code: '0050',
    market: 'twse',
    instrumentType: 'etf',
    sourceKey: 'security-master/identities/0050.json',
    sourceRecordHash: syntheticHash('identity:0050:twse:etf'),
  },
  {
    code: '2330',
    market: 'twse',
    instrumentType: 'equity',
    sourceKey: 'security-master/identities/2330.json',
    sourceRecordHash: syntheticHash('identity:2330:twse:equity'),
  },
])

/** @param {'0050'|'2330'} code */
function certificate(code) {
  const instrumentType = code === '0050' ? 'etf' : 'equity'
  const prefix = `corporate-action-manifests/twse/${code}/2026-06-01_2026-07-31`
  return {
    domain: 'quantity-actions',
    code,
    market: 'twse',
    periodStart: '2026-06-01',
    periodEnd: '2026-07-31',
    status: 'complete',
    sources: [
      {
        sourceKey: `${prefix}/finmind/v1.json`,
        sourceRecordHash: syntheticHash(`certificate:${code}:${instrumentType}:finmind`),
      },
      {
        sourceKey: `${prefix}/official/v1.json`,
        sourceRecordHash: syntheticHash(`certificate:${code}:${instrumentType}:official`),
      },
    ],
  }
}

const CERTIFICATES = Object.freeze([certificate('0050'), certificate('2330')])

const SPLIT_ACTION = Object.freeze({
  // Decision v23, §3.3 golden paragraph end: mirror the §2.4 eventId grammar.
  eventId: `twse:0050:split:2026-06-15:${sha256('golden-0050-split').slice(0, 12)}`,
  code: '0050',
  market: 'twse',
  family: 'split',
  effectiveDate: '2026-06-15',
  numerator: '2',
  denominator: '1',
  sources: [
    {
      sourceKey: `corporate-action-raw/${syntheticHash('0050-split-finmind-row')}.json`,
      sourceRecordHash: syntheticHash('0050-split-finmind-row'),
    },
    {
      sourceKey: `corporate-action-raw/${syntheticHash('0050-split-official-row')}.json`,
      sourceRecordHash: syntheticHash('0050-split-official-row'),
    },
  ].sort((left, right) => (left.sourceKey < right.sourceKey ? -1 : 1)),
})

/** @param {number} t */
function chainHoldings(t) {
  return [
    { code: '0050', qty: t >= 10 ? '4000' : '2000' },
    { code: '2330', qty: '1000' },
  ]
}

/** @param {number} t */
function chainPrices(t) {
  const time = BigInt(t)
  const tsmcScaled = (1000n + 3n * time - (t >= 20 ? 10n : 0n)) * 10000n
  const etfScaled = t <= 9 ? (200n - time) * 10000n : (200n - time) * 5000n
  return [
    { code: '0050', close: fixed4FromScaledInteger(etfScaled) },
    { code: '2330', close: fixed4FromScaledInteger(tsmcScaled) },
  ]
}

/** @param {bigint} scaled */
function fixed4FromScaledInteger(scaled) {
  const digits = scaled.toString().padStart(5, '0')
  return `${digits.slice(0, -4)}.${digits.slice(-4)}`
}

/** @param {string} firstObservationDate */
function seriesId(firstObservationDate) {
  return hashJcs({
    portfolioId: PORTFOLIO_ID,
    policyHash: POLICY_HASH,
    calcVersion: CALC_VERSION,
    firstObservationDate,
  }).slice(0, 16)
}

/** @param {Array<{code: string, market: string, instrumentType: string}>} identities */
function identityMap(identities) {
  return new Map(identities.map((identity) => [identity.code, identity]))
}

/** @param {Array<{code: string, qty: string}>} holdings @param {Array<{code: string, instrumentType: string}>} identities */
function countCoverage(holdings, identities) {
  const heldCount = holdings.length
  const eligibleCount = holdings.filter((row) =>
    POLICY.instrumentScope.includes(identityMap(identities).get(row.code)?.instrumentType ?? '')
  ).length
  return {
    heldCount,
    eligibleCount,
    pricedCount: eligibleCount,
    excludedCount: 0,
    excluded: [],
  }
}

/** @param {string} inputHash @param {'candidate'|'rejected'} kind @param {Record<string, unknown>} payload */
function sealRecord(inputHash, kind, payload) {
  const recordHash = hashJcs({ kind, inputHash, payload })
  return { kind, inputHash, recordHash, payload }
}

/**
 * Compute one known-valid golden envelope with exact rationals. This is not an
 * application validator: malformed vectors are rejected by assertions while
 * the independent oracle stays intentionally small.
 *
 * §1.2 line 53 and §3.3 line 124: if half-even round12 produces zero, emit the
 * `index_underflow` rejected record instead of candidate zero bytes.
 *
 * @param {Record<string, any>} envelope
 */
function buildRecord(envelope) {
  const inputHash = hashJcs(envelope)
  const seed = envelope.predecessor === null
  const evaluationHoldings = seed ? envelope.holdings.current.rows : envelope.holdings.previous.rows
  const coverage = countCoverage(evaluationHoldings, envelope.instrumentIdentities)
  if (seed) {
    const payload = {
      seriesId: seriesId(envelope.observationDate),
      policyHash: POLICY_HASH,
      calcVersion: CALC_VERSION,
      observationDate: envelope.observationDate,
      previousDate: null,
      linked: false,
      indexLevel: '1.000000000000',
      dailyReturnPct: null,
      weights: [],
      coverage,
    }
    return sealRecord(inputHash, 'candidate', payload)
  }

  const previousPrices = new Map(envelope.prices.previous.rows.map((row) => [row.code, row.close]))
  const currentPrices = new Map(envelope.prices.current.rows.map((row) => [row.code, row.close]))
  const identities = identityMap(envelope.instrumentIdentities)
  /** @type {Rational} */
  let previousValue = rational(0n)
  /** @type {Rational} */
  let currentValue = rational(0n)
  const weights = []
  for (const holding of evaluationHoldings) {
    if (!POLICY.instrumentScope.includes(identities.get(holding.code)?.instrumentType ?? '')) continue
    const relevantActions = envelope.corporateActions.filter(
      (action) =>
        action.code === holding.code &&
        action.effectiveDate > envelope.prices.previous.marketDate &&
        action.effectiveDate <= envelope.observationDate
    )
    let factor = rational(1n)
    for (const action of relevantActions) {
      factor = multiply(factor, rational(BigInt(action.numerator), BigInt(action.denominator)))
    }
    const quantity = rational(BigInt(holding.qty))
    const previousClose = decimalRational(previousPrices.get(holding.code))
    const currentClose = decimalRational(currentPrices.get(holding.code))
    previousValue = add(previousValue, multiply(quantity, previousClose))
    currentValue = add(currentValue, multiply(multiply(quantity, factor), currentClose))
    weights.push({
      code: holding.code,
      qty: holding.qty,
      numerator: factor.numerator.toString(),
      denominator: factor.denominator.toString(),
      prevClose: roundHalfEven(previousClose, 4),
      close: roundHalfEven(currentClose, 4),
    })
  }
  const dailyReturn = subtract(divide(currentValue, previousValue), rational(1n))
  const exactIndex = multiply(
    decimalRational(envelope.predecessor.indexLevel),
    add(rational(1n), dailyReturn)
  )
  const indexLevel = roundHalfEven(exactIndex, 12)
  if (indexLevel === '0.000000000000') {
    return sealRecord(inputHash, 'rejected', {
      observationDate: envelope.observationDate,
      reason: 'index_underflow',
      codeDetails: [],
      globalDetail: null,
      coverage,
    })
  }
  const payload = {
    seriesId: envelope.predecessor.seriesId,
    policyHash: POLICY_HASH,
    calcVersion: CALC_VERSION,
    observationDate: envelope.observationDate,
    previousDate: envelope.predecessor.observationDate,
    linked: true,
    indexLevel,
    dailyReturnPct: roundHalfEven(multiply(dailyReturn, rational(100n)), 8),
    weights,
    coverage,
  }
  return sealRecord(inputHash, 'candidate', payload)
}

/**
 * @param {number} t
 * @param {ReturnType<typeof buildRecord>|null} previousRecord
 */
function chainEnvelope(t, previousRecord) {
  const observationDate = ECONOMIC_DATES[t]
  const previousDate = t === 0 ? null : ECONOMIC_DATES[t - 1]
  if ((t === 0) !== (previousRecord === null)) throw new Error(`bad predecessor at t=${t}`)
  return {
    hashSchema: HASH_SCHEMA,
    calcVersion: CALC_VERSION,
    portfolioId: PORTFOLIO_ID,
    observationDate,
    policy: POLICY,
    predecessor:
      previousRecord === null
        ? null
        : {
            kind: 'candidate',
            observationDate: previousDate,
            seriesId: previousRecord.payload.seriesId,
            recordHash: previousRecord.recordHash,
            indexLevel: previousRecord.payload.indexLevel,
            policyHash: POLICY_HASH,
            calcVersion: CALC_VERSION,
          },
    holdings: {
      previous: previousDate === null ? null : holdingsSnapshot(previousDate, chainHoldings(t - 1)),
      current: holdingsSnapshot(observationDate, chainHoldings(t)),
    },
    prices: {
      previous: previousDate === null ? null : priceSnapshot(previousDate, chainPrices(t - 1)),
      current: priceSnapshot(observationDate, chainPrices(t)),
    },
    instrumentIdentities: IDENTITIES,
    corporateActions: t === 10 ? [SPLIT_ACTION] : [],
    coverageCertificates: CERTIFICATES,
  }
}

function makeChainObservations() {
  const observations = []
  /** @type {ReturnType<typeof buildRecord>|null} */
  let predecessor = null
  for (let t = 0; t < ECONOMIC_DATES.length; t += 1) {
    const envelope = chainEnvelope(t, predecessor)
    const expectedRecord = buildRecord(envelope)
    if (expectedRecord.kind !== 'candidate') throw new Error(`unexpected rejection at t=${t}`)
    observations.push({
      t,
      envelope,
      inputHashJcsSha256: expectedRecord.inputHash,
      expectedIndexLevel: expectedRecord.payload.indexLevel,
      expectedDailyReturnPct: expectedRecord.payload.dailyReturnPct,
      expectedRecordHash: expectedRecord.recordHash,
      expectedRecord,
    })
    predecessor = expectedRecord
  }
  return observations
}

function tieFixtures() {
  const previousDate = '2026-07-14'
  const observationDate = '2026-07-15'
  const tieRows = [
    { code: '0050', qty: '1' },
    { code: '2330', qty: '1' },
  ]
  const previousPrices = [
    { code: '0050', close: '1.0000' },
    { code: '2330', close: '1999999.0000' },
  ]
  const currentPrices = [
    { code: '0050', close: '1.0000' },
    { code: '2330', close: '1999999.0001' },
  ]
  const predecessorEnvelope = {
    hashSchema: HASH_SCHEMA,
    calcVersion: CALC_VERSION,
    portfolioId: PORTFOLIO_ID,
    observationDate: previousDate,
    policy: POLICY,
    predecessor: null,
    holdings: { previous: null, current: holdingsSnapshot(previousDate, tieRows) },
    prices: {
      previous: null,
      current: priceSnapshot(previousDate, previousPrices),
    },
    instrumentIdentities: IDENTITIES,
    corporateActions: [],
    coverageCertificates: CERTIFICATES,
  }
  const predecessorRecord = buildRecord(predecessorEnvelope)
  const envelope = {
    hashSchema: HASH_SCHEMA,
    calcVersion: CALC_VERSION,
    portfolioId: PORTFOLIO_ID,
    observationDate,
    policy: POLICY,
    predecessor: {
      kind: 'candidate',
      observationDate: previousDate,
      seriesId: predecessorRecord.payload.seriesId,
      recordHash: predecessorRecord.recordHash,
      indexLevel: predecessorRecord.payload.indexLevel,
      policyHash: POLICY_HASH,
      calcVersion: CALC_VERSION,
    },
    holdings: {
      previous: holdingsSnapshot(previousDate, tieRows),
      current: holdingsSnapshot(observationDate, tieRows),
    },
    prices: {
      previous: priceSnapshot(previousDate, previousPrices),
      current: priceSnapshot(observationDate, currentPrices),
    },
    instrumentIdentities: IDENTITIES,
    corporateActions: [],
    coverageCertificates: CERTIFICATES,
  }
  const expectedRecord = buildRecord(envelope)
  return {
    predecessor: {
      envelope: predecessorEnvelope,
      inputHashJcsSha256: predecessorRecord.inputHash,
      expectedRecordHash: predecessorRecord.recordHash,
      expectedRecord: predecessorRecord,
    },
    envelope,
    inputHashJcsSha256: expectedRecord.inputHash,
    expectedRecordHash: expectedRecord.recordHash,
    expectedRecord,
  }
}

function assertUnderflowDecision() {
  const previousDate = '2026-07-16'
  const observationDate = '2026-07-17'
  const rows = [{ code: '2330', qty: '1' }]
  const envelope = {
    hashSchema: HASH_SCHEMA,
    calcVersion: CALC_VERSION,
    portfolioId: PORTFOLIO_ID,
    observationDate,
    policy: POLICY,
    predecessor: {
      kind: 'candidate',
      observationDate: previousDate,
      seriesId: syntheticHash('underflow-series').slice(0, 16),
      recordHash: syntheticHash('underflow-predecessor'),
      indexLevel: '0.000000000001',
      policyHash: POLICY_HASH,
      calcVersion: CALC_VERSION,
    },
    holdings: {
      previous: holdingsSnapshot(previousDate, rows),
      current: holdingsSnapshot(observationDate, rows),
    },
    prices: {
      previous: priceSnapshot(previousDate, [{ code: '2330', close: '1.0000' }]),
      current: priceSnapshot(observationDate, [{ code: '2330', close: '0.4000' }]),
    },
    instrumentIdentities: [IDENTITIES[1]],
    corporateActions: [],
    coverageCertificates: [CERTIFICATES[1]],
  }
  const record = buildRecord(envelope)
  if (record.kind !== 'rejected' || record.payload.reason !== 'index_underflow') {
    throw new Error('§1.2/§3.3 index_underflow self-check failed')
  }
}

export function generateFixtures() {
  assertUnderflowDecision()
  const observations = makeChainObservations()
  const tie = tieFixtures()
  const seed = observations[0]
  const link = observations[1]
  return new Map([
    [
      'golden-seed-v1.json',
      {
        fixtureVersion: 'hpi-golden-seed-v1',
        decision: `${DECISION} §3.3`,
        t: seed.t,
        envelope: seed.envelope,
        inputHashJcsSha256: seed.inputHashJcsSha256,
        expectedRecordHash: seed.expectedRecordHash,
        expectedRecord: seed.expectedRecord,
      },
    ],
    [
      'golden-link-v1.json',
      {
        fixtureVersion: 'hpi-golden-link-v1',
        decision: `${DECISION} §3.3`,
        t: link.t,
        envelope: link.envelope,
        inputHashJcsSha256: link.inputHashJcsSha256,
        expectedRecordHash: link.expectedRecordHash,
        expectedRecord: link.expectedRecord,
      },
    ],
    [
      'golden-chain-30d-v1.json',
      {
        fixtureVersion: 'hpi-golden-chain-30d-v1',
        decision: `${DECISION} §3.3`,
        economicDates: ECONOMIC_DATES,
        observations,
      },
    ],
    [
      'golden-tie-v1.json',
      {
        fixtureVersion: 'hpi-golden-tie-v1',
        decision: `${DECISION} §3.3 half-even tie`,
        rationalProof: {
          formula:
            '100 * (((1 * 1.0000) + (1 * 1999999.0001)) / ((1 * 1.0000) + (1 * 1999999.0000)) - 1)',
          numerator: '1',
          denominator: '200000000',
          exactDecimalExpansion: '0.000000005',
          ninthDecimalDigit: '5',
          followingDigits: '0 (terminating)',
          halfEvenScale: '8',
          expectedDailyReturnPctBytes: expectedRecordField(tie.expectedRecord, 'dailyReturnPct'),
          exactIndexLevel: '1.00000000005',
          expectedIndexLevelBytes: expectedRecordField(tie.expectedRecord, 'indexLevel'),
        },
        predecessor: tie.predecessor,
        envelope: tie.envelope,
        inputHashJcsSha256: tie.inputHashJcsSha256,
        expectedRecordHash: tie.expectedRecordHash,
        expectedRecord: tie.expectedRecord,
      },
    ],
  ])
}

/** @param {ReturnType<typeof buildRecord>} record @param {'dailyReturnPct'|'indexLevel'} field */
function expectedRecordField(record, field) {
  if (record.kind !== 'candidate') throw new Error(`tie unexpectedly produced ${record.kind}`)
  return record.payload[field]
}

/** @param {unknown} fixture */
function fixtureBytes(fixture) {
  return `${JSON.stringify(fixture, null, 2)}\n`
}

/** @param {string[]} argv */
function parseArgs(argv) {
  if (argv.length !== 2 || !['--write', '--check'].includes(argv[0]) || !argv[1]) {
    throw new Error('usage: hpi-golden-oracle.mjs --write|--check <fixture-directory>')
  }
  return { mode: argv[0].slice(2), directory: path.resolve(argv[1]) }
}

/** @param {string[]} argv */
export async function run(argv) {
  const { mode, directory } = parseArgs(argv)
  const fixtures = generateFixtures()
  if (mode === 'write') await mkdir(directory, { recursive: true })
  const mismatches = []
  for (const [filename, fixture] of fixtures) {
    const expected = fixtureBytes(fixture)
    const destination = path.join(directory, filename)
    if (mode === 'write') {
      await writeFile(destination, expected, 'utf8')
      process.stdout.write(`wrote ${filename} ${Buffer.byteLength(expected)} bytes ${sha256(expected)}\n`)
      continue
    }
    let actual = null
    try {
      actual = await readFile(destination, 'utf8')
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error
    }
    if (actual !== expected) mismatches.push(filename)
    else process.stdout.write(`ok ${filename} ${Buffer.byteLength(expected)} bytes ${sha256(expected)}\n`)
  }
  if (mismatches.length > 0) {
    throw new Error(`fixture byte mismatch: ${mismatches.join(', ')}`)
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  run(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error?.stack || error}\n`)
    process.exitCode = 1
  })
}
