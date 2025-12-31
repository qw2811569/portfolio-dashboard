// @ts-check
/**
 * Cron-level witness：脈絡摘要是**佐證**，永遠不得進入 `triggers_matched`。
 *
 * 為什麼要跑真的 `runPodcastCron`（Codex R4 Standards #2 / R5 #1）：
 * enricher 的單元測試全在同一個模組內 mock store，證明不了產出物長什麼樣；
 * 手造 row 又可能造出 production 到不了的形狀——R4 我用了 5 條 triggers 的 fixture，
 * 但 `scripts/podcast-cron.mjs` 只組 3 條（估值／成長／籌碼），Codex R5 枚舉 4,040 組
 * 狀態×分數×PASS 證明「加一條 context PASS」在真 production 下 flip action **0 次**。
 *
 * 所以真正的傷害不是「決策會翻」，是**印給使用者的數字被污染**：
 * `decideTradeAction` 的 rationale 原樣輸出 `${passCount}/${totalTriggers} triggers PASS`。
 *
 * 而且只斷言「分母沒變」還不夠（Codex R6 Standards #2）：把脈絡**取代掉**一條同狀態的
 * 既有 trigger，分母、rationale、action 都不會變。所以這支直接斷言
 * **`triggers_matched` 本身**——長度、三條 condition 的字首、以及不含「脈絡」。
 *
 * 隔離（Codex R6 Standards #1 / Spec #2）：`healthPath`、`universePath`、`outputRoot` 全部走 temp，
 * `renderDashboard: false`。production 那行註解本來就寫著 healthPath 可注入是為了
 * 「a test run does not overwrite the live health artifact」——R5 那版我沒傳，真的把
 * `.tmp/server-health/podcast-cron-latest.json` 覆蓋成測試資料。
 */
