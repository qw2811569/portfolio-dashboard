import { afterEach, describe, expect, it, vi } from 'vitest'

const ORIGINAL_ENV = { ...process.env }

async function loadProviderWithEnv(env) {
  vi.resetModules()
  process.env = {
    ...ORIGINAL_ENV,
    VITEST: '1',
    ...env,
  }
  const provider = await import('../../api/_lib/ai-provider.js')
  return provider
}

describe('api/_lib/ai-provider.js', () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('uses Opus 4.8 as the default analysis model', async () => {
    const { DEFAULT_MODEL, getAiConfig } = await loadProviderWithEnv({
      AI_MODE: '',
    })

    const config = getAiConfig()

    expect(DEFAULT_MODEL).toBe('claude-opus-4-8')
    expect(config.model).toBe('claude-opus-4-8')
  })

  it('preserves AI_MODE as an explicit operational override', async () => {
    const { getAiConfig } = await loadProviderWithEnv({
      AI_MODE: 'claude-sonnet-4-6',
    })

    const config = getAiConfig()

    expect(config.model).toBe('claude-sonnet-4-6')
  })

  it('attaches the resolved model to raw responses when upstream omits it', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'msg_1',
        content: [{ type: 'text', text: '完成分析' }],
      }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const { callAiRaw } = await loadProviderWithEnv({
      AI_API_KEY: 'test-key',
      AI_MODE: '',
    })

    const data = await callAiRaw({
      system: 'system',
      messages: [{ role: 'user', content: 'user' }],
      maxTokens: 100,
      allowThinking: false,
    })

    expect(data).toMatchObject({
      id: 'msg_1',
      model: 'claude-opus-4-8',
    })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('claude-opus-4-8')
  })

  it('preserves the upstream raw response model when present', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'msg_1',
        model: 'claude-opus-4-8-20260605',
        content: [{ type: 'text', text: '完成分析' }],
      }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const { callAiRaw } = await loadProviderWithEnv({
      AI_API_KEY: 'test-key',
      AI_MODE: '',
    })

    const data = await callAiRaw({
      system: 'system',
      messages: [{ role: 'user', content: 'user' }],
      maxTokens: 100,
      allowThinking: false,
    })

    expect(data.model).toBe('claude-opus-4-8-20260605')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('claude-opus-4-8')
  })

  it('attaches numeric HTTP status to errors thrown by callAiRaw on 429 and non-JSON 503 responses', async () => {
    const fetch429 = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({ error: { message: 'rate limited' } }),
    })
    vi.stubGlobal('fetch', fetch429)
    const { callAiRaw: call429 } = await loadProviderWithEnv({
      AI_API_KEY: 'test-key',
      AI_MODE: '',
    })
    await expect(
      call429({
        system: 'system',
        messages: [{ role: 'user', content: 'user' }],
        maxTokens: 100,
        allowThinking: false,
      })
    ).rejects.toMatchObject({ status: 429 })

    const fetch503 = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => {
        throw new SyntaxError('Unexpected token <')
      },
    })
    vi.stubGlobal('fetch', fetch503)
    const { callAiRaw: call503 } = await loadProviderWithEnv({
      AI_API_KEY: 'test-key',
      AI_MODE: '',
    })
    await expect(
      call503({
        system: 'system',
        messages: [{ role: 'user', content: 'user' }],
        maxTokens: 100,
        allowThinking: false,
      })
    ).rejects.toMatchObject({ status: 503 })
  })

  it('RC1: callAiRaw keeps the deadline over the body read — an abort there surfaces as a timeout', async () => {
    // Server returned headers then stalls/aborts the body. Fail-on-old: the old code cleared the timer BEFORE
    // response.json() (so a hung body never aborted) and awaited json() with no try (so a raw abort — not the
    // 逾時 message — propagated). The fix keeps the timer armed through the body read and classifies the abort.
    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => {
        throw abortErr
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    const { callAiRaw } = await loadProviderWithEnv({ AI_API_KEY: 'test-key', AI_MODE: '' })
    await expect(
      callAiRaw({
        system: 'system',
        messages: [{ role: 'user', content: 'user' }],
        maxTokens: 100,
        allowThinking: false,
      })
    ).rejects.toThrow('逾時')
  })

  it('RC1: the streaming fetch is bounded by an AbortSignal (a stalled stream cannot hang forever)', async () => {
    // Fail-on-old: callAiRawStream previously issued a fetch with NO signal and iterated the SSE body with no
    // idle deadline, so a stalled connection would hang the generator (and every consumer) indefinitely.
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: message_stop\ndata: {}\n\n'))
        controller.close()
      },
    })
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, body: stream })
    vi.stubGlobal('fetch', fetchMock)
    const { callAiRawStream } = await loadProviderWithEnv({ AI_API_KEY: 'test-key', AI_MODE: '' })
    const gen = await callAiRawStream({
      system: 'system',
      messages: [{ role: 'user', content: 'user' }],
      maxTokens: 100,
      allowThinking: false,
    })

    for await (const _event of gen) {
      // drain the stream so the generator's finally clears the idle timer
    }
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  })

  it('RC1: streaming arms a generous initial (TTFB) deadline, then switches to a shorter idle deadline per event', async () => {
    // Guards the R2 blocker fix: a SINGLE 60s deadline armed before the fetch would abort a legitimate
    // extended-thinking stream that takes >60s to emit its first byte. The fix arms a generous INITIAL
    // (time-to-first-byte) deadline first, then — once events start flowing — resets to a shorter IDLE
    // deadline on every event. This asserts BOTH the initial value and the transition deterministically
    // via the timer-arm calls, without depending on abort propagation into a mocked ReadableStream.
    vi.useFakeTimers()
    try {
      const setSpy = vi.spyOn(globalThis, 'setTimeout')
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('event: message_stop\ndata: {}\n\n'))
          controller.close()
        },
      })
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, body: stream })
      vi.stubGlobal('fetch', fetchMock)
      const { callAiRawStream } = await loadProviderWithEnv({ AI_API_KEY: 'test-key', AI_MODE: '' })
      const gen = await callAiRawStream({
        system: 'system',
        messages: [{ role: 'user', content: 'user' }],
        maxTokens: 100,
        allowThinking: false,
      })
      for await (const _event of gen) {
        // drain so resetIdleDeadline() runs on the emitted event
      }
      // Only the abort-deadline arms use these two exact delays (120s initial / 60s idle).
      const armedDelays = setSpy.mock.calls
        .map(([, delay]) => delay)
        .filter((delay) => delay === 120_000 || delay === 60_000)
      // The FIRST armed deadline is the generous TTFB window — it must cover extended-thinking latency.
      expect(armedDelays[0]).toBe(120_000)
      // Once an event arrives, the idle deadline (shorter) takes over.
      expect(armedDelays).toContain(60_000)
      // Fail-on-old: a single 60s TTFB deadline would have made the initial arm 60_000 and killed thinking.
      expect(armedDelays[0]).toBeGreaterThan(60_000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('RC1: a stream that stalls after its first event is aborted by the idle deadline and surfaces a timeout', async () => {
    // End-to-end idle-abort path: after the first event arms the 60s idle deadline, the stream goes quiet.
    // We wire the mock body to the fetch signal (as real fetch does) so the INTERNAL idle-timer abort actually
    // errors the stream read — a plain ReadableStream would just hang and never exercise the abort→逾時 branch.
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn().mockImplementation((_url, init) => {
        const { signal } = init
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                'event: message_start\ndata: {"message":{"id":"m","role":"assistant"}}\n\n'
              )
            )
            // Then stall. When the idle deadline aborts the internal controller, propagate as a stream error.
            signal.addEventListener('abort', () => {
              controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))
            })
          },
        })
        return Promise.resolve({ ok: true, body })
      })
      vi.stubGlobal('fetch', fetchMock)
      const { callAiRawStream } = await loadProviderWithEnv({ AI_API_KEY: 'test-key', AI_MODE: '' })
      const gen = await callAiRawStream({
        system: 'system',
        messages: [{ role: 'user', content: 'user' }],
        maxTokens: 100,
        allowThinking: false,
      })
      const first = await gen.next() // consumes message-start → resetIdleDeadline arms the 60s idle timer
      expect(first.value?.type).toBe('message-start')
      const pending = gen.next() // the next read stalls (stream is quiet)
      // Attach the rejection handler BEFORE advancing so the rejection is never unhandled.
      const assertion = expect(pending).rejects.toThrow('逾時')
      // Advancing past the 60s idle deadline fires the internal abort → stream errors → generator throws timeout.
      await vi.advanceTimersByTimeAsync(60_000)
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })

  it('RC1: a non-2xx whose error body stalls still surfaces a timeout (the error read is bounded, not a hang)', async () => {
    // Fail-on-old: the non-ok path cleared the idle timer and THEN awaited parseAiErrorResponse, which does an
    // unbounded response.text(). A 429/500 that returns headers then stalls its body would hang callAiRawStream
    // forever. The fix reads the error body while the deadline is still armed and classifies the abort.
    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => {
        throw abortErr
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    const { callAiRawStream } = await loadProviderWithEnv({ AI_API_KEY: 'test-key', AI_MODE: '' })
    await expect(
      callAiRawStream({
        system: 'system',
        messages: [{ role: 'user', content: 'user' }],
        maxTokens: 100,
        allowThinking: false,
      })
    ).rejects.toThrow('逾時')
  })

  it('RC1: a non-2xx whose error body STALLS is aborted by the still-armed deadline (real timer, not just relabel)', async () => {
    // Wire the mock error response's text() to the fetch signal (as real fetch does) so the INTERNAL initial
    // deadline — armed before the body read — actually aborts a stalled error body. Fail-on-old: the old code
    // cleared the timer BEFORE parseAiErrorResponse's response.text(), so a stalled 429 body would hang forever
    // (this test would never settle); only reading the body under the armed timer lets the deadline fire.
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn().mockImplementation((_url, init) => {
        const { signal } = init
        return Promise.resolve({
          ok: false,
          status: 429,
          text: () =>
            new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () =>
                reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
              )
            }),
        })
      })
      vi.stubGlobal('fetch', fetchMock)
      const { callAiRawStream } = await loadProviderWithEnv({ AI_API_KEY: 'test-key', AI_MODE: '' })
      const promise = callAiRawStream({
        system: 'system',
        messages: [{ role: 'user', content: 'user' }],
        maxTokens: 100,
        allowThinking: false,
      })
      const assertion = expect(promise).rejects.toThrow('逾時')
      await vi.advanceTimersByTimeAsync(120_000) // initial deadline fires → abort → stalled text() rejects
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })

  it('RC1: a stream that never sends its first byte is aborted by the 120s initial (TTFB) deadline firing', async () => {
    // Complements the setTimeout-spy test (which proves the 120s value): this proves the initial deadline
    // actually FIRES and tears down a no-first-byte stream. Fail-on-old: the old streaming fetch had no signal,
    // so a silent connection hung forever.
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn().mockImplementation((_url, init) => {
        const { signal } = init
        const body = new ReadableStream({
          start(controller) {
            // Never enqueue — no first byte ever arrives.
            signal.addEventListener('abort', () =>
              controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))
            )
          },
        })
        return Promise.resolve({ ok: true, body })
      })
      vi.stubGlobal('fetch', fetchMock)
      const { callAiRawStream } = await loadProviderWithEnv({ AI_API_KEY: 'test-key', AI_MODE: '' })
      const gen = await callAiRawStream({
        system: 'system',
        messages: [{ role: 'user', content: 'user' }],
        maxTokens: 100,
        allowThinking: false,
      })
      const pending = gen.next()
      const assertion = expect(pending).rejects.toThrow('逾時')
      await vi.advanceTimersByTimeAsync(120_000)
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })

  it('RC1: an external abort signal (browser disconnect) tears down a stalled stream immediately, no timer wait', async () => {
    // Proves callAiRawStream honors the caller's signal: aborting it while the stream is stalled BETWEEN events
    // aborts the upstream at once — without advancing any timer. Fail-on-old: before the signal param, an
    // external abort did nothing, so a stall would sit until the next event or the 60s idle deadline.
    const external = new AbortController()
    const fetchMock = vi.fn().mockImplementation((_url, init) => {
      const { signal } = init
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'event: message_start\ndata: {"message":{"id":"m","role":"assistant"}}\n\n'
            )
          )
          // Then stall; only an abort (internal deadline OR the external signal) errors the stream.
          signal.addEventListener('abort', () =>
            controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          )
        },
      })
      return Promise.resolve({ ok: true, body })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { callAiRawStream } = await loadProviderWithEnv({ AI_API_KEY: 'test-key', AI_MODE: '' })
    const gen = await callAiRawStream({
      system: 'system',
      messages: [{ role: 'user', content: 'user' }],
      maxTokens: 100,
      allowThinking: false,
      signal: external.signal,
    })
    const first = await gen.next()
    expect(first.value?.type).toBe('message-start')
    const pending = gen.next() // stalls between events
    const assertion = expect(pending).rejects.toThrow('逾時')
    external.abort() // browser disconnect — immediate, no fake-timer advance
    await assertion
  })

  it('RC1: abandoning the stream early aborts the upstream connection (no orphaned billing socket)', async () => {
    // Fail-on-old: the generator finally only cleared the timer, so a consumer that breaks after one event left
    // the Anthropic socket streaming with no reader. The finally now also controller.abort()s the upstream.
    let capturedSignal = null
    const fetchMock = vi.fn().mockImplementation((_url, init) => {
      capturedSignal = init.signal
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'event: message_start\ndata: {"message":{"id":"m","role":"assistant"}}\n\n'
            )
          )
          // Deliberately do NOT close — a live stream the consumer walks away from.
        },
      })
      return Promise.resolve({ ok: true, body })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { callAiRawStream } = await loadProviderWithEnv({ AI_API_KEY: 'test-key', AI_MODE: '' })
    const gen = await callAiRawStream({
      system: 'system',
      messages: [{ role: 'user', content: 'user' }],
      maxTokens: 100,
      allowThinking: false,
    })
    const first = await gen.next()
    expect(first.value?.type).toBe('message-start')
    expect(capturedSignal.aborted).toBe(false)
    await gen.return() // consumer stops early → generator finally runs
    expect(capturedSignal.aborted).toBe(true) // upstream connection torn down
  })

  it('attaches the resolved model to streaming message metadata when upstream omits it', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            'event: message_start\n' + 'data: {"message":{"id":"msg_1","role":"assistant"}}\n\n'
          )
        )
        // A complete stream MUST terminate with message_stop; without it the generator now fails closed
        // (truncation guard). Emit it so this metadata test models a real, complete response.
        controller.enqueue(new TextEncoder().encode('event: message_stop\ndata: {}\n\n'))
        controller.close()
      },
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      body: stream,
    })
    vi.stubGlobal('fetch', fetchMock)
    const { callAiRawStream } = await loadProviderWithEnv({
      AI_API_KEY: 'test-key',
      AI_MODE: '',
    })

    const events = []
    const upstream = await callAiRawStream({
      system: 'system',
      messages: [{ role: 'user', content: 'user' }],
      maxTokens: 100,
      allowThinking: false,
    })
    for await (const event of upstream) {
      events.push(event)
    }

    expect(events).toEqual([
      {
        type: 'message-start',
        message: {
          id: 'msg_1',
          role: 'assistant',
          model: 'claude-opus-4-8',
        },
      },
      { type: 'message-stop' },
    ])
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('claude-opus-4-8')
  })

  it('preserves the upstream streaming message model when present', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            'event: message_start\n' +
              'data: {"message":{"id":"msg_1","role":"assistant","model":"claude-opus-4-8-20260605"}}\n\n'
          )
        )
        controller.enqueue(new TextEncoder().encode('event: message_stop\ndata: {}\n\n'))
        controller.close()
      },
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      body: stream,
    })
    vi.stubGlobal('fetch', fetchMock)
    const { callAiRawStream } = await loadProviderWithEnv({
      AI_API_KEY: 'test-key',
      AI_MODE: '',
    })

    const events = []
    const upstream = await callAiRawStream({
      system: 'system',
      messages: [{ role: 'user', content: 'user' }],
      maxTokens: 100,
      allowThinking: false,
    })
    for await (const event of upstream) {
      events.push(event)
    }

    expect(events[0]?.message?.model).toBe('claude-opus-4-8-20260605')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('claude-opus-4-8')
  })

  it('A11: a clean EOF WITHOUT message_stop FAILS CLOSED (truncation guard), not a silent complete', async () => {
    // The upstream/proxy closes the SSE mid-response: message_start + a text delta arrive, but NO message_stop.
    // Without the guard the consumer would emit `done` and surface a TRUNCATED analysis as if it were complete.
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            'event: message_start\n' + 'data: {"message":{"id":"msg_1","role":"assistant"}}\n\n'
          )
        )
        controller.enqueue(
          new TextEncoder().encode(
            'event: content_block_delta\n' +
              'data: {"delta":{"type":"text_delta","text":"partial"},"index":0}\n\n'
          )
        )
        controller.close() // NO message_stop → truncated stream
      },
    })
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, body: stream })
    vi.stubGlobal('fetch', fetchMock)
    const { callAiRawStream } = await loadProviderWithEnv({ AI_API_KEY: 'test-key', AI_MODE: '' })

    const upstream = await callAiRawStream({
      system: 'system',
      messages: [{ role: 'user', content: 'user' }],
      maxTokens: 100,
      allowThinking: false,
    })

    const drain = async () => {
      for await (const event of upstream) {
        void event // drain until it throws
      }
    }
    await expect(drain()).rejects.toThrow(/message_stop|截斷/)
  })

  it('prefers explicit AI_API_KEY over provider-specific keys', async () => {
    const { getAiConfig } = await loadProviderWithEnv({
      AI_API_KEY: 'generic-key',
      ANTHROPIC_API_KEY: 'anthropic-key',
      ANTHROPIC_VM_KEY_FALLBACK: 'vm-fallback-key',
    })

    const config = getAiConfig()

    expect(config.apiKey).toBe('generic-key')
    expect(config.apiKeyEnv).toBe('AI_API_KEY')
  })

  it('uses the VM fallback key in local runtime before a shell Anthropic key', async () => {
    const { getAiConfig } = await loadProviderWithEnv({
      AI_API_KEY: '',
      ANTHROPIC_API_KEY: 'low-credit-shell-key',
      ANTHROPIC_VM_KEY_FALLBACK: 'vm-fallback-key',
      VERCEL: '',
      APP_ENV: 'development',
      VERCEL_ENV: 'production',
    })

    const config = getAiConfig()

    expect(config.apiKey).toBe('vm-fallback-key')
    expect(config.apiKeyEnv).toBe('ANTHROPIC_VM_KEY_FALLBACK')
  })

  it('keeps production on the configured Anthropic key', async () => {
    const { getAiConfig } = await loadProviderWithEnv({
      AI_API_KEY: '',
      ANTHROPIC_API_KEY: 'production-key',
      ANTHROPIC_VM_KEY_FALLBACK: 'vm-fallback-key',
      APP_ENV: 'production',
      VERCEL_ENV: 'development',
    })

    const config = getAiConfig()

    expect(config.apiKey).toBe('production-key')
    expect(config.apiKeyEnv).toBe('ANTHROPIC_API_KEY')
  })

  it('falls back to legacy VERCEL_ENV when APP_ENV is missing', async () => {
    const { getAiConfig } = await loadProviderWithEnv({
      AI_API_KEY: '',
      ANTHROPIC_API_KEY: 'production-key',
      ANTHROPIC_VM_KEY_FALLBACK: 'vm-fallback-key',
      APP_ENV: '',
      VERCEL_ENV: 'production',
    })

    const config = getAiConfig()

    expect(config.apiKey).toBe('production-key')
    expect(config.apiKeyEnv).toBe('ANTHROPIC_API_KEY')
  })

  it('treats NODE_ENV=production as production and ignores ANTHROPIC_VM_KEY_FALLBACK', async () => {
    const { getAiConfig } = await loadProviderWithEnv({
      AI_API_KEY: '',
      ANTHROPIC_API_KEY: 'production-key',
      ANTHROPIC_VM_KEY_FALLBACK: 'vm-fallback-key',
      VERCEL: '',
      NODE_ENV: 'production',
      APP_ENV: '',
      VERCEL_ENV: '',
    })

    const config = getAiConfig()

    expect(config.apiKey).toBe('production-key')
    expect(config.apiKeyEnv).toBe('ANTHROPIC_API_KEY')
  })

  it('keeps NODE_ENV=production fail-closed even when APP_ENV=development', async () => {
    const { getAiConfig } = await loadProviderWithEnv({
      AI_API_KEY: '',
      ANTHROPIC_API_KEY: 'production-key',
      ANTHROPIC_VM_KEY_FALLBACK: 'vm-fallback-key',
      VERCEL: '',
      NODE_ENV: 'production',
      APP_ENV: 'development',
      VERCEL_ENV: '',
    })

    const config = getAiConfig()

    expect(config.apiKey).toBe('production-key')
    expect(config.apiKeyEnv).toBe('ANTHROPIC_API_KEY')
  })
})
