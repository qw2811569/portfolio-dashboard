import { beforeEach, describe, expect, it, vi } from 'vitest'

const callAiRaw = vi.fn()
const ensureAiConfigured = vi.fn()

vi.mock('../../api/_lib/local-env.js', () => ({ loadLocalEnvIfPresent: vi.fn() }))

vi.mock('../../api/_lib/ai-provider.js', async () => {
  const actual = await import('../../api/_lib/ai-provider.js')
  return {
    ...actual,
    callAiRaw,
    ensureAiConfigured,
  }
})

const {
  default: handler,
  createResearchExtractHandler,
  validateResearchExtraction,
} = await import('../../api/research-extract.js')

function createMockResponse() {
  const headers = {}
  return {
    headers,
    statusCode: 200,
    payload: null,
    setHeader(key, value) {
      headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {
      return null
    },
  }
}

function aiResponseWith(jsonPayload) {
  return {
    id: 'msg_test',
    content: [{ type: 'text', text: JSON.stringify(jsonPayload) }],
  }
}

describe('api/research-extract — original-source contract', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ensureAiConfigured.mockReturnValue({ provider: 'anthropic' })
  })

  // R16 (Codex R15 #4): the AI response is always parsed via `JSON.parse`,
  // so the rejected types that actually reach `normalizeTargetReports` are
  // the JSON-representable ones (array, object, boolean, non-numeric
  // string) — NOT a runtime `Date` object. Real `Date`-object rejection
  // is locked at the helper-unit level in `tests/lib/numberSelection.test.js`.
  it('keeps numeric and string-numeric targets, rejects array/object/boolean/date-string shapes', async () => {
    callAiRaw.mockResolvedValueOnce(
      aiResponseWith({
        fundamentals: null,
        targets: {
          reports: [
            { firm: 'A', target: 1200, date: '2026-05-21', currency: 'TWD', evidenceId: 'A' },
            { firm: 'B', target: '1300.5', date: '2026-05-21', currency: 'TWD', evidenceId: 'B' },
            { currency: 'TWD', evidenceId: 'C', firm: 'C', target: [1400], date: '2026-05-21' },
            {
              currency: 'TWD',
              evidenceId: 'D',
              firm: 'D',
              target: { value: 1500 },
              date: '2026-05-21',
            },
            { currency: 'TWD', evidenceId: 'E', firm: 'E', target: true, date: '2026-05-21' },
            // Date-string (not a Date object): Number('2026-05-21T00:00:00Z')
            // is NaN → rejected by toNullableNumber's NaN guard.
            {
              currency: 'TWD',
              evidenceId: 'F',
              firm: 'F',
              target: '2026-05-21T00:00:00Z',
              date: '2026-05-21',
            },
          ],
        },
      })
    )

    const req = {
      method: 'POST',
      body: {
        report: { code: '2330', text: '研究全文 dummy', date: '2026-05-21' },
        stock: { name: '台積電' },
        dossier: {},
      },
    }
    const res = createMockResponse()
    const trustedHandler = createResearchExtractHandler({
      resolveOriginalSources: async () =>
        ['A', 'B', 'C', 'D', 'E', 'F'].map((firm, index) => ({
          id: firm,
          kind: 'broker-report',
          code: '2330',
          firm,
          target: firm === 'E' ? 1 : index === 1 ? 1300.5 : 1200 + index * 100,
          date: '2026-05-21',
          currency: 'TWD',
          sourceDocumentId: `fixture:broker-${firm}`,
          revision: 'fixture-v1',
        })),
    })
    await trustedHandler(req, res)

    expect(res.statusCode).toBe(200)
    // Only A (numeric) + B (string-numeric) survive. C/D/E rejected by
    // hardened parser; F is a date-string that Number() rejects via
    // toNullableNumber's NaN check.
    expect(res.payload.targets.reports.map((r) => r.firm).sort()).toEqual(['A', 'B'])
    expect(res.payload.targets.reports.find((r) => r.firm === 'A')).toMatchObject({
      target: 1200,
    })
    expect(res.payload.targets.reports.find((r) => r.firm === 'B')).toMatchObject({
      target: 1300.5,
    })
  })

  it('returns empty reports when every AI target is malformed (no fabricated values)', async () => {
    callAiRaw.mockResolvedValueOnce(
      aiResponseWith({
        fundamentals: null,
        targets: {
          reports: [
            { evidenceId: 'A', currency: 'TWD', firm: 'A', target: [1100], date: '2026-05-21' },
            {
              evidenceId: 'B',
              currency: 'TWD',
              firm: 'B',
              target: { v: 1200 },
              date: '2026-05-21',
            },
            { currency: 'TWD', evidenceId: 'C', firm: 'C', target: true, date: '2026-05-21' },
          ],
        },
      })
    )

    const req = {
      method: 'POST',
      body: {
        report: { code: '2330', text: '無有效資料文字。', date: '2026-05-21' },
      },
    }
    const res = createMockResponse()
    await createResearchExtractHandler({
      resolveOriginalSources: async () => [
        targetSource({ id: 'A', firm: 'A', target: 1100 }),
        targetSource({ id: 'B', firm: 'B', target: 1200 }),
        targetSource({ id: 'C', firm: 'C', target: 1 }),
      ],
    })(req, res)

    expect(res.statusCode).toBe(200)
    // Malformed candidates stay empty; regex inference cannot supply a replacement.
    expect(res.payload.targets.reports).toEqual([])
  })

  it('does not serialize a raw replayed cost candidate into the model-bound dossier', async () => {
    callAiRaw.mockResolvedValueOnce(
      aiResponseWith({
        fundamentals: null,
        targets: { reports: [] },
      })
    )
    const req = {
      method: 'POST',
      body: {
        report: { code: '2454', text: '研究全文 dummy', date: '2026-08-05' },
        stock: { name: '聯發科' },
        dossier: {
          code: '2454',
          name: '聯發科',
          position: {
            code: '2454',
            name: '聯發科',
            qty: 100,
            cost: null,
            price: 200,
            pnl: null,
            pct: null,
            integrityIssue: 'missing-cost',
            replayedCostCandidate: 130.4,
            costRecoveryEvidence: 'strict-trade-log-replay-v1',
          },
          targets: [],
          fundamentals: null,
          analystReports: [],
          events: [],
          research: [],
        },
      },
    }
    const res = createMockResponse()

    await createResearchExtractHandler({
      resolveOriginalSources: async () => [targetSource({ code: '2454' })],
    })(req, res)

    expect(res.statusCode).toBe(200)
    const serializedPrompt = callAiRaw.mock.calls[0][0].messages[0].content
    expect(serializedPrompt).toContain('"cost": null')
    expect(serializedPrompt).toContain('"integrityIssue": "missing-cost"')
    expect(serializedPrompt).not.toContain('replayedCostCandidate')
    expect(serializedPrompt).not.toContain('130.4')
    expect(serializedPrompt).not.toContain('costRecoveryEvidence')
  })
})

