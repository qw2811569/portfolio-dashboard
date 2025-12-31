#!/usr/bin/env node
// @ts-check
/**
 * hpi-supersede-evidence — the ONLY correction lane for a known-bad holdings
 * evidence seal (docs/decisions/2026-09-09-holdings-price-index.md §2.1 v9/v10).
 *
 * Nothing is deleted or rewritten: an append-only supersession record is created
 * next to the evidence, binding the hash of the evidence it supersedes. The hash is
 * READ from the sealed object by this script — it is never accepted from the
 * command line. Without `--confirm` the record is printed and nothing is written.
 *
 * Usage:
 *   node scripts/hpi-supersede-evidence.mjs --portfolio <pid> --date <economicDate> --reason <text> [--confirm]
 */
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import {
  getHoldingsEvidenceKey,
  readHoldingsEvidence,
  writeHoldingsEvidenceSupersession,
} from '../api/_lib/holdings-evidence-store.js'

export function parseArgs(argv) {
  const out = { portfolio: '', date: '', reason: '', confirm: false, createdBy: '' }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--confirm') out.confirm = true
    else if (arg === '--portfolio') out.portfolio = String(argv[++i] ?? '')
    else if (arg === '--date') out.date = String(argv[++i] ?? '')
    else if (arg === '--reason') out.reason = String(argv[++i] ?? '')
    else if (arg === '--created-by') out.createdBy = String(argv[++i] ?? '')
    else if (arg === '--hash' || arg === '--superseded-sha256') {
      throw new Error(
        'a hand-typed hash is refused: the script reads the sealed evidence and binds its hash itself'
      )
    } else throw new Error(`unknown argument: ${arg}`)
  }
  if (!out.portfolio.trim() || !out.date.trim() || !out.reason.trim()) {
    throw new Error('--portfolio, --date and --reason are required')
  }
  return out
}

/**
 * @param {string[]} argv
 * @param {{ read?: typeof readHoldingsEvidence, write?: typeof writeHoldingsEvidenceSupersession, now?: () => Date, env?: NodeJS.ProcessEnv, log?: (line: string) => void }} [deps]
 */
export async function run(
  argv,
  {
    read = readHoldingsEvidence,
    write = writeHoldingsEvidenceSupersession,
    now = () => new Date(),
    env = process.env,
    log = (line) => process.stdout.write(`${line}\n`),
  } = {}
) {
  const args = parseArgs(argv)
  const sourceKey = getHoldingsEvidenceKey(args.portfolio, args.date)
  const sealed = await read(args.portfolio, args.date)
  if (!sealed) {
    throw new Error(`no evidence sealed at ${sourceKey}; nothing to supersede`)
  }
  const record = {
    schemaVersion: 1,
    portfolioId: args.portfolio,
    economicDate: args.date,
    sourceKey,
    supersededSha256: sealed.sourceRecordHash,
    reason: args.reason.trim(),
    createdBy: (args.createdBy || env.USER || env.LOGNAME || 'operator').trim(),
    createdAt: now().toISOString(),
  }
  log(
    JSON.stringify(
      { mode: args.confirm ? 'write' : 'dry-run', record, sealedRows: sealed.payload.rows.length },
      null,
      2
    )
  )
  if (!args.confirm) {
    log(
      'dry-run: pass --confirm to write this supersession (create-only, never deletes the evidence)'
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
