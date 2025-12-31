// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IoTimeoutError } from '../../../../api/_lib/hpi-runner/io.js'
import { LeaseError } from '../../../../api/_lib/hpi-runner/lease.js'
import { createTwseRunFetch } from '../../../../api/_lib/hpi-runner/twse-run-fetch.js'
import { createOfficialRunFetch } from '../../../../api/_lib/hpi-runner/official-run-fetch.js'
import { postTpexJson } from '../../../../src/lib/dataAdapters/twseOfficialUtils.js'
import { fetchListedStocksCatalog } from '../../../../api/_lib/twse-market-data.js'
import { _resetRetrySpacingForTest } from '../../../../api/_lib/retry-with-backoff.js'

beforeEach(() => _resetRetrySpacingForTest())
afterEach(() => {
  // Also restore the clock when Vitest times out a test with a pending request.
  if (vi.isFakeTimers()) vi.useRealTimers()
  vi.restoreAllMocks()
})

describe.each([
  ['TWSE', createTwseRunFetch],
  ['TPEx', createOfficialRunFetch],
])('#1390/#1393 %s run-owned bytes and cancellation contract', (market, createRunFetch) => {
  const A =
    'https://www.twse.com.tw/rwd/zh/exRight/TWT49U?startDate=20260601&endDate=20260602&response=json'
  const B =
    'https://www.twse.com.tw/rwd/zh/exRight/TWT49U?startDate=20260602&endDate=20260603&response=json'
  const C =
    'https://www.twse.com.tw/rwd/zh/exRight/TWT49U?startDate=20260603&endDate=20260604&response=json'
  const DETAIL =
    'https://www.twse.com.tw/rwd/zh/exRight/TWT49UDetail?STK_NO=1773&T1=20250613&response=json'

  const tpex = market === 'TPEx'
  const [urlA, urlB, urlC, urlDetail] = tpex
    ? [
        'https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate=115%2F06%2F01&endDate=115%2F06%2F02',
        'https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate=115%2F06%2F02&endDate=115%2F06%2F03',
        'https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate=115%2F06%2F03&endDate=115%2F06%2F04',
        'https://www.tpex.org.tw/www/zh-tw/bulletin/revivt?startDate=2026%2F06%2F01&endDate=2026%2F06%2F02',
      ]
    : [A, B, C, DETAIL]
  function harness(fetchImpl = async () => new Response('fixture bytes')) {
    let time = Date.parse('2026-10-13T00:00:00Z')
    const sent = []
    const spacingOptions = {
      now: () => time,
      sleep: async (ms) => {
        time += ms
      },
    }
    const network = async (url, options) => {
      sent.push({ url: String(url), at: time, signal: options.signal })
      return fetchImpl(url, options)
    }
    return {
      sent,
      network,
      spacingOptions,
      create: () => createRunFetch({ fetchImpl: network, spacingOptions }),
    }
  }
  it('coalesces concurrent URLs and independently readable bodies; different windows/details stay distinct', async () => {
    const h = harness()
    const fetch = h.create()
    const responses = await Promise.all([
      fetch(urlA),
      fetch(urlA),
      fetch(urlB),
      fetch(urlDetail),
      fetch(urlDetail),
    ])
    expect(await Promise.all(responses.map((r) => r.text()))).toEqual(
      Array(5).fill('fixture bytes')
    )
    expect(h.sent.map((r) => r.url)).toEqual([urlA, urlB, urlDetail])
    expect(h.sent.slice(1).map((r, i) => r.at - h.sent[i].at)).toEqual([1000, 1000])
    expect(await (await fetch(new URL(urlA))).text()).toBe('fixture bytes')
    expect(h.sent).toHaveLength(3)
  })

  it('a new run fetches fresh bytes for the same URL in the same process', async () => {
    let revision = 1
    const h = harness(async () => new Response(`revision ${revision}`))
    const first = h.create()
    expect(await (await first(urlA)).text()).toBe('revision 1')
    revision = 2
    expect(await (await first(urlA)).text()).toBe('revision 1')
    expect(await (await h.create()(urlA)).text()).toBe('revision 2')
    expect(h.sent.map((r) => r.url)).toEqual([urlA, urlA])
  })

  it('shares the existing exchange key with the existing official adapter', async () => {
    const h = harness(async () => new Response('[]'))
    if (tpex)
      await postTpexJson(
        'insti/dailyTrade',
        { date: '20260601' },
        {
          fetchImpl: h.network,
          retryOptions: h.spacingOptions,
        }
      )
    else await fetchListedStocksCatalog({ fetchImpl: h.network, retryOptions: h.spacingOptions })
    await h.create()(urlA)
    expect(h.sent.map((r) => r.url)).toEqual([
      tpex
        ? 'https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?date=2026%2F06%2F01&response=json'
        : 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L',
      urlA,
    ])
    expect(h.sent[1].at - h.sent[0].at).toBe(1000)
  })

  it.each(['http', 'transport', 'body'])(
    'keeps %s failure once per run, and retries only in a new run',
    async (kind) => {
      let failed = true
      const h = harness(async () => {
        if (!failed) return new Response('recovered')
        if (kind === 'http') return new Response('unavailable', { status: 503 })
        if (kind === 'body')
          return new Response(
            new ReadableStream({
              start(c) {
                c.error(new Error('body failed'))
              },
            })
          )
        throw new Error('transport failed')
      })
      const fetch = h.create()
      if (kind === 'http') {
        const a = await fetch(urlA)
        const b = await fetch(urlA)
        expect([a.status, b.status]).toEqual([503, 503])
        expect(await b.text()).toBe('unavailable')
      } else {
        await expect(fetch(urlA)).rejects.toThrow(`${kind} failed`)
        await expect(fetch(urlA)).rejects.toThrow(`${kind} failed`)
      }
      expect(h.sent).toHaveLength(1)
      failed = false
      expect(await (await h.create()(urlA)).text()).toBe('recovered')
      expect(h.sent).toHaveLength(2)
    }
  )

  it('bypasses other/lookalike hosts and does not memoize official POST', async () => {
    const h = harness()
    const fetch = h.create()
    for (const url of [
      tpex ? 'https://tpex.org.tw.invalid/a' : 'https://www.tpex.org.tw/a',
      'https://api.finmindtrade.com/api/v4/data',
      'https://twse.com.tw.invalid/a',
      'https://eviltwse.com.tw/a',
      'https://eviltpex.org.tw/a',
    ]) {
      await fetch(url)
      await fetch(url)
    }
    expect(h.sent).toHaveLength(10)
    expect(new Set(h.sent.map((r) => r.at)).size).toBe(1)
    await fetch(urlA, { method: 'POST' })
    await fetch(urlA, { method: 'POST' })
    expect(h.sent.slice(-2).map((r) => r.url)).toEqual([urlA, urlA])
    expect(h.sent.at(-1).at - h.sent.at(-2).at).toBe(1000)
  })

  it('rejects invalid objects before the external fetch', async () => {
    const h = harness()
    await expect(h.create()({ url: urlA })).rejects.toThrow(TypeError)
    expect(h.sent).toEqual([])
  })

  it('rejects an aborted cache hit and a caller cancelled while sharing an in-flight body', async () => {
    let finish
    const h = harness(
      async () =>
        new Response(
          new ReadableStream({
            start(c) {
              finish = () => {
                c.enqueue(new TextEncoder().encode('body'))
                c.close()
              }
            },
          })
        )
    )
    const fetch = h.create()
    const first = fetch(urlA)
    await vi.waitFor(() => expect(h.sent).toHaveLength(1))
    const caller = new AbortController()
    const second = fetch(urlA, { signal: caller.signal })
    caller.abort(new Error('caller cancelled'))
    try {
      expect(
        await Promise.race([
          second.then(
            () => 'resolved',
            (error) => error.message
          ),
          new Promise((resolve) => setImmediate(() => resolve('still pending'))),
        ])
      ).toBe('caller cancelled')
    } finally {
      finish()
    }
    expect(await (await first).text()).toBe('body')
    await expect(fetch(urlA, { signal: caller.signal })).rejects.toThrow('caller cancelled')
    expect(h.sent).toHaveLength(1)
  })

  it.each([
    ['envelope deadline', () => new IoTimeoutError('envelope 2026-06-02', 120000)],
    ['fencing poison', () => new LeaseError('cas_conflict', 'renewal before write: taken over')],
    ['worker stop', () => undefined], // controller.abort() produces DOMException AbortError.
  ])(
    'P1 (%s): portfolio A aborted mid-flight; a later live caller gets fresh bytes',
    async (_label, reasonOf) => {
      const h = harness((_url, { signal }) => {
        if (h.sent.length === 1)
          return new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          )
        return Promise.resolve(new Response('fresh'))
      })
      const fetch = h.create()
      const portfolioA = new AbortController()
      const first = fetch(urlA, { signal: portfolioA.signal }).then(
        () => 'resolved',
        (error) => error
      )
      await vi.waitFor(() => expect(h.sent).toHaveLength(1))
      portfolioA.abort(reasonOf())
      expect(await first).toBe(portfolioA.signal.reason)
      const later = await fetch(urlA, { signal: new AbortController().signal }).then(
        (response) => response.text(),
        (error) => `REJECTED: ${error.name}`
      )
      expect({ later, sends: h.sent.length }).toEqual({ later: 'fresh', sends: 2 })
      expect(h.sent[1].at - h.sent[0].at).toBe(1000)
    }
  )

  it('an unsent non-abort failure goes to its owner once; the owner does not re-enter its own entry', async () => {
    let time = 0
    let sleepCalls = 0
    const sent = []
    const fetch = createRunFetch({
      fetchImpl: async (url) => {
        sent.push(String(url))
        return new Response('ok')
      },
      spacingOptions: {
        now: () => time,
        sleep: async (ms) => {
          sleepCalls += 1
          if (sleepCalls === 1) throw new Error('spacing wait failed')
          time += ms
        },
      },
    })
    await fetch(urlB)
    // C observes A's rejected queue tail before the test resets spacing state.
    const [first, next] = await Promise.all(
      [fetch(urlA), fetch(urlC)].map((pending) =>
        pending.then(
          (response) => response.text(),
          (error) => `REJECTED: ${error.message}`
        )
      )
    )
    const later = await fetch(urlA).then(
      (response) => response.text(),
      (error) => `REJECTED: ${error.message}`
    )
    expect({ first, next, later, sleepCalls, sent }).toEqual({
      first: 'REJECTED: spacing wait failed',
      next: 'ok',
      later: 'ok',
      sleepCalls: 3,
      sent: [urlB, urlC, urlA],
    })
  })

  it('a live caller already sharing a cancelled owner retries the removed pending entry', async () => {
    const h = harness((_url, { signal }) => {
      if (h.sent.length === 1)
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        )
      return Promise.resolve(new Response('fresh'))
    })
    const fetch = h.create()
    const owner = new AbortController()
    const first = fetch(urlA, { signal: owner.signal })
    await vi.waitFor(() => expect(h.sent).toHaveLength(1))
    const shared = [fetch(urlA), fetch(urlA)].map((pending) =>
      pending.then(
        (response) => response.text(),
        (error) => `REJECTED: ${error.message}`
      )
    )
    owner.abort(new Error('owner cancelled'))
    await expect(first).rejects.toThrow('owner cancelled')
    expect(await Promise.all(shared)).toEqual(['fresh', 'fresh'])
    expect(h.sent.map(({ url }) => url)).toEqual([urlA, urlA])
    expect(h.sent[1].at - h.sent[0].at).toBe(1000)
  })

  it.each([
    ['caller cancellation', new Error('caller cancelled while queued')],
    ['adapter timeout', new DOMException('adapter timed out while queued', 'TimeoutError')],
  ])('P2: %s while QUEUED (zero sends) does not retain the URL failure', async (_label, reason) => {
    const sent = []
    let time = 0
    let held
    const fetch = createRunFetch({
      fetchImpl: async (url) => {
        sent.push(String(url))
        return new Response('ok')
      },
      spacingOptions: {
        now: () => time,
        sleep: (ms) => {
          if (!held)
            return new Promise((resolve) => {
              held = () => {
                time += ms
                resolve()
              }
            })
          time += ms
          return Promise.resolve()
        },
      },
    })
    await fetch(urlB)
    const caller = new AbortController()
    const queued = fetch(urlA, { signal: caller.signal })
    await vi.waitFor(() => expect(held).toBeTypeOf('function'))
    caller.abort(reason)
    await expect(queued).rejects.toThrow(reason.message)
    expect(sent.filter((url) => url === urlA)).toEqual([])
    held()
    const later = await fetch(urlA).then(
      (response) => response.text(),
      (error) => `REJECTED: ${error.message}`
    )
    expect({ later, sendsOfA: sent.filter((url) => url === urlA).length }).toEqual({
      later: 'ok',
      sendsOfA: 1,
    })
  })

  it('retains a sent adapter TimeoutError for live callers until the next run', async () => {
    const reason = new DOMException('adapter timed out', 'TimeoutError')
    const h = harness((_url, { signal }) => {
      if (h.sent.length === 1)
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        )
      return Promise.resolve(new Response('recovered'))
    })
    const fetch = h.create()
    const adapter = new AbortController()
    const first = fetch(urlA, { signal: adapter.signal })
    await vi.waitFor(() => expect(h.sent).toHaveLength(1))
    adapter.abort(reason)
    await expect(first).rejects.toBe(reason)
    await expect(fetch(urlA)).rejects.toBe(reason)
    expect(h.sent).toHaveLength(1)
    expect(await (await h.create()(urlA)).text()).toBe('recovered')
    expect(h.sent).toHaveLength(2)
  })

  it('a cancellation while queued never sends another request', async () => {
    let release
    let time = Date.parse('2026-10-13T00:00:00Z')
    const sent = []
    const fetch = createRunFetch({
      fetchImpl: async (url) => {
        sent.push(String(url))
        return new Response('ok')
      },
      spacingOptions: {
        now: () => time,
        sleep: (ms) =>
          new Promise((resolve) => {
            release = () => {
              time += ms
              resolve()
            }
          }),
      },
    })
    await fetch(urlA)
    const caller = new AbortController()
    const pending = fetch(urlB, { signal: caller.signal })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    caller.abort(new Error('queue cancelled'))
    await expect(pending).rejects.toThrow('queue cancelled')
    release()
    await Promise.resolve()
    expect(sent).toEqual([urlA])
  })
})

