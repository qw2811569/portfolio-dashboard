// @ts-check
// #1068 witness: the producer (resolveAttemptId) feeds the schemas. The expected
// id is spelled out literally here, never derived from the schema pattern.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Ajv from 'ajv'
import { resolveAttemptId } from '../../scripts/podcast-cron.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

async function compileSchema(name) {
  const raw = await readFile(path.join(ROOT, 'schemas', `${name}.schema.json`), 'utf8')
  return new Ajv({ allErrors: true, strict: false }).compile(JSON.parse(raw))
}

describe('attempt_id after a99 (resolveAttemptId → schemas)', () => {
  /** @type {string} */
  let dir
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'podcast-attempt-id-'))
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('produces 20260601-1640-a100 and both schemas accept it', async () => {
    const logPath = path.join(dir, 'run.log.jsonl')
    await writeFile(logPath, `${JSON.stringify({ attempt_id: '20260601-1640-a99' })}\n`)

    const next = await resolveAttemptId('20260601-1640', logPath)
    expect(next).toBe('20260601-1640-a100')

    const runLog = await compileSchema('run-log')
    expect(
      runLog({
        run_id: '20260601-1640',
        attempt_id: next,
        as_of: '2026-06-01T16:40:00+08:00',
        version: 'V1',
        level: 'L0',
        sources_used: [],
        duration_s: 0,
        verdict: 'ADOPTED',
      }),
      JSON.stringify(runLog.errors)
    ).toBe(true)

    const health = await compileSchema('podcast-cron-health')
    expect(
      health({
        run_id: '20260601-1640',
        attempt_id: next,
        level: 'L0',
        verdict: 'ADOPTED',
        as_of: '2026-06-01T16:40:00+08:00',
        max_age_sec: 86400,
        stale_after: '2026-06-02T16:40:00+08:00',
        cron_host_id: 'jcv-dev',
      }),
      JSON.stringify(health.errors)
    ).toBe(true)
  })
})
