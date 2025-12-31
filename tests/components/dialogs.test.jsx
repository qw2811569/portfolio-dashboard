// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ConfirmDialog, TextFieldDialog } from '../../src/components/common/Dialogs.jsx'

// jsdom has no layout; keep this visibility premise local to focus-trap tests.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}])
})

describe('components/common/Dialogs', () => {
  it('keeps long dialogs scrollable inside short mobile viewports', () => {
    render(
      <ConfirmDialog
        open
        title="刪除確認"
        message={Array.from({ length: 20 }, (_, index) => `長內容第 ${index + 1} 行`).join('\n')}
        confirmLabel="確認刪除"
        cancelLabel="取消"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    )

    const dialog = screen.getByRole('dialog', { name: '刪除確認' })
    expect(dialog).toHaveStyle({
      overflowY: 'auto',
    })
    expect(dialog.getAttribute('style') || '').toContain('100dvh')
    expect(dialog.getAttribute('style') || '').toContain('env(safe-area-inset-bottom)')
    expect(dialog).toContainElement(screen.getByRole('button', { name: '取消' }))
    expect(dialog).toContainElement(screen.getByRole('button', { name: '確認刪除' }))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('moves focus into the dialog on open and traps Tab at the boundaries', () => {
    render(
      <ConfirmDialog
        open
        title="刪除確認"
        message="m"
        confirmLabel="確認刪除"
        cancelLabel="取消"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    )
    const dialog = screen.getByRole('dialog', { name: '刪除確認' })
    const buttons = within(dialog).getAllByRole('button')
    const first = buttons[0]
    const last = buttons[buttons.length - 1]

    // focus moved INTO the dialog on open
    expect(dialog.contains(document.activeElement)).toBe(true)
    // Tab on the last focusable wraps to the first; Shift+Tab on the first wraps to the last
    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)
    first.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })

  it('closes on Escape via onCancel', () => {
    const onCancel = vi.fn()
    render(
      <ConfirmDialog
        open
        title="刪除確認"
        message="m"
        confirmLabel="確認刪除"
        cancelLabel="取消"
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('restores focus to the trigger when the dialog closes', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <div>
          <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
            open
          </button>
          <ConfirmDialog
            open={open}
            title="刪除確認"
            message="m"
            confirmLabel="確認刪除"
            cancelLabel="取消"
            onConfirm={vi.fn()}
            onCancel={() => setOpen(false)}
          />
        </div>
      )
    }
    render(<Harness />)
    const trigger = screen.getByTestId('trigger')
    trigger.focus()
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('TextFieldDialog: focuses the input on open and closes on Escape via onCancel', () => {
    const onCancel = vi.fn()
    render(
      <TextFieldDialog
        open
        title="重新命名"
        label="名稱"
        value=""
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onCancel={onCancel}
        submitLabel="儲存"
        cancelLabel="取消"
      />
    )
    const dialog = screen.getByRole('dialog', { name: '重新命名' })
    // initial focus lands on the INPUT (the field the user needs), not the header close button
    expect(document.activeElement).toBe(within(dialog).getByRole('textbox'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('TextFieldDialog: restores focus to the trigger after typing + Escape (no launchSource churn)', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })
    function Harness() {
      const [open, setOpen] = useState(false)
      const [value, setValue] = useState('')
      return (
        <div>
          <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
            open
          </button>
          <TextFieldDialog
            open={open}
            title="重新命名"
            label="名稱"
            value={value}
            // inline onChange (re-renders on type) + inline onCancel (new identity each render):
            // the hook must NOT re-capture launchSource as the input mid-open, or restore breaks.
            onChange={(event) => setValue(event.target.value)}
            onSubmit={vi.fn()}
            onCancel={() => setOpen(false)}
            submitLabel="儲存"
            cancelLabel="取消"
          />
        </div>
      )
    }
    render(<Harness />)
    const trigger = screen.getByTestId('trigger')
    trigger.focus()
    fireEvent.click(trigger)
    const input = within(screen.getByRole('dialog')).getByRole('textbox')
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: 'hello' } }) // re-renders parent
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })
})
