// @ts-check
// Versioned regular blobs and a closed, source-only import universe. No modules are executed.
import { execFileSync } from 'node:child_process'
import { readFileSync, lstatSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { TextDecoder } from 'node:util'
import {
  fail,
  hash,
  compare,
  supported,
  managed,
  parseSource,
  scanParsed,
} from './raw-number-inventory.mjs'
export const TOOL_FILES = [
  'scripts/check-raw-number-ratchet.mjs',
  'scripts/lib/is-main-module.mjs',
  ...['inventory', 'source', 'retirement', 'state', 'atomic', 'witness'].map(
    (n) => `scripts/lib/raw-number-${n}.mjs`
  ),
  'scripts/test-raw-number-ratchet-mutations.mjs',
  'scripts/ci-static-without-launcher.mjs',
]
export const TEST_FILES = [
  'tests/scripts/check-raw-number-ratchet.test.mjs',
  'tests/scripts/check-raw-number-ratchet-cli.test.mjs',
  'tests/scripts/verify-chain-wiring.test.js',
  ...['cases', 'run', 'support', 'fix1', 'fix2', 'fix3', 'fix4', 'oracle', 'scoped'].map(
    (n) => `tests/fixtures/raw-number-ratchet/${n}.mjs`
  ),
]
export const BASELINE = 'config/raw-number-ratchet-baseline.json'
export const CENSUS = 'config/raw-number-c-census.json'
export const DISPOSITIONS = 'config/raw-number-ratchet-dispositions.json'
export function git(root, args) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    fail('GIT_ERROR', `${args[0]}: ${error.stderr?.toString().slice(0, 500) || error.message}`)
  }
}
export function resolveBase(root, ref, env = process.env) {
  if (ref) return git(root, ['rev-parse', '--verify', `${ref}^{commit}`]).trim()
  if (env.CI || env.GITHUB_ACTIONS)
    fail('BASE_REQUIRED', 'CI requires immutable PR base/source_base')
  for (const candidate of ['origin/main', 'main']) {
    try {
      return git(root, ['merge-base', 'HEAD', candidate]).trim()
    } catch {
      /* local fallback only */
    }
  }
  fail('BASE_REQUIRED', 'pass --base <sha>')
}
export function reader(root, revision = null) {
  const modes = new Map()
  if (revision) {
    for (const item of git(root, ['ls-tree', '-r', '-z', revision]).split('\0').filter(Boolean)) {
      const match = /^(\d+) (\w+) ([a-f0-9]+)\t([\s\S]+)$/.exec(item)
      if (!match) fail('GIT_ERROR', 'invalid ls-tree')
      modes.set(match[4], { mode: match[1], type: match[2], oid: match[3] })
    }
  }
  const cache = new Map()
  const safe = (file) => {
    if (
      file.startsWith('/') ||
      file.split('/').includes('..') ||
      file.split('/').some((p) => p.startsWith('.env')) ||
      /(?:^|\/)agent-bridge-standalone\/data(?:\/|$)/.test(file)
    )
      fail('SOURCE_BOUNDARY', file)
    if (revision) {
      const info = modes.get(file)
      if (!info) return false
      if (!['100644', '100755'].includes(info.mode) || info.type !== 'blob')
        fail('NON_REGULAR_SOURCE', file)
    } else {
      let current = root
      for (const part of file.split('/')) {
        current = path.join(current, part)
        if (!existsSync(current)) {
          try {
            if (lstatSync(current).isSymbolicLink()) fail('NON_REGULAR_SOURCE', file)
          } catch (error) {
            if (error.code !== 'ENOENT') throw error
          }
          return false
        }
        const st = lstatSync(current)
        if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory()))
          fail('NON_REGULAR_SOURCE', file)
      }
      if (lstatSync(current).isDirectory()) return false
      if (!lstatSync(current).isFile()) fail('NON_REGULAR_SOURCE', file)
    }
    return true
  }
  function read(file, optional = false) {
    if (!safe(file)) {
      if (optional) return null
      fail('SOURCE_MISSING', file)
    }
    if (!cache.has(file)) {
      try {
        cache.set(
          file,
          new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
            revision
              ? execFileSync('git', ['cat-file', 'blob', modes.get(file).oid], {
                  cwd: root,
                  stdio: ['ignore', 'pipe', 'pipe'],
                  maxBuffer: 64 * 1024 * 1024,
                })
              : readFileSync(path.join(root, file))
          )
        )
      } catch (error) {
        fail('IO_ERROR', `${file}: ${error.message}`)
      }
    }
    return cache.get(file)
  }
  function files() {
    if (revision) {
      for (const [file, info] of modes)
        if (
          file.startsWith('src/') &&
          (info.mode === '160000' ||
            (info.mode === '120000' &&
              (managed(file) ||
                ['src/components', 'src/hooks', 'src/pages', 'src/lib'].includes(file))))
        )
          fail('NON_REGULAR_SOURCE', file)
      return [...modes.keys()].filter((f) => f.startsWith('src/')).sort(compare)
    }
    const list = git(root, [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      'src',
    ])
      .split('\0')
      .filter(Boolean)
    const actual = []
    function walk(dir) {
      if (!existsSync(path.join(root, dir))) return
      if (existsSync(path.join(root, dir, '.git'))) fail('NON_REGULAR_SOURCE', dir)
      if (lstatSync(path.join(root, dir)).isSymbolicLink()) fail('NON_REGULAR_SOURCE', dir)
      for (const name of readdirSync(path.join(root, dir))) {
        const f = `${dir}/${name}`,
          st = lstatSync(path.join(root, f))
        if (
          st.isSymbolicLink() &&
          (managed(f) || ['src/components', 'src/hooks', 'src/pages', 'src/lib'].includes(f))
        )
          fail('NON_REGULAR_SOURCE', f)
        if (st.isDirectory()) walk(f)
        else if (supported(f) || /\.(?:ts|tsx|mts|cts)$/.test(f)) {
          safe(f)
          actual.push(f)
        }
      }
    }
    walk('src')
    const candidates = new Set(list)
    for (const f of actual) if (!candidates.has(f)) fail('FILE_LIST_MISMATCH', f)
    return [...new Set(list)].filter((f) => actual.includes(f)).sort(compare)
  }
  function readJson(file, optional = false) {
    const text = read(file, optional)
    if (text === null) return null
    try {
      return JSON.parse(text)
    } catch {
      fail('SCHEMA_ERROR', `${file}: invalid JSON`)
    }
  }
  return { root, revision, read, files, has: safe, readJson, cache }
}
export function resolveImport(reader, from, specifier) {
  if (specifier.startsWith('node:') || (!specifier.startsWith('.') && !specifier.startsWith('@/')))
    return null
  const base = path.posix.normalize(
    specifier.startsWith('@/')
      ? `src/${specifier.slice(2)}`
      : path.posix.join(path.posix.dirname(from), specifier)
  )
  // Assets/styles/JSON are explicit non-source boundaries; never read their contents.
  if (
    /\.(?:css|scss|sass|svg|png|jpe?g|gif|webp|woff2?|ttf|json|md|txt|html)(?:\?.*)?$/.test(base) ||
    base.includes('?')
  )
    return null
  for (const candidate of [
    base,
    ...['.js', '.jsx', '.mjs', '.cjs'].map((ext) => base + ext),
    ...['.js', '.jsx', '.mjs', '.cjs'].map((ext) => `${base}/index${ext}`),
  ]) {
    if (reader.has(candidate)) {
      if (!supported(candidate)) fail('UNSUPPORTED_SOURCE_TYPE', candidate)
      return candidate
    }
  }
  fail('RETIREMENT_DEPENDENCY_UNRESOLVED', `${from} -> ${specifier}`)
}
export function imports(parsed) {
  const result = []
  for (const n of parsed.nodes) {
    if (
      ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(n.type) &&
      n.source
    )
      result.push({ node: n, specifier: n.source.value })
    if (
      n.type === 'ImportExpression' &&
      n.source.type === 'Literal' &&
      typeof n.source.value === 'string'
    )
      result.push({ node: n, specifier: n.source.value })
    if (
      n.type === 'CallExpression' &&
      n.callee.type === 'Identifier' &&
      n.callee.name === 'require' &&
      !parsed.refs.get(n.callee)?.resolved &&
      n.arguments.length === 1 &&
      n.arguments[0].type === 'Literal' &&
      typeof n.arguments[0].value === 'string'
    )
      result.push({ node: n, specifier: n.arguments[0].value })
  }
  return result
}
export function universe(read, extra = [], degraded = new Map(), scanCache = new Map()) {
  const files = read.files(),
    scans = new Map(),
    resolution = []
  for (const f of files)
    if (managed(f) && /\.(?:ts|tsx|mts|cts)$/.test(f)) fail('UNSUPPORTED_SOURCE_TYPE', f)
  const queue = [...new Set([...files.filter(supported), ...extra])].sort(compare)
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i]
    if (scans.has(file) || !read.has(file)) continue
    const cacheKey = hash([file, read.read(file)])
    if (scanCache.has(cacheKey)) {
      const scan = scanCache.get(cacheKey)
      scans.set(file, scan)
      for (const entry of imports(scan.parsed)) {
        const target = resolveImport(read, file, entry.specifier)
        resolution.push({ file, specifier: entry.specifier, target })
        if (target && !queue.includes(target)) queue.push(target)
      }
      continue
    }
    let parsed
    try {
      parsed = parseSource(file, read.read(file))
    } catch (error) {
      if (error.code !== 'PARSE_ERROR' || !degraded.has(file)) throw error
      scans.set(file, {
        parsed: { file, source: read.read(file) },
        occurrences: [],
        referenceLedger: [],
        exempt: [],
        degraded: true,
      })
      continue
    }
    const scan = scanParsed(parsed)
    scans.set(file, scan)
    scanCache.set(cacheKey, scan)
    for (const entry of imports(parsed)) {
      const target = resolveImport(read, file, entry.specifier)
      resolution.push({ file, specifier: entry.specifier, target })
      if (target && !queue.includes(target)) queue.push(target)
    }
  }
  return {
    scans,
    resolution: resolution.sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b))),
    manifest: [...scans.values()]
      .map((s) => ({ file: s.parsed.file, sourceHash: hash(s.parsed.source) }))
      .sort((a, b) => compare(a.file, b.file)),
  }
}

