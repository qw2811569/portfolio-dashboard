// @ts-check
// PR-HPI-3e · envelope composition witnesses (decision v28 §3.7 / §3.2). The golden link fixture is the
// byte oracle: composing from the SOURCE shapes (evidence reads, close snapshot map, identity certificate,
// quantity-action certificates) must reproduce the pinned envelope and therefore the pinned recordHash.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { build } from '../../../../api/_lib/holdings-price-index-record.js'
import { hashRecord } from '../../../../api/_lib/jcs.js'
import {
  EnvelopeSourceUnavailable,
  closeText,
  composeEnvelope,
  predecessorFromRecord,
  supersessionView,
} from '../../../../api/_lib/hpi-runner/envelope.js'
import { createRealSources } from '../../../../api/_lib/hpi-runner/sources.js'

const fixture = (name) =>
  JSON.parse(readFileSync(path.join(process.cwd(), 'tests/fixtures/hpi', `${name}.json`), 'utf8'))
const seed = fixture('golden-seed-v1')
const link = fixture('golden-link-v1')

/** the source-side views the golden envelope was sealed from */
const evidenceOf = (snapshot) =>
  snapshot
    ? {
        sourceKey: snapshot.sourceKey,
        sourceRecordHash: snapshot.sourceRecordHash,
        payload: {
          economicDate: snapshot.economicDate,
          sealedAt: snapshot.sealedAt,
          rows: [...snapshot.rows].reverse(),
        },
        versionToken: 'v1',
      }
    : null
const closeOf = (snapshot) =>
  snapshot
    ? {
        sourceKey: snapshot.sourceKey,
        sourceRecordHash: snapshot.sourceRecordHash,
        payload: {
          date: snapshot.marketDate,
          asOf: `${snapshot.marketDate}T13:30:00.000Z`,
          prices: Object.fromEntries(
            [...snapshot.rows]
              .reverse()
              .map((row) => [row.code, { close: Number(row.close), ts: 0, exchange: 'TWSE' }])
          ),
          meta: {},
        },
      }
    : null

const depsFor = (envelope, calls = []) => ({
  readEvidence: async (pid, date) => {
    calls.push(['evidence', pid, date])
    return evidenceOf(
      [envelope.holdings.previous, envelope.holdings.current].find(
        (s) => s?.economicDate === date
      ) ?? null
    )
  },
  readEvidenceSupersession: async (pid, date) => {
    calls.push(['evidenceSup', pid, date])
    return null
  },
  readClose: async (date) => {
    calls.push(['close', date])
    return closeOf(
      [envelope.prices.previous, envelope.prices.current].find((s) => s?.marketDate === date) ??
        null
    )
  },
  readCloseSupersession: async (date) => {
    calls.push(['closeSup', date])
    return null
  },
  certifyIdentities: async ({ previousRows, currentRows }) => {
    calls.push([
      'identities',
      previousRows?.map((r) => r.code) ?? null,
      currentRows?.map((r) => r.code) ?? null,
    ])
    return {
      status: 'certified',
      instrumentIdentities: [...envelope.instrumentIdentities].reverse(),
    }
  },
  certificateFor: async (input) => {
    calls.push(['certificate', input])
    const certificate = envelope.coverageCertificates.find((row) => row.code === input.code)
    return {
      certificate,
      corporateActions: envelope.corporateActions.filter((row) => row.code === input.code),
    }
  },
})

