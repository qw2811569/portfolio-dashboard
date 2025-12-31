// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  cpSync,
  renameSync,
  existsSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import * as api from '../../scripts/lib/shared-tw-refdata.mjs'
import {
  loadInputs,
  writeCandidate,
  REPO_ROOT,
  main,
} from '../../scripts/replay-shared-tw-refdata.mjs'

const evidence = resolve(REPO_ROOT, '.tmp/shared-refdata-step1', `tests-${process.pid}`)
mkdirSync(evidence, { recursive: true })
const input = loadInputs('docs/specs/shared-refdata-v1')
const copy = (x) => structuredClone(x)
function freshInput() {
  return {
    ...copy(input),
    stored: Object.fromEntries(Object.entries(input.stored).map(([k, b]) => [k, Buffer.from(b)])),
    bodies: Object.fromEntries(Object.entries(input.bodies).map(([k, b]) => [k, Buffer.from(b)])),
  }
}
const value = () => ({
  name: 'pre_transfer_close',
  value: '123.7500',
  unit: 'TWD/share',
  basis: 'synthetic official reference; NOT REAL MARKET DATA',
  evidenceRef: { path: 'raw/synthetic.json', bodySha256: 'a'.repeat(64), locator: 'row=1' },
  missingReason: null,
})
const comparison = () => ({
  comparisonBasis: 'pre_transfer_close',
  values: [value(), { ...value(), name: 'underwriting_price', value: '999' }],
  status: 'effective',
  ruleVersion: 'synthetic-reviewed-rule',
  sessionFrom: '2026-10-16',
  sessionTo: '2026-10-16',
  limitState: 'limited',
})
const assignments = () => [
  {
    securityId: 'twsec:test1',
    market: 'TPEx',
    code: '8908',
    instrumentType: 'common_stock',
    validFrom: '2020-01-01',
    validTo: '2026-10-16',
  },
  {
    securityId: 'twsec:test1',
    market: 'TWSE',
    code: '8908',
    instrumentType: 'common_stock',
    validFrom: '2026-10-16',
    validTo: '2026-10-23',
  },
  {
    securityId: 'twsec:test2',
    market: 'TWSE',
    code: '8908',
    instrumentType: 'common_stock',
    validFrom: '2026-10-23',
    validTo: null,
  },
]
const c2 = (sourceStatus = 'announced') => {
  const p = pack(),
    r = p.manifest.rawRefs[0],
    record = p.factIndex.observations[0].records[0].record
  p.factIndex.observations[0].records[0].record.status = sourceStatus
  p.factIndex.observations[0].quotes = [
    { securityId: record.securityId, market: 'TWSE', sessionDate: record.effectiveDate },
  ]
  sealFixture(p)
  const evidenceRef = record.evidenceRefs[0]
  return {
    event: {
      ...copy(record),
      market: 'TWSE',
      announcementVerified: true,
      acquiredAt: r.acquiredAt,
      acquisitionEvidence: copy(r.acquisitionEvidence),
    },
    quote: {
      securityId: record.securityId,
      market: 'TWSE',
      sessionDate: record.effectiveDate,
      official: true,
      rowPresent: true,
      acquiredAt: r.acquiredAt,
      evidenceRef: copy(evidenceRef),
      acquisitionEvidence: copy(r.acquisitionEvidence),
    },
    deadline: '2026-10-16T14:15:00+08:00',
    context: {
      factIndex: p.factIndex,
      trust: p.trust,
      rawRefs: p.manifest.rawRefs,
      rawBodies: p.rawBodies,
    },
  }
}
const day = () => ({
  date: '2026-10-23',
  TWSE: { coverage: 'complete', state: 'confirmed_open' },
  TPEx: { coverage: 'complete', state: 'confirmed_open' },
  snapshotComplete: true,
})
const walkContext = (date = '2026-10-23') => ({
  targetDate: date,
  phase: 'postclose',
  today: { ...day(), date },
  closedAfter: `${date}T14:15:00+08:00`,
})
function pack(change = () => {}) {
  const raw = Buffer.from('{"synthetic":true}'),
    bodySha256 = api.sha256(raw)
  const evidenceRef = { path: `raw/${bodySha256}.body`, bodySha256, locator: 'row=1' }
  const observation = {
    observationId: `sha256:${bodySha256}`,
    exactUrl: 'https://www.twse.com.tw/synthetic-test',
    requestParams: {},
    acquiredAt: '2026-10-16T14:00:00+08:00',
    declaredPublishedAt: null,
    bodySha256,
    bodyBytes: raw.length,
    locator: 'row=1',
    sourceOwner: 'SYNTHETIC_TEST_ONLY',
    evidenceClass: 'synthetic-test-only',
    acquisitionEvidence: {
      kind: 'collector-receipt',
      receipt: {
        exactUrl: 'https://www.twse.com.tw/synthetic-test',
        requestParams: {},
        httpStatus: 200,
        bodySha256,
        acquiredAt: '2026-10-16T14:00:00+08:00',
      },
    },
  }
  const row = {
    eventId: 'synthetic:event',
    securityId: 'twsec:test1',
    kind: 'market_transfer',
    announcedAt: '2026-10-15T14:00:00+08:00',
    effectiveDate: '2026-10-16',
    validTo: null,
    fromMarket: 'TPEx',
    toMarket: 'TWSE',
    evidenceRefs: [evidenceRef],
    status: 'announced',
    statusAsOf: '2026-10-16T14:15:00+08:00',
  }
  const bytes = Buffer.from(api.jcs([row]))
  const args = {
    manifest: {
      schemaVersion: 'tw-refdata/v1',
      rulesVersion: 'synthetic-rule/v1',
      releaseId: 'SYNTHETIC_TEST_ONLY',
      producerRevision: 'b'.repeat(40),
      publisherId: 'SYNTHETIC_TEST_ONLY',
      createdAt: '2026-10-16T14:15:00+08:00',
      observedThrough: observation.acquiredAt,
      validFrom: '2026-10-16T14:15:00+08:00',
      expiresAt: '2026-10-19T23:10:00+08:00',
      supersedes: null,
      publishedAt: '2026-10-16T14:16:00+08:00',
      shards: [
        {
          kind: 'listingEvents',
          path: 'shards/synthetic.json',
          sha256: api.sha256(bytes),
          bytes: bytes.length,
        },
      ],
      rawRefs: [observation],
      coverage: [
        {
          market: 'TWSE',
          instrumentType: 'common_stock',
          eventFamily: 'listingEvents',
          from: '2026-10-15',
          through: '2026-10-16',
          status: 'complete',
          completenessEvidence: { total: 1, uniqueRows: 1, pages: 1, expectedPages: 1 },
          evidenceRefs: [evidenceRef],
          reason: 'synthetic full-page receipt',
        },
      ],
    },
    shards: { 'shards/synthetic.json': bytes },
    rawBodies: { [bodySha256]: raw },
    trust: {
      approved: true,
      publishers: ['SYNTHETIC_TEST_ONLY'],
      revokedPublishers: [],
      rules: ['synthetic-rule/v1'],
      badReleases: [],
      manifests: [],
      rawIndexSha: 'a'.repeat(64),
      observations: [],
      collectorReceipts: [],
      annualSha: api.sha256(api.jcs(input.annual)),
    },
    work: {
      releaseId: 'SYNTHETIC_TEST_ONLY',
      rulesVersion: 'synthetic-rule/v1',
      rawIndexSha: 'a'.repeat(64),
      targetDate: '2026-10-16',
      nextSession: '2026-10-19',
      signedRetryWindow: { ...api.P4_RETRY_WINDOW },
      startedAt: '2026-10-16T14:16:00+08:00',
      retryUntil: '2026-10-17T10:30:00+08:00',
      deadline: '2026-10-16T15:10:00+08:00',
      requiredScopes: [
        {
          market: 'TWSE',
          instrumentType: 'common_stock',
          eventFamily: 'listingEvents',
          from: '2026-10-15',
          through: '2026-10-16',
        },
      ],
      consumer: 'P4',
      lineageVerified: true,
      casVerified: true,
      openingVerified: true,
      calendarVerified: true,
      baselineVerified: true,
      criticalVerified: true,
      importedAtDoesNotReplaceFetchedAt: true,
      officialCollectorIndependent: true,
      finmindCalls: 0,
      currentFullRequired: false,
    },
    now: '2026-10-16T15:00:00+08:00',
    annual: input.annual,
  }
  args.factIndex = {
    schema: 'tw-refdata-reviewed-facts/v1',
    observations: [
      {
        observationId: observation.observationId,
        bodySha256,
        exactUrl: observation.exactUrl,
        acquiredAt: observation.acquiredAt,
        markets: ['TWSE'],
        eventFamilies: ['listingEvents', 'quotes'],
        records: [{ family: 'listingEvents', market: 'TWSE', record: copy(row) }],
        quotes: [],
      },
    ],
  }
  args.trust.factIndexSha = api.sha256(api.jcs(args.factIndex))
  args.rawIndexBytes = Buffer.from(api.jcs({ sources: copy(args.manifest.rawRefs) }))
  args.trust.rawIndexSha = api.sha256(args.rawIndexBytes)
  args.work.rawIndexSha = args.trust.rawIndexSha
  sealFixture(args)
  change(args)
  args.manifestSha = api.sha256(api.jcs(args.manifest))
  args.trust.manifests = [args.manifestSha]
  args.work.manifestSha = args.manifestSha
  return args
}
function repinManifest(x) {
  x.manifestSha = api.sha256(api.jcs(x.manifest))
  x.trust.manifests = [x.manifestSha]
  x.work.manifestSha = x.manifestSha
  return x
}
function stripEvidence(value) {
  if (Array.isArray(value)) return value.map(stripEvidence)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !['evidenceRef', 'evidenceRefs'].includes(k))
        .map(([k, v]) => [k, stripEvidence(v)])
    )
  return value
}
function sealFixture(x, rawOverride) {
  if (!x.factIndex.coverage)
    x.factIndex.coverage = x.manifest.coverage.map((c) => ({
      ...copy(c),
      totalEvidenceRef: { ...copy(c.evidenceRefs[0]), locator: '/total' },
    }))
  const r = x.manifest.rawRefs[0],
    p = x.factIndex.observations[0],
    old = r.bodySha256
  const raw =
    rawOverride ||
    Buffer.from(
      api.jcs({
        records: p.records.map(stripEvidence),
        quotes: p.quotes,
        total: x.factIndex.coverage[0].completenessEvidence.total,
      })
    )
  const next = api.sha256(raw)
  const rebind = (v) => {
    if (typeof v === 'string') return v.replaceAll(old, next)
    if (Buffer.isBuffer(v)) return v
    if (Array.isArray(v)) return v.map(rebind)
    if (v && typeof v === 'object') for (const k of Object.keys(v)) v[k] = rebind(v[k])
    return v
  }
  rebind(x.manifest)
  rebind(x.factIndex)
  r.bodyBytes = raw.length
  x.rawBodies = { [next]: raw }
  for (const s of x.manifest.shards) {
    const rows = rebind(api.parseJson(x.shards[s.path].toString()))
    const bytes = Buffer.from(api.jcs(rows))
    x.shards[s.path] = bytes
    s.sha256 = api.sha256(bytes)
    s.bytes = bytes.length
  }
  x.rawIndexBytes = Buffer.from(api.jcs({ sources: x.manifest.rawRefs }))
  x.trust.rawIndexSha = api.sha256(x.rawIndexBytes)
  x.work.rawIndexSha = x.trust.rawIndexSha
  x.trust.factIndexSha = api.sha256(api.jcs(x.factIndex))
  x.trust.observations = x.manifest.rawRefs.map((r) => api.sha256(api.jcs(r)))
  x.trust.collectorReceipts = x.manifest.rawRefs.map((r) =>
    api.sha256(api.jcs(r.acquisitionEvidence.receipt))
  )
  return repinManifest(x)
}
function familyPack(kind, change = () => {}) {
  const x = pack(),
    ref = api.parseJson(x.shards['shards/synthetic.json'].toString())[0].evidenceRefs[0]
  const base = {
    securityId: 'twsec:test1',
    eventId: 'synthetic:event',
    evidenceRefs: [copy(ref)],
    status: 'announced',
    statusAsOf: '2026-10-16T14:15:00+08:00',
  }
  const rows = {
    listingEvents: api.parseJson(x.shards['shards/synthetic.json'].toString())[0],
    sessions: {
      market: 'TWSE',
      sessionDate: '2026-10-16',
      dateLabel: '2026-10-16(Fri)',
      state: 'confirmed_open',
      reason: 'synthetic quote evidence',
      evidenceRefs: [copy(ref)],
      coverageRef: 'synthetic',
    },
    securities: {
      securityId: 'twsec:test1',
      issuerId: 'issuer:test1',
      codeAssignments: assignments()
        .filter((a) => a.securityId === 'twsec:test1')
        .map(({ securityId, ...a }) => a),
      names: [
        { name: 'old', validFrom: '2020-01-01', validTo: '2026-10-16' },
        { name: 'new', validFrom: '2026-10-16', validTo: null },
      ],
      externalIds: [{ type: 'ISIN', value: 'SYNTHETIC_ONLY', evidenceRef: copy(ref) }],
      evidenceRefs: [copy(ref)],
    },
    corporateActions: {
      ...base,
      kind: 'cash_dividend',
      exDate: '2026-10-16',
      haltFrom: null,
      resumeDate: null,
      effectiveDate: '2026-10-16',
      announcedAt: '2026-10-15T14:00:00+08:00',
      values: [{ ...value(), name: 'cash_dividend', value: '2.5', evidenceRef: copy(ref) }],
    },
    comparisonExceptions: {
      ...base,
      market: 'TWSE',
      instrumentType: 'common_stock',
      sessionFrom: '2026-10-16',
      sessionTo: '2026-10-16',
      comparisonBasis: 'pre_transfer_close',
      values: [{ ...value(), evidenceRef: copy(ref) }],
      limitState: 'unknown',
      ruleVersion: 'synthetic-rule/v1',
      status: 'pending',
    },
  }
  const bytes = Buffer.from(api.jcs([rows[kind]]))
  x.shards = { 'shards/synthetic.json': bytes }
  x.manifest.shards = [
    { kind, path: 'shards/synthetic.json', sha256: api.sha256(bytes), bytes: bytes.length },
  ]
  x.factIndex.observations[0].eventFamilies = [kind, 'quotes']
  x.factIndex.observations[0].records = [{ family: kind, market: 'TWSE', record: copy(rows[kind]) }]
  x.manifest.coverage[0].eventFamily = kind
  x.work.requiredScopes[0].eventFamily = kind
  delete x.factIndex.coverage
  sealFixture(x)
  change(x)
  return repinManifest(x)
}
function mutateRows(x, change) {
  const rows = api.parseJson(x.shards['shards/synthetic.json'].toString())
  change(rows)
  const bytes = Buffer.from(api.jcs(rows))
  x.shards['shards/synthetic.json'] = bytes
  x.manifest.shards[0].sha256 = api.sha256(bytes)
  x.manifest.shards[0].bytes = bytes.length
  return repinManifest(x)
}

function twoPagePack() {
  const x = pack(),
    cert = x.factIndex.coverage[0]
  cert.completenessEvidence = { total: 2, uniqueRows: 2, pages: 2, expectedPages: 2 }
  x.manifest.coverage[0].completenessEvidence = copy(cert.completenessEvidence)
  sealFixture(x)
  const first = api.parseJson(x.shards['shards/synthetic.json'].toString())[0],
    r = copy(x.manifest.rawRefs[0])
  r.observationId = 'obs1445:page2'
  r.exactUrl += '?page=2'
  r.requestParams = { page: '2' }
  const second = { ...copy(first), eventId: 'synthetic:event2' }
  const raw = Buffer.from(
    api.jcs({
      records: [{ family: 'listingEvents', market: 'TWSE', record: stripEvidence(second) }],
      quotes: [],
      total: 2,
    })
  )
  const hash = api.sha256(raw),
    ref = { path: `raw/${hash}.body`, bodySha256: hash, locator: 'row=2' }
  r.bodySha256 = hash
  r.bodyBytes = raw.length
  r.acquisitionEvidence.receipt = {
    exactUrl: r.exactUrl,
    requestParams: r.requestParams,
    httpStatus: 200,
    bodySha256: hash,
    acquiredAt: r.acquiredAt,
  }
  second.evidenceRefs = [ref]
  x.rawBodies[hash] = raw
  x.manifest.rawRefs.push(r)
  x.factIndex.observations.push({
    observationId: r.observationId,
    bodySha256: hash,
    exactUrl: r.exactUrl,
    acquiredAt: r.acquiredAt,
    markets: ['TWSE'],
    eventFamilies: ['listingEvents', 'quotes'],
    records: [{ family: 'listingEvents', market: 'TWSE', record: copy(second) }],
    quotes: [],
  })
  cert.evidenceRefs.push(copy(ref))
  x.manifest.coverage[0].evidenceRefs.push(copy(ref))
  mutateRows(x, (rows) => rows.push(second))
  x.rawIndexBytes = Buffer.from(api.jcs({ sources: x.manifest.rawRefs }))
  x.trust.rawIndexSha = api.sha256(x.rawIndexBytes)
  x.work.rawIndexSha = x.trust.rawIndexSha
  x.trust.factIndexSha = api.sha256(api.jcs(x.factIndex))
  x.trust.observations = x.manifest.rawRefs.map((r) => api.sha256(api.jcs(r)))
  x.trust.collectorReceipts = x.manifest.rawRefs.map((r) =>
    api.sha256(api.jcs(r.acquisitionEvidence.receipt))
  )
  return repinManifest(x)
}

// Each row has its own same-shape PASS control, rejection and guard-removal witness.
const cases = [
  ['SCHEMA_KEYS', (m, bad) => m.validateValue({ ...value(), ...(bad ? { surprise: 1 } : {}) })],
  ['JSON_VALUE', (m, bad) => m.jcs(bad ? Infinity : 1)],
  ['JSON_DUPLICATE', (m, bad) => m.parseJson(bad ? '{"a":1,"\\u0061":2}' : '{"a":1,"b":2}')],
  ['DATE', (m, bad) => m.dateLabel(bad ? '2026-02-30' : '2026-02-28')],
  ['TIME', (m, bad) => m.timestamp(bad ? '2026-10-16T14:00:00' : '2026-10-16T14:00:00+08:00')],
  [
    'SAMPLE_SET',
    (m, bad) => {
      const x = copy(input.samples)
      if (bad) x.schema = 'wrong'
      return m.validateSampleEnvelope(x)
    },
  ],
  [
    'RAW_SET',
    (m, bad) => {
      const x = freshInput()
      if (bad) x.stored['raw/extra.gz'] = Buffer.from('extra')
      return m.replayFacts(x)
    },
  ],
  [
    'STORED_INTEGRITY',
    (m, bad) => {
      const x = freshInput()
      if (bad) x.stored[x.index.sources[0].path][0] ^= 1
      return m.replayFacts(x)
    },
  ],
  [
    'BODY_INTEGRITY',
    (m, bad) => {
      const x = freshInput()
      if (bad) x.bodies[x.index.sources[0].path][0] ^= 1
      return m.replayFacts(x)
    },
  ],
  [
    'PROVENANCE',
    (m, bad) => {
      const x = copy(input.index.sources[0])
      if (bad) x.acquiredAt = '2026-10-23T08:00:00+08:00'
      return m.verifyProvenance(x, input.originalManifest)
    },
  ],
  [
    'PROVENANCE_PIN',
    (m, bad) => {
      const x = freshInput()
      if (bad) x.index.scope = 'forged provenance'
      return m.replayFacts(x)
    },
  ],
  [
    'RAW_REF',
    (m, bad) => {
      const r = copy(input.samples.samples[0].rawRefs[0])
      if (bad) r.bodySha256 = '0'.repeat(64)
      return m.validateRawRef(r, input.index.sources[0])
    },
  ],
  [
    'SAMPLE_ORACLE',
    (m, bad) => {
      const x = freshInput()
      if (bad) x.samples.samples[0].expected.TPEx = 'confirmed_closed'
      return m.replayFacts(x)
    },
  ],
  [
    'ANNUAL',
    (m, bad) => {
      const x = freshInput()
      if (bad) x.annual.years.pop()
      return m.replayFacts(x)
    },
  ],
  [
    'RAW_SCHEMA',
    (m, bad) =>
      m.officialCell(
        { stat: bad ? 'error' : 'OK', fields: ['code', 'value'], data: [['2363', '--']] },
        'code',
        '2363',
        'value'
      ),
  ],
  [
    'COMPARISON_ORACLE',
    (m, bad) => m.validateComparisonOracle([comparison()], [bad ? '999' : '123.7500']),
  ],
  [
    'IDENTITY',
    (m, bad) => {
      const x = assignments()
      if (bad) x.push({ ...x[1], securityId: 'twsec:conflict' })
      return m.resolveIdentity(x, 'TWSE', '8908', '2026-10-16')
    },
  ],
  [
    'MISSING_VALUE',
    (m, bad) =>
      m.validateValue({
        ...value(),
        value: bad ? '0' : null,
        missingReason: 'official_placeholder_unspecified',
      }),
  ],
  [
    'COMPARISON_BASIS',
    (m, bad) => {
      const x = comparison()
      if (bad)
        ((x.values[0].value = null),
          (x.values[0].missingReason = 'source_not_acquired'),
          (x.values[0].evidenceRef = null))
      return m.comparisonValue(x, '2026-10-16', ['synthetic-reviewed-rule'])
    },
  ],
  [
    'RULE_WINDOW',
    (m, bad) =>
      m.comparisonValue(comparison(), bad ? '2026-10-19' : '2026-10-16', [
        'synthetic-reviewed-rule',
      ]),
  ],
  [
    'C2',
    (m, bad) => {
      const x = c2()
      if (bad) x.quote.market = 'TPEx'
      return m.applyC2(x.event, x.quote, x.deadline, x.context)
    },
  ],
  [
    'DEADLINE',
    (m, bad) =>
      m.validateDeadlines(
        [bad ? '2026-10-16T14:15:01+08:00' : '2026-10-16T14:10:00+08:00'],
        '2026-10-16T14:15:00+08:00'
      ),
  ],
  [
    'TTL_PLAN',
    (m, bad) =>
      m.expiryFloor(
        '2026-10-16',
        bad ? '2028-01-04' : '2026-10-19',
        api.P4_RETRY_WINDOW,
        input.annual
      ),
  ],
  [
    'SESSION_COVERAGE',
    (m, bad) => {
      const x = day()
      if (bad) x.TPEx.state = 'unknown'
      return m.lastCompleteSession([x], walkContext())
    },
  ],
  [
    'RELEASE',
    (m, bad) =>
      m.validateAdmission(
        pack((x) => {
          if (bad) x.manifest.schemaVersion = 'wrong-schema'
        })
      ),
  ],
  [
    'TRUST',
    (m, bad) =>
      m.validateAdmission(
        pack((x) => {
          if (bad) x.trust.publishers = []
        })
      ),
  ],
  [
    'MANIFEST_PIN',
    (m, bad) => {
      const x = pack()
      if (bad) x.work.manifestSha = '0'.repeat(64)
      return m.validateAdmission(x)
    },
  ],
  [
    'SHARD_SET',
    (m, bad) =>
      m.validateAdmission(
        pack((x) => {
          if (bad) x.shards['shards/extra.json'] = Buffer.from('{}')
        })
      ),
  ],
  [
    'SHARD_INTEGRITY',
    (m, bad) =>
      m.validateAdmission(
        pack((x) => {
          if (bad) x.manifest.shards[0].sha256 = '0'.repeat(64)
        })
      ),
  ],
  [
    'RELEASE_COVERAGE',
    (m, bad) =>
      m.validateAdmission(
        pack((x) => {
          if (bad) x.manifest.coverage[0].completenessEvidence.expectedPages = 2
        })
      ),
  ],
  [
    'TTL',
    (m, bad) =>
      m.validateAdmission(
        pack((x) => {
          if (bad) x.manifest.expiresAt = '2026-10-16T23:09:59+08:00'
        })
      ),
  ],
  [
    'RAW_ADMISSION',
    (m, bad) =>
      m.validateAdmission(
        pack((x) => {
          if (bad) x.rawBodies = { ...x.rawBodies, extra: Buffer.from('not-approved') }
        })
      ),
  ],
  [
    'OBSERVATION_TIME',
    (m, bad) =>
      m.validateAdmission(
        pack((x) => {
          if (bad) x.manifest.observedThrough = '2026-10-16T14:01:00+08:00'
        })
      ),
  ],
  [
    'WALKBACK_ORDER',
    (m, bad) =>
      m.lastCompleteSession(
        [
          { ...day(), snapshotComplete: false },
          { ...day(), date: bad ? '2026-10-21' : '2026-10-22' },
        ],
        walkContext()
      ),
  ],
  [
    'SHARD_SCHEMA',
    (m, bad) => {
      const x = pack(),
        rows = api.parseJson(x.shards['shards/synthetic.json'].toString())
      if (bad) rows[0].unexpected = true
      return m.validateShardSchema('listingEvents', rows, x.manifest.rawRefs)
    },
  ],
  [
    'ANNUAL_PIN',
    (m, bad) =>
      m.validateAdmission(
        pack((x) => {
          if (bad) x.trust.annualSha = '0'.repeat(64)
        })
      ),
  ],
  [
    'CANDIDATE_RAW',
    (m, bad) => {
      const x = freshInput()
      if (bad) x.stored[x.index.sources[0].path][0] ^= 1
      return m.verifyCandidateRaw(api.replayFacts(input).observations, x.stored)
    },
  ],
  [
    'FACT_CONTEXT',
    (m, bad) => {
      const x = c2().context
      if (bad) x.trust.factIndexSha = '0'.repeat(64)
      return m.validateFactContext(x)
    },
  ],
  [
    'C2_FACT',
    (m, bad) => {
      const x = c2()
      if (bad) {
        x.context.factIndex.observations[0].quotes = []
        x.context.trust.factIndexSha = api.sha256(api.jcs(x.context.factIndex))
      }
      return m.applyC2(x.event, x.quote, x.deadline, x.context)
    },
  ],
  [
    'ROW_SET',
    (m, bad) => {
      const x = pack()
      const rows = api.parseJson(x.shards['shards/synthetic.json'].toString())
      return m.validateRowSet('listingEvents', bad ? [...rows, ...rows] : rows)
    },
  ],
  [
    'ROW_FACT',
    (m, bad) => {
      const x = pack()
      const rows = api.parseJson(x.shards['shards/synthetic.json'].toString())
      if (bad) rows[0].status = 'effective'
      return m.validateRowFacts(
        'listingEvents',
        rows,
        {
          factIndex: x.factIndex,
          trust: x.trust,
          rawRefs: x.manifest.rawRefs,
          rawBodies: x.rawBodies,
        },
        {
          createdAt: x.manifest.createdAt,
          observedThrough: x.manifest.observedThrough,
          deadline: x.work.deadline,
          annual: x.annual,
        }
      )
    },
  ],
  [
    'RAW_INDEX_PIN',
    (m, bad) => {
      const x = pack()
      if (bad) x.rawIndexBytes = Buffer.from(x.rawIndexBytes.toString() + ' ')
      return m.validateAdmission(x)
    },
  ],
  [
    'WORK_WINDOW',
    (m, bad) =>
      m.validateAdmission(
        pack((x) => {
          if (bad) x.work.startedAt = '2026-10-16T14:15:00+08:00'
        })
      ),
  ],
  [
    'SUPERSEDES',
    (m, bad) =>
      m.validateAdmission(
        pack((x) => {
          if (bad) x.manifest.supersedes = { wrong: true }
        })
      ),
  ],
  [
    'SHARD_CANONICAL',
    (m, bad) => {
      const x = pack()
      if (bad) {
        const bytes = Buffer.from(
          JSON.stringify(api.parseJson(x.shards['shards/synthetic.json'].toString()), null, 2)
        )
        x.shards['shards/synthetic.json'] = bytes
        x.manifest.shards[0].sha256 = api.sha256(bytes)
        x.manifest.shards[0].bytes = bytes.length
        repinManifest(x)
      }
      return m.validateAdmission(x)
    },
  ],
  [
    'CONTRACT_PIN',
    (m, bad) =>
      m.verifyContractBytes(
        bad
          ? Buffer.from('changed')
          : readFileSync(join(REPO_ROOT, 'docs/specs/2026-10-29-shared-tw-refdata-contract.md')),
        readFileSync(join(REPO_ROOT, 'docs/specs/2026-10-29-shared-tw-refdata-contract.md'))
      ),
  ],
  [
    'DIRTY_SOURCE',
    (m, bad) => m.verifySourceState(bad ? ' M scripts/lib/shared-tw-refdata.mjs' : ''),
  ],
  [
    'WALKBACK_TARGET',
    (m, bad) =>
      m.lastCompleteSession([{ ...day(), date: bad ? '2026-10-22' : '2026-10-23' }], walkContext()),
  ],
  [
    'P4_HINTS',
    (m, bad) =>
      m.validateAdmission(
        pack((x) => {
          if (bad) x.work.openingVerified = false
        })
      ),
  ],
]

