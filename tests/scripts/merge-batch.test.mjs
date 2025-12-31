// @ts-check
import { describe, it, expect } from 'vitest'
import {
  BATCH_SIZE,
  executeBatch,
  validateManifest,
  reportBatches,
} from '../../scripts/lib/merge-batch-state.mjs'
import { evaluateRequiredCheckInventory } from '../../scripts/merge-pr.mjs'
import { evaluateAuthorizedScope } from '../../scripts/check-pr-scope.mjs'

const A = 'a'.repeat(40),
  B = 'b'.repeat(40),
  H = 'c'.repeat(40),
  M = 'd'.repeat(40),
  T = 'e'.repeat(40)
const POLICY = 'f'.repeat(64)
const required = [
  { context: 'verify-local', integrationId: 15368 },
  { context: 'pr-scope', integrationId: 15368 },
]
function ci(head, conclusion = 'success', app = 15368) {
  const runs = required.map(({ context }, i) => ({
    id: i + 1,
    name: context,
    status: 'completed',
    conclusion,
    started_at: '2026-10-13T00:00:00Z',
    completed_at: '2026-10-13T00:01:00Z',
    app: { id: app },
  }))
  return {
    ...evaluateRequiredCheckInventory(head, required, runs, []),
    head,
    policyDigest: POLICY,
    pending: false,
  }
}
function fixture() {
  const manifest = {
    repo: 'qw2811569/portfolio-dashboard',
    batch: 'fixture',
    members: [
      { pr: 11, head: A, reviewEvidence: '/fixture/review-a.md' },
      { pr: 12, head: B, reviewEvidence: '/fixture/review-b.md' },
    ],
    integrationReview: { head: H, path: '/fixture/review-h.md', policyDigest: POLICY },
  }
  let saved = null,
    currentMain = M,
    time = 0,
    pr = null
  const members = {
    11: { state: 'OPEN', headRefOid: A, baseRefName: 'main' },
    12: { state: 'OPEN', headRefOid: B, baseRefName: 'main' },
  }
  const mutations = [],
    notes = new Set()
  const io = {
    now: () => time,
    main: () => currentMain,
    policy: () => POLICY,
    save: (s) => {
      saved = structuredClone(s)
    },
    evidence: () => POLICY,
    member: (n) => structuredClone(members[n]),
    scope: () => ['src/a.js'],
    ci: (head) => ci(head),
    assemble: () => ({ head: H, tree: T, branch: 'batch/fixture', body: 'exact body' }),
    create: () => {
      mutations.push('create')
      pr = { number: 42, headRefOid: H, baseRefName: 'main', body: 'exact body', state: 'OPEN' }
    },
    integration: () => pr && structuredClone(pr),
    mergeable: () => true,
    admitMerge: () => () => {},
    merge: () => {
      mutations.push('merge')
      pr.state = 'MERGED'
      pr.mergeCommit = { oid: '9'.repeat(40) }
    },
    readMain: () => ({ tree: T, mergeTree: T, parent: M }),
    close: (n) => {
      mutations.push(`close-${n}`)
      members[n].state = 'CLOSED'
    },
    comment: (n, body) => {
      mutations.push(`comment-${n}`)
      notes.add(`${n}:${body}`)
    },
    hasComment: (n, body) => notes.has(`${n}:${body}`),
  }
  return {
    manifest,
    io,
    mutations,
    members,
    state: () => saved,
    main: (v) => {
      currentMain = v
    },
    time: (v) => {
      time = v
    },
    pr: () => pr,
  }
}
const run = (f) => executeBatch(f.manifest, f.state(), f.io)
function waiting(f) {
  f.manifest.integrationReview = undefined
  expect(run(f).code).toBe(3)
}