describe('#1393 official factory exchange selection', () => {
  it('spaces TWSE and TPEx independently in one run and handles root/subdomains', async () => {
    let time = 0
    const sent = []
    const fetch = createOfficialRunFetch({
      fetchImpl: async (url) => {
        sent.push({ url: String(url), at: time })
        return new Response('fixture')
      },
      spacingOptions: {
        now: () => time,
        sleep: async (ms) => {
          time += ms
        },
      },
    })
    const urls = [
      'https://twse.com.tw/a',
      'https://www.twse.com.tw/b',
      'https://tpex.org.tw/a',
      'https://www.tpex.org.tw/b',
    ]
    for (const url of urls) await fetch(url)
    for (const url of urls) await fetch(url)
    expect(sent).toEqual(urls.map((url, i) => ({ url, at: [0, 1000, 1000, 2000][i] })))
  })

  it('the default TPEx clock spaces actual fake-fetch sends without injected now/sleep', async () => {
    // Exercise the default Date.now and setTimeout paths on the same clock.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const start = Date.parse('2026-01-01T00:00:00Z')
    vi.setSystemTime(start)
    const sent = []
    const fetch = createOfficialRunFetch({
      fetchImpl: async (url) => {
        sent.push({ url: String(url), at: Date.now() })
        return new Response('fixture')
      },
    })
    const a = 'https://www.tpex.org.tw/a'
    const b = 'https://www.tpex.org.tw/b'
    await fetch(a)
    const responses = Promise.allSettled([fetch(a), fetch(b)])

    await vi.advanceTimersByTimeAsync(999)
    expect(sent).toEqual([{ url: a, at: start }])

    await vi.advanceTimersByTimeAsync(1)
    expect(sent).toEqual([
      { url: a, at: start },
      { url: b, at: start + 1000 },
    ])
    expect(await responses).toMatchObject([{ status: 'fulfilled' }, { status: 'fulfilled' }])
  })
})
