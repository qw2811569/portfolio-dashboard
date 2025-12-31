// @ts-check
// #15 (decision 2026-10-03-hpi-source-error-classification §3): both envelope catches keep a permanent source failure
// the runner's bug WITHOUT asking classifyIo. Pinned with a classifyIo that misreads exactly that error as transient —
// without the sentinel-first branch these runs would end storage_unavailable (class 2, retried).
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../api/_lib/hpi-runner/io.js', async (importOriginal) => {
  /** @type {any} */
  const actual = await importOriginal()
  return {
    ...actual,
    classifyIo: (error) =>
      error?.name === 'SecurityMasterContractError'
        ? 'storage_unavailable'
        : actual.classifyIo(error),
  }
})

import { SecurityMasterContractError } from '../../../../api/_lib/adapters/security-master.js'
import * as store from '../../../../api/_lib/holdings-price-index-store.js'
import { classifyIo } from '../../../../api/_lib/hpi-runner/io.js'
import { runPortfolio } from '../../../../api/_lib/hpi-runner/runner.js'
import {
  ECONOMIC_DATES,
  createFakeGcs,
  goldenSources,
  storeOptionsFor,
  useIsolatedStore,
} from './helpers/fake-store.js'

const contract = () =>
  new SecurityMasterContractError([
    {
      source: 'TaiwanStockInfo',
      error: Object.assign(new Error('schema'), { code: 'upstream_schema_error' }),
    },
  ])
const runAt = (gcs, deps, targetDate, startedAt) =>
  runPortfolio({
    mode: 'shadow',
    pid: 'golden',
    targetDate,
    runId: store.runIdFrom(targetDate, startedAt),
    now: () => Date.parse(startedAt),
    storeOptions: storeOptionsFor(gcs),
    sources: deps,
    timers: { setInterval: () => 0, clearInterval: () => {} },
    onProgress: () => {},
  })

describe('runner · sentinel-first does not depend on classifyIo', () => {
  useIsolatedStore()

  it('the stand-in really misreads the contract error (otherwise this file proves nothing)', () => {
    expect(classifyIo(contract())).toBe('storage_unavailable')
  })

  it('catch-up and revision scan: runner_bug (class 1) even when classifyIo says transient', async () => {
    const failing = {
      ...goldenSources().deps,
      certifyIdentities: async () => Promise.reject(contract()),
    }
    const first = await runAt(
      createFakeGcs(),
      failing,
      ECONOMIC_DATES[0],
      '2026-09-10T00:00:00.000Z'
    )
    expect(first).toMatchObject({ outcome: 'runner_bug', outcomeClass: 1, stage: 'catch_up' })

    const gcs = createFakeGcs()
    const sources = goldenSources()
    expect(
      (await runAt(gcs, sources.deps, ECONOMIC_DATES[0], '2026-09-10T00:00:00.000Z')).outcome
    ).toBe('written')
    const scan = await runAt(
      gcs,
      { ...sources.deps, certifyIdentities: async () => Promise.reject(contract()) },
      ECONOMIC_DATES[1],
      '2026-09-11T00:00:00.000Z'
    )
    expect(scan).toMatchObject({ outcome: 'runner_bug', outcomeClass: 1, stage: 'revision_scan' })
  })
})
