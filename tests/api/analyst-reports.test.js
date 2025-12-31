import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  buildInsightExtractionPromptPayload,
  buildGoogleNewsQueries,
  buildGeminiGroundingPrompt,
  dedupeLatestGeminiReports,
  buildRssUrls,
  extractExplicitTarget,
  mergeLatestReportsByFirm,
  normalizeRssItems,
  normalizeReportDate,
  parseGeminiGroundedReports,
  rankRssItemsForExtraction,
  triggerVmRefresh,
} from '../../api/analyst-reports.js'

describe('api/analyst-reports helpers', () => {
  it('builds 3 relaxed Google News queries with target price first', () => {
    expect(buildGoogleNewsQueries('2330', '台積電')).toEqual([
      '2330 台積電 目標價 when:30d',
      '2330 台積電 投顧 when:30d',
      '2330 台積電 研究報告 when:30d',
    ])

    const urls = buildRssUrls('2330', '台積電')
    expect(urls).toHaveLength(3)
    // Retired in #1066 (404 / 200 with an empty channel); tests/api/analyst-reports-source-health.test.js
    // replays their captured responses to prove the source-health gate reports them.
    expect(urls).not.toContain('https://news.cnyes.com/rss/cat/tw_stock')
    expect(urls).not.toContain('https://money.udn.com/rssfeed/news/1001/5710')
    expect(urls).toEqual(
      expect.arrayContaining([
        expect.stringContaining(encodeURIComponent('2330 台積電 目標價 when:30d')),
        expect.stringContaining(encodeURIComponent('2330 台積電 投顧 when:30d')),
        expect.stringContaining(encodeURIComponent('2330 台積電 研究報告 when:30d')),
      ])
    )
  })

  it('dedupes merged RSS items by url and hash', () => {
    const xmlPayloads = [
      `<?xml version="1.0" encoding="UTF-8"?><rss><channel>
        <item>
          <title>2330 台積電 目標價上修</title>
          <link>https://example.com/report-a</link>
          <pubDate>Tue, 15 Apr 2026 02:00:00 GMT</pubDate>
          <description>台積電目標價上修至 1200 元</description>
          <source>工商時報</source>
        </item>
      </channel></rss>`,
      `<?xml version="1.0" encoding="UTF-8"?><rss><channel>
        <item>
          <title>2330 台積電 目標價上修</title>
          <link>https://example.com/report-a</link>
          <pubDate>Tue, 15 Apr 2026 02:00:00 GMT</pubDate>
          <description>同一篇新聞由另一條 query 打到</description>
          <source>Google News</source>
        </item>
        <item>
          <title>2330 台積電 投顧看多 AI 伺服器</title>
          <link>https://example.com/report-b</link>
          <pubDate>Tue, 15 Apr 2026 03:00:00 GMT</pubDate>
          <description>投顧維持買進</description>
          <source>經濟日報</source>
        </item>
      </channel></rss>`,
    ]

    const items = normalizeRssItems(xmlPayloads, { code: '2330', name: '台積電' })

    expect(items).toHaveLength(2)
    expect(items.map((item) => item.url)).toEqual([
      'https://example.com/report-a',
      'https://example.com/report-b',
    ])
  })

  it('prioritizes explicit target-price items ahead of generic chatter', () => {
    const items = [
      {
        id: 'social',
        title: '3167 大量 - 股市爆料同學會討論今天會不會續噴',
        snippet: '社群喊盤，沒有具體券商看法',
      },
      {
        id: 'target',
        title: '目標價上看319元！大量雙引擎全面點火',
        snippet: 'FTNN 新聞網',
      },
      {
        id: 'research',
        title: '大量法說會重點：背鑽機滿載、交期延至十月',
        snippet: '理財周刊整理法說重點',
      },
    ]

    expect(rankRssItemsForExtraction(items).map((item) => item.id)).toEqual([
      'target',
      'research',
      'social',
    ])
  })

  it('extracts only explicit target prices from real RSS-style headlines', () => {
    const fixtures = [
      'Factset 最新調查：昇達科(3491-TW)EPS預估上修至20元，預估目標價為1700元｜新聞快訊｜豐雲學堂',
      '【10:15 即時新聞】瑞軒(2489)攻上漲停42.9元，營收穩健成長題材帶動買盤迴流＋前波整理區突破引爆技術性軋空',
      '【11:53 即時新聞】鉅橡(8074)亮燈漲停至61.2元，AI伺服器高階材料營收創高＋外資與主力近期回補點火',
    ]

    const extracted = fixtures.map((headline) => extractExplicitTarget(headline))

    expect(extracted).toEqual([1700, null, null])
    expect(extracted.filter((value) => value !== null)).toHaveLength(1)
  })

  it('keeps valid grounded report history per firm', () => {
    expect(
      dedupeLatestGeminiReports([
        {
          firm: '元大投顧',
          target: 1280,
          stance: 'buy',
          date: '2026-04-10',
          source_url: 'https://example.com/report-a',
          evidence: '元大投顧調高目標價至 1280 元',
        },
        {
          firm: '元大投顧',
          target: 1300,
          stance: 'buy',
          date: '2026-04-12',
          source_url: 'https://example.com/report-b',
          evidence: '元大投顧最新目標價 1300 元',
        },
        {
          firm: '',
          target: 1180,
          stance: 'buy',
          date: '2026-04-11',
          source_url: 'https://example.com/invalid',
          evidence: '缺 firm',
        },
      ])
    ).toEqual([
      {
        firm: '元大投顧',
        target: 1280,
        stance: 'buy',
        date: '2026-04-10',
        source_url: 'https://example.com/report-a',
        evidence: '元大投顧調高目標價至 1280 元',
      },
      {
        firm: '元大投顧',
        target: 1300,
        stance: 'buy',
        date: '2026-04-12',
        source_url: 'https://example.com/report-b',
        evidence: '元大投顧最新目標價 1300 元',
      },
    ])
  })

  it('parses grounded gemini json and filters invalid rows', () => {
    const payload = `\`\`\`json
{"reports":[
  {"firm":"凱基投顧","target":980,"stance":"outperform","date":"2026-04-14","source_url":"https://example.com/kgi","evidence":"凱基投顧給 980 元"},
  {"firm":"市場共識","target":"1000","stance":"buy","date":"2026/04/14","source_url":"not-a-url","evidence":"無效"},
  {"firm":"例示投顧","target":120,"stance":"buy","date":"2026-04-14","source_url":"https://https://example.test/news","evidence":"測試"}
]}
\`\`\``

    expect(parseGeminiGroundedReports(payload)).toEqual([
      {
        firm: '凱基投顧',
        target: 980,
        stance: 'outperform',
        date: null,
        rawReportDate: '2026-04-14',
        observationId: '2026-04-14',
        provenance: { evidenceKind: 'unknown', ingestionChannel: 'gemini' },
        source_url: 'https://example.com/kgi',
        evidence: '凱基投顧給 980 元',
      },
    ])
  })

  it('builds the refined Gemini grounding prompt', () => {
    const prompt = buildGeminiGroundingPrompt('3491', '昇達科')
    expect(prompt).toContain('近30天，3491 昇達科')
    expect(prompt).toContain('【Accuracy Gate】')
    expect(prompt).toContain('只輸出 JSON')
    expect(prompt).toContain('不要輸出 markdown')
  })

  it('adds insider compliance guardrails to AI extraction prompts', () => {
    const payload = buildInsightExtractionPromptPayload(
      { code: '9990', name: '示範乙' },
      [
        {
          id: 'rss-1',
          title: '示範乙法說摘要',
          source: '經濟日報',
          publishedAt: '2026-04-15',
          snippet: '只有法說重點，沒有明確 target。',
        },
      ],
      { compliance_mode: 'insider' }
    )

    expect(payload.system).toContain('公司代表 / 合規模式')
    expect(payload.system).toContain('【Accuracy Gate】')
    expect(payload.system.toLowerCase()).not.toContain('insider')
    expect(payload.user).toContain('法規遵循觀察')
    expect(payload.user).toContain('【Accuracy Gate】')
    expect(payload.user.toLowerCase()).not.toContain('insider')
  })

  it('accepts only complete report calendar days', () => {
    expect(normalizeReportDate('2026/04/15')).toBe('2026-04-15')
    expect(normalizeReportDate('2026-02-30')).toBeNull()
    expect(normalizeReportDate('2026-04-15 extra')).toBeNull()
    expect(normalizeReportDate('Wed, 15 Apr 2026 01:00:00 GMT')).toBeNull()
  })

  it('keeps report history per firm across mixed sources', () => {
    expect(
      mergeLatestReportsByFirm([
        {
          firm: '元大投顧',
          target: 950,
          date: '2026-04-10',
          source_url: 'https://example.com/rss-old',
          source: 'rss',
        },
        {
          firm: '元大投顧',
          target: 980,
          date: '2026-04-15',
          source_url: 'https://example.com/cmoney-new',
          source: 'cmoney',
        },
        {
          firm: '凱基投顧',
          target: 1020,
          date: '2026-04-12',
          source_url: 'https://example.com/gemini-kgi',
          source: 'gemini',
        },
      ])
    ).toEqual([
      {
        firm: '元大投顧',
        target: 950,
        date: '2026-04-10',
        stance: 'unknown',
        source_url: 'https://example.com/rss-old',
        evidence: '',
        source: 'rss',
      },
      {
        firm: '元大投顧',
        target: 980,
        date: '2026-04-15',
        stance: 'unknown',
        source_url: 'https://example.com/cmoney-new',
        evidence: '',
        source: 'cmoney',
      },
      {
        firm: '凱基投顧',
        target: 1020,
        date: '2026-04-12',
        stance: 'unknown',
        source_url: 'https://example.com/gemini-kgi',
        evidence: '',
        source: 'gemini',
      },
    ])
  })
})

