#!/usr/bin/env node
// @ts-check
/**
 * hpi-supersede-close — the ONLY correction lane for a known-bad close-price
 * snapshot (docs/decisions/2026-09-09-holdings-price-index.md §2.2 v10). Same
 * semantic class as the evidence lane: append-only, hash-bound to the sealed
 * snapshot this script reads, never a hand-typed hash, dry-run without `--confirm`.
 *
 * Usage:
 *   node scripts/hpi-supersede-close.mjs --date <marketDate> --reason <text> [--confirm]
 */
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import {
  getClosePriceKey,
  readClosePricesWithHash,
  writeClosePriceSupersession,
} from '../api/_lib/close-price-store.js'

export function parseArgs(argv) {
  const out = { date: '', reason: '', confirm: false, createdBy: '' }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--confirm') out.confirm = true
    else if (arg === '--date') out.date = String(argv[++i] ?? '')
    else if (arg === '--reason') out.reason = String(argv[++i] ?? '')
    else if (arg === '--created-by') out.createdBy = String(argv[++i] ?? '')
    else if (arg === '--hash' || arg === '--superseded-sha256') {
      throw new Error(
        'a hand-typed hash is refused: the script reads the sealed snapshot and binds its hash itself'
      )
    } else throw new Error(`unknown argument: ${arg}`)
  }
  if (!out.date.trim() || !out.reason.trim()) throw new Error('--date and --reason are required')
  return out
}

/**
 * @param {string[]} argv
 * @param {{ read?: typeof readClosePricesWithHash, write?: typeof writeClosePriceSupersession, now?: () => Date, env?: NodeJS.ProcessEnv, log?: (line: string) => void }} [deps]
 */
export async function run(
  argv,
  {
    read = readClosePricesWithHash,
    write = writeClosePriceSupersession,
    now = () => new Date(),
    env = process.env,
    log = (line) => process.stdout.write(`${line}\n`),
  } = {}
) {
  const args = parseArgs(argv)
  const sourceKey = getClosePriceKey(args.date)
  const sealed = await read(args.date)
  if (!sealed) throw new Error(`no close snapshot sealed at ${sourceKey}; nothing to supersede`)
  const record = {
    schemaVersion: 1,
    marketDate: args.date,
    sourceKey,
    supersededSha256: sealed.sourceRecordHash,
    reason: args.reason.trim(),
    createdBy: (args.createdBy || env.USER || env.LOGNAME || 'operator').trim(),
    createdAt: now().toISOString(),
  }
  log(
    JSON.stringify(
      {
        mode: args.confirm ? 'write' : 'dry-run',
        record,
        priceCount: Object.keys(sealed.payload.prices || {}).length,
      },
      null,
      2
    )
  )
  if (!args.confirm) {
    log(
      'dry-run: pass --confirm to write this supersession (create-only, never deletes the snapshot)'
    )
    return { written: false, record }
  }
  const result = await write(record)
  log(`${result.outcome}: ${result.sourceKey}`)
  return { written: result.outcome === 'written', outcome: result.outcome, record }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error?.message || error}\n`)
    process.exit(1)
  })
}