import { describe, it, expect, vi, afterEach, afterAll, beforeAll } from 'vitest'
import { readFile, writeFile, rm, mkdtemp, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { computeSignalScore } from '../../scripts/lib/trade-decision-algo.mjs'
import { parseTrackingPerformanceCsv } from '../../scripts/render-podcast-dashboard.mjs'
import {
  hasValidDecisionHistoryContentHash,
  buildDecisionHistoryRow,
} from '../../scripts/lib/podcast-decision-history.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

// `buildDecisionHistorySnapshot` 收到的是**真正的 `tradeDecisions` 陣列**（不是投影），
// 所以這是唯一能從外面拿到 production row reference 的既有 seam——不必為了測試在 cron 開洞。
// 這裡只攔截、記下來，然後原封不動交給真的實作跑（行為完全不變）。
/** @type {any[][]} */
const capturedTradeDecisions = []
vi.mock('../../scripts/lib/podcast-decision-history.mjs', async (importOriginal) => {
  const actual = /** @type {any} */ (await importOriginal())
  return {
    ...actual,
    buildDecisionHistorySnapshot: (input) => {
      capturedTradeDecisions.push(input.tradeDecisions)
      return actual.buildDecisionHistorySnapshot(input)
    },
  }
})
// 固定四個字串是**不夠的**：Codex R8 的 mutant 靠 `includes('偏多')`，R9 的靠 `includes('產業:')`。
// 只要 mutant 挑一個我沒列進 fixture 的 renderer 產物，它就活著。
//
// 所以 fixture 不再手寫，改成**呼叫真正的 `renderContextSummary`** 走過它的每一條分支：
// 有／無 tags、偏多／偏空／中性、有／無 freshnessUnknown、total=0 但有 unknown、有／無 target、全空。
// mutant 只能 key 在 renderer 產得出來的字串上，而這組 fixture 就是 renderer 的全部輸出空間。
const CTX_MATRIX = [
  {
    tags: { themes: ['AI 伺服器'] },
    news: { total: 4, bullish: 4, bearish: 0, neutral: 0, freshnessUnknown: 0 },
    target: { hasTargets: true, median: 1500, upsidePct: 50 },
  },
  {
    tags: { themes: ['ABF 載板'] },
    news: { total: 4, bullish: 0, bearish: 4, neutral: 0, freshnessUnknown: 2 },
    target: { hasTargets: true, median: 900, upsidePct: -10 },
  },
  {
    tags: null,
    news: { total: 2, bullish: 1, bearish: 1, neutral: 0, freshnessUnknown: 0 },
    target: null,
  },
  // 混合多空（會產生 `2+/1-` 這種字串）——Codex R12 的 survivor 就是 key 在這上面。
  {
    tags: null,
    news: { total: 3, bullish: 2, bearish: 1, neutral: 0, freshnessUnknown: 0 },
    target: null,
  },
  {
    tags: null,
    news: { total: 3, bullish: 1, bearish: 2, neutral: 0, freshnessUnknown: 1 },
    target: null,
  },
  {
    tags: null,
    news: { total: 0, bullish: 0, bearish: 0, neutral: 0, freshnessUnknown: 3 },
    target: null,
  },
  { tags: { themes: ['散熱'] }, news: null, target: null },
  { tags: null, news: null, target: { hasTargets: true, median: 1200, upsidePct: 0 } },
  { tags: null, news: null, target: null },
]
const DAY = '2026-06-01'

const contextSummaryMock = vi.fn()
vi.mock('../../scripts/lib/podcast-context-enricher.mjs', async (importOriginal) => {
  const actual = /** @type {any} */ (await importOriginal())
  return {
    ...actual,
    // cron 現在呼叫的是 module-level 的 buildContextSummaryByCode，所以直接 mock 它。
    // 回傳每檔一個 summary，才驗得到 sidecar 的 key 綁定
    //（Codex R14：`set(其他 code, summary)` 在「全部共用同一字串」的 fixture 下全綠）。
    buildContextSummaryByCode: async (entries, nowMs) => {
      const map = new Map()
      /** @type {Array<[string, number|null, string|null, number|null, string|null]>} */
      const consumed = []
      for (const [code, price] of entries) {
        const summary = contextSummaryMock(code) || null
        if (summary) map.set(code, summary)
        // 契約是「算完才簽收，連結果、實際用的 now 與 target 查的 code 一起記」。
        consumed.push([code, price ?? null, summary, nowMs, code])
      }
      // 契約是 `{ byCode, consumed }`：cron 會拿 consumed 跟輸入的 (code, price)
      // **逐項**對帳，所以 mock 也必須誠實回報用過哪些組合。
      return { byCode: map, consumed }
    },
  }
})

const { runPodcastCron, losslessSnapshotReplacer } = await import('../../scripts/podcast-cron.mjs')
// 真正的 renderer（未被 mock 的那一份），用來生成 fixture。
const { renderContextSummary: realRender } = await vi.importActual(
  '../../scripts/lib/podcast-context-enricher.mjs'
)
const SUMMARIES = CTX_MATRIX.map((ctx) => realRender(ctx))

// R8（Codex R10）示範了單靠上面七組還是漏：mutant 挑 `近 7 日新聞 3 則` 這種**具體值**，
// 而七組裡剛好沒有 3 則。逐一補值等於再賭一次。
//
// 改用 superset：把 renderer 在合理值域內能產生的**所有字串**接成一條，當成第八個 fixture。
// 任何 `contextSummary.includes(<renderer 產得出來的字串>)` 都會在這一條上為真，
// 於是 mutant 必定觸發；觸發之後 `triggers` 已被 `Object.freeze`，
// 在 strict mode 直接拋 TypeError——這就是「結構隔離 + 一條 superset」取代逐字串列舉。
const SUPERSET = (() => {
  const parts = []
  for (let total = 0; total <= 12; total += 1) {
    // 真正的 Cartesian grid：`bullish` 與 `bearish` **各自獨立**，只要 bull+bear ≤ total。
    // 只走對角線（`bear = total - bull`）會漏掉 `total=4, 1+/1-`（neutral=2）這種合法形狀
    // ——Codex R17 就是用它穿過去的。
    // `bull + bear ≤ total` 是錯的限制：**同一則新聞可以同時命中正負關鍵字**
    // （`classifyNewsTone` 兩邊各自 +1），所以 bull + bear 可以大於 total。
    // Codex R18 指出這點。兩個維度各自 0..total。
    const pairs = []
    for (let bull = 0; bull <= total; bull += 1) {
      for (let bear = 0; bear <= total; bear += 1) pairs.push([bull, bear])
    }
    for (const [bull, bear] of pairs) {
      for (const unknown of [0, 1, 2, 3]) {
        // 混合多空也要進 superset，否則 `includes('2+/1-')` 這型 mutant 漏得掉。
        if (total >= 2) {
          parts.push(
            realRender({
              tags: { themes: ['AI 伺服器'] },
              news: {
                total,
                bullish: total - 1,
                bearish: 1,
                neutral: 0,
                freshnessUnknown: unknown,
              },
              target: { hasTargets: true, median: 1000, upsidePct: 0 },
            })
          )
        }
        parts.push(
          realRender({
            tags: { themes: ['AI 伺服器'] },
            news: { total, bullish: bull, bearish: bear, neutral: 0, freshnessUnknown: unknown },
            target: { hasTargets: true, median: 1000, upsidePct: 0 },
          })
        )
      }
    }
  }
  return [...new Set(parts.filter(Boolean))].join(' / ')
})()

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

async function runOnce(summary) {
  contextSummaryMock.mockImplementation(() => summary)
  const tmp = await mkdtemp(path.join(tmpdir(), 'ctx-routing-'))
  tmpRoots.push(tmp)
  try {
    const outputRoot = path.join(tmp, 'docs/podcast')
    const healthPath = path.join(tmp, 'health/podcast-cron-latest.json')
    await mkdir(path.dirname(healthPath), { recursive: true })
    // universe 也複製到 temp，避免測試綁在會變動的 ambient roster 上。
    const universePath = path.join(tmp, 'tracking-universe.md')
    await writeFile(
      universePath,
      await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    )

    await runPodcastCron({
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot,
      healthPath,
      universePath,
      renderDashboard: false,
      // ambient `PODCAST_NOTIFY=1` 會讓 runPodcastCron 走真正的 notify 路徑（外送）。
      // 顯式關掉，測試不得依賴跑測試的人的環境變數。
      notify: false,
      fetchSnapshot,
    })

    const notes = await readFile(path.join(outputRoot, DAY, 'research-notes.md'), 'utf8')
    const health = JSON.parse(await readFile(healthPath, 'utf8'))
    return { notes, rows: health.decision_rows, health }
  } catch (error) {
    // 失敗也要清掉 temp（afterEach 會做，這裡只是讓錯誤原樣浮出來）
    throw error
  }
}

/**
 * 完整跑一次 cron，dashboard 開著，收齊所有實際寫出的產物（差異式 witness 用）。
 * Date 固定住（只 fake Date，不 fake timers）：cron 呼叫 renderer 時沒傳 now，
 * 不固定的話 HTML 的產生時間每次都不同。
 */
async function runFull(summary, snapshotFetcher = fetchSnapshot) {
  contextSummaryMock.mockImplementation(() => summary)
  const tmp = await mkdtemp(path.join(tmpdir(), 'ctx-full-'))
  tmpRoots.push(tmp)
  const outputRoot = path.join(tmp, 'docs/podcast')
  const healthPath = path.join(tmp, 'health/podcast-cron-latest.json')
  await mkdir(path.dirname(healthPath), { recursive: true })
  const universePath = path.join(tmp, 'tracking-universe.md')
  await writeFile(universePath, await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8'))
  const dashboardOutputPath = path.join(tmp, 'dashboard/index.html')
  const dashboardPublishPath = path.join(tmp, 'publish/index.html')
  const prevEnv = process.env.PODCAST_DASHBOARD_OUTPUT_PATH
  process.env.PODCAST_DASHBOARD_OUTPUT_PATH = dashboardOutputPath
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-06-01T08:40:00Z'))
  let result
  try {
    result = await runPodcastCron({
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot,
      healthPath,
      universePath,
      notify: false,
      dashboardPublishPath,
      fetchSnapshot: snapshotFetcher,
    })
  } finally {
    vi.useRealTimers()
    if (prevEnv === undefined) delete process.env.PODCAST_DASHBOARD_OUTPUT_PATH
    else process.env.PODCAST_DASHBOARD_OUTPUT_PATH = prevEnv
  }
  const read = (p) => readFile(p, 'utf8')
  return {
    result,
    notes: await read(path.join(outputRoot, DAY, 'research-notes.md')),
    trade: await read(path.join(outputRoot, DAY, 'trade-decision.md')),
    draft: await read(path.join(outputRoot, DAY, 'draft.md')),
    html: await read(dashboardOutputPath),
    publishedHtml: await read(dashboardPublishPath),
    health: await read(healthPath),
    history: await read(result.decisionHistoryPath),
  }
}

const TRIGGER_PREFIXES = ['估值:', '成長:', '籌碼:']

describe('#1153 EX1: independent rationale oracle at each Markdown consumer', () => {
  for (const summary of ['', SUMMARIES[1]]) {
    for (const consumer of ['notes', 'trade', 'draft']) {
      it(`${consumer} preserves each code's gate rationale (context ${summary ? 'present' : 'absent'})`, async () => {
        const universe = await readFile(
          path.join(ROOT, 'docs/podcast/tracking-universe.md'),
          'utf8'
        )
        const codes = universe
          .split('\n')
          .filter((line) => /^\|\s*\d+\s*\|\s*\d{4,5}\s*\|/.test(line))
          .map((line) => line.split('|')[2].trim())
        expect(codes.length).toBeGreaterThan(0)
        // EX1 owns this fetcher; the shared missing-age fixture remains intact.
        // One unknown age and distinct stale ages make every code distinguishable.
        const ages = new Map(
          codes.map((code, index) => [code, index === 0 ? undefined : 400 + index * 17])
        )
        const expectedByCode = new Map(
          codes.map((code) => [
            code,
            ages.get(code) == null
              ? 'decision gate degraded: snapshot_age unknown → treated as stale'
              : `decision gate degraded: snapshot_age ${ages.get(code)}min > 360min threshold`,
          ])
        )
        expect(new Set(expectedByCode.values()).size, 'EX1 distinct per-code inputs').toBe(
          codes.length
        )
        const artifacts = await runFull(summary, async (code) => ({
          ...(await fetchSnapshot(code)),
          snapshot_age_minutes: ages.get(String(code)),
        }))
        for (const code of codes) {
          // Literal gate contract from fixture inputs, never health/history actual.
          const expected = expectedByCode.get(code)
          const text = artifacts[consumer]
          if (consumer === 'notes') {
            const section = text.split(`### ${code} `)[1]?.split('\n### ')[0]
            const rationale = section?.split('\n').find((line) => line.startsWith('- rationale: '))
            expect(rationale, `EX1 ${consumer} ${code}`).toBe(`- rationale: ${expected}`)
          } else if (consumer === 'trade') {
            const row = text.split('\n').find((line) => line.startsWith(`| ${code} |`))
            expect(row?.split('|').at(-2)?.trim(), `EX1 ${consumer} ${code}`).toBe(expected)
          } else {
            const line = text.split('\n').find((line) => line.startsWith(`**${code} `))
            expect(line?.split('。').slice(1).join('。'), `EX1 ${consumer} ${code}`).toBe(expected)
          }
        }
      }, 60_000)
    }
  }
})

describe('cron artifact witness: context never enters triggers_matched', () => {
  it('every stock keeps exactly the three dimension triggers, context or not', async () => {
    const withContext = await runOnce(SUMMARIES[1])
    expect(withContext.rows.length).toBeGreaterThan(0)

    for (const row of withContext.rows) {
      const conditions = row.triggers_matched.map((t) => String(t.condition))
      expect(conditions).toHaveLength(3)
      conditions.forEach((c, i) => expect(c.startsWith(TRIGGER_PREFIXES[i])).toBe(true))
      expect(conditions.join(' ')).not.toContain('脈絡')
      expect(conditions.join(' ')).not.toContain(SUMMARIES[1])
    }
  }, 60_000)

  it('the fixture set really covers every renderer branch', () => {
    // 這條先鎖住上面那個矩陣真的走完 renderer 的輸出空間；
    // 少了任何一個字彙，下面的 routing 斷言就會出現「mutant 挑我沒列的字串」的漏洞。
    const joined = SUMMARIES.join(' | ')
    for (const token of [
      '產業:',
      '偏多',
      '偏空',
      '中性',
      '則日期不明未計入',
      '可確認 0 則',
      '分析師目標中位',
    ]) {
      expect(joined, `fixture 沒涵蓋 renderer 會產生的「${token}」`).toContain(token)
    }
    expect(SUMMARIES).toContain('') // 全空也要有一個
    // superset 必須真的含每個 0..12 則的字面值，否則「挑一個具體值」的 mutant 還是漏得掉。
    for (let n = 0; n <= 12; n += 1) {
      if (n === 0) continue // total=0 走的是「可確認 0 則」分支
      expect(SUPERSET, `superset 少了「近 7 日新聞 ${n} 則」`).toContain(`近 7 日新聞 ${n} 則`)
    }
    // 混合多空的計數字串也要在 superset 裡（Codex R12 的 `2+/1-`）。
    // 完整 Cartesian：每一組 (total, bullish, bearish) 產出的字面值都要在 superset 裡。
    for (let total = 1; total <= 12; total += 1) {
      for (let bull = 0; bull <= total; bull += 1) {
        for (let bear = 0; bear <= total; bear += 1) {
          const tone = bull > bear ? '偏多' : bear > bull ? '偏空' : '中性'
          const frag = `近 7 日新聞 ${total} 則 (${tone}: ${bull}+/${bear}-`
          expect(SUPERSET, `superset 少了「${frag}」`).toContain(frag)
        }
      }
    }
  })

  it('routing is identical across every renderer-producible context', async () => {
    // 比**完整** decision row，不是挑幾個欄位。
    // 挑欄位就是列舉：漏了 trade_action（R12）、漏了 signal_score（R13/R14）各被挑一次。
    const routing = (rows) => rows.map((r) => JSON.parse(JSON.stringify(r)))

    const empty = routing((await runOnce('')).rows)
    for (const summary of [...SUMMARIES, SUPERSET]) {
      const got = routing((await runOnce(summary)).rows)
      expect(got, `context "${summary}" 改變了 routing`).toEqual(empty)
    }
  }, 300_000)

  it('no trigger condition mentions any renderer vocabulary', async () => {
    for (const summary of SUMMARIES.filter(Boolean)) {
      const { rows } = await runOnce(summary)
      for (const row of rows) {
        const conditions = row.triggers_matched.map((t) => String(t.condition)).join(' ')
        expect(conditions).not.toContain('脈絡')
        expect(conditions).not.toContain(summary)
        // production 的三條是估值／成長／籌碼；這些字都不該出現。
        for (const token of ['新聞', '產業', '目標', '動能']) {
          expect(conditions, `trigger 出現了「${token}」`).not.toContain(token)
        }
      }
    }
  }, 300_000)

  it('the artifact still shows the context as non-routing evidence', async () => {
    const withContext = await runOnce(SUMMARIES[1])
    expect(withContext.notes).toContain(`脈絡(佐證·不影響決策): ${SUMMARIES[1]}`)

    const withoutContext = await runOnce('')
    expect(withoutContext.notes).toContain('脈絡(佐證·不影響決策): —')
  }, 60_000)
})

describe('sidecar summaries are bound to the right stock, exactly once', () => {
  it('each stock renders its own summary — no cross-binding, no dropped stock', async () => {
    // Codex R14 的 survivor：`contextSummaryByCode.set(<別的 code>, summary)`
    // 在「所有股票共用同一個 summary」的 fixture 下完全看不出來。
    contextSummaryMock.mockImplementation((code) => `CTX-${code}`)
    const tmp = await mkdtemp(path.join(tmpdir(), 'ctx-bind-'))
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
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot,
      healthPath,
      universePath,
      renderDashboard: false,
      notify: false,
      fetchSnapshot,
    })
    const notes = await readFile(path.join(outputRoot, DAY, 'research-notes.md'), 'utf8')
    const health = JSON.parse(await readFile(healthPath, 'utf8'))
    const codes = health.decision_rows.map((r) => String(r.code))
    expect(codes.length).toBeGreaterThan(1)

    for (const code of codes) {
      // 每檔的區段裡必須是它自己的 CTX-<code>
      const section = notes.split(`### ${code} `)[1] ?? ''
      expect(section, `${code} 的區段抓不到`).toBeTruthy()
      expect(section.split('\n###')[0]).toContain(`脈絡(佐證·不影響決策): CTX-${code}`)
      // exactly-once：整份產出物裡這個字串只能出現一次
      const occurrences = notes.split(`CTX-${code}`).length - 1
      expect(occurrences, `CTX-${code} 出現 ${occurrences} 次`).toBe(1)
    }
    // 沒有任何一檔掉成 —
    expect(notes).not.toContain('脈絡(佐證·不影響決策): —')
  }, 120_000)
})

describe('the whole run outcome is independent of context', () => {
  it('the entire health artifact is byte-identical across every context', async () => {
    // 比 decision row 還不夠：Codex R15 的 survivor 是在 5b 依摘要把 run level
    // 從 L0 污染成 L3——level/status/trustworthy 都不在 decision row 裡。
    // 脈絡只會出現在 research-notes 的佐證行，**health 完全不該包含它**，
    // 所以整份 health 在任何 context 下都必須一模一樣。挑欄位比對就是列舉，這裡不挑。
    // `duration_s` 是牆鐘時間，天生會抖；除它之外任何欄位都不該隨 context 變。
    const norm = (health) =>
      JSON.stringify(health, (key, value) => (key === 'duration_s' ? 0 : value))
    const baseline = norm((await runOnce('')).health)
    for (const summary of [...SUMMARIES, SUPERSET]) {
      const got = norm((await runOnce(summary)).health)
      expect(
        got === baseline,
        `context "${String(summary).slice(0, 40)}" 改變了 health artifact`
      ).toBe(true)
    }
  }, 300_000)
})

