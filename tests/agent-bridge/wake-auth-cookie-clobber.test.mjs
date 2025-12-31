// @ts-check
/**
 * agent-bridge #1 (Codex audit): wake page must NOT write to
 * `document.cookie` for `dashboard_token` — the server sets that as
 * HttpOnly; client-side overwrites can create a shadowing non-HttpOnly
 * cookie that breaks login (infinite 401 loop on Safari).
 *
 * dashboard-live-v5.js already had this fix; wake-live.js regressed it.
 *
 * This is a source-level guard — confirms the fix stays applied.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WAKE_LIVE_PATH = path.resolve(
  __dirname,
  '../../agent-bridge-standalone/dashboard/wake-live.js'
)

describe('wake-live.js (#1 cookie-clobber regression guard)', () => {
  const source = readFileSync(WAKE_LIVE_PATH, 'utf8')

  it('clearDashboardAuth does NOT write document.cookie at all (PR #293 R2 A1)', () => {
    // Codex R1 A1: literal `dashboard_token` regex is bypassable via
    // template-string concat / alias. Stronger policy: this function
    // must NOT contain any `document.cookie =` assignment in any form.
    // The dashboard_token cookie is HttpOnly — JS overwrites create
    // shadowing non-HttpOnly cookies that break Safari login.
    const fnMatch = source.match(/function clearDashboardAuth\(\)\s*\{([\s\S]*?)\n\}/)
    expect(fnMatch).not.toBeNull()
    const body = fnMatch?.[1] || ''
    // Strip line comments and block comments before checking — comments
    // may describe the forbidden pattern for context.
    const codeOnly = body
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map((line) => line.replace(/\/\/.*$/, ''))
      .join('\n')
    expect(codeOnly).not.toMatch(/document\.cookie\s*=/)
  })

  it('apiFetch uses credentials: same-origin', () => {
    // Loose source-level check: the credentials option must appear in the
    // file. wake-live.js has a single fetch call (in apiFetch), so this
    // is a sufficient guard against regression.
    expect(source).toMatch(/credentials:\s*['"]same-origin['"]/)
    // And exactly one fetch() call (still the apiFetch one), so the
    // credentials option must be on that path.
    const fetchCalls = source.match(/\bfetch\s*\(/g) || []
    expect(fetchCalls.length).toBe(1)
  })

  it('the regression footprint (document.cookie + Max-Age=0) is absent', () => {
    // Cover the exact bad pattern Codex flagged
    expect(source).not.toMatch(/document\.cookie\s*=\s*['"]dashboard_token=[^"']*Max-Age=0/)
  })
})
