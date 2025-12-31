// @ts-check
import { describe, it, expect } from 'vitest'
import {
  isoWeekParts,
  isoWeekDayKey,
  failureSignature,
  buildDedupeKey,
  decideNotificationMode,
  notifyForRun,
} from '../../scripts/lib/podcast-cron-notify.mjs'

describe('isoWeekParts + isoWeekDayKey', () => {
  it('handles a Monday correctly', () => {
    const parts = isoWeekParts(new Date('2026-06-01T08:00:00Z'))
    expect(parts.dow).toBe(1) // Monday
    expect(parts.year).toBe(2026)
    expect(parts.week).toBeGreaterThan(0)
  })

  it('produces stable key format', () => {
    const k = isoWeekDayKey(new Date('2026-06-01T08:00:00Z'))
    expect(k).toMatch(/^\d{4}W\d{2}\d$/)
  })
})

describe('failureSignature', () => {
  it('is stable for same inputs (regardless of array order)', () => {
    const a = failureSignature('L2', ['FinMind', 'TWSE'], ['per', 'price'])
    const b = failureSignature('L2', ['TWSE', 'FinMind'], ['price', 'per'])
    expect(a).toBe(b)
  })
  it('differs when level differs', () => {
    const a = failureSignature('L2', [], [])
    const b = failureSignature('L3', [], [])
    expect(a).not.toBe(b)
  })
  it('returns 8 hex chars', () => {
    const s = failureSignature('L4', ['x'], ['y'])
    expect(s).toMatch(/^[0-9a-f]{8}$/)
  })
})

describe('buildDedupeKey', () => {
  it('combines level + signature + ISO week+day', () => {
    const k = buildDedupeKey('L3', 'abcd1234', new Date('2026-06-01T08:00:00Z'))
    expect(k).toMatch(/^podcast-cron:L3:abcd1234:2026W\d{2}1$/)
  })
})

describe('decideNotificationMode', () => {
  const baseInput = {
    level: /** @type {const} */ ('L0'),
    qualityGateTrip: false,
    qualityGateCatalystOnly: false,
    recentL3Failures: 0,
    isRecordingDayPrev: false,
  }

  it('L0 → silent', () => {
    const r = decideNotificationMode(baseInput)
    expect(r.should_fire).toBe(false)
    expect(r.mode).toBe('silent')
  })

  it('L1 → silent', () => {
    const r = decideNotificationMode({ ...baseInput, level: 'L1' })
    expect(r.should_fire).toBe(false)
    expect(r.mode).toBe('silent')
  })

  it('L2 not recording day → accumulate (no fire)', () => {
    const r = decideNotificationMode({ ...baseInput, level: 'L2' })
    expect(r.should_fire).toBe(false)
    expect(r.mode).toBe('accumulate')
  })

  it('L2 pre-recording day → summary (fire)', () => {
    const r = decideNotificationMode({ ...baseInput, level: 'L2', isRecordingDayPrev: true })
    expect(r.should_fire).toBe(true)
    expect(r.mode).toBe('summary')
  })

  it('L3 first time → accumulate (fire but weekly)', () => {
    const r = decideNotificationMode({ ...baseInput, level: 'L3' })
    expect(r.should_fire).toBe(true)
    expect(r.mode).toBe('accumulate')
  })

  it('L3 after 2 consecutive → escalate immediate', () => {
    const r = decideNotificationMode({ ...baseInput, level: 'L3', recentL3Failures: 2 })
    expect(r.should_fire).toBe(true)
    expect(r.mode).toBe('immediate')
  })

  it('L4 → immediate', () => {
    const r = decideNotificationMode({ ...baseInput, level: 'L4' })
    expect(r.should_fire).toBe(true)
    expect(r.mode).toBe('immediate')
  })

  it('BLOCK → immediate', () => {
    const r = decideNotificationMode({ ...baseInput, level: 'BLOCK' })
    expect(r.should_fire).toBe(true)
    expect(r.mode).toBe('immediate')
  })

  it('Quality Gate trip non-catalyst → immediate (overrides L0/L1)', () => {
    const r = decideNotificationMode({ ...baseInput, level: 'L0', qualityGateTrip: true })
    expect(r.should_fire).toBe(true)
    expect(r.mode).toBe('immediate')
  })

  it('Quality Gate trip catalyst-only → does not escalate', () => {
    const r = decideNotificationMode({
      ...baseInput,
      level: 'L0',
      qualityGateTrip: true,
      qualityGateCatalystOnly: true,
    })
    expect(r.should_fire).toBe(false)
  })
})

