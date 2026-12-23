import { beforeEach, describe, expect, it, vi } from 'vitest'

const callAiImage = vi.fn()
const ensureAiConfigured = vi.fn()

vi.mock('../../api/_lib/ai-provider.js', async () => {
  const actual = await import('../../api/_lib/ai-provider.js')
  return {
    ...actual,
    callAiImage,
    ensureAiConfigured,
  }
})

const { default: handler } = await import('../../api/parse.js')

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

describe('api/parse', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ensureAiConfigured.mockReturnValue({ provider: 'anthropic' })
  })

  it('passes base64 image payloads to Claude Vision and returns normalized OCR json', async () => {
    const consoleDebugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    callAiImage.mockResolvedValueOnce({
      id: 'msg_parse_1',
      content: [
        {
          type: 'text',
          text: '{"tradeDate":"2026/04/02","trades":[{"action":"買進","code":"2330","name":"台積電","qty":"1000","price":"952","time":"09:01"}]}',
        },
      ],
    })

    const req = {
      method: 'POST',
      body: {
        systemPrompt: '台股交易截圖',
        base64: 'ZmFrZS1pbWFnZQ==',
        mediaType: 'image/png',
      },
    }
    const res = createMockResponse()

    try {
      await handler(req, res)

      expect(callAiImage).toHaveBeenCalledWith({
        system: expect.stringContaining('台股交易截圖'),
        base64: 'ZmFrZS1pbWFnZQ==',
        mediaType: 'image/png',
        prompt: expect.stringContaining('成交截圖'),
        maxTokens: 4000,
      })
      expect(res.payload).toMatchObject({
        tradeDate: '2026/04/02',
        trades: [
          expect.objectContaining({
            action: '買進',
            code: '2330',
            name: '台積電',
            qty: 1000,
            price: 952,
            time: '09:01',
          }),
        ],
      })
      expect(consoleDebugSpy).toHaveBeenCalledWith(
        '[api/parse] OCR AI raw response:',
        expect.stringContaining('"base64Length":16')
      )
    } finally {
      consoleDebugSpy.mockRestore()
    }
  })

  it('SCAN-R5 #2: keeps a cleanly-read code that is 1 digit from a seed, never rewriting it to a different company', async () => {
    const consoleDebugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    // 2303 (聯電) is a real ticker, absent from the curated STOCK_META seed but one digit from seed 2308
    // (台達電). The removed fuzzy step used to rewrite it to 2308 with matched:true + a blanked name.
    callAiImage.mockResolvedValueOnce({
      id: 'msg_parse_fuzzy',
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            tradeDate: '2026/07/04',
            trades: [
              {
                action: '買進',
                code: '2303',
                name: '聯電',
                qty: '1000',
                price: '50',
                time: '09:05',
              },
            ],
          }),
        },
      ],
    })
    const req = {
      method: 'POST',
      body: { systemPrompt: '台股交易截圖', base64: 'ZmFrZS1pbWFnZQ==', mediaType: 'image/png' },
    }
    const res = createMockResponse()
    try {
      await handler(req, res)
      const parsed = res.payload.trades[0]
      expect(parsed.code).toBe('2303') // preserved, NOT snapped to 2308
      expect(parsed.name).toBe('聯電') // OCR name kept, not blanked
      expect(parsed.matched).toBe(false) // an honest "unrecognized" the wizard lets the user confirm
      expect(parsed.matchNote).toBeUndefined() // no fabricated code-fuzzy rewrite note
    } finally {
      consoleDebugSpy.mockRestore()
    }
  })

  it('normalizes AI sell actions, skips hold rows, and flags unknown actions', async () => {
    const consoleDebugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    callAiImage.mockResolvedValueOnce({
      id: 'msg_parse_actions',
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            tradeDate: '115/06/13',
            trades: [
              { action: 'sell', code: '2330', name: '台積電', quantity: '1000', price: '950' },
              { action: 'hold', code: '2454', name: '聯發科', quantity: '500', price: '1200' },
              { action: '', code: '123456', name: '測試權證', quantity: '200', price: '180' },
            ],
          }),
        },
      ],
    })

    const req = {
      method: 'POST',
      body: {
        base64: 'ZmFrZS1pbWFnZQ==',
        mediaType: 'image/png',
      },
    }
    const res = createMockResponse()

    try {
      await handler(req, res)

      expect(res.statusCode).toBe(200)
      expect(res.payload).toMatchObject({
        tradeDate: '2026/06/13',
        trades: [
          expect.objectContaining({ action: '賣出', code: '2330' }),
          expect.objectContaining({ action: '', code: '123456', needsActionConfirmation: true }),
        ],
        note: expect.stringContaining('1 筆庫存(非成交)已略過'),
        rowWarnings: [
          expect.objectContaining({
            code: '2454',
            issues: ['庫存(非成交)已略過'],
          }),
        ],
      })
    } finally {
      consoleDebugSpy.mockRestore()
    }
  })

  it('returns an explicit non-applying holdings-only outcome instead of a generic 422', async () => {
    const consoleDebugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    callAiImage.mockResolvedValueOnce({
      id: 'msg_parse_holdings_only',
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            tradeDate: '2026/07/24',
            trades: [
              { action: 'hold', code: '2330', name: '台積電', quantity: '1000', price: '1150' },
              { action: '庫存', code: '2454', name: '聯發科', quantity: '500', price: '1450' },
            ],
          }),
        },
      ],
    })

    const req = {
      method: 'POST',
      body: {
        base64: 'ZmFrZS1ob2xkaW5ncy1pbWFnZQ==',
        mediaType: 'image/png',
      },
    }
    const res = createMockResponse()

    try {
      await handler(req, res)

      expect(res.statusCode).toBe(200)
      expect(res.payload).toMatchObject({
        kind: 'holdings-only',
        applied: false,
        trades: [],
        message: expect.stringMatching(/庫存.*未套用|未套用.*庫存/),
        note: expect.stringContaining('2 筆庫存(非成交)已略過'),
      })
    } finally {
      consoleDebugSpy.mockRestore()
    }
  })

  it('treats holdings-feature rows with no action field as a non-applying holdings-only result', async () => {
    const consoleDebugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    callAiImage.mockResolvedValueOnce({
      id: 'msg_parse_holdings_without_action',
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            tradeDate: '2026/07/24',
            trades: [
              {
                code: '2330',
                name: '台積電',
                quantity: '1000',
                price: '1150',
                cost: '980',
                pnl: '170000',
              },
            ],
          }),
        },
      ],
    })

    const req = {
      method: 'POST',
      body: {
        base64: 'ZmFrZS1ob2xkaW5ncy13aXRob3V0LWFjdGlvbg==',
        mediaType: 'image/png',
      },
    }
    const res = createMockResponse()

    try {
      await handler(req, res)

      expect(res.statusCode).toBe(200)
      expect(res.statusCode).not.toBe(422)
      expect(res.payload).toMatchObject({
        kind: 'holdings-only',
        applied: false,
        trades: [],
        message: expect.stringMatching(/庫存.*未套用|未套用.*庫存/),
      })
    } finally {
      consoleDebugSpy.mockRestore()
    }
  })

  it('keeps a no-action row without holdings evidence as a trade requiring confirmation', async () => {
    const consoleDebugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    callAiImage.mockResolvedValueOnce({
      id: 'msg_parse_trade_without_action',
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            tradeDate: '2026/07/24',
            trades: [{ code: '2330', name: '台積電', quantity: '1000', price: '1150' }],
          }),
        },
      ],
    })

    const req = {
      method: 'POST',
      body: {
        base64: 'ZmFrZS10cmFkZS13aXRob3V0LWFjdGlvbg==',
        mediaType: 'image/png',
      },
    }
    const res = createMockResponse()

    try {
      await handler(req, res)

      expect(res.statusCode).toBe(200)
      expect(res.payload.kind).toBeUndefined()
      expect(res.payload.trades).toEqual([
        expect.objectContaining({
          code: '2330',
          action: '',
          needsActionConfirmation: true,
        }),
      ])
    } finally {
      consoleDebugSpy.mockRestore()
    }
  })

  it('rejects parse requests without base64 image content', async () => {
    const req = {
      method: 'POST',
      body: {
        systemPrompt: '台股交易截圖',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(callAiImage).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(400)
    expect(res.payload).toEqual({ error: '缺少圖片內容(base64)' })
  })

  // PD wave 1 A3: a missing key used to answer a bare 500 with the environment variable's name.
  describe('A3: reason codes when a screenshot cannot be read', () => {
    async function parseScreenshot() {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const consoleDebugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
      const res = createMockResponse()
      try {
        await handler({ method: 'POST', body: { base64: 'ZmFrZS1pbWFnZQ==' } }, res)
      } finally {
        consoleErrorSpy.mockRestore()
        consoleDebugSpy.mockRestore()
      }
      return res
    }

    it('answers 503 screenshot_reading_unavailable when the key is missing', async () => {
      ensureAiConfigured.mockImplementationOnce(() => {
        throw new Error('未設定 AI_API_KEY')
      })
      const res = await parseScreenshot()
      expect(callAiImage).not.toHaveBeenCalled()
      expect(res.statusCode).toBe(503)
      expect(res.payload).toEqual({
        code: 'screenshot_reading_unavailable',
        error: '截圖辨識目前不能用，請改用貼文字或手動填單。',
      })
    })

    it.each([
      ['a rejected key', Object.assign(new Error('invalid x-api-key'), { status: 401 })],
      [
        'an empty account',
        Object.assign(new Error('Your credit balance is too low to access the API'), {
          status: 400,
        }),
      ],
    ])('treats %s as unavailable, not as "try again later"', async (_label, error) => {
      callAiImage.mockRejectedValueOnce(error)
      const res = await parseScreenshot()
      expect(res.statusCode).toBe(503)
      expect(res.payload.code).toBe('screenshot_reading_unavailable')
    })

    it.each([
      ['a rate limit', Object.assign(new Error('rate limit exceeded'), { status: 429 })],
      ['an overloaded service', Object.assign(new Error('Overloaded'), { status: 529 })],
      ['a timeout', new Error('AI API 逾時（120秒），請稍後再試')],
    ])('answers screenshot_reading_busy for %s', async (_label, error) => {
      callAiImage.mockRejectedValueOnce(error)
      const res = await parseScreenshot()
      expect(res.statusCode).toBe(502)
      expect(res.payload.code).toBe('screenshot_reading_busy')
    })

    it.each([
      ['no text', { content: [] }],
      ['text that is not JSON', { content: [{ type: 'text', text: 'secret-model-output' }] }],
      ['no trade', { content: [{ type: 'text', text: '{"trades":[]}' }] }],
    ])('answers screenshot_unreadable when the model returns %s', async (_label, data) => {
      callAiImage.mockResolvedValueOnce(data)
      const res = await parseScreenshot()
      expect(res.statusCode).toBe(422)
      expect(res.payload.code).toBe('screenshot_unreadable')
    })

    it('never sends vendor or model wording to the page', async () => {
      callAiImage.mockRejectedValueOnce(
        Object.assign(new Error('image exceeds 5 MB maximum: vendor-detail'), { status: 400 })
      )
      expect(JSON.stringify((await parseScreenshot()).payload)).not.toContain('vendor-detail')
      callAiImage.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'secret-model-output' }],
      })
      expect(JSON.stringify((await parseScreenshot()).payload)).not.toContain('secret-model-output')
    })
  })
})
