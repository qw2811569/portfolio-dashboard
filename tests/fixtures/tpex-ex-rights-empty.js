// @ts-check
/**
 * Shared test fixture helpers for official TWSE (`TWT49U`) and TPEx (`exDailyQ`)
 * ex-rights empty-OK responses. TPEx echoes the requested `startDate`~`endDate`
 * ROC window as `YYYYMMDD~YYYYMMDD` so `parseTpexBulletin` accepts the fixture
 * under its strict range-echo contract.
 */

export function buildEmptyTwseExRightsPayload() {
  return { stat: '很抱歉，沒有符合條件的資料!' }
}

const TPEX_EX_RIGHTS_FIELDS = Object.freeze([
  '除權息日期',
  '代號',
  '名稱',
  '現金股利',
  '每仟股無償配股',
  '現金增資股數',
  '按持股比例仟股認購',
  '權/息',
])

function rocSlashToCompact(raw) {
  const [y, m, d] = String(raw || '').split('/')
  return `${parseInt(y, 10) + 1911}${m}${d}`
}

export function formatTpexCompactRangeFromUrl(url) {
  const parsed = new URL(String(url || ''))
  return `${rocSlashToCompact(parsed.searchParams.get('startDate'))}~${rocSlashToCompact(parsed.searchParams.get('endDate'))}`
}

export function buildEmptyTpexExRightsPayload(url) {
  return {
    date: formatTpexCompactRangeFromUrl(url),
    stat: 'ok',
    tables: [
      {
        totalCount: 0,
        fields: [...TPEX_EX_RIGHTS_FIELDS],
        data: [],
      },
    ],
  }
}
