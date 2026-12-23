import { withApiAuth } from './_lib/auth-middleware.js'
// Vercel Serverless Function — 截圖解析（圖片 → 交易資料）
// Failure contract: every "could not read the screenshot" answer carries a reason `code` from
// SCREENSHOT_PARSE_CODES (documented in src/lib/tradeAiResponse.js) and a plain `error` for the page.
// The vendor's or the model's own wording goes to the server log only.
import { callAiImage, ensureAiConfigured, extractAiText } from './_lib/ai-provider.js'
import { applyAccuracyGatePrompt } from '../src/lib/accuracyGate.js'
import { TradeParseRequestSchema } from '../src/lib/contracts/index.mjs'
import { todayStorageDate } from '../src/lib/datetime.js'
import { classifyTradeAction, normalizeTradeParseResult } from '../src/lib/tradeParseUtils.js'
import {
  SCREENSHOT_PARSE_CODES,
  SCREENSHOT_PARSE_MESSAGES,
  extractTradeParseJsonText,
} from '../src/lib/tradeAiResponse.js'

function truncateForLog(value, maxLength = 4000) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (!text) return ''
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text
}

function buildParsePrompt(systemPrompt = '') {
  return applyAccuracyGatePrompt(
    [
      systemPrompt,
      '你是台股交易截圖 OCR 專家。請仔細閱讀這張圖片，辨識所有股票資料。',
      '',
      '台股代碼規則：',
      '- 一般股票：4 位數字（如 2308、3443、1503）',
      '- 權證：6 位數字（如 053848、702157、084891）',
      '- ETF：4-5 位數字或代碼（如 0050、00637L、00918）',
      '- 注意區分：不要把股票名稱的數字跟代碼搞混',
      '',
      '常見台股券商截圖欄位：股票代碼、股票名稱、買/賣/庫存、成交日期、成交價/現價、張數/股數、成交金額、成本均價、損益',
      '',
      '必須嚴格按以下 JSON 格式回傳，不要加任何說明文字、markdown 或 code fence：',
      '{"trades":[{"code":"股票代碼","name":"股票名稱","action":"buy或sell或hold","price":現價數字,"quantity":圖上的數量數字,"unit":"張或股或null","date":"成交日期或null","amount":總金額數字或null,"cost":成本均價數字或null,"pnl":損益數字或null,"note":"備註或null"}]}',
      '',
      '重要：',
      '- code 必須是正確的台股代碼格式',
      '- 如果是持倉庫存截圖，action 用 "hold"',
      '- price 和 cost 用實際數字，不要帶逗號或千分位',
      '- quantity 照抄圖上印的數字，不要換算（印 2 張就填 2，不要乘 1000）',
      '- unit 看數字旁邊或欄位名稱：印「張」或「張數」填 "張"，印「股」或「股數」填 "股"，沒印就填 null',
      '- date 照抄圖上的成交日期，例如 2026/12/22、115/12/22 或 12/22，不要自己補年份。整張圖只印一個成交日期時，每筆都填它。沒印就填 null，不要填今天',
      '- amount 照抄圖上印的成交金額或應收付金額，沒印就填 null，不要自己乘',
      '- note 照抄這筆的狀態文字，例如 已取消、委託失敗、未成交、部分成交，沒有就填 null',
      '- 如果某欄看不清楚，寧可填 null 也不要亂猜',
    ]
      .filter(Boolean)
      .join('\n'),
    {
      sourceLabel: 'uploaded screenshot / OCR pixels / user-supplied parse prompt',
    }
  )
}

function sendParseFailure(res, status, code) {
  return res.status(status).json({ code, error: SCREENSHOT_PARSE_MESSAGES[code] })
}

function classifyParseFailure(error) {
  const status = Number(error?.status)
  const message = String(error?.message || '')
  if (
    status === 401 ||
    status === 403 ||
    /AI_API_KEY|x-api-key|credit balance is too low/i.test(message)
  ) {
    return { status: 503, code: SCREENSHOT_PARSE_CODES.UNAVAILABLE }
  }
  if (
    status === 429 ||
    status >= 500 ||
    /rate limit|overloaded|timeout|逾時|fetch failed/i.test(message)
  ) {
    return { status: 502, code: SCREENSHOT_PARSE_CODES.BUSY }
  }
  return { status: 422, code: SCREENSHOT_PARSE_CODES.UNREADABLE }
}

const HOLDING_FEATURE_KEYS = [
  'cost',
  'avgCost',
  'averageCost',
  'avg_cost',
  'bookCost',
  'book_cost',
  'pnl',
  'pnlPct',
  'pnl_pct',
  'profitLoss',
  'profit_loss',
  'unrealizedPnl',
  'unrealized_pnl',
  'marketValue',
  'market_value',
  'positionValue',
  'position_value',
  'returnPct',
  'return_pct',
]

function hasHoldingFeatures(row) {
  if (!row || typeof row !== 'object') return false
  return HOLDING_FEATURE_KEYS.some((key) => {
    const value = row[key]
    return value != null && String(value).trim() !== ''
  })
}

