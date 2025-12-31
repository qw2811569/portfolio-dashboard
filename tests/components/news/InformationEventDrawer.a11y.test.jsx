// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InformationEventDrawer } from '../../../src/components/news/InformationEventDrawer.jsx'

const EVENT = {
  title: '台積電法說會',
  detail: '法說會將說明本季展望。',
  dayOffset: 0,
  lane: 'macro',
  raw: {},
  source: 'TWSE',
  stockCodes: ['2330'],
  time: '14:00',
}

// jsdom has no layout; keep this visibility premise local to focus-trap tests.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}])
})

describe('InformationEventDrawer a11y (focus management)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('moves focus into the drawer on open and traps Tab at the boundaries', () => {
    render(<InformationEventDrawer event={EVENT} onClose={vi.fn()} />)
    const drawer = screen.getByTestId('information-event-drawer')
    // focus moved INTO the drawer panel (tabIndex=-1) on open
    expect(document.activeElement).toBe(drawer)
    // the focused dialog is NAMED (aria-labelledby → the <h2> title) so a screen reader announces it
    expect(screen.getByRole('dialog', { name: EVENT.title })).toBe(drawer)

    const focusables = within(drawer).getAllByRole('button')
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)
    first.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })

  it('restores focus to the opener when the drawer closes (Escape)', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })
    function Harness() {
      const [event, setEvent] = useState(null)
      return (
        <div>
          <button type="button" data-testid="opener" onClick={() => setEvent(EVENT)}>
            open
          </button>
          <InformationEventDrawer event={event} onClose={() => setEvent(null)} />
        </div>
      )
    }
    render(<Harness />)
    const opener = screen.getByTestId('opener')
    opener.focus()
    fireEvent.click(opener)
    expect(screen.getByTestId('information-event-drawer')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' }) // existing Escape handler → onClose
    await waitFor(() => expect(document.activeElement).toBe(opener))
  })
})
