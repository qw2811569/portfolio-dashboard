#!/usr/bin/env node
// @ts-check
// Pick the HPI runner's journal receipt out of a unit's journal text (decision §3.7 C; G10).
//
//   journalctl -u <unit> -o cat --no-pager | node scripts/hpi-journal-receipt.mjs
//
// The supervisor's stdout is exactly one JSON line, but the unit journal also carries systemd's own lines
// and everything on stderr — including G10's "journal write failed …; receipt was: {…}" when stdout broke.
// So `tail -1`, or a substring match on the schema, can pick the wrong line or a receipt that never reached
// stdout. A receipt here is a whole line that parses as a JSON object and passes `assertJournalReceipt`;
// there must be exactly one. Prints it and exits 0; otherwise names the problem and exits 1.

import process from 'node:process'

import { assertJournalReceipt } from '../api/_lib/hpi-runner/receipt.js'
import { isMainModule } from './lib/is-main-module.mjs'

/** @returns {{ ok: true, receipt: any } | { ok: false, reason: string }} */
export function pickJournalReceipt(text) {
  const receipts = []
  const rejected = []
  for (const line of String(text).split('\n')) {
    const trimmed = line.replace(/\r$/u, '')
    if (!trimmed.startsWith('{')) continue
    let value
    try {
      value = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!value || typeof value !== 'object' || value.schema !== 'hpi-journal-receipt-v1') continue
    try {
      receipts.push(assertJournalReceipt(value))
    } catch (error) {
      rejected.push(error?.message ?? String(error))
    }
  }
  if (rejected.length > 0)
    return {
      ok: false,
      reason: `a line claims the receipt schema but is not a valid receipt: ${rejected[0]}`,
    }
  if (receipts.length === 0) return { ok: false, reason: 'no journal receipt line' }
  if (receipts.length > 1)
    return { ok: false, reason: `${receipts.length} journal receipt lines, expected exactly one` }
  return { ok: true, receipt: receipts[0] }
}

if (isMainModule(import.meta.url)) {
  let text = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    text += chunk
  })
  process.stdin.on('end', () => {
    const result = pickJournalReceipt(text)
    if (result.ok) {
      process.stdout.write(`${JSON.stringify(result.receipt)}\n`)
      process.exitCode = 0
    } else {
      process.stderr.write(`[hpi-journal-receipt] ${result.reason}\n`)
      process.exitCode = 1
    }
  })
}
