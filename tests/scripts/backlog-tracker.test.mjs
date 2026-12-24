import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, cpSync, rmSync, readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { parseWorklist, parseRoadmap, validateBacklog } from '../../scripts/backlog-tracker.mjs'

/** Set a finding's status by its unique file ref. Strips closure refs when reopening
 *  (validateBacklog rejects a non-CLOSED finding that still carries `· closed #N`). */
const setFindingStatus = (text, fileRef, status) => {
  const lines = text.split('\n')
  const idx = lines.findIndex((l) => l.startsWith('- #') && l.includes(fileRef))
  if (idx < 0) throw new Error(`finding with file ref ${fileRef} not found`)
  let line = lines[idx].replace(/\[(OPEN|PARTIAL|CLOSED)\]/, `[${status}]`)
  if (status !== 'CLOSED') line = line.replace(/\s*[·\-]\s*closed\s+#\d+/gi, '')
  lines[idx] = line
  return lines.join('\n')
}

/** Replace only the description of one sandbox finding. This gives truncation tests a
 *  controlled long witness without pinning the live worklist's prose. */
const setFindingDescription = (text, fileRef, description) => {
  const lines = text.split('\n')
  const idx = lines.findIndex((l) => l.startsWith('- #') && l.includes(fileRef))
  if (idx < 0) throw new Error(`finding with file ref ${fileRef} not found`)
  const marker = ' — '
  const markerIndex = lines[idx].indexOf(marker)
  if (markerIndex < 0) throw new Error(`finding with file ref ${fileRef} has no description`)
  lines[idx] = `${lines[idx].slice(0, markerIndex + marker.length)}${description}`
  return lines.join('\n')
}

/** Normalize every finding to [CLOSED], then selectively reopen by file ref. */
const normalizeAndReopen = (text, entries) => {
  let t = text.replace(/\[OPEN\]/g, '[CLOSED]').replace(/\[PARTIAL\]/g, '[CLOSED]')
  for (const [fileRef, status] of entries) t = setFindingStatus(t, fileRef, status)
  return t
}

const worklistNamespace = (heading) => {
  const family = heading.match(/族\s*([A-Z])/)
  if (family) return family[1]
  if (/P0\/P1/.test(heading)) return 'P1'
  return null
}

/** Mutate one canonical finding by namespace + id, never by its live status, priority,
 *  location, or prose. Missing/duplicate targets and no-op mutations are fixture bugs. */
const mutateCanonicalFindingLine = (text, canonicalId, mutate) => {
  const id = /^([A-Z0-9]+)-#(\d+)$/.exec(canonicalId)
  if (!id) throw new Error(`invalid canonical finding id ${canonicalId}`)

  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const matches = []
  let namespace = null
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (line.startsWith('## ')) namespace = worklistNamespace(line)
    if (namespace === id[1] && line.startsWith(`- #${id[2]} `)) matches.push(index)
  }
  if (matches.length !== 1) {
    throw new Error(
      `canonical finding ${canonicalId} injection target count ${matches.length} (expected 1)`
    )
  }

  const index = matches[0]
  const replacement = mutate(lines[index])
  const replacementLines = Array.isArray(replacement) ? replacement : [replacement]
  if (
    replacementLines.some((line) => typeof line !== 'string') ||
    (replacementLines.length === 1 && replacementLines[0] === lines[index])
  ) {
    throw new Error(`canonical finding ${canonicalId} mutation was a no-op`)
  }
  lines.splice(index, 1, ...replacementLines)
  return lines.join(newline)
}

