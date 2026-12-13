#!/usr/bin/env node
// @ts-check
// PR-HPI-3e: IPC-only worker and one-shot strict roster enumerator (§3.7 B/C/G).
import { isMainModule } from '../../../scripts/lib/is-main-module.mjs'
import { notifyAlert as deliverAlert } from '../../../scripts/notify-alert.mjs'
import { localOnly } from '../local-authority.js'
import { acquireRequestAuthorization } from '../gcs-storage.js'
import { createRunReceipt, readHead, runIdFrom } from '../holdings-price-index-store.js'
import * as hpiStore from '../holdings-price-index-store.js'
import { resolveMetricStoragePolicyId } from '../portfolio-policy.js'
import { loadActivePortfolioIds } from '../../cron/snapshot-portfolios.js'
import {
  buildJournalReceipt,
  buildRunReceipt,
  runTerminalDetail,
  terminalPartition,
  assertRosterPortfolioId,
} from './receipt.js'
import { representativeOf } from './state-machine.js'
import { classifyIo, withDeadline } from './io.js'
import { runPortfolio } from './runner.js'
import { createRealSources } from './sources.js'

const FRAME_STAGE = {
  auth_ready: 'auth',
  scope_ready: 'scope',
  preflight_done: 'preflight',
  preflight_ok: 'preflight',
  portfolio_done: 'run',
}
const bytewise = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const detailOf = (error) => String(error?.message ?? error).slice(0, 500)
const composed = (upstream, worker) => (upstream ? AbortSignal.any([upstream, worker]) : worker)

function abortableSources(sources, workerSignal) {
  return Object.fromEntries(
    Object.entries(sources).map(([name, fn]) => [
      name,
      (...args) => {
        const options = args.at(-1) ?? {}
        return fn(...args.slice(0, -1), {
          ...options,
          signal: composed(options.signal, workerSignal),
        })
      },
    ])
  )
}

function abortableStore(store, workerSignal) {
  const ioFunctions = new Set([
    'probe',
    'createPipeline',
    'readPipeline',
    'readHead',
    'writeHead',
    'readPlan',
    'createPlan',
    'casPlan',
    'createObservation',
    'readObservation',
    'createConflict',
    'createStaleMarker',
    'readStaleMarker',
    'createRunReceipt',
    'listStaleMarkers',
  ])
  return Object.fromEntries(
    Object.entries(store)
      .filter(([, value]) => typeof value === 'function')
      .map(([name, fn]) => [
        name,
        ioFunctions.has(name)
          ? (...args) => {
              const options = args.at(-1) ?? {}
              return fn(...args.slice(0, -1), {
                ...options,
                signal: composed(options.signal, workerSignal),
              })
            }
          : fn,
      ])
  )
}

export function parseWorkerArgs(argv) {
  const names = new Set([
    '--run-id',
    '--started-at',
    '--mode',
    '--target-date',
    '--portfolio',
    '--role',
  ])
  const args = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (!names.has(argv[i]) || !argv[i + 1] || args[argv[i]] !== undefined)
      throw new Error(`invalid worker option ${JSON.stringify(argv[i])}`)
    args[argv[i]] = argv[i + 1]
  }
  if (!['shadow', 'promote'].includes(args['--mode'])) throw new Error('invalid --mode')
  for (const required of ['--run-id', '--started-at', '--target-date'])
    if (!args[required]) throw new Error(`missing ${required}`)
  if (args['--role'] && args['--role'] !== 'enumerate') throw new Error('invalid --role')
  if (args['--portfolio'] !== undefined) assertRosterPortfolioId(args['--portfolio'])
  return {
    runId: args['--run-id'],
    startedAt: args['--started-at'],
    mode: args['--mode'],
    targetDate: args['--target-date'],
    portfolio: args['--portfolio'] ?? null,
    role: args['--role'] ?? 'worker',
  }
}

