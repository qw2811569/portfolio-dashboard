// Loop trio-review verdict parser.
//
// The marathon's three-LLM review docs (.tmp/rootcause/review-*.md) carry one section per
// `## R<n> · <Agent> · <date>`, each ending in a verdict the agent phrases inconsistently:
//   "status": "APPROVE" | "BLOCK" | "approve_with_findings" | "pass" | "approve-with-finding"
//   "score":  "10/10/10" | "9/10" | "8/10/10"   (or prose `Score: 10/10/10` / `Score: 8`)
// Hand-parsing this with awk/grep kept misreading section boundaries, score tiers, and the
// approve-with-findings tier (which is NOT a clean 10/10/10). This module is the single robust reader:
// it returns structured per-(round,agent) verdicts and a "can we merge?" summary for the latest round,
// so a loop tick no longer eyeballs the doc.
//
// Deliberate conservative (safe-fail) limitations — a false "not ready" is recoverable (a human
// clarifies), a false "ready" merges a bug, so when in doubt we stay red. Do NOT "fix" these:
//   - A verdict needs a `Status:`/`Verdict:`/`Recommendation:` keyword or a `"status"` JSON key.
//     Bare freeform praise (`LGTM`, an emoji ✅) with no keyword → status null → not ready (R4-F1/F2).
//   - Chinese verdict WORDS (同意/擋) → null; comma scores (`10,10,10`) → not clean.
//   - JSON `"status"` (the agent's structured verdict, full-body last-one-wins) outranks prose; an
//     unclosed fence makes the whole doc "uncertain" → not ready (R4-B3).

/** A `## R<n> · <Agent> · <date>` header. Agent is captured loosely (Codex / Qwen / Claude / ...). */
const HEADER_RE = /^##\s*R(\d+)\s*·\s*([A-Za-z][\w-]*)\s*·/

/** A Markdown code-fence open/close line: ``` or ~~~ (3+), optionally indented / with a language. */
const FENCE_RE = /^\s*(`{3,}|~{3,})/

/**
 * Classify every line as inside/outside a Markdown code fence, per CommonMark: a fence closes only
 * on the SAME marker char AND a run length >= the opener (R4-B1 — a ``` line must not close a ````
 * fence). Returns { lines, fenced[], unclosed } where `unclosed` is true if a fence was opened and
 * never closed (R4-B3 — that hides every later real header, so the caller must safe-fail).
 */
// Closer 合法性（CommonMark §fenced code blocks·#870 Codex P1）：closing fence 只能是
// 「同 marker run＋尾隨空白」。帶 info string 的行（```md）或尾隨註解（```（反引號 fence 閉合））
// 都不是 closer——舊版只比 prefix，fence 內的 ```md 行被錯當閉合，後面內容全部漏出 fence，
// fenced 假 R99 section 復活、四個 signal 掃描再度可被冒充。
const CLOSER_SUFFIX_RE = /^[ \t]*\r?$/ // \r?：CRLF 文件 split('\\n') 後行尾殘 \r，裸 closer 不能因此被拒（#870 delta3）

function classifyFenceLines(text) {
  const lines = String(text ?? '').split('\n')
  const fenced = new Array(lines.length).fill(false)
  let open = null // { char, len }
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(FENCE_RE)
    if (m) {
      const char = m[1][0]
      const len = m[1].length
      const suffix = lines[i].slice(lines[i].indexOf(m[1]) + len)
      fenced[i] = true // the marker line itself counts as fenced
      if (open === null) {
        open = { char, len }
      } else if (char === open.char && len >= open.len && CLOSER_SUFFIX_RE.test(suffix)) {
        open = null
      }
      // else: a shorter / different-char fence line, or a would-be closer carrying an
      // info string / trailing annotation — stays inside, no toggle.
    } else {
      fenced[i] = open !== null
    }
  }
  return { lines, fenced, unclosed: open !== null }
}

/** True if the doc has a code fence that is opened but never closed (malformed — caller safe-fails). */
export function hasUnclosedFence(text) {
  return classifyFenceLines(text).unclosed
}

/**
 * Split the doc into { round, agent, body } sections, in document order.
 * Headers INSIDE a fenced code block are ignored — a reviewer routinely pastes a sample
 * `## R4 · Codex · …` as a repro fixture inside ```md fences, and treating those as real
 * sections lets a fenced snippet override the actual latest round and falsely green-light the
 * gate (R3-B1). Fenced lines still stay in the enclosing section's body.
 *
 * `headerRe` 可換（default = 本檔 HEADER_RE）：check-consensus-round.mjs（鐵律 12 shape/
 * divergence gate）共用這個 fence-aware 核心但 header 語彙不同（CJK agent 名、`・` 變體）。
 * 客製 regex 契約：capture group 1 = round 數字、group 2 = agent 名。
 */