describe('hpi-runner/envelope · composition reproduces the golden bytes', () => {
  it('B16 link: sources → envelope equals golden-link-v1 and builds to the pinned recordHash', async () => {
    const calls = []
    const envelope = await composeEnvelope({
      pid: 'golden',
      observationDate: '2026-06-02',
      predecessorRecord: seed.expectedRecord,
      deps: depsFor(link.envelope, calls),
      signal: new AbortController().signal,
    })
    expect(envelope).toEqual(link.envelope)
    expect(Object.keys(envelope)).toEqual(Object.keys(link.envelope))
    expect(build(envelope).recordHash).toBe(link.expectedRecordHash)
    // previous snapshots are read at the predecessor's observationDate; certificates ask for the economic window
    expect(
      calls
        .filter((c) => c[0] === 'evidence')
        .map((c) => c[2])
        .sort()
    ).toEqual(['2026-06-01', '2026-06-02'])
    expect(
      calls
        .filter((c) => c[0] === 'close')
        .map((c) => c[1])
        .sort()
    ).toEqual(['2026-06-01', '2026-06-02'])
    expect(calls.find((c) => c[0] === 'identities')).toEqual([
      'identities',
      ['0050', '2330'],
      ['0050', '2330'],
    ])
    expect(calls.filter((c) => c[0] === 'certificate').map((c) => c[1])).toEqual([
      {
        code: '0050',
        market: 'twse',
        instrumentType: 'etf',
        periodStart: '2026-06-01',
        periodEnd: '2026-06-02',
      },
      {
        code: '2330',
        market: 'twse',
        instrumentType: 'equity',
        periodStart: '2026-06-01',
        periodEnd: '2026-06-02',
      },
    ])
  })

  it('B16 seed: no predecessor → previous snapshots null, no previous-date reads, window collapses to the date', async () => {
    const calls = []
    const envelope = await composeEnvelope({
      pid: 'golden',
      observationDate: '2026-06-01',
      predecessorRecord: null,
      deps: depsFor(seed.envelope, calls),
      signal: new AbortController().signal,
    })
    expect(envelope).toEqual(seed.envelope)
    expect(build(envelope).recordHash).toBe(seed.expectedRecordHash)
    expect(
      calls.filter((c) => c[0] === 'evidence' || c[0] === 'close').map((c) => c[c.length - 1])
    ).toEqual(['2026-06-01', '2026-06-01'])
    expect(calls.filter((c) => c[0] === 'certificate').map((c) => c[1].periodStart)).toEqual([
      '2026-06-01',
      '2026-06-01',
    ])
  })

  it('rejected predecessor starts a new series: previous null, predecessor carries {kind, observationDate, recordHash, reason}', async () => {
    const rejected = {
      kind: 'rejected',
      recordHash: 'cd'.repeat(32),
      payload: { observationDate: '2026-06-01', reason: 'holdings_missing' },
    }
    const envelope = await composeEnvelope({
      pid: 'golden',
      observationDate: '2026-06-02',
      predecessorRecord: rejected,
      deps: depsFor(link.envelope),
      signal: new AbortController().signal,
    })
    expect(envelope.predecessor).toEqual({
      kind: 'rejected',
      observationDate: '2026-06-01',
      recordHash: 'cd'.repeat(32),
      reason: 'holdings_missing',
    })
    expect(envelope.holdings.previous).toBeNull()
    expect(envelope.prices.previous).toBeNull()
    expect(envelope.corporateActions).toEqual([])
    expect(build(envelope).kind).toBe('candidate')
  })

  it('missing current sources are handed to the builder as null (phase rejection), not thrown here', async () => {
    const deps = depsFor(link.envelope)
    const inner = deps.readEvidence
    deps.readEvidence = async (pid, date) => (date === '2026-06-02' ? null : inner(pid, date))
    const envelope = await composeEnvelope({
      pid: 'golden',
      observationDate: '2026-06-02',
      predecessorRecord: seed.expectedRecord,
      deps,
      signal: new AbortController().signal,
    })
    expect(envelope.holdings.current).toBeNull()
    expect(envelope.holdings.previous).toEqual(link.envelope.holdings.previous)
    const record = build(envelope)
    expect(record.kind).toBe('rejected')
    expect(record.payload.reason).toBe('holdings_missing')
  })

  it('supersession view binds the stored record hash and the superseded snapshot hash', async () => {
    const stored = {
      sourceKey: 'holdings-evidence/supersessions/golden/2026-06-02.json',
      record: {
        supersededSha256: link.envelope.holdings.current.sourceRecordHash,
        reason: 'resealed',
        supersededAt: '2026-06-03T00:00:00.000Z',
      },
    }
    expect(supersessionView(stored)).toEqual({
      sourceKey: stored.sourceKey,
      sourceRecordHash: hashRecord(stored.record),
      supersededSha256: link.envelope.holdings.current.sourceRecordHash,
    })
    const deps = depsFor(link.envelope)
    deps.readEvidenceSupersession = async (pid, date) => (date === '2026-06-02' ? stored : null)
    const envelope = await composeEnvelope({
      pid: 'golden',
      observationDate: '2026-06-02',
      predecessorRecord: seed.expectedRecord,
      deps,
      signal: new AbortController().signal,
    })
    const record = build(envelope)
    expect(record.kind).toBe('rejected')
    expect(record.payload.reason).toBe('evidence_superseded')
  })

  it('identity source unavailable is a transient of the run (thrown), uncertified is an envelope (builder rejects)', async () => {
    const unavailable = depsFor(link.envelope)
    unavailable.certifyIdentities = async () => ({
      status: 'unavailable',
      reason: 'source_unavailable',
      details: { why: 'security master 503' },
    })
    await expect(
      composeEnvelope({
        pid: 'golden',
        observationDate: '2026-06-02',
        predecessorRecord: seed.expectedRecord,
        deps: unavailable,
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({
      code: 'ENVELOPE_SOURCE_UNAVAILABLE',
      message: expect.stringContaining('security master 503'),
      constructor: EnvelopeSourceUnavailable,
    })
    const uncertified = depsFor(link.envelope)
    uncertified.certifyIdentities = async () => ({
      status: 'uncertified',
      instrumentIdentities: [link.envelope.instrumentIdentities[1]],
    })
    const envelope = await composeEnvelope({
      pid: 'golden',
      observationDate: '2026-06-02',
      predecessorRecord: seed.expectedRecord,
      deps: uncertified,
      signal: new AbortController().signal,
    })
    expect(envelope.instrumentIdentities).toHaveLength(1)
    const record = build(envelope)
    expect(record.kind).toBe('rejected')
    expect(record.payload.reason).toBe('instrument_identity_uncertified')
  })

  it('M2: quantity-action source unavailable throws EnvelopeSourceUnavailable; content-only incomplete stays in envelope', async () => {
    const unavailableStatus = depsFor(link.envelope)
    unavailableStatus.certificateFor = async () => ({
      status: 'unavailable',
      reason: 'source_unavailable',
      certificate: null,
      corporateActions: [],
      unavailableSources: [
        {
          source: 'official',
          family: 'capitalReduction',
          endpointOrDataset: 'TWTAUU',
          kind: 'http',
          statusCode: 503,
          why: 'HTTP 503',
        },
      ],
    })
    await expect(
      composeEnvelope({
        pid: 'golden',
        observationDate: '2026-06-02',
        predecessorRecord: seed.expectedRecord,
        deps: unavailableStatus,
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({
      code: 'ENVELOPE_SOURCE_UNAVAILABLE',
      constructor: EnvelopeSourceUnavailable,
      message: expect.stringContaining('TWTAUU'),
    })

    const nonFailFastIncomplete = depsFor(link.envelope)
    nonFailFastIncomplete.certificateFor = async (input) => ({
      status: 'incomplete',
      certificate: {
        ...link.envelope.coverageCertificates.find((row) => row.code === input.code),
        status: 'incomplete',
        sources: [],
      },
      corporateActions: [],
      unavailableSources: [
        {
          source: 'official',
          family: 'capitalReduction',
          endpointOrDataset: 'TWTAUU',
          kind: 'http',
          statusCode: 503,
          why: 'HTTP 503',
        },
      ],
    })
    const incompleteEnvelope = await composeEnvelope({
      pid: 'golden',
      observationDate: '2026-06-02',
      predecessorRecord: seed.expectedRecord,
      deps: nonFailFastIncomplete,
      signal: new AbortController().signal,
    })
    const incompleteRecord = build(incompleteEnvelope)
    expect(incompleteRecord.kind).toBe('rejected')
    expect(incompleteRecord.payload.reason).toBe('corporate_action_uncertified')

    const contentIncomplete = depsFor(link.envelope)
    contentIncomplete.certificateFor = async (input) => ({
      status: 'incomplete',
      certificate: {
        ...link.envelope.coverageCertificates.find((row) => row.code === input.code),
        status: 'incomplete',
      },
      corporateActions: [],
      unavailableSources: [],
    })
    const envelope = await composeEnvelope({
      pid: 'golden',
      observationDate: '2026-06-02',
      predecessorRecord: seed.expectedRecord,
      deps: contentIncomplete,
      signal: new AbortController().signal,
    })
    const record = build(envelope)
    expect(record.kind).toBe('rejected')
    expect(record.payload.reason).toBe('corporate_action_uncertified')
  })

  it('certificate matrix: only equity / etf identities are asked; a null certificate result contributes nothing', async () => {
    const calls = []
    const deps = depsFor(link.envelope, calls)
    deps.certifyIdentities = async () => ({
      status: 'certified',
      instrumentIdentities: [
        ...link.envelope.instrumentIdentities,
        {
          code: '00B01',
          market: 'twse',
          instrumentType: 'bond',
          sourceKey: 'security-master/identities/00B01.json',
          sourceRecordHash: 'ef'.repeat(32),
        },
      ],
    })
    const inner = deps.certificateFor
    deps.certificateFor = async (input) => {
      const result = await inner(input)
      return input.code === '2330' ? null : result
    }
    const envelope = await composeEnvelope({
      pid: 'golden',
      observationDate: '2026-06-02',
      predecessorRecord: seed.expectedRecord,
      deps,
      signal: new AbortController().signal,
    })
    expect(calls.filter((c) => c[0] === 'certificate').map((c) => c[1].code)).toEqual([
      '0050',
      '2330',
    ])
    expect(envelope.coverageCertificates.map((row) => row.code)).toEqual(['0050'])
  })

  it('closeText: four decimals exactly; non-positive or non-finite closes are refused', () => {
    expect(closeText(199)).toBe('199.0000')
    expect(closeText(1003)).toBe('1003.0000')
    expect(closeText(12.345)).toBe('12.3450')
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '199'])
      expect(() => closeText(bad)).toThrow(TypeError)
  })

  it('predecessorFromRecord: candidate carries the seven §3.2 keys, null stays null', () => {
    expect(predecessorFromRecord(null)).toBeNull()
    expect(Object.keys(predecessorFromRecord(seed.expectedRecord))).toEqual([
      'kind',
      'observationDate',
      'seriesId',
      'recordHash',
      'indexLevel',
      'policyHash',
      'calcVersion',
    ])
    expect(predecessorFromRecord(seed.expectedRecord)).toEqual(link.envelope.predecessor)
  })

  it('a predecessor not before observationDate is a runner bug (RangeError)', async () => {
    await expect(
      composeEnvelope({
        pid: 'golden',
        observationDate: '2026-06-01',
        predecessorRecord: seed.expectedRecord,
        deps: depsFor(link.envelope),
        signal: new AbortController().signal,
      })
    ).rejects.toThrow(RangeError)
  })

  it('real createRealSources().certificateFor passes failFastOnUnavailable: true through composeEnvelope', async () => {
    const twt49uFields = JSON.parse(
      readFileSync(
        path.join(process.cwd(), 'tests/fixtures/corporate-actions/twse/twt49u-2025-06.json'),
        'utf8'
      )
    ).fields
    const twtb8uFields = JSON.parse(
      readFileSync(
        path.join(process.cwd(), 'tests/fixtures/corporate-actions/twse/twtb8u-2019-2026.json'),
        'utf8'
      )
    ).fields
    const realSources = createRealSources()
    const deps = depsFor(link.envelope)
    deps.certifyIdentities = async () => ({
      status: 'certified',
      instrumentIdentities: link.envelope.instrumentIdentities.filter((row) => row.code === '2330'),
    })
    deps.certificateFor = realSources.certificateFor

    vi.stubGlobal('fetch', async (input) => {
      const u = new URL(String(input))
      if (u.searchParams.has('dataset')) {
        return Response.json({ status: 200, msg: 'success', data: [] })
      }
      if (u.pathname.includes('TWT49U')) {
        return Response.json({
          stat: 'OK',
          strDate: u.searchParams.get('startDate'),
          endDate: u.searchParams.get('endDate'),
          fields: twt49uFields,
          data: [],
        })
      }
      if (u.pathname.includes('TWTAUU')) {
        return new Response('service unavailable', { status: 503 })
      }
      if (u.pathname.includes('TWTB8U')) {
        return Response.json({
          stat: 'OK',
          params: {
            startDate: u.searchParams.get('startDate'),
            endDate: u.searchParams.get('endDate'),
          },
          fields: twtb8uFields,
          data: [],
        })
      }
      return new Response('not found', { status: 404 })
    })
    try {
      await expect(
        composeEnvelope({
          pid: 'golden',
          observationDate: '2026-06-02',
          predecessorRecord: seed.expectedRecord,
          deps,
          signal: new AbortController().signal,
        })
      ).rejects.toMatchObject({
        code: 'ENVELOPE_SOURCE_UNAVAILABLE',
        constructor: EnvelopeSourceUnavailable,
        message: expect.stringContaining('TWTAUU'),
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
