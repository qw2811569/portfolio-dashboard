#!/usr/bin/env node
// Intentionally offline: only approved files, pinned git objects and local output.
import { execFileSync } from 'node:child_process'
import {
  readFileSync,
  readdirSync,
  mkdirSync,
  lstatSync,
  existsSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { resolve, relative, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { parseAnnualSource, loadCalendarEvidence } from './lib/market-calendar-source.mjs'
import {
  parseJson,
  replayFacts,
  buildCandidate,
  sha256,
  verifyContractBytes,
  verifySourceState,
  safeEvidencePath,
  verifyStep2Bundle,
  replayStep2Archive,
  selectCompletedEvidence,
  jcs,
  STEP2_BUNDLE_SHA256,
} from './lib/shared-tw-refdata.mjs'

export const REPO_ROOT = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
export function loadInputs(inputs, root = REPO_ROOT) {
  const dir = resolve(root, inputs)
  const rel = relative(root, dir)
  if (
    rel !== 'docs/specs/shared-refdata-v1' &&
    !/^\.tmp\/shared-refdata-step1\/[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)*$/u.test(rel)
  )
    throw new Error('INPUT_SCOPE')
  const noLink = (path) => {
    let current = root
    for (const part of relative(root, path).split('/')) {
      current = join(current, part)
      if (lstatSync(current).isSymbolicLink()) throw new Error('INPUT_SYMLINK')
    }
  }
  noLink(dir)
  noLink(join(dir, 'raw-index.json'))
  noLink(join(dir, 'samples.json'))
  noLink(join(dir, 'raw'))
  const indexBytes = readFileSync(join(dir, 'raw-index.json'))
  const sampleBytes = readFileSync(join(dir, 'samples.json'))
  const index = parseJson(indexBytes.toString('utf8'))
  const samples = parseJson(sampleBytes.toString('utf8'))
  const stored = {}
  const bodies = {}
  for (const name of readdirSync(join(dir, 'raw')).sort()) {
    if (!/^[a-z0-9.-]+\.gz$/u.test(name)) throw new Error('RAW_SET')
    const path = `raw/${name}`
    noLink(join(dir, path))
    stored[path] = readFileSync(join(dir, path))
    bodies[path] = gunzipSync(stored[path], { maxOutputLength: 4 * 1024 * 1024 })
  }
  // Required by the work order: compare the ORIGINAL receipt, never a regenerated one.
  const originalManifest = execFileSync(
    'git',
    [
      'show',
      '3da9aa4974275320ad9882ed7465f38755be3240:tests/fixtures/corporate-actions/twse/MANIFEST.md',
    ],
    { cwd: root, encoding: 'utf8' }
  )
  const annual = loadCalendarEvidence(root)
  const contractBytes = readFileSync(
    join(root, 'docs/specs/2026-10-29-shared-tw-refdata-contract.md')
  )
  // Signed version stays 182d713a in candidate metadata. Its approved bytes are
  // identical in this reachable squash merge; offline clones need no orphan commit.
  const reviewedContract = execFileSync(
    'git',
    [
      'show',
      '9876d2f8e1fc4f829f526785169d4949ab03bad6:docs/specs/2026-10-29-shared-tw-refdata-contract.md',
    ],
    { cwd: root }
  )
  verifyContractBytes(contractBytes, reviewedContract)
  const inputHashes = {
    contract: sha256(contractBytes),
    rawIndex: sha256(indexBytes),
    samples: sha256(sampleBytes),
    originalManifest: sha256(originalManifest),
    annual: sha256(JSON.stringify(annual)),
  }
  return { index, samples, stored, bodies, originalManifest, annual, inputHashes }
}
function pathsIn(dir, prefix = '') {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = prefix ? `${prefix}/${name}` : name
      const st = lstatSync(join(dir, name))
      if (st.isSymbolicLink()) throw new Error('OUTPUT_SYMLINK')
      return st.isDirectory() ? pathsIn(join(dir, name), path) : [path]
    })
}
export function writeCandidate(out, files, root = REPO_ROOT, step2 = false) {
  const target = resolve(root, out)
  const rel = relative(root, target)
  if (
    !(step2
      ? /^\.tmp\/shared-refdata-step2\/[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)*$/u.test(rel)
      : /^\.tmp\/shared-refdata-step1\/[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)*$/u.test(
          rel
        )) ||
    rel.split('/').includes('..')
  )
    throw new Error('OUTPUT_SCOPE')
  if (step2 && !Object.keys(files).every(safeEvidencePath)) throw new Error('OUTPUT_FILE_SCOPE')
  let cursor = root
  for (const part of rel.split('/')) {
    cursor = join(cursor, part)
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) throw new Error('OUTPUT_SYMLINK')
  }
  if (existsSync(target)) {
    const actual = pathsIn(target)
    if (
      JSON.stringify(actual.sort()) !== JSON.stringify(Object.keys(files).sort()) ||
      actual.some((p) => !readFileSync(join(target, p)).equals(files[p]))
    )
      throw new Error('IMMUTABLE_OUTPUT')
    return
  }
  mkdirSync(target, { recursive: true })
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(target, path)), { recursive: true })
    writeFileSync(join(target, path), bytes, { flag: 'wx' })
  }
}
export function main(args) {
  if (args.length !== 5 || args[0] !== '--offline' || args[1] !== '--inputs' || args[3] !== '--out')
    throw new Error('USAGE: --offline --inputs DIR --out .tmp/shared-refdata-step1/<runId>')
  verifySourceState(
    execFileSync(
      'git',
      [
        'status',
        '--porcelain',
        '--',
        'scripts/lib/shared-tw-refdata.mjs',
        'scripts/replay-shared-tw-refdata.mjs',
        'tests/scripts/shared-tw-refdata.test.mjs',
        'tests/scripts/shared-tw-refdata-step2.test.mjs',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    )
  )
  if (/^\.tmp\/shared-refdata-step2\//u.test(relative(REPO_ROOT, resolve(REPO_ROOT, args[2])))) {
    const input = loadStep2Inputs(args[2])
    const files = buildStep2Files(input)
    writeCandidate(args[4], files, REPO_ROOT, true)
    return {
      status: 'OFFLINE_DIAGNOSTIC_NOT_A_RELEASE',
      releaseProduced: false,
      candidateSha256: sha256(files['diagnostic.json']),
      out: args[4],
    }
  }
  const input = loadInputs(args[2])
  const producerRevision = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  }).trim()
  const files = buildCandidate(
    replayFacts(input),
    input.inputHashes,
    producerRevision,
    input.stored
  )
  writeCandidate(args[4], files)
  return {
    status: 'OFFLINE_DIAGNOSTIC_NOT_A_RELEASE',
    candidateSha256: sha256(files['candidate.json']),
    releaseProduced: false,
    out: args[4],
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    process.stdout.write(`${JSON.stringify(main(process.argv.slice(2)))}\n`)
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 2
  }
}

