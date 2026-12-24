// @vitest-environment node
import os from 'node:os'
import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import YAML from 'yaml'
import { evaluate } from '../../scripts/check-workflow-runner-routing.mjs'

async function readConfig() {
  vi.resetModules()
  return (await import('../../vitest.config.js')).default.test
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.resetModules()
})

it('uses VITEST_MAX_WORKERS=3 before CPU detection', async () => {
  vi.stubEnv('VITEST_MAX_WORKERS', '3')
  const available = vi.spyOn(os, 'availableParallelism')
  const config = await readConfig()
  expect(config.maxWorkers).toBe(3)
  expect(config.minWorkers).toBe(2)
  expect(available).not.toHaveBeenCalled()
})

it.each(['abc', ' ', '0', '-1', '2.5', '9007199254740992'])(
  'rejects invalid worker override %j and reports the received value',
  async (value) => {
    vi.stubEnv('VITEST_MAX_WORKERS', value)
    await expect(readConfig()).rejects.toThrow(
      `VITEST_MAX_WORKERS must be a positive integer; received ${JSON.stringify(value)}`
    )
  }
)

it.each([undefined, ''])(
  'uses availableParallelism for an absent or empty override %j',
  async (value) => {
    vi.stubEnv('VITEST_MAX_WORKERS', value)
    const expected = Math.max(2, os.availableParallelism())
    expect((await readConfig()).maxWorkers).toBe(expected)
  }
)

it.each([
  ['ci.yml', 'verify-static'],
  ['ci.yml', 'verify-tests'],
  ['ci.yml', 'verify-browser'],
  ['ci.yml', 'verify-agent-bridge'],
  ['backlog-sentinel.yml', 'backlog-tracker'],
])(
  'caps self-hosted Vitest workers and leaves hosted CPU detection intact: %s:%s',
  async (file, id) => {
    const workflow = YAML.parse(
      readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8')
    )
    const expression = workflow.jobs[id].env.VITEST_MAX_WORKERS
    expect(expression).toBe("${{ vars.CI_HOSTED_AVAILABLE != 'true' && '2' || '' }}")
    for (const availability of [undefined, '', 'false', 'true']) {
      const value = evaluate(expression, { vars: { CI_HOSTED_AVAILABLE: availability } })
      expect(value).toBe(availability === 'true' ? '' : '2')
      vi.stubEnv('VITEST_MAX_WORKERS', value)
      expect((await readConfig()).maxWorkers).toBe(
        availability === 'true' ? Math.max(2, os.availableParallelism()) : 2
      )
    }
  }
)

it('uses affinity-aware parallelism instead of the host CPU list', async () => {
  vi.stubEnv('VITEST_MAX_WORKERS', undefined)
  vi.spyOn(os, 'availableParallelism').mockReturnValue(4)
  vi.spyOn(os, 'cpus').mockImplementation(() => {
    throw new Error('host CPU inventory must not select Vitest workers')
  })
  expect((await readConfig()).maxWorkers).toBe(4)
})

it('keeps the lower bound at two workers', async () => {
  vi.stubEnv('VITEST_MAX_WORKERS', '1')
  expect((await readConfig()).maxWorkers).toBe(2)
  vi.stubEnv('VITEST_MAX_WORKERS', undefined)
  vi.spyOn(os, 'availableParallelism').mockReturnValue(1)
  expect((await readConfig()).maxWorkers).toBe(2)
})
