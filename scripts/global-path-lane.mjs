#!/usr/bin/env node
// @ts-check
/** Operator/runner adapter. No merges; init is an explicit later activation. */
import { parseArgs } from 'node:util'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { LaneStore } from './lib/global-path-lane.mjs'

export function laneCli(args, store = new LaneStore()) {
  const { values: v } = parseArgs({
    args,
    options: {
      init: { type: 'boolean' },
      status: { type: 'boolean' },
      'claim-next': { type: 'boolean' },
      'finish-claim': { type: 'string' },
      success: { type: 'boolean' },
      recover: { type: 'boolean' },
      'ack-broken-sha': { type: 'string' },
      candidate: { type: 'string' },
      migrate: { type: 'boolean' },
      'migrate-preflight': { type: 'boolean' },
      'ack-state-sha': { type: 'string' },
      'ack-legacy': { type: 'boolean' },
      pr: { type: 'string' },
      head: { type: 'string' },
    },
  })
  if (
    [
      v.init,
      v.status,
      v['claim-next'],
      v['finish-claim'],
      v.recover,
      v.migrate,
      v['migrate-preflight'],
      v['ack-legacy'],
    ].filter(Boolean).length !== 1
  )
    throw Error('choose exactly one lane operation')
  if (v.init) return JSON.stringify(store.init())
  if (v.status) return JSON.stringify(store.inspect())
  if (v['migrate-preflight']) return JSON.stringify(store.migratePreflight())
  if (v['ack-legacy']) {
    if (
      !/^[1-9]\d*$/.test(v.pr || '') ||
      !Number.isSafeInteger(Number(v.pr)) ||
      !/^[a-f0-9]{40}$/.test(v.head || '') ||
      !/^[a-f0-9]{64}$/.test(v['ack-state-sha'] || '')
    )
      throw Error('legacy acknowledgement requires recorded --pr, --head and exact --ack-state-sha')
    return JSON.stringify(store.ack(Number(v.pr), v.head, v['ack-state-sha'], { legacyOnly: true }))
  }
  if (v.migrate) {
    if (!v['ack-state-sha']) throw Error('migration requires exact state SHA')
    return JSON.stringify(store.migrate(v['ack-state-sha']))
  }
  if (v.recover) {
    if (!v['ack-broken-sha'] || !v.candidate)
      throw Error('recover requires exact broken-state SHA and latest receipt candidate')
    return JSON.stringify(store.recover(v['ack-broken-sha'], v.candidate))
  }
  if (v['finish-claim']) return JSON.stringify(store.finishClaim(v['finish-claim'], !!v.success))
  const next = store.claimNext()
  return next.pr ? `${next.pr} ${next.token}` : ''
}
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  try {
    const out = laneCli(process.argv.slice(2))
    if (out) console.log(out)
  } catch (error) {
    console.error(`[global-path-lane] REFUSED: ${error.message}`)
    process.exitCode = error.code || 1
  }
}
