// @ts-check
/**
 * optional-stringify-renders-undefined gate (2026-06-27 · marathon canary).
 * `codebase-rules/no-unguarded-optional-stringify` bans `x?.toLocaleString()/toFixed()/toString()` in a
 * string-render context (template expr / h() child / JSX child) with no `|| ''` / `?? ''` fallback —
 * it renders the literal text "undefined" (e.g. `${x?.toLocaleString()}元` → "undefined元").
 *
 * Runs the repo's REAL eslint.config.js against in-memory fixtures so a config edit can't drop the rule.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const RULE = 'codebase-rules/no-unguarded-optional-stringify'
const FIXTURE = path.join(REPO_ROOT, 'src', 'components', 'trade', 'TradePanel.jsx')

async function lintSource(source) {
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: path.join(REPO_ROOT, 'eslint.config.js'),
  })
  const results = await eslint.lintText(source, { filePath: FIXTURE })
  return results[0]
}

const hits = (result) => result.messages.filter((m) => m.ruleId === RULE)

describe('canary gate · codebase-rules/no-unguarded-optional-stringify', () => {
  it('blocks an unguarded optional stringify in a template literal (CI teeth)', async () => {
    const result = await lintSource('export const A = (t) => `${t.price?.toLocaleString()}元`\n')
    expect(hits(result).length).toBe(1)
    expect(hits(result)[0].severity).toBe(2)
  }, 20000)

  it('blocks an unguarded optional stringify as a h() child', async () => {
    const result = await lintSource(
      "import { createElement as h } from 'react'\nexport const A = (c) => h('span', { a: 1 }, c.price?.toLocaleString())\n",
    )
    expect(hits(result).length).toBe(1)
  }, 20000)

  it('blocks an unguarded optional stringify as a JSX child', async () => {
    const result = await lintSource('export const A = (x) => <span>{x?.toFixed(2)}</span>\n')
    expect(hits(result).length).toBe(1)
  }, 20000)

  it('allows a `?? ""` guarded optional stringify', async () => {
    const result = await lintSource('export const A = (x) => `${x?.toLocaleString() ?? ""}元`\n')
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('allows a `|| ""` guarded optional stringify', async () => {
    const result = await lintSource('export const A = (x) => `${x?.toLocaleString() || ""}元`\n')
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('allows the `!= null ? … : "—"` canonical fallback', async () => {
    const result = await lintSource(
      'export const A = (x) => `${x != null ? `${x.toLocaleString()}元` : "—"}`\n',
    )
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('does not flag a non-render-context optional stringify (assigned then checked)', async () => {
    const result = await lintSource(
      'export const A = (x) => { const n = x?.toFixed(2); return n ? n : 0 }\n',
    )
    expect(hits(result).length).toBe(0)
  }, 20000)
})
