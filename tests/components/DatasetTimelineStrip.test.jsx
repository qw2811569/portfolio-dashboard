// @vitest-environment jsdom
// @ts-check
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { DatasetTimelineStrip } from '../../src/components/reports/DatasetTimelineStrip.jsx'

function buildStatus(overrides = {}) {
  const datasets = [
    {
      dataset: 'price',
      uiLabel: { 'zh-TW': '收盤價', en: 'Closing Price' },
      publishWindowTPE: { hour: 15, minute: 30 },
      applicableToday: true,
      lastWarmerSuccessAt: '2026-05-18T08:30:00.000Z', // 30 min ago at "now"
      markerReadError: false,
      statusTtlMs: 24 * 60 * 60 * 1000,
    },
    {
      dataset: 'institutional',
      uiLabel: { 'zh-TW': '三大法人', en: 'Institutional Flow' },
      publishWindowTPE: { hour: 16, minute: 30 },
      applicableToday: true,
      lastWarmerSuccessAt: null,
      markerReadError: false,
      statusTtlMs: 24 * 60 * 60 * 1000,
    },
    {
      dataset: 'margin',
      uiLabel: { 'zh-TW': '融資融券', en: 'Margin / Short' },
      publishWindowTPE: { hour: 21, minute: 0 },
      applicableToday: false,
      lastWarmerSuccessAt: null,
      markerReadError: false,
      statusTtlMs: 24 * 60 * 60 * 1000,
    },
  ]
  const byDataset = new Map(datasets.map((d) => [d.dataset, d]))
  return {
    byDataset,
    getNextBatchLabel: () => '',
    ...overrides,
  }
}

