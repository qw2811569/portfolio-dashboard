// @vitest-environment node
import { afterAll, describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  cpSync,
  symlinkSync,
  existsSync,
} from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import * as api from '../../scripts/lib/shared-tw-refdata.mjs'
import { parseAnnualSource } from '../../scripts/lib/market-calendar-source.mjs'
import {
  loadStep2Inputs,
  buildStep2Files,
  writeCandidate,
  REPO_ROOT,
} from '../../scripts/replay-shared-tw-refdata.mjs'

const evidenceRoot = join(REPO_ROOT, '.tmp/shared-refdata-step2')
mkdirSync(evidenceRoot, { recursive: true })
const evidence = mkdtempSync(join(evidenceRoot, `tests-${process.pid}-`))
const cleanup = () => rmSync(evidence, { recursive: true, force: true })
// Assertion failures still run afterAll; process exit also covers setup failures.
process.once('exit', cleanup)
afterAll(() => {
  cleanup()
  process.removeListener('exit', cleanup)
})
const digest = (x) => createHash('sha256').update(x).digest('hex')
const clock = (at) => ({
  observedAt: at,
  ok: true,
  synchronized: 'yes',
  authority: 'chronyd/metadata.google.internal',
  referenceId: 'A9FEA9FE',
  leap: 'Normal',
  offsetSeconds: 0,
  rootUncertaintySeconds: 0.001,
  referenceAgeSeconds: 10,
})
function receipt(body, at = '2026-10-27T16:00:00+08:00') {
  return {
    acquiredAt: at,
    bodyReceivedAt: at,
    requestStartedAt: at,
    timeTrust: 'qualified_local_clock_observation_only',
    clockBefore: clock(at),
    clockAfter: clock(at),
    wallVsMonotonicDriftMs: 0,
    bodySha256: digest(body),
    bodyBytes: body.length,
    headers: { date: null, age: null },
  }
}
const roles = {
  TWSE: {
    annual: 'S1-TWSE',
    trading: 'S5-TWSE',
    historical: 'S6-TWSE',
    announcements: 'S2-TWSE',
    finality: 'S7-TWSE',
  },
  TPEx: {
    annual: 'S1',
    trading: 'S5',
    historical: 'S6-TPEx',
    announcements: 'S2',
    finality: 'S7-TPEx',
  },
}
function fixture({
  target = '2026-10-27',
  dates = ['2026-10-27', '2026-10-26'],
  state = 'complete',
} = {}) {
  // This entire package is SYNTHETIC, including verifier, clock and source policy.
  const pins = Object.fromEntries(
    ['contract', 'rawIndex', 'candidate', 'policy', 'rules'].map((s) => [s, digest(s)])
  )
  const trust = {
    synthetic: true,
    parserRevision: 'synthetic-statement/v2',
    pins,
    documents: {},
    statementPins: {},
    receiptPins: {},
    sourcePolicies: {},
    clockPolicy: {
      maxAbsOffsetSeconds: 0.1,
      maxRootUncertaintySeconds: 0.1,
      maxReferenceAgeSeconds: 3600,
      maxWallVsMonotonicDriftMs: 1000,
    },
    verifierPins: ['SYNTHETIC_P1_VERIFIER'],
    productSchema: 'SYNTHETIC_PRODUCT',
    requiredFields: ['close'],
    universe: ['SYNTHETIC_SECURITY'],
  }
  const add = (name, doc) => {
    const body = Buffer.from(JSON.stringify(doc))
    const path = `synthetic/${name}.json`
    trust.documents[path] = { body, receipt: receipt(body) }
    trust.statementPins[path] = digest(body)
    trust.receiptPins[path] = digest(api.jcs(trust.documents[path].receipt))
    return { path, bodySha256: digest(body) }
  }
  const days = dates.map((date) => {
    const row = { date, payloadSha256: digest(`synthetic-product-${date}`) }
    for (const market of ['TWSE', 'TPEx']) {
      const refs = {}
      for (const [role, sourceId] of Object.entries(roles[market])) {
        trust.sourcePolicies[sourceId] = {
          market,
          roles: [role],
          entryUniverse: ['list-detail-closure'],
        }
        const doc = {
          schema: 'tw-refdata-synthetic-statement/v2',
          synthetic: true,
          market,
          role,
          sourceId,
          date,
          from: '2026-01-01',
          through: '2026-12-31',
          weekendRule: 'saturday_sunday_closed',
          complete: true,
          days: Object.fromEntries(dates.map((d) => [d, 'scheduled_open'])),
          version: 'SYNTHETIC_IMMUTABLE_VERSION',
          generatedAt: '2026-10-27T16:00:00+08:00',
          scope: 'session_events',
          terminal: true,
          fullDayHalt: false,
          partialHalt: false,
          revisionsComplete: true,
          tFinal: `${date}T13:30:00+08:00`,
          entries: ['list-detail-closure'],
          rows: [{ date, market, code: 'SYNTHETIC', close: '1' }],
        }
        const ref = add(`${date}-${market}-${role}`, doc)
        if (role === 'announcements') {
          const detail = add(`${date}-${market}-detail`, { ...doc })
          doc.parts = [{ entry: 'list-detail-closure', ref: detail }]
          // Rewrite only the synthetic fixture before sealing the independent pins.
          trust.documents[ref.path].body = Buffer.from(JSON.stringify(doc))
          ref.bodySha256 = digest(trust.documents[ref.path].body)
          trust.documents[ref.path].receipt = receipt(trust.documents[ref.path].body)
          trust.statementPins[ref.path] = ref.bodySha256
          trust.receiptPins[ref.path] = digest(api.jcs(trust.documents[ref.path].receipt))
        }
        if (role === 'annual') refs.annualRef = ref
        if (role === 'finality') refs.finalityRef = ref
        if (role === 'announcements') refs.announcementRef = ref
        if (role === (date === target ? 'trading' : 'historical')) refs.tradingRef = ref
      }
      row[market] = refs
    }
    row.certificateRef = add(`${date}-certificate`, {
      synthetic: true,
      consumer: 'P1',
      verifierRevision: 'SYNTHETIC_P1_VERIFIER',
      date,
      payloadSha256: row.payloadSha256,
      payloadSchema: trust.productSchema,
      requiredFields: trust.requiredFields,
      universe: trust.universe,
      state,
      reason: state === 'complete' ? null : 'SYNTHETIC_EXPLICIT_REASON',
      verifiedAt: '2026-10-27T16:00:00+08:00',
    })
    return row
  })
  const work = {
    targetDate: target,
    lowerBound: dates.at(-1),
    axis: 'N',
    phase: 'postclose',
    dataDeadline: '2026-10-27T18:00:00+08:00',
    jobStartedAt: '2026-10-27T18:00:00+08:00',
    retryUntil: '2026-10-27T23:10:00+08:00',
    pins,
    days,
    today: days[0],
  }
  return { work, trust }
}
function change(f, ref, edit) {
  const item = f.trust.documents[ref.path]
  const doc = JSON.parse(item.body)
  edit(doc, item.receipt)
  item.body = Buffer.from(JSON.stringify(doc))
  ref.bodySha256 = digest(item.body)
  item.receipt.bodySha256 = ref.bodySha256
  item.receipt.bodyBytes = item.body.length
  f.trust.statementPins[ref.path] = ref.bodySha256
  f.trust.receiptPins[ref.path] = digest(api.jcs(item.receipt))
}
const select = (f) => api.selectCompletedEvidence(f.work, f.trust)
function paired(name, edit, reason, market = 'TWSE') {
  it(name, () => {
    expect(select(fixture()).selected).toBe('2026-10-27')
    const f = fixture()
    edit(f, f.work.days[0][market])
    const actual = select(f)
    expect(actual.selected).toBeNull()
    expect(actual.status).toBe('blocked')
    if (reason) expect(actual.trace[0][market].reason).toBe(reason)
    writeFileSync(
      join(evidence, `${name.replace(/[^a-z0-9]/giu, '_')}.json`),
      JSON.stringify({ synthetic: true, expected: { selected: null, reason }, actual })
    )
  })
}

