import { describe, expect, it } from 'vitest'
import { computeThesisEventReviewPatch } from '../../src/lib/eventReviewThesisUpdate.js'

// Charter P5 #2 (SA §6.12 line 303) — pure helper that computes the
// next thesis state from an event review. Tests cover the 12 R1
// scenarios surfaced in Codex P5 #2 design discussion.

function makeThesis(overrides = {}) {
  return {
    id: 't-1',
    stockId: '2330',
    status: 'active',
    pillars: [
      {
        id: 'p-growth',
        status: 'on_track',
        trend: 'stable',
        lastChecked: '2026-04-01',
      },
    ],
    updateLog: [],
    ...overrides,
  }
}

function makeEvent(overrides = {}) {
  return {
    id: 'e-1',
    title: '法說會',
    stocks: ['2330'],
    relatedPillars: [],
    ...overrides,
  }
}

describe('computeThesisEventReviewPatch', () => {
  it('R1 #1: returns input untouched when no event provided', () => {
    const theses = [makeThesis()]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: null,
      snapshot: { wasCorrect: true },
      reviewDate: '2026-05-25',
    })
    expect(nextTheses).toBe(theses)
    expect(changes).toEqual({ thesesUpdated: 0, pillarsUpdated: 0, logsAppended: 0 })
  })

  it('R1 #2: returns input untouched when theses array is empty', () => {
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses: [],
      event: makeEvent(),
      snapshot: { wasCorrect: true },
      reviewDate: '2026-05-25',
    })
    expect(nextTheses).toEqual([])
    expect(changes.thesesUpdated).toBe(0)
  })

  it('R1 #3: skips when event has no stocks AND no relatedPillars', () => {
    const theses = [makeThesis()]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({ stocks: [], relatedPillars: [] }),
      snapshot: { wasCorrect: true },
      reviewDate: '2026-05-25',
    })
    expect(nextTheses).toBe(theses)
    expect(changes.thesesUpdated).toBe(0)
  })

  it('R1 #4: skips when event stocks reference no existing thesis', () => {
    const theses = [makeThesis({ stockId: '9999' })]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({ stocks: ['2330'] }),
      snapshot: { wasCorrect: true },
      reviewDate: '2026-05-25',
    })
    expect(nextTheses).toBe(theses)
    expect(changes.thesesUpdated).toBe(0)
  })

  it('exact relatedPillars match updates that pillar (positive trend)', () => {
    const theses = [makeThesis()]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: { wasCorrect: true },
      reviewDate: '2026-05-25',
    })
    expect(changes.thesesUpdated).toBe(1)
    expect(changes.pillarsUpdated).toBe(1)
    expect(changes.logsAppended).toBe(1)
    const updated = nextTheses[0]
    expect(updated.pillars[0].trend).toBe('up')
    expect(updated.pillars[0].status).toBe('on_track') // unchanged on positive
    expect(updated.pillars[0].lastChecked).toBe('2026-05-25')
    expect(updated.updateLog).toHaveLength(1)
    expect(updated.updateLog[0].impact).toBe('positive')
    expect(updated.updateLog[0].sourceEventId).toBe('e-1')
  })

  it('negative review degrades on_track → watch (Codex D1)', () => {
    const theses = [makeThesis()]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    expect(changes.pillarsUpdated).toBe(1)
    expect(nextTheses[0].pillars[0].status).toBe('watch')
    expect(nextTheses[0].pillars[0].trend).toBe('down')
  })

  it('Codex R1 #9: positive review NEVER auto-resurrects broken pillar', () => {
    const theses = [
      makeThesis({
        pillars: [{ id: 'p-growth', status: 'broken', trend: 'down', lastChecked: '2026-01-01' }],
      }),
    ]
    const { nextTheses } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: { wasCorrect: true },
      reviewDate: '2026-05-25',
    })
    expect(nextTheses[0].pillars[0].status).toBe('broken')
  })

  it('Codex D1: negative review NEVER jumps past watch to behind/broken', () => {
    const theses = [
      makeThesis({
        pillars: [{ id: 'p-growth', status: 'watch', trend: 'stable', lastChecked: '2026-04-01' }],
      }),
    ]
    const { nextTheses } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    expect(nextTheses[0].pillars[0].status).toBe('watch')
  })

  it('Codex R1 #5: re-submitting same event id REPLACES prior log entry', () => {
    const oldLog = {
      date: '2026-05-20',
      event: '法說會',
      impact: 'negative',
      pillarId: null,
      action: 'hold',
      note: '舊的 note',
      sourceType: 'eventReview',
      sourceEventId: 'e-1',
    }
    const theses = [makeThesis({ updateLog: [oldLog] })]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: { wasCorrect: true, savedNote: '新的 note' },
      reviewDate: '2026-05-25',
    })
    // logsAppended counts both append AND replace as "1 log written".
    expect(changes.logsAppended).toBe(1)
    expect(nextTheses[0].updateLog).toHaveLength(1)
    expect(nextTheses[0].updateLog[0].note).toBe('新的 note')
    expect(nextTheses[0].updateLog[0].impact).toBe('positive')
  })

  it('Codex R1 #2: relatedPillars pointing to deleted pillar does not crash; log still written', () => {
    const theses = [makeThesis()]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-deleted' } }],
      }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    expect(changes.pillarsUpdated).toBe(0)
    expect(changes.logsAppended).toBe(1)
    expect(nextTheses[0].pillars[0].status).toBe('on_track') // untouched
  })

  it('Codex R1 #7: inactive thesis matching stock is skipped', () => {
    const theses = [
      makeThesis({ id: 't-active', status: 'active' }),
      makeThesis({ id: 't-archived', status: 'archived' }),
    ]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: { wasCorrect: true },
      reviewDate: '2026-05-25',
    })
    expect(changes.thesesUpdated).toBe(1)
    expect(nextTheses.find((t) => t.id === 't-active').updateLog).toHaveLength(1)
    expect(nextTheses.find((t) => t.id === 't-archived').updateLog).toHaveLength(0)
  })

  it('Codex D2: stock-only fallback updates pillar ONLY when 1 active thesis × 1 pillar', () => {
    const theses = [
      makeThesis({
        id: 't-single',
        stockId: '2330',
        pillars: [{ id: 'p-only', status: 'on_track', trend: 'stable', lastChecked: '2026-04-01' }],
      }),
    ]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({ stocks: ['2330'], relatedPillars: [] }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    expect(changes.pillarsUpdated).toBe(1)
    expect(nextTheses[0].pillars[0].status).toBe('watch')
    expect(nextTheses[0].updateLog).toHaveLength(1)
    expect(nextTheses[0].updateLog[0].pillarId).toBe('p-only')
  })

  it('Codex D2: stock-only with >1 pillars logs only (no arbitrary pillar pick)', () => {
    const theses = [
      makeThesis({
        pillars: [
          { id: 'p-growth', status: 'on_track', trend: 'stable', lastChecked: '2026-04-01' },
          { id: 'p-margin', status: 'on_track', trend: 'stable', lastChecked: '2026-04-01' },
        ],
      }),
    ]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({ stocks: ['2330'], relatedPillars: [] }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    expect(changes.pillarsUpdated).toBe(0)
    expect(changes.logsAppended).toBe(1)
    expect(nextTheses[0].pillars.every((p) => p.status === 'on_track')).toBe(true)
    expect(nextTheses[0].updateLog[0].pillarId).toBeNull()
  })

  it('Codex D2: stock-only with 2 active theses for same stock → log both, mutate neither', () => {
    const theses = [
      makeThesis({ id: 't-a', stockId: '2330' }),
      makeThesis({ id: 't-b', stockId: '2330' }),
    ]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({ stocks: ['2330'], relatedPillars: [] }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    expect(changes.thesesUpdated).toBe(2)
    expect(changes.pillarsUpdated).toBe(0)
    expect(changes.logsAppended).toBe(2)
  })

  it('Codex R1 #3: per-stock outcome label overrides aggregate wasCorrect', () => {
    const theses = [makeThesis()]
    const { nextTheses } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: {
        wasCorrect: true, // aggregate positive
        reviewedStockOutcomes: [
          { code: '2330', outcomeLabel: 'contradicted' }, // per-stock negative
        ],
      },
      reviewDate: '2026-05-25',
    })
    // Per-stock wins → status flipped to watch.
    expect(nextTheses[0].pillars[0].status).toBe('watch')
    expect(nextTheses[0].updateLog[0].impact).toBe('negative')
  })

  it('multiple distinct related pillars across multiple theses update all in one pass', () => {
    const theses = [
      makeThesis({
        id: 't-tsmc',
        stockId: '2330',
        pillars: [{ id: 'p-growth', status: 'on_track', trend: 'stable' }],
      }),
      makeThesis({
        id: 't-mtk',
        stockId: '2454',
        pillars: [{ id: 'p-mtk', status: 'on_track', trend: 'stable' }],
      }),
    ]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        stocks: ['2330', '2454'],
        relatedPillars: [
          { stockId: '2330', pillar: { id: 'p-growth' } },
          { stockId: '2454', pillar: { id: 'p-mtk' } },
        ],
      }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    expect(changes.thesesUpdated).toBe(2)
    expect(changes.pillarsUpdated).toBe(2)
    expect(nextTheses[0].pillars[0].status).toBe('watch')
    expect(nextTheses[1].pillars[0].status).toBe('watch')
  })

  it('Codex R1 #6: duplicate related-pillar rows produce one pillar mutation + one log per thesis', () => {
    const theses = [makeThesis()]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [
          { stockId: '2330', pillar: { id: 'p-growth' } },
          { stockId: '2330', pillar: { id: 'p-growth' } },
        ],
      }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    expect(changes.pillarsUpdated).toBe(1)
    expect(changes.logsAppended).toBe(1)
    expect(nextTheses[0].updateLog).toHaveLength(1)
  })

  // R2 (Codex hostile-UX) — reversible provenance on re-submit.
  it('R2: re-submit moving event to different pillar restores the OLD pillar to previousState', () => {
    // First submit: t-1 / p-growth, negative → on_track → watch.
    const firstSubmit = computeThesisEventReviewPatch({
      theses: [makeThesis()],
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    expect(firstSubmit.nextTheses[0].pillars[0].status).toBe('watch')
    // Second submit: same event id, different pillar (p-margin), positive.
    const secondTheses = firstSubmit.nextTheses.map((t) => ({
      ...t,
      pillars: [
        ...t.pillars,
        { id: 'p-margin', status: 'on_track', trend: 'stable', lastChecked: '2026-04-01' },
      ],
    }))
    const secondSubmit = computeThesisEventReviewPatch({
      theses: secondTheses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-margin' } }],
      }),
      snapshot: { wasCorrect: true },
      reviewDate: '2026-05-26',
    })
    const after = secondSubmit.nextTheses[0]
    // p-growth must be REVERSED to its original on_track state.
    const pGrowth = after.pillars.find((p) => p.id === 'p-growth')
    expect(pGrowth.status).toBe('on_track')
    expect(pGrowth.trend).toBe('stable')
    expect(pGrowth.lastChecked).toBe('2026-04-01')
    // p-margin reflects the new positive review.
    const pMargin = after.pillars.find((p) => p.id === 'p-margin')
    expect(pMargin.trend).toBe('up')
    // Exactly one event-review log entry (replaced, not appended).
    const eventLogs = after.updateLog.filter(
      (entry) => entry.sourceType === 'eventReview' && entry.sourceEventId === 'e-1'
    )
    expect(eventLogs).toHaveLength(1)
    expect(eventLogs[0].pillarId).toBe('p-margin')
  })

  it('R2: re-submit moving event to different THESIS clears stale state from old thesis', () => {
    const firstSubmit = computeThesisEventReviewPatch({
      theses: [
        makeThesis({ id: 't-2330', stockId: '2330' }),
        makeThesis({
          id: 't-2454',
          stockId: '2454',
          pillars: [{ id: 'p-mtk', status: 'on_track', trend: 'stable' }],
        }),
      ],
      event: makeEvent({
        stocks: ['2330'],
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    expect(firstSubmit.nextTheses[0].pillars[0].status).toBe('watch')
    const secondSubmit = computeThesisEventReviewPatch({
      theses: firstSubmit.nextTheses,
      event: makeEvent({
        stocks: ['2454'],
        relatedPillars: [{ stockId: '2454', pillar: { id: 'p-mtk' } }],
      }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-26',
    })
    // OLD thesis t-2330 must be cleaned up.
    const t2330 = secondSubmit.nextTheses.find((t) => t.id === 't-2330')
    expect(t2330.pillars[0].status).toBe('on_track')
    expect(
      t2330.updateLog.filter((e) => e.sourceType === 'eventReview' && e.sourceEventId === 'e-1')
    ).toHaveLength(0)
    // NEW thesis t-2454 has the new mutation + log.
    const t2454 = secondSubmit.nextTheses.find((t) => t.id === 't-2454')
    expect(t2454.pillars[0].status).toBe('watch')
    expect(
      t2454.updateLog.filter((e) => e.sourceType === 'eventReview' && e.sourceEventId === 'e-1')
    ).toHaveLength(1)
  })

  // R3 (Codex R2 sweep P1 · 2026-05-25): multi-pillar same-thesis
  // re-submit retargeting to a SUBSET must reverse the dropped siblings.
  // Pre-R3 thesis-level logs carried no per-pillar provenance, so siblings
  // stayed in `watch/down` even after the user corrected the review target.
  it('R3: multi-pillar same-thesis retarget reverses no-longer-targeted sibling pillars', () => {
    const theses = [
      makeThesis({
        pillars: [
          { id: 'p-growth', status: 'on_track', trend: 'stable', lastChecked: '2026-04-01' },
          { id: 'p-margin', status: 'on_track', trend: 'stable', lastChecked: '2026-04-01' },
        ],
      }),
    ]
    // First submit: event hits both p-growth + p-margin, negative.
    const firstSubmit = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [
          { stockId: '2330', pillar: { id: 'p-growth' } },
          { stockId: '2330', pillar: { id: 'p-margin' } },
        ],
      }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    const firstThesis = firstSubmit.nextTheses[0]
    expect(firstThesis.pillars[0].status).toBe('watch')
    expect(firstThesis.pillars[1].status).toBe('watch')
    // Sanity: thesis-level log captured pillarMutations[] provenance.
    const firstLog = firstThesis.updateLog.find((e) => e.sourceEventId === 'e-1')
    expect(firstLog.pillarMutations).toHaveLength(2)
    expect(firstLog.pillarMutations.map((m) => m.pillarId).sort()).toEqual(['p-growth', 'p-margin'])

    // Second submit: same event id, NOW targets only p-growth (negative again).
    const secondSubmit = computeThesisEventReviewPatch({
      theses: firstSubmit.nextTheses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-26',
    })
    const after = secondSubmit.nextTheses[0]
    // p-margin must be REVERSED to original on_track (no longer targeted).
    const pMargin = after.pillars.find((p) => p.id === 'p-margin')
    expect(pMargin.status).toBe('on_track')
    expect(pMargin.trend).toBe('stable')
    expect(pMargin.lastChecked).toBe('2026-04-01')
    // p-growth re-mutated to watch from the (just-reversed) on_track baseline.
    const pGrowth = after.pillars.find((p) => p.id === 'p-growth')
    expect(pGrowth.status).toBe('watch')
    // Exactly one event-review log entry.
    const eventLogs = after.updateLog.filter((e) => e.sourceEventId === 'e-1')
    expect(eventLogs).toHaveLength(1)
    expect(eventLogs[0].pillarId).toBe('p-growth')
  })

  it('R2: manual user edit between submits prevents reversal clobber', () => {
    const firstSubmit = computeThesisEventReviewPatch({
      theses: [makeThesis()],
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    // User manually moves pillar from watch → behind between submissions.
    const userEdited = firstSubmit.nextTheses.map((t) => ({
      ...t,
      pillars: t.pillars.map((p) =>
        p.id === 'p-growth' ? { ...p, status: 'behind', trend: 'down' } : p
      ),
    }))
    // Re-submit moves to a different pillar.
    const secondSubmit = computeThesisEventReviewPatch({
      theses: userEdited.map((t) => ({
        ...t,
        pillars: [
          ...t.pillars,
          { id: 'p-margin', status: 'on_track', trend: 'stable', lastChecked: '2026-04-01' },
        ],
      })),
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-margin' } }],
      }),
      snapshot: { wasCorrect: true },
      reviewDate: '2026-05-26',
    })
    // User's manual `behind` edit must be preserved (NOT reverted to on_track).
    const pGrowth = secondSubmit.nextTheses[0].pillars.find((p) => p.id === 'p-growth')
    expect(pGrowth.status).toBe('behind')
    expect(pGrowth.trend).toBe('down')
  })

  // R2 (Codex P2 deleted pillar log) — deleted-pillar log uses null pillarId.
  it('R2: deleted exact pillar produces thesis-level log (pillarId=null)', () => {
    const theses = [makeThesis()]
    const { nextTheses } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-deleted' } }],
      }),
      snapshot: { wasCorrect: false },
      reviewDate: '2026-05-25',
    })
    const log = nextTheses[0].updateLog.find(
      (entry) => entry.sourceType === 'eventReview' && entry.sourceEventId === 'e-1'
    )
    expect(log).toBeDefined()
    expect(log.pillarId).toBeNull()
  })

  // R2 (Codex hostile-UX R3) — malformed outcome row defensive guard.
  it('R2: malformed contradictory outcome (no code) prevents aggregate wasCorrect from flipping pillar positive', () => {
    const theses = [makeThesis()]
    const { nextTheses } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: {
        wasCorrect: true, // aggregate positive
        reviewedStockOutcomes: [{ outcomeLabel: 'contradicted' }], // no code
      },
      reviewDate: '2026-05-25',
    })
    // The bad row neutralized the aggregate; impact is neutral, not positive.
    expect(nextTheses[0].pillars[0].trend).toBe('stable')
    expect(nextTheses[0].updateLog[0].impact).toBe('neutral')
  })

  it('Codex R1 #4: empty actual + no outcomes → neutral log, no status change', () => {
    const theses = [makeThesis()]
    const { nextTheses, changes } = computeThesisEventReviewPatch({
      theses,
      event: makeEvent({
        relatedPillars: [{ stockId: '2330', pillar: { id: 'p-growth' } }],
      }),
      snapshot: { wasCorrect: null }, // inconclusive
      reviewDate: '2026-05-25',
    })
    expect(nextTheses[0].pillars[0].status).toBe('on_track')
    expect(nextTheses[0].pillars[0].trend).toBe('stable')
    expect(nextTheses[0].updateLog[0].impact).toBe('neutral')
    expect(changes.pillarsUpdated).toBe(1) // lastChecked still updated
  })
})
