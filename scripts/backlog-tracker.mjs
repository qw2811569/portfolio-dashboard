#!/usr/bin/env node
// @ts-check
// Backlog tracker — keeps the July bug-sweep backlog HONEST and self-current so the
// authoritative list is never lost or stale again (three-way consensus 2026-07-23,
// step 2; step 1 = promote to git in PR #826).
//
// Source of truth is the human/agent-edited worklist markdown
// (docs/audits/2026-07-project-backlog/worklist-full.md): each finding carries an
// explicit [OPEN]/[PARTIAL]/[CLOSED] status. As a batch merges, its findings are
// flipped to [CLOSED] IN THE WORKLIST (git log/PR titles are cross-check candidates
// only — never auto-close: a commit message is too weak to certify a finding closed).
//
//   check            validate the worklist + roadmap are well-formed (CI gate); exit 1
//                    on any malformation. Wired into verify:local:static.
//   status | session-context   print the open/closed tally + the NEXT batch to work
//                    (lowest-numbered roadmap batch with an open finding; B1 is forced
//                    last per owner decision 2026-07-23).
//
// Pure parse + report; no writes, no network.

import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const ROOT = process.cwd()
const DIR = 'docs/audits/2026-07-project-backlog'
const WORKLIST = path.join(ROOT, DIR, 'worklist-full.md')
const ROADMAP = path.join(ROOT, DIR, 'consensus-roadmap.md')
// Frozen canonical finding-id set: the never-forget guarantee. `check` asserts NONE of
// these ever disappear from the worklist — deleting a finding from both worklist and
// roadmap (a consistent-but-lossy edit) must still fail (Codex R2 P1).
const MANIFEST = path.join(ROOT, DIR, 'finding-manifest.json')
// The COMPLETE hostile sweep (all 4 passes: lib/hooks/components/api). The worklist
// tracks a curated subset; this file is the ground-truth full count so `status` can
// never again imply the worklist IS the complete list (2026-07-24 retro #1 fix).
const ALLFINDINGS = path.join(ROOT, DIR, 'all-findings-249.json')
// Code-embedded digest of the canonical manifest projection — the tamper-evidence
// anchor (Codex R4). Editing finding-manifest.json (removing an id, changing a pinned
// file/line/priority/batch) changes the recomputed sha and fails `check`; the only way
// to change the canonical set is to ALSO update this constant, which is a reviewed code
// diff (not a silent data edit). Regenerate both together when a new sweep pass lands.
const EXPECTED_MANIFEST_SHA = '97b2c8bb013c420cb2ef0556fbb9195b282519dcebf94c9d4168c290e2139385'

// Finding-level triage of the COMPLETE sweep. Every one of the 249 findings gets a row saying
// either "the worklist tracks this one" or "here is its own verdict against merged main".
//
// This file exists because `status` used to print a HARDCODED `finding-level triage: 3 open,
// 32 already-fixed` while all-findings-249.json carried no status field at all — a tally with no
// data and no gate behind it, i.e. the same declared-but-unwired class as
// docs/decisions/2026-07-29-stale-green-and-declared-but-unwired-controls.md. `unreviewed` is a
// first-class verdict on purpose: an honest pending count beats a fabricated complete one.
const TRIAGE = path.join(ROOT, DIR, 'outside-worklist-triage.json')
export const TRIAGE_VERDICTS = Object.freeze([
  'already-fixed',
  'open',
  'not-a-bug',
  'tracked-in-worklist',
  'unreviewed',
])
// Same frozen-identity / live-status split as worklist-full.md: the sha covers n/file/title/sev
// (identity), NOT `verdict` — reviewing a finding must not require a code-constant edit, but
// silently re-pointing a row at a different finding must fail `check`.
const EXPECTED_TRIAGE_IDENTITY_SHA =
  'f76148406bcc0f7a3e2e9475ab19072ec0f4e7286735438cb02887cee117688d'

/**
 * Accidental-drift checksum, not a review receipt: a deliberate edit plus a new
 * checksum can pass. Disposition changes still require source review.
 * Numeric row ID order is stable; preserve string whitespace and normalize
 * missing verdict/anchor/evidence to null, matching the historical PR format.
 */
function canonicalTriageDisposition(/** @type {Record<string, any>} */ entries) {
  return JSON.stringify(
    Object.keys(entries)
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => [
        k,
        entries[k].verdict ?? null,
        entries[k].anchor ?? null,
        entries[k].evidence ?? null,
      ])
  )
}

