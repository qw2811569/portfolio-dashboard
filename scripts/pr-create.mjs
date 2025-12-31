// @ts-check
/**
 * pr:create — open a PR only after its body passes check-pr-scope (followups #27).
 *
 * Why this exists: a PR body without a well-formed `## Authorized scope` turns the pr-scope
 * check red, and the check reads the body from the webhook event, so the fix needs a new
 * `edited` event — a queue waiting on that PR stops in the meantime. It happened in three
 * sessions (2026-07-27, 2026-08-25, 2026-10-01; two PRs each). The rule "run check-pr-scope
 * locally before pushing" lived in memory and did not hold, so it runs here, in front of
 * `gh pr create` (鐵律 15).
 *
 * Each step is a hard stop:
 *   1. the body file exists and is not empty;
 *   2. HEAD is a named branch other than the base, and origin/<branch> is exactly the local
 *      HEAD — a failed or stale push would open the PR on a commit nobody checked;
 *   3. the local origin/<base> equals origin's live <base> (else the gate would diff against a
 *      stale base), and `check-pr-scope.mjs --base origin/<base> --body-file <body>` passes, run
 *      from this checkout so the touched files are this branch's own;
 *   4. `gh pr create --base <base> --head <branch> --title <title> --body-file <body>`.
 *
 * It does not fetch. `git ls-remote` reads origin's live head and base; the scope gate uses the
 * local origin/<base>, which step 3 requires to be current.
 *
 * Usage (from the PR branch's worktree):
 *   npm run pr:create -- --title "<title>" --body-file <path> [--base main] [--draft] [--dry-run]
 *
 * Tests: tests/scripts/pr-create.test.mjs
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { argv, cwd, exit } from 'node:process'
import { fileURLToPath } from 'node:url'

const GH = process.env.GH_BIN || '/opt/homebrew/bin/gh'
const GIT = process.env.GIT_BIN || 'git'
const NODE = process.env.NODE_BIN || process.execPath
const SCOPE_CHECK = resolve(dirname(fileURLToPath(import.meta.url)), 'check-pr-scope.mjs')

const USAGE =
  'usage: npm run pr:create -- --title "<title>" --body-file <path> [--base main] [--draft] [--dry-run]'

/** @param {string} bin @param {string[]} args @param {string} [dir] */
export function run(bin, args, dir) {
  const r = spawnSync(bin, args, { encoding: 'utf8', cwd: dir })
  return {
    status: r.status ?? 1,
    out: (r.stdout || '').trim(),
    err: (r.stderr || r.error?.message || '').trim(),
  }
}

/** @param {string[]} args */
export function parseArgs(args) {
  let title = ''
  let bodyFile = ''
  let base = 'main'
  let draft = false
  let dryRun = false
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (flag === '--title' || flag === '--body-file' || flag === '--base') {
      const value = args[++i]
      if (!value || value.startsWith('--')) throw new Error(`${flag} needs a value\n${USAGE}`)
      if (flag === '--title') title = value
      else if (flag === '--body-file') bodyFile = value
      else base = value
    } else if (flag === '--draft') {
      draft = true
    } else if (flag === '--dry-run') {
      dryRun = true
    } else {
      throw new Error(`unknown argument ${flag}\n${USAGE}`)
    }
  }
  if (!title.trim()) throw new Error(`--title is required\n${USAGE}`)
  if (!bodyFile) throw new Error(`--body-file is required\n${USAGE}`)
  return { title, bodyFile, base, draft, dryRun }
}

/**
 * @param {ReturnType<typeof parseArgs>} opts
 * @returns {{ ok: true, command: string[], url?: string } | { ok: false, reason: string, detail?: string }}
 */
