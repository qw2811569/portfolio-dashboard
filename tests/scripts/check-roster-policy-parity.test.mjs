import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

import {
  collectParityErrors,
  comparePolicyTuples,
  deriveRosterGroups,
} from '../../scripts/check-roster-policy-parity.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

describe('deriveRosterGroups', () => {
  it('reads the live roster and groups by layer, not by research source', async () => {
    const raw = await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    const groups = deriveRosterGroups(raw)

    // 3711 日月光投控 is also 創意圖卡, but 封測第4層 — a different catalyst. Grouping
    // by the source name instead of the layer would pull it in here.
    expect(groups.abf_layer3).toEqual(['3037', '8046', '3189'])

    // 3231 緯創 reads 「真重疊 + 5-28 A 級」, so membership has to be substring-based.
    expect(groups.true_overlap).toContain('3231')
  })

  it('ignores the settled-exit ledger below the active table', async () => {
    const raw = await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    const groups = deriveRosterGroups(raw)
    // 3693 營邦 is still in the file — the exit ledger is append-only so past
    // performance stays visible. It must not come back as a group member.
    expect(raw).toContain('3693')
    expect(groups.true_overlap).not.toContain('3693')
  })

  it('a stock moved into the exit ledger leaves its group', async () => {
    // Same shape as the live file, with one active row and one settled row.
    const fixture = [
      '---',
      'universe_version: 2026-07-27.002',
      '---',
      '',
      '| #   | 代碼 | 名稱 | 來源   | 主導 label | 估值法 | status | event_horizon | 下車訊號 | 加入日 |',
      '| --- | ---- | ---- | ------ | ---------- | ------ | ------ | ------------- | -------- | ------ |',
      '| 1   | 3231 | 緯創 | 真重疊 | x          | P/S    | 主攻   | n/a           | y        | 2026-05-25 |',
      '',
      '## 已結算退出',
      '',
      '| 代碼 | 名稱 | 來源   | 加入日     | 結算日     | 進場基準 | 結算價 | 最終報酬 | removal_rationale |',
      '| ---- | ---- | ------ | ---------- | ---------- | -------- | ------ | -------- | ----------------- |',
      '| 3693 | 營邦 | 真重疊 | 2026-05-25 | 2026-07-27 | 623      | 509    | -18.30%  | 下車訊號成立      |',
    ].join('\n')

    const groups = deriveRosterGroups(fixture)
    expect(groups.true_overlap).toEqual(['3231'])
  })
})

describe('comparePolicyTuples', () => {
  const base = () => [
    { groupCodes: ['3037', '8046', '3189'], minSyncedRatio: 0.66, catalystSigma: 2 },
    { groupCodes: ['3231', '6669', '2356'], minSyncedRatio: 0.66, catalystSigma: 2 },
  ]

  it('passes when both crons carry the same policy', () => {
    expect(comparePolicyTuples(base(), base())).toEqual([])
  })

  // Membership parity alone is not enough: with the same members but different
  // thresholds, one cron downgrades a 族群輪動 as a catalyst while the other
  // reports it as a real mutation, and both still match the roster.
  it('catches a ratio that drifted on one side only', () => {
    const drifted = base()
    drifted[0].minSyncedRatio = 0.33
    const errors = comparePolicyTuples(drifted, base())
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/minSyncedRatio.*0\.33.*0\.66/)
  })

  it('catches a catalystSigma that drifted on one side only', () => {
    const drifted = base()
    drifted[1].catalystSigma = 99
    const errors = comparePolicyTuples(base(), drifted)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/catalystSigma.*2.*99/)
  })

  it('catches members that drifted apart even when both look plausible', () => {
    const drifted = base()
    drifted[1].groupCodes = ['3231', '6669']
    const errors = comparePolicyTuples(base(), drifted)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/成員兩份不一致/)
  })

  it('catches one cron carrying an extra group', () => {
    const extra = [...base(), { groupCodes: ['9999'], minSyncedRatio: 0.5, catalystSigma: 2 }]
    expect(comparePolicyTuples(base(), extra)[0]).toMatch(/組數不同/)
  })
})