export function splitSections(text, headerRe = HEADER_RE) {
  const { lines, fenced } = classifyFenceLines(text)
  const sections = []
  let current = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const m = fenced[i] ? null : line.match(headerRe)
    if (m) {
      if (current) sections.push(current)
      current = { round: Number(m[1]), agent: m[2], bodyLines: [] }
    } else if (current) {
      current.bodyLines.push(line)
    }
  }
  if (current) sections.push(current)
  return sections.map((s) => ({ round: s.round, agent: s.agent, body: s.bodyLines.join('\n') }))
}

/**
 * Blank out lines inside Markdown code fences. Used for PROSE scans (status/score/[P1] tags) so a
 * fenced sample (a repro fixture a reviewer pasted) can't supply a verdict/score/blocker they never
 * actually asserted (R3-B1 follow-on). JSON-shaped verdict blocks live in ```json fences and are the
 * reviewer's real verdict, so JSON scans deliberately keep using the full body (last-one-wins there
 * picks the real trailing verdict over any mid-section example).
 */
/**
 * 消費者契約（#870 Qwen BLOCKER 後明文化·Codex delta 限縮）：splitSections 的 body
 * **保留 fenced 行**（section 完整性）。對 body 做 **prose signal 掃描**（verdict 字樣 /
 * SIGN-OFF / PROBES / status keyword）的消費端，掃描前**必須**先過 stripFences ——
 * 否則 reviewer 貼在 fence 裡的範例簽字會冒充本人發言（R3-B1 的 verdict-fabrication
 * 變體）。例外：結構化 JSON verdict（`"status"` key）刻意走 full body——agent 慣把
 * JSON verdict 放 fenced ```json block，strip 會把它剝掉（見 normalizeStatus 的
 * full-body JSON 路徑與其 fixture）。本檔內部 prose 掃描（normalizeStatus 的 prose
 * 路徑 / extractScore）都先 strip；check-consensus-round.mjs 四掃同樣義務。
 */
export function stripFences(body) {
  const { lines, fenced } = classifyFenceLines(body)
  return lines.map((line, i) => (fenced[i] ? '' : line)).join('\n')
}

// `with`/`but` qualifiers that KEEP a clean approve clean (positive or negated). Anything else after
// `with`/`but` is treated as a reservation → approve_with_findings.
const CLEAN_QUALIFIER =
  /(?:^|_)with_no(?:ne)?(?:_|$)|(?:^|_)but_(?:no(?:ne)?(?:_|$)|nothing)|(?:^|_)with_(?:confidence|enthusiasm|pleasure|conviction|certainty)/

/**
 * Classify a raw status/verdict phrase → 'approve' | 'block' | 'approve_with_findings' | null.
 *
 * The phrase may be a single token (a JSON `"status"` value, a table cell) OR a captured prose clause
 * (`approve, with findings from R2`). Every separator (space / comma / hyphen / underscore) collapses
 * to `_`, then classification keys off the LEADING verb — block-ish lead → block; approve-ish lead →
 * approve. A trailing `with …` / `but …` qualifier makes it approve_with_findings BY DEFAULT, unless
 * the qualifier is clearly positive or negated (`with no …`, `without …`, `but no …`, `with confidence`).
 * Defaulting to findings (instead of enumerating findings-nouns) closes the whole class — `with findings`,
 * `with notes`, `with comments`, and any future noun — rather than chasing each (R2-B3/R5-B1/R6-B1/R7).
 * Keying block off the LEADING verb (not a substring) is essential: a clean `approve, no blockers found`
 * clause must NOT read as block just because it contains the word "block".
 */
