// @ts-check
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  loadWalkForwardUniverse,
  selectTopBottomCohorts,
} from '../../scripts/podcast-walk-forward-smoke.mjs'

let tempDir = null

afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
  tempDir = null
})

describe('podcast walk-forward universe', () => {
  it('reads codes from the tracked-universe file instead of a hardcoded list', async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'walk-forward-universe-'))
    const universePath = path.join(tempDir, 'tracking-universe.md')
    await writeFile(
      universePath,
      `---
universe_version: test-7b
---
| # | 代碼 | 名稱 | 來源 | 主導 label | 估值法 | status | event_horizon | 警戒 | 加入日 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 1111 | A | test | label | PER | 主攻 | n/a | n/a | 2026-01-01 |
| 2 | 2222 | B | test | label | PER | 主攻 | n/a | n/a | 2026-01-01 |
`,
      'utf8'
    )

    const result = await loadWalkForwardUniverse(universePath)

    expect(result.version).toBe('test-7b')
    expect(result.stocks.map((stock) => stock.code)).toEqual(['1111', '2222'])
  })

  it('refuses overlapping top/bottom-3 cohorts when fewer than six returns exist', () => {
    const five = Array.from({ length: 5 }, (_, index) => ({
      code: String(index),
      total: 100 - index,
      forwardReturn: index,
    }))
    expect(selectTopBottomCohorts(five)).toEqual({
      status: 'insufficient',
      top3: [],
      bottom3: [],
      eligibleCount: 5,
    })

    const six = [...five, { code: '5', total: 95, forwardReturn: 5 }]
    const cohorts = selectTopBottomCohorts(six)
    expect(cohorts.status).toBe('ok')
    expect(cohorts.top3.map((row) => row.code)).toEqual(['0', '1', '2'])
    expect(cohorts.bottom3.map((row) => row.code)).toEqual(['3', '4', '5'])
  })
})
