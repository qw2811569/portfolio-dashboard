// @ts-check
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { openSync as openFont } from 'fontkit'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { STOCK_META } from '../../src/seedData.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PRINT_HTML_PATH = join(__dirname, '..', '..', 'public', 'daily-report-print.html')
const PRINT_RENDER_PATH = join(__dirname, '..', '..', 'public', 'daily-print-render.js')
const COVER_PREF_KEY = 'pf-shun-cover-v1'

function createPrintDom(html, storedCover) {
  const hasStoredCover = arguments.length > 1
  return new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'http://127.0.0.1/daily-report-print.html',
    beforeParse(window) {
      if (hasStoredCover) {
        window.localStorage.setItem(COVER_PREF_KEY, String(storedCover))
      }
    },
  })
}

function createPrintDomWithBootstrap(html, { url, storedCover, injectedCover } = {}) {
  return new JSDOM(html, {
    runScripts: 'dangerously',
    url: url || 'http://127.0.0.1/daily-report-print.html',
    beforeParse(window) {
      if (storedCover != null) {
        window.localStorage.setItem(COVER_PREF_KEY, String(storedCover))
      }
      if (injectedCover != null) {
        window.__DAILY_PRINT_COVER__ = injectedCover
      }
    },
  })
}

function getCoverState(window) {
  return {
    coverCHidden: window.document.getElementById('cover-c').classList.contains('hidden'),
    coverDHidden: window.document.getElementById('cover-d').classList.contains('hidden'),
    buttonCActive: window.document.getElementById('btn-c').classList.contains('active'),
    buttonDActive: window.document.getElementById('btn-d').classList.contains('active'),
    storedCover: window.localStorage.getItem(COVER_PREF_KEY),
  }
}

function expectActiveCoverC(window) {
  expect(getCoverState(window)).toMatchObject({
    coverCHidden: false,
    coverDHidden: true,
    buttonCActive: true,
    buttonDActive: false,
  })
}

function expectActiveCoverD(window) {
  expect(getCoverState(window)).toMatchObject({
    coverCHidden: true,
    coverDHidden: false,
    buttonCActive: false,
    buttonDActive: true,
  })
}

/**
 * Static structural checks on the daily report print page
 * (v2 handoff §3.6.A skeleton). The print page is browser-only
 * (`window.open` from DailyReportPanel · §3.7), so its contract is
 * the rendered HTML rather than a unit-testable React component.
 */
