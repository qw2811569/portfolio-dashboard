// @ts-check
import { C, alpha } from '../../theme.js'
import { toNullableNumber } from '../../lib/numericUtils.js'
import { Card } from '../common'

export default function DailyHitRateChart({ rows = [], showSummary = true }) {
  if (!rows.length) return null
  // ROOT-A: a missing rate is "no data", not 0% — keep it null so it neither
  // pulls the average down nor renders a phantom zero-height bar.
  const ratedRows = rows.map((row) => ({ ...row, rate: toNullableNumber(row.rate) }))
  const knownRates = ratedRows.map((row) => row.rate).filter((rate) => rate != null)
  const max = Math.max(100, ...knownRates)
  const average = knownRates.length
    ? Math.round(knownRates.reduce((sum, rate) => sum + rate, 0) / knownRates.length)
    : null

  return (
    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
    <Card data-testid="daily-hit-rate-chart" style={{ borderRadius: 8 }}>
      {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
      <div style={{ color: C.text, fontSize: 13, fontWeight: 800, marginBottom: 8 }}>
        歷史命中率（最多 30 筆）
      </div>
      <div style={{ display: 'flex', alignItems: 'end', gap: 4, height: 70 }}>
        {ratedRows.slice(0, 30).map((row, index) => (
          <div
            key={`${row.label}-${index}`}
            title={
              row.source === 'fixed-no-prediction'
                ? `${row.label} 這份沒有預測`
                : row.rate == null
                  ? `${row.label} 無資料`
                  : `${row.label} ${row.rate}%`
            }
            style={{
              flex: '1 1 0',
              minWidth: 5,
              height: `${row.rate == null ? 6 : Math.max(6, (row.rate / max) * 70)}px`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: '6px 6px 0 0',
              background: row.rate == null ? alpha(C.textMute, '30') : alpha(C.fillTeal, '50'),
            }}
          />
        ))}
      </div>
      {showSummary && (
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        <div style={{ marginTop: 8, color: C.textMute, fontSize: 11 }}>
          最近 {rows.length} 筆 · 平均{' '}
          {average == null
            ? '—'
            : knownRates.length < rows.length
              ? `${average}%（${knownRates.length}/${rows.length} 筆可評分）`
              : `${average}%`}
        </div>
      )}
    </Card>
  )
}