const makeFindingMalformed = (line) => line.replace(/^(- #\d+)\s+.*$/, '$1 BROKEN')

const setUnknownFindingStatus = (line) => {
  const mutated = line.replace(/\[(OPEN|PARTIAL|CLOSED)\]/, '[WIP]')
  if (mutated === line) throw new Error('finding line has no valid status token to corrupt')
  // A CLOSED witness may carry `· closed #N`; remove it so this remains the exact
  // one-error C22 witness after any allowed live status transition.
  return mutated.replace(/\s*[·-]\s*closed\s+#\d+/gi, '')
}

/** Remove one roadmap id and keep its declared count internally consistent. */
const removeRoadmapFinding = (text, canonicalId) => {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const matches = lines
    .map((line, index) => ({
      index,
      count: (line.match(/[A-Z0-9]+-#\d+/g) || []).filter((id) => id === canonicalId).length,
    }))
    .filter(({ count }) => count > 0)
  const occurrenceCount = matches.reduce((sum, { count }) => sum + count, 0)
  if (occurrenceCount !== 1) {
    throw new Error(
      `roadmap finding ${canonicalId} injection target count ${occurrenceCount} (expected 1)`
    )
  }

  const index = matches[0].index
  const declaration = /(\*\*Findings[（(])(\d+)([）)])/.exec(lines[index])
  if (!declaration || Number(declaration[2]) < 2) {
    throw new Error(`roadmap finding ${canonicalId} has no decrementable declared count`)
  }
  const mutated = lines[index]
    .replace(canonicalId, '')
    .replace(
      /(\*\*Findings[（(])(\d+)([）)])/,
      (_, prefix, count, suffix) => `${prefix}${Number(count) - 1}${suffix}`
    )
  if (mutated === lines[index])
    throw new Error(`roadmap finding ${canonicalId} removal was a no-op`)
  lines[index] = mutated
  return lines.join(newline)
}

const GATE = path.join(process.cwd(), 'scripts/backlog-tracker.mjs')
const run = (...args) =>
  spawnSync('node', [GATE, ...args], { encoding: 'utf8', cwd: process.cwd() })
const SENTINEL_RELATIVE = '.github/workflows/backlog-sentinel.yml'
const SENTINEL_WORKFLOW = path.join(process.cwd(), SENTINEL_RELATIVE)
const CI_WORKFLOW = path.join(process.cwd(), '.github/workflows/ci.yml')
const SENTINEL_COMMAND = 'npx vitest run tests/scripts/backlog-tracker.test.mjs'
const BACKLOG_FILTER_PATHS = [
  'scripts/backlog-tracker.mjs',
  'tests/scripts/backlog-tracker.test.mjs',
  'docs/audits/2026-07-project-backlog/**',
  'package.json',
  'package-lock.json',
  'vitest.config.*',
  SENTINEL_RELATIVE,
]
const BACKLOG_DIFF_PATHS = [
  'scripts/backlog-tracker.mjs',
  'tests/scripts/backlog-tracker.test.mjs',
  'docs/audits/2026-07-project-backlog',
  'package.json',
  'package-lock.json',
  'vitest.config.*',
  SENTINEL_RELATIVE,
]

const readIfPresent = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '')

/**
 * required job 的 job-level `if` 是不是在**縮小**它的執行範圍。
 *
 * 這條契約原本寫成「有 `if` 就算違反」，理由是 `verify-local` 是 ruleset 唯一
 * require 的 check，被 path filter 關掉就等於整條 gate 消失。
 *
 * 但「有條件」跟「被縮小」不是同一件事。`!cancelled()` / `always()` 的效果**相反**
 * ——它讓 job 在上游失敗時仍然起跑，而那正是 2026-08-01 要修的 fail-open：
 * `detect-paths` 失敗 → `verify-local` 被 implicit skip → **GitHub 把 skipped 的
 * required check 當成成功**（實例 run 27166980181）。
 *
 * PD-23 另允許一組精確的 event gate：只有要求全量 CI 的事件才使用 required
 * 名稱，延後時改名成 verify-local-deferred，讓 required context 保持 ABSENT。
 * `if` 與 `name` 必須同時符合以下獨立寫定的契約；任何 path gate 或條件漂移仍拒絕。
 * @param {unknown} condition
 * @param {unknown} name
 * @returns {boolean}
 */
function narrowsRequiredJob(condition, name) {
  if (condition === undefined || condition === null) return false
  // Ignore formatting outside literals, but never turn a different label/name into the oracle.
  const normalize = (value) =>
    String(value)
      .replace(/^\s*\$\{\{([\s\S]*)\}\}\s*$/, '$1')
      .replace(/'(?:[^']|'')*'|\s+/g, (token) => (token.startsWith("'") ? token : ''))
  const normalized = normalize(condition)
  if (normalized === '!cancelled()' || normalized === 'always()') return false
  const requested = normalize(
    "github.event_name != 'pull_request' && !inputs.source_run || github.event_name == 'pull_request' && github.event.action == 'labeled' && github.event.label.name == 'ci:merge-ready'"
  )
  return !(
    normalized === `!cancelled()&&(${requested})` &&
    typeof name === 'string' &&
    /^\s*\$\{\{[\s\S]*\}\}\s*$/.test(name) &&
    normalize(name) === `(${requested})&&'verify-local'||'verify-local-deferred'`
  )
}

const parseWorkflow = (source, label, violations) => {
  if (!source) {
    violations.push(`${label} workflow must exist`)
    return null
  }
  try {
    return parseYaml(source)
  } catch (error) {
    violations.push(
      `${label} workflow must parse: ${error instanceof Error ? error.message : error}`
    )
    return null
  }
}

const gitDiffPathspecs = (script) => {
  const lines = String(script ?? '').split(/\r?\n/)
  const start = lines.findIndex(
    (line) => /\bgit diff --quiet\b/.test(line) && /--\s*\\\s*$/.test(line)
  )
  if (start < 0) return []

  const pathspecs = []
  for (const line of lines.slice(start + 1)) {
    let token = line.trim()
    if (!token) break
    const continues = token.endsWith('\\')
    if (continues) token = token.slice(0, -1).trim()
    if (
      token.length >= 2 &&
      ((token.startsWith("'") && token.endsWith("'")) ||
        (token.startsWith('"') && token.endsWith('"')))
    ) {
      token = token.slice(1, -1)
    }
    pathspecs.push(token)
    if (!continues) break
  }
  return pathspecs
}

const sentinelWiringViolations = (source) => {
  const violations = []
  const workflow = parseWorkflow(source, 'backlog sentinel', violations)
  if (!workflow) return violations

  const push = workflow?.on?.push
  const branches = Array.isArray(push?.branches) ? push.branches : []
  const concurrency = workflow?.concurrency
  const job = workflow?.jobs?.['backlog-tracker']
  const steps = Array.isArray(job?.steps) ? job.steps : []
  const detect = steps.find((step) => step?.id === 'detect-backlog')
  const detectRun = String(detect?.run ?? '')
  const diffPaths = gitDiffPathspecs(detectRun)
  const trackerSteps = steps.filter((step) => step?.run === SENTINEL_COMMAND)
  const summary = steps.find((step) => String(step?.run ?? '').includes('$GITHUB_STEP_SUMMARY'))

  if (workflow.name !== 'main') violations.push('backlog sentinel workflow name must be main')
  if (!branches.includes('main'))
    violations.push('backlog sentinel push branches must include main')
  if (
    push &&
    (Object.prototype.hasOwnProperty.call(push, 'paths') ||
      Object.prototype.hasOwnProperty.call(push, 'paths-ignore'))
  ) {
    violations.push(
      'backlog sentinel push must not use workflow-level paths: path filtering can omit the check; a job conditional skip reports Success'
    )
  }
  if (!detect) violations.push('backlog sentinel must have a detect-backlog step')
  for (const requiredPath of BACKLOG_DIFF_PATHS) {
    if (!diffPaths.includes(requiredPath)) {
      violations.push(`backlog sentinel detect-backlog diff must include ${requiredPath}`)
    }
  }
  if (
    !detectRun.includes("backlog=true\nreason='before SHA unavailable; failing open'") &&
    !detectRun.includes("backlog=true\n          reason='before SHA unavailable; failing open'")
  ) {
    violations.push('backlog sentinel missing-before SHA path must fail open and run the tracker')
  }
  if (concurrency?.['cancel-in-progress'] !== false) {
    violations.push('backlog sentinel concurrency cancel-in-progress must be false')
  }
  if (!String(concurrency?.group ?? '').includes('github.sha')) {
    violations.push('backlog sentinel concurrency group must include github.sha')
  }
  if (!job || job.name !== 'backlog-tracker') {
    violations.push('backlog sentinel job must have explicit name backlog-tracker')
  }
  if (trackerSteps.length !== 1) {
    violations.push(`backlog sentinel must run exactly: ${SENTINEL_COMMAND}`)
  } else if (trackerSteps[0]?.if !== "steps.detect-backlog.outputs.backlog == 'true'") {
    violations.push('backlog sentinel tracker step must use the detect-backlog output')
  }
  if (
    !summary ||
    summary?.if !== 'always()' ||
    summary?.env?.TRIGGERING_SHA !== '${{ github.sha }}' ||
    !String(summary?.env?.RUN_URL ?? '').includes('github.run_id') ||
    !String(summary?.run ?? '').includes('Tracker test ran:')
  ) {
    violations.push(
      'backlog sentinel summary must always print the triggering SHA, run URL, and whether the tracker ran'
    )
  }
  return violations
}

const ciBacklogWiringViolations = (source) => {
  const violations = []
  const workflow = parseWorkflow(source, 'CI', violations)
  if (!workflow) return violations

  const push = workflow?.on?.push
  if (
    !push ||
    !Array.isArray(push.branches) ||
    push.branches.length !== 1 ||
    push.branches[0] !== 'main' ||
    Object.hasOwn(push, 'paths') ||
    Object.hasOwn(push, 'paths-ignore')
  )
    violations.push('CI main safety must run every push to main without path filtering')
  const detect = workflow?.jobs?.['detect-paths']
  const filterStep = Array.isArray(detect?.steps)
    ? detect.steps.find((step) => step?.id === 'filter')
    : null
  let filters = {}
  try {
    filters = parseYaml(String(filterStep?.with?.filters ?? '')) ?? {}
  } catch (error) {
    violations.push(
      `CI backlog path filters must parse: ${error instanceof Error ? error.message : error}`
    )
  }

  const backlogPaths = Array.isArray(filters?.['backlog-tracker']) ? filters['backlog-tracker'] : []
  for (const requiredPath of BACKLOG_FILTER_PATHS) {
    if (!backlogPaths.includes(requiredPath)) {
      violations.push(`CI backlog-tracker filter must include ${requiredPath}`)
    }
  }
  if (!Array.isArray(filters?.dashboard) || !filters.dashboard.includes(SENTINEL_RELATIVE)) {
    violations.push(`CI dashboard filter must include ${SENTINEL_RELATIVE}`)
  }
  if (
    Array.isArray(filters?.['tests-changed']) &&
    filters['tests-changed'].includes('docs/audits/2026-07-project-backlog/**')
  ) {
    violations.push('CI tests-changed must not include the backlog docs glob')
  }

  const verifyLocal = workflow?.jobs?.['verify-local']
  if (narrowsRequiredJob(verifyLocal?.if, verifyLocal?.name)) {
    violations.push('required jobs.verify-local must not be path-gated')
  }
  const verifyStatic = workflow?.jobs?.['verify-static']
  const targeted = Array.isArray(verifyStatic?.steps)
    ? verifyStatic.steps.filter((step) => step?.run === SENTINEL_COMMAND)
    : []
  if (targeted.length !== 1) {
    violations.push(`verify-static must run exactly one targeted step: ${SENTINEL_COMMAND}`)
  } else if (targeted[0]?.if !== "needs.detect-paths.outputs.backlog-tracker == 'true'") {
    violations.push('verify-static targeted backlog step must use the backlog-tracker output')
  }
  for (const seg of ['verify-static', 'verify-tests', 'verify-browser']) {
    const segJob = workflow?.jobs?.[seg]
    const requested =
      "github.event_name != 'pull_request' && !inputs.source_run || github.event_name == 'pull_request' && github.event.action == 'labeled' && github.event.label.name == 'ci:merge-ready'"
    const norm = (value) =>
      String(value ?? '')
        .replace(/^\s*\$\{\{([\s\S]*)\}\}\s*$/, '$1')
        .replace(/'(?:[^']|'')*'|\s+/g, (token) => (token.startsWith("'") ? token : ''))
    if (!segJob || norm(segJob.if) !== `!cancelled()&&(${norm(requested)})`) {
      violations.push(`segment job ${seg} must not be path-gated`)
    }
  }
  return violations
}

/** Spawn the gate against a tmp tree (cwd) so we can corrupt the worklist/roadmap
 *  without touching the real git-tracked backlog. Returns the spawn result. */
const BACKLOG_DIR = 'docs/audits/2026-07-project-backlog'
const WORKLIST_RELATIVE = path.join(BACKLOG_DIR, 'worklist-full.md')
const ROADMAP_RELATIVE = path.join(BACKLOG_DIR, 'consensus-roadmap.md')
const ALL_FINDINGS_RELATIVE = path.join(BACKLOG_DIR, 'all-findings-249.json')

// Live-output expectation oracle: deliberately independent from parseWorklist/parseRoadmap.
// It reads the sandbox source with its own narrow regexes so fixture-derived expectations
// can disagree with a production-parser mutation.
const countFindings = (worklistText) =>
  (worklistText.match(/^- #\d+ \[(OPEN|PARTIAL|CLOSED)\]/gm) || []).length

const fixBatchesSection = (roadmapText) => {
  const heading = /^## Fix batches\b[^\r\n]*\r?\n/m.exec(roadmapText)
  if (!heading) throw new Error('sandbox roadmap has no Fix batches section')
  const rest = roadmapText.slice(heading.index + heading[0].length)
  const nextSection = rest.search(/^## /m)
  return nextSection < 0 ? rest : rest.slice(0, nextSection)
}

const roadmapBatchContract = (roadmapText, batchNumber) => {
  const section = fixBatchesSection(roadmapText)
  const headings = [...section.matchAll(/^### Batch (\d+) · (\S[^\r\n]*)$/gm)]
  const index = headings.findIndex((match) => Number(match[1]) === batchNumber)
  if (index < 0) throw new Error(`sandbox roadmap has no Batch ${batchNumber}`)
  const start = headings[index].index
  const end = index + 1 < headings.length ? headings[index + 1].index : section.length
  const block = section.slice(start, end)
  const findingsLine = /^- \*\*Findings\s*[（(]\d+[）)]\*\*：([^\r\n]*)$/m.exec(block)
  if (!findingsLine) throw new Error(`sandbox roadmap Batch ${batchNumber} has no Findings line`)
  return {
    title: headings[index][2],
    findingCount: (findingsLine[1].match(/[A-Z0-9]+-#\d+/g) || []).length,
  }
}

const countRoadmapBatches = (roadmapText) =>
  [...fixBatchesSection(roadmapText).matchAll(/^### Batch \d+ · \S[^\r\n]*$/gm)].length

const appendFixBatch = (roadmapText, block) => {
  const heading = /^## Fix batches\b[^\r\n]*\r?\n/m.exec(roadmapText)
  if (!heading) throw new Error('sandbox roadmap has no Fix batches section')
  const sectionStart = heading.index + heading[0].length
  const rest = roadmapText.slice(sectionStart)
  const nextSection = rest.search(/^## /m)
  const insertAt = nextSection < 0 ? roadmapText.length : sectionStart + nextSection
  return `${roadmapText.slice(0, insertAt)}${block.trim()}\n\n${roadmapText.slice(insertAt)}`
}

const readBacklogFixture = (root) => ({
  worklist: readFileSync(path.join(root, WORKLIST_RELATIVE), 'utf8'),
  roadmap: readFileSync(path.join(root, ROADMAP_RELATIVE), 'utf8'),
  // Failure fixtures may deliberately remove the required complete-sweep input.
  allFindings: existsSync(path.join(root, ALL_FINDINGS_RELATIVE))
    ? readFileSync(path.join(root, ALL_FINDINGS_RELATIVE), 'utf8')
    : '',
})

const completeFindingCount = (fixture) => {
  const complete = JSON.parse(fixture.allFindings)
  if (!Array.isArray(complete)) throw new Error('sandbox complete-sweep file must be an array')
  return complete.length
}

const outputLines = (stdout) => {
  expect(stdout.endsWith('\n')).toBe(true)
  return stdout.slice(0, -1).split('\n')
}

const expectCompletenessLine = (line, fixture) => {
  const complete = completeFindingCount(fixture)
  const tracked = countFindings(fixture.worklist)
  const prefix = `⚠ COMPLETE sweep = ${complete} (all-findings-249.json) · worklist tracks ${tracked}`
  const gap = complete - tracked
  const head =
    gap > 0
      ? `${prefix} · cardinality difference ${gap} (not an open count; see RECONCILIATION-249-vs-185.md)`
      : `${prefix} · worklist covers the full sweep`
  const triagePrefix = `${head} · finding-level triage: `
  expect(line.startsWith(triagePrefix)).toBe(true)

  // The tally is DERIVED from outside-worklist-triage.json, so this asserts the arithmetic rather
  // than the wording: every sweep finding must be counted exactly once. The predecessor of this
  // line was a hardcoded `3 open, 32 already-fixed` that summed to neither 35 nor 249 — a shape
  // assertion alone would have accepted it, so match the numbers to the sweep size.
  const tallyText = line.slice(triagePrefix.length).replace(/ ← \d+ 條仍未判定$/, '')
  expect(tallyText).toMatch(/^\d+ [a-z-]+( · \d+ [a-z-]+)*$/)
  const counted = [...tallyText.matchAll(/(\d+) [a-z-]+/g)].reduce(
    (sum, m) => sum + Number(m[1]),
    0
  )
  expect(counted).toBe(complete)

  // When the line advertises a pending count, it must be the same number the tally carries —
  // a reassuring suffix that disagrees with its own data is worse than no suffix.
  const pendingSuffix = line.match(/ ← (\d+) 條仍未判定$/)
  const unreviewed = Number(tallyText.match(/(\d+) unreviewed/)?.[1] ?? 0)
  if (pendingSuffix) expect(Number(pendingSuffix[1])).toBe(unreviewed)
  else expect(unreviewed).toBe(0)
}

const runInSandbox = (cmd, mutate) => {
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'backlog-tracker-test-'))
  try {
    // Copy ONLY the backlog dir (~400KB), not all of docs/ (~151MB) — Codex R2 P3.
    cpSync(path.join(process.cwd(), BACKLOG_DIR), path.join(sandbox, BACKLOG_DIR), {
      recursive: true,
    })
    mutate(sandbox)
    const result = spawnSync('node', [GATE, cmd], { encoding: 'utf8', cwd: sandbox })
    return { ...result, backlogFixture: readBacklogFixture(sandbox) }
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
}

describe('triage disposition checksum CLI boundary', () => {
  const TRIAGE = path.join(BACKLOG_DIR, 'outside-worklist-triage.json')
  const rewriteTriage = (sandbox, mutate) => {
    const target = path.join(sandbox, TRIAGE)
    const triage = JSON.parse(readFileSync(target, 'utf8'))
    mutate(triage)
    writeFileSync(target, JSON.stringify(triage))
  }

  for (const cmd of ['check', 'status']) {
    for (const [label, mutate] of [
      [
        'missing checksum',
        (t) => {
          delete t.dispositionSha256
        },
      ],
      [
        'wrong checksum',
        (t) => {
          t.dispositionSha256 = '0'.repeat(64)
        },
      ],
      [
        'verdict drift',
        (t) => {
          t.entries['1'].verdict = 'open'
        },
      ],
      [
        'anchor drift',
        (t) => {
          t.entries['1'].anchor += '; synthetic.js:1'
        },
      ],
      [
        'evidence drift',
        (t) => {
          t.entries['1'].evidence += ' changed'
        },
      ],
      [
        'same-tally receipt swap',
        (t) => {
          for (const field of ['verdict', 'anchor', 'evidence']) {
            ;[t.entries['1'][field], t.entries['3'][field]] = [
              t.entries['3'][field],
              t.entries['1'][field],
            ]
          }
        },
      ],
    ]) {
      it(`${cmd} rejects ${label} without a new checksum`, () => {
        const r = runInSandbox(cmd, (sb) => rewriteTriage(sb, mutate))
        expect(r.status).toBe(1)
        expect(r.stderr).toMatch(/dispositionSha256/)
        expect(r.stdout).not.toMatch(/check OK|backlog clear|NEXT BATCH/)
      })
    }
    it(`${cmd} permits deliberate recomputation (checksum is not semantic approval)`, () => {
      const r = runInSandbox(cmd, (sb) =>
        rewriteTriage(sb, (t) => {
          t.entries['1'].evidence += ' reviewed fixture change'
          // Independent fixture serialization, following the documented on-disk format.
          const rows = Object.entries(t.entries).sort(([a], [b]) => Number(a) - Number(b))
          const values = rows.map(([id, row]) => [
            id,
            row.verdict ?? null,
            row.anchor ?? null,
            row.evidence ?? null,
          ])
          t.dispositionSha256 = createHash('sha256').update(JSON.stringify(values)).digest('hex')
        })
      )
      expect(r.status).toBe(0)
    })
    it(`${cmd} checks parsed values rather than compact JSON file bytes`, () => {
      // rewriteTriage compacts the source JSON; integer object keys always enumerate
      // in numeric order, so reversing their insertion would be an equivalent no-op.
      const r = runInSandbox(cmd, (sb) => rewriteTriage(sb, () => {}))
      expect(r.status).toBe(0)
    })
    for (const failure of ['missing', 'non-array', 'malformed']) {
      it(`${cmd} rejects a ${failure} complete sweep without reporting success`, () => {
        const r = runInSandbox(cmd, (sb) => {
          const complete = path.join(sb, ALL_FINDINGS_RELATIVE)
          if (failure === 'missing') rmSync(complete)
          else writeFileSync(complete, failure === 'non-array' ? '{"not":"array"}' : '{')
        })
        expect(r.status).toBe(1)
        expect(r.stderr).toMatch(/all-findings-249.json missing\/unreadable\/not an array/)
        expect(r.stdout).not.toMatch(/check OK|backlog clear|NEXT BATCH/)
      })
    }
  }
})

describe('canonical mutation fixture guard', () => {
  const worklist = '## P0/P1\n\n- #9 [CLOSED] P1 `a.js:1` — witness\n'

  it('hard-fails when the canonical target is missing or the mutator is a no-op', () => {
    expect(() => mutateCanonicalFindingLine(worklist, 'P1-#404', makeFindingMalformed)).toThrow(
      /target count 0/
    )
    expect(() => mutateCanonicalFindingLine(worklist, 'P1-#9', (line) => line)).toThrow(
      /mutation was a no-op/
    )
  })
})

describe('parseWorklist', () => {
  const WL = `## P0/P1 剩餘（6）

- #9 [OPEN] P1 \`api/portfolio-mdd.js:19\` — MDD IDOR
- #14 [CLOSED] P1 \`api/trade-audit.js:31\` — write-IDOR · closed #999

## 族 A·auth（2）

- #14 [OPEN] P3 \`api/_lib/auth-middleware.js:76\` — VITEST bypass
`
  it('namespaces per section so #14 in P1 and #14 in A never collide', () => {
    const { findings, problems } = parseWorklist(WL)
    expect(problems).toEqual([])
    expect(findings.has('P1-#14')).toBe(true)
    expect(findings.has('A-#14')).toBe(true)
    expect(findings.get('P1-#14').status).toBe('CLOSED')
    expect(findings.get('A-#14').status).toBe('OPEN')
    expect(findings.get('P1-#9').file).toBe('api/portfolio-mdd.js')
    expect(findings.get('P1-#9').line).toBe('19')
  })
  it('flags a duplicate id within a namespace', () => {
    const dup = WL + '- #9 [OPEN] P1 \`api/portfolio-mdd.js:19\` — dup\n'
    // second #9 lands in section 族 A here → id A-#9, not a dup; force same section:
    const same = `## P0/P1 剩餘\n\n- #9 [OPEN] P1 \`a.js:1\` — one\n- #9 [OPEN] P1 \`b.js:2\` — two\n`
    expect(parseWorklist(same).problems.some((p) => p.includes('duplicate id P1-#9'))).toBe(true)
    expect(parseWorklist(dup).findings.size).toBeGreaterThan(0)
  })
  it('flags a malformed finding bullet + an unknown status', () => {
    expect(
      parseWorklist('## 族 A\n\n- #7 broken line\n').problems.some((p) => p.includes('malformed'))
    ).toBe(true)
    expect(
      parseWorklist('## 族 A\n\n- #7 [WIP] P2 \`x.js:1\` — y\n').problems.some((p) =>
        p.includes('unknown status')
      )
    ).toBe(true)
  })
  it('flags a finding before any section header', () => {
    expect(
      parseWorklist('- #7 [OPEN] P2 \`x.js:1\` — y\n').problems.some((p) =>
        p.includes('before any section')
      )
    ).toBe(true)
  })
})

describe('parseRoadmap', () => {
  it('extracts each batch + its namespaced finding ids', () => {
    const RM = `## Fix batches\n\n### Batch 1 · A\n\n- **Findings（1）**：\`P1-#9\`\n\n### Batch 2 · Server trust-boundary\n\n- **Findings（3）**：\`A-#14 A-#19\`；\`Z-#183\`（...）\n`
    const { batches: b, problems } = parseRoadmap(RM)
    expect(b).toHaveLength(2)
    expect(problems).toEqual([])
    expect(b[1].batch).toBe(2)
    expect(b[1].findingIds).toEqual(['A-#14', 'A-#19', 'Z-#183'])
  })
  it('ignores a `### Batch` / `**Findings**` OUTSIDE the ## Fix batches section (review-note guard)', () => {
    const RM = `## Fix batches\n\n### Batch 1 · X\n\n- **Findings（1）**：\`A-#14\`\n\n## Round 2 · review\n\n### Batch 9 · a review note\n\n- **Findings**: \`GHOST-#999\`\n`
    const { batches: b } = parseRoadmap(RM)
    expect(b).toHaveLength(1)
    expect(b[0].batch).toBe(1)
  })
})

describe('parseWorklist location preservation', () => {
  it('keeps the WHOLE raw location (multi-colon / trailing note not truncated)', () => {
    const { findings } = parseWorklist(
      '## 族 F\n\n- #77 [OPEN] P3 `a.js:24 (note:true) → b.js:5` — multi\n'
    )
    expect(findings.get('F-#77').location).toBe('a.js:24 (note:true) → b.js:5')
    expect(findings.get('F-#77').file).toBe('a.js')
  })
})

describe('CLI against the real git-tracked backlog', () => {
  it('check passes — worklist + roadmap well-formed, all roadmap ids resolve', () => {
    const r = run('check')
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/check OK/)
  }, 30000)
  it('status exits 0 and prints NEXT BATCH XOR backlog clear (exactly one)', () => {
    const r = run('status')
    expect(r.status).toBe(0)
    const hasNext = /NEXT BATCH: Batch \d+/.test(r.stdout)
    const hasClear = /backlog clear/.test(r.stdout)
    expect(hasNext !== hasClear).toBe(true)
  }, 30000)

  it('status surfaces the COMPLETE-sweep completeness gate with live-derived counts', () => {
    const r = run('status')
    expect(r.status).toBe(0)
    // retro #1 fix: the worklist must never read as the complete list again.
    const fixture = readBacklogFixture(process.cwd())
    expectCompletenessLine(outputLines(r.stdout)[1], fixture)
    if (completeFindingCount(fixture) > countFindings(fixture.worklist)) {
      expect(r.stdout).toMatch(/cardinality difference \d+ \(not an open count;/)
      expect(r.stdout).not.toMatch(/\+\d+ outside worklist/)
    } else {
      expect(r.stdout).toMatch(/worklist covers the full sweep/)
    }
  }, 30000)

  it('unknown command exits 1 instead of reporting a successful no-op', () => {
    const r = run('statuss')
    expect(r.status).toBe(1)
  }, 30000)

  it('unknown-command diagnostics stay on stderr and never contaminate stdout', () => {
    const r = run('statuss')
    expect(r.stdout).toBe('')
    expect(r.stderr).toBe('unknown command: statuss (use: check | status | session-context)\n')
  }, 30000)

  it('no argument defaults to the exact status command contract', () => {
    const implicit = run()
    const explicit = run('status')
    expect(implicit.status).toBe(0)
    expect(implicit.stdout).toBe(explicit.stdout)
    expect(implicit.stderr).toBe(explicit.stderr)
  }, 30000)

  it('session-context remains an exact status alias', () => {
    const alias = run('session-context')
    const status = run('status')
    expect(alias.status).toBe(0)
    expect(alias.stdout).toBe(status.stdout)
    expect(alias.stderr).toBe(status.stderr)
  }, 30000)

  it('importing the module runs NO command (main-guard) — safe for reuse', () => {
    const r = spawnSync(
      'node',
      ['--input-type=module', '-e', `import '${GATE.replace(/\\/g, '/')}'`],
      { encoding: 'utf8', cwd: process.cwd() }
    )
    expect(r.status).toBe(0)
    expect(r.stdout.trim()).toBe('')
  }, 30000)
})

describe('check exit-1 paths (sandboxed — real backlog copied into a tmp cwd)', () => {
  const WL = 'docs/audits/2026-07-project-backlog/worklist-full.md'
  const RM = 'docs/audits/2026-07-project-backlog/consensus-roadmap.md'
  // The id/file/line/priority/batch identity is frozen by finding-manifest.json.
  // Only status is live, so every mutation below resolves this id without matching
  // status or priority. Sharing a canonical witness is safe; sharing mutable syntax is not.
  const CANONICAL_WITNESS = 'P1-#9'

  it('malformed finding line → exit 1', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, WL)
      writeFileSync(
        p,
        mutateCanonicalFindingLine(readFileSync(p, 'utf8'), CANONICAL_WITNESS, makeFindingMalformed)
      )
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/malformed finding line/)
  }, 30000)

  it('unknown status → exit 1', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, WL)
      // Resolve a canonical finding line without matching its live status/priority.
      writeFileSync(
        p,
        mutateCanonicalFindingLine(
          readFileSync(p, 'utf8'),
          CANONICAL_WITNESS,
          setUnknownFindingStatus
        )
      )
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/unknown status \[WIP\]/)
  }, 30000)

  it('roadmap references an unknown finding (ghost) → exit 1', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, RM)
      writeFileSync(p, readFileSync(p, 'utf8').replace('P1-#9', 'GHOST-#999'))
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/references unknown finding GHOST-#999/)
  }, 30000)

  it('worklist finding not in any batch (orphan) → exit 1', () => {
    const r = runInSandbox('check', (sb) => {
      // Drop P1-#9 from the roadmap; the worklist still carries it → orphan.
      const p = path.join(sb, RM)
      writeFileSync(p, readFileSync(p, 'utf8').replace('P1-#9 ', ''))
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/P1-#9.*not assigned to any roadmap batch/)
  }, 30000)

  it('STATUS multi-error corruption still fails closed (malformed + vanished + ghost)', () => {
    const r = runInSandbox('status', (sb) => {
      const p = path.join(sb, WL)
      // This malformed canonical finding creates multiple validation errors. It protects
      // the general status gate, but deliberately is not the single-error C22 witness.
      writeFileSync(
        p,
        mutateCanonicalFindingLine(readFileSync(p, 'utf8'), CANONICAL_WITNESS, makeFindingMalformed)
      )
    })
    expect(r.status).toBe(1)
    expect(r.stdout).not.toMatch(/Total|NEXT BATCH|backlog clear/)
    expect(r.stderr).toMatch(/status FAILED/)
  }, 30000)

  it('STATUS single unknown-status error fails before printing any tally (C22 tooth)', () => {
    const r = runInSandbox('status', (sb) => {
      const p = path.join(sb, WL)
      // [WIP] still parses into the finding map and creates exactly one validation
      // error, so errs.length > 1 cannot hide behind incidental errors.
      writeFileSync(
        p,
        mutateCanonicalFindingLine(
          readFileSync(p, 'utf8'),
          CANONICAL_WITNESS,
          setUnknownFindingStatus
        )
      )
    })
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toMatch(/backlog-tracker status FAILED \(1\)/)
    expect(r.stderr).toMatch(/unknown status \[WIP\]/)
  }, 30000)

  it('duplicate namespaced id within the worklist → exit 1', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, WL)
      const t = readFileSync(p, 'utf8')
      writeFileSync(
        p,
        mutateCanonicalFindingLine(t, CANONICAL_WITNESS, (line) => [line, line])
      )
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/duplicate id P1-#9/)
  }, 30000)

  it('NEVER-FORGET: deleting a finding from BOTH worklist AND roadmap still fails (manifest anchor)', () => {
    const r = runInSandbox('check', (sb) => {
      // Remove P1-#9 from the worklist line AND its roadmap reference — internally
      // consistent (0 orphans) but the finding has been silently forgotten.
      const wl = path.join(sb, WL)
      writeFileSync(
        wl,
        mutateCanonicalFindingLine(readFileSync(wl, 'utf8'), CANONICAL_WITNESS, () => [])
      )
      const rm = path.join(sb, RM)
      writeFileSync(rm, removeRoadmapFinding(readFileSync(rm, 'utf8'), CANONICAL_WITNESS))
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/check FAILED \(1\)/)
    expect(r.stderr).toMatch(/canonical finding P1-#9 vanished/)
  }, 30000)

  it('a malformed batch heading (wrong separator) → exit 1, not silently attached to prev batch (Codex R2 P1)', () => {
    const r = runInSandbox('check', (sb) => {
      const rm = path.join(sb, RM)
      // `### Batch 3 · …` → `### Batch 3 - …` (hyphen instead of the canonical ·)
      writeFileSync(rm, readFileSync(rm, 'utf8').replace(/^### Batch 3 ·/m, '### Batch 3 -'))
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/malformed batch heading/)
  }, 30000)

  it('a Findings block outside a valid batch heading cannot be silently ignored (C17 tooth)', () => {
    const r = runInSandbox('status', (sb) => {
      const rm = path.join(sb, RM)
      const roadmap = readFileSync(rm, 'utf8')
      const corrupted = roadmap.replace(
        /^## Fix batches\b[^\r\n]*$/m,
        '$&\n\n- **Findings（1）**：`GHOST-#999`'
      )
      if (corrupted === roadmap) throw new Error('failed to inject orphan Findings block')
      writeFileSync(rm, corrupted)
    })
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toMatch(/Findings block outside a valid batch heading/)
  }, 30000)

  it('an empty roadmap batch cannot produce a check OK line (C3 tooth)', () => {
    let batchNumber = null
    const r = runInSandbox('check', (sb) => {
      const rm = path.join(sb, RM)
      const roadmap = readFileSync(rm, 'utf8')
      batchNumber = countRoadmapBatches(roadmap) + 1
      writeFileSync(
        rm,
        appendFixBatch(
          roadmap,
          `### Batch ${batchNumber} · synthetic empty-batch witness

- **Findings（0）**：（none yet）`
        )
      )
    })
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toMatch(new RegExp(`Batch ${batchNumber} has no findings`))
  }, 30000)

  it('a count-consistent roadmap gap cannot produce a check OK line (C30 tooth)', () => {
    let expectedUpperBound = null
    const r = runInSandbox('check', (sb) => {
      const worklistPath = path.join(sb, WL)
      const worklist = readFileSync(worklistPath, 'utf8')
      const expandedWorklist = worklist.replace(
        /^(## P0\/P1[^\r\n]*\r?\n)/m,
        '$1\n- #99997 [CLOSED] P3 `tests/fixtures/gapped-batch.js:1` — synthetic gap witness\n'
      )
      if (expandedWorklist === worklist) {
        throw new Error('failed to add synthetic gapped-batch finding')
      }
      writeFileSync(worklistPath, expandedWorklist)

      const roadmapPath = path.join(sb, RM)
      const roadmap = readFileSync(roadmapPath, 'utf8')
      const existingBatchCount = countRoadmapBatches(roadmap)
      expectedUpperBound = existingBatchCount + 1
      writeFileSync(
        roadmapPath,
        appendFixBatch(
          roadmap,
          `### Batch ${existingBatchCount + 2} · synthetic gapped batch

- **Findings（1）**：\`P1-#99997\``
        )
      )
    })
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toMatch(
      new RegExp(`roadmap batch numbers are not contiguous 1\\.\\.${expectedUpperBound}`)
    )
  }, 30000)

  const MAN = 'docs/audits/2026-07-project-backlog/finding-manifest.json'

  it('editing the manifest ALONE (drop an id) → exit 1 (sha tamper-evidence) — Codex R4 #1', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, MAN)
      const m = JSON.parse(readFileSync(p, 'utf8'))
      delete m.projection['P1-#9']
      m.count = Object.keys(m.projection).length
      writeFileSync(p, JSON.stringify(m, null, 2))
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/sha .*expected|tampered/)
  }, 30000)

  it('editing the manifest count ALONE → exit 1 (count vs projection size)', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, MAN)
      const manifest = JSON.parse(readFileSync(p, 'utf8'))
      manifest.count -= 1
      writeFileSync(p, JSON.stringify(manifest, null, 2))
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/count \d+|sha/)
  }, 30000)

  it('worklist priority drift (P1→P3) → exit 1 (manifest pins it)', () => {
    let pinnedPriority = null
    let driftedPriority = null
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, WL)
      const manifest = JSON.parse(readFileSync(path.join(sb, MAN), 'utf8'))
      pinnedPriority = manifest?.projection?.[CANONICAL_WITNESS]?.priority
      if (!/^P\d$/.test(pinnedPriority)) {
        throw new Error(`${CANONICAL_WITNESS} has no manifest-pinned priority`)
      }
      driftedPriority = pinnedPriority === 'P3' ? 'P2' : 'P3'
      writeFileSync(
        p,
        mutateCanonicalFindingLine(readFileSync(p, 'utf8'), CANONICAL_WITNESS, (line) =>
          line.replace(/^(- #\d+ \[[^\]]+\]) P\d(\s+`)/, `$1 ${driftedPriority}$2`)
        )
      )
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(
      `${CANONICAL_WITNESS} priority drifted: ${pinnedPriority} → ${driftedPriority}`
    )
  }, 30000)

  it('worklist line-only drift → exit 1 and names the pinned anchor (C2 tooth)', () => {
    const r = runInSandbox('status', (sb) => {
      const p = path.join(sb, WL)
      writeFileSync(
        p,
        readFileSync(p, 'utf8').replace('`api/portfolio-mdd.js:19`', '`api/portfolio-mdd.js:2519`')
      )
    })
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toMatch(/canonical finding P1-#9 line drifted: '19' → '2519'/)
  }, 30000)

  it('reopening a [CLOSED] finding while keeping its · closed #N ref → exit 1 (reopen typo) — Codex R4 #4', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, WL)
      writeFileSync(
        p,
        readFileSync(p, 'utf8').replace(
          '[CLOSED] P3 `api/debug-bridge-auth.js:13`',
          '[OPEN] P3 `api/debug-bridge-auth.js:13`'
        )
      )
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/carries a closure ref but status/)
  }, 30000)

  it('PARTIAL cannot bypass a retained closure ref (C16 tooth)', () => {
    const r = runInSandbox('status', (sb) => {
      const p = path.join(sb, WL)
      const worklist = readFileSync(p, 'utf8')
      const corrupted = worklist.replace(
        '[CLOSED] P3 `api/debug-bridge-auth.js:13`',
        '[PARTIAL] P3 `api/debug-bridge-auth.js:13`'
      )
      if (corrupted === worklist) throw new Error('failed to build PARTIAL closure-ref witness')
      writeFileSync(p, corrupted)
    })
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toMatch(/finding A-#19 carries a closure ref but status is \[PARTIAL\]/)
  }, 30000)

  it('reopen bypass via changing · to - punctuation on the closure ref → still exit 1 — Codex R5 #5', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, WL)
      let t = readFileSync(p, 'utf8')
      t = t
        .replace(
          '[CLOSED] P3 `api/debug-bridge-auth.js:13`',
          '[OPEN] P3 `api/debug-bridge-auth.js:13`'
        )
        .replace('· closed #827', '- closed #827')
      writeFileSync(p, t)
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/carries a closure ref but status/)
  }, 30000)

  it('editing the manifest sha256 field alone → exit 1 (envelope check) — Codex R5 #2', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, MAN)
      writeFileSync(
        p,
        readFileSync(p, 'utf8').replace(/"sha256": "[0-9a-f]+"/, '"sha256": "deadbeef"')
      )
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/sha256 field ≠|sha .*expected/)
  }, 30000)

  it('gutting a finding (changing its file in worklist) → exit 1 (manifest pins file) — Codex R3', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, WL)
      writeFileSync(p, readFileSync(p, 'utf8').replace('api/portfolio-mdd.js:19', 'deleted.js:1'))
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/P1-#9 file drifted/)
  }, 30000)

  it('count-consistent batch reassignment → its own drift error (C1 tooth)', () => {
    const r = runInSandbox('status', (sb) => {
      const p = path.join(sb, RM)
      const lines = readFileSync(p, 'utf8').split('\n')
      const from = lines.findIndex(
        (line) => /^\- \*\*Findings/.test(line) && line.includes('P1-#9')
      )
      const to = lines.findIndex((line) => /^\- \*\*Findings/.test(line) && /\bA-#14\b/.test(line))
      if (from < 0 || to < 0 || from === to) {
        throw new Error('failed to locate distinct Batch 1/2 Findings lines')
      }
      const adjustDeclared = (line, delta) =>
        line.replace(
          /(\*\*Findings[（(])(\d+)([）)])/,
          (_, prefix, count, suffix) => `${prefix}${Number(count) + delta}${suffix}`
        )
      lines[from] = adjustDeclared(lines[from].replace(/\bP1-#9\s*/, ''), -1)
      lines[to] = adjustDeclared(lines[to].replace('A-#14', 'P1-#9 A-#14'), 1)
      writeFileSync(p, lines.join('\n'))
    })
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toMatch(/canonical finding P1-#9 batch drifted: B1 → B2 \(reassignment\)/)
    expect(r.stderr).not.toMatch(/declares/)
  }, 30000)

  it('a Findings declared count that mismatches the listed ids → exit 1 — Codex R3 #4', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, RM)
      writeFileSync(
        p,
        readFileSync(p, 'utf8').replace(
          /\*\*Findings（(\d+)）/,
          (m, n) => `**Findings（${Number(n) + 5}）`
        )
      )
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/declares/)
  }, 30000)

  it('a duplicate finding token within one batch → exit 1 — Codex R3 #4', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, RM)
      writeFileSync(
        p,
        readFileSync(p, 'utf8').replace(/(\*\*Findings（\d+）\*\*：`)([A-Z0-9]+-#\d+)/, '$1$2 $2')
      )
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/more than once/)
  }, 30000)

  it('CRLF line endings still parse (not 0 findings) — Codex R2 P2', () => {
    const r = runInSandbox('check', (sb) => {
      for (const f of [WL, RM]) {
        const p = path.join(sb, f)
        writeFileSync(p, readFileSync(p, 'utf8').replace(/\n/g, '\r\n'))
      }
    })
    expect(r.status).toBe(0)
    const total = countFindings(r.backlogFixture.worklist)
    expect(r.stdout).toMatch(new RegExp(`· ${total} findings \\(`))
  }, 30000)
})

describe('B1-last selector rule (sandboxed — full backlog copied, statuses normalized)', () => {
  // The live worklist currently has open findings only in B1, so no assertion against real state can
  // distinguish "B1 was correctly chosen because it is the last one left" from "the deferral rule was
  // deleted". These sandbox cases normalize the full backlog to CLOSED, then precisely reopen
  // findings to drive each selector state through the CLI's own stdout.
  const WL = 'docs/audits/2026-07-project-backlog/worklist-full.md'
  // B1 finding (no closure ref): P1-#9
  const B1_REF = 'api/portfolio-mdd.js:19'
  // B2 finding (has closure ref, stripped by setFindingStatus): A-#14
  const B2_REF = 'api/_lib/auth-middleware.js:76'
  // Second B2 finding: Z-#17. Two PARTIAL findings distinguish both status tallies.
  const B2_PARTIAL_REF = 'api/telemetry.js:304'
  // B10 finding: C-#36. Multi-digit ordering distinguishes numeric sort from lexical sort.
  const B10_REF = 'src/components/reports/DailyReadyState.jsx:686'
  const LONG_DESC_WITNESS =
    'fixture description must retain the full eighty-character CLI excerpt before truncation; this tail keeps the source longer than eighty characters'
  const mixedPartialEntries = [
    [B1_REF, 'OPEN'],
    [B2_REF, 'PARTIAL'],
    [B2_PARTIAL_REF, 'PARTIAL'],
  ]

  const mixedPartialWorklist = (text) =>
    setFindingDescription(
      normalizeAndReopen(text, mixedPartialEntries),
      B2_PARTIAL_REF,
      LONG_DESC_WITNESS
    )

  const expectMixedPartialStatus = (r) => {
    const { worklist, roadmap } = r.backlogFixture
    const total = countFindings(worklist)
    const batch2 = roadmapBatchContract(roadmap, 2)
    const lines = outputLines(r.stdout)

    expect(lines).toHaveLength(11)
    expect(lines[0]).toBe('# Backlog status (docs/audits/2026-07-project-backlog)')
    expectCompletenessLine(lines[1], r.backlogFixture)
    expect(lines[2]).toBe(`Total ${total} · OPEN 1 · PARTIAL 2 · CLOSED ${total - 3}`)
    expect(lines[3]).toBe('Remaining by priority: P1=1 P3=2')
    expect(lines[4]).toBe('')
    expect(lines[5]).toBe(`➡️  NEXT BATCH: Batch 2 · ${batch2.title}`)
    expect(lines[6]).toBe(`   2/${batch2.findingCount} findings still open:`)
    expect(lines[7]).toMatch(/^   - A-#14 \[PARTIAL\] P3 api\/_lib\/auth-middleware\.js:76 — .+$/)

    const longFinding = lines[8].match(/^   - Z-#17 \[PARTIAL\] P3 api\/telemetry\.js:304 — (.+)$/)
    expect(longFinding).not.toBeNull()
    const printedDescription = longFinding?.[1] ?? ''
    expect(LONG_DESC_WITNESS.length).toBeGreaterThan(80)
    expect(printedDescription).toHaveLength(80)
    expect(LONG_DESC_WITNESS.startsWith(printedDescription)).toBe(true)

    expect(lines[9]).toBe('')
    expect(lines[10]).toBe('   (Batch 1 IDOR is deferred to LAST per owner 2026-07-23.)')
  }

  const expectAllClosedStatus = (r) => {
    const total = countFindings(r.backlogFixture.worklist)
    const lines = outputLines(r.stdout)

    expect(lines).toHaveLength(6)
    expect(lines[0]).toBe('# Backlog status (docs/audits/2026-07-project-backlog)')
    expectCompletenessLine(lines[1], r.backlogFixture)
    expect(lines[2]).toBe(`Total ${total} · OPEN 0 · PARTIAL 0 · CLOSED ${total}`)
    expect(lines[3]).toBe('Remaining by priority: none')
    expect(lines[4]).toBe('')
    expect(lines[5]).toBe('🎉 No open findings in any batch — backlog clear.')
  }

  const addClosedSyntheticFindingToBatch2 = (sandbox) => {
    const worklistPath = path.join(sandbox, WL)
    const worklist = readFileSync(worklistPath, 'utf8')
    const syntheticFinding =
      '- #99998 [CLOSED] P3 `tests/fixtures/live-value-proof.js:1` — synthetic live-value settling finding'
    const expandedWorklist = worklist.replace(
      /^(## 族 A[^\r\n]*\r?\n)/m,
      `$1\n${syntheticFinding}\n`
    )
    if (expandedWorklist === worklist) throw new Error('failed to add synthetic worklist finding')
    writeFileSync(worklistPath, expandedWorklist)

    const roadmapPath = path.join(sandbox, ROADMAP_RELATIVE)
    const roadmap = readFileSync(roadmapPath, 'utf8')
    const roadmapLines = roadmap.split('\n')
    const batch2Heading = roadmapLines.findIndex((line) => /^### Batch 2 ·/.test(line))
    const nextBatchHeading = roadmapLines.findIndex(
      (line, index) => index > batch2Heading && /^### Batch \d+ ·/.test(line)
    )
    const batch2End = nextBatchHeading < 0 ? roadmapLines.length : nextBatchHeading
    const findingsLine = roadmapLines.findIndex(
      (line, index) => index > batch2Heading && index < batch2End && /^- \*\*Findings/.test(line)
    )
    if (batch2Heading < 0 || findingsLine < 0) {
      throw new Error('failed to locate Batch 2 Findings line')
    }
    roadmapLines[findingsLine] = roadmapLines[findingsLine]
      .replace(
        /(\*\*Findings[（(])(\d+)([）)])/,
        (_, prefix, declared, suffix) => `${prefix}${Number(declared) + 1}${suffix}`
      )
      .replace(/(\*\*Findings[（(]\d+[）)]\*\*：)/, '$1`A-#99998`；')
    if (!roadmapLines[findingsLine].includes('A-#99998')) {
      throw new Error('failed to add synthetic roadmap finding')
    }
    writeFileSync(roadmapPath, roadmapLines.join('\n'))
  }

  it('B1 OPEN + B2 OPEN → NEXT BATCH: Batch 2 (B1 deferred)', () => {
    const r = runInSandbox('status', (sb) => {
      const p = path.join(sb, WL)
      writeFileSync(
        p,
        normalizeAndReopen(readFileSync(p, 'utf8'), [
          [B1_REF, 'OPEN'],
          [B2_REF, 'OPEN'],
        ])
      )
    })
    expect(r.status).toBe(0)
    const batch2 = roadmapBatchContract(r.backlogFixture.roadmap, 2)
    expect(r.stdout).toMatch(/NEXT BATCH: Batch 2 /)
    expect(r.stdout).not.toMatch(/NEXT BATCH: Batch 1 /)
    expect(r.stdout).toMatch(new RegExp(`1/${batch2.findingCount} findings still open:`))
    expect(r.stdout).toMatch(/- A-#14 \[OPEN\]/)
    expect(r.stdout).not.toMatch(/\[CLOSED\]/)
  }, 30000)

  it('only B1 OPEN → NEXT BATCH: Batch 1 (sole remaining)', () => {
    const r = runInSandbox('status', (sb) => {
      const p = path.join(sb, WL)
      writeFileSync(p, normalizeAndReopen(readFileSync(p, 'utf8'), [[B1_REF, 'OPEN']]))
    })
    expect(r.status).toBe(0)
    const batch1 = roadmapBatchContract(r.backlogFixture.roadmap, 1)
    expect(r.stdout).toMatch(/NEXT BATCH: Batch 1 /)
    expect(r.stdout).toMatch(new RegExp(`1/${batch1.findingCount} findings still open:`))
    expect(r.stdout).toMatch(/- P1-#9 \[OPEN\]/)
    expect(r.stdout).not.toMatch(/\[CLOSED\]/)
  }, 30000)

  it('check success line locks all counts on a mixed OPEN/PARTIAL sandbox fixture', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, WL)
      writeFileSync(p, mixedPartialWorklist(readFileSync(p, 'utf8')))
    })
    expect(r.status).toBe(0)
    const total = countFindings(r.backlogFixture.worklist)
    const batches = countRoadmapBatches(r.backlogFixture.roadmap)
    // The triage coverage/pending counts are derived from the sidecar the sandbox copied, so they
    // are asserted as live values rather than literals — a literal here would be the same mistake
    // this gate was added to remove.
    const triage = JSON.parse(
      readFileSync(path.join(process.cwd(), BACKLOG_DIR, 'outside-worklist-triage.json'), 'utf8')
    )
    const covered = Object.keys(triage.entries).length
    const unreviewed = Object.values(triage.entries).filter(
      (row) => row.verdict === 'unreviewed'
    ).length
    expect(r.stdout).toBe(
      `backlog-tracker check OK · ${total} findings (3 open) · ${batches} batches · all roadmap ids resolve · 0 orphans · triage covers ${covered} sweep findings (${unreviewed} unreviewed)\n`
    )
  }, 30000)

  it('B1 OPEN + two B2 PARTIAL locks every status line and keeps PARTIAL non-CLOSED', () => {
    const r = runInSandbox('status', (sb) => {
      const p = path.join(sb, WL)
      writeFileSync(p, mixedPartialWorklist(readFileSync(p, 'utf8')))
    })
    expect(r.status).toBe(0)
    expectMixedPartialStatus(r)
  }, 30000)

  it('live-count settling: one added finding changes total/B2 size without changing the contract', () => {
    const liveFixture = readBacklogFixture(process.cwd())
    const liveTotal = countFindings(liveFixture.worklist)
    const liveBatch2Count = roadmapBatchContract(liveFixture.roadmap, 2).findingCount
    const r = runInSandbox('status', (sb) => {
      addClosedSyntheticFindingToBatch2(sb)
      const p = path.join(sb, WL)
      writeFileSync(p, mixedPartialWorklist(readFileSync(p, 'utf8')))
    })
    expect(r.status).toBe(0)
    expect(countFindings(r.backlogFixture.worklist)).toBe(liveTotal + 1)
    expect(roadmapBatchContract(r.backlogFixture.roadmap, 2).findingCount).toBe(liveBatch2Count + 1)
    expectMixedPartialStatus(r)
  }, 30000)

  it('all CLOSED locks the clear output and omits the B1-deferred footer', () => {
    const r = runInSandbox('status', (sb) => {
      const p = path.join(sb, WL)
      writeFileSync(p, normalizeAndReopen(readFileSync(p, 'utf8'), []))
    })
    expect(r.status).toBe(0)
    expectAllClosedStatus(r)
    expect(r.stdout).not.toMatch(/deferred to LAST/)
  }, 30000)

  it('B1 CLOSED + B2/B3 OPEN → Batch 2 with no stale deferred footer', () => {
    const r = runInSandbox('status', (sb) => {
      const p = path.join(sb, WL)
      writeFileSync(
        p,
        normalizeAndReopen(readFileSync(p, 'utf8'), [
          [B2_REF, 'OPEN'],
          ['api/cron/snapshot-portfolios.js:469', 'OPEN'], // B3: B-#97
        ])
      )
    })
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/NEXT BATCH: Batch 2 /)
    expect(r.stdout).not.toMatch(/NEXT BATCH: Batch 3 /)
    expect(r.stdout).not.toMatch(/deferred to LAST/)
  }, 30000)

  it('B2 OPEN + B10 OPEN → NEXT BATCH: Batch 2 (numeric, not lexical, ordering)', () => {
    const r = runInSandbox('status', (sb) => {
      const p = path.join(sb, WL)
      writeFileSync(
        p,
        normalizeAndReopen(readFileSync(p, 'utf8'), [
          [B2_REF, 'OPEN'],
          [B10_REF, 'OPEN'],
        ])
      )
    })
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/NEXT BATCH: Batch 2 /)
    expect(r.stdout).not.toMatch(/NEXT BATCH: Batch 10 /)
  }, 30000)
})

