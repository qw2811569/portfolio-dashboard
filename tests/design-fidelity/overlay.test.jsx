// @vitest-environment jsdom
/**
 * Authority:
 *   docs/design-handoff/2026-06-09設計交接檔/project/v2/OVERLAY-DESIGN-LOCK.md
 * jsdom verifies lifecycle bookkeeping; Chromium verifies inert and focus behavior.
 */
import { StrictMode, useRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useOverlayIsolation } from '../../src/hooks/useOverlayIsolation.js'
import {
  registerOverlay,
  isOverlayRestoringFocus,
  captureOverlayTrigger,
} from '../../src/lib/overlayIsolation.js'

const releases = []
afterEach(async () => {
  cleanup()
  releases.splice(0).forEach((release) => release())
  await Promise.resolve()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})
function fixture() {
  document.body.innerHTML =
    '<div id="root"><button id="launch">背景</button><div inert="legacy" id="collapsed"><button>收合</button></div></div><div role="status">完成</div><div id="parent" tabindex="-1"><button id="child-launch">子層</button><button id="tail">尾端</button></div><div id="child" tabindex="-1"><button id="child-control">確認</button></div>'
  return document.getElementById('root')
}
function owner(id, settings = {}) {
  const release = registerOverlay(() => ({
    container: () => document.getElementById(id),
    ...settings,
  }))
  releases.push(release)
  return release
}

describe('OVERLAY LOCK bookkeeping (browser suite proves native behavior)', () => {
  it('only the top scope is interactive; final release restores exact inert baseline', async () => {
    const root = fixture()
    root.setAttribute('inert', 'original')
    const parent = owner('parent')
    expect(root.getAttribute('inert')).toBe('original')
    expect(document.querySelector('[role="status"]').closest('[inert]')).toBeNull()
    const child = owner('child')
    expect(document.getElementById('parent')).toHaveAttribute('inert')
    child()
    expect(root).toHaveAttribute('inert')
    expect(document.getElementById('parent')).not.toHaveAttribute('inert')
    parent()
    await Promise.resolve()
    expect(root.getAttribute('inert')).toBe('original')
    expect(document.getElementById('collapsed').getAttribute('inert')).toBe('legacy')
  })
  it('disconnects the body observer only on final release and re-arms a fresh lifetime', () => {
    fixture()
    const observe = vi.spyOn(MutationObserver.prototype, 'observe')
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
    for (let lifetime = 0; lifetime < 2; lifetime++) {
      const parent = owner('parent')
      const instance = observe.mock.instances[lifetime]
      expect(observe.mock.calls[lifetime]).toEqual([
        document.body,
        { childList: true, subtree: true },
      ])
      const child = owner('child')
      child()
      expect(disconnect.mock.instances).not.toContain(instance)
      parent()
      expect(disconnect.mock.instances.filter((node) => node === instance)).toHaveLength(1)
      parent()
      expect(disconnect.mock.instances.filter((node) => node === instance)).toHaveLength(1)
    }
    expect(observe).toHaveBeenCalledTimes(2)
    expect(disconnect).toHaveBeenCalledTimes(2)
  })
  it('withdraws underlying aria-modal and restores its exact original value', async () => {
    fixture()
    const panel = document.getElementById('parent')
    panel.setAttribute('role', 'dialog')
    for (const baseline of ['true', 'false', null]) {
      if (baseline === null) panel.removeAttribute('aria-modal')
      else panel.setAttribute('aria-modal', baseline)
      const parent = owner('parent')
      const child = owner('child')
      expect(panel).toHaveAttribute('inert')
      expect(panel.getAttribute('aria-modal')).toBe(baseline === 'true' ? null : baseline)
      child()
      expect(panel).not.toHaveAttribute('inert')
      expect(panel.getAttribute('aria-modal')).toBe(baseline)
      parent()
      await Promise.resolve()
    }
  })
  it.each([null, 'own'])(
    'withdraws nested aria-modal without reading or writing descendant inert (%s)',
    async (baseline) => {
      fixture()
      const panel = document.getElementById('parent')
      panel.setAttribute('role', 'dialog')
      panel.setAttribute('aria-modal', 'true')
      if (baseline !== null) panel.setAttribute('inert', baseline)
      const shell = document.createElement('div')
      shell.dataset.overlayKind = 'blocking'
      panel.before(shell)
      shell.append(panel)
      const parent = owner('parent')
      const inertGet = vi.fn()
      const inertSet = vi.fn()
      Object.defineProperty(panel, 'inert', { configurable: true, get: inertGet, set: inertSet })
      const getAttribute = vi.spyOn(panel, 'getAttribute')
      const setAttribute = vi.spyOn(panel, 'setAttribute')
      const removeAttribute = vi.spyOn(panel, 'removeAttribute')
      const child = owner('child')
      expect(shell).toHaveAttribute('inert')
      expect(panel).not.toHaveAttribute('aria-modal')
      expect(panel.attributes.getNamedItem('inert')?.value ?? null).toBe(baseline)
      expect(setAttribute.mock.calls.filter(([name]) => name === 'inert')).toEqual([])
      // A descendant's own writer may change its value while the shell is isolated.
      panel.setAttribute('inert', 'consumer-changed')
      setAttribute.mockClear()
      child()
      expect(panel).toHaveAttribute('aria-modal', 'true')
      expect(panel.attributes.getNamedItem('inert').value).toBe('consumer-changed')
      expect(shell).not.toHaveAttribute('inert')
      parent()
      await Promise.resolve()
      expect(panel).toHaveAttribute('aria-modal', 'true')
      expect(panel.attributes.getNamedItem('inert').value).toBe('consumer-changed')
      expect(inertGet).not.toHaveBeenCalled()
      expect(inertSet).not.toHaveBeenCalled()
      for (const spy of [getAttribute, setAttribute, removeAttribute])
        expect(spy.mock.calls.filter(([name]) => name === 'inert')).toEqual([])
    }
  )
  it('Escape belongs to exactly one owner; rerender resolves the latest callback', () => {
    fixture()
    const parentClose = vi.fn(),
      childClose = vi.fn()
    owner('parent', { onEscape: parentClose })
    const child = owner('child', { onEscape: childClose })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(childClose).toHaveBeenCalledOnce()
    expect(parentClose).not.toHaveBeenCalled()
    child()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(parentClose).toHaveBeenCalledOnce()
  })
  it('zero controls trap on the dialog and repeated cleanup does not unlock the parent', () => {
    fixture()
    owner('parent')
    document.getElementById('child').replaceChildren()
    const child = owner('child')
    fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true })
    expect(document.getElementById('child')).toHaveFocus()
    child()
    child()
    expect(document.getElementById('root')).toHaveAttribute('inert')
  })
  it('StrictMode and callback churn keep one live lease and release on unmount', async () => {
    document.body.innerHTML = '<div id="root"><button>背景</button></div>'
    function Owner({ close }) {
      const ref = useRef(null)
      useOverlayIsolation({ active: true, container: () => ref.current, onEscape: close })
      return (
        <div ref={ref} role="dialog" tabIndex={-1}>
          <button>內部</button>
        </div>
      )
    }
    const stale = vi.fn(),
      latest = vi.fn()
    const view = render(
      <StrictMode>
        <Owner close={stale} />
      </StrictMode>
    )
    view.rerender(
      <StrictMode>
        <Owner close={latest} />
      </StrictMode>
    )
    fireEvent.keyDown(screen.getByText('內部'), { key: 'Escape' })
    expect(latest).toHaveBeenCalledOnce()
    expect(stale).not.toHaveBeenCalled()
    view.unmount()
    await Promise.resolve()
    expect(document.getElementById('root')).not.toHaveAttribute('inert')
  })
})