describe('RC1: triggerVmRefresh timeout hardening', () => {
  const ORIGINAL_ENV = { ...process.env }

  beforeEach(() => {
    process.env.BRIDGE_BASE_URL = 'https://vm.example'
    process.env.BRIDGE_INTERNAL_TOKEN = 'test-token'
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('treats a submit TIMEOUT as "still running" (safe message, no raw DOMException, no local-fallback duplicate)', async () => {
    const timeoutErr = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    })
    const fetchImpl = vi.fn().mockRejectedValue(timeoutErr)

    const err = await triggerVmRefresh({ code: '2330' }, { fetchImpl }).catch((e) => e)

    expect(err).toBeInstanceOf(Error)
    // The fast enqueue may still have created a job, so this is marked still-running (caller returns 503, does
    // NOT relaunch locally). The message must stay safe — no raw abort DOMException leaks.
    expect(err.vmStillRunning).toBe(true)
    expect(err.message).not.toContain('operation was aborted')
    // The POST itself is bounded by an AbortSignal deadline.
    expect(fetchImpl.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  })

  it('treats a submit BODY-read timeout as still-running, not a misleading "missing jobId"', async () => {
    const timeoutErr = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    })
    // POST returns 200 headers (so the job was very likely created), then the body read times out.
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => {
        throw timeoutErr
      },
    })

    const err = await triggerVmRefresh({ code: '2330' }, { fetchImpl }).catch((e) => e)

    expect(err.vmStillRunning).toBe(true)
    // Fail-on-old: `.json().catch(() => null)` swallowed the abort → payload null → threw 'missing jobId'.
    expect(err.message).not.toContain('missing jobId')
  })

  it('retries transient poll errors (non-2xx / network) until a later poll completes — never falls back mid-run', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ jobId: 'job-x', status: 'queued' }) }) // submit
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: 'transient' }) }) // poll#1 500
      .mockRejectedValueOnce(new Error('ECONNRESET')) // poll#2 network reset
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: 'completed', result: { code: '2330', items: [] } }),
      }) // poll#3

    const promise = triggerVmRefresh({ code: '2330' }, { fetchImpl })
    await vi.advanceTimersByTimeAsync(1500)
    await vi.advanceTimersByTimeAsync(1500)
    await vi.advanceTimersByTimeAsync(1500)
    const result = await promise

    // Fail-on-old: v5 threw on a non-2xx / network poll → the handler relaunched the pipeline locally (duplicate).
    // Now a still-running job's transient status errors are retried, and the completed poll returns the result.
    expect(result).toEqual({ code: '2330', items: [] })
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })

  it('DOES surface a genuine job failure (status: failed) so the caller can fall back locally', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ jobId: 'job-f', status: 'queued' }) }) // submit
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: 'failed', error: 'pipeline blew up' }),
      }) // poll → failed

    const promise = triggerVmRefresh({ code: '2330' }, { fetchImpl })
    const err = promise.catch((e) => e)
    await vi.advanceTimersByTimeAsync(1500)
    const resolved = await err

    // A definitively failed VM job is NOT still-running: the caller SHOULD fall back locally (no duplicate,
    // because the VM produced no result). So this must be an ordinary error, not the vmStillRunning marker.
    expect(resolved).toBeInstanceOf(Error)
    expect(resolved.vmStillRunning).toBeUndefined()
    expect(resolved.message).toContain('pipeline blew up')
  })

  it('treats a poll 404 as a lost job (bridge restarted) → ordinary error so the caller CAN fall back', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ jobId: 'job-404', status: 'queued' }),
      }) // submit
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ error: 'Job not found' }),
      }) // poll → 404

    const promise = triggerVmRefresh({ code: '2330' }, { fetchImpl })
    const err = promise.catch((e) => e)
    await vi.advanceTimersByTimeAsync(1500)
    const resolved = await err

    // Holding a jobId proves the single-process worker registered it, so a later 404 = bridge restart (job +
    // runJob gone). Fall back locally (safe, no duplicate) — NOT the vmStillRunning marker, and NOT a 190s wait.
    expect(resolved.vmStillRunning).toBeUndefined()
    expect(resolved.message).toContain('bridge restarted')
  })

  it('falls back on a PROVABLY pre-connect submit error (ECONNREFUSED) — no job was created', async () => {
    const err = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    const fetchImpl = vi.fn().mockRejectedValue(err)

    const resolved = await triggerVmRefresh({ code: '2330' }, { fetchImpl }).catch((e) => e)

    // Pre-connect → the bridge never got the request → no VM job → local fallback is correct (not still-running).
    expect(resolved.vmStillRunning).toBeUndefined()
    expect(resolved.code).toBe('ECONNREFUSED')
  })

  it('treats a submit socket reset (UND_ERR_SOCKET) as still-running — the enqueue may have landed', async () => {
    const err = Object.assign(new Error('fetch failed'), {
      cause: { code: 'UND_ERR_SOCKET' },
    })
    const fetchImpl = vi.fn().mockRejectedValue(err)

    const resolved = await triggerVmRefresh({ code: '2330' }, { fetchImpl }).catch((e) => e)

    // Fail-on-old (v6): a non-timeout error was re-thrown → local fallback → duplicate while the VM job ran.
    expect(resolved.vmStillRunning).toBe(true)
  })

  it('treats a 200 submit with NO jobId (truncated body) as still-running, not a fallback', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ status: 'queued' }) })

    const resolved = await triggerVmRefresh({ code: '2330' }, { fetchImpl }).catch((e) => e)

    expect(resolved.vmStillRunning).toBe(true)
  })

  it('returns still-running EARLY after a bounded run of control-plane failures (does not burn the full deadline)', async () => {
    vi.useFakeTimers()
    // submit ok, then every status poll 500s. With a big total deadline, the bounded failure budget must trip
    // FIRST so the cron does not sit near the outer systemd limit.
    const fetchImpl = vi.fn().mockImplementation((_url, init) => {
      if (init?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ jobId: 'job-5xx', status: 'queued' }),
        })
      }
      return Promise.resolve({
        ok: false,
        status: 500,
        json: async () => ({ error: 'bridge 500' }),
      })
    })

    const promise = triggerVmRefresh({ code: '2330' }, { fetchImpl, totalTimeoutMs: 600_000 })
    const err = promise.catch((e) => e)
    await vi.advanceTimersByTimeAsync(60_000) // far less than 600s, but enough for the 5-failure budget
    const resolved = await err

    expect(resolved.vmStillRunning).toBe(true)
    // 1 submit + at most MAX_CONTROL_PLANE_FAILURES (5) polls, NOT ~400 polls to the 600s deadline.
    expect(fetchImpl.mock.calls.length).toBeLessThanOrEqual(6)
  })

  it('treats a 404 as terminal even when its body is UNPARSEABLE (status checked before parse)', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ jobId: 'j', status: 'queued' }) }) // submit
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => {
          throw new Error('Unexpected end of JSON input')
        },
      }) // poll → 404 with a truncated/empty body

    const promise = triggerVmRefresh({ code: '2330' }, { fetchImpl })
    const err = promise.catch((e) => e)
    await vi.advanceTimersByTimeAsync(1500)
    const resolved = await err

    // Fail-on-old (v7): the json parse ran first, so an unparseable 404 body was miscounted as a transient
    // parse failure (budget) instead of the terminal lost-job. Now status===404 is checked before parsing.
    expect(resolved.vmStillRunning).toBeUndefined() // terminal → caller falls back, not a still-running 503
    expect(resolved.message).toContain('bridge restarted')
  })

  it('counts a malformed 2xx (unknown/missing status) against the budget → early 503, not a 190s burn', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn().mockImplementation((_url, init) => {
      if (init?.method === 'POST') {
        return Promise.resolve({ ok: true, json: async () => ({ jobId: 'j', status: 'queued' }) })
      }
      // A 2xx with NO recognized status (version skew / bug) — must not be treated as "healthy" and reset the
      // budget, or it would spin to the full deadline.
      return Promise.resolve({ ok: true, json: async () => ({}) })
    })

    const promise = triggerVmRefresh({ code: '2330' }, { fetchImpl, totalTimeoutMs: 600_000 })
    const err = promise.catch((e) => e)
    await vi.advanceTimersByTimeAsync(60_000)
    const resolved = await err

    // Fail-on-old (v7): any parseable 2xx reset controlPlaneFailures, so a malformed-200 loop bypassed the
    // budget and burned the whole deadline. Now only queued/running/completed/failed count as healthy.
    expect(resolved.vmStillRunning).toBe(true)
    expect(fetchImpl.mock.calls.length).toBeLessThanOrEqual(6)
  })

  it('treats a parseable submit 5xx as still-running (the job may already be enqueued), not a fallback', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => ({ error: 'bad gateway' }),
    })

    const err = await triggerVmRefresh({ code: '2330' }, { fetchImpl }).catch((e) => e)

    // Fail-on-old (v8): a parseable non-2xx threw → local fallback → duplicate. A 5xx may mean the async submit
    // already enqueued a job (jobs.set runs before the response), so it must be still-running.
    expect(err.vmStillRunning).toBe(true)
  })

  it('still falls back on a submit 4xx (bridge rejected the request — no job created)', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: 'bad request' }),
    })

    const err = await triggerVmRefresh({ code: '2330' }, { fetchImpl }).catch((e) => e)

    expect(err.vmStillRunning).toBeUndefined() // 4xx → definitive rejection → local fallback is safe
    expect(err).toBeInstanceOf(Error)
  })

  it('treats a completed job with a malformed/empty result ({}) as TERMINAL → fallback, not a fake success or 503', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ jobId: 'j', status: 'queued' }) }) // submit
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'completed', result: {} }) }) // completed, bad result

    const promise = triggerVmRefresh({ code: '2330' }, { fetchImpl, totalTimeoutMs: 600_000 })
    const err = promise.catch((e) => e)
    await vi.advanceTimersByTimeAsync(1500)
    const resolved = await err

    // Fail-on-old (v8): `completed && result` returned {} as success. Fail-on-v9: it was routed to the malformed
    // budget → a fake "still running" 503. A completed job is TERMINAL — re-polling won't change it — so it must
    // be an ordinary error → the caller falls back locally (real data), NOT vmStillRunning.
    expect(resolved.vmStillRunning).toBeUndefined()
    expect(resolved.message).toContain('unusable result')
    expect(fetchImpl).toHaveBeenCalledTimes(2) // submit + one poll; no budget loop, no 190s burn
  })

  it('falls back on a 4xx submit even when the body is unreadable (status checked before parse)', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => {
        throw new Error('no body')
      },
    })

    const err = await triggerVmRefresh({ code: '2330' }, { fetchImpl }).catch((e) => e)

    // Fail-on-v9: an unreadable body threw still-running before the status was consulted. A 4xx is a definitive
    // rejection (no job) → fall back, not still-running.
    expect(err.vmStillRunning).toBeUndefined()
    expect(err.message).toContain('rejected')
  })

  it('returns a completed job whose result has an items array (even an empty one is a real success)', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ jobId: 'j', status: 'queued' }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: 'completed', result: { items: [] } }),
      })

    const promise = triggerVmRefresh({ code: '2330' }, { fetchImpl })
    await vi.advanceTimersByTimeAsync(1500)
    const result = await promise

    expect(result).toEqual({ items: [] })
  })

  it('retries on a single poll timeout instead of aborting the whole job (bounded by the outer deadline)', async () => {
    vi.useFakeTimers()
    const timeoutErr = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    })
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ jobId: 'job-1' }) }) // POST → jobId
      .mockRejectedValueOnce(timeoutErr) // poll #1 → per-poll timeout → continue (must NOT throw)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: 'completed', result: { code: '2330', items: [] } }),
      }) // poll #2 → completed

    const promise = triggerVmRefresh({ code: '2330' }, { fetchImpl })
    // Release the two 1500ms inter-poll sleeps.
    await vi.advanceTimersByTimeAsync(1500)
    await vi.advanceTimersByTimeAsync(1500)
    const result = await promise

    expect(result).toEqual({ code: '2330', items: [] })
    // POST + two polls: proves poll #1's timeout was swallowed as a retry, not an abort of the entire job.
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    // Each status poll is independently bounded by its own per-poll deadline.
    expect(fetchImpl.mock.calls[1][1].signal).toBeInstanceOf(AbortSignal)
  })

  it('marks the job "still running" (not a failure) when the total deadline is reached, so the caller does not duplicate', async () => {
    vi.useFakeTimers()
    const timeoutErr = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    })
    const fetchImpl = vi.fn().mockImplementation((_url, init) => {
      // The async submit (POST) returns a jobId; then EVERY status poll (GET) times out — the loop must still
      // terminate at the outer deadline rather than spinning forever.
      if (init?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ jobId: 'job-1', status: 'queued', result: null }),
        })
      }
      return Promise.reject(timeoutErr)
    })

    // Inject a small total deadline so the test is fast and deterministic.
    const promise = triggerVmRefresh({ code: '2330' }, { fetchImpl, totalTimeoutMs: 5000 })
    const err = promise.catch((e) => e)
    await vi.advanceTimersByTimeAsync(6000)
    const resolved = await err

    // A poll-timeout means the VM job is STILL RUNNING — the caller must serve cached, not relaunch locally.
    expect(resolved).toBeInstanceOf(Error)
    expect(resolved.vmStillRunning).toBe(true)
    // Fail-on-old: an unbounded retry would never reject; the outer deadline caps the loop.
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(2)
  })

  it('submits asynchronously (no ?wait=1) — the POST is a fast enqueue, then it polls the jobId', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn().mockImplementation((url, init) => {
      if (init?.method === 'POST') {
        // Fail-on-old: the old POST used `?wait=1` (synchronous). The async submit must NOT.
        expect(String(url)).not.toContain('wait=1')
        return Promise.resolve({
          ok: true,
          json: async () => ({ jobId: 'job-async', status: 'queued', result: null }),
        })
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ status: 'completed', result: { code: '2330', items: [] } }),
      })
    })

    const promise = triggerVmRefresh({ code: '2330' }, { fetchImpl })
    await vi.advanceTimersByTimeAsync(1500)
    const result = await promise

    expect(result).toEqual({ code: '2330', items: [] })
    // The POST is a plain submit and the poll GETs the jobId path.
    expect(fetchImpl.mock.calls[0][1].method).toBe('POST')
    expect(String(fetchImpl.mock.calls[1][0])).toContain('job-async')
  })
})
