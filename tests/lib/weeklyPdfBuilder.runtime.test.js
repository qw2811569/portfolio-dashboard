// @vitest-environment jsdom

import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { inflateSync } from 'node:zlib'
import * as fontkit from 'fontkit'
import { describe, expect, it, vi } from 'vitest'
import pdfMakeModule from 'pdfmake/build/pdfmake.js'
import vfsModule from 'pdfmake/build/vfs_fonts.js'
import {
  buildWeeklyPdfData,
  buildWeeklyPdfDefinition,
  PDF_CJK_FONT_FILES,
  registerPdfMakeCjkFonts,
} from '../../src/lib/weeklyPdfBuilder.js'
import { INIT_HOLDINGS } from '../../src/seedData.js'

function fontArrayBuffer(fileName) {
  const bytes = readFileSync(resolve(process.cwd(), 'public/fonts', fileName))
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
}

function openPdfFont(fileName) {
  return fontkit.openSync(resolve(process.cwd(), 'public/fonts', fileName))
}

function getPdfBuffer(pdfDocument) {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(Buffer.from(value))
    }

    try {
      const maybePromise = pdfDocument.getBuffer(finish)
      if (maybePromise?.then) maybePromise.then(finish, reject)
    } catch (error) {
      reject(error)
    }
  })
}

function decodePdfStreams(buffer) {
  const text = buffer.toString('latin1')
  const streams = []
  let cursor = 0

  while ((cursor = text.indexOf('stream', cursor)) !== -1) {
    let start = cursor + 'stream'.length
    if (buffer[start] === 0x0d && buffer[start + 1] === 0x0a) start += 2
    else if (buffer[start] === 0x0a) start += 1

    const end = text.indexOf('endstream', start)
    if (end === -1) break

    let stream = buffer.subarray(start, end)
    if (stream.at(-1) === 0x0a) stream = stream.subarray(0, -1)
    if (stream.at(-1) === 0x0d) stream = stream.subarray(0, -1)

    try {
      streams.push(inflateSync(stream))
    } catch {
      streams.push(stream)
    }
    cursor = end + 'endstream'.length
  }

  return streams
}

// All CJK (and CJK-ext) codepoints that appear in the seed portfolio names
// plus two watchlist names — the dynamic content that the PDF must render without tofu.
function seedCjkCorpus() {
  const names = [...INIT_HOLDINGS, { name: '中興電' }, { name: '玖鼎電力' }]
    .map((row) => String(row?.name || ''))
    .join('')
  const chars = new Set()
  for (const ch of names) {
    const cp = ch.codePointAt(0)
    // CJK Unified + Ext-A + compatibility (skip ASCII/digits/punct).
    if (cp >= 0x3400) chars.add(ch)
  }
  return [...chars]
}