describe('DatasetTimelineStrip', () => {
  const now = () => new Date('2026-05-18T09:00:00.000Z')

  it('renders chips for each dataset in given order', () => {
    const status = buildStatus()
    render(
      <DatasetTimelineStrip
        datasetStatus={status}
        order={['price', 'institutional', 'margin']}
        nowImpl={now}
      />
    )
    const strip = screen.getByTestId('dataset-timeline-strip')
    expect(strip.querySelector('[data-dataset="price"]')).toBeTruthy()
    expect(strip.querySelector('[data-dataset="institutional"]')).toBeTruthy()
    expect(strip.querySelector('[data-dataset="margin"]')).toBeTruthy()
  })

  it('shows ready state for fresh warmer success', () => {
    const status = buildStatus()
    render(<DatasetTimelineStrip datasetStatus={status} order={['price']} nowImpl={now} />)
    const priceChip = screen
      .getByTestId('dataset-timeline-strip')
      .querySelector('[data-dataset="price"]')
    expect(priceChip).toHaveAttribute('data-state', 'ready')
  })

  it('ROOT-H: shows unknown state for an otherwise-fresh dataset when the status feed is erroring', () => {
    // `price` has a within-TTL warmer success → normally 'ready'. But when the status
    // feed itself is erroring, byDataset is the stale last-good payload and we can no
    // longer confirm freshness — the strip must not render a fresh-looking 'ready'.
    const status = buildStatus({ status: 'error' })
    render(<DatasetTimelineStrip datasetStatus={status} order={['price']} nowImpl={now} />)
    const priceChip = screen
      .getByTestId('dataset-timeline-strip')
      .querySelector('[data-dataset="price"]')
    expect(priceChip).toHaveAttribute('data-state', 'unknown')
  })

  it('shows pending state for applicable-today + no warmer success', () => {
    const status = buildStatus()
    render(<DatasetTimelineStrip datasetStatus={status} order={['institutional']} nowImpl={now} />)
    const chip = screen
      .getByTestId('dataset-timeline-strip')
      .querySelector('[data-dataset="institutional"]')
    expect(chip).toHaveAttribute('data-state', 'pending')
  })

  it('shows not-applicable state for non-applicable datasets', () => {
    const status = buildStatus()
    render(<DatasetTimelineStrip datasetStatus={status} order={['margin']} nowImpl={now} />)
    const chip = screen
      .getByTestId('dataset-timeline-strip')
      .querySelector('[data-dataset="margin"]')
    expect(chip).toHaveAttribute('data-state', 'not-applicable')
  })

  it('shows unknown state when markerReadError is true', () => {
    const status = buildStatus()
    status.byDataset.get('institutional').markerReadError = true
    render(<DatasetTimelineStrip datasetStatus={status} order={['institutional']} nowImpl={now} />)
    const chip = screen
      .getByTestId('dataset-timeline-strip')
      .querySelector('[data-dataset="institutional"]')
    expect(chip).toHaveAttribute('data-state', 'unknown')
  })

  it('shows stale state when warmer success older than TTL', () => {
    const status = buildStatus()
    status.byDataset.get('price').lastWarmerSuccessAt = '2026-05-16T08:30:00.000Z' // ~2 days ago
    status.byDataset.get('price').statusTtlMs = 60 * 60 * 1000 // 1h TTL
    render(<DatasetTimelineStrip datasetStatus={status} order={['price']} nowImpl={now} />)
    const chip = screen
      .getByTestId('dataset-timeline-strip')
      .querySelector('[data-dataset="price"]')
    expect(chip).toHaveAttribute('data-state', 'stale')
  })

  // B-RETRO-222 (full-sweep 2026-05-25): `/api/status-datasets`
  // emits `degraded: true` when cron tried recently but no data
  // flowed. The strip MUST render the dedicated `degraded` state
  // (negative tone + ⚠ glyph) so users see "warmer is unhappy"
  // distinctly from "stale" / "pending". Pre-fix `degraded` was
  // ignored, collapsing into `stale`/`pending`.
  it('B-RETRO-222: shows degraded state when status.degraded is true', () => {
    const status = buildStatus()
    status.byDataset.get('price').degraded = true
    render(<DatasetTimelineStrip datasetStatus={status} order={['price']} nowImpl={now} />)
    const chip = screen
      .getByTestId('dataset-timeline-strip')
      .querySelector('[data-dataset="price"]')
    expect(chip).toHaveAttribute('data-state', 'degraded')
  })

  it('B-RETRO-222: degraded takes precedence over fresh lastWarmerSuccessAt', () => {
    const status = buildStatus()
    // Fresh warmer success but explicit degraded flag — the flag
    // wins (cron is signaling "this batch produced nothing usable").
    status.byDataset.get('price').degraded = true
    render(<DatasetTimelineStrip datasetStatus={status} order={['price']} nowImpl={now} />)
    const chip = screen
      .getByTestId('dataset-timeline-strip')
      .querySelector('[data-dataset="price"]')
    expect(chip).toHaveAttribute('data-state', 'degraded')
  })

  // B-RETRO-222 R2 (Codex R1 finding): the accessible label map
  // must include a translated copy for `degraded`. Pre-R2 it
  // wasn't in the map, so the chip's aria-label fell back to the
  // raw enum token (`收盤價 degraded`). R2 adds `資料源卡住`.
  it('B-RETRO-222 R2: degraded chip aria-label is translated (not raw enum token)', () => {
    const status = buildStatus()
    status.byDataset.get('price').degraded = true
    render(<DatasetTimelineStrip datasetStatus={status} order={['price']} nowImpl={now} />)
    const chip = screen
      .getByTestId('dataset-timeline-strip')
      .querySelector('[data-dataset="price"]')
    const ariaLabel = chip?.getAttribute('aria-label') || ''
    expect(ariaLabel).toContain('資料源卡住')
    expect(ariaLabel).not.toContain('degraded')
  })

  it('B-RETRO-222 R2: degraded chip text contains the dedicated ⚠ glyph', () => {
    const status = buildStatus()
    status.byDataset.get('price').degraded = true
    render(<DatasetTimelineStrip datasetStatus={status} order={['price']} nowImpl={now} />)
    const chip = screen
      .getByTestId('dataset-timeline-strip')
      .querySelector('[data-dataset="price"]')
    expect(chip?.textContent).toContain('⚠')
  })

  it('B-RETRO-222 R2: non-boolean truthy degraded values do NOT trigger the branch (strict ===)', () => {
    const status = buildStatus()
    const priceStatus = /** @type {Record<string, unknown>} */ (status.byDataset.get('price'))
    priceStatus.degraded = 'true' // string, not boolean — must NOT trigger
    render(<DatasetTimelineStrip datasetStatus={status} order={['price']} nowImpl={now} />)
    const chip = screen
      .getByTestId('dataset-timeline-strip')
      .querySelector('[data-dataset="price"]')
    expect(chip).not.toHaveAttribute('data-state', 'degraded')
  })

  it('renders publish time text', () => {
    const status = buildStatus()
    render(<DatasetTimelineStrip datasetStatus={status} order={['price']} nowImpl={now} />)
    const strip = screen.getByTestId('dataset-timeline-strip')
    expect(strip.textContent).toContain('15:30')
  })

  it('honors locale for label selection', () => {
    const status = buildStatus()
    render(
      <DatasetTimelineStrip datasetStatus={status} order={['price']} locale="en" nowImpl={now} />
    )
    const strip = screen.getByTestId('dataset-timeline-strip')
    expect(strip.textContent).toContain('Closing Price')
  })

  it('renders nothing when no items match order', () => {
    const status = buildStatus()
    const { container } = render(
      <DatasetTimelineStrip datasetStatus={status} order={['unknown-dataset']} nowImpl={now} />
    )
    expect(container.querySelector('[data-testid="dataset-timeline-strip"]')).toBeNull()
  })
})