describe('shared TW refdata: bounded offline producer and validator', () => {
  it('independently reproduces all seven raw bodies and six facts without granting coverage', () => {
    const facts = api.replayFacts(input)
    expect(facts.observations).toHaveLength(7)
    expect(facts.sampleFacts).toHaveLength(6)
    const byId = Object.fromEntries(facts.sampleFacts.map((f) => [f.sampleId, f]))
    expect(byId['emergency-closure'].markets).toEqual({ TWSE: 'confirmed_closed', TPEx: 'unknown' })
    expect(byId['transfer-8908']).toMatchObject({
      kind: 'market_transfer',
      fromMarket: 'TPEx',
      status: 'announced',
    })
    expect(byId['listing-2249']).toMatchObject({ fromMarket: 'unknown', status: 'pending' })
    expect(byId['rights-dividend-1773'].values.map((v) => v.value)).toEqual(['2.5', '200', null])
    expect(byId['reduction-2363']).toMatchObject({
      haltFrom: '2024-07-19',
      resumeDate: '2024-07-29',
    })
    expect(byId['reduction-2363'].values.map((v) => v.value)).toEqual(['650.00000000', '3.500000'])
    expect(byId['missing-ex-right-reference'].value).toMatchObject({
      value: null,
      missingReason: 'official_placeholder_unspecified',
    })
    expect(
      facts.comparisons.map((c) => c.values.find((v) => v.name === c.comparisonBasis).value)
    ).toEqual([null, null, '123.75', '84.76'])
    expect(facts.coverage.every((c) => c.status === 'unknown')).toBe(true)
    expect(JSON.stringify(facts)).not.toMatch(/"(?:issued_common_shares|par_value)":/u)
    expect(facts.observations.slice(0, 3).every((o) => o.acquiredAt === null)).toBe(true)
    const a = api.buildCandidate(facts, input.inputHashes, 'b'.repeat(40), input.stored)
    const b = api.buildCandidate(
      api.replayFacts(loadInputs('docs/specs/shared-refdata-v1')),
      input.inputHashes,
      'b'.repeat(40),
      input.stored
    )
    expect(Object.keys(a)).toEqual(Object.keys(b))
    for (const p of Object.keys(a)) expect(a[p].equals(b[p])).toBe(true)
    const candidate = api.parseJson(a['candidate.json'].toString())
    expect(candidate).toMatchObject({
      releaseManifest: null,
      publisherApproved: false,
      mode: 'OFFLINE_DIAGNOSTIC_NOT_A_RELEASE',
    })
    writeFileSync(
      join(evidence, 'positive.json'),
      api.jcs({
        rawBodies: 7,
        samples: 6,
        deterministic: true,
        candidateSha: api.sha256(a['candidate.json']),
        releaseProduced: false,
      })
    )
  })
  it('accepts formatting-only no-op and rejects duplicate keys, nonfinite values and malformed JSON', () => {
    const x = freshInput()
    x.index = api.parseJson(JSON.stringify(x.index, null, 4))
    x.samples = api.parseJson(JSON.stringify(x.samples, null, 3))
    expect(api.replayFacts(x)).toEqual(api.replayFacts(input))
    expect(api.jcs({ '\r': 1, 1: 2, '\u0080': 3, ö: 4, '€': 5, '😀': 6, דּ: 7 })).toBe(
      '{"\\r":1,"1":2,"":3,"ö":4,"€":5,"😀":6,"דּ":7}'
    )
    for (const bad of ['{"a":1,"a":2}', '1e999', '"\\ud800"', '{', '[1,]', '{"x":1}garbage'])
      expect(() => api.parseJson(bad)).toThrow()
  })
  it('preserves a single security across transfer/rename but splits reused codes at the half-open boundary', () => {
    expect(api.resolveIdentity(assignments(), 'TPEx', '8908', '2026-10-15')).toBe('twsec:test1')
    expect(api.resolveIdentity(assignments(), 'TWSE', '8908', '2026-10-16')).toBe('twsec:test1')
    expect(api.resolveIdentity(assignments(), 'TWSE', '8908', '2026-10-23')).toBe('twsec:test2')
    expect(() => api.resolveIdentity(assignments(), 'TPEx', '8908', '2026-10-16')).toThrow(
      'IDENTITY'
    )
    expect(() => api.resolveIdentity(assignments(), null, '8908', '2026-10-16')).toThrow('IDENTITY')
  })
  it('does not skip unknown, scheduled-only or a missing market in walkback', () => {
    for (const state of ['unknown', 'scheduled_open']) {
      const x = day()
      x.TPEx.state = state
      expect(() =>
        api.lastCompleteSession([x, { ...day(), date: '2026-10-22' }], walkContext())
      ).toThrow('SESSION_COVERAGE')
    }
    const missing = day()
    delete missing.TPEx
    expect(() => api.lastCompleteSession([missing], walkContext())).toThrow('SESSION_COVERAGE')
  })
  it('requires C2 date, security, official row and trusted acquisition before deadline; cannot upgrade resumption', () => {
    for (const change of [
      (x) => {
        x.quote.securityId = 'other'
      },
      (x) => {
        x.quote.sessionDate = '2025-10-16'
      },
      (x) => {
        x.quote.rowPresent = false
      },
      (x) => {
        x.quote.official = false
      },
      (x) => {
        x.event.kind = 'resumption'
      },
    ]) {
      const x = c2()
      change(x)
      expect(() => api.applyC2(x.event, x.quote, x.deadline, x.context)).toThrow('C2')
    }
    const x = c2()
    x.quote.acquiredAt = null
    expect(() => api.applyC2(x.event, x.quote, x.deadline, x.context)).toThrow('C2')
    expect(
      (() => {
        const x = c2()
        return api.applyC2(x.event, x.quote, x.deadline, x.context)
      })().status
    ).toBe('effective')
  })
  it('enforces N2 and next-slot floor without extending an old work pin', () => {
    expect(api.expiryFloor('2026-10-15', '2026-10-16', api.P4_RETRY_WINDOW, input.annual)).toBe(
      '2026-10-17T10:30:00+08:00'
    )
    expect(api.expiryFloor('2026-10-16', '2026-10-19', api.P4_RETRY_WINDOW, input.annual)).toBe(
      '2026-10-19T23:10:00+08:00'
    )
    for (const expiry of ['2026-10-16T23:09:59+08:00', '2026-10-17T10:29:59+08:00'])
      expect(() =>
        api.validateAdmission(
          pack((p) => {
            p.manifest.expiresAt = expiry
          })
        )
      ).toThrow('TTL')
    expect(() => api.expiryFloor('2026-10-16', '2026-10-19', false, input.annual)).toThrow(
      'TTL_PLAN'
    )
    const work = pack()
    work.work.releaseId = 'latest-was-substituted'
    expect(() => api.validateAdmission(work)).toThrow('MANIFEST_PIN')
  })
  it('rejects unapproved, revoked and known bad versions despite correct hashes', () => {
    for (const change of [
      (x) => {
        x.trust.publishers = []
      },
      (x) => {
        x.trust.revokedPublishers = [x.manifest.publisherId]
      },
      (x) => {
        x.trust.badReleases = [x.manifest.releaseId]
      },
      (x) => {
        x.trust.rules = []
      },
    ])
      expect(() => api.validateAdmission(pack(change))).toThrow('TRUST')
  })
  it('rejects invalid P4 hints but leaves CAS/opening/lineage pending owner shadow', () => {
    for (const key of [
      'lineageVerified',
      'casVerified',
      'openingVerified',
      'calendarVerified',
      'baselineVerified',
      'criticalVerified',
      'importedAtDoesNotReplaceFetchedAt',
      'officialCollectorIndependent',
    ]) {
      expect(() =>
        api.validateAdmission(
          pack((p) => {
            p.work[key] = false
          })
        )
      ).toThrow('P4_HINTS')
    }
    expect(() =>
      api.validateAdmission(
        pack((p) => {
          p.work.finmindCalls = 1
        })
      )
    ).toThrow('P4_HINTS')
    expect(() =>
      api.validateAdmission(
        pack((p) => {
          p.work.currentFullRequired = true
        })
      )
    ).toThrow('P4_HINTS')
  })
  for (const [code, invoke] of cases) {
    it(`${code}: same-shape control, rejection, mutation turns negative assertion RED`, async () => {
      expect(() => invoke(api, false)).not.toThrow()
      expect(() => invoke(api, true)).toThrow(
        new RegExp(code === 'USAGE' ? '^USAGE:' : `^${code}$`)
      )
      const source = readFileSync(join(REPO_ROOT, 'scripts/lib/shared-tw-refdata.mjs'), 'utf8')
      expect(source).toMatch(new RegExp(`gate\\(\\s*'${code}'`))
      const mutantSource = source.replace(
        'function gate(code, condition) {',
        `function gate(code, condition) {\n  if (code === '${code}') return; // deliberate test-only mutation`
      )
      const path = join(evidence, `mutant-${code}.mjs`)
      writeFileSync(path, mutantSource)
      const mutant = await import(pathToFileURL(path).href)
      expect(() => invoke(mutant, false)).not.toThrow()
      // Re-running the exact negative assertion must now fail, not merely throw another gate.
      let actual = 'NO_THROW'
      try {
        invoke(mutant, true)
      } catch (e) {
        actual = e.message
      }
      expect(actual).toBe('NO_THROW')
      expect(() =>
        expect(() => invoke(mutant, true)).toThrow(
          new RegExp(code === 'USAGE' ? '^USAGE:' : `^${code}$`)
        )
      ).toThrow()
      writeFileSync(
        join(evidence, `gate-${code}.json`),
        api.jcs({
          code,
          control: 'PASS',
          original: `REJECT:${code}`,
          mutation: 'NEGATIVE_ASSERTION_RED',
          bypassedGuard: code,
          mutantSha: api.sha256(mutantSource),
        })
      )
    })
  }
  it('covers every declared semantic gate in the mutation matrix', () => {
    const source = readFileSync(join(REPO_ROOT, 'scripts/lib/shared-tw-refdata.mjs'), 'utf8')
    const gates = [
      ...new Set([...source.matchAll(/gate\(\s*'([A-Z0-9_]+)'/gu)].map((m) => m[1])),
    ].sort()
    expect(cases.map(([c]) => c).sort()).toEqual(gates)
    writeFileSync(
      join(evidence, 'mutation-matrix.json'),
      api.jcs({ total: gates.length, gates, receiptDirectory: evidence })
    )
  })
  it('closes Claude R1 hostile classes with same-shape controls and independent negative inputs', () => {
    expect(() => api.validateAdmission(pack())).not.toThrow()
    const changes = [
      (x) => {
        x.manifest.coverage[0].completenessEvidence = null
      },
      (x) => {
        x.manifest.coverage[0].completenessEvidence = {}
      },
      (x) => {
        x.manifest.coverage[0].completenessEvidence = {
          total: '1',
          uniqueRows: '1',
          pages: 0,
          expectedPages: 0,
        }
      },
      (x) => {
        x.manifest.coverage.push({ ...x.manifest.coverage[0], status: 'conflict' })
      },
      (x) => {
        x.manifest.coverage[0].evidenceRefs = [
          { ...value().evidenceRef, bodySha256: '0'.repeat(64) },
        ]
      },
      (x) => {
        x.manifest.coverage[0].extra = true
      },
      (x) => {
        delete x.manifest.rawRefs[0].exactUrl
      },
      (x) => {
        x.manifest.rawRefs[0].extra = true
      },
      (x) => {
        x.manifest.rawRefs[0].acquisitionEvidence = { kind: 'invented' }
      },
      (x) => {
        x.manifest.rawRefs[0].acquisitionEvidence = { kind: 'collector-receipt' }
      },
      (x) => {
        x.manifest.observedThrough = '2026-10-16T14:14:00+08:00'
      },
      (x) => {
        x.manifest.shards[0].kind = 'arbitrary'
      },
      (x) => {
        x.work.targetDate = '2026-10-08'
        x.work.nextSession = '2026-10-09'
      },
      (x) => {
        x.work.consumer = 'P3'
      },
    ]
    for (const [i, change] of changes.entries())
      expect(() => api.validateAdmission(pack(change))).toThrow(
        new RegExp(
          '^' +
            [
              'RELEASE_COVERAGE',
              'RELEASE_COVERAGE',
              'RELEASE_COVERAGE',
              'RELEASE_COVERAGE',
              'RELEASE_COVERAGE',
              'RELEASE_COVERAGE',
              'SCHEMA_KEYS',
              'SCHEMA_KEYS',
              'RAW_ADMISSION',
              'RAW_ADMISSION',
              'OBSERVATION_TIME',
              'SHARD_SCHEMA',
              'TTL_PLAN',
              'TTL_PLAN',
            ][i] +
            '$'
        )
      )
    for (const change of [
      (x) => {
        delete x.quote.evidenceRef
      },
      (x) => {
        x.event.evidenceRefs = []
      },
      (x) => {
        x.quote.acquisitionEvidence = { kind: 'archive-date-only' }
      },
      (x) => {
        x.event.effectiveDate = '2026-02-30'
        x.quote.sessionDate = '2026-02-30'
      },
    ]) {
      const x = c2()
      change(x)
      expect(() => api.applyC2(x.event, x.quote, x.deadline, x.context)).toThrow()
    }
    for (const ref of [true, { ...value().evidenceRef, path: 'not-a-raw-path' }])
      expect(() => api.validateValue({ ...value(), evidenceRef: ref })).toThrow()
    const cmp = comparison()
    delete cmp.limitState
    expect(() => api.comparisonValue(cmp, '2026-10-16', ['synthetic-reviewed-rule'])).toThrow()
    const registry = [
      ...assignments(),
      {
        securityId: 'twsec:future-overlap',
        market: 'TWSE',
        code: '8908',
        instrumentType: 'common_stock',
        validFrom: '2026-11-01',
        validTo: '2026-12-01',
      },
    ]
    expect(() => api.resolveIdentity(registry, 'TWSE', '8908', '2026-10-16')).toThrow('IDENTITY')
    for (const dates of [
      ['2026-10-23', '2026-10-21'],
      ['2026-10-01', '2026-10-23'],
      ['2026-10-23', '2026-10-23'],
    ])
      expect(() =>
        api.lastCompleteSession(
          dates.map((date) => ({ ...day(), date })),
          walkContext(dates[0])
        )
      ).toThrow('WALKBACK_ORDER')
    writeFileSync(
      join(evidence, 'claude-r1-regression.json'),
      api.jcs({
        sameShapeControl: 'PASS',
        admissionRejections: changes.length,
        C2Rejections: 4,
        otherRejections: 7,
        source: 'claude-qa-r1/probes-receipt.json; original retained',
      })
    )
  })
  it('mutates every CLI boundary with the same control and negative assertion', async () => {
    const original = { loadInputs, writeCandidate, main }
    const text = readFileSync(join(REPO_ROOT, 'scripts/replay-shared-tw-refdata.mjs'), 'utf8')
      .replace(
        "'./lib/market-calendar-source.mjs'",
        JSON.stringify(
          pathToFileURL(join(REPO_ROOT, 'scripts/lib/market-calendar-source.mjs')).href
        )
      )
      .replace(
        "'./lib/shared-tw-refdata.mjs'",
        JSON.stringify(pathToFileURL(join(REPO_ROOT, 'scripts/lib/shared-tw-refdata.mjs')).href)
      )
      .replace(
        /^export const REPO_ROOT = .*$/mu,
        `export const REPO_ROOT = ${JSON.stringify(REPO_ROOT)}`
      )
    const receipts = []
    for (const code of [
      'OUTPUT_SCOPE',
      'OUTPUT_SYMLINK',
      'IMMUTABLE_OUTPUT',
      'INPUT_SCOPE',
      'INPUT_SYMLINK',
      'RAW_SET',
      'USAGE',
    ]) {
      const base = join(evidence, `cli-gate-${code}`)
      mkdirSync(base, { recursive: true })
      const files = { 'candidate.json': Buffer.from('{}') }
      const control = join(base, 'control')
      writeCandidate(control, files)
      const bad = join(base, code.endsWith('SCOPE') ? '@bad' : 'bad')
      let controlCall = (m) => m.writeCandidate(control, files),
        badCall = (m) => m.writeCandidate(bad, files)
      if (code === 'OUTPUT_SYMLINK') symlinkSync(control, bad)
      if (code === 'IMMUTABLE_OUTPUT') {
        mkdirSync(bad)
        writeFileSync(join(bad, 'candidate.json'), '[]')
      }
      if (code.startsWith('INPUT_') || code === 'RAW_SET') {
        controlCall = (m) => m.loadInputs('docs/specs/shared-refdata-v1')
        if (code === 'INPUT_SYMLINK')
          symlinkSync(join(REPO_ROOT, 'docs/specs/shared-refdata-v1'), bad)
        else cpSync(join(REPO_ROOT, 'docs/specs/shared-refdata-v1'), bad, { recursive: true })
        if (code === 'RAW_SET')
          renameSync(join(bad, 'raw/twse-emergency-20261023.html.gz'), join(bad, 'raw/INVALID.gz'))
        badCall = (m) => m.loadInputs(bad)
      }
      if (code === 'USAGE') {
        const args = [
          '--offline',
          '--inputs',
          'docs/specs/shared-refdata-v1',
          '--out',
          join(base, 'candidate'),
        ]
        controlCall = (m) => m.main(args)
        badCall = (m) => m.main(['--online', ...args.slice(1)])
      }
      expect(() => controlCall(original)).not.toThrow()
      expect(() => badCall(original)).toThrow(
        new RegExp(code === 'USAGE' ? '^USAGE:' : `^${code}$`)
      )
      const pattern =
        code === 'USAGE'
          ? /throw new Error\('USAGE:[^']*'\)/gu
          : new RegExp(`throw new Error\\('${code}'\\)`, 'gu')
      const modified = text.replace(pattern, `{ /* removed ${code} in test-only mutant */ }`)
      expect(modified).not.toBe(text)
      const path = join(base, 'mutant.mjs')
      writeFileSync(path, modified)
      const mutant = await import(pathToFileURL(path).href)
      expect(() => controlCall(mutant)).not.toThrow()
      expect(() => badCall(mutant)).not.toThrow()
      expect(() =>
        expect(() => badCall(mutant)).toThrow(
          new RegExp(code === 'USAGE' ? '^USAGE:' : `^${code}$`)
        )
      ).toThrow()
      receipts.push({
        code,
        control: 'PASS',
        original: `REJECT:${code}`,
        mutation: 'NEGATIVE_ASSERTION_RED',
        mutantSha: api.sha256(modified),
      })
    }
    writeFileSync(
      join(evidence, 'cli-mutation-matrix.json'),
      api.jcs({ total: receipts.length, receipts })
    )
  }, 60000)
  it('validates all five shard families against pinned, independent source facts', () => {
    const controls = {}
    for (const kind of [
      'sessions',
      'securities',
      'listingEvents',
      'corporateActions',
      'comparisonExceptions',
    ]) {
      const x = familyPack(kind),
        result = api.validateAdmission(x)
      expect(result.offlinePolicyChecksPassed).toBe(true)
      expect(result.productionAdmissionGranted).toBe(false)
      expect(result.pendingExternal[0]).toContain('P4 CAS')
      controls[kind] = 'PASS_OFFLINE_ONLY'
    }
    writeFileSync(join(evidence, 'five-shard-controls.json'), api.jcs(controls))
  })
  it('rejects every R2 semantic hostile class on the actual shard validation path', () => {
    const variants = [
      [
        'C2 missing quote',
        'listingEvents',
        (x) =>
          mutateRows(x, (r) => {
            r[0].status = 'effective'
          }),
        'ROW_FACT',
      ],
      [
        'transfer as listing',
        'listingEvents',
        (x) =>
          mutateRows(x, (r) => {
            r[0].kind = 'listing'
          }),
        'SHARD_SCHEMA',
      ],
      [
        'same-market transfer',
        'listingEvents',
        (x) =>
          mutateRows(x, (r) => {
            r[0].fromMarket = 'TWSE'
          }),
        'SHARD_SCHEMA',
      ],
      [
        'late announcement',
        'listingEvents',
        (x) =>
          mutateRows(x, (r) => {
            r[0].announcedAt = '2026-10-20T09:00:00+08:00'
            r[0].statusAsOf = r[0].announcedAt
          }),
        'ROW_FACT',
      ],
      [
        'wrong market closure',
        'sessions',
        (x) =>
          mutateRows(x, (r) => {
            r[0].market = 'TPEx'
            r[0].state = 'confirmed_closed'
          }),
        'ROW_FACT',
      ],
      ['duplicate session', 'sessions', (x) => mutateRows(x, (r) => r.push(copy(r[0]))), 'ROW_SET'],
      [
        'duplicate event',
        'listingEvents',
        (x) => mutateRows(x, (r) => r.push(copy(r[0]))),
        'ROW_SET',
      ],
      [
        'cross-security code collision',
        'securities',
        (x) => mutateRows(x, (r) => r.push({ ...copy(r[0]), securityId: 'twsec:test2' })),
        'IDENTITY',
      ],
      [
        'partial pages',
        'listingEvents',
        (x) => {
          x.manifest.coverage[0].completenessEvidence = {
            total: 100,
            uniqueRows: 100,
            pages: 1,
            expectedPages: 1,
          }
        },
        'RELEASE_COVERAGE',
      ],
      [
        'empty response',
        'listingEvents',
        (x) => mutateRows(x, (r) => r.splice(0)),
        'RELEASE_COVERAGE',
      ],
      [
        'empty disguised as complete zero',
        'listingEvents',
        (x) => {
          mutateRows(x, (r) => r.splice(0))
          x.manifest.coverage[0].completenessEvidence = {
            total: 0,
            uniqueRows: 0,
            pages: 1,
            expectedPages: 1,
          }
        },
        'RELEASE_COVERAGE',
      ],
      [
        'C1 invalid basis',
        'comparisonExceptions',
        (x) =>
          mutateRows(x, (r) => {
            r[0].comparisonBasis = 'invented'
            r[0].values[0].name = 'invented'
          }),
        'SHARD_SCHEMA',
      ],
      [
        'C1 missing rule',
        'comparisonExceptions',
        (x) =>
          mutateRows(x, (r) => {
            r[0].status = 'effective'
            r[0].limitState = 'limited'
            r[0].ruleVersion = ''
          }),
        'SHARD_SCHEMA',
      ],
      [
        'published after deadline',
        'listingEvents',
        (x) => {
          x.manifest.publishedAt = '2026-10-16T16:00:00+08:00'
          x.now = '2026-10-16T16:30:00+08:00'
        },
        'WORK_WINDOW',
      ],
      [
        'backdated validFrom',
        'listingEvents',
        (x) => {
          x.manifest.validFrom = '2026-10-16T08:30:00+08:00'
        },
        'WORK_WINDOW',
      ],
      [
        'wrong target N2',
        'listingEvents',
        (x) => {
          x.work.targetDate = '2026-10-15'
          x.work.nextSession = '2026-10-16'
          x.manifest.expiresAt = '2026-10-17T10:30:00+08:00'
        },
        'WORK_WINDOW',
      ],
      [
        'out-of-table session',
        'sessions',
        (x) =>
          mutateRows(x, (r) => {
            r[0].sessionDate = '2031-01-02'
            r[0].dateLabel = '2031-01-02(Thu)'
            r[0].state = 'scheduled_open'
          }),
        'ROW_FACT',
      ],
      [
        'cross-year coverage',
        'sessions',
        (x) => {
          x.manifest.coverage[0].through = '2028-01-31'
          x.work.requiredScopes[0].through = '2028-01-04'
        },
        'RELEASE_COVERAGE',
      ],
      [
        'cross-market completeness',
        'listingEvents',
        (x) => {
          x.manifest.coverage[0].market = 'TPEx'
          x.work.requiredScopes[0].market = 'TPEx'
        },
        'RELEASE_COVERAGE',
      ],
      [
        'effective action dates absent',
        'corporateActions',
        (x) =>
          mutateRows(x, (r) => {
            r[0].status = 'effective'
            r[0].exDate = null
            r[0].effectiveDate = null
          }),
        'ROW_FACT',
      ],
      [
        'raw-index fabricated both sides',
        'listingEvents',
        (x) => {
          x.trust.rawIndexSha = 'f'.repeat(64)
          x.work.rawIndexSha = x.trust.rawIndexSha
        },
        'RAW_INDEX_PIN',
      ],
      [
        'non-required complete unsupported',
        'listingEvents',
        (x) => {
          x.manifest.coverage.push({
            ...copy(x.manifest.coverage[0]),
            eventFamily: 'sessions',
            completenessEvidence: null,
            evidenceRefs: [],
          })
        },
        'RELEASE_COVERAGE',
      ],
      [
        'supersedes wrong type',
        'listingEvents',
        (x) => {
          x.manifest.supersedes = { bad: true }
        },
        'SUPERSEDES',
      ],
    ]
    const receipts = []
    for (const [name, kind, change, code] of variants) {
      expect(() => api.validateAdmission(familyPack(kind))).not.toThrow()
      const bad = familyPack(kind, change)
      expect(() => api.validateAdmission(bad)).toThrow(
        new RegExp(code === 'USAGE' ? '^USAGE:' : `^${code}$`)
      )
      receipts.push({ name, kind, control: 'PASS', negative: `REJECT:${code}` })
    }
    writeFileSync(join(evidence, 'r2-semantic-rejections.json'), api.jcs(receipts))
  })
  it('pins actual source normalization and C2 acquisition rather than caller receipts', () => {
    const x = c2()
    x.quote.acquiredAt = '2026-10-15T14:00:00+08:00'
    x.quote.acquisitionEvidence.receipt.acquiredAt = x.quote.acquiredAt
    expect(() => api.applyC2(x.event, x.quote, x.deadline, x.context)).toThrow(/^C2_FACT$/)
    const forged = c2()
    forged.quote.evidenceRef.bodySha256 = '0'.repeat(64)
    forged.quote.evidenceRef.path = 'raw/never-acquired'
    forged.quote.acquisitionEvidence.receipt.bodySha256 = '0'.repeat(64)
    expect(() => api.applyC2(forged.event, forged.quote, forged.deadline, forged.context)).toThrow(
      /^C2_FACT$/
    )
    const today = day()
    today.TPEx.state = 'unknown'
    expect(() =>
      api.lastCompleteSession([{ ...day(), date: '2026-10-22' }], { ...walkContext(), today })
    ).toThrow(/^WALKBACK_TARGET$/)
    const old = { ...day(), date: '2026-10-22' }
    expect(
      api.lastCompleteSession([{ ...day(), snapshotComplete: false }, old], walkContext())
    ).toBe('2026-10-22')
    const pre = {
      ...day(),
      TWSE: { coverage: 'complete', state: 'scheduled_open' },
      TPEx: { coverage: 'complete', state: 'scheduled_open' },
    }
    expect(
      api.lastCompleteSession([old], { ...walkContext(), phase: 'preclose', today: pre })
    ).toBe('2026-10-22')
  })
  it('keeps external trust negative controls independent of the candidate builder', () => {
    const changes = [
      [
        (x) => {
          x.trust.manifests = []
        },
        'TRUST',
      ],
      [
        (x) => {
          x.trust.observations = []
        },
        'RAW_ADMISSION',
      ],
      [
        (x) => {
          x.trust.collectorReceipts = []
        },
        'RAW_ADMISSION',
      ],
      [
        (x) => {
          x.work.rulesVersion = 'unapproved'
        },
        'MANIFEST_PIN',
      ],
      [
        (x) => {
          x.work.rawIndexSha = '0'.repeat(64)
        },
        'MANIFEST_PIN',
      ],
      [
        (x) => {
          x.manifestSha = '0'.repeat(64)
          x.trust.manifests = [x.manifestSha]
          x.work.manifestSha = x.manifestSha
        },
        'MANIFEST_PIN',
      ],
    ]
    for (const [change, code] of changes) {
      const x = pack()
      change(x)
      expect(() => api.validateAdmission(x)).toThrow(
        new RegExp(code === 'USAGE' ? '^USAGE:' : `^${code}$`)
      )
    }
    const id = pack()
    id.manifest.rawRefs[0].observationId = 'obs1445:approved-observation'
    id.factIndex.observations[0].observationId = id.manifest.rawRefs[0].observationId
    sealFixture(id)
    expect(() => api.validateAdmission(id)).not.toThrow()
  })

  it('covers the surviving R2 conjuncts with exact rejection reasons and independent controls', () => {
    const reject = (run, code) =>
      expect(run).toThrow(new RegExp(code === 'USAGE' ? '^USAGE:' : `^${code}$`))
    for (const change of [
      (m) => {
        m.publishedAt = null
      },
      (m) => {
        m.releaseId = 'offline:bad'
      },
      (m) => {
        m.producerRevision = 'bad'
      },
    ]) {
      const m = copy(pack().manifest)
      change(m)
      reject(() => api.validateReleaseHeader(m), 'RELEASE')
    }
    for (const change of [
      (x) => {
        x.work.rulesVersion = 'other'
      },
      (x) => {
        x.work.rawIndexSha = 'other'
      },
      (x) => {
        x.manifestSha = '0'.repeat(64)
        x.work.manifestSha = x.manifestSha
      },
    ]) {
      const x = pack()
      change(x)
      reject(
        () => api.validateManifestPin(x.manifest, x.manifestSha, x.work, x.trust),
        'MANIFEST_PIN'
      )
    }
    for (const [change, now] of [
      [
        (m) => {
          m.validFrom = '2026-10-16T16:00:00+08:00'
        },
        '2026-10-16T15:00:00+08:00',
      ],
      [(m) => {}, '2026-10-19T23:10:00+08:00'],
      [
        (m) => {
          m.createdAt = '2026-10-16T14:17:00+08:00'
        },
        '2026-10-16T15:00:00+08:00',
      ],
      [
        (m) => {
          m.observedThrough = '2026-10-16T14:16:00+08:00'
        },
        '2026-10-16T15:00:00+08:00',
      ],
      [
        (m) => {
          m.publishedAt = '2026-10-16T15:01:00+08:00'
        },
        '2026-10-16T15:00:00+08:00',
      ],
    ]) {
      const x = pack()
      change(x.manifest)
      reject(() => api.validateLifetime(x.manifest, now, '2026-10-19T23:10:00+08:00'), 'TTL')
    }
    const foreign = c2().context
    foreign.factIndex.observations[0].markets = ['TPEx']
    foreign.factIndex.observations[0].records.forEach((f) => {
      f.market = 'TPEx'
    })
    foreign.factIndex.observations[0].quotes.forEach((q) => {
      q.market = 'TPEx'
    })
    foreign.trust.factIndexSha = api.sha256(api.jcs(foreign.factIndex))
    reject(() => api.validateFactContext(foreign), 'FACT_CONTEXT')
    const late = pack()
    late.manifest.rawRefs[0].acquiredAt = '2026-10-16T15:11:00+08:00'
    reject(
      () =>
        api.validateObservationTimes(
          late.manifest.rawRefs,
          late.manifest.rawRefs[0].acquiredAt,
          late.work.deadline
        ),
      'OBSERVATION_TIME'
    )
    const future = pack()
    future.manifest.rawRefs[0].declaredPublishedAt = '2026-10-16T14:01:00+08:00'
    reject(
      () =>
        api.validateObservationTimes(
          future.manifest.rawRefs,
          future.manifest.observedThrough,
          future.work.deadline
        ),
      'OBSERVATION_TIME'
    )
    for (const change of [
      (x) => {
        x.event.announcementVerified = false
      },
      (x) => {
        x.event.status = 'pending'
      },
      (x) => {
        x.event.market = 'ESB'
        x.quote.market = 'ESB'
      },
      (x) => {
        x.event.acquisitionEvidence = { kind: 'unknown' }
      },
    ]) {
      const x = c2()
      change(x)
      reject(() => api.validateC2Fields(x.event, x.quote), 'C2')
    }
    reject(
      () => api.validateDeadlines(['2026-10-16T14:16:00+08:00'], '2026-10-16T14:15:00+08:00'),
      'DEADLINE'
    )
    for (const change of [
      (x) => {
        x.manifest.coverage[0].from = '2026-10-16'
      },
      (x) => {
        x.work.requiredScopes[0].through = '2026-10-17'
      },
      (x) => {
        x.manifest.coverage[0].completenessEvidence.uniqueRows = 2
      },
      (x) => {
        x.manifest.coverage[0].evidenceRefs = []
      },
    ]) {
      const x = pack()
      change(x)
      const rows = { listingEvents: api.parseJson(x.shards['shards/synthetic.json'].toString()) }
      reject(
        () =>
          api.validateCoverage(
            x.manifest.coverage,
            x.work.requiredScopes,
            rows,
            { factIndex: x.factIndex, rawBodies: x.rawBodies, rawRefs: x.manifest.rawRefs },
            x.annual
          ),
        'RELEASE_COVERAGE'
      )
    }
    for (const name of ['securities', 'corporateActions', 'comparisonExceptions', 'sessions']) {
      const x = familyPack(name),
        r = api.parseJson(x.shards['shards/synthetic.json'].toString())
      r[0].extra = true
      reject(() => api.validateShardSchema(name, r, x.manifest.rawRefs), 'SHARD_SCHEMA')
    }
    const badTime = familyPack('listingEvents'),
      row = api.parseJson(badTime.shards['shards/synthetic.json'].toString())
    row[0].announcedAt = '2026-10-17T09:00:00+08:00'
    reject(
      () => api.validateShardSchema('listingEvents', row, badTime.manifest.rawRefs),
      'SHARD_SCHEMA'
    )
    const esb = familyPack('listingEvents'),
      erow = api.parseJson(esb.shards['shards/synthetic.json'].toString())
    erow[0].fromMarket = 'ESB'
    reject(
      () => api.validateShardSchema('listingEvents', erow, esb.manifest.rawRefs),
      'SHARD_SCHEMA'
    )
    const noBody = freshInput()
    delete noBody.bodies[noBody.index.sources[0].path]
    reject(() => api.replayFacts(noBody), 'RAW_SET')
    const interval = assignments()
    interval[0].validTo = interval[0].validFrom
    reject(() => api.resolveIdentity(interval, 'TWSE', '8908', '2026-10-16'), 'IDENTITY')
    const cmp = comparison()
    cmp.values[0].unit = 'USD/share'
    reject(
      () => api.comparisonValue(cmp, '2026-10-16', ['synthetic-reviewed-rule']),
      'COMPARISON_BASIS'
    )
    const duplicate = comparison()
    duplicate.values.push(copy(duplicate.values[0]))
    reject(
      () => api.comparisonValue(duplicate, '2026-10-16', ['synthetic-reviewed-rule']),
      'COMPARISON_BASIS'
    )
    expect(
      api.lastCompleteSession(
        [
          { ...day(), snapshotComplete: false },
          { ...day(), date: '2026-10-22' },
        ],
        walkContext()
      )
    ).toBe('2026-10-22')
    const absent = pack()
    reject(
      () =>
        api.validateCoverage(
          absent.manifest.coverage,
          absent.work.requiredScopes,
          {},
          { factIndex: absent.factIndex, rawBodies: absent.rawBodies },
          absent.annual
        ),
      'RELEASE_COVERAGE'
    )
    for (const field of ['exactUrl', 'requestParams']) {
      const x = pack(),
        r = x.manifest.rawRefs[0]
      if (field === 'exactUrl')
        r.acquisitionEvidence.receipt.exactUrl = 'https://www.tpex.org.tw/different-source'
      else r.acquisitionEvidence.receipt.requestParams = { date: 'wrong-period' }
      x.trust.collectorReceipts = [api.sha256(api.jcs(r.acquisitionEvidence.receipt))]
      x.trust.observations = [api.sha256(api.jcs(r))]
      x.rawIndexBytes = Buffer.from(api.jcs({ sources: x.manifest.rawRefs }))
      x.trust.rawIndexSha = api.sha256(x.rawIndexBytes)
      x.work.rawIndexSha = x.trust.rawIndexSha
      repinManifest(x)
      reject(() => api.validateAdmission(x), 'RAW_ADMISSION')
    }
    const provenance = copy(input.index.sources[3])
    provenance.acquiredAt = '2026-09-10T23:18:07+08:00'
    reject(() => api.verifyProvenance(provenance, input.originalManifest), 'PROVENANCE')
    reject(
      () => api.validateValue({ ...value(), value: { numerator: 1, denominator: 0 } }),
      'MISSING_VALUE'
    )
    writeFileSync(
      join(evidence, 'r2-conjunct-controls.json'),
      api.jcs({
        scope:
          'exact rejection reasons for header/pin/lifetime/C2/coverage/five shards/identity/missing-body/comparison',
        status: 'PASS',
      })
    )
  })

  it('persists shard predicate witnesses that kill M26–M29 in the full CI test suite', () => {
    const changes = {
      sessions: (r) => {
        r[0].state = 'invalid'
      },
      securities: (r) => {
        r[0].names = 'not-an-array'
      },
      corporateActions: (r) => {
        r[0].kind = 'invented'
      },
      comparisonExceptions: (r) => {
        r[0].sessionFrom = '2026-10-17'
        r[0].sessionTo = '2026-10-16'
      },
    }
    for (const [kind, change] of Object.entries(changes)) {
      const x = familyPack(kind),
        rows = api.parseJson(x.shards['shards/synthetic.json'].toString())
      expect(() => api.validateShardSchema(kind, rows, x.manifest.rawRefs)).not.toThrow()
      change(rows)
      expect(() => api.validateShardSchema(kind, rows, x.manifest.rawRefs)).toThrow(
        /^SHARD_SCHEMA$/
      )
    }
  })
  it('never launders reviewed cancelled, superseded or pending status through C2', () => {
    for (const sourceStatus of ['cancelled', 'superseded', 'pending']) {
      for (const requested of ['announced', 'effective']) {
        const x = familyPack('listingEvents')
        x.factIndex.observations[0].records[0].record.status = sourceStatus
        x.factIndex.observations[0].quotes = [
          { securityId: 'twsec:test1', market: 'TWSE', sessionDate: '2026-10-16' },
        ]
        sealFixture(x)
        mutateRows(x, (r) => {
          r[0].status = requested
        })
        expect(() => api.validateAdmission(x)).toThrow(/^ROW_FACT$/)
      }
      const x = c2(sourceStatus)
      x.event.status = 'announced'
      expect(() => api.applyC2(x.event, x.quote, x.deadline, x.context)).toThrow(/^C2_FACT$/)
    }
    const cancelled = familyPack('listingEvents')
    cancelled.factIndex.observations[0].records[0].record.status = 'cancelled'
    sealFixture(cancelled)
    mutateRows(cancelled, (r) => {
      r[0].status = 'cancelled'
    })
    expect(() => api.validateAdmission(cancelled)).not.toThrow()
    const unknown = familyPack('listingEvents')
    const r = unknown.factIndex.observations[0].records[0].record
    r.kind = 'listing'
    r.fromMarket = 'unknown'
    r.status = 'pending'
    unknown.factIndex.observations[0].quotes = [
      { securityId: r.securityId, market: 'TWSE', sessionDate: r.effectiveDate },
    ]
    sealFixture(unknown)
    mutateRows(unknown, (rows) => {
      rows[0].kind = 'listing'
      rows[0].fromMarket = 'unknown'
      rows[0].status = 'effective'
    })
    expect(() => api.validateAdmission(unknown)).toThrow(/^ROW_FACT$/)
  })
  it('rejects omission of an in-scope reviewed page even with correct hashes and declared subset counts', () => {
    const x = twoPagePack()
    expect(() => api.validateAdmission(x)).not.toThrow()
    mutateRows(x, (r) => r.splice(1))
    x.manifest.coverage[0].evidenceRefs.splice(1)
    x.manifest.coverage[0].completenessEvidence = {
      total: 1,
      uniqueRows: 1,
      pages: 1,
      expectedPages: 1,
    }
    repinManifest(x)
    expect(() => api.validateAdmission(x)).toThrow(/^RELEASE_COVERAGE$/)
  })
  it('requires reviewed range and source-declared zero rather than inferring completeness from empty observations', () => {
    const future = pack()
    future.manifest.coverage[0].through = '2026-12-31'
    future.work.requiredScopes[0].through = '2026-12-31'
    repinManifest(future)
    expect(() => api.validateAdmission(future)).toThrow(/^RELEASE_COVERAGE$/)
    const certifiedFuture = pack()
    certifiedFuture.factIndex.coverage[0].through = '2026-12-31'
    certifiedFuture.manifest.coverage[0].through = '2026-12-31'
    certifiedFuture.work.requiredScopes[0].through = '2026-12-31'
    sealFixture(certifiedFuture)
    expect(() => api.validateAdmission(certifiedFuture)).toThrow(/^RELEASE_COVERAGE$/)
    const zero = familyPack('listingEvents')
    zero.factIndex.observations[0].records = []
    zero.factIndex.coverage[0].completenessEvidence = {
      total: 0,
      uniqueRows: 0,
      pages: 1,
      expectedPages: 1,
    }
    zero.manifest.coverage[0].completenessEvidence = {
      total: 0,
      uniqueRows: 0,
      pages: 1,
      expectedPages: 1,
    }
    sealFixture(zero)
    mutateRows(zero, (r) => r.splice(0))
    expect(() => api.validateAdmission(zero)).not.toThrow()
    const blank = familyPack('listingEvents')
    blank.factIndex.observations[0].records = []
    blank.factIndex.coverage[0].completenessEvidence = {
      total: 0,
      uniqueRows: 0,
      pages: 1,
      expectedPages: 1,
    }
    blank.manifest.coverage[0].completenessEvidence = {
      total: 0,
      uniqueRows: 0,
      pages: 1,
      expectedPages: 1,
    }
    sealFixture(blank, Buffer.from('{"records":[],"quotes":[]}'))
    mutateRows(blank, (r) => r.splice(0))
    expect(() => api.validateAdmission(blank)).toThrow(/^RELEASE_COVERAGE$/)
  })
  it('keeps the data cutoff and version immutable while allowing signed evening and Saturday retries', () => {
    const x = pack(),
      sha = x.manifestSha,
      cutoff = x.work.deadline
    for (const now of [
      '2026-10-16T20:00:00+08:00',
      '2026-10-16T22:40:00+08:00',
      '2026-10-17T10:29:59+08:00',
    ]) {
      x.now = now
      expect(() => api.validateAdmission(x)).not.toThrow()
      expect(x.manifestSha).toBe(sha)
      expect(x.work.deadline).toBe(cutoff)
    }
    x.now = '2026-10-17T10:30:01+08:00'
    expect(() => api.validateAdmission(x)).toThrow(/^WORK_WINDOW$/)
    const late = pack()
    late.manifest.rawRefs[0].acquiredAt = '2026-10-16T17:40:00+08:00'
    late.manifest.rawRefs[0].acquisitionEvidence.receipt.acquiredAt =
      late.manifest.rawRefs[0].acquiredAt
    late.factIndex.observations[0].acquiredAt = late.manifest.rawRefs[0].acquiredAt
    late.manifest.observedThrough = late.manifest.rawRefs[0].acquiredAt
    sealFixture(late)
    expect(() => api.validateAdmission(late)).toThrow(/^OBSERVATION_TIME$/)
  })

  it('retains Claude R4 independent same-shape controls and hostile oracle in CI', () => {
    // Ported from claude-qa-r4/probes-r4.mjs; synthetic only, no real root approval.
    const annual = input.annual,
      clone = copy,
      assertVerdict = expect
    const expectedVerdicts = {
      C0: 'ACCEPT',
      C1: 'ACCEPT',
      S1: 'REJECT:ROW_FACT',
      S1b: 'REJECT:ROW_FACT',
      S1d: 'REJECT:ROW_FACT',
      S1e: 'ACCEPT',
      S4: 'REJECT:ROW_FACT',
      'S2-control': 'ACCEPT',
      S2: 'REJECT:ROW_FACT',
      S2b: 'REJECT:ROW_FACT',
      CC2: 'ACCEPT',
      S1c: 'REJECT:C2_FACT',
      S2c: 'REJECT:C2_FACT',
      'S2c-control': 'ACCEPT',
      'Z0-control': 'ACCEPT',
      Z0: 'REJECT:ROW_FACT',
      Z0b: 'REJECT:C2_FACT',
      Z0c: 'REJECT:C2_FACT',
      Z0d: 'REJECT:C2_FACT',
      Z0e: 'REJECT:RELEASE_COVERAGE',
      'Z1-control': 'ACCEPT',
      Z2: 'REJECT:RELEASE_COVERAGE',
      Z3: 'REJECT:RELEASE_COVERAGE',
      Z3b: 'REJECT:RELEASE_COVERAGE',
      Z3c: 'REJECT:RELEASE_COVERAGE',
      Z3d: 'REJECT:RELEASE_COVERAGE',
      Z3e: 'REJECT:RELEASE_COVERAGE',
      'P0-control': 'ACCEPT',
      P1: 'REJECT:RELEASE_COVERAGE',
      P1b: 'REJECT:RELEASE_COVERAGE',
      P1c: 'REJECT:RELEASE_COVERAGE',
      P1d: 'REJECT:RELEASE_COVERAGE',
      P2: 'REJECT:RELEASE_COVERAGE',
      'P2-control': 'ACCEPT',
      P3: 'REJECT:RELEASE_COVERAGE',
      P4: 'REJECT:RELEASE_COVERAGE',
      P5: 'REJECT:RELEASE_COVERAGE',
      P6: 'REJECT:RELEASE_COVERAGE',
      P7: 'REJECT:RELEASE_COVERAGE',
      S3: 'REJECT:ROW_FACT',
      S3r: 'REJECT:ROW_FACT',
      'S3r-control': 'ACCEPT',
      R0: 'REJECT:RELEASE_COVERAGE',
      R0b: 'REJECT:RELEASE_COVERAGE',
      R0c: 'REJECT:RELEASE_COVERAGE',
      R0d: 'REJECT:RELEASE_COVERAGE',
      W0a: 'ACCEPT',
      W0b: 'ACCEPT',
      W0c: 'ACCEPT',
      W0d: 'REJECT:WORK_WINDOW',
      'W1-control': 'ACCEPT',
      W1a: 'REJECT:WORK_WINDOW',
      W1b: 'REJECT:WORK_WINDOW',
      W1c: 'REJECT:WORK_WINDOW',
      W2: 'REJECT:WORK_WINDOW',
      W3: 'REJECT:WORK_WINDOW',
      W4: 'REJECT:OBSERVATION_TIME',
      W5: 'REJECT:TIME',
      Z6: 'REJECT:RELEASE_COVERAGE',
    }
    function obsDef(id, url, at, { families = [], markets, records = [], quotes = [], body } = {}) {
      const raw = Buffer.from(
        typeof body === 'string'
          ? body
          : JSON.stringify({
              stat: 'OK',
              synthetic: id,
              note: 'NOT REAL MARKET DATA',
              ...(body || {}),
            })
      )
      const sha = api.sha256(raw)
      const host = new URL(url).hostname
      return {
        id,
        url,
        at,
        raw,
        sha,
        families,
        records,
        quotes,
        markets: markets || [host.endsWith('tpex.org.tw') ? 'TPEx' : 'TWSE'],
      }
    }
    const refOf = (o, locator = 'row=1') => ({
      path: `raw/${o.sha}.body`,
      bodySha256: o.sha,
      locator,
    })
    const core = (row) =>
      Object.fromEntries(
        Object.entries(row).filter(
          ([k]) =>
            ![
              'status',
              'statusAsOf',
              'evidenceRefs',
              'coverageRef',
              'reason',
              'dateLabel',
            ].includes(k)
        )
      )
    const idOf = (kind, r) =>
      kind === 'sessions'
        ? `${r.market}:${r.sessionDate}`
        : kind === 'securities'
          ? r.securityId
          : r.eventId
    function rawRefOf(o) {
      const params = Object.fromEntries(new URL(o.url).searchParams)
      return {
        observationId: o.observationId || `obs:${o.id}`,
        exactUrl: o.url,
        requestParams: params,
        acquiredAt: o.at,
        declaredPublishedAt: null,
        bodySha256: o.sha,
        bodyBytes: o.raw.length,
        locator: 'row=1',
        sourceOwner: 'SYNTHETIC_CLAUDE_R4',
        evidenceClass: 'synthetic-claude-r4',
        acquisitionEvidence: {
          kind: 'collector-receipt',
          receipt: {
            exactUrl: o.url,
            requestParams: params,
            httpStatus: 200,
            bodySha256: o.sha,
            acquiredAt: o.at,
          },
        },
      }
    }

    // spec -> admission args; every pin recomputed honestly ("hash right, human pinned")
    function seal(spec) {
      const rawRefs = spec.obs.map(rawRefOf)
      const rawBodies = Object.fromEntries(spec.obs.map((o) => [o.sha, o.raw]))
      const certs =
        spec.certs || spec.coverage.map((c) => certFrom(c, spec.totalObs || spec.obs[0]))
      const factIndex = {
        schema: 'tw-refdata-reviewed-facts/v1',
        observations: spec.obs.map((o, i) => ({
          observationId: rawRefs[i].observationId,
          bodySha256: o.sha,
          exactUrl: o.url,
          acquiredAt: o.at,
          markets: o.markets,
          eventFamilies: o.families,
          records: o.records,
          quotes: o.quotes,
        })),
        coverage: certs,
      }
      const shards = {},
        descriptors = []
      for (const [kind, rows0] of Object.entries(spec.shards)) {
        const rows = [...rows0].sort((a, b) => (idOf(kind, a) < idOf(kind, b) ? -1 : 1))
        const bytes = Buffer.from(api.jcs(rows))
        const path = `shards/${kind}.json`
        shards[path] = bytes
        descriptors.push({ kind, path, sha256: api.sha256(bytes), bytes: bytes.length })
      }
      const manifest = {
        schemaVersion: 'tw-refdata/v1',
        rulesVersion: 'synthetic-claude-r4/v1',
        releaseId: 'SYNTHETIC_CLAUDE_R4',
        producerRevision: 'c'.repeat(40),
        publisherId: 'SYNTHETIC_CLAUDE_R4',
        createdAt: '2026-10-16T14:15:00+08:00',
        observedThrough: spec.obs.reduce(
          (latest, o) => (Date.parse(o.at) > Date.parse(latest) ? o.at : latest),
          spec.obs[0].at
        ),
        validFrom: '2026-10-16T14:15:00+08:00',
        expiresAt: '2026-10-19T23:10:00+08:00',
        supersedes: null,
        publishedAt: '2026-10-16T14:16:00+08:00',
        shards: descriptors,
        rawRefs,
        coverage: spec.coverage,
        ...spec.manifest,
      }
      const rawIndexBytes = Buffer.from(api.jcs({ sources: manifest.rawRefs }))
      const trust = {
        approved: true,
        publishers: [manifest.publisherId],
        revokedPublishers: [],
        rules: [manifest.rulesVersion],
        badReleases: [],
        manifests: [],
        rawIndexSha: api.sha256(rawIndexBytes),
        observations: manifest.rawRefs.map((r) => api.sha256(api.jcs(r))),
        collectorReceipts: manifest.rawRefs.map((r) =>
          api.sha256(api.jcs(r.acquisitionEvidence.receipt))
        ),
        annualSha: api.sha256(api.jcs(annual)),
        factIndexSha: api.sha256(api.jcs(factIndex)),
      }
      const manifestSha = api.sha256(api.jcs(manifest))
      trust.manifests = [manifestSha]
      const work = {
        manifestSha,
        releaseId: manifest.releaseId,
        rulesVersion: manifest.rulesVersion,
        rawIndexSha: trust.rawIndexSha,
        targetDate: '2026-10-16',
        nextSession: '2026-10-19',
        signedRetryWindow: { ...api.P4_RETRY_WINDOW },
        startedAt: '2026-10-16T14:16:00+08:00',
        deadline: '2026-10-16T15:10:00+08:00',
        retryUntil: '2026-10-17T10:30:00+08:00',
        requiredScopes: spec.requiredScopes,
        consumer: 'P4',
        lineageVerified: true,
        casVerified: true,
        openingVerified: true,
        calendarVerified: true,
        baselineVerified: true,
        criticalVerified: true,
        importedAtDoesNotReplaceFetchedAt: true,
        officialCollectorIndependent: true,
        finmindCalls: 0,
        currentFullRequired: false,
        ...spec.work,
      }
      if (spec.dropWork) for (const k of spec.dropWork) delete work[k]
      return {
        manifest,
        manifestSha,
        shards,
        rawBodies,
        trust,
        work,
        now: spec.now || '2026-10-16T15:00:00+08:00',
        annual,
        originalManifest: '',
        factIndex,
        rawIndexBytes,
        rawStored: {},
      }
    }
    const cov = (market, eventFamily, from, through, refs, ev) => ({
      market,
      instrumentType: 'common_stock',
      eventFamily,
      from,
      through,
      status: 'complete',
      completenessEvidence: ev || { total: 1, uniqueRows: 1, pages: 1, expectedPages: 1 },
      evidenceRefs: refs,
      reason: 'synthetic; NOT REAL',
    })
    const certFrom = (c, totalObs, locator = '/total') => ({
      ...clone(c),
      totalEvidenceRef: refOf(totalObs, locator),
    })
    const scope = (market, eventFamily, from, through) => ({
      market,
      instrumentType: 'common_stock',
      eventFamily,
      from,
      through,
    })

    const AT_ANN = '2026-10-16T08:00:00+08:00'
    const AT_Q = '2026-10-16T14:05:00+08:00'
    const FROM = '2026-10-15',
      THRU = '2026-10-16'
    function transferRow(over = {}) {
      return {
        eventId: 'syn:transfer',
        securityId: 'twsec:syn1',
        kind: 'market_transfer',
        announcedAt: '2026-10-15T13:00:00+08:00',
        effectiveDate: '2026-10-16',
        validTo: null,
        fromMarket: 'TPEx',
        toMarket: 'TWSE',
        evidenceRefs: [],
        status: 'announced',
        statusAsOf: '2026-10-16T14:15:00+08:00',
        ...over,
      }
    }
    function quoteObs(securityId = 'twsec:syn1', market = 'TWSE', at = AT_Q) {
      const host = market === 'TWSE' ? 'https://www.twse.com.tw' : 'https://www.tpex.org.tw'
      return obsDef(`quote-${market}`, `${host}/synthetic/quote`, at, {
        families: ['quotes'],
        quotes: [{ securityId, market, sessionDate: '2026-10-16' }],
      })
    }
    // listing family base: one TWSE announcement page declaring total=1 (+ optional quote observation)
    function listingSpec({
      rowOver = {},
      recordStatus = 'announced',
      recordOver = {},
      withQuote = false,
      effective = false,
    } = {}) {
      const row0 = transferRow(rowOver)
      const ann = obsDef('twse-ann-p1', 'https://www.twse.com.tw/synthetic/ann?page=1', AT_ANN, {
        families: ['listingEvents'],
        body: { total: 1 },
        records: [
          {
            family: 'listingEvents',
            market: 'TWSE',
            record: { ...core(row0), ...recordOver, status: recordStatus },
          },
        ],
      })
      const obs = [ann]
      const row = { ...row0, evidenceRefs: [refOf(ann)] }
      if (withQuote || effective) {
        const q = quoteObs(row.securityId, 'TWSE')
        obs.push(q)
        if (effective) {
          row.evidenceRefs = [refOf(ann), refOf(q)]
          row.status = 'effective'
          row.statusAsOf = '2026-10-16T14:10:00+08:00'
        }
      }
      return {
        obs,
        totalObs: ann,
        shards: { listingEvents: [row] },
        coverage: [cov('TWSE', 'listingEvents', FROM, THRU, [refOf(ann)])],
        requiredScopes: [scope('TWSE', 'listingEvents', FROM, THRU)],
      }
    }

    // ---- probe runner --------------------------------------------------------------------
    const results = []
    function outcome(fn) {
      try {
        const r = fn()
        return {
          verdict: 'ACCEPT',
          detail:
            r && typeof r === 'object'
              ? { productionAdmissionGranted: r.productionAdmissionGranted, status: r.status }
              : r,
        }
      } catch (e) {
        return { verdict: `REJECT:${e.message}` }
      }
    }
    function probe(id, finding, expect, oracle, fn) {
      const o = outcome(fn)
      const pass =
        expect === 'ACCEPT'
          ? o.verdict === 'ACCEPT'
          : expect.startsWith('INFO')
            ? true
            : o.verdict.startsWith('REJECT')
      results.push({
        id,
        finding,
        expect,
        actual: o.verdict,
        contractHolds: pass,
        oracle,
        detail: o.detail,
      })
      assertVerdict(
        Object.hasOwn(expectedVerdicts, id) || expect.startsWith('INFO'),
        id + ': missing oracle'
      ).toBe(true)
      if (!expect.startsWith('INFO'))
        assertVerdict(o.verdict, `${id}: ${oracle}`).toBe(expectedVerdicts[id])
    }
    const admit = (spec) => () => api.validateAdmission(seal(spec))

    // ===== controls =====
    probe(
      'C0',
      'control',
      'ACCEPT',
      'announced transfer; owner cert + body total=1',
      admit(listingSpec())
    )
    probe(
      'C1',
      'control',
      'ACCEPT',
      '§3 C2 announced->effective with same-market same-day quote',
      admit(listingSpec({ effective: true }))
    )

    // ===== F17 status =====
    probe(
      'S1',
      'F17',
      'REJECT',
      '§3 cancelled 禁新套用: reviewed cancelled, shard effective',
      admit(listingSpec({ effective: true, recordStatus: 'cancelled' }))
    )
    probe(
      'S1b',
      'F17',
      'REJECT',
      'reviewed superseded, shard effective',
      admit(listingSpec({ effective: true, recordStatus: 'superseded' }))
    )
    probe(
      'S1d',
      'F17',
      'REJECT',
      'reviewed cancelled, shard announced (cancellation erased)',
      admit(listingSpec({ recordStatus: 'cancelled' }))
    )
    probe(
      'S1e',
      'F17-control',
      'ACCEPT',
      'reviewed cancelled, shard cancelled (closed record copied)',
      admit(listingSpec({ recordStatus: 'cancelled', rowOver: { status: 'cancelled' } }))
    )
    probe(
      'S4',
      'F17',
      'REJECT',
      'reviewed pending, shard effective',
      admit(listingSpec({ effective: true, recordStatus: 'pending' }))
    )
    // cross-observation: page A (cited by the row) says announced, page B (same market/family, NOT cited by row) says cancelled
    function crossCancelSpec(bStatus, { effective = true } = {}) {
      const s = listingSpec({ effective })
      const row0 = transferRow()
      const b = obsDef(
        'twse-ann-cancel',
        'https://www.twse.com.tw/synthetic/ann-cancel',
        '2026-10-16T09:00:00+08:00',
        {
          families: ['listingEvents'],
          records: [
            { family: 'listingEvents', market: 'TWSE', record: { ...core(row0), status: bStatus } },
          ],
        }
      )
      s.obs.splice(1, 0, b)
      s.coverage[0].evidenceRefs = [refOf(s.obs[0]), refOf(b)]
      s.coverage[0].completenessEvidence = { total: 1, uniqueRows: 1, pages: 2, expectedPages: 2 }
      s.certs = [certFrom(s.coverage[0], s.obs[0])]
      return s
    }
    probe(
      'S2-control',
      'F17-control',
      'ACCEPT',
      'second page also announced -> effective allowed',
      admit(crossCancelSpec('announced'))
    )
    probe(
      'S2',
      'F17',
      'REJECT',
      'brief: 同eventId任一cancelled會擋 — cancellation on another in-manifest page not cited by the row',
      admit(crossCancelSpec('cancelled'))
    )
    probe(
      'S2b',
      'F17',
      'REJECT',
      'same, superseded on another page',
      admit(crossCancelSpec('superseded'))
    )
    function c2Inputs(spec) {
      const x = seal(spec)
      const annIdx = 0,
        qIdx = spec.obs.findIndex((o) => o.families.includes('quotes'))
      const ctx = {
        factIndex: x.factIndex,
        trust: x.trust,
        rawRefs: x.manifest.rawRefs,
        rawBodies: x.rawBodies,
      }
      const row = spec.shards.listingEvents[0]
      const ann = spec.obs[annIdx],
        q = spec.obs[qIdx]
      return {
        event: {
          ...clone(row),
          status: 'announced',
          statusAsOf: '2026-10-16T14:15:00+08:00',
          evidenceRefs: [refOf(ann)],
          market: 'TWSE',
          announcementVerified: true,
          acquiredAt: ann.at,
          acquisitionEvidence: clone(x.manifest.rawRefs[annIdx].acquisitionEvidence),
        },
        quote: {
          securityId: row.securityId,
          market: 'TWSE',
          sessionDate: row.effectiveDate,
          official: true,
          rowPresent: true,
          acquiredAt: q.at,
          evidenceRef: refOf(q),
          acquisitionEvidence: clone(x.manifest.rawRefs[qIdx].acquisitionEvidence),
        },
        deadline: '2026-10-16T15:10:00+08:00',
        ctx,
      }
    }
    const c2 =
      (spec, mut = () => {}) =>
      () => {
        const i = c2Inputs(spec)
        mut(i)
        return api.applyC2(i.event, i.quote, i.deadline, i.ctx).status
      }
    probe(
      'CC2',
      'control',
      'ACCEPT',
      'applyC2 reviewed announced + same-day quote',
      c2(listingSpec({ withQuote: true }))
    )
    probe(
      'S1c',
      'F17',
      'REJECT',
      'applyC2 on reviewed cancelled',
      c2(listingSpec({ withQuote: true, recordStatus: 'cancelled' }))
    )
    probe(
      'S2c',
      'F17',
      'REJECT',
      'applyC2 with cancellation on another in-manifest page',
      c2(
        crossCancelSpec('cancelled', { effective: false }) &&
          (() => {
            const s = crossCancelSpec('cancelled', { effective: false })
            s.obs.push(quoteObs())
            return s
          })()
      )
    )
    probe(
      'S2c-control',
      'F17-control',
      'ACCEPT',
      'applyC2 with second page announced',
      c2(
        (() => {
          const s = crossCancelSpec('announced', { effective: false })
          s.obs.push(quoteObs())
          return s
        })()
      )
    )

    // ===== F22 listing fromMarket unknown =====
    const listingRow = (from) => ({ kind: 'listing', fromMarket: from, eventId: 'syn:listing' })
    probe(
      'Z0-control',
      'F22-control',
      'ACCEPT',
      '§2 listing ESB->TWSE effective with quote',
      admit(listingSpec({ effective: true, rowOver: listingRow('ESB') }))
    )
    probe(
      'Z0',
      'F22',
      'REJECT',
      '§2 C4 fromMarket unknown stays pending: listing unknown effective',
      admit(listingSpec({ effective: true, rowOver: listingRow('unknown') }))
    )
    probe(
      'Z0b',
      'F22',
      'REJECT',
      'applyC2: reviewed listing fromMarket unknown, event omits fromMarket',
      c2(listingSpec({ withQuote: true, rowOver: listingRow('unknown') }), (i) => {
        delete i.event.fromMarket
      })
    )
    probe(
      'Z0c',
      'F22',
      'REJECT',
      'applyC2: reviewed listing fromMarket unknown, event claims ESB',
      c2(listingSpec({ withQuote: true, rowOver: listingRow('unknown') }), (i) => {
        i.event.fromMarket = 'ESB'
      })
    )
    probe(
      'Z0d',
      'F22-control',
      'REJECT',
      'applyC2: reviewed+event both unknown (sanity, should reject)',
      c2(listingSpec({ withQuote: true, rowOver: listingRow('unknown') }))
    )

    probe(
      'Z0e',
      'F22',
      'REJECT',
      'admission: cited page says ESB, another in-manifest page says unknown for the same eventId (conflict)',
      () => {
        const s = listingSpec({ effective: true, rowOver: listingRow('ESB') })
        const r = { ...core(s.shards.listingEvents[0]), fromMarket: 'unknown', status: 'announced' }
        const b = obsDef(
          'twse-ann-unknown',
          'https://www.twse.com.tw/synthetic/ann-unknown',
          '2026-10-16T09:00:00+08:00',
          {
            families: ['listingEvents'],
            records: [{ family: 'listingEvents', market: 'TWSE', record: r }],
          }
        )
        s.obs.splice(1, 0, b)
        s.coverage[0].evidenceRefs = [refOf(s.obs[0]), refOf(b)]
        s.coverage[0].completenessEvidence = { total: 1, uniqueRows: 1, pages: 2, expectedPages: 2 }
        s.certs = [certFrom(s.coverage[0], s.obs[0])]
        return api.validateAdmission(seal(s))
      }
    )

    // ===== F22 zero / empty =====
    function zeroSpec(body, locator = '/total') {
      const o = obsDef('twse-empty', 'https://www.twse.com.tw/synthetic/ann?page=1', AT_ANN, {
        families: ['listingEvents'],
        records: [],
        body,
      })
      const c = cov('TWSE', 'listingEvents', FROM, THRU, [refOf(o)], {
        total: 0,
        uniqueRows: 0,
        pages: 1,
        expectedPages: 1,
      })
      return {
        obs: [o],
        shards: { listingEvents: [] },
        coverage: [c],
        certs: [certFrom(c, o, locator)],
        requiredScopes: [scope('TWSE', 'listingEvents', FROM, THRU)],
      }
    }
    probe(
      'Z1-control',
      'F22-control',
      'ACCEPT',
      'source-declared total=0 with stat OK',
      admit(zeroSpec({ total: 0, data: [] }))
    )
    probe(
      'Z2',
      'F22',
      'REJECT',
      '§3 rule 4 空回應≠無事件: no declared total',
      admit(zeroSpec({ data: [] }))
    )
    probe(
      'Z3',
      'F22',
      'REJECT',
      'brief: 不能拿空陣列length推0 — pointer /data/length',
      admit(zeroSpec({ data: [] }, '/data/length'))
    )
    probe(
      'Z3b',
      'F22',
      'REJECT',
      'pointer to string "0"',
      admit(zeroSpec({ total: '0', data: [] }))
    )
    probe(
      'Z3c',
      'F22',
      'REJECT',
      'pointer to empty array itself',
      admit(zeroSpec({ data: [] }, '/data'))
    )
    probe(
      'Z3d',
      'F22',
      'REJECT',
      'TWSE no-data stat with total 0',
      admit(zeroSpec({ stat: '很抱歉，沒有符合條件的資料!', total: 0 }))
    )
    probe(
      'Z3e',
      'F22',
      'REJECT',
      'body is not JSON (HTML empty page)',
      admit(zeroSpec('<html><body>查無資料</body></html>'))
    )
    probe(
      'Z6',
      'F18-total-proof-scope',
      'REJECT',
      'totalEvidenceRef points into an unrelated TPEx quotes body that happens to carry total=0',
      () => {
        const s = zeroSpec({ data: [] })
        const tp = obsDef('tpex-other', 'https://www.tpex.org.tw/synthetic/other', AT_ANN, {
          families: ['quotes'],
          body: { total: 0 },
        })
        s.obs.push(tp)
        s.certs = [certFrom(s.coverage[0], tp)]
        return api.validateAdmission(seal(s))
      }
    )

    // ===== F18 pages =====
    function twoPage({
      citeB = true,
      rowB = true,
      eTotal,
      ePages,
      certRefsB = true,
      certPages = 2,
      declared = 2,
      dropB = false,
    } = {}) {
      const r1 = transferRow(),
        r2 = transferRow({ eventId: 'syn:transfer2', securityId: 'twsec:syn2' })
      const A = obsDef('twse-ann-p1', 'https://www.twse.com.tw/synthetic/ann?page=1', AT_ANN, {
        families: ['listingEvents'],
        body: { total: declared },
        records: [
          { family: 'listingEvents', market: 'TWSE', record: { ...core(r1), status: 'announced' } },
        ],
      })
      const B = obsDef('twse-ann-p2', 'https://www.twse.com.tw/synthetic/ann?page=2', AT_ANN, {
        families: ['listingEvents'],
        body: { total: declared },
        records: [
          { family: 'listingEvents', market: 'TWSE', record: { ...core(r2), status: 'announced' } },
        ],
      })
      const obs = dropB ? [A] : [A, B]
      const rows = [{ ...r1, evidenceRefs: [refOf(A)] }]
      if (rowB && !dropB) rows.push({ ...r2, evidenceRefs: [refOf(B)] })
      const refs = citeB && !dropB ? [refOf(A), refOf(B)] : [refOf(A)]
      const nT = eTotal ?? rows.length,
        nP = ePages ?? refs.length
      const c = cov('TWSE', 'listingEvents', FROM, THRU, refs, {
        total: nT,
        uniqueRows: nT,
        pages: nP,
        expectedPages: nP,
      })
      const cert = certFrom(
        {
          ...c,
          evidenceRefs: certRefsB && !dropB ? [refOf(A), refOf(B)] : [refOf(A)],
          completenessEvidence: {
            total: declared,
            uniqueRows: declared,
            pages: certPages,
            expectedPages: certPages,
          },
        },
        A
      )
      return {
        obs,
        shards: { listingEvents: rows },
        coverage: [c],
        certs: [cert],
        requiredScopes: [scope('TWSE', 'listingEvents', FROM, THRU)],
      }
    }
    probe(
      'P0-control',
      'F18-control',
      'ACCEPT',
      'two pages cited, both rows, cert 2/2, body total 2',
      admit(twoPage())
    )
    probe(
      'P1',
      'F18',
      'REJECT',
      'R3 N2: cite page 1 only + drop page-2 row (1/1)',
      admit(twoPage({ citeB: false, rowB: false }))
    )
    probe(
      'P1b',
      'F18',
      'REJECT',
      'cite both, drop page-2 row (total 1, pages 2)',
      admit(twoPage({ rowB: false }))
    )
    probe(
      'P1c',
      'F18',
      'REJECT',
      'brief 不能少引一頁: both rows output, counts 2/2, but coverage cites page 1 only',
      admit(twoPage({ citeB: false, ePages: 2 }))
    )
    probe(
      'P1d',
      'F18-defense',
      'REJECT',
      'cert under-references page 2 (pages 1) while page 2 holds an in-range reviewed record',
      admit(twoPage({ certRefsB: false, certPages: 1 }))
    )
    probe(
      'P2',
      'F18',
      'REJECT',
      'page 2 absent from manifest entirely; body declares total 2; shard 1 row',
      admit(twoPage({ dropB: true, certPages: 1 }))
    )
    probe(
      'P2-control',
      'F18-control',
      'ACCEPT',
      'single page, body declares 1 (same shape as P2)',
      admit(twoPage({ dropB: true, certPages: 1, declared: 1 }))
    )
    probe('P3', 'F18', 'REJECT', 'cert total 2 vs body declared 1', () => {
      const s = twoPage()
      s.certs[0].totalEvidenceRef = refOf(obsDef('x', 'https://www.twse.com.tw/x', AT_ANN))
      return api.validateAdmission(seal(s))
    })
    probe('P4', 'F18', 'REJECT', 'two overlapping owner certs for same scope (ambiguous)', () => {
      const s = twoPage()
      s.certs.push({ ...clone(s.certs[0]), from: '2026-10-01' })
      return api.validateAdmission(seal(s))
    })

    probe(
      'P5',
      'F18',
      'REJECT',
      'owner cert itself says pages 1 of expectedPages 2 (one page missing) yet status complete',
      admit(
        (() => {
          const s = twoPage({ dropB: true, certPages: 1, declared: 1 })
          s.certs[0].completenessEvidence.expectedPages = 2
          return s
        })()
      )
    )
    probe(
      'P6',
      'F18-defense',
      'REJECT',
      'in-manifest page 2 holds an in-range reviewed record; cert and coverage both ignore it (cert 1/1, body 1)',
      admit(twoPage({ citeB: false, rowB: false, certRefsB: false, certPages: 1, declared: 1 }))
    )
    probe(
      'P7',
      'F18',
      'REJECT',
      'owner cert total 1 but uniqueRows 2 (self-inconsistent)',
      admit(
        (() => {
          const s = twoPage({ dropB: true, certPages: 1, declared: 1 })
          s.certs[0].completenessEvidence.uniqueRows = 2
          return s
        })()
      )
    )
    probe(
      'S3',
      'F17',
      'REJECT',
      'same eventId bound to a different securityId on another in-manifest page',
      () => {
        const s = crossCancelSpec('announced')
        s.obs[1].records[0].record.securityId = 'twsec:other'
        s.obs[1] = obsDef(s.obs[1].id, s.obs[1].url, s.obs[1].at, {
          families: s.obs[1].families,
          records: s.obs[1].records,
        })
        s.coverage[0].evidenceRefs = [refOf(s.obs[0]), refOf(s.obs[1])]
        s.coverage[0].completenessEvidence = { total: 1, uniqueRows: 1, pages: 2, expectedPages: 2 }
        s.certs = [
          {
            ...certFrom(s.coverage[0], s.obs[0]),
            completenessEvidence: { total: 2, uniqueRows: 2, pages: 2, expectedPages: 2 },
          },
        ]
        s.obs[0] = obsDef(s.obs[0].id, s.obs[0].url, s.obs[0].at, {
          families: s.obs[0].families,
          records: s.obs[0].records,
          body: { total: 2 },
        })
        s.shards.listingEvents[0].evidenceRefs = [
          refOf(s.obs[0]),
          s.shards.listingEvents[0].evidenceRefs[1],
        ]
        s.coverage[0].evidenceRefs = [refOf(s.obs[0]), refOf(s.obs[1])]
        s.certs = [
          {
            ...certFrom(s.coverage[0], s.obs[0]),
            completenessEvidence: { total: 2, uniqueRows: 2, pages: 2, expectedPages: 2 },
          },
        ]
        return api.validateAdmission(seal(s))
      }
    )

    probe(
      'S3r',
      'F17',
      'REJECT',
      'validateRowFacts: same eventId bound to another securityId on another in-manifest page',
      () => {
        const s = crossCancelSpec('announced')
        const B = s.obs[1]
        s.obs[1] = obsDef(B.id, B.url, B.at, {
          families: B.families,
          records: [
            { ...B.records[0], record: { ...B.records[0].record, securityId: 'twsec:other' } },
          ],
        })
        const x = seal(s)
        const ctx = {
          factIndex: x.factIndex,
          trust: x.trust,
          rawRefs: x.manifest.rawRefs,
          rawBodies: x.rawBodies,
        }
        const rows = JSON.parse(x.shards['shards/listingEvents.json'].toString())
        return api.validateRowFacts('listingEvents', rows, ctx, {
          createdAt: x.manifest.createdAt,
          observedThrough: x.manifest.observedThrough,
          deadline: x.work.deadline,
          annual,
        })
      }
    )
    probe(
      'S3r-control',
      'F17-control',
      'ACCEPT',
      'validateRowFacts same shape, second page same securityId',
      () => {
        const x = seal(crossCancelSpec('announced'))
        const ctx = {
          factIndex: x.factIndex,
          trust: x.trust,
          rawRefs: x.manifest.rawRefs,
          rawBodies: x.rawBodies,
        }
        const rows = JSON.parse(x.shards['shards/listingEvents.json'].toString())
        return api.validateRowFacts('listingEvents', rows, ctx, {
          createdAt: x.manifest.createdAt,
          observedThrough: x.manifest.observedThrough,
          deadline: x.work.deadline,
          annual,
        }).length
      }
    )

    // ===== F19 range =====
    probe(
      'R0',
      'F19',
      'REJECT',
      'R3 N3: complete through 2026-12-31 from a 10-16 observation (cert also says 12-31)',
      () => {
        const s = listingSpec()
        s.coverage[0].through = '2026-12-31'
        s.requiredScopes[0].through = '2026-12-31'
        return api.validateAdmission(seal(s))
      }
    )
    probe('R0b', 'F19', 'REJECT', 'manifest through beyond cert through', () => {
      const s = listingSpec()
      s.certs = [certFrom({ ...s.coverage[0], through: '2026-10-15' }, s.obs[0])]
      return api.validateAdmission(seal(s))
    })
    probe('R0c', 'F19', 'REJECT', 'manifest from before cert from', () => {
      const s = listingSpec()
      s.certs = [certFrom({ ...s.coverage[0], from: '2026-10-16' }, s.obs[0])]
      return api.validateAdmission(seal(s))
    })
    probe(
      'R0d',
      'F19',
      'REJECT',
      'owner cert not complete (unknown) cannot back manifest complete',
      () => {
        const s = listingSpec()
        s.certs = [{ ...clone(s.coverage[0]), status: 'unknown', totalEvidenceRef: null }]
        return api.validateAdmission(seal(s))
      }
    )
    probe(
      'R1',
      'F19-INFO',
      'INFO',
      'group acquired 10-01 and 10-16: through 10-16 uses the LATEST acquisition (max), not the oldest',
      () => {
        const s = twoPage()
        s.obs[1].at = '2026-10-01T08:00:00+08:00'
        return api.validateAdmission(seal(s))
      }
    )

    // ===== F20 windows =====
    const nowAt =
      (now, extra = {}) =>
      () => {
        const s = listingSpec()
        s.now = now
        Object.assign(s, extra)
        return api.validateAdmission(seal(s))
      }
    probe(
      'W0a',
      'F20-control',
      'ACCEPT',
      'Fri target, 20:00 retry, deadline 15:10',
      nowAt('2026-10-16T20:00:00+08:00')
    )
    probe(
      'W0b',
      'F20-control',
      'ACCEPT',
      'Fri target, 22:40 retry',
      nowAt('2026-10-16T22:40:00+08:00')
    )
    probe(
      'W0c',
      'F20-control',
      'ACCEPT',
      'Fri target, Sat 10:00 retry',
      nowAt('2026-10-17T10:00:00+08:00')
    )
    probe('W0d', 'F20', 'REJECT', 'Fri target, Sat 10:30:01', nowAt('2026-10-17T10:30:01+08:00'))
    const mon = {
      work: {
        targetDate: '2026-10-19',
        nextSession: '2026-10-20',
        startedAt: '2026-10-19T14:16:00+08:00',
        deadline: '2026-10-19T15:10:00+08:00',
        retryUntil: '2026-10-19T23:10:00+08:00',
      },
      manifest: { expiresAt: '2026-10-20T23:10:00+08:00' },
    }
    const monW =
      (now, work = {}) =>
      () => {
        const s = listingSpec()
        s.now = now
        s.work = { ...mon.work, ...work }
        s.manifest = { ...mon.manifest }
        return api.validateAdmission(seal(s))
      }
    probe(
      'W1-control',
      'F20-control',
      'ACCEPT',
      'Mon target, 22:40 retry',
      monW('2026-10-19T22:40:00+08:00')
    )
    probe(
      'W1a',
      'F20',
      'REJECT',
      'Mon target, retryUntil 23:30 beyond signed 23:10',
      monW('2026-10-19T23:20:00+08:00', { retryUntil: '2026-10-19T23:30:00+08:00' })
    )
    probe(
      'W1b',
      'F20',
      'REJECT',
      'Mon target, retryUntil Tue 10:30 (Saturday rule only for Friday)',
      monW('2026-10-20T10:00:00+08:00', { retryUntil: '2026-10-20T10:30:00+08:00' })
    )
    probe('W1c', 'F20', 'REJECT', 'Mon target, now 23:10:01', monW('2026-10-19T23:10:01+08:00'))
    probe(
      'W2',
      'F20',
      'REJECT',
      'data deadline later than retryUntil',
      monW('2026-10-19T20:00:00+08:00', {
        deadline: '2026-10-19T23:20:00+08:00',
        retryUntil: '2026-10-19T23:10:00+08:00',
      })
    )
    probe(
      'W3',
      'F20',
      'REJECT',
      'work started after its own data cutoff',
      monW('2026-10-19T16:00:00+08:00', { startedAt: '2026-10-19T15:30:00+08:00' })
    )
    probe('W4', 'F20', 'REJECT', 'brief: 17:40 晚到不能進 15:10 early', () => {
      const s = listingSpec()
      s.obs[0].at = '2026-10-16T17:40:00+08:00'
      s.manifest = {
        createdAt: '2026-10-16T17:45:00+08:00',
        validFrom: '2026-10-16T17:45:00+08:00',
        publishedAt: '2026-10-16T17:46:00+08:00',
      }
      s.work = { startedAt: '2026-10-16T17:50:00+08:00' }
      s.now = '2026-10-16T18:00:00+08:00'
      s.shards.listingEvents[0].statusAsOf = '2026-10-16T17:45:00+08:00'
      return api.validateAdmission(seal(s))
    })
    probe('W5', 'F20', 'REJECT', 'retryUntil missing', () => {
      const s = listingSpec()
      s.dropWork = ['retryUntil']
      return api.validateAdmission(seal(s))
    })

    assertVerdict(
      results
        .filter((r) => !r.expect.startsWith('INFO'))
        .map((r) => r.id)
        .sort()
    ).toEqual(Object.keys(expectedVerdicts).sort())
    writeFileSync(
      join(evidence, 'claude-r4-corpus.json'),
      api.jcs(api.parseJson(JSON.stringify(results)))
    )
  })

  it('protects all seven finer shard predicates supplied by Claude R4', () => {
    const cases = [
      [
        'corporateActions',
        (r) => {
          r.haltFrom = '2026-10-20'
          r.resumeDate = '2026-10-16'
        },
      ],
      [
        'securities',
        (r) => {
          r.names[0].validTo = '2019-12-31'
        },
      ],
      [
        'securities',
        (r) => {
          r.externalIds[0].evidenceRef = {
            ...r.externalIds[0].evidenceRef,
            bodySha256: 'b'.repeat(64),
          }
        },
      ],
      [
        'comparisonExceptions',
        (r) => {
          r.status = 'effective'
          r.limitState = 'unknown'
        },
      ],
      [
        'comparisonExceptions',
        (r) => {
          r.values.push({ ...copy(r.values[0]), value: '2.0' })
        },
      ],
      [
        'corporateActions',
        (r) => {
          r.announcedAt = '2026-10-17T13:00:00+08:00'
        },
      ],
      [
        'sessions',
        (r) => {
          r.coverageRef = 123
        },
      ],
    ]
    for (const [kind, change] of cases) {
      const x = familyPack(kind),
        rows = api.parseJson(x.shards['shards/synthetic.json'].toString())
      expect(() => api.validateShardSchema(kind, rows, x.manifest.rawRefs)).not.toThrow()
      change(rows[0])
      expect(() => api.validateShardSchema(kind, rows, x.manifest.rawRefs)).toThrow(
        /^SHARD_SCHEMA$/
      )
    }
  })
  it('CLI produces byte-identical trees on independent processes and immutable replay, never a release', () => {
    const cli = join(REPO_ROOT, 'scripts/replay-shared-tw-refdata.mjs')
    const a = join(evidence, 'cli-a')
    const b = join(evidence, 'cli-b')
    const run = (out) =>
      spawnSync(
        process.execPath,
        [cli, '--offline', '--inputs', 'docs/specs/shared-refdata-v1', '--out', out],
        { cwd: REPO_ROOT, encoding: 'utf8' }
      )
    const one = run(a)
    const two = run(b)
    const again = run(a)
    expect([one.status, two.status, again.status]).toEqual([0, 0, 0])
    const walk = (dir) =>
      Object.fromEntries(
        readdirSync(dir, { recursive: true, withFileTypes: true })
          .filter((f) => f.isFile())
          .map((f) => [
            join(f.parentPath, f.name).slice(dir.length + 1),
            api.sha256(readFileSync(join(f.parentPath, f.name))),
          ])
      )
    expect(walk(a)).toEqual(walk(b))
    expect(api.parseJson(readFileSync(join(a, 'candidate.json'), 'utf8')).releaseManifest).toBe(
      null
    )
    expect(run(resolve(evidence, '../../outside-scope')).status).toBe(2)
    const bytes = readFileSync(join(a, 'candidate.json'))
    writeFileSync(join(a, 'candidate.json'), '{}')
    const rejected = run(a)
    expect(rejected.status).toBe(2)
    expect(rejected.stderr).toContain('IMMUTABLE_OUTPUT')
    expect(readFileSync(join(a, 'candidate.json'), 'utf8')).toBe('{}')
    writeFileSync(join(a, 'candidate.json'), bytes)
    const symlink = join(evidence, 'symlink')
    symlinkSync(b, symlink)
    expect(() => writeCandidate(symlink, { 'candidate.json': Buffer.from('{}') })).toThrow(
      'OUTPUT_SYMLINK'
    )
    expect(existsSync(join(a, 'manifest.json'))).toBe(false)
    writeFileSync(
      join(evidence, 'cli-receipt.json'),
      api.jcs({
        commands: [a, b, a].map((out) => [
          process.execPath,
          cli,
          '--offline',
          '--inputs',
          'docs/specs/shared-refdata-v1',
          '--out',
          out,
        ]),
        exits: [one.status, two.status, again.status],
        immutableMismatchExit: rejected.status,
        tree: walk(a),
        deterministic: true,
      })
    )
  }, 30000)
})

it('retains Claude R5b independent C2 versus admission oracle in CI', () => {
  const annual = input.annual,
    assertVerdict = expect
  const expectedVerdicts = {
    C0: 'ACCEPT',
    C1: 'ACCEPT',
    S1: 'REJECT:ROW_FACT',
    S1b: 'REJECT:ROW_FACT',
    S1d: 'REJECT:ROW_FACT',
    S1e: 'ACCEPT',
    S4: 'REJECT:ROW_FACT',
    'S2-control': 'ACCEPT',
    S2: 'REJECT:ROW_FACT',
    S2b: 'REJECT:ROW_FACT',
    'G0-control': 'ACCEPT',
    G1: 'REJECT:C2_FACT',
    G2: 'REJECT:C2_FACT',
    G3: 'REJECT:C2_FACT',
    G4: 'REJECT:C2_FACT',
    'G5-control': 'ACCEPT',
    G5: 'REJECT:C2_FACT',
    G6: 'REJECT:C2_FACT',
    G6b: 'REJECT:C2_FACT',
    'G7-control': 'ACCEPT',
    G7: 'REJECT:C2_FACT',
    G8: 'REJECT:C2_FACT',
    G9: 'REJECT:C2_FACT',
    G10: 'REJECT:C2_FACT',
    'G10-control': 'ACCEPT',
    'A0-control': 'ACCEPT',
    A1: 'REJECT:ROW_FACT',
    A2: 'REJECT:SHARD_SCHEMA',
    'A5-control': 'ACCEPT',
    A6: 'REJECT:ROW_FACT',
    G11: 'REJECT:C2_FACT',
    G12: 'REJECT:C2_FACT',
  }
  const clone = (x) => structuredClone(x)

  // ---- independent builder -------------------------------------------------------------
  // body = JSON that may carry a source-declared total (what totalEvidenceRef points at)
  function obsDef(id, url, at, { families = [], markets, records = [], quotes = [], body } = {}) {
    const raw = Buffer.from(
      typeof body === 'string'
        ? body
        : JSON.stringify({
            stat: 'OK',
            synthetic: id,
            note: 'NOT REAL MARKET DATA',
            ...(body || {}),
          })
    )
    const sha = api.sha256(raw)
    const host = new URL(url).hostname
    return {
      id,
      url,
      at,
      raw,
      sha,
      families,
      records,
      quotes,
      markets: markets || [host.endsWith('tpex.org.tw') ? 'TPEx' : 'TWSE'],
    }
  }
  const refOf = (o, locator = 'row=1') => ({
    path: `raw/${o.sha}.body`,
    bodySha256: o.sha,
    locator,
  })
  const core = (row) =>
    Object.fromEntries(
      Object.entries(row).filter(
        ([k]) =>
          !['status', 'statusAsOf', 'evidenceRefs', 'coverageRef', 'reason', 'dateLabel'].includes(
            k
          )
      )
    )
  const idOf = (kind, r) =>
    kind === 'sessions'
      ? `${r.market}:${r.sessionDate}`
      : kind === 'securities'
        ? r.securityId
        : r.eventId
  function rawRefOf(o) {
    const params = Object.fromEntries(new URL(o.url).searchParams)
    return {
      observationId: o.observationId || `obs:${o.id}`,
      exactUrl: o.url,
      requestParams: params,
      acquiredAt: o.at,
      declaredPublishedAt: null,
      bodySha256: o.sha,
      bodyBytes: o.raw.length,
      locator: 'row=1',
      sourceOwner: 'SYNTHETIC_CLAUDE_R4',
      evidenceClass: 'synthetic-claude-r4',
      acquisitionEvidence: {
        kind: 'collector-receipt',
        receipt: {
          exactUrl: o.url,
          requestParams: params,
          httpStatus: 200,
          bodySha256: o.sha,
          acquiredAt: o.at,
        },
      },
    }
  }
  // spec -> admission args; every pin recomputed honestly ("hash right, human pinned")
  function seal(spec) {
    const rawRefs = spec.obs.map(rawRefOf)
    const rawBodies = Object.fromEntries(spec.obs.map((o) => [o.sha, o.raw]))
    const certs = spec.certs || spec.coverage.map((c) => certFrom(c, spec.totalObs || spec.obs[0]))
    const factIndex = {
      schema: 'tw-refdata-reviewed-facts/v1',
      observations: spec.obs.map((o, i) => ({
        observationId: rawRefs[i].observationId,
        bodySha256: o.sha,
        exactUrl: o.url,
        acquiredAt: o.at,
        markets: o.markets,
        eventFamilies: o.families,
        records: o.records,
        quotes: o.quotes,
      })),
      coverage: certs,
    }
    const shards = {},
      descriptors = []
    for (const [kind, rows0] of Object.entries(spec.shards)) {
      const rows = [...rows0].sort((a, b) => (idOf(kind, a) < idOf(kind, b) ? -1 : 1))
      const bytes = Buffer.from(api.jcs(rows))
      const path = `shards/${kind}.json`
      shards[path] = bytes
      descriptors.push({ kind, path, sha256: api.sha256(bytes), bytes: bytes.length })
    }
    const manifest = {
      schemaVersion: 'tw-refdata/v1',
      rulesVersion: 'synthetic-claude-r4/v1',
      releaseId: 'SYNTHETIC_CLAUDE_R4',
      producerRevision: 'c'.repeat(40),
      publisherId: 'SYNTHETIC_CLAUDE_R4',
      createdAt: '2026-10-16T14:15:00+08:00',
      observedThrough: spec.obs
        .map((o) => o.at)
        .reduce((a, b) => (Date.parse(a) > Date.parse(b) ? a : b)),
      validFrom: '2026-10-16T14:15:00+08:00',
      expiresAt: '2026-10-19T23:10:00+08:00',
      supersedes: null,
      publishedAt: '2026-10-16T14:16:00+08:00',
      shards: descriptors,
      rawRefs,
      coverage: spec.coverage,
      ...spec.manifest,
    }
    const rawIndexBytes = Buffer.from(api.jcs({ sources: manifest.rawRefs }))
    const trust = {
      approved: true,
      publishers: [manifest.publisherId],
      revokedPublishers: [],
      rules: [manifest.rulesVersion],
      badReleases: [],
      manifests: [],
      rawIndexSha: api.sha256(rawIndexBytes),
      observations: manifest.rawRefs.map((r) => api.sha256(api.jcs(r))),
      collectorReceipts: manifest.rawRefs.map((r) =>
        api.sha256(api.jcs(r.acquisitionEvidence.receipt))
      ),
      annualSha: api.sha256(api.jcs(annual)),
      factIndexSha: api.sha256(api.jcs(factIndex)),
    }
    const manifestSha = api.sha256(api.jcs(manifest))
    trust.manifests = [manifestSha]
    const work = {
      manifestSha,
      releaseId: manifest.releaseId,
      rulesVersion: manifest.rulesVersion,
      rawIndexSha: trust.rawIndexSha,
      targetDate: '2026-10-16',
      nextSession: '2026-10-19',
      signedRetryWindow: { ...api.P4_RETRY_WINDOW },
      startedAt: '2026-10-16T14:16:00+08:00',
      deadline: '2026-10-16T15:10:00+08:00',
      retryUntil: '2026-10-17T10:30:00+08:00',
      requiredScopes: spec.requiredScopes,
      consumer: 'P4',
      lineageVerified: true,
      casVerified: true,
      openingVerified: true,
      calendarVerified: true,
      baselineVerified: true,
      criticalVerified: true,
      importedAtDoesNotReplaceFetchedAt: true,
      officialCollectorIndependent: true,
      finmindCalls: 0,
      currentFullRequired: false,
      ...spec.work,
    }
    if (spec.dropWork) for (const k of spec.dropWork) delete work[k]
    return {
      manifest,
      manifestSha,
      shards,
      rawBodies,
      trust,
      work,
      now: spec.now || '2026-10-16T15:00:00+08:00',
      annual,
      originalManifest: '',
      factIndex,
      rawIndexBytes,
      rawStored: {},
    }
  }
  const cov = (market, eventFamily, from, through, refs, ev) => ({
    market,
    instrumentType: 'common_stock',
    eventFamily,
    from,
    through,
    status: 'complete',
    completenessEvidence: ev || { total: 1, uniqueRows: 1, pages: 1, expectedPages: 1 },
    evidenceRefs: refs,
    reason: 'synthetic; NOT REAL',
  })
  const certFrom = (c, totalObs, locator = '/total') => ({
    ...clone(c),
    totalEvidenceRef: refOf(totalObs, locator),
  })
  const scope = (market, eventFamily, from, through) => ({
    market,
    instrumentType: 'common_stock',
    eventFamily,
    from,
    through,
  })

  const AT_ANN = '2026-10-16T08:00:00+08:00'
  const AT_Q = '2026-10-16T14:05:00+08:00'
  const FROM = '2026-10-15',
    THRU = '2026-10-16'
  function transferRow(over = {}) {
    return {
      eventId: 'syn:transfer',
      securityId: 'twsec:syn1',
      kind: 'market_transfer',
      announcedAt: '2026-10-15T13:00:00+08:00',
      effectiveDate: '2026-10-16',
      validTo: null,
      fromMarket: 'TPEx',
      toMarket: 'TWSE',
      evidenceRefs: [],
      status: 'announced',
      statusAsOf: '2026-10-16T14:15:00+08:00',
      ...over,
    }
  }
  function quoteObs(securityId = 'twsec:syn1', market = 'TWSE', at = AT_Q) {
    const host = market === 'TWSE' ? 'https://www.twse.com.tw' : 'https://www.tpex.org.tw'
    return obsDef(`quote-${market}`, `${host}/synthetic/quote`, at, {
      families: ['quotes'],
      quotes: [{ securityId, market, sessionDate: '2026-10-16' }],
    })
  }
  // listing family base: one TWSE announcement page declaring total=1 (+ optional quote observation)
  function listingSpec({
    rowOver = {},
    recordStatus = 'announced',
    recordOver = {},
    withQuote = false,
    effective = false,
  } = {}) {
    const row0 = transferRow(rowOver)
    const ann = obsDef('twse-ann-p1', 'https://www.twse.com.tw/synthetic/ann?page=1', AT_ANN, {
      families: ['listingEvents'],
      body: { total: 1 },
      records: [
        {
          family: 'listingEvents',
          market: 'TWSE',
          record: { ...core(row0), ...recordOver, status: recordStatus },
        },
      ],
    })
    const obs = [ann]
    const row = { ...row0, evidenceRefs: [refOf(ann)] }
    if (withQuote || effective) {
      const q = quoteObs(row.securityId, 'TWSE')
      obs.push(q)
      if (effective) {
        row.evidenceRefs = [refOf(ann), refOf(q)]
        row.status = 'effective'
        row.statusAsOf = '2026-10-16T14:10:00+08:00'
      }
    }
    return {
      obs,
      totalObs: ann,
      shards: { listingEvents: [row] },
      coverage: [cov('TWSE', 'listingEvents', FROM, THRU, [refOf(ann)])],
      requiredScopes: [scope('TWSE', 'listingEvents', FROM, THRU)],
    }
  }

  // ---- probe runner --------------------------------------------------------------------
  const results = []
  function outcome(fn) {
    try {
      const r = fn()
      return {
        verdict: 'ACCEPT',
        detail:
          r && typeof r === 'object'
            ? { productionAdmissionGranted: r.productionAdmissionGranted, status: r.status }
            : r,
      }
    } catch (e) {
      return { verdict: `REJECT:${e.message}` }
    }
  }
  function probe(id, finding, expect, oracle, fn) {
    const o = outcome(fn)
    const pass =
      expect === 'ACCEPT'
        ? o.verdict === 'ACCEPT'
        : expect.startsWith('INFO')
          ? true
          : o.verdict.startsWith('REJECT')
    assertVerdict(Object.hasOwn(expectedVerdicts, id), id + ': missing oracle').toBe(true)
    const expected = expectedVerdicts[id]
    assertVerdict(o.verdict, id + ': ' + oracle).toBe(expected)
    results.push({
      id,
      finding,
      expect,
      actual: o.verdict,
      contractHolds: pass,
      oracle,
      detail: o.detail,
    })
  }
  const admit = (spec) => () => api.validateAdmission(seal(spec))

  // ===== controls =====
  probe(
    'C0',
    'control',
    'ACCEPT',
    'announced transfer; owner cert + body total=1',
    admit(listingSpec())
  )
  probe(
    'C1',
    'control',
    'ACCEPT',
    '§3 C2 announced->effective with same-market same-day quote',
    admit(listingSpec({ effective: true }))
  )

  // ===== F17 status =====
  probe(
    'S1',
    'F17',
    'REJECT',
    '§3 cancelled 禁新套用: reviewed cancelled, shard effective',
    admit(listingSpec({ effective: true, recordStatus: 'cancelled' }))
  )
  probe(
    'S1b',
    'F17',
    'REJECT',
    'reviewed superseded, shard effective',
    admit(listingSpec({ effective: true, recordStatus: 'superseded' }))
  )
  probe(
    'S1d',
    'F17',
    'REJECT',
    'reviewed cancelled, shard announced (cancellation erased)',
    admit(listingSpec({ recordStatus: 'cancelled' }))
  )
  probe(
    'S1e',
    'F17-control',
    'ACCEPT',
    'reviewed cancelled, shard cancelled (closed record copied)',
    admit(listingSpec({ recordStatus: 'cancelled', rowOver: { status: 'cancelled' } }))
  )
  probe(
    'S4',
    'F17',
    'REJECT',
    'reviewed pending, shard effective',
    admit(listingSpec({ effective: true, recordStatus: 'pending' }))
  )
  // cross-observation: page A (cited by the row) says announced, page B (same market/family, NOT cited by row) says cancelled
  function crossCancelSpec(bStatus, { effective = true } = {}) {
    const s = listingSpec({ effective })
    const row0 = transferRow()
    const b = obsDef(
      'twse-ann-cancel',
      'https://www.twse.com.tw/synthetic/ann-cancel',
      '2026-10-16T09:00:00+08:00',
      {
        families: ['listingEvents'],
        records: [
          { family: 'listingEvents', market: 'TWSE', record: { ...core(row0), status: bStatus } },
        ],
      }
    )
    s.obs.splice(1, 0, b)
    s.coverage[0].evidenceRefs = [refOf(s.obs[0]), refOf(b)]
    s.coverage[0].completenessEvidence = { total: 1, uniqueRows: 1, pages: 2, expectedPages: 2 }
    s.certs = [certFrom(s.coverage[0], s.obs[0])]
    return s
  }
  probe(
    'S2-control',
    'F17-control',
    'ACCEPT',
    'second page also announced -> effective allowed',
    admit(crossCancelSpec('announced'))
  )
  probe(
    'S2',
    'F17',
    'REJECT',
    'brief: 同eventId任一cancelled會擋 — cancellation on another in-manifest page not cited by the row',
    admit(crossCancelSpec('cancelled'))
  )
  probe(
    'S2b',
    'F17',
    'REJECT',
    'same, superseded on another page',
    admit(crossCancelSpec('superseded'))
  )
  // ===== R5b: applyC2 vs admission listing-row invariants (F23 semantic class) =====
  // Oracle: contract §2 line 35 (listing fixed fromMarket=ESB toMarket=TPEx; market_transfer TPEx<->TWSE;
  // 「兩者均須市場前後值的官方證據」「未知維持 pending」) and §3 C2 (「該市場、該證券、當日官方行情列」),
  // plus what validateRowFacts already enforces on the same row in admission (market = row.toMarket).
  const hostOf = (m) => (m === 'TWSE' ? 'https://www.twse.com.tw' : 'https://www.tpex.org.tw')
  function c2Generic({
    family = 'listingEvents',
    record,
    annMarket = 'TWSE',
    market = annMarket,
    eventOver = {},
    dropEventKeys = [],
  }) {
    return () => {
      record = clone(record)
      const bindPresentValues = (r, ref) => {
        for (const v of r.values || [])
          if (
            v.value !== null &&
            v.evidenceRef === null &&
            v.missingReason === 'source_not_acquired'
          ) {
            v.evidenceRef = clone(ref)
            v.missingReason = null
          }
      }
      const ann = obsDef(`ann-${annMarket}`, `${hostOf(annMarket)}/synthetic/ann?page=1`, AT_ANN, {
        families: [family],
        body: { total: 1 },
        records: [{ family, market: annMarket, record: { ...record, status: 'announced' } }],
      })
      // Symmetric correction of the synthetic control and hostile value provenance; no production repair.
      bindPresentValues(record, refOf(ann))
      ann.records[0].record = { ...clone(record), status: 'announced' }
      const q = quoteObs(record.securityId, market)
      const x = seal({
        obs: [ann, q],
        totalObs: ann,
        shards: { [family]: [] },
        coverage: [],
        requiredScopes: [],
      })
      const ctx = {
        factIndex: x.factIndex,
        trust: x.trust,
        rawRefs: x.manifest.rawRefs,
        rawBodies: x.rawBodies,
      }
      const event = {
        ...clone(record),
        status: 'announced',
        statusAsOf: '2026-10-16T14:15:00+08:00',
        evidenceRefs: [refOf(ann)],
        market,
        announcementVerified: true,
        acquiredAt: ann.at,
        acquisitionEvidence: clone(x.manifest.rawRefs[0].acquisitionEvidence),
        ...eventOver,
      }
      bindPresentValues(event, refOf(ann))
      for (const k of dropEventKeys) delete event[k]
      const quote = {
        securityId: record.securityId,
        market,
        sessionDate: record.effectiveDate,
        official: true,
        rowPresent: true,
        acquiredAt: q.at,
        evidenceRef: refOf(q),
        acquisitionEvidence: clone(x.manifest.rawRefs[1].acquisitionEvidence),
      }
      return api.applyC2(event, quote, '2026-10-16T15:10:00+08:00', ctx).status
    }
  }
  const tr = (over = {}) => {
    const r = core(transferRow(over))
    return r
  }
  const lst = (over = {}) =>
    core(
      transferRow({
        eventId: 'syn:listing',
        kind: 'listing',
        fromMarket: 'ESB',
        toMarket: 'TPEx',
        ...over,
      })
    )
  probe(
    'G0-control',
    'R5b-control',
    'ACCEPT',
    'transfer TPEx->TWSE, TWSE announcement + TWSE quote',
    c2Generic({ record: tr() })
  )
  probe(
    'G1',
    'R5b',
    'REJECT',
    'transfer TPEx->TWSE proved only by TPEx page + TPEx quote (source market, not destination)',
    c2Generic({ record: tr(), annMarket: 'TPEx' })
  )
  probe(
    'G2',
    'R5b',
    'REJECT',
    'reviewed transfer fromMarket unknown (§2 兩者均須市場前後值)',
    c2Generic({ record: tr({ fromMarket: 'unknown' }) })
  )
  probe(
    'G3',
    'R5b',
    'REJECT',
    'reviewed transfer TWSE->TWSE (R2 H04 shape)',
    c2Generic({ record: tr({ fromMarket: 'TWSE' }) })
  )
  probe(
    'G4',
    'R5b',
    'REJECT',
    'reviewed kind=listing TPEx->TWSE: transfer posing as listing (R2 H03 shape)',
    c2Generic({ record: lst({ fromMarket: 'TPEx', toMarket: 'TWSE' }) })
  )
  probe(
    'G5-control',
    'R5b-control',
    'ACCEPT',
    'listing ESB->TPEx, TPEx page + TPEx quote',
    c2Generic({ record: lst(), annMarket: 'TPEx' })
  )
  probe(
    'G5',
    'R5b',
    'REJECT',
    'reviewed listing without fromMarket key (unknown by absence)',
    c2Generic({
      record: (() => {
        const r = lst()
        delete r.fromMarket
        return r
      })(),
      annMarket: 'TPEx',
    })
  )
  probe(
    'G6',
    'R5b',
    'REJECT',
    'reviewed listing ESB->unknown toMarket, TPEx quote',
    c2Generic({ record: lst({ toMarket: 'unknown' }), annMarket: 'TPEx' })
  )
  probe(
    'G6b',
    'R5b',
    'REJECT',
    'listing ESB->TPEx but TWSE page + TWSE quote (wrong destination market)',
    c2Generic({ record: lst(), annMarket: 'TWSE' })
  )
  // corporate action: F23 claim 「逐一比全部原件核心事實」 beyond fromMarket
  const div = (over = {}) => ({
    eventId: 'syn:div',
    securityId: 'twsec:syn1',
    kind: 'cash_dividend',
    exDate: '2026-10-16',
    haltFrom: null,
    resumeDate: null,
    effectiveDate: '2026-10-16',
    announcedAt: '2026-10-01T13:00:00+08:00',
    values: [
      {
        name: 'cash_dividend_per_share',
        value: '1.5',
        unit: 'TWD/share',
        basis: 'synthetic',
        evidenceRef: null,
        missingReason: 'source_not_acquired',
      },
    ],
    ...over,
  })
  probe(
    'G7-control',
    'R5b-control',
    'ACCEPT',
    'cash_dividend event equals reviewed record',
    c2Generic({ family: 'corporateActions', record: div() })
  )
  probe(
    'G7',
    'R5b-F23',
    'REJECT',
    'cash_dividend event value 9.9 vs reviewed 1.5',
    c2Generic({
      family: 'corporateActions',
      record: div(),
      eventOver: { values: [{ ...div().values[0], value: '9.9' }] },
    })
  )
  probe(
    'G8',
    'R5b-F23',
    'REJECT',
    'transfer event toMarket TPEx vs reviewed TWSE',
    c2Generic({ record: tr(), eventOver: { toMarket: 'TPEx' } })
  )
  probe(
    'G9',
    'R5b-F23',
    'REJECT',
    'event adds non-reviewed key',
    c2Generic({ record: tr(), eventOver: { note: 'x' } })
  )
  probe(
    'G10',
    'R5b',
    'REJECT',
    'reviewed capital_reduction haltFrom 10-20 >= resumeDate 10-16 (shard schema K40 shape) via applyC2',
    c2Generic({
      family: 'corporateActions',
      record: div({
        eventId: 'syn:cr',
        kind: 'capital_reduction',
        exDate: null,
        haltFrom: '2026-10-20',
        resumeDate: '2026-10-16',
      }),
    })
  )
  probe(
    'G10-control',
    'R5b-control',
    'ACCEPT',
    'capital_reduction haltFrom 10-14 < resumeDate 10-16',
    c2Generic({
      family: 'corporateActions',
      record: div({
        eventId: 'syn:cr',
        kind: 'capital_reduction',
        exDate: null,
        haltFrom: '2026-10-14',
        resumeDate: '2026-10-16',
      }),
    })
  )
  // admission twin of G1/G2/G6: does validateAdmission (shard schema + row facts) reject the same effective row?
  function admTwin(record, annMarket) {
    return () => {
      const ann = obsDef(`ann-${annMarket}`, `${hostOf(annMarket)}/synthetic/ann?page=1`, AT_ANN, {
        families: ['listingEvents'],
        body: { total: 1 },
        records: [
          {
            family: 'listingEvents',
            market: annMarket,
            record: { ...record, status: 'announced' },
          },
        ],
      })
      const q = quoteObs(record.securityId, annMarket)
      const row = {
        ...record,
        evidenceRefs: [refOf(ann), refOf(q)],
        status: 'effective',
        statusAsOf: '2026-10-16T14:10:00+08:00',
      }
      return api.validateAdmission(
        seal({
          obs: [ann, q],
          totalObs: ann,
          shards: { listingEvents: [row] },
          coverage: [cov(annMarket, 'listingEvents', FROM, THRU, [refOf(ann)])],
          requiredScopes: [scope(annMarket, 'listingEvents', FROM, THRU)],
        })
      ).productionAdmissionGranted
    }
  }
  probe(
    'A0-control',
    'R5b-control',
    'ACCEPT',
    'admission: effective transfer, TWSE page + TWSE quote',
    admTwin(tr(), 'TWSE')
  )
  probe(
    'A1',
    'R5b',
    'REJECT',
    'admission twin of G1 (TPEx page + TPEx quote)',
    admTwin(tr(), 'TPEx')
  )
  probe(
    'A2',
    'R5b',
    'REJECT',
    'admission twin of G2 (fromMarket unknown)',
    admTwin(tr({ fromMarket: 'unknown' }), 'TWSE')
  )
  probe(
    'A5-control',
    'R5b-control',
    'ACCEPT',
    'admission: effective listing ESB->TPEx on TPEx',
    admTwin(lst(), 'TPEx')
  )
  probe(
    'A6',
    'R5b',
    'REJECT',
    'admission twin of G6 (toMarket unknown)',
    admTwin(lst({ toMarket: 'unknown' }), 'TPEx')
  )

  probe(
    'G11',
    'C2 chronology',
    'REJECT',
    'caller statusAsOf beyond data cutoff',
    c2Generic({ record: tr(), eventOver: { statusAsOf: '2026-10-16T16:00:00+08:00' } })
  )
  probe(
    'G12',
    'C2 chronology',
    'REJECT',
    'future announcedAt cannot be laundered with future statusAsOf',
    c2Generic({
      record: tr({ announcedAt: '2026-10-16T16:00:00+08:00' }),
      eventOver: { statusAsOf: '2026-10-16T16:01:00+08:00' },
    })
  )
  assertVerdict(results.map((r) => r.id).sort()).toEqual(Object.keys(expectedVerdicts).sort())
  writeFileSync(
    join(evidence, 'claude-r5b-corpus.json'),
    api.jcs(api.parseJson(JSON.stringify(results)))
  )
})

it('does not borrow announced status from a different reviewed event core', () => {
  const x = c2()
  const context = x.context
  const row = copy(context.factIndex.observations[0].records[0].record)
  const different = copy(context.factIndex.observations[0].records[0])
  different.record.announcedAt = '2026-10-14T14:00:00+08:00'
  context.factIndex.observations[0].records.push(different)
  const options = { createdAt: x.deadline, observedThrough: x.deadline, deadline: x.deadline }
  const pin = () => {
    context.trust.factIndexSha = api.sha256(api.jcs(context.factIndex))
  }
  pin()
  expect(() => api.validateRowFacts('listingEvents', [row], context, options)).not.toThrow()
  context.factIndex.observations[0].records[0].record.status = 'pending'
  pin()
  expect(() => api.validateRowFacts('listingEvents', [row], context, options)).toThrow(/^ROW_FACT$/)
  writeFileSync(
    join(evidence, 'same-core-status.json'),
    api.jcs({
      control: 'PASS',
      original: 'REJECT:ROW_FACT',
      reason: 'announced status belongs to a different reviewed core',
    })
  )
})

it('retains Claude R6 independent observation time and round-trip oracle in CI', () => {
  const annual = input.annual,
    assertVerdict = expect
  // Contract C2: validate every connected raw, including nested value refs; full-packet admission remains separate.
  const expectedVerdicts = {
    'R0-G7c': 'ACCEPT',
    'R0-G7': 'REJECT:C2_FACT',
    'R0-G7m': 'REJECT:C2_FACT',
    'H0-control': 'ACCEPT',
    'H1-control': 'ACCEPT',
    H1: 'REJECT:C2_FACT',
    'H1-noLate': 'REJECT:C2_FACT',
    H2: 'REJECT:C2_FACT',
    'H2-adm': 'REJECT:OBSERVATION_TIME',
    H3: 'REJECT:C2_FACT',
    H4: 'REJECT:C2_FACT',
    H5: 'REJECT:C2_FACT',
    'H5-control': 'ACCEPT',
    'S5-control': 'ACCEPT',
    S5: 'REJECT:C2_FACT',
    S6: 'REJECT:C2_FACT',
    V1: 'REJECT:C2_FACT',
    V2: 'REJECT:C2_FACT',
    V3: 'REJECT:C2_FACT',
    V4: 'REJECT:C2',
    V5: 'REJECT:C2',
    V6: 'REJECT:C2_FACT',
    V7: 'REJECT:DEADLINE',
    V8: 'REJECT:C2',
    V9: 'REJECT:C2_FACT',
    'V9-control': 'ACCEPT',
    'K1-control': 'ACCEPT',
    K1: 'REJECT:C2_FACT',
    K2: 'REJECT:C2_FACT',
    K3: 'REJECT:C2_FACT',
    K6: 'ACCEPT',
    'RT-transfer': 'ACCEPT',
    'RT-listing': 'ACCEPT',
    'RT-div': 'ACCEPT',
    'K1-ontime-control': 'ACCEPT',
    'K1-ontimeB': 'REJECT:C2_FACT',
    'H5-known-extra-control': 'ACCEPT',
    'H6-control': 'ACCEPT',
    H6: 'REJECT:C2_FACT',
  }
  const clone = (x) => structuredClone(x)

  // ---- independent builder -------------------------------------------------------------
  // body = JSON that may carry a source-declared total (what totalEvidenceRef points at)
  function obsDef(id, url, at, { families = [], markets, records = [], quotes = [], body } = {}) {
    const raw = Buffer.from(
      typeof body === 'string'
        ? body
        : JSON.stringify({
            stat: 'OK',
            synthetic: id,
            note: 'NOT REAL MARKET DATA',
            ...(body || {}),
          })
    )
    const sha = api.sha256(raw)
    const host = new URL(url).hostname
    return {
      id,
      url,
      at,
      raw,
      sha,
      families,
      records,
      quotes,
      markets: markets || [host.endsWith('tpex.org.tw') ? 'TPEx' : 'TWSE'],
    }
  }
  const refOf = (o, locator = 'row=1') => ({
    path: `raw/${o.sha}.body`,
    bodySha256: o.sha,
    locator,
  })
  const core = (row) =>
    Object.fromEntries(
      Object.entries(row).filter(
        ([k]) =>
          !['status', 'statusAsOf', 'evidenceRefs', 'coverageRef', 'reason', 'dateLabel'].includes(
            k
          )
      )
    )
  const idOf = (kind, r) =>
    kind === 'sessions'
      ? `${r.market}:${r.sessionDate}`
      : kind === 'securities'
        ? r.securityId
        : r.eventId
  // R6: only change to the copied builder: declaredPublishedAt may be set per observation (H4)
  function rawRefOf(o) {
    const params = Object.fromEntries(new URL(o.url).searchParams)
    return {
      observationId: o.observationId || `obs:${o.id}`,
      exactUrl: o.url,
      requestParams: params,
      acquiredAt: o.at,
      declaredPublishedAt: o.declaredPublishedAt ?? null,
      bodySha256: o.sha,
      bodyBytes: o.raw.length,
      locator: 'row=1',
      sourceOwner: 'SYNTHETIC_CLAUDE_R4',
      evidenceClass: 'synthetic-claude-r4',
      acquisitionEvidence: {
        kind: 'collector-receipt',
        receipt: {
          exactUrl: o.url,
          requestParams: params,
          httpStatus: 200,
          bodySha256: o.sha,
          acquiredAt: o.at,
        },
      },
    }
  }
  // spec -> admission args; every pin recomputed honestly ("hash right, human pinned")
  function seal(spec) {
    const rawRefs = spec.obs.map(rawRefOf)
    const rawBodies = Object.fromEntries(spec.obs.map((o) => [o.sha, o.raw]))
    const certs = spec.certs || spec.coverage.map((c) => certFrom(c, spec.totalObs || spec.obs[0]))
    const factIndex = {
      schema: 'tw-refdata-reviewed-facts/v1',
      observations: spec.obs.map((o, i) => ({
        observationId: rawRefs[i].observationId,
        bodySha256: o.sha,
        exactUrl: o.url,
        acquiredAt: o.at,
        markets: o.markets,
        eventFamilies: o.families,
        records: o.records,
        quotes: o.quotes,
      })),
      coverage: certs,
    }
    const shards = {},
      descriptors = []
    for (const [kind, rows0] of Object.entries(spec.shards)) {
      const rows = [...rows0].sort((a, b) => (idOf(kind, a) < idOf(kind, b) ? -1 : 1))
      const bytes = Buffer.from(api.jcs(rows))
      const path = `shards/${kind}.json`
      shards[path] = bytes
      descriptors.push({ kind, path, sha256: api.sha256(bytes), bytes: bytes.length })
    }
    const manifest = {
      schemaVersion: 'tw-refdata/v1',
      rulesVersion: 'synthetic-claude-r4/v1',
      releaseId: 'SYNTHETIC_CLAUDE_R4',
      producerRevision: 'c'.repeat(40),
      publisherId: 'SYNTHETIC_CLAUDE_R4',
      createdAt: '2026-10-16T14:15:00+08:00',
      observedThrough: spec.obs
        .map((o) => o.at)
        .reduce((a, b) => (Date.parse(a) > Date.parse(b) ? a : b)),
      validFrom: '2026-10-16T14:15:00+08:00',
      expiresAt: '2026-10-19T23:10:00+08:00',
      supersedes: null,
      publishedAt: '2026-10-16T14:16:00+08:00',
      shards: descriptors,
      rawRefs,
      coverage: spec.coverage,
      ...spec.manifest,
    }
    const rawIndexBytes = Buffer.from(api.jcs({ sources: manifest.rawRefs }))
    const trust = {
      approved: true,
      publishers: [manifest.publisherId],
      revokedPublishers: [],
      rules: [manifest.rulesVersion],
      badReleases: [],
      manifests: [],
      rawIndexSha: api.sha256(rawIndexBytes),
      observations: manifest.rawRefs.map((r) => api.sha256(api.jcs(r))),
      collectorReceipts: manifest.rawRefs.map((r) =>
        api.sha256(api.jcs(r.acquisitionEvidence.receipt))
      ),
      annualSha: api.sha256(api.jcs(annual)),
      factIndexSha: api.sha256(api.jcs(factIndex)),
    }
    const manifestSha = api.sha256(api.jcs(manifest))
    trust.manifests = [manifestSha]
    const work = {
      manifestSha,
      releaseId: manifest.releaseId,
      rulesVersion: manifest.rulesVersion,
      rawIndexSha: trust.rawIndexSha,
      targetDate: '2026-10-16',
      nextSession: '2026-10-19',
      signedRetryWindow: { ...api.P4_RETRY_WINDOW },
      startedAt: '2026-10-16T14:16:00+08:00',
      deadline: '2026-10-16T15:10:00+08:00',
      retryUntil: '2026-10-17T10:30:00+08:00',
      requiredScopes: spec.requiredScopes,
      consumer: 'P4',
      lineageVerified: true,
      casVerified: true,
      openingVerified: true,
      calendarVerified: true,
      baselineVerified: true,
      criticalVerified: true,
      importedAtDoesNotReplaceFetchedAt: true,
      officialCollectorIndependent: true,
      finmindCalls: 0,
      currentFullRequired: false,
      ...spec.work,
    }
    if (spec.dropWork) for (const k of spec.dropWork) delete work[k]
    return {
      manifest,
      manifestSha,
      shards,
      rawBodies,
      trust,
      work,
      now: spec.now || '2026-10-16T15:00:00+08:00',
      annual,
      originalManifest: '',
      factIndex,
      rawIndexBytes,
      rawStored: {},
    }
  }
  const cov = (market, eventFamily, from, through, refs, ev) => ({
    market,
    instrumentType: 'common_stock',
    eventFamily,
    from,
    through,
    status: 'complete',
    completenessEvidence: ev || { total: 1, uniqueRows: 1, pages: 1, expectedPages: 1 },
    evidenceRefs: refs,
    reason: 'synthetic; NOT REAL',
  })
  const certFrom = (c, totalObs, locator = '/total') => ({
    ...clone(c),
    totalEvidenceRef: refOf(totalObs, locator),
  })
  const scope = (market, eventFamily, from, through) => ({
    market,
    instrumentType: 'common_stock',
    eventFamily,
    from,
    through,
  })

  const AT_ANN = '2026-10-16T08:00:00+08:00'
  const AT_Q = '2026-10-16T14:05:00+08:00'
  const FROM = '2026-10-15',
    THRU = '2026-10-16'
  function transferRow(over = {}) {
    return {
      eventId: 'syn:transfer',
      securityId: 'twsec:syn1',
      kind: 'market_transfer',
      announcedAt: '2026-10-15T13:00:00+08:00',
      effectiveDate: '2026-10-16',
      validTo: null,
      fromMarket: 'TPEx',
      toMarket: 'TWSE',
      evidenceRefs: [],
      status: 'announced',
      statusAsOf: '2026-10-16T14:15:00+08:00',
      ...over,
    }
  }
  function quoteObs(securityId = 'twsec:syn1', market = 'TWSE', at = AT_Q) {
    const host = market === 'TWSE' ? 'https://www.twse.com.tw' : 'https://www.tpex.org.tw'
    return obsDef(`quote-${market}`, `${host}/synthetic/quote`, at, {
      families: ['quotes'],
      quotes: [{ securityId, market, sessionDate: '2026-10-16' }],
    })
  }
  // listing family base: one TWSE announcement page declaring total=1 (+ optional quote observation)
  function listingSpec({
    rowOver = {},
    recordStatus = 'announced',
    recordOver = {},
    withQuote = false,
    effective = false,
  } = {}) {
    const row0 = transferRow(rowOver)
    const ann = obsDef('twse-ann-p1', 'https://www.twse.com.tw/synthetic/ann?page=1', AT_ANN, {
      families: ['listingEvents'],
      body: { total: 1 },
      records: [
        {
          family: 'listingEvents',
          market: 'TWSE',
          record: { ...core(row0), ...recordOver, status: recordStatus },
        },
      ],
    })
    const obs = [ann]
    const row = { ...row0, evidenceRefs: [refOf(ann)] }
    if (withQuote || effective) {
      const q = quoteObs(row.securityId, 'TWSE')
      obs.push(q)
      if (effective) {
        row.evidenceRefs = [refOf(ann), refOf(q)]
        row.status = 'effective'
        row.statusAsOf = '2026-10-16T14:10:00+08:00'
      }
    }
    return {
      obs,
      totalObs: ann,
      shards: { listingEvents: [row] },
      coverage: [cov('TWSE', 'listingEvents', FROM, THRU, [refOf(ann)])],
      requiredScopes: [scope('TWSE', 'listingEvents', FROM, THRU)],
    }
  }

  // ---- probe runner --------------------------------------------------------------------

  // ---- probe runner (same as R5b) ------------------------------------------------------
  const results = []
  function outcome(fn) {
    try {
      const r = fn()
      return {
        verdict: 'ACCEPT',
        detail:
          r && typeof r === 'object'
            ? { productionAdmissionGranted: r.productionAdmissionGranted, status: r.status }
            : r,
      }
    } catch (e) {
      return { verdict: `REJECT:${e.message}` }
    }
  }
  function probe(id, finding, expect, oracle, fn) {
    const o = outcome(fn)
    const pass =
      expect === 'ACCEPT'
        ? o.verdict === 'ACCEPT'
        : expect.startsWith('INFO')
          ? true
          : o.verdict.startsWith('REJECT')
    assertVerdict(
      Object.hasOwn(expectedVerdicts, id) || expect.startsWith('INFO'),
      id + ': missing oracle'
    ).toBe(true)
    if (!expect.startsWith('INFO'))
      assertVerdict(o.verdict, id + ': ' + oracle).toBe(expectedVerdicts[id])
    results.push({
      id,
      finding,
      expect,
      actual: o.verdict,
      contractHolds: pass,
      oracle,
      detail: o.detail,
    })
  }
  const hostOf = (m) => (m === 'TWSE' ? 'https://www.twse.com.tw' : 'https://www.tpex.org.tw')
  const DEADLINE = '2026-10-16T15:10:00+08:00'
  const LATE = '2026-10-17T09:00:00+08:00'
  const HELPER = ['market', 'announcementVerified', 'acquiredAt', 'acquisitionEvidence']
  const tr = (over = {}) => core(transferRow(over))
  const lst = (over = {}) =>
    core(
      transferRow({
        eventId: 'syn:listing',
        kind: 'listing',
        fromMarket: 'ESB',
        toMarket: 'TPEx',
        ...over,
      })
    )
  // R6 fix of MY R5b control: a present value must carry its source ref and missingReason null (validateValue);
  // the reviewed fact and the event carry the identical value object, so control vs hostile differ only in the amount.
  const divWith = (annSha, over = {}, amount = '1.5') => ({
    eventId: 'syn:div',
    securityId: 'twsec:syn1',
    kind: 'cash_dividend',
    exDate: '2026-10-16',
    haltFrom: null,
    resumeDate: null,
    effectiveDate: '2026-10-16',
    announcedAt: '2026-10-01T13:00:00+08:00',
    values: [
      {
        name: 'cash_dividend_per_share',
        value: amount,
        unit: 'TWD/share',
        basis: 'synthetic',
        evidenceRef: { path: `raw/${annSha}.body`, bodySha256: annSha, locator: 'row=1' },
        missingReason: null,
      },
    ],
    ...over,
  })
  const ann = (id, market, at, family, records, extra = {}) =>
    obsDef(id, `${hostOf(market)}/synthetic/${id}`, at, {
      families: [family, ...(extra.quotes ? ['quotes'] : [])],
      body: { total: records.length },
      records: records.map((r) => ({ family, market, record: r })),
      quotes: extra.quotes || [],
    })
  // general multi-observation C2 harness. obs[annIdx] = the announcement the event is acquired from; quote = obs[qIdx]
  function c2Run({
    family = 'listingEvents',
    record,
    obs,
    annIdx = 0,
    qIdx = 1,
    market,
    eventRefs,
    eventOver = {},
    deadline = DEADLINE,
    full = false,
    nullAt = [],
  }) {
    const x = seal({
      obs,
      totalObs: obs[annIdx],
      shards: { [family]: [] },
      coverage: [],
      requiredScopes: [],
    })
    // H5: set acquiredAt=null on chosen observations AFTER seal (seal's observedThrough cannot parse null), then re-pin honestly
    for (const i of nullAt) {
      x.manifest.rawRefs[i].acquiredAt = null
      x.manifest.rawRefs[i].acquisitionEvidence.receipt.acquiredAt = null
      x.factIndex.observations[i].acquiredAt = null
    }
    if (nullAt.length) {
      x.trust.observations = x.manifest.rawRefs.map((r) => api.sha256(api.jcs(r)))
      x.trust.collectorReceipts = x.manifest.rawRefs.map((r) =>
        api.sha256(api.jcs(r.acquisitionEvidence.receipt))
      )
      x.trust.factIndexSha = api.sha256(api.jcs(x.factIndex))
    }
    const ctx = {
      factIndex: x.factIndex,
      trust: x.trust,
      rawRefs: x.manifest.rawRefs,
      rawBodies: x.rawBodies,
    }
    const a = obs[annIdx],
      q = obs[qIdx]
    const event = {
      ...clone(record),
      status: 'announced',
      statusAsOf: '2026-10-16T14:15:00+08:00',
      evidenceRefs: (eventRefs || [annIdx]).map((i) => refOf(obs[i])),
      market,
      announcementVerified: true,
      acquiredAt: a.at,
      acquisitionEvidence: clone(x.manifest.rawRefs[annIdx].acquisitionEvidence),
      ...eventOver,
    }
    const quote = {
      securityId: record.securityId,
      market,
      sessionDate: record.effectiveDate,
      official: true,
      rowPresent: true,
      acquiredAt: q.at,
      evidenceRef: refOf(q),
      acquisitionEvidence: clone(x.manifest.rawRefs[qIdx].acquisitionEvidence),
    }
    const out = api.applyC2(event, quote, deadline, ctx)
    return full ? out : out.status
  }
  const qObs = (id, market, at = AT_Q, sec = 'twsec:syn1') =>
    obsDef(id, `${hostOf(market)}/synthetic/${id}`, at, {
      families: ['quotes'],
      quotes: [{ securityId: sec, market, sessionDate: '2026-10-16' }],
    })
  const A = (r) => ({ ...r, status: 'announced' })

  // ===== R0: my R5b G7 control corrected (claim: tracked fixture fix is symmetric, validateValue not relaxed) =====
  {
    const a0 = ann('ann-div-TWSE', 'TWSE', AT_ANN, 'corporateActions', [])
    const sha = a0.sha
    const mk = (amount) => () => {
      const a = ann('ann-div-TWSE', 'TWSE', AT_ANN, 'corporateActions', [A(divWith(sha))])
      // body changes with records count only, keep same body => same sha: records not in body
      return c2Run({
        family: 'corporateActions',
        record: { ...divWith(a.sha), values: [{ ...divWith(a.sha).values[0], value: amount }] },
        obs: [a, qObs('q-TWSE', 'TWSE')],
        market: 'TWSE',
      })
    }
    void mk
  }
  function divCase(amountEvent, amountFact = '1.5', opts = {}) {
    return () => {
      // the ann body does not embed records, so its sha is stable and can be referenced from inside the record
      const probeBody = obsDef('ann-div', `${hostOf('TWSE')}/synthetic/ann-div`, AT_ANN, {
        families: ['corporateActions'],
        body: { total: 1 },
      })
      const fact = A(divWith(probeBody.sha, opts.factOver, amountFact))
      probeBody.records = [{ family: 'corporateActions', market: 'TWSE', record: fact }]
      const ev = divWith(probeBody.sha, opts.factOver, amountEvent)
      return c2Run({
        family: 'corporateActions',
        record: { ...ev, ...(opts.recordOver || {}) },
        obs: [probeBody, qObs('q-TWSE', 'TWSE')],
        market: 'TWSE',
        eventOver: opts.eventOver,
      })
    }
  }
  probe(
    'R0-G7c',
    'R6-control',
    'ACCEPT',
    'cash_dividend, value bound to ann ref + missingReason null (my R5b control corrected)',
    divCase('1.5')
  )
  probe('R0-G7', 'R6-F27', 'REJECT', 'same shape, event amount 9.9 vs reviewed 1.5', divCase('9.9'))
  probe(
    'R0-G7m',
    'R6',
    'REJECT',
    'my original R5b control shape: value present + source_not_acquired + ref null (validateValue must refuse)',
    () => {
      const b = obsDef('ann-div', `${hostOf('TWSE')}/synthetic/ann-div`, AT_ANN, {
        families: ['corporateActions'],
        body: { total: 1 },
      })
      const bad = {
        ...divWith(b.sha),
        values: [
          { ...divWith(b.sha).values[0], evidenceRef: null, missingReason: 'source_not_acquired' },
        ],
      }
      b.records = [{ family: 'corporateActions', market: 'TWSE', record: A(bad) }]
      return c2Run({
        family: 'corporateActions',
        record: bad,
        obs: [b, qObs('q-TWSE', 'TWSE')],
        market: 'TWSE',
      })
    }
  )

  // ===== H: knowledge time — evidence acquired AFTER the C2 deadline =====
  // control: transfer TPEx->TWSE, everything on time, event acquired from TWSE (destination) page
  const T = tr()
  probe(
    'H0-control',
    'R6-control',
    'ACCEPT',
    'transfer TPEx->TWSE: TWSE ann + TWSE quote, on time',
    () =>
      c2Run({
        record: T,
        obs: [ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]), qObs('qTWSE', 'TWSE')],
        market: 'TWSE',
      })
  )
  // H1: destination-market announcement exists ONLY on a page acquired after the deadline; event acquired from the TPEx page,
  // TWSE quote on time inside event refs. Admission at the same deadline cannot see the late page.
  const h1obs = (lateAt) => [
    ann('annTPEx', 'TPEx', AT_ANN, 'listingEvents', [A(T)]),
    qObs('qTPEx', 'TPEx'),
    qObs('qTWSE', 'TWSE'),
    ann('annTWSE', 'TWSE', lateAt, 'listingEvents', [A(T)]),
  ]
  probe(
    'H1-control',
    'R6-control',
    'ACCEPT',
    'same as H1 but TWSE ann acquired 09:00 on time (parity with admission which also needs a destination fact)',
    () =>
      c2Run({
        record: T,
        obs: h1obs('2026-10-16T09:00:00+08:00'),
        market: 'TPEx',
        eventRefs: [0, 2, 3],
      })
  )
  probe(
    'H1',
    'R6-knowledge-time',
    'REJECT',
    'destination announcement fact only on a page acquired 10-17 09:00 > deadline 10-16 15:10',
    () => c2Run({ record: T, obs: h1obs(LATE), market: 'TPEx', eventRefs: [0, 2, 3] })
  )
  probe(
    'H1-noLate',
    'R6-control',
    'REJECT',
    'H1 without the late page at all: no destination fact -> must reject (proves the late page is load-bearing)',
    () => c2Run({ record: T, obs: h1obs(LATE).slice(0, 3), market: 'TPEx', eventRefs: [0, 2] })
  )
  // H2: decorative late citation — on-time control plus a ref to a re-fetch acquired after the deadline
  probe(
    'H2',
    'R6-knowledge-time',
    'REJECT',
    'H0 plus event cites a TWSE re-fetch acquired 10-17 (effective row would cite post-deadline evidence)',
    () =>
      c2Run({
        record: T,
        obs: [
          ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]),
          qObs('qTWSE', 'TWSE'),
          ann('annTWSE-late', 'TWSE', LATE, 'listingEvents', [A(T)]),
        ],
        market: 'TWSE',
        eventRefs: [0, 2],
      })
  )
  // H2-admission twin: the very row applyC2 would emit for H2, sealed into a release with the same deadline
  probe(
    'H2-adm',
    'R6-oracle',
    'REJECT',
    'admission of the H2 effective row (manifest must list the late page)',
    () => {
      const o = [
        ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]),
        qObs('qTWSE', 'TWSE'),
        ann('annTWSE-late', 'TWSE', LATE, 'listingEvents', [A(T)]),
      ]
      const row = {
        ...T,
        evidenceRefs: [refOf(o[0]), refOf(o[2]), refOf(o[1])],
        status: 'effective',
        statusAsOf: '2026-10-16T14:10:00+08:00',
      }
      return api.validateAdmission(
        seal({
          obs: o,
          totalObs: o[0],
          shards: { listingEvents: [row] },
          coverage: [
            cov('TWSE', 'listingEvents', FROM, THRU, [refOf(o[0]), refOf(o[2])], {
              total: 1,
              uniqueRows: 1,
              pages: 2,
              expectedPages: 2,
            }),
          ],
          requiredScopes: [scope('TWSE', 'listingEvents', FROM, THRU)],
        })
      ).productionAdmissionGranted
    }
  )

  // H3: corporate action whose reviewed value cites a raw acquired after the deadline (fact and event identical)
  probe(
    'H3',
    'R6-knowledge-time',
    'REJECT',
    'cash dividend value.evidenceRef points to a TWSE raw acquired 10-17 (> deadline)',
    () => {
      const b = obsDef('ann-div', `${hostOf('TWSE')}/synthetic/ann-div`, AT_ANN, {
        families: ['corporateActions'],
        body: { total: 1 },
      })
      const late = obsDef('div-detail-late', `${hostOf('TWSE')}/synthetic/div-detail`, LATE, {
        families: ['corporateActions'],
      })
      const r = divWith(late.sha)
      b.records = [{ family: 'corporateActions', market: 'TWSE', record: A(r) }]
      return c2Run({
        family: 'corporateActions',
        record: r,
        obs: [b, qObs('q-TWSE', 'TWSE'), late],
        market: 'TWSE',
      })
    }
  )
  // H4: cited quote raw declares publication after its own acquisition (admission: OBSERVATION_TIME)
  probe(
    'H4',
    'R6-knowledge-time',
    'REJECT',
    'quote raw declaredPublishedAt 14:30 > acquiredAt 14:05',
    () => {
      const q = qObs('qTWSE', 'TWSE')
      q.declaredPublishedAt = '2026-10-16T14:30:00+08:00'
      return c2Run({
        record: T,
        obs: [ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]), q],
        market: 'TWSE',
      })
    }
  )
  // H5: H1 shape, destination announcement raw has acquiredAt null (contract: unknown acquisition => pending-for-deadline)
  probe(
    'H5',
    'R6-knowledge-time',
    'REJECT',
    'destination announcement only on a raw with acquiredAt=null',
    () => {
      return c2Run({
        record: T,
        obs: h1obs(LATE),
        market: 'TPEx',
        eventRefs: [0, 2, 3],
        nullAt: [3],
      })
    }
  )

  probe(
    'H5-control',
    'R6-control',
    'ACCEPT',
    'nullAt harness on an UNcited extra raw does not disturb the on-time control',
    () =>
      c2Run({
        record: T,
        obs: [
          ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]),
          qObs('qTWSE', 'TWSE'),
          qObs('qX', 'TPEx', AT_Q, 'twsec:other'),
        ],
        market: 'TWSE',
        nullAt: [2],
      })
  )

  // ===== S: status must come from the same core (Q04) through applyC2 =====
  const Tb = tr({ announcedAt: '2026-10-14T14:00:00+08:00' })
  probe(
    'S5-control',
    'R6-control',
    'ACCEPT',
    'two cores same eventId on one page, both announced; event = core B',
    () =>
      c2Run({
        record: Tb,
        obs: [
          ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T), A(Tb)]),
          qObs('qTWSE', 'TWSE'),
        ],
        market: 'TWSE',
      })
  )
  probe(
    'S5',
    'R6-Q04',
    'REJECT',
    "core B is pending, core A announced: B must not borrow A's announced",
    () =>
      c2Run({
        record: Tb,
        obs: [
          ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T), { ...Tb, status: 'pending' }]),
          qObs('qTWSE', 'TWSE'),
        ],
        market: 'TWSE',
      })
  )
  probe('S6', 'R6', 'REJECT', 'cancellation of same eventId on an uncited on-time page', () =>
    c2Run({
      record: T,
      obs: [
        ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]),
        qObs('qTWSE', 'TWSE'),
        ann('annTWSE-c', 'TWSE', '2026-10-16T09:00:00+08:00', 'listingEvents', [
          { ...T, status: 'cancelled' },
        ]),
      ],
      market: 'TWSE',
    })
  )
  probe(
    'S7',
    'INFO',
    'INFO',
    'cancellation of same eventId only on a page acquired after deadline (conservative reject is acceptable)',
    () =>
      c2Run({
        record: T,
        obs: [
          ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]),
          qObs('qTWSE', 'TWSE'),
          ann('annTWSE-c', 'TWSE', LATE, 'listingEvents', [{ ...T, status: 'cancelled' }]),
        ],
        market: 'TWSE',
      })
  )

  // ===== announced-row schema / helper-only fields =====
  const h0 =
    (eventOver, rec = T) =>
    () =>
      c2Run({
        record: rec,
        obs: [ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(rec)]), qObs('qTWSE', 'TWSE')],
        market: 'TWSE',
        eventOver,
      })
  probe(
    'V1',
    'R6',
    'REJECT',
    'announced event statusAsOf 10-15 12:00 < announcedAt 10-15 13:00 (schema on the announced row)',
    h0({ statusAsOf: '2026-10-15T12:00:00+08:00' })
  )
  probe(
    'V2',
    'R6',
    'REJECT',
    'event carries `reason` (excluded from core compare, not a listing key)',
    h0({ reason: 'x' })
  )
  probe(
    'V3',
    'R6',
    'REJECT',
    'event carries `coverageRef` (excluded from core compare)',
    h0({ coverageRef: 'x' })
  )
  probe('V4', 'R6', 'REJECT', 'event status pending', h0({ status: 'pending' }))
  probe('V5', 'R6', 'REJECT', 'kind delisting', () => {
    const d = tr({ kind: 'delisting', eventId: 'syn:del', fromMarket: 'TWSE', toMarket: 'unknown' })
    return h0({}, d)()
  })
  probe('V6', 'R6', 'REJECT', 'quote acquired 10-15 (before effective date)', () =>
    c2Run({
      record: T,
      obs: [
        ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]),
        qObs('qTWSE', 'TWSE', '2026-10-15T14:05:00+08:00'),
      ],
      market: 'TWSE',
    })
  )
  probe('V7', 'R6', 'REJECT', 'deadline 10-16 07:00 before quote/ann acquisition', () =>
    c2Run({
      record: T,
      obs: [
        ann('annTWSE', 'TWSE', '2026-10-16T06:00:00+08:00', 'listingEvents', [A(T)]),
        qObs('qTWSE', 'TWSE'),
      ],
      market: 'TWSE',
      deadline: '2026-10-16T07:00:00+08:00',
    })
  )
  probe(
    'V8',
    'R6',
    'REJECT',
    'event.acquiredAt differs from the page it cites',
    h0({ acquiredAt: '2026-10-16T08:30:00+08:00' })
  )
  probe('V9', 'R6', 'REJECT', 'CA reviewed on TPEx page, event.market TWSE + TWSE quote', () => {
    const b = obsDef('ann-div', `${hostOf('TPEx')}/synthetic/ann-div`, AT_ANN, {
      families: ['corporateActions'],
      body: { total: 1 },
    })
    const r = divWith(b.sha)
    b.records = [{ family: 'corporateActions', market: 'TPEx', record: A(r) }]
    return c2Run({
      family: 'corporateActions',
      record: r,
      obs: [b, qObs('q-TWSE', 'TWSE')],
      market: 'TWSE',
    })
  })
  probe(
    'V9-control',
    'R6-control',
    'ACCEPT',
    'CA reviewed on TPEx page, event.market TPEx + TPEx quote',
    () => {
      const b = obsDef('ann-div', `${hostOf('TPEx')}/synthetic/ann-div`, AT_ANN, {
        families: ['corporateActions'],
        body: { total: 1 },
      })
      const r = divWith(b.sha)
      b.records = [{ family: 'corporateActions', market: 'TPEx', record: A(r) }]
      return c2Run({
        family: 'corporateActions',
        record: r,
        obs: [b, qObs('q-TPEx', 'TPEx')],
        market: 'TPEx',
      })
    }
  )

  // ===== K: witnesses for surviving mutants (does any input flip the verdict?) =====
  const OTHER = tr({ eventId: 'syn:other', securityId: 'twsec:syn2' })
  probe(
    'K1-control',
    'R6-control',
    'ACCEPT',
    'on-time TWSE page carries both another event and the matching fact',
    () =>
      c2Run({
        record: T,
        obs: [
          ann('annA', 'TWSE', AT_ANN, 'listingEvents', [A(OTHER), A(T)]),
          qObs('qTWSE', 'TWSE'),
        ],
        market: 'TWSE',
      })
  )
  probe(
    'K1',
    'R6-witness X05/X08',
    'REJECT',
    'event acquired from on-time page A (other event only); matching fact only on page B acquired after deadline',
    () =>
      c2Run({
        record: T,
        obs: [
          ann('annA', 'TWSE', AT_ANN, 'listingEvents', [A(OTHER)]),
          qObs('qTWSE', 'TWSE'),
          ann('annB', 'TWSE', LATE, 'listingEvents', [A(T)]),
        ],
        market: 'TWSE',
        eventRefs: [0, 2],
      })
  )
  probe(
    'K2',
    'R6-witness X07',
    'REJECT',
    'cited on-time page says pending; announced only on an uncited page acquired after deadline',
    () =>
      c2Run({
        record: T,
        obs: [
          ann('annA', 'TWSE', AT_ANN, 'listingEvents', [{ ...T, status: 'pending' }]),
          qObs('qTWSE', 'TWSE'),
          ann('annB', 'TWSE', LATE, 'listingEvents', [A(T)]),
        ],
        market: 'TWSE',
      })
  )
  probe(
    'K3',
    'R6-witness X14',
    'REJECT',
    'H1-control shape but the destination (TWSE) quote raw acquired after deadline',
    () => {
      const o = h1obs('2026-10-16T09:00:00+08:00')
      o[2] = qObs('qTWSE', 'TWSE', LATE)
      return c2Run({ record: T, obs: o, market: 'TPEx', eventRefs: [0, 2, 3] })
    }
  )
  probe(
    'K4',
    'R6-witness X09 (INFO)',
    'INFO',
    'quote argument points at the announcement raw; real TWSE quote only inside event refs',
    () =>
      c2Run({
        record: T,
        obs: [ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]), qObs('qTWSE', 'TWSE')],
        qIdx: 0,
        market: 'TWSE',
        eventRefs: [0, 1],
      })
  )
  probe(
    'K5',
    'R6-witness X06 (INFO)',
    'INFO',
    'event.market TPEx + TPEx quote, but event acquired from TWSE page (admission would accept the row)',
    () =>
      c2Run({
        record: T,
        obs: [
          ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]),
          qObs('qTPEx', 'TPEx'),
          qObs('qTWSE', 'TWSE'),
        ],
        market: 'TPEx',
        eventRefs: [0, 2],
      })
  )
  probe(
    'K6',
    'R6-witness X20',
    'ACCEPT',
    'output: statusAsOf=deadline, evidenceRefs = announcement refs + quote ref, keys = shard keys + helper keys',
    () => {
      const o = [ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]), qObs('qTWSE', 'TWSE')]
      const out = c2Run({ record: T, obs: o, market: 'TWSE', full: true })
      const want = [refOf(o[0]), refOf(o[1])]
      const keysOk =
        JSON.stringify(
          Object.keys(out)
            .filter((k) => !HELPER.includes(k))
            .sort()
        ) ===
        JSON.stringify(
          Object.keys(T)
            .concat(['status', 'statusAsOf', 'evidenceRefs'])
            .filter((k, i, a) => a.indexOf(k) === i)
            .sort()
        )
      if (
        out.status !== 'effective' ||
        out.statusAsOf !== DEADLINE ||
        JSON.stringify(out.evidenceRefs) !== JSON.stringify(want) ||
        !keysOk
      )
        throw new Error('OUTPUT')
      return out.status
    }
  )

  // ===== round trip: applyC2 output (helper fields stripped) admitted at the same deadline =====
  function roundTrip(family, mk) {
    return () => {
      const { record, obs, market } = mk()
      const out = c2Run({ family, record, obs, market, full: true })
      const row = Object.fromEntries(Object.entries(out).filter(([k]) => !HELPER.includes(k)))
      return api.validateAdmission(
        seal({
          obs,
          totalObs: obs[0],
          shards: { [family]: [row] },
          coverage: [cov(market, family, FROM, THRU, [refOf(obs[0])])],
          requiredScopes: [scope(market, family, FROM, THRU)],
          // statusAsOf=deadline forces createdAt=publishedAt=startedAt=deadline (publishedAt<=startedAt<=deadline)
          manifest: { createdAt: DEADLINE, validFrom: DEADLINE, publishedAt: DEADLINE },
          work: { startedAt: DEADLINE },
          now: '2026-10-16T15:12:00+08:00',
        })
      ).productionAdmissionGranted
    }
  }
  probe(
    'RT-transfer',
    'R6-parity',
    'ACCEPT',
    'H0 output re-admitted',
    roundTrip('listingEvents', () => ({
      record: T,
      obs: [ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]), qObs('qTWSE', 'TWSE')],
      market: 'TWSE',
    }))
  )
  probe(
    'RT-listing',
    'R6-parity',
    'ACCEPT',
    'listing ESB->TPEx output re-admitted',
    roundTrip('listingEvents', () => {
      const L = lst()
      return {
        record: L,
        obs: [ann('annTPEx', 'TPEx', AT_ANN, 'listingEvents', [A(L)]), qObs('qTPEx', 'TPEx')],
        market: 'TPEx',
      }
    })
  )
  probe(
    'RT-div',
    'R6-parity',
    'ACCEPT',
    'cash dividend output re-admitted',
    roundTrip('corporateActions', () => {
      const b = obsDef('ann-div', `${hostOf('TWSE')}/synthetic/ann-div`, AT_ANN, {
        families: ['corporateActions'],
        body: { total: 1 },
      })
      const r = divWith(b.sha)
      b.records = [{ family: 'corporateActions', market: 'TWSE', record: A(r) }]
      return { record: r, obs: [b, qObs('q-TWSE', 'TWSE')], market: 'TWSE' }
    })
  )

  probe(
    'H5-known-extra-control',
    'R7-control',
    'ACCEPT',
    'same three-raw shape as H5 but every acquisition time is known',
    () =>
      c2Run({
        record: T,
        obs: [
          ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]),
          qObs('qTWSE', 'TWSE'),
          qObs('qX', 'TPEx', AT_Q, 'twsec:other'),
        ],
        market: 'TWSE',
      })
  )

  probe(
    'H6-control',
    'R7-control',
    'ACCEPT',
    'announced before actual observedThrough; fixed data cutoff does not refresh data knowledge',
    () =>
      c2Run({
        record: T,
        obs: [ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)]), qObs('qTWSE', 'TWSE')],
        market: 'TWSE',
        eventOver: { statusAsOf: DEADLINE },
      })
  )
  const future = tr({ announcedAt: '2026-10-16T14:30:00+08:00' })
  probe(
    'H6',
    'R7-knowledge',
    'REJECT',
    'announcedAt14:30 is after all original observations despite deadline15:10',
    () =>
      c2Run({
        record: future,
        obs: [ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(future)]), qObs('qTWSE', 'TWSE')],
        market: 'TWSE',
        eventOver: { statusAsOf: DEADLINE },
      })
  )
  probe(
    'K1-ontime-control',
    'R7-control',
    'ACCEPT',
    'both on-time pages carry matching fact; event acquisition binds page A',
    () =>
      c2Run({
        record: T,
        obs: [
          ann('annA', 'TWSE', AT_ANN, 'listingEvents', [A(OTHER), A(T)]),
          qObs('qTWSE', 'TWSE'),
          ann('annB', 'TWSE', '2026-10-16T09:00:00+08:00', 'listingEvents', [A(T)]),
        ],
        market: 'TWSE',
        eventRefs: [0, 2],
      })
  )
  probe(
    'K1-ontimeB',
    'R7-source-binding',
    'REJECT',
    'all pages on time, but matching fact only in B09:00 while event claims acquisition from A08:00',
    () =>
      c2Run({
        record: T,
        obs: [
          ann('annA', 'TWSE', AT_ANN, 'listingEvents', [A(OTHER)]),
          qObs('qTWSE', 'TWSE'),
          ann('annB', 'TWSE', '2026-10-16T09:00:00+08:00', 'listingEvents', [A(T)]),
        ],
        market: 'TWSE',
        eventRefs: [0, 2],
      })
  )
  assertVerdict(
    results
      .filter((r) => !r.expect.startsWith('INFO'))
      .map((r) => r.id)
      .sort()
  ).toEqual(Object.keys(expectedVerdicts).sort())
  writeFileSync(
    join(evidence, 'claude-r6-corpus.json'),
    api.jcs(api.parseJson(JSON.stringify(results)))
  )
})