// Deterministic transitive source dependencies, including witness modules outside src.
export function sourceClosure(read, seeds, witness = false) {
  const files = new Set(seeds)
  for (const file of files) {
    const text = read.read(file, true)
    if (text === null || !supported(file)) continue
    const parsed = parseSource(file, text)
    if (
      witness &&
      parsed.nodes.some(
        (n) =>
          n.type === 'ImportExpression' &&
          (n.source.type !== 'Literal' || typeof n.source.value !== 'string')
      )
    )
      fail('WITNESS_ERROR', `nonliteral import in ${file}`)
    for (const entry of imports(parsed)) {
      const target = resolveImport(read, file, entry.specifier)
      if (target) files.add(target)
    }
  }
  return [...files].sort(compare)
}

// Project the import evidence reachable from checker-selected roots. Root
// selection deliberately remains outside this helper so receipt authors cannot
// shrink the evidence set.
export function subjectOutgoingResolution(read, roots) {
  if (!Array.isArray(roots) || roots.some((file) => typeof file !== 'string' || !file))
    fail('SCHEMA_ERROR', 'subject resolution roots')
  const canonicalRoots = [...new Set(roots)].sort(compare)
  const visited = new Set()
  const queue = [...canonicalRoots]
  const edgeByKey = new Map()
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i]
    if (visited.has(file)) continue
    visited.add(file)
    const text = read.read(file, true)
    if (text === null || !supported(file)) continue
    const parsed = parseSource(file, text)
    for (const { specifier } of imports(parsed)) {
      const target = resolveImport(read, file, specifier)
      const edge = { file, specifier, target }
      const key = JSON.stringify([file, specifier, target])
      edgeByKey.set(key, edge)
      if (target && !visited.has(target)) queue.push(target)
    }
  }
  return {
    roots: canonicalRoots,
    edges: [...edgeByKey.entries()].sort(([a], [b]) => compare(a, b)).map(([, edge]) => edge),
  }
}
