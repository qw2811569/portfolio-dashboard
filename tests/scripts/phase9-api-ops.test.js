import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function collectScriptFiles(dir) {
  return readdirSync(dir)
    .flatMap((entry) => {
      const fullPath = path.join(dir, entry)
      const stat = statSync(fullPath)
      if (stat.isDirectory()) return collectScriptFiles(fullPath)
      return fullPath
    })
    .filter((filePath) => /\.(?:[cm]?js|mjs|sh)$/u.test(filePath))
}

describe('Phase 9 API/ops script guardrails', () => {
  it('routes script Blob access through api/_lib/vercel-blob-store.js', () => {
    const offenders = collectScriptFiles(path.join(repoRoot, 'scripts'))
      .map((filePath) => ({
        filePath,
        source: readFileSync(filePath, 'utf8'),
      }))
      .filter(({ source }) =>
        /from ['"]@vercel\/blob['"]|import\(['"]@vercel\/blob['"]\)/u.test(source)
      )
      .map(({ filePath }) => path.relative(repoRoot, filePath))

    expect(offenders).toEqual([])
  })

  it('dispatch loop is a loud deprecation path and no longer invokes auto-loop', () => {
    const dispatchPath = path.join(repoRoot, 'scripts/dispatch-llm.sh')
    const source = readFileSync(dispatchPath, 'utf8')

    expect(source).not.toContain('bash scripts/auto-loop.sh')

    const result = spawnSync('bash', [dispatchPath, 'loop'], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 10_000,
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/\[DEPRECATED\] dispatch loop is disabled/)
  })

  it('dispatch help does not advertise disabled loop automation as active', () => {
    const result = spawnSync(
      'bash',
      [path.join(repoRoot, 'scripts/dispatch-llm.sh'), '__unknown__'],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 10_000,
      }
    )

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('loop     — 已停用')
    expect(result.stdout).not.toContain('自動閉環（QA→修→驗→審，直到零 bug）')
    expect(result.stdout).not.toContain('重啟 vercel dev')
  })
})
