// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const okFetch = () =>
  vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ status: 200, msg: 'success', data: [] }),
  }))

async function loadFreshGovernor() {
  vi.resetModules()
  return import('../../api/_lib/finmind-governor.js')
}

describe('finmind-governor · FINMIND_HOURLY_CAP', () => {
  const fixedNow = Date.parse('2026-12-26T04:00:00.000Z') // Saturday 12:00 Asia/Taipei (outside Sunday maintenance)

  beforeEach(() => {
    vi.unstubAllEnvs()
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('defaults to 1600 when FINMIND_HOURLY_CAP is unset and blocks on call 1601', async () => {
    delete process.env.FINMIND_HOURLY_CAP
    const governor = await loadFreshGovernor()
    expect(governor.getFinMindGovernorState().capacity).toBe(1600)

    const fetchImpl = okFetch()
    const silentDropRecorder = vi.fn()
    for (let i = 0; i < 1600; i += 1) {
      await governor.queryFinMindDataset('dividend', {
        code: '9901',
        startDate: '2026-12-01',
        endDate: '2026-12-02',
        fetchImpl,
        silentDropRecorder,
      })
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1600)
    await expect(
      governor.queryFinMindDataset('dividend', {
        code: '9901',
        startDate: '2026-12-01',
        endDate: '2026-12-02',
        fetchImpl,
        silentDropRecorder,
      })
    ).rejects.toMatchObject({ status: 429, code: 'governor_blocked' })
    expect(fetchImpl).toHaveBeenCalledTimes(1600)
  })

  it('accepts FINMIND_HOURLY_CAP=4000: call 1601 passes, call 4000 passes, call 4001 blocks', async () => {
    vi.stubEnv('FINMIND_HOURLY_CAP', '4000')
    const governor = await loadFreshGovernor()
    expect(governor.getFinMindGovernorState().capacity).toBe(4000)

    const fetchImpl = okFetch()
    const silentDropRecorder = vi.fn()
    for (let i = 0; i < 1601; i += 1) {
      await governor.queryFinMindDataset('dividend', {
        code: '9901',
        startDate: '2026-12-01',
        endDate: '2026-12-02',
        fetchImpl,
        silentDropRecorder,
      })
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1601)

    for (let i = 1601; i < 4000; i += 1) {
      await governor.queryFinMindDataset('dividend', {
        code: '9901',
        startDate: '2026-12-01',
        endDate: '2026-12-02',
        fetchImpl,
        silentDropRecorder,
      })
    }
    expect(fetchImpl).toHaveBeenCalledTimes(4000)

    await expect(
      governor.queryFinMindDataset('dividend', {
        code: '9901',
        startDate: '2026-12-01',
        endDate: '2026-12-02',
        fetchImpl,
        silentDropRecorder,
      })
    ).rejects.toMatchObject({ status: 429, code: 'governor_blocked' })
    expect(fetchImpl).toHaveBeenCalledTimes(4000)
  })

  it.each(['abc', '0', '-1', '1.5', '5001', '', 'Infinity', '1e3'])(
    'falls back to 1600 for invalid FINMIND_HOURLY_CAP=%j',
    async (badValue) => {
      vi.stubEnv('FINMIND_HOURLY_CAP', badValue)
      const governor = await loadFreshGovernor()
      expect(governor.getFinMindGovernorState().capacity).toBe(1600)
    }
  )

  it.each([
    ['1', 1],
    ['5000', 5000],
  ])('accepts boundary integer FINMIND_HOURLY_CAP=%j as %d', async (raw, expected) => {
    vi.stubEnv('FINMIND_HOURLY_CAP', raw)
    const governor = await loadFreshGovernor()
    expect(governor.getFinMindGovernorState().capacity).toBe(expected)
  })

  it('keeps upstream HTTP 402 per-dataset cooldown and HTTP 429 global cooldown unchanged under cap 4000', async () => {
    vi.stubEnv('FINMIND_HOURLY_CAP', '4000')
    const gov402 = await loadFreshGovernor()
    const silentDropRecorder = vi.fn()
    const fetch402 = vi.fn(async () => ({
      ok: false,
      status: 402,
      text: async () => '{"status":402,"msg":"upper limit"}',
    }))
    await expect(
      gov402.queryFinMindDataset('dividend', {
        code: '9901',
        startDate: '2026-12-01',
        endDate: '2026-12-02',
        fetchImpl: fetch402,
        silentDropRecorder,
      })
    ).rejects.toMatchObject({ status: 402, code: 'rate_limited' })
    const state402 = gov402.getFinMindGovernorState()
    expect(state402.capacity).toBe(4000)
    expect(state402.blockedUntilByDataset.dividend).toBe(fixedNow + 60_000)
    expect(state402.globalBlockedUntil).toBe(0)

    const gov429 = await loadFreshGovernor()
    const fetch429 = vi.fn(async () => ({
      ok: false,
      status: 429,
      text: async () => 'too many requests',
    }))
    await expect(
      gov429.queryFinMindDataset('dividend', {
        code: '9901',
        startDate: '2026-12-01',
        endDate: '2026-12-02',
        fetchImpl: fetch429,
        silentDropRecorder,
      })
    ).rejects.toMatchObject({ status: 429, code: 'rate_limited' })
    const state429 = gov429.getFinMindGovernorState()
    expect(state429.capacity).toBe(4000)
    expect(state429.globalBlockedUntil).toBe(fixedNow + 60_000)
  })
})
