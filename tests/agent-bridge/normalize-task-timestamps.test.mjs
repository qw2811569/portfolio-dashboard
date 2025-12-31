// @ts-check
/**
 * agent-bridge #5 (Codex audit): preserve persisted `updatedAt` on load,
 * only bump it on actual mutation.
 *
 * Old bug: normalizeTask() set `updatedAt: now` unconditionally, then
 * loadTasks() persisted immediately. Every pm2 restart rewrote every
 * task's updatedAt → 23 stale tasks all looked "updated just now",
 * killing audit-trail semantics.
 *
 * Per memory feedback_codex_forgets_tscheck_directive: @ts-check at top.
 */
import { describe, it, expect } from 'vitest'
// PR #293 R2 (Codex B4): import from the pure lib module, NOT server.mjs.
// On CI, vitest workers occasionally tripped the main-module guard at the
// bottom of server.mjs and triggered server.listen() → EADDRINUSE.
import { normalizeTask } from '../../agent-bridge-standalone/lib/task-normalizer.mjs'

describe('normalizeTask (#5 timestamp preservation)', () => {
  it('LOAD case: preserves persisted updatedAt when raw has it', () => {
    const persistedAt = Date.now() - 7 * 24 * 60 * 60 * 1000 // 7 days ago
    const raw = {
      id: 't1',
      title: 'old task',
      createdAt: persistedAt,
      updatedAt: persistedAt,
    }
    const result = normalizeTask(raw)
    expect(result.updatedAt).toBe(persistedAt)
    expect(result.createdAt).toBe(persistedAt)
  })

  it('LOAD with cur fallback: preserves cur.updatedAt when raw has none', () => {
    const persistedAt = Date.now() - 3 * 60 * 60 * 1000 // 3 hours ago
    const cur = { id: 't2', updatedAt: persistedAt, title: 'existing' }
    const raw = { id: 't2', title: 'merged' } // no updatedAt
    const result = normalizeTask(raw, cur)
    expect(result.updatedAt).toBe(persistedAt)
  })

  it('NEW task: defaults updatedAt to now when neither raw nor cur has it', () => {
    const before = Date.now()
    const result = normalizeTask({ id: 'new-t', title: 'fresh' })
    const after = Date.now()
    expect(result.updatedAt).toBeGreaterThanOrEqual(before)
    expect(result.updatedAt).toBeLessThanOrEqual(after)
  })

  it('MUTATION: explicit updatedAt in raw wins (mutation boundary bumps it)', () => {
    const persistedAt = Date.now() - 10 * 60 * 1000 // 10 min ago
    const cur = { id: 't3', updatedAt: persistedAt }
    const mutationAt = Date.now()
    const result = normalizeTask({ id: 't3', updatedAt: mutationAt }, cur)
    expect(result.updatedAt).toBe(mutationAt)
    expect(result.updatedAt).not.toBe(persistedAt)
  })

  it('R2 edge: updatedAt = 0 (Unix epoch) is preserved, NOT treated as missing', () => {
    // `??` short-circuits only on null/undefined, so 0 must survive.
    // (Unlikely in practice but Codex B5 asked to lock this in a test.)
    const result = normalizeTask({ id: 'epoch', title: 'x', updatedAt: 0 })
    expect(result.updatedAt).toBe(0)
  })

  it('R2 edge: ISO string updatedAt is rejected (falls back to cur/now)', () => {
    // normTs only accepts finite numbers. ISO strings fall through.
    const persistedAt = Date.now() - 60_000
    const cur = { id: 't', updatedAt: persistedAt }
    const result = normalizeTask({ id: 't', updatedAt: '2026-05-31T00:00:00Z' }, cur)
    // ISO string ignored → falls back to cur.updatedAt
    expect(result.updatedAt).toBe(persistedAt)
  })

  it('regression: simulated pm2 restart does NOT rewrite all timestamps', () => {
    // Pretend disk had this state before restart
    const oldUpdatedAt = Date.now() - 24 * 60 * 60 * 1000 // 1 day ago
    const persisted = [
      { id: 'a', title: 'A', updatedAt: oldUpdatedAt },
      { id: 'b', title: 'B', updatedAt: oldUpdatedAt - 1000 },
      { id: 'c', title: 'C', updatedAt: oldUpdatedAt - 2000 },
    ]
    // Simulate loadTasks() → normalizeTask call per task
    const loaded = persisted.map((raw) => normalizeTask(raw))
    // None of them should have their updatedAt rewritten to "now"
    const now = Date.now()
    for (const task of loaded) {
      expect(task.updatedAt).toBeLessThan(now - 1000) // at least 1s in the past
    }
    expect(loaded[0].updatedAt).toBe(oldUpdatedAt)
  })
})
