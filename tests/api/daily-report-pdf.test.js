// @vitest-environment node

import { describe, expect, it, vi } from 'vitest'
import { __internal } from '../../api/daily-report-pdf.js'

function createMockResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    jsonBody: null,
    setHeader(name, value) {
      this.headers[name] = value
      return this
    },
    status(code) {
      this.statusCode = code
      return this
    },
    end(body) {
      this.body = body
      return this
    },
    json(body) {
      this.jsonBody = body
      return this
    },
  }
}

describe('api/daily-report-pdf · withConcurrencyLimit', () => {
  // The concurrency limiter is module-level state shared between
  // requests. These tests prove FIFO admission + bounded parallelism.

  it('admits up to MAX_CONCURRENT tasks immediately', async () => {
    const { withConcurrencyLimit, MAX_CONCURRENT } = __internal
    const started = []
    const resolvers = []
    const tasks = []
    for (let i = 0; i < MAX_CONCURRENT; i += 1) {
      const fn = vi.fn(
        () =>
          new Promise((resolve) => {
            started.push(i)
            resolvers.push(resolve)
          })
      )
      tasks.push(withConcurrencyLimit(fn))
    }
    // Give the event loop a tick to flush microtasks.
    await Promise.resolve()
    expect(started.length).toBe(MAX_CONCURRENT)
    // Drain so the test does not leak pending tasks into the next case.
    resolvers.forEach((r) => r())
    await Promise.all(tasks)
  })

  it('queues the (MAX_CONCURRENT + 1)th task until a slot frees', async () => {
    const { withConcurrencyLimit, MAX_CONCURRENT } = __internal
    const started = []
    /** @type {Array<() => void>} */
    const resolvers = []
    const inflight = []
    for (let i = 0; i < MAX_CONCURRENT; i += 1) {
      inflight.push(
        withConcurrencyLimit(
          () =>
            new Promise((resolve) => {
              started.push(i)
              resolvers.push(resolve)
            })
        )
      )
    }
    await Promise.resolve()
    expect(started.length).toBe(MAX_CONCURRENT)
    // Enqueue a third task — must NOT start yet.
    const extraStartedFlag = { value: false }
    const extra = withConcurrencyLimit(() => {
      extraStartedFlag.value = true
      return Promise.resolve('extra-done')
    })
    await Promise.resolve()
    expect(extraStartedFlag.value).toBe(false)
    // Free one slot — the queued task must run.
    resolvers[0]()
    await inflight[0]
    await Promise.resolve()
    expect(extraStartedFlag.value).toBe(true)
    await extra
    // Drain remaining slots.
    resolvers.slice(1).forEach((r) => r())
    await Promise.all(inflight)
  })

  it('releases the slot even if the task throws', async () => {
    const { withConcurrencyLimit, MAX_CONCURRENT } = __internal
    await expect(
      withConcurrencyLimit(() => {
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')
    // After the throw, MAX_CONCURRENT fresh slots must be available.
    const started = []
    /** @type {Array<() => void>} */
    const resolvers = []
    const tasks = []
    for (let i = 0; i < MAX_CONCURRENT; i += 1) {
      tasks.push(
        withConcurrencyLimit(
          () =>
            new Promise((resolve) => {
              started.push(i)
              resolvers.push(resolve)
            })
        )
      )
    }
    await Promise.resolve()
    expect(started.length).toBe(MAX_CONCURRENT)
    resolvers.forEach((r) => r())
    await Promise.all(tasks)
  })
})

describe('api/daily-report-pdf · payload injection contract', () => {
  // The renderer cannot run in node (it needs chromium); these contracts
  // are pure boundary checks against the JSON-injection string we build.

  it('escapes the script-end token so an embedded `</script>` cannot break out', () => {
    // The init-script template in renderDailyReportPdf does:
    //   `window.__DAILY_PRINT_PAYLOAD__ = ${JSON.stringify(payload).replace(/</g, '\\u003c')};`
    // Verify the substitution against an adversarial payload.
    const payload = { aiInsight: '</script><script>alert(1)</script>' }
    const serialized = JSON.stringify(payload).replace(/</g, '\\u003c')
    expect(serialized).not.toMatch(/<\/script>/i)
    expect(serialized).toMatch(/\\u003c/)
    // The actual payload value is still recoverable on the page side.
    const recovered = JSON.parse(serialized.replace(/\\u003c/g, '<'))
    expect(recovered.aiInsight).toBe('</script><script>alert(1)</script>')
  })

  it('injects the selected cover before the print page scripts run', () => {
    const script = __internal.buildDailyPrintInitScript({ schemaVersion: 1 }, 'D')
    expect(script).toContain('window.__DAILY_PRINT_COVER__ = "d";')
    expect(script).toContain('window.__DAILY_PRINT_PAYLOAD__ = {"schemaVersion":1};')
  })

  it('omits cover injection when the request does not carry a valid cover', () => {
    const script = __internal.buildDailyPrintInitScript({ schemaVersion: 1 }, undefined)
    expect(script).not.toContain('__DAILY_PRINT_COVER__')
    expect(script).toContain('window.__DAILY_PRINT_PAYLOAD__ = {"schemaVersion":1};')
  })

  it('serializes empty payload without crashing', () => {
    const serialized = JSON.stringify({}).replace(/</g, '\\u003c')
    expect(serialized).toBe('{}')
  })
})

describe('api/daily-report-pdf · coverVariant POST contract', () => {
  it('passes POST coverVariant=D through to the renderer as cover d', async () => {
    const rendered = []
    const renderPdf = vi.fn(async (payload, options) => {
      rendered.push({ payload, options })
      return Buffer.from('%PDF-d')
    })
    const res = createMockResponse()

    await __internal.handleDailyReportPdfRequest(
      {
        method: 'POST',
        headers: { host: '127.0.0.1:3002' },
        body: {
          payload: { schemaVersion: 1 },
          portfolioId: 'me',
          date: '2026/05/07',
          coverVariant: 'D',
        },
      },
      res,
      { renderPdf }
    )

    expect(renderPdf).toHaveBeenCalledTimes(1)
    expect(rendered[0]).toMatchObject({
      payload: { schemaVersion: 1 },
      options: { coverVariant: 'd' },
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['X-PDF-Cover']).toBe('D')
    expect(Buffer.isBuffer(res.body)).toBe(true)
  })

  it('preserves the current default cover when POST omits coverVariant', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-default'))
    const res = createMockResponse()

    await __internal.handleDailyReportPdfRequest(
      {
        method: 'POST',
        headers: { host: '127.0.0.1:3002' },
        body: {
          payload: { schemaVersion: 1 },
          portfolioId: 'me',
          date: '2026/05/07',
        },
      },
      res,
      { renderPdf }
    )

    expect(renderPdf).toHaveBeenCalledWith({ schemaVersion: 1 }, { coverVariant: null })
    expect(res.statusCode).toBe(200)
    expect(res.headers['X-PDF-Cover']).toBeUndefined()
  })
})