/** The only send seam; the callback is the barrier before disconnect and natural exit. */
function sendIpc(message) {
  return new Promise((resolve, reject) => {
    if (!process.connected) return reject(new Error('IPC channel disconnected'))
    process.send(message, (error) => (error ? reject(error) : resolve()))
  })
}

/** @param {{ argv?: string[], send?: (message:any)=>Promise<void>, signals?: NodeJS.Process, deps?: any, now?: ()=>Date, onLog?: (message:string)=>void }} options */
export async function runWorker(options = {}) {
  const {
    argv = process.argv.slice(2),
    send = sendIpc,
    signals = process,
    deps = {},
    now = () => new Date(),
    onLog = (message) => process.stderr.write(`[hpi-worker] ${message}\n`),
  } = options
  const args = parseWorkerArgs(argv)
  const { runId, startedAt, mode, targetDate, portfolio, role } = args
  const storeMode = mode === 'promote' ? 'canonical' : 'shadow'
  const controller = new AbortController()
  let stopped = false
  let seq = 0
  let phase = 'AWAIT_AUTH'
  let scopeReady = false
  let scoped = []
  let notScoped = []
  const preflightDone = new Map()
  const portfolioDone = new Map()
  let pending = Promise.resolve()
  let resolveAck
  const ack = new Promise((resolve) => {
    resolveAck = resolve
  })
  const stop = () => {
    stopped = true
    controller.abort()
    resolveAck(null)
  }
  const onMessage = (message) => {
    if (
      message?.schema === 'hpi-ipc-control-v1' &&
      message.type === 'scope_accepted' &&
      message.runId === runId
    )
      resolveAck(message)
  }
  for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) signals.on(name, stop)
  signals.on('disconnect', stop)
  signals.on('message', onMessage)

  function enqueue(type, payload) {
    if (stopped) return pending
    const stage =
      type === 'terminal' ? payload.stage : type === 'progress' ? payload.stage : FRAME_STAGE[type]
    const frame = {
      schema: 'hpi-ipc-frame-v1',
      type,
      runId,
      seq: ++seq,
      stage,
      at: now().toISOString(),
      payload,
    }
    pending = pending.then(() => (stopped ? undefined : send(frame)))
    return pending
  }
  const progress = (portfolioId, stage) => {
    const queued = enqueue('progress', { portfolioId, stage })
    // runPortfolio's callback is synchronous; keep a failed IPC callback from becoming unhandled.
    void queued.catch(() => {})
    return queued
  }
  const partition = (stage, outcome) =>
    terminalPartition({
      phase,
      scopeReady,
      scoped,
      notScoped,
      preflightDone,
      portfolioDone,
      stage,
      outcome,
    })
  const terminal = async (stage, outcome, detail = null) => {
    if (stopped) return null
    const parts = partition(stage, outcome)
    const receipt = buildJournalReceipt({
      runId,
      mode,
      targetDate,
      stage,
      outcome,
      ...parts,
      detail,
    })
    await enqueue('terminal', receipt)
    return receipt
  }
  const enumerate =
    deps.enumerate ?? (({ signal }) => loadActivePortfolioIds({ strict: true, signal }))
  const rosterOf = async () => {
    if (portfolio !== null) return [portfolio]
    if (controller.signal.aborted) throw new Error('enumeration interrupted')
    // The registry's @vercel/blob list does not accept a signal. Abort what can be aborted, but
    // race the call too so its background retry cannot hold the 110 s IPC deadline open.
    const scope = new AbortController()
    let timer
    let onAbort
    const cancelled = new Promise((_, reject) => {
      onAbort = () => {
        scope.abort()
        reject(new Error('enumeration interrupted'))
      }
      if (controller.signal.aborted) onAbort()
      else controller.signal.addEventListener('abort', onAbort, { once: true })
    })
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        scope.abort()
        reject(new Error('enumeration exceeded 110000 ms'))
      }, 110_000)
    })
    let ids
    try {
      ids = await Promise.race([enumerate({ signal: scope.signal }), cancelled, deadline])
    } finally {
      clearTimeout(timer)
      controller.signal.removeEventListener('abort', onAbort)
    }
    if (!Array.isArray(ids)) throw new Error('strict enumeration returned no roster array')
    const roster = [...ids].sort(bytewise)
    for (const pid of roster) assertRosterPortfolioId(pid)
    if (new Set(roster).size !== roster.length)
      throw new Error('strict enumeration returned duplicate ids')
    return roster
  }

  try {
    // This guard precedes credential, registry, head, source, and receipt I/O.
    const expectedRunId = runIdFrom(targetDate, startedAt)
    if (expectedRunId !== runId) {
      if (role === 'enumerate') {
        await send({
          schema: 'hpi-ipc-roster-v1',
          // The supervisor classifies a mismatched roster runId as runner_bug, not a registry failure.
          runId: expectedRunId,
          roster: null,
          error: 'runId does not match targetDate and startedAt',
        })
        return 1
      }
      const receipt = await terminal(
        'runner_bug',
        'runner_bug',
        'runId does not match targetDate and startedAt'
      )
      return receipt?.exitCode ?? 1
    }
    if (role === 'enumerate') {
      let roster = null
      let error = null
      try {
        roster = await rosterOf()
      } catch (cause) {
        error = detailOf(cause)
      }
      if (!stopped) await send({ schema: 'hpi-ipc-roster-v1', runId, roster, error })
      return error ? 2 : 0
    }
    try {
      const acquired = localOnly() || await withDeadline(
        (signal) =>
          (deps.acquireAuthorization ?? acquireRequestAuthorization)({
            bucketName: process.env.GCS_BUCKET_PRIVATE,
            signal,
          }),
        { ms: 110_000, signal: controller.signal, label: 'credential' }
      )
      if (acquired !== true) throw new Error('request authorization was not acquired')
    } catch (error) {
      const receipt = await terminal('auth', 'prerequisite_missing', detailOf(error))
      return receipt?.exitCode ?? 2
    }
    await enqueue('auth_ready', null)
    if (stopped) return 2
    phase = 'AWAIT_SCOPE'
    let roster
    try {
      roster = await rosterOf()
      if (stopped) return 2
      if (portfolio === null) await progress(null, 'enumeration')
    } catch (error) {
      const receipt = await terminal('enumeration', 'prerequisite_missing', detailOf(error))
      return receipt?.exitCode ?? 2
    }
    const resolver = deps.resolvePolicyId ?? resolveMetricStoragePolicyId
    scoped = roster.filter((pid) => resolver(pid) != null)
    notScoped = roster.filter((pid) => resolver(pid) == null)
    await enqueue('scope_ready', { roster, scoped, notScoped })
    if (!(await ack) || stopped) return 2
    scopeReady = true
    if (scoped.length === 0) {
      const receipt = await terminal('scope', 'ok')
      return receipt?.exitCode ?? 0
    }
    phase = 'AWAIT_PREFLIGHT'
    const readHeadImpl = deps.readHead ?? readHead
    let failureOutcome = null
    for (const pid of scoped) {
      if (stopped) return 2
      try {
        const head = await withDeadline(
          (signal) => readHeadImpl(storeMode, pid, { ...deps.storeOptions, signal }),
          { signal: controller.signal, label: `preflight ${pid}` }
        )
        const verdict = head?.payload?.latestObservationDate > targetDate ? 'behind' : 'ok'
        preflightDone.set(pid, verdict)
        await progress(pid, 'preflight')
        await enqueue('preflight_done', { portfolioId: pid, verdict })
      } catch (error) {
        if (stopped) return 2
        failureOutcome =
          classifyIo(error) === 'storage_unavailable' && failureOutcome !== 'runner_bug'
            ? 'storage_unavailable'
            : 'runner_bug'
        onLog(`preflight ${pid}: ${detailOf(error)}`)
        await progress(pid, 'preflight')
      }
    }
    if (stopped) return 2
    if (failureOutcome) {
      const stage = failureOutcome === 'runner_bug' ? 'runner_bug' : 'preflight'
      const receipt = await terminal(stage, failureOutcome)
      return receipt?.exitCode ?? 1
    }
    if ([...preflightDone.values()].includes('behind')) {
      const receipt = await terminal('preflight', 'target_behind_head')
      return receipt?.exitCode ?? 1
    }
    await enqueue('preflight_ok', { checked: scoped, blockers: [] })
    if (stopped) return 2
    phase = 'RUNNING'
    const run = deps.runPortfolio ?? runPortfolio
    // runPortfolio's own default is a no-op, so the two runner alerts (same-day input conflict, revision
    // attempt ≥ 3) only reach anyone through this. An alert never changes the outcome, but one that was not
    // delivered is logged instead of vanishing inside the runner's catch.
    const deliver = deps.notifyAlert ?? deliverAlert
    const notifyAlert = async (payload) => {
      try {
        const result = await deliver(payload)
        if (result?.ok !== true)
          onLog(`alert not delivered (${payload?.dedupeKey}): ${detailOf(JSON.stringify(result))}`)
      } catch (error) {
        onLog(`alert failed (${payload?.dedupeKey}): ${detailOf(error)}`)
      }
    }
    const sources = abortableSources(deps.sources ?? createRealSources(), controller.signal)
    for (const pid of scoped) {
      const entry = await run({
        mode: storeMode,
        pid,
        targetDate,
        runId,
        sources,
        store: abortableStore(deps.store ?? hpiStore, controller.signal),
        storeOptions: deps.storeOptions,
        onProgress: ({ stage }) => progress(pid, stage),
        onIoSettled: ({ stage }) => progress(pid, stage === 'done' ? 'head_read' : stage),
        notifyAlert,
      })
      if (stopped) return 2
      portfolioDone.set(pid, entry)
      await enqueue('portfolio_done', entry)
    }
    const entries = scoped.map((pid) => portfolioDone.get(pid))
    const finishedAt = now().toISOString()
    const runReceipt = buildRunReceipt({
      targetDate,
      startedAt,
      finishedAt,
      mode,
      portfolios: entries,
    })
    const writeReceipt = deps.createRunReceipt ?? createRunReceipt
    for (const pid of scoped) {
      if (stopped) return 2
      await progress(pid, 'receipt')
      try {
        const result = await withDeadline(
          (signal) => writeReceipt(storeMode, pid, runReceipt, { ...deps.storeOptions, signal }),
          { signal: controller.signal, label: `receipt ${pid}` }
        )
        onLog(`receipt ${pid}: ${result?.outcome ?? 'unknown'}`)
      } catch (error) {
        onLog(`receipt ${pid}: ${detailOf(error)}`)
      }
      if (stopped) return 2
      await progress(pid, 'receipt')
    }
    const outcome = representativeOf(entries).outcome
    // #15: the journal line carries the representative portfolio's reason (it used to say null on every failure)
    const receipt = await terminal('run', outcome, runTerminalDetail(entries))
    return receipt?.exitCode ?? 1
  } catch (error) {
    if (stopped) return 2
    onLog(`unexpected: ${detailOf(error)}`)
    if (role === 'enumerate') {
      await send({ schema: 'hpi-ipc-roster-v1', runId, roster: null, error: detailOf(error) })
      return 1
    }
    const receipt = await terminal('runner_bug', 'runner_bug', detailOf(error))
    return receipt?.exitCode ?? 1
  } finally {
    for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) signals.off(name, stop)
    signals.off('disconnect', stop)
    signals.off('message', onMessage)
  }
}

if (isMainModule(import.meta.url)) {
  runWorker().then(
    (code) => {
      process.exitCode = code
      if (process.connected) process.disconnect()
    },
    (error) => {
      process.stderr.write(`[hpi-worker] ${error?.stack ?? error}\n`)
      process.exitCode = 1
      if (process.connected) process.disconnect()
    }
  )
}
