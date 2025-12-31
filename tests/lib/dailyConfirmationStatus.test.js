import { describe, expect, it, vi } from 'vitest'
import { buildInlineConfirmationStatus } from '../../src/lib/dailyConfirmationStatus.js'

const PRELIMINARY_COPY = '📈 收盤快版 · 資料確認尚未完成'
const UNKNOWN_COPY = '確認狀態不明'
const CONFIRMED_COPY = '✅ 資料確認版已產出'
const CONFIRMED_BLOCKED_COPY = '✅ 資料確認版已產出 · 目前不能輸出 PDF'

describe('lib/dailyConfirmationStatus.js', () => {
  it('says the preliminary copy for t0-preliminary without promising later data', () => {
    expect(buildInlineConfirmationStatus({ analysisStage: 't0-preliminary' })).toBe(
      PRELIMINARY_COPY
    )
  })

  it.each([[{}], [null], [undefined], [{ analysisStage: '' }], [{ analysisStage: 'legacy' }]])(
    'says the status is unknown for %j (契約 10.4 D640)',
    (report) => {
      expect(buildInlineConfirmationStatus(report)).toBe(UNKNOWN_COPY)
    }
  )

  it.each([undefined, { canExportPdf: true, exportBlockReason: null }, { exportBlockReason: ' ' }])(
    'says only that the confirmed report exists for t1-confirmed (%j)',
    (options) => {
      expect(buildInlineConfirmationStatus({ analysisStage: 't1-confirmed' }, options)).toBe(
        CONFIRMED_COPY
      )
    }
  )

  it.each([
    { canExportPdf: false },
    { canExportPdf: true, exportBlockReason: 'archive-context-not-synced' },
  ])('says the confirmed report cannot be exported when export is blocked (%j)', (options) => {
    expect(buildInlineConfirmationStatus({ analysisStage: 't1-confirmed' }, options)).toBe(
      CONFIRMED_BLOCKED_COPY
    )
  })

  it.each(['2026-06-05T06:30:00Z', '2026-06-05T10:30:00Z', '2026-06-05T13:30:00Z'])(
    'does not read the clock (%s)',
    (now) => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(now))
      try {
        expect(buildInlineConfirmationStatus({ analysisStage: 't0-preliminary' })).toBe(
          PRELIMINARY_COPY
        )
      } finally {
        vi.useRealTimers()
      }
    }
  )
})
