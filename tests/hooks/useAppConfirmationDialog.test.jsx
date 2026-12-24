// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmDialog } from '../../src/components/common/Dialogs.jsx'
import { useAppConfirmationDialog } from '../../src/hooks/useAppConfirmationDialog.js'

afterEach(cleanup)

describe('useAppConfirmationDialog (B-fix-4)', () => {
  it('rejects a second request with false without replacing a busy dialog, then resolves the first', async () => {
    const { result } = renderHook(() => useAppConfirmationDialog())
    let release
    const first = []
    const second = []

    await act(async () => {
      result.current
        .requestAppConfirmation({
          title: '匯入',
          confirmLabel: '下一步',
          busyLabel: '正在讀主機上的清單…',
          onBeforeConfirm: () =>
            new Promise((resolve) => {
              release = resolve
            }),
        })
        .then(
          (v) => first.push(v),
          () => first.push('err')
        )
    })

    await act(async () => {
      result.current.closeAppConfirmDialog(true)
    })

    await act(async () => {
      result.current.requestAppConfirmation({ title: '刪掉整個組合？' }).then((v) => second.push(v))
    })

    expect(second).toEqual([false])
    expect(result.current.appConfirmDialog).toMatchObject({
      open: true,
      title: '匯入',
      confirmLabel: '正在讀主機上的清單…',
      confirmDisabled: true,
    })

    await act(async () => {
      release()
      await new Promise((r) => setTimeout(r, 20))
    })

    expect(first).toEqual([true])
    expect(second).toEqual([false])
    expect(result.current.appConfirmDialog.open).toBe(false)
  })

  it('resolves a displaced idle dialog with false so it never hangs', async () => {
    const { result } = renderHook(() => useAppConfirmationDialog())
    const first = []
    const second = []

    await act(async () => {
      result.current.requestAppConfirmation({ title: '第一個' }).then((v) => first.push(v))
    })

    await act(async () => {
      result.current.requestAppConfirmation({ title: '第二個' }).then((v) => second.push(v))
    })

    expect(first).toEqual([false])
    expect(second).toEqual([])
    expect(result.current.appConfirmDialog).toMatchObject({ open: true, title: '第二個' })

    await act(async () => {
      result.current.closeAppConfirmDialog(true)
    })
    expect(second).toEqual([true])
    expect(result.current.appConfirmDialog.open).toBe(false)
  })

  it('rejects the first promise when onBeforeConfirm throws and closes the dialog', async () => {
    const { result } = renderHook(() => useAppConfirmationDialog())
    const boom = new Error('invalid backup json')
    let caught = null

    await act(async () => {
      result.current
        .requestAppConfirmation({
          title: '匯入',
          onBeforeConfirm: async () => {
            throw boom
          },
        })
        .catch((err) => {
          caught = err
        })
    })

    await act(async () => {
      result.current.closeAppConfirmDialog(true)
      await new Promise((r) => setTimeout(r, 20))
    })

    expect(caught).toBe(boom)
    expect(result.current.appConfirmDialog.open).toBe(false)

    // Subsequent confirmation still works normally after a rejected onBeforeConfirm.
    const next = []
    await act(async () => {
      result.current.requestAppConfirmation({ title: '後續確認' }).then((v) => next.push(v))
    })
    await act(async () => {
      result.current.closeAppConfirmDialog(true)
    })
    expect(next).toEqual([true])
  })

  it('ignores confirm, cancel, and backdrop clicks while onBeforeConfirm is pending', async () => {
    let release
    const onBeforeConfirm = vi.fn(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const outcomes = []
    let hookApi

    function Harness() {
      const api = useAppConfirmationDialog()
      hookApi = api
      return (
        <div>
          <button
            type="button"
            onClick={() => {
              api
                .requestAppConfirmation({
                  title: '匯入',
                  confirmLabel: '下一步',
                  cancelLabel: '取消',
                  busyLabel: '正在讀主機上的清單…',
                  onBeforeConfirm,
                })
                .then((v) => outcomes.push(v))
            }}
          >
            open
          </button>
          <ConfirmDialog
            open={api.appConfirmDialog.open}
            title={api.appConfirmDialog.title}
            message={api.appConfirmDialog.message}
            confirmLabel={api.appConfirmDialog.confirmLabel}
            cancelLabel={api.appConfirmDialog.cancelLabel}
            confirmDisabled={api.appConfirmDialog.confirmDisabled}
            tone={api.appConfirmDialog.tone}
            onConfirm={() => api.closeAppConfirmDialog(true)}
            onCancel={() => api.closeAppConfirmDialog(false)}
          />
        </div>
      )
    }

    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'open' }))
    fireEvent.click(await screen.findByRole('button', { name: '下一步' }))

    const busyConfirm = await screen.findByRole('button', { name: '正在讀主機上的清單…' })
    const cancelBtn = screen.getByRole('button', { name: '取消' })
    expect(busyConfirm).toBeDisabled()
    expect(cancelBtn).toBeDisabled()
    expect(onBeforeConfirm).toHaveBeenCalledTimes(1)

    fireEvent.click(busyConfirm)
    fireEvent.click(cancelBtn)
    const dialog = screen.getByRole('dialog')
    fireEvent.click(dialog.parentElement)
    await act(async () => {
      hookApi.closeAppConfirmDialog(true)
      hookApi.closeAppConfirmDialog(false)
    })

    expect(onBeforeConfirm).toHaveBeenCalledTimes(1)
    expect(outcomes).toEqual([])
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    await act(async () => {
      release()
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(outcomes).toEqual([true])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