describe('small batch coordinator hostile oracles', () => {
  it('only two members are allowed', () => {
    const f = fixture()
    expect(BATCH_SIZE).toBe(2)
    f.manifest.members.push({ pr: 13, head: H, reviewEvidence: '/fixture/review' })
    expect(() => validateManifest(f.manifest)).toThrow('exactly 2')
  })
  it.each(['require', 'integrationReview', 'relativeEvidence', 'batch'])(
    'rejects malformed manifest %s before any operation',
    (kind) => {
      const f = fixture()
      if (kind === 'batch') delete f.manifest.batch
      if (kind === 'require') f.manifest.require = 'test'
      if (kind === 'integrationReview')
        f.manifest.integrationReview = { head: H, path: '/review', policyDigest: 'short' }
      if (kind === 'relativeEvidence') f.manifest.members[0].reviewEvidence = 'relative.md'
      expect(() => run(f)).toThrow()
      expect(f.mutations).toEqual([])
    }
  )
  it('delivers only after tree readback, preserves heads and resumes done without mutations', () => {
    const f = fixture()
    const read = f.io.readMain
    f.io.readMain = () => {
      expect(f.mutations).toEqual(['create', 'merge'])
      return read()
    }
    expect(run(f).code).toBe(0)
    expect(f.state().members.map((m) => m.head)).toEqual([A, B])
    const before = [...f.mutations]
    expect(run(f).code).toBe(0)
    expect(f.mutations).toEqual(before)
  })
  it('admission refusal precedes durable merge-intent and a later admission can merge', () => {
    const f = fixture()
    f.io.admitMerge = (pr, head) => {
      expect([pr, head]).toEqual([42, H])
      expect(['waiting', 'ready']).toContain(f.state().phase)
      throw Error('safety BLOCKED')
    }
    expect(() => run(f)).toThrow('safety BLOCKED')
    expect(['waiting', 'ready']).toContain(f.state().phase)
    expect(f.mutations).toEqual(['create'])
    let releases = 0
    f.io.admitMerge = () => () => {
      releases++
    }
    expect(run(f).code).toBe(0)
    expect(f.mutations.filter((x) => x === 'merge')).toHaveLength(1)
    expect(releases).toBe(1)
  })
  it('engine releases admission lease when merge readback throws', () => {
    const f = fixture()
    let releases = 0
    f.io.admitMerge = () => () => {
      releases++
    }
    f.io.merge = () => {
      throw Error('lost transport')
    }
    expect(() => run(f)).toThrow('lost transport')
    expect(f.state().phase).toBe('merge-intent')
    expect(releases).toBe(1)
  })
  it('member head changed stops before create', () => {
    const f = fixture()
    f.members[11].headRefOid = H
    expect(() => run(f)).toThrow('member head')
    expect(f.mutations).toEqual([])
  })
  it('member CI non-success stops before assembly and create', () => {
    const f = fixture()
    f.io.ci = (head) => ci(head, 'failure')
    expect(() => run(f)).toThrow('member CI')
    expect(f.mutations).toEqual([])
  })
  it.each(['skipped', 'cancelled', 'timed_out', 'failure', 'neutral', 'action_required', 'stale'])(
    'integration CI %s prevents merge',
    (bad) => {
      const f = fixture()
      f.io.ci = (head) => ci(head, head === H ? bad : 'success')
      expect(() => run(f)).toThrow('integration CI')
      expect(f.mutations).toEqual(['create'])
    }
  )
  it('same-name wrong App cannot supply success', () => {
    const f = fixture()
    f.io.ci = (head) => ci(head, 'success', 999)
    expect(() => run(f)).toThrow('expected app')
    expect(f.mutations).toEqual([])
  })
  it('integration wrong SHA prevents merge', () => {
    const f = fixture()
    waiting(f)
    f.pr().headRefOid = A
    expect(() => run(f)).toThrow('wrong SHA')
    expect(f.mutations).toEqual(['create'])
  })
  it('main advances while waiting CI stops without merge or second PR', () => {
    const f = fixture()
    waiting(f)
    f.main(A)
    expect(() => run(f)).toThrow('main advanced')
    expect(f.mutations).toEqual(['create'])
  })
  it('member changes while waiting stops', () => {
    const f = fixture()
    waiting(f)
    f.members[11].headRefOid = H
    expect(() => run(f)).toThrow('member head')
    expect(f.mutations).toEqual(['create'])
  })
  it('post-merge tree mismatch forbids closing members', () => {
    const f = fixture()
    f.io.readMain = () => ({ tree: A, mergeTree: T, parent: M })
    expect(() => run(f)).toThrow('tree/base mismatch')
    expect(f.mutations).toEqual(['create', 'merge'])
  })
  it('merge parent mismatch catches last-moment base race even if tree same', () => {
    const f = fixture()
    f.io.readMain = () => ({ tree: T, mergeTree: T, parent: A })
    expect(() => run(f)).toThrow('tree/base')
    expect(f.mutations).toEqual(['create', 'merge'])
  })
  it('unknown merge never resends, even on resume', () => {
    const f = fixture()
    f.io.merge = () => f.mutations.push('merge')
    expect(() => run(f)).toThrow('merge result unknown')
    expect(() => run(f)).toThrow('merge result unknown')
    expect(f.mutations).toEqual(['create', 'merge'])
  })
  it('resume does not open second integration PR', () => {
    const f = fixture()
    waiting(f)
    expect(run(f).code).toBe(3)
    expect(f.mutations).toEqual(['create'])
  })
  it('create result unknown resumes read-only', () => {
    const f = fixture()
    f.io.create = () => f.mutations.push('create')
    expect(() => run(f)).toThrow('create result unknown')
    expect(() => run(f)).toThrow('create result unknown')
    expect(f.mutations).toEqual(['create'])
  })
  it('unknown close never resends and leaves partial completion', () => {
    const f = fixture()
    f.io.close = (n) => f.mutations.push(`close-${n}`)
    expect(() => run(f)).toThrow('close result unknown')
    expect(() => run(f)).toThrow('close result unknown')
    expect(f.mutations.filter((x) => x.startsWith('close'))).toEqual(['close-11'])
    expect(f.state().phase).toBe('verified')
  })
  it('unknown comment never resends', () => {
    const f = fixture()
    f.io.comment = (n) => f.mutations.push(`comment-${n}`)
    expect(() => run(f)).toThrow('comment result unknown')
    expect(() => run(f)).toThrow('comment result unknown')
    expect(f.mutations.filter((x) => x.startsWith('comment'))).toEqual(['comment-11'])
  })
  it('wait limit is durable and only suggests single path', () => {
    const f = fixture()
    waiting(f)
    f.time(2 * 60 * 60 * 1000)
    expect(run(f).code).toBe(3)
    expect(f.state().notice).toContain('no automatic')
    expect(f.mutations).toEqual(['create'])
    expect(f.state().startedAt).toBe(0)
  })
  it('review wrong head or changed policy stops', () => {
    const f = fixture()
    f.manifest.integrationReview.head = A
    expect(() => run(f)).toThrow('review wrong SHA')
    expect(f.mutations).toEqual(['create'])
  })
  it('CI rerun pending clears the previous review action before done', () => {
    const f = fixture()
    waiting(f)
    expect(f.state().notice).toMatch(/^action:/)
    f.manifest.integrationReview = { head: H, path: '/fixture/review-h.md', policyDigest: POLICY }
    f.io.ci = (head) => ({ ...ci(head), pending: head === H })
    expect(run(f).code).toBe(3)
    expect(f.state().notice).toBeUndefined()
    expect(reportBatches([f.state()]).humanActionPending).toBe(0)
    expect(f.mutations).toEqual(['create'])
  })
  it('integration verdict cannot use a different policy than its recorded digest', () => {
    const f = fixture()
    f.io.ci = (head) => ({ ...ci(head), policyDigest: head === H ? '0'.repeat(64) : POLICY })
    expect(() => run(f)).toThrow('integration CI policy changed')
    expect(f.mutations).toEqual(['create'])
  })
  it('changed integration body prevents merge', () => {
    const f = fixture()
    waiting(f)
    f.pr().body = 'edited'
    expect(() => run(f)).toThrow('scope/body changed')
  })
  it('closing rejects new member content after merge', () => {
    const f = fixture()
    const merge = f.io.merge
    f.io.merge = () => {
      merge()
      f.members[12].headRefOid = H
    }
    expect(() => run(f)).toThrow('member changed after merge')
    expect(f.mutations).not.toContain('close-12')
  })
})