/** Stable identity serialization of the triage sidecar (n\tfile\ttitle\tsev, n-sorted). */
function canonicalTriageIdentity(/** @type {Record<string, any>} */ entries) {
  return JSON.stringify(
    Object.keys(entries)
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => [k, entries[k].file, entries[k].title, entries[k].sev])
  )
}

/**
 * Validate the triage sidecar against the complete sweep and tally verdicts.
 * @returns {{errs: string[], tally: Record<string, number>|null}}
 */
export function validateTriage(
  /** @type {any} */ triage,
  /** @type {ReadonlyArray<any>|null} */ complete
) {
  const errs = []
  if (!triage || typeof triage !== 'object' || !triage.entries) {
    return { errs: ['outside-worklist-triage.json missing/unreadable — cannot tally triage'], tally: null }
  }
  const entries = triage.entries
  const sha = createHash('sha256').update(canonicalTriageIdentity(entries)).digest('hex')
  if (sha !== EXPECTED_TRIAGE_IDENTITY_SHA)
    errs.push(
      `outside-worklist-triage.json identity sha ${sha.slice(0, 12)}… ≠ expected ${EXPECTED_TRIAGE_IDENTITY_SHA.slice(0, 12)}… (row re-pointed/tampered, or needs code sha update)`
    )
  if (triage.sha256 != null && triage.sha256 !== sha)
    errs.push('outside-worklist-triage.json sha256 field ≠ recomputed identity sha')

  const dispositionSha = createHash('sha256')
    .update(canonicalTriageDisposition(entries))
    .digest('hex')
  if (triage.dispositionSha256 !== dispositionSha)
    errs.push(
      'outside-worklist-triage.json dispositionSha256 missing/mismatched — review verdict/anchor/evidence changes before regenerating the checksum'
    )

  /** @type {Record<string, number>} */
  const tally = {}
  for (const [n, row] of Object.entries(entries)) {
    if (!TRIAGE_VERDICTS.includes(row?.verdict))
      errs.push(`triage row ${n} has unknown verdict '${row?.verdict}' (allowed: ${TRIAGE_VERDICTS.join('/')})`)
    else tally[row.verdict] = (tally[row.verdict] || 0) + 1
    // An `already-fixed` / `open` / `not-a-bug` claim with no anchor is an assertion, not evidence.
    if (['already-fixed', 'open', 'not-a-bug'].includes(row?.verdict) && !String(row?.anchor || '').trim())
      errs.push(`triage row ${n} claims '${row.verdict}' with no anchor (file:line evidence required)`)
  }

  // COVERAGE: no finding may be missing a row. Dropping rows is exactly how the count would
  // silently shrink back into looking complete.
  if (Array.isArray(complete)) {
    if (triage.count !== complete.length)
      errs.push(`outside-worklist-triage.json count ${triage.count} ≠ complete sweep ${complete.length}`)
    for (const f of complete)
      if (!Object.hasOwn(entries, String(f.n)))
        errs.push(`complete-sweep finding ${f.n} (${f.file}) has no triage row (coverage violation)`)
  }
  if (triage.count !== Object.keys(entries).length)
    errs.push(`outside-worklist-triage.json count ${triage.count} ≠ entry count ${Object.keys(entries).length}`)

  return { errs, tally }
}

/** Stable full-field serialization of a manifest projection (id\tfile\tline\tpriority\tbatch, id-sorted). */
function canonicalProjection(/** @type {Record<string, any>} */ projection) {
  return Object.keys(projection)
    .sort()
    .map((id) => {
      const p = projection[id] || {}
      return [id, p.file, p.line, p.priority, p.batch].join('\t')
    })
    .join('\n')
}

const STATUSES = new Set(['OPEN', 'PARTIAL', 'CLOSED'])
// Batch 1 (canonical portfolio identity / IDOR) is deferred to LAST by owner decision
// (2026-07-23): clear every other batch first.
const DEFER_LAST_BATCH = 1

/** Map a worklist section header to its namespace letter (`族 A` → A, `P0/P1` → P1). */
function sectionNamespace(/** @type {string} */ heading) {
  const fam = heading.match(/族\s*([A-Z])/)
  if (fam) return fam[1]
  if (/P0\/P1/.test(heading)) return 'P1'
  return null
}

