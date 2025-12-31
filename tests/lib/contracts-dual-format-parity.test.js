// @ts-check
/**
 * `src/lib/contracts/index.js` (CJS, the operator `require()` surface documented in
 * `src/lib/contracts/README.md`) is GENERATED from `src/lib/contracts/index.mjs` (ESM,
 * the runtime import, the single authority) by a fixed whole-source transform — after
 * Codex R12 on #1117 showed a transform callback (`ArrayOf → slice(0, 2)`) drifting
 * through both structural and behavioural parity of two hand-maintained copies. The
 * first case pins that byte identity (and `check:contracts-cjs-twin` pins it in
 * `verify:local:static`); the rest are consumer-interop witnesses (Codex R2/R4): both expose the same names; EVERY exported schema has a
 * valid baseline both must accept with the same parsed data; from that baseline every
 * field is mutated (removed, null, wrong type, empty, number) and both must answer the
 * same (success flag, parsed data, issue code + path); a shared boundary corpus is run
 * on top; every exported schema's normalised JSON Schema is deep-equal across the twins
 * (Codex R10: a CJS `title.min(2)` drift passed the behavioural corpus); the two projection
 * helpers return the same output. Codex R4's blind spot —
 * CJS `CatalystEventSchema.eventSubType` narrowed to a number while a 22-input shared
 * corpus stayed green — is exactly the baseline-driven case: the valid event carries
 * `eventSubType: 'earnings-call'`.
 */
import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { z } from 'zod'
import * as esm from '../../src/lib/contracts/index.mjs'
import { cjsFromEsmSource } from '../../scripts/lib/contracts-cjs-from-esm.mjs'

const require = createRequire(import.meta.url)
const cjs = require('../../src/lib/contracts/index.js')

const namedEsm = Object.keys(esm)
  .filter((k) => k !== 'default')
  .sort()
// the CommonJS surface is the named exports and NOTHING else (Codex R16 on #1117: the
// generator had grown a `default` key the operator surface never had, and this filter
// hid it) — no filter on this side
const namedCjs = Object.keys(cjs).sort()

const pillar = {
  id: 'p1',
  name: 'demand',
  text: 'AI demand holds',
  evidence: ['q2'],
  status: 'ok',
  trend: 'up',
  lastChecked: '2026-09-09',
}
const risk = {
  id: 'r1',
  trigger: 'capex cut',
  mitigation: 'trim',
  watchedAt: '2026-09-09',
  text: 'watch capex',
  triggered: false,
}
const scorecard = {
  statement: 'own it',
  reason: 'moat',
  direction: 'long',
  conviction: 3,
  pillars: [pillar],
  risks: [risk],
  updateLog: [{ date: '2026-09-09', event: 'q2', pillarImpact: null, action: 'hold' }],
  targetPrice: 1000,
  stopLoss: 800,
  stopLossPercent: 10,
  invalidation: 'share loss',
  expectation: 'beat',
  status: 'active',
}
const event = {
  id: 'evt-1',
  ticker: '2330',
  code: '2330',
  date: '2026-09-09',
  title: 'event',
  recordType: 'event',
  eventType: 'earnings',
  eventSubType: 'earnings-call',
  eventTypeLabel: '法說',
  needsThesisReview: false,
  catalystType: 'scheduled',
  impact: 'high',
  relatedThesisIds: ['t1'],
  pillarImpact: [{ pillar: 'demand', direction: 'up' }],
  source: 'mops',
  confidence: 0.8,
}
const target = {
  firm: 'broker',
  target: 1000,
  date: '2026-09-09',
  stance: 'buy',
  source_url: 'https://example.test/report',
  evidence: 'note',
}
const fundamentals = {
  code: '2330',
  revenueMonth: '2026-08',
  revenueYoY: 12.5,
  revenueMoM: 3,
  quarter: '2026Q2',
  eps: 15,
  grossMargin: 55,
  roe: 30,
  source: 'mops',
  updatedAt: '2026-09-09',
  note: 'n',
}
const position = {
  code: '2330',
  name: '台積電',
  qty: 1000,
  cost: 500,
  price: 900,
  pnl: 400000,
  pct: 80,
  value: 900000,
  type: 'listed',
  note: 'core',
  replayedCostCandidate: 480,
  costRecoveryEvidence: { source: 'replay' },
}

