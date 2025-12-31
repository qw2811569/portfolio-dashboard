// @ts-check
/** New exact-head equivalence review. CI and source content approval remain separate. */
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseStrictJson } from './strict-json-projection.mjs'
import { laneHash } from './global-path-lane.mjs'
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const RAW_BASELINE = 'config/raw-number-ratchet-baseline.json'
export const EQUIVALENCE_REFRESH_MS = 22 * 60_000
const SHA = /^[a-f0-9]{40}$/
const HASH = /^[a-f0-9]{64}$/
const need = (ok, message) => {
  if (!ok) throw Error(message)
}
const rows = (s) => s.split('\0').filter(Boolean)
const stable = (value) => JSON.stringify(value, Object.keys(value).sort())

export function rawDebtDocument(text) {
  const d = parseStrictJson(text, 'equivalence baseline')
  need(
    d.version === 2 &&
      d.policyVersion === 'raw-number-ast-v2' &&
      Array.isArray(d.entries) &&
      Array.isArray(d.perFile) &&
      Array.isArray(d.fileCoverage),
    'unknown raw baseline schema'
  )
  need(
    Object.keys(d).sort().join() ===
      [
        'version',
        'policyVersion',
        'scope',
        'fileCoverage',
        'entries',
        'total',
        'fileCount',
        'families',
        'perFile',
      ]
        .sort()
        .join(),
    'unknown raw baseline keys'
  )
  const counts = new Map(),
    files = new Map(),
    families = { C: 0, D: 0, other: 0 }
  for (const e of d.entries) {
    need(
      HASH.test(e.debtKey) &&
        !counts.has(e.debtKey) &&
        typeof e.file === 'string' &&
        Object.hasOwn(families, e.family) &&
        Number.isSafeInteger(e.count) &&
        e.count > 0,
      'duplicate debt key or invalid count'
    )
    counts.set(e.debtKey, e.count)
    families[e.family] += e.count
    files.set(e.file, (files.get(e.file) || 0) + e.count)
  }
  need(
    Number.isSafeInteger(d.total) &&
      d.total === [...counts.values()].reduce((a, b) => a + b, 0) &&
      d.fileCount === files.size,
    'invalid debt totals'
  )
  need(stable(d.families) === stable(families), 'invalid family summary')
  const seen = new Set()
  for (const r of d.perFile) {
    need(
      !seen.has(r.file) && files.get(r.file) === r.count && Number.isSafeInteger(r.count),
      'invalid per-file summary'
    )
    seen.add(r.file)
  }
  need(seen.size === files.size, 'incomplete per-file summary')
  const coverage = new Set()
  for (const c of d.fileCoverage) {
    need(
      typeof c.file === 'string' && !coverage.has(c.file) && HASH.test(c.sourceHash),
      'invalid/duplicate coverage'
    )
    coverage.add(c.file)
  }
  return { counts, document: d }
}
/** Extra independent defense; adversarial-resolver fixture evidence, not native checker acceptance. */
export function assertNoWider(candidate, main, source) {
  const [c, m, h] = [candidate, main, source].map(rawDebtDocument)
  for (const key of new Set([...c.counts.keys(), ...m.counts.keys(), ...h.counts.keys()])) {
    const cap = Math.min(m.counts.get(key) || 0, h.counts.get(key) || 0)
    need((c.counts.get(key) || 0) <= cap, `debt key widened: ${key}`)
  }
  return {
    keys: new Set([...c.counts.keys(), ...m.counts.keys(), ...h.counts.keys()]).size,
    rule: 'candidate <= min(main,source); absent=0',
  }
}

function tree(git, ref) {
  const out = new Map()
  for (const row of rows(git(['ls-tree', '-r', '-z', ref]))) {
    const m = row.match(/^(\d+) (\w+) ([a-f0-9]{40})\t([\s\S]+)$/)
    need(m, 'malformed tree inventory')
    out.set(m[4], `${m[1]} ${m[2]} ${m[3]}`)
  }
  return out
}
export function assertHookHistory(git, main, head) {
  need(SHA.test(main) && SHA.test(head), 'hook guard requires exact SHA')
  const hookConfig = git(['config', '--get', 'core.hooksPath']).trim()
  need(hookConfig === '.husky/_', 'unsupported hook configuration; no hooks bypass')
  const tip = git(['ls-tree', main, '--', '.husky']).trim()
  need(
    !tip || /^040000 tree [a-f0-9]{40}\t\.husky$/.test(tip),
    'main hooks root is not a regular tree'
  )
  need(
    !git(['ls-tree', '-r', '-z', main, '--', '.husky/_']),
    'main contains tracked executable hook directory'
  )
  const commits = git(['rev-list', `${main}..${head}`])
    .trim()
    .split('\n')
    .filter(Boolean)
  need(commits.length <= 1000 && commits.every((c) => SHA.test(c)), 'incomplete hook history')
  for (const commit of commits) {
    const changed = rows(
      git([
        'diff-tree',
        '--root',
        '-m',
        '--no-commit-id',
        '-r',
        '--name-only',
        '-z',
        '--no-renames',
        commit,
        '--',
        '.husky',
      ])
    )
    need(
      !changed.some((p) => p === '.husky' || p.startsWith('.husky/')),
      'source history changes hook paths; STOP before worktree add'
    )
  }
}
function frozen(path) {
  return (
    path.startsWith('scripts/') ||
    (path.startsWith('config/') && path !== RAW_BASELINE) ||
    path.startsWith('.github/') ||
    path.startsWith('.husky/') ||
    [
      'package.json',
      'package-lock.json',
      '.npmrc',
      '.nvmrc',
      '.node-version',
      '.gitattributes',
    ].includes(path) ||
    /^(?:eslint\.config\.|tsconfig|jsconfig)/.test(path)
  )
}
export function assertFrozenInputs(git, ids) {
  const trees = ids.map((id) => tree(git, id)),
    paths = new Set(trees.flatMap((t) => [...t.keys()]))
  for (const p of paths)
    if (frozen(p))
      need(
        trees.every((t) => t.get(p) === trees[0].get(p)),
        `frozen generator/policy input changed: ${p}`
      )
  return {
    policy: 'scripts/config/CI/lock/hooks immutable across all four trees',
    paths: [...paths].filter(frozen).sort(),
  }
}
export function assertReproduced(first, second, actual, ids, finalHead) {
  for (const r of [first, second])
    need(
      r?.status === 'verified' && r.baseSha === ids.newBase && HASH.test(r.baselineSha256After),
      'missing/invalid native resolver receipt'
    )
  need(
    first.preFoldSha === ids.newHead &&
      first.postFoldSha === finalHead &&
      second.preFoldSha === finalHead &&
      second.postFoldSha === finalHead &&
      second.foldedPaths?.length === 0,
    'resolver identity changed on independent reproduction'
  )
  need(
    first.baselineSha256After === second.baselineSha256After &&
      second.baselineSha256After === laneHash(actual),
    'independent resolver bytes differ'
  )
}

