// @ts-check

// Test-only provenance marker (#1126). A top-level side effect, so a bundler keeps it whenever
// this module enters a build by any route (relay, `/@fs`, `?query`, worker, `?raw`, asset URL),
// even when no export is used. `npm run check:no-test-fixtures-in-build` fails if it is in dist/.
Reflect.set(
  globalThis,
  '__TEST_FIXTURE_ONLY__',
  '__TEST_FIXTURE_ONLY__:tests/fixtures/chips/chipsMockData.js'
)

/**
 * Mock data for the chips (籌碼) page · v2 redesign.
 *
 * Shape mirrors `.tmp/chips-design-v2/untitled/project/v2/chips.jsx`
 * (canonical) per CHIPS-PAGE-DESIGN-LOCK §「契約 1-7」.
 *
 * v2 changes vs v1:
 *   - §1 single CHIP_FLOW array (no more CHIP_FLOW_IN / CHIP_FLOW_OUT
 *     2-list split — chart is one diverging spine).
 *   - §2 CHIP_RADAR adds `trend[]` + `trendLabel` + `stats[4]` so the
 *     MiniCols histogram + 4 stat rows render.
 */

/**
 * §1 資金光譜 — single source list for the diverging-bar spine.
 * `held: true` adds the 6px orange dot before the sector label.
 *
 * Per chips.jsx:8-17 canonical.
 */
export const CHIP_FLOW = /** @type {const} */ ([
  { sector: '散熱', amt: 86, held: true },
  { sector: '重電', amt: 54, held: true },
  { sector: '記憶體', amt: 41, held: true },
  { sector: 'CCL / PCB', amt: 28, held: true },
  { sector: '食品', amt: -9, held: false },
  { sector: '光學', amt: -22, held: false },
  { sector: '航運', amt: -38, held: false },
  { sector: '金融', amt: -47, held: false },
])

/**
 * §2 ChipRadarCard records. Per chips.jsx:20-60 canonical.
 *
 * trend[] = N data points for the MiniCols histogram (last column gets
 * solid cta emphasis; negative columns get the hatched stripe).
 * stats[] = exactly 4 {k, v} pairs for the agate-style rows.
 */
export const CHIP_RADAR = /** @type {const} */ ([
  {
    code: '3324',
    name: '雙鴻',
    industry: '散熱',
    headline: '投信連 8 日買超，股價只動了 2.1%。',
    trendLabel: '投信日買超（張）· 近 8 日',
    trend: [380, 420, 510, 460, 580, 620, 640, 750],
    stats: [
      { k: '投信連買', v: '8 日' },
      { k: '累計買超', v: '+4,360 張' },
      { k: '大戶 3 週', v: '+1.8pp' },
      { k: '量能 vs 月均', v: '−32%' },
    ],
    relation: '與你的奇鋐（3017）同族群——錢還在往散熱流。',
  },
  {
    code: '1519',
    name: '華城',
    industry: '重電',
    headline: '外資回頭，融資卻在退場。',
    trendLabel: '外資日買賣超（張）· 近 7 日',
    trend: [-310, -160, -90, 210, 470, 620, 850],
    stats: [
      { k: '外資連買', v: '4 日' },
      { k: '累計買超', v: '+2,150 張' },
      { k: '融資 5 日', v: '−6.8%' },
      { k: '大戶 3 週', v: '+0.9pp' },
    ],
    relation: '與你的士電（1503）同族群——士電被賣、華城被買，留意族群內換股。',
  },
  {
    code: '2368',
    name: '金像電',
    industry: 'CCL / PCB',
    headline: '橫盤 4 週，400 張大戶悄悄加了 2.3pp。',
    trendLabel: '大戶比例週增（pp）· 近 5 週',
    trend: [-0.2, 0.3, 0.4, 0.7, 0.9],
    stats: [
      { k: '大戶比例', v: '4 週連升' },
      { k: '法人 5 日', v: '+890 張' },
      { k: '股價區間', v: '±3% 內' },
      { k: '量能', v: '持平' },
    ],
    relation: '與你的台燿（6274）、華通（2313）同供應鏈。',
  },
])

/**
 * §1 ink-hero verdict box copy. Per chips.jsx:335-355 canonical.
 */
export const CHIP_WEEKLY_VERDICT = /** @type {const} */ ({
  highlight: '主流還沒換邊',
  remainder: '，錢還在你的場子裡。',
  // G6 (dogfood F10): DEMO/design-reference ONLY. This body makes specific, falsifiable claims
  // about the user's real holdings, so production fallback must NOT render it (it uses the
  // neutral CHIPS_HERO_FALLBACK_BODY instead). Only live heldHero derives a real portfolio body.
  body: '你的四大持倉族群本週都在資金流入側。被賣最重的金融、航運你都沒有部位——這週的輪動跟你無關。',
  statNumerator: 4,
  statDenominator: 4,
  statCaption: '持倉族群在流入側',
})