describe('collectParityErrors against the live roster', () => {
  it('the shipped policies pass', async () => {
    const raw = await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    const podcast = [
      { groupCodes: ['3037', '8046', '3189'], minSyncedRatio: 0.66, catalystSigma: 2 },
      { groupCodes: ['3231', '6669', '2356'], minSyncedRatio: 0.66, catalystSigma: 2 },
    ]
    const { errors } = collectParityErrors(raw, podcast, podcast)
    expect(errors).toEqual([])
  })

  // The two crons agreeing with each other is not the same as either agreeing with
  // the roster. If both copies drift together — which is what happens when someone
  // edits "the policy" and updates both — only the roster comparison can catch it,
  // and an assertion that just looks for a stock code anywhere in the errors is
  // satisfied by the crons-disagree message instead.
  it('both copies carrying a settled-out stock is caught by the roster comparison', async () => {
    const raw = await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    const stale = [
      { groupCodes: ['3037', '8046', '3189'], minSyncedRatio: 0.66, catalystSigma: 2 },
      { groupCodes: ['3231', '3693', '6669', '2356'], minSyncedRatio: 0.75, catalystSigma: 2 },
    ]
    const { errors } = collectParityErrors(raw, stale, stale)

    // The crons agree with each other, so nothing here comes from the tuple check.
    expect(errors.filter((e) => e.includes('兩份不一致') || e.includes('組數不同'))).toEqual([])

    // Each copy is named against the roster, separately.
    const podcastErrors = errors.filter((e) => e.startsWith('podcast-cron'))
    const chipsErrors = errors.filter((e) => e.startsWith('chips-correctness-cron'))
    expect(podcastErrors).toHaveLength(2) // membership + the ratio's meaning at 3 members
    expect(chipsErrors).toHaveLength(2)
    for (const group of [podcastErrors, chipsErrors]) {
      expect(group[0]).toContain('3693')
      expect(group[0]).toContain('true_overlap')
      expect(group[1]).toContain('minSyncedRatio=0.75')
    }
  })

  // The 真重疊 fixtures below only ever break the second group, so a comparison loop
  // that skipped the first would look identical. This one breaks ABF instead.
  it('both copies drifting on the FIRST group is caught too', async () => {
    const raw = await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    const stale = [
      // 3711 is 封測第4層, a different layer — it does not belong in ABF 第3層.
      { groupCodes: ['3037', '8046', '3189', '3711'], minSyncedRatio: 0.66, catalystSigma: 2 },
      { groupCodes: ['3231', '6669', '2356'], minSyncedRatio: 0.66, catalystSigma: 2 },
    ]
    const { errors } = collectParityErrors(raw, stale, stale)
    expect(errors.filter((e) => e.includes('兩份不一致') || e.includes('組數不同'))).toEqual([])
    const abfErrors = errors.filter((e) => e.includes('abf_layer3'))
    expect(abfErrors).toHaveLength(2) // one per cron
    expect(abfErrors[0]).toContain('3711')
  })

  it('one copy drifting from the roster is named on its own', async () => {
    const raw = await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    const stale = [
      { groupCodes: ['3037', '8046', '3189'], minSyncedRatio: 0.66, catalystSigma: 2 },
      { groupCodes: ['3231', '3693', '6669', '2356'], minSyncedRatio: 0.75, catalystSigma: 2 },
    ]
    const fresh = [
      { groupCodes: ['3037', '8046', '3189'], minSyncedRatio: 0.66, catalystSigma: 2 },
      { groupCodes: ['3231', '6669', '2356'], minSyncedRatio: 0.66, catalystSigma: 2 },
    ]
    const { errors } = collectParityErrors(raw, fresh, stale)
    // The stale copy is named against the roster...
    expect(errors.filter((e) => e.startsWith('chips-correctness-cron'))).toHaveLength(2)
    // ...the fresh one is not...
    expect(errors.filter((e) => e.startsWith('podcast-cron'))).toEqual([])
    // ...and the two crons no longer match each other either.
    expect(errors.filter((e) => e.includes('兩份不一致'))).not.toEqual([])
  })
})