/**
 * Parse the worklist into a Map id → {status, priority, file, line, desc}. id is the
 * namespaced form `A-#14` so the same bare `#14` in two sections never collides.
 * @param {string} text
 * @returns {{ findings: Map<string, any>, problems: string[] }}
 */
export function parseWorklist(text) {
  /** @type {Map<string, any>} */
  const findings = new Map()
  /** @type {string[]} */
  const problems = []
  let ns = null
  const lines = text.split(/\r?\n/) // CRLF-safe (Codex R P2)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.startsWith('## ')) {
      ns = sectionNamespace(line)
      continue
    }
    // Only parse finding bullets: `- #N [STATUS] Pk `file:line` — desc`
    const m = line.match(/^- #(\d+) \[([^\]]+)\] (P\d)\s+`([^`]+)`\s+—\s+(.*)$/)
    if (!line.startsWith('- #')) continue
    if (!m) {
      problems.push(`L${i + 1}: malformed finding line: ${line.slice(0, 80)}`)
      continue
    }
    if (!ns) {
      problems.push(`L${i + 1}: finding before any section header`)
      continue
    }
    const [, num, status, priority, fileRef, desc] = m
    if (!STATUSES.has(status)) problems.push(`L${i + 1}: unknown status [${status}] (allowed: ${[...STATUSES].join('/')})`)
    const id = `${ns}-#${num}`
    if (findings.has(id)) problems.push(`L${i + 1}: duplicate id ${id}`)
    // Keep the WHOLE location raw (some findings carry `file:24 (note)` or
    // `file:29,91-92` — a bare split(':') would truncate them, Codex R P2). `file`/
    // `line` are a best-effort convenience split on the FIRST colon only.
    const ci = fileRef.indexOf(':')
    const file = ci < 0 ? fileRef : fileRef.slice(0, ci)
    const ln = ci < 0 ? null : fileRef.slice(ci + 1)
    findings.set(id, { id, num: Number(num), ns, status, priority, file, line: ln, location: fileRef, desc })
  }
  return { findings, problems }
}

/**
 * Parse the roadmap into ordered batches with their finding ids, STRICTLY. A line that
 * looks like a batch heading but is malformed (wrong separator, `Batch 0`, `Batch 30`)
 * must NOT be silently mis-attributed to the previous batch (Codex R2 P1) — it is
 * recorded as a problem. Only the `## Fix batches` section is parsed. Batches must be
 * contiguous 1..N with non-empty titles and a Findings block each.
 * @param {string} text
 * @returns {{ batches: Array<{ batch: number, title: string, findingIds: string[] }>, problems: string[] }}
 */
export function parseRoadmap(text) {
  const batches = []
  /** @type {string[]} */
  const problems = []
  const lines = text.split(/\r?\n/) // CRLF-safe
  let current = null
  let inFixBatches = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.startsWith('## ')) {
      inFixBatches = /^##\s*Fix batches\b/.test(line)
      current = null
      continue
    }
    if (!inFixBatches) continue
    // Any `### Batch …` line is TREATED as a batch heading; if it doesn't match the
    // canonical `### Batch N · Title` grammar, it's a problem (never silently skipped
    // so its Findings leak into the previous batch).
    if (/^###\s+Batch\b/.test(line)) {
      const h = line.match(/^###\s+Batch\s+(\d+)\s+·\s+(\S.*)$/)
      if (!h) {
        problems.push(`L${i + 1}: malformed batch heading: ${line.slice(0, 80)}`)
        current = null
        continue
      }
      current = { batch: Number(h[1]), title: h[2].trim(), findingIds: /** @type {string[]} */ ([]), declared: /** @type {number|null} */ (null) }
      batches.push(current)
      continue
    }
    if (/\*\*Findings/.test(line)) {
      if (!current) {
        problems.push(`L${i + 1}: Findings block outside a valid batch heading`)
        continue
      }
      // Accept full-width （N） or ASCII (N); a Findings line MUST declare a count so an
      // undeclared block can't skip the count check (Codex R4 #3).
      const decl = line.match(/\*\*Findings\s*[（(](\d+)[）)]/)
      if (decl) current.declared = Number(decl[1])
      else problems.push(`L${i + 1}: Batch ${current.batch} Findings line has no （N） count`)
      const ids = line.match(/[A-Z0-9]+-#\d+/g) || []
      for (const id of ids) {
        if (current.findingIds.includes(id)) problems.push(`L${i + 1}: Batch ${current.batch} lists ${id} more than once`)
        else current.findingIds.push(id)
      }
    }
  }
  // Contiguity: the batches must be exactly 1..N (no gap, no dup, no 0/negative).
  const nums = batches.map((b) => b.batch)
  const expected = Array.from({ length: batches.length }, (_, k) => k + 1)
  if (batches.length && JSON.stringify([...nums].sort((a, b) => a - b)) !== JSON.stringify(expected)) {
    problems.push(`roadmap batch numbers are not contiguous 1..${batches.length}: [${nums.join(',')}]`)
  }
  for (const b of batches) {
    if (!b.findingIds.length) problems.push(`Batch ${b.batch} has no findings`)
    if (b.declared != null && b.declared !== b.findingIds.length) {
      problems.push(`Batch ${b.batch} declares （${b.declared}） findings but lists ${b.findingIds.length}`)
    }
  }
  return { batches, problems }
}

