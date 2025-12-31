// @ts-check
/**
 * Wave 6.3a — verifies /api/status/datasets returns per-dataset cadence,
 * applicability, publishWindow, and lastWarmerSuccessAt for UI consumers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _internal } from '../../api/status-datasets.js'

const {
  resolveRangeForDataset,
  computeNextRunAtTPE,
  buildDatasetStatus,
  buildCronMarkerStatus,
  DAY_CACHE_ELIGIBLE_DATASETS,
} = _internal

describe('resolveRangeForDataset', () => {
  it('returns days range for institutional', () => {
    const now = new Date('2026-05-18T08:00:00.000Z')
    const range = resolveRangeForDataset('institutional', now)
    expect(range?.endDate).toBe('2026-05-18')
    expect(range?.startDate).toBe('2026-04-28')
    expect(range?.daysBack).toBe(20)
  })

  it('returns null for snapshot dataset (risk)', () => {
    const range = resolveRangeForDataset('risk', new Date())
    expect(range).toBeNull()
  })

  it('returns months range converted to days for revenue', () => {
    const now = new Date('2026-05-18T08:00:00.000Z')
    const range = resolveRangeForDataset('revenue', now)
    expect(range?.daysBack).toBeGreaterThanOrEqual(12 * 31 - 1)
  })

  it('returns null for unknown dataset', () => {
    expect(resolveRangeForDataset('nonexistent', new Date())).toBeNull()
  })
})

describe('computeNextRunAtTPE', () => {
  it("returns today's window when current TPE time is before publish window", () => {
    // Monday 06:00 TPE = Sunday 22:00 UTC
    const now = new Date('2026-05-17T22:00:00.000Z')
    const nextRun = computeNextRunAtTPE({ hour: 15, minute: 30 }, now)
    expect(nextRun).toBeTruthy()
    const nextDate = new Date(nextRun)
    expect(nextDate.getTime()).toBeGreaterThan(now.getTime())
  })

  it('returns tomorrow when current TPE time is past publish window', () => {
    // Tuesday 20:00 TPE = Tuesday 12:00 UTC (past 15:30 TPE window)
    const now = new Date('2026-05-19T12:00:00.000Z')
    const nextRun = computeNextRunAtTPE({ hour: 15, minute: 30 }, now)
    expect(nextRun).toBeTruthy()
    const nextDate = new Date(nextRun)
    expect(nextDate.getTime()).toBeGreaterThan(now.getTime())
    expect(nextDate.getTime() - now.getTime()).toBeGreaterThan(15 * 60 * 60 * 1000)
  })

  it('returns null for empty publish window', () => {
    expect(computeNextRunAtTPE({}, new Date())).toBeNull()
    expect(computeNextRunAtTPE(null, new Date())).toBeNull()
  })

  it('honors monthDays applicability for revenue-like windows', () => {
    // May 16 TPE = May 16 UTC — past revenue window [10-15], next run is Jun 10
    const now = new Date('2026-05-16T12:00:00.000Z')
    const nextRun = computeNextRunAtTPE({ hour: 19, minute: 30 }, now, {
      monthDays: [10, 11, 12, 13, 14, 15],
    })
    expect(nextRun).toBeTruthy()
    const nextDate = new Date(nextRun)
    // Must be in June (month 6) and within day 10-15
    expect(nextDate.toISOString()).toMatch(/^2026-06-1[0-5]/)
  })

  it('honors monthDays + today inside window', () => {
    // May 12 TPE 10:00 = May 12 02:00 UTC — today inside [10-15] window, before 19:30
    const now = new Date('2026-05-12T02:00:00.000Z')
    const nextRun = computeNextRunAtTPE({ hour: 19, minute: 30 }, now, {
      monthDays: [10, 11, 12, 13, 14, 15],
    })
    expect(nextRun).toBeTruthy()
    const nextDate = new Date(nextRun)
    expect(nextDate.toISOString().slice(0, 10)).toBe('2026-05-12')
  })

  it('honors months applicability for dividend-like windows', () => {
    // March - dividend window [5-9] is in the future
    const now = new Date('2026-03-15T12:00:00.000Z')
    const nextRun = computeNextRunAtTPE({ hour: 20, minute: 45 }, now, { months: [5, 6, 7, 8, 9] })
    expect(nextRun).toBeTruthy()
    const nextDate = new Date(nextRun)
    expect(nextDate.toISOString().slice(0, 7)).toBe('2026-05')
  })

  it('honors tradingDayOnly applicability (skips weekend)', () => {
    // Saturday 06:00 TPE = Friday 22:00 UTC
    const now = new Date('2026-05-15T22:00:00.000Z') // Sat 06:00 TPE
    const nextRun = computeNextRunAtTPE({ hour: 15, minute: 30 }, now, { tradingDayOnly: true })
    expect(nextRun).toBeTruthy()
    const nextDate = new Date(nextRun)
    // Next must be a weekday — not Sat/Sun
    const wd = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Taipei',
      weekday: 'short',
    }).format(nextDate)
    expect(['Sat', 'Sun']).not.toContain(wd)
  })
})

describe('buildDatasetStatus', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-18T08:00:00.000Z')) // Monday TPE
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('returns status for institutional', async () => {
    const status = await buildDatasetStatus('institutional', new Date())
    expect(status).not.toBeNull()
    expect(status?.dataset).toBe('institutional')
    expect(status?.cadence).toBe('daily-trading')
    expect(status?.uiLabel?.['zh-TW']).toBe('三大法人')
    expect(status?.uiLabel?.en).toBe('Institutional Flow')
    expect(status?.applicableToday).toBe(true) // Monday
    expect(status?.publishWindowTPE).toEqual({ hour: 16, minute: 30 })
    expect(status?.dayCacheEligible).toBe(true)
    expect(status?.coverage?.expectedDays).toBe(21) // 20 daysBack + endDate day
  })

  it('returns status for non-day-cache-eligible dataset (financials)', async () => {
    const status = await buildDatasetStatus('financials', new Date())
    expect(status?.dataset).toBe('financials')
    expect(status?.cadence).toBe('quarterly')
    expect(status?.dayCacheEligible).toBe(false)
    expect(status?.coverage).toBeNull()
  })

  it('returns status for snapshot dataset (risk)', async () => {
    const status = await buildDatasetStatus('risk', new Date())
    expect(status?.dataset).toBe('risk')
    expect(status?.cadence).toBe('daily-continuous')
    expect(status?.coverage).toBeNull() // snapshot has no day-range coverage
  })

  it('returns null for unknown dataset', async () => {
    const status = await buildDatasetStatus('nonexistent', new Date())
    expect(status).toBeNull()
  })

  it('marks weekend as not applicable for tradingDayOnly datasets', async () => {
    // Saturday in TPE (UTC Sat 08:00 = TPE Sat 16:00)
    const status = await buildDatasetStatus('institutional', new Date('2026-05-16T08:00:00.000Z'))
    expect(status?.applicableToday).toBe(false)
  })

  it('reads lastSuccessAt (canonical writer field) from marker (Codex audit fix)', async () => {
    // markCronSuccess writes the canonical field `lastSuccessAt`. Status
    // endpoint must read it back; the prior reader checked `successAt` only
    // and would silently report null for every successful warmer.
    const cronLastSuccessModule = await import('../../src/lib/cronLastSuccess.js')
    const spy = vi.spyOn(cronLastSuccessModule, 'readLastSuccessMarker').mockResolvedValue({
      lastSuccessAt: '2026-05-18T08:30:00.000Z',
    })
    const status = await buildDatasetStatus('institutional', new Date())
    expect(status?.lastWarmerSuccessAt).toBe('2026-05-18T08:30:00.000Z')
    spy.mockRestore()
  })

  it('falls back to legacy successAt field for older marker payloads', async () => {
    const cronLastSuccessModule = await import('../../src/lib/cronLastSuccess.js')
    const spy = vi.spyOn(cronLastSuccessModule, 'readLastSuccessMarker').mockResolvedValue({
      successAt: '2026-05-17T08:30:00.000Z',
    })
    const status = await buildDatasetStatus('institutional', new Date())
    expect(status?.lastWarmerSuccessAt).toBe('2026-05-17T08:30:00.000Z')
    spy.mockRestore()
  })

  // Data-source charter PR #4 (2026-05-24): expose binary `degraded`
  // boolean so the UI can distinguish "fresh failure since last success"
  // from "never ran" or "recovered". Derived from marker's
  // `lastAttemptStatus` + ordering; NOT from silentDropLog (per Codex
  // R1 §B.4 — silentDropLog is failure-attempt observability, not state).
  describe('PR #4: degraded boolean', () => {
    it('returns degraded=true when lastAttemptStatus=failed AND lastAttemptAt > lastSuccessAt', async () => {
      const cronLastSuccessModule = await import('../../src/lib/cronLastSuccess.js')
      const spy = vi.spyOn(cronLastSuccessModule, 'readLastSuccessMarker').mockResolvedValue({
        lastSuccessAt: '2026-05-23T08:30:00.000Z',
        lastAttemptAt: '2026-05-24T08:30:00.000Z',
        lastAttemptStatus: 'failed',
      })
      const status = await buildDatasetStatus('institutional', new Date())
      expect(status?.degraded).toBe(true)
      expect(status?.lastWarmerSuccessAt).toBe('2026-05-23T08:30:00.000Z')
      spy.mockRestore()
    })

    it('returns degraded=false when lastAttemptStatus=failed BUT lastSuccessAt is more recent (recovered)', async () => {
      const cronLastSuccessModule = await import('../../src/lib/cronLastSuccess.js')
      const spy = vi.spyOn(cronLastSuccessModule, 'readLastSuccessMarker').mockResolvedValue({
        lastSuccessAt: '2026-05-24T09:00:00.000Z',
        lastAttemptAt: '2026-05-24T08:00:00.000Z',
        lastAttemptStatus: 'failed',
      })
      const status = await buildDatasetStatus('institutional', new Date())
      // Stale failure followed by fresh success → recovered, not degraded
      expect(status?.degraded).toBe(false)
      spy.mockRestore()
    })

    it('returns degraded=true when never succeeded but last attempt failed', async () => {
      const cronLastSuccessModule = await import('../../src/lib/cronLastSuccess.js')
      const spy = vi.spyOn(cronLastSuccessModule, 'readLastSuccessMarker').mockResolvedValue({
        lastSuccessAt: null,
        lastAttemptAt: '2026-05-24T08:30:00.000Z',
        lastAttemptStatus: 'failed',
      })
      const status = await buildDatasetStatus('institutional', new Date())
      expect(status?.degraded).toBe(true)
      expect(status?.lastWarmerSuccessAt).toBeNull()
      spy.mockRestore()
    })

    it('returns degraded=false when marker only has lastSuccessAt (clean success)', async () => {
      const cronLastSuccessModule = await import('../../src/lib/cronLastSuccess.js')
      const spy = vi.spyOn(cronLastSuccessModule, 'readLastSuccessMarker').mockResolvedValue({
        lastSuccessAt: '2026-05-24T08:30:00.000Z',
      })
      const status = await buildDatasetStatus('institutional', new Date())
      expect(status?.degraded).toBe(false)
      spy.mockRestore()
    })

    it('returns degraded=false when no marker exists at all', async () => {
      const cronLastSuccessModule = await import('../../src/lib/cronLastSuccess.js')
      const spy = vi.spyOn(cronLastSuccessModule, 'readLastSuccessMarker').mockResolvedValue(null)
      const status = await buildDatasetStatus('institutional', new Date())
      expect(status?.degraded).toBe(false)
      expect(status?.lastWarmerSuccessAt).toBeNull()
      spy.mockRestore()
    })
  })
})

describe('buildCronMarkerStatus', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('surfaces generate-daily-analysis cron marker fields', async () => {
    const cronLastSuccessModule = await import('../../src/lib/cronLastSuccess.js')
    const spy = vi.spyOn(cronLastSuccessModule, 'readLastSuccessMarker').mockResolvedValue({
      lastSuccessAt: '2026-06-05T06:40:00.000Z',
      lastAttemptAt: '2026-06-05T06:40:00.000Z',
      lastAttemptStatus: 'success',
      expectedCadence: 'weekday-daily',
    })

    const status = await buildCronMarkerStatus('generate-daily-analysis')

    expect(status).toMatchObject({
      job: 'generate-daily-analysis',
      lastSuccessAt: '2026-06-05T06:40:00.000Z',
      lastAttemptAt: '2026-06-05T06:40:00.000Z',
      lastAttemptStatus: 'success',
      expectedCadence: 'weekday-daily',
      markerReadError: false,
      degraded: false,
    })
    expect(spy).toHaveBeenCalledWith('generate-daily-analysis', {
      access: 'private',
      logger: { warn: expect.any(Function), error: expect.any(Function) },
    })
  })

  it('marks generate-daily-analysis degraded when latest attempt failed after success', async () => {
    const cronLastSuccessModule = await import('../../src/lib/cronLastSuccess.js')
    vi.spyOn(cronLastSuccessModule, 'readLastSuccessMarker').mockResolvedValue({
      lastSuccessAt: '2026-06-04T06:40:00.000Z',
      lastAttemptAt: '2026-06-05T06:40:00.000Z',
      lastAttemptStatus: 'failed',
    })

    const status = await buildCronMarkerStatus('generate-daily-analysis')

    expect(status.degraded).toBe(true)
    expect(status.markerReadError).toBe(false)
  })

  it('keeps endpoint shape when generate-daily-analysis marker read fails', async () => {
    const cronLastSuccessModule = await import('../../src/lib/cronLastSuccess.js')
    vi.spyOn(cronLastSuccessModule, 'readLastSuccessMarker').mockRejectedValue(
      new Error('storage unavailable')
    )

    const status = await buildCronMarkerStatus('generate-daily-analysis')

    expect(status).toMatchObject({
      job: 'generate-daily-analysis',
      lastSuccessAt: null,
      lastAttemptAt: null,
      lastAttemptStatus: null,
      markerReadError: true,
      degraded: false,
    })
  })
})

describe('HTTP handler integration', () => {
  function createMockResponse() {
    return {
      statusCode: 200,
      payload: null,
      headers: {},
      setHeader(key, value) {
        this.headers[key] = value
      },
      status(code) {
        this.statusCode = code
        return this
      },
      json(payload) {
        this.payload = payload
        return payload
      },
      end() {},
    }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-18T08:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('GET / returns all datasets', async () => {
    const { default: handler } = await import('../../api/status-datasets.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {}, headers: { 'x-forwarded-for': '127.0.0.1' } }, res)
    expect(res.statusCode).toBe(200)
    expect(res.payload?.ok).toBe(true)
    expect(Array.isArray(res.payload?.datasets)).toBe(true)
    expect(res.payload.datasets.length).toBeGreaterThan(10)
    expect(res.payload?.timezone).toBe('Asia/Taipei')
    expect(res.payload?.cronJobs?.dailyAnalysis?.job).toBe('generate-daily-analysis')
  })

  it('GET ?dataset=institutional returns single dataset', async () => {
    const { default: handler } = await import('../../api/status-datasets.js')
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { dataset: 'institutional' },
        headers: { 'x-forwarded-for': '127.0.0.1' },
      },
      res
    )
    expect(res.statusCode).toBe(200)
    expect(res.payload.datasets).toHaveLength(1)
    expect(res.payload.datasets[0].dataset).toBe('institutional')
  })

  it('GET ?dataset=unknown returns 400', async () => {
    const { default: handler } = await import('../../api/status-datasets.js')
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { dataset: 'nonexistent' },
        headers: { 'x-forwarded-for': '127.0.0.1' },
      },
      res
    )
    expect(res.statusCode).toBe(400)
    expect(res.payload?.error).toMatch(/Unknown dataset/)
  })

  it('POST returns 405', async () => {
    const { default: handler } = await import('../../api/status-datasets.js')
    const res = createMockResponse()
    await handler({ method: 'POST', query: {}, headers: { 'x-forwarded-for': '127.0.0.1' } }, res)
    expect(res.statusCode).toBe(405)
  })
})

describe('DAY_CACHE_ELIGIBLE_DATASETS', () => {
  it('contains exactly the 5 row-per-date eligible datasets', () => {
    expect(Array.from(DAY_CACHE_ELIGIBLE_DATASETS).sort()).toEqual(
      ['institutional', 'margin', 'price', 'shareholding', 'valuation'].sort()
    )
  })

  it('does NOT include news (multi-row per date)', () => {
    expect(DAY_CACHE_ELIGIBLE_DATASETS.has('news')).toBe(false)
  })

  it('does NOT include event-based datasets (dividend, capitalReduction)', () => {
    expect(DAY_CACHE_ELIGIBLE_DATASETS.has('dividend')).toBe(false)
    expect(DAY_CACHE_ELIGIBLE_DATASETS.has('dividendResult')).toBe(false)
    expect(DAY_CACHE_ELIGIBLE_DATASETS.has('capitalReductionReferencePrice')).toBe(false)
  })
})
