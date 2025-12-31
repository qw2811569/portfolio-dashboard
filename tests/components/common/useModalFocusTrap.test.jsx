// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getFocusableNodes,
  useModalFocusTrap,
} from '../../../src/components/common/useModalFocusTrap.js'

function TrapHarness({
  initialActive = true,
  onEscape = null,
  conditionalLauncher = false,
  useRestoreRef = false,
}) {
  const ref = useRef(null)
  const fabRef = useRef(null)
  const [active, setActive] = useState(initialActive)
  useModalFocusTrap({
    active,
    containerRef: ref,
    onEscape,
    restoreFocusRef: useRestoreRef ? fabRef : null,
  })
  // conditionalLauncher mimics CmdKPalette's FAB: it only exists while CLOSED, so the node
  // captured at open time is gone by close — restoration must target the re-rendered node.
  const launcherVisible = !conditionalLauncher || !active
  return (
    <div>
      {launcherVisible ? (
        <button ref={fabRef} type="button" data-testid="launcher" onClick={() => setActive(true)}>
          launch
        </button>
      ) : null}
      <button type="button" data-testid="deactivate" onClick={() => setActive(false)}>
        close
      </button>
      <button type="button" data-testid="other">
        other
      </button>
      {active ? (
        <div ref={ref} role="dialog">
          <button type="button" data-testid="first">
            first
          </button>
          <button type="button" data-testid="mid">
            mid
          </button>
          <button type="button" data-testid="last">
            last
          </button>
        </div>
      ) : null}
    </div>
  )
}

describe('useModalFocusTrap', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}])
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('cycles focus to the first node when Tab is pressed on the last node', () => {
    render(<TrapHarness />)
    const first = screen.getByTestId('first')
    const last = screen.getByTestId('last')
    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)
  })

  it('cycles focus to the last node when Shift+Tab is pressed on the first node', () => {
    render(<TrapHarness />)
    const first = screen.getByTestId('first')
    const last = screen.getByTestId('last')
    first.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })

  it('advances Tab within the current scope in the middle of the focus order', () => {
    render(<TrapHarness />)
    const mid = screen.getByTestId('mid')
    mid.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByTestId('last'))
  })

  it('calls onEscape only when provided', () => {
    const onEscape = vi.fn()
    render(<TrapHarness onEscape={onEscape} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onEscape).toHaveBeenCalledTimes(1)
  })

  it('restores focus to a launcher that stays mounted (launchSource fallback)', async () => {
    render(<TrapHarness initialActive={false} />)
    const launcher = screen.getByTestId('launcher')
    launcher.focus()
    fireEvent.click(launcher)
    expect(screen.getByTestId('first')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('deactivate'))
    await waitFor(() => expect(document.activeElement).toBe(launcher))
  })

  it('restores focus to the RE-RENDERED launcher when it unmounts while the modal is open', async () => {
    // CmdKPalette case: the FAB unmounts on open, so the captured node is stale by close.
    // restoreFocusRef must resolve to the freshly re-rendered launcher node.
    render(<TrapHarness initialActive={false} conditionalLauncher useRestoreRef />)
    const launcher = screen.getByTestId('launcher')
    launcher.focus()
    fireEvent.click(launcher)
    // launcher is now unmounted (mimics the FAB disappearing while the palette is open)
    expect(screen.queryByTestId('launcher')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('deactivate'))
    const reRenderedLauncher = await screen.findByTestId('launcher')
    expect(reRenderedLauncher).not.toBe(launcher) // genuinely a new node
    await waitFor(() => expect(document.activeElement).toBe(reRenderedLauncher))
  })
})

describe('useModalFocusTrap · real-rAF reopen race', () => {
  // No rAF mock here: a close that schedules restoration, then a reopen before the frame fires,
  // must CANCEL the restoration so focus is not yanked out of the freshly reopened dialog.
  const nextFrame = () =>
    new Promise((resolve) =>
      window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))
    )

  it('cancels a pending focus restoration when the modal reopens before the frame', async () => {
    render(<TrapHarness initialActive={false} />)
    const launcher = screen.getByTestId('launcher')
    launcher.focus()
    fireEvent.click(launcher) // open
    const first = screen.getByTestId('first')
    first.focus()
    fireEvent.click(screen.getByTestId('deactivate')) // close → schedules restoration
    fireEvent.click(screen.getByTestId('launcher')) // reopen before the frame → must cancel
    await nextFrame()
    // dialog is open again and focus was NOT snapped back to the launcher
    expect(screen.getByTestId('first')).toBeInTheDocument()
    expect(document.activeElement).not.toBe(screen.getByTestId('launcher'))
  })

  it('retries restoration across frames while the launcher is momentarily hidden', async () => {
    // The real CmdK FAB is briefly visibility:hidden (overlay-blocking style still applied during
    // the close render) so .focus() is a no-op and focus is stranded on <body>. jsdom does not
    // model visibility, so simulate it: the launcher rejects focus (leaves activeElement on body)
    // for the first 2 frames, then accepts on the 3rd — the hook must keep retrying until it lands.
    render(<TrapHarness initialActive useRestoreRef />)
    const launcher = screen.getByTestId('launcher')
    screen.getByTestId('first').focus()
    let calls = 0
    const realFocus = HTMLElement.prototype.focus
    launcher.focus = function patched() {
      calls += 1
      if (calls >= 3) realFocus.call(this)
    }
    fireEvent.click(screen.getByTestId('deactivate')) // close → dialog unmounts, focus → body
    await waitFor(() => expect(document.activeElement).toBe(launcher))
    expect(calls).toBeGreaterThanOrEqual(3)
  })

  it('does not steal focus the user moved during the hidden-launcher retry window', () => {
    // Codex R3: with the launcher hidden for a frame, if the user focuses another control before
    // the retry succeeds, the retry must NOT yank focus back. Manual frame queue for determinism.
    const frames = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.push(cb)
      return frames.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      if (id) frames[id - 1] = null
    })
    render(<TrapHarness initialActive useRestoreRef />)
    const launcher = screen.getByTestId('launcher')
    const other = screen.getByTestId('other')
    screen.getByTestId('first').focus()
    launcher.focus = vi.fn() // launcher is "hidden": focus() is a no-op (activeElement unchanged)

    fireEvent.click(screen.getByTestId('deactivate')) // close → focus drops to body, schedules frame 1
    const f1 = frames.shift()
    f1 && f1() // first attempt: focus() no-op, focus still on body → schedules frame 2
    expect(launcher.focus).toHaveBeenCalledTimes(1)

    other.focus() // user moves focus during the retry window
    expect(document.activeElement).toBe(other)

    const f2 = frames.shift()
    f2 && f2() // retry must bail before focus() because activeElement !== body
    expect(launcher.focus).toHaveBeenCalledTimes(1) // not called again
    expect(document.activeElement).toBe(other) // focus NOT stolen back
  })
})