/** Every exported `*Schema` needs a baseline both twins must accept. */
const VALID_BY_SCHEMA = {
  ThesisPillarSchema: pillar,
  ThesisRiskSchema: risk,
  ThesisScorecardSchema: scorecard,
  CatalystEventSchema: event,
  TargetReportSchema: target,
  FundamentalsEntrySchema: fundamentals,
  HoldingDossierSchema: {
    code: '2330',
    name: '台積電',
    position,
    thesis: scorecard,
    targets: [target],
    fundamentals,
    analystReports: [],
    events: [event],
    research: [],
    brainContext: 'ctx',
    freshness: {
      targets: 'fresh',
      fundamentals: 'fresh',
      events: 'fresh',
      research: 'stale',
      fetchedAt: { targets: '2026-09-09' },
      staleness: 'low',
      fallback: null,
    },
  },
  OperatingContextSchema: {
    currentSessionMode: 'morning',
    refreshBacklog: { tickers: ['2330'], reason: 'stale', staleMin: 5 },
    activeEvents: { count: 1, needsReview: 0, upcoming3Days: 1 },
    latestInsight: { source: 's', title: 't', linkToTab: 'news', at: '2026-09-09' },
    nextActionLabel: 'review',
    nextActionReason: 'event',
    topWarnings: [],
    evaluatedAt: '2026-09-09',
  },
  TradeParseRequestSchema: { systemPrompt: 'parse', base64: 'AAAA', mediaType: 'image/png' },
}

const BOUNDARY_CORPUS = [undefined, null, '', 'x', 0, 1, -1, NaN, true, [], {}, { id: 'x' }]

function summarise(result) {
  if (!result) return { success: false, issues: ['no-result'] }
  return {
    success: result.success,
    issues: result.success
      ? []
      : result.error.issues.map((i) => `${i.path.join('.')}:${i.code}`).sort(),
    data: result.success ? result.data : undefined,
  }
}

/** Field-level mutants of a valid object: removed, null, wrong type, empty string, number. */
function* fieldMutants(valid) {
  for (const key of Object.keys(valid)) {
    const { [key]: _omit, ...without } = valid
    void _omit
    yield [`${key}: removed`, without]
    yield [`${key}: null`, { ...valid, [key]: null }]
    yield [`${key}: number`, { ...valid, [key]: 12345 }]
    yield [`${key}: empty string`, { ...valid, [key]: '' }]
    yield [`${key}: object`, { ...valid, [key]: { nested: true } }]
    yield [`${key}: array`, { ...valid, [key]: [1, 2] }]
  }
  yield ['extra key', { ...valid, __extra: 'passthrough' }]
}