it('returns an effective C2 row with immutable input and original evidence lineage', () => {
  const x = c2(),
    before = api.jcs(x.event)
  const out = api.applyC2(x.event, x.quote, x.deadline, x.context)
  expect(out.status).toBe('effective')
  expect(out.statusAsOf).toBe(x.deadline)
  expect(out.evidenceRefs).toEqual([...x.event.evidenceRefs, x.quote.evidenceRef])
  expect(out.fromMarket).toBe('TPEx')
  expect(out.toMarket).toBe('TWSE')
  expect(out.securityId).toBe('twsec:test1')
  expect(out.effectiveDate).toBe('2026-10-16')
  expect(api.jcs(x.event)).toBe(before)
  writeFileSync(join(evidence, 'c2-effective-output.json'), api.jcs(out))
})

it('retains Claude R7 independent orphan-context and bijection oracle in CI', () => {
  const annual = input.annual,
    assertVerdict = expect
  const expectedVerdicts = {
    'Z0-control': 'ACCEPT',
    Z1: 'REJECT:FACT_CONTEXT',
    Z1b: 'REJECT:FACT_CONTEXT',
    Z2: 'REJECT:FACT_CONTEXT',
    Z3: 'REJECT:FACT_CONTEXT',
    'Z4-noOrphan': 'REJECT:FACT_CONTEXT',
    Z4: 'REJECT:FACT_CONTEXT',
    Z5: 'REJECT:FACT_CONTEXT',
    'Z1-adm': 'REJECT:RAW_ADMISSION',
    'Z1-adm-control': 'ACCEPT',
    'C1-eq': 'ACCEPT',
    'C1-eqZ': 'ACCEPT',
    'C1-plus1s': 'REJECT:C2_FACT',
    'C2-uncited': 'REJECT:C2_FACT',
    'C3-ms': 'REJECT:C2_FACT',
    P1: 'ACCEPT',
    'NV-control': 'ACCEPT',
    'NV-extra-control': 'ACCEPT',
  }
  const clone = (x) => structuredClone(x)

  // ---- independent builder -------------------------------------------------------------
  // body = JSON that may carry a source-declared total (what totalEvidenceRef points at)
  function obsDef(id, url, at, { families = [], markets, records = [], quotes = [], body } = {}) {
    const raw = Buffer.from(
      typeof body === 'string'
        ? body
        : JSON.stringify({
            stat: 'OK',
            synthetic: id,
            note: 'NOT REAL MARKET DATA',
            ...(body || {}),
          })
    )
    const sha = api.sha256(raw)
    const host = new URL(url).hostname
    return {
      id,
      url,
      at,
      raw,
      sha,
      families,
      records,
      quotes,
      markets: markets || [host.endsWith('tpex.org.tw') ? 'TPEx' : 'TWSE'],
    }
  }
  const refOf = (o, locator = 'row=1') => ({
    path: `raw/${o.sha}.body`,
    bodySha256: o.sha,
    locator,
  })
  const core = (row) =>
    Object.fromEntries(
      Object.entries(row).filter(
        ([k]) =>
          !['status', 'statusAsOf', 'evidenceRefs', 'coverageRef', 'reason', 'dateLabel'].includes(
            k
          )
      )
    )
  const idOf = (kind, r) =>
    kind === 'sessions'
      ? `${r.market}:${r.sessionDate}`
      : kind === 'securities'
        ? r.securityId
        : r.eventId
  // R6: only change to the copied builder: declaredPublishedAt may be set per observation (H4)
  function rawRefOf(o) {
    const params = Object.fromEntries(new URL(o.url).searchParams)
    return {
      observationId: o.observationId || `obs:${o.id}`,
      exactUrl: o.url,
      requestParams: params,
      acquiredAt: o.at,
      declaredPublishedAt: o.declaredPublishedAt ?? null,
      bodySha256: o.sha,
      bodyBytes: o.raw.length,
      locator: 'row=1',
      sourceOwner: 'SYNTHETIC_CLAUDE_R4',
      evidenceClass: 'synthetic-claude-r4',
      acquisitionEvidence: {
        kind: 'collector-receipt',
        receipt: {
          exactUrl: o.url,
          requestParams: params,
          httpStatus: 200,
          bodySha256: o.sha,
          acquiredAt: o.at,
        },
      },
    }
  }
  const toRfc3339 = (ms) => new Date(ms).toISOString()
  // spec -> admission args; every pin recomputed honestly ("hash right, human pinned")
  function seal(spec) {
    const rawRefs = spec.obs.map(rawRefOf)
    const rawBodies = Object.fromEntries(spec.obs.map((o) => [o.sha, o.raw]))
    const certs = spec.certs || spec.coverage.map((c) => certFrom(c, spec.totalObs || spec.obs[0]))
    const factIndex = {
      schema: 'tw-refdata-reviewed-facts/v1',
      observations: spec.obs.map((o, i) => ({
        observationId: rawRefs[i].observationId,
        bodySha256: o.sha,
        exactUrl: o.url,
        acquiredAt: o.at,
        markets: o.markets,
        eventFamilies: o.families,
        records: o.records,
        quotes: o.quotes,
      })),
      coverage: certs,
    }
    const shards = {},
      descriptors = []
    for (const [kind, rows0] of Object.entries(spec.shards)) {
      const rows = [...rows0].sort((a, b) => (idOf(kind, a) < idOf(kind, b) ? -1 : 1))
      const bytes = Buffer.from(api.jcs(rows))
      const path = `shards/${kind}.json`
      shards[path] = bytes
      descriptors.push({ kind, path, sha256: api.sha256(bytes), bytes: bytes.length })
    }
    const manifest = {
      schemaVersion: 'tw-refdata/v1',
      rulesVersion: 'synthetic-claude-r4/v1',
      releaseId: 'SYNTHETIC_CLAUDE_R4',
      producerRevision: 'c'.repeat(40),
      publisherId: 'SYNTHETIC_CLAUDE_R4',
      createdAt: '2026-10-16T14:15:00+08:00',
      observedThrough: toRfc3339(Math.max(...spec.obs.map((o) => Date.parse(o.at)))),
      validFrom: '2026-10-16T14:15:00+08:00',
      expiresAt: '2026-10-19T23:10:00+08:00',
      supersedes: null,
      publishedAt: '2026-10-16T14:16:00+08:00',
      shards: descriptors,
      rawRefs,
      coverage: spec.coverage,
      ...spec.manifest,
    }
    const rawIndexBytes = Buffer.from(api.jcs({ sources: manifest.rawRefs }))
    const trust = {
      approved: true,
      publishers: [manifest.publisherId],
      revokedPublishers: [],
      rules: [manifest.rulesVersion],
      badReleases: [],
      manifests: [],
      rawIndexSha: api.sha256(rawIndexBytes),
      observations: manifest.rawRefs.map((r) => api.sha256(api.jcs(r))),
      collectorReceipts: manifest.rawRefs.map((r) =>
        api.sha256(api.jcs(r.acquisitionEvidence.receipt))
      ),
      annualSha: api.sha256(api.jcs(annual)),
      factIndexSha: api.sha256(api.jcs(factIndex)),
    }
    const manifestSha = api.sha256(api.jcs(manifest))
    trust.manifests = [manifestSha]
    const work = {
      manifestSha,
      releaseId: manifest.releaseId,
      rulesVersion: manifest.rulesVersion,
      rawIndexSha: trust.rawIndexSha,
      targetDate: '2026-10-16',
      nextSession: '2026-10-19',
      signedRetryWindow: { ...api.P4_RETRY_WINDOW },
      startedAt: '2026-10-16T14:16:00+08:00',
      deadline: '2026-10-16T15:10:00+08:00',
      retryUntil: '2026-10-17T10:30:00+08:00',
      requiredScopes: spec.requiredScopes,
      consumer: 'P4',
      lineageVerified: true,
      casVerified: true,
      openingVerified: true,
      calendarVerified: true,
      baselineVerified: true,
      criticalVerified: true,
      importedAtDoesNotReplaceFetchedAt: true,
      officialCollectorIndependent: true,
      finmindCalls: 0,
      currentFullRequired: false,
      ...spec.work,
    }
    if (spec.dropWork) for (const k of spec.dropWork) delete work[k]
    return {
      manifest,
      manifestSha,
      shards,
      rawBodies,
      trust,
      work,
      now: spec.now || '2026-10-16T15:00:00+08:00',
      annual,
      originalManifest: '',
      factIndex,
      rawIndexBytes,
      rawStored: {},
    }
  }
  const cov = (market, eventFamily, from, through, refs, ev) => ({
    market,
    instrumentType: 'common_stock',
    eventFamily,
    from,
    through,
    status: 'complete',
    completenessEvidence: ev || { total: 1, uniqueRows: 1, pages: 1, expectedPages: 1 },
    evidenceRefs: refs,
    reason: 'synthetic; NOT REAL',
  })
  const certFrom = (c, totalObs, locator = '/total') => ({
    ...clone(c),
    totalEvidenceRef: refOf(totalObs, locator),
  })
  const scope = (market, eventFamily, from, through) => ({
    market,
    instrumentType: 'common_stock',
    eventFamily,
    from,
    through,
  })

  const AT_ANN = '2026-10-16T08:00:00+08:00'
  const AT_Q = '2026-10-16T14:05:00+08:00'
  const FROM = '2026-10-15',
    THRU = '2026-10-16'
  function transferRow(over = {}) {
    return {
      eventId: 'syn:transfer',
      securityId: 'twsec:syn1',
      kind: 'market_transfer',
      announcedAt: '2026-10-15T13:00:00+08:00',
      effectiveDate: '2026-10-16',
      validTo: null,
      fromMarket: 'TPEx',
      toMarket: 'TWSE',
      evidenceRefs: [],
      status: 'announced',
      statusAsOf: '2026-10-16T14:15:00+08:00',
      ...over,
    }
  }
  function quoteObs(securityId = 'twsec:syn1', market = 'TWSE', at = AT_Q) {
    const host = market === 'TWSE' ? 'https://www.twse.com.tw' : 'https://www.tpex.org.tw'
    return obsDef(`quote-${market}`, `${host}/synthetic/quote`, at, {
      families: ['quotes'],
      quotes: [{ securityId, market, sessionDate: '2026-10-16' }],
    })
  }
  // listing family base: one TWSE announcement page declaring total=1 (+ optional quote observation)
  function listingSpec({
    rowOver = {},
    recordStatus = 'announced',
    recordOver = {},
    withQuote = false,
    effective = false,
  } = {}) {
    const row0 = transferRow(rowOver)
    const ann = obsDef('twse-ann-p1', 'https://www.twse.com.tw/synthetic/ann?page=1', AT_ANN, {
      families: ['listingEvents'],
      body: { total: 1 },
      records: [
        {
          family: 'listingEvents',
          market: 'TWSE',
          record: { ...core(row0), ...recordOver, status: recordStatus },
        },
      ],
    })
    const obs = [ann]
    const row = { ...row0, evidenceRefs: [refOf(ann)] }
    if (withQuote || effective) {
      const q = quoteObs(row.securityId, 'TWSE')
      obs.push(q)
      if (effective) {
        row.evidenceRefs = [refOf(ann), refOf(q)]
        row.status = 'effective'
        row.statusAsOf = '2026-10-16T14:10:00+08:00'
      }
    }
    return {
      obs,
      totalObs: ann,
      shards: { listingEvents: [row] },
      coverage: [cov('TWSE', 'listingEvents', FROM, THRU, [refOf(ann)])],
      requiredScopes: [scope('TWSE', 'listingEvents', FROM, THRU)],
    }
  }

  // ---- probe runner --------------------------------------------------------------------

  // ---- probe runner (same as R5b) ------------------------------------------------------
  const results = []
  function outcome(fn) {
    try {
      const r = fn()
      return {
        verdict: 'ACCEPT',
        detail:
          r && typeof r === 'object'
            ? { productionAdmissionGranted: r.productionAdmissionGranted, status: r.status }
            : r,
      }
    } catch (e) {
      return { verdict: `REJECT:${e.message}` }
    }
  }
  function probe(id, finding, expect, oracle, fn) {
    const o = outcome(fn)
    const pass =
      expect === 'ACCEPT'
        ? o.verdict === 'ACCEPT'
        : expect.startsWith('INFO')
          ? true
          : o.verdict.startsWith('REJECT')
    assertVerdict(
      Object.hasOwn(expectedVerdicts, id) || expect.startsWith('INFO'),
      id + ': missing oracle'
    ).toBe(true)
    if (!expect.startsWith('INFO'))
      assertVerdict(o.verdict, id + ': ' + oracle).toBe(expectedVerdicts[id])
    results.push({
      id,
      finding,
      expect,
      actual: o.verdict,
      contractHolds: pass,
      oracle,
      detail: o.detail,
    })
  }
  const hostOf = (m) => (m === 'TWSE' ? 'https://www.twse.com.tw' : 'https://www.tpex.org.tw')
  const DEADLINE = '2026-10-16T15:10:00+08:00'
  const LATE = '2026-10-17T09:00:00+08:00'
  const HELPER = ['market', 'announcementVerified', 'acquiredAt', 'acquisitionEvidence']
  const tr = (over = {}) => core(transferRow(over))
  const lst = (over = {}) =>
    core(
      transferRow({
        eventId: 'syn:listing',
        kind: 'listing',
        fromMarket: 'ESB',
        toMarket: 'TPEx',
        ...over,
      })
    )
  // R6 fix of MY R5b control: a present value must carry its source ref and missingReason null (validateValue);
  // the reviewed fact and the event carry the identical value object, so control vs hostile differ only in the amount.
  const divWith = (annSha, over = {}, amount = '1.5') => ({
    eventId: 'syn:div',
    securityId: 'twsec:syn1',
    kind: 'cash_dividend',
    exDate: '2026-10-16',
    haltFrom: null,
    resumeDate: null,
    effectiveDate: '2026-10-16',
    announcedAt: '2026-10-01T13:00:00+08:00',
    values: [
      {
        name: 'cash_dividend_per_share',
        value: amount,
        unit: 'TWD/share',
        basis: 'synthetic',
        evidenceRef: { path: `raw/${annSha}.body`, bodySha256: annSha, locator: 'row=1' },
        missingReason: null,
      },
    ],
    ...over,
  })
  const ann = (id, market, at, family, records, extra = {}) =>
    obsDef(id, `${hostOf(market)}/synthetic/${id}`, at, {
      families: [family, ...(extra.quotes ? ['quotes'] : [])],
      body: { total: records.length },
      records: records.map((r) => ({ family, market, record: r })),
      quotes: extra.quotes || [],
    })
  // general multi-observation C2 harness. obs[annIdx] = the announcement the event is acquired from; quote = obs[qIdx]
  function c2Run({
    family = 'listingEvents',
    record,
    obs,
    annIdx = 0,
    qIdx = 1,
    market,
    eventRefs,
    eventOver = {},
    deadline = DEADLINE,
    full = false,
    nullAt = [],
  }) {
    const x = seal({
      obs,
      totalObs: obs[annIdx],
      shards: { [family]: [] },
      coverage: [],
      requiredScopes: [],
    })
    // H5: set acquiredAt=null on chosen observations AFTER seal (seal's observedThrough cannot parse null), then re-pin honestly
    for (const i of nullAt) {
      x.manifest.rawRefs[i].acquiredAt = null
      x.manifest.rawRefs[i].acquisitionEvidence.receipt.acquiredAt = null
      x.factIndex.observations[i].acquiredAt = null
    }
    if (nullAt.length) {
      x.trust.observations = x.manifest.rawRefs.map((r) => api.sha256(api.jcs(r)))
      x.trust.collectorReceipts = x.manifest.rawRefs.map((r) =>
        api.sha256(api.jcs(r.acquisitionEvidence.receipt))
      )
      x.trust.factIndexSha = api.sha256(api.jcs(x.factIndex))
    }
    const ctx = {
      factIndex: x.factIndex,
      trust: x.trust,
      rawRefs: x.manifest.rawRefs,
      rawBodies: x.rawBodies,
    }
    const a = obs[annIdx],
      q = obs[qIdx]
    const event = {
      ...clone(record),
      status: 'announced',
      statusAsOf: '2026-10-16T14:15:00+08:00',
      evidenceRefs: (eventRefs || [annIdx]).map((i) => refOf(obs[i])),
      market,
      announcementVerified: true,
      acquiredAt: a.at,
      acquisitionEvidence: clone(x.manifest.rawRefs[annIdx].acquisitionEvidence),
      ...eventOver,
    }
    const quote = {
      securityId: record.securityId,
      market,
      sessionDate: record.effectiveDate,
      official: true,
      rowPresent: true,
      acquiredAt: q.at,
      evidenceRef: refOf(q),
      acquisitionEvidence: clone(x.manifest.rawRefs[qIdx].acquisitionEvidence),
    }
    const out = api.applyC2(event, quote, deadline, ctx)
    return full ? out : out.status
  }
  const qObs = (id, market, at = AT_Q, sec = 'twsec:syn1') =>
    obsDef(id, `${hostOf(market)}/synthetic/${id}`, at, {
      families: ['quotes'],
      quotes: [{ securityId: sec, market, sessionDate: '2026-10-16' }],
    })
  const A = (r) => ({ ...r, status: 'announced' })

  // ======================= R7 additions (Claude, independent of the tracked test) =======================
  const T = tr()
  const h1obs = (lateAt) => [
    ann('annTPEx', 'TPEx', AT_ANN, 'listingEvents', [A(T)]),
    qObs('qTPEx', 'TPEx'),
    qObs('qTWSE', 'TWSE'),
    ann('annTWSE', 'TWSE', lateAt, 'listingEvents', [A(T)]),
  ]
  // c2Run copy with a post-seal context hook (hook runs after nullAt, before ctx is assembled)
  function c2RunH({
    family = 'listingEvents',
    record,
    obs,
    annIdx = 0,
    qIdx = 1,
    market,
    eventRefs,
    eventOver = {},
    deadline = DEADLINE,
    full = false,
    nullAt = [],
    hook,
    check,
  }) {
    const x = seal({
      obs,
      totalObs: obs[annIdx],
      shards: { [family]: [] },
      coverage: [],
      requiredScopes: [],
    })
    for (const i of nullAt) {
      x.manifest.rawRefs[i].acquiredAt = null
      x.manifest.rawRefs[i].acquisitionEvidence.receipt.acquiredAt = null
      x.factIndex.observations[i].acquiredAt = null
    }
    if (nullAt.length) {
      x.trust.observations = x.manifest.rawRefs.map((r) => api.sha256(api.jcs(r)))
      x.trust.collectorReceipts = x.manifest.rawRefs.map((r) =>
        api.sha256(api.jcs(r.acquisitionEvidence.receipt))
      )
      x.trust.factIndexSha = api.sha256(api.jcs(x.factIndex))
    }
    if (hook) hook(x)
    const ctx = {
      factIndex: x.factIndex,
      trust: x.trust,
      rawRefs: x.manifest.rawRefs,
      rawBodies: x.rawBodies,
    }
    const a = obs[annIdx],
      q = obs[qIdx]
    const event = {
      ...clone(record),
      status: 'announced',
      statusAsOf: '2026-10-16T14:15:00+08:00',
      evidenceRefs: (eventRefs || [annIdx]).map((i) => refOf(obs[i])),
      market,
      announcementVerified: true,
      acquiredAt: a.at,
      acquisitionEvidence: clone(x.manifest.rawRefs[annIdx].acquisitionEvidence),
      ...eventOver,
    }
    const quote = {
      securityId: record.securityId,
      market,
      sessionDate: record.effectiveDate,
      official: true,
      rowPresent: true,
      acquiredAt: q.at,
      evidenceRef: refOf(q),
      acquisitionEvidence: clone(x.manifest.rawRefs[qIdx].acquisitionEvidence),
    }
    const snap = () =>
      JSON.stringify({
        event,
        quote,
        rawRefs: ctx.rawRefs,
        factIndex: ctx.factIndex,
        trust: ctx.trust,
        bodies: Object.keys(ctx.rawBodies),
      })
    const before = snap()
    const out = api.applyC2(event, quote, deadline, ctx)
    if (check) check({ out, before, after: snap(), obs, event, quote, deadline })
    return full ? out : out.status
  }
  // Z: orphan observation — rawRef k replaced by a duplicate of rawRef dupOf (same observationId), body k dropped.
  // factIndex untouched => factIndexSha still matches; validateFactContext counts 4 observations / 4 rawRefs / 4 unique ids,
  // but observation k is never looked up (both duplicates resolve to observation dupOf).
  const orphan =
    (k, dupOf = 0) =>
    (x) => {
      const sha = x.manifest.rawRefs[k].bodySha256
      x.manifest.rawRefs[k] = clone(x.manifest.rawRefs[dupOf])
      delete x.rawBodies[sha]
      x.trust.observations = x.manifest.rawRefs.map((r) => api.sha256(api.jcs(r)))
      x.trust.collectorReceipts = x.manifest.rawRefs.map((r) =>
        api.sha256(api.jcs(r.acquisitionEvidence.receipt))
      )
    }
  const ON = '2026-10-16T09:00:00+08:00'
  probe('Z0-control', 'R7-control', 'ACCEPT', 'H1-control shape, honest context', () =>
    c2RunH({ record: T, obs: h1obs(ON), market: 'TPEx', eventRefs: [0, 2, 3] })
  )
  probe(
    'Z1',
    'R7-orphan',
    'REJECT',
    'H1 shape: late destination ann observation has NO rawRef (rawRefs[3]=dup of rawRefs[0]); time gate filters context.rawRefs',
    () =>
      c2RunH({ record: T, obs: h1obs(LATE), market: 'TPEx', eventRefs: [0, 2, 3], hook: orphan(3) })
  )
  probe(
    'Z1b',
    'R7-orphan',
    'REJECT',
    'same orphan on an on-time page: the destination fact is bound to no raw body at all',
    () =>
      c2RunH({ record: T, obs: h1obs(ON), market: 'TPEx', eventRefs: [0, 2, 3], hook: orphan(3) })
  )
  probe('Z2', 'R7-orphan', 'REJECT', 'H5 analog: orphan destination ann with acquiredAt=null', () =>
    c2RunH({
      record: T,
      obs: h1obs(LATE),
      market: 'TPEx',
      eventRefs: [0, 2, 3],
      nullAt: [3],
      hook: orphan(3),
    })
  )
  probe(
    'Z3',
    'R7-orphan',
    'REJECT',
    'H3 analog: dividend value.evidenceRef -> orphan raw acquired 10-17',
    () => {
      const b = obsDef('ann-div', `${hostOf('TWSE')}/synthetic/ann-div`, AT_ANN, {
        families: ['corporateActions'],
        body: { total: 1 },
      })
      const late = obsDef('div-detail-late', `${hostOf('TWSE')}/synthetic/div-detail`, LATE, {
        families: ['corporateActions'],
      })
      const r = divWith(late.sha)
      b.records = [{ family: 'corporateActions', market: 'TWSE', record: A(r) }]
      return c2RunH({
        family: 'corporateActions',
        record: r,
        obs: [b, qObs('q-TWSE', 'TWSE'), late],
        market: 'TWSE',
        hook: orphan(2),
      })
    }
  )
  const evil = (lateAt) => {
    const o = h1obs(lateAt)
    o[3] = obsDef('annEvil', 'https://twse.example.net/synthetic/annEvil', lateAt, {
      families: ['listingEvents'],
      markets: ['TWSE'],
      body: { total: 1 },
      records: [{ family: 'listingEvents', market: 'TWSE', record: A(T) }],
    })
    return o
  }
  probe(
    'Z4-noOrphan',
    'R7-control',
    'REJECT',
    'destination ann from non-official host claiming TWSE, honest context (validateFactContext officialMarket)',
    () => c2RunH({ record: T, obs: evil(ON), market: 'TPEx', eventRefs: [0, 2, 3] })
  )
  probe(
    'Z4',
    'R7-orphan',
    'REJECT',
    'same non-official TWSE claim but orphaned: officialMarket/keys checks never run on it',
    () =>
      c2RunH({ record: T, obs: evil(ON), market: 'TPEx', eventRefs: [0, 2, 3], hook: orphan(3) })
  )
  probe(
    'Z5',
    'R7-orphan',
    'REJECT',
    'K3 analog: only TWSE quote is an orphan acquired 10-17',
    () => {
      const o = h1obs(ON)
      o[2] = qObs('qTWSE', 'TWSE', LATE)
      return c2RunH({ record: T, obs: o, market: 'TPEx', eventRefs: [0, 2, 3], hook: orphan(2) })
    }
  )
  // admission twin of Z1: same rawRefs (duplicate observationId) sealed into a release with honest pins
  probe(
    'Z1-adm',
    'R7-oracle',
    'REJECT',
    'admission of the Z1 context shape (duplicate observationId / orphan observation)',
    () => {
      const o = h1obs(ON)
      const row = {
        ...T,
        evidenceRefs: [refOf(o[0]), refOf(o[2]), refOf(o[3]), refOf(o[1])],
        status: 'effective',
        statusAsOf: DEADLINE,
      }
      const x = seal({
        obs: o,
        totalObs: o[0],
        shards: { listingEvents: [row] },
        coverage: [cov('TPEx', 'listingEvents', FROM, THRU, [refOf(o[0])])],
        requiredScopes: [scope('TPEx', 'listingEvents', FROM, THRU)],
        manifest: { createdAt: DEADLINE, validFrom: DEADLINE, publishedAt: DEADLINE },
        work: { startedAt: DEADLINE },
        now: '2026-10-16T15:12:00+08:00',
      })
      orphan(3)(x)
      x.manifest.observedThrough = toRfc3339(
        Math.max(...x.manifest.rawRefs.map((r) => Date.parse(r.acquiredAt)))
      )
      x.rawIndexBytes = Buffer.from(api.jcs({ sources: x.manifest.rawRefs }))
      x.trust.rawIndexSha = api.sha256(x.rawIndexBytes)
      x.manifestSha = api.sha256(api.jcs(x.manifest))
      x.trust.manifests = [x.manifestSha]
      x.work.manifestSha = x.manifestSha
      x.work.rawIndexSha = x.trust.rawIndexSha
      return api.validateAdmission(x).productionAdmissionGranted
    }
  )
  // honest admission twin (no orphan) proves the Z1-adm harness itself is admissible
  probe('Z1-adm-control', 'R7-control', 'ACCEPT', 'same release without the orphan', () => {
    const o = h1obs(ON)
    const row = {
      ...T,
      evidenceRefs: [refOf(o[0]), refOf(o[2]), refOf(o[3]), refOf(o[1])],
      status: 'effective',
      statusAsOf: DEADLINE,
    }
    return api.validateAdmission(
      seal({
        obs: o,
        totalObs: o[0],
        shards: { listingEvents: [row] },
        coverage: [cov('TPEx', 'listingEvents', FROM, THRU, [refOf(o[0])])],
        requiredScopes: [scope('TPEx', 'listingEvents', FROM, THRU)],
        manifest: { createdAt: DEADLINE, validFrom: DEADLINE, publishedAt: DEADLINE },
        work: { startedAt: DEADLINE },
        now: '2026-10-16T15:12:00+08:00',
      })
    ).productionAdmissionGranted
  })

  // ---- knowledge cap (observedThrough = max acquiredAt of CONNECTED raws) ----
  const atRec = (announcedAt) => tr({ announcedAt })
  const capRun =
    (announcedAt, extra = []) =>
    () => {
      const r = atRec(announcedAt)
      return c2RunH({
        record: r,
        obs: [
          ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(r)]),
          qObs('qTWSE', 'TWSE'),
          ...extra,
        ],
        market: 'TWSE',
        eventOver: { statusAsOf: DEADLINE },
      })
    }
  probe(
    'C1-eq',
    'R7-boundary',
    'ACCEPT',
    'announcedAt == max connected acquiredAt (14:05)',
    capRun('2026-10-16T14:05:00+08:00')
  )
  probe(
    'C1-eqZ',
    'R7-boundary',
    'ACCEPT',
    'same instant written in Z (06:05Z)',
    capRun('2026-10-16T06:05:00Z')
  )
  probe(
    'C1-plus1s',
    'R7-cap',
    'REJECT',
    'announcedAt 1s after max connected acquiredAt',
    capRun('2026-10-16T14:05:01+08:00')
  )
  probe(
    'C2-uncited',
    'R7-cap',
    'REJECT',
    'announcedAt 14:30; an UNcited on-time raw acquired 14:50 must not lift the cap',
    capRun('2026-10-16T14:30:00+08:00', [
      qObs('qOther', 'TPEx', '2026-10-16T14:50:00+08:00', 'twsec:other'),
    ])
  )
  probe(
    'C3-ms',
    'R7-boundary',
    'REJECT',
    'fractional seconds: announcedAt 14:05:00.5 > 14:05:00',
    capRun('2026-10-16T14:05:00.500+08:00')
  )

  // ---- same bytes re-fetched after the deadline (different observationId) ----
  probe(
    'FR1',
    'INFO',
    'INFO',
    'identical body acquired again 10-17 under another observationId; event cites the on-time copy',
    () => {
      const a = ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)])
      const a2 = {
        ...ann('annTWSE', 'TWSE', LATE, 'listingEvents', [A(T)]),
        observationId: 'obs:annTWSE-refetch',
      }
      return c2RunH({ record: T, obs: [a, qObs('qTWSE', 'TWSE'), a2], market: 'TWSE' })
    }
  )

  // ---- positive: output lineage + no input mutation (event, quote, context) ----
  probe(
    'P1',
    'R7-positive',
    'ACCEPT',
    'H1-control: output evidenceRefs/statusAsOf/core exact; event, quote and context untouched',
    () =>
      c2RunH({
        record: T,
        obs: h1obs(ON),
        market: 'TPEx',
        eventRefs: [0, 2, 3],
        full: true,
        check: ({ out, before, after, obs, event, quote, deadline }) => {
          const want = [refOf(obs[0]), refOf(obs[2]), refOf(obs[3]), refOf(obs[1])]
          const strip = (o) =>
            Object.fromEntries(
              Object.entries(o).filter(
                ([k]) => !['status', 'statusAsOf', 'evidenceRefs', ...HELPER].includes(k)
              )
            )
          if (before !== after) throw new Error('MUTATED')
          if (
            out.status !== 'effective' ||
            out.statusAsOf !== deadline ||
            JSON.stringify(out.evidenceRefs) !== JSON.stringify(want)
          )
            throw new Error('OUTPUT')
          if (
            JSON.stringify(strip(out)) !== JSON.stringify(strip(event)) ||
            JSON.stringify(strip(out)) !== JSON.stringify(core(T))
          )
            throw new Error('CORE')
          void quote
        },
      }).status
  )

  // ---- nested null value ref (validateValue allows value=null + source_not_acquired + evidenceRef=null) ----
  probe(
    'NV-control',
    'R7-control',
    'ACCEPT',
    'cash dividend with an extra auxiliary value null/source_not_acquired/ref null',
    () => {
      const b = obsDef('ann-div', `${hostOf('TWSE')}/synthetic/ann-div`, AT_ANN, {
        families: ['corporateActions'],
        body: { total: 1 },
      })
      const r0 = divWith(b.sha)
      const r = {
        ...r0,
        values: [
          ...r0.values,
          {
            name: 'stock_dividend_per_share',
            value: null,
            unit: 'shares/share',
            basis: 'synthetic',
            evidenceRef: null,
            missingReason: 'source_not_acquired',
          },
        ],
      }
      b.records = [{ family: 'corporateActions', market: 'TWSE', record: A(r) }]
      return c2RunH({
        family: 'corporateActions',
        record: r,
        obs: [b, qObs('q-TWSE', 'TWSE')],
        market: 'TWSE',
      })
    }
  )

  probe(
    'NV-extra-control',
    'R7-control',
    'ACCEPT',
    'NV-control plus an uncited on-time raw in context',
    () => {
      const b = obsDef('ann-div', `${hostOf('TWSE')}/synthetic/ann-div`, AT_ANN, {
        families: ['corporateActions'],
        body: { total: 1 },
      })
      const r0 = divWith(b.sha)
      const r = {
        ...r0,
        values: [
          ...r0.values,
          {
            name: 'stock_dividend_per_share',
            value: null,
            unit: 'shares/share',
            basis: 'synthetic',
            evidenceRef: null,
            missingReason: 'source_not_acquired',
          },
        ],
      }
      b.records = [{ family: 'corporateActions', market: 'TWSE', record: A(r) }]
      return c2RunH({
        family: 'corporateActions',
        record: r,
        obs: [b, qObs('q-TWSE', 'TWSE'), qObs('qX', 'TPEx', AT_Q, 'twsec:other')],
        market: 'TWSE',
      })
    }
  )

  assertVerdict(
    results
      .filter((r) => !r.expect.startsWith('INFO'))
      .map((r) => r.id)
      .sort()
  ).toEqual(Object.keys(expectedVerdicts).sort())
  writeFileSync(
    join(evidence, 'claude-r7-corpus.json'),
    api.jcs(api.parseJson(JSON.stringify(results)))
  )
})