describe('step2 completed adapter: synthetic independent expected outcomes', () => {
  it('complete is selected and both consumers remain pending', () => {
    const r = select(fixture())
    expect(r.selected).toBe('2026-10-27')
    expect(r.reason).toBe('SYNTHETIC_CONDITIONAL_ONLY')
    expect(r.P3).toEqual({ status: 'pending_consumer_certificate', selected: null })
    expect(r.P4).toEqual(r.P3)
  })
  it.each(['missing', 'unknown', 'invalid'])(
    'certificate state %s keeps its own meaning',
    (state) => {
      const f = fixture({ state })
      change(f, f.work.days[1].certificateRef, (c) => {
        c.state = 'complete'
        c.reason = null
      })
      const r = select(f)
      expect(r.selected).toBe(state === 'missing' ? '2026-10-26' : null)
      expect(r.status).toBe(state === 'missing' ? 'selected' : 'blocked')
      if (state !== 'missing')
        expect(r.reason).toBe(state === 'invalid' ? 'CERTIFICATE_INVALID' : 'CERTIFICATE_UNKNOWN')
    }
  )
  it('absent certificate is unknown, never false', () => {
    const f = fixture()
    delete f.work.days[0].certificateRef
    expect(select(f).reason).toBe('CERTIFICATE_UNKNOWN')
    expect(select(f).trace[0].certificate.state).toBe('unknown')
  })
  for (const market of ['TWSE', 'TPEx']) {
    for (const field of ['annualRef', 'tradingRef', 'announcementRef', 'finalityRef']) {
      paired(
        `missing ${market} ${field}`,
        (_f, refs) => {
          delete refs[field]
        },
        'EVIDENCE_UNKNOWN',
        market
      )
      paired(
        `swapped ${market} ${field}`,
        (f, refs) => {
          refs[field] = f.work.days[0][market === 'TWSE' ? 'TPEx' : 'TWSE'][field]
        },
        'SOURCE_MARKET',
        market
      )
    }
    it(`historical S6 ${market} cannot be replaced by latest S5`, () => {
      const f = fixture({ state: 'missing' })
      change(f, f.work.days[1].certificateRef, (c) => {
        c.state = 'complete'
      })
      expect(select(f).selected).toBe('2026-10-26')
      change(f, f.work.days[1][market].tradingRef, (q) => {
        q.sourceId = roles[market].trading
      })
      expect(select(f).selected).toBeNull()
      expect(select(f).trace[1][market].reason).toBe('SOURCE_MARKET')
    })
  }
  paired(
    'publication day complete is not session finality',
    (f, r) =>
      change(f, r.finalityRef, (d) => {
        d.scope = 'publication_date'
        d.terminal = true
      }),
    'SESSION_FINALITY'
  )
  paired(
    'partial halt content is checked',
    (f, r) =>
      change(f, r.finalityRef, (d) => {
        d.partialHalt = true
      }),
    'SESSION_FINALITY'
  )
  paired(
    'missing partial halt statement is not false',
    (f, r) =>
      change(f, r.finalityRef, (d) => {
        delete d.partialHalt
      }),
    'SESSION_FINALITY'
  )
  paired(
    'missing T final',
    (f, r) =>
      change(f, r.finalityRef, (d) => {
        delete d.tFinal
      }),
    'TIME'
  )
  paired(
    'early final marker',
    (f, r) =>
      change(f, r.finalityRef, (d) => {
        d.tFinal = '2026-10-27T13:20:00+08:00'
      }),
    'T_FINAL'
  )
  paired(
    'cross version list',
    (f, r) =>
      change(f, r.announcementRef, (d) => {
        d.version = 'other'
      }),
    'ANNOUNCEMENT_CLOSURE'
  )
  paired(
    'missing full entry universe',
    (f, r) =>
      change(f, r.announcementRef, (d) => {
        d.entries = []
      }),
    'ANNOUNCEMENT_UNIVERSE'
  )
  paired(
    'missing detail page',
    (f, r) =>
      change(f, r.announcementRef, (d) => {
        d.parts[0].ref.path = 'synthetic/absent.json'
      }),
    'EVIDENCE_UNKNOWN'
  )
  paired(
    'late revision remains in closure',
    (f, r) =>
      change(f, r.announcementRef, (d) => {
        d.revisionsComplete = false
      }),
    'ANNOUNCEMENT_CLOSURE'
  )
  paired(
    'clean cache headers cannot prove generation time',
    (f, r) =>
      change(f, r.announcementRef, (d) => {
        delete d.generatedAt
      }),
    'CONTENT_VERSION_UNKNOWN'
  )
  paired(
    'old list before session final',
    (f, r) =>
      change(f, r.announcementRef, (d) => {
        d.generatedAt = '2026-10-27T08:30:00+08:00'
      }),
    'CONTENT_BEFORE_FINAL'
  )
  paired(
    'old detail before session final',
    (f, r) => {
      const detail = JSON.parse(f.trust.documents[r.announcementRef.path].body).parts[0].ref
      change(f, detail, (d) => {
        d.generatedAt = '2026-10-27T08:30:00+08:00'
      })
      change(f, r.announcementRef, (d) => {
        d.parts[0].ref = detail
      })
    },
    'CONTENT_BEFORE_FINAL'
  )
  paired(
    'CDN Age restricts content lower bound',
    (f, r) =>
      change(f, r.announcementRef, (_d, receipt) => {
        receipt.headers = { age: '72000', date: 'Tue, 27 Oct 2026 00:00:00 GMT' }
      }),
    'CONTENT_BEFORE_FINAL'
  )
  paired(
    'negative Age is invalid',
    (f, r) =>
      change(f, r.announcementRef, (_d, receipt) => {
        receipt.headers = { age: '-1', date: 'Tue, 27 Oct 2026 00:00:00 GMT' }
      }),
    'CACHE_AGE'
  )
  paired(
    'date only cannot enter deadline',
    (f, r) =>
      change(f, r.annualRef, (_d, receipt) => {
        receipt.acquiredAt = '2026-10-27'
      }),
    'CLOCK_UNQUALIFIED'
  )
  paired(
    'untrusted clock cannot be washed by import',
    (f, r) =>
      change(f, r.annualRef, (_d, receipt) => {
        receipt.importedAt = '2026-10-27T16:00:00+08:00'
        receipt.clockBefore.ok = false
      }),
    'CLOCK_UNQUALIFIED'
  )
  paired(
    'N receipt cannot fill historical H pin',
    (f) => {
      f.work.axis = 'H'
      f.work.jobStartedAt = '2026-10-26T18:00:00+08:00'
    },
    'DEADLINE'
  )
  for (const close of ['NaN', 'Infinity', '-1', '0', '--', '1e999'])
    paired(
      `reject quote ${close}`,
      (f, r) =>
        change(f, r.tradingRef, (d) => {
          d.rows[0].close = close
        }),
      'QUOTE_VALUE'
    )
  paired(
    'wrong year quote',
    (f, r) =>
      change(f, r.tradingRef, (d) => {
        d.rows[0].date = '2025-10-27'
      }),
    'QUOTE_DATE'
  )
  paired(
    'wrong date quote',
    (f, r) =>
      change(f, r.tradingRef, (d) => {
        d.rows[0].date = '2026-10-26'
      }),
    'QUOTE_DATE'
  )
  paired(
    'duplicate conflicting quote',
    (f, r) =>
      change(f, r.tradingRef, (d) => {
        d.rows.push({ ...d.rows[0], close: '2' })
      }),
    'QUOTE_DUPLICATE'
  )
  it('truncated trace is trace_exhausted, complete bounded trace is no_complete_session', () => {
    const f = fixture({ state: 'missing' })
    expect(select(f).status).toBe('no_complete_session')
    f.work.lowerBound = '2026-10-25'
    expect(select(f).status).toBe('trace_exhausted')
  })
  it('same date with different today refs fails', () => {
    const f = fixture()
    f.work.today = structuredClone(f.work.today)
    f.work.today.TWSE.annualRef.path = 'synthetic/other.json'
    expect(select(f).reason).toBe('TODAY_REFS_MISMATCH')
  })
  it('trace cannot skip unknown date', () => {
    const f = fixture({ state: 'missing' })
    f.work.days[1].date = '2026-10-25'
    expect(select(f).reason).toBe('TRACE_ORDER')
  })
  it('certificate must bind verifier product schema universe fields and payload', () => {
    for (const field of [
      'verifierRevision',
      'payloadSha256',
      'payloadSchema',
      'universe',
      'requiredFields',
      'date',
    ]) {
      const f = fixture()
      change(f, f.work.days[0].certificateRef, (d) => {
        d[field] = field === 'universe' || field === 'requiredFields' ? [] : 'other'
      })
      expect(select(f).reason, field).toBe('CERTIFICATE_INVALID')
    }
  })
  it('synthetic 22 is conditional only and cannot approve real parsers', () => {
    const f = fixture({ target: '2026-10-22', dates: ['2026-10-22'] })
    expect(select(f).selected).toBe('2026-10-22')
    expect(select(f).synthetic).toBe(true)
    f.trust.synthetic = false
    expect(select(f).selected).toBeNull()
    expect(select(f).trace[0].TWSE.reason).toBe('PARSER_UNAPPROVED')
  })
})

