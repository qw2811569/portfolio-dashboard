// @ts-check
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  evaluate,
  discoverySurfaceFor,
  normalizeTarget,
  isKnownAgent,
  loadReceiptDir,
  AGENT_PROVIDER,
  DISCOVERY_SURFACES,
} from '../../scripts/pre-delete-check.mjs'

/**
 * Calibration first: every "must fail" case is a real incident from
 * `docs/decisions/2026-08-08-destructive-verdicts-and-verifier-environments.md`,
 * not an invented shape. A gate that only rejects synthetic input has no
 * evidence it would have caught the thing it was written for.
 *
 * The CLI is exercised by spawning it against throwaway git repos rather than by
 * importing `main()`. An adversarial review of the first cut mutated the gate to
 * exit 0 on every violation and the suite stayed 19/19 green: nothing observed
 * the process, so exit codes, argument parsing, the `--from-git` branch and the
 * git invocation itself were entirely unwitnessed. Those are the parts CI runs.
 */

// vitest rewrites import.meta.url to a non-file scheme, so resolve from cwd
// (vitest runs from the repo root) rather than from the module URL.
const GATE = resolve(process.cwd(), 'scripts/pre-delete-check.mjs')

const P9_TARGETS = [
  '.agents/skills/sector-deep-dive/SKILL.md',
  '.agents/skills/dispatch-agents/SKILL.md',
]

/** @param {Record<string, unknown>} extra */
function goodReceipt(extra = {}) {
  return { executor: 'codex', cross_model_review: { reviewer: 'qwen', verdict: 'approve' }, ...extra }
}