it('requires a bijection between raw and reviewed observation IDs directly', () => {
  const x = c2(),
    context = x.context
  const secondRaw = copy(context.rawRefs[0]),
    secondFact = copy(context.factIndex.observations[0])
  secondRaw.observationId = 'obs:second-synthetic-only'
  secondFact.observationId = secondRaw.observationId
  context.rawRefs.push(secondRaw)
  context.factIndex.observations.push(secondFact)
  const pin = () => {
    context.trust.observations = context.rawRefs.map((r) => api.sha256(api.jcs(r)))
    context.trust.factIndexSha = api.sha256(api.jcs(context.factIndex))
  }
  pin()
  expect(() => api.validateFactContext(context)).not.toThrow()
  context.rawRefs[1] = copy(context.rawRefs[0])
  pin()
  expect(() => api.validateFactContext(context)).toThrow(/^FACT_CONTEXT$/)
  writeFileSync(
    join(evidence, 'fact-context-bijection.json'),
    api.jcs({
      control: 'PASS',
      original: 'REJECT:FACT_CONTEXT',
      reason: 'duplicate raw ID must not leave an unchecked orphan fact observation',
    })
  )
})

it('retains Claude R8 independent raw acquisition versus admission oracle in CI', () => {
  const annual = input.annual,
    assertVerdict = expect
  // R8 withdrew collectorUnpinned/-adm: identity mutations retain the approved receipts.
  const expectedVerdicts = {
    'Z0-control': 'ACCEPT',
    Z1: 'REJECT:FACT_CONTEXT',
    Z1b: 'REJECT:FACT_CONTEXT',
    Z2: 'REJECT:FACT_CONTEXT',
    Z3: 'REJECT:FACT_CONTEXT',
    'Z4-noOrphan': 'REJECT:FACT_CONTEXT',
    Z4: 'REJECT:FACT_CONTEXT',
    Z5: 'REJECT:FACT_CONTEXT',
    'Z1-adm': 'REJECT:RAW_ADMISSION',
    'Z1-adm-control': 'ACCEPT',
    'C1-eq': 'ACCEPT',
    'C1-eqZ': 'ACCEPT',
    'C1-plus1s': 'REJECT:C2_FACT',
    'C2-uncited': 'REJECT:C2_FACT',
    'C3-ms': 'REJECT:C2_FACT',
    P1: 'ACCEPT',
    'NV-control': 'ACCEPT',
    'NV-extra-control': 'ACCEPT',
    'E0-control': 'ACCEPT',
    'E0-adm-control': 'ACCEPT',
    'E-receiptLate': 'REJECT:C2_FACT',
    'E-receiptLate-adm': 'REJECT:RAW_ADMISSION',
    'E-unknownKind': 'REJECT:C2_FACT',
    'E-unknownKind-adm': 'REJECT:RAW_ADMISSION',
    'E-archiveDateOnly': 'REJECT:C2_FACT',
    'E-archiveDateOnly-adm': 'REJECT:RAW_ADMISSION',
    'E-receiptSha': 'REJECT:C2_FACT',
    'E-receiptSha-adm': 'REJECT:RAW_ADMISSION',
    'E-receiptUrl': 'REJECT:C2_FACT',
    'E-receiptUrl-adm': 'REJECT:RAW_ADMISSION',
    'E-receiptHttp500': 'REJECT:C2_FACT',
    'E-receiptHttp500-adm': 'REJECT:RAW_ADMISSION',
    'E-http': 'REJECT:C2_FACT',
    'E-http-adm': 'REJECT:RAW_ADMISSION',
    'E-paramsMismatch': 'REJECT:C2_FACT',
    'E-paramsMismatch-adm': 'REJECT:RAW_ADMISSION',
    'E-collectorUnpinned': 'ACCEPT',
    'E-collectorUnpinned-adm': 'ACCEPT',
    'E-collectorUnpinned2': 'REJECT:C2_FACT',
    'E-collectorUnpinned2-adm': 'REJECT:RAW_ADMISSION',
    'EQ-receiptLate': 'REJECT:C2_FACT',
    'EQ-unknownKind': 'REJECT:C2_FACT',
    'EQ-control': 'ACCEPT',
    'EA-receiptLate': 'REJECT:C2_FACT',
    'E-uncited-control': 'ACCEPT',
    'E-collectorListString': 'REJECT:C2_FACT',
    'E-collectorListString-adm': 'REJECT:RAW_ADMISSION',
    'E-receiptParamsOnly': 'REJECT:C2_FACT',
  }
  const clone = (x) => structuredClone(x)

  // ---- independent builder -------------------------------------------------------------
  // body = JSON that may carry a source-declared total (what totalEvidenceRef points at)
  function obsDef(id, url, at, { families = [], markets, records = [], quotes = [], body } = {}) {
    const raw = Buffer.from(
      typeof body === 'string'
        ? body
        : JSON.stringify({
            stat: 'OK',
            synthetic: id,
            note: 'NOT REAL MARKET DATA',
            ...(body || {}),
          })
    )
    const sha = api.sha256(raw)
    const host = new URL(url).hostname
    return {
      id,
      url,
      at,
      raw,
      sha,
      families,
      records,
      quotes,
      markets: markets || [host.endsWith('tpex.org.tw') ? 'TPEx' : 'TWSE'],
    }
  }
  const refOf = (o, locator = 'row=1') => ({
    path: `raw/${o.sha}.body`,
    bodySha256: o.sha,
    locator,
  })
  const core = (row) =>
    Object.fromEntries(
      Object.entries(row).filter(
        ([k]) =>
          !['status', 'statusAsOf', 'evidenceRefs', 'coverageRef', 'reason', 'dateLabel'].includes(
            k
          )
      )
    )
  const idOf = (kind, r) =>
    kind === 'sessions'
      ? `${r.market}:${r.sessionDate}`
      : kind === 'securities'
        ? r.securityId
        : r.eventId
  // R6: only change to the copied builder: declaredPublishedAt may be set per observation (H4)
  function rawRefOf(o) {
    const params = Object.fromEntries(new URL(o.url).searchParams)
    return {
      observationId: o.observationId || `obs:${o.id}`,
      exactUrl: o.url,
      requestParams: params,
      acquiredAt: o.at,
      declaredPublishedAt: o.declaredPublishedAt ?? null,
      bodySha256: o.sha,
      bodyBytes: o.raw.length,
      locator: 'row=1',
      sourceOwner: 'SYNTHETIC_CLAUDE_R4',
      evidenceClass: 'synthetic-claude-r4',
      acquisitionEvidence: {
        kind: 'collector-receipt',
        receipt: {
          exactUrl: o.url,
          requestParams: params,
          httpStatus: 200,
          bodySha256: o.sha,
          acquiredAt: o.at,
        },
      },
    }
  }
  const toRfc3339 = (ms) => new Date(ms).toISOString()
  // spec -> admission args; every pin recomputed honestly ("hash right, human pinned")
  function seal(spec) {
    const rawRefs = spec.obs.map(rawRefOf)
    const rawBodies = Object.fromEntries(spec.obs.map((o) => [o.sha, o.raw]))
    const certs = spec.certs || spec.coverage.map((c) => certFrom(c, spec.totalObs || spec.obs[0]))
    const factIndex = {
      schema: 'tw-refdata-reviewed-facts/v1',
      observations: spec.obs.map((o, i) => ({
        observationId: rawRefs[i].observationId,
        bodySha256: o.sha,
        exactUrl: o.url,
        acquiredAt: o.at,
        markets: o.markets,
        eventFamilies: o.families,
        records: o.records,
        quotes: o.quotes,
      })),
      coverage: certs,
    }
    const shards = {},
      descriptors = []
    for (const [kind, rows0] of Object.entries(spec.shards)) {
      const rows = [...rows0].sort((a, b) => (idOf(kind, a) < idOf(kind, b) ? -1 : 1))
      const bytes = Buffer.from(api.jcs(rows))
      const path = `shards/${kind}.json`
      shards[path] = bytes
      descriptors.push({ kind, path, sha256: api.sha256(bytes), bytes: bytes.length })
    }
    const manifest = {
      schemaVersion: 'tw-refdata/v1',
      rulesVersion: 'synthetic-claude-r4/v1',
      releaseId: 'SYNTHETIC_CLAUDE_R4',
      producerRevision: 'c'.repeat(40),
      publisherId: 'SYNTHETIC_CLAUDE_R4',
      createdAt: '2026-10-16T14:15:00+08:00',
      observedThrough: toRfc3339(Math.max(...spec.obs.map((o) => Date.parse(o.at)))),
      validFrom: '2026-10-16T14:15:00+08:00',
      expiresAt: '2026-10-19T23:10:00+08:00',
      supersedes: null,
      publishedAt: '2026-10-16T14:16:00+08:00',
      shards: descriptors,
      rawRefs,
      coverage: spec.coverage,
      ...spec.manifest,
    }
    const rawIndexBytes = Buffer.from(api.jcs({ sources: manifest.rawRefs }))
    const trust = {
      approved: true,
      publishers: [manifest.publisherId],
      revokedPublishers: [],
      rules: [manifest.rulesVersion],
      badReleases: [],
      manifests: [],
      rawIndexSha: api.sha256(rawIndexBytes),
      observations: manifest.rawRefs.map((r) => api.sha256(api.jcs(r))),
      collectorReceipts: manifest.rawRefs.map((r) =>
        api.sha256(api.jcs(r.acquisitionEvidence.receipt))
      ),
      annualSha: api.sha256(api.jcs(annual)),
      factIndexSha: api.sha256(api.jcs(factIndex)),
    }
    const manifestSha = api.sha256(api.jcs(manifest))
    trust.manifests = [manifestSha]
    const work = {
      manifestSha,
      releaseId: manifest.releaseId,
      rulesVersion: manifest.rulesVersion,
      rawIndexSha: trust.rawIndexSha,
      targetDate: '2026-10-16',
      nextSession: '2026-10-19',
      signedRetryWindow: { ...api.P4_RETRY_WINDOW },
      startedAt: '2026-10-16T14:16:00+08:00',
      deadline: '2026-10-16T15:10:00+08:00',
      retryUntil: '2026-10-17T10:30:00+08:00',
      requiredScopes: spec.requiredScopes,
      consumer: 'P4',
      lineageVerified: true,
      casVerified: true,
      openingVerified: true,
      calendarVerified: true,
      baselineVerified: true,
      criticalVerified: true,
      importedAtDoesNotReplaceFetchedAt: true,
      officialCollectorIndependent: true,
      finmindCalls: 0,
      currentFullRequired: false,
      ...spec.work,
    }
    if (spec.dropWork) for (const k of spec.dropWork) delete work[k]
    return {
      manifest,
      manifestSha,
      shards,
      rawBodies,
      trust,
      work,
      now: spec.now || '2026-10-16T15:00:00+08:00',
      annual,
      originalManifest: '',
      factIndex,
      rawIndexBytes,
      rawStored: {},
    }
  }
  const cov = (market, eventFamily, from, through, refs, ev) => ({
    market,
    instrumentType: 'common_stock',
    eventFamily,
    from,
    through,
    status: 'complete',
    completenessEvidence: ev || { total: 1, uniqueRows: 1, pages: 1, expectedPages: 1 },
    evidenceRefs: refs,
    reason: 'synthetic; NOT REAL',
  })
  const certFrom = (c, totalObs, locator = '/total') => ({
    ...clone(c),
    totalEvidenceRef: refOf(totalObs, locator),
  })
  const scope = (market, eventFamily, from, through) => ({
    market,
    instrumentType: 'common_stock',
    eventFamily,
    from,
    through,
  })

  const AT_ANN = '2026-10-16T08:00:00+08:00'
  const AT_Q = '2026-10-16T14:05:00+08:00'
  const FROM = '2026-10-15',
    THRU = '2026-10-16'
  function transferRow(over = {}) {
    return {
      eventId: 'syn:transfer',
      securityId: 'twsec:syn1',
      kind: 'market_transfer',
      announcedAt: '2026-10-15T13:00:00+08:00',
      effectiveDate: '2026-10-16',
      validTo: null,
      fromMarket: 'TPEx',
      toMarket: 'TWSE',
      evidenceRefs: [],
      status: 'announced',
      statusAsOf: '2026-10-16T14:15:00+08:00',
      ...over,
    }
  }
  function quoteObs(securityId = 'twsec:syn1', market = 'TWSE', at = AT_Q) {
    const host = market === 'TWSE' ? 'https://www.twse.com.tw' : 'https://www.tpex.org.tw'
    return obsDef(`quote-${market}`, `${host}/synthetic/quote`, at, {
      families: ['quotes'],
      quotes: [{ securityId, market, sessionDate: '2026-10-16' }],
    })
  }
  // listing family base: one TWSE announcement page declaring total=1 (+ optional quote observation)
  function listingSpec({
    rowOver = {},
    recordStatus = 'announced',
    recordOver = {},
    withQuote = false,
    effective = false,
  } = {}) {
    const row0 = transferRow(rowOver)
    const ann = obsDef('twse-ann-p1', 'https://www.twse.com.tw/synthetic/ann?page=1', AT_ANN, {
      families: ['listingEvents'],
      body: { total: 1 },
      records: [
        {
          family: 'listingEvents',
          market: 'TWSE',
          record: { ...core(row0), ...recordOver, status: recordStatus },
        },
      ],
    })
    const obs = [ann]
    const row = { ...row0, evidenceRefs: [refOf(ann)] }
    if (withQuote || effective) {
      const q = quoteObs(row.securityId, 'TWSE')
      obs.push(q)
      if (effective) {
        row.evidenceRefs = [refOf(ann), refOf(q)]
        row.status = 'effective'
        row.statusAsOf = '2026-10-16T14:10:00+08:00'
      }
    }
    return {
      obs,
      totalObs: ann,
      shards: { listingEvents: [row] },
      coverage: [cov('TWSE', 'listingEvents', FROM, THRU, [refOf(ann)])],
      requiredScopes: [scope('TWSE', 'listingEvents', FROM, THRU)],
    }
  }

  // ---- probe runner --------------------------------------------------------------------

  // ---- probe runner (same as R5b) ------------------------------------------------------
  const results = []
  function outcome(fn) {
    try {
      const r = fn()
      return {
        verdict: 'ACCEPT',
        detail:
          r && typeof r === 'object'
            ? { productionAdmissionGranted: r.productionAdmissionGranted, status: r.status }
            : r,
      }
    } catch (e) {
      return { verdict: `REJECT:${e.message}` }
    }
  }
  function probe(id, finding, expect, oracle, fn) {
    const o = outcome(fn)
    const pass =
      expect === 'ACCEPT'
        ? o.verdict === 'ACCEPT'
        : expect.startsWith('INFO')
          ? true
          : o.verdict.startsWith('REJECT')
    assertVerdict(
      Object.hasOwn(expectedVerdicts, id) || expect.startsWith('INFO'),
      id + ': missing oracle'
    ).toBe(true)
    if (!expect.startsWith('INFO'))
      assertVerdict(o.verdict, id + ': ' + oracle).toBe(expectedVerdicts[id])
    results.push({
      id,
      finding,
      expect,
      actual: o.verdict,
      contractHolds: pass,
      oracle,
      detail: o.detail,
    })
  }
  const hostOf = (m) => (m === 'TWSE' ? 'https://www.twse.com.tw' : 'https://www.tpex.org.tw')
  const DEADLINE = '2026-10-16T15:10:00+08:00'
  const LATE = '2026-10-17T09:00:00+08:00'
  const HELPER = ['market', 'announcementVerified', 'acquiredAt', 'acquisitionEvidence']
  const tr = (over = {}) => core(transferRow(over))
  const lst = (over = {}) =>
    core(
      transferRow({
        eventId: 'syn:listing',
        kind: 'listing',
        fromMarket: 'ESB',
        toMarket: 'TPEx',
        ...over,
      })
    )
  // R6 fix of MY R5b control: a present value must carry its source ref and missingReason null (validateValue);
  // the reviewed fact and the event carry the identical value object, so control vs hostile differ only in the amount.
  const divWith = (annSha, over = {}, amount = '1.5') => ({
    eventId: 'syn:div',
    securityId: 'twsec:syn1',
    kind: 'cash_dividend',
    exDate: '2026-10-16',
    haltFrom: null,
    resumeDate: null,
    effectiveDate: '2026-10-16',
    announcedAt: '2026-10-01T13:00:00+08:00',
    values: [
      {
        name: 'cash_dividend_per_share',
        value: amount,
        unit: 'TWD/share',
        basis: 'synthetic',
        evidenceRef: { path: `raw/${annSha}.body`, bodySha256: annSha, locator: 'row=1' },
        missingReason: null,
      },
    ],
    ...over,
  })
  const ann = (id, market, at, family, records, extra = {}) =>
    obsDef(id, `${hostOf(market)}/synthetic/${id}`, at, {
      families: [family, ...(extra.quotes ? ['quotes'] : [])],
      body: { total: records.length },
      records: records.map((r) => ({ family, market, record: r })),
      quotes: extra.quotes || [],
    })
  // general multi-observation C2 harness. obs[annIdx] = the announcement the event is acquired from; quote = obs[qIdx]
  function c2Run({
    family = 'listingEvents',
    record,
    obs,
    annIdx = 0,
    qIdx = 1,
    market,
    eventRefs,
    eventOver = {},
    deadline = DEADLINE,
    full = false,
    nullAt = [],
  }) {
    const x = seal({
      obs,
      totalObs: obs[annIdx],
      shards: { [family]: [] },
      coverage: [],
      requiredScopes: [],
    })
    // H5: set acquiredAt=null on chosen observations AFTER seal (seal's observedThrough cannot parse null), then re-pin honestly
    for (const i of nullAt) {
      x.manifest.rawRefs[i].acquiredAt = null
      x.manifest.rawRefs[i].acquisitionEvidence.receipt.acquiredAt = null
      x.factIndex.observations[i].acquiredAt = null
    }
    if (nullAt.length) {
      x.trust.observations = x.manifest.rawRefs.map((r) => api.sha256(api.jcs(r)))
      x.trust.collectorReceipts = x.manifest.rawRefs.map((r) =>
        api.sha256(api.jcs(r.acquisitionEvidence.receipt))
      )
      x.trust.factIndexSha = api.sha256(api.jcs(x.factIndex))
    }
    const ctx = {
      factIndex: x.factIndex,
      trust: x.trust,
      rawRefs: x.manifest.rawRefs,
      rawBodies: x.rawBodies,
    }
    const a = obs[annIdx],
      q = obs[qIdx]
    const event = {
      ...clone(record),
      status: 'announced',
      statusAsOf: '2026-10-16T14:15:00+08:00',
      evidenceRefs: (eventRefs || [annIdx]).map((i) => refOf(obs[i])),
      market,
      announcementVerified: true,
      acquiredAt: a.at,
      acquisitionEvidence: clone(x.manifest.rawRefs[annIdx].acquisitionEvidence),
      ...eventOver,
    }
    const quote = {
      securityId: record.securityId,
      market,
      sessionDate: record.effectiveDate,
      official: true,
      rowPresent: true,
      acquiredAt: q.at,
      evidenceRef: refOf(q),
      acquisitionEvidence: clone(x.manifest.rawRefs[qIdx].acquisitionEvidence),
    }
    const out = api.applyC2(event, quote, deadline, ctx)
    return full ? out : out.status
  }
  const qObs = (id, market, at = AT_Q, sec = 'twsec:syn1') =>
    obsDef(id, `${hostOf(market)}/synthetic/${id}`, at, {
      families: ['quotes'],
      quotes: [{ securityId: sec, market, sessionDate: '2026-10-16' }],
    })
  const A = (r) => ({ ...r, status: 'announced' })

  // ======================= R7 additions (Claude, independent of the tracked test) =======================
  const T = tr()
  const h1obs = (lateAt) => [
    ann('annTPEx', 'TPEx', AT_ANN, 'listingEvents', [A(T)]),
    qObs('qTPEx', 'TPEx'),
    qObs('qTWSE', 'TWSE'),
    ann('annTWSE', 'TWSE', lateAt, 'listingEvents', [A(T)]),
  ]
  // c2Run copy with a post-seal context hook (hook runs after nullAt, before ctx is assembled)
  function c2RunH({
    family = 'listingEvents',
    record,
    obs,
    annIdx = 0,
    qIdx = 1,
    market,
    eventRefs,
    eventOver = {},
    deadline = DEADLINE,
    full = false,
    nullAt = [],
    hook,
    check,
  }) {
    const x = seal({
      obs,
      totalObs: obs[annIdx],
      shards: { [family]: [] },
      coverage: [],
      requiredScopes: [],
    })
    for (const i of nullAt) {
      x.manifest.rawRefs[i].acquiredAt = null
      x.manifest.rawRefs[i].acquisitionEvidence.receipt.acquiredAt = null
      x.factIndex.observations[i].acquiredAt = null
    }
    if (nullAt.length) {
      x.trust.observations = x.manifest.rawRefs.map((r) => api.sha256(api.jcs(r)))
      x.trust.collectorReceipts = x.manifest.rawRefs.map((r) =>
        api.sha256(api.jcs(r.acquisitionEvidence.receipt))
      )
      x.trust.factIndexSha = api.sha256(api.jcs(x.factIndex))
    }
    if (hook) hook(x)
    const ctx = {
      factIndex: x.factIndex,
      trust: x.trust,
      rawRefs: x.manifest.rawRefs,
      rawBodies: x.rawBodies,
    }
    const a = obs[annIdx],
      q = obs[qIdx]
    const event = {
      ...clone(record),
      status: 'announced',
      statusAsOf: '2026-10-16T14:15:00+08:00',
      evidenceRefs: (eventRefs || [annIdx]).map((i) => refOf(obs[i])),
      market,
      announcementVerified: true,
      acquiredAt: a.at,
      acquisitionEvidence: clone(x.manifest.rawRefs[annIdx].acquisitionEvidence),
      ...eventOver,
    }
    const quote = {
      securityId: record.securityId,
      market,
      sessionDate: record.effectiveDate,
      official: true,
      rowPresent: true,
      acquiredAt: q.at,
      evidenceRef: refOf(q),
      acquisitionEvidence: clone(x.manifest.rawRefs[qIdx].acquisitionEvidence),
    }
    const snap = () =>
      JSON.stringify({
        event,
        quote,
        rawRefs: ctx.rawRefs,
        factIndex: ctx.factIndex,
        trust: ctx.trust,
        bodies: Object.keys(ctx.rawBodies),
      })
    const before = snap()
    const out = api.applyC2(event, quote, deadline, ctx)
    if (check) check({ out, before, after: snap(), obs, event, quote, deadline })
    return full ? out : out.status
  }
  // Z: orphan observation — rawRef k replaced by a duplicate of rawRef dupOf (same observationId), body k dropped.
  // factIndex untouched => factIndexSha still matches; validateFactContext counts 4 observations / 4 rawRefs / 4 unique ids,
  // but observation k is never looked up (both duplicates resolve to observation dupOf).
  const orphan =
    (k, dupOf = 0) =>
    (x) => {
      const sha = x.manifest.rawRefs[k].bodySha256
      x.manifest.rawRefs[k] = clone(x.manifest.rawRefs[dupOf])
      delete x.rawBodies[sha]
      x.trust.observations = x.manifest.rawRefs.map((r) => api.sha256(api.jcs(r)))
      x.trust.collectorReceipts = x.manifest.rawRefs.map((r) =>
        api.sha256(api.jcs(r.acquisitionEvidence.receipt))
      )
    }
  const ON = '2026-10-16T09:00:00+08:00'
  probe('Z0-control', 'R7-control', 'ACCEPT', 'H1-control shape, honest context', () =>
    c2RunH({ record: T, obs: h1obs(ON), market: 'TPEx', eventRefs: [0, 2, 3] })
  )
  probe(
    'Z1',
    'R7-orphan',
    'REJECT',
    'H1 shape: late destination ann observation has NO rawRef (rawRefs[3]=dup of rawRefs[0]); time gate filters context.rawRefs',
    () =>
      c2RunH({ record: T, obs: h1obs(LATE), market: 'TPEx', eventRefs: [0, 2, 3], hook: orphan(3) })
  )
  probe(
    'Z1b',
    'R7-orphan',
    'REJECT',
    'same orphan on an on-time page: the destination fact is bound to no raw body at all',
    () =>
      c2RunH({ record: T, obs: h1obs(ON), market: 'TPEx', eventRefs: [0, 2, 3], hook: orphan(3) })
  )
  probe('Z2', 'R7-orphan', 'REJECT', 'H5 analog: orphan destination ann with acquiredAt=null', () =>
    c2RunH({
      record: T,
      obs: h1obs(LATE),
      market: 'TPEx',
      eventRefs: [0, 2, 3],
      nullAt: [3],
      hook: orphan(3),
    })
  )
  probe(
    'Z3',
    'R7-orphan',
    'REJECT',
    'H3 analog: dividend value.evidenceRef -> orphan raw acquired 10-17',
    () => {
      const b = obsDef('ann-div', `${hostOf('TWSE')}/synthetic/ann-div`, AT_ANN, {
        families: ['corporateActions'],
        body: { total: 1 },
      })
      const late = obsDef('div-detail-late', `${hostOf('TWSE')}/synthetic/div-detail`, LATE, {
        families: ['corporateActions'],
      })
      const r = divWith(late.sha)
      b.records = [{ family: 'corporateActions', market: 'TWSE', record: A(r) }]
      return c2RunH({
        family: 'corporateActions',
        record: r,
        obs: [b, qObs('q-TWSE', 'TWSE'), late],
        market: 'TWSE',
        hook: orphan(2),
      })
    }
  )
  const evil = (lateAt) => {
    const o = h1obs(lateAt)
    o[3] = obsDef('annEvil', 'https://twse.example.net/synthetic/annEvil', lateAt, {
      families: ['listingEvents'],
      markets: ['TWSE'],
      body: { total: 1 },
      records: [{ family: 'listingEvents', market: 'TWSE', record: A(T) }],
    })
    return o
  }
  probe(
    'Z4-noOrphan',
    'R7-control',
    'REJECT',
    'destination ann from non-official host claiming TWSE, honest context (validateFactContext officialMarket)',
    () => c2RunH({ record: T, obs: evil(ON), market: 'TPEx', eventRefs: [0, 2, 3] })
  )
  probe(
    'Z4',
    'R7-orphan',
    'REJECT',
    'same non-official TWSE claim but orphaned: officialMarket/keys checks never run on it',
    () =>
      c2RunH({ record: T, obs: evil(ON), market: 'TPEx', eventRefs: [0, 2, 3], hook: orphan(3) })
  )
  probe(
    'Z5',
    'R7-orphan',
    'REJECT',
    'K3 analog: only TWSE quote is an orphan acquired 10-17',
    () => {
      const o = h1obs(ON)
      o[2] = qObs('qTWSE', 'TWSE', LATE)
      return c2RunH({ record: T, obs: o, market: 'TPEx', eventRefs: [0, 2, 3], hook: orphan(2) })
    }
  )
  // admission twin of Z1: same rawRefs (duplicate observationId) sealed into a release with honest pins
  probe(
    'Z1-adm',
    'R7-oracle',
    'REJECT',
    'admission of the Z1 context shape (duplicate observationId / orphan observation)',
    () => {
      const o = h1obs(ON)
      const row = {
        ...T,
        evidenceRefs: [refOf(o[0]), refOf(o[2]), refOf(o[3]), refOf(o[1])],
        status: 'effective',
        statusAsOf: DEADLINE,
      }
      const x = seal({
        obs: o,
        totalObs: o[0],
        shards: { listingEvents: [row] },
        coverage: [cov('TPEx', 'listingEvents', FROM, THRU, [refOf(o[0])])],
        requiredScopes: [scope('TPEx', 'listingEvents', FROM, THRU)],
        manifest: { createdAt: DEADLINE, validFrom: DEADLINE, publishedAt: DEADLINE },
        work: { startedAt: DEADLINE },
        now: '2026-10-16T15:12:00+08:00',
      })
      orphan(3)(x)
      x.manifest.observedThrough = toRfc3339(
        Math.max(...x.manifest.rawRefs.map((r) => Date.parse(r.acquiredAt)))
      )
      x.rawIndexBytes = Buffer.from(api.jcs({ sources: x.manifest.rawRefs }))
      x.trust.rawIndexSha = api.sha256(x.rawIndexBytes)
      x.manifestSha = api.sha256(api.jcs(x.manifest))
      x.trust.manifests = [x.manifestSha]
      x.work.manifestSha = x.manifestSha
      x.work.rawIndexSha = x.trust.rawIndexSha
      return api.validateAdmission(x).productionAdmissionGranted
    }
  )
  // honest admission twin (no orphan) proves the Z1-adm harness itself is admissible
  probe('Z1-adm-control', 'R7-control', 'ACCEPT', 'same release without the orphan', () => {
    const o = h1obs(ON)
    const row = {
      ...T,
      evidenceRefs: [refOf(o[0]), refOf(o[2]), refOf(o[3]), refOf(o[1])],
      status: 'effective',
      statusAsOf: DEADLINE,
    }
    return api.validateAdmission(
      seal({
        obs: o,
        totalObs: o[0],
        shards: { listingEvents: [row] },
        coverage: [cov('TPEx', 'listingEvents', FROM, THRU, [refOf(o[0])])],
        requiredScopes: [scope('TPEx', 'listingEvents', FROM, THRU)],
        manifest: { createdAt: DEADLINE, validFrom: DEADLINE, publishedAt: DEADLINE },
        work: { startedAt: DEADLINE },
        now: '2026-10-16T15:12:00+08:00',
      })
    ).productionAdmissionGranted
  })

  // ---- knowledge cap (observedThrough = max acquiredAt of CONNECTED raws) ----
  const atRec = (announcedAt) => tr({ announcedAt })
  const capRun =
    (announcedAt, extra = []) =>
    () => {
      const r = atRec(announcedAt)
      return c2RunH({
        record: r,
        obs: [
          ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(r)]),
          qObs('qTWSE', 'TWSE'),
          ...extra,
        ],
        market: 'TWSE',
        eventOver: { statusAsOf: DEADLINE },
      })
    }
  probe(
    'C1-eq',
    'R7-boundary',
    'ACCEPT',
    'announcedAt == max connected acquiredAt (14:05)',
    capRun('2026-10-16T14:05:00+08:00')
  )
  probe(
    'C1-eqZ',
    'R7-boundary',
    'ACCEPT',
    'same instant written in Z (06:05Z)',
    capRun('2026-10-16T06:05:00Z')
  )
  probe(
    'C1-plus1s',
    'R7-cap',
    'REJECT',
    'announcedAt 1s after max connected acquiredAt',
    capRun('2026-10-16T14:05:01+08:00')
  )
  probe(
    'C2-uncited',
    'R7-cap',
    'REJECT',
    'announcedAt 14:30; an UNcited on-time raw acquired 14:50 must not lift the cap',
    capRun('2026-10-16T14:30:00+08:00', [
      qObs('qOther', 'TPEx', '2026-10-16T14:50:00+08:00', 'twsec:other'),
    ])
  )
  probe(
    'C3-ms',
    'R7-boundary',
    'REJECT',
    'fractional seconds: announcedAt 14:05:00.5 > 14:05:00',
    capRun('2026-10-16T14:05:00.500+08:00')
  )

  // ---- same bytes re-fetched after the deadline (different observationId) ----
  probe(
    'FR1',
    'INFO',
    'INFO',
    'identical body acquired again 10-17 under another observationId; event cites the on-time copy',
    () => {
      const a = ann('annTWSE', 'TWSE', AT_ANN, 'listingEvents', [A(T)])
      const a2 = {
        ...ann('annTWSE', 'TWSE', LATE, 'listingEvents', [A(T)]),
        observationId: 'obs:annTWSE-refetch',
      }
      return c2RunH({ record: T, obs: [a, qObs('qTWSE', 'TWSE'), a2], market: 'TWSE' })
    }
  )

  // ---- positive: output lineage + no input mutation (event, quote, context) ----
  probe(
    'P1',
    'R7-positive',
    'ACCEPT',
    'H1-control: output evidenceRefs/statusAsOf/core exact; event, quote and context untouched',
    () =>
      c2RunH({
        record: T,
        obs: h1obs(ON),
        market: 'TPEx',
        eventRefs: [0, 2, 3],
        full: true,
        check: ({ out, before, after, obs, event, quote, deadline }) => {
          const want = [refOf(obs[0]), refOf(obs[2]), refOf(obs[3]), refOf(obs[1])]
          const strip = (o) =>
            Object.fromEntries(
              Object.entries(o).filter(
                ([k]) => !['status', 'statusAsOf', 'evidenceRefs', ...HELPER].includes(k)
              )
            )
          if (before !== after) throw new Error('MUTATED')
          if (
            out.status !== 'effective' ||
            out.statusAsOf !== deadline ||
            JSON.stringify(out.evidenceRefs) !== JSON.stringify(want)
          )
            throw new Error('OUTPUT')
          if (
            JSON.stringify(strip(out)) !== JSON.stringify(strip(event)) ||
            JSON.stringify(strip(out)) !== JSON.stringify(core(T))
          )
            throw new Error('CORE')
          void quote
        },
      }).status
  )

  // ---- nested null value ref (validateValue allows value=null + source_not_acquired + evidenceRef=null) ----
  probe(
    'NV-control',
    'R7-control',
    'ACCEPT',
    'cash dividend with an extra auxiliary value null/source_not_acquired/ref null',
    () => {
      const b = obsDef('ann-div', `${hostOf('TWSE')}/synthetic/ann-div`, AT_ANN, {
        families: ['corporateActions'],
        body: { total: 1 },
      })
      const r0 = divWith(b.sha)
      const r = {
        ...r0,
        values: [
          ...r0.values,
          {
            name: 'stock_dividend_per_share',
            value: null,
            unit: 'shares/share',
            basis: 'synthetic',
            evidenceRef: null,
            missingReason: 'source_not_acquired',
          },
        ],
      }
      b.records = [{ family: 'corporateActions', market: 'TWSE', record: A(r) }]
      return c2RunH({
        family: 'corporateActions',
        record: r,
        obs: [b, qObs('q-TWSE', 'TWSE')],
        market: 'TWSE',
      })
    }
  )

  probe(
    'NV-extra-control',
    'R7-control',
    'ACCEPT',
    'NV-control plus an uncited on-time raw in context',
    () => {
      const b = obsDef('ann-div', `${hostOf('TWSE')}/synthetic/ann-div`, AT_ANN, {
        families: ['corporateActions'],
        body: { total: 1 },
      })
      const r0 = divWith(b.sha)
      const r = {
        ...r0,
        values: [
          ...r0.values,
          {
            name: 'stock_dividend_per_share',
            value: null,
            unit: 'shares/share',
            basis: 'synthetic',
            evidenceRef: null,
            missingReason: 'source_not_acquired',
          },
        ],
      }
      b.records = [{ family: 'corporateActions', market: 'TWSE', record: A(r) }]
      return c2RunH({
        family: 'corporateActions',
        record: r,
        obs: [b, qObs('q-TWSE', 'TWSE'), qObs('qX', 'TPEx', AT_Q, 'twsec:other')],
        market: 'TWSE',
      })
    }
  )

  // ======================= R8 additions (Claude, independent of the tracked test) =======================
  // Class: a CONNECTED raw whose own acquisition evidence is not credible. Admission rejects every one of these
  // (RAW_ADMISSION per-rawRef loop); question = does applyC2 (validateFactContext + connected time gate) too?
  // Oracle: contract 182d §3 line 65 "可信 acquiredAt 不晚於 consumer 截止"; line 80 collector-receipt = 抓取當時留下的
  // URL/params、HTTP status、body hash、取得時刻; Date header 不能單獨當時間權威; unknown/archive-date-only are not times.
  const repin = (x) => {
    x.trust.observations = x.manifest.rawRefs.map((r) => api.sha256(api.jcs(r)))
    x.trust.collectorReceipts = x.manifest.rawRefs
      .filter((r) => r.acquisitionEvidence.receipt)
      .map((r) => api.sha256(api.jcs(r.acquisitionEvidence.receipt)))
    x.trust.factIndexSha = api.sha256(api.jcs(x.factIndex))
  }
  const mutRaw =
    (k, f, { keepCollector = false } = {}) =>
    (x) => {
      const before = keepCollector ? [...x.trust.collectorReceipts] : null
      f(x.manifest.rawRefs[k], x.factIndex.observations[k], x)
      repin(x)
      if (keepCollector) x.trust.collectorReceipts = before
    }
  const M = {
    receiptLate: (r) => {
      r.acquisitionEvidence.receipt.acquiredAt = LATE
    },
    unknownKind: (r) => {
      r.acquisitionEvidence = {
        kind: 'unknown',
        reason: 'synthetic: acquisition time not evidenced',
      }
    },
    archiveDateOnly: (r) => {
      r.acquisitionEvidence = {
        kind: 'archive-date-only',
        acquiredOn: '2026-10-16',
        source: 'synthetic',
        reason: 'synthetic',
        acquiredOnLabel: api.dateLabel('2026-10-16'),
      }
    },
    http: (r, p) => {
      const u = r.exactUrl.replace('https://', 'http://')
      r.exactUrl = u
      p.exactUrl = u
      r.acquisitionEvidence.receipt.exactUrl = u
    },
    receiptSha: (r) => {
      r.acquisitionEvidence.receipt.bodySha256 = 'f'.repeat(64)
    },
    receiptUrl: (r) => {
      r.acquisitionEvidence.receipt.exactUrl = 'https://www.twse.com.tw/synthetic/other-page'
    },
    receiptHttp500: (r) => {
      r.acquisitionEvidence.receipt.httpStatus = 500
    },
    paramsMismatch: (r) => {
      r.requestParams = { date: '20261016' }
      r.acquisitionEvidence.receipt.requestParams = { date: '20261016' }
    },
  }
  // c2RunH variant with a post-assembly hook (lets the caller hand applyC2 an honest-looking quote/event receipt)
  function c2RunP({ post, ...args }) {
    if (!post) return c2RunH(args)
    const origApply = api.applyC2
    let captured = null
    const fake = {
      ...api,
      applyC2: (e, q, d, c) => {
        post(e, q, c)
        captured = origApply(e, q, d, c)
        return captured
      },
    }
    return c2RunWith(fake, args)
  }
  // identical body to c2RunH but parameterised on the api object (only used by c2RunP)
  function c2RunWith(
    A2,
    {
      family = 'listingEvents',
      record,
      obs,
      annIdx = 0,
      qIdx = 1,
      market,
      eventRefs,
      eventOver = {},
      deadline = DEADLINE,
      full = false,
      nullAt = [],
      hook,
    }
  ) {
    const x = seal({
      obs,
      totalObs: obs[annIdx],
      shards: { [family]: [] },
      coverage: [],
      requiredScopes: [],
    })
    if (hook) hook(x)
    const ctx = {
      factIndex: x.factIndex,
      trust: x.trust,
      rawRefs: x.manifest.rawRefs,
      rawBodies: x.rawBodies,
    }
    const a = obs[annIdx],
      q = obs[qIdx]
    const event = {
      ...clone(record),
      status: 'announced',
      statusAsOf: '2026-10-16T14:15:00+08:00',
      evidenceRefs: (eventRefs || [annIdx]).map((i) => refOf(obs[i])),
      market,
      announcementVerified: true,
      acquiredAt: a.at,
      acquisitionEvidence: clone(x.manifest.rawRefs[annIdx].acquisitionEvidence),
      ...eventOver,
    }
    const quote = {
      securityId: record.securityId,
      market,
      sessionDate: record.effectiveDate,
      official: true,
      rowPresent: true,
      acquiredAt: q.at,
      evidenceRef: refOf(q),
      acquisitionEvidence: clone(x.manifest.rawRefs[qIdx].acquisitionEvidence),
    }
    const out = A2.applyC2(event, quote, deadline, ctx)
    return full ? out : out.status
  }
  // honest receipt for raw k, captured before mutation, handed to applyC2 as the quote's own evidence
  const honestReceipt = (o) => ({
    kind: 'collector-receipt',
    receipt: {
      exactUrl: o.url,
      requestParams: Object.fromEntries(new URL(o.url).searchParams),
      httpStatus: 200,
      bodySha256: o.sha,
      acquiredAt: o.at,
    },
  })

  // admission twin builder: honest Z1-adm-control release, then the same per-raw mutation, every pin recomputed
  function admWith(k, f, { keepCollector = false } = {}) {
    const o = h1obs(ON)
    const row = {
      ...T,
      evidenceRefs: [refOf(o[0]), refOf(o[2]), refOf(o[3]), refOf(o[1])],
      status: 'effective',
      statusAsOf: DEADLINE,
    }
    const x = seal({
      obs: o,
      totalObs: o[0],
      shards: { listingEvents: [row] },
      coverage: [cov('TPEx', 'listingEvents', FROM, THRU, [refOf(o[0])])],
      requiredScopes: [scope('TPEx', 'listingEvents', FROM, THRU)],
      manifest: { createdAt: DEADLINE, validFrom: DEADLINE, publishedAt: DEADLINE },
      work: { startedAt: DEADLINE },
      now: '2026-10-16T15:12:00+08:00',
    })
    mutRaw(k, f, { keepCollector })(x)
    x.rawIndexBytes = Buffer.from(api.jcs({ sources: x.manifest.rawRefs }))
    x.trust.rawIndexSha = api.sha256(x.rawIndexBytes)
    x.manifestSha = api.sha256(api.jcs(x.manifest))
    x.trust.manifests = [x.manifestSha]
    x.work.manifestSha = x.manifestSha
    x.work.rawIndexSha = x.trust.rawIndexSha
    return api.validateAdmission(x).productionAdmissionGranted
  }
  const E = (k, f, opt) => () =>
    c2RunH({
      record: T,
      obs: h1obs(ON),
      market: 'TPEx',
      eventRefs: [0, 2, 3],
      hook: mutRaw(k, f, opt),
    })
  probe(
    'E0-control',
    'R8-control',
    'ACCEPT',
    'Z0-control via mutRaw with identity mutation (repin path itself is honest)',
    E(3, () => {})
  )
  probe('E0-adm-control', 'R8-control', 'ACCEPT', 'admWith identity mutation', () =>
    admWith(3, () => {})
  )
  for (const [name, f, keep] of [
    ['receiptLate', M.receiptLate],
    ['unknownKind', M.unknownKind],
    ['archiveDateOnly', M.archiveDateOnly],
    ['receiptSha', M.receiptSha],
    ['receiptUrl', M.receiptUrl],
    ['receiptHttp500', M.receiptHttp500],
    ['http', M.http],
    ['paramsMismatch', M.paramsMismatch],
    ['collectorUnpinned', () => {}, true],
  ]) {
    probe(
      `E-${name}`,
      'R8-raw-evidence',
      name === 'collectorUnpinned' ? 'ACCEPT' : 'REJECT',
      `destination ann raw (connected, k=3): ${name}; rawRef.acquiredAt stays on-time and is pinned`,
      E(3, f, { keepCollector: keep && true })
    )
    probe(
      `E-${name}-adm`,
      'R8-oracle',
      name === 'collectorUnpinned' ? 'ACCEPT' : 'REJECT',
      `admission twin of E-${name}`,
      () => admWith(3, f, { keepCollector: keep && true })
    )
  }
  // collectorUnpinned: trust.collectorReceipts must NOT contain raw 3's receipt — build it explicitly
  probe(
    'E-collectorUnpinned2',
    'R8-raw-evidence',
    'REJECT',
    'raw 3 receipt removed from trust.collectorReceipts (owner did not approve that collector receipt)',
    () =>
      c2RunH({
        record: T,
        obs: h1obs(ON),
        market: 'TPEx',
        eventRefs: [0, 2, 3],
        hook: (x) => {
          repin(x)
          const s = api.sha256(api.jcs(x.manifest.rawRefs[3].acquisitionEvidence.receipt))
          x.trust.collectorReceipts = x.trust.collectorReceipts.filter((h) => h !== s)
        },
      })
  )
  probe('E-collectorUnpinned2-adm', 'R8-oracle', 'REJECT', 'admission twin', () => {
    const o = h1obs(ON)
    const row = {
      ...T,
      evidenceRefs: [refOf(o[0]), refOf(o[2]), refOf(o[3]), refOf(o[1])],
      status: 'effective',
      statusAsOf: DEADLINE,
    }
    const x = seal({
      obs: o,
      totalObs: o[0],
      shards: { listingEvents: [row] },
      coverage: [cov('TPEx', 'listingEvents', FROM, THRU, [refOf(o[0])])],
      requiredScopes: [scope('TPEx', 'listingEvents', FROM, THRU)],
      manifest: { createdAt: DEADLINE, validFrom: DEADLINE, publishedAt: DEADLINE },
      work: { startedAt: DEADLINE },
      now: '2026-10-16T15:12:00+08:00',
    })
    const s = api.sha256(api.jcs(x.manifest.rawRefs[3].acquisitionEvidence.receipt))
    x.trust.collectorReceipts = x.trust.collectorReceipts.filter((h) => h !== s)
    return api.validateAdmission(x).productionAdmissionGranted
  })
  // quote raw itself: its own receipt says 10-17; the caller hands applyC2 an honest-looking receipt as quote.acquisitionEvidence
  probe(
    'EQ-receiptLate',
    'R8-raw-evidence',
    'REJECT',
    'quote raw (k=1) own receipt 10-17, quote param carries fabricated on-time receipt',
    () => {
      const o = h1obs(ON)
      return c2RunP({
        record: T,
        obs: o,
        market: 'TPEx',
        eventRefs: [0, 2, 3],
        hook: mutRaw(1, M.receiptLate),
        post: (e, q) => {
          q.acquisitionEvidence = honestReceipt(o[1])
        },
      })
    }
  )
  probe(
    'EQ-unknownKind',
    'R8-raw-evidence',
    'REJECT',
    'quote raw (k=1) acquisitionEvidence unknown; quote param carries fabricated receipt',
    () => {
      const o = h1obs(ON)
      return c2RunP({
        record: T,
        obs: o,
        market: 'TPEx',
        eventRefs: [0, 2, 3],
        hook: mutRaw(1, M.unknownKind),
        post: (e, q) => {
          q.acquisitionEvidence = honestReceipt(o[1])
        },
      })
    }
  )
  probe(
    'EQ-control',
    'R8-control',
    'ACCEPT',
    'same c2RunP path, no mutation, quote param = honest receipt',
    () => {
      const o = h1obs(ON)
      return c2RunP({
        record: T,
        obs: o,
        market: 'TPEx',
        eventRefs: [0, 2, 3],
        hook: mutRaw(1, () => {}),
        post: (e, q) => {
          q.acquisitionEvidence = honestReceipt(o[1])
        },
      })
    }
  )
  // event's own (first) announcement raw: rawRef receipt late, event param carries an on-time receipt
  probe(
    'EA-receiptLate',
    'R8-raw-evidence',
    'REJECT',
    'origin ann raw (k=0) own receipt 10-17; event.acquisitionEvidence = on-time receipt',
    () => {
      const o = h1obs(ON)
      return c2RunP({
        record: T,
        obs: o,
        market: 'TPEx',
        eventRefs: [0, 2, 3],
        hook: mutRaw(0, M.receiptLate),
        post: (e) => {
          e.acquisitionEvidence = honestReceipt(o[0])
        },
      })
    }
  )
  // uncited raw with a bad receipt must NOT matter (scope control, like H5-control)
  probe(
    'E-uncited-control',
    'R8-control',
    'ACCEPT',
    'uncited extra raw (k=4) with late receipt; connected raws honest',
    () => {
      const o = [...h1obs(ON), qObs('qX', 'TPEx', AT_Q, 'twsec:other')]
      return c2RunH({
        record: T,
        obs: o,
        market: 'TPEx',
        eventRefs: [0, 2, 3],
        hook: mutRaw(4, M.receiptLate),
      })
    }
  )

  probe(
    'E-collectorListString',
    'R9-approval-type',
    'REJECT',
    'approval set must be an array, not a string containing the same hashes',
    () =>
      c2RunH({
        record: T,
        obs: h1obs(ON),
        market: 'TPEx',
        eventRefs: [0, 2, 3],
        hook: (x) => {
          x.trust.collectorReceipts = x.trust.collectorReceipts.join(',')
        },
      })
  )
  probe(
    'E-collectorListString-adm',
    'R9-approval-type',
    'REJECT',
    'same approval container type check at admission',
    () => {
      const x = pack()
      x.trust.collectorReceipts = x.trust.collectorReceipts.join(',')
      return api.validateAdmission(x)
    }
  )
  probe(
    'E-receiptParamsOnly',
    'R9-receipt',
    'REJECT',
    'only actual receipt params disagree with raw request URL/params',
    E(3, (r) => {
      r.acquisitionEvidence.receipt.requestParams = { synthetic: 'not-the-request' }
    })
  )
  assertVerdict(
    results
      .filter((r) => !r.expect.startsWith('INFO'))
      .map((r) => r.id)
      .sort()
  ).toEqual(Object.keys(expectedVerdicts).sort())
  writeFileSync(
    join(evidence, 'claude-r8-corpus.json'),
    api.jcs(api.parseJson(JSON.stringify(results)))
  )
})

