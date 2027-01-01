import { withApiAuth } from './_lib/auth-middleware.js'
// Vercel Serverless Function — TWSE 三大法人買賣超 API
// 來源：https://www.twse.com.tw/rwd/zh/fund/T86
import { getCachedResponse, setCachedResponse } from './_lib/cache.js'
import { institutionalRowNetShares } from '../src/lib/institutionalUnits.js'

// Keep STRICTLY BELOW the client-side deadline for the official/risk adapters (twseOfficialUtils
// DEFAULT_OFFICIAL_TIMEOUT_MS = 6000ms) so the client, which starts earlier and adds latency, does not abort
// before this handler can return. A stalled upstream is bounded regardless.
export const TWSE_INSTITUTIONAL_TIMEOUT_MS = 4500

async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  const { date } = req.query

  // 驗證日期格式
  if (!date || !/^\d{8}$/.test(date)) {
    return res.status(400).json({ error: '日期格式錯誤，請使用 YYYYMMDD 格式' })
  }

  try {
    // 檢查快取
    const cacheKey = `twse-institutional-${date}`
    const cached = getCachedResponse(cacheKey)
    if (cached) {
      return res.status(200).json(cached)
    }

    // 呼叫 TWSE API
    const url = `https://www.twse.com.tw/rwd/zh/fund/T86?date=${date}&rt=true`
    // Bound the upstream call — AbortSignal.timeout aborts both the connection and the body read so a stalled
    // TWSE can never hang the serverless function; the handler catch surfaces an error the adapter falls back on.
    const response = await fetch(url, {
      signal: AbortSignal.timeout(TWSE_INSTITUTIONAL_TIMEOUT_MS),
      headers: {
        'User-Agent': 'Mozilla/5.0 (portfolio-dashboard/1.0)',
        Accept: 'application/json',
      },
    })

    if (!response.ok) {
      throw new Error(`TWSE API 回應錯誤：${response.status}`)
    }

    const data = await response.json()

    // 標準化回應格式
    const normalized = normalizeInstitutionalData(data, date)

    // 寫入快取（24 小時）
    setCachedResponse(cacheKey, normalized, 24 * 60 * 60)

    return res.status(200).json(normalized)
  } catch (err) {
    console.error('TWSE 三大法人 API 錯誤:', err)
    // Collapse a timeout/abort's raw DOMException ("The operation was aborted due to timeout") to a stable
    // detail — consistent with twse.js / twse-announcement.js. The 500 (not a degraded 200) is intentional:
    // the institutional adapter's contract is to fall back on an error response, unlike the quote proxy.
    const detail =
      err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'upstream timeout' : err.message
    return res.status(500).json({
      error: '三大法人數據抓取失敗',
      detail,
    })
  }
}

/**
 * Normalize TWSE institutional trading data
 */
export function normalizeInstitutionalData(data, date) {
  // TWSE API 回應格式可能不同，需處理多種情況
  const raw = data?.data || data

  if (!raw) {
    return {
      date,
      available: false,
      reason: '無數據（可能是假日或休市）',
      institutions: {
        foreign: { buy: null, sell: null, net: null },
        investment: { buy: null, sell: null, net: null },
        dealer: { buy: null, sell: null, net: null },
      },
    }
  }

  // 解析三大法人數據
  const institutions = {
    foreign: parseInstitutionalRow(raw, '外資'),
    investment: parseInstitutionalRow(raw, '投信'),
    dealer: parseInstitutionalRow(raw, '自營商'),
  }

  const totalNet = institutionalRowNetShares({
    foreign: institutions.foreign.net,
    investment: institutions.investment.net,
    dealer: institutions.dealer.net,
  })
  const nets = [institutions.foreign.net, institutions.investment.net, institutions.dealer.net]
  const hasCompleteSummary = totalNet != null

  return {
    date,
    available: true,
    fetchedAt: new Date().toISOString(),
    institutions,
    summary: {
      totalNet,
      netBuyCount: hasCompleteSummary ? nets.filter((value) => value > 0).length : null,
    },
  }
}

/**
 * Parse institutional investor data from TWSE response
 */
function parseInstitutionalRow(data, institutionName) {
  // TWSE API 的欄位結構：
  // [股票代號，股票名稱，買進股數，賣出股數，買賣超]

  const rows = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : []

  // 尋找該法人的總計欄位（通常是「總計」或「小計」）
  const summaryRow = rows.find((row) => {
    const name = String(row[0] || row[1] || '')
    return name.includes(institutionName) && name.includes('總計')
  })

  if (!summaryRow) {
    return { buy: null, sell: null, net: null }
  }

  // 解析數字（需處理千分位逗號）
  const parseNumber = (value) => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null
    const normalized = String(value ?? '')
      .trim()
      .replace(/,/g, '')
    if (!normalized || normalized === '--' || normalized === '-') return null
    const number = Number(normalized)
    return Number.isFinite(number) ? number : null
  }

  // 根據 TWSE API 回應結構，欄位可能是：
  // 索引 2: 買進，索引 3: 賣出，索引 4: 買賣超
  const buy = parseNumber(summaryRow[2])
  const sell = parseNumber(summaryRow[3])
  const net = parseNumber(summaryRow[4])

  return { buy, sell, net }
}

export default withApiAuth(handler)