export function createPr(opts, deps = {}) {
  const runner = deps.run || run
  const dir = deps.cwd || cwd()
  const readBody = deps.readFile || ((path) => readFileSync(path, 'utf8'))
  const bodyPath = resolve(dir, opts.bodyFile)

  let body = ''
  try {
    body = readBody(bodyPath)
  } catch {
    return { ok: false, reason: `body file not readable: ${bodyPath}` }
  }
  if (!String(body).trim()) return { ok: false, reason: `body file is empty: ${bodyPath}` }

  const branch = runner(GIT, ['rev-parse', '--abbrev-ref', 'HEAD'], dir)
  if (branch.status !== 0) return { ok: false, reason: `git rev-parse failed: ${branch.err}` }
  if (branch.out === 'HEAD' || !branch.out)
    return { ok: false, reason: 'HEAD is detached; check out the PR branch first' }
  if (branch.out === opts.base)
    return { ok: false, reason: `HEAD is the base branch ${opts.base}; check out the PR branch` }

  const local = runner(GIT, ['rev-parse', 'HEAD'], dir)
  if (local.status !== 0) return { ok: false, reason: `git rev-parse HEAD failed: ${local.err}` }
  const remote = runner(GIT, ['ls-remote', 'origin', `refs/heads/${branch.out}`], dir)
  if (remote.status !== 0) return { ok: false, reason: `git ls-remote failed: ${remote.err}` }
  const remoteSha = remote.out.split(/\s+/)[0] || ''
  if (!remoteSha)
    return { ok: false, reason: `origin has no branch ${branch.out}; push it first` }
  if (remoteSha !== local.out)
    return {
      ok: false,
      reason: `origin/${branch.out} is ${remoteSha.slice(0, 8)} but HEAD is ${local.out.slice(0, 8)}; push did not land`,
    }

  // The scope gate diffs against the local origin/<base>. If that ref is not what origin has now,
  // the gate judges a different diff than the PR will show (Codex R2). ls-remote reads the live
  // value without fetching.
  const baseLocal = runner(GIT, ['rev-parse', `origin/${opts.base}`], dir)
  if (baseLocal.status !== 0) return { ok: false, reason: `no local origin/${opts.base}: ${baseLocal.err}` }
  const baseRemote = runner(GIT, ['ls-remote', 'origin', `refs/heads/${opts.base}`], dir)
  if (baseRemote.status !== 0) return { ok: false, reason: `git ls-remote failed: ${baseRemote.err}` }
  const baseRemoteSha = baseRemote.out.split(/\s+/)[0] || ''
  if (baseRemoteSha !== baseLocal.out)
    return {
      ok: false,
      reason:
        `local origin/${opts.base} is ${baseLocal.out.slice(0, 8)} but origin has ${baseRemoteSha.slice(0, 8) || 'nothing'}; ` +
        `sync it first (git fetch origin ${opts.base} — not while a merge queue is running)`,
    }

  const scope = runner(
    NODE,
    [deps.scopeCheck || SCOPE_CHECK, '--base', `origin/${opts.base}`, '--body-file', bodyPath],
    dir
  )
  if (scope.status !== 0 || !/SUMMARY: PASS/.test(scope.out))
    return {
      ok: false,
      reason: 'check-pr-scope did not pass; fix the body before opening the PR',
      detail: [scope.out, scope.err].filter(Boolean).join('\n'),
    }

  const command = [
    'pr',
    'create',
    '--base',
    opts.base,
    '--head',
    branch.out,
    '--title',
    opts.title,
    '--body-file',
    bodyPath,
    ...(opts.draft ? ['--draft'] : []),
  ]
  if (opts.dryRun) return { ok: true, command }
  const created = runner(GH, command, dir)
  if (created.status !== 0) return { ok: false, reason: `gh pr create failed: ${created.err || created.out}` }
  return { ok: true, command, url: created.out.split('\n').pop() }
}

const invokedDirectly = argv[1] && argv[1].endsWith('pr-create.mjs')
if (invokedDirectly) {
  let opts
  try {
    opts = parseArgs(argv.slice(2))
  } catch (error) {
    console.error(`[pr-create] ${error instanceof Error ? error.message : error}`)
    exit(2)
  }
  const result = createPr(opts)
  if (!result.ok) {
    console.error(`[pr-create] STOP: ${result.reason}`)
    if (result.detail) console.error(result.detail)
    exit(1)
  }
  if (opts.dryRun) console.log(`[pr-create] dry run, checks passed: gh ${result.command.join(' ')}`)
  else console.log(`[pr-create] ${result.url}`)
}