// Offline structured observations represent the server collector's output. They do
// not assert that a URL or a caller-provided evidence packet has been authenticated.
const targetSource = (patch = {}) => ({
  id: 'broker-1',
  kind: 'broker-report',
  code: '2330',
  firm: '元大',
  target: 1200,
  date: '2026-05-21',
  currency: 'TWD',
  sourceDocumentId: 'fixture:original-broker',
  revision: 'fixture-v1',
  ...patch,
})
const targetCandidate = (patch = {}) => ({
  firm: '元大',
  target: 1200,
  date: '2026-05-21',
  currency: 'TWD',
  evidenceId: 'broker-1',
  ...patch,
})
const fundamentalSource = (patch = {}) => ({
  id: 'eps-1',
  kind: 'fundamentals-release',
  code: '2330',
  field: 'eps',
  value: 0,
  date: '2026-05-20',
  period: '2026Q1',
  unit: 'TWD/share',
  sourceDocumentId: 'fixture:original-financials',
  revision: 'fixture-v1',
  ...patch,
})
const fundamentalCandidate = (patch = {}) => ({
  eps: 0,
  quarter: '2026Q1',
  updatedAt: '2026-10-24',
  evidence: {
    eps: { evidenceId: 'eps-1', date: '2026-05-20', period: '2026Q1', unit: 'TWD/share' },
  },
  ...patch,
})
const validate = (payload, sources) =>
  validateResearchExtraction(payload, {
    code: '2330',
    originalSources: sources,
    today: '2026-10-24',
  })

