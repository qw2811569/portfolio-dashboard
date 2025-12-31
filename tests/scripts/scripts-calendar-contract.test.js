// @ts-check
// followups #25 的見證：從程序外跑真的 CLI，用固定時鐘（tests/fixtures/fixed-clock-preload.mjs、假 `date`）
// 在不同主機時區下讀它的輸出、寫出的檔與 exit。期望值全部寫死在表裡，不呼叫被測程式用的 formatter。
// 設計與簽字：.tmp/scripts-utc-today/discussion.md R1–R3。
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const PRELOAD = path.join(ROOT, 'tests/fixtures/fixed-clock-preload.mjs')
const HOST_TZS = ['UTC', 'Pacific/Honolulu', 'Asia/Taipei']

let dir = ''
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})
const tempDir = (/** @type {string} */ prefix) => {
  dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  return dir
}

/** 用固定時鐘跑一支 node 腳本 */
const runNode = (
  /** @type {string} */ script,
  /** @type {string[]} */ args,
  /** @type {{ cwd: string, clock: string, tz: string }} */ opts
) =>
  spawnSync(process.execPath, ['--import', PRELOAD, path.join(ROOT, script), ...args], {
    cwd: opts.cwd,
    env: { ...process.env, FIXED_CLOCK_ISO: opts.clock, TZ: opts.tz },
    encoding: 'utf8',
  })

// 現在（UTC instant）→ 台北日、台北前一日。表是手寫的，不是算出來的。
const TAIPEI_DAYS = [
  ['2026-09-30T15:59:59Z', '2026-09-30', '2026-09-29'], // 台北 23:59:59
  ['2026-09-30T16:00:00Z', '2026-10-01', '2026-09-30'], // 台北 00:00
  ['2026-09-30T23:59:59Z', '2026-10-01', '2026-09-30'], // 台北 07:59:59，UTC 還是 09-30
  ['2026-10-01T00:00:00Z', '2026-10-01', '2026-09-30'], // 台北 08:00
  ['2026-12-31T16:00:00Z', '2027-01-01', '2026-12-31'], // 跨年
  ['2028-02-28T16:00:00Z', '2028-02-29', '2028-02-28'], // 閏日
]

