// @ts-check
import { describe, expect, it } from 'vitest'
import {
  buildDailyAnalysisRequest,
  formatHistoricalAnalogsForPrompt,
} from '../../src/lib/dailyAnalysisRuntime.js'

describe('lib/dailyAnalysisRuntime — historicalAnalogs in prompt', () => {
  it('includes <historical_analogs> block when analogs are provided', () => {
    const analogsByCode = {
      '2330': [
        {
          code: 'CASE-001',
          name: '台積電',
          period: '2024-Q4',
          thesis: 'sector match + earnings-beat',
          verdict: 'supported',
          note: '5-day +8%',
        },
      ],
      '2454': [
        {
          code: 'CASE-002',
          name: '聯發科',
          period: '2025-03',
          thesis: 'downgrade event',
          verdict: 'contradicted',
          note: '3-day -4%',
        },
      ],
    }

    const body = buildDailyAnalysisRequest({
      historicalAnalogs: formatHistoricalAnalogsForPrompt(analogsByCode),
    })

    expect(body.userPrompt).toContain('<historical_analogs>')
    expect(body.userPrompt).toContain('</historical_analogs>')
    expect(body.userPrompt).toContain('2330')
    expect(body.userPrompt).toContain('2454')
    expect(body.userPrompt).toContain('earnings-beat')
    expect(body.userPrompt).toContain('downgrade event')
  })

  it('omits <historical_analogs> block when analogs are empty', () => {
    const body = buildDailyAnalysisRequest({
      historicalAnalogs: formatHistoricalAnalogsForPrompt({}),
    })

    expect(body.userPrompt).not.toContain('<historical_analogs>')
  })

  it('omits <historical_analogs> block when analogs string is empty', () => {
    const body = buildDailyAnalysisRequest({
      historicalAnalogs: '',
    })

    expect(body.userPrompt).not.toContain('<historical_analogs>')
  })

  it('caps per-stock analogs to 2', () => {
    const analogsByCode = {
      '2330': [
        { code: 'C1', name: 'A1', period: '2024-Q1', thesis: 't1', verdict: 'supported', note: '' },
        { code: 'C2', name: 'A2', period: '2024-Q2', thesis: 't2', verdict: 'supported', note: '' },
        { code: 'C3', name: 'A3', period: '2024-Q3', thesis: 't3', verdict: 'mixed', note: '' },
      ],
    }

    const result = formatHistoricalAnalogsForPrompt(analogsByCode)
    expect(result).toContain('A1')
    expect(result).toContain('A2')
    expect(result).not.toContain('A3')
  })

  it('caps total stocks to 3', () => {
    const analogsByCode = {
      '2330': [{ code: 'C1', name: 'A1', period: 'P1', thesis: 't1', verdict: 'supported', note: '' }],
      '2454': [{ code: 'C2', name: 'A2', period: 'P2', thesis: 't2', verdict: 'supported', note: '' }],
      '2317': [{ code: 'C3', name: 'A3', period: 'P3', thesis: 't3', verdict: 'supported', note: '' }],
      '2881': [{ code: 'C4', name: 'A4', period: 'P4', thesis: 't4', verdict: 'supported', note: '' }],
    }

    const result = formatHistoricalAnalogsForPrompt(analogsByCode)
    expect(result).toContain('2330')
    expect(result).toContain('2454')
    expect(result).toContain('2317')
    expect(result).not.toContain('2881')
  })

  it('does not crash with null/undefined input', () => {
    expect(() => formatHistoricalAnalogsForPrompt(null)).not.toThrow()
    expect(() => formatHistoricalAnalogsForPrompt(undefined)).not.toThrow()
  })

  it('returns empty string when all stocks have zero analogs', () => {
    const result = formatHistoricalAnalogsForPrompt({
      '2330': [],
      '2454': null,
    })
    expect(result).toBe('')
  })

  // Sprint 4 §2 R1 (Codex review) — `orderedCodes` enforces portfolio
  // top-N selection, not arbitrary Object.keys() iteration order.
  it('honors orderedCodes for portfolio-weighted analog cap', () => {
    const map = {
      A: [{ name: 'AnameA', period: '2024', thesis: 'tA', verdict: 'vA' }],
      B: [{ name: 'AnameB', period: '2024', thesis: 'tB', verdict: 'vB' }],
      C: [{ name: 'AnameC', period: '2024', thesis: 'tC', verdict: 'vC' }],
      D: [{ name: 'AnameD', period: '2024', thesis: 'tD', verdict: 'vD' }],
    }
    // Portfolio top 3 by weight: D, A, C — B has lower weight, excluded.
    const result = formatHistoricalAnalogsForPrompt(map, { orderedCodes: ['D', 'A', 'C', 'B'] })
    expect(result).toContain('AnameD')
    expect(result).toContain('AnameA')
    expect(result).toContain('AnameC')
    expect(result).not.toContain('AnameB')
    expect(result.indexOf('AnameD')).toBeLessThan(result.indexOf('AnameA'))
    expect(result.indexOf('AnameA')).toBeLessThan(result.indexOf('AnameC'))
  })

  it('falls back to Object.keys order when orderedCodes is omitted', () => {
    const map = {
      X: [{ name: 'AnameX', period: '2024', thesis: 't', verdict: 'v' }],
      Y: [{ name: 'AnameY', period: '2024', thesis: 't', verdict: 'v' }],
    }
    const result = formatHistoricalAnalogsForPrompt(map)
    expect(result).toContain('AnameX')
    expect(result).toContain('AnameY')
  })
})