it('binds caller acquisition evidence to the actual raw observation', () => {
  const results = []
  for (const key of ['event', 'quote']) {
    const x = c2()
    expect(api.applyC2(x.event, x.quote, x.deadline, x.context).status).toBe('effective')
    x[key].acquisitionEvidence.receipt.exactUrl = 'https://www.twse.com.tw/synthetic-unrelated'
    expect(() => api.applyC2(x.event, x.quote, x.deadline, x.context)).toThrow(/^C2_FACT$/)
    results.push({ field: key, control: 'PASS', original: 'REJECT:C2_FACT' })
  }
  writeFileSync(join(evidence, 'caller-raw-acquisition-binding.json'), api.jcs(results))
})

it('pins the actual original archive manifest bytes before accepting its provenance', () => {
  const source = input.index.sources.find(
    (s) => s.acquisitionEvidence.kind === 'archived-manifest-row'
  )
  expect(() => api.verifyProvenance(source, input.originalManifest)).not.toThrow()
  expect(() => api.verifyProvenance(source, input.originalManifest + '\n')).toThrow(
    /^PROVENANCE_PIN$/
  )
  writeFileSync(
    join(evidence, 'original-manifest-pin.json'),
    api.jcs({
      control: 'PASS',
      original: 'REJECT:PROVENANCE_PIN',
      originalSha256: api.sha256(input.originalManifest),
    })
  )
})