function classifyStatus(raw) {
  // Collapse EVERY run of non-alphanumerics (space, comma, hyphen, underscore, and punctuation like
  // `;` `(` `)` `:` `—`) to a single `_`, then trim edges. Using the full non-alnum class (not just
  // `[\s,_-]`) means a punctuation-wrapped qualifier — `APPROVE; with notes`, `APPROVE (with notes)`,
  // `APPROVE: with notes` — still reaches the `_`-anchored qualifier scan instead of being read as a
  // bare clean approve (R9-B1).
  const s = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!s) return null
  if (/^(?:block(?:ed|ing)?|reject(?:ed)?|fail(?:ed|ure)?)(?:_|$)/.test(s)) return 'block'
  const approveLead = /^(?:approved?|pass(?:ed)?|lgtm|ship)(?:_|$)/.test(s)
  if (!approveLead) {
    if (/(?:^|_)block/.test(s)) return 'block' // a non-leading block token in a JSON/table value
    return s.includes('approve') ? 'approve' : null
  }
  // A clause can MIX clean and reservation qualifiers ("with no blockers but minor notes"). It is
  // clean only if EVERY with/but qualifier is itself clean — a single CLEAN_QUALIFIER.test() over the
  // whole clause would let an earlier "with no…" mask a later "but minor…" (R8-B1 false-green).
  // ("without …" has no underscore after "with", so it isn't a qualifier and stays clean naturally.)
  const quals = [...s.matchAll(/(?:^|_)((?:with|but)_[a-z]+)/g)].map((m) => m[1])
  if (!quals.length) return 'approve'
  return quals.every((q) => CLEAN_QUALIFIER.test(q)) ? 'approve' : 'approve_with_findings'
}

/**
 * Normalize a status token to: 'approve' | 'block' | 'approve_with_findings' | null.
 * Reads, in priority: (1) explicit JSON `"status": "..."`; else (2) a prose
 * `Status:`/`Verdict:` headline (the form Codex/Qwen actually open with — F1). The prose
 * token list explicitly spells the APPROVE-WITH-* variants so a plausible reviewer sentence
 * like `Verdict: APPROVE WITH FOLLOWUP` can't be misread as a clean approve (B3).
 */
// The base verdict VERB. The trailing qualifier clause (`with findings`, `, with concerns`, `but …`)
// is captured separately as free text and classified by classifyStatus, so we no longer enumerate a
// compound token per separator/tense — that whack-a-mole missed comma (`approve, with findings`),
// past tense (`APPROVED WITH …`), and non-approve verbs (`PASS WITH FINDINGS`) (R5-B1 / R6-B1).
const VERB_TOKEN = '(?:APPROVED?|BLOCK(?:ED|ING)?|REJECTED?|FAIL(?:ED|URE)?|LGTM|PASS(?:ED)?|SHIP)'