describe('door 1 — cross-model review', () => {
  it('P9 誤判: a delete receipt with no cross_model_review fails closed', () => {
    const { violations } = evaluate({ executor: 'codex' }, P9_TARGETS)
    expect(violations.some((v) => v.includes('缺 `cross_model_review` 欄'))).toBe(true)
  })

  it('矽晶圓: same-agent correction round (P11 → P11b) is not a review', () => {
    const { violations } = evaluate(
      { executor: 'codex', cross_model_review: { reviewer: 'codex', verdict: 'approve', round: 'P11b' } },
      ['docs/research/wafer/model.xlsx']
    )
    expect(violations.some((v) => v.includes('同模型修正輪不算複審'))).toBe(true)
  })

  it('rejects a same-provider pair whose agent NAMES differ', () => {
    // Every real agent today maps to its own provider, so an earlier version of
    // this test fell back to comparing an agent with itself and asserted nothing
    // about providers at all: swapping the provider comparison for a plain
    // agent-name comparison left the whole suite green. Injecting a map with two
    // names on one provider makes the rule testable for what it actually claims.
    const twoNamesOneProvider = { alpha: 'anthropic', beta: 'anthropic', codex: 'openai' }
    const { violations } = evaluate(
      { executor: 'alpha', cross_model_review: { reviewer: 'beta', verdict: 'approve' } },
      ['src/x.js'],
      undefined,
      twoNamesOneProvider
    )
    expect(violations.some((v) => v.includes('同模型修正輪不算複審'))).toBe(true)
  })

  it('accepts two different names when their providers differ', () => {
    const map = { alpha: 'anthropic', beta: 'anthropic', codex: 'openai' }
    const { violations } = evaluate(
      { executor: 'alpha', cross_model_review: { reviewer: 'codex', verdict: 'approve' } },
      ['src/x.js'],
      undefined,
      map
    )
    expect(violations).toEqual([])
  })

  it('accepts a genuine cross-provider review', () => {
    expect(evaluate(goodReceipt(), ['src/x.js']).violations).toEqual([])
  })

  it('a BLOCK verdict stops the deletion', () => {
    const { violations } = evaluate(
      { executor: 'codex', cross_model_review: { reviewer: 'claude', verdict: 'block' } },
      ['src/x.js']
    )
    expect(violations.some((v) => v.includes('BLOCK'))).toBe(true)
  })

  it('verdict matching is case- and whitespace-tolerant, and that tolerance is pinned', () => {
    // Pinned deliberately: dropping the /i flag or the .trim() left the suite
    // green in an adversarial mutation round, so the tolerance was undefined
    // behaviour that happened to work.
    expect(evaluate({ executor: 'codex', cross_model_review: { reviewer: 'qwen', verdict: '  APPROVE  ' } }, ['src/x.js']).violations).toEqual([])
    expect(
      evaluate({ executor: 'codex', cross_model_review: { reviewer: 'qwen', verdict: 'BLOCK' } }, ['src/x.js']).violations.some((v) => v.includes('BLOCK'))
    ).toBe(true)
  })

  it('a missing verdict is not treated as approval', () => {
    const { violations } = evaluate({ executor: 'codex', cross_model_review: { reviewer: 'claude' } }, ['src/x.js'])
    expect(violations.some((v) => v.includes('缺 `verdict`'))).toBe(true)
  })

  it('an unparseable verdict fails rather than passing through', () => {
    const { violations } = evaluate(
      { executor: 'codex', cross_model_review: { reviewer: 'claude', verdict: 'LGTM 👍' } },
      ['src/x.js']
    )
    expect(violations.some((v) => v.includes('verdict 無法解析'))).toBe(true)
  })

  it('a non-string verdict reports a violation instead of throwing', () => {
    // `review.verdict.trim()` threw a TypeError on `true`. It still failed
    // closed, but the operator got a stack trace instead of the reason.
    for (const bad of [true, 42, ['approve'], { v: 'approve' }]) {
      const { violations } = evaluate(
        // @ts-expect-error deliberately wrong type
        { executor: 'codex', cross_model_review: { reviewer: 'qwen', verdict: bad } },
        ['src/x.js']
      )
      expect(violations.some((v) => v.includes('必須是字串'))).toBe(true)
    }
  })

  it('a missing executor fails: without it the provider comparison is meaningless', () => {
    const { violations } = evaluate({ cross_model_review: { reviewer: 'qwen', verdict: 'approve' } }, ['src/x.js'])
    expect(violations.some((v) => v.includes('缺 `executor`'))).toBe(true)
  })

  it('an unknown agent name fails instead of silently having no provider', () => {
    const { violations } = evaluate(
      { executor: 'some-new-cli', cross_model_review: { reviewer: 'qwen', verdict: 'approve' } },
      ['src/x.js']
    )
    expect(violations.some((v) => v.includes('未知 agent'))).toBe(true)
  })

  it('an unknown REVIEWER fails too', () => {
    // Unpinned in the first cut: removing this branch left the suite green.
    const { violations } = evaluate(
      { executor: 'codex', cross_model_review: { reviewer: 'some-new-cli', verdict: 'approve' } },
      ['src/x.js']
    )
    expect(violations.some((v) => v.includes('未知 agent'))).toBe(true)
  })

  it('inherited Object.prototype keys are not agents', () => {
    // Membership was tested with `!AGENT_PROVIDER[x]`, so `constructor`,
    // `toString` and friends were truthy and sailed through as known agents —
    // and then compared as two different inherited functions, which are never
    // equal, so door 1 opened.
    expect(isKnownAgent('constructor')).toBe(false)
    expect(isKnownAgent('toString')).toBe(false)
    const { violations } = evaluate(
      { executor: 'constructor', cross_model_review: { reviewer: 'toString', verdict: 'approve' } },
      ['src/x.js']
    )
    expect(violations.some((v) => v.includes('未知 agent'))).toBe(true)
  })
})