describe('check-eslint-disable-expiry：expires 是台北日、含當天', () => {
  const cases = TAIPEI_DAYS.flatMap(([clock, today, yesterday]) =>
    HOST_TZS.map((tz) => /** @type {const} */ ([clock, tz, today, yesterday]))
  )
  it.each(cases)(
    '現在 %s、主機 TZ=%s → today=%s，到期日＝今天仍有效、＝昨天已過期',
    (clock, tz, today, yesterday) => {
      const cwd = tempDir('expiry-')
      mkdirSync(path.join(cwd, 'src'))
      writeFileSync(
        path.join(cwd, 'src/a.js'),
        `// eslint-disable-next-line no-console -- expires=${yesterday} reason=witness\n` +
          `// eslint-disable-next-line no-alert -- expires=${today} reason=witness\n`
      )
      const r = runNode('scripts/check-eslint-disable-expiry.mjs', ['--json'], { cwd, clock, tz })
      expect(r.status, r.stderr).toBe(0)
      const out = JSON.parse(r.stdout)
      expect(out.today).toBe(today)
      expect(out.calendar).toBe('Asia/Taipei')
      expect(out.expired.map((/** @type {any} */ f) => f.expires)).toEqual([yesterday])
      expect(out.upcoming.map((/** @type {any} */ f) => f.expires)).toEqual([today])
    }
  )

  it('--strict：台北 2026-10-01 00:30 時 expires=2026-09-30 → exit 1，訊息標台北日曆', () => {
    const cwd = tempDir('expiry-')
    mkdirSync(path.join(cwd, 'src'))
    writeFileSync(
      path.join(cwd, 'src/a.js'),
      '// eslint-disable-next-line no-console -- expires=2026-09-30 reason=witness\n'
    )
    const r = runNode('scripts/check-eslint-disable-expiry.mjs', ['--strict'], {
      cwd,
      clock: '2026-09-30T16:30:00Z',
      tz: 'UTC',
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('past today=2026-10-01 (Asia/Taipei)')
  })
})

// 8 種 date：合法歷史日、週末日照收；缺、空白、2/30、true、陣列、物件跳過。
const FACTS = [
  { title: '缺日期的舊新聞', impact: 'positive' },
  { title: '合法歷史日', impact: 'positive', date: '2025-12-31' },
  { title: '週末新聞', impact: 'negative', date: '2026-10-03' },
  { title: '空白日期', impact: 'positive', date: '  ' },
  { title: '不存在的日子', impact: 'positive', date: '2026-02-30' },
  { title: '布林日期', impact: 'positive', date: true },
  { title: '陣列日期', impact: 'positive', date: ['2026-10-01'] },
  { title: '物件日期', impact: 'positive', date: {} },
]
const SKIP_REASONS = [
  '跳過第 1 則「缺日期的舊新聞」：沒有 date',
  '跳過第 4 則「空白日期」：date 是空白',
  '跳過第 5 則「不存在的日子」：date「2026-02-30」不是合法日期',
  '跳過第 6 則「布林日期」：date 不是字串（boolean）',
  '跳過第 7 則「陣列日期」：date 不是字串（array）',
  '跳過第 8 則「物件日期」：date 不是字串（object）',
]

describe('news importer：date 是事實日，缺或不合法就不匯入、不補匯入當下的日期', () => {
  const importInto = (/** @type {string[]} */ argsBeforeFile) => {
    const cwd = tempDir('news-')
    mkdirSync(path.join(cwd, 'src/data'), { recursive: true })
    writeFileSync(path.join(cwd, 'news.json'), JSON.stringify({ facts: FACTS }))
    const script = argsBeforeFile.length
      ? 'scripts/import-gemini-research.js'
      : 'scripts/import-gemini-news.js'
    // 台北 2026-10-01 00:30（UTC 還是 09-30）：舊碼會把缺日期的新聞寫成 2026-09-30
    const r = runNode(script, [...argsBeforeFile, 'news.json'], {
      cwd,
      clock: '2026-09-30T16:30:00Z',
      tz: 'Asia/Taipei',
    })
    expect(r.status, r.stderr).toBe(0)
    const events = JSON.parse(readFileSync(path.join(cwd, 'src/data/events.json'), 'utf8'))
    return { r, events }
  }

  it.each([
    ['import-gemini-news.js', []],
    ['import-gemini-research.js news', ['news']],
  ])('%s：只寫入兩則有合法事實日的、原字串保留，逐則印跳過原因與總數', (_label, args) => {
    const { r, events } = importInto(args)
    expect(events.map((/** @type {any} */ e) => [e.title, e.date])).toEqual([
      ['合法歷史日', '2025-12-31'],
      ['週末新聞', '2026-10-03'],
    ])
    for (const line of SKIP_REASONS) expect(r.stdout).toContain(line)
    expect(r.stdout).toContain('缺事實日或日期不合法、不匯入：6 則')
  })

  it('research importer 的 id 用原本位置：前面被跳過，後面合法的 id 不位移', () => {
    const { events } = importInto(['news'])
    expect(events.map((/** @type {any} */ e) => e.id)).toEqual(['gemini-news-1', 'gemini-news-2'])
  })
})

describe('gemini-usage-status：今天是 UTC 日桶（log 是 UTC timestamp）', () => {
  const realDate = execFileSync('sh', ['-c', 'command -v date'], { encoding: 'utf8' }).trim()
  const LOG = [
    ['2026-09-29T23:59:59Z', 'gemini-2.5-flash'],
    ['2026-09-30T10:00:00Z', 'gemini-2.5-flash'],
    ['2026-09-30T20:00:00Z', 'gemini-2.5-flash'],
    ['2026-10-01T00:00:00Z', 'gemini-2.5-flash'],
  ]

  const runStatus = (
    /** @type {number} */ epoch,
    /** @type {string} */ tz,
    softLimit = '40',
    /** @type {string[][] | null} */ log = LOG
  ) => {
    const home = tempDir('usage-')
    mkdirSync(path.join(home, '.gemini'))
    // log 為 null＝沒有 log 檔
    if (log) {
      writeFileSync(
        path.join(home, '.gemini/usage-log.tsv'),
        log.map(([ts, model]) => `${ts}\t${model}\tprompt\twitness\t/tmp\n`).join('')
      )
    }
    // 假 date：把「現在」換成固定 epoch，其餘參數照原樣交給真的 date（GNU 用 -d @，BSD 用 -r）
    const bin = path.join(home, 'bin')
    mkdirSync(bin)
    writeFileSync(
      path.join(bin, 'date'),
      `#!/bin/sh\nif ${realDate} --version >/dev/null 2>&1; then exec ${realDate} -d "@${epoch}" "$@"; ` +
        `else exec ${realDate} -r "${epoch}" "$@"; fi\n`
    )
    chmodSync(path.join(bin, 'date'), 0o755)
    return spawnSync('bash', [path.join(ROOT, 'scripts/gemini-usage-status.sh')], {
      env: {
        ...process.env,
        HOME: home,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        TZ: tz,
        GEMINI_HIGH_MODEL: 'gemini-2.5-flash',
        GEMINI_HIGH_MODEL_SOFT_LIMIT_PER_DAY: softLimit,
      },
      encoding: 'utf8',
    })
  }

  // 1790785800 ＝ 2026-09-30T16:30:00Z（台北 10-01 00:30）；1790812800 ＝ 2026-10-01T00:00:00Z
  it.each(HOST_TZS)('UTC 2026-09-30 16:30、主機 TZ=%s → 只數 09-30 那兩列', (tz) => {
    const r = runStatus(1790785800, tz)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('Date (UTC): 2026-09-30')
    expect(r.stdout).toContain('UTC-day launches: 2')
    expect(r.stdout).toContain('gemini-2.5-flash launches this UTC day: 2/40')
  })

  it.each(HOST_TZS)('UTC 2026-10-01 00:00、主機 TZ=%s → 只數 00:00:00Z 那一列', (tz) => {
    const r = runStatus(1790812800, tz)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('Date (UTC): 2026-10-01')
    expect(r.stdout).toContain('UTC-day launches: 1')
  })

  it.each([
    ['2', 'reached soft budget'],
    ['3', 'high usage'],
    ['40', 'healthy'],
  ])('軟預算 %s／day、當日 2 次 → %s', (limit, status) => {
    const r = runStatus(1790785800, 'Asia/Taipei', limit)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain(`status: ${status}`)
  })

  // Codex R5 BOUNDARY_MATRIX：沒有 log、空 log、多個 model
  it('沒有 log 檔 → 印「No Gemini usage log yet.」、exit 0', () => {
    const r = runStatus(1790785800, 'Asia/Taipei', '40', null)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout.trim()).toBe('No Gemini usage log yet.')
  })

  it('空 log → UTC-day launches 0、軟預算 0/40', () => {
    const r = runStatus(1790785800, 'Asia/Taipei', '40', [])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('UTC-day launches: 0')
    expect(r.stdout).toContain('gemini-2.5-flash launches this UTC day: 0/40')
  })

  it('多個 model：總數算全部、軟預算只算 primary', () => {
    const r = runStatus(1790785800, 'Pacific/Honolulu', '40', [
      ...LOG,
      ['2026-09-30T12:00:00Z', 'gemini-3-flash'],
    ])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('UTC-day launches: 3')
    expect(r.stdout).toContain('gemini-3-flash\t1')
    expect(r.stdout).toContain('gemini-2.5-flash launches this UTC day: 2/40')
  })
})