it('pins reviewed contract content even when actual and reference drift together', () => {
  const approved = readFileSync(
    join(REPO_ROOT, 'docs/specs/2026-10-29-shared-tw-refdata-contract.md')
  )
  expect(input.inputHashes.contract).toBe(api.REVIEWED_CONTRACT_SHA256)
  expect(() => api.verifyContractBytes(approved, approved)).not.toThrow()
  const changed = Buffer.concat([approved, Buffer.from('\n')])
  expect(() => api.verifyContractBytes(changed, changed)).toThrow(/^CONTRACT_PIN$/)
  writeFileSync(
    join(evidence, 'reviewed-contract-content.json'),
    api.jcs({
      control: 'PASS',
      original: 'REJECT:CONTRACT_PIN',
      approvedSha256: api.sha256(approved),
    })
  )
})

it('verifies archived-manifest C2 evidence using pinned original bytes', () => {
  // Acquisition-only synthetic normalization fixture: no real event/trade claim.
  // Original body/URL/params/clock are real fixed inputs; event and quote facts are synthetic.
  const observation = api
    .replayFacts(freshInput())
    .observations.find(
      (o) => o.acquisitionEvidence.kind === 'archived-manifest-row' && o.acquiredAt !== null
    )
  const rawKeys = [
    'observationId',
    'exactUrl',
    'requestParams',
    'acquiredAt',
    'declaredPublishedAt',
    'bodySha256',
    'bodyBytes',
    'locator',
    'sourceOwner',
    'evidenceClass',
    'acquisitionEvidence',
  ]
  const raw = Object.fromEntries(rawKeys.map((k) => [k, copy(observation[k])]))
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(raw.acquiredAt))
  const ref = {
    path: `raw/${raw.bodySha256}.body`,
    bodySha256: raw.bodySha256,
    locator: 'synthetic-normalization-only',
  }
  const row = {
    eventId: 'synthetic:archive-acquisition',
    securityId: 'twsec:synthetic-archive',
    kind: 'market_transfer',
    announcedAt: '2000-01-01T00:00:00+08:00',
    effectiveDate: date,
    validTo: null,
    fromMarket: 'TPEx',
    toMarket: 'TWSE',
    evidenceRefs: [ref],
    status: 'announced',
    statusAsOf: raw.acquiredAt,
  }
  const factIndex = {
    schema: 'tw-refdata-reviewed-facts/v1',
    coverage: [],
    observations: [
      {
        observationId: raw.observationId,
        bodySha256: raw.bodySha256,
        exactUrl: raw.exactUrl,
        acquiredAt: raw.acquiredAt,
        markets: ['TWSE'],
        eventFamilies: ['listingEvents', 'quotes'],
        records: [{ family: 'listingEvents', market: 'TWSE', record: copy(row) }],
        quotes: [{ securityId: row.securityId, market: 'TWSE', sessionDate: date }],
      },
    ],
  }
  const context = {
    factIndex,
    trust: {
      approved: true,
      factIndexSha: api.sha256(api.jcs(factIndex)),
      observations: [api.sha256(api.jcs(raw))],
      collectorReceipts: [],
    },
    rawRefs: [raw],
    rawBodies: { [raw.bodySha256]: input.bodies[`raw/${raw.acquisitionEvidence.row}.gz`] },
    originalManifest: input.originalManifest,
  }
  const event = {
    ...row,
    market: 'TWSE',
    announcementVerified: true,
    acquiredAt: raw.acquiredAt,
    acquisitionEvidence: copy(raw.acquisitionEvidence),
  }
  const quote = {
    securityId: row.securityId,
    market: 'TWSE',
    sessionDate: date,
    official: true,
    rowPresent: true,
    acquiredAt: raw.acquiredAt,
    evidenceRef: ref,
    acquisitionEvidence: copy(raw.acquisitionEvidence),
  }
  expect(api.applyC2(event, quote, raw.acquiredAt, context).status).toBe('effective')
  const wrongCallerTime = `${date}T00:00:00+08:00`
  expect(wrongCallerTime).not.toBe(raw.acquiredAt)
  expect(() =>
    api.applyC2({ ...event, acquiredAt: wrongCallerTime }, quote, raw.acquiredAt, context)
  ).toThrow(/^C2_FACT$/)
  expect(() =>
    api.applyC2(event, { ...quote, acquiredAt: wrongCallerTime }, raw.acquiredAt, context)
  ).toThrow(/^C2_FACT$/)
  context.originalManifest += '\n'
  expect(() => api.applyC2(event, quote, raw.acquiredAt, context)).toThrow(/^C2_FACT$/)
  delete context.originalManifest
  expect(() => api.applyC2(event, quote, raw.acquiredAt, context)).toThrow(/^C2_FACT$/)
  writeFileSync(
    join(evidence, 'archive-c2-evidence.json'),
    api.jcs({
      methodology: 'synthetic normalized event/quote, real archived acquisition provenance only',
      control: 'PASS',
      changedOrMissingOriginal: 'REJECT:C2_FACT',
    })
  )
})

