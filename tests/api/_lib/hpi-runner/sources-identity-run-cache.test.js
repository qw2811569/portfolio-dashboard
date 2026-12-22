// @vitest-environment node
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  IDENTITY_SOURCE_TIMEOUT_MS,
  createRealSources,
  realSources,
} from '../../../../api/_lib/hpi-runner/sources.js'
import { IO_TIMEOUT_MS } from '../../../../api/_lib/hpi-runner/io.js'
import { _resetRetrySpacingForTest } from '../../../../api/_lib/retry-with-backoff.js'

const body = (value, status = 200) => new Response(JSON.stringify(value), { status })
const finmind = (data) => body({ status: 200, msg: 'success', data })
const fixture = (file) =>
  JSON.parse(readFileSync(`tests/fixtures/corporate-actions/${file}`, 'utf8'))
const stockInfo = fixture('finmind/TaiwanStockInfo.json').data
const warrants = fixture('finmind/TaiwanStockInfoWithWarrant.json').data
const catalog = fixture('twse/t187ap03_L-listed-catalog.json')
// Any two stocks that the captured FinMind table and the captured TWSE catalog both know.
const listed = new Set(catalog.map((row) => row['公司代號']))
const codes = [...new Set(stockInfo.map((row) => row.stock_id))]
  .filter((code) => listed.has(code))
  .sort()
  .slice(0, 2)

let calls
let answers
const signal = () => new AbortController().signal
const ask = (sources, caller = signal()) =>
  sources.certifyIdentities(
    { previousRows: [{ code: codes[1] }], currentRows: [{ code: codes[0] }] },
    { signal: caller }
  )

beforeEach(() => {
  _resetRetrySpacingForTest()
  calls = { stockInfo: 0, warrants: 0, catalog: 0 }
  answers = {
    stockInfo: () => finmind(stockInfo),
    warrants: () => finmind(warrants),
    catalog: () => body(catalog),
  }
  vi.stubGlobal('fetch', async (url, options) => {
    const dataset = new URL(url).searchParams.get('dataset')
    const source =
      dataset === 'TaiwanStockInfo'
        ? 'stockInfo'
        : dataset === 'TaiwanStockInfoWithWarrant'
          ? 'warrants'
          : 'catalog'
    calls[source] += 1
    return answers[source](options)
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('HPI identity sources are downloaded once per run', () => {
  it('the captured fixtures hold two stocks to ask for', () => expect(codes).toHaveLength(2))

  it('a catch-up over many dates and portfolios asks each source once; the next run asks again', async () => {
    const run = createRealSources()
    for (let date = 0; date < 5; date += 1)
      for (const portfolio of ['first', 'second'])
        expect(await ask(run), `${portfolio} ${date}`).toMatchObject({
          status: 'certified',
          codes,
        })
    expect(calls).toEqual({ stockInfo: 1, warrants: 1, catalog: 1 })

    await ask(createRealSources())
    expect(calls).toEqual({ stockInfo: 2, warrants: 2, catalog: 2 })
  })

  it('a caller without a run owner keeps nothing', async () => {
    await ask(realSources)
    await ask(realSources)
    expect(calls.warrants).toBe(2)
  })

  it('a failed source is not remembered: the next date asks only that source again', async () => {
    const run = createRealSources()
    answers.warrants = () => body({ status: 503, msg: 'busy' }, 503)
    expect(await ask(run)).toMatchObject({ status: 'unavailable' })
    answers.warrants = () => finmind(warrants)
    expect(await ask(run)).toMatchObject({ status: 'certified' })
    expect(calls).toEqual({ stockInfo: 1, warrants: 2, catalog: 1 })
  })

  it('an empty snapshot is not remembered', async () => {
    const run = createRealSources()
    answers.stockInfo = () => finmind([])
    expect(await ask(run)).toMatchObject({ status: 'uncertified' })
    answers.stockInfo = () => finmind(stockInfo)
    expect(await ask(run)).toMatchObject({ status: 'certified' })
    expect(calls).toEqual({ stockInfo: 2, warrants: 1, catalog: 1 })
  })

  it('a cancelled date does not poison the next one', async () => {
    const run = createRealSources()
    const controller = new AbortController()
    answers.warrants = (options) =>
      new Promise((_, reject) =>
        options.signal.addEventListener('abort', () => reject(options.signal.reason), {
          once: true,
        })
      )
    const cancelled = ask(run, controller.signal)
    await vi.waitFor(() => expect(calls.warrants).toBe(1))
    controller.abort(new Error('lease lost'))
    expect(await cancelled).toMatchObject({ status: 'unavailable' })

    answers.warrants = () => finmind(warrants)
    expect(await ask(run)).toMatchObject({ status: 'certified' })
    expect(calls.warrants).toBe(2)
  })

  it('both whole-market FinMind snapshots get the long timeout, inside the envelope deadline', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    await ask(createRealSources())
    expect(timeout.mock.calls.filter(([ms]) => ms === IDENTITY_SOURCE_TIMEOUT_MS)).toHaveLength(2)
    expect(timeout.mock.calls.filter(([ms]) => ms === 8000)).toHaveLength(0)
    expect(IDENTITY_SOURCE_TIMEOUT_MS).toBeLessThan(IO_TIMEOUT_MS)
  })
})
