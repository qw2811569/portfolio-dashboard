// @ts-check
import { createElement as h, useEffect, useId, useRef, useState } from 'react'
import { completionAggregates, COMPLETION_STATES } from '../../lib/holdingCompletion.js'
import { FinmindFailureRows } from '../common/FinmindFailureRows.jsx'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'

export function CompletionAggregates({ data }) {
  return h(
    'div',
    { 'data-testid': 'holdings-completion-aggregate', className: 'completion-aggregate' },
    completionAggregates(data).map((text) => h('span', { key: text }, text))
  )
}

export function CompletionDataset({ dataset, value }) {
  const label = dataset === 'target' ? '目標價' : '財報'
  return h(
    'div',
    {
      'data-testid': 'holding-completion-dataset',
      'data-dataset': dataset,
      'data-state': value.state,
    },
    h('span', null, `${label}：${COMPLETION_STATES[value.state]}`),
    value.values?.map((text, i) => h('div', { className: 'completion-source', key: i }, text)),
    value.sourceError && h('div', null, `目標價來源錯誤：${value.sourceError}`),
    ['available', 'missing'].includes(value.state) &&
      h(FinmindFailureRows, {
        rows: (value.failures || []).filter((row) =>
          ['quota-exceeded', 'api-timeout', 'schema-error'].includes(row.reason)
        ),
      })
  )
}

export default function HoldingCompletionDetails({ data, focusIntent, viewMode, onOpenDetail }) {
  const [expanded, setExpanded] = useState(false)
  const heading = useRef(null)
  const id = useId()
  const scope = data && 'viewScope' in data ? data.viewScope : data?.scope
  const confirmedScope = useRef(scope)
  useEffect(() => {
    if (scope == null) return
    if (confirmedScope.current != null && confirmedScope.current !== scope) setExpanded(false)
    confirmedScope.current = scope
  }, [scope])
  useEffect(() => {
    if (scope == null || focusIntent?.scope !== scope || !focusIntent?.valid) return
    let cancelled = false
    setExpanded(true)
    // Overlay isolation releases inert in a microtask after its layout cleanup.
    // Focus only once that release has completed; keep user cancellation live until then.
    queueMicrotask(() => {
      if (cancelled || !heading.current?.isConnected || !focusIntent.consume()) return
      const headerHeight =
        document.querySelector('[data-testid="header-root"]')?.getBoundingClientRect().height || 0
      heading.current.style.scrollMarginTop = `${headerHeight + 12}px`
      heading.current.scrollIntoView?.({ block: 'start' })
      heading.current.focus({ preventScroll: true })
    })
    return () => {
      cancelled = true
    }
  }, [scope, focusIntent])

  if (!data) return null
  const showRows = isViewModeEnabled('showHoldingsRows', viewMode)
  const renderRow = (row) =>
    h(
      'li',
      { key: row.code, 'data-testid': 'holding-completion-row', 'data-code': row.code },
      h('div', null, `${row.code} ${row.name}`),
      h(CompletionDataset, { dataset: 'target', value: row.target }),
      h(CompletionDataset, { dataset: 'fundamentals', value: row.fundamentals }),
      h(
        'button',
        {
          type: 'button',
          className: 'ui-btn',
          'data-testid': 'holding-completion-open-detail',
          onClick: (event) => onOpenDetail?.(row.code, event.currentTarget),
        },
        '展開完整詳情 →'
      )
    )
  return h(
    'section',
    { 'data-testid': 'holdings-completion-details', className: 'holding-completion-details' },
    h(
      'h3',
      // eslint-disable-next-line react-hooks/refs -- ticket=881 reason=createElement forwards the callback ref without reading it
      {
        ref: (node) => {
          heading.current = node
        },
        tabIndex: -1,
        'data-testid': 'holdings-completion-heading',
      },
      '資料補齊細節'
    ),
    h(CompletionAggregates, { data }),
    data.status && h('p', { 'data-testid': 'holdings-completion-status' }, data.status),
    h(
      'button',
      {
        type: 'button',
        className: 'ui-btn',
        'data-testid': 'holdings-completion-toggle',
        'aria-expanded': expanded,
        'aria-controls': id,
        onClick: () => setExpanded((value) => !value),
      },
      expanded ? '收合補齊細節' : '展開補齊細節'
    ),
    expanded &&
      h(
        'div',
        { id },
        showRows &&
          h(
            'div',
            null,
            h('p', null, '可在個股詳情查看已保存資料與來源。'),
            h('ul', null, data.rows.map(renderRow)),
            data.unknownRows.length > 0 &&
              h(
                'div',
                null,
                h('h4', null, '狀態待確認'),
                h('ul', null, data.unknownRows.map(renderRow))
              )
          )
      )
  )
}