describe('#1171 extraction evidence boundary', () => {
  beforeEach(() => vi.clearAllMocks())

  it('default API rejects caller/AI/dossier evidence and both date fallback paths without mutating the dossier', async () => {
    const dossier = {
      targets: [targetCandidate()],
      fundamentals: { eps: 8, updatedAt: '2026-05-20' },
    }
    const before = structuredClone(dossier)
    const parsed = {
      targets: { reports: [targetCandidate(), { firm: '本次深度研究', target: 1500 }] },
      fundamentals: fundamentalCandidate(),
      originalSources: [targetSource(), fundamentalSource()],
    }
    callAiRaw.mockResolvedValue(aiResponseWith(parsed))
    const request = {
      method: 'POST',
      body: {
        report: { code: '2330', date: '2026-10-24', text: '元大目標價1200，研究結論目標上看1500' },
        dossier,
        originalSources: parsed.originalSources,
        evidence: parsed.originalSources,
      },
    }
    const response = createMockResponse()
    await handler(request, response)
    expect(response.statusCode).toBe(200)
    expect(response.payload).toMatchObject({
      targets: { reports: [] },
      fundamentals: null,
      validation: { status: 'original-sources-unavailable' },
    })
    expect(dossier).toEqual(before)
    expect(callAiRaw).not.toHaveBeenCalled()
    expect(ensureAiConfigured).not.toHaveBeenCalled()
    // A second AI retelling of the same dossier cannot manufacture another source.
    await handler(request, createMockResponse())
    expect(dossier).toEqual(before)
  })

  it('never writes unproven fundamentals or turns missing fields into zero', async () => {
    callAiRaw.mockResolvedValue(
      aiResponseWith({
        fundamentals: {
          eps: 8,
          grossMargin: null,
          revenueYoY: null,
          updatedAt: '2026-10-24',
          source: 'AI研究',
        },
        targets: { reports: [] },
      })
    )
    const res = createMockResponse()
    await handler(
      {
        method: 'POST',
        body: {
          report: {
            code: '2330',
            text: 'AI研究聲稱EPS為8，沒有原件',
            date: '2026-10-24',
          },
        },
      },
      res
    )
    expect(res.payload.fundamentals).toBeNull()
  })

  it('never uses the regex fallback when AI returns no candidates', async () => {
    callAiRaw.mockResolvedValue(aiResponseWith({ targets: { reports: [] } }))
    const res = createMockResponse()
    await handler(
      {
        method: 'POST',
        body: {
          report: {
            code: '2330',
            text: '研究結論：本次目標價1500',
            date: '2026-10-24',
          },
        },
      },
      res
    )
    expect(res.payload.targets.reports).toEqual([])
  })

  it('keeps original report date and source revision; deduplicates an AI retelling', () => {
    const source = targetSource()
    const result = validate(
      {
        targets: {
          reports: [
            targetCandidate({
              date: '2026/05/21',
              sourceUrl: 'https://untrusted.example/report',
              conflict: true,
              targetType: 'aggregate',
              possiblySuperseded: true,
            }),
            targetCandidate({ target: '1200' }),
          ],
        },
      },
      [source]
    )
    expect(result.targets.reports).toHaveLength(1)
    expect(result.targets.reports[0]).toEqual({
      firm: '元大',
      target: 1200,
      date: '2026-05-21',
      sourceDocumentId: 'fixture:original-broker',
      provenance: {
        evidenceKind: 'original-source-matched',
        evidenceId: 'broker-1',
        code: '2330',
        date: '2026-05-21',
        sourceDocumentId: 'fixture:original-broker',
        sourceRevision: 'fixture-v1',
        binding: {
          code: '2330',
          firm: '元大',
          target: 1200,
          reportDate: '2026-05-21',
          source: 'fixture:original-broker',
        },
      },
    })
  })

  it.each([
    { evidenceId: 'invented' },
    { firm: '本次深度研究' },
    { firm: '其他券商' },
    { target: 1300 },
    { date: '2026-10-24' },
    { date: null },
    { date: '2026-02-30' },
    { date: '2026/05' },
    { currency: 'USD' },
    { target: null },
    { target: '' },
    { target: [1200] },
    { target: { value: 1200 } },
    { target: true },
  ])('rejects target candidate mismatch %j', (patch) => {
    expect(
      validate({ targets: { reports: [targetCandidate(patch)] } }, [targetSource()]).targets.reports
    ).toEqual([])
  })

  it.each([
    { code: '2454' },
    { kind: 'research' },
    { revision: '' },
    { sourceDocumentId: '' },
    { date: '2026-02-30' },
    { date: '2027-05-21' },
    { currency: 'USD' },
  ])('rejects invalid original source %j', (patch) => {
    expect(
      validate({ targets: { reports: [targetCandidate()] } }, [targetSource(patch)]).targets.reports
    ).toEqual([])
  })

  it('rejects duplicate evidence IDs and contradictory same-firm same-day originals', () => {
    const payload = { targets: { reports: [targetCandidate()] } }
    expect(validate(payload, [targetSource(), targetSource()]).targets.reports).toEqual([])
    expect(
      validate(payload, [targetSource(), targetSource({ id: 'broker-2', target: 1300 })]).targets
        .reports
    ).toEqual([])
  })

  it('preserves an evidenced zero and derives publication day/period from its original', () => {
    const result = validate({ fundamentals: fundamentalCandidate() }, [fundamentalSource()])
    expect(result.fundamentals).toEqual({
      eps: 0,
      quarter: '2026Q1',
      updatedAt: '2026-05-20',
      source: 'fixture:original-financials',
      evidence: {
        eps: {
          evidenceId: 'eps-1',
          sourceDocumentId: 'fixture:original-financials',
          sourceRevision: 'fixture-v1',
          code: '2330',
          date: '2026-05-20',
          unit: 'TWD/share',
          period: '2026Q1',
        },
      },
    })
  })

  it.each([null, '', [], {}, true, 'not-a-number'])(
    'never coerces unsupported fundamental %j to zero',
    (eps) => {
      expect(
        validate({ fundamentals: fundamentalCandidate({ eps }) }, [fundamentalSource()])
          .fundamentals
      ).toBeNull()
    }
  )

  it.each([
    { evidenceId: 'fake' },
    { date: '2026-10-24' },
    { period: '2026Q2' },
    { unit: 'USD/share' },
  ])('rejects a fundamental citation mismatch %j', (patch) => {
    const payload = fundamentalCandidate()
    Object.assign(payload.evidence.eps, patch)
    expect(validate({ fundamentals: payload }, [fundamentalSource()]).fundamentals).toBeNull()
  })

  it('drops unproven fields rather than returning null patches that erase existing figures', () => {
    const payload = fundamentalCandidate({
      revenueYoY: 20,
      grossMargin: null,
      revenueMonth: '2026/04',
      note: 'AI自述',
      source: 'AI研究',
    })
    const result = validate({ fundamentals: payload }, [fundamentalSource()])
    expect(result.fundamentals).toMatchObject({ eps: 0 })
    for (const key of ['revenueYoY', 'revenueMonth', 'grossMargin', 'note'])
      expect(result.fundamentals).not.toHaveProperty(key)
  })

  it('rejects mixed publication days instead of assigning one updatedAt to different releases', () => {
    const payload = fundamentalCandidate({ roe: 10 })
    payload.evidence.roe = {
      evidenceId: 'roe-1',
      date: '2026-05-22',
      period: '2026Q1',
      unit: 'percent',
    }
    const result = validate({ fundamentals: payload }, [
      fundamentalSource(),
      fundamentalSource({
        id: 'roe-1',
        field: 'roe',
        value: 10,
        date: '2026-05-22',
        unit: 'percent',
      }),
    ])
    expect(result.fundamentals).toBeNull()
    expect(result.validation.rejected).toContainEqual({
      kind: 'fundamentals',
      reason: 'mixed-release-dates-or-periods',
    })
  })

  it('exercises the real API response with a server resolver; ignores a forged request packet', async () => {
    const resolver = vi.fn(async () => [targetSource(), fundamentalSource()])
    const api = createResearchExtractHandler({ resolveOriginalSources: resolver })
    callAiRaw.mockResolvedValue(
      aiResponseWith({
        targets: { reports: [targetCandidate()] },
        fundamentals: fundamentalCandidate(),
      })
    )
    const res = createMockResponse()
    await api(
      {
        method: 'POST',
        body: {
          report: { code: '2330', text: 'fixture研究', date: '2026-10-24' },
          originalSources: [targetSource({ target: 9999 })],
        },
      },
      res
    )
    expect(resolver).toHaveBeenCalledWith('2330')
    expect(res.payload.targets.reports[0].target).toBe(1200)
    expect(res.payload.fundamentals.updatedAt).toBe('2026-05-20')
  })
})