describe('NAV 9 restoration validity and cancellation', () => {
  let frames
  beforeEach(() => {
    frames = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.push(cb)
      return frames.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it.each(['hidden', 'disabled', 'detached'])(
    'retries a temporarily %s target using current ref',
    (kind) => {
      render(<TrapHarness initialActive={false} useRestoreRef />)
      const launcher = screen.getByTestId('launcher')
      launcher.focus()
      fireEvent.click(launcher)
      screen.getByTestId('first').focus()
      if (kind === 'hidden') launcher.style.visibility = 'hidden'
      if (kind === 'disabled') launcher.disabled = true
      if (kind === 'detached') launcher.remove()
      fireEvent.click(screen.getByTestId('deactivate'))
      const focus = vi.spyOn(launcher, 'focus')
      frames.shift()(0)
      expect(focus).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(document.body)
      if (kind === 'hidden') launcher.style.visibility = 'visible'
      if (kind === 'disabled') launcher.disabled = false
      if (kind === 'detached') document.body.appendChild(launcher)
      frames.shift()(0)
      expect(launcher).toHaveFocus()
      expect(focus).toHaveBeenCalledWith({ preventScroll: true })
      if (kind === 'detached') launcher.remove()
    }
  )

  it('cancels the old restoration frame when the palette quickly reopens', () => {
    render(<TrapHarness initialActive={false} useRestoreRef />)
    const launcher = screen.getByTestId('launcher')
    launcher.focus()
    fireEvent.click(launcher)
    screen.getByTestId('first').focus()
    fireEvent.click(screen.getByTestId('deactivate'))
    expect(frames).toHaveLength(1)
    fireEvent.click(launcher)
    expect(window.cancelAnimationFrame).toHaveBeenCalled()
    screen.getByTestId('first').focus()
    // Even if a queued callback raced cancellation, it must not take dialog focus.
    frames.shift()(0)
    expect(screen.getByTestId('first')).toHaveFocus()
  })

  it('bounds unavailable-target retries at 20 frames', () => {
    render(<TrapHarness initialActive={false} useRestoreRef />)
    const launcher = screen.getByTestId('launcher')
    launcher.focus()
    fireEvent.click(launcher)
    screen.getByTestId('first').focus()
    launcher.disabled = true
    fireEvent.click(screen.getByTestId('deactivate'))
    let attempts = 0
    while (frames.length && attempts < 30) {
      frames.shift()(0)
      attempts++
    }
    expect(attempts).toBe(20)
    expect(frames).toHaveLength(0)
    expect(document.activeElement).toBe(document.body)
  })

  it('does not steal focus already moved before the first restoration frame', () => {
    render(<TrapHarness initialActive={false} useRestoreRef />)
    const launcher = screen.getByTestId('launcher')
    launcher.focus()
    fireEvent.click(launcher)
    screen.getByTestId('first').focus()
    fireEvent.click(screen.getByTestId('deactivate'))
    const other = screen.getByTestId('other')
    other.focus()
    frames.shift()(0)
    expect(other).toHaveFocus()
    expect(frames).toHaveLength(0)
  })
})

describe('getFocusableNodes', () => {
  it('returns enabled, visible focusables in DOM order and skips disabled / aria-hidden / tabindex=-1', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <a href="#a">a</a>
      <button>b</button>
      <button disabled>disabled</button>
      <input />
      <div tabindex="0">tabbable</div>
      <div tabindex="-1">not tabbable</div>
      <button aria-hidden="true">hidden</button>
    `
    const nodes = getFocusableNodes(root)
    expect(nodes.map((n) => n.textContent || n.tagName)).toEqual(['a', 'b', 'INPUT', 'tabbable'])
    expect(getFocusableNodes(null)).toEqual([])
  })
})
