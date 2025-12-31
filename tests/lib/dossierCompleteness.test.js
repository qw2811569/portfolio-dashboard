import { describe, expect, it } from 'vitest'

import {
  COMPLETENESS_STATES,
  assessSource,
  buildDossierCompleteness,
} from '../../src/lib/dossierCompleteness.js'

describe('lib/dossierCompleteness', () => {
  it('returns present/absent/degraded/failed per source', () => {
    expect(assessSource([{ date: '2026-05-16' }])).toBe(COMPLETENESS_STATES.PRESENT)
    expect(assessSource([])).toBe(COMPLETENESS_STATES.ABSENT)
    expect(assessSource({ reports: [{ target: 100 }], degradedReason: 'aggregate-only' })).toBe(
      COMPLETENESS_STATES.DEGRADED
    )
    expect(assessSource({ reports: [{ target: 100 }], metadata: {} })).toBe(
      COMPLETENESS_STATES.PRESENT
    )
    expect(assessSource({ valuation: [{ per: 20 }], institutional: [] })).toBe(
      COMPLETENESS_STATES.DEGRADED
    )
  })

  it('marks failed when source has explicit error field', () => {
    expect(assessSource({ error: 'FinMind timeout' })).toBe(COMPLETENESS_STATES.FAILED)
    expect(assessSource({ ok: false, reason: 'fetch-failed' })).toBe(COMPLETENESS_STATES.FAILED)

    expect(
      buildDossierCompleteness({
        finmind: {
          valuation: { error: 'quota exceeded' },
          institutional: [{ date: '2026-05-15', foreign: 1 }],
        },
        targets: [{ firm: '元大', target: 100 }],
        events: [],
        injectedKnowledgeIds: ['kb-1'],
      })
    ).toMatchObject({
      finmind: COMPLETENESS_STATES.DEGRADED,
      targets: COMPLETENESS_STATES.PRESENT,
      news: COMPLETENESS_STATES.ABSENT,
      kb: COMPLETENESS_STATES.PRESENT,
      valuation: COMPLETENESS_STATES.FAILED,
      institutional: COMPLETENESS_STATES.PRESENT,
    })
  })
})