describe('#1171 fundamental original conflicts', () => {
  it('rejects conflicting same-field same-period originals even with distinct evidence IDs', () => {
    const result = validate({ fundamentals: fundamentalCandidate() }, [
      fundamentalSource(),
      fundamentalSource({ id: 'eps-2', value: 9 }),
    ])
    expect(result.fundamentals).toBeNull()
  })

  it.each([
    { code: '2454' },
    { kind: 'research' },
    { field: 'roe' },
    { value: 8 },
    { date: '2027-05-20' },
    { unit: 'USD/share' },
    { period: '2026Q2' },
    { sourceDocumentId: '' },
    { revision: '' },
  ])('rejects fundamental original mismatch %j', (patch) => {
    expect(
      validate({ fundamentals: fundamentalCandidate() }, [fundamentalSource(patch)]).fundamentals
    ).toBeNull()
  })

  it('retains an evidenced negative revenue rate without adding absent fields or research dates', () => {
    const result = validate(
      {
        fundamentals: {
          revenueMonth: '2026/04',
          revenueYoY: '-2.5',
          eps: null,
          evidence: {
            revenueYoY: {
              evidenceId: 'revenue-1',
              date: '2026-05-20',
              period: '2026/04',
              unit: 'percent',
            },
          },
        },
      },
      [
        fundamentalSource({
          id: 'revenue-1',
          field: 'revenueYoY',
          value: -2.5,
          period: '2026/04',
          unit: 'percent',
        }),
      ]
    )
    expect(result.fundamentals).toMatchObject({
      revenueMonth: '2026/04',
      revenueYoY: -2.5,
      updatedAt: '2026-05-20',
    })
    expect(result.fundamentals).not.toHaveProperty('eps')
  })
})

