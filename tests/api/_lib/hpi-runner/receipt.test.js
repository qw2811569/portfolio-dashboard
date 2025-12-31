// @ts-check
// PR-HPI-3e · receipt witnesses (§3.7 C): journal closed table + gates, four-phase terminal partition,
// representative order, GCS outer, head cell, head-readback verdict.
import { describe, expect, it } from 'vitest'
import {
  JournalInvalid,
  assertJournalReceipt,
  assertRosterPortfolioId,
  buildJournalReceipt,
  buildRunReceipt,
  chainContains,
  headCell,
  headReadbackVerdict,
  journalExitCode,
  terminalPartition,
} from '../../../../api/_lib/hpi-runner/receipt.js'
import { RunnerBug } from '../../../../api/_lib/hpi-runner/state-machine.js'

const SHA = 'ab'.repeat(32)
const SHA2 = 'cd'.repeat(32)
const NOW = '2026-09-11T00:00:00.000Z'
const RUN_ID = '2026-06-02-2026-09-11T000000000Z'
const HEAD = {
  planHash: SHA,
  versionToken: '7',
  latestObservationDate: '2026-06-02',
  latestRecordHash: SHA,
}
const BASIS = { planHash: SHA, versionToken: '6' }
const row = (over = {}) => ({
  observationDate: '2026-06-01',
  stage: 'written',
  kind: 'candidate',
  recordHash: SHA,
  detail: null,
  planHash: SHA,
  basis: BASIS,
  ...over,
})
const entry = (over = {}) => ({
  portfolioId: 'golden',
  outcome: 'written',
  outcomeClass: 0,
  stage: 'done',
  detail: null,
  headObserved: true,
  head: HEAD,
  headReadback: 'verified',
  basisHead: BASIS,
  repair: { scan: 'complete', actions: [], cleanupClass: 0 },
  dates: [row()],
  ...over,
})
const busy = (pid) =>
  entry({
    portfolioId: pid,
    outcome: 'plan_busy',
    outcomeClass: 2,
    stage: 'head_read',
    headReadback: 'not_attempted',
    repair: null,
    dates: [],
  })
const bug = (pid) =>
  entry({
    portfolioId: pid,
    outcome: 'runner_bug',
    outcomeClass: 1,
    stage: 'catch_up',
    detail: 'x',
    headReadback: 'not_attempted',
    dates: [],
  })
const base = { runId: RUN_ID, mode: 'shadow', targetDate: '2026-06-02' }

