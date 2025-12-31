// @ts-check
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { planReleaseRetention } from '../../scripts/vm-release-retention.mjs'

const root = '/var/www/app/releases'
const sha = 'a'.repeat(40)
const at = '2026-10-17T06:25:01Z'
/** @param {string} name */
const release = (name) => ({
  path: `${root}/${name}`,
  manifest: { schemaVersion: 1, runId: name, targetSha: sha },
})
/** @param {string} name @param {string} [time] */
const line = (name, time = at) =>
  `${time} runId=${name} sha=${sha} release=${root}/${name} verified=true\n`
/** @param {string[]} [names] */
function snapshot(names = ['z-old', 'b-middle', 'a-new']) {
  return {
    schemaVersion: 1,
    releasesRoot: root,
    keep: 2,
    releases: names.map(release),
    protectedPaths: [],
    history: names.map((name) => line(name)).join(''),
    outcomes: names.map((name) => ({ runId: name, targetSha: sha, outcome: 'succeeded' })),
  }
}

describe('verified release retention snapshot planner', () => {
  it('retains latest distinct successes even when names/UUIDs sort in reverse', () => {
    const plan = planReleaseRetention(snapshot())
    expect(plan.status).toBe('PLANNED')
    expect(plan.verifiedNewestFirst).toEqual([`${root}/a-new`, `${root}/b-middle`, `${root}/z-old`])
    expect(plan.candidates).toEqual([`${root}/z-old`])
    expect(plan.mutationAuthorized).toBe(false)
  })

  it('uses append order for same-second records and clocks moving backwards', () => {
    const input = snapshot()
    input.history = line('z-old', '2026-10-18T00:00:00Z') + line('b-middle') + line('a-new')
    expect(planReleaseRetention(input).candidates).toEqual([`${root}/z-old`])
  })

  it('orders eleven final successes numerically, independently of name and inventory order', () => {
    const names = ['k', 'b', 'h', 'd', 'j', 'a', 'i', 'c', 'g', 'f', 'e']
    const input = snapshot(names)
    input.releases.reverse()
    const plan = planReleaseRetention(input)
    expect(plan.verifiedNewestFirst).toEqual(names.toReversed().map((name) => `${root}/${name}`))
    expect(plan.retained.map((item) => item.path)).toEqual([`${root}/e`, `${root}/f`])
  })

  it('ranks by final success order, not early verified history order', () => {
    const input = snapshot(['early-commit', 'early-finish', 'last'])
    input.outcomes = [input.outcomes[1], input.outcomes[2], input.outcomes[0]]
    expect(planReleaseRetention(input).verifiedNewestFirst).toEqual([
      `${root}/early-commit`,
      `${root}/last`,
      `${root}/early-finish`,
    ])
  })

  it('a verified history append followed by failed-recovered never displaces a true top-N success', () => {
    const input = snapshot(['g1', 'g2', 'g3', 'failed-after-commit'])
    input.keep = 3
    input.protectedPaths = [`${root}/g3`]
    input.outcomes[3].outcome = 'failed-recovered'
    const plan = planReleaseRetention(input)
    expect(plan.status).toBe('PLANNED')
    expect(plan.candidates).toEqual([])
    expect(plan.verifiedNewestFirst).toEqual([`${root}/g3`, `${root}/g2`, `${root}/g1`])
    expect(plan.retained).toContainEqual({
      path: `${root}/failed-after-commit`,
      reasons: ['not-successful'],
    })
  })

  it.each(['failed', 'succeeded-degraded'])(
    'recognizes final outcome %s without confusing verification with completion',
    (outcome) => {
      const input = snapshot()
      input.outcomes[2].outcome = outcome
      expect(planReleaseRetention(input).verifiedNewestFirst).toHaveLength(
        outcome === 'failed' ? 2 : 3
      )
    }
  )

  it.each([null, []])('missing final outcomes withhold a proposal (%s)', (outcomes) => {
    expect(planReleaseRetention({ ...snapshot(), outcomes })).toMatchObject({
      status: 'HELD',
      candidates: [],
    })
  })

  it('HELD withholds otherwise real candidates and explains every retained path', () => {
    const input = snapshot(['old', 'middle', 'new', 'unproven'])
    input.history = line('old') + line('middle') + line('new')
    const plan = planReleaseRetention(input)
    expect(plan.status).toBe('HELD')
    expect(plan.candidates).toEqual([])
    expect(plan.retained).toContainEqual({ path: `${root}/old`, reasons: ['proposal-held'] })
    expect(plan.retained).toHaveLength(4)
  })

  it('known rollback history is unproven evidence rather than malformed input', () => {
    const input = snapshot()
    input.history += `${at} rollback ${root}/z-old\n`
    expect(planReleaseRetention(input)).toMatchObject({
      status: 'HELD',
      warnings: ['non-success-history-line:4'],
      candidates: [],
    })
  })

  it.each(['/var/www/app/current', '/outside/releases/old'])(
    'refuses unresolved/outside protected paths (%s)',
    (pin) => {
      const input = { ...snapshot(), protectedPaths: [pin] }
      expect(planReleaseRetention(input)).toMatchObject({
        status: 'STOP',
        reason: 'protected-path-not-direct-release',
        candidates: [],
      })
    }
  )

  it('accepts a stale direct release pin without requiring its old directory to exist', () => {
    const input = { ...snapshot(), protectedPaths: [`${root}/gone`] }
    expect(planReleaseRetention(input).status).toBe('PLANNED')
  })

  it('does not promote an idempotent retry or count it twice', () => {
    const input = snapshot()
    input.history += line('z-old', '2026-10-19T00:00:00Z')
    expect(planReleaseRetention(input).candidates).toEqual([`${root}/z-old`])
  })

  it('keeps protected old releases in addition to latest N, even above the limit', () => {
    const input = snapshot()
    input.protectedPaths = [`${root}/z-old`]
    const plan = planReleaseRetention(input)
    expect(plan.candidates).toEqual([])
    expect(plan.retained).toEqual([
      { path: `${root}/z-old`, reasons: ['protected'] },
      { path: `${root}/b-middle`, reasons: ['recent-verified'] },
      { path: `${root}/a-new`, reasons: ['recent-verified'] },
    ])
  })

  it('historical successes whose directories were already removed do not consume N', () => {
    const input = snapshot()
    input.history += line('gone')
    expect(planReleaseRetention(input).candidates).toEqual([`${root}/z-old`])
  })

  it('does not infer success from directory mtime or manifest build time', () => {
    const input = snapshot()
    for (const item of input.releases) Object.assign(item, { mtime: Math.random(), builtAt: at })
    expect(planReleaseRetention(input).candidates).toEqual([`${root}/z-old`])
  })

  it.each([0, -1, 1.5, NaN, Infinity, 10000, '2', null])('rejects invalid keep %s', (keep) => {
    const input = { ...snapshot(), keep }
    // @ts-expect-error intentional malformed boundary input
    expect(planReleaseRetention(input)).toMatchObject({ status: 'STOP', candidates: [] })
  })

  it.each([1, 3, 9999])('keeps at least the latest N=%s (all if fewer exist)', (keep) => {
    const input = { ...snapshot(), keep }
    expect(planReleaseRetention(input).candidates).toHaveLength(Math.max(0, 3 - keep))
  })

  it.each([null, ''])('missing/empty history never proposes deletion', (history) => {
    const plan = planReleaseRetention({ ...snapshot(), history })
    expect(plan.candidates).toEqual([])
    expect(plan.retained).toHaveLength(3)
  })

  it('legacy timestamp releases are unproven, even with a legacy history entry', () => {
    const input = snapshot(['20260101000000', 'a-new'])
    input.history = `${at} ${root}/20260101000000\n` + line('a-new')
    expect(planReleaseRetention(input)).toMatchObject({ status: 'HELD', candidates: [] })
  })

  it('a timestamp-named directory can qualify when verified identity matches', () => {
    expect(planReleaseRetention(snapshot(['20260101000000', 'a-new']))).toMatchObject({
      status: 'PLANNED',
      candidates: [],
    })
  })

  it('missing manifest withholds the entire proposal rather than sacrificing rollback depth', () => {
    const input = snapshot()
    // @ts-expect-error explicit unavailable manifest
    input.releases[2].manifest = null
    expect(planReleaseRetention(input)).toMatchObject({ status: 'HELD', candidates: [] })
  })

  it.each([
    (input) => {
      input.history = input.history.trimEnd()
    },
    (input) => {
      input.history += 'garbage\n'
    },
    (input) => {
      input.history += '\n'
    },
    (input) => {
      input.history += line('x').replace('verified=true', 'verified=false')
    },
    (input) => {
      input.history += line('x', '2026-02-30T00:00:00Z')
    },
    (input) => {
      input.history += line('x').replace(`${root}/x`, '/outside/x')
    },
    (input) => {
      input.history += line('z-old').replace(sha, 'b'.repeat(40))
    },
    (input) => {
      input.history += line('x').replace('runId=x', 'runId=z-old')
    },
    (input) => {
      input.history += line('x').replace(`${root}/x`, `${root}/z-old`)
    },
    (input) => {
      input.releases[0].manifest.targetSha = 'b'.repeat(40)
    },
    (input) => {
      input.releases[0].manifest.runId = 'other'
    },
    (input) => {
      input.releases[0].manifest.schemaVersion = 2
    },
    (input) => {
      input.releases.push(input.releases[0])
    },
    (input) => {
      input.releases[0].path = `${root}/../escape`
    },
    (input) => {
      input.releases[0].path = `${root}/nested/child`
    },
    (input) => {
      input.releases[0].path = `${root}/new\nline`
    },
    (input) => {
      input.releases[0].path = `${root}/.copy.partial`
    },
    (input) => {
      input.protectedPaths = [`${root}/current/..`]
    },
    (input) => {
      input.outcomes[0].targetSha = 'b'.repeat(40)
    },
    (input) => {
      input.outcomes[0].outcome = 'pending'
    },
    (input) => {
      input.outcomes.push(input.outcomes[0])
    },
    (input) => {
      input.outcomes.push({ runId: 'bad id', targetSha: 'zz', outcome: 'succeeded' })
    },
    (input) => {
      delete input.outcomes
    },
    (input) => {
      input.history += `2026-02-30T00:00:00Z ${root}/x\n`
    },
    (input) => {
      input.history += `${at} /outside/x\n`
    },
  ])('fails closed on malformed or conflicting evidence %#', (corrupt) => {
    const input = snapshot()
    corrupt(input)
    expect(planReleaseRetention(input)).toMatchObject({
      status: 'STOP',
      mutationAuthorized: false,
      candidates: [],
    })
  })

  it('does not mutate its input', () => {
    const input = snapshot()
    const before = structuredClone(input)
    planReleaseRetention(input)
    expect(input).toEqual(before)
  })

  it('replays the archived live layout honestly: unavailable history/identities holds all five', () => {
    const fixture = JSON.parse(
      readFileSync(path.resolve('tests/fixtures/deploy/retention-live-20261017.json'), 'utf8')
    )
    const plan = planReleaseRetention(fixture.snapshot)
    expect(plan.status).toBe(fixture.expected.status)
    expect(plan.candidates).toEqual(fixture.expected.candidates)
    expect(plan.retained.map((item) => item.path)).toEqual(fixture.expected.retainedPaths)
  })
})

const boxes = []
afterEach(() => {
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true })
})
describe('retention CLI is advisory', () => {
  it.each(['valid', 'held', 'invalid', 'broken-json', 'missing'])(
    'prints structured outcome and never changes its snapshot (%s)',
    (kind) => {
      const box = mkdtempSync(path.join(tmpdir(), 'retention-plan-'))
      boxes.push(box)
      const file = path.join(box, 'snapshot.json')
      const input = snapshot()
      if (kind === 'held') input.history = ''
      if (kind === 'invalid') input.keep = 0
      const content = kind === 'broken-json' ? '{' : JSON.stringify(input)
      if (kind !== 'missing') writeFileSync(file, content)
      const result = spawnSync(process.execPath, ['scripts/vm-release-retention.mjs', file], {
        encoding: 'utf8',
      })
      expect(result.status).toBe(kind === 'valid' ? 0 : kind === 'held' ? 3 : 2)
      expect(JSON.parse(result.stdout).mutationAuthorized).toBe(false)
      expect(readdirSync(box)).toEqual(kind === 'missing' ? [] : ['snapshot.json'])
      if (kind !== 'missing') expect(readFileSync(file, 'utf8')).toBe(content)
    }
  )
})
