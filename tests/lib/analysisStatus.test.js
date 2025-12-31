// @ts-check
import { describe, expect, it } from 'vitest'
import {
  ANALYSIS_STATUS,
  inferAnalysisStatus,
  normalizeAnalysisStatus,
} from '../../src/lib/analysisStatus.js'

describe('normalizeAnalysisStatus', () => {
  it('returns the value when it is in the allowed set', () => {
    expect(normalizeAnalysisStatus(ANALYSIS_STATUS.SUCCEEDED)).toBe('succeeded')
    expect(normalizeAnalysisStatus('failed')).toBe('failed')
    expect(normalizeAnalysisStatus('partial')).toBe('partial')
    expect(normalizeAnalysisStatus('pending')).toBe('pending')
  })

  it('falls back when the value is missing or invalid', () => {
    expect(normalizeAnalysisStatus(null)).toBe('pending')
    expect(normalizeAnalysisStatus(undefined)).toBe('pending')
    expect(normalizeAnalysisStatus('')).toBe('pending')
    expect(normalizeAnalysisStatus('weird')).toBe('pending')
    expect(normalizeAnalysisStatus(42)).toBe('pending')
  })

  it('honours the provided fallback', () => {
    expect(normalizeAnalysisStatus(undefined, ANALYSIS_STATUS.SUCCEEDED)).toBe('succeeded')
  })
})

describe('inferAnalysisStatus', () => {
  it('returns failed when ai errored without insight', () => {
    expect(
      inferAnalysisStatus({
        aiInsight: null,
        aiError: { message: 'AI 分析逾時，請稍後再試。', code: '20' },
      })
    ).toBe('failed')
  })

  it('returns pending when no insight and no error', () => {
    expect(inferAnalysisStatus({ aiInsight: null, aiError: null })).toBe('pending')
    expect(inferAnalysisStatus({ aiInsight: '   ', aiError: null })).toBe('pending')
  })

  it('returns succeeded when contract is disabled but insight exists', () => {
    expect(
      inferAnalysisStatus({
        aiInsight: 'today summary',
        stockSignalMeta: { contractEnabled: false, targetCount: 3 },
      })
    ).toBe('succeeded')
  })

  it('returns failed when contract enabled with targets but no valid signals parsed', () => {
    expect(
      inferAnalysisStatus({
        aiInsight: 'today summary',
        stockSignalMeta: {
          contractEnabled: true,
          targetCount: 20,
          validCount: 0,
          source: 'missing-stock-signals-block',
        },
      })
    ).toBe('failed')
  })

  it('rejects boolean validCount instead of coercing true into one valid signal', () => {
    expect(
      inferAnalysisStatus({
        aiInsight: 'today summary',
        stockSignalMeta: {
          contractEnabled: true,
          targetCount: 1,
          validCount: true,
          source: 'ai-stock-signals',
        },
      })
    ).toBe('failed')
  })

  it('returns partial when only some stocks have signals', () => {
    expect(
      inferAnalysisStatus({
        aiInsight: 'today summary',
        stockSignalMeta: {
          contractEnabled: true,
          targetCount: 20,
          validCount: 12,
          source: 'ai-stock-signals',
        },
      })
    ).toBe('partial')
  })

  it('returns succeeded when all targets have valid signals', () => {
    expect(
      inferAnalysisStatus({
        aiInsight: 'today summary',
        stockSignalMeta: {
          contractEnabled: true,
          targetCount: 5,
          validCount: 5,
          source: 'ai-stock-signals',
        },
      })
    ).toBe('succeeded')
  })

  it('returns succeeded when contract enabled with zero target count (no holdings)', () => {
    expect(
      inferAnalysisStatus({
        aiInsight: 'no holdings today',
        stockSignalMeta: { contractEnabled: true, targetCount: 0, validCount: 0 },
      })
    ).toBe('succeeded')
  })

  it('treats aiError without message as no error', () => {
    expect(inferAnalysisStatus({ aiInsight: null, aiError: { code: '0' } })).toBe('pending')
  })
})
