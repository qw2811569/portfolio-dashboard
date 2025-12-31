import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { runWorker } from '../../../../api/_lib/hpi-runner/worker.js'
import * as sourceFactory from '../../../../api/_lib/hpi-runner/sources.js'
import { runIdFrom } from '../../../../api/_lib/holdings-price-index-store.js'
import {
  createProtocol,
  parseRosterFrame,
} from '../../../../scripts/compute-holdings-price-index.mjs'

const targetDate = '2026-09-24'
const startedAt = '2026-09-29T19:30:00.000Z'
const runId = runIdFrom(targetDate, startedAt)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const argv = (extra = []) => [
  '--run-id',
  runId,
  '--started-at',
  startedAt,
  '--mode',
  'shadow',
  '--target-date',
  targetDate,
  ...extra,
]
const entry = (portfolioId) => ({
  portfolioId,
  outcome: 'up_to_date',
  outcomeClass: 0,
  stage: 'done',
  detail: null,
  headObserved: true,
  head: {
    planHash: 'ab'.repeat(32),
    versionToken: '7',
    latestObservationDate: targetDate,
    latestRecordHash: 'ab'.repeat(32),
  },
  headReadback: 'verified',
  basisHead: { planHash: 'ab'.repeat(32), versionToken: '7' },
  repair: { scan: 'complete', actions: [], cleanupClass: 0 },
  dates: [],
})

function harness({
  roster = ['me'],
  policy = (pid) => (pid === 'me' ? 'owner' : null),
  ack = true,
  deps = {},
  args = argv(),
  logs = [],
} = {}) {
  const signals = new EventEmitter()
  const frames = []
  const protocol = createProtocol({ runId, mode: 'shadow', targetDate, resolvePolicyId: policy })
  const send = vi.fn(async (frame) => {
    frames.push(frame)
    if (frame.schema === 'hpi-ipc-frame-v1') {
      const result = protocol.accept(frame)
      if (result.kind === 'scope_pending' && ack) {
        protocol.checkScope(roster)
        protocol.commitScope()
        queueMicrotask(() =>
          signals.emit('message', { schema: 'hpi-ipc-control-v1', type: 'scope_accepted', runId })
        )
      }
    }
  })
  const run = runWorker({
    argv: args,
    signals,
    send,
    deps: {
      acquireAuthorization: vi.fn(async () => true),
      enumerate: vi.fn(async () => roster),
      resolvePolicyId: policy,
      readHead: vi.fn(async () => ({ payload: null, versionToken: null })),
      runPortfolio: vi.fn(async ({ pid }) => entry(pid)),
      createRunReceipt: vi.fn(async () => ({ outcome: 'created' })),
      ...deps,
    },
    now: () => new Date('2026-09-29T19:30:01.000Z'),
    onLog: (message) => logs.push(message),
  })
  return { run, signals, frames, send, protocol, logs }
}