describe('hpi-runner/receipt · journal receipt', () => {
  it('closed (stage, outcome, exitCode) table; run takes the representative and its class', () => {
    expect(journalExitCode('target', 'invalid_target')).toBe(1)
    expect(journalExitCode('auth', 'prerequisite_missing')).toBe(2)
    expect(journalExitCode('scope', 'ok')).toBe(0)
    expect(journalExitCode('hang', 'interrupted')).toBe(2)
    expect(journalExitCode('runner_bug', 'runner_bug')).toBe(1)
    expect(() => journalExitCode('auth', 'ok')).toThrow(JournalInvalid)
    expect(() => journalExitCode('preflight', 'runner_bug')).toThrow(JournalInvalid)
    expect(journalExitCode('run', 'written', [entry()])).toBe(0)
    // representative: among max class, the total order picks cas_conflict over plan_busy, storage_unavailable over both
    const portfolios = [
      busy('a'),
      entry({
        portfolioId: 'b',
        outcome: 'cas_conflict',
        outcomeClass: 2,
        stage: 'catch_up',
        headReadback: 'not_attempted',
        dates: [row({ stage: 'cas_conflict', kind: null, recordHash: null })],
      }),
      entry({ portfolioId: 'c' }),
    ]
    expect(journalExitCode('run', 'cas_conflict', portfolios)).toBe(2)
    expect(() => journalExitCode('run', 'plan_busy', portfolios)).toThrow(/representative/u)
    expect(journalExitCode('run', 'ok', [])).toBe(0)
  })

  it('build: exact key order, sorted arrays, derived exitCode; assert refuses the null-runId gate, non-trading target, unsorted / overlapping ids', () => {
    const receipt = buildJournalReceipt({
      ...base,
      stage: 'run',
      outcome: 'written',
      portfolios: [entry({ portfolioId: 'z' }), entry({ portfolioId: 'golden' })],
      blockers: [{ portfolioId: 'other', outcome: 'portfolio_not_scoped' }],
    })
    expect(Object.keys(receipt)).toEqual([
      'schema',
      'runId',
      'mode',
      'targetDate',
      'stage',
      'exitCode',
      'outcome',
      'blockers',
      'portfolios',
      'interrupted',
      'detail',
    ])
    expect(receipt.portfolios.map((p) => p.portfolioId)).toEqual(['golden', 'z'])
    expect(receipt.exitCode).toBe(0)
    expect(
      buildJournalReceipt({
        runId: null,
        mode: 'shadow',
        targetDate: 'nope',
        stage: 'target',
        outcome: 'invalid_target',
        detail: 'not a trading day',
      }).exitCode
    ).toBe(1)
    expect(() =>
      buildJournalReceipt({ ...base, runId: null, stage: 'auth', outcome: 'prerequisite_missing' })
    ).toThrow(/runId null/u)
    expect(() =>
      buildJournalReceipt({ ...base, stage: 'target', outcome: 'invalid_target' })
    ).toThrow(/stage target carries runId null/u)
    expect(() =>
      buildJournalReceipt({
        ...base,
        targetDate: '2026-06-07',
        runId: '2026-06-07-2026-09-11T000000000Z',
        stage: 'scope',
        outcome: 'ok',
      })
    ).toThrow(/not a trading day/u)
    expect(() =>
      buildJournalReceipt({ ...base, targetDate: '2026-06-03', stage: 'scope', outcome: 'ok' })
    ).toThrow(/does not name targetDate/u)
    // signal before the target latched: runId null allowed; after latch: refused
    expect(
      assertJournalReceipt(
        buildJournalReceipt({
          runId: null,
          mode: 'shadow',
          targetDate: '2026-06-02',
          stage: 'signal',
          outcome: 'interrupted',
        }),
        { targetLatched: false }
      ).exitCode
    ).toBe(2)
    expect(() =>
      assertJournalReceipt(
        buildJournalReceipt({
          runId: null,
          mode: 'shadow',
          targetDate: '2026-06-02',
          stage: 'signal',
          outcome: 'interrupted',
        }),
        { targetLatched: true }
      )
    ).toThrow(/after the target latched/u)
    const dup = buildJournalReceipt({
      ...base,
      stage: 'run',
      outcome: 'written',
      portfolios: [entry()],
    })
    expect(() => assertJournalReceipt({ ...dup, interrupted: ['golden'] })).toThrow(/disjoint/u)
    expect(() =>
      assertJournalReceipt({
        ...dup,
        blockers: [
          { portfolioId: 'b', outcome: 'target_behind_head' },
          { portfolioId: 'a', outcome: 'target_behind_head' },
        ],
      })
    ).toThrow(/ascending/u)
    expect(() =>
      assertJournalReceipt({ ...dup, blockers: [{ portfolioId: 'a', outcome: 'plan_busy' }] })
    ).toThrow(/blockers\[0\].outcome/u)
    expect(() => assertJournalReceipt({ ...dup, exitCode: 2 })).toThrow(/representative/u)
    expect(() =>
      assertJournalReceipt({ ...dup, portfolios: [entry({ outcomeClass: 2 })] })
    ).toThrow(/representative|outcomeClass/u)
    expect(() =>
      assertJournalReceipt({ ...dup, exitCode: 2, portfolios: [entry({ outcomeClass: 2 })] })
    ).toThrow(/outcomeClass/u)
    const reordered = Object.fromEntries(Object.entries(dup).reverse())
    expect(() => assertJournalReceipt(reordered)).toThrow(/in order/u)
  })

  it('terminal partition: four phases', () => {
    const scoped = ['a', 'b', 'c']
    const notScoped = ['x']
    const common = { scoped, notScoped, preflightDone: new Map(), portfolioDone: new Map() }
    // before scope_ready: everything empty whatever the terminal
    for (const stage of ['target', 'auth', 'enumeration', 'runner_bug', 'hang', 'signal'])
      expect(
        terminalPartition({
          ...common,
          phase: 'AWAIT_SCOPE',
          scopeReady: false,
          stage,
          outcome: 'x',
        })
      ).toEqual({ blockers: [], portfolios: [], interrupted: [] })
    // scope_ready(scoped=[]) then scope terminal: not-scoped blockers only
    expect(
      terminalPartition({
        ...common,
        scoped: [],
        phase: 'AWAIT_SCOPE',
        scopeReady: true,
        stage: 'scope',
        outcome: 'ok',
      })
    ).toEqual({
      blockers: [{ portfolioId: 'x', outcome: 'portfolio_not_scoped' }],
      portfolios: [],
      interrupted: [],
    })
    // preflight behind: notScoped ∪ every behind, nothing interrupted
    const pre = new Map([
      ['a', 'ok'],
      ['b', 'behind'],
      ['c', 'behind'],
    ])
    expect(
      terminalPartition({
        ...common,
        preflightDone: pre,
        phase: 'AWAIT_PREFLIGHT',
        scopeReady: true,
        stage: 'preflight',
        outcome: 'target_behind_head',
      })
    ).toEqual({
      blockers: [
        { portfolioId: 'x', outcome: 'portfolio_not_scoped' },
        { portfolioId: 'b', outcome: 'target_behind_head' },
        { portfolioId: 'c', outcome: 'target_behind_head' },
      ],
      portfolios: [],
      interrupted: [],
    })
    // preflight storage: scoped − preflightDone interrupted; behind so far in blockers
    const partial = new Map([
      ['a', 'ok'],
      ['b', 'behind'],
    ])
    expect(
      terminalPartition({
        ...common,
        preflightDone: partial,
        phase: 'AWAIT_PREFLIGHT',
        scopeReady: true,
        stage: 'preflight',
        outcome: 'storage_unavailable',
      })
    ).toEqual({
      blockers: [
        { portfolioId: 'x', outcome: 'portfolio_not_scoped' },
        { portfolioId: 'b', outcome: 'target_behind_head' },
      ],
      portfolios: [],
      interrupted: ['c'],
    })
    // hang during AWAIT_PREFLIGHT: same shape
    expect(
      terminalPartition({
        ...common,
        preflightDone: partial,
        phase: 'AWAIT_PREFLIGHT',
        scopeReady: true,
        stage: 'hang',
        outcome: 'interrupted',
      }).interrupted
    ).toEqual(['c'])
    // run: every scoped portfolio reported
    const done = new Map([
      ['a', entry({ portfolioId: 'a' })],
      ['b', entry({ portfolioId: 'b' })],
      ['c', entry({ portfolioId: 'c' })],
    ])
    const run = terminalPartition({
      ...common,
      preflightDone: new Map(scoped.map((p) => [p, 'ok'])),
      portfolioDone: done,
      phase: 'RUNNING',
      scopeReady: true,
      stage: 'run',
      outcome: 'written',
    })
    expect(run.portfolios.map((p) => p.portfolioId)).toEqual(['a', 'b', 'c'])
    expect(run.interrupted).toEqual([])
    expect(run.blockers).toEqual([{ portfolioId: 'x', outcome: 'portfolio_not_scoped' }])
    expect(() =>
      terminalPartition({
        ...common,
        portfolioDone: new Map([['a', entry({ portfolioId: 'a' })]]),
        phase: 'RUNNING',
        scopeReady: true,
        stage: 'run',
        outcome: 'written',
      })
    ).toThrow(RunnerBug)
    // signal during RUNNING: done ones kept, the rest interrupted
    const mid = terminalPartition({
      ...common,
      portfolioDone: new Map([['b', entry({ portfolioId: 'b' })]]),
      phase: 'RUNNING',
      scopeReady: true,
      stage: 'signal',
      outcome: 'interrupted',
    })
    expect(mid.portfolios.map((p) => p.portfolioId)).toEqual(['b'])
    expect(mid.interrupted).toEqual(['a', 'c'])
    // and the journal built from it validates
    expect(
      buildJournalReceipt({ ...base, stage: 'signal', outcome: 'interrupted', ...mid }).exitCode
    ).toBe(2)
  })

  it('GCS run receipt outer: derived runId / exitCode, sorted entries', () => {
    const receipt = buildRunReceipt({
      targetDate: '2026-06-02',
      startedAt: NOW,
      finishedAt: NOW,
      mode: 'shadow',
      portfolios: [bug('b'), entry({ portfolioId: 'a' })],
    })
    expect(Object.keys(receipt)).toEqual([
      'schemaVersion',
      'runId',
      'mode',
      'targetDate',
      'startedAt',
      'finishedAt',
      'exitCode',
      'portfolios',
    ])
    expect(receipt.runId).toBe(RUN_ID)
    expect(receipt.exitCode).toBe(1)
    expect(receipt.portfolios.map((p) => p.portfolioId)).toEqual(['a', 'b'])
  })

  it('head cell: virtual ⇒ three nulls; stored ⇒ token is a GCS generation', () => {
    expect(headCell(null, null)).toBeNull()
    expect(
      headCell({ planHash: SHA, latestObservationDate: null, latestRecordHash: null }, null)
    ).toEqual({
      planHash: SHA,
      versionToken: null,
      latestObservationDate: null,
      latestRecordHash: null,
    })
    expect(
      headCell({ planHash: SHA, latestObservationDate: '2026-06-02', latestRecordHash: SHA2 }, 12)
    ).toEqual({
      planHash: SHA,
      versionToken: '12',
      latestObservationDate: '2026-06-02',
      latestRecordHash: SHA2,
    })
    expect(() => headCell({ planHash: SHA }, 'local:1')).toThrow(RunnerBug)
  })

  it('head readback verdict: verified / advanced (same plan dominance, cross-plan chain) / failed four details / not_attempted', () => {
    const head = {
      planHash: SHA,
      latestObservationDate: '2026-06-02',
      latestRecordKind: 'candidate',
      latestRecordHash: SHA2,
      seriesId: 'a'.repeat(16),
      seriesStartDate: '2026-06-01',
      previousSeriesCount: 0,
      stalePending: false,
      updatedAt: NOW,
    }
    const working = { head, versionToken: '7' }
    expect(
      headReadbackVerdict({
        outcome: 'plan_busy',
        working,
        readback: { payload: head, versionToken: '7' },
      })
    ).toMatchObject({ headReadback: 'not_attempted', outcome: null })
    expect(
      headReadbackVerdict({
        outcome: 'written',
        working,
        readback: { payload: { ...head }, versionToken: '7' },
      })
    ).toMatchObject({ headReadback: 'verified', outcome: null, head: working })
    const later = { ...head, latestObservationDate: '2026-06-03', latestRecordHash: SHA }
    expect(
      headReadbackVerdict({
        outcome: 'written',
        working,
        readback: { payload: later, versionToken: '8' },
      })
    ).toMatchObject({ headReadback: 'advanced', head: { head: later, versionToken: '8' } })
    const earlier = { ...head, latestObservationDate: '2026-06-01' }
    expect(
      headReadbackVerdict({
        outcome: 'written',
        working,
        readback: { payload: earlier, versionToken: '8' },
      })
    ).toMatchObject({
      headReadback: 'failed',
      outcome: 'runner_bug',
      detail: 'not_dominating',
      head: { head: earlier },
    })
    const other = { ...head, planHash: SHA2 }
    expect(
      headReadbackVerdict({
        outcome: 'up_to_date',
        working,
        readback: { payload: other, versionToken: '9' },
        chainContainsWorking: true,
      })
    ).toMatchObject({ headReadback: 'advanced' })
    expect(
      headReadbackVerdict({
        outcome: 'up_to_date',
        working,
        readback: { payload: other, versionToken: '9' },
        chainContainsWorking: false,
      })
    ).toMatchObject({ headReadback: 'failed', detail: 'not_dominating' })
    expect(
      headReadbackVerdict({
        outcome: 'resumed',
        working,
        readback: { payload: null, versionToken: null },
      })
    ).toMatchObject({
      headReadback: 'failed',
      outcome: 'runner_bug',
      detail: 'head_absent_after_clean_success',
    })
    expect(
      headReadbackVerdict({
        outcome: 'same_input_noop',
        working,
        readback: { error: { kind: 'timeout' } },
      })
    ).toMatchObject({ headReadback: 'failed', outcome: 'storage_unavailable', detail: 'timeout' })
    expect(
      headReadbackVerdict({
        outcome: 'same_input_noop',
        working,
        readback: { error: { kind: 'schema' } },
      })
    ).toMatchObject({ headReadback: 'failed', outcome: 'runner_bug', detail: 'schema' })
  })

  it('chainContains walks revisionOf / supersedes predecessors (bounded)', async () => {
    const plans = {
      [SHA]: { planHash: SHA, revisionOf: { oldPlanHash: SHA2 }, supersedes: null },
      [SHA2]: { planHash: SHA2, revisionOf: null, supersedes: { oldPlanHash: 'ef'.repeat(32) } },
      ['ef'.repeat(32)]: { planHash: 'ef'.repeat(32), revisionOf: null, supersedes: null },
    }
    const read = async (h) => plans[h] ?? null
    expect(await chainContains(plans[SHA], SHA2, read)).toBe(true)
    expect(await chainContains(plans[SHA], 'ef'.repeat(32), read)).toBe(true)
    expect(await chainContains(plans[SHA], '00'.repeat(32), read)).toBe(false)
    const loop = { planHash: SHA, revisionOf: { oldPlanHash: SHA }, supersedes: null }
    expect(await chainContains(loop, SHA2, async () => loop, 8)).toBe(false)
  })
})

