// @ts-check
import { createElement as h } from 'react'
import { AsOfLabel } from './AsOfLabel.jsx'

const FAILURE_LEAD = {
  'quota-exceeded': 'FinMind 本輪查詢額度已用盡。',
  'api-timeout': 'FinMind 本輪查詢逾時。',
  'schema-error': 'FinMind 本輪回傳資料格式異常。',
}

// Outside dismissible/collapsible notifications: the selected data and the
// failed attempt remain visible together even after the notification closes.
export function FinmindFailureRows({ rows = [], aggregateOnly = false }) {
  return rows.map(({ code, dataset, label, reason, history }) =>
    h(
      'div',
      {
        key: `${code}:${dataset}`,
        'data-testid': 'finmind-degraded-row',
        'data-code': aggregateOnly ? undefined : code,
        'data-dataset': dataset,
        'data-source-date': history?.sourceDate || undefined,
        style: { overflowWrap: 'anywhere', marginBottom: 8 },
      },
      h('div', null, aggregateOnly ? label : `${code} · ${label}`),
      history && !aggregateOnly
        ? h('div', { 'data-testid': 'finmind-history-values' }, history.values.join(' · '))
        : null,
      h(
        'div',
        { 'data-testid': 'finmind-degraded-message' },
        FAILURE_LEAD[reason],
        history
          ? [
              '沿用已保存資料。',
              history.sourceDate
                ? h(AsOfLabel, {
                    key: 'asof',
                    resolvedTradingDay: history.sourceDate,
                    isFallback: false,
                  })
                : '來源日期未知',
              '。本輪未取得資料。',
            ]
          : '本機沒有可用歷史資料，本輪未取得資料。'
      )
    )
  )
}

/** PD-8: FinMind's scheduled window, stated as a fact (no "will be filled later" promise). */
export const FINMIND_MAINTENANCE_LEAD = 'FinMind 維護中（每週日 00:00–07:00）。'

// PD-8: neutral rows for datasets whose current request met FinMind's scheduled maintenance. Same per
// code × dataset scope, value and source-date rules as the failure rows; a separate testid so a reader can
// never confuse maintenance with a failed request, and nothing here feeds the accuracy gates.
export function FinmindMaintenanceRows({ rows = [], aggregateOnly = false }) {
  return rows.map(({ code, dataset, label, history }) =>
    h(
      'div',
      {
        key: `maintenance:${code}:${dataset}`,
        'data-testid': 'finmind-maintenance-row',
        'data-code': aggregateOnly ? undefined : code,
        'data-dataset': dataset,
        'data-source-date': history?.sourceDate || undefined,
        style: { overflowWrap: 'anywhere', marginBottom: 8 },
      },
      h('div', null, aggregateOnly ? label : `${code} · ${label}`),
      history && !aggregateOnly
        ? h('div', { 'data-testid': 'finmind-history-values' }, history.values.join(' · '))
        : null,
      h(
        'div',
        { 'data-testid': 'finmind-maintenance-message' },
        FINMIND_MAINTENANCE_LEAD,
        history
          ? [
              '沿用已保存資料。',
              history.sourceDate
                ? h(AsOfLabel, {
                    key: 'asof',
                    resolvedTradingDay: history.sourceDate,
                    isFallback: false,
                  })
                : '來源日期未知',
              '。',
            ]
          : '本機沒有可用歷史資料。'
      )
    )
  )
}
