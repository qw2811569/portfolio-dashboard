// @ts-check
// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { makePodcastTestRoot } from '../helpers/podcast-test-paths.mjs'
import { renderTradeDecision } from '../../scripts/podcast-cron.mjs'
import { discloseLegacyValuationBand } from '../../scripts/lib/podcast-valuation-disclosure.mjs'
import { parseTradeDecisionMd, renderDashboard } from '../../scripts/render-podcast-dashboard.mjs'

// Independent literals from #1409 §11; never derive expected copy from producer constants.
const HEADER = '估值帶（舊口徑，非 STANDARD-v1）'
const MARKER = '舊口徑，非 STANDARD-v1'
const LEGEND =
  '估值帶是舊口徑（近 3 年、25／75 分位），不是 STANDARD-v1 站牌，不能當站牌引用或口播。'

function fixture() {
  return {
    podcastDate: '2026-10-14',
    mode: 'V2',
    runId: 'fixture',
    attemptId: 'fixture-a01',
    level: 'L0',
    tradeDecisions: [
      {
        code: 'FIXTURE',
        name: '離線測試',
        primary_label: 'fixture',
        status: '主攻',
        signal_score: 82,
        scoreValue: 82,
        trade_action: { primary: '加碼', rationale: 'fixture-reason' },
        // Synthetic band using STD anchor numbers; no live market input.
        valuation: { low: 14.842, high: 18.91, position: 'fair', metric: 'PE', percentile: 50 },
      },
    ],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function offlineRender(markdown, decisionRows = []) {
  const root = makePodcastTestRoot()
  const day = '2026-10-14'
  const podcastDir = path.join(root, 'podcast')
  const dayDir = path.join(podcastDir, day)
  const healthPath = path.join(root, 'health.json')
  const outputPath = path.join(root, 'dashboard/index.html')
  await mkdir(dayDir, { recursive: true })
  await writeFile(path.join(dayDir, 'trade-decision.md'), markdown)
  await writeFile(healthPath, JSON.stringify({ level: 'L0', decision_rows: decisionRows }))
  const network = vi.fn(() => {
    throw new Error('offline witness must not fetch')
  })
  vi.stubGlobal('fetch', network)
  vi.stubEnv('PODCAST_DASHBOARD_PUBLISH_PATH', '')
  const result = await renderDashboard({
    podcastDir,
    healthPath,
    outputPath,
    vmDefaultDir: path.join(root, 'absent-publish-dir'),
    now: new Date('2026-10-14T08:00:00Z'),
  })
  expect(network).not.toHaveBeenCalled()
  expect(result.decisionCount).toBe(1)
  expect(result.publishedTo).toBeNull()
  const html = await readFile(outputPath, 'utf8')
  const dom = new JSDOM(html)
  return { html, document: dom.window.document }
}

describe('PR-T legacy valuation disclosure: real producer → parser → renderer (offline)', () => {
  it('is idempotent for a full marker and leaves an absent band absent', () => {
    expect(discloseLegacyValuationBand('')).toBe('')
    expect(discloseLegacyValuationBand('—')).toBe('—')
    const band = discloseLegacyValuationBand('FIXTURE-BAND')
    expect(band).toBe(`FIXTURE-BAND（${MARKER}）`)
    expect(discloseLegacyValuationBand(band)).toBe(band)
  })

  it('parser retains the producer valuation column and rationale with the new header', () => {
    const [row] = parseTradeDecisionMd(renderTradeDecision(fixture()))
    expect(row.valuation_band).toBe(`🟡 合理｜合理價 15–19｜本益比·近3年中段（${MARKER}）`)
    expect(row.rationale).toBe('fixture-reason')
    expect(row.signal_score).toBe(82)
    expect(row.action).toBe('加碼')
  })

  it('keeps the header prefix, band and decision fields while marking the original cell', () => {
    const ctx = fixture()
    const before = structuredClone(ctx)
    const markdown = renderTradeDecision(ctx)
    expect(markdown).toContain(`| ${HEADER} | 理由 |`)
    expect(markdown).toContain(LEGEND)
    const [row] = parseTradeDecisionMd(markdown)
    expect(row.valuation_band).toContain(MARKER)
    expect(row.valuation_band?.replace(`（${MARKER}）`, '')).toBe(
      '🟡 合理｜合理價 15–19｜本益比·近3年中段'
    )
    expect(row).toMatchObject({ signal_score: 82, action: '加碼', rationale: 'fixture-reason' })
    expect(ctx).toEqual(before)
  })

  it('renders visible disclosure in both cell and legend, without hiding or dropping the column', async () => {
    const { document } = await offlineRender(renderTradeDecision(fixture()))
    const chip = document.querySelector('#stock-FIXTURE .micro-pill.wide')
    const legend = document.querySelector('.valuation-legend')
    expect(chip?.textContent).toContain(MARKER)
    expect(chip?.textContent).toContain('合理價 15–19｜本益比·近3年中段')
    expect(chip?.textContent?.split(MARKER)).toHaveLength(2)
    expect(chip?.getAttribute('title')).toBe(
      parseTradeDecisionMd(renderTradeDecision(fixture()))[0].valuation_band
    )
    expect(chip?.querySelector('.dot.y')).not.toBeNull()
    expect(legend?.textContent).toBe(LEGEND)
    expect(chip?.closest('[hidden], [aria-hidden="true"]') === null).toBe(true)
    expect(legend?.closest('[hidden], [aria-hidden="true"]') === null).toBe(true)
  })

  it('marks an unlabelled band supplied by the health artifact without changing that input', async () => {
    const healthRows = [{ code: 'FIXTURE', valuation_band: '🟡 合理｜FIXTURE-BAND' }]
    const before = structuredClone(healthRows)
    const { document } = await offlineRender(renderTradeDecision(fixture()), healthRows)
    expect(document.querySelector('#stock-FIXTURE .micro-pill.wide')?.textContent).toBe(
      `合理｜FIXTURE-BAND（${MARKER}）`
    )
    expect(document.querySelector('#stock-FIXTURE .micro-pill.wide')?.getAttribute('title')).toBe(
      `🟡 合理｜FIXTURE-BAND（${MARKER}）`
    )
    expect(document.querySelector('.valuation-legend')?.textContent).toBe(LEGEND)
    expect(healthRows).toEqual(before)
  })

  it('leaves missing valuation unmarked and preserves legacy-header parser compatibility', async () => {
    const ctx = fixture()
    delete ctx.tradeDecisions[0].valuation
    const markdown = renderTradeDecision(ctx)
    expect(parseTradeDecisionMd(markdown)[0].valuation_band).toBe('—')
    const legacy = markdown.replace(HEADER, '估值帶(貴便宜·合理價·尺)')
    expect(parseTradeDecisionMd(legacy)).toEqual(parseTradeDecisionMd(markdown))
    const { document } = await offlineRender(legacy)
    const chip = document.querySelector('#stock-FIXTURE .micro-pill.wide')
    expect(chip?.textContent).toBe('—')
    expect(chip?.getAttribute('title')).toBe('—')
  })
})