describe('door 2 — discovery smoke', () => {
  it('a discovery-surface target with no smoke evidence fails', () => {
    const { violations } = evaluate(goodReceipt(), P9_TARGETS)
    expect(violations).toHaveLength(2)
    expect(violations[0]).toContain('位於 discovery surface')
  })

  it('the failure names the blind consumer, not just the rule', () => {
    // The 2026-08-08 loss happened because "grep found no references" read as
    // "unused". The message has to say WHY grep is blind there, or the next
    // reader repeats the inference.
    const { violations } = evaluate(goodReceipt(), ['.agents/skills/x/SKILL.md'])
    expect(violations[0]).toContain('Codex 靠列舉這個目錄')
    expect(violations[0]).toContain('reference grep 在這裡回 0 不代表沒人用')
  })

  it('smoke evidence opens the door', () => {
    const { violations, notes } = evaluate(
      goodReceipt({ discovery_smoke: { '.agents/skills/x/SKILL.md': 'codex skill list 實跑輸出不含 x' } }),
      ['.agents/skills/x/SKILL.md']
    )
    expect(violations).toEqual([])
    expect(notes[0]).toContain('codex skill list')
  })

  it('whitespace-only evidence does not count', () => {
    const { violations } = evaluate(
      goodReceipt({ discovery_smoke: { '.agents/skills/x/SKILL.md': '   ' } }),
      ['.agents/skills/x/SKILL.md']
    )
    expect(violations).toHaveLength(1)
  })

  it('evidence is matched after normalization on BOTH sides', () => {
    // The surface was matched on a normalized path but the evidence looked up
    // under the raw string, so a receipt keyed by canonical path failed the
    // moment the caller passed a './'-prefixed target.
    const { violations } = evaluate(
      goodReceipt({ discovery_smoke: { '.agents/skills/x/SKILL.md': 'real output' } }),
      ['./.agents/skills/x/SKILL.md']
    )
    expect(violations).toEqual([])
  })

  it('non-string evidence does not satisfy door 2', () => {
    // true / 42 / {} all stringify to something non-blank.
    for (const bad of [true, 42, {}, ['output']]) {
      const { violations } = evaluate(
        // @ts-expect-error deliberately wrong type
        goodReceipt({ discovery_smoke: { '.agents/skills/x/SKILL.md': bad } }),
        ['.agents/skills/x/SKILL.md']
      )
      expect(violations).toHaveLength(1)
    }
  })

  it('evidence is bound to its own target, not to any target', () => {
    // Replacing the exact lookup with `Object.values(smoke)[0]` left the suite
    // green: one piece of evidence could stand in for a different file.
    const { violations } = evaluate(
      goodReceipt({ discovery_smoke: { '.agents/skills/OTHER/SKILL.md': 'real output' } }),
      ['.agents/skills/x/SKILL.md']
    )
    expect(violations).toHaveLength(1)
  })

  it('does NOT fire on ordinary source files — a false alarm would kill the gate', () => {
    const { violations } = evaluate(
      { executor: 'claude', cross_model_review: { reviewer: 'codex', verdict: 'approve' } },
      ['src/components/OldWidget.jsx', 'api/_lib/legacy.js', 'scripts/dead-runner.mjs']
    )
    expect(violations).toEqual([])
  })
})

describe('path normalization', () => {
  it('collapses ./, //, and trailing slashes', () => {
    expect(normalizeTarget('./.claude/skills//a/')).toBe('.claude/skills/a')
    expect(normalizeTarget('.agents/skills/./x/SKILL.md')).toBe('.agents/skills/x/SKILL.md')
  })

  it('resolves .. segments', () => {
    expect(normalizeTarget('.agents/skills/foo/../bar/SKILL.md')).toBe('.agents/skills/bar/SKILL.md')
    // Traversal that leaves the surface must LEAVE it, not be silently clamped.
    expect(normalizeTarget('.agents/skills/../../elsewhere/x.md')).toBe('elsewhere/x.md')
    expect(discoverySurfaceFor('.agents/skills/../../elsewhere/x.md')).toBeNull()
  })

  it('normalizes windows separators', () => {
    expect(discoverySurfaceFor('.agents\\skills\\a\\SKILL.md')?.prefix).toBe('.agents/skills/')
  })

  it('matches case-insensitively — macOS treats .Agents and .agents as one directory', () => {
    expect(discoverySurfaceFor('.Agents/skills/x/SKILL.md')?.prefix).toBe('.agents/skills/')
    expect(discoverySurfaceFor('.CLAUDE/Skills/x/SKILL.md')?.prefix).toBe('.claude/skills/')
  })

  it('the surface directory itself is on its own surface', () => {
    // `'deploy'.startsWith('deploy/')` is false, so expressing the deletion as
    // the directory rather than its files cleared the gate entirely.
    for (const s of DISCOVERY_SURFACES) {
      const dir = s.prefix.replace(/\/$/, '')
      expect(discoverySurfaceFor(dir)?.prefix).toBe(s.prefix)
    }
  })

  it('relativizes absolute paths against the root', () => {
    expect(discoverySurfaceFor('/repo/.agents/skills/x/SKILL.md', '/repo')?.prefix).toBe('.agents/skills/')
    expect(discoverySurfaceFor('/elsewhere/.agents/skills/x', '/repo')).toBeNull()
  })

  it('returns null off-surface and on empty input', () => {
    expect(discoverySurfaceFor('src/app.jsx')).toBeNull()
    expect(discoverySurfaceFor('')).toBeNull()
    expect(normalizeTarget('')).toBe('')
  })
})