// Entirely invented in memory; no archived official response is embedded here.
function syntheticArchive() {
  const files = {}
  const put = (path, value) => {
    files[path] = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))
  }
  const policyPath = 'artifacts/docs/specs/shared-refdata-v1/source-policy-step2.json'
  const sources = [
    ['S1-TWSE', 'TWSE'],
    ['S1', 'TPEx'],
    ['S5-TWSE', 'TWSE'],
    ['S5', 'TPEx'],
    ['S4', 'TWSE'],
    ['S2-TWSE-observation', 'TWSE'],
  ].map(([id, market]) => ({ id, market, url: `https://synthetic.invalid/${id}` }))
  put(policyPath, { synthetic: true, clock: fixture().trust.clockPolicy, sources })
  const at = '2026-10-27T16:00:00+08:00'
  const attempts = {}
  for (const source of sources) {
    let body = { synthetic: true }
    if (source.id === 'S1-TWSE') {
      const data = Array.from({ length: 11 }, (_, i) => [
        `2026-01-${String(i + 1).padStart(2, '0')}`,
        '國慶日',
        '放假',
      ])
      body = {
        synthetic: true,
        stat: 'ok',
        queryYear: 2026,
        date: '20260101',
        title: '115 年市場開休市日期',
        fields: ['日期', '名稱', '說明'],
        total: data.length,
        data,
      }
    } else if (source.id === 'S1') {
      body =
        '<!-- SYNTHETIC: invented parser fixture -->' +
        '<table><tr><td>中華民國115年有價證券櫃檯買賣市場開（休）市日期表</td></tr></table>' +
        '<table><tr><th>紀念節日名稱</th><th>日期</th><th>星期</th><th>說明</th></tr>' +
        '<tr><td>中華民國開國紀念日</td><td>1月1日</td><td>四</td><td>放假</td></tr>' +
        '<tr><td>股票交易系統最後交易日</td><td>2月11日</td><td>三</td>' +
        '<td>2月12日及2月13日市場無交易，僅辦理給付結算。</td></tr></table>'
    } else if (source.id.startsWith('S5')) {
      body = [{ Date: '1151026', synthetic: true }]
    }
    const raw = `capture-${source.id}.body`
    put(`run/${raw}`, body)
    const bytes = files[`run/${raw}`]
    put(`run/capture-${source.id}.receipt.json`, {
      ...receipt(bytes, at),
      synthetic: true,
      raw,
      sourceId: source.id,
      market: source.market,
      exactUrl: source.url,
      policySha256: digest(files[policyPath]),
      encoding: 'identity',
      storedBytes: bytes.length,
      storedSha256: digest(bytes),
      collectorRevisionVerified: false,
      status: source.id.startsWith('S5') ? 'rejected_observation' : 'observation',
      reason: source.id.startsWith('S5') ? 'WRONG_DATE' : null,
      expectedDate: '2026-10-27',
      importedAt: '2026-11-07T00:00:00Z',
    })
    attempts[source.id] = 'observed'
  }
  for (let i = 0; i < 26; i += 1) {
    put(`run/skip-${i}.skip.json`, {
      synthetic: true,
      observedAt: null,
      status: 'skipped',
      reason: 'SOURCE_STOPPED',
    })
    attempts[`skip-${i}`] = 'skipped'
  }
  put('run/state.json', {
    synthetic: true,
    totalRequests: 6,
    attempts,
    totalBytes: Object.entries(files)
      .filter(([p]) => p.endsWith('.body'))
      .reduce((n, [, b]) => n + b.length, 0),
  })
  put('run/n1-terminated.json', {
    synthetic: true,
    totalRequests: 6,
    sourceConclusions: { S5: 'pending_b4_stop', 'S5-TWSE': 'pending_b4_stop' },
  })
  const index = {
    schema: 'tw-refdata-offline-evidence-bundle/v2',
    synthetic: true,
    files: Object.fromEntries(
      Object.entries(files).map(([p, b]) => [p, { sha256: digest(b), bytes: b.length }])
    ),
  }
  return { index, files, synthetic: true, parseAnnual: parseAnnualSource }
}
function withArchive(f, archive = syntheticArchive()) {
  f.trust.archive = archive
  f.trust.parseAnnual = parseAnnualSource
  for (const row of f.work.days)
    for (const market of ['TWSE', 'TPEx']) {
      const path = `run/capture-${roles[market].annual}.body`
      row[market].annualRef = { path, bodySha256: digest(archive.files[path]) }
    }
  return f
}