// --- the gate is a command, and the command has to actually run ---
//
// Everything above tests the comparison functions. None of it notices if the CLI
// entrypoint stops being reachable: the static chain only checks that the command
// string is present in package.json, so a script that exits 0 while printing
// nothing satisfies the whole chain.
describe('a layer that shrank to one stock', () => {
  const singletonRoster = [
    '---',
    'universe_version: 2026-07-27.002',
    '---',
    '',
    '| #   | 代碼 | 名稱 | 來源   | 主導 label | 估值法 | status | event_horizon | 下車訊號 | 加入日 |',
    '| --- | ---- | ---- | ------ | ---------- | ------ | ------ | ------------- | -------- | ------ |',
    '| 1   | 3037 | 欣興 | 創意圖卡 ABF 第3層 | x | P/S | 主攻 | n/a | y | 2026-05-23 |',
    '| 2   | 8046 | 南電 | 創意圖卡 ABF 第3層 | x | P/S | 主攻 | n/a | y | 2026-05-23 |',
    '| 3   | 3189 | 景碩 | 創意圖卡 ABF 第3層 | x | P/S | 主攻 | n/a | y | 2026-05-23 |',
    '| 4   | 3231 | 緯創 | 真重疊 | x | P/S | 主攻 | n/a | y | 2026-05-25 |',
    '',
  ].join('\n')

  // 封測第4層 holds one stock in `singletonRoster`; this is the same roster after a
  // second stock joins it, i.e. the moment the layer becomes a real group.
  const twoMemberRoster = () =>
    singletonRoster.replace(
      '| 4   | 3231 | 緯創 | 真重疊 | x | P/S | 主攻 | n/a | y | 2026-05-25 |',
      [
        '| 4   | 3231 | 緯創 | 真重疊 | x | P/S | 主攻 | n/a | y | 2026-05-25 |',
        '| 5   | 3711 | 日月光投控 | 創意圖卡 封測第4層 | x | PER | 主攻 | n/a | y | 2026-05-23 |',
        '| 6   | 3105 | 穩懋 | 創意圖卡 封測第4層 | x | PER | 主攻 | n/a | y | 2026-05-23 |',
      ].join('\n')
    )

  it('is rejected even when both policies match it exactly', () => {
    // Matching the roster is not enough here: the policy should not exist at all.
    // Accepting it is what lets the last stock downgrade its own anomaly.
    const matching = [
      { groupCodes: ['3037', '8046', '3189'], minSyncedRatio: 0.66, catalystSigma: 2 },
      { groupCodes: ['3231'], minSyncedRatio: 0.66, catalystSigma: 2 },
    ]
    const { errors } = collectParityErrors(singletonRoster, matching, matching)
    expect(errors).toHaveLength(2) // named for each cron
    expect(errors[0]).toContain('3231')
    expect(errors[0]).toContain('不該有 policy')
  })

  // The other half of the same rule: once the policy is gone the configuration is
  // correct. Without this the gate would be permanently red with no way to satisfy
  // it, which is its own kind of broken.
  it('passes once the singleton policy is removed', () => {
    const repaired = [{ groupCodes: ['3037', '8046', '3189'], minSyncedRatio: 0.66, catalystSigma: 2 }]
    const { errors } = collectParityErrors(singletonRoster, repaired, repaired)
    expect(errors).toEqual([])
  })

  // A two-member layer must have SOME legal configuration. Rejecting both 2/2 (as
  // "all members, too strict") and 1/2 (which lets one stock downgrade itself)
  // would leave the gate permanently red with nothing that satisfies it.
  it('a two-member layer is satisfied by requiring both to move', () => {
    const grown = twoMemberRoster()
    const withPairPolicy = [
      { groupCodes: ['3037', '8046', '3189'], minSyncedRatio: 0.66, catalystSigma: 2 },
      { groupCodes: ['3711', '3105'], minSyncedRatio: 0.66, catalystSigma: 2 }, // ceil(.66×2)=2
    ]
    expect(collectParityErrors(grown, withPairPolicy, withPairPolicy).errors).toEqual([])
  })

  it('a two-member layer that only needs one mover is rejected', () => {
    const grown = twoMemberRoster()
    const tooLoose = [
      { groupCodes: ['3037', '8046', '3189'], minSyncedRatio: 0.66, catalystSigma: 2 },
      { groupCodes: ['3711', '3105'], minSyncedRatio: 0.4, catalystSigma: 2 }, // ceil(.4×2)=1
    ]
    const { errors } = collectParityErrors(grown, tooLoose, tooLoose)
    expect(errors).toHaveLength(2) // one per cron
    expect(errors[0]).toContain('只有 2 檔')
    expect(errors[0]).toContain('自我降級')
  })

  it('a layer that grows back to two members needs its policy again', () => {
    // 封測第4層 holds one stock today. If a second joins it becomes a real group,
    // and a policy list frozen at the old shape would silently stop covering it.
    const grown = twoMemberRoster()
    const unchangedOnly = [{ groupCodes: ['3037', '8046', '3189'], minSyncedRatio: 0.66, catalystSigma: 2 }]
    const { errors } = collectParityErrors(grown, unchangedOnly, unchangedOnly)
    expect(errors).toHaveLength(2)
    expect(errors[0]).toContain('packaging_layer4')
  })
})