export function loadStep2Inputs(inputs, root = REPO_ROOT) {
  const dir = resolve(root, inputs)
  const rel = relative(root, dir)
  if (!/^\.tmp\/shared-refdata-step2\/[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)*$/u.test(rel))
    throw new Error('INPUT_SCOPE')
  const read = (name) => {
    if (!safeEvidencePath(name)) throw new Error('INPUT_PATH')
    let current = root
    for (const part of relative(root, join(dir, name)).split('/')) {
      current = join(current, part)
      if (lstatSync(current).isSymbolicLink()) throw new Error('INPUT_SYMLINK')
    }
    return readFileSync(join(dir, name))
  }
  const index = parseJson(read('step2-evidence-index.json').toString('utf8'))
  if (sha256(jcs(index)) !== STEP2_BUNDLE_SHA256) throw new Error('STEP2_REVIEW_PIN')
  const files = Object.fromEntries(Object.keys(index.files).map((name) => [name, read(name)]))
  verifyStep2Bundle(index, files)
  return { index, files }
}
export function buildStep2Files(input) {
  // Filesystem/CLI output accepts only the reviewed real archive, never test pins.
  verifyStep2Bundle(input.index, input.files)
  const diagnostic = replayStep2Archive({ ...input, parseAnnual: parseAnnualSource })
  const pins = {
    contract: sha256(input.files['contract.md']),
    rawIndex: sha256(input.files['step1/raw-index.json']),
    candidate: sha256(jcs(diagnostic)),
    policy: sha256(input.files['artifacts/docs/specs/shared-refdata-v1/source-policy-step2.json']),
    rules: sha256(readFileSync(join(REPO_ROOT, 'scripts/lib/shared-tw-refdata.mjs'))),
    producer: sha256(readFileSync(join(REPO_ROOT, 'scripts/replay-shared-tw-refdata.mjs'))),
  }
  const trust = { pins, archive: input, parseAnnual: parseAnnualSource }
  const cases = []
  for (const [targetDate, axis, jobStartedAt] of [
    ['2026-10-23', 'H', '2026-10-23T18:00:00+08:00'],
    ['2026-10-23', 'N', '2026-11-04T18:00:00+08:00'],
    ['2026-10-26', 'N', '2026-11-04T18:00:00+08:00'],
    ['2027-01-01', 'N', '2027-01-01T18:00:00+08:00'],
    ['2027-01-02', 'N', '2027-01-02T18:00:00+08:00'],
  ]) {
    const days = []
    const current = new Date(`${targetDate}T00:00:00Z`)
    do {
      const date = current.toISOString().slice(0, 10)
      const market = (id) => {
        const r = diagnostic.observations.find((o) => o.sourceId === id)
        return { annualRef: { path: r.rawRef.path, bodySha256: r.rawRef.sha256 } }
      }
      days.push({ date, TWSE: market('S1-TWSE'), TPEx: market('S1') })
      current.setUTCDate(current.getUTCDate() - 1)
    } while (days.at(-1).date > '2026-10-22' && days.length < 5)
    const work = {
      targetDate,
      axis,
      lowerBound: '2026-10-22',
      phase: 'postclose',
      jobStartedAt,
      dataDeadline: jobStartedAt,
      retryUntil: jobStartedAt,
      pins,
      days,
      today: days[0],
    }
    cases.push(selectCompletedEvidence(work, trust))
  }
  const encode = (x) => Buffer.from(`${jcs(x)}\n`)
  return {
    'diagnostic.json': encode(diagnostic),
    'selection-evidence.json': encode(cases),
    'step2-evidence-index.json': encode(input.index),
    ...Object.fromEntries(Object.entries(input.files).map(([path, bytes]) => [path, bytes])),
  }
}