describe('backlog sentinel wiring mutation tooth', () => {
  it('keeps the standalone sentinel contract intact', () => {
    expect(sentinelWiringViolations(readIfPresent(SENTINEL_WORKFLOW))).toEqual([])
  })

  it('turns red if the main push branch trigger is removed', () => {
    const source = readIfPresent(SENTINEL_WORKFLOW)
    const mutant = source.replace('branches: [main]', 'branches: [sentinel-disabled]')
    expect(mutant).not.toBe(source)
    expect(sentinelWiringViolations(source)).toEqual([])
    expect(sentinelWiringViolations(mutant)).toContain(
      'backlog sentinel push branches must include main'
    )
  })

  it('turns red if the sentinel stops covering its own workflow file', () => {
    const source = readIfPresent(SENTINEL_WORKFLOW)
    const mutant = source.replace(`              ${SENTINEL_RELATIVE}\n`, '')
    expect(mutant).not.toBe(source)
    expect(sentinelWiringViolations(source)).toEqual([])
    expect(sentinelWiringViolations(mutant)).toContain(
      `backlog sentinel detect-backlog diff must include ${SENTINEL_RELATIVE}`
    )
  })

  it('turns red if workflow-level push paths return and can hide a missing check', () => {
    const source = readIfPresent(SENTINEL_WORKFLOW)
    const mutant = source.replace(
      '    branches: [main]\n',
      "    branches: [main]\n    paths:\n      - 'scripts/backlog-tracker.mjs'\n"
    )
    expect(mutant).not.toBe(source)
    expect(sentinelWiringViolations(source)).toEqual([])
    expect(sentinelWiringViolations(mutant)).toContain(
      'backlog sentinel push must not use workflow-level paths: path filtering can omit the check; a job conditional skip reports Success'
    )
  })

  it('turns red if a missing before SHA stops failing open to the tracker', () => {
    const source = readIfPresent(SENTINEL_WORKFLOW)
    const mutant = source.replace(
      "          backlog=true\n          reason='before SHA unavailable; failing open'",
      "          backlog=false\n          reason='before SHA unavailable; skipping tracker'"
    )
    expect(mutant).not.toBe(source)
    expect(sentinelWiringViolations(source)).toEqual([])
    expect(sentinelWiringViolations(mutant)).toContain(
      'backlog sentinel missing-before SHA path must fail open and run the tracker'
    )
  })

  it('turns red if an in-progress sentinel can be cancelled', () => {
    const source = readIfPresent(SENTINEL_WORKFLOW)
    const mutant = source.replace('cancel-in-progress: false', 'cancel-in-progress: true')
    expect(mutant).not.toBe(source)
    expect(sentinelWiringViolations(source)).toEqual([])
    expect(sentinelWiringViolations(mutant)).toContain(
      'backlog sentinel concurrency cancel-in-progress must be false'
    )
  })

  it('turns red if concurrency stops being isolated by commit SHA', () => {
    const source = readIfPresent(SENTINEL_WORKFLOW)
    const mutant = source.replace('github.sha', 'github.ref')
    expect(mutant).not.toBe(source)
    expect(sentinelWiringViolations(source)).toEqual([])
    expect(sentinelWiringViolations(mutant)).toContain(
      'backlog sentinel concurrency group must include github.sha'
    )
  })

  it('turns red if the sentinel job loses its explicit name', () => {
    const source = readIfPresent(SENTINEL_WORKFLOW)
    const mutant = source.replace('    name: backlog-tracker\n', '')
    expect(mutant).not.toBe(source)
    expect(sentinelWiringViolations(source)).toEqual([])
    expect(sentinelWiringViolations(mutant)).toContain(
      'backlog sentinel job must have explicit name backlog-tracker'
    )
  })

  it('turns red if the sentinel no longer runs the targeted tracker test', () => {
    const source = readIfPresent(SENTINEL_WORKFLOW)
    const mutant = source.replace(SENTINEL_COMMAND, 'npm run verify:local:tests')
    expect(mutant).not.toBe(source)
    expect(sentinelWiringViolations(source)).toEqual([])
    expect(sentinelWiringViolations(mutant)).toContain(
      `backlog sentinel must run exactly: ${SENTINEL_COMMAND}`
    )
  })

  it('turns red if the always-run summary loses the triggering SHA identity', () => {
    const source = readIfPresent(SENTINEL_WORKFLOW)
    const mutant = source.replace(
      '          TRIGGERING_SHA: ${{ github.sha }}\n',
      '          TRIGGERING_SHA: unavailable\n'
    )
    expect(mutant).not.toBe(source)
    expect(sentinelWiringViolations(source)).toEqual([])
    expect(sentinelWiringViolations(mutant)).toContain(
      'backlog sentinel summary must always print the triggering SHA, run URL, and whether the tracker ran'
    )
  })
})

