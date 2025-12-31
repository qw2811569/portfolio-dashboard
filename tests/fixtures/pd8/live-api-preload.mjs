// PD-8 live-API witness preload (test-only; loaded with `node --import` into a real
// `scripts/vercel-api-server.mjs` child). It never reaches the network:
//   - the FinMind maintenance clock comes from PD8_CLOCK_FILE (epoch ms), read on every check, through the
//     test seam that `api/_lib/finmind-maintenance.js` honours only when NODE_ENV=test / VITEST is set;
//   - every non-loopback fetch is answered offline and logged (one JSON line per call) to PD8_LOG_FILE:
//       api.finmindtrade.com  → PD8_FINMIND_MODE: 'ok' (rows) | '503'
//       anything else (TWSE / MOPS / CBC / …) → PD8_OTHER_MODE: 'fail' (HTTP 503) | 'empty' (HTTP 200 '')
//   - PD8_FLIP_TO (epoch ms): after the first FinMind transport call the clock file is rewritten to it
//     (a request that started before Sunday 00:00 and whose retry would run after it);
//   - loopback (the server's own internal self-calls) uses the real fetch.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

const clockFile = process.env.PD8_CLOCK_FILE
const logFile = process.env.PD8_LOG_FILE
globalThis[Symbol.for('jcv.finmindMaintenance.defaultClock')] = () =>
  Number(readFileSync(clockFile, 'utf8').trim())

const realFetch = globalThis.fetch
let flipped = false
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input)
  const host = new URL(url).hostname
  if (host === '127.0.0.1' || host === 'localhost') return realFetch(input, init)
  const finmind = host.endsWith('finmindtrade.com')
  appendFileSync(
    logFile,
    `${JSON.stringify({ kind: finmind ? 'finmind' : 'other', host, method: String(init?.method || input?.method || 'GET').toUpperCase(), url: url.slice(0, 200), clock: readFileSync(clockFile, 'utf8').trim() })}\n`
  )
  if (finmind) {
    if (process.env.PD8_FLIP_TO && !flipped) {
      flipped = true
      writeFileSync(clockFile, process.env.PD8_FLIP_TO)
    }
    if (process.env.PD8_FINMIND_MODE === '503')
      return new Response('upstream unavailable', { status: 503 })
    const dataset = new URL(url).searchParams.get('dataset')
    const id = new URL(url).searchParams.get('data_id') || '2308'
    const rows =
      dataset === 'TaiwanStockPrice'
        ? [
            {
              date: '2026-11-26',
              stock_id: id,
              open: 99,
              max: 101,
              min: 98,
              close: 100,
              spread: 1,
              Trading_Volume: 1000,
              Trading_money: 100000,
              Trading_turnover: 10,
            },
            {
              date: '2026-11-27',
              stock_id: id,
              open: 100,
              max: 102,
              min: 99,
              close: 101,
              spread: 1,
              Trading_Volume: 1000,
              Trading_money: 100000,
              Trading_turnover: 10,
            },
          ]
        : dataset === 'TaiwanStockMonthRevenue'
          ? [
              {
                date: '2026-11-01',
                stock_id: id,
                country: 'Taiwan',
                revenue: 123456789,
                revenue_month: 10,
                revenue_year: 2026,
              },
            ]
          : []
    return new Response(JSON.stringify({ status: 200, msg: 'success', data: rows }), {
      status: 200,
    })
  }
  if (process.env.PD8_OTHER_MODE === 'empty') return new Response('', { status: 200 })
  return new Response('fixture: source unavailable', { status: 503 })
}