describe('hpi-runner/receipt · v29 G4 mode null and G7 roster grammar', () => {
  it('mode null only at stage target (the CLI named no valid mode); never once a mode latched', () => {
    const target = buildJournalReceipt({
      runId: null,
      mode: null,
      targetDate: '2026-06-02',
      stage: 'target',
      outcome: 'invalid_target',
      detail: '--mode: missing',
    })
    expect(target.mode).toBeNull()
    expect(() =>
      buildJournalReceipt({ ...base, mode: null, stage: 'auth', outcome: 'prerequisite_missing' })
    ).toThrow(/mode null is only allowed before a target latched/u)
    expect(() => assertJournalReceipt({ ...target, mode: 'dry' })).toThrow(/mode must be/u)
    // G4 (Round 35): before a latch, signal | runner_bug may also carry mode null — never after one
    for (const [stage, outcome] of [
      ['signal', 'interrupted'],
      ['runner_bug', 'runner_bug'],
    ]) {
      const early = { runId: null, mode: null, targetDate: 'x', stage, outcome }
      expect(buildJournalReceipt(early).mode).toBeNull()
      expect(() =>
        buildJournalReceipt({ ...early, runId: base.runId, targetDate: base.targetDate })
      ).toThrow(/mode null is only allowed before a target latched/u)
    }
  })

  it('G9 canary: the one tuple canary/forced_exit/2, always with runId null', () => {
    const canary = buildJournalReceipt({
      runId: null,
      mode: 'shadow',
      targetDate: '2026-06-02',
      stage: 'canary',
      outcome: 'forced_exit',
      detail: '--force-exit 2',
    })
    expect(canary).toMatchObject({
      stage: 'canary',
      outcome: 'forced_exit',
      exitCode: 2,
      runId: null,
    })
    expect(() => buildJournalReceipt({ ...base, stage: 'canary', outcome: 'forced_exit' })).toThrow(
      /stage canary carries runId null/u
    )
    expect(() =>
      buildJournalReceipt({
        runId: null,
        mode: 'shadow',
        targetDate: 'x',
        stage: 'canary',
        outcome: 'ok',
      })
    ).toThrow(/closed table/u)
  })

  it('roster grammar: already trimmed, non-empty, no / and no .. — nothing is trimmed for you', () => {
    for (const ok of ['me', 'golden', 'a.b', 'x y', '.dot'])
      expect(assertRosterPortfolioId(ok)).toBe(ok)
    for (const bad of ['', ' me', 'me ', '\tme', 'a/b', 'a..b', '..', null, 7])
      expect(() => assertRosterPortfolioId(bad)).toThrow(JournalInvalid)
  })

  it('blockers and interrupted ids go through the same roster grammar', () => {
    const scope = (portfolioId) =>
      buildJournalReceipt({
        ...base,
        stage: 'scope',
        outcome: 'ok',
        blockers: [{ portfolioId, outcome: 'portfolio_not_scoped' }],
      })
    expect(scope('x y').blockers).toEqual([{ portfolioId: 'x y', outcome: 'portfolio_not_scoped' }])
    expect(() => scope(' me')).toThrow(/not a roster id/u)
    expect(() =>
      buildJournalReceipt({
        ...base,
        stage: 'signal',
        outcome: 'interrupted',
        interrupted: ['a/b'],
      })
    ).toThrow(/interrupted\[0\]/u)
  })
})
