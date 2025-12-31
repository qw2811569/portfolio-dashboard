import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LIMIT, check, countLines, resolveRuleFiles } from '../../scripts/check-claude-md-size.mjs'

const SCRIPT = join(process.cwd(), 'scripts/check-claude-md-size.mjs')

const tmps = []
function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'claude-md-size-'))
  tmps.push(dir)
  return dir
}
afterEach(() => {
  while (tmps.length) rmSync(tmps.pop(), { recursive: true, force: true })
})

function fixture(lines, { trailingNewline = true } = {}) {
  const body = Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join('\n')
  return trailingNewline ? `${body}\n` : body
}

// macOS(APFS 預設) case-insensitive：同 dir 建 CLAUDE.md + claude.md 會是同一檔。
// 雙檔 ambiguous 案例只在 case-sensitive FS 可建構，用 readdir 實測判斷可否跑。
function fsIsCaseSensitive() {
  const dir = makeDir()
  writeFileSync(join(dir, 'CLAUDE.md'), 'A\n')
  writeFileSync(join(dir, 'claude.md'), 'a\n')
  return readdirSync(dir).filter((n) => n.toLowerCase() === 'claude.md').length === 2
}

describe('countLines — wc -l 同口徑', () => {
  it('空字串 = 0 行', () => {
    expect(countLines('')).toBe(0)
  })
  it('trailing newline 不多算一行', () => {
    expect(countLines('a\n')).toBe(1)
    expect(countLines('a\nb\n')).toBe(2)
  })
  it('無 trailing newline 最後一行照算', () => {
    expect(countLines('a')).toBe(1)
    expect(countLines('a\nb')).toBe(2)
  })
})

describe('check — 規則檔 size gate', () => {
  it('缺檔 → missing fail', () => {
    const dir = makeDir()
    const r = check(dir)
    expect(r.ok).toBe(false)
    expect(r.reason).toBe('missing')
  })

  it('空檔 / 全空白 → empty fail（accidental truncate 不准綠燈）', () => {
    for (const content of ['', '  \n\n\t\n']) {
      const dir = makeDir()
      writeFileSync(join(dir, 'CLAUDE.md'), content)
      const r = check(dir)
      expect(r.ok).toBe(false)
      expect(r.reason).toBe('empty')
    }
  })

  it('小寫單檔 → wrong-case fail（2026-07-26 起大寫 canonical；退回小寫 = Linux loader 靜默不載）', () => {
    const dir = makeDir()
    writeFileSync(join(dir, 'claude.md'), fixture(10))
    const r = check(dir)
    expect(r.ok).toBe(false)
    expect(r.reason).toBe('wrong-case')
  })

  it('LIMIT 釘在 200（改回大數字 = 三層共識 D4/D5 被靜默放寬，必紅）', () => {
    expect(LIMIT).toBe(200)
  })

  it('大寫單檔 → ok，label 用實際 casing', () => {
    const dir = makeDir()
    writeFileSync(join(dir, 'CLAUDE.md'), fixture(10))
    const r = check(dir)
    expect(r.ok).toBe(true)
    expect(r.message).toContain('CLAUDE.md 10 行')
  })

  it(`邊界：${LIMIT} 行 ok / ${LIMIT + 1} 行 fail（有 trailing LF）`, () => {
    const okDir = makeDir()
    writeFileSync(join(okDir, 'CLAUDE.md'), fixture(LIMIT))
    expect(check(okDir).ok).toBe(true)

    const failDir = makeDir()
    writeFileSync(join(failDir, 'CLAUDE.md'), fixture(LIMIT + 1))
    const r = check(failDir)
    expect(r.ok).toBe(false)
    expect(r.reason).toBe('over-limit')
  })

  it(`邊界：無 trailing LF 的 ${LIMIT} / ${LIMIT + 1} 行同判`, () => {
    const okDir = makeDir()
    writeFileSync(join(okDir, 'CLAUDE.md'), fixture(LIMIT, { trailingNewline: false }))
    expect(check(okDir).ok).toBe(true)

    const failDir = makeDir()
    writeFileSync(join(failDir, 'CLAUDE.md'), fixture(LIMIT + 1, { trailingNewline: false }))
    expect(check(failDir).ok).toBe(false)
  })

  it('case-sensitive FS 雙檔並存 → ambiguous fail（case-insensitive FS 上跳過）', () => {
    if (!fsIsCaseSensitive()) return
    const dir = makeDir()
    writeFileSync(join(dir, 'CLAUDE.md'), fixture(1))
    writeFileSync(join(dir, 'claude.md'), fixture(600))
    const r = check(dir)
    expect(r.ok).toBe(false)
    expect(r.reason).toBe('ambiguous')
    expect(resolveRuleFiles(dir)).toHaveLength(2)
  })
})

describe('CLI boundary', () => {
  it('pass → exit 0 帶 OK 訊息；fail → exit 1', () => {
    const okDir = makeDir()
    writeFileSync(join(okDir, 'CLAUDE.md'), fixture(3))
    const out = execFileSync('node', [SCRIPT], { cwd: okDir, encoding: 'utf8' })
    expect(out).toContain('OK')

    const failDir = makeDir()
    writeFileSync(join(failDir, 'CLAUDE.md'), fixture(LIMIT + 1))
    let code = 0
    try {
      execFileSync('node', [SCRIPT], { cwd: failDir, encoding: 'utf8' })
    } catch (err) {
      code = err.status
    }
    expect(code).toBe(1)
  })
})
