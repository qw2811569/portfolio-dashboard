import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const SCRIPT = 'scripts/check-no-raw-error-ui.mjs'

describe('scripts/check-no-raw-error-ui', () => {
  it('fails on raw err.message and bare error JSX patterns', () => {
    const result = spawnSync(
      process.execPath,
      [SCRIPT, 'tests/fixtures/raw-error-ui/BadComponent.jsx'],
      {
        encoding: 'utf8',
      }
    )

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('setError(error.message)')
    expect(result.stderr).toContain('template error.message')
    expect(result.stderr).toContain('formatter receives error.message')
    expect(result.stderr).toContain('object error: error.message')
    expect(result.stderr).toContain('message property from error.message')
    expect(result.stderr).toContain('jsx error.message expression')
    expect(result.stderr).toContain('destructured error.message')
    expect(result.stderr).toContain('const { message } = error')
    expect(result.stderr).toContain('inline jsx error.message expression')
    expect(result.stderr).toContain('standalone jsx error.message expression')
    expect(result.stderr).toContain('bare error JSX child')
    expect(result.stderr).toContain('inline bare error JSX child')
    expect(result.stderr).toContain('Event detail: {e?.message}')
  })

  it('allows components that render a normalized public message', () => {
    const result = spawnSync(
      process.execPath,
      [SCRIPT, 'tests/fixtures/raw-error-ui/SafeComponent.jsx'],
      {
        encoding: 'utf8',
      }
    )

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('OK')
  })
})
