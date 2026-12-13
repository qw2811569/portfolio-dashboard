import { withApiAuth } from './_lib/auth-middleware.js'
// Vercel Serverless Function — 代理 TWSE 即時報價 API
// 用途：解決瀏覽器 CORS 限制，讓前端可以取得台股即時/收盤報價

const TWSE_QUOTE_URL = 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp'
// Bound the upstream TWSE call: a raw fetch with no signal can hang the serverless function (and any cron that
// awaits it) indefinitely when TWSE stalls. AbortSignal.timeout aborts BOTH the connection AND the body read
// at the deadline (unlike a manual clearTimeout, which stops covering response.json()). A timed-out request
// throws (TimeoutError), which the handler catch turns into a degraded quote response.
//
// Keep this STRICTLY BELOW the primary client-side deadline (useMarketData.js fetchPostCloseQuotes = 8000ms):
// the browser starts its own timer earlier and adds round-trip latency (plus any serverless cold start), so if
// the two were close the client would abort first (→ failedCodes, no FinMind fallback) and never receive this
// degraded 200 (→ degradedCodes, which DOES trigger fallback). 2000ms of headroom absorbs cold-start/routing so
// the server's graceful degradation actually reaches the caller.
export const TWSE_QUOTE_TIMEOUT_MS = 6000

function todayTaipeiIso(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${byType.year}-${byType.month}-${byType.day}`
}

function sendDegradedQuoteResponse(res, detail = 'upstream unavailable') {
  return res.status(200).json({
    msgArray: [],
    queryTime: null,
    rtcode: 'DEGRADED',
    rtmessage: 'TWSE quote upstream unavailable; using existing cached prices',
    degraded: true,
    serverToday: todayTaipeiIso(),
    detail,
  })
}

export async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-cache, no-store')

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const exCh = String(req.query?.ex_ch || '').trim()
  if (!exCh) {
    return res.status(400).json({ error: '缺少 ex_ch 參數' })
  }

  try {
    const url = `${TWSE_QUOTE_URL}?ex_ch=${encodeURIComponent(exCh)}&json=1&delay=0`
    const response = await fetch(url, {
      signal: AbortSignal.timeout(TWSE_QUOTE_TIMEOUT_MS),
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Accept: 'application/json',
        Referer: 'https://mis.twse.com.tw/',
      },
    })
    const data = await response.json()

    if (!response.ok) {
      return sendDegradedQuoteResponse(res, data?.msg || data?.error || `HTTP ${response.status}`)
    }

    return res.status(200).json({
      ...(data && typeof data === 'object' ? data : {}),
      serverToday: todayTaipeiIso(),
    })
  } catch (error) {
    // A timeout/abort throws a DOMException whose raw message ("The operation was aborted due to timeout") is
    // not useful to surface — collapse it to a stable, safe detail; keep other messages for diagnostics.
    const detail =
      error?.name === 'TimeoutError' || error?.name === 'AbortError'
        ? 'upstream timeout'
        : error?.message
    return sendDegradedQuoteResponse(res, detail)
  }
}

export default withApiAuth(handler)