describe('contracts CJS/ESM twins stay in parity', () => {
  it('SINGLE AUTHORITY (Codex R12 on #1117): the CJS file is byte-for-byte the fixed transform of the ESM file, and a fresh Node process can require() it', () => {
    const esmSource = readFileSync('src/lib/contracts/index.mjs', 'utf8')
    const cjsSource = readFileSync('src/lib/contracts/index.js', 'utf8')
    expect(cjsSource).toBe(cjsFromEsmSource(esmSource))
    // the operator surface documented in README.md, observed from outside this process
    const probe = spawnSync(
      process.execPath,
      [
        '-e',
        "const c = require('./src/lib/contracts/index.js'); process.stdout.write(Object.keys(c).sort().join(','))",
      ],
      { encoding: 'utf8' }
    )
    expect(probe.status).toBe(0)
    expect(probe.stdout.split(',')).toEqual(namedEsm)
  })

  it('expose the same named exports', () => {
    expect(namedCjs).toEqual(namedEsm)
    expect(namedEsm.length).toBeGreaterThanOrEqual(11)
  })

  it('every exported schema has the same JSON Schema in both twins — STRUCTURAL parity, not only the behavioural corpus (Codex R10)', () => {
    // Codex R10 on #1117: a CJS `title: min(1) → min(2)` passed the baseline + field-mutant
    // corpus 5/5 (a one-character title is ESM-accept / CJS-reject). The normalised JSON
    // Schema of each twin exposes that drift as `title.minLength 1 != 2`.
    const schemas = namedEsm.filter((k) => k.endsWith('Schema'))
    expect(schemas.length).toBeGreaterThanOrEqual(9)
    for (const name of schemas) {
      const a = z.toJSONSchema(esm[name], { unrepresentable: 'any' })
      const b = z.toJSONSchema(cjs[name], { unrepresentable: 'any' })
      expect({ name, schema: b }).toEqual({ name, schema: a })
      // the structure is not vacuous: every schema is an object with named properties
      expect(a.type, name).toBe('object')
      expect(Object.keys(a.properties || {}).length, name).toBeGreaterThan(0)
    }
  })

  it('every exported schema has a valid baseline that BOTH twins accept with the same parsed data', () => {
    const schemas = namedEsm.filter((k) => k.endsWith('Schema'))
    expect(schemas.sort()).toEqual(Object.keys(VALID_BY_SCHEMA).sort())
    for (const name of schemas) {
      const a = summarise(esm[name].safeParse(VALID_BY_SCHEMA[name]))
      const b = summarise(cjs[name].safeParse(VALID_BY_SCHEMA[name]))
      expect(a.success, `${name} (esm) rejected its baseline: ${a.issues.join(', ')}`).toBe(true)
      expect(b.success, `${name} (cjs) rejected its baseline: ${b.issues.join(', ')}`).toBe(true)
      expect({ name, data: a.data }).toEqual({ name, data: b.data })
    }
  })

  it('every field of every baseline, mutated six ways, gets the same verdict from both twins', () => {
    for (const [name, valid] of Object.entries(VALID_BY_SCHEMA)) {
      for (const [label, input] of fieldMutants(valid)) {
        const a = summarise(esm[name].safeParse(input))
        const b = summarise(cjs[name].safeParse(input))
        expect({ name, label, a }).toEqual({ name, label, a: b })
      }
    }
  })

  it('the shared boundary corpus gets the same verdict from both twins', () => {
    for (const name of Object.keys(VALID_BY_SCHEMA)) {
      for (const input of BOUNDARY_CORPUS) {
        const a = summarise(esm[name].safeParse(input))
        const b = summarise(cjs[name].safeParse(input))
        expect({ name, input, a }).toEqual({ name, input, a: b })
      }
    }
  })

  it('both projection helpers return the same output on the same inputs', () => {
    const inputs = [
      ...BOUNDARY_CORPUS,
      position,
      VALID_BY_SCHEMA.HoldingDossierSchema,
      { position },
    ]
    for (const name of ['projectHoldingPositionForModel', 'projectHoldingDossierForModel']) {
      expect(typeof esm[name]).toBe('function')
      expect(typeof cjs[name]).toBe('function')
      for (const input of inputs) {
        let a
        let b
        try {
          a = { value: esm[name](input) }
        } catch (error) {
          a = { threw: String(error?.name) }
        }
        try {
          b = { value: cjs[name](input) }
        } catch (error) {
          b = { threw: String(error?.name) }
        }
        expect({ name, input, a }).toEqual({ name, input, a: b })
      }
    }
  })
})

it('round-trips null report day, source identity and independent raw conflict ledger in both formats', () => {
  const report = {
    firm: 'Firm A',
    target: 120,
    date: null,
    sourceUrl: 'https://example.test/report',
    documentHash: 'fixture-hash',
    observationId: 'one',
    provenance: { evidenceKind: 'unknown' },
  }
  const dossier = {
    code: 'SYNTH',
    name: 'Synthetic',
    targets: [report],
    targetConflicts: [
      {
        key: '["SYNTH","Firm A","2026-10-09"]',
        code: 'SYNTH',
        firm: 'Firm A',
        date: '2026-10-09',
        resolved: false,
        observations: [report, { ...report, target: 140 }],
      },
    ],
  }
  for (const contracts of [esm, cjs]) {
    const parsed = contracts.HoldingDossierSchema.parse(dossier)
    expect(parsed.targets[0]).toEqual(report)
    expect(parsed.targetConflicts).toEqual(dossier.targetConflicts)
  }
})
