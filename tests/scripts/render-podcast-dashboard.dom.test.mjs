// @ts-check
// @vitest-environment jsdom
//
// Live-wiring test for the dashboard's inline freshness script. The pure
// computeViewStatus is unit-tested elsewhere; this file proves the EMBEDDED
// <script> actually toggles the DOM at the *viewer's* clock — the exact gap
// that pure-function tests miss (per memory feedback_unit_tests_miss_pointer_events).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHtml } from '../../scripts/render-podcast-dashboard.mjs'

const HEALTH = {
  level: 'L0',
  verdict: 'ADOPTED',
  run_id: '20260603-1335',
  attempt_id: '20260603-1335-a01',
  as_of: '2026-06-03T05:35:08Z',
  stale_after: '2026-06-04T05:35:08Z', // Thu 13:35 Taipei
  next_expected_run: '2026-06-05T05:35:00Z', // Fri 13:35 Taipei
  max_age_sec: 86400,
  trustworthy_for_recording: true,
}

/** Mount the rendered body into the live jsdom document and execute the inline script. */
function mountAndRun(health, bakeNow = new Date('2026-06-03T05:35:11Z')) {
  const html = renderHtml({
    health,
    day: '2026-06-03',
    decisionRows: [],
    runLog: [],
    now: bakeNow, // default render time = Wed (always fresh then)
  })
  const body = html.replace(/^[\s\S]*?<body>/, '').replace(/<\/body>[\s\S]*$/, '')
  document.body.innerHTML = body
  const behavior = [...document.querySelectorAll('script')].find(
    (s) => !s.getAttribute('type') && (s.textContent || '').includes('computeViewStatus')
  )
  if (!behavior) throw new Error('behavior script not found')
  // Scripts injected via innerHTML don't auto-run; execute it manually.
  // eslint-disable-next-line no-new-func
  new Function(behavior.textContent || '')()
}

beforeEach(() => {
  vi.useFakeTimers()
  // Force the best-effort live fetch to fail so the script falls back to the
  // baked snapshot — we are asserting the view-time recompute, not networking.
  // @ts-ignore
  global.fetch = vi.fn(() => Promise.reject(new Error('no-net')))
})

afterEach(() => {
  vi.useRealTimers()
  // @ts-ignore
  delete global.fetch
  document.body.innerHTML = ''
})