describe('DISCOVERY_SURFACES membership', () => {
  /**
   * Each entry is pinned individually. In an adversarial round, deleting the
   * `docs/decisions/`, `docs/audits/` or `deploy/` entry left the suite green —
   * only the two skills prefixes were ever touched by a test, so three of five
   * surfaces could vanish silently.
   */
  const EXPECTED = [
    '.claude/skills/',
    '.agents/skills/',
    '.github/workflows/',
    '.husky/',
    'docs/decisions/',
    'docs/audits/',
    'deploy/',
  ]

  it('holds exactly the expected prefixes', () => {
    expect(DISCOVERY_SURFACES.map((s) => s.prefix).sort()).toEqual([...EXPECTED].sort())
  })

  for (const prefix of EXPECTED) {
    it(`matches a file under ${prefix}`, () => {
      expect(discoverySurfaceFor(`${prefix}some/file.md`)?.prefix).toBe(prefix)
    })
  }

  it('tests/ is deliberately excluded', () => {
    // Test deletions are the one category here with real history (10 of 3629
    // commits) and their risk is lost coverage, visible in review.
    expect(discoverySurfaceFor('tests/scripts/foo.test.mjs')).toBeNull()
  })

  it('every surface entry explains why grep is blind there', () => {
    for (const s of DISCOVERY_SURFACES) expect(s.why.length).toBeGreaterThan(20)
  })
})

