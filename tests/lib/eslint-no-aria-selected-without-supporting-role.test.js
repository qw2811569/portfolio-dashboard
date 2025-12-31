// @ts-check
/**
 * aria-selected-on-unsupported-role gate (2026-06-27 · marathon canary).
 * `codebase-rules/no-aria-selected-without-supporting-role` bans `aria-selected` on an element whose
 * role does not support it (a bare <button> etc.) — invalid ARIA the screen reader silently ignores.
 *
 * Runs the repo's REAL eslint.config.js against in-memory fixtures, so a later config edit can't
 * silently drop the rule. Covers both the JSX and the createElement (`h(...)`) authoring forms.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const RULE = 'codebase-rules/no-aria-selected-without-supporting-role'
// A .jsx component path keeps the fixture inside the rule's files scope.
const FIXTURE = path.join(REPO_ROOT, 'src', 'components', 'log', 'LogPanel.jsx')

async function lintSource(source) {
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: path.join(REPO_ROOT, 'eslint.config.js'),
  })
  const results = await eslint.lintText(source, { filePath: FIXTURE })
  return results[0]
}

const hits = (result) => result.messages.filter((m) => m.ruleId === RULE)

describe('canary gate · codebase-rules/no-aria-selected-without-supporting-role', () => {
  it('blocks aria-selected on a bare <button> (implicit role=button) with CI teeth', async () => {
    const result = await lintSource(`export const A = (a) => <button aria-selected={a}>x</button>\n`)
    expect(hits(result).length).toBe(1)
    expect(hits(result)[0].severity).toBe(2) // error, not warn
  }, 20000)

  it('blocks aria-selected on role="button" (a role that does not support it)', async () => {
    const result = await lintSource(
      `export const A = (a) => <button role="button" aria-selected={a}>x</button>\n`,
    )
    expect(hits(result).length).toBe(1)
  }, 20000)

  it('blocks the createElement form h("button", { "aria-selected": v })', async () => {
    const result = await lintSource(
      `import { createElement as h } from 'react'\nexport const A = (v) => h('button', { 'aria-selected': v })\n`,
    )
    expect(hits(result).length).toBe(1)
  }, 20000)

  it('allows aria-selected on role="tab"', async () => {
    const result = await lintSource(
      `export const A = (a) => <button role="tab" aria-selected={a}>x</button>\n`,
    )
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('allows aria-selected on role="option"', async () => {
    const result = await lintSource(
      `export const A = (a) => <div role="option" aria-selected={a}>x</div>\n`,
    )
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('leaves a dynamic role={expr} alone (cannot prove it wrong statically)', async () => {
    const result = await lintSource(
      `export const A = (a, r) => <button role={r} aria-selected={a}>x</button>\n`,
    )
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('does not flag aria-current on a button (the canonical button fix)', async () => {
    const result = await lintSource(
      `export const A = (a) => <button aria-current={a ? true : undefined}>x</button>\n`,
    )
    expect(hits(result).length).toBe(0)
  }, 20000)
})