describe('PR-stage backlog sentinel wiring mutation tooth', () => {
  it.each([
    ['removed', (source) => source.replace('  push:\n    branches: [main]', '')],
    [
      'another branch',
      (source) => source.replace('  push:\n    branches: [main]', '  push:\n    branches: [other]'),
    ],
    [
      'path filtered',
      (source) =>
        source.replace(
          '  push:\n    branches: [main]',
          '  push:\n    branches: [main]\n    paths: [src/**]'
        ),
    ],
  ])('turns red when main push safety is %s while PR sentinel rules remain active', (_, mutate) => {
    const source = readIfPresent(CI_WORKFLOW)
    const mutant = mutate(source)
    expect(mutant).not.toBe(source)
    expect(ciBacklogWiringViolations(source)).toEqual([])
    expect(ciBacklogWiringViolations(mutant)).toContain(
      'CI main safety must run every push to main without path filtering'
    )
  })

  it('keeps the targeted verify-local contract intact', () => {
    expect(ciBacklogWiringViolations(readIfPresent(CI_WORKFLOW))).toEqual([])
  })

  it.each([
    ['no job condition', undefined],
    ['upstream failure handling', '${{ !cancelled() }}'],
    ['always', '${{ always() }}'],
  ])('still accepts the unconditional required job: %s', (_, condition) => {
    const workflow = parseYaml(readIfPresent(CI_WORKFLOW))
    workflow.jobs['verify-local'].if = condition
    workflow.jobs['verify-local'].name = 'verify-local'
    expect(ciBacklogWiringViolations(stringifyYaml(workflow))).toEqual([])
  })

  it.each([
    [
      'path-gated if',
      (job) => {
        job.if = "${{ needs.detect-paths.outputs.dashboard == 'true' }}"
      },
    ],
    [
      'event and path gate',
      (job) => {
        job.if = job.if.replace(
          '!cancelled()',
          "!cancelled() && needs.detect-paths.outputs.dashboard == 'true'"
        )
      },
    ],
    [
      'missing rename',
      (job) => {
        delete job.name
      },
    ],
    [
      'fixed required name',
      (job) => {
        job.name = 'verify-local'
      },
    ],
    [
      'name expression made literal',
      (job) => {
        job.name = job.name.replace(/\$\{\{|\}\}/g, '')
      },
    ],
    [
      'required name on skip',
      (job) => {
        job.name = job.name.replace("'verify-local-deferred'", "'verify-local'")
      },
    ],
    [
      'different if label',
      (job) => {
        job.if = job.if.replace('ci:merge-ready', 'ci:other')
      },
    ],
    [
      'different name label',
      (job) => {
        job.name = job.name.replace('ci:merge-ready', 'ci:other')
      },
    ],
    [
      'same unapproved event gate',
      (job) => {
        job.if = job.if.replace('ci:merge-ready', 'ci:other')
        job.name = job.name.replace('ci:merge-ready', 'ci:other')
      },
    ],
    [
      'path gate in both fields',
      (job) => {
        job.if = "${{ !cancelled() && needs.detect-paths.outputs.dashboard == 'true' }}"
        job.name =
          "${{ needs.detect-paths.outputs.dashboard == 'true' && 'verify-local' || 'verify-local-deferred' }}"
      },
    ],
    [
      'whitespace inside label',
      (job) => {
        job.if = job.if.replace('ci:merge-ready', 'ci:merge- ready')
      },
    ],
    [
      'cancel guard removed',
      (job) => {
        job.if = job.if.replace('!cancelled() && ', '')
      },
    ],
    [
      'bare false',
      (job) => {
        job.if = false
      },
    ],
  ])('turns red when verify-local has %s', (_, mutate) => {
    const source = readIfPresent(CI_WORKFLOW)
    const workflow = parseYaml(source)
    const job = workflow.jobs['verify-local']
    const before = structuredClone(job)
    mutate(job)
    expect(job).not.toEqual(before)
    expect(ciBacklogWiringViolations(source)).toEqual([])
    expect(ciBacklogWiringViolations(stringifyYaml(workflow))).toContain(
      'required jobs.verify-local must not be path-gated'
    )
  })

  it('turns red if the targeted tracker step is removed', () => {
    const source = readIfPresent(CI_WORKFLOW)
    const mutant = source.replace(SENTINEL_COMMAND, 'node --version')
    expect(mutant).not.toBe(source)
    expect(ciBacklogWiringViolations(source)).toEqual([])
    expect(ciBacklogWiringViolations(mutant)).toContain(
      `verify-static must run exactly one targeted step: ${SENTINEL_COMMAND}`
    )
  })

  it('turns red if backlog docs are routed back through the full Vitest suite', () => {
    const source = readIfPresent(CI_WORKFLOW)
    const marker =
      "              - 'agent-bridge-standalone/workers/**'\n            # 2026-07-26: browser a11y gates"
    const mutant = source.replace(
      marker,
      "              - 'agent-bridge-standalone/workers/**'\n              - 'docs/audits/2026-07-project-backlog/**'\n            # 2026-07-26: browser a11y gates"
    )
    expect(mutant).not.toBe(source)
    expect(ciBacklogWiringViolations(source)).toEqual([])
    expect(ciBacklogWiringViolations(mutant)).toContain(
      'CI tests-changed must not include the backlog docs glob'
    )
  })
})

