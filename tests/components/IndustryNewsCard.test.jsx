// @vitest-environment jsdom
// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { IndustryNewsCard } from '../../src/components/holdings/IndustryNewsCard.jsx'
import { TOKENS } from '../../src/theme.js'

function buildItem(overrides = {}) {
  return {
    id: `${overrides.date || '2026-05-18'}-${overrides.title || 'event'}`,
    date: '2026-05-18',
    time: '15:00',
    title: '台達電 Q1 法說會（盤後）',
    source: '公開資訊觀測站',
    impactLevel: 'high',
    dayDelta: 0,
    ...overrides,
  }
}

describe('IndustryNewsCard', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    sessionStorage.clear()
  })

  it('renders empty state when items array is empty', () => {
    render(<IndustryNewsCard items={[]} stockName="台達電" />)
    const card = screen.getByTestId('industry-news-card')
    expect(card).toHaveAttribute('data-state', 'empty')
    expect(card.textContent).toContain('這一版沒有 台達電 的產業新聞')
  })

  it('renders "本檔" fallback when stockName is missing in empty state', () => {
    render(<IndustryNewsCard items={[]} />)
    const card = screen.getByTestId('industry-news-card')
    expect(card).toHaveAttribute('data-state', 'empty')
    expect(card.textContent).toContain('這一版沒有 本檔 的產業新聞')
  })

  it('renders source-collapse line when enforce mode filtered content', () => {
    render(<IndustryNewsCard items={[]} qualityPolicyMode="enforce" droppedCount={3} />)
    const card = screen.getByTestId('industry-news-card')
    expect(card.textContent).toContain('（本週已過濾 3 則來源品質較低的內容。）')
  })

  it('A1 renders 觀點 chip for item tags with token styling', () => {
    render(<IndustryNewsCard items={[buildItem({ tags: ['觀點'] })]} stockName="台達電" />)

    const chip = screen.getByTestId('industry-news-tag-chip')
    expect(chip.textContent).toBe('觀點')
    expect(chip).toHaveStyle({
      background: TOKENS.ctaSoftBg,
      color: TOKENS.cta,
      fontFamily: TOKENS.fontMono,
      fontSize: TOKENS.fsCaps,
      borderRadius: TOKENS.rPill,
      padding: '5px 12px',
    })
  })

  it('A2 does not render chips for items without tags', () => {
    render(<IndustryNewsCard items={[buildItem()]} stockName="台達電" />)

    expect(screen.queryByTestId('industry-news-tag-chip')).toBeNull()
  })

  it('A3 renders chips before the title in DOM order', () => {
    render(<IndustryNewsCard items={[buildItem({ tags: ['觀點'] })]} stockName="台達電" />)

    const chip = screen.getByTestId('industry-news-tag-chip')
    const title = screen.getByTestId('industry-news-title')
    expect(chip.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('A5 renders multiple tags in order', () => {
    render(<IndustryNewsCard items={[buildItem({ tags: ['觀點', '公告'] })]} stockName="台達電" />)

    expect(screen.getAllByTestId('industry-news-tag-chip').map((node) => node.textContent)).toEqual(
      ['觀點', '公告']
    )
  })

  it('A6 keeps chip from shrinking in a narrow container', () => {
    render(
      <div style={{ width: 320 }}>
        <IndustryNewsCard items={[buildItem({ tags: ['觀點'] })]} stockName="台達電" />
      </div>
    )

    const chip = screen.getByTestId('industry-news-tag-chip')
    expect(chip).toHaveStyle({ flexShrink: '0' })
    expect(screen.getByTestId('industry-news-title').textContent).toContain('台達電 Q1 法說會')
  })

  it('shows the onboarding tooltip once for the first 觀點 chip', () => {
    vi.useFakeTimers()
    render(<IndustryNewsCard items={[buildItem({ tags: ['觀點'] })]} stockName="台達電" />)

    expect(screen.getByTestId('industry-news-chip-tooltip').textContent).toContain(
      '「觀點」這篇是專欄或評論文章'
    )

    act(() => {
      vi.advanceTimersByTime(4000)
    })

    expect(screen.queryByTestId('industry-news-chip-tooltip')).toBeNull()
    expect(sessionStorage.getItem('industry-news-chip-tooltip-seen')).toBe('1')
  })

  it('positions the onboarding tooltip above the chip near the mobile viewport bottom', () => {
    const originalInnerWidth = window.innerWidth
    const originalInnerHeight = window.innerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function mockRect() {
        if (this.getAttribute('data-tooltip-anchor') === 'opinion-chip') {
          return {
            bottom: 780,
            height: 22,
            left: 0,
            right: 48,
            top: 758,
            width: 48,
            x: 0,
            y: 758,
            toJSON: () => {},
          }
        }
        if (this.getAttribute('data-testid') === 'industry-news-chip-tooltip') {
          return {
            bottom: 0,
            height: 72,
            left: 0,
            right: 260,
            top: 0,
            width: 260,
            x: 0,
            y: 0,
            toJSON: () => {},
          }
        }
        return {
          bottom: 0,
          height: 0,
          left: 0,
          right: 0,
          top: 0,
          width: 0,
          x: 0,
          y: 0,
          toJSON: () => {},
        }
      })

    try {
      render(<IndustryNewsCard items={[buildItem({ tags: ['觀點'] })]} stockName="台達電" />)

      const tooltip = screen.getByTestId('industry-news-chip-tooltip')
      expect(tooltip).toHaveAttribute('data-placement', 'above')
      expect(tooltip).toHaveStyle({
        top: 'auto',
        bottom: 'calc(100% + 4px)',
      })
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalInnerHeight,
      })
    }
  })

  it('renders default 3 items when total <= 3', () => {
    const items = [
      buildItem({ id: 'a', title: 'A' }),
      buildItem({ id: 'b', title: 'B' }),
      buildItem({ id: 'c', title: 'C' }),
    ]
    render(<IndustryNewsCard items={items} stockName="台達電" />)
    const card = screen.getByTestId('industry-news-card')
    expect(card.querySelectorAll('[data-impact]')).toHaveLength(3)
    expect(screen.queryByTestId('industry-news-expand')).toBeNull()
  })

  it('renders default limit + expand button when total > 3', () => {
    const items = [
      buildItem({ id: 'a', title: 'A' }),
      buildItem({ id: 'b', title: 'B' }),
      buildItem({ id: 'c', title: 'C' }),
      buildItem({ id: 'd', title: 'D' }),
      buildItem({ id: 'e', title: 'E' }),
    ]
    render(<IndustryNewsCard items={items} stockName="台達電" />)
    const card = screen.getByTestId('industry-news-card')
    expect(card.querySelectorAll('[data-impact]')).toHaveLength(3)
    const expand = screen.getByTestId('industry-news-expand')
    expect(expand.textContent).toBe('顯示全部 5 則 →')
  })

  it('expands to show all items when expand button clicked', () => {
    const items = [
      buildItem({ id: 'a', title: 'A' }),
      buildItem({ id: 'b', title: 'B' }),
      buildItem({ id: 'c', title: 'C' }),
      buildItem({ id: 'd', title: 'D' }),
      buildItem({ id: 'e', title: 'E' }),
    ]
    render(<IndustryNewsCard items={items} stockName="台達電" />)
    fireEvent.click(screen.getByTestId('industry-news-expand'))
    const card = screen.getByTestId('industry-news-card')
    expect(card.querySelectorAll('[data-impact]')).toHaveLength(5)
    expect(screen.queryByTestId('industry-news-expand')).toBeNull()
  })

  it('renders impact glyphs by level', () => {
    const items = [
      buildItem({ id: 'a', impactLevel: 'high' }),
      buildItem({ id: 'b', impactLevel: 'med' }),
      buildItem({ id: 'c', impactLevel: 'low' }),
    ]
    render(<IndustryNewsCard items={items} stockName="台達電" />)
    const card = screen.getByTestId('industry-news-card')
    const highRow = card.querySelector('[data-impact="high"]')
    const medRow = card.querySelector('[data-impact="med"]')
    const lowRow = card.querySelector('[data-impact="low"]')
    expect(highRow?.textContent).toContain('●')
    expect(medRow?.textContent).toContain('◎')
    expect(lowRow?.textContent).toContain('○')
  })

  it('renders day label, time, title, and source', () => {
    const items = [
      buildItem({
        dayDelta: 0,
        time: '15:00',
        title: '台達電 Q1 法說會',
        source: '公開資訊觀測站',
      }),
    ]
    render(<IndustryNewsCard items={items} stockName="台達電" />)
    const card = screen.getByTestId('industry-news-card')
    expect(card.textContent).toContain('今天')
    expect(card.textContent).toContain('15:00')
    expect(card.textContent).toContain('台達電 Q1 法說會')
    expect(card.textContent).toContain('公開資訊觀測站')
  })

  it('P-16 shows calendar M/D when date is present, falling back to +Nd/-Nd only without date', () => {
    const items = [
      buildItem({ id: 'a', date: '2026-05-21', dayDelta: 3, title: '三天後有日期' }),
      buildItem({ id: 'b', date: '2026-05-16', dayDelta: -2, title: '兩天前有日期' }),
      buildItem({ id: 'c', date: '', dayDelta: -4, title: '無日期舊聞' }),
    ]
    render(<IndustryNewsCard items={items} stockName="台達電" />)
    const card = screen.getByTestId('industry-news-card')
    expect(card.textContent).toContain('5/21')
    expect(card.textContent).toContain('5/16')
    expect(card.textContent).not.toContain('+3d')
    expect(card.textContent).not.toContain('-2d')
    expect(card.textContent).toContain('-4d')
  })

  it('P-16 renders safe article links as clickable anchors and drops unsafe schemes', () => {
    const items = [
      buildItem({ id: 'a', title: '可點擊新聞', link: 'https://example.com/news/1' }),
      buildItem({ id: 'b', title: '不安全連結', link: 'javascript:alert(1)' }),
    ]
    render(<IndustryNewsCard items={items} stockName="台達電" />)
    const titles = screen.getAllByTestId('industry-news-title')
    expect(titles[0].tagName).toBe('A')
    expect(titles[0]).toHaveAttribute('href', 'https://example.com/news/1')
    expect(titles[0]).toHaveAttribute('target', '_blank')
    expect(titles[0]).toHaveAttribute('rel', 'noopener noreferrer')
    expect(titles[1].tagName).toBe('SPAN')
    expect(titles[1]).not.toHaveAttribute('href')
  })

  it('header shows total count of "{N} 則相關"', () => {
    const items = [buildItem({ id: 'a' }), buildItem({ id: 'b' })]
    render(<IndustryNewsCard items={items} stockName="台達電" />)
    const card = screen.getByTestId('industry-news-card')
    expect(card.textContent).toContain('產業新聞 · 2 則相關')
  })

  it('custom defaultLimit honored', () => {
    const items = [
      buildItem({ id: 'a', title: 'A' }),
      buildItem({ id: 'b', title: 'B' }),
      buildItem({ id: 'c', title: 'C' }),
    ]
    render(<IndustryNewsCard items={items} stockName="台達電" defaultLimit={2} />)
    const card = screen.getByTestId('industry-news-card')
    expect(card.querySelectorAll('[data-impact]')).toHaveLength(2)
    expect(screen.getByTestId('industry-news-expand').textContent).toBe('顯示全部 3 則 →')
  })
})