describe('inline freshness script (DOM wiring)', () => {
  it('FRESH view (Wed, before stale_after): no 過期, 可錄音 stays bright', () => {
    vi.setSystemTime(new Date('2026-06-03T10:00:00Z'))
    mountAndRun(HEALTH)
    expect(document.getElementById('fb-stale')?.hidden).toBe(true)
    expect(document.getElementById('fb-missed')?.hidden).toBe(true)
    const rec = document.getElementById('fb-recordable')
    expect(rec?.textContent).toContain('可錄音')
    expect(rec?.className).toBe('fb-pill ok')
  })

  it('THE FIX — same static page viewed Fri morning (past stale_after): 資料過期 lights up, 可錄音 downgraded', () => {
    // Live scenario: page baked Wed, viewer opens it Fri 06:00 Taipei.
    vi.setSystemTime(new Date('2026-06-04T22:00:00Z')) // = Fri 06:00 Taipei, past Thu stale_after
    mountAndRun(HEALTH)
    expect(document.getElementById('fb-stale')?.hidden).toBe(false) // 資料過期 now visible
    const rec = document.getElementById('fb-recordable')
    expect(rec?.textContent).toContain('資料 stale') // recordability revoked at view time
    expect(rec?.textContent).not.toContain('可錄音') // text may never contradict the bad state
    expect(rec?.className).toBe('fb-pill bad')
    // R1 2026-07-04: no opacity dimming — the not-recordable pill is the most
    // important signal on the page and must stay fully readable.
    expect(rec?.style.opacity).toBe('')
  })

  it('MISSED RUN — past next_expected_run + 45min grace with stale data: liveness warning fires', () => {
    vi.setSystemTime(new Date('2026-06-05T07:00:00Z')) // Fri 15:00 Taipei; Fri run (05:35Z)+45m passed, as_of still Wed
    mountAndRun(HEALTH)
    const missed = document.getElementById('fb-missed')
    expect(missed?.hidden).toBe(false)
    expect(missed?.textContent || '').toContain('cron 可能未執行')
  })

  describe('copy button fallback behavior (live site is http:// where navigator.clipboard is undefined)', () => {
    /** Mount, grab the 複製 button, and invoke its inline handler as a click would. */
    function mountAndGetCopyParts() {
      vi.setSystemTime(new Date('2026-06-03T10:00:00Z'))
      mountAndRun(HEALTH)
      const btn = document.querySelector('.copy-btn')
      const ta = document.getElementById('material-md')
      if (!btn || !ta) throw new Error('copy button / textarea not found')
      ta.value = 'material pack content'
      // jsdom does not execute inline handlers on dispatch reliably across
      // versions; run the exact onclick source with `this` bound to the
      // button — semantically identical for this handler.
      // eslint-disable-next-line no-new-func
      const click = () => new Function(btn.getAttribute('onclick') || '').call(btn)
      return { btn, ta, click }
    }

    afterEach(() => {
      delete document.execCommand
      // @ts-ignore
      delete global.navigator.clipboard
    })

    it('no Clipboard API + execCommand succeeds → 已複製, with the full text selected', () => {
      const { btn, ta, click } = mountAndGetCopyParts()
      document.execCommand = vi.fn(() => true)
      click()
      expect(btn.textContent).toBe('已複製')
      expect(document.execCommand).toHaveBeenCalledWith('copy')
      expect(ta.selectionStart).toBe(0)
      expect(ta.selectionEnd).toBe(ta.value.length)
    })

    it('no Clipboard API + execCommand returns false → 已選取,請手動複製 (selection stands, actionable label)', () => {
      const { btn, click } = mountAndGetCopyParts()
      document.execCommand = vi.fn(() => false)
      click()
      expect(btn.textContent).toBe('已選取,請手動複製')
    })

    it('no Clipboard API + execCommand throws → same actionable fallback, no crash', () => {
      const { btn, click } = mountAndGetCopyParts()
      document.execCommand = vi.fn(() => { throw new Error('nope') })
      expect(click).not.toThrow()
      expect(btn.textContent).toBe('已選取,請手動複製')
    })

    it('PARTIAL Clipboard API (object without writeText) → falls back instead of throwing (Codex R1 #5)', () => {
      const { btn, click } = mountAndGetCopyParts()
      // @ts-ignore
      global.navigator.clipboard = {} // quirky UA: object exists, method missing
      document.execCommand = vi.fn(() => true)
      expect(click).not.toThrow()
      expect(btn.textContent).toBe('已複製')
    })

    it('working Clipboard API → 已複製 via the primary path (no execCommand)', async () => {
      const { btn, click } = mountAndGetCopyParts()
      // @ts-ignore
      global.navigator.clipboard = { writeText: vi.fn(() => Promise.resolve()) }
      document.execCommand = vi.fn(() => true)
      click()
      await Promise.resolve() // let the .then run
      expect(btn.textContent).toBe('已複製')
      expect(global.navigator.clipboard.writeText).toHaveBeenCalledWith('material pack content')
      expect(document.execCommand).not.toHaveBeenCalled()
    })
  })

  it('THE 07/04 INCIDENT — fresh bake viewed after 2 skipped trading days: pill goes honest, no 可錄音, Taipei times', () => {
    // Exactly the live DOM captured on 2026-07-04: snapshot 07/01 baked fresh,
    // Wed/Thu/Fri runs never happened, viewer opens the page Saturday noon.
    vi.setSystemTime(new Date('2026-07-04T04:00:00Z'))
    mountAndRun({
      level: 'L0',
      run_id: '20260701-1508',
      as_of: '2026-07-01T07:08:21Z',
      next_expected_run: '2026-07-01T08:00:00Z',
      snapshot_as_of: '2026-07-01',
      snapshot_freshness_status: 'fresh',
      snapshot_lag_trading_days: 0,
      trustworthy_for_recording: true,
    })
    const rec = document.getElementById('fb-recordable')
    expect(rec?.textContent).toContain('資料落後 2 交易日')
    expect(rec?.textContent).not.toContain('可錄音')
    expect(rec?.className).toBe('fb-pill bad')
    expect(document.getElementById('freshness-bar')?.getAttribute('data-state')).toBe('bad')
    // 休市 flag must NOT claim 沿用上一交易日 when the data provably lags it.
    expect(document.getElementById('fb-closed')?.hidden).toBe(true)
    // Missed warning shows Taipei clock (16:00), not the raw 08:00Z ISO.
    const missed = document.getElementById('fb-missed')
    expect(missed?.hidden).toBe(false)
    expect(missed?.textContent).toContain('07/01 16:00')
    expect(missed?.textContent).not.toContain('2026-07-01T08:00')
  })

  describe('calendar trust horizon (fb-calendar flag wiring at the viewer clock)', () => {
    // The blob always bakes the canonical calendar: covered through 2027-12-31
    // (src/lib/twse-holidays.js HOLIDAY_CALENDAR_COVERED_THROUGH). Same baked
    // page, two viewer clocks — one inside coverage, one past it.
    const DEC_HEALTH = {
      level: 'L0',
      run_id: '20271230-1608',
      as_of: '2027-12-30T08:08:00Z',
      next_expected_run: '2028-01-05T08:00:00Z', // first slot after the New Year break
      snapshot_as_of: '2027-12-30', // last trading day; Fri 12/31 is the official make-up holiday
      snapshot_freshness_status: 'fresh',
      snapshot_lag_trading_days: 0,
      trustworthy_for_recording: true,
    }
    const BAKE_NOW = new Date('2027-12-30T08:10:00Z')

    it('viewer inside coverage: 假日日曆 flag stays hidden, pill green', () => {
      vi.setSystemTime(new Date('2027-12-31T10:00:00Z')) // Taipei 12/31 18:00 — last covered day
      mountAndRun(DEC_HEALTH, BAKE_NOW)
      expect(document.getElementById('fb-calendar')?.hidden).toBe(true)
      expect(document.getElementById('fb-recordable')?.className).toBe('fb-pill ok')
    })

    it('viewer clock crosses coverage: flag unhides at VIEW time; pill stays green while the liveness anchor holds', () => {
      vi.setSystemTime(new Date('2028-01-04T02:00:00Z')) // Taipei 2028-01-04 10:00 — past covered_through
      mountAndRun(DEC_HEALTH, BAKE_NOW)
      const cal = document.getElementById('fb-calendar')
      expect(cal?.hidden).toBe(false) // baked hidden → unhidden by the inline script
      expect(cal?.textContent).toContain('假日日曆已過期')
      // Honest degraded, not dead red: next_expected_run (01-05) is still
      // ahead, so the missed-run backstop stays armed and green is truthful.
      expect(document.getElementById('fb-recordable')?.className).toBe('fb-pill ok')
      expect(document.getElementById('freshness-bar')?.getAttribute('data-state')).toBe('ok')
    })
  })

  it('ERROR BOUNDARY — malformed health blob never blanks the page', () => {
    vi.setSystemTime(new Date('2026-06-03T10:00:00Z'))
    const html = renderHtml({ health: HEALTH, day: 'd', decisionRows: [], runLog: [], now: new Date('2026-06-03T05:35:11Z') })
    const body = html.replace(/^[\s\S]*?<body>/, '').replace(/<\/body>[\s\S]*$/, '')
    document.body.innerHTML = body
    // Corrupt the blob the script will parse.
    const blob = document.getElementById('podcast-health')
    if (blob) blob.textContent = '{ not valid json'
    const behavior = [...document.querySelectorAll('script')].find(
      (s) => !s.getAttribute('type') && (s.textContent || '').includes('computeViewStatus')
    )
    // eslint-disable-next-line no-new-func
    expect(() => new Function(behavior?.textContent || '')()).not.toThrow()
    expect(document.getElementById('fb-source')?.textContent).toContain('狀態檢查不可用')
  })
})