function normalizeStatus(body) {
  // JSON verdict on the FULL body (real verdict JSON lives in a ```json fence; last-one-wins picks
  // the trailing real verdict over any mid-section example).
  const jsonMatches = [...body.matchAll(/"status"\s*:\s*"([^"]+)"/gi)].map((m) => m[1])
  if (jsonMatches.length) return classifyStatus(jsonMatches[jsonMatches.length - 1])
  // Prose / table verdicts on the fence-stripped body so a fenced sample can't supply a verdict.
  const prose = stripFences(body)
  // Separator `[\s*]*[:=]?[\s*]*` tolerates bold markers and the colon in ANY order, so the dominant
  // LLM format `**Verdict**: approve` (colon OUTSIDE the bold) parses — the old `\**\s*` greedily ate
  // both closing stars and stranded the colon, reading clean reviews as null (R4-Q1). The capture
  // grabs the verb PLUS the rest of its clause (up to a period / newline) so classifyStatus can see a
  // trailing `with findings` qualifier in any form.
  // `(?![a-z])` (case-insensitive) ends the verb on a non-letter so `PASS` doesn't match inside
  // `PASSAGE`, while still allowing `_`/space/comma to begin the qualifier clause (`APPROVE_WITH_…`).
  const proseRe = new RegExp(`\\b(?:verdict|status|recommendation)\\b[\\s*]*[:=]?[\\s*]*(${VERB_TOKEN}(?![a-z])[^\\n.]*)`, 'gi')
  const proseMatches = [...prose.matchAll(proseRe)].map((m) => m[1])
  if (proseMatches.length) return classifyStatus(proseMatches[proseMatches.length - 1])
  // Table verdict/status rows: `| Verdict | APPROVE_WITH_FINDINGS |` / `| Status | BLOCK |` — the
  // prose regex can't cross the cell pipe, so a table-only verdict would otherwise parse as null
  // and (with a 10/10/10 score row) be mistaken for clean (R2-B1).
  const tableRe = /^\s*\|\s*(?:verdict|status|recommendation)\s*\|\s*\**\s*([A-Za-z][\w '-]*?)\s*\**\s*\|/gim
  const tableMatches = [...prose.matchAll(tableRe)].map((m) => m[1])
  return tableMatches.length ? classifyStatus(tableMatches[tableMatches.length - 1]) : null
}

/**
 * Pull the score string. Prefers JSON `"score": "X"`; else `Score: X`; else a slash-fraction
 * riding on a verdict/approve/block line — the form `**Verdict: APPROVE — 10/10/10.**` that has
 * no "Score:" keyword (F2/B1). A 3-part fraction (X/Y/Z) is preferred over a stray 2-part one
 * (e.g. "9/9 tests pass") so the canonical three-dimension score wins. Returns e.g. "10/10/10".
 */
function extractScore(body) {
  const json = [...body.matchAll(/"score"\s*:\s*"([^"]+)"/gi)].map((m) => m[1])
  if (json.length) return json[json.length - 1].replace(/\s+/g, '')
  // Prose scans on the fence-stripped body so a fenced sample score can't be read as the verdict.
  const stripped = stripFences(body)
  // Capture ALL slash-parts (not just three) so a 4-axis `10/10/10/9` is read whole and isClean10
  // can reject its non-10 axis — truncating to 3 would silently pass it (B2). Separator tolerates
  // bold markers + colon in any order so `**Score**: 10/10/10` parses (R4-Q1).
  const prose = [...stripped.matchAll(/\bscore\b[\s*]*[:=]?[\s*]*([0-9]+(?:\s*\/\s*[0-9]+){0,5})/gi)].map((m) => m[1])
  if (prose.length) return prose[prose.length - 1].replace(/\s+/g, '')
  // Fallback: a slash-fraction on a line that announces a verdict.
  const candidates = []
  for (const line of stripped.split('\n')) {
    if (!/\b(score|verdict|status|approve|block|lgtm|recommend)\b/i.test(line)) continue
    const m = line.match(/(\d{1,2}(?:\s*\/\s*\d{1,2}){1,4})/)
    if (m) candidates.push(m[1].replace(/\s+/g, ''))
  }
  const threePart = candidates.filter((c) => c.split('/').length === 3)
  if (threePart.length) return threePart[threePart.length - 1]
  return candidates.length ? candidates[candidates.length - 1] : null
}

/**
 * A clean 10/10/10 = at least three dimensions and EVERY dimension is exactly 10.
 * The old ternary had an operator-precedence bug: `10/10` and `10/10/10/9` both passed (F4/B2).
 * This form rejects a 2-axis `10/10` (too few dims) and a `10/10/10/9` (a non-10 dim), while
 * still accepting a legitimate all-10 score of three or more axes.
 */
function isClean10(score) {
  if (!score) return false
  const nums = score.split('/').map((n) => Number(String(n).trim()))
  if (nums.length < 3 || nums.some((n) => !Number.isFinite(n))) return false
  return nums.every((n) => n === 10)
}

/**
 * Does the body carry an unresolved blocker? Priority: status `block` → yes; an explicit JSON
 * `"blockers"` array decides by emptiness. For prose we count ONLY a concrete `[P0]`/`[P1]` tag,
 * and only when its own line does not negate it ("no [P1] blockers", "[P1]: resolved").
 *
 * This resolves the Codex(B4)/Qwen(F3) disagreement: a real `[P1]` tag is NOT suppressed by a
 * distant "No blockers" sentence (Codex), AND a bare prose "not a blocker" / "無 blocker" no longer
 * false-positives (Qwen) because the loose bare-word "blocker" match is dropped entirely — genuine
 * blockers in these docs always carry a JSON array, a `block` status, or a `[P0]`/`[P1]` tag.
 */
function hasBlockers(body, status) {
  if (status === 'block') return true
  if (/"blockers"\s*:\s*\[\s*[^\]\s]/i.test(body)) return true // non-empty JSON array
  // NOTE: an empty `"blockers": []` does NOT short-circuit here — a stale/early JSON summary with an
  // empty array must not mask a later concrete `[P1]` correction line (mixed JSON+prose is a real
  // LLM output shape; R2-B2). We always scan for un-negated P-tags; empty array alone → no tag → false.
  // Scan P-tags on the fence-stripped body so a `[P1]` inside a pasted repro sample isn't a real blocker.
  for (const line of stripFences(body).split('\n')) {
    if (!/\[P[01]\]/i.test(line)) continue
    // Skip a tag that the same line explicitly negates / resolves. ASCII negators need `\b`, but JS
    // `\b` is blind to CJK (無/沒有/已修 aren't \w), so CJK markers are matched WITHOUT a boundary
    // — otherwise a Chinese `無 [P1]` / `[P1] 已修` would false-positive as a real blocker (R3-F1).
    // Only UNAMBIGUOUS CJK negators are used: bare 不/沒 are excluded because 不錯/沒錯/不過/不只 are
    // non-negating, and skipping on them would HIDE a real blocker (the dangerous direction).
    if (/(?:\b(?:no|zero|none|without|not\s+a)\b|無|沒有|零)[^\n]*\[P[01]\]/i.test(line)) continue
    if (/\[P[01]\][^\n]*(?:\b(?:none|resolved|fixed|cleared|gone|n\/?a)\b|不適用|已修(?:復|正)?|已解決)/i.test(line)) continue
    return true
  }
  return false
}

/** Parse a whole review doc → [{ round, agent, status, score, isClean10, hasBlockers }]. */
export function parseReviewDoc(text) {
  return splitSections(text).map((s) => {
    const status = normalizeStatus(s.body)
    const score = extractScore(s.body)
    return {
      round: s.round,
      agent: s.agent,
      status,
      score,
      // Clean requires an affirmative `approve` status — NOT merely "not block / not findings". A
      // section whose verdict we couldn't parse (status null, e.g. an unparsed table/exotic verdict)
      // must not be treated as clean just because a 10/10/10 score appears somewhere in it (R2-B1).
      isClean10: status === 'approve' && isClean10(score),
      hasBlockers: hasBlockers(s.body, status),
    }
  })
}

/**
 * Merge-readiness for the LATEST round: every expected agent (default Codex+Qwen) is a clean 10/10/10
 * with no blockers. Returns { round, agents, allClean10, anyBlocker, ready, missing }.
 */
export function latestRoundReadiness(text, expectedAgents = ['Codex', 'Qwen']) {
  const verdicts = parseReviewDoc(text)
  // An unclosed code fence swallows every header after it, so a later blocking round could be hidden
  // and an older clean round would look merge-ready. A malformed doc is uncertain → never ready (R4-B3).
  const unclosedFence = hasUnclosedFence(text)
  if (!verdicts.length || unclosedFence)
    return {
      round: verdicts.length ? Math.max(...verdicts.map((v) => v.round)) : null,
      agents: [],
      allClean10: false,
      anyBlocker: false,
      ready: false,
      missing: expectedAgents,
      duplicates: [],
      unclosedFence,
    }
  const latest = Math.max(...verdicts.map((v) => v.round))
  const inRound = verdicts.filter((v) => v.round === latest)
  // Match agent names case-insensitively so a `## R1 · codex ·` header isn't a silent false-negative
  // (would otherwise count as a missing 'Codex' and keep the gate red forever).
  const norm = (a) => String(a).toLowerCase()
  const present = new Set(inRound.map((v) => norm(v.agent)))
  const missing = expectedAgents.filter((a) => !present.has(norm(a)))
  const expectedSet = new Set(expectedAgents.map(norm))
  const relevant = inRound.filter((v) => expectedSet.has(norm(v.agent)))
  // Same agent appearing twice in the latest round = ledger corruption (double append). A duplicate
  // clean+clean must NOT look ready — surface it and refuse to gate green until a human cleans it.
  const seen = {}
  for (const v of relevant) seen[norm(v.agent)] = (seen[norm(v.agent)] || 0) + 1
  const duplicates = Object.keys(seen).filter((a) => seen[a] > 1)
  const allClean10 = missing.length === 0 && relevant.length > 0 && relevant.every((v) => v.isClean10)
  const anyBlocker = relevant.some((v) => v.hasBlockers)
  return {
    round: latest,
    agents: inRound,
    allClean10,
    anyBlocker,
    ready: allClean10 && !anyBlocker && missing.length === 0 && duplicates.length === 0,
    missing,
    duplicates,
    unclosedFence: false,
  }
}

// CLI: `node scripts/loop/trio-verdict.mjs <review-doc.md>` → prints the latest-round readiness JSON.
// Exact entrypoint check (fileURLToPath === resolved argv[1]) so a vitest import never trips exit,
// and a same-basename file elsewhere can't false-trigger it.
if (process.argv[1]) {
  const { fileURLToPath } = await import('node:url')
  const { resolve } = await import('node:path')
  if (fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
    const docPath = process.argv[2]
    if (!docPath) {
      console.error('usage: node scripts/loop/trio-verdict.mjs <review-doc.md>')
      process.exit(2)
    }
    const { readFileSync } = await import('node:fs')
    const text = readFileSync(docPath, 'utf8')
    const readiness = latestRoundReadiness(text)
    console.log(JSON.stringify({ readiness, verdicts: parseReviewDoc(text) }, null, 2))
    process.exit(readiness.ready ? 0 : 1)
  }
}