describe('SYNTHETIC in-memory archive replay and parsed annual branch (always runs in CI)', () => {
  it('six observations exclude all 26 skips and retain original acquisition clocks', () => {
    const archive = syntheticArchive()
    const d = api.replayStep2Archive(archive)
    expect(d.synthetic).toBe(true)
    expect(d.N1).toMatchObject({
      requests: 6,
      observations: 6,
      skipped: 26,
      skipIsObservation: false,
    })
    expect(
      d.observations
        .filter((o) => o.reason === 'WRONG_DATE')
        .map((o) => [o.market, o.sameDateRows, o.qualifiedRows])
    ).toEqual([
      ['TWSE', 0, 0],
      ['TPEx', 0, 0],
    ])
    expect(d.observations.filter((o) => o.annual).map((o) => o.annual.rows.length)).toEqual([11, 4])
    for (const o of d.observations) {
      const r = JSON.parse(archive.files[o.receiptRef.path])
      expect(o.acquiredAt).toBe(r.acquiredAt)
      expect(o.timeTrust).toBe(r.timeTrust)
    }
    expect(d.publisherApproved).toBe(false)
    expect(d.releaseManifest).toBeNull()
  })
  it('unlisted weekdays require session evidence; they are never inferred closed', () => {
    const f = withArchive(fixture())
    const r = select(f)
    expect(r.synthetic).toBe(true)
    expect(r.selected).toBe('2026-10-27')
    expect(r.reason).toBe('SYNTHETIC_CONDITIONAL_ONLY')
    for (const m of ['TWSE', 'TPEx']) expect(r.trace[0][m].state).toBe('confirmed_open')
    expect(r.P3).toEqual({ status: 'pending_consumer_certificate', selected: null })
    expect(r.P4).toEqual(r.P3)
    // The same annual input cannot manufacture missing finality evidence.
    delete f.work.days[0].TWSE.finalityRef
    const negative = select(f)
    expect(negative.selected).toBeNull()
    expect(negative.trace[0].TWSE.reason).toBe('EVIDENCE_UNKNOWN')
    expect(negative.reason).toBe('SYNTHETIC_CONDITIONAL_ONLY')
  })
  it('parsed archive H deadline differs from the same-date N control', () => {
    const f = withArchive(fixture())
    for (const m of ['TWSE', 'TPEx']) delete f.work.days[0][m].finalityRef
    const n = select(f)
    for (const m of ['TWSE', 'TPEx']) expect(n.trace[0][m].reason).toBe('EVIDENCE_UNKNOWN')
    f.work.axis = 'H'
    f.work.dataDeadline = f.work.jobStartedAt = '2026-10-27T15:00:00+08:00'
    const r = select(f)
    expect(r.selected).toBeNull()
    for (const m of ['TWSE', 'TPEx']) expect(r.trace[0][m].reason).toBe('DEADLINE')
    expect(r.reason).toBe('SYNTHETIC_CONDITIONAL_ONLY')
  })
  it('non-synthetic trust must not read a synthetic archive', () => {
    const f = withArchive(fixture({ target: '2026-01-01', dates: ['2026-01-01'] }))
    f.trust.synthetic = false
    const r = select(f)
    for (const m of ['TWSE', 'TPEx']) expect(r.trace[0][m].reason).toBe('STEP2_REVIEW_PIN')
  })
  it('synthetic pin cannot enter the filesystem loader, CLI or file-output builder', () => {
    const archive = syntheticArchive()
    expect(() => api.replayStep2Archive({ ...archive, synthetic: false })).toThrow(
      'STEP2_REVIEW_PIN'
    )
    expect(() => buildStep2Files(archive)).toThrow('STEP2_REVIEW_PIN')
    const dir = join(evidence, 'synthetic-pin')
    writeCandidate(
      dir,
      {
        ...archive.files,
        'step2-evidence-index.json': Buffer.from(JSON.stringify(archive.index)),
      },
      REPO_ROOT,
      true
    )
    expect(() => loadStep2Inputs(dir)).toThrow('STEP2_REVIEW_PIN')
    const child = spawnSync(
      process.execPath,
      [
        'scripts/replay-shared-tw-refdata.mjs',
        '--offline',
        '--inputs',
        dir,
        '--out',
        join(evidence, 'synthetic-cli-output'),
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 }
    )
    expect(child.error).toBeUndefined()
    expect(child.status).toBe(2)
    expect(child.stderr.trim()).toBe('STEP2_REVIEW_PIN')
    expect(existsSync(join(evidence, 'synthetic-cli-output'))).toBe(false)
  })
})

