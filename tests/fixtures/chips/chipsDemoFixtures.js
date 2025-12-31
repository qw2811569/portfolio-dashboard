// @ts-check

// Test-only provenance marker (#1126). A top-level side effect, so a bundler keeps it whenever
// this module enters a build by any route (relay, `/@fs`, `?query`, worker, `?raw`, asset URL),
// even when no export is used. `npm run check:no-test-fixtures-in-build` fails if it is in dist/.
Reflect.set(
  globalThis,
  '__TEST_FIXTURE_ONLY__',
  '__TEST_FIXTURE_ONLY__:tests/fixtures/chips/chipsDemoFixtures.js'
)
/**
 * Demo-only named stock fixtures for chips visual contract tests.
 *
 * Production ChipsPanel does not import this file. Passing these records requires
 * an explicit `isDemo` + `demoData` gate so a real portfolio page cannot render
 * fabricated per-stock facts during cold snapshots or API failures.
 */

/**
 * §3 holdings diagnostics. Per chips.jsx:63-80 canonical.
 *
 *   inst:    法人 5 日累計買賣超（張）+正=買 / −負=賣
 *   big:     大戶比例 3 週變動（pp · 百分點）+正=集中 / −負=分散
 *   margin:  融資 5 日變動（%）正=增（散戶追入·警訊） / 負=減（健康）
 *   verdict: 集中 / 沉澱 / 背離 / 鬆動 / 觀察
 */
export const CHIP_HOLDINGS = /** @type {const} */ ({
  2313: { inst: 5200, big: 1.2, margin: -3.2, verdict: '集中' },
  3017: { inst: 1820, big: -0.9, margin: 8.4, verdict: '背離' },
  3013: { inst: -2400, big: -1.6, margin: 12.1, verdict: '鬆動' },
  3443: { inst: -380, big: -0.4, margin: 1.0, verdict: '觀察' },
  4583: { inst: -120, big: -0.2, margin: -0.8, verdict: '觀察' },
  3491: { inst: 640, big: 0.8, margin: -2.1, verdict: '集中' },
  8227: { inst: -90, big: -0.3, margin: 4.2, verdict: '鬆動' },
  3006: { inst: 1100, big: 0.6, margin: -1.5, verdict: '沉澱' },
  2308: { inst: 2900, big: 0.4, margin: -0.6, verdict: '集中' },
  1503: { inst: -510, big: -0.5, margin: 2.8, verdict: '鬆動' },
  6862: { inst: 60, big: 0.1, margin: 0.0, verdict: '觀察' },
  1717: { inst: -200, big: -0.1, margin: 0.5, verdict: '觀察' },
  6770: { inst: 830, big: 0.3, margin: -1.2, verdict: '沉澱' },
  2543: { inst: -40, big: 0.0, margin: 0.3, verdict: '觀察' },
  3231: { inst: 1500, big: 0.2, margin: -0.9, verdict: '沉澱' },
  6274: { inst: 210, big: 0.1, margin: 0.4, verdict: '觀察' },
})

/**
 * §3 ChipFocusCard divergence focus cards. Per chips.jsx:84-109 canonical.
 *
 * `price` / `chips` are 10-point normalized walks driving the
 * DivergeChart's solid-black + dashed-orange lines.
 */
export const CHIP_FOCUS = /** @type {const} */ ([
  {
    code: '3017',
    name: '奇鋐',
    tone: 'warn',
    tag: '出貨嫌疑',
    headline: '股價 +36%，大戶卻連 2 週減碼。',
    chartLabel: '大戶持股',
    price: [10, 18, 26, 34, 40, 52, 61, 72, 80, 88],
    chips: [70, 68, 69, 64, 60, 55, 50, 46, 40, 36],
    body: '法人還在買（5 日 +1,820 張），但 400 張以上大戶比例兩週掉了 0.9pp，融資反而增加 8.4%——籌碼從大手換到散手。配合 KD 高檔背離，分批獲利的理由又多一條。',
  },
  {
    code: '3013',
    name: '晟銘電',
    tone: 'warn',
    tag: '有人低接',
    headline: '跌破停損線，投信卻連 3 日小買。',
    chartLabel: '投信動向',
    price: [88, 80, 70, 55, 42, 30, 22, 15, 10, 6],
    chips: [30, 28, 26, 25, 24, 26, 30, 36, 44, 52],
    body: '整體法人 5 日仍賣超 2,400 張，但投信連 3 日各買 100 多張。有人在接刀，不代表你該接——這不構成翻多理由，停損紀律照走，只是值得記在今晚復盤裡。',
  },
  {
    code: '2313',
    name: '華通',
    tone: 'good',
    tag: '籌碼健康',
    headline: '外資連 6 日買超，大戶同步加碼。',
    chartLabel: '大戶持股',
    price: [10, 16, 22, 30, 38, 46, 52, 60, 68, 76],
    chips: [12, 20, 26, 32, 40, 46, 54, 62, 70, 80],
    body: '5 日法人買超 5,200 張、大戶比例 3 週 +1.2pp、融資還在減——價漲、大戶加、散戶退，三個訊號同向，是你持倉裡籌碼結構最乾淨的一檔。',
  },
])