describe('snapshot serializer is lossless', () => {
  it('encodes the values JSON.stringify would silently flatten', () => {
    // `null → NaN` 這種污染若被序列化吃掉，snapshot 比對就看不見，
    // 但 Markdown 會印出 `NaN%`（Codex R21）。
    const round = (v) => JSON.parse(JSON.stringify({ v }, losslessSnapshotReplacer)).v
    expect(round(Number.NaN)).toBe('__NaN__')
    expect(round(Number.POSITIVE_INFINITY)).toBe('__Infinity__')
    expect(round(Number.NEGATIVE_INFINITY)).toBe('__-Infinity__')
    expect(round(-0)).toBe('__-0__')
    expect(round(undefined)).toBe('__undefined__')
    // 正常值不受影響
    expect(round(0)).toBe(0)
    expect(round(1.5)).toBe(1.5)
    expect(round(null)).toBe(null)
    // 而且 NaN 與 null 必須序列化成**不同**字串（這才是它擋得住污染的原因）
    expect(JSON.stringify({ a: Number.NaN }, losslessSnapshotReplacer)).not.toBe(
      JSON.stringify({ a: null }, losslessSnapshotReplacer)
    )
  })
})

describe('dirty-path witness: polluting run state during the context stage must throw', () => {
  it('rejects with the pollution error and does not write the artifacts', async () => {
    // Codex R23 想出來的作法：**不動 production**，用既有 seam 拿到 cron 內部 Set 的 add。
    // cron 收集來源時做的是 `s.sources?.forEach((x) => sourcesUsed.add(x))`，
    // 所以把 `sources` 換成一個會**捕捉 forEach callback** 的 Array 子類，
    // 測試就握有一支能往 `sourcesUsed` 塞東西的手；在脈絡階段呼叫它，
    // 等於真的在 context 執行期間污染 run 狀態。
    //
    // 這支同時殺掉三種「保留所有 source marker 但讓比較失效」的 mutant：
    // `if (false)`、`snapshotRunState().slice(0, 0)`、`throw` 改 `log`。
    /** @type {Array<(x: string) => void>} */
    const captured = []
    class CapturingSources extends Array {
      forEach(cb, thisArg) {
        captured.push((x) => cb.call(thisArg, x, 0, this))
        return super.forEach(cb, thisArg)
      }
    }
    const dirtyFetchSnapshot = async (code) => ({
      fields: {
        price: 150 + Number(String(code).slice(-2)),
        foreign_net_shares: 1_000_000,
        per: 15,
        rev_yoy_pct: 20,
      },
      sources: CapturingSources.from(['FinMind', 'Shioaji']),
      rateLimited: [],
      failed: [],
    })

    contextSummaryMock.mockImplementation(() => {
      // 脈絡階段：往 cron 內部的 sourcesUsed 塞一個新來源
      for (const add of captured) add('__dirty_path_probe__')
      return '產業: X'
    })

    const tmp = await mkdtemp(path.join(tmpdir(), 'ctx-dirty-'))
    tmpRoots.push(tmp)
    const outputRoot = path.join(tmp, 'docs/podcast')
    const healthPath = path.join(tmp, 'health/podcast-cron-latest.json')
    await mkdir(path.dirname(healthPath), { recursive: true })
    const universePath = path.join(tmp, 'tracking-universe.md')
    await writeFile(
      universePath,
      await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    )

    await expect(
      runPodcastCron({
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot,
        healthPath,
        universePath,
        renderDashboard: false,
        notify: false,
        fetchSnapshot: dirtyFetchSnapshot,
      })
    ).rejects.toThrow(/脈絡階段污染了已定案的 run 狀態/)

    // 而且核心產出物不得被寫出去
    await expect(
      readFile(path.join(outputRoot, DAY, 'research-notes.md'), 'utf8')
    ).rejects.toThrow()
  }, 120_000)
})

// ── 絕對值 artifact witness ─────────────────────────────────────────────────
//
// 為什麼每條不變式各自一支 `it()`：全部塞在同一支的話，前面一個 `expect` 紅了之後
// 後面根本不執行，但畫面上仍只寫「1 failed」——看起來像「只壞一件事」，其實是
// 「只量到第一件事」（Codex R26 · B2）。fixture 只跑一次，放在 `beforeAll` 共用。
//
// 為什麼是絕對值而不是差異式：差異式（有脈絡 vs 無脈絡）對「兩次 run 都被污染」是瞎的。
/**
 * caller 把四個布林餵給 `isEligibleForMomentumRerating` 的那段 wiring 沒有被對帳：
 * 純述詞的 16 組真值表證明「述詞本身對」，但證不了「caller 傳對了東西」——
 * 聯動重映射前兩個參數可以讓已測的 TT/TF/FT 不變、只有 FF 翻成 TT（Codex R36 · R130）。
 * 這裡用 row **自己回報的欄位**重算一次 eligibility，逐列對帳。
 */
const assertEligibilityWiring = (row) => {
  const expected =
    row.raw_eligibility.chip_accumulation === true &&
    row.raw_eligibility.base_action_primary === '觀望' &&
    row.raw_eligibility.decision_gate_passed === true &&
    row.hard_stop.extreme_cap === false
  expect(row.raw_eligibility.eligible_for_momentum_rerating).toBe(expected)
}