/**
 * #903 不變式：每個 validation 檢查都要有一個「只靠它自己變紅」的 witness。
 * exit 1 不算——拿掉一個檢查後 CLI 常常仍 exit 1，是別的 error 頂著。每支 witness
 * 斷言的是該 mutant 改掉的下游狀態或它專屬的那一句訊息；mutation 證據見 #903 PR body。
 *
 * | 編號 | 檢查 | mutant | witness 斷言 |
 * |---|---|---|---|
 * | C11 | parseRoadmap 壞 `### Batch` heading 後 `current = null` | 不歸零 | 下一行 Findings 報 outside、前一 batch 的 findingIds 不變 |
 * | C28 | parseWorklist 未知狀態只推 problem、照樣收進結果 | 推完 `continue` | `[WIP]` finding 仍在結果裡；CLI 不報 vanished |
 * | C31 | validateBacklog 擋重複 batch 編號 | 整段刪掉 | `duplicate roadmap batch number N` |
 * | C34 | validateBacklog `worklist parsed zero findings` | 刪掉 | 該句出現（單元＋CLI） |
 * | C37 | parseWorklist section header 前的 finding 推 problem 後 `continue` | 不 continue | 不進結果、沒有 `null-#` key |
 * | C46 | validateBacklog `roadmap parsed zero batches` | 刪掉 | 該句出現（單元＋CLI） |
 *
 * C31 的冗餘：經 parseRoadmap 進來的重複編號必然同時觸發它的連續性檢查（N 個編號有
 * 重複就不可能剛好是 1..N），所以 CLI 層 witness 只能斷言那一句本身，不是單一違規。
 * 連續性檢查住在 parseRoadmap、不在 validateBacklog，所以單元層直接餵 validateBacklog
 * 可以避開 contiguity；manifest 故意給 null（另會多一條 missing projection），目標訊息
 * 獨立斷言。
 */