function load() {
  const worklist = parseWorklist(readFileSync(WORKLIST, 'utf8'))
  const roadmap = parseRoadmap(readFileSync(ROADMAP, 'utf8'))
  /** @type {{ projection?: Record<string, any>, count?: number, sha256?: string }} */
  let manifest = {}
  const problems = [...worklist.problems, ...roadmap.problems]
  try {
    manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
  } catch (e) {
    problems.push(`cannot read finding-manifest.json: ${e instanceof Error ? e.message : String(e)}`)
  }
  return { findings: worklist.findings, problems, batches: roadmap.batches, manifest }
}

/**
 * Every structural invariant, in one place, so `status`/`session-context` validate the
 * SAME way `check` does — otherwise a malformed finding is silently dropped and the
 * tally could report a false "backlog clear" (Codex R P1). Returns an error list.
 * @param {{ findings: Map<string, any>, problems: string[], batches: Array<any>, manifest?: any }} data
 * @returns {string[]}
 */
export function validateBacklog({ findings, problems, batches, manifest = null }) {
  const errs = [...problems]
  if (findings.size === 0) errs.push('worklist parsed zero findings')
  if (batches.length === 0) errs.push('roadmap parsed zero batches')
  // Batch numbers must be unique (a duplicated `### Batch N` = ambiguous plan).
  /** @type {Set<number>} */
  const seenBatch = new Set()
  for (const b of batches) {
    if (seenBatch.has(b.batch)) errs.push(`duplicate roadmap batch number ${b.batch}`)
    seenBatch.add(b.batch)
  }

  const projection = manifest && manifest.projection && typeof manifest.projection === 'object' ? manifest.projection : null
  if (!projection) {
    errs.push('finding-manifest.json missing/unreadable projection — cannot verify the canonical set')
    return errs
  }
  const pinnedIds = Object.keys(projection)
  // TAMPER-EVIDENCE: recompute the projection sha and compare to the code-embedded
  // constant. Any single-file edit of the manifest (drop an id, change a pinned
  // file/line/priority/batch) changes the sha (Codex R4 #1).
  const sha = createHash('sha256').update(canonicalProjection(projection)).digest('hex')
  if (sha !== EXPECTED_MANIFEST_SHA) errs.push(`finding-manifest.json projection sha ${sha.slice(0, 12)}… ≠ expected ${EXPECTED_MANIFEST_SHA.slice(0, 12)}… (manifest tampered/needs code sha update)`)
  if (manifest.count !== pinnedIds.length) errs.push(`finding-manifest.json count ${manifest.count} ≠ projection size ${pinnedIds.length}`)

  // NEVER-FORGET + NO-DRIFT: every pinned id must still exist in the worklist with the
  // SAME file/line/priority (a gutted or silently-edited finding is caught — README
  // promises ONLY status is live) and map to the SAME roadmap batch (Codex R3/R4).
  const idToBatch = new Map()
  const roadmapIds = new Set()
  for (const b of batches)
    for (const id of b.findingIds) {
      roadmapIds.add(id)
      idToBatch.set(id, b.batch)
      if (!findings.has(id)) errs.push(`Batch ${b.batch} references unknown finding ${id} (not in worklist)`)
    }
  // Orphan: every worklist finding must be assigned to some batch (no rot).
  for (const id of findings.keys()) if (!roadmapIds.has(id)) errs.push(`Worklist finding ${id} is not assigned to any roadmap batch (orphan)`)
  for (const id of pinnedIds) {
    const pin = projection[id]
    const f = findings.get(id)
    if (!f) {
      errs.push(`canonical finding ${id} vanished from the worklist (never-forget violation)`)
      continue
    }
    if (f.file !== pin.file) errs.push(`canonical finding ${id} file drifted: '${pin.file}' → '${f.file}'`)
    if (f.line !== pin.line) errs.push(`canonical finding ${id} line drifted: '${pin.line}' → '${f.line}'`)
    if (f.priority !== pin.priority) errs.push(`canonical finding ${id} priority drifted: ${pin.priority} → ${f.priority}`)
    const curBatch = idToBatch.has(id) ? idToBatch.get(id) : null
    if (curBatch !== pin.batch) errs.push(`canonical finding ${id} batch drifted: B${pin.batch} → B${curBatch} (reassignment)`)
  }
  // Reopen-typo symmetry: a finding tagged `· closed #N` in its desc must be [CLOSED]
  // (and vice-versa a plain [CLOSED] is fine) — catches a single-token reopen that would
  // regress NEXT (Codex R4 #4).
  for (const f of findings.values()) {
    // Match the closure ref regardless of the preceding punctuation (`·`, `-`, none) so
    // a single-char edit can't decouple status from the ref (Codex R5 #5).
    const hasClosureRef = /closed\s+#\d/i.test(f.desc)
    if (hasClosureRef && f.status !== 'CLOSED') errs.push(`finding ${f.id} carries a closure ref but status is [${f.status}] (reopen typo?)`)
  }
  // Manifest envelope: the file's own sha256 field must equal the recomputed projection
  // sha too, so editing that field alone is caught (Codex R5 #2). The CODE constant
  // (EXPECTED_MANIFEST_SHA) remains the ultimate anchor.
  if (manifest.sha256 != null && manifest.sha256 !== sha) errs.push(`finding-manifest.json sha256 field ≠ recomputed projection sha`)
  return errs
}