describe('#1171 independent review boundaries', () => {
  it('refuses both older and corrected originals for the same metric/period without supersession authority', () => {
    const sources = [
      fundamentalSource({ value: 8, date: '2026-05-12' }),
      fundamentalSource({ id: 'eps-corrected', value: 7.5, date: '2026-08-10' }),
    ]
    for (const source of sources) {
      const candidate = fundamentalCandidate({ eps: source.value })
      candidate.evidence.eps = {
        evidenceId: source.id,
        date: source.date,
        period: source.period,
        unit: source.unit,
      }
      expect(validate({ fundamentals: candidate }, sources).fundamentals).toBeNull()
    }
  })

  it('checks the actual clock even when candidate and original future dates agree', () => {
    expect(
      validate({ targets: { reports: [targetCandidate({ date: '2027-05-21' })] } }, [
        targetSource({ date: '2027-05-21' }),
      ]).targets.reports
    ).toEqual([])
    const candidate = fundamentalCandidate()
    candidate.evidence.eps.date = '2027-05-20'
    expect(
      validate({ fundamentals: candidate }, [fundamentalSource({ date: '2027-05-20' })])
        .fundamentals
    ).toBeNull()
  })

  it('cannot bind AI numbers to originals that contain no numeric observation', () => {
    expect(
      validate({ targets: { reports: [targetCandidate()] } }, [targetSource({ target: null })])
        .targets.reports
    ).toEqual([])
    expect(
      validate({ fundamentals: fundamentalCandidate() }, [fundamentalSource({ value: null })])
        .fundamentals
    ).toBeNull()
  })

  it.each(['市場共識', '鉅亨網', '本次深度研究'])(
    'rejects non-broker identity %s even when the original repeats it',
    (firm) => {
      expect(
        validate({ targets: { reports: [targetCandidate({ firm })] } }, [targetSource({ firm })])
          .targets.reports
      ).toEqual([])
    }
  )

  it('validates period syntax independently of period equality', () => {
    const candidate = fundamentalCandidate({ quarter: '2026-Q1' })
    candidate.evidence.eps.period = '2026-Q1'
    expect(
      validate({ fundamentals: candidate }, [fundamentalSource({ period: '2026-Q1' })]).fundamentals
    ).toBeNull()
  })

  it('does not assign a numeric observation to a different top-level period', () => {
    expect(
      validate({ fundamentals: fundamentalCandidate({ quarter: '2026Q2' }) }, [fundamentalSource()])
        .fundamentals
    ).toBeNull()
  })

  it('still validates model candidates against empty server sources independently of the early response', () => {
    expect(
      validate(
        { targets: { reports: [targetCandidate()] }, fundamentals: fundamentalCandidate() },
        []
      ).targets.reports
    ).toEqual([])
    expect(validate({ fundamentals: fundamentalCandidate() }, []).fundamentals).toBeNull()
  })

  it('does not infer a regex target even with an available original and no AI candidates', async () => {
    callAiRaw.mockResolvedValue(aiResponseWith({ targets: { reports: [] }, fundamentals: null }))
    const api = createResearchExtractHandler({
      resolveOriginalSources: async () => [targetSource()],
    })
    const res = createMockResponse()
    await api(
      {
        method: 'POST',
        body: { report: { code: '2330', text: '本次深度研究目標價1500', date: '2026-10-24' } },
      },
      res
    )
    expect(res.payload.targets.reports).toEqual([])
  })

  it('rejects malformed input before passing it to the server collector', async () => {
    const resolver = vi.fn(async () => [])
    const api = createResearchExtractHandler({ resolveOriginalSources: resolver })
    const res = createMockResponse()
    await api({ method: 'POST', body: { report: { code: {}, text: 'text' } } }, res)
    expect(res.statusCode).toBe(400)
    expect(resolver).not.toHaveBeenCalled()
  })
})

