// @vitest-environment jsdom
// Authority: docs/design-handoff/2026-06-09設計交接檔/project/v2/WATCHLIST-PAGE-DESIGN-LOCK.md 契約 2
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WatchlistPanel } from '../../src/components/watchlist/WatchlistPanel.jsx'
import { WatchlistRow } from '../../src/components/watchlist/WatchlistRow.jsx'
import { WatchlistFocus } from '../../src/components/watchlist/WatchlistFocus.jsx'
import { useWatchlistActions } from '../../src/hooks/useWatchlistActions.js'
import { normalizeWatchlist, projectWatchlistQuote } from '../../src/lib/watchlistUtils.js'
import { filterWatchlistRows } from '../../src/lib/watchlistPanelHelpers.js'

const base = {
  code: 'TWI',
  name: '測試標的',
  currentPrice: 100,
  entryPrice: 80,
  asOf: '2026-09-18',
}
function createRealStorage() {
  const store = new Map()
  return {
    get length() {
      return store.size
    },
    key: (i) => Array.from(store.keys())[i] ?? null,
    getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
    setItem: (k, v) => store.set(String(k), String(v)),
    removeItem: (k) => store.delete(String(k)),
    clear: () => store.clear(),
  }
}

function Harness({ initial = [] }) {
  const [rows, setWatchlist] = useState(() => {
    localStorage.setItem('pf-p2-watchlist-v1', JSON.stringify(initial))
    return initial
  })
  const actions = useWatchlistActions({ portfolioId: 'p2', setWatchlist })
  const projected = normalizeWatchlist(rows).map((item) => projectWatchlistQuote(item))
  return (
    <>
      <output data-testid="stored">{JSON.stringify(rows)}</output>
      <output data-testid="projected">{JSON.stringify(projected)}</output>
      <WatchlistPanel
        portfolioId="p2"
        watchlistRows={projected.map((item) => ({ item, relatedEvents: [] }))}
        onUpsertItem={actions.upsertWatchlist}
        handleWatchlistDelete={actions.removeWatchlist}
      />
    </>
  )
}
const stored = (id = 'stored') => JSON.parse(screen.getByTestId(id).textContent)
const dialog = () => within(screen.getByRole('dialog'))
const open = () => fireEvent.click(screen.getAllByRole('button', { name: '編輯', exact: true })[0])
const save = () => fireEvent.click(dialog().getByRole('button', { name: '儲存變更' }))
const expectType = (value) => {
  for (const id of ['stored', 'projected']) {
    if (value) expect(stored(id)[0].type).toBe(value)
    else expect(stored(id)[0]).not.toHaveProperty('type')
  }
  open()
  expect(screen.getByTestId('watchlist-type-select')).toHaveValue(value)
}
let prevStorage
beforeEach(() => {
  prevStorage = globalThis.localStorage
  Object.defineProperty(globalThis, 'localStorage', {
    value: createRealStorage(),
    configurable: true,
    writable: true,
  })
})
afterEach(() => {
  cleanup()
  Object.defineProperty(globalThis, 'localStorage', {
    value: prevStorage,
    configurable: true,
    writable: true,
  })
})

describe('WATCHLIST LOCK 契約 2', () => {
  it('places exactly six native options after name and before manual price, with the same style', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: '＋ 新增觀察股' }))
    const select = screen.getByLabelText('商品類型')
    expect(select).toBe(screen.getByTestId('watchlist-type-select'))
    expect(select.tagName).toBe('SELECT')
    expect([...select.options].map((o) => [o.textContent, o.value])).toEqual([
      ['未指定', ''],
      ['股票', '股票'],
      ['ETF', 'ETF'],
      ['權證', '權證'],
      ['指數', '指數'],
      ['債券', '債券'],
    ])
    expect(select).toHaveValue('')
    const fields = [...screen.getByRole('dialog').querySelectorAll('input,select')]
    expect(fields.indexOf(select)).toBe(fields.indexOf(screen.getByLabelText('名稱')) + 1)
    expect(fields.indexOf(screen.getByLabelText('手動參考價'))).toBe(fields.indexOf(select) + 1)
    expect(select.getAttribute('style')).toBe(screen.getByLabelText('名稱').getAttribute('style'))
  })

  it.each(['指數', ''])('adds, normalizes, projects and reopens declaration %j', (type) => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: '＋ 新增觀察股' }))
    fireEvent.change(screen.getByLabelText('代碼'), { target: { value: base.code } })
    fireEvent.change(screen.getByLabelText('名稱'), { target: { value: base.name } })
    fireEvent.change(screen.getByLabelText('商品類型'), { target: { value: type } })
    fireEvent.click(dialog().getByRole('button', { name: '加入觀察' }))
    expectType(type)
  })

  it.each([
    ['指數', '指數'],
    [' 權証 ', '權證'],
    [undefined, ''],
    ['不明', ''],
    ['index', ''],
    [['指數'], ''],
    [true, ''],
  ])('saves an untouched legacy declaration %j as %j', (type, expected) => {
    render(<Harness initial={[{ ...base, type }]} />)
    open()
    expect(screen.getByTestId('watchlist-type-select')).toHaveValue(expected)
    save()
    expectType(expected)
  })

  it('clears an existing declaration without defaulting to stock', () => {
    render(<Harness initial={[{ ...base, type: '指數' }]} />)
    open()
    fireEvent.change(screen.getByLabelText('商品類型'), { target: { value: '' } })
    save()
    expectType('')
  })

  it.each(['指數', ''])(
    'blocks renaming onto an existing code and preserves destination type %j',
    (type) => {
      render(<Harness initial={[base, { ...base, code: 'DEST', name: '目的列', type: '權證' }]} />)
      open()
      fireEvent.change(screen.getByLabelText('代碼'), { target: { value: 'DEST' } })
      fireEvent.change(screen.getByLabelText('商品類型'), { target: { value: type } })
      save()
      expect(screen.getByTestId('watchlist-editor-error')).toHaveTextContent('清單裡已經有這一檔')
      expect(stored()).toHaveLength(2)
      expect(stored().find((r) => r.code === 'DEST').type).toBe('權證')
    }
  )

  it.each(['指數', '權證'])(
    'keeps search and complete row/focus text identical for type %s',
    (type) => {
      const plain = { item: base, summary: '相同摘要', action: '等待' }
      const typed = { ...plain, item: { ...base, type } }
      const positive = { item: { ...base, code: 'POS', note: type } }
      expect(filterWatchlistRows([plain, positive], type).map((r) => r.item.code)).toEqual(['POS'])
      expect(filterWatchlistRows([typed, positive], type).map((r) => r.item.code)).toEqual(['POS'])
      const text = (item) => {
        const view = render(
          <>
            <WatchlistRow item={item} relatedEvents={[]} />
            <WatchlistFocus focus={{ item, relatedEvents: [] }} />
          </>
        )
        const content = view.container.textContent
        view.unmount()
        return content
      }
      expect(text(typed.item)).toBe(text(base))
    }
  )
})
