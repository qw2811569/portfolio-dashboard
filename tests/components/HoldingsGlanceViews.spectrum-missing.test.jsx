// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SpectrumView } from '../../src/components/holdings/HoldingsGlanceViews.jsx'

afterEach(cleanup)

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const INDEX_CSS = readFileSync(path.resolve(__dirname, '../../src/index.css'), 'utf-8')

/** crude rule-body extractor: returns the `{ ... }` body for a selector substring */
function cssRuleBody(selectorSubstring) {
  const idx = INDEX_CSS.indexOf(selectorSubstring)
  if (idx === -1) return ''
  const open = INDEX_CSS.indexOf('{', idx)
  const close = INDEX_CSS.indexOf('}', open)
  return INDEX_CSS.slice(open + 1, close)
}

// ROOT-A (null-as-zero): SpectrumView is the DEFAULT holdings glance view. A
// holding whose quote the feed missed (e.g. an OTC stock the cron didn't price)
// has metric.pct/pnl = null. Before the fix, getMetricPct/Pnl coerced null to 0
// and the bar rendered "+0.0% ↑賺" on the break-even line — a fabricated flat-but-
// profitable position. The sibling AgateRow already showed "—"; this locks Spectrum
// to the same honest contract.
describe('HoldingsGlanceViews · SpectrumView — missing metric is "—", not +0.0% ↑賺', () => {
  const rows = [
    { code: '6488', name: '環球晶', metric: { pct: null, pnl: null }, marketValue: 1000 },
    { code: '2330', name: '台積電', metric: { pct: 1.5, pnl: 5000 }, marketValue: 2000 },
  ]

  it('marks a null-metric holding as data-missing and shows — in its callout', () => {
    render(<SpectrumView rows={rows} metricMode="today" />)
    const missing = screen.getByTestId('holdings-glance-spectrum-bar-6488')
    expect(missing.getAttribute('data-missing')).toBe('true')
    // its callout must NOT fabricate a profit
    expect(within(missing).queryByText(/↑賺/)).toBeNull()
    expect(within(missing).queryByText(/\+0\.0?%/)).toBeNull()
    expect(within(missing).getByText('—')).toBeTruthy()
  })

  it('still renders a real metric normally (no false data-missing)', () => {
    render(<SpectrumView rows={rows} metricMode="today" />)
    const real = screen.getByTestId('holdings-glance-spectrum-bar-2330')
    expect(real.getAttribute('data-missing')).toBeNull()
    expect(within(real).getByText(/↑賺/)).toBeTruthy()
  })

  // data-missing must be a REAL visual treatment, not a dead test hook (Codex #596):
  // the dot is a hollow dashed ring (no fill), distinct from a solid break-even dot.
  it('has a CSS rule making the missing dot hollow/dashed (data-missing is not a dead hook)', () => {
    const body = cssRuleBody("[data-missing='true'] .holdings-glance-spectrum-dot")
    expect(body).toContain('transparent')
    expect(body).toContain('dashed')
  })

  it('G3: renders pct without 0.0% 打平 when pct is present and pnl is missing', () => {
    render(
      <SpectrumView
        rows={[
          { code: '2330', name: '台積電', metric: { pct: 2.4, pnl: null }, marketValue: 2000 },
          { code: '2317', name: '鴻海', metric: { pct: -1.5, pnl: '—' }, marketValue: 1500 },
        ]}
        metricMode="today"
      />
    )
    const bar2330 = screen.getByTestId('holdings-glance-spectrum-bar-2330')
    const bar2317 = screen.getByTestId('holdings-glance-spectrum-bar-2317')
    expect(bar2330.querySelector('.holdings-glance-spectrum-callout-pct')?.textContent).toBe(
      '+2.4%'
    )
    expect(bar2317.querySelector('.holdings-glance-spectrum-callout-pct')?.textContent).toBe(
      '-1.5%'
    )
    expect(bar2330.textContent || '').not.toContain('打平')
    expect(bar2317.textContent || '').not.toContain('打平')
  })
})
