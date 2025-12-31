import { describe, expect, it } from 'vitest'
import {
  formatFrameworkSections,
  formatReliabilityContext,
  getBacktestReliability,
  selectAnalysisFramework,
} from '../../src/lib/analysisFramework.js'

describe('SWEEP-45 · backtest reliability abstains for untabled stocks (no fabricated 命中%)', () => {
  it('getBacktestReliability returns rate null for a stock with no backtest (not a fake 47)', () => {
    expect(getBacktestReliability('2330').rate).toBeNull() // 2330 台積電 is not in the table
    expect(getBacktestReliability('3013').rate).toBe(89) // a tabled stock keeps its real rate
  })

  it('formatReliabilityContext omits the (命中X%) for an untabled stock, keeps it for a tabled one', () => {
    const text = formatReliabilityContext([
      { code: '2330', name: '台積電' }, // untabled → no 命中%
      { code: '3013', name: '晟銘電' }, // tabled → 命中89%
    ])
    expect(text).not.toContain('命中47%')
    expect(text).not.toContain('命中null%')
    expect(text).toContain('2330 台積電: 無回測資料')
    expect(text).toContain('命中89%')
    // header must not blanket-claim every listed stock is 540-回 backtested
    expect(text).not.toContain('量化訊號可信度（基於 540 回歷史回測）')
  })
})

function leaderDimensions(strongKeys = []) {
  const keys = ['marketShare', 'profit', 'revenue', 'moat']
  const evidence = {
    marketShare: '市佔 60%',
    profit: 'ROE 28%',
    revenue: '連續 5 年 YoY > 業界均',
    moat: '規模、技術、轉換成本三項',
  }
  return Object.fromEntries(
    keys.map((key) => [
      key,
      {
        strong: strongKeys.includes(key),
        evidence: evidence[key],
      },
    ])
  )
}

describe('lib/analysisFramework', () => {
  it('selects framework by strategy', () => {
    expect(selectAnalysisFramework({ strategy: '權證' })).toMatchObject({ mode: 'event-driven' })
    expect(selectAnalysisFramework({ strategy: '景氣循環' })).toMatchObject({ mode: 'cyclical' })
    expect(selectAnalysisFramework({ strategy: '成長股' })).toMatchObject({ mode: 'compounder' })
    expect(selectAnalysisFramework({ strategy: 'ETF/指數' })).toMatchObject({ mode: 'income' })
  })

  it('falls back to event-driven when recent events are dense', () => {
    const framework = selectAnalysisFramework({}, {}, [
      { title: '台積電法說會', type: 'conference' },
    ])
    expect(framework.mode).toBe('event-driven')
  })

  it('formats framework sections into prompt-friendly text', () => {
    const framework = selectAnalysisFramework({ strategy: '景氣循環' })
    const text = formatFrameworkSections(framework, {
      stockMeta: { period: '中', industry: 'PCB/材料', leader: '龍頭' },
      fundamentals: { revenueYoY: 12.5 },
      targets: [{ target: 180 }],
      events: [{ title: '法說會' }],
    })

    expect(text).toContain('分析框架：cyclical')
    expect(text).toContain('營收拐點')
    expect(text).toContain('產業位階')
  })

  it('selects full leader framework when 4D all strong', () => {
    const framework = selectAnalysisFramework({
      leader: '龍頭',
      leaderDimensions: leaderDimensions(['marketShare', 'profit', 'revenue', 'moat']),
    })

    expect(framework).toMatchObject({
      mode: 'leader-full',
      leaderStrength: 'full',
      leaderStrongCount: 4,
    })
    expect(framework.sections).toContain('市佔率')
    expect(framework.sections).toContain('護城河')
  })

  it('selects partial leader framework when 4D partially strong', () => {
    const framework = selectAnalysisFramework({
      leader: '龍頭',
      leaderDimensions: leaderDimensions(['marketShare', 'profit']),
    })

    expect(framework).toMatchObject({
      mode: 'leader-partial',
      leaderStrength: 'partial',
      leaderStrongCount: 2,
    })
    expect(framework.reason).toContain('強在市佔率、盈利能力')
    expect(framework.reason).toContain('弱在營收動能、護城河')
  })

  it('falls back to general analysis when 4D all weak', () => {
    const framework = selectAnalysisFramework({
      leader: '龍頭',
      leaderDimensions: leaderDimensions([]),
    })

    expect(framework).toMatchObject({ mode: 'balanced' })
    expect(framework.mode).not.toContain('leader')
  })
})