/** Print errors + exit 1. Shared by every command so nothing reports off invalid data. */
function failInvalid(/** @type {string[]} */ errs, /** @type {string} */ where) {
  console.error(`backlog-tracker ${where} FAILED (${errs.length}) — backlog data invalid:`)
  for (const e of errs) console.error(`  - ${e}`)
  // Piped stderr may still have buffered writes. Let Node drain them before exiting.
  process.exitCode = 1
}

/** Read the required complete sweep; callers must reject null (missing, malformed or not an array). */
function readComplete() {
  try {
    const parsed = JSON.parse(readFileSync(ALLFINDINGS, 'utf8'))
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** Read the triage sidecar, or null when unreadable. */
function readTriage() {
  try {
    return JSON.parse(readFileSync(TRIAGE, 'utf8'))
  } catch {
    return null
  }
}

/** CI gate: fail closed on any malformation or cross-reference gap. */
function cmdCheck() {
  const data = load()
  const errs = validateBacklog(data)
  // Triage coverage is part of the gate, not a status-only nicety: without it, dropping rows from
  // the sidecar would quietly shrink the pending count back toward "looks complete".
  const complete = readComplete()
  if (!complete) errs.push('all-findings-249.json missing/unreadable/not an array')
  const { errs: triageErrs, tally } = validateTriage(readTriage(), complete)
  errs.push(...triageErrs)
  if (errs.length) return failInvalid(errs, 'check')
  const open = [...data.findings.values()].filter((f) => f.status !== 'CLOSED').length
  const pending = tally?.unreviewed || 0
  console.log(
    `backlog-tracker check OK · ${data.findings.size} findings (${open} open) · ${data.batches.length} batches · all roadmap ids resolve · 0 orphans · triage covers ${Object.values(tally || {}).reduce((a, b) => a + b, 0)} sweep findings (${pending} unreviewed)`
  )
}

/** Human/agent session context: tally + the next batch to work. */
function cmdStatus() {
  const data = load()
  const errs = validateBacklog(data)
  // Never report a tally or a "next batch"/"clear" off invalid data — a dropped
  // malformed finding could otherwise read as a false backlog-clear (Codex R P1).
  if (errs.length) return failInvalid(errs, 'status')
  const { findings, batches } = data
  const all = [...findings.values()]
  const open = all.filter((f) => f.status === 'OPEN')
  const partial = all.filter((f) => f.status === 'PARTIAL')
  const closed = all.filter((f) => f.status === 'CLOSED')
  // validateBacklog already guaranteed 0 orphans / valid structure above.
  console.log(`# Backlog status (${DIR})`)
  // Completeness gate (retro #1): surface that the worklist is a SUBSET of the full
  // sweep so nobody treats `worklist` as the complete backlog again.
  const complete = readComplete()
  if (!complete) return failInvalid(['all-findings-249.json missing/unreadable/not an array'], 'status')
  const { errs: triageErrs, tally } = validateTriage(readTriage(), complete)
  if (triageErrs.length) return failInvalid(triageErrs, 'status')
  if (!tally) return failInvalid(['finding-level triage tally unavailable'], 'status')
  const gap = complete.length - all.length
  // Tally actual dispositions; the count difference is not a list of open findings.
  const order = TRIAGE_VERDICTS.filter((v) => tally[v])
  const parts = order.map((v) => `${tally[v]} ${v}`).join(' · ')
  const pending = tally.unreviewed || 0
  const triageNote = ` · finding-level triage: ${parts}${pending > 0 ? ` ← ${pending} 條仍未判定` : ''}`
  console.log(
    `⚠ COMPLETE sweep = ${complete.length} (all-findings-249.json) · worklist tracks ${all.length}` +
      (gap > 0
        ? ` · cardinality difference ${gap} (not an open count; see RECONCILIATION-249-vs-185.md)`
        : ' · worklist covers the full sweep') +
      triageNote
  )
  console.log(`Total ${all.length} · OPEN ${open.length} · PARTIAL ${partial.length} · CLOSED ${closed.length}`)
  /** @type {Record<string, number>} */
  const byPrio = {}
  for (const f of all) if (f.status !== 'CLOSED') byPrio[f.priority] = (byPrio[f.priority] || 0) + 1
  console.log(`Remaining by priority: ${Object.entries(byPrio).sort().map(([p, n]) => `${p}=${n}`).join(' ') || 'none'}`)

  // Next batch = lowest-numbered batch (B1 forced last) with ≥1 non-CLOSED finding.
  const openIn = (/** @type {{ findingIds: string[] }} */ b) =>
    b.findingIds.filter((id) => {
      const f = findings.get(id)
      return f && f.status !== 'CLOSED'
    })
  const ordered = [...batches].sort((a, b) => {
    if (a.batch === DEFER_LAST_BATCH) return 1
    if (b.batch === DEFER_LAST_BATCH) return -1
    return a.batch - b.batch
  })
  const next = ordered.find((b) => openIn(b).length > 0)
  console.log('')
  if (!next) {
    console.log('🎉 No open findings in any batch — backlog clear.')
    return
  }
  const openIds = openIn(next)
  console.log(`➡️  NEXT BATCH: Batch ${next.batch} · ${next.title}`)
  console.log(`   ${openIds.length}/${next.findingIds.length} findings still open:`)
  for (const id of openIds) {
    const f = findings.get(id)
    console.log(`   - ${id} [${f.status}] ${f.priority} ${f.file}${f.line ? ':' + f.line : ''} — ${f.desc.slice(0, 80)}`)
  }
  if (batches.some((b) => b.batch === DEFER_LAST_BATCH && openIn(b).length)) {
    console.log('')
    console.log(`   (Batch ${DEFER_LAST_BATCH} IDOR is deferred to LAST per owner 2026-07-23.)`)
  }
}

// Only dispatch the CLI when run directly — importing this module for its exported
// parse functions (e.g. from the test) must NOT execute a command. realpath BOTH sides
// so a symlink or macOS /tmp→/private/tmp invocation still matches (Codex R P2): a
// bare URL compare could silently skip the CLI under a symlinked path.
const runDirectly = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
  } catch {
    return false
  }
})()
if (runDirectly) {
  const cmd = process.argv[2] || 'status'
  if (cmd === 'check') cmdCheck()
  else if (cmd === 'status' || cmd === 'session-context') cmdStatus()
  else {
    console.error(`unknown command: ${cmd} (use: check | status | session-context)`)
    process.exitCode = 1
  }
}
