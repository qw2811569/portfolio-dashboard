// @ts-check
/**
 * Clock witness：`runPodcastCron` 的 `opts.now` 是這次 run 的**權威時鐘**，
 * 新聞的 7 日窗必須跟著它，不得自己去讀 `Date.now()`。
 *
 * 為什麼要另開一支而不是加在 routing witness 裡：那支把整個 enricher mock 掉了
 * （它要注入任意脈絡字串），所以看不到時鐘有沒有流到底。這支反過來——
 * **不 mock enricher，只 mock store**，讓真的 `buildContext → fetchNewsContext →
 * selectRelevantNews` 跑完，時鐘就變成可觀測的。
 *
 * Codex R9 的 survivor 就是這個缺口：把 `{ now: now.getTime() }` 改成 `{ now: Date.now() }`，
 * gate 的語法檢查照過（形狀仍是 `{ now:`）、60/60 測試照綠。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFile, writeFile, rm, mkdtemp, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

// logical run date：2026-06-01。新聞落在它前兩天。
// 真實執行時間一定遠晚於此，所以「讀 Date.now()」的版本會把這筆判成窗外。
const RUN_NOW = new Date('2026-06-01T08:40:00Z')
const DAY = 24 * 60 * 60 * 1000
// 貼著 7 日窗的下緣（窗內 1 小時）。時鐘只要偏 1 天，這筆就掉出窗外——
// 用「兩天前」那種寬鬆的日期，`now + 1 天` 的 mutant 會活著（Codex R10 的 survivor）。
const NEWS_AT = new Date(RUN_NOW.getTime() - 7 * DAY + 60 * 60 * 1000).toISOString()
// 遠在窗外，用來確認計數是精確的 1 而不是「有就好」。
const OLD_AT = new Date(RUN_NOW.getTime() - 30 * DAY).toISOString()

const readNewsFeedMock = vi.fn()
vi.mock('../../api/_lib/news-feed-store.js', () => ({
  readNewsFeed: (...args) => readNewsFeedMock(...args),
}))
// target 也要可控：全程 null 的話，`ctx.target.hasTargets` 這條分支永遠走不到
// （Codex R18 就是從那裡早退穿過去的）。
const targetSnapshotMock = vi.fn(async () => null)
vi.mock('../../api/_lib/target-prices-store.js', () => ({
  readTargetPriceSnapshot: (...args) => targetSnapshotMock(...args),
}))

const { runPodcastCron } = await import('../../scripts/podcast-cron.mjs')

const fetchSnapshot = async (code) => ({
  fields: {
    price: 150 + Number(String(code).slice(-2)),
    foreign_net_shares: 1_000_000,
    per: 15,
    rev_yoy_pct: 20,
  },
  sources: ['FinMind', 'Shioaji'],
  rateLimited: [],
  failed: [],
})

/** @type {string[]} */
const tmpRoots = []
afterEach(async () => {
  while (tmpRoots.length) {
    const dir = tmpRoots.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

async function rosterCodes() {
  const raw = await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
  return raw
    .split('\n')
    .filter((l) => /^\|\s*\d+\s*\|\s*\d{4,5}\s*\|/.test(l))
    .map((l) => l.split('|')[2].trim())
}

async function runWithNews(publishedAt) {
  const codes = await rosterCodes()
  expect(codes.length).toBeGreaterThan(0)
  readNewsFeedMock.mockResolvedValue({
    items: codes.flatMap((code) => [
      {
        title: `${code} 窗內新聞`,
        publishedAt,
        relatedStocks: [{ code }],
        description: '中性描述',
      },
      // 永遠在窗外的那一筆：讓斷言可以要求**精確 1 則**，而不是「有出現就算」。
      {
        title: `${code} 窗外舊聞`,
        publishedAt: OLD_AT,
        relatedStocks: [{ code }],
        description: '中性描述',
      },
    ]),
  })

  const tmp = await mkdtemp(path.join(tmpdir(), 'ctx-clock-'))
  tmpRoots.push(tmp)
  const outputRoot = path.join(tmp, 'docs/podcast')
  const healthPath = path.join(tmp, 'health/podcast-cron-latest.json')
  await mkdir(path.dirname(healthPath), { recursive: true })
  const universePath = path.join(tmp, 'tracking-universe.md')
  await writeFile(
    universePath,
    await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
  )

  await runPodcastCron({
    now: RUN_NOW,
    envMode: 'V1',
    outputRoot,
    healthPath,
    universePath,
    renderDashboard: false,
    notify: false,
    fetchSnapshot,
  })
  return readFile(path.join(outputRoot, '2026-06-01', 'research-notes.md'), 'utf8')
}

/** 跑一次並收回**所有**產出物（給 differential oracle 用）。 */
async function runWithItems(items) {
  readNewsFeedMock.mockResolvedValue({ items })
  const tmp = await mkdtemp(path.join(tmpdir(), 'ctx-raw-'))
  tmpRoots.push(tmp)
  const outputRoot = path.join(tmp, 'docs/podcast')
  const healthPath = path.join(tmp, 'health/podcast-cron-latest.json')
  await mkdir(path.dirname(healthPath), { recursive: true })
  const universePath = path.join(tmp, 'tracking-universe.md')
  await writeFile(
    universePath,
    await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
  )
  const result = await runPodcastCron({
    now: RUN_NOW,
    envMode: 'V1',
    outputRoot,
    healthPath,
    universePath,
    renderDashboard: false,
    notify: false,
    fetchSnapshot,
  })
  const day = path.join(outputRoot, '2026-06-01')
  const read = (f) => readFile(path.join(day, f), 'utf8')
  return {
    result,
    health: JSON.parse(await readFile(healthPath, 'utf8')),
    tradeDecision: await read('trade-decision.md'),
    draft: await read('draft.md'),
    runLog: await read('run.log.jsonl'),
  }
}

describe('the run clock reaches the news window', () => {
  beforeEach(() => {
    readNewsFeedMock.mockReset()
  })

  it('news dated near the logical run date lands inside the 7-day window', async () => {
    const notes = await runWithNews(NEWS_AT)
    // **精確 1 則**：窗內那筆貼著下緣 +1h，窗外那筆在 30 天前。
    // 時鐘若退化成 Date.now()、或偏移 ±1 天，這個數字就不會是 1。
    expect(notes).toContain('近 7 日新聞 1 則')
  }, 120_000)

  it('news dated long before the logical run date stays outside the window', async () => {
    const notes = await runWithNews('2026-01-01T00:00:00Z')
    expect(notes).not.toContain('近 7 日新聞')
    expect(notes).toContain('脈絡(佐證·不影響決策): —')
  }, 120_000)

  it('pins the run clock to the millisecond via the window edge', async () => {
    // 正好落在下緣：時鐘精確時留下（`ts >= cutoffMs`）。
    // 時鐘只要偏 +1ms，cutoff 就往後移，這筆掉出去 → 不會是 1 則。
    const onEdge = new Date(RUN_NOW.getTime() - 7 * DAY).toISOString()
    expect(await runWithNews(onEdge)).toContain('近 7 日新聞 1 則')

    // 下緣再往前 1ms：時鐘精確時必須排除。時鐘若偏 −1ms 就會誤留。
    const justOutside = new Date(RUN_NOW.getTime() - 7 * DAY - 1).toISOString()
    expect(await runWithNews(justOutside)).not.toContain('近 7 日新聞')
  }, 180_000)

  it('an item one hour past the window edge is excluded (clock must be exact)', async () => {
    // 下緣再往前一小時。時鐘正確時它在窗外 → 完全沒有新聞行。
    const justOutside = new Date(RUN_NOW.getTime() - 7 * DAY - 60 * 60 * 1000).toISOString()
    const notes = await runWithNews(justOutside)
    expect(notes).not.toContain('近 7 日新聞')
  }, 120_000)
})

describe('raw context differential: every output except the evidence line is invariant', () => {
  beforeEach(() => {
    readNewsFeedMock.mockReset()
  })

  it('varying the real news shape changes nothing but the evidence line', async () => {
    // Codex R16 的 R37：witness 只 mock 最終摘要，raw ctx 是 stub，
    // 所以 `ctx.news?.bearish === 3` 這種 mutant 完全碰不到。這支不 mock enricher——
    // 餵真的新聞資料進 store，讓真的 buildContext 產生真的 ctx。
    //
    // oracle 也從「只比 health」擴到**所有產出物**：health / trade-decision.md /
    // draft.md / run.log.jsonl / runPodcastCron 的回傳值。
    const codes = await rosterCodes()
    const at = new Date(RUN_NOW.getTime() - 24 * 60 * 60 * 1000).toISOString()
    // 三個維度都要動：只給多／空兩種，`ctx.news.neutral === 2` 的 mutant 永遠不會被觸發
    // （Codex R17 就是從 neutral 這個維度穿過去的）。
    const shape = (bull, bear, neutral) =>
      codes.flatMap((code) => [
        ...Array.from({ length: bull }, (_, i) => ({
          title: `${code} 多 ${i}`,
          publishedAt: at,
          relatedStocks: [{ code }],
          description: '單周股價大漲',
        })),
        ...Array.from({ length: bear }, (_, i) => ({
          title: `${code} 空 ${i}`,
          publishedAt: at,
          relatedStocks: [{ code }],
          description: '單周股價大跌',
        })),
        ...Array.from({ length: neutral }, (_, i) => ({
          title: `${code} 中 ${i}`,
          publishedAt: at,
          relatedStocks: [{ code }],
          description: '法說會將於下週舉行',
        })),
      ])

    const norm = (o) =>
      JSON.stringify(o, (key, value) =>
        key === 'duration_s' || key === 'durationMs' ? 0 : value
      ).replace(/"duration_s":[0-9.]+/g, '"duration_s":0')
    const stripLog = (t) => t.replace(/"duration_s":[0-9.]+/g, '"duration_s":0')

    const baseline = await runWithItems([])
    for (const [bull, bear, neutral] of [
      [0, 0, 0],
      [3, 0, 0],
      [0, 3, 0],
      [1, 3, 0],
      [2, 1, 0],
      [5, 5, 0],
      [0, 0, 2],
      [1, 1, 2],
      [0, 0, 3],
      [2, 2, 2],
    ]) {
      const got = await runWithItems(shape(bull, bear, neutral))
      const label = `${bull}+/${bear}-/${neutral}n`
      expect(norm(got.health) === norm(baseline.health), `${label} 改了 health`).toBe(true)
      expect(got.tradeDecision === baseline.tradeDecision, `${label} 改了 trade-decision.md`).toBe(
        true
      )
      expect(got.draft === baseline.draft, `${label} 改了 draft.md`).toBe(true)
      expect(stripLog(got.runLog) === stripLog(baseline.runLog), `${label} 改了 run.log`).toBe(true)
      // 回傳值裡有 wall-clock 欄位（durationMs / finishedAt 之類），只比語意欄位。
      const semantic = (r) => ({ level: r.level, status: r.status, trustworthy: r.trustworthy })
      expect(
        JSON.stringify(semantic(got.result)) === JSON.stringify(semantic(baseline.result)),
        `${label} 改了回傳的 level/status/trustworthy`
      ).toBe(true)
    }
  }, 300_000)
})

describe('real-helper sidecar binding (no enricher mock)', () => {
  beforeEach(() => {
    readNewsFeedMock.mockReset()
    targetSnapshotMock.mockReset()
    // 有分析師目標價 → `ctx.target.hasTargets === true`，那條分支才會被走到。
    targetSnapshotMock.mockImplementation(async (code) => {
      const firm = 'A'
      const target = 500
      const date = '2026-05-30'
      const sourceUrl = `https://reports.example/${code}/original`
      return {
        code,
        targets: {
          reports: [
            {
              firm,
              target,
              date,
              sourceUrl,
              provenance: {
                evidenceKind: 'owner-attested',
                ingestionChannel: 'owner-form',
                attestedBy: 'owner',
                attestationId: `clock-${code}`,
                binding: { code, firm, target, reportDate: date, source: sourceUrl },
              },
            },
          ],
          aggregate: null,
          coverageState: 'firm-reports',
        },
      }
    })
  })

  it('each stock gets the summary computed from its own news', async () => {
    // routing witness 把 helper 整支 mock 掉，所以驗不到**真的** helper 的 key 綁定。
    // 這支用真的 helper：第 i 檔給 i 則新聞，產出物就該印 `近 7 日新聞 i 則`。
    const codes = await rosterCodes()
    const at = new Date(RUN_NOW.getTime() - 24 * 60 * 60 * 1000).toISOString()
    // 每檔的**則數與語氣**都不同：第 i 檔給 i+1 則偏空新聞。
    // 這樣「依 raw ctx 的 bearish 數提早中止」那種 mutant 會讓後面的股票整個掉成 `—`。
    // 第 i 檔：i+1 則偏空 **加上 2 則中性**。
    // 中性那兩則讓 `ctx.news.neutral === 2` 這條路徑真的被走到（Codex R17 的 survivor）。
    const items = codes.flatMap((code, i) => [
      ...Array.from({ length: i + 1 }, (_, k) => ({
        title: `${code} 空 ${k}`,
        publishedAt: at,
        relatedStocks: [{ code }],
        description: '單周股價大跌',
      })),
      ...Array.from({ length: 2 }, (_, k) => ({
        title: `${code} 中 ${k}`,
        publishedAt: at,
        relatedStocks: [{ code }],
        description: '法說會將於下週舉行',
      })),
    ])
    readNewsFeedMock.mockResolvedValue({ items })

    const tmp = await mkdtemp(path.join(tmpdir(), 'ctx-bind-real-'))
    tmpRoots.push(tmp)
    const outputRoot = path.join(tmp, 'docs/podcast')
    const healthPath = path.join(tmp, 'health/podcast-cron-latest.json')
    await mkdir(path.dirname(healthPath), { recursive: true })
    const universePath = path.join(tmp, 'tracking-universe.md')
    await writeFile(
      universePath,
      await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    )
    await runPodcastCron({
      now: RUN_NOW,
      envMode: 'V1',
      outputRoot,
      healthPath,
      universePath,
      renderDashboard: false,
      notify: false,
      fetchSnapshot,
    })
    const notes = await readFile(path.join(outputRoot, '2026-06-01', 'research-notes.md'), 'utf8')
    codes.forEach((code, i) => {
      const section = (notes.split(`### ${code} `)[1] ?? '').split('\n###')[0]
      expect(section, `${code} 區段抓不到`).toBeTruthy()
      expect(section, `${code} 應該是 ${i + 3} 則`).toContain(
        `近 7 日新聞 ${i + 3} 則 (偏空: 0+/${i + 1}-)`
      )
      // target 也必須逐檔出現——這條讓 `ctx.target.hasTargets` 的早退看得見。
      // Runner intentionally has no price as-of: identity is checked by its sidecar tuple
      // and by the two-code dated-price enricher witness, not a fabricated distance here.
      expect(section, `${code} 的目標來源必須逐檔綁定`).toContain(
        '分析師目標中位 500（現價日期未確認，不計算距離） · 含本人登錄 1 家'
      )
      expect(section).not.toMatch(/分析師目標中位 \d+ \([+-]?\d+%\)/)
      expect(section).not.toContain('目標價：報告日期不明，僅供參考，不計算距離')
      expect(section, `${code} 的脈絡不該掉成 —`).not.toContain('脈絡(佐證·不影響決策): —')
    })
  }, 180_000)
})