describe('absolute artifact witness（每條不變式各自一支，共用同一次 fixture run）', () => {
  const AS_OF = '2026-05-29'
  // fixture 沒有歷史序列，所以 `daily_mutation_2sigma` 不會被加進來（quality-gate.mjs:322/360）。
  const RUN_ID = '20260601-1640'
  // fresh run 的 attempt 一定是 a01（同日 retry 才會遞增）。
  const ATTEMPT_ID = `${RUN_ID}-a01`
  // fixture 帶 60 點歷史序列，所以 conditional 的 `daily_mutation_2sigma` **會**被加進來。
  // 用「沒有序列」的 fixture 的話，「把這道 gate 從 run log 濾掉」的 mutant 是隱形的（Codex R28）。
  const EXPECTED_GATES_RUN = ['field_completeness', 'field_ranges', 'daily_mutation_2sigma']
  /** @type {string[]} */
  const sharedTmpRoots = []

  /**
   * roster oracle **自己從 test 擁有的 universe 檔解析**，不從產出物取。
   * 之前用 `health.decision_rows` 當期望值是 common-mode：health 也是同一份
   * `tradeDecisions` 的投影，兩邊一起被污染就對得上（Codex R26 · R77）。
   * 只抽最窄的 identity（代碼 + 名稱 + 順序），不複製整個 production parser
   * ——同一個公式在兩邊各算一次，對帳一致不代表算得對。
   */
  const parseRosterIdentity = (markdown) =>
    markdown
      .split('\n')
      .map((line) => line.split('|').map((cell) => cell.trim()))
      .filter((cells) => cells.length > 4 && /^\d+$/.test(cells[1]) && /^\d{4}$/.test(cells[2]))
      .map((cells) => ({ code: cells[2], name: cells[3] }))

  /** 外部遞迴檢查「真的凍了」，不看 source 有沒有寫 freeze。 */
  const findUnfrozen = (value, pathSoFar = '$', seen = new Set()) => {
    if (value === null || typeof value !== 'object') return null
    if (seen.has(value)) return null
    seen.add(value)
    if (!Object.isFrozen(value)) return pathSoFar
    for (const key of Object.getOwnPropertyNames(value)) {
      const desc = Object.getOwnPropertyDescriptor(value, key)
      if (!desc || !('value' in desc)) continue
      const found = findUnfrozen(desc.value, `${pathSoFar}.${key}`, seen)
      if (found) return found
    }
    return null
  }

  /** @type {any} */
  let run

  beforeAll(async () => {
    contextSummaryMock.mockImplementation(() => '產業: X · 近 7 日新聞 3 則')
    capturedTradeDecisions.length = 0

    // ⚠️ 這個 tmp **不推進 `tmpRoots`**：那個清單由 `afterEach` 清掉，
    // 而這裡是 `beforeAll` 共用的一次 run——第一支 `it` 跑完就會被刪，
    // 後面的 `it` 讀檔就 ENOENT（第一版真的這樣紅了一次）。改由 `afterAll` 清。
    const tmp = await mkdtemp(path.join(tmpdir(), 'ctx-abs-'))
    sharedTmpRoots.push(tmp)
    const outputRoot = path.join(tmp, 'docs/podcast')
    const healthPath = path.join(tmp, 'health/podcast-cron-latest.json')
    await mkdir(path.dirname(healthPath), { recursive: true })
    const universePath = path.join(tmp, 'tracking-universe.md')
    const universeMarkdown = await readFile(
      path.join(ROOT, 'docs/podcast/tracking-universe.md'),
      'utf8'
    )
    await writeFile(universePath, universeMarkdown)
    // dashboard 也要落在 temp：renderer 的預設 outputPath 是真的 runtime artifact。
    // R97（Codex R27）：dashboard 的 render 條件不得依賴測試 seam。
    // 把 seam 加進**分支條件**（`if (opts.dashboardOutputPath && …)`）的話，
    // fixture 永遠傳、真 CLI 永遠不傳——production 拿到 `dashboard:null` 還 exit 0，而測試全綠。
    // 所以這裡走**預設路徑**：不傳 `dashboardOutputPath`，改用 env（與 publishPath 同型），
    // 這樣既隔離又真的走到 production 的預設分支。
    const dashboardOutputPath = path.join(tmp, 'dashboard/index.html')
    const dashboardPublishPath = path.join(tmp, 'publish/index.html')
    const prevEnvOutput = process.env.PODCAST_DASHBOARD_OUTPUT_PATH
    process.env.PODCAST_DASHBOARD_OUTPUT_PATH = dashboardOutputPath

    const fixtureWithAsOf = async (code) => ({
      fields: {
        price: 150 + Number(String(code).slice(-2)),
        foreign_net_shares: 1_000_000,
        per: 15,
        rev_yoy_pct: 20,
      },
      // 60 點歷史序列：讓 `daily_mutation_2sigma` 這道 **conditional** gate 真的被啟用
      // （`quality-gate.mjs` 只有在 baseline.stats 非空時才 push 它）。
      // 沒有序列的 fixture 等於把這道 gate 排除在覆蓋之外，
      // 「把它從 run log 濾掉」的 mutant 就是隱形的（Codex R28）。
      series: {
        priceHistory60d: Array.from({ length: 60 }, (_, i) => 150 + (i % 3)),
        foreignHistory60d: Array.from({ length: 60 }, (_, i) => 1_000_000 + i * 1000),
        perHistory60d: Array.from({ length: 60 }, (_, i) => 15 + (i % 2) * 0.1),
      },
      snapshot_as_of: AS_OF,
      // 這兩個一起給：只給 as_of 的話 `snapshot_freshness_status` 會是 `missing`，
      // 於是「投影把它弄丟」跟「本來就沒有」長得一樣——那條斷言就沒有鑑別力（Codex R29）。
      snapshot_freshness_status: 'fresh',
      snapshot_lag_trading_days: 1,
      sources: ['FinMind', 'Shioaji'],
      rateLimited: [],
      failed: [],
    })
    // 兩列價格 → returnTable 非空。表是空的話，「改 returnTable[0]」那類 mutation
    // 根本點不著火（no-op mutant 不是 survivor）。
    // 兩列的 `open` 故意相同：不管 reconciliation 挑哪一列當起點，
    // `start_open` 都是 100、最後收盤都是 110 → **每一檔都必須是 +10%**。
    // 起點不同就會得到不同答案的話，期望值就只能從 actual 反推——那是 common-mode。
    const fetchPriceRows = async () => [
      { date: '2026-05-26', open: 100, close: 100 },
      { date: '2026-06-01', open: 100, close: 110 },
    ]

    // ⚠️ run 本身也要 try/catch。mutant 讓 cron 在脈絡之後爆掉時，
    // `beforeAll` 一拋整個 describe 就變 skipped——所有斷言都沒被執行到，
    // 畫面只看到「N skipped」。那等於 witness 不存在（斷言在走不到的分支＝零）。
    // 這裡把錯誤收起來，讓每一支 `it` 自己決定要不要先斷言「run 沒爆」。
    /** @type {any} */
    let result = null
    /** @type {unknown} */
    let runError
    try {
      result = await runPodcastCron({
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot,
        healthPath,
        universePath,
        notify: false,
        dashboardPublishPath,
        fetchSnapshot: fixtureWithAsOf,
        fetchPriceRows,
      })
    } catch (error) {
      runError = error
    } finally {
      if (prevEnvOutput === undefined) delete process.env.PODCAST_DASHBOARD_OUTPUT_PATH
      else process.env.PODCAST_DASHBOARD_OUTPUT_PATH = prevEnvOutput
    }

    const readJson = async (p) => JSON.parse(await readFile(p, 'utf8')).valueOf()
    const safe = async (fn) => {
      try {
        return await fn()
      } catch {
        return null
      }
    }

    run = {
      runError,
      result,
      outputRoot,
      dashboardOutputPath,
      roster: parseRosterIdentity(universeMarkdown),
      health: await safe(() => readJson(healthPath)),
      runLog: await safe(async () =>
        (await readFile(path.join(outputRoot, DAY, 'run.log.jsonl'), 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
          .at(-1)
      ),
      history: await safe(() => readJson(result.decisionHistoryPath)),
      csv: await safe(() =>
        readFile(path.join(outputRoot, DAY, `tracking-performance-${DAY}.csv`), 'utf8')
      ),
      // 讀不到就記 null，**不要在 beforeAll 拋**：dashboard 被關掉的 mutant 會讓
      // setup 直接爆掉，整個 describe 變成 skipped——那條斷言就永遠沒被執行到，
      // 畫面上只看到「6 skipped」，不是我要的紅（斷言在走不到的分支＝零）。
      dashboardHtml: await readFile(dashboardOutputPath, 'utf8').catch(() => null),
      notes: await safe(() => readFile(path.join(outputRoot, DAY, 'research-notes.md'), 'utf8')),
      tradeDecisionMd: await safe(() =>
        readFile(path.join(outputRoot, DAY, 'trade-decision.md'), 'utf8')
      ),
      draft: await safe(() => readFile(path.join(outputRoot, DAY, 'draft.md'), 'utf8')),
    }
  }, 180_000)

  afterAll(async () => {
    while (sharedTmpRoots.length) {
      const dir = sharedTmpRoots.pop()
      if (dir) await rm(dir, { recursive: true, force: true })
    }
  })

  it('R71 · snapshot_as_of 必須是 fixture 給的值（top-level 與逐列）', () => {
    expect(run.runError).toBeUndefined()
    expect(run.health.snapshot_as_of).toBe(AS_OF)
    expect(run.health.snapshot_freshness_status).not.toBe('missing')
    expect(run.health.decision_rows.length).toBeGreaterThan(0)
    for (const row of run.health.decision_rows) {
      expect(row.snapshot_as_of).toBe(AS_OF)
    }
  })

  it('R73 · Set 型 sink 不得被脈絡階段污染', () => {
    expect(run.runError).toBeUndefined()
    // `Object.freeze(set)` 擋不住 `set.add(...)`，投影又能被同名 spread 蓋掉，
    // 所以這一格唯一的地面實況是產出物本身。
    expect(run.health.sources_used).toEqual(['FinMind', 'Shioaji'])
    expect(run.runLog.sources_used).toEqual(['FinMind', 'Shioaji'])
    expect(run.runLog.sources_failed).toEqual([])
    expect(run.runLog.sources_rate_limited).toEqual([])
  })

  it('R82 · qualityGate 的巢狀欄位在 guard 之後也不得被改（絕對值）', () => {
    expect(run.runError).toBeUndefined()
    // `qualityGate` 有 deep-freeze，但那行也可以被包進 `if (false)`；
    // 而且它的 sink 在 guard **之後**才寫進 run.log，所以 snapshot 看不到。
    // 唯一的地面實況一樣是產出物（Codex R26 列的 reachability 落點之一，我自己補上）。
    expect(run.runLog.quality_gate.passed).toBe(true)
    expect(run.runLog.quality_gate.gates_failed).toEqual([])
    expect(run.runLog.quality_gate.failed_codes).toEqual([])
    // R100（Codex R27）：只驗「是陣列且非空」的話，`gates_run[0] = '__FAKE__'` 照樣過。
    // 釘絕對值——這串就是 `quality-gate.mjs` 對這個 fixture 會跑的那幾道。
    expect(run.runLog.quality_gate.gates_run).toEqual(EXPECTED_GATES_RUN)
  })

  it('R77/R79 · returnTable 的 identity 必須等於 fixture roster（代碼＋名稱＋順序）', () => {
    expect(run.runError).toBeUndefined()
    const roster = run.roster
    expect(roster.length).toBeGreaterThan(0)
    expect(run.result.returnTable.length).toBe(roster.length)
    // 只比 code 不夠：`returnTable[0].name` 被改成別的字仍會全綠（Codex R26 · R79）。
    expect(
      run.result.returnTable.map((r) => ({ code: String(r.code), name: String(r.name) }))
    ).toEqual(roster)
    // decision_rows 也用同一份 fixture oracle 對，不拿它當期望值。
    expect(run.health.decision_rows.map((r) => String(r.code))).toEqual(roster.map((r) => r.code))

    const csvLines = run.csv.trim().split('\n')
    const header = csvLines[0].split(',')
    const codeCol = header.indexOf('code')
    const nameCol = header.indexOf('name')
    expect(codeCol).toBeGreaterThanOrEqual(0)
    expect(nameCol).toBeGreaterThanOrEqual(0)
    // 順序也要對：只比集合的話「兩檔對調」不會紅。
    expect(
      csvLines.slice(1).map((line) => {
        const cells = line.split(',')
        return { code: cells[codeCol], name: cells[nameCol] }
      })
    ).toEqual(roster)

    // R101（Codex R27）：只比 identity 的話，`total_return_pct = 999` 這種錯值會進
    // 回傳值、CSV 與 research notes 而全綠。fixture 是 100 → 110，所以每一列都必須是 +10%。
    const returnCol = header.indexOf('return_pct')
    expect(returnCol).toBeGreaterThanOrEqual(0)
    for (const row of run.result.returnTable) {
      expect(row.return_pct).toBeCloseTo(10, 6)
    }
    for (const line of csvLines.slice(1)) {
      expect(Number(line.split(',')[returnCol])).toBeCloseTo(10, 6)
    }
    expect(run.notes).toContain('+10.00%')
    expect(run.notes).not.toContain('999')
    // 只保護 legacy raw return 不夠：含息 headline 是另一個欄位，
    // `total_return_pct = 11` 會進回傳值與 CSV 而全綠（Codex R28）。
    // 這個 fixture 沒有還原股價／股利事件，所以含息報酬是 pending。
    for (const row of run.result.returnTable) {
      expect(row.total_return_pct).toBe(null)
      expect(row.return_basis).toBe('pending')
    }
    // ⚠️ 只驗回傳值不夠：CSV 是**另一條 sink**，`renderReturnTableCsv(returnTable.map(...))`
    // 可以只污染持久化的那一份——回傳值保持正確，但 dashboard 之後讀的是這個 CSV（Codex R29）。
    // ⚠️ 用**真正的 consumer** 解碼，不要自己 `split(',')`。
    // `csvCell` 對 null 的編碼若換成 RFC4180 等價的 `""`，raw split 會為**錯的理由**紅，
    // 但 dashboard 讀出來仍是空字串（Codex R30）。斷言要落在語意上，不是編碼上。
    const parsedCsv = parseTrackingPerformanceCsv(run.csv)
    expect(parsedCsv.length).toBe(roster.length)
    expect(parsedCsv.map((r) => ({ code: String(r.code), name: String(r.name) }))).toEqual(roster)
    for (const r of parsedCsv) {
      expect(Number(r.return_pct)).toBeCloseTo(10, 6)
      expect(r.total_return_pct === '' || r.total_return_pct == null).toBe(true)
      expect(r.return_basis).toBe('pending')
    }
  })

  it('R75/R78 · decision-history 的整個 envelope 必須原樣寫出', () => {
    expect(run.runError).toBeUndefined()
    // 只驗 snapshot_as_of 的話，`verdict` 被翻成 REVISION 會產生
    // `level:L0 / adopted:true / verdict:REVISION` 這種自相矛盾的 append-only 證據（Codex R26 · R78）。
    expect(run.history.snapshot_as_of).toBe(AS_OF)
    expect(run.history.level).toBe(run.result.level)
    expect(run.history.verdict).toBe(run.health.verdict)
    // R98（Codex R27）：`history.run_id === result.runId` 是 common-mode——
    // 兩邊同錯照樣相等。clock 是固定的，所以直接釘絕對值。
    // 2026-06-01T08:40:00Z → 台北 16:40 → `20260601-1640`（`resolveRunId` 的規格）。
    // ⚠️ `a ?? b` 會短路：`health.run_id` 有值時右邊永遠不讀，
    // 於是「只污染 run.log 的 run_id」整條溜過去（Codex R28）。每個 sink 各自釘。
    expect(run.result.runId).toBe(RUN_ID)
    expect(run.history.run_id).toBe(RUN_ID)
    expect(run.health.run_id).toBe(RUN_ID)
    expect(run.runLog.run_id).toBe(RUN_ID)
    // attempt_id 只驗 prefix 也是縫：整條換成 `-a99` 仍過（Codex R28）。
    // fresh run 的規格是 `a01`（docs/podcast/2026-05-29-mvp-cron-plan.md §144），釘完整字面值。
    expect(run.result.attemptId).toBe(ATTEMPT_ID)
    expect(run.history.attempt_id).toBe(ATTEMPT_ID)
    expect(run.health.attempt_id).toBe(ATTEMPT_ID)
    expect(run.runLog.attempt_id).toBe(ATTEMPT_ID)
    // decision-history 的檔名就是 attempt_id——同日重跑不得互相覆蓋。
    expect(path.basename(run.result.decisionHistoryPath)).toContain(ATTEMPT_ID)
    expect(run.history.podcast_date).toBe(DAY)
    // 窄投影：外層與每列都 frozen、但只留幾個受驗欄位，其餘 history 狀態整批遺失，
    // 而前面那些斷言照樣過（Codex R28）。所以連 history builder 的正式輸入一起驗。
    expect(run.history.decision_rows.length).toBe(run.roster.length)
    const healthRowsByCode = new Map(run.health.decision_rows.map((r) => [String(r.code), r]))
    for (const row of run.history.decision_rows) {
      expect(row.snapshot_as_of).toBe(AS_OF)
      expect(typeof row.code).toBe('string')
      expect(row.code).not.toBe('')
      expect(row.raw_eligibility).toBeDefined()
      expect(typeof row.raw_eligibility.base_action_primary).toBe('string')
      // `base_action_primary` 會從 `trade_action.primary` fallback 補回來，所以它自己不是 oracle
      // ——投影只要留著 primary 就過（Codex R29）。要驗**不會被 fallback 補回**的欄位。
      expect(row.snapshot_freshness_status).toBe('fresh')
      // 投影把 chip / hard_stop 弄丟時，這些欄位會靜默退成 default，
      // 不會拋錯也不會是 undefined。`expect.any(String)` 對 default 一樣過——
      // 那不是斷言，是型別註解（Codex R30）。要挑**default 不可能產生**的值來釘。
      //
      // `chip.rationale` 的 default 是空字串；真正的 producer 一定寫得出理由，
      // 而且理由裡必然含 regime 本身。這一格是 chip 那棵子樹唯一有鑑別力的欄位。
      // `chip.rationale` 的 default 是空字串。producer 的八條 return path
      // （`trade-decision-algo.mjs:284-340`）**每一條都寫得出非空理由**，所以「非空」是
      // 那棵子樹唯一不依賴 fixture 走哪條分支的鑑別點。
      //
      // ⚠️ 不要再加 `toContain(regime)`：有三條 path 的理由裡沒有 regime 字樣
      //（例如 `法人賣超且千張大戶持股下降` 對應 `出貨`），那條會在**換 fixture 時為錯的理由紅**。
      expect(row.chip.rationale).not.toBe('')
      // regime 是封閉值域（producer 的 ChipRegime）。
      expect(['出貨', '吸籌', '投機']).toContain(row.chip.regime)
      // health 的 `chip_regime` 是 `regime` 或 `regime·未確認`，所以用 startsWith 比，
      // 不要用 `replace(/·未確認$/,'')` 反推——那假設 regime 本身不以那三個字結尾。
      // 直接組出期望值再比 exact equality，不要用 regex／反向 replace 去猜後綴形狀。
      expect(String(healthRowsByCode.get(String(row.code)).chip_regime)).toBe(
        `${row.chip.regime}${row.chip.confidence === 'flow_only_unconfirmed' ? '·未確認' : ''}`
      )
      // `decision_gate_passed` 的 fallback 是 `!decision.decision_degraded`——
      // 投影把 `decision_history` 弄丟時它會退成那個推導值，跟 health 的 degraded 旗標對帳才有牙。
      expect(row.raw_eligibility.decision_gate_passed).toBe(
        !healthRowsByCode.get(String(row.code)).decision_degraded
      )
      expect(row.action.secondary).toBe(healthRowsByCode.get(String(row.code)).secondary_action)
      expect(row.hard_stop.triggered).toBe(
        row.hard_stop.data_quality_gate ||
          row.hard_stop.extreme_cap ||
          row.hard_stop.confirmed_distribution
      )
      expect(row.action.primary).toBe(healthRowsByCode.get(String(row.code)).action)
      expect(row.action.rationale).toBe(healthRowsByCode.get(String(row.code)).rationale)
      expect(row.name).toBe(healthRowsByCode.get(String(row.code)).name)
    }
  })

  it('R76/R80 · decision row 必須真的凍結（從外部遞迴驗，不看 source marker）', () => {
    // `deepFreezeDecisionRow(row)` 這個字面包進 `if (false)` 之後 regex 照樣命中，
    // 「分數與 dimensions 自洽」也擋不住——把兩邊一起改就自洽了（Codex R26 · R80）。
    // 唯一的判準是**真的凍了沒有**，而且要拿 production 手上那個 row 物件驗。
    // 這一支**刻意不**先斷言 run 成功：凍結有沒有生效跟 run 後面有沒有爆掉是兩回事，
    // 綁在一起的話「改壞欄位讓下游爆炸」就會讓這條斷言被略過。
    expect(capturedTradeDecisions.length).toBe(1)
    const rows = capturedTradeDecisions[0]
    expect(Array.isArray(rows)).toBe(true)
    expect(rows.length).toBeGreaterThan(0)
    expect(Object.isFrozen(rows)).toBe(true)
    for (const row of rows) {
      expect(findUnfrozen(row)).toBe(null)
    }
    // R99（Codex R27）：只驗「非空 + 遞迴 frozen」擋不住「傳一份**凍過的投影**進 seam」。
    // 所以再驗**巢狀值**跟真正產出物一致——投影被污染的話這裡就對不上。
    // freeze 只證明「定案後不可改」，不證明「捕捉到的是原 reference」。
    const healthByCode = new Map(run.health.decision_rows.map((r) => [String(r.code), r]))
    expect(rows.length).toBe(run.health.decision_rows.length)
    for (const row of rows) {
      const mirrored = healthByCode.get(String(row.code))
      expect(mirrored).toBeDefined()
      expect(row.trade_action.primary).toBe(mirrored.action)
      expect(String(row.trade_action.rationale)).toBe(mirrored.rationale)
      expect(row.signal_score).toBe(mirrored.signal_score)
      expect(row.name).toBe(mirrored.name)
    }
    // 而且分數仍須等於規格算出來的值（`buildTradeDecisionRow` 永遠用預設權重）。
    for (const row of run.health.decision_rows) {
      expect(row.signal_score).toBe(computeSignalScore(row.dimensions))
    }
  })

  it('R85 · markdown 三份產出物也要絕對值比對（不是只跟另一次 run 比）', () => {
    expect(run.runError).toBeUndefined()
    // `research-notes.md` / `trade-decision.md` / `draft.md` 之前只有**差異式** witness
    //（有脈絡 vs 無脈絡）。差異式對「兩次 run 都被污染」是瞎的，所以這裡補絕對值：
    // roster 的每一檔代碼與名稱都要出現，且 research-notes 印的分數要等於規格算出來的。
    for (const { code, name } of run.roster) {
      expect(run.notes).toContain(code)
      expect(run.notes).toContain(name)
      expect(run.tradeDecisionMd).toContain(code)
      expect(run.draft).toContain(code)
    }
    // research-notes 每一檔都印 `- signal_score: N`，N 必須等於 computeSignalScore(dimensions)。
    for (const row of run.health.decision_rows) {
      expect(run.notes).toContain(`### ${row.code} ${row.name}`)
      expect(run.notes).toContain(`- signal_score: ${computeSignalScore(row.dimensions)}`)
    }
  })

  it('R86 · 每個出口逐股印出的分數／動作／n/m 都要等於從 fixture 手推的值', () => {
    expect(run.runError).toBeUndefined()
    // Codex R10 的 5 個存活 mutant：notes 的 PASS 分子 +1、決策表與摘要把動作印成「加碼」、
    // renderer 拿到 ctx.tradeDecisions 的改寫副本、HTML 卡片分數固定 100——全部 122/122 綠。
    // 原因是 R85／R81 只斷言代碼和名稱「有出現」。這裡對每個出口斷言絕對值。
    //
    // 期望值不從任何產出物或 production helper 取（不 import computeSignalScore），
    // 而是對 fixture 手算（這四維是演算法導出值，不是 fixture 原始欄位；Codex R12 更正）：
    // - 估值：PER 15 在自己 60D 序列的 0 分位 → 85。
    // - 成長：YoY 20、無連續成長歷史 → (20+50)/250*80 + 10 - 8 = 24.4（沒有取整）。
    // - 籌碼：fixture 沒有近期籌碼資料 → 40。風控：沒有有效報酬／PBR 扣分 → 70。
    // - 訊號分：value/growth/flow 各 0.3、risk 0.1 → 0.3*85 + 0.3*24.4 + 0.3*40 + 0.1*70 = 51.82 → 52。
    // R86 只釘最終的分數／動作／n/m，不宣稱四維 scorer 本身被證明正確（那不是本 PR 的不變式）。
    // - trigger：三條維度 trigger 各自「分數 ≥ 60 才 PASS」→ 估值 PASS、成長 FAIL、籌碼 FAIL → 1/3。
    // - 動作：label 主攻但 52 < 門檻 60 → 觀望。
    const DIMS = { value: 85, growth: ((20 + 50) / 250) * 80 + 10 - 8, flow: 40, risk: 70 }
    const SCORE = Math.round(0.3 * DIMS.value + 0.3 * DIMS.growth + 0.3 * DIMS.flow + 0.1 * DIMS.risk)
    const PASS = [DIMS.value, DIMS.growth, DIMS.flow].filter((d) => d >= 60).length
    const ACTION = '觀望'
    expect([SCORE, PASS]).toEqual([52, 1])

    const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    for (const { code, name } of run.roster) {
      // research-notes：`### code name` 那一段
      const notesBlock = run.notes.split(/\n(?=### )/).find((b) => b.startsWith(`### ${code} ${name}\n`))
      expect(notesBlock, `research-notes 缺 ${code}`).toBeTruthy()
      expect(notesBlock).toContain(`\n- signal_score: ${SCORE}\n`)
      expect(notesBlock).toContain(`\n- trade_action: ${ACTION}\n`)
      expect(notesBlock).toContain(`\n- triggers PASS: ${PASS}/3\n`)

      // trade-decision.md：`| code | name | label | status | score | **action** | …`
      const tradeRows = run.tradeDecisionMd.split('\n').filter((l) => l.startsWith(`| ${code} | ${name} |`))
      expect(tradeRows, `trade-decision 應剛好一列 ${code}`).toHaveLength(1)
      expect(tradeRows[0]).toMatch(new RegExp(`\\| ${SCORE} \\| \\*\\*${escapeRe(ACTION)}\\*\\* \\|`))

      // draft.md：`**code name** (label) ── 訊號分 N / action。rationale`
      const draftLines = run.draft.split('\n').filter((l) => l.startsWith(`**${code} ${name}**`))
      expect(draftLines, `draft 應剛好一行 ${code}`).toHaveLength(1)
      expect(draftLines[0]).toContain(`── 訊號分 ${SCORE} / ${ACTION}。`)

      // dashboard 真 HTML 的個股卡片（不是素材表）
      const card = run.dashboardHtml.match(
        new RegExp(`<article id="stock-${code}"[\\s\\S]*?</article>`)
      )?.[0]
      expect(card, `dashboard 缺 ${code} 卡片`).toBeTruthy()
      expect(card).toMatch(new RegExp(`<div class="score"><div class="v [a-z]*">${SCORE}</div>`))
      expect(card).toContain(`<span class="action wa">${ACTION}</span>`)
    }
  })

  it('R81 · dashboard 必須真的被 render 並寫出檔案', async () => {
    expect(run.runError).toBeUndefined()
    // `if (false && opts.renderDashboard !== false)` 這種 mutant 讓 cron 照樣 exit 0，
    // 但 `result.dashboard` 是 null、公開看板永遠不刷新（Codex R26 · R81）。
    expect(run.dashboardHtml).not.toBe(null)
    expect(run.result.dashboard).not.toBe(null)
    expect(run.result.dashboard.error).toBeUndefined()
    expect(run.result.dashboard.decisionCount).toBe(run.roster.length)
    expect(run.result.dashboard.outputPath).toBe(run.dashboardOutputPath)
    for (const { code } of run.roster) {
      expect(run.dashboardHtml).toContain(code)
    }
  })
})

// ── Retry 的 attempt_id 必須真的遞增（Codex R29 · survivor A）─────────────────
//
// 之前只有 resolver 的 unit test，以及所有 fixture 都是 fresh run（`a01`），
// 所以「把 `-a02` 改成 `-a99`」的 mutant 全綠——整條 end-to-end 路徑沒有 witness。
// 這裡真的跑**第二次** cron 到同一個輸出目錄，五個 sink 一起釘。
describe('retry 的 attempt_id 必須逐次遞增（a01→a02→a03，end-to-end）', () => {
  const RUN_ID = '20260601-1640'
  const parseRetryRoster = (markdown) =>
    markdown
      .split('\n')
      .map((line) => line.split('|').map((cell) => cell.trim()))
      .filter((cells) => cells.length > 4 && /^\d+$/.test(cells[1]) && /^\d{4}$/.test(cells[2]))
      .map((cells) => ({ code: cells[2], name: cells[3] }))
  /** @type {string[]} */
  const retryTmpRoots = []
  /** @type {any} */
  let second

  beforeAll(async () => {
    contextSummaryMock.mockImplementation(() => '產業: X')
    const tmp = await mkdtemp(path.join(tmpdir(), 'ctx-retry-'))
    retryTmpRoots.push(tmp)
    const outputRoot = path.join(tmp, 'docs/podcast')
    const healthPath = path.join(tmp, 'health/podcast-cron-latest.json')
    await mkdir(path.dirname(healthPath), { recursive: true })
    const universePath = path.join(tmp, 'tracking-universe.md')
    const universeMarkdown = await readFile(
      path.join(ROOT, 'docs/podcast/tracking-universe.md'),
      'utf8'
    )
    await writeFile(universePath, universeMarkdown)
    const opts = {
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: /** @type {const} */ ('V1'),
      outputRoot,
      healthPath,
      universePath,
      renderDashboard: /** @type {const} */ (false),
      notify: /** @type {const} */ (false),
      fetchSnapshot: async (/** @type {string} */ code) => ({
        fields: {
          price: 150 + Number(String(code).slice(-2)),
          foreign_net_shares: 1_000_000,
          per: 15,
          rev_yoy_pct: 20,
        },
        snapshot_as_of: '2026-05-29',
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }),
    }
    // setup 一拋整個 describe 會變 skipped，那條斷言就沒被執行到——
    // 而且會讓 runner 的 skipped-growth 檢查對**每一條** mutation 都判 INVALID。
    /** @type {any} */
    let first = null
    /** @type {any} */
    let second2 = null
    /** @type {any} */
    let result = null
    /** @type {unknown} */
    let runError
    /** @type {any[][]} */
    const perRunCaptured = []
    try {
      capturedTradeDecisions.length = 0
      first = await runPodcastCron(opts)
      perRunCaptured.push(capturedTradeDecisions.at(-1))
      second2 = await runPodcastCron(opts)
      perRunCaptured.push(capturedTradeDecisions.at(-1))
      // 第三次：resolver 的 unit test 只驗 a01/a02，E2E 之前也只跑兩次，
      // 所以「把 -a03 改成 -a99」是隱形的（Codex R30）。
      result = await runPodcastCron(opts)
      perRunCaptured.push(capturedTradeDecisions.at(-1))
    } catch (error) {
      runError = error
    }
    const safe = async (/** @type {() => Promise<any>} */ fn) => {
      try {
        return await fn()
      } catch {
        return null
      }
    }
    second = {
      runError,
      roster: parseRetryRoster(universeMarkdown),
      first,
      second: second2,
      result,
      health: await safe(async () => JSON.parse(await readFile(healthPath, 'utf8'))),
      // ⚠️ 讀**整份** run.log，不是只讀最後一筆。`.at(-1)` 只看得到第三次的最終狀態，
      // 「把第二次的 attempt_id 寫成 a01」完全隱形——但 run.log 是 append-only 證據，
      // 中間那筆錯了就是錯了（`mvp-cron-plan.md §151`，Codex R31）。
      runLogEntries: await safe(async () =>
        (await readFile(path.join(outputRoot, DAY, 'run.log.jsonl'), 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      ),
      history: await safe(async () =>
        JSON.parse(await readFile(result.decisionHistoryPath, 'utf8'))
      ),
      // 三次的 history **body** 都要讀回來。之前只比檔名、只讀第三份，
      // 所以「檔名還是 a02、body 卻寫成 a01」整條隱形——`resolveAttemptId` 讀的是檔名，
      // run.log 也還是對的，第三次照樣得到 a03（Codex R32 · R115）。
      historyBodies: await safe(async () =>
        Promise.all(
          [first, second2, result].map(async (r) =>
            JSON.parse(await readFile(r.decisionHistoryPath, 'utf8'))
          )
        )
      ),
      historyPaths: [first, second2, result].map((r) => r && r.decisionHistoryPath),
      perRunCaptured,
    }
  }, 180_000)

  afterAll(async () => {
    while (retryTmpRoots.length) {
      const dir = retryTmpRoots.pop()
      if (dir) await rm(dir, { recursive: true, force: true })
    }
  })

  it('a01 → a02 → a03 逐次遞增，五個 sink 全部一致', () => {
    expect(second.runError).toBeUndefined()
    expect(second.first.attemptId).toBe(`${RUN_ID}-a01`)
    expect(second.second.attemptId).toBe(`${RUN_ID}-a02`)
    const expected = `${RUN_ID}-a03`
    expect(second.result.attemptId).toBe(expected)
    expect(second.health.attempt_id).toBe(expected)
    // append-only：三筆都要在，而且順序就是 a01 → a02 → a03。
    expect(second.runLogEntries.map((e) => e.attempt_id)).toEqual([
      `${RUN_ID}-a01`,
      `${RUN_ID}-a02`,
      expected,
    ])
    expect(second.runLogEntries.at(-1).attempt_id).toBe(expected)
    expect(second.history.attempt_id).toBe(expected)
    // 檔名就是 attempt_id——同日重跑不得覆蓋前一次的證據。
    expect(path.basename(second.result.decisionHistoryPath)).toContain(expected)
    expect(second.result.decisionHistoryPath).not.toBe(second.first.decisionHistoryPath)
    expect(second.result.decisionHistoryPath).not.toBe(second.second.decisionHistoryPath)

    // 三份 body 逐一讀回：id、檔名與 body 必須一致，content_hash 也要自洽。
    expect(second.historyBodies.map((b) => b.attempt_id)).toEqual([
      `${RUN_ID}-a01`,
      `${RUN_ID}-a02`,
      expected,
    ])
    // ⚠️ 只驗 id ＋ hash 自洽不夠：保留正確 id、**重算一個有效 hash**、
    // 但把 `decision_rows` 清空——三個斷言全過（Codex R33）。
    // hash 自洽只證明「body 沒被事後竄改」，不證明「body 裡有東西」。
    const rosterCodes = second.roster.map((r) => r.code)
    for (const [i, body] of second.historyBodies.entries()) {
      expect(path.basename(second.historyPaths[i], '.json')).toBe(body.attempt_id)
      expect(hasValidDecisionHistoryContentHash(body)).toBe(true)
      expect(body.run_id).toBe(RUN_ID)
      // 內容也要在：逐份都必須是完整 roster，且每列帶得起 history schema。
      expect(body.decision_rows.map((r) => String(r.code))).toEqual(rosterCodes)
      for (const row of body.decision_rows) {
        expect(row.chip.rationale).not.toBe('')
        expect(typeof row.action.primary).toBe('string')
        expect(row.action.primary).not.toBe('')
        expect(row.snapshot_as_of).toBe('2026-05-29')
      }
      // ⚠️ 上面那些是「挑欄位」——只要有一個沒被斷言的語義欄位被改掉就溜過去（Codex R34 · S7）。
      // 這一條是「writer 有沒有忠實寫入」：把 production 手上的那批 row 用**同一支 builder**
      // 投影一次，跟寫出去的 body 逐位元比。兩者互補：上面證「寫入前語義正確」，
      // 這裡證「寫入過程沒動過手腳」。
      expect(body.decision_rows).toEqual(
        second.perRunCaptured[i].map((row) => buildDecisionHistoryRow(row))
      )
      // ⚠️ 上面那條用的是**同一支 builder** 算 expected，所以 builder 自己被改時兩邊會一起變
      //（Codex R35 裁決 4：那是 common-mode，只證得了「writer 沒事後竄改」）。
      // 這裡再寫一份**測試自己的映射**，直接對 captured 的 raw production row 比對。
      const rawRows = second.perRunCaptured[i]
      expect(body.decision_rows.length).toBe(rawRows.length)
      body.decision_rows.forEach((hRow, ri) => {
        const raw = rawRows[ri]
        expect(hRow.code).toBe(raw.code)
        expect(hRow.name).toBe(raw.name)
        expect(hRow.action.primary).toBe(raw.trade_action.primary)
        expect(hRow.action.secondary).toBe(raw.trade_action.secondary ?? null)
        expect(hRow.action.rationale).toBe(raw.trade_action.rationale)
        expect(hRow.chip.regime).toBe(raw.chip_regime?.regime ?? '投機')
        expect(hRow.chip.confidence).toBe(raw.chip_regime_meta?.confidence ?? 'none')
        expect(hRow.chip.rationale).toBe(raw.chip_regime?.rationale ?? '')
        expect(hRow.snapshot_as_of).toBe(raw.data_quality?.snapshot_as_of ?? null)
        expect(hRow.snapshot_freshness_status).toBe(
          raw.data_quality?.snapshot_freshness_status ?? 'missing'
        )
        expect(hRow.raw_eligibility.base_action_primary).toBe(
          raw.decision_history?.raw_eligibility?.base_action_primary ?? raw.trade_action.primary
        )
        expect(hRow.raw_eligibility.eligible_for_momentum_rerating).toBe(
          raw.decision_history?.raw_eligibility?.eligible_for_momentum_rerating === true
        )
      })
    }
  })
})

// ── history 的正分支（Codex R31 · R113）────────────────────────────────────
//
// 預設 fixture 的 `eligible_for_momentum_rerating` 每一列都剛好是 `false`，
// 所以「把它污染成 false」是 no-op——R111 殺的是那個 default，不是 semantic boundary。
// 這支用**會讓它為 true** 的合法輸入：籌碼 `吸籌`（法人買超 + 千張大戶持股上升）
// 但基本面差到 action 落在 `觀望`，正好命中
// `chipIsAccumulation && primary === '觀望' && !degraded && !extremeCap`。
describe('history 的 raw_eligibility 正分支必須原樣寫出', () => {
  /** @type {string[]} */
  const accTmpRoots = []
  /** @type {any} */
  let acc

  beforeAll(async () => {
    contextSummaryMock.mockImplementation(() => '產業: X')
    const tmp = await mkdtemp(path.join(tmpdir(), 'ctx-accum-'))
    accTmpRoots.push(tmp)
    const outputRoot = path.join(tmp, 'docs/podcast')
    const healthPath = path.join(tmp, 'health/podcast-cron-latest.json')
    await mkdir(path.dirname(healthPath), { recursive: true })
    const universePath = path.join(tmp, 'tracking-universe.md')
    await writeFile(
      universePath,
      await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    )
    /** @type {unknown} */
    let runError
    /** @type {any} */
    let result = null
    try {
      result = await runPodcastCron({
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot,
        healthPath,
        universePath,
        renderDashboard: false,
        notify: false,
        fetchSnapshot: async () => ({
          // per 高、營收衰退 → 估值/成長分數低 → action 落在 `觀望`
          fields: { price: 150, foreign_net_shares: 5_000_000, per: 200, rev_yoy_pct: -30 },
          series: {
            foreignRecent5d: [400, 400, 400, 400, 400],
            foreignHistory60d: Array.from({ length: 60 }, () => 400),
            investmentRecent5d: [100, 100, 100, 100, 100],
            largeHolderPctPointChange: 1.5,
            priceHistory60d: Array.from({ length: 60 }, (_, i) => 150 + (i % 3)),
            perHistory60d: Array.from({ length: 60 }, (_, i) => 15 + (i % 2) * 0.1),
          },
          snapshot_as_of: '2026-05-29',
          snapshot_freshness_status: 'fresh',
          snapshot_lag_trading_days: 1,
          sources: ['FinMind'],
          rateLimited: [],
          failed: [],
        }),
      })
    } catch (error) {
      runError = error
    }
    acc = {
      runError,
      result,
      history: result
        ? await readFile(result.decisionHistoryPath, 'utf8')
            .then(JSON.parse)
            .catch(() => null)
        : null,
    }
  }, 180_000)

  afterAll(async () => {
    while (accTmpRoots.length) {
      const dir = accTmpRoots.pop()
      if (dir) await rm(dir, { recursive: true, force: true })
    }
  })

  it('吸籌 + 觀望 時，四個 raw_eligibility 旗標與 chip 都要是正值', () => {
    expect(acc.runError).toBeUndefined()
    expect(acc.history.decision_rows.length).toBeGreaterThan(0)
    for (const row of acc.history.decision_rows) {
      expect(row.chip.regime).toBe('吸籌')
      expect(row.chip.confidence).toBe('confirmed')
      expect(row.raw_eligibility.chip_accumulation).toBe(true)
      // 這一格就是 R113：預設 fixture 恆為 false，污染成 false 是 no-op。
      expect(row.raw_eligibility.eligible_for_momentum_rerating).toBe(true)
      expect(row.raw_eligibility.decision_gate_passed).toBe(true)
      assertEligibilityWiring(row)
      expect(row.raw_eligibility.base_action_primary).toBe('觀望')
      expect(row.hard_stop.triggered).toBe(false)
    }
  })
})

// ── hard_stop 的正分支 ──────────────────────────────────────────────────────
//
// `hard_stop.triggered === false` 也是 default——只釘它就跟 R113 犯同一個錯
// （釘一個 default，污染成 default 是 no-op）。這支用會讓它為 true 的合法輸入：
// 外資／投信雙賣超 + 千張大戶持股下降 → `出貨` confirmed → `confirmed_distribution`。
describe('history 的 hard_stop 正分支必須原樣寫出', () => {
  /** @type {string[]} */
  const distTmpRoots = []
  /** @type {any} */
  let dist

  beforeAll(async () => {
    contextSummaryMock.mockImplementation(() => '產業: X')
    const tmp = await mkdtemp(path.join(tmpdir(), 'ctx-dist-'))
    distTmpRoots.push(tmp)
    const outputRoot = path.join(tmp, 'docs/podcast')
    const healthPath = path.join(tmp, 'health/podcast-cron-latest.json')
    await mkdir(path.dirname(healthPath), { recursive: true })
    const universePath = path.join(tmp, 'tracking-universe.md')
    await writeFile(
      universePath,
      await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    )
    /** @type {unknown} */
    let runError
    /** @type {any} */
    let result = null
    try {
      result = await runPodcastCron({
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot,
        healthPath,
        universePath,
        renderDashboard: false,
        notify: false,
        fetchSnapshot: async () => ({
          fields: { price: 150, foreign_net_shares: -5_000_000, per: 15, rev_yoy_pct: 20 },
          series: {
            foreignRecent5d: [-400, -400, -400, -400, -400],
            foreignHistory60d: Array.from({ length: 60 }, () => -400),
            investmentRecent5d: [-100, -100, -100, -100, -100],
            largeHolderPctPointChange: -1.5,
            priceHistory60d: Array.from({ length: 60 }, (_, i) => 150 + (i % 3)),
            perHistory60d: Array.from({ length: 60 }, (_, i) => 15 + (i % 2) * 0.1),
          },
          snapshot_as_of: '2026-05-29',
          snapshot_freshness_status: 'fresh',
          snapshot_lag_trading_days: 1,
          sources: ['FinMind'],
          rateLimited: [],
          failed: [],
        }),
      })
    } catch (error) {
      runError = error
    }
    dist = {
      runError,
      result,
      history: result
        ? await readFile(result.decisionHistoryPath, 'utf8')
            .then(JSON.parse)
            .catch(() => null)
        : null,
    }
  }, 180_000)

  afterAll(async () => {
    while (distTmpRoots.length) {
      const dir = distTmpRoots.pop()
      if (dir) await rm(dir, { recursive: true, force: true })
    }
  })

  it('出貨 confirmed 時，confirmed_distribution 與 triggered 都要是 true', () => {
    expect(dist.runError).toBeUndefined()
    expect(dist.history.decision_rows.length).toBeGreaterThan(0)
    for (const row of dist.history.decision_rows) {
      expect(row.chip.regime).toBe('出貨')
      expect(row.chip.confidence).toBe('confirmed')
      expect(row.hard_stop.confirmed_distribution).toBe(true)
      expect(row.hard_stop.triggered).toBe(true)
      // 反向也釘：這個 fixture 不該觸發另外兩個 hard stop，
      // 否則「triggered 為 true」可能是別的原因湊出來的。
      expect(row.hard_stop.data_quality_gate).toBe(false)
      expect(row.hard_stop.extreme_cap).toBe(false)
      expect(row.raw_eligibility.chip_accumulation).toBe(false)
      // eligibility 的四個 conjunct 要**各自**被隔離：這支 fixture 只讓其中一個為 false，
      // 其餘三個為 true，所以拿掉那一個 conjunct 就會讓 eligible 變成 true → 紅（Codex R34 · S2-S5）。
      expect(row.raw_eligibility.eligible_for_momentum_rerating).toBe(false)
      assertEligibilityWiring(row)
    }
  })
})

// ── hard_stop 的另外兩個分支（Codex R33）────────────────────────────────────
//
// 只驗 `confirmed_distribution` 不夠：`dataQualityGate` 與 `extremeCap` 各自的
// clean mutant 都能在 51/51、185/185 之下存活。三個成分要各自有正分支 fixture。
describe('hard_stop 的 dataQualityGate 與 extremeCap 分支', () => {
  /** @type {string[]} */
  const roots = []
  const ACC_SERIES = {
    foreignRecent5d: [400, 400, 400, 400, 400],
    foreignHistory60d: Array.from({ length: 60 }, () => 400),
    investmentRecent5d: [100, 100, 100, 100, 100],
    largeHolderPctPointChange: 1.5,
    priceHistory60d: Array.from({ length: 60 }, (_, i) => 150 + (i % 3)),
    perHistory60d: Array.from({ length: 60 }, (_, i) => 15 + (i % 2) * 0.1),
  }

  const runWith = async (snapshot) => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'ctx-hs-'))
    roots.push(tmp)
    const outputRoot = path.join(tmp, 'docs/podcast')
    const healthPath = path.join(tmp, 'health/podcast-cron-latest.json')
    await mkdir(path.dirname(healthPath), { recursive: true })
    const universePath = path.join(tmp, 'tracking-universe.md')
    await writeFile(
      universePath,
      await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    )
    const result = await runPodcastCron({
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot,
      healthPath,
      universePath,
      renderDashboard: false,
      notify: false,
      fetchSnapshot: async () => snapshot,
    })
    return JSON.parse(await readFile(result.decisionHistoryPath, 'utf8'))
  }

  afterAll(async () => {
    while (roots.length) {
      const dir = roots.pop()
      if (dir) await rm(dir, { recursive: true, force: true })
    }
  })

  it('snapshot 過期 → decision gate 降級 → data_quality_gate 與 triggered 皆 true', async () => {
    contextSummaryMock.mockImplementation(() => '產業: X')
    const history = await runWith({
      fields: { price: 150, foreign_net_shares: 5_000_000, per: 15, rev_yoy_pct: 20 },
      series: ACC_SERIES,
      snapshot_as_of: '2026-05-01',
      snapshot_freshness_status: 'stale',
      snapshot_lag_trading_days: 20,
      sources: ['FinMind'],
      rateLimited: [],
      failed: [],
    })
    expect(history.decision_rows.length).toBeGreaterThan(0)
    for (const row of history.decision_rows) {
      expect(row.hard_stop.data_quality_gate).toBe(true)
      expect(row.hard_stop.triggered).toBe(true)
      // 另外兩個成分必須是 false——否則 `triggered` 為 true 可能是別的原因湊出來的。
      expect(row.hard_stop.extreme_cap).toBe(false)
      expect(row.hard_stop.confirmed_distribution).toBe(false)
      expect(row.raw_eligibility.decision_gate_passed).toBe(false)
      // eligibility 的四個 conjunct 要**各自**被隔離：這支 fixture 只讓其中一個為 false，
      // 其餘三個為 true，所以拿掉那一個 conjunct 就會讓 eligible 變成 true → 紅（Codex R34 · S2-S5）。
      expect(row.raw_eligibility.eligible_for_momentum_rerating).toBe(false)
      assertEligibilityWiring(row)
    }
  }, 180_000)

  it('投機 + 非觀望（兩個 conjunct 皆 false）時，eligibility 的 wiring 仍要對得上', async () => {
    // caller 把四個布林餵給述詞的那段 wiring，只有「非吸籌 **且** 非觀望」這一格
    // 才驗得到聯動重映射（Codex R36 · R130）。既有 fixture 全都至少有一邊是 true：
    // 出貨系列的 action 被籌碼 cap 成觀望、加碼系列是吸籌。
    // 這支不給籌碼序列（regime 落在投機）＋ 基本面好（action 落在維持）。
    contextSummaryMock.mockImplementation(() => '產業: X')
    const history = await runWith({
      fields: { price: 150, foreign_net_shares: 1_000_000, per: 8, rev_yoy_pct: 60 },
      series: {
        priceHistory60d: Array.from({ length: 60 }, (_, i) => 150 + (i % 3)),
        perHistory60d: Array.from({ length: 60 }, () => 20),
        perHistory3y: Array.from({ length: 36 }, () => 20),
        revYoYHistory12m: Array.from({ length: 12 }, () => 10),
      },
      snapshot_as_of: '2026-05-29',
      snapshot_freshness_status: 'fresh',
      snapshot_lag_trading_days: 1,
      sources: ['FinMind'],
      rateLimited: [],
      failed: [],
    })
    expect(history.decision_rows.length).toBeGreaterThan(0)
    const nonWaiting = history.decision_rows.filter((r) => r.action.primary !== '觀望')
    // 這支必須真的產出「非吸籌 + 非觀望」的列，否則這條斷言沒有鑑別力。
    expect(nonWaiting.length).toBeGreaterThan(0)
    for (const row of nonWaiting) {
      expect(row.chip.regime).toBe('投機')
      expect(row.raw_eligibility.chip_accumulation).toBe(false)
      expect(row.raw_eligibility.eligible_for_momentum_rerating).toBe(false)
      assertEligibilityWiring(row)
    }
    for (const row of history.decision_rows) assertEligibilityWiring(row)
  }, 180_000)

  it('兩個 hard stop 成分同時為真時，triggered 仍必須是 true', async () => {
    // zero/singleton 都對、只有**雙真**時寫成 false 的 mutant，之前全綠——
    // 因為沒有任何 fixture 讓兩個成分同時成立（Codex R34 · S6）。
    // 這支同時給「出貨 confirmed」與「snapshot 過期」。
    contextSummaryMock.mockImplementation(() => '產業: X')
    const history = await runWith({
      fields: { price: 150, foreign_net_shares: -5_000_000, per: 15, rev_yoy_pct: 20 },
      series: {
        foreignRecent5d: [-400, -400, -400, -400, -400],
        foreignHistory60d: Array.from({ length: 60 }, () => -400),
        investmentRecent5d: [-100, -100, -100, -100, -100],
        largeHolderPctPointChange: -1.5,
        priceHistory60d: Array.from({ length: 60 }, (_, i) => 150 + (i % 3)),
        perHistory60d: Array.from({ length: 60 }, (_, i) => 15 + (i % 2) * 0.1),
      },
      snapshot_as_of: '2026-05-01',
      snapshot_freshness_status: 'stale',
      snapshot_lag_trading_days: 20,
      sources: ['FinMind'],
      rateLimited: [],
      failed: [],
    })
    expect(history.decision_rows.length).toBeGreaterThan(0)
    for (const row of history.decision_rows) {
      expect(row.hard_stop.data_quality_gate).toBe(true)
      expect(row.hard_stop.confirmed_distribution).toBe(true)
      expect(row.hard_stop.extreme_cap).toBe(false)
      // 兩個成分同時為真 → 聚合值仍是 true。
      expect(row.hard_stop.triggered).toBe(true)
      // 這支同時也是 eligibility 的**兩個 conjunct 皆 false** 的情境
      //（非吸籌 ＋ 已降級）。把 `&&` 換成 `||` 這類 mutant 只有多重否定的組合抓得到。
      expect(row.raw_eligibility.chip_accumulation).toBe(false)
      expect(row.raw_eligibility.decision_gate_passed).toBe(false)
      expect(row.raw_eligibility.eligible_for_momentum_rerating).toBe(false)
      assertEligibilityWiring(row)
    }
  }, 180_000)

  it('基本面好 → base_action_primary 有非「觀望」的值，且逐列對得上 health', async () => {
    // `raw_eligibility.base_action_primary` 之前只在 `觀望` 這個值上被驗過。
    // 全部 fixture 都是同一個值的話，「把它寫死成觀望」就是 no-op——
    // 跟 R113 / R114 同一類錯（Claude 自補，回應 Codex R33 的第 4 題）。
    contextSummaryMock.mockImplementation(() => '產業: X')
    const history = await runWith({
      // per 低、營收高成長 → 估值與成長分數高，action 會落在 `加碼`
      fields: { price: 150, foreign_net_shares: 5_000_000, per: 8, rev_yoy_pct: 60 },
      series: {
        ...ACC_SERIES,
        perHistory60d: Array.from({ length: 60 }, () => 20),
        perHistory3y: Array.from({ length: 36 }, () => 20),
        revYoYHistory12m: Array.from({ length: 12 }, () => 10),
      },
      snapshot_as_of: '2026-05-29',
      snapshot_freshness_status: 'fresh',
      snapshot_lag_trading_days: 1,
      sources: ['FinMind'],
      rateLimited: [],
      failed: [],
    })
    const bases = history.decision_rows.map((r) => r.raw_eligibility.base_action_primary)
    expect(bases.length).toBeGreaterThan(0)
    // 至少要有一列不是 `觀望`，這條斷言才有鑑別力。
    expect(bases.some((b) => b !== '觀望')).toBe(true)
    expect(bases).toContain('加碼')
    // 而且逐列必須等於同一列的 action.primary（fallback 也是走這個值，所以兩邊必須一致）。
    for (const row of history.decision_rows) {
      expect(row.raw_eligibility.base_action_primary).toBe(row.action.primary)
      assertEligibilityWiring(row)
      if (row.action.primary !== '觀望') {
        // eligibility 的四個 conjunct 要**各自**被隔離：這支 fixture 只讓其中一個為 false，
        // 其餘三個為 true，所以拿掉那一個 conjunct 就會讓 eligible 變成 true → 紅（Codex R34 · S2-S5）。
        expect(row.raw_eligibility.eligible_for_momentum_rerating).toBe(false)
        assertEligibilityWiring(row)
      }
    }
  }, 180_000)

  it('一個月漲逾 50% 且 PBR > 8 → extreme_cap 與 triggered 皆 true', async () => {
    contextSummaryMock.mockImplementation(() => '產業: X')
    const history = await runWith({
      fields: {
        price: 200,
        adjusted_price: 200,
        pbr: 12,
        foreign_net_shares: 5_000_000,
        per: 200,
        rev_yoy_pct: -30,
      },
      series: {
        ...ACC_SERIES,
        adjustedPriceHistory20d: Array.from({ length: 20 }, (_, i) => 100 + i * 5),
        adjustedPriceHistory60d: Array.from({ length: 60 }, (_, i) => 100 + i * 1.7),
        adjustedPriceBasis: 'adjusted',
        pbrHistory3y: Array.from({ length: 36 }, () => 3),
      },
      snapshot_as_of: '2026-05-29',
      snapshot_freshness_status: 'fresh',
      snapshot_lag_trading_days: 1,
      sources: ['FinMind'],
      rateLimited: [],
      failed: [],
    })
    expect(history.decision_rows.length).toBeGreaterThan(0)
    for (const row of history.decision_rows) {
      expect(row.hard_stop.extreme_cap).toBe(true)
      expect(row.hard_stop.triggered).toBe(true)
      expect(row.hard_stop.data_quality_gate).toBe(false)
      expect(row.hard_stop.confirmed_distribution).toBe(false)
      // 這支 fixture 是吸籌 + 觀望 + 未降級，只有 extremeCap 為 true，
      // 所以 `!extremeCap` 這個 conjunct 被拿掉時 eligible 會翻成 true。
      expect(row.raw_eligibility.chip_accumulation).toBe(true)
      expect(row.raw_eligibility.decision_gate_passed).toBe(true)
      expect(row.raw_eligibility.base_action_primary).toBe('觀望')
      expect(row.raw_eligibility.eligible_for_momentum_rerating).toBe(false)
      assertEligibilityWiring(row)
    }
  }, 180_000)
})

// ── R87：換脈絡時，所有實際寫出的產物都要逐字相同（Codex R14 裁定的 closure 範圍）────
//
// 不變式是「脈絡佐證不得改變輸出」。R86 釘列的絕對值（抓共同損壞），這裡釘差異：
// 固定其餘輸入、只換脈絡，決策表／摘要／兩份 dashboard HTML／health／decision-history
// 必須 byte 相同；research-notes 只准那一行 sidecar 不同。
// 實測：Date 固定後，同脈絡跑兩次七種產物零差異，所以這裡**沒有任何正規化**——
// 唯一的排除是 notes 裡以精確前綴開頭、每檔恰一行的 sidecar。
describe('R87 · 換脈絡時每個實際寫出的產物都逐字相同（notes 的 sidecar 行除外）', () => {
  const SIDECAR = '- 脈絡(佐證·不影響決策): '
  const withoutSidecar = (notes) =>
    notes
      .split('\n')
      .filter((line) => !line.startsWith(SIDECAR))
      .join('\n')
  const sidecarLines = (notes) => notes.split('\n').filter((line) => line.startsWith(SIDECAR))
  const ARTIFACTS = ['trade', 'draft', 'html', 'publishedHtml', 'health', 'history']

  /** @type {any} */
  let baseline
  /** @type {number} */
  let rosterSize = 0

  beforeAll(async () => {
    baseline = await runFull(null)
    rosterSize = JSON.parse(baseline.health).decision_rows.length
  }, 120_000)

  it('baseline 本身有料：dashboard 真的 render、每檔都有 sidecar 行且是「—」', () => {
    expect(baseline.result.dashboard).not.toBe(null)
    expect(baseline.result.dashboard.error).toBeUndefined()
    expect(rosterSize).toBeGreaterThan(0)
    expect(baseline.html).toContain('<article id="stock-')
    expect(sidecarLines(baseline.notes)).toEqual(Array(rosterSize).fill(`${SIDECAR}—`))
  })

  it.each([...SUMMARIES.map((summary, i) => [`CTX_MATRIX[${i}]`, summary]), ['SUPERSET', SUPERSET]])(
    '%s：產物與無脈絡時逐字相同',
    async (_label, summary) => {
      const run = await runFull(summary)
      for (const key of ARTIFACTS) expect(run[key], key).toBe(baseline[key])
      expect(withoutSidecar(run.notes)).toBe(withoutSidecar(baseline.notes))
      // sidecar 本身也要對：每檔恰一行、內容就是這次給的脈絡（沒有就是「—」）。
      expect(sidecarLines(run.notes)).toEqual(Array(rosterSize).fill(`${SIDECAR}${summary || '—'}`))
    },
    120_000
  )
})