describe('inline freshness script — live health.json adoption (as_of-gated)', () => {
  /** Resolve a fetch returning the given health JSON. */
  function mockFetchResolving(health) {
    // @ts-ignore
    global.fetch = vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(health) })
    )
  }

  it('adopts a NEWER live snapshot → source flips to 即時 health.json', async () => {
    vi.setSystemTime(new Date('2026-06-03T10:00:00Z'))
    mockFetchResolving({
      ...HEALTH,
      as_of: '2026-06-03T06:00:00Z', // newer than baked 05:35
      stale_after: '2026-06-04T06:00:00Z',
    })
    mountAndRun(HEALTH)
    await vi.advanceTimersByTimeAsync(1) // flush fetch microtasks (not the 3s/30s timers)
    expect(document.getElementById('fb-source')?.textContent).toContain('即時 health.json')
  })

  it('REJECTS a STALE crashed health.json → no false CRON CRASHED on a fresh page', async () => {
    // Baked = fresh successful Fri run; live health.json is an OLDER Thu crash marker.
    const freshBaked = {
      ...HEALTH,
      as_of: '2026-06-05T05:35:00Z',
      stale_after: '2026-06-06T05:35:00Z',
      next_expected_run: '2026-06-08T08:40:00Z',
    }
    vi.setSystemTime(new Date('2026-06-05T06:00:00Z')) // Fri 14:00 Taipei, page is fresh
    mockFetchResolving({
      ...freshBaked,
      as_of: '2026-06-04T05:35:00Z', // OLDER than baked → must be ignored
      crashed: true,
      level: 'BLOCK',
    })
    mountAndRun(freshBaked)
    await vi.advanceTimersByTimeAsync(1)
    expect(document.getElementById('fb-crashed')?.hidden).toBe(true) // not adopted
    expect(document.getElementById('fb-source')?.textContent).toContain('頁面快照') // still baked
  })

  it('RELOAD BANNER — adopted live health carries a NEW run_id → 重新整理 banner unhides (cards are stale bakes)', async () => {
    vi.setSystemTime(new Date('2026-06-03T10:00:00Z'))
    mockFetchResolving({
      ...HEALTH,
      as_of: '2026-06-03T06:00:00Z', // newer than baked → adopted
      run_id: '20260603-1400', // a NEW run: baked cards/素材包 no longer match
    })
    mountAndRun(HEALTH)
    await vi.advanceTimersByTimeAsync(1)
    expect(document.getElementById('fb-reload')?.hidden).toBe(false)
  })

  it('RELOAD BANNER — same run_id (routine 30s poll) → banner stays hidden', async () => {
    vi.setSystemTime(new Date('2026-06-03T10:00:00Z'))
    mockFetchResolving({ ...HEALTH, as_of: '2026-06-03T06:00:00Z' }) // newer as_of, SAME run_id
    mountAndRun(HEALTH)
    await vi.advanceTimersByTimeAsync(1)
    expect(document.getElementById('fb-reload')?.hidden).toBe(true)
  })

  it('RELOAD BANNER — STALE different-run health.json is not adopted → banner stays hidden', async () => {
    vi.setSystemTime(new Date('2026-06-03T10:00:00Z'))
    mockFetchResolving({ ...HEALTH, as_of: '2026-06-02T05:35:00Z', run_id: '20260602-1335' }) // older → rejected
    mountAndRun(HEALTH)
    await vi.advanceTimersByTimeAsync(1)
    expect(document.getElementById('fb-reload')?.hidden).toBe(true)
  })

  it('RELOAD BANNER — legacy bake without run_id keeps the banner OFF even when live has one (fail-closed policy)', async () => {
    vi.setSystemTime(new Date('2026-06-03T10:00:00Z'))
    const legacy = { ...HEALTH }
    delete legacy.run_id // legacy artifact: no baked identity → cannot prove cards stale
    mockFetchResolving({ ...HEALTH, as_of: '2026-06-03T06:00:00Z', run_id: '20260603-1400' })
    mountAndRun(legacy)
    await vi.advanceTimersByTimeAsync(1)
    expect(document.getElementById('fb-reload')?.hidden).toBe(true)
  })

  it('ADOPTS a NEWER crashed health.json → CRON CRASHED surfaces', async () => {
    const oldBaked = {
      ...HEALTH,
      as_of: '2026-06-03T05:35:00Z',
      stale_after: '2026-06-04T05:35:00Z',
    }
    vi.setSystemTime(new Date('2026-06-03T06:00:00Z'))
    mockFetchResolving({
      ...oldBaked,
      as_of: '2026-06-03T05:50:00Z', // newer than baked → adopt
      crashed: true,
      level: 'BLOCK',
    })
    mountAndRun(oldBaked)
    await vi.advanceTimersByTimeAsync(1)
    expect(document.getElementById('fb-crashed')?.hidden).toBe(false)
    expect(document.getElementById('fb-source')?.textContent).toContain('即時 health.json')
  })
})