function isHoldingsOnlyPayload(payload, normalized) {
  if (normalized.targetPriceUpdates.length > 0) return false
  if (normalized.trades.some((trade) => trade?.needsActionConfirmation === false)) return false

  let rowCount = 0
  let allRowsAreHoldings = true
  const implicitHoldingRows = Array.isArray(payload?.holdings) ? payload.holdings : []
  for (const row of implicitHoldingRows) {
    rowCount += 1
    const action = row?.action ?? row?.side ?? row?.direction
    const classifiedAction = classifyTradeAction(action)
    if (
      classifiedAction.kind === 'trade' ||
      (classifiedAction.kind === 'unknown' && String(action || '').trim())
    ) {
      allRowsAreHoldings = false
    }
  }

  for (const key of ['trades', 'transactions', 'data']) {
    const rows = Array.isArray(payload?.[key]) ? payload[key] : []
    for (const row of rows) {
      rowCount += 1
      const action = row?.action ?? row?.side ?? row?.direction
      const classifiedAction = classifyTradeAction(action)
      if (
        classifiedAction.kind === 'trade' ||
        (classifiedAction.kind === 'unknown' &&
          (String(action || '').trim() || !hasHoldingFeatures(row)))
      ) {
        allRowsAreHoldings = false
      }
    }
  }

  return rowCount > 0 && allRowsAreHoldings
}

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  try {
    ensureAiConfigured()
  } catch (err) {
    console.error('[api/parse] screenshot reading is not configured:', err?.message)
    return sendParseFailure(res, 503, SCREENSHOT_PARSE_CODES.UNAVAILABLE)
  }

  let rawText = ''
  try {
    const parsedRequest = TradeParseRequestSchema.safeParse(req.body || {})
    if (!parsedRequest.success) {
      return res.status(400).json({ error: '缺少圖片內容(base64)' })
    }
    const { systemPrompt, base64, mediaType: explicitMediaType } = parsedRequest.data

    // 自動偵測圖片格式
    const detectMediaType = (b64) => {
      if (b64.startsWith('iVBOR')) return 'image/png'
      if (b64.startsWith('/9j/')) return 'image/jpeg'
      if (b64.startsWith('R0lG')) return 'image/gif'
      if (b64.startsWith('UklG')) return 'image/webp'
      return 'image/jpeg'
    }
    const mediaType = explicitMediaType || detectMediaType(base64)

    const data = await callAiImage({
      system: buildParsePrompt(systemPrompt),
      base64,
      mediaType,
      prompt:
        '請解析這張成交截圖，抽取股票代碼、買賣方向、價格、數量、時間，以及可能出現的目標價資訊。',
      maxTokens: 4000,
    })

    rawText = extractAiText(data)

    console.debug(
      '[api/parse] OCR AI raw response:',
      truncateForLog({
        mediaType: mediaType || 'image/jpeg',
        base64Length: String(base64 || '').length,
        response: data,
      })
    )

    const clean = extractTradeParseJsonText(rawText)
    if (!clean) {
      throw new Error('AI 未回傳可解析的內容')
    }

    let parsedPayload
    try {
      parsedPayload = JSON.parse(clean)
    } catch (error) {
      throw new Error(`JSON 解析失敗: ${error.message}`)
    }

    // The day in Taiwan. The server clock is on UTC, which is a day behind until 08:00.
    const normalized = normalizeTradeParseResult(parsedPayload, todayStorageDate())

    // Fuzzy match：用 STOCK_META 修正 OCR 辨識錯誤
    try {
      const { STOCK_META } = await import('../src/seedData.js')
      const knownStocks = Object.entries(STOCK_META).map(([code, meta]) => ({
        code,
        name: meta.name || '',
        industry: meta.industry || '',
      }))

      normalized.trades = normalized.trades.map((trade) => {
        // 1. 精確匹配代碼
        const exact = knownStocks.find((s) => s.code === trade.code)
        if (exact) return { ...trade, name: exact.name || trade.name, matched: true }

        // 2. 名稱包含匹配（「台達電」→ 2308）
        if (trade.name) {
          const byName = knownStocks.find(
            (s) =>
              s.name &&
              s.name.length >= 2 &&
              (trade.name.includes(s.name) || s.name.includes(trade.name))
          )
          if (byName)
            return {
              ...trade,
              code: byName.code,
              name: byName.name,
              matched: true,
              matchNote: 'name-match:' + trade.code + '→' + byName.code,
            }
        }

        // NOTE: a former step 3 rewrote a code that is 1 digit away from a seed code to that seed
        // (e.g. 2303 聯電 → 2308 台達電). That is unsound: the seed set is a curated ~35-code subset, NOT a
        // ticker-validity universe, so a cleanly-read real ticker one digit from a seed is a DIFFERENT
        // company, not an OCR error. The harm was the mutated `code`/`name` — those ARE in the client's
        // normalizeTradeRow whitelist, so they reached the wizard and the user could confirm the trade
        // against the wrong stock. (The `matched`/`matchNote` flags it also set are stripped by that same
        // whitelist and never surfaced.) Removed (SCAN-R5 #2): an unrecognized code now falls through
        // unchanged, so the wizard shows the user their ACTUAL code/name to confirm/edit. A safe correction
        // would need a full ticker universe or a corroborating name match (step 2 above), not code distance.
        return { ...trade, matched: false }
      })
    } catch {
      /* STOCK_META 載入失敗不影響主流程 */
    }

    if (isHoldingsOnlyPayload(parsedPayload, normalized)) {
      const message = '這張圖片只有庫存資料，沒有可套用的成交明細；未套用任何變更。'
      return res.status(200).json({
        ...normalized,
        trades: [],
        kind: 'holdings-only',
        applied: false,
        message,
        note: [message, normalized.note].filter(Boolean).join('；'),
      })
    }

    // Rows that were left out come with a reason (委託已取消), and the page shows it.
    const hasNothing = !normalized.trades.length && !normalized.targetPriceUpdates.length
    if (hasNothing && !normalized.rowWarnings.length) {
      return sendParseFailure(res, 422, SCREENSHOT_PARSE_CODES.UNREADABLE)
    }

    return res.status(200).json(normalized)
  } catch (err) {
    console.error('[api/parse] OCR parse failed:', err, truncateForLog(rawText, 300))
    const failure = classifyParseFailure(err)
    return sendParseFailure(res, failure.status, failure.code)
  }
}

export default withApiAuth(handler)
