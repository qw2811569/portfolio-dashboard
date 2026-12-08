#!/usr/bin/env node
// Linux only: static verification includes flock and /proc locking/process witnesses.
// @ts-check
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  hash,
  json,
  fail,
  POLICY,
  managed,
  inventory,
  compare,
  globalNumber,
  canonical,
  parserVersions,
} from './lib/raw-number-inventory.mjs'
import {
  reader,
  universe,
  resolveBase,
  git,
  BASELINE,
  CENSUS,
  DISPOSITIONS,
  TOOL_FILES,
  TEST_FILES,
  sourceClosure,
} from './lib/raw-number-source.mjs'
import {
  createCensus,
  pendingDispositions,
  resolver,
  kLedger,
  mappings,
  conservation,
  targetsInHolder,
  materializeMutant,
  operand,
  retirementOracle,
} from './lib/raw-number-retirement.mjs'
import {
  validateBaseline,
  allowance,
  growth,
  migration,
  validateCensus,
  validateDispositions,
  activeEvents,
  subjectFresh,
  validReview,
  validIntentional,
  independentModels,
  SUBJECT_RESOLUTION_SCOPE,
} from './lib/raw-number-state.mjs'
import { atomicWrite, requireLinux } from './lib/raw-number-atomic.mjs'
import { verifyWitnessReceipt, runConsumerWitness } from './lib/raw-number-witness.mjs'
const PUBLIC_SNAPSHOT_REBASELINE_BASE = '0023e6296f58f837ae7bd7b1ddd83f00eac9e5fe'
const ARCHIVED_PRIVATE_B0 = '1b214cd52a1bb317367b9d99073960cf8a130420'
export function parseRatchetCli(argv = process.argv.slice(2), env = process.env) {
  let mode = 'check',
    baseRef = env.RAW_NUMBER_RATCHET_BASE_REF || null,
    chosen = false
  const modes = {
    '--bootstrap-census': 'bootstrap',
    '--update': 'update',
    '--report': 'report',
    '--prepare-dispositions': 'prepare',
    '--refresh': 'refresh',
    '--closure': 'closure',
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--base' || a.startsWith('--base=')) {
      baseRef = a === '--base' ? argv[++i] : a.slice(7)
      if (!baseRef || baseRef.startsWith('--')) fail('CLI_ERROR', '--base requires revision')
      continue
    }
    if (modes[a]) {
      if (chosen) fail('CLI_ERROR', 'modes are mutually exclusive')
      chosen = true
      mode = modes[a]
      if (a === '--closure' && argv[++i] !== 'C') fail('CLI_ERROR', 'only --closure C')
      continue
    }
    fail('CLI_ERROR', `unknown argument ${a}`)
  }
  return { mode, baseRef }
}
function outputSkeleton(mode, baseCommit = null) {
  return {
    schemaVersion: 2,
    status: 'ERROR',
    mode,
    baseCommit,
    B0: null,
    policy: POLICY,
    inputs: null,
    coverage: null,
    inventory: null,
    watchInventory: null,
    delta: null,
    migration: null,
    census: null,
    mappings: null,
    KLedger: null,
    dispositionSummary: null,
    violations: [],
  }
}
export function evaluate(root, cli, env = process.env) {
  requireLinux()
  const versions = parserVersions()
  const baseCommit = resolveBase(root, cli.baseRef, env),
    baseRead = reader(root, baseCommit),
    headRead = reader(root)
  const report = outputSkeleton(cli.mode, baseCommit),
    violations = report.violations
  const baseStored = baseRead.readJson(BASELINE, true),
    existing = headRead.readJson(BASELINE, true)
  const rawBaseCensus = baseRead.readJson(CENSUS, true)
  const isPublicSnapshotRebaseline =
    baseCommit === PUBLIC_SNAPSHOT_REBASELINE_BASE &&
    rawBaseCensus?.B0 === ARCHIVED_PRIVATE_B0
  const degraded = new Map()
  if (baseStored?.version === 2) {
    validateBaseline(baseStored)
    for (const f of baseStored.fileCoverage) degraded.set(f.file, f)
  }
  const scanCache = new Map()
  let baseU = universe(baseRead, [], degraded, scanCache),
    headU = universe(headRead, [...baseU.scans.keys()], new Map(), scanCache)
  const extra = [...new Set([...baseU.scans.keys(), ...headU.scans.keys()])]
  baseU = universe(baseRead, extra, degraded, scanCache)
  headU = universe(headRead, extra, new Map(), scanCache)
  const current = inventory(headU.scans.values()),
    baseInventory = inventory(baseU.scans.values())
  const badFiles = [...baseU.scans.values()].filter((s) => s.degraded).map((s) => s.parsed.file)
  for (const file of badFiles) {
    if (!headU.scans.has(file))
      fail('PARSE_ERROR', `${file}: degraded recovery requires parseable H`)
    baseInventory.entries.push(...baseStored.entries.filter((e) => e.file === file))
    violations.push({ code: 'BASE_PARSE_DEGRADED', path: file, severity: 'warning' })
  }
  let allowed
  if (baseStored?.version === 1) {
    report.migration = migration(baseStored, baseU)
    allowed = new Map(baseInventory.entries.map((e) => [e.debtKey, e.count]))
  } else if (baseStored?.version === 2 && !isPublicSnapshotRebaseline) {
    allowed = allowance(baseStored, baseInventory)
    if (json(baseStored) !== json(baseInventory))
      violations.push({ code: 'BASE_DRIFT', severity: 'warning' })
  } else if (!baseStored || isPublicSnapshotRebaseline) {
    const history = isPublicSnapshotRebaseline
      ? ''
      : git(root, ['log', '--format=%H', baseCommit, '--', BASELINE]).trim()
    if (history) fail('BASELINE_REMOVED', 'source bootstrap allowed only before first introduction')
    allowed = new Map(baseInventory.entries.map((e) => [e.debtKey, e.count]))
  } else fail('POLICY_MISMATCH', 'base schema')
  violations.push(...growth(current, allowed))
  if (existing?.version === 2) validateBaseline(existing)
  else if (existing && !(existing.version === 1 && baseStored?.version === 1))
    fail('POLICY_MISMATCH', 'head baseline schema')
  if (!existing || json(existing) !== json(current))
    violations.push({ code: 'STALE_BASELINE', path: BASELINE })
  if (cli.mode === 'bootstrap') {
    if (
      !isPublicSnapshotRebaseline &&
      (baseRead.read(CENSUS, true) !== null ||
        git(root, ['log', '--format=%H', baseCommit, '--', CENSUS]).trim())
    )
      fail('APPEND_ONLY_VIOLATION', 'bootstrap only before census introduction in base history')
    const prior = headRead.readJson(DISPOSITIONS, true)
    if (
      !isPublicSnapshotRebaseline &&
      prior &&
      (prior.events.length ||
        prior.helperEntries.length ||
        prior.proposals.length ||
        prior.live.some(
          (l) => l.status !== 'pending' || l.evidenceRefs.length || l.reviewRefs.length
        ))
    )
      fail('BOOTSTRAP_REVIEWED_STATE', 'refuse to overwrite reviewed dispositions')
    if (growth(current, allowed).length || badFiles.length)
      fail('BOOTSTRAP_SOURCE_CHANGED', 'foundation cannot grow debt or use degraded source')
    const census = createCensus(baseCommit, universe(baseRead))
    // Each file is atomic. Readers fail closed on a partial multi-file bootstrap; rerun is idempotent.
    const checkInputs = () => {
      for (const [file, text] of headRead.cache)
        if (
          ![CENSUS, DISPOSITIONS, BASELINE].includes(file) &&
          reader(root).read(file, true) !== text
        )
          fail('INPUT_CHANGED', file)
    }
    atomicWrite(root, CENSUS, census, checkInputs)
    atomicWrite(root, DISPOSITIONS, pendingDispositions(census), checkInputs)
    atomicWrite(root, BASELINE, current, checkInputs)
    return evaluate(root, { ...cli, mode: 'check' }, env)
  }
  const census = headRead.readJson(CENSUS, true)
  if (!census)
    fail('CENSUS_REQUIRED', 'foundation must supply frozen census and pending dispositions')
  const B0 = resolveBase(root, census.B0, {}),
    originRead = reader(root, B0),
    originU = universe(originRead, extra, new Map(), scanCache)
  validateCensus(census, createCensus(B0, universe(originRead, [], new Map(), scanCache)))
  const oldCensus = isPublicSnapshotRebaseline ? null : rawBaseCensus
  if (oldCensus && json(oldCensus) !== json(census))
    fail('APPEND_ONLY_VIOLATION', 'census cannot be reset')
  if (!oldCensus && B0 !== baseCommit)
    fail('CENSUS_ORIGIN_MISMATCH', 'foundation B0 must equal immutable base')
  const dispositions = headRead.readJson(DISPOSITIONS),
    baseDispositions = isPublicSnapshotRebaseline ? null : baseRead.readJson(DISPOSITIONS, true)
  const active = validateDispositions(dispositions, census, baseDispositions)
  const oldActive = baseDispositions ? activeEvents(baseDispositions) : new Map()
  // Author lists may add bindings; independently derived requirements and the
  // approved BASE witness closure cannot be removed by editing HEAD receipts.
  const subjectContext = (unit, subject, discoveredTargets = [], previous = null) => {
    const prior = previous || oldActive.get(unit.censusId)
    const approved = prior && validReview(prior, baseRead) ? prior : null
    const seeds = [
      unit.file,
      ...discoveredTargets,
      ...(subject.targetRefs || []).map((ref) => ref.file),
      ...TOOL_FILES,
      'package-lock.json',
    ].filter(Boolean)
    if (approved && Object.hasOwn(approved.subjectManifest, 'resolutionScope')) {
      if (approved.subjectManifest.resolutionScope !== SUBJECT_RESOLUTION_SCOPE)
        fail('SCHEMA_ERROR', 'unknown approved subject resolution scope')
      // These roots were independently checked and approved in immutable BASE.
      // Retain their requirements across later base advances; never inherit the
      // current author's roots or reinterpret a legacy global manifest as roots.
      const inherited = approved.subjectManifest.resolutionRoots
      if (
        !Array.isArray(inherited) ||
        inherited.some((file) => typeof file !== 'string' || !file) ||
        json(inherited) !== json([...new Set(inherited)].sort(compare))
      )
        fail('SCHEMA_ERROR', 'approved subject roots must be canonical')
      seeds.push(...inherited)
    }
    const addEvidence = (source, evidence, historical) => {
      const refs = [
        ...(evidence.contractRefs || []),
        ...(evidence.witnessRefs || []),
        ...(evidence.testRefs || []),
      ]
      seeds.push(...refs)
      seeds.push(...sourceClosure(source, evidence.testRefs || [], true))
      if (historical) seeds.push(...sourceClosure(source, refs))
      for (const ref of evidence.witnessRefs || []) {
        let receipt
        const text = source.read(ref, true)
        if (text === null) continue
        try {
          receipt = JSON.parse(text)
        } catch {
          continue // Non-JSON evidence is still bound as an ordinary file.
        }
        if (receipt.consumerManifest?.module) {
          const witnessSeeds = [
            receipt.consumerManifest.module,
            ...(receipt.consumerManifest.dependencies || []),
          ]
          // Only JSON decoding is optional; resolution/parse failures must escape.
          seeds.push(...sourceClosure(source, witnessSeeds, true))
        }
      }
    }
    addEvidence(headRead, subject, false)
    if (approved) addEvidence(baseRead, approved, true)
    const roots = sourceClosure(headRead, seeds)
    return { roots, requiredFiles: roots }
  }
  const priorIntentional = (unit) => {
    const live = baseDispositions?.live.find((entry) => entry.censusId === unit.censusId)
    return (live?.evidenceRefs || []).flatMap((ref) => {
      const text = baseRead.read(ref, true)
      if (text === null) return []
      let receipt
      try {
        receipt = JSON.parse(text)
      } catch {
        return []
      }
      return receipt?.censusId === unit.censusId && validReview(receipt, baseRead) ? [receipt] : []
    })
  }
  const resolveH = resolver(headU, headRead),
    resolveB = resolver(baseU, baseRead),
    resolve0 = resolver(originU, originRead)
  const targetRequirements = (parsed, target) => {
    const files = [parsed.file]
    const helper = resolveH.helper(parsed, target, dispositions.helperEntries)
    if (helper)
      files.push(
        helper.file,
        ...(helper.entry?.contractRefs || []),
        ...(helper.entry?.reviewRefs || [])
      )
    return files
  }
  const map = mappings(census, originU, headU, resolve0)
  for (const mapping of map) {
    const event = active.get(mapping.censusId),
      override = event?.override.find((o) => o.code === 'LINEAGE_OVERRIDE')
    if (!override) continue
    const unit = census.units.find((u) => u.censusId === mapping.censusId),
      parsed = headU.scans.get(unit.file)?.parsed
    const holder = parsed?.nodes.find(
      (n) =>
        json(n.range) === json(override.alternative?.span) && parsed.owners.get(n) === unit.owner
    )
    const targetFiles = new Set()
    if (holder)
      for (const target of targetsInHolder(
        parsed,
        holder,
        resolveH,
        event.kind,
        unit,
        dispositions.helperEntries
      ))
        for (const file of targetRequirements(parsed, target)) targetFiles.add(file)
    const machine = { state: mapping.state, holder: mapping.holder?.range || null }
    if (
      override.machineMappingHash !== hash(machine) ||
      !override.rationale ||
      json(override.positions) !==
        json([{ file: override.alternative?.file, span: override.alternative?.span }]) ||
      !event.subjectManifest.files.some((f) => f.file === override.alternative?.file) ||
      !validReview(event, headRead) ||
      subjectFresh(event, headRead, headU.resolution, subjectContext(unit, event, targetFiles))
        .length
    )
      continue
    if (!holder || override.alternative.file !== unit.file)
      fail('SCHEMA_ERROR', 'lineage override must name one exact holder in the same file/owner')
    mapping.machineMapping = machine
    mapping.state = 'mapped'
    mapping.holder = holder
    violations.push({
      code: 'LINEAGE_OVERRIDE',
      censusId: unit.censusId,
      machineMapping: machine,
      alternative: override.alternative,
      rationale: override.rationale,
      status: 'REVIEW_ACCEPTED',
    })
  }
  const mappedSpans = new Set()
  for (const m of map)
    if (m.holder) {
      const unit = census.units.find((u) => u.censusId === m.censusId),
        key = json([unit.file, m.holder.range])
      if (mappedSpans.has(key))
        violations.push({ code: 'DUPLICATE_SLOT_CLAIM', censusId: m.censusId })
      mappedSpans.add(key)
    }
  const ledgerCache = new Map()
  const ledger = (u, r, helpers = []) => {
    const key = hash([u.manifest, u.resolution, helpers])
    if (!ledgerCache.has(key)) ledgerCache.set(key, kLedger(u, r, helpers))
    return ledgerCache.get(key)
  }
  const ledgers = {
    B0: ledger(originU, resolve0, baseDispositions?.helperEntries),
    B: ledger(baseU, resolveB, baseDispositions?.helperEntries),
    H: ledger(headU, resolveH, dispositions.helperEntries),
  }
  const retired = [],
    claims = []
  for (const unit of census.units) {
    const event = active.get(unit.censusId)
    if (!event) continue
    const mapping = map.find((m) => m.censusId === unit.censusId)
    const item = {
      censusId: unit.censusId,
      originFile: unit.file,
      originOwner: unit.owner,
      operand: unit.operand,
      mapped: mapping.state === 'mapped',
      kind: event.kind,
    }
    ;(oldActive.has(unit.censusId) ? retired : claims).push(item)
  }
  const claimedTargets = new Set(),
    stale = [],
    eventFindings = []
  for (const unit of census.units) {
    const mapping = map.find((m) => m.censusId === unit.censusId),
      scan = headU.scans.get(unit.file),
      event = active.get(unit.censusId)
    const originalParsed = originU.scans.get(unit.file)?.parsed
    let originHolder = originalParsed?.ast
    for (const [key, index] of [...unit.statementSlot, ...unit.slot])
      originHolder = index === null ? originHolder?.[key] : originHolder?.[key]?.[index]
    const raw = scan?.occurrences.filter((o) => o.debtKey === unit.originDebtKey) || []
    const holderRaw = mapping.holder && raw.some((o) => o.node === mapping.holder)
    if (!event) {
      const live = dispositions.live.find((l) => l.censusId === unit.censusId)
      // All unchanged occurrences of an indistinguishable debt group remain live; no ID is retired by ordering.
      const group = census.units.filter((u) => u.originDebtKey === unit.originDebtKey),
        liveGroup = group.filter((u) => !active.has(u.censusId))
      if (!holderRaw && raw.length < liveGroup.length)
        violations.push({
          code: badFiles.includes(unit.file)
            ? 'C_RETIREMENT_UNVERIFIABLE'
            : 'C_RETIREMENT_REQUIRED',
          censusId: unit.censusId,
          path: unit.file,
        })
      if (raw.length !== group.length && !holderRaw && mapping.state === 'AMBIGUOUS_LINEAGE')
        violations.push({ code: 'AMBIGUOUS_LINEAGE', censusId: unit.censusId })
      if (holderRaw) {
        const currentOccurrence = raw.find((o) => o.node === mapping.holder)
        if (live.evidenceHash !== currentOccurrence.evidenceHash) stale.push(unit.censusId)
      }
      if (
        live.status === 'intentional-exact' &&
        !validIntentional(
          unit,
          live,
          raw.find((o) => o.node === mapping.holder),
          headRead,
          headU.resolution,
          (receipt) => {
            const context = subjectContext(unit, receipt)
            // All approved intentional receipts remain roots even when HEAD
            // removes their test/consumer references.
            for (const prior of priorIntentional(unit)) {
              const previous = subjectContext(unit, receipt, [], prior)
              context.roots.push(...previous.roots)
            }
            context.roots = [...new Set(context.roots)].sort(compare)
            context.requiredFiles = context.roots
            return context
          }
        )
      )
        violations.push({ code: 'INTENTIONAL_REVIEW_REQUIRED', censusId: unit.censusId })
      continue
    }
    const local = []
    if (event.fromEvidenceHash !== unit.evidenceHash)
      local.push({ code: 'EVIDENCE_ORIGIN_MISMATCH' })
    if (
      holderRaw ||
      raw.length >= census.units.filter((u) => u.originDebtKey === unit.originDebtKey).length
    )
      local.push({ code: 'CLAIMED_UNIT_IS_LIVE' })
    if (badFiles.includes(unit.file)) local.push({ code: 'C_RETIREMENT_UNVERIFIABLE' })
    const result = conservation({
      unit,
      retired,
      claims,
      base: ledgers.B,
      origin: ledgers.B0,
      head: ledgers.H,
      mapped: mapping.state === 'mapped',
      kind: event.kind,
    })
    local.push(...result.findings)
    let target = null,
      targetParsed = scan?.parsed
    const targetFiles = new Set(event.targetRefs.map((ref) => ref.file))
    if (event.kind === 'code-deleted') {
      if (mapping.state === 'mapped' && result.originHead.length)
        local.push({ code: 'CODE_DELETED_NOT_ADMISSIBLE' })
    } else {
      let targets =
        mapping.state === 'mapped'
          ? targetsInHolder(
              scan.parsed,
              mapping.holder,
              resolveH,
              event.kind,
              unit,
              dispositions.helperEntries
            )
          : []
      if (mapping.state !== 'mapped') {
        for (const s of headU.scans.values())
          for (const n of s.parsed.nodes || [])
            if (
              resolveH.helper(s.parsed, n, dispositions.helperEntries)?.kind === event.kind &&
              operand(s.parsed, n.arguments[0]) === unit.operand
            ) {
              const ref = event.targetRefs.find(
                (r) => r.file === s.parsed.file && json(r.span) === json(n.range)
              )
              const oldHelper = originU.scans
                .get(s.parsed.file)
                ?.parsed.nodes?.some(
                  (o) =>
                    resolve0.helper(originU.scans.get(s.parsed.file).parsed, o) &&
                    hash(canonical(o)) === hash(canonical(n))
                )
              if (ref && !oldHelper) targets.push({ node: n, parsed: s.parsed })
            }
      }
      if (mapping.state === 'mapped')
        targets = targets.map((node) => ({ node, parsed: scan.parsed }))
      const chosen = targets.length === 1 ? targets[0] : null
      target = chosen?.node || null
      targetParsed = chosen?.parsed || targetParsed
      if (target) {
        for (const file of targetRequirements(targetParsed, target)) targetFiles.add(file)
      }
      if (!target) local.push({ code: 'M2_TARGET_REQUIRED' })
      if (target && mapping.state !== 'mapped') {
        const key = json([targetParsed.file, target.range])
        if (
          claimedTargets.has(key) ||
          map.some(
            (m) =>
              m.holder &&
              m.state === 'mapped' &&
              targetsInHolder(
                headU.scans.get(census.units.find((u) => u.censusId === m.censusId).file).parsed,
                m.holder,
                resolveH,
                event.kind,
                unit,
                dispositions.helperEntries
              ).some(
                (n) =>
                  headU.scans.get(census.units.find((u) => u.censusId === m.censusId).file).parsed
                    .file === targetParsed.file && n === target
              )
          )
        )
          local.push({ code: 'EXCLUSIVE_TARGET_REQUIRED' })
        claimedTargets.add(key)
      }
      const mutant = materializeMutant(unit, mapping, target, targetParsed)
      if (mutant.status !== 'MATERIALIZED') local.push({ code: 'MUTANT_UNMATERIALIZABLE' })
      else {
        let killed = false
        for (const ref of event.witnessRefs) {
          const priorApproved =
            oldActive.get(unit.censusId)?.eventId === event.eventId &&
            validReview(oldActive.get(unit.censusId), baseRead)
          // Historical witness identity comes from the approved base receipt, never head.
          const approved = priorApproved ? oldActive.get(unit.censusId) : null
          const approvedRef = approved?.witnessRefs[event.witnessRefs.indexOf(ref)]
          const receipt = approvedRef ? baseRead.readJson(approvedRef) : headRead.readJson(ref)
          const headProductFiles = new Set(sourceClosure(headRead, [unit.file, ...targetFiles]))
          const productFiles = new Set(
            sourceClosure(baseRead, [unit.file, ...targetFiles]).filter((file) =>
              headProductFiles.has(file)
            )
          )
          const frozenFiles = priorApproved
            ? new Set(
                sourceClosure(
                  baseRead,
                  [
                    receipt.consumerManifest?.module,
                    ...(receipt.consumerManifest?.dependencies || []),
                  ].filter(Boolean),
                  true
                ).filter(
                  (file) => file === receipt.consumerManifest?.module || !productFiles.has(file)
                )
              )
            : new Set()
          const witnessRead = {
            ...headRead,
            read: (file, optional = false) =>
              frozenFiles.has(file) ? baseRead.read(file, optional) : headRead.read(file, optional),
          }
          const runtimeFresh = sourceClosure(
            headRead,
            [
              unit.file,
              receipt.consumerManifest?.module,
              ...(receipt.consumerManifest?.dependencies || []),
              ...[...targetFiles].filter((file) => /\.(?:js|jsx|mjs|cjs)$/.test(file)),
            ].filter(Boolean)
          ).every(
            (file) =>
              headRead.read(file, true) === null ||
              receipt.sourceManifest?.some(
                (s) =>
                  s.file === file && s.sourceHash === hash(headRead.read(file, true) ?? 'missing')
              )
          )
          if (
            receipt.sourceManifestHash === hash(receipt.sourceManifest) &&
            (runtimeFresh || priorApproved) &&
            receipt.manifestHash === hash(receipt.consumerManifest) &&
            verifyWitnessReceipt(receipt, {
              ...mutant,
              hash: priorApproved ? receipt.mutantHash : mutant.hash,
              censusId: unit.censusId,
            })
          ) {
            if (env.CI || env.GITHUB_ACTIONS || priorApproved) {
              const rerun = runConsumerWitness({
                read: witnessRead,
                universe: headU,
                unit,
                mutant,
                manifest: receipt.consumerManifest,
              })
              killed ||=
                rerun.status === 'M3_KILLED' &&
                (priorApproved || rerun.mutantHash === receipt.mutantHash)
            } else killed = true
          }
        }
        if (!killed) local.push({ code: 'UNOBSERVABLE_ON_NULL' })
      }
    }
    const context = subjectContext(unit, event, targetFiles)
    const requiredFiles = [...context.requiredFiles]
    // Discover witness modules/dependencies from receipts, never from the author's subject list.
    for (const ref of event.witnessRefs) {
      let receipt
      try {
        receipt = JSON.parse(headRead.read(ref))
      } catch {
        continue
      }
      if (receipt.consumerManifest?.module)
        requiredFiles.push(
          ...sourceClosure(
            headRead,
            [receipt.consumerManifest.module, ...(receipt.consumerManifest.dependencies || [])],
            true
          )
        )
    }
    const missingFiles = [...new Set(requiredFiles)].filter(
      (file) => !event.subjectManifest.files.some((f) => f.file === file)
    )
    if (missingFiles.length)
      local.push({ code: 'SUBJECT_MANIFEST_INCOMPLETE', files: missingFiles })
    const oracleHash = retirementOracle(unit, mapping, ledgers.H)
    const fresh = subjectFresh(event, headRead, headU.resolution, context)
    if (event.subjectManifest.oracleHash !== oracleHash) fresh.push('M1-M4-oracle')
    const reviewed = validReview(event, headRead)
    if (fresh.length) local.push({ code: 'STALE_EVIDENCE', dependencies: fresh })
    if (!reviewed) local.push({ code: 'REVIEW_REQUIRED' })
    if (
      !event.contractRefs.length ||
      !event.witnessRefs.length ||
      !event.subjectManifest.files.some((f) => f.file === unit.file)
    )
      local.push({ code: 'RETIREMENT_EVIDENCE_REQUIRED' })
    for (const finding of local) {
      const overridable = [
        'C_RETIREMENT_TRANSFERRED',
        'UNOBSERVABLE_ON_NULL',
        'MUTANT_UNMATERIALIZABLE',
        'M2_TARGET_REQUIRED',
      ].includes(finding.code)
      finding.positions ||= [
        {
          file: targetParsed?.file || unit.file,
          owner: unit.owner,
          span: target?.range || mapping.holder?.range || originHolder?.range,
          revision: target || mapping.holder ? 'H' : B0,
          roles: [finding.code],
        },
      ]
      const accepted =
        reviewed &&
        !fresh.length &&
        overridable &&
        event.override?.some(
          (o) =>
            o.code === finding.code &&
            o.findingHash === hash(finding) &&
            json(o.positions) === json(finding.positions) &&
            o.positions?.every((p) => event.subjectManifest.files.some((f) => f.file === p.file)) &&
            o.rationale
        )
      const prior = oldActive.get(unit.censusId),
        priorReview = prior?.cross_model_review
      const historical =
        priorReview?.verdict === 'ACCEPT' &&
        independentModels(priorReview) &&
        priorReview.subjectManifestHash === hash(prior.subjectManifest) &&
        prior.reviewRefs.includes(priorReview.evidenceRef) &&
        local.every((v) => v.code === 'STALE_EVIDENCE') &&
        !growth(current, allowed).length &&
        !badFiles.includes(unit.file)
      const entry = {
        ...finding,
        censusId: unit.censusId,
        path: unit.file,
        status: accepted ? 'REVIEW_ACCEPTED' : historical ? 'STALE_EVIDENCE' : 'BLOCKED',
        ...(historical && !accepted ? { severity: 'warning' } : {}),
      }
      violations.push(entry)
      if (historical && !accepted) stale.push(unit.censusId)
    }
    eventFindings.push({
      censusId: unit.censusId,
      mapping: mapping.state,
      oracleHash,
      conservation: result,
    })
  }
  // Extra C must never be silently omitted from the census even when a baseline was forged.
  const headC = current.entries.filter((e) => e.family === 'C')
  for (const e of headC)
    if (!census.units.some((u) => u.originDebtKey === e.debtKey))
      violations.push({ code: 'ORPHAN_C', debtKey: e.debtKey, path: e.file })
  if (cli.mode === 'closure') {
    for (const live of dispositions.live)
      if (live.status !== 'intentional-exact')
        violations.push({ code: 'CLOSURE_PENDING', censusId: live.censusId })
    for (const id of stale) violations.push({ code: 'CLOSURE_STALE', censusId: id })
    if (badFiles.length) violations.push({ code: 'CLOSURE_DEGRADED' })
    for (const m of map)
      if (m.state === 'AMBIGUOUS_LINEAGE')
        violations.push({ code: 'CLOSURE_AMBIGUOUS', censusId: m.censusId })
  }
  const inputs = {
    sources: headU.manifest,
    tools: TOOL_FILES.map((file) => ({ file, hash: hash(headRead.read(file)) })),
    tests: TEST_FILES.map((file) => ({ file, hash: hash(headRead.read(file)) })),
    lockHash: hash(headRead.read('package-lock.json', true) || ''),
    parser: `espree@${versions.espree}`,
    scope: `eslint-scope@${versions['eslint-scope']}`,
    visitorKeys: `eslint-visitor-keys@${versions['eslint-visitor-keys']}`,
    node: process.versions.node,
    resolutionHash: hash(headU.resolution),
  }
  Object.assign(report, {
    B0,
    inputs,
    coverage: current.fileCoverage,
    inventory: {
      ...current,
      references: [...headU.scans.values()]
        .filter((s) => managed(s.parsed.file))
        .map((s) => ({ file: s.parsed.file, ledger: s.referenceLedger, exempt: s.exempt })),
      occurrences: [...headU.scans.values()]
        .filter((s) => managed(s.parsed.file))
        .flatMap((s) =>
          s.occurrences.map((o) => ({
            file: o.file,
            debtKey: o.debtKey,
            owner: o.owner,
            span: o.range,
            loc: o.loc,
            familyReason: o.familyReason,
            evidenceHash: o.evidenceHash,
            statementHash: hash(o.statement),
            slot: o.slot,
          }))
        ),
    },
    watchInventory: [...headU.scans.values()]
      .filter((s) => !managed(s.parsed.file))
      .map((s) => ({
        file: s.parsed.file,
        occurrences: s.occurrences.map((o) => ({
          debtKey: o.debtKey,
          family: o.family,
          span: o.range,
        })),
        references: s.referenceLedger,
      })),
    delta: { newSites: growth(current, allowed) },
    census: { originDigest: census.originDigest, units: census.units.length },
    mappings: map.map((m) => ({
      censusId: m.censusId,
      state: m.state,
      holder: m.holder?.range || null,
      ...(m.machineMapping ? { machineMapping: m.machineMapping } : {}),
    })),
    KLedger: { ...ledgers, events: eventFindings },
    dispositionSummary: {
      live: dispositions.live.length,
      retired: active.size,
      pending: dispositions.live.filter((l) => l.status === 'pending').length,
      stale: [...new Set(stale)].sort(compare),
    },
  })
  const blockers = () =>
    violations.filter((v) => v.severity !== 'warning' && v.status !== 'REVIEW_ACCEPTED')
  if (['update', 'refresh', 'prepare'].includes(cli.mode)) {
    const proposalMode = cli.mode === 'prepare' || cli.mode === 'refresh'
    const soft = new Set([
      'STALE_BASELINE',
      ...(proposalMode ? ['C_RETIREMENT_REQUIRED', 'AMBIGUOUS_LINEAGE'] : []),
    ])
    const relevant = blockers().filter((v) => !soft.has(v.code))
    if (!relevant.length) {
      const checkInputs = () => {
        for (const [file, text] of headRead.cache)
          if (reader(root).read(file, true) !== text) fail('INPUT_CHANGED', file)
      }
      let needsReview = false
      if (proposalMode) {
        const proposed = { ...dispositions, proposals: [...dispositions.proposals] }
        for (const finding of violations
          .filter((v) => ['C_RETIREMENT_REQUIRED', 'AMBIGUOUS_LINEAGE'].includes(v.code))
          .concat(stale.map((censusId) => ({ censusId, code: 'STALE_EVIDENCE' })))) {
          const p = {
            censusId: finding.censusId,
            kind: finding.code === 'STALE_EVIDENCE' ? 'stale' : 'retirement',
            sourceManifestHash: hash(headU.manifest),
          }
          if (!proposed.proposals.some((old) => json(old) === json(p))) proposed.proposals.push(p)
          needsReview = true
        }
        if (json(proposed) !== json(dispositions))
          atomicWrite(root, DISPOSITIONS, proposed, checkInputs)
        if (needsReview)
          violations.push({
            code: 'REVIEW_REQUIRED',
            message: 'proposals are pending; prepare never approves retirement',
          })
      }
      if (cli.mode !== 'prepare' && !needsReview) {
        atomicWrite(root, BASELINE, current, checkInputs)
        if (json(reader(root).readJson(BASELINE)) !== json(current))
          fail('INPUT_CHANGED', 'baseline readback')
        violations.splice(
          0,
          violations.length,
          ...violations.filter((v) => v.code !== 'STALE_BASELINE')
        )
      }
    }
  }
  const exitCode = blockers().length ? 1 : 0
  report.status = exitCode
    ? 'FAIL'
    : violations.some((v) => v.status === 'REVIEW_ACCEPTED')
      ? 'REVIEW_ACCEPTED'
      : 'PASS'
  return { report, exitCode }
}
export function main(argv = process.argv.slice(2), root = process.cwd(), env = process.env) {
  let cli = { mode: argv.includes('--report') ? 'report' : 'check', baseRef: null },
    result
  try {
    cli = parseRatchetCli(argv, env)
    result = evaluate(root, cli, env)
  } catch (error) {
    const report = outputSkeleton(cli.mode)
    report.violations = [{ code: error.code || 'TOOL_ERROR', message: error.message }]
    result = { report, exitCode: 2 }
  }
  if (cli.mode === 'report') process.stdout.write(json(result.report))
  else {
    for (const v of result.report.violations)
      process.stderr.write(
        `[raw-number-ratchet] ${v.code}${v.path ? ` ${v.path}` : ''}${v.message ? `: ${v.message}` : ''}${v.status ? ` ${v.status}` : ''}\n`
      )
    process.stdout.write(
      `[raw-number-ratchet] ${result.report.status} ${result.report.inventory?.total ?? '?'} debt; C=${result.report.inventory?.families.C ?? '?'}; base=${result.report.baseCommit ?? '?'}; guarantee=finite AST ledger and bound evidence only; known JS semantic gaps require independent review\n`
    )
  }
  return result.exitCode
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main()
