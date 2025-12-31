// @ts-check

// Sources:
// - TWSE ISIN classification query: https://isin.twse.com.tw/isin/class_i.jsp?kind=1
// - TWSE listed-company industry classification rules:
//   https://twse-regulation.twse.com.tw/m/LawContent.aspx?FID=FL007104
//
// Quarterly review note: if t187ap03_L starts returning a new industry code,
// update this map before wiring it into sectorFlow output. Code 91 is not a
// sector; it is treated as TDR/DR and excluded by the builder.
export const TWSE_INDUSTRY_NAMES = Object.freeze({
  '01': '水泥工業',
  '02': '食品工業',
  '03': '塑膠工業',
  '04': '紡織纖維',
  '05': '電機機械',
  '06': '電器電纜',
  '08': '玻璃陶瓷',
  '09': '造紙工業',
  10: '鋼鐵工業',
  11: '橡膠工業',
  12: '汽車工業',
  13: '電子工業',
  14: '建材營造業',
  15: '航運業',
  16: '觀光餐旅',
  17: '金融保險業',
  18: '貿易百貨業',
  19: '綜合',
  20: '其他業',
  21: '化學工業',
  22: '生技醫療業',
  23: '油電燃氣業',
  24: '半導體業',
  25: '電腦及週邊設備業',
  26: '光電業',
  27: '通信網路業',
  28: '電子零組件業',
  29: '電子通路業',
  30: '資訊服務業',
  31: '其他電子業',
  32: '文化創意業',
  33: '農業科技業',
  34: '電子商務',
  35: '綠能環保',
  36: '數位雲端',
  37: '運動休閒',
  38: '居家生活',
})

export const TWSE_TDR_INDUSTRY_CODE = '91'

/**
 * @param {unknown} code
 * @returns {string}
 */
export function normalizeIndustryCode(code) {
  return String(code ?? '')
    .trim()
    .padStart(2, '0')
}

/**
 * @param {unknown} code
 * @returns {string | { sectorCode: string, sector: string, unknownCode: true }}
 */
export function resolveSectorName(code) {
  const sectorCode = normalizeIndustryCode(code)
  const sector = TWSE_INDUSTRY_NAMES[sectorCode]
  if (sector) return sector
  return {
    sectorCode,
    sector: `未分類產業(${sectorCode})`,
    unknownCode: true,
  }
}

/**
 * @param {unknown} code
 * @returns {'tdr_91' | null}
 */
export function resolveIndustryExclusion(code) {
  return normalizeIndustryCode(code) === TWSE_TDR_INDUSTRY_CODE ? 'tdr_91' : null
}
