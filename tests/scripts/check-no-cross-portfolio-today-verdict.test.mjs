import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { scanFiles } from '../../scripts/check-no-cross-portfolio-today-verdict.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const GATE = path.join(repoRoot, 'scripts/check-no-cross-portfolio-today-verdict.mjs')

function runGate() {
  try {
    return {
      code: 0,
      out: execFileSync(process.execPath, [GATE], { cwd: repoRoot, encoding: 'utf8' }),
    }
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout || ''}${error.stderr || ''}` }
  }
}

describe('check-no-cross-portfolio-today-verdict', () => {
  it('passes on the real tree, having scanned a real number of files, and names what it cannot catch', () => {
    const { code, out } = runGate()
    expect(code, out).toBe(0)
    const counts = out.match(/掃過 src\/ (\d+) 檔、tests\/e2e\/ (\d+) 檔/u)
    expect(counts, out).not.toBeNull()
    // a gate that scanned nothing would also print OK
    expect(Number(counts[1])).toBeGreaterThan(300)
    expect(Number(counts[2])).toBeGreaterThan(40)
    expect(out).toContain('換說法')
  })

  it.each([
    ['the retired comparison line', 'src/lib/overviewCompare.js', 'text: `${a} 今天比 ${b} 快`,'],
    ['the update promise', 'src/lib/somewhere.js', "'今日對比資料還在更新 · 補齊後會自動切換口徑'"],
    ['a gap summary', 'src/components/Somewhere.jsx', '`今日差距 ${delta}`'],
    ['the calm-pair line', 'src/lib/somewhere.js', "'兩組節奏接近 · 都停在觀察區'"],
    [
      're-importing the strip builder',
      'src/hooks/useSomething.js',
      "import { buildDashboardCompareStrip } from '../lib/overviewCompare.js'",
    ],
    [
      'a strip prop coming back',
      'src/components/overview/OverviewPanel.jsx',
      'compareStrip = null,',
    ],
    [
      'an e2e looking for a retired test id',
      'tests/e2e/some.spec.mjs',
      "page.getByTestId('dashboard-compare-summary')",
    ],
    [
      'an e2e importing the strip builder',
      'tests/e2e/other.spec.mjs',
      'import { buildDashboardCompareStrip } from "/src/lib/overviewCompare.js";',
    ],
  ])('flags %s', (_name, file, line) => {
    const result = scanFiles([{ path: file, text: `const first = 1\n${line}\n` }])
    expect(result.violations).toHaveLength(1)
    expect(result.violations[0]).toContain(`${file}:2`)
  })

  // The four exact lines the old ALLOWED exempted (each was `? '…'` at this path), written out by hand
  // rather than derived from the gate, so restoring any one exemption leaves its line unflagged.
  it('no line is exempt any more: all four market-proxy lines that used to be allowed are flagged at their old path (#1098)', () => {
    const text = [
      'const a = up',
      "  ? '今天比大盤 proxy 快一點'",
      "  ? '今天比大盤 proxy 慢一點'",
      "  ? '今天比大盤 proxy 快一點，先確認是投資理由在發力，還是單日情緒拉高。'",
      "  ? '今天比大盤 proxy 慢一點，先看是個股噪音，還是組合主線一起轉弱。'",
      '',
    ].join('\n')
    const result = scanFiles([{ path: 'src/lib/anxietyMetrics.js', text }])
    expect(result.violations).toEqual([
      expect.stringContaining('src/lib/anxietyMetrics.js:2'),
      expect.stringContaining('src/lib/anxietyMetrics.js:3'),
      expect.stringContaining('src/lib/anxietyMetrics.js:4'),
      expect.stringContaining('src/lib/anxietyMetrics.js:5'),
    ])
  })

  it('does not scan outside src/ and tests/e2e/, or non-text files (stated scope)', () => {
    const result = scanFiles([
      { path: 'docs/portfolio-spec-report/pages/dashboard.html', text: '我 今天比 示範乙 快\n' },
      { path: 'tests/lib/overviewCompare.test.js', text: 'compareStrip: {}\n' },
      { path: 'src/assets/logo.png', text: 'compareStrip' },
    ])
    expect(result.violations).toEqual([])
  })

  it('does not claim a reworded verdict (documented limit, held by review)', () => {
    const result = scanFiles([{ path: 'src/lib/w.js', text: "'我 今天領先 示範乙'\n" }])
    expect(result.violations).toEqual([])
  })
})
