#!/usr/bin/env node
// @ts-check
/** Isolated-copy mutations: never restore/checkout or edit the developer's files. */
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { laneHash } from './lib/global-path-lane.mjs'
import { TEST_FILES } from './lib/raw-number-source.mjs'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outArg = process.argv.indexOf('--output'),
  output =
    outArg >= 0
      ? resolve(process.argv[outArg + 1])
      : resolve(root, '.tmp/global-path-lane/mutations.json')
const suite = 'tests/scripts/global-path-lane.test.mjs',
  v2 = 'tests/scripts/global-path-lane-v2.test.mjs',
  equiv = 'tests/scripts/merge-equivalence.test.mjs',
  queue = 'tests/scripts/global-path-lane-queue.test.mjs',
  worker = 'tests/scripts/merge-reverify.test.mjs',
  pr = 'tests/scripts/merge-pr.test.mjs',
  concurrency = 'tests/scripts/global-path-lane-concurrency.test.mjs',
  driver = 'tests/scripts/global-path-lane-driver.test.mjs',
  runner = 'tests/scripts/global-path-lane-runner.test.mjs',
  ciWait = 'tests/scripts/global-path-lane-ci-wait.test.mjs'
const cases = [
  {
    name: 'key-min',
    file: 'scripts/lib/merge-equivalence.mjs',
    from: 'Math.min(m.counts.get(key) || 0, h.counts.get(key) || 0)',
    to: 'Math.max(m.counts.get(key) || 0, h.counts.get(key) || 0)',
    test: equiv,
    pattern: 'compares every key',
  },
  {
    name: 'byte-reproduction',
    file: 'scripts/lib/merge-equivalence.mjs',
    from: 'export function assertReproduced(first, second, actual, ids, finalHead) {',
    to: 'export function assertReproduced(first, second, actual, ids, finalHead) { return',
    test: equiv,
    pattern: 'binds both independent',
  },
  {
    name: 'lane-admission',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'if (!own)',
    to: 'if (false)',
    test: suite,
    pattern: 'only one exact',
  },
  {
    name: 'deadline',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "throw new LaneRefusal('lane deadline reached before merge submission', 5)",
    to: 'return',
    test: suite,
    pattern: 'only one exact',
  },
  {
    name: 'cooldown',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'export const COOLDOWN_MS = 15 * 60_000',
    to: 'export const COOLDOWN_MS = 0',
    test: suite,
    pattern: 'cooldown admits',
  },
  {
    name: 'priority-expiry',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'if (now < e.priorityUntil) return',
    to: 'return',
    test: suite,
    pattern: 'retry yield advances',
  },
  {
    name: 'one-shot-claim',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "e.claim ||\n        ['claimed', 'awaitingCi'].includes(e.status) ||",
    to: 'false ||',
    test: suite,
    pattern: 'claim is one-shot',
  },
  {
    name: 'hook-history',
    file: 'scripts/lib/merge-equivalence.mjs',
    from: "const commits = git(['rev-list', `${main}..${head}`])",
    to: 'const commits = ""',
    test: equiv,
    pattern: 'rejects transient',
  },
  {
    name: 'busy-fallback',
    file: 'scripts/merge-queue.mjs',
    from: 'if (availability.code === 5)',
    to: 'if (false)',
    test: queue,
    pattern: 'busy global-only',
  },
  {
    name: 'ack-equality',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 's && DIGEST.test(digest) && laneHash(readFileSync(this.path)) === digest',
    to: 's && DIGEST.test(digest)',
    test: suite,
    pattern: 'two reserves maximum',
  },
]
cases.push(
  {
    name: 'fifo-ttl-start',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'headReadyAt: null,\n        priorityUntil: null,',
    to: 'headReadyAt: this.now(),\n        priorityUntil: this.now()+PRIORITY_MS,',
    test: suite,
    pattern: 'FIFO head starts',
  },
  {
    name: 'push-intent-replay',
    file: 'scripts/lib/merge-reverify.mjs',
    from: 'if (history?.attemptPath && history.main === input.main)',
    to: 'if (false)',
    test: worker,
    pattern: 'uncertain ordinary push',
  }
)
cases.push(
  {
    name: 'pending-new-source-cooldown',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'if (e && s.active?.sourceId === e.id)',
    to: 'if (s.active?.sourceId === e?.id)',
    test: v2,
    pattern: 'deadline boundary',
  },
  {
    name: 'request-lookup-is-read-only',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'const h = e.history.find((history) => history.requestId === requestId)',
    to: "this.change((state) => { state.entries[0].reason = 'mutant poll' }); const h = e.history.find((history) => history.requestId === requestId)",
    test: v2,
    pattern: 'request lookup recovers',
  },
  {
    name: 'activation-renewal',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'if (s.active?.generation === generation) return { lane: s.active }',
    to: 'if (s.active?.generation === generation) { const started=this.now(); h.started=h.mergeStartedAt=started; h.expires=h.mergeExpires=started+LANE_MS; Object.assign(s.active,{started,expires:h.expires,mergeStartedAt:started,mergeExpires:h.expires}); return {lane:s.active} }',
    test: v2,
    pattern: 'repeated activation does not extend',
  },
  {
    name: 'finish-claim-pending',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "const e = s.entries.find((e) => e.claim?.token === token)\n      need(e, 'claim is absent or already consumed')\n      if (s.active?.sourceId === e.id || e.status === 'awaitingCi') {",
    to: "const e = s.entries.find((e) => e.claim?.token === token)\n      need(e, 'claim is absent or already consumed')\n      if (s.active?.sourceId === e.id) {",
    test: v2,
    pattern: 'finishClaim only clears',
  }
)
cases.push(
  {
    name: 'owner-complete',
    file: 'scripts/merge-pr.mjs',
    from: 'new LaneStore().complete(laneAdmission.generation, safetyLease)',
    to: 'void 0',
    test: pr,
    pattern: 'owner direct release',
  },
  {
    name: 'manual-auto-follow',
    file: 'scripts/merge-queue.mjs',
    from: "replacement.mechanicalReview?.status === 'PASS'",
    to: "replacement.mechanicalReview?.status === 'MANUAL'",
    test: queue,
    pattern: 'overlap AND global',
  },
  {
    name: 'manual-same-main-rebind',
    file: 'scripts/lib/merge-reverify.mjs',
    from: "if (state.mechanicalReview?.status === 'MANUAL') return observed",
    to: "if (state.mechanicalReview?.status === 'MANUAL') state.mechanicalReview.status='PASS'",
    test: worker,
    pattern: 'unsupported mechanical review',
  }
)
cases.push(
  {
    name: 'terminal-manual-yield',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'if (terminal) {',
    to: 'if (false) {',
    test: suite,
    pattern: 'terminal MANUAL yield',
  },
  {
    name: 'pre-publication-release',
    file: 'scripts/lib/merge-reverify.mjs',
    from: 'laneStore.needsHuman(laneSource, String(e.message || e), state.lane.generation)',
    to: 'void 0',
    test: worker,
    pattern: 'post-reserve source drift',
  },
  {
    name: 'queue-blocked-release',
    file: 'scripts/merge-queue.mjs',
    from: 'laneStore.needsHuman(laneSource, replacement.reason, replacement.lane?.generation)',
    to: 'void 0',
    test: queue,
    pattern: 'blocked pre-publication',
  },
  {
    name: 'batch-admission',
    file: 'scripts/merge-batch.mjs',
    from: 'const admission = admitLane({ pr, head, main }, store)',
    to: 'const admission = {assertLive(){}}',
    test: 'tests/scripts/merge-batch-cli.test.mjs',
    pattern: 'hidden integration ancestry',
  },
  {
    name: 'ancestor-gate',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "!git(['merge-base', '--is-ancestor', heldHead, input.main]) &&",
    to: "false && !git(['merge-base', '--is-ancestor', heldHead, input.main]) &&",
    test: suite,
    pattern: 'real Git blocks',
  },
  {
    name: 'missing-attempt',
    file: 'scripts/lib/global-path-lane.mjs',
    from: '!existsSync(h.attemptPath) ||',
    to: 'existsSync(h.attemptPath) &&',
    test: suite,
    pattern: 'missing unconfirmed attempt',
  }
)
cases.push({
  name: 'permanent-reserve-yield',
  file: 'scripts/lib/merge-reverify.mjs',
  from: "return reserved.code === 5 ? temporary(reserved.reason) : result('blocked', reserved.reason)",
  to: 'return temporary(reserved.reason)',
  test: worker,
  pattern: 'permanent reservation refusal',
})
cases.push(
  {
    name: 'ancestor-shallow',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "shallow.stdout.trim() === 'false'",
    to: 'true',
    test: suite,
    pattern: 'real Git refuses.*shallow',
  },
  {
    name: 'ancestor-complete-graph',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'graph.status === 0',
    to: 'true',
    test: suite,
    pattern: 'real Git refuses.*corrupt',
  },
  {
    name: 'worker-different-main-availability',
    file: 'scripts/lib/merge-reverify.mjs',
    from: "if (available.code === 6) return result('blocked', available.reason)",
    to: 'void 0',
    test: worker,
    pattern: 'missing attempt after main drift',
  },
  {
    name: 'queue-manual-code3',
    file: 'scripts/merge-queue.mjs',
    from: 'availability.code === 3 &&',
    to: 'false &&',
    test: queue,
    pattern: 'expired MANUAL source exits3',
  }
)
// A mutation must reach the named assertion, never count syntax/import errors as a kill.
cases.push(
  {
    name: 'fixed-six-hour-ci',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'export const CI_MS = 6 * 60 * 60_000',
    to: 'export const CI_MS = 60 * 60_000',
    test: v2,
    pattern: 'CI waiting consumes',
  },
  {
    name: 'two-attempt-budget',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'export const MAX_ATTEMPTS = 2',
    to: 'export const MAX_ATTEMPTS = 3',
    test: v2,
    pattern: 'valid second request',
  },
  {
    name: 'pending-no-new-request',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "if (['awaitingCi', 'active'].includes(e.status))\n          return { code: 5, reason: 'existing reservation requires generation-scoped follow' }",
    to: 'void 0',
    test: ciWait,
    pattern: 'pending source cannot reserve',
  },
  {
    name: 'pending-no-priority-clock',
    file: 'scripts/lib/global-path-lane.mjs',
    from: ".filter((e) => ['waiting', 'claimed'].includes(e.status))",
    to: ".filter((e) => ['waiting', 'claimed', 'awaitingCi'].includes(e.status))",
    test: v2,
    pattern: 'pending CI leaves preparation FIFO',
  },
  {
    name: 'binding-mechanical-digest',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "need(\n        !h.machineDigest || h.machineDigest === replacement.machineDigest,\n        'mechanical binding changed'\n      )",
    to: 'void 0',
    test: v2,
    pattern: 'mechanical binding',
  },
  {
    name: 'activation-armed',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "need(heldLease?.armed === true, 'activation requires existing armed safety lease')",
    to: 'void 0',
    test: v2,
    pattern: 'mechanical binding',
  },
  {
    name: 'activation-main',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "() => need(this.verifyMain(expected.main), 'main drift before activation')",
    to: '() => {}',
    test: v2,
    pattern: 'mechanical binding',
  },
  {
    name: 'activation-cooldown',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'this.now() >= s.cooldownUntil &&',
    to: 'true &&',
    test: v2,
    pattern: 'mechanical binding',
  },
  {
    name: 'unowned-yield-release',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "if (!generation && ['awaitingCi', 'active'].includes(e.status))\n          return { code: 5, reason: 'existing reservation requires generation-scoped follow' }\n        need(!e.mergeIntent && !e.stopAutomatic, 'unknown merge outcome; readback only')\n        const terminal =",
    to: "need(!e.mergeIntent && !e.stopAutomatic, 'unknown merge outcome; readback only'); const terminal =",
    test: v2,
    pattern: 'unowned preparation',
  },
  {
    name: 'complete-before-activation',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "need(\n          Number.isSafeInteger(e.history.at(-1).started),\n          'cannot complete an unactivated reservation'\n        )",
    to: 'void 0',
    test: v2,
    pattern: 'unowned preparation',
  },
  {
    name: 'complete-latest-generation',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "need(e.history.at(-1)?.generation === generation, 'cannot complete a newer generation')",
    to: 'void 0',
    test: v2,
    pattern: 'stale generation after newer completion',
  },
  {
    name: 'v1-preserves-intent',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "s.schema = 'global-path-lane/v2'",
    to: "for(const e of s.entries){delete e.mergeIntent;e.claim=null} s.schema = 'global-path-lane/v2'",
    test: v2,
    pattern: 'migration response loss',
  },
  {
    name: 'v2-duplicate-history',
    file: 'scripts/lib/global-path-lane.mjs',
    from: '!generations.has(h.generation) &&',
    to: 'true &&',
    test: v2,
    pattern: 'v2 validator rejects',
  },
  {
    name: 'worker-recovery-no-reserve',
    file: 'scripts/lib/merge-reverify.mjs',
    from: 'if (recovered?.lane) {',
    to: 'if (false) {',
    test: worker,
    pattern: 'live reservation and its second',
  },
  {
    name: 'check-only-no-activation',
    file: 'scripts/merge-pr.mjs',
    from: 'if (checkOnly) {',
    to: 'if (false) {',
    test: pr,
    pattern: 'awaiting owner check-only',
  },
  {
    name: 'final-required-ci',
    file: 'scripts/merge-pr.mjs',
    from: 'if (\n      latestPolicy.failures.length ||\n      !latestPolicy.required.length ||\n      latestChecks.failures.length\n    )',
    to: 'if (false)',
    test: pr,
    pattern: 'latest exact-head red CI',
  },
  {
    name: 'source-approval',
    file: 'scripts/merge-pr.mjs',
    from: 'laneHash(liveSource.body) !== source.bodyDigest ||',
    to: 'false ||',
    test: pr,
    pattern: 'owner cannot consume a proof',
  },
  {
    name: 'ci-only-no-admission',
    file: 'scripts/merge-pr.mjs',
    from: 'if (observeCiOnce) {',
    to: 'if (false) {',
    test: pr,
    pattern: 'CI observation success',
  },
  {
    name: 'driver-full-budget',
    file: 'scripts/lib/global-path-lane-driver.mjs',
    from: 'export const DRIVER_MS = 600 * 60_000',
    to: 'export const DRIVER_MS = 320 * 60_000',
    test: driver,
    pattern: 'real shell driver allows',
  },
  {
    name: 'driver-observation-resume',
    file: 'scripts/render-global-path-lane-runner-patch.mjs',
    from: '[ "$rc" -eq 7 ] || break',
    to: 'break',
    test: driver,
    pattern: 'real shell driver resumes',
  },
  {
    name: 'driver-text-fallback',
    file: 'scripts/render-global-path-lane-runner-patch.mjs',
    from: '\n    if [ "$registered" -ne 1 ]; then',
    to: '\n    if false; then',
    test: driver,
    pattern: 'real shell driver refuses',
  }
)
cases.push(
  {
    name: 'pending-shared-admission',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'if (pending && (pending.main !== input.main || input.preflight !== true))',
    to: 'if (false)',
    test: v2,
    pattern: 'mechanical binding',
  },
  {
    name: 'final-readback-budget',
    file: 'scripts/merge-pr.mjs',
    from: 'if (clock.remainingMs() < 45_000)',
    to: 'if (false)',
    test: pr,
    pattern: 'awaiting owner requires 45',
  },
  {
    name: 'final-policy-digest',
    file: 'scripts/merge-pr.mjs',
    from: 'if (stableDigest(latestPolicy.required) !== stableDigest(required))',
    to: 'if (false)',
    test: pr,
    pattern: 'awaiting owner refuses a changed',
  },
  {
    name: 'short-observation-not-yield',
    file: 'scripts/merge-queue.mjs',
    from: "return pause(phase, phaseDeadline, 'caller observation budget ended')",
    to: "return stop('caller observation budget ended')",
    test: queue,
    pattern: 'short observation ends read-only',
  },
  {
    name: 'global-ci-not-parent-wait',
    file: 'scripts/merge-queue.mjs',
    from: 'const observedEnd = opts.waitMinutes ? deadline : Infinity',
    to: 'const observedEnd = deadline',
    test: queue,
    pattern: '120 minutes of CI waiting',
  },
  {
    name: 'unknown-merge-never-replay',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'if (registered?.e.stopAutomatic || registered?.e.mergeIntent)',
    to: 'if (false)',
    test: v2,
    pattern: 'native SIGKILL after merge-intent',
  }
)
cases.push({
  name: 'v2-request-uniqueness',
  file: 'scripts/lib/global-path-lane.mjs',
  from: "need(!requests.has(h.requestId), 'duplicate lane request identity')",
  to: 'void 0',
  test: v2,
  pattern: 'v2 validator rejects',
})
cases.push({
  name: 'status-is-read-only',
  file: 'scripts/global-path-lane.mjs',
  from: 'if (v.status) return JSON.stringify(store.inspect())',
  to: 'if (v.status) {store.claimNext(); return JSON.stringify(store.inspect())}',
  test: v2,
  pattern: 'native status reads expired',
})
cases.push(
  {
    name: 'resume-generation-cas',
    file: 'scripts/merge-queue.mjs',
    from: 'if (opts.laneGeneration && knownCandidate?.generation !== opts.laneGeneration)',
    to: 'if (false)',
    test: queue,
    pattern: 'generation-pinned resume',
  },
  {
    name: 'driver-passes-generation',
    file: 'scripts/render-global-path-lane-runner-patch.mjs',
    from: 'resume_args=(--lane-generation "$generation")',
    to: 'resume_args=()',
    test: driver,
    pattern: 'real shell driver resumes',
    occurrences: 2,
  },
  {
    name: 'driver-unknown-receipt-stop',
    file: 'scripts/render-global-path-lane-runner-patch.mjs',
    from: '\n    if [ "$registered" -ne 1 ]; then',
    to: '\n    if [ "$registered" -eq 0 ]; then',
    test: driver,
    pattern: 'real shell driver treats unreadable',
  }
)
cases.push(
  {
    name: 'batch-member-before-assembly',
    file: 'scripts/merge-batch.mjs',
    from: 'assertOrdinaryLaneMembers(s.members, new LaneStore(), s.base)',
    to: 'void 0',
    test: 'tests/scripts/merge-batch-cli.test.mjs',
    pattern: 'registered replacement member is refused before',
  },
  {
    name: 'batch-member-final-admission',
    file: 'scripts/merge-batch.mjs',
    from: 'assertOrdinaryLaneMembers(expected?.members ?? m.members, store, main)',
    to: 'void 0',
    test: 'tests/scripts/merge-batch-cli.test.mjs',
    pattern: 'member registered after assembly',
  },
  {
    name: 'child-generation-transport',
    file: 'scripts/merge-queue.mjs',
    from: "      '--lane-generation',\n      generation,\n",
    to: '',
    test: queue,
    pattern: 'CI success observed for G1',
  },
  {
    name: 'child-generation-receiver',
    file: 'scripts/merge-pr.mjs',
    from: 'generation: laneGeneration',
    to: 'generation: null',
    test: pr,
    pattern: 'requested stale generation',
  },
  {
    name: 'activation-generation-cas',
    file: 'scripts/lib/global-path-lane.mjs',
    from: '(!expected.generation || expected.generation === generation) &&',
    to: 'true &&',
    test: v2,
    pattern: 'mechanical binding',
  }
)
cases.push(
  {
    name: 'prepared-head-record',
    file: 'scripts/lib/global-path-lane.mjs',
    from: '...(candidateHead ? { candidateHead } : {}),',
    to: '',
    occurrences: 2,
    test: v2,
    pattern: 'prepared head is durable',
  },
  {
    name: 'unbound-direct-ordinary-bypass',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "if (s.schema !== 'global-path-lane/v1' && unconfirmedHead(s, input.head))",
    to: 'if(unconfirmedHead(s,input.head)) return {assertLive(){},remainingMs:()=>Infinity}; if(false)',
    test: pr,
    pattern: 'published but unbound',
  },
  {
    name: 'unbound-member-ordinary-bypass',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "if (\n      (seen.state.schema !== 'global-path-lane/v1' && unconfirmedHead(seen.state, member.head)) ||\n      store.candidate(member.pr, member.head)\n    )",
    to: 'if(unconfirmedHead(seen.state,member.head))return; if(store.candidate(member.pr,member.head))',
    test: 'tests/scripts/merge-batch-cli.test.mjs',
    pattern: 'unbound replacement head cannot hide',
  },
  {
    name: 'unbound-missing-identity',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'h.reservedAt !== undefined || !unpublishedLegacy(entry, h)',
    to: 'false',
    test: v2,
    pattern: 'old unbound reservation',
  },
  {
    name: 'prepared-head-bind-rewrite',
    file: 'scripts/lib/global-path-lane.mjs',
    from: '!h.candidateHead || h.candidateHead === replacement.head,',
    to: '(h.candidateHead = replacement.head),',
    test: v2,
    pattern: 'prepared head is durable',
  },
  {
    name: 'worker-records-prepared-head',
    file: 'scripts/lib/merge-reverify.mjs',
    from: '        state.reservationRequestId,\n        state.newHead',
    to: '        state.reservationRequestId',
    test: worker,
    pattern: 'prepares before reserve',
  },
  {
    name: 'worker-rebinds-prepared-head',
    file: 'scripts/lib/merge-reverify.mjs',
    from: '            state.reservationRequestId,\n            state.newHead',
    to: '            state.reservationRequestId',
    test: worker,
    pattern: 'prepares before reserve',
  }
)
cases.push({
  name: 'active-window-outlives-ci-deadline',
  file: 'scripts/lib/global-path-lane.mjs',
  from: "e.status === 'active' &&\n      s.active?.generation === generation &&\n      this.now() < s.active.expires",
  to: "e.status === 'active' &&\n      s.active?.generation === generation &&\n      this.now() < h.ciDeadline && this.now() < s.active.expires",
  test: v2,
  pattern: 'repeated activation does not extend',
})
cases.push(
  {
    name: 'registered-pr-before-head-direct',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'h: e.history.findLast((h) => h.replacement?.pr === Number(input.pr)),',
    to: 'h: e.history.findLast((h) => h.replacement?.pr === Number(input.pr) && h.replacement.head === input.head),',
    test: suite,
    pattern: 'replacement aliases and descendants',
  },
  {
    name: 'registered-pr-before-head-reader',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'const history = e.history.findLast((h) => h.replacement?.pr === pr)',
    to: 'const history = e.history.findLast((h) => h.replacement?.pr === pr && h.replacement.head === head)',
    test: suite,
    pattern: 'replacement aliases and descendants',
  }
)
cases.push(
  {
    name: 'known-replacement-ancestry',
    file: 'scripts/lib/global-path-lane.mjs',
    from: '...e.history.flatMap((h) => [h.candidateHead, h.replacement?.head]).filter(Boolean),',
    to: '',
    test: suite,
    pattern: 'replacement aliases and descendants',
  },
  {
    name: 'batch-member-shared-ancestry',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'admitLane({ pr: member.pr, head: member.head, main }, store).assertLive()',
    to: 'void 0',
    test: 'tests/scripts/merge-batch-cli.test.mjs',
    pattern: 'replacement alias cannot|prepared descendant cannot',
  },
  {
    name: 'driver-pending-restart-checkpoint',
    file: 'scripts/lib/global-path-lane-driver.mjs',
    from: '!(ended || checkpoint || pendingPoll) ||',
    to: '!(ended || pendingPoll) ||',
    test: driver,
    pattern: 'SIGKILL during pending',
  },
  {
    name: 'queue-checkpoint-bound-clock',
    file: 'scripts/merge-queue.mjs',
    from: 'generation,\n        phase,\n        phaseDeadline,\n        deadline: opts.deadline ?? null,\n        status: value.status,',
    to: 'generation, status: value.status,',
    test: queue,
    pattern: 'bounded restart checkpoint',
  }
)
cases.push({
  name: 'driver-checkpoint-status',
  file: 'scripts/lib/global-path-lane-driver.mjs',
  from: "['pending', 'unverified', 'success'].includes(receipt.status)",
  to: 'true',
  test: driver,
  pattern: 'only restart hints',
})
cases.push(
  {
    name: 'driver-poll-restart',
    file: 'scripts/lib/global-path-lane-driver.mjs',
    from: '!(ended || checkpoint || pendingPoll) ||',
    to: '!(ended || checkpoint) ||',
    test: driver,
    pattern: 'temporary lane-poll',
  },
  {
    name: 'driver-unknown-poll-quarantine',
    file: 'scripts/lib/global-path-lane-driver.mjs',
    from: 'receipt.retryable === true &&',
    to: 'true &&',
    test: driver,
    pattern: 'older checkpoint',
  },
  {
    name: 'queue-poll-bound-clock',
    file: 'scripts/merge-queue.mjs',
    from: "retryable: true,\n      phase: after.lane ? 'active' : 'awaitingCi',\n      phaseDeadline: after.lane?.expires ?? after.history.ciDeadline,",
    to: 'retryable: true, phase: undefined, phaseDeadline: undefined, deadline: undefined,',
    test: queue,
    pattern: 'temporary child refusal',
  },
  {
    name: 'queue-child-terminal-readback',
    file: 'scripts/merge-queue.mjs',
    from: "if (after.phase === 'needs-human') {",
    to: 'if (false) {',
    test: queue,
    pattern: 'known terminal child',
  },
  {
    name: 'queue-unknown-intent-readback',
    file: 'scripts/merge-queue.mjs',
    from: 'if (after.blocked) {',
    to: 'if (false) {',
    test: queue,
    pattern: 'unknown child merge intent',
  },
  {
    name: 'direct-known-refusal-release',
    file: 'scripts/merge-pr.mjs',
    from: "if (!checkOnly) laneAdmission.rejectKnown?.(reasons.join('; '), safetyLease)",
    to: 'void 0',
    test: pr,
    pattern: 'latest exact-head red',
  },
  {
    name: 'direct-check-only-no-refusal-write',
    file: 'scripts/merge-pr.mjs',
    from: "if (!checkOnly) laneAdmission.rejectKnown?.(reasons.join('; '), safetyLease)",
    to: "laneAdmission.rejectKnown?.(reasons.join('; '), safetyLease)",
    test: pr,
    pattern: 'red check-only',
  },
  {
    name: 'direct-pending-not-terminal',
    file: 'scripts/merge-pr.mjs',
    from: "classifyCiObservation(head, latestPolicy.required, latestChecks) === 'pending'",
    to: 'false',
    test: pr,
    pattern: 'latest exact-head pending',
  },
  {
    name: 'known-refusal-unknown-guard',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "if (e.status === 'manual') return { code: 3 }\n        need(!e.mergeIntent && !e.stopAutomatic, 'unknown merge outcome; readback only')",
    to: "if (e.status === 'manual') return { code: 3 }",
    test: v2,
    pattern: 'known refusal cannot',
  },
  {
    name: 'known-refusal-idempotent',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "if (e.status === 'needs-human') return { code: 6, reason: e.reason }",
    to: 'void 0',
    test: v2,
    pattern: 'known refusal releases only',
  },
  {
    name: 'known-refusal-pending-cooldown',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "if (['awaitingCi', 'active'].includes(e.status))\n          s.cooldownUntil",
    to: "if (e.status === 'active')\n          s.cooldownUntil",
    test: pr,
    pattern: 'latest exact-head red',
  },
  {
    name: 'yield-unknown-intent-guard',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "need(!e.mergeIntent && !e.stopAutomatic, 'unknown merge outcome; readback only')\n        const terminal =",
    to: 'const terminal =',
    test: v2,
    pattern: 'known refusal cannot',
  },
  {
    name: 'parent-refusal-unknown-intent-guard',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "need(!e.mergeIntent && !e.stopAutomatic, 'unknown merge outcome; readback only')\n      if (s.active?.sourceId",
    to: 'if (s.active?.sourceId',
    test: v2,
    pattern: 'known refusal cannot',
  }
)
cases.push({
  name: 'queue-poll-canonical-phase',
  file: 'scripts/merge-queue.mjs',
  from: "phase: after.lane ? 'active' : 'awaitingCi',\n      phaseDeadline: after.lane?.expires ?? after.history.ciDeadline,",
  to: 'phase, phaseDeadline,',
  test: queue,
  pattern: 'child activation before a safe refusal',
})
cases.push({
  name: 'ended-receipt-phase-is-only-hint',
  file: 'scripts/lib/global-path-lane-driver.mjs',
  from: '!Number.isSafeInteger(receipt.phaseDeadline) ||',
  to: '!Number.isSafeInteger(receipt.phaseDeadline) || (ended && receipt.phaseDeadline <= now) ||',
  test: driver,
  pattern: 'old observation receipt',
})
cases.push(
  {
    name: 'runner-retains-expired-ci-claim',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "e.reason = 'CI/publication deadline expired'",
    to: "e.claim = null; e.reason = 'CI/publication deadline expired'",
    test: runner,
    pattern: 'claimed ci-deadline-expiry',
  },
  {
    name: 'runner-retains-refused-generation-claim',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "if (['awaitingCi', 'active'].includes(e.status))\n          s.cooldownUntil",
    to: "e.claim = null; if (['awaitingCi', 'active'].includes(e.status))\n          s.cooldownUntil",
    test: runner,
    pattern: 'claimed known-ci-red',
  },
  {
    name: 'runner-retains-expired-priority-claim',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "e.reason = 'priority lapsed'\n    }\n  }\n  front(s)",
    to: "e.claim = null; e.reason = 'priority lapsed'\n    }\n  }\n  front(s)",
    test: runner,
    pattern: 'claimed priority-expiry',
  },
  {
    name: 'worker-cannot-borrow-observed-generation',
    file: 'scripts/lib/merge-reverify.mjs',
    from: 'laneStore.yield(laneSource, reason, state?.lane?.generation)',
    to: 'laneStore.yield(laneSource, reason, state?.lane?.generation ?? laneStore.inspect().state.entries.find(e => e.id === `${input.pr}:${input.head}`)?.history.at(-1)?.generation)',
    test: worker,
    pattern: 'unowned stale-main worker',
  },
  {
    name: 'legacy-migration-preflight',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'need(\n        unresolved.length === 0,',
    to: 'need(\n        true,',
    test: v2,
    pattern: 'migration preflight refuses',
  },
  {
    name: 'legacy-manual-ack-escape',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "!entry.manualAck &&\n      h?.reviewStatus === 'PASS'",
    to: "h?.reviewStatus === 'PASS'",
    test: v2,
    pattern: 'legacy manual acknowledgement',
  },
  {
    name: 'first-pending-verdict-remains-nonterminal',
    file: 'scripts/merge-pr.mjs',
    from: "if (state !== 'refused')",
    to: 'if (false)',
    test: pr,
    pattern: 'direct first pending verdict',
  },
  {
    name: 'merge-child-readback-grace',
    file: 'scripts/merge-queue.mjs',
    from: '{ timeout: submitEnd - now() + 30_000 }',
    to: '{ timeout: submitEnd - now() }',
    test: queue,
    pattern: 'readback grace',
  },
  {
    name: 'driver-known-yield-can-readmit',
    file: 'scripts/lib/global-path-lane-driver.mjs',
    from: 'receipt.code === 5)',
    to: 'receipt.code === -1)',
    test: driver,
    pattern: 'yielded first generation',
  },
  {
    name: 'queue-child-yield-receipt-can-readmit',
    file: 'scripts/merge-queue.mjs',
    from: "pollReceipt({ ...submissionPoll, result: 'lane-yielded', code: 5 })",
    to: "pollReceipt({ ...submissionPoll, result: 'lane-yielded' })",
    test: queue,
    pattern: 'known child yield writes',
  },
  {
    name: 'driver-receipt-source-isolation',
    file: 'scripts/render-global-path-lane-runner-patch.mjs',
    from: 'receipt_file="$TOOLS/receipts/$pr-$expected_remote.ndjson"',
    to: 'receipt_file="$REPO/.tmp/merge-queue-driver.ndjson"',
    test: driver,
    pattern: 'receipt corruption is isolated',
  },
  {
    name: 'driver-fresh-visit-envelope',
    file: 'scripts/lib/global-path-lane-driver.mjs',
    from: "return { mode: 'fresh', deadline: now + DRIVER_MS }",
    to: "return { mode: 'fresh', deadline: DRIVER_MS }",
    test: driver,
    pattern: 'fresh visits get a new envelope',
  }
)
for (const [name, from, to, pattern] of [
  [
    'schema',
    "attempt.schema === 'p1-reverification/v1'",
    'true',
    'legacy unpublished proof rejects schema',
  ],
  ['pr', 'attempt.input?.pr === entry.pr', 'true', 'legacy unpublished proof rejects pr'],
  ['head', 'attempt.input.head === entry.head', 'true', 'unpublished legacy proof cannot borrow'],
  [
    'body',
    'attempt.input.bodyDigest === entry.bodyDigest',
    'true',
    'legacy unpublished proof rejects bodyDigest',
  ],
  ['main', 'attempt.input.main === history.main', 'true', 'legacy unpublished proof rejects main'],
  [
    'intents',
    'Array.isArray(attempt.intents) &&\n      attempt.intents.every',
    '!Array.isArray(attempt.intents) ||\n      attempt.intents.every',
    'legacy unpublished proof rejects invalid-intents',
  ],
  [
    'intent-kind',
    "['fetch-intent', 'worktree-intent', 'rebase-intent', 'abort-intent'].includes(intent?.phase)",
    'true',
    'legacy unpublished proof rejects unknown-intent',
  ],
])
  cases.push({
    name: `legacy-unpublished-proof-${name}`,
    file: 'scripts/lib/global-path-lane.mjs',
    from,
    to,
    test: v2,
    pattern,
  })
