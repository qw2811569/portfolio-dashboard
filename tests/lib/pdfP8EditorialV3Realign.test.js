// @ts-check
/**
 * v3 UI-UX-SPEC §4 P8 realignment lockdown · PR-G.
 *
 * Per user decision on the realignment ambiguous list:
 * > 第八頁用編輯反思 + 明日預告 + 課責記錄
 *
 * P8 used to be a single「明日之問」 surface (lead question + 4 facts).
 * PR-G splits it into three named blocks:
 *   - p8-editor-reflection (was p8-lead)
 *   - p8-checks-list under a new「明日預告」 heading (existing list shape)
 *   - p8-accountability-summary (NEW · real analysisHistory hit rate,
 *     or an honest accumulating state while history is empty)
 *
 * These lockdowns guard the rename + new bind sites against silent
 * regression and ensure the canonical TOC label stays correct.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const PRINT_HTML = readFileSync(join(REPO_ROOT, 'public/daily-report-print.html'), 'utf-8')
const RENDER_JS = readFileSync(join(REPO_ROOT, 'public/daily-print-render.js'), 'utf-8')

describe('v3 PR-G · PDF P8 editor reflection / tomorrow preview / accountability', () => {
  it('TOC entries name §5 as 編輯反思 + 今天影響最大的幾檔 + 課責記錄 (PD-80 rename)', () => {
    expect(PRINT_HTML).toContain('編輯反思 · 今天影響最大的幾檔 · 課責記錄')
    // Both TOC blocks (cover-c long form + cover-d short) updated.
    const tocMatches = PRINT_HTML.match(/§5[\s\S]*?編輯反思 · 今天影響最大的幾檔 · 課責記錄/g) || []
    expect(tocMatches.length).toBeGreaterThanOrEqual(2)
    // Legacy「明日之問」 and misleading「明日預告」 must be gone.
    expect(PRINT_HTML).not.toMatch(/§5[^§]*明日之問/)
    expect(PRINT_HTML).not.toContain('明日預告')
    expect(PRINT_HTML).not.toContain('Tomorrow preview')
  })

  it('P8 page wrapper carries the new section title + zh-en kicker', () => {
    expect(PRINT_HTML).toContain('編輯反思 · <em>今天影響最大的幾檔</em> · 課責記錄。')
    expect(PRINT_HTML).toContain("Editor's note · Today's biggest movers · Accountability log.")
    expect(PRINT_HTML).toContain("Today's biggest movers")
    expect(PRINT_HTML).toContain("editor's note &amp; top movers")
  })

  it('three new bind sites exist + the legacy p8-lead is gone', () => {
    expect(PRINT_HTML).toContain('data-print-bind="p8-editor-reflection"')
    expect(PRINT_HTML).toContain('data-print-list="p8-checks-list"')
    expect(PRINT_HTML).toContain('data-print-bind="p8-accountability-summary"')
    // Old single-question lead must not silently coexist.
    expect(PRINT_HTML).not.toContain('data-print-bind="p8-lead"')
  })

  it('renderer wires all three slots in bindP8', () => {
    expect(RENDER_JS).toContain('data-print-bind="p8-editor-reflection"')
    expect(RENDER_JS).toContain('data-print-bind="p8-accountability-summary"')
    // Renderer must NOT silently look for the legacy `p8-lead`.
    expect(RENDER_JS).not.toContain('data-print-bind="p8-lead"')
    // Accountability copy must read as real digest binding plus an
    // honest empty-history state, not the old PR-G2 placeholder.
    expect(RENDER_JS).toContain('7 日命中率')
    expect(RENDER_JS).toContain('資料累積中')
    expect(RENDER_JS).not.toContain('PR-G2')
  })

  it('§5 accountability slot is independent of tomorrow-list state (Codex R1 #1)', async () => {
    // PR-G R2 — accountability must write its own copy regardless of
    // whether `payload.changes` is empty. Codex R1 caught the prior
    // version where bindP8 early-returned out of the function before
    // touching the accountability slot, leaving stale mockup text.
    //
    // Source-side proof: the accountability `setter` block must
    // appear BEFORE both the `if (!listEl) return` and `if
    // (sorted.length === 0) ... return` early-exits in the file.
    const accountabilityIdx = RENDER_JS.indexOf('data-print-bind="p8-accountability-summary"')
    const listElEarlyReturnIdx = RENDER_JS.indexOf('if (!listEl) return')
    expect(accountabilityIdx).toBeGreaterThan(0)
    expect(listElEarlyReturnIdx).toBeGreaterThan(0)
    expect(accountabilityIdx).toBeLessThan(listElEarlyReturnIdx)
  })
})
