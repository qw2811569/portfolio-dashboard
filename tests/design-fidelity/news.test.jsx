// @vitest-environment jsdom

/**
 * News 情報 視覺契約 lock test.
 *
 * Authoritative spec:
 *   docs/design-handoff/2026-06-09設計交接檔/project/v2/NEWS-PAGE-DESIGN-LOCK.md
 *
 * Locks Contract 1 (impact chip 雙色機制):
 *   up   chip: color must be TOKENS.cta (橘)
 *   warn chip: color must be TOKENS.negative (灰) — **NOT** red, **NOT** TOKENS.ink
 *
 * The pre-fix code used TOKENS.ink (黑) for both tones, erasing the spec's
 * tone signal. Per NEWS-PAGE-SPEC §2.2 紅線: 「跌幅 ticker chip 不能用紅 —
 * 不放大焦慮」+ the chip color carries the product's 「順風」/「冷靜」semantic.
 */

import { readFileSync } from 'fs'
import { resolve } from 'path'
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NewsFeedCard } from '../../src/components/news/NewsFeedCard.jsx'
import { TOKENS } from '../../src/theme.js'

// jsdom normalizes `style.color = '#EC662D'` to `rgb(236, 102, 45)`.
// Convert both sides through a tiny canonicalizer so the assertion
// compares semantic color, not the literal serialization.
function rgbOfHex(hex) {
  const m = String(hex)
    .trim()
    .match(/^#?([0-9a-f]{6})$/i)
  if (!m) return String(hex).toLowerCase()
  const n = parseInt(m[1], 16)
  return `rgb(${(n >> 16) & 0xff}, ${(n >> 8) & 0xff}, ${n & 0xff})`
}
function canonColor(input) {
  const trimmed = String(input || '').trim()
  if (trimmed.startsWith('#')) return rgbOfHex(trimmed)
  return trimmed.toLowerCase().replace(/\s+/g, ' ')
}

// inferImpact() drives chip tone off of headline keywords. Use real
// positive / negative wording so the fixture mirrors a production item.
const POSITIVE_HEADLINE = '外資連 3 日買超台積電，AI 接單創高，N2 量產時程提前'
const NEGATIVE_HEADLINE = '法人下修聯發科目標價，毛利壓力大、衰退預期升溫'

function makeItem(overrides = {}) {
  return {
    id: 'news-1',
    title: POSITIVE_HEADLINE,
    link: 'https://example.com/n/1',
    source: '工商時報',
    publishedAt: '2026-06-11T05:42:00Z',
    summary: '你持倉 2330 台積電將直接受惠。',
    relatedCodes: ['2330'],
    ...overrides,
  }
}

describe('News · DESIGN-LOCK · 契約 1 impact chip 雙色', () => {
  it('positive (利多) chip uses TOKENS.cta orange — NOT TOKENS.ink black', () => {
    render(<NewsFeedCard item={makeItem({ title: POSITIVE_HEADLINE })} holdingCodes={['2330']} />)
    const chip = screen.getByTestId('news-card-impact-chip')
    expect(chip.getAttribute('data-impact')).toBe('positive')
    expect(canonColor(chip.style.color)).toBe(canonColor(TOKENS.cta))
    expect(canonColor(chip.style.color)).not.toBe(canonColor(TOKENS.ink))
  })

  it('negative (利空) chip uses TOKENS.negative grey — NOT red, NOT TOKENS.ink', () => {
    render(<NewsFeedCard item={makeItem({ title: NEGATIVE_HEADLINE })} holdingCodes={['2330']} />)
    const chip = screen.getByTestId('news-card-impact-chip')
    expect(chip.getAttribute('data-impact')).toBe('negative')
    expect(canonColor(chip.style.color)).toBe(canonColor(TOKENS.negative))
    expect(canonColor(chip.style.color)).not.toBe(canonColor(TOKENS.ink))
    // 紅線：no red anywhere on the negative chip (background nor color).
    // Red-family hex covers #FF…, #E0-E3…, #CC0000…etc.
    const redRe = /rgb\(\s*(2[2-5]\d|255),\s*(0|[1-7]\d),\s*(0|[1-7]\d)\s*\)/i
    expect(chip.style.color).not.toMatch(redRe)
    expect(chip.style.background).not.toMatch(redRe)
  })

  it('positive chip labels 利多 ; negative chip labels ▼ 利空', () => {
    const { rerender } = render(
      <NewsFeedCard item={makeItem({ title: POSITIVE_HEADLINE })} holdingCodes={['2330']} />
    )
    expect(screen.getByTestId('news-card-impact-chip').textContent).toBe('利多')
    rerender(<NewsFeedCard item={makeItem({ title: NEGATIVE_HEADLINE })} holdingCodes={['2330']} />)
    expect(screen.getByTestId('news-card-impact-chip').textContent).toBe('▼ 利空')
  })
})

// Per NEWS-PAGE-DESIGN-LOCK §「契約 4」 ticker chip pct + tone derivation.
// Unit-test the pure helpers + render path inside CanonicalNewsSurface's
// `timelineEventToStreamItem` (exported via the module's internal helpers
// for testing). The visual rendering of `<span class="news-canonical-ticker is-up">`
// is locked once the stream item shape is correct.

// Per NEWS-PAGE-DESIGN-LOCK §「契約 4」 ticker chip pct + tone derivation.
// Pull the helpers directly off the surface's `__internal` export so this
// test exercises the SAME functions production uses (not a duplicate).

describe('News · 契約 4 ticker chip carries pct + derives tone from price sign', () => {
  it('formatTickerPct yields +N.NN% / −N.NN% (uses minus sign U+2212, not hyphen)', async () => {
    const { __internal } = await import('../../src/components/news/CanonicalNewsSurface.jsx')
    expect(__internal.formatTickerPct(3.2)).toBe('+3.20%')
    expect(__internal.formatTickerPct(-2.71)).toBe('−2.71%')
    expect(__internal.formatTickerPct(0)).toBe('0.00%')
    // 紅線: must NOT use ASCII hyphen for negative.
    expect(__internal.formatTickerPct(-2.71)).not.toContain('-')
    // Missing pct → empty string (chip omits cleanly).
    expect(__internal.formatTickerPct(undefined)).toBe('')
    expect(__internal.formatTickerPct(null)).toBe('')
    expect(__internal.formatTickerPct('NaN')).toBe('')
  })

  it('deriveTickerTone returns up/warn from price sign, not event.impact severity', async () => {
    const { __internal } = await import('../../src/components/news/CanonicalNewsSurface.jsx')
    expect(__internal.deriveTickerTone(3.2)).toBe('up')
    expect(__internal.deriveTickerTone(-2.71)).toBe('warn')
    expect(__internal.deriveTickerTone(0)).toBe('up') // flat ⇒ up (no warn)
    expect(__internal.deriveTickerTone(undefined)).toBe('up')
    expect(__internal.deriveTickerTone(null)).toBe('up')
  })

  it('timelineEventToStreamItem renders ticker.pct + tone derived from priceChangePctByCode', async () => {
    const { __internal } = await import('../../src/components/news/CanonicalNewsSurface.jsx')
    const event = {
      stockCodes: ['2330', '2454'],
      impact: 'high', // 紅線: should be IGNORED when pct map present.
      raw: { id: 'evt-1' },
      title: '外資連 3 日買超台積電',
      source: '工商',
      time: '13:42',
    }
    const item = __internal.timelineEventToStreamItem(event, {
      2330: 3.2,
      2454: -2.71,
    })
    expect(item).not.toBeNull()
    expect(item.tickers).toHaveLength(2)
    const [t1, t2] = item.tickers
    expect(t1.code).toBe('2330')
    expect(t1.pct).toBe('+3.20%')
    expect(t1.tone).toBe('up') // positive sign overrides impact='high'
    expect(t2.code).toBe('2454')
    expect(t2.pct).toBe('−2.71%')
    expect(t2.tone).toBe('warn')
  })

  it('timelineEventToStreamItem falls back to sentiment-derived tone when no pct map supplied', async () => {
    const { __internal } = await import('../../src/components/news/CanonicalNewsSurface.jsx')
    const event = {
      stockCodes: ['2330'],
      impact: 'high',
      raw: { id: 'evt-1' },
      title: 't', // neutral headline (no positive/negative keywords)
      source: 's',
      time: '13:42',
    }
    const item = __internal.timelineEventToStreamItem(event)
    expect(item.tickers[0].pct).toBe('') // no pct ⇒ empty
    // Neutral sentiment + impact='high' override → 'warn' per deriveFallbackTone rule.
    expect(item.tickers[0].tone).toBe('warn')
  })

  it('market-context 市場 chip uses sentiment fallback, not a fixed orange tone', async () => {
    const { __internal } = await import('../../src/components/news/CanonicalNewsSurface.jsx')
    // marketContext:true forces isPublicMarketEvent → true (台股 source alone is
    // NOT in the allowlist, which is why the old fixture was vacuous: item was
    // null and the assertion never ran — caught in Codex review).
    const build = (title) => ({
      stockCodes: [],
      marketContext: true,
      raw: { id: `evt-mkt-${title}`, title },
      title,
      time: '13:42',
    })
    // Neutral index headline → neutral (iron), NOT the old fixed 'up' orange.
    const neutral = __internal.timelineEventToStreamItem(build('加權指數收盤'), {})
    expect(neutral).not.toBeNull()
    expect(neutral.tickers[0].code).toBe('市場')
    expect(neutral.tickers[0].pct).toBe('')
    expect(neutral.tickers[0].tone).toBe('neutral')
    // A negative market headline → warn; a positive one → up. Locks that the
    // market chip varies by sentiment (the regression Codex flagged).
    const neg = __internal.timelineEventToStreamItem(build('大盤量縮 動能衰退'), {})
    expect(neg.tickers[0].tone).toBe('warn')
    const pos = __internal.timelineEventToStreamItem(build('台股創高 買盤升溫'), {})
    expect(pos.tickers[0].tone).toBe('up')
    // The three market headlines together must NOT collapse to one tone.
    expect(new Set([neutral, neg, pos].map((i) => i.tickers[0].tone)).size).toBeGreaterThan(1)
  })
})

// CONSUMER-WIRING integration guard. The unit tests above prove the helpers
// (`formatTickerPct` / `deriveTickerTone` / `timelineEventToStreamItem`) work
// when handed a pct map. But the live bug was upstream of them: the component
// computed `safePriceChangePctByCode` then DROPPED it — `buildStreamItems(...)`
// was called WITHOUT the `priceChangePctByCode` field, so every chip rendered
// with empty pct + fallback tone no matter what the caller passed. Mocked
// prop-passing tests (NewsPanel.priceChangePct.test.jsx) cannot catch this —
// only a full render of the real surface walks the no-op. Per memory
// feedback_test_mocks_hide_prod_integration_bugs + feedback_infra_pr_without_caller_validation.
describe('News · 契約 4 ticker pct survives the full CanonicalNewsSurface render', () => {
  it('renders <code> +N.NN% with sign-derived tone from priceChangePctByCode', async () => {
    const { CanonicalNewsSurface } = await import(
      '../../src/components/news/CanonicalNewsSurface.jsx'
    )
    // dayOffset gives normalizeTimelineEvent a deterministic date; stockCodes
    // + activeHoldingCode put the event in holding scope so it surfaces.
    const event = {
      id: 'evt-int-1',
      dayOffset: 0,
      stockCodes: ['2330'],
      impact: 'high', // 紅線: must be IGNORED — pct sign wins.
      title: '外資連 3 日買超台積電',
      source: '工商',
      time: '13:42',
    }
    const { container } = render(
      <CanonicalNewsSurface
        newsEvents={[event]}
        informationView="stream"
        holdingCodes={['2330']}
        activeHoldingCode="2330"
        priceChangePctByCode={{ 2330: 3.2 }}
      />
    )
    const chip = container.querySelector('.news-canonical-ticker')
    expect(chip).not.toBeNull()
    // The chip text must carry the pct — empty here means the map was dropped.
    expect(chip.textContent).toContain('2330')
    expect(chip.textContent).toContain('+3.20%')
    // Positive sign ⇒ up tone, overriding impact='high'.
    expect(chip.className).toContain('is-up')
  })

  it('negative pct yields −N.NN% (U+2212) + warn tone through the full render', async () => {
    const { CanonicalNewsSurface } = await import(
      '../../src/components/news/CanonicalNewsSurface.jsx'
    )
    const event = {
      id: 'evt-int-2',
      dayOffset: 0,
      stockCodes: ['2454'],
      impact: 'high',
      title: '法人下修聯發科目標價',
      source: '工商',
      time: '13:42',
    }
    const { container } = render(
      <CanonicalNewsSurface
        newsEvents={[event]}
        informationView="stream"
        holdingCodes={['2454']}
        activeHoldingCode="2454"
        priceChangePctByCode={{ 2454: -2.71 }}
      />
    )
    const chip = container.querySelector('.news-canonical-ticker')
    expect(chip).not.toBeNull()
    expect(chip.textContent).toContain('−2.71%')
    expect(chip.textContent).not.toContain('-2.71%') // ASCII hyphen 紅線
    expect(chip.className).toContain('is-warn')
  })

  it('without the pct map the chip falls back to bare code (no regression)', async () => {
    const { CanonicalNewsSurface } = await import(
      '../../src/components/news/CanonicalNewsSurface.jsx'
    )
    const event = {
      id: 'evt-int-3',
      dayOffset: 0,
      stockCodes: ['2330'],
      impact: 'low',
      title: '台積電法說',
      source: '工商',
      time: '13:42',
    }
    const { container } = render(
      <CanonicalNewsSurface
        newsEvents={[event]}
        informationView="stream"
        holdingCodes={['2330']}
        activeHoldingCode="2330"
      />
    )
    const chip = container.querySelector('.news-canonical-ticker')
    expect(chip).not.toBeNull()
    expect(chip.textContent).toContain('2330')
    expect(chip.textContent).not.toContain('%') // no pct ⇒ bare code chip
  })
})

// CSS helper for source-code locks (mirrors chips.test.jsx pattern).
const INDEX_CSS = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
function cssRuleBody(selector) {
  const idx = INDEX_CSS.indexOf(selector)
  if (idx === -1) return ''
  const open = INDEX_CSS.indexOf('{', idx)
  const close = INDEX_CSS.indexOf('}', open)
  if (open === -1 || close === -1) return ''
  return INDEX_CSS.slice(open + 1, close)
}

// Per memory feedback_test_mocks_hide_prod_integration_bugs: unit tests on pure
// helpers cannot catch when the caller drops the map. The full-surface render
// tests above guard that. This section adds fidelity locks for the **degraded
// state** (empty pct map) — the root cause of the monochrome bug where every
// chip fell back to `event.impact` and rendered orange regardless of sentiment.
describe('News · degraded-state fidelity lock (empty pct map → per-item sentiment tone)', () => {
  it('mixed-sentiment stream with empty pct map renders >1 distinct tone (kills monochrome)', async () => {
    const { __internal } = await import('../../src/components/news/CanonicalNewsSurface.jsx')

    // Three events: positive / negative / neutral headlines, all impact='normal'.
    const events = [
      {
        stockCodes: ['2330'],
        impact: 'normal',
        raw: { id: 'evt-pos', title: '台積電接單暢旺，AI創高' },
        title: '台積電接單暢旺，AI創高',
        source: '工商',
        time: '13:42',
      },
      {
        stockCodes: ['2454'],
        impact: 'normal',
        raw: { id: 'evt-neg', title: '聯發科下修目標價，衰退壓力大' },
        title: '聯發科下修目標價，衰退壓力大',
        source: '工商',
        time: '13:43',
      },
      {
        stockCodes: ['2317'],
        impact: 'normal',
        raw: { id: 'evt-neu', title: '鴻海法說會說明 Q3 展望' },
        title: '鴻海法說會說明 Q3 展望',
        source: '工商',
        time: '13:44',
      },
    ]

    // Empty pct map {} forces fallback path.
    const tones = events.map((ev) => {
      const item = __internal.timelineEventToStreamItem(ev, {})
      return item.tickers[0].tone
    })

    // 紅線: must NOT be monochrome (all same tone).
    expect(new Set(tones).size).toBeGreaterThan(1)
    expect(tones[0]).toBe('up') // positive headline → up
    expect(tones[1]).toBe('warn') // negative headline → warn
    expect(tones[2]).toBe('neutral') // neutral headline → neutral
  })

  it('deriveFallbackTone returns correct tone for 4 canonical cases', async () => {
    const { __internal } = await import('../../src/components/news/CanonicalNewsSurface.jsx')

    // Positive keywords (成長/上修/擴/回溫/升溫/樂觀/接單/受惠/創高) → 'up'
    expect(__internal.deriveFallbackTone({ raw: { title: '台積電接單創高，成長樂觀' } })).toBe('up')

    // Negative keywords (下修/衰退/震盪/保守/遞延/壓力/疲弱/下滑/調降) → 'warn'
    expect(__internal.deriveFallbackTone({ raw: { title: '聯發科下修，衰退壓力大' } })).toBe('warn')

    // Neutral (no keyword match) → 'neutral'
    expect(__internal.deriveFallbackTone({ raw: { title: '鴻海法說會' } })).toBe('neutral')

    // Neutral + impact='high' override → 'warn'
    expect(
      __internal.deriveFallbackTone({ raw: { title: '鴻海法說會' }, impact: 'high' })
    ).toBe('warn')
  })

  it('CSS lock: .is-neutral rule exists with var(--iron color, not orange or warn', () => {
    const rule = cssRuleBody('.news-canonical-ticker.is-neutral {')
    expect(rule).toBeTruthy()
    // Must use --iron (grey-muted), NOT cta orange, NOT warn negative.
    expect(rule).toContain('var(--iron')
    expect(rule.toLowerCase()).not.toContain('#ec662d') // TOKENS.cta orange
    expect(rule.toLowerCase()).not.toContain('rgb(236, 102, 45)') // normalized orange
    // Not the warn tone's charcoal negative (var(--negative, #3c3c3c)) either —
    // is-neutral and is-warn must stay visually distinct.
    expect(rule.toLowerCase()).not.toContain('var(--negative')
    expect(rule.toLowerCase()).not.toContain('#3c3c3c')
    expect(rule.toLowerCase()).not.toContain('rgb(60, 60, 60)')
  })
})