describe('parity gate as a subprocess', () => {
  const run = (args) =>
    spawnSync('node', [path.join(ROOT, 'scripts/check-roster-policy-parity.mjs'), ...args], {
      encoding: 'utf8',
      cwd: ROOT,
    })

  it('exits 0 and reports what it compared', () => {
    const r = run([])
    expect(r.status).toBe(0)
    // Not just "no error": it has to say which roster groups it derived, so an
    // entrypoint that never executes cannot pass as a clean run.
    expect(r.stdout).toMatch(/roster: .*3037.*8046.*3189.*3231.*6669.*2356/)
    expect(r.stdout).toContain('OK')
  })

  // A gate that reports success on input it did not understand is worse than a
  // missing gate: the chain records a pass for a run that never read what was asked.
  it.each([
    ['an unknown flag', ['--bogus']],
    ['a stray positional', ['/dev/null']],
    ['a repeated flag', ['--universe', 'docs/podcast/tracking-universe.md', '--universe', '/dev/null']],
  ])('refuses to run on %s instead of falling back to the live roster', (_label, args) => {
    const r = run(args)
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('bad arguments')
    // It must not have quietly checked the default roster and called that a pass.
    expect(r.stdout).not.toContain('OK')
  })

  it('exits non-zero and names the group when the roster moves on without the policies', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'parity-cli-'))
    try {
      // A roster where the 真重疊 group has lost a member the policies still carry.
      const fixture = [
        '---',
        'universe_version: 2026-07-27.002',
        '---',
        '',
        '| #   | 代碼 | 名稱 | 來源   | 主導 label | 估值法 | status | event_horizon | 下車訊號 | 加入日 |',
        '| --- | ---- | ---- | ------ | ---------- | ------ | ------ | ------------- | -------- | ------ |',
        '| 1   | 3037 | 欣興 | 創意圖卡 ABF 第3層 | x | P/S | 主攻 | n/a | y | 2026-05-23 |',
        '| 2   | 8046 | 南電 | 創意圖卡 ABF 第3層 | x | P/S | 主攻 | n/a | y | 2026-05-23 |',
        '| 3   | 3189 | 景碩 | 創意圖卡 ABF 第3層 | x | P/S | 主攻 | n/a | y | 2026-05-23 |',
        '| 4   | 3231 | 緯創 | 真重疊 | x | P/S | 主攻 | n/a | y | 2026-05-25 |',
        '| 5   | 6669 | 緯穎 | 真重疊 | x | PER | Watch | n/a | y | 2026-05-25 |',
        '',
      ].join('\n')
      const universePath = path.join(dir, 'tracking-universe.md')
      await writeFile(universePath, fixture, 'utf8')

      const r = run(['--universe', universePath])
      expect(r.status).toBe(1)
      expect(r.stderr).toContain('2356')
      expect(r.stderr).toContain('FAIL')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

// The CLI hands one binding per cron. Today both hold identical values, so passing
// the same one twice looks correct — and would keep looking correct right up until
// the two crons diverge, which is the only moment this gate matters.
describe('parity CLI keeps the two cron bindings distinct', () => {
  // Both directions. Asserting only that the podcast error appears is satisfied by
  // reading the podcast binding twice, which is the mistake in the other direction.
  it.each([
    ['podcast', 'podcast-cron', 'chips-correctness-cron'],
    ['chips', 'chips-correctness-cron', 'podcast-cron'],
  ])('a policy that only the %s cron carries is still compared', async (which, staleLabel, freshLabel) => {
    vi.resetModules()
    const fresh = Object.freeze([
      { groupCodes: ['3037', '8046', '3189'], minSyncedRatio: 0.66, catalystSigma: 2 },
      { groupCodes: ['3231', '6669', '2356'], minSyncedRatio: 0.66, catalystSigma: 2 },
    ])
    const stale = Object.freeze([
      { groupCodes: ['3037', '8046', '3189'], minSyncedRatio: 0.66, catalystSigma: 2 },
      { groupCodes: ['3231', '3693', '6669', '2356'], minSyncedRatio: 0.75, catalystSigma: 2 },
    ])
    vi.doMock('../../scripts/lib/roster-group-policies.mjs', () => ({
      PODCAST_GROUP_POLICIES: which === 'podcast' ? stale : fresh,
      CHIPS_GROUP_POLICIES: which === 'chips' ? stale : fresh,
    }))
    const stderr = []
    const writeSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr.push(String(chunk))
      return true
    })
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      const mod = await import('../../scripts/check-roster-policy-parity.mjs')
      const code = await mod.main([])
      expect(code).toBe(1)
      const text = stderr.join('')
      // Named against the cron that actually drifted, and NOT against the other —
      // reading one binding twice would get one of those two facts wrong.
      const rosterErrors = text.split('\n').filter((line) => line.includes('成員與 roster 不符'))
      expect(rosterErrors.some((line) => line.includes(staleLabel))).toBe(true)
      expect(rosterErrors.some((line) => line.includes(freshLabel))).toBe(false)
      expect(text).toContain('3693')
    } finally {
      writeSpy.mockRestore()
      stdoutSpy.mockRestore()
      vi.doUnmock('../../scripts/lib/roster-group-policies.mjs')
      vi.resetModules()
    }
  })
})
