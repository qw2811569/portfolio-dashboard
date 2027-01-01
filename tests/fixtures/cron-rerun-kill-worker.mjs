// @ts-check
//
// Child-process runner for PD-101 crash/rerun tests.
// Runs the real `scripts/cron/run-cron.mjs` entry point under a fixed clock,
// deterministic offline fixtures, and an atomic-rename write counter that pauses
// synchronously at the N-th committed file write so the parent can send SIGKILL.
import { appendFileSync, writeFileSync } from 'node:fs'
import fsPromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import process from 'node:process'

const RealDate = globalThis.Date
const realDateNow = RealDate.now.bind(RealDate)

const fixedNowIso = String(process.env.TEST_FIXED_NOW_ISO || '2026-12-30T22:15:00+08:00').trim()
const fixedNowMs = RealDate.parse(fixedNowIso)
if (!Number.isFinite(fixedNowMs)) {
  throw new Error(`Invalid TEST_FIXED_NOW_ISO: ${fixedNowIso}`)
}

class FixedDate extends RealDate {
  /** @param {any[]} args */
  constructor(...args) {
    if (args.length === 0) {
      super(fixedNowMs)
    } else if (args.length === 1) {
      super(args[0])
    } else {
      super(args[0], args[1], args[2] ?? 1, args[3] ?? 0, args[4] ?? 0, args[5] ?? 0, args[6] ?? 0)
    }
  }

  static now() {
    return fixedNowMs
  }

  static parse = RealDate.parse
  static UTC = RealDate.UTC
}

// @ts-expect-error replace Date with deterministic test clock before loading cron modules
globalThis.Date = FixedDate

const benchmarkMode = String(process.env.TEST_BENCHMARK_MODE || 'ok').trim()
const benchmarkRowsAdjusted = [
  {
    date: '2026-12-28',
    stock_id: '0050',
    close: 198.0,
    open: 197.0,
    max: 199.0,
    min: 196.5,
    spread: 1.0,
    Trading_Volume: 12000000,
    Trading_money: 2376000000,
    Trading_turnover: 12000,
  },
  {
    date: '2026-12-29',
    stock_id: '0050',
    close: 200.0,
    open: 198.5,
    max: 201.0,
    min: 198.0,
    spread: 2.0,
    Trading_Volume: 13000000,
    Trading_money: 2600000000,
    Trading_turnover: 13000,
  },
  {
    date: '2026-12-30',
    stock_id: '0050',
    close: 202.0,
    open: 200.5,
    max: 203.0,
    min: 200.0,
    spread: 2.0,
    Trading_Volume: 14000000,
    Trading_money: 2828000000,
    Trading_turnover: 14000,
  },
]
const benchmarkRowsRaw = benchmarkRowsAdjusted.map((row) => ({ ...row }))

// Keep all outbound HTTP strictly deterministic and offline inside tests.
// @ts-expect-error install deterministic offline fetch before loading cron modules
globalThis.fetch = async (input) => {
  const href = typeof input === 'string' ? input : String(input?.url || input || '')
  if (href.startsWith('https://api.finmindtrade.com/api/v4/data')) {
    const parsed = new URL(href)
    const dataset = parsed.searchParams.get('dataset') || ''
    if (dataset === 'TaiwanStockPriceAdj') {
      if (benchmarkMode === 'fail') {
        return new Response(JSON.stringify({ msg: 'upstream unavailable', status: 503 }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(
        JSON.stringify({ msg: 'success', status: 200, data: benchmarkRowsAdjusted }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }
      )
    }
    if (dataset === 'TaiwanStockPrice') {
      if (benchmarkMode === 'fail' || benchmarkMode === 'raw-fail') {
        return new Response(JSON.stringify({ msg: 'upstream unavailable', status: 503 }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ msg: 'success', status: 200, data: benchmarkRowsRaw }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ msg: 'success', status: 200, data: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  throw new Error(`offline test fetch blocked: ${href}`)
}

const dataRoot = path.resolve(String(process.env.STORAGE_LOCAL_DATA_DIR || ''))
const rawKillAfter = String(process.env.TEST_KILL_AFTER_WRITE || '').trim()
const killAfterWrite = /^\d+$/.test(rawKillAfter) ? parseInt(rawKillAfter, 10) : 0
const signalFile = String(process.env.TEST_SIGNAL_FILE || '').trim()
const writeLogFile = String(process.env.TEST_WRITE_LOG_FILE || '').trim()

let committedWriteCount = 0

function classifyDataWrite(targetPath) {
  const resolved = path.resolve(String(targetPath || ''))
  const rel = path.relative(dataRoot, resolved).replace(/\\/g, '/')
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
  if (rel.startsWith('cron-locks/') || rel.endsWith('.tmp') || rel.endsWith('.reclaim')) return null
  if (rel.endsWith('.lock') || rel.endsWith('.gcsmeta') || rel.endsWith('.tombstone')) return null
  return rel
}

const realRename = fsPromises.rename
fsPromises.rename = async function patchedRename(oldPath, newPath) {
  const result = await realRename.call(this, oldPath, newPath)
  const rel = classifyDataWrite(newPath)
  if (rel) {
    committedWriteCount += 1
    if (writeLogFile) {
      appendFileSync(writeLogFile, `${JSON.stringify({ writeCount: committedWriteCount, rel })}\n`)
    }
    if (killAfterWrite > 0 && committedWriteCount === killAfterWrite) {
      if (signalFile) {
        writeFileSync(
          signalFile,
          JSON.stringify({ pid: process.pid, writeCount: committedWriteCount, rel })
        )
      }
      const until = realDateNow() + 30_000
      while (realDateNow() < until) {
        // Spin synchronously so event loop stays frozen until parent delivers SIGKILL.
      }
      process.exit(99)
    }
  }
  return result
}
syncBuiltinESMExports()

const job = String(process.env.TEST_CRON_JOB || process.argv[2] || '').trim()
const extraArgs = process.argv.slice(3)
const { runCron } = await import('../../scripts/cron/run-cron.mjs')

const code = await runCron([job, ...extraArgs], {
  now: new RealDate(fixedNowMs),
  report: (line) => process.stdout.write(`${line}\n`),
})

await Promise.all(
  [process.stdout, process.stderr].map(
    (stream) => new Promise((resolve) => stream.write('', resolve))
  )
)
process.exit(code)