cases.push(
  {
    name: 'MY1-yield-readmission-gets-new-deadline',
    file: 'scripts/lib/global-path-lane-driver.mjs',
    from: "return { mode: 'fresh', deadline: now + DRIVER_MS }",
    to: "return { mode: 'fresh', deadline: receipt?.deadline ?? now + DRIVER_MS }",
    test: driver,
    pattern: 'yielded first generation',
  },
  {
    name: 'MY4-legacy-unpublished-requires-no-claim',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'entry.claim !== null ||',
    to: 'false ||',
    test: v2,
    pattern: 'legacy unpublished proof rejects entry guard claim',
  },
  {
    name: 'MY5-legacy-unpublished-requires-no-merge-intent',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'entry.mergeIntent ||\n    entry.stopAutomatic',
    to: 'false ||\n    entry.stopAutomatic',
    test: v2,
    pattern: 'legacy unpublished proof rejects entry guard merge-intent',
  },
  {
    name: 'MY6-legacy-unpublished-requires-terminal-status',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "!['needs-human', 'done'].includes(entry.status)",
    to: "!['needs-human', 'done', 'waiting'].includes(entry.status)",
    test: v2,
    pattern: 'legacy unpublished proof rejects entry guard waiting',
  },
  {
    name: 'MY8-migration-checks-every-history',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'entry.history.some(\n        (history) =>',
    to: 'entry.history.slice(-1).some(\n        (history) =>',
    test: v2,
    pattern: 'migration preflight checks an older unresolved history',
  },
  {
    name: 'MY12-driver-outer-readback-grace',
    file: 'scripts/render-global-path-lane-runner-patch.mjs',
    from: 'timeout "$((remaining + 30))"',
    to: 'timeout "$remaining"',
    test: driver,
    pattern: 'outer driver timeout leaves',
  },
  {
    name: 'v1-cutover-keeps-runner-alive',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "claimNext() {\n    const seen = this.inspect()\n    if (seen.enabled && seen.state.schema === 'global-path-lane/v1')",
    to: 'claimNext() {\n    const seen = this.inspect()\n    if (false)',
    test: runner,
    pattern: 'v1 cutover empty',
  },
  {
    name: 'v1-cutover-finishes-an-existing-runner-call',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "finishClaim(token, success) {\n    const seen = this.inspect()\n    if (seen.enabled && seen.state.schema === 'global-path-lane/v1')",
    to: 'finishClaim(token, success) {\n    const seen = this.inspect()\n    if (false)',
    test: runner,
    pattern: 'v1 cutover handoff',
  },
  {
    name: 'v1-cutover-ordinary-admission',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "s.schema !== 'global-path-lane/v1' && unconfirmedHead(s, input.head)",
    to: 'unconfirmedHead(s, input.head)',
    test: runner,
    pattern: 'v1 cutover waiting',
  },
  {
    name: 'v1-cutover-ordinary-batch-admission',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "seen.state.schema !== 'global-path-lane/v1' && unconfirmedHead(seen.state, member.head)",
    to: 'unconfirmedHead(seen.state, member.head)',
    test: runner,
    pattern: 'v1 cutover waiting',
  },
  {
    name: 'v1-cutover-global-source-stays-closed',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "s.schema === 'global-path-lane/v1' &&\n    (input.generation ||",
    to: 'false &&\n    (input.generation ||',
    test: v2,
    pattern: 'v1 registered global source',
  },
  {
    name: 'legacy-pending-ack-is-v1-only',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "s.schema === 'global-path-lane/v1' &&\n    e &&",
    to: 'e &&',
    test: v2,
    pattern: 'v1 nonterminal acknowledgement rejects v2-state',
  },
  {
    name: 'legacy-pending-ack-needs-journal-proof',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'unpublishedLegacyJournal(e, h)',
    to: 'true',
    test: v2,
    pattern: 'v1 nonterminal acknowledgement rejects foreign-identity',
  },
  {
    name: 'legacy-pending-ack-never-retires-a-published-latest-attempt',
    file: 'scripts/lib/global-path-lane.mjs',
    from: '!e.history.at(-1)?.replacement &&',
    to: 'true &&',
    test: v2,
    pattern: 'v1 nonterminal acknowledgement rejects bound',
  }
)
cases.push(
  {
    name: 'MZ1-ack-requires-foreign-active-expiry',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "!s.active || (s.schema === 'global-path-lane/v1' && this.now() >= s.active.expires)",
    to: 'true',
    test: v2,
    pattern: 'foreign active window.*live-unbound',
  },
  {
    name: 'MZ6-v1-registered-replacement-stays-closed',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'e.history.some((h) => h.replacement?.pr === Number(input.pr))',
    to: 'false',
    test: v2,
    pattern: 'v1 registered active replacement',
  },
  {
    name: 'O2-own-active-must-expire-before-ack',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "this.now() >= s.active.expires,\n          'own active acknowledgement",
    to: "true,\n          'own active acknowledgement",
    test: v2,
    pattern: 'legacy ack refuses its own unexpired',
  },
  {
    name: 'O1-successful-runner-retains-compatibility-receipt',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'if (!existsSync(compatibilityReceipt))',
    to: 'if (false)',
    test: runner,
    pattern: 'v1 cutover empty',
  },
  {
    name: 'legacy-cli-never-obtains-merge-authority',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'const lease = legacyOnly ? this.metadataSafety() : this.safety()',
    to: 'const lease = this.safety()',
    test: v2,
    pattern: 'legacy CLI acknowledges the recorded source',
  },
  {
    name: 'legacy-cli-requires-v1-state',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "!legacyOnly || s.schema === 'global-path-lane/v1'",
    to: 'true',
    test: v2,
    pattern: 'legacy CLI rejects v2',
  },
  {
    name: 'legacy-cli-requires-source-not-candidate-alias',
    file: 'scripts/lib/global-path-lane.mjs',
    from: '!legacyOnly &&\n            e.history.at(-1)?.replacement?.pr === pr',
    to: 'e.history.at(-1)?.replacement?.pr === pr',
    test: v2,
    pattern: 'legacy CLI rejects candidate-alias',
  },
  {
    name: 'legacy-ack-never-creates-uninitialized-state',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "need(existsSync(this.path), 'ack requires initialized lane state')",
    to: '/* initialization guard removed */',
    test: v2,
    pattern: 'legacy CLI cannot create an uninitialized',
  },
  {
    name: 'queue-legacy-ack-uses-recorded-source-head',
    file: 'scripts/merge-queue.mjs',
    from: 'store.ack(entry.pr, entry.head, digest, { legacyOnly: true })',
    to: "store.ack(entry.pr, 'e'.repeat(40), digest, { legacyOnly: true })",
    test: queue,
    pattern: 'queue legacy acknowledgement',
  },
  {
    name: 'queue-legacy-ack-before-merge-preflight',
    file: 'scripts/merge-queue.mjs',
    from: "if (seen.enabled && seen.state?.schema === 'global-path-lane/v1')",
    to: 'if (false)',
    test: queue,
    pattern: 'queue legacy acknowledgement',
  },
  {
    name: 'queue-legacy-dry-run-never-acknowledges',
    file: 'scripts/merge-queue.mjs',
    from: 'opts.ackLaneReceipt &&\n    !opts.dryRun &&',
    to: 'opts.ackLaneReceipt &&',
    test: queue,
    pattern: 'queue legacy acknowledgement.*DRY_RUN',
  }
)
cases.push(
  {
    name: 'N5-queue-selects-only-acknowledgeable-records',
    file: 'scripts/merge-queue.mjs',
    from: "(e.status === 'needs-human' || (legacyOnly && legacyAckPending(seen.state, e)))",
    to: 'true',
    test: queue,
    pattern: 'queue v2 acknowledgement.*moved',
  },
  {
    name: 'N5-queue-prefers-exact-remote-head-among-eligible-records',
    file: 'scripts/merge-queue.mjs',
    from: 'if (matches.length > 1 && remoteHead)',
    to: 'if (false)',
    test: queue,
    pattern: 'queue v2 acknowledgement.*prefer-',
  },
  {
    name: 'R4-mq-multi-entry-guess-first',
    file: 'scripts/merge-queue.mjs',
    from: 'matches.length !== 1',
    to: 'matches.length < 1',
    test: queue,
    pattern: 'queue acknowledgement refuses ambiguous entries',
  },
  {
    name: 'R4-mq-v1-multi-pr-guard-removed',
    file: 'scripts/merge-queue.mjs',
    from: 'opts.prs.length !== 1',
    to: 'opts.prs.length < 1',
    test: queue,
    pattern: 'queue v1 acknowledgement refuses multiple requested PRs',
  },
  {
    name: 'R4-mq-v2-revert-to-remote-head',
    file: 'scripts/merge-queue.mjs',
    from: ': store.ack(entry.pr, entry.head, digest)',
    to: ': store.ack(Number(pr), remoteHead, digest)',
    test: queue,
    pattern: 'queue v2 acknowledgement.*moved',
  },
  {
    name: 'R4-B3-foreign-boundary-1ms-early',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "!s.active || (s.schema === 'global-path-lane/v1' && this.now() >= s.active.expires)",
    to: "!s.active || (s.schema === 'global-path-lane/v1' && this.now() + 1 >= s.active.expires)",
    test: v2,
    pattern: 'foreign active window.*expires-minus-1',
  },
  {
    name: 'N6-own-expired-ack-preserves-original-cooldown',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 's.cooldownUntil = Math.max(s.cooldownUntil, s.active.expires + COOLDOWN_MS)',
    to: '/* expiry cooldown omitted */',
    test: v2,
    pattern: 'legacy own expired acknowledgement preserves the full cooldown',
  },
  {
    name: 'N6-own-expired-ack-never-shortens-a-later-cooldown',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 's.cooldownUntil = Math.max(s.cooldownUntil, s.active.expires + COOLDOWN_MS)',
    to: 's.cooldownUntil = s.active.expires + COOLDOWN_MS',
    test: v2,
    pattern: 'legacy own expired acknowledgement.*extension 60000',
  },
  {
    name: 'O5-diagnostic-receipt-failure-does-not-stop-ordinary-runner',
    file: 'scripts/lib/global-path-lane.mjs',
    from: '// Diagnostic I/O must not disable the ordinary queue.',
    to: 'throw error',
    test: runner,
    pattern: 'v1 cutover diagnostic-failure',
  }
)
cases.push(
  {
    name: 'R5-N5-exact-takes-first',
    file: 'scripts/merge-queue.mjs',
    from: 'if (exact.length) matches = exact',
    to: 'matches = exact.slice(0, 1)',
    test: queue,
    pattern: 'queue acknowledgement refuses ambiguous entries.*exact-both=true',
  },
  {
    name: 'R5-N5-v1-filter-any-status',
    file: 'scripts/merge-queue.mjs',
    from: '(legacyOnly && legacyAckPending(seen.state, e))',
    to: 'legacyOnly',
    test: queue,
    pattern: 'queue v1 acknowledgement filters retired records',
  }
)
cases.push(
  {
    name: 'CI-wait-consumes-window',
    file: 'scripts/lib/global-path-lane.mjs',
    from: "e.status = reviewStatus === 'MANUAL' ? 'active' : 'awaitingCi'",
    to: "e.status = 'active'; Object.assign(a, { started: reservedAt, expires: reservedAt + LANE_MS, mergeStartedAt: reservedAt, mergeExpires: reservedAt + LANE_MS }); Object.assign(e.history.at(-1), a)",
    test: ciWait,
    pattern: 'native offline replay',
  },
  {
    name: 'reset-cumulative-attempts',
    file: 'scripts/lib/global-path-lane.mjs',
    from: 'e.attempts++',
    to: 'e.history = [e.history.at(-1)]; e.attempts = 1',
    test: ciWait,
    pattern: 'native offline replay',
  }
)
// Check the whole catalog before spending time on controls. Two legacy mutations
// intentionally replace both matching sites; every other anchor must match once.
const anchorChecks = cases.map((c) => {
  const matches = readFileSync(join(root, c.file), 'utf8').split(c.from).length - 1
  const expected = c.occurrences ?? 1
  return { name: c.name, file: c.file, matches, expected, valid: matches === expected }
})
if (process.argv.includes('--check-anchors')) {
  console.log(
    JSON.stringify(
      {
        total: anchorChecks.length,
        passed: anchorChecks.filter((c) => c.valid).length,
        checks: anchorChecks,
      },
      null,
      2
    )
  )
  process.exit(anchorChecks.every((c) => c.valid) ? 0 : 1)
}
const scratch = mkdtempSync(join(tmpdir(), 'global-lane-mutations-'))
const report = {
  anchors: anchorChecks,
  revision: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim(),
  trackedChanges: spawnSync('git', ['diff', '--quiet'], { cwd: root }).status !== 0,
  inputDigests: Object.fromEntries(
    [...new Set(cases.map((c) => c.file))].map((p) => [p, laneHash(readFileSync(join(root, p)))])
  ),
  scope:
    'ISOLATED_FIXTURES_ONLY; key-min/bytes use adversarial resolver oracle; hook uses real Git sentinel',
  cases: [],
}
try {
  const invalid = anchorChecks.filter((c) => !c.valid)
  if (invalid.length)
    throw Error('mutation anchors changed: ' + invalid.map((c) => c.name).join(', '))
  cpSync(join(root, 'scripts'), join(scratch, 'scripts'), { recursive: true })
  cpSync(
    join(root, 'tests/scripts/fixtures/global-path-lane'),
    join(scratch, 'tests/scripts/fixtures/global-path-lane'),
    { recursive: true }
  )
  // The scratch Git directory has no objects. Seal the explicitly selected base
  // from the real checkout before running its offline replay in the private copy.
  const baseLane = spawnSync('git', ['show', 'c8575b21c:scripts/lib/global-path-lane.mjs'], {
    cwd: root,
    encoding: 'utf8',
  })
  if (baseLane.status !== 0 || baseLane.error)
    throw Error(
      `base c8575b21c lane source unavailable (${baseLane.error?.code ?? 'git exit ' + baseLane.status})`
    )
  writeFileSync(
    join(scratch, 'tests/scripts/fixtures/global-path-lane/base-c8575b21c.mjs'),
    baseLane.stdout
  )
  cpSync(join(root, 'tests/support'), join(scratch, 'tests/support'), { recursive: true })
  for (const p of new Set([
    suite,
    v2,
    equiv,
    queue,
    worker,
    pr,
    concurrency,
    driver,
    runner,
    ciWait,
    'tests/scripts/merge-batch-cli.test.mjs',
    'tests/scripts/helpers/legacy-merge-tools.mjs',
    '.github/workflows/ci.yml',
    'config/ci-verify-local-steps.json',
    ...TEST_FILES,
    'tests/setup.js',
    'src/lib/numericUtils.js',
    'package.json',
    'vitest.config.js',
    'vitest.config.mjs',
  ])) {
    try {
      mkdirSync(dirname(join(scratch, p)), { recursive: true })
      cpSync(join(root, p), join(scratch, p))
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  mkdirSync(join(scratch, '.git'))
  symlinkSync(resolve(root, 'node_modules'), join(scratch, 'node_modules'))
  // Current scripts are exactly the copied source. No policy activation or real journal lives here.
  const execute = (test, pattern) =>
    spawnSync(
      join(root, 'node_modules/.bin/vitest'),
      [
        'run',
        ...(Array.isArray(test) ? test : [test]),
        '--maxWorkers=1',
        '--environment=node',
        ...(pattern ? ['-t', pattern] : []),
      ],
      { cwd: scratch, encoding: 'utf8', timeout: 600000, maxBuffer: 4 * 1024 * 1024 }
    )
  console.log(JSON.stringify({ control: 'baseline', status: 'running' }))
  // The full native generator witness runs in npm test:global-path-lane's preceding Vitest
  // suite. Repeating it while this harness holds a static slot can wait for a second slot.
  // Every mutant here targets the other four equivalence witnesses, which remain controls.
  const baseline = execute(
    [suite, v2, equiv, queue, concurrency, driver, runner, ciWait],
    '^(?!.*runs true Git projection plus TWO native generator/checker snapshots)'
  )
  report.nativeEquivalence =
    'Not repeated in mutation controls; run the full equivalence suite separately'

  report.baseline = { exit: baseline.status, output: baseline.stdout + baseline.stderr }
  console.log(JSON.stringify({ control: 'baseline', exit: baseline.status }))
  if (baseline.status !== 0) throw Error('mutation baseline failed; no kills claimed')
  const ownerControl = execute(
    pr,
    'owner direct release|direct queue|awaiting owner|latest exact-head red|candidate body drift|red check-only|latest exact-head pending|published but unbound|requested stale generation|bound replacement changed head|replacement alias via|CI observation success|direct first pending verdict'
  )
  report.ownerControl = {
    exit: ownerControl.status,
    output: ownerControl.stdout + ownerControl.stderr,
  }
  console.log(JSON.stringify({ control: 'ownerControl', exit: ownerControl.status }))
  if (ownerControl.status !== 0) throw Error('owner control failed; no mutation kills claimed')
  const workerControl = execute(
    worker,
    'unsupported mechanical review|uncertain ordinary push|MANUAL main drift|post-reserve source drift|permanent reservation refusal|missing attempt after main drift|unowned stale-main worker'
  )
  report.workerControl = {
    exit: workerControl.status,
    output: workerControl.stdout + workerControl.stderr,
  }
  console.log(JSON.stringify({ control: 'workerControl', exit: workerControl.status }))
  if (workerControl.status !== 0) throw Error('worker control failed; no mutation kills claimed')
  const batchControl = execute(
    'tests/scripts/merge-batch-cli.test.mjs',
    'lane blocks real batch|hidden integration ancestry|replacement alias cannot|prepared descendant cannot|registered replacement member is refused before|member registered after assembly|unbound replacement head cannot hide'
  )
  report.batchControl = {
    exit: batchControl.status,
    output: batchControl.stdout + batchControl.stderr,
  }
  console.log(JSON.stringify({ control: 'batchControl', exit: batchControl.status }))
  if (batchControl.status !== 0 || !/7 passed/.test(batchControl.stdout))
    throw Error('batch control failed; no kills claimed')
  for (const c of cases) {
    const target = join(scratch, c.file),
      original = readFileSync(target, 'utf8')
    if (original.split(c.from).length !== (c.occurrences ?? 1) + 1)
      throw Error(`mutation anchor not unique: ${c.name}`)
    writeFileSync(target, original.replaceAll(c.from, c.to))
    const r = execute(c.test, c.pattern)
    const killed =
      r.status === 1 &&
      /AssertionError/.test(r.stdout + r.stderr) &&
      !/Failed to load|SyntaxError|Parse failure/.test(r.stdout + r.stderr)
    report.cases.push({ name: c.name, killed, exit: r.status, output: r.stdout + r.stderr })
    console.log(JSON.stringify({ case: c.name, killed, exit: r.status }))
    writeFileSync(target, original)
    if (laneHash(readFileSync(target)) !== laneHash(original))
      throw Error('private mutation restore mismatch')
  }
  if (report.cases.some((c) => !c.killed)) process.exitCode = 1
} catch (e) {
  report.error = e.message
  process.exitCode = 1
} finally {
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
  rmSync(scratch, { recursive: true, force: true })
}
console.log(
  JSON.stringify({
    output,
    baseline: report.baseline?.exit,
    killed: report.cases.filter((c) => c.killed).length,
    total: report.cases.length,
    error: report.error,
  })
)
