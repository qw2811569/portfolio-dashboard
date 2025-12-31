import { describe, expect, it } from 'vitest'

import {
  buildDailyAnalysisRequest,
  extractDailyStockSignals,
  formatRiskStatusForPrompt,
  formatStockSignalTargets,
} from '../../src/lib/dailyAnalysisRuntime.js'

describe('dailyAnalysisRuntime risk adversarial guards', () => {
  it('STOCK_SIGNALS signal label not affected by active warning when fresh buy data', () => {
    const targetRows = [
      {
        code: '2330',
        name: '台積電',
        type: 'stock',
        price: 900,
        changePct: 1.8,
        risk: {
          active: [
            {
              type: 'warning',
              startDate: '2026-05-15',
              endDate: null,
              daysRemaining: null,
              reason: '股價異常波動',
            },
          ],
        },
      },
    ]
    const insight = `## STOCK_SIGNALS
\`\`\`json
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2330","name":"台積電","signal":"順風 · 加碼有理","verdict":"目標價共識仍有約 +30%，三大法人連 5 日買超。","evidenceBullets":["target upside +30%","法人連 5 買"]}]}
\`\`\``

    const result = extractDailyStockSignals(insight, {
      targetRows,
      contractEnabled: true,
    })

    expect(result.rows[0]).toMatchObject({
      code: '2330',
      signal: '順風 · 加碼有理',
      signalStatus: 'ok',
    })
    expect(result.rows[0].signal).not.toBe('逆風 · 留意停損')
    expect(result.rows[0].signal).not.toBe('危險 · 建議停損')
  })

  it('risk is in prompt as context but signal contract treats it as side info', () => {
    const changes = [
      {
        code: '2330',
        name: '台積電',
        type: 'stock',
        price: 900,
        changePct: 1.8,
        risk: {
          active: [
            {
              type: 'warning',
              startDate: '2026-05-15',
              reason: '股價異常波動',
            },
          ],
        },
      },
    ]
    const marketSignals = [
      {
        code: '2330',
        targetConsensus: {
          avgTarget: 1170,
          currentPrice: 900,
          upside: 30,
          coverageCount: 5,
          isStale: false,
        },
        institutionalStreak: {
          foreignStreakDays: 5,
          trustStreakDays: 5,
          dealerStreakDays: 0,
        },
      },
    ]
    const stockSignalTargets = formatStockSignalTargets({
      changes,
      taiwanMarketSignals: marketSignals,
    })
    const riskStatusContext = formatRiskStatusForPrompt([
      {
        code: '2330',
        name: '台積電',
        risk: changes[0].risk,
      },
    ])
    const request = buildDailyAnalysisRequest({
      today: '2026/05/17',
      holdingSummary: '持股摘要',
      riskStatusContext,
      stockSignalTargets: stockSignalTargets.text,
      stockSignalsContractEnabled: true,
    })

    expect(request.userPrompt).toContain('<risk_status>')
    expect(request.userPrompt).toContain('注意股')
    expect(stockSignalTargets.text).toContain('target 均目標 1,170')
    expect(stockSignalTargets.text).toContain('streak 外資連 5 買')
    expect(stockSignalTargets.text).not.toContain('注意股')
    expect(stockSignalTargets.text).not.toContain('股價異常波動')
    expect(stockSignalTargets.text).not.toContain('risk')
    expect(request.userPrompt).toContain('它不是買進/持有/賣出訊號')
  })
})
