// @ts-check
//
// autostart 的判斷只有一個：**這個 session 已經有 contract 了嗎？有的話它結案了沒？**
// 沒結案就不能開新的，因為開新的等於把上一輪還沒做完的工作覆蓋掉。
//
// 2026-08-27 Codex R13 的缺陷：`evaluate(contract)` 只傳一個參數，
// 而 `evaluate` 的第三個參數（交付物存在性 probe）預設是 `() => true`——
// 也就是「拿不到 probe 時，交付物一律當成存在」。
// 於是 required deliverable 明明不在硬碟上，裁決照樣 ok，
// 舊 contract 被判定已結案，然後被覆蓋掉。
import { describe, expect, it } from 'vitest'
import { decide } from '../../scripts/turn-contract-autostart.mjs'
import { evaluate } from '../../scripts/lib/turn-contract.mjs'

const baseContract = (overrides = {}) => ({
  schema: 1,
  sessionId: 's1',
  turnId: 't1',
  mode: 'shadow',
  rootGoal: '把 contract 接上電',
  items: [],
  leases: [],
  deliverables: [],
  terminal: { reason: 'complete' },
  interventionCount: 0,
  updatedAt: '2026-08-27T00:00:00.000Z',
  ...overrides,
})

const contractWith = (overrides = {}) => JSON.stringify(baseContract(overrides))

/** 固定用 `/loop` 當入口，確保走得到 create 那條分支。 */
const run = (contractJson, pathExists) =>
  decide(
    { session_id: 's1', prompt: '/loop' },
    {
      contractPath: '/fake/c.json',
      fileExists: pathExists,
      readFile: () => contractJson,
      contractRoot: () => '/fake',
    },
  )

describe('autostart · 交付物驗不到就不准判已結案', () => {
  it('交付物真的在 → 判已結案 → 開新 contract', () => {
    const json = contractWith({ deliverables: [{ path: '/fake/report.md' }] })
    // 這支 probe 對 contract 檔與交付物都回 true
    const d = run(json, () => true)
    expect(d.create, '交付物齊了卻不開新帳').toBe(true)
  })

  it('required 交付物不存在 → 不算結案 → ALREADY_ACTIVE，不覆蓋', () => {
    const json = contractWith({ deliverables: [{ path: '/fake/report.md' }] })
    // contract 檔在、交付物不在——這正是舊版會誤判的情境
    const d = run(json, (p) => p === '/fake/c.json')
    expect(d.create, '交付物不存在卻把舊 contract 當結案覆蓋掉').toBe(false)
    expect(d.why).toBe('ALREADY_ACTIVE')
  })

  it('required: false 的交付物不存在 → 不影響結案判定', () => {
    const json = contractWith({ deliverables: [{ path: '/fake/optional.md', required: false }] })
    const d = run(json, (p) => p === '/fake/c.json')
    expect(d.create).toBe(true)
  })

  it('沒有 terminal 提案 → 不算結案（提案不是裁決，沒提案更不是）', () => {
    const json = contractWith({ terminal: null })
    const d = run(json, () => true)
    expect(d.create).toBe(false)
    expect(d.why).toBe('ALREADY_ACTIVE')
  })
})

describe('evaluate · 沒拿到 probe 時 fail-closed', () => {
  const withDeliverable = baseContract({ deliverables: [{ path: '/fake/report.md' }] })

  it('有 required 交付物但沒傳 probe → DELIVERABLE_UNVERIFIABLE，不是 ok', () => {
    const v = evaluate(withDeliverable)
    expect(v.ok, '驗不到卻回 ok——這就是 fail-open').toBe(false)
    expect(v.codes).toContain('DELIVERABLE_UNVERIFIABLE')
    // 訊息要說出「幾筆」，讓人知道規模，不是只丟一個代碼
    expect(v.actionable.join('\n')).toMatch(/有 1 筆 required deliverable/u)
  })

  it('沒有 required 交付物時，沒傳 probe 不該開這個 code（不誤報）', () => {
    const v = evaluate({ ...withDeliverable, deliverables: [] })
    expect(v.codes).not.toContain('DELIVERABLE_UNVERIFIABLE')
  })

  it('required: false 的交付物不會觸發 UNVERIFIABLE', () => {
    const v = evaluate({
      ...withDeliverable,
      deliverables: [{ path: '/fake/x.md', required: false }],
    })
    expect(v.codes).not.toContain('DELIVERABLE_UNVERIFIABLE')
  })

  it('傳了 probe 且交付物不存在 → DELIVERABLE_MISSING（跟 UNVERIFIABLE 分開）', () => {
    const v = evaluate(withDeliverable, {}, () => false)
    expect(v.codes).toContain('DELIVERABLE_MISSING')
    expect(v.codes).not.toContain('DELIVERABLE_UNVERIFIABLE')
  })
})