it('protects CLI contract wiring against drift, skipped validation and a moving HEAD reference', async () => {
  const root = join(evidence, 'contract-input-root')
  mkdirSync(join(root, 'docs/specs'), { recursive: true })
  mkdirSync(join(root, 'config'), { recursive: true })
  cpSync(
    join(REPO_ROOT, 'docs/specs/shared-refdata-v1'),
    join(root, 'docs/specs/shared-refdata-v1'),
    { recursive: true }
  )
  cpSync(join(REPO_ROOT, 'config/market-calendar'), join(root, 'config/market-calendar'), {
    recursive: true,
  })
  const specPath = 'docs/specs/2026-10-29-shared-tw-refdata-contract.md'
  const approved = readFileSync(join(REPO_ROOT, specPath))
  const drift = Buffer.concat([approved, Buffer.from('\n# synthetic unapproved contract\n')])
  writeFileSync(join(root, specPath), approved)
  const git = (cwd, args, inputBytes) => {
    const p = spawnSync('git', args, { cwd, input: inputBytes })
    if (p.status !== 0) throw new Error(`fixture git failed: ${args.join(' ')}: ${p.stderr}`)
    return p.stdout
  }
  git(root, ['init', '-q', '--initial-branch=synthetic-refdata'])
  // Native object fixture only; selected immutable original objects, no network or full checkout.
  const copied = new Set()
  const object = (type, oid) => {
    if (copied.has(oid)) return
    const bytes = git(REPO_ROOT, ['cat-file', type, oid])
    const actual = git(root, ['hash-object', '--literally', '-w', '-t', type, '--stdin'], bytes)
      .toString()
      .trim()
    expect(actual).toBe(oid)
    copied.add(oid)
  }
  const copyPath = (revision, path) => {
    object('commit', revision)
    let tree = git(REPO_ROOT, ['cat-file', 'commit', revision])
      .toString()
      .split('\n')[0]
      .split(' ')[1]
    const parts = path.split('/')
    for (let i = 0; i < parts.length; i++) {
      object('tree', tree)
      const entry = git(REPO_ROOT, ['ls-tree', '-z', tree, '--', parts[i]])
        .toString()
        .split('\0')[0]
      const [metadata, name] = entry.split('\t'),
        [, type, oid] = metadata.split(' ')
      expect(name).toBe(parts[i])
      if (i === parts.length - 1) object(type, oid)
      else tree = oid
    }
  }
  copyPath(
    '3da9aa4974275320ad9882ed7465f38755be3240',
    'tests/fixtures/corporate-actions/twse/MANIFEST.md'
  )
  copyPath('9876d2f8e1fc4f829f526785169d4949ab03bad6', specPath)
  const blob = git(root, ['hash-object', '-w', '--stdin'], drift).toString().trim()
  const filename = specPath.split('/').at(-1)
  const specs = git(root, ['mktree'], Buffer.from(`100644 blob ${blob}\t${filename}\n`))
    .toString()
    .trim()
  const docs = git(root, ['mktree'], Buffer.from(`040000 tree ${specs}\tspecs\n`))
    .toString()
    .trim()
  const tree = git(root, ['mktree'], Buffer.from(`040000 tree ${docs}\tdocs\n`))
    .toString()
    .trim()
  const fakeHead = git(root, [
    '-c',
    'commit.gpgSign=false',
    '-c',
    'user.name=Synthetic Refdata Test',
    '-c',
    'user.email=synthetic@example.invalid',
    'commit-tree',
    tree,
    '-m',
    'Synthetic unapproved contract reference',
  ])
    .toString()
    .trim()
  git(root, ['update-ref', 'refs/heads/synthetic-refdata', fakeHead])
  // Approved working input with an unapproved HEAD document must still use the frozen reference.
  expect(loadInputs('docs/specs/shared-refdata-v1', root).inputHashes.contract).toBe(
    api.REVIEWED_CONTRACT_SHA256
  )
  writeFileSync(join(root, specPath), drift)
  expect(() => loadInputs('docs/specs/shared-refdata-v1', root)).toThrow(/^CONTRACT_PIN$/)
  const text = readFileSync(join(REPO_ROOT, 'scripts/replay-shared-tw-refdata.mjs'), 'utf8')
    .replace(
      "'./lib/shared-tw-refdata.mjs'",
      JSON.stringify(pathToFileURL(join(REPO_ROOT, 'scripts/lib/shared-tw-refdata.mjs')).href)
    )
    .replace(
      "'./lib/market-calendar-source.mjs'",
      JSON.stringify(pathToFileURL(join(REPO_ROOT, 'scripts/lib/market-calendar-source.mjs')).href)
    )
  const skipped = text.replace(
    '  verifyContractBytes(contractBytes, reviewedContract)',
    '  /* deliberate contract-call removal */'
  )
  expect(skipped).not.toBe(text)
  const skipPath = join(evidence, 'cli-contract-skip.mjs')
  writeFileSync(skipPath, skipped)
  const skip = await import(pathToFileURL(skipPath).href)
  expect(() => skip.loadInputs('docs/specs/shared-refdata-v1', root)).not.toThrow()
  expect(() =>
    expect(() => skip.loadInputs('docs/specs/shared-refdata-v1', root)).toThrow(/^CONTRACT_PIN$/)
  ).toThrow()
  writeFileSync(join(root, specPath), approved)
  const moved = text.replace(
    '9876d2f8e1fc4f829f526785169d4949ab03bad6:docs/specs/2026-10-29-shared-tw-refdata-contract.md',
    'HEAD:docs/specs/2026-10-29-shared-tw-refdata-contract.md'
  )
  expect(moved).not.toBe(text)
  const movePath = join(evidence, 'cli-contract-head.mjs')
  writeFileSync(movePath, moved)
  const move = await import(pathToFileURL(movePath).href)
  expect(() => move.loadInputs('docs/specs/shared-refdata-v1', root)).toThrow(/^CONTRACT_PIN$/)
  expect(() =>
    expect(() => move.loadInputs('docs/specs/shared-refdata-v1', root)).not.toThrow()
  ).toThrow()
  writeFileSync(
    join(evidence, 'cli-contract-wiring.json'),
    api.jcs({
      control: 'PASS',
      drift: 'REJECT:CONTRACT_PIN',
      removedCall: 'NEGATIVE_ASSERTION_RED',
      movingHead: 'CONTROL_ASSERTION_RED',
      methodology:
        'real imported loader with explicit input root; minimal native Git object fixture, not full checkout/main/CI',
      skippedSha: api.sha256(skipped),
      movedSha: api.sha256(moved),
    })
  )
}, 60000)