export function reviewMechanicalReplacement(cwd, ids, rangeProof, run, ports = {}) {
  const commands = [],
    receipts = []
  const git = (args) => {
    const r = run('git', args, cwd, { raw: true })
    need(r.status === 0, `git ${args[0]} unavailable`)
    return r.out
  }
  let finalHead = ids.newHead
  try {
    need(
      rangeProof.ok &&
        rangeProof.evidence?.mode === 'unchanged' &&
        !rangeProof.evidence.dropped?.length,
      'not an unchanged complete range-diff'
    )
    const originalTrees = [ids.oldHead, ids.newBase, ids.newHead]
    assertFrozenInputs(git, originalTrees)
    for (const ref of originalTrees)
      need(
        tree(git, ref).get(RAW_BASELINE)?.startsWith('100644 blob '),
        'non-regular baseline before generator'
      )
    const changed = new Set(
      originalTrees
        .slice(0, 2)
        .flatMap((id) =>
          rows(git(['diff-tree', '-r', '--name-only', '-z', '--no-renames', ids.oldBase, id, '--']))
        )
    )
    for (const p of changed)
      if (
        p !== RAW_BASELINE &&
        (/baseline|ratchet/i.test(p.split('/').at(-1)) ||
          p === 'tests/e2e/fixtures/global-tap-target-inventory.json')
      )
        throw Error(`unsupported generated path: ${p}`)
    const refresh = () => {
      const args = [
        resolve(ROOT, 'scripts/with-static-slot.sh'),
        'python3',
        resolve(ROOT, 'scripts/refresh-raw-number-hashes.py'),
        ids.newBase,
        '--fold',
        '--base-ref',
        ids.newBase,
      ]
      const r = run('bash', args, cwd, {
        timeout: Math.min(EQUIVALENCE_REFRESH_MS, ports.remainingMs?.() ?? EQUIVALENCE_REFRESH_MS),
      })
      commands.push({
        args,
        status: r.status,
        stdoutSha256: laneHash(r.out),
        stderrSha256: laneHash(r.err),
      })
      need(r.status === 0, `native hash-only resolver refused: ${r.err || r.out}`)
      const lines = r.out.split('\n').filter((l) => l.startsWith('RATCHET_REFRESH_RECEIPT '))
      need(lines.length === 1, 'resolver omitted/duplicated receipt')
      const receipt = parseStrictJson(lines[0].slice('RATCHET_REFRESH_RECEIPT '.length))
      receipts.push(receipt)
      return receipt
    }
    const first = refresh()
    finalHead = git(['rev-parse', 'HEAD']).trim()
    const second = refresh()
    const baseline = git(['show', `${finalHead}:${RAW_BASELINE}`])
    assertReproduced(first, second, baseline, ids, finalHead)
    const before = tree(git, ids.newHead),
      after = tree(git, finalHead)
    for (const p of new Set([...before.keys(), ...after.keys()]))
      if (p !== RAW_BASELINE)
        need(before.get(p) === after.get(p), `resolver changed non-derived tree path: ${p}`)
    need(
      before.get(RAW_BASELINE)?.startsWith('100644 blob ') &&
        after.get(RAW_BASELINE)?.startsWith('100644 blob '),
      'baseline mode changed'
    )
    const frozenInputs = assertFrozenInputs(git, [...originalTrees, finalHead])
    const nonGrowth = assertNoWider(
      baseline,
      git(['show', `${ids.newBase}:${RAW_BASELINE}`]),
      git(['show', `${ids.oldHead}:${RAW_BASELINE}`])
    )
    need(
      git(['rev-parse', 'HEAD']).trim() === finalHead &&
        !git(['status', '--porcelain', '--untracked-files=no']).trim(),
      'candidate changed during review'
    )
    return {
      status: 'PASS',
      schema: 'mechanical-rebase-review/v1',
      ...ids,
      finalHead,
      baselineSha256: laneHash(baseline),
      rangeDigest: laneHash(rangeProof.rangeDiff),
      frozenInputs,
      nonGrowth,
      commands,
      receipts,
    }
  } catch (error) {
    try {
      finalHead = git(['rev-parse', 'HEAD']).trim()
    } catch {
      /* caller refuses unsafe/dirty candidates */
    }
    return {
      status: 'MANUAL',
      reason: error.message,
      temporary: /static slot acquisition timed out/.test(error.message),
      ...ids,
      finalHead,
      commands,
      receipts,
    }
  }
}
