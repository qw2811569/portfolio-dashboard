// The runner is Python because its apply phase needs fcntl.flock on Codex's
// writer-lock files. This wrapper runs its unittest so the suite is part of
// verify:local:tests instead of an unwired side file.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('scripts/codex-rollout-compress.py dry-run', () => {
  it('passes its Python unittest suite', () => {
    const result = spawnSync('python3', [path.resolve('scripts/codex-rollout-compress.test.py')], {
      encoding: 'utf8',
      timeout: 120_000,
    })
    expect(result.error).toBeUndefined()
    expect(`${result.stdout}${result.stderr}`).toMatch(/Ran 5 tests/)
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0)
  })
})