describe('sequential owner handoff', () => {
  it('cancels the prior frame while retaining its valid launcher for the new owner', async () => {
    fixture()
    const frames = new Map()
    let next = 1
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      const id = next++
      frames.set(id, callback)
      return id
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => frames.delete(id))
    const launcher = document.getElementById('launch')
    launcher.focus()
    const first = owner('parent', { trigger: () => launcher })
    first()
    document.getElementById('parent').remove()
    expect(isOverlayRestoringFocus()).toBe(true)
    const second = owner('child', { initialFocus: () => document.getElementById('child-control') })
    expect(isOverlayRestoringFocus()).toBe(false)
    expect(document.activeElement).toBe(document.getElementById('child-control'))
    second()
    document.getElementById('child').remove()
    await Promise.resolve()
    for (const [id, frame] of [...frames]) {
      frames.delete(id)
      frame(0)
    }
    expect(document.activeElement).toBe(launcher)
    expect(isOverlayRestoringFocus()).toBe(false)
  })
})

describe('new owner trigger priority', () => {
  it.each(['explicit', 'active', 'activation'])(
    'prefers the new %s trigger over a pending inherited launcher',
    async (origin) => {
      fixture()
      const frames = new Map()
      let next = 1
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
        const id = next++
        frames.set(id, callback)
        return id
      })
      vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => frames.delete(id))
      const launcher = document.getElementById('launch'),
        target = document.getElementById('tail')
      const first = owner('parent', { trigger: () => launcher })
      if (origin === 'active') target.focus()
      first()
      await Promise.resolve()
      expect(isOverlayRestoringFocus()).toBe(true)
      if (origin === 'activation') captureOverlayTrigger(target)
      const second = owner('child', {
        initialFocus: () => document.getElementById('child-control'),
        ...(origin === 'explicit' ? { trigger: () => target } : {}),
      })
      second()
      document.getElementById('child').remove()
      await Promise.resolve()
      for (const [id, frame] of [...frames]) {
        frames.delete(id)
        frame(0)
      }
      expect(document.activeElement).toBe(target)
      expect(document.activeElement).not.toBe(launcher)
    }
  )
})
