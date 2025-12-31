// @ts-check
/**
 * browser-local-time-display gate (2026-06-27 · marathon R7). `codebase-rules/no-browser-local-datetime`
 * bans Date#toLocaleTimeString / toLocaleDateString (and new Date().toLocaleString) without a
 * `timeZone` — the class that recurred instance-by-instance across #635 (news timeline), #636
 * (Header), #637 (daily report ×2 / trade fallback / event review + 3 hand-rolled getHours()
 * formatters). Each was a leaf; this rule is the trunk-cut.
 *
 * Like the no-missing-as-zero gate test, this runs the repo's REAL eslint.config.js against
 * in-memory fixtures so the gate keeps its teeth even if the flat-config is later edited — without
 * it, a config refactor could silently drop the rule and the whole class would quietly return.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const RULE = 'codebase-rules/no-browser-local-datetime'

async function lintSource({ filePath, source }) {
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: path.join(REPO_ROOT, 'eslint.config.js'),
  })
  const results = await eslint.lintText(source, { filePath })
  return results[0]
}

const hits = (result) => result.messages.filter((m) => m.ruleId === RULE)

describe('R7 gate · codebase-rules/no-browser-local-datetime', () => {
  it('blocks toLocaleTimeString without a timeZone (the #635/#636/#637 class)', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe.js'),
      source: `export function probe(d) {\n  return d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })\n}\n`,
    })
    expect(hits(result).length).toBe(1)
    expect(hits(result)[0].severity).toBe(2) // error, not warn — CI teeth
  }, 20000)

  it('blocks toLocaleDateString with no options and new Date().toLocaleString without timeZone', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'hooks', 'gateProbe.js'),
      source: `export function probe(d) {\n  const a = d.toLocaleDateString('zh-TW')\n  const b = new Date().toLocaleString('zh-TW', { hour: '2-digit' })\n  return [a, b]\n}\n`,
    })
    expect(hits(result).length).toBe(2)
  }, 20000)

  it('does NOT flag Number#toLocaleString (money / share counts) — no false positive on numbers', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'components', 'gateProbe.js'),
      source: `export function probe(amount) {\n  const a = (12345).toLocaleString('en-US')\n  const b = amount.toLocaleString('en-US', { maximumFractionDigits: 0 })\n  return [a, b]\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('allows the canonical timeZone:Asia/Taipei form and getTaipeiClock', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe2.js'),
      source: `import { getTaipeiClock } from './datetime.js'\nexport function probe(d) {\n  const a = d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Taipei' })\n  const { hour } = getTaipeiClock(d)\n  return [a, hour]\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('blocks new Date(x.replace(...)) — the slash-date UTC-midnight trap (R8)', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe3.js'),
      source: `export function probe(raw) {\n  const d = new Date(raw.replace(/\\//g, '-'))\n  return d.getDate()\n}\n`,
    })
    expect(hits(result).length).toBe(1)
    expect(hits(result)[0].severity).toBe(2)
  }, 20000)

  it('allows the canonical parseFlexibleDate instead of new Date(string)', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'components', 'gateProbe3.js'),
      source: `import { parseFlexibleDate } from '../lib/datetime.js'\nexport function probe(raw) {\n  const d = parseFlexibleDate(raw)\n  return d ? d.getDate() : null\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('does NOT flag new Date(x.replace(...)) when the replace is unrelated to slashes (Qwen R2)', async () => {
    // The check is scoped to slash→dash date rewrites. A `.replace('Z','')` (stripping a UTC marker)
    // or other non-slash replace must NOT trip the rule — locks the Codex-R1 over-broad fix in place.
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe4.js'),
      source: `export function probe(raw) {\n  const a = new Date(raw.replace('Z', '')).getTime()\n  const b = new Date(raw.replace(/x/g, 'y')).getTime()\n  return [a, b]\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  // SWEEP-25 (#54 + accuracyGateUi.formatRetryAt): the `new Intl.DateTimeFormat(...)` constructor twin.
  it('blocks new Intl.DateTimeFormat with hour/minute but no timeZone (the #54 constructor class)', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe5.js'),
      source: `export function probe(ms) {\n  return new Intl.DateTimeFormat('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms))\n}\n`,
    })
    expect(hits(result).length).toBe(1)
    expect(hits(result)[0].severity).toBe(2) // error — CI teeth
  }, 20000)

  it('allows new Intl.DateTimeFormat time-of-day WITH timeZone: Asia/Taipei (the canonical fix)', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe6.js'),
      source: `export function probe(ms) {\n  return new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms))\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('does NOT flag date-only new Intl.DateTimeFormat (month/day) without timeZone — day-shift-safe, left legal', async () => {
    // DashboardPanel.formatMarketItemDate: month/day only, fed a
    // local-constructed date. Pinning Taipei there could day-shift a far-east reader, so the rule is
    // deliberately scoped to time-of-day fields and leaves these alone.
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe7.js'),
      source: `export function probe(d) {\n  return new Intl.DateTimeFormat('zh-TW', { month: 'numeric', day: 'numeric' }).format(d)\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('does NOT flag Intl.DateTimeFormat en-CA date-part extraction (YYYY-MM-DD) without timeZone', async () => {
    // The `formatToParts`/`.format` en-CA year/month/day idiom used across api/ date helpers is
    // date-only — must stay legal so the extension does not create a repo-wide false-positive storm.
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe8.js'),
      source: `export function probe(d) {\n  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  // Documented static-analysis limitation (Codex/Qwen R1): options behind a spread or a non-literal
  // (identifier / call) are not inspectable, so the rule conservatively does NOT report — same stance
  // as classifyOptions for the toLocale* family. The behavior tests are the defense-in-depth backstop.
  it('does NOT flag Intl.DateTimeFormat when time-of-day fields are hidden behind a spread (known gap)', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe9.js'),
      source: `const OPTS = { hour: '2-digit', minute: '2-digit' }\nexport function probe(ms) {\n  const a = new Intl.DateTimeFormat('zh-TW', { ...OPTS }).format(new Date(ms))\n  const b = new Intl.DateTimeFormat('zh-TW', OPTS).format(new Date(ms))\n  return [a, b]\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('does NOT flag a time-of-day literal that ALSO spreads (spread could carry timeZone → conservative)', async () => {
    // A spread MIGHT carry timeZone, so classifyOptions treats it as ok → not reported. This locks
    // that intentional conservatism: `{ hour, ...rest }` is NOT flagged (rest could be the timeZone).
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe10.js'),
      source: `export function probe(ms, rest) {\n  return new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit', ...rest }).format(new Date(ms))\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  // R2/R3 (Codex R1 P1): the equivalent syntactic forms that MUST also be gated for a real class gate.
  it('blocks the callable Intl.DateTimeFormat(...) form without `new` (spec-equivalent)', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe11.js'),
      source: `export function probe(ms) {\n  return Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms))\n}\n`,
    })
    expect(hits(result).length).toBe(1)
    expect(hits(result)[0].severity).toBe(2)
  }, 20000)

  it('allows the callable Intl.DateTimeFormat(...) form WITH timeZone', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe12.js'),
      source: `export function probe(ms) {\n  return Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit' }).format(new Date(ms))\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('blocks computed *literal* option keys (`{ ["hour"]: ... }`) — statically readable', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe13.js'),
      source: `export function probe(ms) {\n  return new Intl.DateTimeFormat('zh-TW', { ['hour']: '2-digit', ['minute']: '2-digit' }).format(new Date(ms))\n}\n`,
    })
    expect(hits(result).length).toBe(1)
  }, 20000)

  it('allows computed literal keys WHEN one of them is the timeZone', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe14.js'),
      source: `export function probe(ms) {\n  return new Intl.DateTimeFormat('zh-TW', { ['hour']: '2-digit', ['timeZone']: 'Asia/Taipei' }).format(new Date(ms))\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('blocks timeStyle alone (a time-of-day request) without timeZone', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe15.js'),
      source: `export function probe(ms) {\n  return new Intl.DateTimeFormat('zh-TW', { timeStyle: 'short' }).format(new Date(ms))\n}\n`,
    })
    expect(hits(result).length).toBe(1)
  }, 20000)

  it('does NOT flag identifier options / dynamic spread / alias — documented out-of-scope (parity with base rule)', async () => {
    // These need same-scope variable resolution the base toLocale* rule also declines to do. Behavior
    // tests are the backstop for the two real sites. Locks the on-record scope decision.
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe16.js'),
      source: `const OPTS = { hour: '2-digit', minute: '2-digit' }\nconst DTF = Intl.DateTimeFormat\nexport function probe(ms) {\n  const a = new Intl.DateTimeFormat('zh-TW', OPTS).format(new Date(ms))\n  const b = new DTF('zh-TW', { hour: '2-digit' }).format(new Date(ms))\n  return [a, b]\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)
})
