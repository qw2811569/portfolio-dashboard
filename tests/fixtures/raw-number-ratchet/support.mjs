// @ts-check
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  cpSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  reader,
  universe,
  TOOL_FILES,
  TEST_FILES,
} from '../../../scripts/lib/raw-number-source.mjs'
import { inventory, json, hash } from '../../../scripts/lib/raw-number-inventory.mjs'
import {
  createCensus,
  pendingDispositions,
  retirementOracle,
  resolver,
  mappings,
  kLedger,
} from '../../../scripts/lib/raw-number-retirement.mjs'
export const TOOL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
export const command = (cwd, args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
    },
  }).trim()
export function write(root, file, text) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}
export function commit(root, label) {
  command(root, ['add', '.'])
  command(root, ['-c', 'core.hooksPath=/dev/null', 'commit', '-qm', label])
  return command(root, ['rev-parse', 'HEAD'])
}
export function fixture(source, extra = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'ratchet-941-'))
  write(root, '.gitignore', 'node_modules\n.tmp\n')
  write(root, 'package.json', '{"type":"module"}\n')
  write(root, 'package-lock.json', '{}\n')
  for (const file of [...TOOL_FILES, ...TEST_FILES])
    write(root, file, readFileSync(path.join(TOOL_ROOT, file), 'utf8'))
  // Private immutable parser environment: copy the small parser closure, never symlink shared mutable deps.
  for (const n of [
    'espree',
    'acorn',
    'acorn-jsx',
    'eslint-scope',
    'eslint-visitor-keys',
    'esrecurse',
    'estraverse',
  ]) {
    const dir = path.join(TOOL_ROOT, 'node_modules', n)
    if (existsSync(dir))
      cpSync(dir, path.join(root, 'node_modules', n), { recursive: true, dereference: true })
  }
  write(root, 'src/lib/owner.js', source)
  write(
    root,
    'src/lib/numericUtils.js',
    readFileSync(path.join(TOOL_ROOT, 'src/lib/numericUtils.js'), 'utf8')
  )
  for (const [f, text] of Object.entries(extra)) write(root, f, text)
  command(root, ['init', '-q', '-b', 'main'])
  command(root, ['config', 'user.name', 'Ratchet fixture'])
  command(root, ['config', 'user.email', 'ratchet@example.test'])
  const B0 = commit(root, 'B0 source'),
    u = universe(reader(root, B0)),
    census = createCensus(B0, u),
    dispositions = pendingDispositions(census)
  write(root, 'config/raw-number-c-census.json', json(census))
  write(root, 'config/raw-number-ratchet-dispositions.json', json(dispositions))
  write(root, 'config/raw-number-ratchet-baseline.json', json(inventory(u.scans.values())))
  const base = commit(root, 'foundation')
  return {
    root,
    B0,
    base,
    census,
    dispositions,
    close: () => rmSync(root, { recursive: true, force: true }),
  }
}
export function cli(root, base, args = ['--report'], env = {}) {
  const child = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/check-raw-number-ratchet.mjs'), '--base', base, ...args],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 60000,
      maxBuffer: 16 * 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: root, ...env },
    }
  )
  let report
  try {
    report = JSON.parse(child.stdout)
  } catch {
    report = null
  }
  return { ...child, report }
}
export function eventFor(f, unit, kind = 'migrated-nullable') {
  const read = reader(f.root),
    u = universe(read),
    u0 = universe(reader(f.root, f.B0)),
    r = resolver(u, read),
    mapping = mappings(f.census, u0, u, resolver(u0, reader(f.root, f.B0))).find(
      (m) => m.censusId === unit.censusId
    )
  const oracleHash = retirementOracle(unit, mapping, kLedger(u, r, f.dispositions.helperEntries))
  return {
    eventId: hash([unit.censusId, kind]),
    censusId: unit.censusId,
    action: 'retire',
    priorEvent: null,
    kind,
    fromEvidenceHash: unit.evidenceHash,
    subjectManifest: {
      policyVersion: 'raw-number-ast-v2',
      files: [{ file: unit.file, hash: hash(reader(f.root).read(unit.file, true) ?? 'missing') }],
      resolutionHash: hash(universe(reader(f.root)).resolution),
      oracleHash,
    },
    targetRefs: [],
    contractRefs: [],
    witnessRefs: [],
    machineFindings: [],
    reviewRefs: [],
    cross_model_review: null,
    override: [],
  }
}
export function retire(f, events) {
  f.dispositions.live = f.dispositions.live.filter(
    (l) => !events.some((e) => e.censusId === l.censusId)
  )
  f.dispositions.events.push(...events)
  write(f.root, 'config/raw-number-ratchet-dispositions.json', json(f.dispositions))
  write(
    f.root,
    'config/raw-number-ratchet-baseline.json',
    json(inventory(universe(reader(f.root)).scans.values()))
  )
}

// Positive fixture reviews bind all fixture source/evidence. Negative cases remove one required member.
export function bindSubject(f, event) {
  event.subjectManifest.files = command(f.root, [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
  ])
    .split('\n')
    .filter(
      (file) => /^(?:src|api|scripts|tests|reviews)\//.test(file) || file === 'package-lock.json'
    )
    .filter((file) => reader(f.root).read(file, true) !== null)
    .map((file) => ({ file, hash: hash(reader(f.root).read(file)) }))
  if (
    !event.subjectManifest.files.some(
      (e) => e.file === f.census.units.find((u) => u.censusId === event.censusId).file
    )
  )
    event.subjectManifest.files.push({
      file: f.census.units.find((u) => u.censusId === event.censusId).file,
      hash: hash('missing'),
    })
}