function ledgerBody() {
  const ledger = {
    version: 1,
    repo: 'qw2811569/portfolio-dashboard',
    batch: 'fixture',
    base: M,
    head: H,
    tree: T,
    policyDigest: POLICY,
    members: [
      {
        pr: 11,
        head: A,
        reviewEvidence: 'review-a',
        reviewDigest: POLICY,
        patchDigest: POLICY,
        scope: ['src/a.js', 'src/cancelled.js'],
      },
      {
        pr: 12,
        head: B,
        reviewEvidence: 'review-b',
        reviewDigest: POLICY,
        patchDigest: POLICY,
        scope: ['src/b.js'],
      },
    ],
    actualScope: ['src/a.js', 'src/b.js'],
    conflictResolution: 'none; conflict stops batch',
  }
  return {
    ledger,
    render: () =>
      `\`\`\`jcv-batch-ledger\n${JSON.stringify(ledger)}\n\`\`\`\n\n## Authorized scope\n- \`src/a.js\`\n- \`src/b.js\`\n- \`src/cancelled.js\`\n`,
  }
}
describe('batch scope ledger', () => {
  it('accepts conservative union including cancelled member path', () => {
    const f = ledgerBody()
    const r = evaluateAuthorizedScope({ body: f.render(), touchedFiles: ['src/a.js', 'src/b.js'] })
    expect(r.unusedDeclarations).toEqual([])
    expect(r.uncoveredFiles).toEqual([])
  })
  it('rejects ledger hiding an actual file', () => {
    const f = ledgerBody()
    expect(() =>
      evaluateAuthorizedScope({
        body: f.render(),
        touchedFiles: ['src/a.js', 'src/b.js', 'src/hidden.js'],
      })
    ).toThrow('actual scope')
  })
  it('rejects a scope beyond the ledger union', () => {
    const f = ledgerBody()
    expect(() =>
      evaluateAuthorizedScope({
        body: f.render() + '- `src/extra.js`\n',
        touchedFiles: ['src/a.js', 'src/b.js'],
      })
    ).toThrow('member union')
  })
  it('rejects malformed or ambiguous ledgers', () => {
    const f = ledgerBody()
    expect(() =>
      evaluateAuthorizedScope({ body: f.render() + f.render(), touchedFiles: [] })
    ).toThrow()
    f.ledger.members[0].head = 'short'
    expect(() => evaluateAuthorizedScope({ body: f.render(), touchedFiles: [] })).toThrow(
      'Invalid batch'
    )
  })
})

