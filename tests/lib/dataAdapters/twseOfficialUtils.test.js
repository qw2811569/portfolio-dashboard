import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { _resetRetrySpacingForTest } from '../../../api/_lib/retry-with-backoff.js'
import {
  enumerateCalendarDaysIso,
  fetchJsonWithTimeout,
  normalizeOfficialDate,
  parseNullableNumber,
  parseNumberValue,
  postTpexJson,
  resolveQueryDate,
} from '../../../src/lib/dataAdapters/twseOfficialUtils.js'

const originalFetch = global.fetch

function mockJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
  }
}

describe('twseOfficialUtils retry/logging boundary', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    global.fetch = originalFetch
    _resetRetrySpacingForTest()
  })

  it('caps an overlong range at the newest calendar days in chronological order', () => {
    expect(
      enumerateCalendarDaysIso('2026-01-01', '2026-04-15', {
        maxDays: 3,
      })
    ).toEqual(['2026-04-13', '2026-04-14', '2026-04-15'])
  })

  it('retries official JSON fetches on transient 503', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined)
    const silentDropRecorder = vi.fn().mockResolvedValue(undefined)
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(mockJsonResponse({}, { ok: false, status: 503 }))
      .mockResolvedValueOnce(mockJsonResponse({ stat: 'ok', data: [1] }))

    await expect(
      fetchJsonWithTimeout('https://www.tpex.org.tw/openapi/v1/example?response=json', {
        source: 'tpex',
        dataset: 'tpex-example',
        silentDropRecorder,
        retryOptions: { maxAttempts: 3, minSpacingMs: 0, sleep, random: () => 0 },
      })
    ).resolves.toEqual({ stat: 'ok', data: [1] })

    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledWith(1000)
    expect(silentDropRecorder).not.toHaveBeenCalled()
  })

  it('classifies TPEx non-ok stat as shape-mismatch and records once', async () => {
    const silentDropRecorder = vi.fn().mockResolvedValue(undefined)
    global.fetch = vi.fn().mockResolvedValue(mockJsonResponse({ stat: '系統忙碌' }))

    await expect(
      postTpexJson(
        'margin/balance',
        { date: '20260511' },
        {
          silentDropRecorder,
          retryOptions: { maxAttempts: 3, minSpacingMs: 0 },
        }
      )
    ).rejects.toThrow(/系統忙碌/)

    expect(silentDropRecorder).toHaveBeenCalledTimes(1)
    expect(silentDropRecorder.mock.calls[0][0]).toMatchObject({
      context: 'twseOfficialUtils.postTpexJson',
      source: 'tpex',
      reason: 'shape-mismatch',
      dataset: 'tpex-margin-balance',
      method: 'GET',
      attempts: 1,
    })
  })

  it('keeps the src utility free of silentDropLog imports', async () => {
    const source = await readFile(
      path.join(process.cwd(), 'src/lib/dataAdapters/twseOfficialUtils.js'),
      'utf8'
    )

    expect(source).not.toContain('api/_lib/silentDropLog')
    expect(source).not.toContain('_lib/silentDropLog')
    expect(source).not.toContain('recordSilentDrop')
  })

  it('G1: parseNumberValue and parseNullableNumber return null for missing/blank/dash/unreadable, 1080 for "1,080", and 0 for genuine zero', () => {
    for (const parse of [parseNumberValue, parseNullableNumber]) {
      expect(parse(undefined)).toBeNull()
      expect(parse(null)).toBeNull()
      expect(parse('')).toBeNull()
      expect(parse('   ')).toBeNull()
      expect(parse('—')).toBeNull()
      expect(parse('--')).toBeNull()
      expect(parse('---')).toBeNull()
      expect(parse('-')).toBeNull()
      expect(parse('N/A')).toBeNull()
      expect(parse(true)).toBeNull()
      expect(parse([1080])).toBeNull()
      expect(parse('12.3%%')).toBeNull()
      expect(parse('1,080')).toBe(1080)
      expect(parse('-1,080')).toBe(-1080)
      expect(parse('12.3%')).toBe(12.3)
      expect(parse(0)).toBe(0)
      expect(parse('0')).toBe(0)
    }
  })

  it('normalizes ROC dates via rocYmdToIso and rejects nonexistent dates without falling back to today', () => {
    expect(normalizeOfficialDate('115/1/5')).toBe('2026-01-05')
    expect(normalizeOfficialDate('115/01/05')).toBe('2026-01-05')
    expect(normalizeOfficialDate('1150105')).toBe('2026-01-05')
    expect(normalizeOfficialDate('99/12/31')).toBe('2010-12-31')
    expect(normalizeOfficialDate('民國 115 年 1 月 5 日')).toBe('2026-01-05')
    expect(normalizeOfficialDate('115/02/30')).toBeNull()
    expect(normalizeOfficialDate('1150230')).toBeNull()
    expect(normalizeOfficialDate('')).toBeNull()
    expect(resolveQueryDate({ startDate: '115/02/30', endDate: '115/02/30' })).toBe('')
  })
})