describe('AGENT_PROVIDER vs model-handoff-contract', () => {
  /**
   * The contract module holds the same mapping for the consensus-round identity
   * floor. The maps are NOT identical — this gate also knows `gemini`, because a
   * deletion can be reviewed by an agent that never sits a consensus round. The
   * first cut's comment claimed "the two maps agree", which was an overclaim on
   * two counts: the assertion was one-directional, and it silently passed when
   * the untracked contract file was absent.
   */
  const CONTRACT = resolve(process.cwd(), 'scripts/lib/model-handoff-contract.mjs')

  it('pins the intentional extra so it cannot be mistaken for drift', () => {
    expect(AGENT_PROVIDER.gemini).toBe('google')
  })

  it('agrees with the contract on every SHARED agent', () => {
    if (!existsSync(CONTRACT)) return
    const block = readFileSync(CONTRACT, 'utf8').match(/AGENT_PROVIDER\s*=\s*Object\.freeze\(\{([\s\S]*?)\}\)/)
    if (!block) return
    const theirs = Object.fromEntries([...block[1].matchAll(/(\w+)\s*:\s*'([^']+)'/g)].map((m) => [m[1], m[2]]))
    expect(Object.keys(theirs).length).toBeGreaterThan(0)
    for (const [agent, provider] of Object.entries(theirs)) {
      expect(AGENT_PROVIDER[agent]).toBe(provider)
    }
    // Reverse direction, minus the documented extras.
    const extras = Object.keys(AGENT_PROVIDER).filter((a) => !(a in theirs))
    expect(extras).toEqual(['gemini'])
  })
})

describe('CLI — spawned as a process, so exit codes are actually observed', () => {
  let root = ''

  /** @param {string[]} args @returns {{code: number, out: string}} */
  function run(args) {
    try {
      const out = execFileSync('node', [GATE, ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      return { code: 0, out }
    } catch (err) {
      const e = /** @type {{status?: number, stdout?: string, stderr?: string}} */ (err)
      return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
    }
  }

  /** @param {string} p @param {string} body */
  function write(p, body) {
    const full = join(root, p)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, body)
  }

  /** @param {string[]} args */
  function git(args) {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pre-delete-cli-'))
    git(['init', '-q'])
    git(['config', 'user.email', 't@t'])
    git(['config', 'user.name', 't'])
    write('.agents/skills/demo/SKILL.md', 'name: demo\ndescription: a b c\nbody\n')
    write('src/app.js', 'export const a = 1\n')
    git(['add', '-A'])
    git(['commit', '-qm', 'base'])
    git(['branch', 'base'])
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('exits 0 and says so when nothing was deleted', () => {
    const r = run(['--from-git', 'base'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('0 個刪除目標')
  })

  it('exits 0 without a receipt when only off-surface files are deleted', () => {
    git(['rm', '-q', 'src/app.js'])
    git(['commit', '-qm', 'drop src'])
    const r = run(['--from-git', 'base'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('無需 receipt')
  })

  it('exits 1 when a surface file is deleted with no receipt', () => {
    git(['rm', '-q', '.agents/skills/demo/SKILL.md'])
    git(['commit', '-qm', 'drop skill'])
    const r = run(['--from-git', 'base'])
    expect(r.code).toBe(1)
    expect(r.out).toContain('.agents/skills/demo/SKILL.md')
  })

  it('P0 — a skill MOVED off the glob surface is caught, not hidden as a rename', () => {
    // git's default rename detection reports this as R, so `--diff-filter=D`
    // returned nothing and the gate saw "0 個刪除目標". That is exactly the P9
    // shape: the file Codex enumerates is gone from the surface.
    git(['mv', '.agents/skills/demo/SKILL.md', 'src/archived-skill.md'])
    git(['commit', '-qm', 'archive skill'])

    const withRenames = execFileSync('git', ['diff', '--diff-filter=D', '--name-only', 'base...HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    expect(withRenames).toBe('') // proves the blindness is real, not hypothetical

    const r = run(['--from-git', 'base'])
    expect(r.code).toBe(1)
    expect(r.out).toContain('.agents/skills/demo/SKILL.md')
  })

  it('a committed receipt in the receipt dir turns CI green', () => {
    // Without a receipt path reachable from CI, a surface deletion was a
    // permanent red with no achievable pass state — the only way out was to
    // route around the gate.
    git(['rm', '-q', '.agents/skills/demo/SKILL.md'])
    write('.receipts/pre-delete/drop-demo.json', JSON.stringify({
      executor: 'claude',
      cross_model_review: { reviewer: 'codex', verdict: 'approve' },
      discovery_smoke: { '.agents/skills/demo/SKILL.md': 'codex skill list 實跑輸出不含 demo' },
    }))
    git(['add', '-A'])
    git(['commit', '-qm', 'drop skill with receipt'])
    const r = run(['--from-git', 'base'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('跨模型複審 receipt')
  })

  it('a same-provider receipt does NOT turn CI green', () => {
    git(['rm', '-q', '.agents/skills/demo/SKILL.md'])
    write('.receipts/pre-delete/drop-demo.json', JSON.stringify({
      executor: 'claude',
      cross_model_review: { reviewer: 'claude', verdict: 'approve' },
      discovery_smoke: { '.agents/skills/demo/SKILL.md': 'output' },
    }))
    git(['add', '-A'])
    git(['commit', '-qm', 'drop skill with bad receipt'])
    const r = run(['--from-git', 'base'])
    expect(r.code).toBe(1)
    expect(r.out).toContain('同模型修正輪不算複審')
  })

  it('uses three-dot range semantics — a file added on base is not your deletion', () => {
    // `base..HEAD` compares the two tips, so anything base gained after the fork
    // point shows up as missing from HEAD and is reported as a deletion. On a
    // surface path that is a false red for work the PR never touched. The
    // three-dot form diffs from the merge base, which is the PR's actual change.
    git(['checkout', '-q', '-b', 'feature'])
    write('src/app.js', 'export const a = 2\n')
    git(['add', '-A'])
    git(['commit', '-qm', 'edit src on feature'])

    git(['checkout', '-q', 'base'])
    write('.agents/skills/added-later/SKILL.md', 'name: added-later\n')
    git(['add', '-A'])
    git(['commit', '-qm', 'someone else adds a skill on base'])

    git(['checkout', '-q', 'feature'])
    const r = run(['--from-git', 'base'])
    expect(r.out).not.toContain('added-later')
    expect(r.code).toBe(0)
  })

  it('a non-ASCII filename does not slip past the surface match', () => {
    // With core.quotePath=true (the default) `--name-only` renders this path as
    // a quoted, backslash-escaped string that matches no surface prefix, so the
    // deletion cleared the gate. `-z` is what makes it visible.
    write('docs/decisions/2026-01-01-中文規則.md', '# rule\n')
    git(['add', '-A'])
    git(['commit', '-qm', 'add chinese-named decision'])
    git(['branch', '-f', 'base2'])
    git(['rm', '-q', 'docs/decisions/2026-01-01-中文規則.md'])
    git(['commit', '-qm', 'delete it'])
    const r = run(['--from-git', 'base2'])
    expect(r.code).toBe(1)
    expect(r.out).toContain('中文規則')
  })

  it('a receipt already on base does NOT cover a later deletion', () => {
    // Receipts were replayable: one committed earlier stood as permanent
    // permission for any future deletion of the same path.
    write('.receipts/pre-delete/demo.json', JSON.stringify({
      executor: 'claude',
      cross_model_review: { reviewer: 'codex', verdict: 'approve' },
      discovery_smoke: { '.agents/skills/demo/SKILL.md': 'codex skill list 不含 demo' },
    }))
    git(['add', '-A'])
    git(['commit', '-qm', 'receipt only'])
    git(['branch', '-f', 'base3'])
    git(['rm', '-q', '.agents/skills/demo/SKILL.md'])
    git(['commit', '-qm', 'delete using an old receipt'])
    const r = run(['--from-git', 'base3'])
    expect(r.code).toBe(1)
    expect(r.out).toContain('不是本次 diff 新增或修改')
  })

  it('a malformed receipt fails the run instead of only printing', () => {
    git(['rm', '-q', '.agents/skills/demo/SKILL.md'])
    write('.receipts/pre-delete/broken.json', '{oops')
    write('.receipts/pre-delete/good.json', JSON.stringify({
      executor: 'claude',
      cross_model_review: { reviewer: 'codex', verdict: 'approve' },
      discovery_smoke: { '.agents/skills/demo/SKILL.md': 'real output' },
    }))
    git(['add', '-A'])
    git(['commit', '-qm', 'one broken one good'])
    const r = run(['--from-git', 'base'])
    expect(r.code).toBe(1)
    expect(r.out).toContain('fail closed')
  })

  it('--targets and --from-git are mutually exclusive', () => {
    // --targets used to win silently, so pairing it with --from-git reported on
    // the named file and ignored every real deletion in the diff.
    git(['rm', '-q', '.agents/skills/demo/SKILL.md'])
    git(['commit', '-qm', 'drop skill'])
    const r = run(['--from-git', 'base', '--targets', 'src/harmless.js'])
    expect(r.code).toBe(2)
    expect(r.out).toContain('mutually exclusive')
  })

  it('every surface target is checked, not just the first', () => {
    // `.slice(0, 1)` on the target loop left the suite green: no CLI case ever
    // deleted more than one surface file at a time.
    write('.agents/skills/second/SKILL.md', 'name: second\n')
    git(['add', '-A'])
    git(['commit', '-qm', 'add second skill'])
    git(['branch', '-f', 'base4'])
    git(['rm', '-q', '.agents/skills/demo/SKILL.md', '.agents/skills/second/SKILL.md'])
    write('.receipts/pre-delete/only-demo.json', JSON.stringify({
      executor: 'claude',
      cross_model_review: { reviewer: 'codex', verdict: 'approve' },
      discovery_smoke: { '.agents/skills/demo/SKILL.md': 'codex skill list 不含 demo' },
    }))
    git(['add', '-A'])
    git(['commit', '-qm', 'delete two, cover one'])
    const r = run(['--from-git', 'base4'])
    expect(r.code).toBe(1)
    expect(r.out).toContain('second')
  })

  it('exits 2 — not 1 — when the base ref cannot be resolved', () => {
    // A stale or unfetched origin/main is a setup problem. Reporting it as a
    // gate violation trains the reader to ignore the gate.
    const r = run(['--from-git', 'no-such-ref'])
    expect(r.code).toBe(2)
    expect(r.out).toContain('base ref 無法解析')
  })

  it('exits 2 on an unknown argument and on a missing receipt file', () => {
    expect(run(['--nope']).code).toBe(2)
    expect(run(['--receipt', 'missing.json', '--targets', 'a']).code).toBe(2)
  })

  it('exits 2 when the receipt is not a JSON object', () => {
    write('bad.json', '"just a string"')
    expect(run(['--receipt', 'bad.json', '--targets', 'src/x.js']).code).toBe(2)
    write('broken.json', '{oops')
    expect(run(['--receipt', 'broken.json', '--targets', 'src/x.js']).code).toBe(2)
  })

  it('explicit --receipt mode checks every target, surface or not', () => {
    write('r.json', JSON.stringify({ executor: 'claude' }))
    const r = run(['--receipt', 'r.json', '--targets', 'src/anything.js'])
    expect(r.code).toBe(1)
    expect(r.out).toContain('cross_model_review')
  })
})

describe('loadReceiptDir', () => {
  let root = ''
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'pre-delete-rd-')) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('returns empty without error when the directory is absent', () => {
    expect(loadReceiptDir('.receipts/pre-delete', root)).toEqual({ receipts: [], errors: [] })
  })

  it('reports malformed JSON instead of skipping it silently', () => {
    mkdirSync(join(root, '.receipts/pre-delete'), { recursive: true })
    writeFileSync(join(root, '.receipts/pre-delete/bad.json'), '{nope')
    writeFileSync(join(root, '.receipts/pre-delete/ok.json'), '{"executor":"claude"}')
    writeFileSync(join(root, '.receipts/pre-delete/ignored.txt'), 'not json')
    const { receipts, errors } = loadReceiptDir('.receipts/pre-delete', root)
    expect(receipts).toHaveLength(1)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('bad.json')
  })
})

describe('CI wiring cannot be silently disabled', () => {
  /**
   * Codex mutated `check:pre-delete` and `check:agent-skill-adapters` in
   * package.json to `echo disabled`; every source test stayed green, including
   * `check:fidelity-skips`. Source tests prove the gate works, not that CI still
   * invokes it — the package script is an indirection nothing was watching.
   */
  const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'))
  const ci = readFileSync(resolve(process.cwd(), '.github/workflows/ci.yml'), 'utf8')

  for (const [name, file] of [
    ['check:pre-delete', 'scripts/pre-delete-check.mjs'],
    ['check:agent-skill-adapters', 'scripts/check-agent-skill-adapters.mjs'],
  ]) {
    it(`${name} still runs ${file}`, () => {
      expect(pkg.scripts[name]).toContain(file)
      expect(existsSync(resolve(process.cwd(), file))).toBe(true)
    })

    it(`${name} is invoked by CI with no if: guard`, () => {
      const idx = ci.indexOf(`npm run ${name}`)
      expect(idx).toBeGreaterThan(-1)
      // The step block is the ~12 lines before the run line; an `if:` inside it
      // would let a path filter skip the gate on exactly the PRs it guards.
      const block = ci.slice(Math.max(0, idx - 600), idx)
      const lastStep = block.lastIndexOf('- name:')
      expect(block.slice(lastStep)).not.toMatch(/^\s+if:/m)
    })
  }
})