describe('HPI worker · IPC and preflight', () => {
  it('#1390: default sources are shared by portfolios but recreated for each worker execution', async () => {
    const createSources = vi.spyOn(sourceFactory, 'createRealSources')
    const seen = []
    const runPortfolio = vi.fn(async ({ pid, sources }) => {
      seen.push(sources)
      return entry(pid)
    })
    const options = { roster: ['me', 'other'], policy: () => 'owner', deps: { runPortfolio } }
    try {
      expect(await harness(options).run).toBe(0)
      expect(createSources).toHaveBeenCalledTimes(1)
      expect(await harness(options).run).toBe(0)
      expect(createSources).toHaveBeenCalledTimes(2)
      expect(createSources.mock.results[0].value).not.toBe(createSources.mock.results[1].value)
      expect(seen).toHaveLength(4)
      expect(seen[0]).toBe(seen[1])
      expect(seen[2]).toBe(seen[3])
      expect(seen[0]).not.toBe(seen[2])
    } finally {
      createSources.mockRestore()
    }
  })

  it('runner alerts reach the notifier through the worker; an undelivered or failing one is logged, not thrown', async () => {
    const payload = {
      severity: 'P2',
      title: 'HPI me: revision attempt 3',
      dedupeKey: 'hpi-revision-attempt:me:root:digest:3',
      body: 'generation g root r',
    }
    for (const [notifyAlert, expected] of [
      [vi.fn(async () => ({ ok: true, action: 'created' })), null],
      [
        vi.fn(async () => ({ skipped: true, reason: 'missing_github_token' })),
        /^alert not delivered \(hpi-revision-attempt:me:root:digest:3\): /u,
      ],
      [
        vi.fn(async () => {
          throw new Error('gh exited 1')
        }),
        /^alert failed \(hpi-revision-attempt:me:root:digest:3\): gh exited 1$/u,
      ],
    ]) {
      // the runner calls whatever notifyAlert the worker hands it; this stand-in raises one alert per run
      const runPortfolio = vi.fn(async (input) => {
        await input.notifyAlert(payload)
        return entry(input.pid)
      })
      const h = harness({ deps: { runPortfolio, notifyAlert } })
      expect(await h.run).toBe(0)
      expect(notifyAlert).toHaveBeenCalledWith(payload)
      const alertLogs = h.logs.filter((line) => line.startsWith('alert '))
      if (expected === null) expect(alertLogs).toEqual([])
      else expect(alertLogs).toEqual([expect.stringMatching(expected)])
    }
  })

  it('CLI entry through a symlink runs main and rejects invalid argv outside this process', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hpi-worker-entry-'))
    try {
      const current = path.join(dir, 'current')
      symlinkSync(repoRoot, current, 'dir')
      const child = spawnSync(
        process.execPath,
        [path.join(current, 'api/_lib/hpi-runner/worker.js'), '--bad-option'],
        { encoding: 'utf8', timeout: 10_000 }
      )
      expect(child.status).toBe(1)
      expect(child.stderr).toContain('invalid worker option')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('G5: credential rejection ends in auth before enumeration or head I/O', async () => {
    const enumerate = vi.fn()
    const readHead = vi.fn()
    const h = harness({
      deps: {
        acquireAuthorization: vi.fn(async () => {
          throw new Error('metadata unavailable')
        }),
        enumerate,
        readHead,
      },
    })
    expect(await h.run).toBe(2)
    expect(h.frames).toHaveLength(1)
    expect(h.frames[0].payload).toMatchObject({ stage: 'auth', outcome: 'prerequisite_missing' })
    expect(enumerate).not.toHaveBeenCalled()
    expect(readHead).not.toHaveBeenCalled()
  })

  it('G5: a non-success authorization return cannot emit auth_ready', async () => {
    const h = harness({ deps: { acquireAuthorization: vi.fn(async () => false) } })
    expect(await h.run).toBe(2)
    expect(h.frames).toHaveLength(1)
    expect(h.frames[0].payload).toMatchObject({ stage: 'auth', outcome: 'prerequisite_missing' })
  })

  it.each([
    ['owner fallback', ['me'], null],
    ['existing empty registry', [], null],
    ['two portfolios', ['me', 'other'], null],
    ['unreadable registry', null, 'unreadable'],
    ['malformed registry', null, 'malformed'],
  ])(
    'G1 enumerator %s emits exactly one strict roster frame',
    async (_label, roster, errorText) => {
      const frames = []
      const enumerate = vi.fn(async () => {
        if (errorText) throw new Error(errorText)
        return roster
      })
      const code = await runWorker({
        argv: ['--role', 'enumerate', ...argv()],
        signals: new EventEmitter(),
        send: async (frame) => {
          frames.push(frame)
        },
        deps: { enumerate },
        onLog: () => {},
      })
      expect(code).toBe(errorText ? 2 : 0)
      expect(frames).toHaveLength(1)
      expect(parseRosterFrame(frames[0], runId)).toEqual({ roster, error: errorText })
    }
  )

  it('G1 enumerator with --portfolio does no registry I/O', async () => {
    const frames = []
    const enumerate = vi.fn()
    await runWorker({
      argv: ['--role', 'enumerate', ...argv(['--portfolio', 'me'])],
      signals: new EventEmitter(),
      send: async (frame) => {
        frames.push(frame)
      },
      deps: { enumerate },
      onLog: () => {},
    })
    expect(enumerate).not.toHaveBeenCalled()
    expect(parseRosterFrame(frames[0], runId).roster).toEqual(['me'])
  })

  it('G1 enumerator mismatched runId becomes supervisor runner_bug', async () => {
    const frames = []
    const wrongRunId = runIdFrom(targetDate, '2026-09-29T19:30:01.000Z')
    const enumerate = vi.fn()
    await runWorker({
      argv: ['--role', 'enumerate', '--run-id', wrongRunId, ...argv().slice(2)],
      signals: new EventEmitter(),
      send: async (frame) => {
        frames.push(frame)
      },
      deps: { enumerate },
      onLog: () => {},
    })
    expect(enumerate).not.toHaveBeenCalled()
    expect(frames).toHaveLength(1)
    expect(() => parseRosterFrame(frames[0], wrongRunId)).toThrow(/runId differs/u)
  })

  it('G1 enumerator reports at its own 110 s deadline even when registry ignores abort', async () => {
    vi.useFakeTimers()
    try {
      const frames = []
      let seenSignal
      const run = runWorker({
        argv: ['--role', 'enumerate', ...argv()],
        signals: new EventEmitter(),
        send: async (frame) => {
          frames.push(frame)
        },
        deps: {
          enumerate: ({ signal }) => {
            seenSignal = signal
            return new Promise(() => {})
          },
        },
        onLog: () => {},
      })
      await vi.advanceTimersByTimeAsync(110_000)
      expect(await run).toBe(2)
      expect(seenSignal.aborted).toBe(true)
      expect(frames).toHaveLength(1)
      expect(parseRosterFrame(frames[0], runId)).toMatchObject({
        roster: null,
        error: expect.stringContaining('110000 ms'),
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('W2: first of two scoped heads is behind; both are checked before target_behind_head', async () => {
    const readHead = vi.fn(async (_mode, pid) => ({
      payload: { latestObservationDate: pid === 'a' ? '2026-09-30' : '2026-09-23' },
    }))
    const runPortfolio = vi.fn()
    const createRunReceipt = vi.fn()
    const h = harness({
      roster: ['a', 'me'],
      policy: () => 'policy',
      deps: { readHead, runPortfolio, createRunReceipt },
    })
    expect(await h.run).toBe(1)
    expect(readHead).toHaveBeenCalledTimes(2)
    expect(runPortfolio).not.toHaveBeenCalled()
    expect(createRunReceipt).not.toHaveBeenCalled()
    expect(
      h.frames.filter((f) => f.type === 'preflight_done').map((f) => f.payload.verdict)
    ).toEqual(['behind', 'ok'])
    expect(h.frames.at(-1).payload).toMatchObject({
      stage: 'preflight',
      outcome: 'target_behind_head',
      blockers: [{ portfolioId: 'a', outcome: 'target_behind_head' }],
    })
  })

  it('W2: a failed head read is storage_unavailable after checking every scoped head', async () => {
    const readHead = vi.fn(async (_mode, pid) => {
      if (pid === 'a') throw Object.assign(new Error('503'), { code: 503 })
      return { payload: null }
    })
    const h = harness({ roster: ['a', 'me'], policy: () => 'policy', deps: { readHead } })
    expect(await h.run).toBe(2)
    expect(readHead).toHaveBeenCalledTimes(2)
    expect(h.frames.at(-1).payload).toMatchObject({
      stage: 'preflight',
      outcome: 'storage_unavailable',
      interrupted: ['a'],
    })
  })

  it('W2: a malformed head read is runner_bug with the preflight partition', async () => {
    const readHead = vi.fn(async (_mode, pid) => {
      if (pid === 'a') throw new TypeError('malformed head')
      return { payload: null }
    })
    const h = harness({ roster: ['a', 'me'], policy: () => 'policy', deps: { readHead } })
    expect(await h.run).toBe(1)
    expect(readHead).toHaveBeenCalledTimes(2)
    expect(h.frames.at(-1).payload).toMatchObject({
      stage: 'runner_bug',
      outcome: 'runner_bug',
      interrupted: ['a'],
    })
  })

  it('G2: scope_ready is the last frame until the supervisor acknowledges it', async () => {
    const h = harness({ ack: false })
    await vi.waitFor(() => expect(h.frames.at(-1)?.type).toBe('scope_ready'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(h.frames.map((f) => f.type)).toEqual(['auth_ready', 'progress', 'scope_ready'])
    h.signals.emit('SIGTERM')
    await h.run
    expect(h.frames.at(-1).type).toBe('scope_ready')
  })

  it('G2: an ack for another runId cannot open the scope gate', async () => {
    const h = harness({ ack: false })
    await vi.waitFor(() => expect(h.frames.at(-1)?.type).toBe('scope_ready'))
    h.signals.emit('message', {
      schema: 'hpi-ipc-control-v1',
      type: 'scope_accepted',
      runId: 'foreign',
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(h.frames.at(-1)?.type).toBe('scope_ready')
    h.protocol.checkScope(['me'])
    h.protocol.commitScope()
    h.signals.emit('message', { schema: 'hpi-ipc-control-v1', type: 'scope_accepted', runId })
    expect(await h.run).toBe(0)
    expect(h.frames.some((frame) => frame.type === 'preflight_done')).toBe(true)
  })

  it.each([
    ['absent owner', ['me'], 1, 'run'],
    ['empty', [], 0, 'scope'],
    ['two pid with one unmapped', ['me', 'stranger'], 1, 'run'],
  ])('B15 strict enumeration %s', async (_label, roster, runs, stage) => {
    const h = harness({ roster })
    expect(await h.run).toBe(0)
    expect(h.frames.at(-1).payload.stage).toBe(stage)
    expect(h.frames.filter((f) => f.type === 'portfolio_done')).toHaveLength(runs)
    for (const frame of h.frames)
      expect(Object.keys(frame)).toEqual([
        'schema',
        'type',
        'runId',
        'seq',
        'stage',
        'at',
        'payload',
      ])
  })

  it.each(['unreadable', 'malformed'])('B15 strict %s registry fails closed', async (kind) => {
    const h = harness({
      deps: {
        enumerate: vi.fn(async () => {
          throw new Error(kind)
        }),
      },
    })
    expect(await h.run).toBe(2)
    expect(h.frames.at(-1).payload).toMatchObject({
      stage: 'enumeration',
      outcome: 'prerequisite_missing',
    })
  })

  it('G1: --portfolio bypasses registry I/O', async () => {
    const enumerate = vi.fn()
    const h = harness({ args: argv(['--portfolio', 'me']), deps: { enumerate } })
    expect(await h.run).toBe(0)
    expect(enumerate).not.toHaveBeenCalled()
    expect(h.frames.some((f) => f.type === 'progress' && f.stage === 'enumeration')).toBe(false)
  })

  it('G1: mismatched runId terminates runner_bug before any I/O', async () => {
    const acquireAuthorization = vi.fn()
    const frames = []
    const code = await runWorker({
      argv: ['--run-id', runIdFrom(targetDate, '2026-09-29T19:30:01.000Z'), ...argv().slice(2)],
      signals: new EventEmitter(),
      send: async (frame) => {
        frames.push(frame)
      },
      deps: { acquireAuthorization },
      onLog: () => {},
    })
    expect(code).toBe(1)
    expect(acquireAuthorization).not.toHaveBeenCalled()
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({
      type: 'terminal',
      stage: 'runner_bug',
      payload: { outcome: 'runner_bug' },
    })
  })

  it('G7: same whole-run receipt and one finishedAt go to each scoped root; a root error does not change exit', async () => {
    const writes = []
    const h = harness({
      roster: ['a', 'me'],
      policy: () => 'policy',
      deps: {
        createRunReceipt: vi.fn(async (_mode, pid, receipt) => {
          writes.push({ pid, receipt })
          if (pid === 'a') throw new Error('root unavailable')
          return { outcome: 'exists' }
        }),
      },
    })
    expect(await h.run).toBe(0)
    expect(writes.map((w) => w.pid)).toEqual(['a', 'me'])
    expect(writes[0].receipt).toBe(writes[1].receipt)
    expect(writes[0].receipt.finishedAt).toBe('2026-09-29T19:30:01.000Z')
    expect(h.frames.filter((f) => f.type === 'progress' && f.stage === 'receipt')).toHaveLength(4)
    expect(h.frames.at(-1).payload).toMatchObject({
      stage: 'run',
      outcome: 'up_to_date',
      exitCode: 0,
    })
  })

  it('terminal partition in RUNNING preserves completed entry and interrupts the rest on runner_bug', async () => {
    const h = harness({
      roster: ['a', 'me'],
      policy: () => 'policy',
      deps: {
        runPortfolio: vi.fn(async ({ pid }) => {
          if (pid === 'me') throw new Error('reducer failed')
          return entry(pid)
        }),
      },
    })
    expect(await h.run).toBe(1)
    expect(h.frames.at(-1).payload).toMatchObject({
      stage: 'runner_bug',
      outcome: 'runner_bug',
      interrupted: ['me'],
      portfolios: [{ portfolioId: 'a', outcome: 'up_to_date' }],
    })
  })

  it('G6: after SIGTERM no more frame is sent and no process.exit is called', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called')
    })
    try {
      const h = harness({ ack: false })
      await vi.waitFor(() => expect(h.frames.at(-1)?.type).toBe('scope_ready'))
      h.signals.emit('SIGTERM')
      await h.run
      expect(h.frames.at(-1).type).toBe('scope_ready')
      expect(exit).not.toHaveBeenCalled()
    } finally {
      exit.mockRestore()
    }
  })

  it('G6: signal during credential acquisition cannot start registry I/O afterward', async () => {
    let releaseAuth
    const enumerate = vi.fn()
    const h = harness({
      deps: {
        acquireAuthorization: () =>
          new Promise((resolve) => {
            releaseAuth = resolve
          }),
        enumerate,
      },
    })
    await vi.waitFor(() => expect(releaseAuth).toBeTypeOf('function'))
    h.signals.emit('SIGTERM')
    releaseAuth(true)
    expect(await h.run).toBe(2)
    expect(h.frames).toHaveLength(0)
    expect(enumerate).not.toHaveBeenCalled()
  })

  it.each(['credential', 'head read', 'receipt'])(
    'G6: SIGTERM aborts the in-flight %s I/O signal',
    async (stage) => {
      let seenSignal
      const pendingIo = (...args) =>
        new Promise((resolve) => {
          seenSignal = args.at(-1).signal
          seenSignal.addEventListener(
            'abort',
            () => resolve(stage === 'credential' ? true : { payload: null }),
            { once: true }
          )
        })
      const deps = {
        acquireAuthorization: stage === 'credential' ? pendingIo : vi.fn(async () => true),
        readHead: stage === 'head read' ? pendingIo : vi.fn(async () => ({ payload: null })),
        createRunReceipt:
          stage === 'receipt' ? pendingIo : vi.fn(async () => ({ outcome: 'created' })),
      }
      const h = harness({ deps })
      await vi.waitFor(() => expect(seenSignal).toBeDefined())
      expect(seenSignal.aborted).toBe(false)
      h.signals.emit('SIGTERM')
      expect(seenSignal.aborted).toBe(true)
      expect(await h.run).toBe(2)
    }
  )
})
