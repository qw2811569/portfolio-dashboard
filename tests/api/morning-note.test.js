import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { get, head, list, put } = vi.hoisted(() => ({
  get: vi.fn(),
  head: vi.fn(),
  list: vi.fn(),
  put: vi.fn(),
}))

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobGet: get,
  blobHead: head,
  blobList: list,
  blobPut: put,
}))

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {},
  }
}

function encodeClaimCookie(claim) {
  return `pf_auth_claim=${encodeURIComponent(JSON.stringify(claim))}`
}

function toBlobStream(payload) {
  return new Response(JSON.stringify(payload)).body
}

describe('api/morning-note', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
  })

  afterEach(() => {
    delete process.env.BLOB_READ_WRITE_TOKEN
    delete process.env.VERCEL
    delete process.env.VERCEL_ENV
    delete process.env.CRON_SECRET
    delete process.env.BRIDGE_INTERNAL_TOKEN
  })

  it.each([false, true])(
    'uses the corrected expected close on 2026-10-26 (dual closure: %s)',
    async (both) => {
      vi.resetModules()
      vi.doMock('../../src/lib/twse-holidays.js', async (importOriginal) => {
        const actual = await importOriginal()
        const { holidays: TAIWAN_MARKET_HOLIDAYS, ...api } = actual.buildMarketCalendar({
          records: actual.MARKET_CALENDAR_RECORDS,
          closures: (both ? ['TWSE', 'TPEx'] : ['TWSE']).map((market) => ({
            date: '2026-10-23',
            market,
            refs: ['fixture'],
          })),
        })
        return { ...actual, ...api, TAIWAN_MARKET_HOLIDAYS }
      })
      try {
        get.mockImplementation(async (key) =>
          key === 'snapshot/morning-note/2026-10-22.json'
            ? {
                stream: toBlobStream({
                  marketDate: '2026-10-22',
                  status: 'fresh',
                  portfolios: {
                    me: {
                      date: '2026/10/22',
                      headline: 'Fixture note',
                      staleStatus: 'fresh',
                      sections: {},
                    },
                  },
                }),
              }
            : null
        )
        const { default: handler } = await import('../../api/morning-note.js')
        const res = createMockResponse()
        await handler(
          {
            method: 'GET',
            query: { portfolioId: 'me', date: '2026-10-26' },
            headers: { host: 'localhost:3002' },
          },
          res
        )
        expect(res.statusCode).toBe(200)
        expect(res.payload).toMatchObject({
          requestedTradingDay: '2026-10-26',
          resolvedTradingDay: '2026-10-22',
          snapshotStatus: 'fresh',
          isFallback: !both,
          note: { resolvedTradingDay: '2026-10-22', isFallback: !both },
        })
        expect(get.mock.calls.map(([key]) => key)).toEqual([
          'snapshot/morning-note/2026-10-26.json',
          'snapshot/morning-note/2026-10-25.json',
          'snapshot/morning-note/2026-10-24.json',
          'snapshot/morning-note/2026-10-23.json',
          'snapshot/morning-note/2026-10-22.json',
        ])
      } finally {
        get.mockReset()
        vi.doUnmock('../../src/lib/twse-holidays.js')
        vi.resetModules()
      }
    }
  )

  it('refuses a cron-only credential without a signed claim', async () => {
    // The handler-private predicate this replaces read only VERCEL/VERCEL_ENV, so the
    // VM (NODE_ENV=production, Vercel disconnected) looked like local dev: a cron-only
    // bearer cleared the shared auth gate and then had its missing-claim error swallowed.
    // Authenticated is not entitled — cron-only must be 403 on singleton data.
    process.env.CRON_SECRET = 'cron-only-secret'
    process.env.BRIDGE_INTERNAL_TOKEN = 'bridge-operator-token'

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        query: { portfolioId: '9990', date: '2026-04-24' },
        headers: {
          authorization: 'Bearer cron-only-secret',
          host: 'jcv-dev.example',
        },
      },
      res
    )

    // 401 is `requirePortfolio`'s own status for a missing claim, surfaced unchanged.
    // The primary-account authority describes cron-only as 403; that gap is a shared
    // contract question, not something this handler should decide on its own.
    expect(res.statusCode).toBe(401)
    expect(res.payload).toMatchObject({ code: 'missing_auth_claim' })
  })

  it('still lets the bridge operator token read without a signed claim', async () => {
    // `jcv-morning-note`'s worker calls this route with buildInternalAuthHeaders(),
    // i.e. BRIDGE_INTERNAL_TOKEN — the operator tier, which is entitled to singleton
    // data. Tightening the cron-only tier must not take this path down with it.
    process.env.CRON_SECRET = 'cron-only-secret'
    process.env.BRIDGE_INTERNAL_TOKEN = 'bridge-operator-token'
    get.mockResolvedValueOnce({
      stream: toBlobStream({
        marketDate: '2026-04-24',
        status: 'fresh',
        portfolios: {
          9990: {
            date: '2026/04/24',
            headline: '先看公開資訊節奏',
            summary: '今天以風險摘要為主。',
            staleStatus: 'fresh',
            sections: { todayEvents: [], holdingStatus: [] },
          },
        },
      }),
    })

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        query: { portfolioId: '9990', date: '2026-04-24' },
        headers: {
          authorization: 'Bearer bridge-operator-token',
          host: 'jcv-dev.example',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
  })

  it('returns the insider snapshot when the frontend asks for 9990', async () => {
    get.mockResolvedValueOnce({
      stream: toBlobStream({
        marketDate: '2026-04-24',
        status: 'fresh',
        portfolios: {
          9990: {
            date: '2026/04/24',
            headline: '先看公開資訊節奏',
            summary: '今天以風險摘要為主。',
            staleStatus: 'fresh',
            analysisTrace: {
              steps: {
                qualityWarnings: [
                  {
                    source: 'morningNote.summary',
                    hits: ['難以判斷'],
                  },
                ],
              },
            },
            sections: {
              todayEvents: [],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        },
      }),
    })

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        query: {
          portfolioId: '9990',
          date: '2026-04-24',
        },
        headers: {
          cookie: encodeClaimCookie({ userId: 'demoinsider-chairwoman', role: 'user' }),
          host: 'localhost:3002',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: true,
      marketDate: '2026-04-24',
      requestedTradingDay: '2026-04-24',
      resolvedTradingDay: '2026-04-24',
      isFallback: false,
      portfolioId: '9990',
      snapshotStatus: 'fresh',
      note: {
        portfolioId: '9990',
        policyId: 'demoinsider',
        requestedTradingDay: '2026-04-24',
        resolvedTradingDay: '2026-04-24',
        isFallback: false,
        headline: '先看公開資訊節奏',
        analysisTrace: {
          steps: {
            qualityWarnings: [
              {
                source: 'morningNote.summary',
                hits: ['難以判斷'],
              },
            ],
          },
        },
      },
    })
  })

  it('walks back to the latest prior snapshot instead of returning a missing card', async () => {
    get.mockResolvedValueOnce(null).mockResolvedValueOnce({
      stream: toBlobStream({
        marketDate: '2026-04-25',
        status: 'fresh',
        generatedAt: '2026-04-25T00:30:00.000Z',
        portfolios: {
          me: {
            marketDate: '2026-04-25',
            date: '2026/04/25',
            headline: '延用週六前的備忘',
            summary: '今天沒有新 snapshot，沿用上一個可用 note。',
            staleStatus: 'fresh',
            sections: {
              todayEvents: [{ title: '台積電法說會' }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        },
      }),
    })

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        query: {
          portfolioId: 'me',
          date: '2026-04-26',
        },
        headers: {
          host: 'localhost:3002',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: true,
      marketDate: '2026-04-26',
      requestedTradingDay: '2026-04-26',
      resolvedTradingDay: '2026-04-25',
      // 2026-04-26 is a Sunday (non-trading). Walking back to an earlier close is
      // the normal weekend answer, NOT a 停在前一交易日 rollback, so isFallback stays
      // false (canonical isMarketDateFallback: serverToday must be a trading day).
      isFallback: false,
      portfolioId: 'me',
      snapshotStatus: 'fresh',
      note: {
        portfolioId: 'me',
        marketDate: '2026-04-25',
        date: '2026/04/25',
        requestedTradingDay: '2026-04-26',
        resolvedTradingDay: '2026-04-25',
        isFallback: false,
        staleStatus: 'fresh',
        headline: '延用週六前的備忘',
      },
    })
    expect(res.payload.note.fallbackMessage).toBeNull()
    expect(get.mock.calls.map(([key]) => key)).toEqual([
      'snapshot/morning-note/2026-04-26.json',
      'snapshot/morning-note/2026-04-25.json',
    ])
  })

  it('marks a usable snapshot without status as available, not missing', async () => {
    get.mockResolvedValueOnce({
      stream: toBlobStream({
        marketDate: '2026-04-26',
        portfolios: {
          me: {
            marketDate: '2026-04-26',
            date: '2026/04/26',
            headline: '今天的可用備忘',
            staleStatus: 'fresh',
            sections: {
              todayEvents: [],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        },
      }),
    })

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        query: {
          portfolioId: 'me',
          date: '2026-04-26',
        },
        headers: {
          host: 'localhost:3002',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: true,
      resolvedTradingDay: '2026-04-26',
      isFallback: false,
      snapshotStatus: 'available',
      note: {
        headline: '今天的可用備忘',
      },
    })
  })

  it('skips an empty current portfolio note and keeps walking back', async () => {
    get
      .mockResolvedValueOnce({
        stream: toBlobStream({
          marketDate: '2026-04-26',
          status: 'fresh',
          portfolios: {
            me: {
              sections: {
                malformedEmptySection: {},
              },
            },
          },
        }),
      })
      .mockResolvedValueOnce({
        stream: toBlobStream({
          marketDate: '2026-04-25',
          status: 'fresh',
          portfolios: {
            me: {
              marketDate: '2026-04-25',
              date: '2026/04/25',
              headline: '上一個可用備忘',
              staleStatus: 'fresh',
              sections: {
                todayEvents: [],
                holdingStatus: [],
                watchlistAlerts: [],
                announcements: [],
              },
            },
          },
        }),
      })

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        query: {
          portfolioId: 'me',
          date: '2026-04-26',
        },
        headers: {
          host: 'localhost:3002',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: true,
      requestedTradingDay: '2026-04-26',
      resolvedTradingDay: '2026-04-25',
      // Sunday view → weekend walk-back is normal, not a stale rollback (see above).
      isFallback: false,
      note: {
        headline: '上一個可用備忘',
        resolvedTradingDay: '2026-04-25',
        isFallback: false,
      },
    })
    expect(get.mock.calls.map(([key]) => key)).toEqual([
      'snapshot/morning-note/2026-04-26.json',
      'snapshot/morning-note/2026-04-25.json',
    ])
  })

  it('skips blocked and failed notes until the last good AI note', async () => {
    get
      .mockResolvedValueOnce({
        stream: toBlobStream({
          marketDate: '2026-04-27',
          status: 'blocked',
          portfolios: {
            me: {
              date: '2026/04/27',
              headline: '不可採用的 blocked snapshot 文案',
              staleStatus: 'fresh',
              accuracyStatus: 'pass',
              sections: { holdingStatus: [{ code: '2330' }] },
            },
          },
        }),
      })
      .mockResolvedValueOnce({
        stream: toBlobStream({
          marketDate: '2026-04-26',
          status: 'failed',
          portfolios: {
            me: {
              date: '2026/04/26',
              headline: '晨報暫時無法載入',
              fallbackMessage: '晨報暫時無法載入',
              staleStatus: 'failed',
              sections: { holdingStatus: [{ code: '2330' }] },
            },
          },
        }),
      })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        stream: toBlobStream({
          marketDate: '2026-04-24',
          status: 'fresh',
          portfolios: {
            me: {
              date: '2026/04/24',
              headline: '週五最後一份可用 AI 晨報',
              staleStatus: 'fresh',
              accuracyStatus: 'pass',
              sections: {
                todayEvents: [],
                holdingStatus: [],
                watchlistAlerts: [],
                announcements: [],
              },
            },
          },
        }),
      })

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { portfolioId: 'me', date: '2026-04-27' },
        headers: { host: 'localhost:3002' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: true,
      status: 'walkback-resolved',
      requestedTradingDay: '2026-04-27',
      resolvedTradingDay: '2026-04-24',
      isFallback: true,
      scannedDates: ['2026-04-27', '2026-04-26', '2026-04-25', '2026-04-24'],
      note: {
        headline: '週五最後一份可用 AI 晨報',
        asOf: '2026-04-24',
        isFallback: true,
      },
    })
  })

  it('preserves scannedDates when a walkback read fails', async () => {
    get.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('blob unavailable'))

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        query: {
          portfolioId: 'me',
          date: '2026-04-26',
        },
        headers: {
          host: 'localhost:3002',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: false,
      status: 'read-error',
      error: 'Morning note is temporarily unavailable.',
      errorCode: 'SNAPSHOT_READ_ERROR',
      requestedTradingDay: '2026-04-26',
      resolvedTradingDay: null,
      isFallback: false,
      scannedDates: ['2026-04-26', '2026-04-25'],
      snapshotStatus: 'failed',
      historyStatus: 'unknown',
      loadAvailability: 'temporarily-unavailable',
      note: {
        staleStatus: 'failed',
        staleReasons: ['snapshot_read_failed'],
        loadAvailability: 'temporarily-unavailable',
        scannedDates: ['2026-04-26', '2026-04-25'],
      },
    })
    expect(JSON.stringify(res.payload)).not.toContain('blob unavailable')
  })

  it('does not pretend a bounded window miss is zero-history when the store has older snapshots', async () => {
    get.mockImplementation(async (key) => {
      if (key !== 'snapshot/morning-note/2026-03-01.json') return null
      return {
        stream: toBlobStream({
          marketDate: '2026-03-01',
          status: 'fresh',
          portfolios: {
            me: {
              date: '2026/03/01',
              headline: '上次晨報仍可閱讀',
              summary: '等待最新晨報恢復。',
              staleStatus: 'fresh',
              sections: {},
            },
          },
        }),
      }
    })
    list.mockResolvedValueOnce({
      blobs: [
        {
          pathname: 'snapshot/morning-note/2026-03-01.json',
          uploadedAt: '2026-03-01T00:30:00.000Z',
        },
      ],
      cursor: null,
    })

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        query: { portfolioId: 'me', date: '2026-04-26' },
        headers: { host: 'localhost:3002' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: false,
      status: 'window-exhausted',
      snapshotStatus: 'failed',
      historyStatus: 'has-history',
      loadAvailability: 'temporarily-unavailable',
      resolvedTradingDay: '2026-03-01',
      isFallback: true,
      note: {
        headline: '上次晨報仍可閱讀',
        resolvedTradingDay: '2026-03-01',
        isFallback: true,
        staleStatus: 'fresh',
        loadAvailability: 'temporarily-unavailable',
      },
    })
    expect(res.payload).not.toHaveProperty('emptyReason')
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ prefix: 'snapshot/morning-note/' }))
  })

  it('fails soft instead of showing empty when the full-history probe is unreadable', async () => {
    get.mockResolvedValue(null)
    list.mockRejectedValueOnce(new Error('inventory unavailable'))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { portfolioId: 'me', date: '2026-04-26' },
        headers: { host: 'localhost:3002' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: false,
      status: 'window-exhausted',
      snapshotStatus: 'failed',
      historyStatus: 'unknown',
      loadAvailability: 'temporarily-unavailable',
    })
    expect(JSON.stringify(res.payload)).not.toContain('inventory unavailable')
    expect(consoleError).toHaveBeenCalledWith(
      '[morning-note] full history probe failed:',
      expect.objectContaining({ cause: expect.any(Error) })
    )
  })

  it('returns an empty fallback only when the full-store probe proves zero history', async () => {
    get.mockResolvedValue(null)
    list.mockResolvedValueOnce({ blobs: [], cursor: null })

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        query: {
          portfolioId: 'me',
          date: '2026-04-26',
        },
        headers: {
          host: 'localhost:3002',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: false,
      status: 'window-exhausted',
      marketDate: '2026-04-26',
      requestedTradingDay: '2026-04-26',
      resolvedTradingDay: null,
      isFallback: false,
      portfolioId: 'me',
      snapshotStatus: 'missing',
      historyStatus: 'zero-history',
      loadAvailability: 'zero-history',
      note: {
        portfolioId: 'me',
        requestedTradingDay: '2026-04-26',
        resolvedTradingDay: null,
        isFallback: false,
        staleStatus: 'missing',
        staleReasons: ['snapshot_missing'],
        fallbackMessage: '今天還沒到開盤時間 · 09:00 開盤後會有早盤摘要',
      },
    })
    // maxBack=16 → 17 candidate days (day 0 .. day -16), sized to clear the
    // 9-day Lunar New Year + surrounding weekends (Qwen PR2 review A).
    expect(res.payload.scannedDates).toHaveLength(17)
    expect(get).toHaveBeenCalledTimes(17)
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('walks back across a Lunar-New-Year-sized gap (maxBack=16 reaches a 12-day-old note)', async () => {
    // Viewing on 2026-02-23 (post-LNY) must still resolve to 2026-02-11, the last
    // trading day before the holiday — 12 calendar days back. maxBack=10 would miss it.
    const calls = []
    get.mockImplementation(async () => {
      // first 12 reads (02-23 .. 02-12) → no usable snapshot; 02-11 → usable note
      const idx = calls.length
      calls.push(idx)
      // a backend miss, not an object whose body is JSON null (#1080: that is corrupt content)
      if (idx < 12) return null
      return {
        stream: toBlobStream({
          marketDate: '2026-02-11',
          status: 'fresh',
          portfolios: {
            me: {
              marketDate: '2026-02-11',
              date: '2026/02/11',
              headline: '春節前最後一個交易日備忘',
              staleStatus: 'fresh',
              sections: {
                todayEvents: [],
                holdingStatus: [],
                watchlistAlerts: [],
                announcements: [],
              },
            },
          },
        }),
      }
    })

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { portfolioId: 'me', date: '2026-02-23' },
        headers: { host: 'localhost:3002' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: true,
      resolvedTradingDay: '2026-02-11',
      isFallback: true,
      snapshotStatus: 'fresh',
    })
  })

  it('does NOT flag isFallback on a weekend walk-back to the last full trading close', async () => {
    // The 盤後 honesty bug: viewing on a Saturday (2026-04-25) naturally shows the
    // prior Friday (2026-04-24) close — that is the freshest COMPLETE data, not a
    // 停在前一交易日 rollback. The old code derived isFallback from the raw walkback
    // (resolved !== requested) and cried stale every weekend; the canonical
    // isMarketDateFallback keys off whether serverToday is a trading day, so a
    // Saturday view resolves cleanly with isFallback:false. Contrast the LNY test
    // above where serverToday IS a trading day (Mon 2026-02-23) → genuine fallback.
    get.mockResolvedValueOnce(null).mockResolvedValueOnce({
      stream: toBlobStream({
        marketDate: '2026-04-24',
        status: 'fresh',
        generatedAt: '2026-04-24T00:30:00.000Z',
        portfolios: {
          me: {
            marketDate: '2026-04-24',
            date: '2026/04/24',
            headline: '週五盤後備忘',
            staleStatus: 'fresh',
            sections: {
              todayEvents: [],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        },
      }),
    })

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { portfolioId: 'me', date: '2026-04-25' },
        headers: { host: 'localhost:3002' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: true,
      requestedTradingDay: '2026-04-25',
      resolvedTradingDay: '2026-04-24',
      isFallback: false,
      snapshotStatus: 'fresh',
      note: {
        resolvedTradingDay: '2026-04-24',
        isFallback: false,
      },
    })
  })

  it('DOES flag isFallback when the last trading close is missing over a weekend', async () => {
    // Codex SWEEP-45d review catch: the weekend fix must NOT blanket-suppress fallback.
    // Viewing on Sunday 2026-04-26 when Friday 2026-04-24 (the last trading close) has
    // NO snapshot — a real 08:30 worker/GCS outage — the walk-back falls through Sat
    // and the missing Friday to Thursday 2026-04-23. That IS a stale-over-weekend
    // outage: the reader is a full trading day behind the freshest expected close, so
    // isFallback must stay true. resolveLastTradingDayKey(2026-04-26)=2026-04-24, which
    // is newer than the resolved 2026-04-23 → genuine 停在前一交易日 rollback.
    get
      .mockResolvedValueOnce(null) // 2026-04-26 (Sun) — no snapshot
      .mockResolvedValueOnce(null) // 2026-04-25 (Sat) — no snapshot
      .mockResolvedValueOnce(null) // 2026-04-24 (Fri) — MISSING (the outage)
      .mockResolvedValueOnce({
        stream: toBlobStream({
          marketDate: '2026-04-23',
          status: 'fresh',
          portfolios: {
            me: {
              marketDate: '2026-04-23',
              date: '2026/04/23',
              headline: '週四盤後備忘',
              staleStatus: 'fresh',
              sections: {
                todayEvents: [],
                holdingStatus: [],
                watchlistAlerts: [],
                announcements: [],
              },
            },
          },
        }),
      })

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { portfolioId: 'me', date: '2026-04-26' },
        headers: { host: 'localhost:3002' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: true,
      requestedTradingDay: '2026-04-26',
      resolvedTradingDay: '2026-04-23',
      isFallback: true,
      note: {
        resolvedTradingDay: '2026-04-23',
        isFallback: true,
      },
    })
    expect(get.mock.calls.map(([key]) => key)).toEqual([
      'snapshot/morning-note/2026-04-26.json',
      'snapshot/morning-note/2026-04-25.json',
      'snapshot/morning-note/2026-04-24.json',
      'snapshot/morning-note/2026-04-23.json',
    ])
  })

  it('sanitizes an impossible calendar date instead of trusting the regex shape', async () => {
    // Codex SWEEP-45d review P3: ?date=2026-02-31 passes /^\d{4}-\d{2}-\d{2}$/ but is not a
    // real day. If it became requestedTradingDay, resolveLastTradingDayKey('2026-02-31')
    // returns '' (normalizeTradingDayKey rejects the impossible date) and isFallback would
    // silently collapse to false regardless of how stale the resolved snapshot is. The
    // handler must reject the malformed date and fall back to today.
    get.mockResolvedValue(null) // nothing anywhere → walkback resolves to missing card

    const { default: handler } = await import('../../api/morning-note.js')
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { portfolioId: 'me', date: '2026-02-31' },
        headers: { host: 'localhost:3002' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    // requestedTradingDay must be a real date, never the impossible input.
    expect(res.payload.requestedTradingDay).not.toBe('2026-02-31')
    expect(res.payload.requestedTradingDay).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    // The walk-back must start from the sanitized (today) key, never the bogus one.
    expect(get.mock.calls[0][0]).not.toContain('2026-02-31')
  })

  it('serves fixed-format morning notes with blocks preserved and keeps pre-6/15 legacy notes readable', async () => {
    get.mockResolvedValueOnce({
      stream: toBlobStream({
        schemaVersion: 1,
        marketDate: '2026-12-23',
        status: 'fresh',
        portfolios: {
          me: {
            format: 'fixed-blocks',
            schemaVersion: 1,
            kind: 'morning',
            dataDate: '2026-12-22',
            date: '2026/12/23',
            staleStatus: 'fresh',
            blocks: [{ id: 'summary', type: 'summary', text: '2/2 檔有報價，沒有用 AI。' }],
          },
        },
      }),
    })

    const { default: handler } = await import('../../api/morning-note.js')
    const fixedRes = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { portfolioId: 'me', date: '2026-12-23' },
        headers: { host: 'localhost:3002' },
      },
      fixedRes
    )
    expect(fixedRes.statusCode).toBe(200)
    expect(fixedRes.payload.ok).toBe(true)
    expect(fixedRes.payload.note.format).toBe('fixed-blocks')
    expect(fixedRes.payload.note.dataDate).toBe('2026-12-22')
    expect(fixedRes.payload.note.blocks).toHaveLength(1)

    // Pre-6/15 legacy note without blocks stays readable
    get.mockResolvedValueOnce({
      stream: toBlobStream({
        marketDate: '2026-06-15',
        status: 'fresh',
        portfolios: {
          me: {
            date: '2026/06/15',
            headline: '舊版晨報',
            summary: '舊版摘要',
            staleStatus: 'fresh',
            sections: { todayEvents: [] },
          },
        },
      }),
    })
    const legacyRes = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { portfolioId: 'me', date: '2026-06-15' },
        headers: { host: 'localhost:3002' },
      },
      legacyRes
    )
    expect(legacyRes.statusCode).toBe(200)
    expect(legacyRes.payload.ok).toBe(true)
    expect(legacyRes.payload.note.headline).toBe('舊版晨報')
    expect(legacyRes.payload.note.blocks).toBeUndefined()
  })

  it('returns note: null for unknown custom portfolios after auth without leaking owner note, while keeping auth gate and empty-id owner fallback', async () => {
    process.env.CRON_SECRET = 'cron-only-secret'
    process.env.BRIDGE_INTERNAL_TOKEN = 'bridge-operator-token'
    const { default: handler } = await import('../../api/morning-note.js')

    // 1. Cron-only credential for unknown portfolio MUST still fail auth (401) before returning note: null
    const unauthRes = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { portfolioId: 'p-abc123', portfolioName: '委託人 A', date: '2026-12-23' },
        headers: {
          authorization: 'Bearer cron-only-secret',
          host: 'jcv-dev.example',
        },
      },
      unauthRes
    )
    expect(unauthRes.statusCode).toBe(401)
    expect(unauthRes.payload).toMatchObject({ code: 'missing_auth_claim' })

    // 2. Authorized request for unknown custom portfolio returns note: null / zero-history (no owner leakage)
    const unknownRes = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { portfolioId: 'p-abc123', portfolioName: '委託人 A', date: '2026-12-23' },
        headers: {
          authorization: 'Bearer bridge-operator-token',
          host: 'jcv-dev.example',
        },
      },
      unknownRes
    )
    expect(unknownRes.statusCode).toBe(200)
    expect(unknownRes.payload).toMatchObject({
      ok: true,
      status: 'unknown-portfolio',
      historyStatus: 'zero-history',
      loadAvailability: 'zero-history',
      note: null,
    })

    // 3. Empty portfolioId still resolves to owner ('me')
    get.mockResolvedValueOnce({
      stream: toBlobStream({
        marketDate: '2026-12-23',
        status: 'fresh',
        portfolios: {
          me: {
            marketDate: '2026-12-23',
            date: '2026/12/23',
            headline: '主投組晨報',
            staleStatus: 'fresh',
            sections: { todayEvents: [] },
          },
        },
      }),
    })
    const ownerRes = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { portfolioId: '', date: '2026-12-23' },
        headers: {
          authorization: 'Bearer bridge-operator-token',
          host: 'jcv-dev.example',
        },
      },
      ownerRes
    )
    expect(ownerRes.statusCode).toBe(200)
    expect(ownerRes.payload.portfolioId).toBe('me')
    expect(ownerRes.payload.note.headline).toBe('主投組晨報')
  })
})