describe('lib/weeklyPdfBuilder runtime', () => {
  it('PDF embeds the full Big5 subset (-Full-), not the small UI subset', () => {
    // Regression guard for hostile-QA R1: the PDF font must be the dedicated
    // -Full- file, kept separate from the UI subset so the UI isn't bloated.
    expect(PDF_CJK_FONT_FILES.normal).toBe('SourceHanSansTC-Full-Regular.woff2')
    expect(PDF_CJK_FONT_FILES.bold).toBe('SourceHanSansTC-Full-Bold.woff2')
  })

  it('keeps weekly PDF CJK fonts broad enough for dynamic Taiwan market names', () => {
    const probeText = '加百裕國票58購01中華電主要資產'

    for (const fileName of Object.values(PDF_CJK_FONT_FILES)) {
      const font = openPdfFont(fileName)
      const missing = [...probeText].filter(
        (char) => !font.hasGlyphForCodePoint(char.codePointAt(0))
      )

      expect(font.characterSet.length).toBeGreaterThan(13000)
      expect(missing).toEqual([])
    }
  })

  it('covers every CJK char in the real seed portfolio + watchlist names (no tofu)', () => {
    const corpus = seedCjkCorpus()
    expect(corpus.length).toBeGreaterThan(20) // sanity: corpus is non-trivial
    for (const fileName of Object.values(PDF_CJK_FONT_FILES)) {
      const font = openPdfFont(fileName)
      const missing = corpus.filter((ch) => !font.hasGlyphForCodePoint(ch.codePointAt(0)))
      expect(missing, `${fileName} missing glyphs for: ${missing.join('')}`).toEqual([])
    }
  })

  it('keeps the UI font subset small so initial page load is not bloated', () => {
    // The UI (index.css --font-body) keeps the ~170KB subset; browser per-glyph
    // fallback (PingFang/JhengHei) covers any UI glyph the subset misses. Only the
    // PDF (no fallback) ships the 2.4MB full subset. Guard against re-merging them.
    for (const fileName of ['SourceHanSansTC-Regular.woff2', 'SourceHanSansTC-Bold.woff2']) {
      const { size } = statSync(resolve(process.cwd(), 'public/fonts', fileName))
      expect(size).toBeLessThan(600_000)
    }
    for (const fileName of Object.values(PDF_CJK_FONT_FILES)) {
      const { size } = statSync(resolve(process.cwd(), 'public/fonts', fileName))
      expect(size).toBeGreaterThan(1_000_000)
    }
  })

  // Real font subsetting + PDF generation of the full SourceHanSansTC CJK subset is genuinely heavy
  // (~1.5s locally, ~5.4s on a loaded CI runner) — it repeatedly tripped vitest's 5000ms default and
  // blocked unrelated verified PRs (SWEEP-12/13). Give it real headroom; a true hang still fails at 30s.
  it('renders a real PDF buffer with embedded SourceHanSansTC CJK fonts', async () => {
    const pdfMake = pdfMakeModule.default || pdfMakeModule
    const builtInVfs = (vfsModule.default || vfsModule).vfs || vfsModule.default || vfsModule
    if (typeof pdfMake.addVirtualFileSystem === 'function') {
      pdfMake.addVirtualFileSystem(builtInVfs)
    }
    pdfMake.vfs = { ...(pdfMake.vfs || {}), ...builtInVfs }

    const mockFetch = vi.fn(async (url) => {
      const fileName = String(url).split('/').pop()
      return {
        ok: true,
        arrayBuffer: async () => fontArrayBuffer(fileName),
      }
    })

    await registerPdfMakeCjkFonts(pdfMake, { fetchImpl: mockFetch })

    const definition = buildWeeklyPdfDefinition(
      buildWeeklyPdfData({
        portfolioName: '中文組合',
        holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
        totalVal: 950,
        totalPnl: 50,
        retPct: 5.56,
        now: new Date('2026-04-26T00:00:00.000Z'),
      })
    )
    const buffer = await getPdfBuffer(pdfMake.createPdf(definition))
    const pdfText = buffer.toString('latin1')

    expect(mockFetch).toHaveBeenCalledWith('/fonts/SourceHanSansTC-Full-Regular.woff2')
    expect(mockFetch).toHaveBeenCalledWith('/fonts/SourceHanSansTC-Full-Bold.woff2')
    expect(buffer.subarray(0, 4).toString()).toBe('%PDF')
    expect(buffer.length).toBeGreaterThan(5000)
    expect(pdfText).toContain('SourceHanSansTC')
    expect(pdfText).toContain('/CIDSystemInfo')
    const taijidianBytes = Buffer.from([0x53, 0xf0, 0x7a, 0x4d, 0x96, 0xfb])
    const decodedStreamText = Buffer.concat(decodePdfStreams(buffer)).toString('latin1')
    const taijidianCMapMatch = decodedStreamText.match(/<53f0>\s+<7a4d>\s+<96fb>/i)
    const embeddedTaijidianBytes = Buffer.from(
      taijidianCMapMatch?.[0].match(/[0-9a-f]{4}/gi).join('') || '',
      'hex'
    )
    expect(embeddedTaijidianBytes.equals(taijidianBytes)).toBe(true)
  }, 30000)
})