it('an early importedAt cannot wash acquisition after the deadline (paired control)', () => {
  for (const late of [false, true]) {
    const f = fixture()
    change(f, f.work.days[0].TWSE.annualRef, (_d, r) => {
      Object.assign(
        r,
        receipt(
          f.trust.documents[f.work.days[0].TWSE.annualRef.path].body,
          late ? '2026-10-27T19:00:00+08:00' : '2026-10-27T16:00:00+08:00'
        )
      )
      r.importedAt = '2026-10-27T14:00:00+08:00'
    })
    const r = select(f)
    if (late) {
      expect(r.selected).toBeNull()
      expect(r.trace[0].TWSE.reason).toBe('DEADLINE')
    } else expect(r.selected).toBe('2026-10-27')
  }
})

const imported = '.tmp/shared-refdata-step2/g1-import-v2/inputs'
const archiveMissing = !existsSync(join(REPO_ROOT, imported, 'step2-evidence-index.json'))
const archiveSkipReason = 'real G1 immutable closure not supplied; synthetic core tests still run'
if (archiveMissing)
  process.stderr.write(`SKIP real G1 integration (3 tests): ${archiveSkipReason}\n`)
describe.skipIf(archiveMissing)(
  `reviewed real G1 archive offline replay (${archiveMissing ? archiveSkipReason : 'supplied immutable closure'})`,
  () => {
    it('recomputes two WRONG_DATE negatives and keeps six requests and 26 skips', () => {
      const input = loadStep2Inputs(imported)
      const files = buildStep2Files(input)
      const d = JSON.parse(files['diagnostic.json'])
      expect(d.N1).toMatchObject({
        requests: 6,
        skipped: 26,
        skipIsObservation: false,
        sourceConclusions: { S5: 'pending_b4_stop', 'S5-TWSE': 'pending_b4_stop' },
      })
      expect(
        d.observations
          .filter((o) => o.reason === 'WRONG_DATE')
          .map((o) => [o.market, o.qualifiedRows])
      ).toEqual([
        ['TWSE', 0],
        ['TPEx', 0],
      ])
      expect(
        d.observations.filter((o) => o.annual).map((o) => [o.market, o.annual.year, o.timeTrust])
      ).toEqual([
        ['TWSE', 2026, 'qualified_local_clock_observation_only'],
        ['TPEx', 2026, 'qualified_local_clock_observation_only'],
      ])
      // Read original receipt bytes directly, independently of the producer.
      for (const observation of d.observations) {
        const original = JSON.parse(
          readFileSync(join(REPO_ROOT, imported, observation.receiptRef.path), 'utf8')
        )
        expect(observation.acquiredAt, observation.sourceId).toBe(original.acquiredAt)
        expect(observation.timeTrust, observation.sourceId).toBe(original.timeTrust)
      }
      expect(d.releaseManifest).toBeNull()
      expect(d.publisherApproved).toBe(false)
      expect(d.C3).toBe('pending')
      const cases = JSON.parse(files['selection-evidence.json'])
      expect(cases.every((c) => c.status === 'blocked' && c.selected === null)).toBe(true)
      for (const market of ['TWSE', 'TPEx']) {
        expect(cases[0].trace[0][market].reason).toBe('DEADLINE')
        expect(cases[1].trace[0][market].reason).not.toBe('DEADLINE')
      }
      expect(cases[2].trace.map((r) => r.date)).toEqual([
        '2026-10-26(Mon)',
        '2026-10-25(Sun)',
        '2026-10-24(Sat)',
        '2026-10-23(Fri)',
      ])
      expect(cases[2].trace[3].TPEx.state).toBe('unknown')
      expect(cases[3].trace[0].TWSE.reason).toBe('COVERAGE_UNKNOWN')
      expect(cases[4].trace[0].TPEx.reason).toBe('COVERAGE_UNKNOWN')
      writeFileSync(join(evidence, 'real-g1-diagnostic.json'), files['diagnostic.json'])
      writeFileSync(
        join(evidence, 'real-selection-evidence.json'),
        files['selection-evidence.json']
      )
    })
    it('two roots and a copied complete closure produce identical bytes without sockets', () => {
      const original = loadStep2Inputs(imported)
      const a = buildStep2Files(original)
      const copyRoot = join(evidence, 'portable')
      mkdirSync(copyRoot, { recursive: true })
      cpSync(join(REPO_ROOT, imported), join(copyRoot, 'inputs'), { recursive: true })
      const b = buildStep2Files(loadStep2Inputs(join(copyRoot, 'inputs')))
      expect(Object.keys(a)).toEqual(Object.keys(b))
      for (const key of Object.keys(a)) expect(b[key].equals(a[key]), key).toBe(true)
      writeCandidate(join(evidence, 'replay-a'), a, REPO_ROOT, true)
      writeCandidate(join(evidence, 'replay-b'), b, REPO_ROOT, true)
      const child = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
      import net from 'node:net'; import dns from 'node:dns';
      import { loadStep2Inputs, buildStep2Files } from './scripts/replay-shared-tw-refdata.mjs';
      let attempts=0; const deny=()=>{ attempts++; throw new Error('SOCKET_ATTEMPT') };
      net.Socket.prototype.connect=deny; dns.lookup=deny; globalThis.fetch=deny;
      buildStep2Files(loadStep2Inputs(${JSON.stringify(imported)}));
      process.stdout.write(JSON.stringify({attempts,scope:'Node hooks only, not OS isolation'}));
      if(attempts) process.exitCode=2;
    `,
        ],
        { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 }
      )
      expect(child.error).toBeUndefined()
      expect(child.status).toBe(0)
      expect(JSON.parse(child.stdout).attempts).toBe(0)
      writeFileSync(join(evidence, 'no-socket-witness.json'), child.stdout)
    }, 30000)
    it('raw receipt policy and self-resealed index drift fail independently', () => {
      for (const path of [
        'run/capture-S1.body',
        'run/capture-S1.receipt.json',
        'review/approval-r4.json',
      ]) {
        const f = loadStep2Inputs(imported)
        f.files[path] = Buffer.concat([f.files[path], Buffer.from(' ')])
        expect(() => api.verifyStep2Bundle(f.index, f.files)).toThrow('STEP2_BYTES')
        f.index.files[path] = { sha256: digest(f.files[path]), bytes: f.files[path].length }
        expect(() => api.verifyStep2Bundle(f.index, f.files)).toThrow('STEP2_REVIEW_PIN')
      }
    })
  }
)

describe('step2 path guards', () => {
  it('rejects traversal roots symlinks output file escape and different bytes', () => {
    expect(() => loadStep2Inputs('/')).toThrow('INPUT_SCOPE')
    expect(() => loadStep2Inputs('.tmp/shared-refdata-step2/../outside')).toThrow('INPUT_SCOPE')
    expect(() => writeCandidate('/', {}, REPO_ROOT, true)).toThrow('OUTPUT_SCOPE')
    expect(() =>
      writeCandidate(
        join(evidence, 'escape'),
        { '../escape.json': Buffer.from('x') },
        REPO_ROOT,
        true
      )
    ).toThrow('OUTPUT_FILE_SCOPE')
    const target = join(evidence, 'immutable')
    writeCandidate(target, { 'one.json': Buffer.from('a') }, REPO_ROOT, true)
    writeCandidate(target, { 'one.json': Buffer.from('a') }, REPO_ROOT, true)
    expect(() => writeCandidate(target, { 'one.json': Buffer.from('b') }, REPO_ROOT, true)).toThrow(
      'IMMUTABLE_OUTPUT'
    )
    symlinkSync(evidence, join(evidence, 'link'))
    expect(() => writeCandidate(join(evidence, 'link/out'), {}, REPO_ROOT, true)).toThrow(
      'OUTPUT_SYMLINK'
    )
    expect(() => loadStep2Inputs(join(evidence, 'link/inputs'))).toThrow('INPUT_SYMLINK')
    for (const path of ['../x', '/x', 'a/../../x', '.env', '.env.example', 'a\\b'])
      expect(api.safeEvidencePath(path)).toBe(false)
  })
})

describe('step2 additional matrix and calendar controls', () => {
  for (const market of ['TWSE', 'TPEx']) {
    for (const field of ['annualRef', 'tradingRef', 'announcementRef', 'finalityRef']) {
      it(`historical missing and swapped ${market} ${field}`, () => {
        for (const swap of [false, true]) {
          const f = fixture({ state: 'missing' })
          change(f, f.work.days[1].certificateRef, (c) => {
            c.state = 'complete'
          })
          expect(select(f).selected).toBe('2026-10-26')
          if (swap)
            f.work.days[1][market][field] =
              f.work.days[1][market === 'TWSE' ? 'TPEx' : 'TWSE'][field]
          else delete f.work.days[1][market][field]
          const actual = select(f)
          expect(actual.selected).toBeNull()
          expect(actual.trace[1][market].reason).toBe(swap ? 'SOURCE_MARKET' : 'EVIDENCE_UNKNOWN')
        }
      })
    }
  }
  it('preclose must check the announcement closure before excluding today', () => {
    const f = fixture()
    f.work.phase = 'preclose'
    f.work.jobStartedAt = '2026-10-27T12:00:00+08:00'
    for (const [path, item] of Object.entries(f.trust.documents)) {
      if (!path.includes('certificate')) {
        const ref = { path, bodySha256: digest(item.body) }
        change(f, ref, (d, r) => {
          d.generatedAt = '2026-10-27T08:00:00+08:00'
          Object.assign(r, receipt(item.body, '2026-10-27T08:00:00+08:00'))
        })
      }
    }
    // Rebind every reference after preparing a distinct early synthetic archive.
    for (const row of f.work.days)
      for (const m of ['TWSE', 'TPEx']) {
        for (const ref of Object.values(row[m])) ref.bodySha256 = f.trust.statementPins[ref.path]
        const ref = row[m].announcementRef
        change(f, ref, (d) => {
          for (const p of d.parts) p.ref.bodySha256 = f.trust.statementPins[p.ref.path]
        })
      }
    // Today is validated even when its product would otherwise be excluded.
    delete f.work.days[0].TPEx.announcementRef
    const actual = select(f)
    expect(actual.selected).toBeNull()
    expect(actual.trace[0].TPEx.reason).toBe('EVIDENCE_UNKNOWN')
  })
  it('complete synthetic chain from 26 to 22 includes explicit emergency closure', () => {
    const f = fixture({
      target: '2026-10-26',
      dates: ['2026-10-26', '2026-10-25', '2026-10-24', '2026-10-23', '2026-10-22'],
    })
    for (const row of f.work.days)
      for (const market of ['TWSE', 'TPEx']) {
        change(f, row[market].annualRef, (d) => {
          d.days['2026-10-26'] = 'closed'
          delete d.days['2026-10-25']
          delete d.days['2026-10-24']
        })
        if (row.date === '2026-10-23') {
          const refs = row[market]
          refs.closureRef = refs.announcementRef
          const detail = JSON.parse(f.trust.documents[refs.closureRef.path].body).parts[0].ref
          change(f, detail, (d) => {
            d.fullDayHalt = true
            d.fullSession = true
          })
          change(f, refs.closureRef, (d) => {
            d.fullDayHalt = true
            d.fullSession = true
            d.parts[0].ref = detail
          })
          change(f, refs.finalityRef, (d) => {
            d.fullDayHalt = true
          })
        }
      }
    expect(select(f).selected).toBe('2026-10-22')
    expect(select(f).reason).toBe('SYNTHETIC_CONDITIONAL_ONLY')
    delete f.work.days[3].TPEx.closureRef
    expect(select(f).selected).toBeNull()
    expect(select(f).trace.at(-1).date).toBe('2026-10-23(Fri)')
  })
  it('2027 and outside coverage weekends stay unknown', () => {
    for (const target of ['2027-01-01', '2027-01-02']) {
      const f = fixture({ target, dates: [target] })
      expect(select(f).selected).toBeNull()
      expect(select(f).trace[0].TWSE.reason).toBe('CONTENT_DATE')
    }
  })
})

describe('step2 header and identity refusal independent of cache Age', () => {
  paired(
    'future HTTP Date without Age is invalid',
    (f, r) =>
      change(f, r.announcementRef, (_d, receipt) => {
        receipt.headers = { date: 'Wed, 28 Oct 2026 00:00:00 GMT', age: null }
      }),
    'CACHE_DATE'
  )
  paired(
    'invalid HTTP Date without Age is invalid',
    (f, r) =>
      change(f, r.announcementRef, (_d, receipt) => {
        receipt.headers = { date: 'invalid', age: null }
      }),
    'CACHE_DATE'
  )
  paired(
    'empty quote identity is invalid',
    (f, r) =>
      change(f, r.tradingRef, (d) => {
        d.rows[0].code = ''
      }),
    'QUOTE_IDENTITY'
  )
  paired(
    'blank quote identity is invalid',
    (f, r) =>
      change(f, r.tradingRef, (d) => {
        d.rows[0].code = ' '
      }),
    'QUOTE_IDENTITY'
  )
})

describe('step2 HTTP date syntax', () => {
  paired(
    'date only is not an HTTP Date header',
    (f, r) =>
      change(f, r.announcementRef, (_d, receipt) => {
        receipt.headers = { date: '2026-10-27', age: null }
      }),
    'CACHE_DATE'
  )
})
