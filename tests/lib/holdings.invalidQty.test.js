// @ts-check
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { normalizeHoldingRow, normalizeHoldings } from '../../src/lib/holdings.js'
import { hasMissingHoldingCost } from '../../src/lib/holdingDisplayMetrics.js'
import { summarizeDayValuation } from '../../src/lib/dayValuation.js'
import { savePortfolioData, loadPortfolioData } from '../../src/lib/portfolioUtils.js'
import {
  arbitrateHoldingsBootstrap,
  saveVersionedHoldings,
  stableHashHoldingsForCloudSync,
} from '../../src/lib/holdingsSync.js'
import { buildDailyChanges } from '../../src/lib/dailyAnalysisRuntime.js'
import { buildFixedMarketNote } from '../../src/lib/fixedMarketNote.js'
import { buildPortfolioHeadlineEnvelope } from '../../src/lib/portfolioHeadlineEnvelope.js'

function createMemoryStorage() {
  const store = new Map()
  return {
    get length() {
      return store.size
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null
    },
    getItem(key) {
      return store.has(key) ? store.get(key) : null
    },
    setItem(key, value) {
      store.set(key, String(value))
    },
    removeItem(key) {
      store.delete(key)
    },
    clear() {
      store.clear()
    },
  }
}

describe('PD-70 item #5 · formatted & unreadable qty handling', () => {
  const originalLocalStorage = globalThis.localStorage
  /** @type {ReturnType<typeof createMemoryStorage>} */
  let memoryStorage

  beforeEach(() => {
    memoryStorage = createMemoryStorage()
    Object.defineProperty(globalThis, 'localStorage', {
      value: memoryStorage,
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    })
  })

  it('round-trips 0, absent, formatted, and unreadable qty through real storage', async () => {
    const rows = [
      { code: '9901', name: '測試甲', qty: 0, cost: 100, price: 120 },
      { code: '9902', name: '測試乙', cost: 100, price: 120 },
      { code: '9903', name: '測試丙', qty: '1,000', cost: 100, price: 120 },
      { code: '9904', name: '測試丁', qty: '１０００', cost: 100, price: 120 },
      { code: '9905', name: '測試戊', qty: '—', cost: 100, price: 120 },
      { code: '9906', name: '測試己', qty: '12%', cost: 100, price: 120 },
      { code: '9907', name: '測試庚', qty: '', cost: 100, price: 120 },
      { code: '9908', name: '測試辛', qty: null, cost: 100, price: 120 },
    ]

    await savePortfolioData('me', 'holdings-v2', rows)
    const reloaded = await loadPortfolioData('me', 'holdings-v2', [])
    const byCode = Object.fromEntries(reloaded.map((row) => [row.code, row]))

    expect(byCode['9901']).toMatchObject({ qty: 0, integrityIssue: null })
    expect(byCode['9902']).toMatchObject({ qty: 0, integrityIssue: null })
    expect(byCode['9903']).toMatchObject({ qty: 1000, pnl: 20000, integrityIssue: null })
    expect(byCode['9904']).toMatchObject({ qty: 1000, pnl: 20000, integrityIssue: null })

    for (const [code, raw] of [
      ['9905', '—'],
      ['9906', '12%'],
      ['9907', ''],
      ['9908', null],
    ]) {
      expect(byCode[code]).toBeDefined()
      expect(byCode[code].qty).toBe(raw)
      expect(byCode[code].integrityIssue).toBe('invalid-qty')
      expect(byCode[code].value).toBeNull()
      expect(byCode[code].pnl).toBeNull()
    }

    const valuation = summarizeDayValuation(reloaded)
    expect(valuation.invalidQtyCount).toBe(4)
    expect(valuation.totalValue).toBe(240000)
    expect(valuation.totalPnl).toBe(40000)
  })

  it('never rewrites unreadable host qty to 0 during cloud sync arbitration', () => {
    const cloudRows = [{ code: '9905', name: '測試戊', qty: '—', cost: 100, price: 120 }]
    const normalizedCloud = normalizeHoldings(cloudRows)
    const arb = arbitrateHoldingsBootstrap({
      localHoldings: normalizedCloud,
      cloudHoldings: normalizedCloud,
      cloudVersion: 'v1',
      cloudAvailable: true,
      localKeyExists: true,
      localIsSeedFallback: false,
      syncMeta: null,
      now: '2026-12-24T12:00:00Z',
    })

    expect(normalizedCloud[0].qty).toBe('—')
    expect(normalizedCloud[0].integrityIssue).toBe('invalid-qty')
    expect(arb.decision).toBe('metadata-only')
    expect(JSON.parse(stableHashHoldingsForCloudSync(normalizedCloud))[0].qty).toBe('—')
    expect(arb.canAutoSave).toBe(false)
  })

  it('never coerces unreadable qty to 0 in saveVersionedHoldings POST body', async () => {
    const sentPayloads = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'))
      if (body.action === 'save-holdings') {
        sentPayloads.push(body)
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, version: 'v2' }),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          holdings: [{ code: '9905', name: '測試戊', qty: '—', cost: 100 }],
          version: 'v1',
        }),
      }
    }
    const normalized = normalizeHoldings([{ code: '9905', name: '測試戊', qty: '—', cost: 100 }])
    await saveVersionedHoldings({
      portfolioId: 'me',
      holdings: normalized,
      fetchImpl,
      storage: memoryStorage,
      expectedVersionOverride: 'v1',
    })
    expect(sentPayloads).toHaveLength(1)
    expect(sentPayloads[0].data[0].qty).toBe('—')
    expect(sentPayloads[0].data[0].qty).not.toBe(0)
  })

  it('marks unreadable qty in buildDailyChanges and buildFixedMarketNote', () => {
    const holdings = [
      { code: '9903', name: '測試丙', qty: '1,000', cost: 100, price: 120 },
      { code: '9905', name: '測試戊', qty: '—', cost: 100, price: 120 },
    ]
    const changes = buildDailyChanges({
      holdings,
      priceMap: {
        9903: { price: 120, change: 10, changePct: 9.09, yesterday: 110, asOf: '2026-12-24' },
        9905: { price: 120, change: 10, changePct: 9.09, yesterday: 110, asOf: '2026-12-24' },
      },
    })
    expect(changes.find((c) => c.code === '9903')).toMatchObject({
      todayPnl: 10000,
      totalPnl: 20000,
    })
    expect(changes.find((c) => c.code === '9905')).toMatchObject({
      qty: '—',
      integrityIssue: 'invalid-qty',
      todayPnl: null,
      totalPnl: null,
    })

    const note = buildFixedMarketNote({
      kind: 'closing',
      dataDate: '2026-12-24',
      holdings,
      closePrices: {
        9903: { close: 120, previousClose: 110, change: 10, changePct: 9.09, asOf: '2026-12-24' },
        9905: { close: 120, previousClose: 110, change: 10, changePct: 9.09, asOf: '2026-12-24' },
      },
    })
    const missingBlock = note.blocks.find((b) => b.id === 'missing')
    expect(missingBlock?.items.some((item) => item.includes('股數無法判讀'))).toBe(true)
  })

  it('flags unreadable qty in portfolioHeadlineEnvelope with count and stock metadata', () => {
    const envelope = buildPortfolioHeadlineEnvelope({
      portfolioId: 'me',
      portfolio: {
        portfolioId: 'me',
        fields: {
          holdings: {
            selected: {
              status: 'confirmed',
              portfolioId: 'me',
              dataVersion: 1,
              value: [{ code: '9905', name: '測試戊', qty: '—', cost: 100 }],
            },
          },
        },
        effectiveHoldings: [{ code: '9905', name: '測試戊', qty: '—', cost: 100 }],
      },
      priceEvidence: null,
      priceRead: null,
      targetSession: '2026-12-24',
    })
    expect(envelope.state).toBe('unavailable')
    expect(envelope.moneyCoverage.reason).toBe('invalid-quantity')
    expect(envelope.invalidQtyCount).toBe(1)
    expect(envelope.invalidQtyHoldings).toEqual([{ code: '9905', name: '測試戊' }])
  })

  it('isolates boolean cost from valid qty and boolean qty from valid cost (C-fix-4)', () => {
    const validNumQty = normalizeHoldingRow({
      code: '9901',
      name: '測試甲',
      qty: 1,
      cost: true,
      price: 950,
    })
    expect(validNumQty).toMatchObject({
      qty: 1,
      cost: null,
      pnl: null,
      value: 950,
      integrityIssue: 'invalid-numeric-field',
    })
    expect(hasMissingHoldingCost(validNumQty)).toBe(true)

    const formattedQty = normalizeHoldingRow({
      code: '9901',
      name: '測試甲',
      qty: '1,000',
      cost: true,
      price: 200,
    })
    expect(formattedQty).toMatchObject({
      qty: 1000,
      cost: null,
      pnl: null,
      value: 200000,
      integrityIssue: 'invalid-numeric-field',
    })
    expect(hasMissingHoldingCost(formattedQty)).toBe(true)

    const boolQty = normalizeHoldingRow({
      code: '9902',
      name: '測試乙',
      qty: true,
      cost: 180,
      price: 200,
    })
    expect(boolQty).toMatchObject({
      qty: true,
      cost: 180,
      value: null,
      pnl: null,
      pct: null,
      integrityIssue: 'invalid-numeric-field',
    })

    const bothBool = normalizeHoldingRow({
      code: '9903',
      name: '測試丙',
      qty: true,
      cost: true,
      price: true,
    })
    expect(bothBool).toMatchObject({
      qty: true,
      cost: null,
      value: null,
      pnl: null,
      pct: null,
      integrityIssue: 'invalid-numeric-field',
    })

    const invalidQtyBoolCost = normalizeHoldingRow({
      code: '9904',
      name: '測試丁',
      qty: '—',
      cost: true,
      price: 200,
    })
    expect(invalidQtyBoolCost).toMatchObject({
      qty: '—',
      cost: null,
      pnl: null,
      value: null,
      integrityIssue: 'invalid-numeric-field',
    })
  })
})
