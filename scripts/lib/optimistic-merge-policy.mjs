// @ts-check
/** File independence is a bounded exception, not a proof of semantic independence. */
import { spawnSync } from 'node:child_process'
import { basename, dirname, resolve } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const POLICY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export function optimisticPolicyEnabled() {
  const path = resolve(POLICY_ROOT, 'config/optimistic-merge-policy.json')
  if (!existsSync(path)) return false
  const policy = JSON.parse(readFileSync(path, 'utf8'))
  if (
    policy.schema !== 'optimistic-merge-policy/v1' ||
    policy.scope !== 'qw2811569/portfolio-dashboard:main' ||
    policy.maxUnverifiedMerges !== 3
  )
    throw new Error('invalid optimistic merge policy')
  return true
}

export const GLOBAL_EXACT = new Set([
  'global-path-lane.mjs',
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  '.npmrc',
  '.nvmrc',
  '.node-version',
  '.gitignore',
  '.gitattributes',
])
export const GLOBAL_PREFIXES = [
  'config/',
  '.github/',
  'docs/decisions/',
  '.claude/',
  '.agents/',
  'scripts/check-',
  'scripts/merge-',
  'scripts/main-ci-safety.mjs',
  'scripts/lib/',
  'scripts/ci-',
  'agent-bridge-standalone/',
  'tests/agent-bridge/',
]

export function isGlobalPath(path) {
  const lower = path.toLowerCase()
  const name = basename(lower)
  return (
    lower === 'tests/setup.js' ||
    GLOBAL_EXACT.has(name) ||
    GLOBAL_PREFIXES.some((prefix) => lower.startsWith(prefix)) ||
    name === 'claude.md' ||
    name === 'agents.md' ||
    /baseline|ratchet/.test(name) ||
    /^(?:tsconfig.*\.json|jsconfig.*\.json|eslint\.config\..*|\.eslintrc.*|(?:vite|vitest|playwright|postcss|tailwind)\.config\..*|\.prettier.*|\.yarnrc.*)$/.test(
      name
    )
  )
}

export function evaluatePathOverlap(prPaths, mainPaths) {
  const main = new Set(mainPaths)
  const overlap = [...new Set(prPaths.filter((path) => main.has(path)))].sort()
  const global = [...new Set([...prPaths, ...mainPaths].filter(isGlobalPath))].sort()
  return { ok: overlap.length === 0 && global.length === 0, overlap, global }
}

export function historyGit(args) {
  const top = spawnSync(process.env.GIT_BIN || 'git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    timeout: 60_000,
  })
  if (top.status !== 0) throw new Error('cannot resolve history repository root')
  const result = spawnSync(process.env.GIT_BIN || 'git', args, {
    cwd: top.stdout.trim(),
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.status !== 0)
    throw new Error(`git ${args[0]} failed: ${result.error?.message || result.stderr}`)
  return result.stdout
}

/** A NUL-delimited path inventory cannot confuse spaces, tabs, newlines or rename arrows. */
const paths = (value) => value.split('\0').filter(Boolean)
const sha = (value) => /^[a-f0-9]{40}$/.test(value)

export function assessOptimisticHistory(head, main, run = historyGit) {
  if (!sha(head) || !sha(main)) throw new Error('history must use exact immutable SHAs')
  const bases = run(['merge-base', '--all', head, main]).trim().split('\n').filter(Boolean)
  if (bases.length !== 1 || !sha(bases[0]))
    throw new Error('history has no unique tested main ancestor')
  const base = bases[0]
  if (base === main)
    return {
      ok: true,
      mode: 'current',
      base,
      head,
      main,
      prPaths: [],
      mainPaths: [],
      overlap: [],
      global: [],
    }
  const prPaths = paths(
    run(['diff-tree', '-r', '--name-only', '-z', '--no-renames', base, head, '--'])
  )
  if (!prPaths.length) throw new Error('PR has no change relative to its tested main ancestor')
  const commits = run(['rev-list', `${base}..${main}`])
    .trim()
    .split('\n')
    .filter(Boolean)
  if (commits.length > 1000 || commits.some((commit) => !sha(commit)))
    throw new Error('main history exceeds bounded complete inventory')
  const mainPaths = [
    ...new Set(
      commits.flatMap((commit) =>
        paths(
          run([
            'diff-tree',
            '--root',
            '--no-commit-id',
            '--name-only',
            '-r',
            '-m',
            '-z',
            '--no-renames',
            commit,
            '--',
          ])
        )
      )
    ),
  ].sort()
  const verdict = evaluatePathOverlap(prPaths, mainPaths)
  return {
    ...verdict,
    mode: 'optimistic',
    base,
    head,
    main,
    prPaths: [...new Set(prPaths)].sort(),
    mainPaths,
  }
}

/** The executing policy must be the fetched main version, never a PR's self-assessment. */
export const OPTIMISTIC_TOOL_PATHS = [
  'scripts/merge-pr.mjs',
  'scripts/lib/global-path-lane.mjs',
  'scripts/lib/main-ci-safety.mjs',
  'scripts/lib/main-ci-lock-holder.mjs',
  'scripts/lib/strict-json-projection.mjs',
  'scripts/lib/gh-read-errors.mjs',
  'scripts/lib/optimistic-merge-policy.mjs',
  'config/optimistic-merge-policy.json',
]
export function assertOptimisticToolIdentity(main, run = historyGit) {
  for (const path of OPTIMISTIC_TOOL_PATHS) {
    if (readFileSync(resolve(POLICY_ROOT, path), 'utf8') !== run(['show', `${main}:${path}`]))
      throw new Error(`executing optimistic tool differs from fresh main: ${path}`)
  }
}
