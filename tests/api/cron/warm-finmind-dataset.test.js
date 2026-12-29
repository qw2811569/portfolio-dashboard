// @ts-check
/**
 * Wave 6.2.2 — verifies the day-cache warmer endpoint orchestrates
 * /api/finmind upstream fetches across tracked stocks, respects
 * cadence/applicability rules, and surfaces partial failures.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runWarmer, _internal } from '../../../api/cron/warm-finmind-dataset.js'

import { warmFixture } from '../../fixtures/finmind-warm.js'

const { parseCodes, resolveDateRange } = _internal
let CACHE_DIR = ''

describe('parseCodes', () => {
  it('splits comma-separated codes and trims whitespace', () => {
    expect(parseCodes('2330,2317, 2454')).toEqual(['2330', '2317', '2454'])
  })

  it('returns empty for falsy input', () => {
    expect(parseCodes(undefined)).toEqual([])
    expect(parseCodes('')).toEqual([])
    expect(parseCodes(null)).toEqual([])
  })

  it('filters obviously invalid codes', () => {
    // Garbage strings, ETF codes, warrant patterns
    expect(parseCodes('2330,invalid-code,!!,2317')).toEqual(['2330', '2317'])
  })

  it('accepts mixed alphanumeric codes (e.g. 00919, 0050)', () => {
    expect(parseCodes('00919,0050,2330')).toEqual(['00919', '0050', '2330'])
  })
})

describe('resolveDateRange', () => {
  it('uses canonical cache range days for daily-trading datasets', () => {
    const config = { key: 'institutional' }
    const range = resolveDateRange(config, new Date('2026-05-18T00:00:00Z'))
    expect(range?.endDate).toBe('2026-05-18')
    expect(range?.startDate).toBe('2026-04-28') // 20 days back per Wave 6.0 canonicalCacheRange
    expect(range?.daysBack).toBe(20)
  })

  it('returns null for snapshot datasets', () => {
    const config = { key: 'risk' }
    const range = resolveDateRange(config, new Date('2026-05-18'))
    expect(range).toBeNull()
  })
})

describe('runWarmer', () => {
  const ORIGINAL_CACHE_DIR = process.env.FINMIND_CACHE_DIR
  beforeEach(async () => {
    vi.useFakeTimers()
    // Monday in Taipei
    vi.setSystemTime(new Date('2026-05-18T08:00:00.000Z'))
    CACHE_DIR = await mkdtemp(path.join(os.tmpdir(), 'warm-finmind-cache-'))
    process.env.FINMIND_CACHE_DIR = CACHE_DIR
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    // ⚠️ 不能 `delete`：`tests/setup.js` 全域設了 per-worker 的 cache 目錄，
    // 刪掉之後這一檔後面的測試會退回 repo 內的 `data/finmind-cache/`（issue #1069）。
    // 還原成進來時的值，而不是拿掉。
    if (ORIGINAL_CACHE_DIR === undefined) delete process.env.FINMIND_CACHE_DIR
    else process.env.FINMIND_CACHE_DIR = ORIGINAL_CACHE_DIR
    await rm(CACHE_DIR, { recursive: true, force: true })
  })

  it('returns unknown-dataset for invalid dataset', async () => {
    const result = await runWarmer({
      dataset: 'nope',
      codes: ['2330'],
      origin: 'http://localhost',
    })
    expect(result.applicable).toBe(false)
    expect(result.reason).toBe('unknown-dataset')
    expect(result.warmed).toBe(0)
  })

  it('returns dataset-not-day-cache-eligible for non-eligible datasets', async () => {
    const result = await runWarmer({
      dataset: 'financials',
      codes: ['2330'],
      origin: 'http://localhost',
    })
    expect(result.applicable).toBe(false)
    expect(result.reason).toBe('dataset-not-day-cache-eligible')
  })

  it('returns not-applicable-today on weekends', async () => {
    // Saturday in Taipei
    vi.setSystemTime(new Date('2026-05-16T08:00:00.000Z'))
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330', '2317'],
      origin: 'http://localhost',
    })
    expect(result.applicable).toBe(false)
    expect(result.reason).toBe('not-applicable-today')
    expect(result.skipped).toBe(2)
  })

  it('returns no-codes when codes list is empty AND loader returns empty', async () => {
    const result = await runWarmer({
      dataset: 'institutional',
      codes: [],
      origin: 'http://localhost',
      loadCodesImpl: async () => [],
    })
    expect(result.applicable).toBe(true)
    expect(result.reason).toBe('no-codes')
    expect(result.codeSource).toBe('tracked-stocks')
  })

  it('falls back to tracked-stocks loader when codes is empty', async () => {
    const fetchImpl = vi.fn(async (url) => ({
      ok: true,
      json: async () => warmFixture(url),
    }))
    const loadCodesImpl = vi.fn(async () => ['2330', '2317'])
    const result = await runWarmer({
      dataset: 'institutional',
      codes: [], // empty → triggers loader
      origin: 'http://localhost',
      perStockPauseMs: 0,
      fetchImpl,
      loadCodesImpl,
    })
    expect(loadCodesImpl).toHaveBeenCalled()
    expect(result.applicable).toBe(true)
    expect(result.warmed).toBe(2)
    expect(result.codeSource).toBe('tracked-stocks')
  })

  it('skips loader when codes is provided explicitly', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, data: [] }),
    }))
    const loadCodesImpl = vi.fn(async () => ['9999'])
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      fetchImpl,
      loadCodesImpl,
    })
    expect(loadCodesImpl).not.toHaveBeenCalled()
    expect(result.codeSource).toBe('param')
    expect(result.warmed).toBe(0)
    expect(result.unknownEmpty).toBe(1)
  })

  it('fetches each code via /api/finmind and counts warmed/failures', async () => {
    const calls = []
    const fetchImpl = vi.fn(async (url) => {
      calls.push(String(url))
      const u = new URL(String(url))
      const code = u.searchParams.get('code')
      if (code === '2317') {
        return { ok: false, status: 500 }
      }
      return {
        ok: true,
        json: async () => ({
          success: true,
          dataset: 'institutional',
          code,
          ...warmFixture(url),
        }),
      }
    })

    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330', '2317', '2454'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      fetchImpl,
    })

    expect(result.applicable).toBe(true)
    expect(result.warmed).toBe(2)
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatchObject({ code: '2317' })
    expect(calls).toHaveLength(3)
    // Verify URL includes start/end date (structure holds for every call regardless of the run-day rotation)
    expect(calls[0]).toContain('dataset=institutional')
    // Every code is still fetched each run — rotation reorders, it does not drop (so assert membership, not index)
    expect(calls.some((c) => c.includes('code=2330'))).toBe(true)
    expect(calls[0]).toContain('start_date=')
    expect(calls[0]).toContain('end_date=')
    // No cache_ok=1 — warmer wants fresh upstream
    expect(calls[0]).not.toContain('cache_ok=')
  })

  it('honors custom isTradingDay predicate', async () => {
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330'],
      origin: 'http://localhost',
      isTradingDay: () => false,
    })
    expect(result.applicable).toBe(false)
    expect(result.reason).toBe('not-applicable-today')
  })

  it('measures durationMs', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, data: [] }),
    }))
    vi.useRealTimers() // Need real timers to measure duration
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      fetchImpl,
      isTradingDay: () => true,
    })
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('captures fetch exceptions as failures', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network down')
    })
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      fetchImpl,
    })
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0].error).toContain('network down')
  })

  it('treats success:false payload as failure', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ success: false, error: 'quota exceeded' }),
    }))
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      fetchImpl,
    })
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0].error).toContain('quota')
  })

  it('keeps cron success when both prune hooks throw and still returns prune summary fields', async () => {
    const fetchImpl = vi.fn(async (url) => ({
      ok: true,
      json: async () => warmFixture(url),
    }))
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      fetchImpl,
      pruneDayCacheImpl: async () => {
        throw new Error('day prune failed')
      },
      pruneServerCacheImpl: async () => {
        throw new Error('server prune failed')
      },
      logger: { warn: vi.fn() },
    })

    expect(result.applicable).toBe(true)
    expect(result.warmed).toBe(1)
    expect(result.failures).toEqual([])
    expect(result.prunedDayFiles).toBe(0)
    expect(result.prunedServerFiles).toBe(0)
    expect(result.pruneBytesFreed).toBe(0)
    expect(result.pruneError).toContain('day prune failed')
    expect(result.pruneError).toContain('server prune failed')
  })

  it('retries a timed-out code once after the main pass and reports retriedCount', async () => {
    const seen = []
    let retriedOnce = false
    const fetchImpl = vi.fn(async (url) => {
      const code = new URL(String(url)).searchParams.get('code')
      seen.push(code)
      if (seen.length === 1 && !retriedOnce) {
        retriedOnce = true
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      return {
        ok: true,
        json: async () => warmFixture(url),
      }
    })
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330', '2317'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      fetchImpl,
    })

    expect(seen).toHaveLength(3)
    expect(seen[2]).toBe(seen[0])
    expect(result.warmed).toBe(2)
    expect(result.failures).toEqual([])
    expect(result.retriedCount).toBe(1)
  })

  it('does not retry non-timeout thrown errors', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network down')
    })
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      fetchImpl,
    })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(result.failures).toHaveLength(1)
    expect(result.retriedCount).toBeUndefined()
  })

  it('skips retrying a timed-out code when the run budget is exhausted', async () => {
    let clock = 0
    const fetchImpl = vi.fn(async (url) => {
      clock += 60
      if (clock === 60) {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      return {
        ok: true,
        json: async () => warmFixture(url),
      }
    })
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330', '2317'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      fetchImpl,
      nowMsFn: () => clock,
      runBudgetMs: 150,
      runReserveMs: 50, // threshold = 100ms
    })

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(result.warmed).toBe(1)
    expect(result.failures).toHaveLength(1)
    expect(result.retriedCount).toBeUndefined()
  })

  it('skips retrying a timed-out code when elapsed time equals the budget threshold', async () => {
    let clock = 0
    const fetchImpl = vi.fn(async (url) => {
      clock += 60
      if (clock === 60) {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      return {
        ok: true,
        json: async () => warmFixture(url),
      }
    })
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330', '2317'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      fetchImpl,
      nowMsFn: () => clock,
      runBudgetMs: 170,
      runReserveMs: 50, // threshold = 120ms (exact equality)
    })

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(result.warmed).toBe(1)
    expect(result.failures).toHaveLength(1)
    expect(result.retriedCount).toBeUndefined()
  })

  it('skips retrying a timed-out code when the pre-retry pause crosses the budget threshold', async () => {
    const startMs = Date.now()
    let calls = 0
    const fetchImpl = vi.fn(async (url) => {
      calls += 1
      if (calls === 1) {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      // 100ms below the 1,500,000ms threshold before the 250ms retry pause; crosses during pause.
      vi.setSystemTime(startMs + 1_499_900)
      return {
        ok: true,
        json: async () => warmFixture(url),
      }
    })
    const promise = runWarmer({
      dataset: 'institutional',
      codes: ['2330', '2317'],
      origin: 'http://localhost',
      perStockPauseMs: 250,
      fetchImpl,
      runBudgetMs: 1_800_000,
      runReserveMs: 300_000, // threshold = 1,500,000ms
    })
    await vi.advanceTimersByTimeAsync(1_000)
    const result = await promise

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(result.warmed).toBe(1)
    expect(result.failures).toHaveLength(1)
    expect(result.retriedCount).toBeUndefined()
  })
})