describe('#1171 R2 handler clock and collector boundaries', () => {
  it('uses the server clock rather than a client research day to reject future originals', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-10-24T04:00:00Z'))
      const api = createResearchExtractHandler({
        resolveOriginalSources: async () => [
          targetSource({ id: 'present', date: '2026-10-24' }),
          targetSource({ id: 'future', date: '2026-10-25' }),
        ],
      })
      callAiRaw.mockResolvedValue(
        aiResponseWith({
          targets: {
            reports: [
              targetCandidate({ evidenceId: 'present', date: '2026-10-24' }),
              targetCandidate({ evidenceId: 'future', date: '2026-10-25' }),
            ],
          },
        })
      )
      const res = createMockResponse()
      await api(
        {
          method: 'POST',
          body: {
            report: {
              code: '2330',
              date: '2099-12-31',
              text: 'fixture research',
            },
          },
        },
        res
      )
      expect(res.statusCode).toBe(200)
      expect(res.payload.targets.reports.map((row) => row.date)).toEqual(['2026-10-24'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects conflicting units across originals even when their numeric values agree', () => {
    expect(
      validate({ fundamentals: fundamentalCandidate() }, [
        fundamentalSource(),
        fundamentalSource({ id: 'eps-2', unit: 'TWD/thousand-shares' }),
      ]).fundamentals
    ).toBeNull()
  })

  it('rejects object text before invoking the original-source resolver', async () => {
    const resolver = vi.fn(async () => [])
    const api = createResearchExtractHandler({ resolveOriginalSources: resolver })
    const res = createMockResponse()
    await api({ method: 'POST', body: { report: { code: '2330', text: {} } } }, res)
    expect(res.statusCode).toBe(400)
    expect(resolver).not.toHaveBeenCalled()
  })
})