describe('receipt report', () => {
  it('counts delivered PRs separately from batch and captured full checks', () => {
    const f = fixture()
    waiting(f)
    f.manifest.integrationReview = { head: H, path: '/fixture/review-h.md', policyDigest: POLICY }
    run(f)
    const r = reportBatches([f.state()])
    expect(r.humanActionPending).toBe(0)
    expect(f.state().notice).toBeUndefined()
    expect(r.completedBatches).toBe(1)
    expect(r.deliveredMemberPRs).toBe(2)
    expect(r.observedFullCheckRuns).toEqual({ member: 2, integration: 1 })
    expect(r.limits).toContain('queue time before registration and unobserved reruns are unknown')
  })
})

describe('R2 batch admission boundaries', () => {
  it('rechecks main after a contended admission before persisting merge intent', () => {
    const f = fixture()
    let released = 0
    f.io.admitMerge = () => {
      f.main('1'.repeat(40))
      return () => released++
    }
    expect(() => run(f)).toThrow(/main advanced/)
    expect(f.mutations).not.toContain('merge')
    expect(f.state().phase).not.toBe('merge-intent')
    expect(released).toBe(1)
  })
  it('releases the main mutation lease before closing delivered members', () => {
    const f = fixture()
    let held = false,
      releases = 0
    f.io.admitMerge = () => {
      held = true
      return () => {
        held = false
        releases++
      }
    }
    const close = f.io.close
    f.io.close = (n) => {
      expect(held).toBe(false)
      close(n)
    }
    expect(run(f).code).toBe(0)
    expect(releases).toBe(1)
  })
})