describe('validation witnesses — each check turns red on its own (#903)', () => {
  const SANDBOX_WL = 'docs/audits/2026-07-project-backlog/worklist-full.md'
  const SANDBOX_RM = 'docs/audits/2026-07-project-backlog/consensus-roadmap.md'
  const C28_CANONICAL = 'P1-#9'
  const finding = (id) => ({
    id,
    num: 1,
    ns: 'A',
    status: 'OPEN',
    priority: 'P2',
    file: 'x.js',
    line: '1',
    location: 'x.js:1',
    desc: 'witness',
  })
  const batch = (n, ids) => ({ batch: n, title: `B${n}`, findingIds: ids, declared: ids.length })
  // C11／C31 CLI witnesses overwrite the sandbox roadmap with a fixed minimal one instead of
  // editing the real roadmap: no selector has to mirror parseRoadmap's grammar (spacing, leading
  // zeros, section boundaries). Other diagnostics this causes are expected; only the target
  // message is asserted.
  const C11_ROADMAP = [
    '## Fix batches',
    '',
    '### Batch 1 · first',
    '',
    '- **Findings（1）**：`A-#1`',
    '',
    '### Batch 2 - broken separator',
    '',
    '- **Findings（1）**：`A-#2`',
    '',
  ].join('\n')
  const C31_ROADMAP = [
    '## Fix batches',
    '',
    '### Batch 1 · first',
    '',
    '- **Findings（1）**：`A-#1`',
    '',
    '### Batch 1 · duplicate',
    '',
    '- **Findings（1）**：`A-#2`',
    '',
  ].join('\n')

  it('C11: a Findings line after a malformed heading is reported, not attached to the previous batch', () => {
    const RM = [
      '## Fix batches',
      '',
      '### Batch 1 · first',
      '',
      '- **Findings（1）**：`A-#1`',
      '',
      '### Batch 2 - broken separator',
      '',
      '- **Findings（1）**：`A-#2`',
      '',
    ].join('\n')
    const { batches, problems } = parseRoadmap(RM)
    expect(problems, 'C11: malformed heading must be reported').toContain(
      'L7: malformed batch heading: ### Batch 2 - broken separator'
    )
    expect(
      problems,
      'C11: Findings after a malformed heading must be outside a valid batch heading'
    ).toContain('L9: Findings block outside a valid batch heading')
    expect(batches.map((b) => b.batch)).toEqual([1])
    expect(batches[0].findingIds, 'C11: previous batch findingIds must not absorb A-#2').toEqual([
      'A-#1',
    ])
  })

  it('C11 (CLI): a malformed heading reports its Findings as outside a valid batch heading', () => {
    const r = runInSandbox('check', (sb) => {
      writeFileSync(path.join(sb, SANDBOX_RM), C11_ROADMAP)
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/malformed batch heading: ### Batch 2 - broken separator/)
    expect(r.stderr, 'C11: Findings block outside a valid batch heading').toMatch(
      /Findings block outside a valid batch heading/
    )
  }, 30000)

  it('C28: an unknown-status finding is reported AND kept in the parse result', () => {
    const { findings, problems } = parseWorklist('## 族 A\n\n- #7 [WIP] P2 `x.js:1` — y\n')
    expect(problems).toEqual(['L3: unknown status [WIP] (allowed: OPEN/PARTIAL/CLOSED)'])
    expect(findings.has('A-#7'), 'C28: [WIP] finding A-#7 must stay in the parse result').toBe(true)
    expect(findings.get('A-#7').status).toBe('WIP')
  })

  it('C28 (CLI): an unknown-status canonical finding is not reported as vanished', () => {
    const r = runInSandbox('check', (sb) => {
      const p = path.join(sb, SANDBOX_WL)
      writeFileSync(
        p,
        mutateCanonicalFindingLine(readFileSync(p, 'utf8'), C28_CANONICAL, setUnknownFindingStatus)
      )
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/unknown status \[WIP\]/)
    expect(
      r.stderr,
      'C28: unknown-status finding must not vanish from the parse result'
    ).not.toMatch(`canonical finding ${C28_CANONICAL} vanished`)
  }, 30000)

  it('C31: validateBacklog reports a duplicate batch number without the parser contiguity error', () => {
    // parseRoadmap's contiguity check is bypassed here (problems: []). manifest is null on
    // purpose, which adds a missing-projection error; the target message is asserted alone.
    const errs = validateBacklog({
      findings: new Map([
        ['A-#1', finding('A-#1')],
        ['A-#2', finding('A-#2')],
      ]),
      problems: [],
      batches: [batch(1, ['A-#1']), batch(1, ['A-#2'])],
      manifest: null,
    })
    expect(errs, 'C31: duplicate roadmap batch number').toContain(
      'duplicate roadmap batch number 1'
    )
  })

  it('C31 (CLI): a duplicated batch heading names the duplicate (redundant with contiguity)', () => {
    const r = runInSandbox('check', (sb) => {
      writeFileSync(path.join(sb, SANDBOX_RM), C31_ROADMAP)
    })
    expect(r.status).toBe(1)
    // Redundant by construction: a duplicate always also breaks contiguity 1..N.
    expect(r.stderr).toMatch(/roadmap batch numbers are not contiguous/)
    expect(r.stderr, 'C31: duplicate roadmap batch number').toMatch(
      /duplicate roadmap batch number 1\b/
    )
  }, 30000)

  it('C34: validateBacklog reports an empty worklist', () => {
    const errs = validateBacklog({
      findings: new Map(),
      problems: [],
      batches: [batch(1, [])],
      manifest: null,
    })
    expect(errs, 'C34: worklist parsed zero findings').toContain('worklist parsed zero findings')
    const control = validateBacklog({
      findings: new Map([['A-#1', finding('A-#1')]]),
      problems: [],
      batches: [batch(1, ['A-#1'])],
      manifest: null,
    })
    expect(control).not.toContain('worklist parsed zero findings')
  })

  it('C34 (CLI): an empty worklist is named even under the never-forget flood', () => {
    const r = runInSandbox('check', (sb) => {
      writeFileSync(path.join(sb, SANDBOX_WL), '# worklist\n\n## 族 A\n\n')
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/never-forget violation/)
    expect(r.stderr, 'C34: worklist parsed zero findings').toMatch(/worklist parsed zero findings/)
  }, 30000)

  it('C34 (CLI): drains all validation errors to piped stderr before exiting', () => {
    const r = runInSandbox('check', (sb) => {
      writeFileSync(path.join(sb, SANDBOX_WL), '# worklist\n\n## 族 A\n\n')
      // One large unknown ID fills the stderr pipe before the canonical findings
      // are reported, without depending on runner load or changing the manifest.
      writeFileSync(
        path.join(sb, SANDBOX_RM),
        `# roadmap\n\n## Fix batches\n\n### Batch 1 · fixture\n\n**Findings（1）**: A-#${'9'.repeat(768 * 1024)}\n`
      )
    })
    expect(r.error).toBeUndefined()
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr.includes('worklist parsed zero findings')).toBe(true)
    const count = (r.stderr.match(/\(never-forget violation\)/g) ?? []).length
    expect(count).toBeGreaterThan(0)
    const total = Number(r.stderr.match(/^backlog-tracker check FAILED \((\d+)\)/)?.[1])
    expect(r.stderr.trimEnd().split('\n').length - 1).toBe(total)
  }, 30000)

  it('C37: a finding before any section header is not admitted under a null namespace', () => {
    const { findings, problems } = parseWorklist(
      '- #7 [OPEN] P2 `x.js:1` — y\n\n## 族 A\n\n- #8 [OPEN] P2 `z.js:2` — z\n'
    )
    expect(problems).toEqual(['L1: finding before any section header'])
    expect(
      [...findings.keys()].filter((id) => id.startsWith('null-#')),
      'C37: no null-# id may be admitted'
    ).toEqual([])
    expect([...findings.keys()], 'C37: only the sectioned finding survives').toEqual(['A-#8'])
  })

  it('C46: validateBacklog reports an empty roadmap', () => {
    const errs = validateBacklog({
      findings: new Map([['A-#1', finding('A-#1')]]),
      problems: [],
      batches: [],
      manifest: null,
    })
    expect(errs, 'C46: roadmap parsed zero batches').toContain('roadmap parsed zero batches')
    const control = validateBacklog({
      findings: new Map([['A-#1', finding('A-#1')]]),
      problems: [],
      batches: [batch(1, ['A-#1'])],
      manifest: null,
    })
    expect(control).not.toContain('roadmap parsed zero batches')
  })

  it('C46 (CLI): an empty roadmap is named even under the orphan/drift flood', () => {
    const r = runInSandbox('check', (sb) => {
      writeFileSync(path.join(sb, SANDBOX_RM), '# roadmap\n\n## Fix batches\n\n')
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/not assigned to any roadmap batch \(orphan\)/)
    expect(r.stderr, 'C46: roadmap parsed zero batches').toMatch(/roadmap parsed zero batches/)
  }, 30000)
})