describe('public/daily-report-print.html · v2 handoff §3.6.A skeleton', () => {
  const html = readFileSync(PRINT_HTML_PATH, 'utf-8')

  it('contains 9 `.page` elements (2 covers + 7 content pages = 8 visible)', () => {
    const matches = html.match(/<div class="page[^"]*"/g) || []
    expect(matches).toHaveLength(9)
  })

  it('exposes both cover variants with stable ids and C as the default', () => {
    expect(html).toMatch(/<div class="page cover-c" id="cover-c">/)
    expect(html).toMatch(/<div class="page cover-d hidden" id="cover-d">/)
    expect(html).toMatch(/id="btn-c" class="active"/)
    expect(html).toMatch(/id="btn-d"/)
  })

  it('persists cover preference under the namespaced `pf-shun-cover-v1` key', () => {
    expect(html).toContain("localStorage.setItem('pf-shun-cover-v1', cover)")
    expect(html).toContain("localStorage.getItem('pf-shun-cover-v1')")
    expect(html).not.toContain("localStorage.setItem('shun_cover'")
  })

  it('defaults the live cover toggle to C with no persisted preference', () => {
    const dom = createPrintDom(html)
    try {
      expectActiveCoverC(dom.window)
      expect(getCoverState(dom.window).storedCover).toBeNull()
    } finally {
      dom.window.close()
    }
  })

  it('restores D only when storage has the exact `d` preference', () => {
    const dom = createPrintDom(html, 'd')
    try {
      expectActiveCoverD(dom.window)
      expect(getCoverState(dom.window).storedCover).toBe('d')
    } finally {
      dom.window.close()
    }
  })

  it.each(['bad', 'X', null, 42])(
    'restores C, not D, when storage has invalid cover preference %s',
    (value) => {
      const dom = createPrintDom(html, value)
      try {
        expectActiveCoverC(dom.window)
        expect(getCoverState(dom.window).storedCover).not.toBe('d')
      } finally {
        dom.window.close()
      }
    }
  )

  it('applies an explicit `?cover=d` URL selection before stored cover preference', () => {
    const dom = createPrintDomWithBootstrap(html, {
      url: 'http://127.0.0.1/daily-report-print.html?cover=d',
      storedCover: 'c',
    })
    try {
      expectActiveCoverD(dom.window)
      expect(getCoverState(dom.window).storedCover).toBe('d')
    } finally {
      dom.window.close()
    }
  })

  it('restores stored D preference when no URL cover param is provided', () => {
    const dom = createPrintDomWithBootstrap(html, {
      storedCover: 'd',
    })
    try {
      expectActiveCoverD(dom.window)
      expect(getCoverState(dom.window).storedCover).toBe('d')
    } finally {
      dom.window.close()
    }
  })

  it('keeps the current default C cover when no URL, injected, or stored cover exists', () => {
    const dom = createPrintDomWithBootstrap(html)
    try {
      expectActiveCoverC(dom.window)
      expect(getCoverState(dom.window).storedCover).toBeNull()
    } finally {
      dom.window.close()
    }
  })

  it('does not write storage when `setCover` receives a bad value', () => {
    const dom = createPrintDom(html)
    try {
      dom.window.setCover('bad')
      expectActiveCoverC(dom.window)
      expect(getCoverState(dom.window).storedCover).toBeNull()
    } finally {
      dom.window.close()
    }
  })

  it('aliases CJK to self-hosted Source Han under /fonts/ (no Google CJK)', () => {
    expect(html).toContain('/fonts/SourceHanSansTC-Full-Regular.woff2')
    expect(html).toContain('/fonts/SourceHanSansTC-Full-Bold.woff2')
    // The Google Fonts URL must not import Noto Sans/Serif TC any more —
    // those are self-hosted via @font-face aliasing in §3.6.A.
    const googleHref = html.match(/fonts\.googleapis\.com\/css2\?[^"]+/g) || []
    googleHref.forEach((href) => {
      expect(href).not.toMatch(/Noto\+(Sans|Serif)\+TC/)
    })
  })

  it('keeps the print stylesheet, mobile hint, exact print colors, and back-link toolbar contract', () => {
    expect(html).toMatch(/@page\s*\{[\s\S]*size:\s*A4;[\s\S]*margin:\s*0;/)
    expect(html).toMatch(/@media print \{/)
    expect(html).toContain('window.print()')
    expect(html).not.toContain('window.close()')
    expect(html).toContain('id="btn-back"')
    expect(html).toContain('回收盤分析')
    expect(html).toContain('print-color-adjust: exact')
    expect(html).toContain(
      '在 LINE 裡打開的，請先用 Safari 或 Chrome 打開持倉看板，再按一次輸出 PDF。'
    )
  })

  it('V1: declared CJK font faces cover every static print character and all STOCK_META stock/industry names with 900 fallback', () => {
    const renderJs = readFileSync(PRINT_RENDER_PATH, 'utf8')
    const stripComments = (src) =>
      src
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|\s)\/\/.*$/gm, '$1')
    const corpus = new Set()
    const collectCjk = (text) => {
      for (const ch of String(text || '')) {
        if (/[\u4E00-\u9FFF\u3400-\u4DBF]/u.test(ch)) corpus.add(ch)
      }
    }
    collectCjk(stripComments(html))
    collectCjk(stripComments(renderJs))
    for (const meta of Object.values(STOCK_META)) {
      collectCjk(meta?.name)
      collectCjk(meta?.industry)
    }
    // Common runtime fixed-format closing report chars
    collectCjk('貢獻順風逆風籌碼投信外資自營買賣偏多偏空權證維持高檔法人說明會')

    const fontFaceBlocks = html.match(/@font-face\s*\{[\s\S]*?\}/g) || []
    const findFontFile = (family, weight) => {
      const block = fontFaceBlocks.find(
        (b) =>
          b.includes(`font-family: '${family}'`) && new RegExp(`font-weight:\\s*${weight};`).test(b)
      )
      const urlMatch = block?.match(/url\('(\/fonts\/[^']+\.woff2)'\)/)
      return urlMatch ? join(__dirname, '..', '..', 'public', urlMatch[1]) : null
    }
    const hasPrintableGlyph = (font, ch) => {
      const glyph = font.glyphForCodePoint(ch.codePointAt(0))
      return Boolean(glyph && glyph.id !== 0 && glyph.path.commands.length > 0)
    }

    for (const [family, weight] of [
      ['Noto Sans TC', 400],
      ['Noto Sans TC', 700],
      ['Noto Serif TC', 400],
      ['Noto Serif TC', 700],
    ]) {
      const fontPath = findFontFile(family, weight)
      expect(fontPath, `missing @font-face for ${family} ${weight}`).not.toBeNull()
      const font = openFont(fontPath)
      const missing = [...corpus].filter((ch) => !hasPrintableGlyph(font, ch))
      expect(
        missing,
        `${family} ${weight} (${fontPath}) missing ${missing.length} glyphs: ${missing.slice(0, 20).join('')}`
      ).toEqual([])
    }

    const heavyPath = findFontFile('Noto Sans TC', 900)
    const fallback900Path = findFontFile('Noto Sans TC Full', 900)
    expect(heavyPath).not.toBeNull()
    expect(fallback900Path).not.toBeNull()
    const heavyFont = openFont(heavyPath)
    const fallback900Font = openFont(fallback900Path)
    const heavyMissing = [...corpus].filter((ch) => !hasPrintableGlyph(heavyFont, ch))
    const fallbackMissing = heavyMissing.filter((ch) => !hasPrintableGlyph(fallback900Font, ch))
    expect(fallbackMissing).toEqual([])
    expect(html).toContain("'Noto Sans TC', 'Noto Sans TC Full'")
  })

  it('declares one real static weight per CJK @font-face (Codex R1 #1 — no broad ranges)', () => {
    // Each `@font-face { ... font-family: 'Noto Sans/Serif TC' ... }` must
    // have a single integer weight, never a range like `500 700`.
    const fontFaceBlocks = html.match(/@font-face\s*\{[\s\S]*?\}/g) || []
    const cjkBlocks = fontFaceBlocks.filter((b) => /'Noto (Sans|Serif) TC'/.test(b))
    expect(cjkBlocks.length).toBeGreaterThanOrEqual(6)
    cjkBlocks.forEach((block) => {
      const weightMatch = block.match(/font-weight:\s*([^;]+);/)
      expect(weightMatch, `block missing font-weight: ${block}`).not.toBeNull()
      const value = (weightMatch[1] || '').trim()
      expect(value, `block uses range "${value}"`).toMatch(/^\d{3}$/)
    })
  })

  it('§3.6.E3 — self-hosts Cormorant Garamond italic + DM Mono regular under /fonts/ (no Google Fonts link)', () => {
    // E3 vendored Latin display fonts so the print page does not race
    // a Google Fonts CDN round-trip on first paint. Lock the file refs
    // and confirm the Google Fonts link tag is gone.
    expect(html).toContain('/fonts/CormorantGaramond-Italic.woff2')
    expect(html).toContain('/fonts/DMMono-Regular.woff2')
    // No `<link href="https://fonts.googleapis.com/...">` should remain.
    const googleHref = html.match(/href="https:\/\/fonts\.googleapis\.com\/[^"]+"/g) || []
    expect(googleHref).toHaveLength(0)
    // Latin @font-face blocks must declare the actual weight/style each
    // CSS rule consumes (italic 400 + normal 400 respectively).
    const cormorantBlock =
      html.match(/@font-face\s*\{[^}]*font-family:\s*'Cormorant Garamond'[^}]*\}/)?.[0] || ''
    expect(cormorantBlock).toContain("'Cormorant Garamond'")
    expect(cormorantBlock).toContain('font-style: italic')
    expect(cormorantBlock).toContain('font-weight: 400')
    const dmMonoBlock = html.match(/@font-face\s*\{[^}]*font-family:\s*'DM Mono'[^}]*\}/)?.[0] || ''
    expect(dmMonoBlock).toContain("'DM Mono'")
    expect(dmMonoBlock).toContain('font-weight: 400')
  })

  it('§3.6.E3 — self-hosted Latin woff2 files cover the glyphs the print page actually uses (Codex R1 #2)', () => {
    // Codex R1 caught a real bug: an earlier asset version had a tiny
    // unicode-range subset (only `A` matched the latin probe). Lock
    // glyph coverage of the on-disk asset, not just HTML reference.
    //
    // Probe set: digits + lowercase a-z + uppercase A-Z + common
    // punctuation that appears in `.ph` page headers, `.pf` page
    // footers, KPI subcopy, section markers, and Roman-numeral dates.
    const probe = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-+/% §'
    const fontPaths = [
      join(__dirname, '..', '..', 'public', 'fonts', 'DMMono-Regular.woff2'),
      join(__dirname, '..', '..', 'public', 'fonts', 'CormorantGaramond-Italic.woff2'),
    ]
    for (const path of fontPaths) {
      const font = openFont(path)
      const missing = []
      for (const ch of probe) {
        if (!font.hasGlyphForCodePoint(ch.codePointAt(0))) missing.push(ch)
      }
      expect(missing, `${path} missing glyphs: ${JSON.stringify(missing)}`).toEqual([])
    }
  })

  it('§3.6.E3 — IBM Plex Mono is removed from the print stack (was only backing the unused .num class)', () => {
    // The dead `.num` rule + its IBM Plex import were both removed in
    // §3.6.E3. No CSS `font-family` declaration should reference IBM
    // Plex (HTML comments documenting the removal are intentionally
    // allowed). No `<link>` to Google Fonts should remain either.
    expect(html).not.toMatch(/font-family:\s*['"]IBM Plex Mono['"]/)
    // The legacy `.num { font-family: 'IBM Plex Mono'... }` rule must
    // be entirely gone (`.num-sub` and `.section-num` are different
    // classes that we do still use).
    expect(html).not.toMatch(/\.num\s*\{[^}]*IBM Plex Mono/)
  })

  it('gates the 列印 / 存為 PDF button on `document.fonts.ready` (Codex R1 #2)', () => {
    expect(html).toContain('id="btn-print"')
    expect(html).toMatch(/id="btn-print"[^>]*\bdisabled\b/)
    expect(html).toContain('document.fonts.ready')
    expect(html).toContain('document.fonts.load(')
    expect(html).toContain('btn.disabled = false')
  })

  it('loads `/daily-print-render.js` and bootstraps `renderDailyPrint(payload, { loadState })` (§3.6.B)', () => {
    expect(html).toContain('<script src="/daily-print-render.js"></script>')
    expect(html).toMatch(/window\.renderDailyPrint\(window\.__DAILY_PRINT_PAYLOAD__ \|\| null/)
    expect(html).toContain('loadState: window.__DAILY_PRINT_LOAD_STATE__')
  })

  it('hides P3-P5 + P8 individual-stock blocks in compressed mode (Codex §3.6.B C2 R1 #1)', () => {
    // CSS rule: `body.print-compressed .compressed-hide { display: none !important; }`
    expect(html).toMatch(/body\.print-compressed\s+\.compressed-hide\s*\{[^}]*display:\s*none/)
    // P3 / P4 / P5 page wrappers carry the class
    const p3 = html.match(/<!-- ===== P3 [^]*?<div class="page is-content[^"]*"/)
    const p4 = html.match(/<!-- ===== P4 [^]*?<div class="page is-content[^"]*"/)
    const p5 = html.match(/<!-- ===== P5 [^]*?<div class="page is-content[^"]*"/)
    expect(p3?.[0]).toContain('compressed-hide')
    expect(p4?.[0]).toContain('compressed-hide')
    expect(p5?.[0]).toContain('compressed-hide')
    // P8 question + check blocks (ticker-bearing)
    // v3 PR-G — P8 split into editor reflection + tomorrow preview +
    // accountability log. Tomorrow preview uses the existing
    // `p8-checks compressed-hide` block; editor reflection and
    // accountability log use new `p8-editor` / `p8-accountability`
    // classes (also compressed-hide so the print-compressed mode
    // still strips per-stock-bearing surfaces).
    expect(html).toMatch(/<div class="p8-editor compressed-hide"/)
    expect(html).toMatch(/<div class="p8-checks compressed-hide"/)
    expect(html).toMatch(/<div class="p8-accountability compressed-hide"/)
  })

  it('annotates every required §3.6.B bind site (cover dates / KPIs / stat blocks / roll call)', () => {
    const required = [
      'cover-toolbar-meta',
      'cover-spine',
      'cover-bigdate',
      'cover-day',
      'cover-ym',
      'cover-colophon',
      'page-header-date',
      'kpi-today-pnl',
      'kpi-top-contrib-code',
      'kpi-total-val',
      'stat-top-concentration',
      'stat-holdings-count',
      'stat-portfolio-return',
      'stat-change-counts',
      'roll-call-title',
    ]
    required.forEach((key) => {
      expect(html, `missing data-print-bind="${key}"`).toMatch(
        new RegExp(`data-print-bind="${key}"`)
      )
    })
    expect(html).toMatch(/data-print-list="roll-call-rows"/)
  })

  it('P3-P5 expose theme-section containers and no longer carry hardcoded mockup holdings', () => {
    const themeContainers = html.match(/data-print-list="theme-section"/g) || []
    expect(themeContainers).toHaveLength(3)
    expect(html).not.toContain('HELD 412D')
    expect(html).not.toContain('台積電法說會的餘溫')
    expect(html).not.toContain('法人摩根今早上修目標價')
    expect(html).toContain('.theme-section-card')
    expect(html).toContain('.theme-pullquote')
  })

  it('keeps the §3.7 daily print payload in localStorage until TTL expires and marks missing/expired keys', () => {
    const validKey = 'reloadable-key-1'
    const validPayload = {
      schemaVersion: 1,
      reportDate: '2026/12/23',
      holdingsCount: 3,
      changeSummary: { positiveCount: 2, negativeCount: 1, flatCount: 0 },
      expiresAtMs: Date.now() + 10 * 60_000,
    }
    const dom = new JSDOM(html, {
      runScripts: 'dangerously',
      url: `http://127.0.0.1/daily-report-print.html?payloadKey=${validKey}`,
      beforeParse(window) {
        window.localStorage.setItem(
          `pf-daily-print-payload-${validKey}`,
          JSON.stringify(validPayload)
        )
      },
    })
    try {
      expect(dom.window.__DAILY_PRINT_LOAD_STATE__).toBe('loaded')
      expect(dom.window.__DAILY_PRINT_PAYLOAD__?.reportDate).toBe('2026/12/23')
      // Retained for reload until 15-min TTL expires
      expect(dom.window.localStorage.getItem(`pf-daily-print-payload-${validKey}`)).not.toBeNull()
    } finally {
      dom.window.close()
    }

    const missingDom = new JSDOM(html, {
      runScripts: 'dangerously',
      url: 'http://127.0.0.1/daily-report-print.html?payloadKey=missing-after-expiry',
    })
    try {
      expect(missingDom.window.__DAILY_PRINT_LOAD_STATE__).toBe('expired')
      expect(missingDom.window.__DAILY_PRINT_PAYLOAD__).toBeUndefined()
    } finally {
      missingDom.window.close()
    }

    expect(html).toContain("params.get('payloadKey')")
    expect(html).toContain("'pf-daily-print-payload-' + key")
    expect(html).toMatch(/expiresAtMs\s*<=\s*Date\.now\(\)/)
  })

  it('M5: strips hardcoded mockup dates and treats empty/bad-schema/missing-date/missing-count keyed payloads as expired', () => {
    expect(html).not.toContain('2025.04.28')
    expect(html).not.toContain('28 Apr')
    expect(html).not.toContain('MMXXV')
    expect(html).not.toContain('28 · IV')

    const emptyKeyDom = new JSDOM(html, {
      runScripts: 'dangerously',
      url: 'http://127.0.0.1/daily-report-print.html?payloadKey=',
    })
    try {
      expect(emptyKeyDom.window.__DAILY_PRINT_LOAD_STATE__).toBe('expired')
    } finally {
      emptyKeyDom.window.close()
    }

    const badPayloads = [
      {
        schemaVersion: 99,
        reportDate: '2026/12/23',
        holdingsCount: 1,
        expiresAtMs: Date.now() + 60_000,
      },
      { schemaVersion: 1, reportDate: '', holdingsCount: 1, expiresAtMs: Date.now() + 60_000 },
      {
        schemaVersion: 1,
        reportDate: '2026-02-31',
        holdingsCount: 1,
        expiresAtMs: Date.now() + 60_000,
      },
      { schemaVersion: 1, reportDate: '2026/12/23', expiresAtMs: Date.now() + 60_000 },
      // M5/V5: normal mode requires changeSummary with 3 non-negative integer counts & valid themeSections holdings arrays
      {
        schemaVersion: 1,
        reportDate: '2026/12/23',
        holdingsCount: 2,
        expiresAtMs: Date.now() + 60_000,
      },
      {
        schemaVersion: 1,
        reportDate: '2026/12/23',
        holdingsCount: 2,
        changeSummary: { positiveCount: 1, negativeCount: 1 },
        expiresAtMs: Date.now() + 60_000,
      },
      {
        schemaVersion: 1,
        reportDate: '2026/12/23',
        holdingsCount: 2,
        changeSummary: { positiveCount: -1, negativeCount: 1, flatCount: 0 },
        expiresAtMs: Date.now() + 60_000,
      },
      {
        schemaVersion: 1,
        reportDate: '2026/12/23',
        holdingsCount: 2,
        changeSummary: { positiveCount: 1.5, negativeCount: 0, flatCount: 0 },
        expiresAtMs: Date.now() + 60_000,
      },
      {
        schemaVersion: 1,
        reportDate: '2026/12/23',
        holdingsCount: 2,
        changeSummary: { positiveCount: 1, negativeCount: 1, flatCount: 0 },
        themeSections: [{ id: 'ai_semi', title: 'AI', holdings: null }],
        expiresAtMs: Date.now() + 60_000,
      },
    ]
    badPayloads.forEach((bad, idx) => {
      const key = `bad-key-${idx}`
      const dom = new JSDOM(html, {
        runScripts: 'dangerously',
        url: `http://127.0.0.1/daily-report-print.html?payloadKey=${key}`,
        beforeParse(window) {
          window.localStorage.setItem(`pf-daily-print-payload-${key}`, JSON.stringify(bad))
        },
      })
      try {
        expect(dom.window.__DAILY_PRINT_LOAD_STATE__, `case ${idx}`).toBe('expired')
        expect(dom.window.__DAILY_PRINT_PAYLOAD__, `case ${idx}`).toBeUndefined()
        expect(dom.window.localStorage.getItem(`pf-daily-print-payload-${key}`)).toBeNull()
      } finally {
        dom.window.close()
      }
    })

    // Valid insider-compressed payload does NOT require changeSummary
    const compKey = 'valid-compressed-key'
    const compDom = new JSDOM(html, {
      runScripts: 'dangerously',
      url: `http://127.0.0.1/daily-report-print.html?payloadKey=${compKey}`,
      beforeParse(window) {
        window.localStorage.setItem(
          `pf-daily-print-payload-${compKey}`,
          JSON.stringify({
            schemaVersion: 1,
            viewMode: 'insider-compressed',
            reportDate: '2026/12/23',
            portfolioName: '測試組合',
            holdingsCount: 2,
            totalVal: 100000,
            totalTodayPnl: 1000,
            expiresAtMs: Date.now() + 60_000,
          })
        )
      },
    })
    try {
      expect(compDom.window.__DAILY_PRINT_LOAD_STATE__).toBe('loaded')
    } finally {
      compDom.window.close()
    }
  })

  it('renders the 5 §-section TOC entries on cover C', () => {
    // Each entry has `<span class="sec">§N` — keep at least 5 of them.
    const tocEntries = html.match(/<span class="sec">§\d/g) || []
    expect(tocEntries.length).toBeGreaterThanOrEqual(5)
  })

  it('V3: uses design-lock tone tokens (orange pos, deep gray neg, high-contrast dark card neg, black tables, no red/green)', () => {
    expect(html).toContain('--pos: #EC662D;')
    expect(html).toContain('--neg: #3C3C3C;')
    expect(html).toContain('--neg-on-dark: #D6D2CB;')
    expect(html).not.toContain('#2F7A45')
    expect(html).not.toContain('#B83A3A')
    expect(html).toMatch(/\.stock-card \.contri\.neg\s*\{[^}]*var\(--neg-on-dark\)/)
    expect(html).not.toMatch(/\.industry-row\s+\.pct\.pos/)
    expect(html).not.toMatch(/\.industry-row\s+\.pct\.neg/)
    expect(html).toMatch(
      /\.industry-row\s+\.pct,\s*\.industry-row\s+\.contri,\s*\.industry-row\s+\.cum\s*\{[^}]*color:\s*var\(--ink\)/
    )
    expect(html).not.toMatch(/class="val cta"[^>]*data-print-bind="kpi-today-pnl"/)
    expect(html).not.toMatch(
      /style="color:\s*var\(--cta\);"[^>]*data-print-bind="stat-portfolio-return"/
    )
  })

  it('V4: defines 4-column grid layout when both cum and days columns are omitted', () => {
    expect(html).toMatch(
      /\.is-no-cum\.is-no-days\s+\.industry-row\s*\{[^}]*grid-template-columns:\s*44px minmax\(0, 1fr\) 64px 84px/
    )
  })

  describe('§3.6.E2 layout safety (Codex R0 / E1 VM verify push-back)', () => {
    it('locks the .ph header so left date + right page-num never shrink and the middle slot has ellipsis fallback', () => {
      // Anchor the outer slots so a long industry name in `.mid` cannot
      // collapse them.
      expect(html).toMatch(
        /\.ph\s*>\s*span:first-child,\s*\.ph\s*>\s*span:last-child\s*\{[^}]*flex-shrink:\s*0/
      )
      // Middle slot is shrinkable, single-line, with ellipsis.
      const midRule = html.match(/\.ph \.mid\s*\{[\s\S]*?\}/)?.[0] || ''
      expect(midRule).toContain('flex: 1 1 auto')
      expect(midRule).toContain('min-width: 0')
      expect(midRule).toContain('overflow: hidden')
      expect(midRule).toContain('text-overflow: ellipsis')
      expect(midRule).toContain('white-space: nowrap')
    })

    it('locks h2.section-title to wrap (not overflow) when industry-derived titles get long', () => {
      const titleRule = html.match(/h2\.section-title\s*\{[\s\S]*?\}/)?.[0] || ''
      expect(titleRule).toContain('word-break: break-word')
      expect(titleRule).toContain('overflow-wrap: anywhere')
      // Existing max-width safeguard stays.
      expect(titleRule).toContain('max-width: 145mm')
    })

    it('locks the P2 KPI grid so a long benchmark sub does not blow out the 3-column layout', () => {
      // `.kpi` itself must be shrinkable so the grid column can compress.
      const kpiRule = html.match(/\.p2-hero \.kpi\s*\{[^}]*\}/)?.[0] || ''
      expect(kpiRule).toContain('min-width: 0')
      // The sub line wraps inside the cell instead of pushing siblings.
      const subRule = html.match(/\.p2-hero \.kpi \.sub\s*\{[\s\S]*?\}/)?.[0] || ''
      expect(subRule).toContain('overflow-wrap: anywhere')
      // R2 — `.lbl` also gets a defensive wrap guard. Pairs with the
      // not-data-bound lock below so we know intent is "static labels
      // for now, but never letting them push the column even if they
      // grow tomorrow".
      const lblRule = html.match(/\.p2-hero \.kpi \.lbl\s*\{[\s\S]*?\}/)?.[0] || ''
      expect(lblRule).toContain('overflow-wrap: anywhere')
    })

    it('locks .p2-hero .kpi .lbl as a static label (NOT a data-print-bind site) — Codex R1 #2 disambiguation', () => {
      // The KPI labels (今日 P&L / 主貢獻 / 總部位) are intentionally
      // static. If they ever become payload-driven, this test should
      // fail and the corresponding wrap guard above must be re-validated.
      const kpiHero = html.match(/<div class="p2-hero">[\s\S]*?<\/div>\s*<\/div>/)?.[0] || ''
      expect(kpiHero).toBeTruthy()
      // Find every <div class="lbl"> inside the hero block and confirm
      // none carry data-print-bind.
      const lblNodes = kpiHero.match(/<div class="lbl"[^>]*>/g) || []
      expect(lblNodes.length).toBeGreaterThan(0)
      lblNodes.forEach((node) => {
        expect(node, `KPI lbl became data-bound: ${node}`).not.toContain('data-print-bind')
      })
    })
  })
})