describe('notifyForRun dry-run', () => {
  it('makes correct decision in dry-run mode without calling gh', async () => {
    const r = await notifyForRun({
      logEntry: {
        run_id: '20260601-1640',
        attempt_id: '20260601-1640-a01',
        level: 'L4',
        sources_failed: ['FinMind'],
        quality_gate: { gates_failed: [] },
        as_of: '2026-06-01T08:40:00Z',
        duration_s: 22.4,
      },
      now: new Date('2026-06-01T08:40:00Z'),
      dryRun: true,
    })
    expect(r.level).toBe('L4')
    expect(r.decision.should_fire).toBe(true)
    expect(r.decision.mode).toBe('immediate')
    expect(r.dedupeKey).toMatch(/^podcast-cron:L4:[0-9a-f]{8}:\d{4}W\d{2}\d$/)
    expect(r.fired).toBe(false) // dry-run never fires
  })

  it('L1 decision is silent + does not call gh', async () => {
    const r = await notifyForRun({
      logEntry: {
        run_id: '20260601-1640',
        attempt_id: '20260601-1640-a01',
        level: 'L1',
        sources_failed: [],
        quality_gate: { gates_failed: [] },
      },
      now: new Date('2026-06-01T08:40:00Z'),
      dryRun: false, // even non-dry-run, L1 is silent so no gh call
    })
    expect(r.decision.should_fire).toBe(false)
    expect(r.fired).toBe(false)
  })

  it('Qwen R2 G2 — all-dryRun gates_failed does NOT fire (treated as catalystOnly informational)', async () => {
    // PR #421 daily_mutation_2sigma during staged rollout pushes rows with
    // isDryRun:true. Notify must not interpret these as a real Quality Gate
    // trip. Otherwise day-1 of the rollout would spam alerts even though no
    // stock actually got degraded.
    const r = await notifyForRun({
      logEntry: {
        run_id: '20260601-1640',
        attempt_id: '20260601-1640-a01',
        level: 'L0',
        sources_failed: [],
        quality_gate: {
          gates_failed: [
            {
              gate: 'daily_mutation_2sigma',
              detail: '1 non-catalyst mutation(s) > 2σ [DRY-RUN, no degrade]: ...',
              isGroupCatalyst: false,
              isDryRun: true,
            },
          ],
        },
      },
      now: new Date('2026-06-01T08:40:00Z'),
      dryRun: true,
    })
    expect(r.decision.should_fire).toBe(false)
    expect(r.fired).toBe(false)
  })

  it('Qwen R2 G2 — mixed dryRun + catalyst still treated as informational (no fire)', async () => {
    const r = await notifyForRun({
      logEntry: {
        run_id: '20260601-1640',
        attempt_id: '20260601-1640-a01',
        level: 'L0',
        sources_failed: [],
        quality_gate: {
          gates_failed: [
            { gate: 'daily_mutation_2sigma', isGroupCatalyst: true, isDryRun: false },
            { gate: 'daily_mutation_2sigma', isGroupCatalyst: false, isDryRun: true },
          ],
        },
      },
      now: new Date('2026-06-01T08:40:00Z'),
      dryRun: true,
    })
    expect(r.decision.should_fire).toBe(false)
  })

  it('Qwen R2 G2 — a real non-catalyst non-dryRun row STILL fires (regression guard)', async () => {
    // Make sure G2 mitigation did not over-broaden the filter — a genuine
    // production trip must still escalate immediately.
    const r = await notifyForRun({
      logEntry: {
        run_id: '20260601-1640',
        attempt_id: '20260601-1640-a01',
        level: 'L0',
        sources_failed: [],
        quality_gate: {
          gates_failed: [
            { gate: 'field_ranges', isGroupCatalyst: false, isDryRun: false },
          ],
        },
      },
      now: new Date('2026-06-01T08:40:00Z'),
      dryRun: true,
    })
    expect(r.decision.should_fire).toBe(true)
    expect(r.decision.mode).toBe('immediate')
  })
})
