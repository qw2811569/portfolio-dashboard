// @ts-check
/**
 * V2 PR 5 · Daily State action-row contract regression lock
 *
 * Spec sources (CRITICAL - do not edit without referencing both):
 * - .tmp/holdings-design-v2/extracted/untitled/project/v2/DAILY-PAGE-SPEC.md
 *   §4.4 WAITING action row · §5.5 PARTIAL action row · §6.4 READY action row
 * - HANDOFF.md §3.2 (2-step ritual · 壓力測試 explicitly removed · "❌ 接手請不要
 *   做的事 §3: 不要把收盤分析改回 3 步驟")
 *
 * This file locks the action-row labels for the three Daily states so a future
 * copy/UI refactor can not silently regress the v2 contract. It also serves
 * as a belt-and-braces companion to dailyV3RitualSurface.test.jsx which
 * already guards against pressure-test regression.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.resolve(__dirname, '../../..')

function readSourceFile(rel) {
  return readFileSync(path.join(REPO_ROOT, rel), 'utf8')
}

describe('V2 daily state action-row contract', () => {
  it('WAITING action row has the 3 spec labels (§4.4)', () => {
    const source = readSourceFile('src/components/reports/DailyWaitingState.jsx')
    expect(source).toMatch(/看之前的分析/)
    expect(source).toMatch(/歷史命中率/)
    expect(source).toMatch(/補登今日成交/)
    // Should NOT contain pressure-test surface in WAITING
    expect(source).not.toMatch(/壓力測試/)
  })

  it('PARTIAL action row has the 2 spec labels (§5.5)', () => {
    const source = readSourceFile('src/components/reports/DailyPartialState.jsx')
    expect(source).toMatch(/稍後再看/)
    expect(source).toMatch(/開始 AI 分析/)
    expect(source).not.toMatch(/壓力測試/)
  })

  it('READY action row has 預覽報告 + 輸出今日 PDF buttons (§6.4)', () => {
    const source = readSourceFile('src/components/reports/DailyReadyState.jsx')
    expect(source).toMatch(/預覽報告/)
    expect(source).toMatch(/輸出今日 PDF/)
    // Both buttons must open the canonical print HTML in a new tab
    expect(source).toMatch(/\/daily-report-print\.html/)
    expect(source).toMatch(/'_blank'/)
    expect(source).not.toMatch(/壓力測試/)
  })

  it('canExportDailyPdf gates the READY PDF export button', () => {
    // DailyReportPanel computes `canExportDailyPdf` and `pdfExportStatus` and
    // wires them through the state router into evidence/ready states. The
    // router forces showPdfExport=false in partial-gate variant (accuracy
    // gate not passed). This test locks the wiring constant exists.
    const panel = readSourceFile('src/components/reports/DailyReportPanel.jsx')
    expect(panel).toMatch(/canExportDailyPdf\s*=/)
    expect(panel).toMatch(/onExportPdf/)

    const router = readSourceFile('src/components/reports/DailyReportStateRouter.jsx')
    expect(router).toMatch(/canExportDailyPdf/)
    expect(router).toMatch(/showPdfExport:\s*false/)
  })

  it('DailyRitualStep supports the 3 spec states (todo / active / done)', () => {
    const source = readSourceFile('src/components/reports/DailyRitualStep.jsx')
    expect(source).toMatch(/'todo'.*'active'.*'done'/s)
    // marker shows ✓ on done, label otherwise
    expect(source).toMatch(/normalizedState === 'done' \? '✓' : label/)
  })
})
