import { describe, expect, it } from 'vitest'
import { createPr, parseArgs } from '../../scripts/pr-create.mjs'

const LOCAL = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)
const BASE = 'c'.repeat(40)
const BODY = '## 為什麼\n\n改了一個檔。\n\n## Authorized scope\n- `src/x.js` — 修 x\n'

/** a scripted runner: records every call, answers git/node/gh like a real checkout would */
function scenario({
  branch = 'fix/x',
  remote = LOCAL,
  baseLocal = BASE,
  baseRemote = BASE,
  scope = {
    status: 0,
    out: '[check-pr-scope] SUMMARY: PASS; 1 touched file(s), 1 declaration(s)',
    err: '',
  },
  gh = { status: 0, out: 'https://github.com/o/n/pull/7', err: '' },
} = {}) {
  const calls = []
  const run = (bin, args) => {
    calls.push([bin, ...args])
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref')
      return { status: 0, out: branch, err: '' }
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return { status: 0, out: LOCAL, err: '' }
    if (args[0] === 'rev-parse' && args[1] === 'origin/main')
      return { status: 0, out: baseLocal, err: '' }
    if (args[0] === 'ls-remote' && args[2] === 'refs/heads/main')
      return { status: 0, out: baseRemote ? `${baseRemote}\trefs/heads/main` : '', err: '' }
    if (args[0] === 'ls-remote')
      return { status: 0, out: remote ? `${remote}\trefs/heads/${branch}` : '', err: '' }
    if (args.includes('--body-file') && args[0].endsWith('check-pr-scope.mjs')) return scope
    if (args[0] === 'pr' && args[1] === 'create') return gh
    throw new Error(`unscripted call: ${bin} ${args.join(' ')}`)
  }
  return { calls, run }
}
const deps = (s, body = BODY) => ({
  run: s.run,
  cwd: '/work',
  readFile: () => body,
  scopeCheck: '/work/scripts/check-pr-scope.mjs',
})
const ghCalls = (s) => s.calls.filter((call) => call[1] === 'pr' && call[2] === 'create')

describe('parseArgs', () => {
  it('requires --title and --body-file; --base defaults to main', () => {
    expect(parseArgs(['--title', 't', '--body-file', 'b.md'])).toEqual({
      title: 't',
      bodyFile: 'b.md',
      base: 'main',
      draft: false,
      dryRun: false,
    })
    expect(() => parseArgs(['--body-file', 'b.md'])).toThrow(/--title is required/)
    expect(() => parseArgs(['--title', 't'])).toThrow(/--body-file is required/)
    expect(() => parseArgs(['--title', '--body-file', 'b.md'])).toThrow(/--title needs a value/)
    expect(() => parseArgs(['--title', 't', '--body-file', 'b.md', '--yolo'])).toThrow(
      /unknown argument/
    )
  })
})

describe('createPr stops before gh pr create unless every check passes', () => {
  const opts = parseArgs(['--title', 'fix: x', '--body-file', 'body.md'])

  it('opens the PR when the body passes check-pr-scope and the push landed', () => {
    const s = scenario()
    const result = createPr(opts, deps(s))
    expect(result).toMatchObject({ ok: true, url: 'https://github.com/o/n/pull/7' })
    expect(ghCalls(s)).toEqual([
      [
        '/opt/homebrew/bin/gh',
        'pr',
        'create',
        '--base',
        'main',
        '--head',
        'fix/x',
        '--title',
        'fix: x',
        '--body-file',
        '/work/body.md',
      ],
    ])
    // the scope check ran from the PR's checkout against origin/<base>, with the same body file
    const scopeCall = s.calls.find((call) => call[1] === '/work/scripts/check-pr-scope.mjs')
    expect(scopeCall.slice(2)).toEqual(['--base', 'origin/main', '--body-file', '/work/body.md'])
  })

  it('a failing scope check stops it and hands back the gate output', () => {
    const s = scenario({
      scope: {
        status: 1,
        out: '[check-pr-scope] FAIL: PR body is missing "## Authorized scope".',
        err: '',
      },
    })
    const result = createPr(opts, deps(s))
    expect(result).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/check-pr-scope did not pass/),
    })
    expect(result.detail).toContain('missing "## Authorized scope"')
    expect(ghCalls(s)).toEqual([])
  })

  it('exit 0 without a PASS summary is not a pass', () => {
    const s = scenario({ scope: { status: 0, out: '', err: '' } })
    expect(createPr(opts, deps(s)).ok).toBe(false)
    expect(ghCalls(s)).toEqual([])
  })

  it('a push that did not land (origin differs from HEAD) stops it', () => {
    const s = scenario({ remote: OTHER })
    expect(createPr(opts, deps(s))).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/push did not land/),
    })
    expect(ghCalls(s)).toEqual([])
  })

  it('a stale local origin/<base> stops it before the scope gate diffs against it', () => {
    const s = scenario({ baseRemote: OTHER })
    const result = createPr(opts, deps(s))
    expect(result).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/local origin\/main is cccccccc but origin has bbbbbbbb/),
    })
    expect(s.calls.some((call) => call[1] === '/work/scripts/check-pr-scope.mjs')).toBe(false)
    expect(ghCalls(s)).toEqual([])
  })

  it('a branch origin does not have stops it', () => {
    const s = scenario({ remote: '' })
    expect(createPr(opts, deps(s))).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/push it first/),
    })
    expect(ghCalls(s)).toEqual([])
  })

  it.each([
    ['detached HEAD', 'HEAD', /detached/],
    ['the base branch itself', 'main', /base branch main/],
  ])('%s stops it', (_, branch, reason) => {
    const s = scenario({ branch })
    expect(createPr(opts, deps(s))).toMatchObject({
      ok: false,
      reason: expect.stringMatching(reason),
    })
    expect(ghCalls(s)).toEqual([])
  })

  it('an empty or unreadable body stops it before any git call', () => {
    const empty = scenario()
    expect(createPr(opts, deps(empty, '  \n'))).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/empty/),
    })
    expect(empty.calls).toEqual([])
    const unreadable = scenario()
    const result = createPr(opts, {
      ...deps(unreadable),
      readFile: () => {
        throw new Error('ENOENT')
      },
    })
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/not readable/) })
    expect(unreadable.calls).toEqual([])
  })

  it('--dry-run runs every check but not gh; --draft reaches gh', () => {
    const dry = scenario()
    const dryResult = createPr({ ...opts, dryRun: true }, deps(dry))
    expect(dryResult).toMatchObject({ ok: true })
    expect(ghCalls(dry)).toEqual([])
    expect(dry.calls.some((call) => call[1] === '/work/scripts/check-pr-scope.mjs')).toBe(true)
    const draft = scenario()
    createPr({ ...opts, draft: true }, deps(draft))
    expect(ghCalls(draft)[0].at(-1)).toBe('--draft')
  })
})
