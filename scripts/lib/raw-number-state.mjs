// @ts-check
import {
  hash,
  json,
  fail,
  POLICY,
  DIRECTORIES,
  EXTENSIONS,
  compare,
  inventory,
} from './raw-number-inventory.mjs'
import { subjectOutgoingResolution } from './raw-number-source.mjs'
export const SUBJECT_RESOLUTION_SCOPE = 'subject-outgoing/v1'
export function exact(value, keys, label) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    json(Object.keys(value).sort(compare)) !== json([...keys].sort(compare))
  )
    fail('SCHEMA_ERROR', `${label}: exact keys ${keys.join(',')}`)
}
export function digest(value, label) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))
    fail('SCHEMA_ERROR', `${label}: sha256 required`)
}
export function validateBaseline(b) {
  exact(
    b,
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
    ],
    'baseline'
  )
  if (
    b.version !== 2 ||
    b.policyVersion !== POLICY ||
    json(b.scope) !== json({ directories: DIRECTORIES, extensions: EXTENSIONS })
  )
    fail('POLICY_MISMATCH', 'baseline')
  const seen = new Set(),
    files = new Map(),
    families = { C: 0, D: 0, other: 0 }
  for (const e of b.entries) {
    exact(
      e,
      [
        'debtKey',
        'file',
        'owner',
        'calleeForm',
        'bindingKind',
        'bindingIdentity',
        'family',
        'callOrReferenceHash',
        'count',
      ],
      'entry'
    )
    digest(e.debtKey, 'debtKey')
    digest(e.callOrReferenceHash, 'call hash')
    if (
      !Number.isSafeInteger(e.count) ||
      e.count < 1 ||
      !Object.hasOwn(families, e.family) ||
      seen.has(e.debtKey)
    )
      fail('SCHEMA_ERROR', 'debt count/key/family')
    const { debtKey, count, ...identity } = e
    if (hash(Object.values(identity)) !== debtKey) fail('SCHEMA_ERROR', 'debt key digest')
    seen.add(debtKey)
    families[e.family] += count
    files.set(e.file, (files.get(e.file) || 0) + count)
  }
  if (
    json(families) !== json(b.families) ||
    Object.values(families).reduce((a, b) => a + b, 0) !== b.total ||
    files.size !== b.fileCount ||
    json([...files].sort(([a], [b]) => compare(a, b)).map(([file, count]) => ({ file, count }))) !==
      json(b.perFile)
  )
    fail('SCHEMA_ERROR', 'baseline summaries')
  const covered = new Set()
  for (const f of b.fileCoverage) {
    exact(f, ['file', 'sourceHash'], 'coverage')
    digest(f.sourceHash, 'sourceHash')
    if (covered.has(f.file)) fail('SCHEMA_ERROR', 'duplicate coverage')
    covered.add(f.file)
  }
  for (const file of files.keys())
    if (!covered.has(file)) fail('SCHEMA_ERROR', 'missing fileCoverage')
  return b
}
export function allowance(stored, rescan) {
  const counts = new Map(rescan.entries.map((e) => [e.debtKey, e.count]))
  return new Map(
    stored.entries.map((e) => [e.debtKey, Math.min(e.count, counts.get(e.debtKey) || 0)])
  )
}
export function growth(head, allowed) {
  return head.entries
    .filter((e) => e.count > (allowed.get(e.debtKey) || 0))
    .map((e) => ({
      code: 'NEW_SITE',
      path: e.file,
      debtKey: e.debtKey,
      family: e.family,
      expected: allowed.get(e.debtKey) || 0,
      actual: e.count,
      ...(e.family === 'D' ? { trigger: { issue: 942, debtKey: e.debtKey } } : {}),
    }))
}
export function migration(legacy, u) {
  if (legacy.version !== 1 || !Array.isArray(legacy.files)) fail('SCHEMA_ERROR', 'legacy baseline')
  const raw = [],
    ast = [],
    files = []
  for (const scan of u.scans.values()) {
    const file = scan.parsed.file
    if (!DIRECTORIES.some((d) => file.startsWith(`${d}/`)) || !/\.(?:js|jsx)$/.test(file)) continue
    const anchors = new Map()
    const source = scan.parsed.source
    let offset = 0
    for (const line of source.split('\n')) {
      const re = /\bNumber\s*\(/g
      for (const match of line.matchAll(re)) {
        anchors.set(line.trim(), (anchors.get(line.trim()) || 0) + 1)
        const start = offset + match.index,
          occurrence = scan.occurrences.find(
            (o) =>
              (o.node.callee?.type === 'MemberExpression'
                ? o.node.callee.property?.range?.[0]
                : o.node.callee?.range?.[0]) === start
          )
        const token =
          scan.parsed.ast.comments.find((c) => start >= c.range[0] && start < c.range[1]) ||
          scan.parsed.ast.tokens.find((t) => start >= t.range[0] && start < t.range[1])
        const classification = occurrence
          ? occurrence.family === 'other'
            ? occurrence.familyReason
            : 'real-call'
          : token?.type === 'Block' || token?.type === 'Line'
            ? 'comment'
            : ['String', 'Template', 'RegularExpression', 'JSXText'].includes(token?.type)
              ? token.type.toLowerCase()
              : 'newly-visible-or-member'
        raw.push({
          file,
          span: [start, start + match[0].length],
          classification,
          debtKey: occurrence?.debtKey || null,
          occurrenceSpan: occurrence?.range || null,
        })
      }
      offset += line.length + 1
    }
    if (anchors.size)
      files.push({
        file,
        count: [...anchors.values()].reduce((a, b) => a + b, 0),
        anchors: [...anchors]
          .sort(([a], [b]) => compare(a, b))
          .map(([anchor, count]) => ({ anchor, count })),
      })
    ast.push(
      ...scan.occurrences.map((o) => ({
        file,
        span: o.range,
        debtKey: o.debtKey,
        legacyMatches: raw.filter(
          (r) => r.file === file && json(r.occurrenceSpan) === json(o.range)
        ).length,
      }))
    )
  }
  files.sort((a, b) => compare(a.file, b.file))
  const old = legacy.files
    .map((f) => ({
      file: f.file,
      count: f.count,
      anchors: f.anchors.map(({ anchor, count }) => ({ anchor, count })),
    }))
    .sort((a, b) => compare(a.file, b.file))
  if (
    json(files) !== json(old) ||
    legacy.total !== files.reduce((s, f) => s + f.count, 0) ||
    legacy.fileCount !== files.length
  )
    fail('LEGACY_BASE_MISMATCH', 'same base regex inventory differs')
  return { legacy: raw, ast, legacyTotal: raw.length, astTotal: ast.length }
}
export function validateCensus(c, expected) {
  exact(
    c,
    ['version', 'B0', 'policyVersion', 'sourceManifestHash', 'units', 'originDigest'],
    'census'
  )
  if (json(c) !== json(expected))
    fail(
      'CENSUS_ORIGIN_MISMATCH',
      'frozen B0 census must reproduce exactly; relabel requires separate reviewed policy change'
    )
}
export function validateDispositions(d, c, base = null) {
  exact(
    d,
    ['version', 'policyVersion', 'live', 'helperEntries', 'events', 'proposals'],
    'dispositions'
  )
  if (d.version !== 1 || d.policyVersion !== POLICY) fail('SCHEMA_ERROR', 'dispositions policy')
  if (base) {
    for (let i = 0; i < base.events.length; i++)
      if (json(base.events[i]) !== json(d.events[i])) fail('APPEND_ONLY_VIOLATION', 'events')
    for (let i = 0; i < base.proposals.length; i++)
      if (json(base.proposals[i]) !== json(d.proposals[i]))
        fail('APPEND_ONLY_VIOLATION', 'proposals')
  }
  const ids = new Set(c.units.map((u) => u.censusId)),
    seen = new Set(),
    eventIds = new Set()
  for (const l of d.live) {
    exact(
      l,
      [
        'censusId',
        'evidenceHash',
        'count',
        'status',
        'rationale',
        'owner',
        'issue',
        'evidenceRefs',
        'reviewRefs',
      ],
      'live'
    )
    if (
      !ids.has(l.censusId) ||
      seen.has(l.censusId) ||
      l.count !== 1 ||
      !['pending', 'nullable', 'intentional-exact'].includes(l.status)
    )
      fail('SCHEMA_ERROR', 'live membership/status/count')
    digest(l.evidenceHash, 'live evidence')
    seen.add(l.censusId)
  }
  for (const e of d.events) {
    exact(
      e,
      [
        'eventId',
        'censusId',
        'action',
        'priorEvent',
        'kind',
        'fromEvidenceHash',
        'subjectManifest',
        'targetRefs',
        'contractRefs',
        'witnessRefs',
        'machineFindings',
        'reviewRefs',
        'cross_model_review',
        'override',
      ],
      'event'
    )
    if (
      !ids.has(e.censusId) ||
      eventIds.has(e.eventId) ||
      !['retire', 'revalidate', 'reopen', 'supersession'].includes(e.action) ||
      !['migrated-nullable', 'named-helper', 'code-deleted'].includes(e.kind)
    )
      fail('SCHEMA_ERROR', 'event membership/action/kind')
    if (e.action !== 'retire' && !eventIds.has(e.priorEvent)) fail('SCHEMA_ERROR', 'priorEvent')
    digest(e.fromEvidenceHash, 'fromEvidenceHash')
    eventIds.add(e.eventId)
    if (
      !Array.isArray(e.targetRefs) ||
      !Array.isArray(e.reviewRefs) ||
      !Array.isArray(e.witnessRefs) ||
      !Array.isArray(e.contractRefs)
    )
      fail('SCHEMA_ERROR', 'event arrays')
  }
  for (const helper of d.helperEntries) {
    exact(
      helper,
      [
        'file',
        'owner',
        'sourceHash',
        'definitionHash',
        'exportName',
        'usageBindings',
        'status',
        'contractRefs',
        'reviewRefs',
        'cross_model_review',
      ],
      'helperEntry'
    )
    digest(helper.sourceHash, 'helper source')
    digest(helper.definitionHash, 'helper definition')
    if (
      !['pending', 'reviewed'].includes(helper.status) ||
      !Array.isArray(helper.usageBindings) ||
      !Array.isArray(helper.contractRefs) ||
      !Array.isArray(helper.reviewRefs)
    )
      fail('SCHEMA_ERROR', 'helper entry')
  }
  const active = activeEvents(d)
  for (const unit of c.units)
    if (Number(seen.has(unit.censusId)) + Number(active.has(unit.censusId)) !== 1)
      fail('SCHEMA_ERROR', 'every census unit must be exactly live or retired')
  return active
}
export function activeEvents(d) {
  const active = new Map()
  for (const e of d.events) {
    if (e.action === 'retire' && active.has(e.censusId))
      fail('SCHEMA_ERROR', 'duplicate retirement')
    if (e.action !== 'retire' && !active.has(e.censusId))
      fail('SCHEMA_ERROR', 'transition requires an active retirement')
    if (e.action === 'reopen') active.delete(e.censusId)
    else active.set(e.censusId, e)
  }
  return active
}
export function subjectFresh(event, read, resolution, trustedContext = null) {
  const m = event.subjectManifest
  const scoped = Object.hasOwn(m || {}, 'resolutionScope')
  exact(
    m,
    scoped
      ? [
          'policyVersion',
          'files',
          'resolutionScope',
          'resolutionRoots',
          'resolutionHash',
          'oracleHash',
        ]
      : ['policyVersion', 'files', 'resolutionHash', 'oracleHash'],
    'subjectManifest'
  )
  digest(m.resolutionHash, 'resolutionHash')
  digest(m.oracleHash, 'oracleHash')
  const mismatches = []
  for (const entry of m.files) {
    exact(entry, ['file', 'hash'], 'subject file')
    digest(entry.hash, 'subject hash')
    if (entry.file === 'config/raw-number-ratchet-dispositions.json')
      fail('SCHEMA_ERROR', 'self-referential manifest')
    if (hash(read.read(entry.file, true) ?? 'missing') !== entry.hash) mismatches.push(entry.file)
  }
  if (m.policyVersion !== POLICY) mismatches.push('policy')
  if (!scoped) {
    if (hash(resolution) !== m.resolutionHash) mismatches.push('resolution-map')
  } else {
    if (m.resolutionScope !== SUBJECT_RESOLUTION_SCOPE || !trustedContext)
      fail('SCHEMA_ERROR', 'unknown subject resolution scope or missing trusted context')
    if (
      !Array.isArray(m.resolutionRoots) ||
      m.resolutionRoots.some((file) => typeof file !== 'string' || !file) ||
      json(m.resolutionRoots) !== json([...new Set(m.resolutionRoots)].sort(compare))
    )
      fail('SCHEMA_ERROR', 'malformed canonical subject resolution roots')
    const expected = subjectOutgoingResolution(read, trustedContext.roots)
    const required = [...new Set(trustedContext.requiredFiles || trustedContext.roots)].sort(
      compare
    )
    const listed = new Set(m.files.map(({ file }) => file))
    if (required.some((file) => !listed.has(file))) mismatches.push('subject-manifest-incomplete')
    if (json(m.resolutionRoots) !== json(expected.roots) || hash(expected) !== m.resolutionHash)
      mismatches.push('subject-resolution')
  }
  return mismatches
}
// Explicit families, not product labels: Codex and GPT share a family.
export function modelFamily(model) {
  if (typeof model !== 'string') return null
  const matches = [
    ['anthropic', /(?:^|[^a-z])(?:claude|opus|sonnet|haiku|anthropic)(?:[^a-z]|$)/i],
    ['openai', /(?:^|[^a-z])(?:codex|gpt|chatgpt|openai)(?:[^a-z]|$)/i],
    ['google', /(?:^|[^a-z])(?:gemini|google)(?:[^a-z]|$)/i],
  ].filter(([, pattern]) => pattern.test(model))
  return matches.length === 1 ? matches[0][0] : null
}
export function independentModels(review) {
  const a = modelFamily(review?.reviewerModel),
    b = modelFamily(review?.implementerModel)
  return Boolean(a && b && a !== b)
}
export function validReview(event, read) {
  const r = event.cross_model_review
  if (!r) return false
  exact(
    r,
    ['reviewerModel', 'implementerModel', 'subjectManifestHash', 'verdict', 'evidenceRef'],
    'cross_model_review'
  )
  return (
    independentModels(r) &&
    r.verdict === 'ACCEPT' &&
    r.subjectManifestHash === hash(event.subjectManifest) &&
    typeof r.evidenceRef === 'string' &&
    read.read(r.evidenceRef, true) !== null &&
    event.reviewRefs.includes(r.evidenceRef)
  )
}
export function schemaInventory(scans) {
  const result = inventory(scans)
  validateBaseline(result)
  return result
}

export function validIntentional(unit, live, occurrence, read, resolution, trustedContext = null) {
  if (
    !occurrence ||
    live.evidenceHash !== occurrence.evidenceHash ||
    !live.rationale ||
    !live.owner ||
    live.reviewRefs.length < 2
  )
    return false
  for (const ref of live.evidenceRefs) {
    const text = read.read(ref, true)
    if (text === null) continue
    let receipt
    try {
      receipt = JSON.parse(text)
    } catch {
      continue
    }
    if (
      receipt.censusId !== unit.censusId ||
      receipt.evidenceHash !== occurrence.evidenceHash ||
      receipt.count !== 1 ||
      !receipt.inputContract ||
      !Array.isArray(receipt.boundaryCases) ||
      !Array.isArray(receipt.testRefs) ||
      !receipt.testRefs.length
    )
      continue
    const expected = [
      'null',
      'empty',
      'whitespace',
      'false',
      'true',
      'undefined',
      'invalid',
      'zero',
      'numeric-string',
      'normal',
    ]
    if (
      !expected.every((c) =>
        receipt.boundaryCases.some(
          (b) => b.caseClass === c && b.assertion && Object.hasOwn(b, 'expected')
        )
      )
    )
      continue
    if (
      receipt.subjectManifest?.resolutionScope === SUBJECT_RESOLUTION_SCOPE &&
      receipt.subjectManifest.oracleHash !==
        hash({
          censusId: unit.censusId,
          evidenceHash: occurrence.evidenceHash,
          inputContract: receipt.inputContract,
          boundaryCases: receipt.boundaryCases,
          testRefs: receipt.testRefs,
        })
    )
      continue
    const context = trustedContext?.(receipt)
    if (!validReview(receipt, read) || subjectFresh(receipt, read, resolution, context).length)
      continue
    if (!receipt.subjectManifest.files.some((f) => f.file === unit.file)) continue
    if (
      !receipt.testRefs.every(
        (file) =>
          receipt.subjectManifest.files.some((f) => f.file === file) &&
          read.read(file, true) !== null
      )
    )
      continue
    if (!receipt.reviewRefs.every((file) => live.reviewRefs.includes(file))) continue
    return true
  }
  return false
}
