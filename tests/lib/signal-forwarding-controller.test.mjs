// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSignalForwardingController } from '../../scripts/lib/signal-forwarding-controller.mjs'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('createSignalForwardingController (target = dedicated process group)', () => {
  it('第一訊號決定退出身分，後續訊號仍轉發，只有一個 5000ms deadline', () => {
    const kill = vi.fn(() => true)
    const setTimeoutFn = vi.fn((fn, ms) => setTimeout(fn, ms))
    const c = createSignalForwardingController({ kill, graceMs: 5000, setTimeoutFn })
    expect(c.firstForwardKillOk).toBeNull()
    expect(c.killAttempted).toBe(false)
    c.forwardSignal('SIGTERM')
    vi.advanceTimersByTime(750)
    c.forwardSignal('SIGINT')
    expect(c.forwardedSignal).toBe('SIGTERM')
    expect(kill.mock.calls).toEqual([['SIGTERM'], ['SIGINT']])
    expect(setTimeoutFn).toHaveBeenCalledTimes(1)
    expect(setTimeoutFn.mock.calls[0][1]).toBe(5000)
    vi.advanceTimersByTime(4249)
    expect(kill).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    expect(kill.mock.calls).toEqual([['SIGTERM'], ['SIGINT'], ['SIGKILL']])
    expect(c.killAttempted).toBe(true)
    expect(c.hasEscalationTimer).toBe(false)
    c.forwardSignal('SIGINT')
    expect(setTimeoutFn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10000)
    expect(kill.mock.calls.filter(([signal]) => signal === 'SIGKILL')).toHaveLength(1)
  })

  it('direct child 結束不是 API 的死亡事件；未確認 target 死亡時仍 escalate', () => {
    const kill = vi.fn(() => true)
    const c = createSignalForwardingController({ kill, graceMs: 5000 })
    c.forwardSignal('SIGTERM')
    // 不呼叫 markTargetDead：child exit 不能代替整組死亡證據。
    expect(c.hasEscalationTimer).toBe(true)
    vi.advanceTimersByTime(5000)
    expect(kill).toHaveBeenNthCalledWith(2, 'SIGKILL')
  })

  it('確認整組死亡才撤掉 timer，後來訊號仍保留第一取消身分但不再 kill', () => {
    const kill = vi.fn(() => true)
    const onEscalate = vi.fn()
    const clearTimeoutFn = vi.fn(clearTimeout)
    const c = createSignalForwardingController({ kill, graceMs: 5000, clearTimeoutFn, onEscalate })
    c.forwardSignal('SIGTERM')
    c.markTargetDead()
    expect(clearTimeoutFn).toHaveBeenCalledTimes(1)
    expect(c.hasEscalationTimer).toBe(false)
    c.forwardSignal('SIGINT')
    vi.advanceTimersByTime(10000)
    expect(kill).toHaveBeenCalledTimes(1)
    expect(onEscalate).not.toHaveBeenCalled()
    expect(c.escalationKillOk).toBeNull()
    expect(c.forwardedSignal).toBe('SIGTERM')
  })

  it('target 在取消前就已確認死亡：不 kill 但仍記取消訊號', () => {
    const kill = vi.fn(() => true)
    const c = createSignalForwardingController({ kill, graceMs: 5000 })
    c.markTargetDead()
    c.forwardSignal('SIGINT')
    expect(c.forwardedSignal).toBe('SIGINT')
    expect(c.firstForwardKillOk).toBeNull()
    expect(c.killAttempted).toBe(false)
    expect(kill).not.toHaveBeenCalled()
    expect(c.hasEscalationTimer).toBe(false)
  })

  it.each([true, false])(
    'kill result %s is retained and passed to onEscalate only after SIGKILL',
    (ok) => {
      const kill = vi.fn(() => ok)
      const onEscalate = vi.fn(() => {
        expect(kill).toHaveBeenLastCalledWith('SIGKILL')
        expect(kill).toHaveBeenCalledTimes(2)
      })
      const c = createSignalForwardingController({ kill, graceMs: 5000, onEscalate })
      expect(c.escalationKillOk).toBeNull()
      c.forwardSignal('SIGTERM')
      expect(c.firstForwardKillOk).toBe(ok)
      expect(c.killAttempted).toBe(true)
      expect(onEscalate).not.toHaveBeenCalled()
      vi.advanceTimersByTime(5000)
      expect(c.escalationKillOk).toBe(ok)
      expect(onEscalate).toHaveBeenCalledExactlyOnceWith(ok)
    }
  )

  it('失敗的第一次轉發不能被後來的成功覆寫，也不能撤掉 escalation', () => {
    const kill = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
    const c = createSignalForwardingController({ kill, graceMs: 5000 })
    c.forwardSignal('SIGTERM')
    c.forwardSignal('SIGINT')
    expect(c.firstForwardKillOk).toBe(false)
    vi.advanceTimersByTime(5000)
    expect(c.escalationKillOk).toBe(true)
    expect(kill).toHaveBeenCalledTimes(3)
  })

  it('explicit teardown clears timer (calling this before group death would remove the safety net)', () => {
    const kill = vi.fn(() => true)
    const c = createSignalForwardingController({ kill, graceMs: 5000 })
    c.forwardSignal('SIGTERM')
    c.clearEscalation()
    expect(c.hasEscalationTimer).toBe(false)
    vi.advanceTimersByTime(10000)
    expect(kill).toHaveBeenCalledTimes(1)
  })
})