// Step2 append-only regression: adding the diagnostic adapter must not change
// the original step1 candidate, its signed rules version or its immutable bytes.
describe('step2 leaves step1 bytes intact', () => {
  it('exports separate version and refuses a bundle that approves itself', () => {
    expect(api.RULES_VERSION).toBe('tw-refdata-offline/v1.1-step1')
    expect(api.STEP2_RULES_VERSION).toBe('tw-refdata-offline/v2-diagnostic')
    expect(() =>
      api.verifyStep2Bundle({ schema: 'tw-refdata-offline-evidence-bundle/v2', files: {} }, {})
    ).toThrow('STEP2_REVIEW_PIN')
    // Step1 was pinned on the 2021–2026 annual archive. Later official years extend that archive,
    // so the pin replays the original years and the live build may differ in the schedule only
    // (candidate.json and receipt.json carry its hash).
    const signed = freshInput()
    signed.annual = {
      years: signed.annual.years.filter((year) => year <= 2026),
      records: signed.annual.records.filter((row) => row.date <= '2026-12-31'),
      sources: signed.annual.sources.filter((source) => Number(source.id.slice(-4)) <= 2026),
    }
    const a = api.buildCandidate(
      api.replayFacts(signed),
      { ...input.inputHashes, annual: api.sha256(JSON.stringify(signed.annual)) },
      'b'.repeat(40),
      input.stored
    )
    expect(api.sha256(a['candidate.json'])).toBe(
      '70cc0fc773109b7adea74ddb840534cd1f5a9e2a5465a90cc8316bba0f47cb7c'
    )
    const live = api.buildCandidate(
      api.replayFacts(freshInput()),
      input.inputHashes,
      'b'.repeat(40),
      input.stored
    )
    expect(Object.keys(live).sort()).toEqual(Object.keys(a).sort())
    expect(Object.keys(a).filter((path) => !live[path].equals(a[path])).sort()).toEqual([
      'candidate.json',
      'receipt.json',
      'shards/annual-schedule.json',
    ])
  })
})

// A self-labelled synthetic index is not an approval in the default mode.
it('synthetic step2 pins require an explicit library opt-in', () => {
  const index = { schema: 'tw-refdata-offline-evidence-bundle/v2', synthetic: true, files: {} }
  expect(() => api.verifyStep2Bundle(index, {})).toThrow('STEP2_REVIEW_PIN')
  expect(() => api.verifyStep2Bundle(index, {}, { synthetic: true })).not.toThrow()
  expect(() =>
    api.verifyStep2Bundle({ ...index, synthetic: false }, {}, { synthetic: true })
  ).toThrow('STEP2_REVIEW_PIN')
})
