// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { completeFixture } from '../fixtures/chips-complete-day.js'

const remote = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error('offline')
  })
)
vi.mock('../../api/_lib/gcs-storage.js', async (original) => ({
  ...(await original()),
  gcsReadWithVersion: remote,
  gcsListPrefix: remote,
  gcsWrite: remote,
  gcsWriteIfGeneration: remote,
}))
vi.mock('../../api/_lib/chips/publication-check.js', async (original) => ({
  ...(await original()),
  readPublicationReadiness: async () => null,
}))
vi.mock('../../api/_lib/chips/retarget-day.js', () => ({
  readRetargetDay: async () => null,
  resetRetargetDaysForTest: () => {},
}))
let root
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-ssd-'))
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  vi.stubEnv('CHIPS_SNAPSHOT_DATA_DIR', '')
  vi.stubEnv('GCS_BUCKET_PRIVATE', 'offline')
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_PRIMARY_CHIPS_SNAPSHOT', 'gcs')
  vi.stubEnv('STORAGE_SHADOW_WRITE_CHIPS_SNAPSHOT', 'true')
  vi.stubGlobal('fetch', remote)
  remote.mockClear()
})
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})
const code = '9999'
async function overview(date) {
  const { default: handler } = await import('../../api/chips-overview.js')
  const res = {
    status(n) {
      this.statusCode = n
      return this
    },
    json(value) {
      this.body = value
    },
    setHeader() {},
  }
  await handler({ method: 'POST', body: { portfolioId: 'me', codes: [code], date } }, res)
  expect(res.statusCode).toBe(200)
  return res.body
}
it('walks the SSD inventory beyond the bounded window and labels the complete day', async () => {
  const date = '2026-11-27'
  const row = completeFixture({ code, inst: 11, margin: 2, big: null }, date)
  await mkdir(path.join(root, 'chips-snapshot'))
  await writeFile(
    path.join(root, 'chips-snapshot', date + '.json'),
    JSON.stringify({
      date,
      generatedAt: date + 'T14:00:00Z',
      holdings: { [code]: row },
    })
  )
  const body = await overview('2026-12-22')
  expect(body.meta.snapshotDate).toBe(date)
  expect(body.holdings[0].asOf.inst).toBe(date)
  expect(body.meta.storage.source).toBe('local')
  expect(remote).not.toHaveBeenCalled()
})
it('distinguishes confirmed zero history from an unreadable inventory', async () => {
  const body = await overview('2026-11-30')
  expect(body.meta.historyStatus).toBe('zero-history')
  expect(body.holdings[0].reason).toBe('尚無歷史資料')
  expect(remote).not.toHaveBeenCalled()
})

it('uses the last complete trading day on an implicit Monday request with incomplete data', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date('2026-11-30T22:00:00+08:00'))
    const dir = path.join(root, 'chips-snapshot')
    await mkdir(dir)
    const previous = '2026-11-27'
    for (const date of [previous, '2026-11-30']) {
      const row = completeFixture({ code, inst: 11, margin: 2, big: null }, previous)
      await writeFile(
        path.join(dir, date + '.json'),
        JSON.stringify({ date, generatedAt: date + 'T14:00:00Z', holdings: { [code]: row } })
      )
    }
    const body = await overview()
    expect(body.date).toBe('2026-11-30')
    expect(body.meta.snapshotDate).toBe(previous)
    expect(body.provenance.resolvedTradingDay).toBe(previous)
    expect(body.holdings[0].asOf.margin).toBe(previous)
  } finally {
    vi.useRealTimers()
  }
})

it('does not reclassify unreadable history as an empty account', async () => {
  await mkdir(path.join(root, 'chips-snapshot'))
  await writeFile(path.join(root, 'chips-snapshot', '2026-11-27.json'), '{')
  const body = await overview('2026-11-27')
  expect(body.meta.historyStatus).not.toBe('zero-history')
  expect(body.holdings[0].reason).toBe('資料未齊')
})

it('runs the installation checker on synthetic snapshots and prints only dates and counts', async () => {
  const date = '2026-11-27'
  const row = completeFixture({ code, inst: 11, margin: 2, big: null }, date)
  await writeFile(
    path.join(root, date + '.json'),
    JSON.stringify({ date, generatedAt: date + 'T14:00:00Z', holdings: { [code]: row } })
  )
  const result = spawnSync(process.execPath, ['scripts/check-local-chips.mjs', root], {
    encoding: 'utf8',
    env: { TMPDIR: root },
    timeout: 15000,
  })
  expect(result.status).toBe(0)
  expect(result.stdout.trim()).toBe(date + ' 1/1')
  expect(result.stderr).not.toContain(code)
}, 20000)
