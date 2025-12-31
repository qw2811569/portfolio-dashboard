// @ts-check
// Consumer witness protocol: a real module imports the owner, exports observe(input), and hand-written cases.
// Each mutant is independently materialized into a fresh source-only root; runtime failures are INVALID.
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  cpSync,
  realpathSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { sourceClosure } from './raw-number-source.mjs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { hash, json, fail } from './raw-number-inventory.mjs'
// Node 20 uses the experimental flag; never fall back to an unrestricted child.
const permissionFlag = process.allowedNodeEnvironmentFlags.has('--permission')
  ? '--permission'
  : '--experimental-permission'
export const NULL_ZERO = [null, '', ' ', false]
// Preserve observable JS types across the child JSON transport (NaN must never become null).
export function encodeObservation(value) {
  if (value === null) return { type: 'null' }
  const type = typeof value
  if (type === 'undefined') return { type }
  if (type === 'number')
    return {
      type,
      value: Number.isFinite(value) ? value : String(value),
    }
  if (type === 'string' || type === 'boolean') return { type, value }
  if (type === 'bigint') return { type, value: String(value) }
  if (Array.isArray(value)) return { type: 'array', value: Array.from(value, encodeObservation) }
  if (
    type === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  )
    return {
      type: 'object',
      value: Object.keys(value)
        .sort()
        .map((key) => [key, encodeObservation(value[key])]),
    }
  throw new TypeError('WITNESS_UNSUPPORTED_OBSERVATION')
}
function observationValue(value) {
  if (value.type === 'null') return null
  if (value.type === 'undefined') return { undefined: true }
  if (value.type === 'number' && typeof value.value !== 'number') return { number: value.value }
  if (value.type === 'array') return value.value.map(observationValue)
  if (value.type === 'object')
    return Object.fromEntries(value.value.map(([key, item]) => [key, observationValue(item)]))
  return value.value
}
export function classifyWitness(healthy, mutant, cases) {
  if (healthy.status !== 0 || mutant.status !== 0)
    return { status: 'INVALID', reason: 'runtime/import/timeout is not a kill' }
  let h, m
  try {
    h = JSON.parse(healthy.stdout)
    m = JSON.parse(mutant.stdout)
  } catch {
    return { status: 'INVALID', reason: 'invalid consumer output' }
  }
  if (h.length !== cases.length || m.length !== cases.length)
    return { status: 'INVALID', reason: 'missing cases' }
  const killed = [],
    boundaries = []
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]
    if (
      json(h[i].value) !== json(encodeObservation(c.expected)) ||
      json(h[i].operand) !== json(encodeObservation(c.operand))
    )
      return { status: 'INVALID', reason: `healthy expected/operand ${c.caseId}` }
    const difference = json(m[i].value) !== json(encodeObservation(c.expected))
    const nullZero =
      c.class === 'NULL_ZERO' &&
      (c.operand === null ||
        c.operand === false ||
        (typeof c.operand === 'string' && c.operand.trim() === ''))
    // A single dynamic occurrence on both sides is conservative and attributable.
    // Multiple executions require review; no 'any falsy probe' attribution.
    const probes = h[i].probes || [],
      changedProbes = m[i].probes || []
    const measured =
      probes.length === 1 &&
      changedProbes.length === 1 &&
      json(probes[0]) === json(changedProbes[0]) &&
      json(probes[0]) === json(encodeObservation(c.operand)) &&
      json(h[i].operand) === json(probes[0]) &&
      json(m[i].operand) === json(probes[0])
    if (difference && nullZero && measured)
      killed.push({
        caseId: c.caseId,
        class: 'NULL_ZERO',
        assertion: c.assertion,
        input: c.input,
        operand: observationValue(probes[0]),
        probe: { healthy: probes, mutant: changedProbes },
        expected: observationValue(encodeObservation(c.expected)),
        actual: observationValue(m[i].value),
      })
    boundaries.push({
      caseId: c.caseId,
      class: c.class,
      difference,
      measured,
      healthyProbes: probes,
      mutantProbes: changedProbes,
    })
  }
  return { status: killed.length ? 'M3_KILLED' : 'UNOBSERVABLE_ON_NULL', killed, boundaries }
}
const DRIVER = `import {pathToFileURL} from 'node:url';const encodeObservation=${encodeObservation.toString()};let probes=[];globalThis[process.argv[3]]=value=>{probes.push(encodeObservation(value));return value};const m=await import(pathToFileURL(process.argv[1]));const cases=JSON.parse(process.argv[2]);const results=[];for(const c of cases){probes=[];const r=await m.observe(c.input);results.push({value:encodeObservation(r.value),operand:encodeObservation(r.operand),probes})};process.stdout.write(JSON.stringify(results))`

