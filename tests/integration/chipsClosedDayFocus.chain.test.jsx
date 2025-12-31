// @vitest-environment jsdom

// #1386 end to end: the real collect-chips handler writes real files through the real store,
// the real chips-overview handler reads them back, and the real ChipsPanel prints the date.
// Prices and institutional rows are synthetic; every expected day is a literal.

import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../api/_lib/chips/publication-check.js', async (original) => ({
  ...(await original()),
  readPublicationReadiness: async () => ({ listed: false, otc: false }),
}))
vi.mock('../../api/_lib/chips/retarget-day.js', () => ({
  readRetargetDay: async () => null,
  resetRetargetDaysForTest: () => {},
}))
vi.mock('../../api/_lib/twse-market-data.js', async (original) => ({
  ...(await original()),
  fetchListedStocksCatalog: async () => [],
}))
vi.mock('../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: () => ({ id: 'me', role: 'admin', owner: 'local-dev' }),
  PortfolioAccessError: class extends Error {},
}))

const { handleCollectChips } = await import('../../api/cron/collect-chips.js')
const { computeFocusSeriesByPortfolio } = await import('../../api/_lib/chips/focus-cron.js')
const { default: overview } = await import('../../api/chips-overview.js')
const { resetDayBuildAttemptsForTest } = await import('../../api/_lib/chips/holdings-day-reader.js')
const { ChipsPanel } = await import('../../src/components/chips/ChipsPanel.jsx')

// Nine sessions ending 2026-12-24(Thu): price up, institutions selling, so a card qualifies.
const SESSIONS = ['14', '15', '16', '17', '18', '21', '22', '23', '24'].map((d) => `2026-12-${d}`)
const focusDeps = {
  fetchPriceSeries: async () => ({
    rows: SESSIONS.map((date, i) => ({ date, close: 100 + i * 10 })),
    error: null,
  }),
  fetchInstRows: async () => ({
    data: SESSIONS.map((date) => ({ date, foreign: -800_000, investment: 0, dealer: 0 })),
  }),
  logger: { info() {}, warn() {} },
}
let root
let panelFetch

beforeEach(async () => {
  resetDayBuildAttemptsForTest()
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-closed-chain-'))
  vi.stubEnv('CHIPS_SNAPSHOT_DATA_DIR', root)
  vi.stubEnv('STORAGE_PRIMARY_CHIPS_SNAPSHOT', 'local')
  vi.stubEnv('STORAGE_SHADOW_READ_CHIPS_SNAPSHOT', 'false')
  vi.stubEnv('STORAGE_SHADOW_WRITE_CHIPS_SNAPSHOT', 'false')
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', '')
  vi.stubEnv('GCS_BUCKET_PRIVATE', '')
  vi.stubEnv('CRON_SECRET', 'closed-chain-secret')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['Date'] })
  const lkg = new Map()
  window.localStorage.getItem.mockImplementation((key) => lkg.get(key) ?? null)
  window.localStorage.setItem.mockImplementation((key, value) => lkg.set(key, String(value)))
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

function makeRes() {
  const out = { status: 200, body: undefined }
  return {
    out,
    res: {
      setHeader() {},
      status(code) {
        out.status = code
        return this
      },
      json(payload) {
        out.body = JSON.parse(JSON.stringify(payload))
      },
      end() {},
    },
  }
}

/** The 22:00 Taipei timer run of `day`. */
async function collect(day) {
  vi.setSystemTime(new Date(`${day}T22:00:00+08:00`))
  const { out, res } = makeRes()
  await handleCollectChips(
    { method: 'POST', headers: { authorization: 'Bearer closed-chain-secret' } },
    res,
    {
      pauseMs: 0,
      withCronLock: async (_name, _options, fn) => fn(),
      logger: { info() {}, warn() {}, error() {} },
      loadTrackedStocks: async () => ({
        trackedStocks: [{ code: '2330', name: '台積電' }],
        records: [{ portfolioId: 'me', trackedStocks: [{ code: '2330', name: '台積電' }] }],
      }),
      buildRecord: async (code) => ({ code, inst: 1, margin: 1, big: 1, status: 'ok' }),
      computeFocus: (args) => computeFocusSeriesByPortfolio({ ...args, deps: focusDeps }),
      buildSectorFlow: async () => {
        throw new Error('fixture: sectorFlow is out of scope')
      },
      readLastSuccessImpl: async () => null,
      writeLastSuccessImpl: async () => {},
    }
  )
  expect(out.status).toBe(200)
  return out.body
}

/** Open the page at `clock` and return what it printed above the focus cards. */
async function openPage(clock) {
  vi.setSystemTime(new Date(clock))
  const { out, res } = makeRes()
  await overview({ method: 'POST', body: { portfolioId: 'me', codes: ['2330'] } }, res)
  expect(out.status).toBe(200)
  panelFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => out.body,
    text: async () => '',
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ChipsPanel
        holdings={[{ code: '2330', name: '台積電', kind: 'stock' }]}
        portfolioId="me"
        resolvedTradingDay={out.body.date}
      />
    </QueryClientProvider>
  )
  await waitFor(() => expect(screen.getByTestId('chips-focus-list')).toBeInTheDocument())
  expect(panelFetch).toHaveBeenCalled()
  return { body: out.body, text: document.body.textContent }
}

it('Friday holiday 2026-12-25: nothing is written and Monday morning reads 12/24', async () => {
  expect((await collect('2026-12-24')).status).not.toBe('skipped')
  expect(await collect('2026-12-25')).toMatchObject({ status: 'skipped', date: '2026-12-25' })
  expect(await readdir(root)).toEqual(['2026-12-24.json'])

  const { body, text } = await openPage('2026-12-28T08:30:00+08:00')
  expect(body.focusSeries.asOf).toBe('2026-12-24')
  expect(text).toContain('截至 12/24')
  expect(text).not.toContain('12/25')
})

it('a holiday file left over from before: the card still reads 12/24', async () => {
  await collect('2026-12-24')
  const stored = JSON.parse(await readFile(path.join(root, '2026-12-24.json'), 'utf8'))
  await writeFile(
    path.join(root, '2026-12-25.json'),
    JSON.stringify({ ...stored, date: '2026-12-25', generatedAt: '2026-12-25T14:00:00.000Z' })
  )
  const { body, text } = await openPage('2026-12-28T08:30:00+08:00')
  expect(body.focusSeries.asOf).toBe('2026-12-24')
  expect(text).toContain('截至 12/24')
  expect(text).not.toContain('12/25')
})