export function runConsumerWitness({ read, universe, unit, mutant, manifest }) {
  if (mutant.status !== 'MATERIALIZED') return { status: 'MUTANT_UNMATERIALIZABLE' }
  if (!manifest?.module || !Array.isArray(manifest.cases) || !manifest.cases.length)
    fail('WITNESS_ERROR', 'module and cases required')
  for (const c of manifest.cases)
    if (
      !c.caseId ||
      !c.assertion ||
      !Object.hasOwn(c, 'expected') ||
      c.expected === undefined ||
      !['NULL_ZERO', 'REGRESSION'].includes(c.class)
    )
      fail('WITNESS_ERROR', 'case identity/assertion/class required')
  const witnessFiles = sourceClosure(
    read,
    [manifest.module, ...(manifest.dependencies || [])],
    true
  )
  if (mutant.attributable === false)
    return {
      status: 'UNOBSERVABLE_ON_NULL',
      reason: 'composite holder cannot isolate the target operand',
      mutantDiff: { range: mutant.range, before: mutant.original, after: mutant.replacement },
    }
  const root = mkdtempSync(path.join(tmpdir(), 'raw-number-consumer-'))
  try {
    writeFileSync(path.join(root, 'package.json'), '{"type":"module"}\n')
    const files = new Set([
      ...sourceClosure(read, [unit.file, mutant.file || unit.file]),
      ...witnessFiles,
    ])
    for (const file of files) {
      const text = read.read(file, true)
      if (text === null) continue // Deleted origins are bound as missing, never copied.
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      writeFileSync(path.join(root, file), text)
    }
    // No mutable dependency symlink is installed in the verifier root. Pure Node witnesses need none.
    // Explicit dependency bundles may be copied by a product witness, with a separately frozen environment.
    if (manifest.dependencyBundle && manifest.dependencyBundle !== 'node_modules')
      fail('WITNESS_ERROR', 'dependency bundle must be frozen node_modules')
    if (manifest.dependencyBundle) {
      const bundle = realpathSync(path.join(read.root, manifest.dependencyBundle))
      cpSync(bundle, path.join(root, 'node_modules'), {
        recursive: true,
        dereference: true,
        errorOnExist: true,
        filter: (file) => {
          if (path.basename(file).startsWith('.env')) return false
          const actual = realpathSync(file)
          if (actual !== bundle && !actual.startsWith(bundle + path.sep))
            fail('WITNESS_DEPENDENCY_BOUNDARY', 'dependency link escapes the approved bundle')
          return true
        },
      })
    }
    const file = mutant.file || unit.file
    const source = read.read(file)
    if (!mutant.probeRange || mutant.probeRange.length !== 2)
      return { status: 'UNOBSERVABLE_ON_NULL', reason: 'slot probe unavailable' }
    const probeKey = `__jcv941_${randomUUID()}`
    const probe = (argument) => `globalThis[${JSON.stringify(probeKey)}](${argument})`
    const [start, end] = mutant.probeRange
    const healthySource =
      source.slice(0, start) + probe(source.slice(start, end)) + source.slice(end)
    const changedSource =
      source.slice(0, mutant.range[0]) +
      `Number(${probe(mutant.headArgument)})` +
      source.slice(mutant.range[1])
    const run = () =>
      spawnSync(
        process.execPath,
        [
          permissionFlag,
          `--allow-fs-read=${realpathSync(root)}`,
          '--input-type=module',
          '-e',
          DRIVER,
          path.join(root, manifest.module),
          JSON.stringify(manifest.cases),
          probeKey,
        ],
        {
          cwd: root,
          encoding: 'utf8',
          timeout: 30000,
          env: { PATH: process.env.PATH, HOME: root, NODE_ENV: 'test' },
          maxBuffer: 4 * 1024 * 1024,
        }
      )
    writeFileSync(path.join(root, file), healthySource)
    const healthy = run()
    writeFileSync(path.join(root, file), changedSource)
    const changed = run(),
      classification = classifyWitness(healthy, changed, manifest.cases)
    return {
      probeVersion: 1,
      censusId: unit.censusId,
      slotId: hash([unit.censusId, unit.slot]),
      mutantKind: mutant.mutantKind,
      mutantHash: mutant.hash,
      mutantDiff: { range: mutant.range, before: mutant.original, after: mutant.replacement },
      B0Argument: mutant.B0Argument,
      headArgument: mutant.headArgument,
      healthyExit: healthy.status,
      mutantExit: changed.status,
      healthyStderr: healthy.stderr,
      mutantStderr: changed.stderr,
      manifestHash: hash(manifest),
      consumerManifest: manifest,
      sourceManifest: [
        ...universe.manifest,
        ...sourceClosure(read, [manifest.module, ...(manifest.dependencies || [])])
          .filter((file) => !universe.manifest.some((f) => f.file === file))
          .map((file) => ({ file, sourceHash: hash(read.read(file)) })),
      ],
      sourceManifestHash: hash([
        ...universe.manifest,
        ...sourceClosure(read, [manifest.module, ...(manifest.dependencies || [])])
          .filter((file) => !universe.manifest.some((f) => f.file === file))
          .map((file) => ({ file, sourceHash: hash(read.read(file)) })),
      ]),
      ...classification,
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
export function verifyWitnessReceipt(receipt, expected) {
  return (
    expected.attributable !== false &&
    receipt.censusId === expected.censusId &&
    receipt.mutantKind === expected.mutantKind &&
    receipt.mutantHash === expected.hash &&
    receipt.status === 'M3_KILLED' &&
    receipt.probeVersion === 1 &&
    receipt.healthyExit === 0 &&
    receipt.mutantExit === 0 &&
    receipt.killed?.some(
      (k) =>
        k.class === 'NULL_ZERO' &&
        k.assertion &&
        k.probe?.healthy?.length === 1 &&
        k.probe?.mutant?.length === 1 &&
        json(k.probe.healthy[0]) === json(encodeObservation(k.operand)) &&
        json(k.probe.mutant[0]) === json(encodeObservation(k.operand)) &&
        json(k.expected) !== json(k.actual) &&
        (k.operand === null ||
          k.operand === false ||
          (typeof k.operand === 'string' && k.operand.trim() === ''))
    )
  )
}
