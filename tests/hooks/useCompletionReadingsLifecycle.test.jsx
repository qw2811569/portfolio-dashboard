// @vitest-environment jsdom
// Independent Claude #881 R2b regression: a same-codes holdings revision through the REAL readings owner
// lifecycle (begin -> emit latestAttempt=loading -> settle), as the storage-event / fieldSetters paths do.
// HOLDINGS 13.1: 同頁資料重算不重設展開狀態; scope = 組合／持股集合 — a qty change on the same codes is neither.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useImperativeHandle, useSyncExternalStore, forwardRef, createRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createPortfolioEventOutcome,
  createPortfolioReadingsOwner,
} from '../../src/hooks/usePortfolioReadingsRuntime.js'
import Completion from '../../src/components/holdings/HoldingCompletionDetails.jsx'
import { buildHoldingCompletion } from '../../src/lib/holdingCompletion.js'
import { useCompletionFocusIntent } from '../../src/hooks/useCompletionFocusIntent.js'
import { holding, history } from '../fixtures/holding-completion.js'

afterEach(cleanup)

const Harness = forwardRef(function Harness({ owner }, ref) {
  const snap = useSyncExternalStore(owner.subscribe, owner.getSnapshot)
  const readings = {
    activePortfolioId: snap.activePortfolioId,
    fields: snap.byPortfolio[snap.activePortfolioId]?.fields || {},
  }
  const data = buildHoldingCompletion({ portfolioId: 'me', readings, history: history() })
  const focus = useCompletionFocusIntent({
    scope: data.viewScope,
    tab: 'holdings',
    setTab: () => {},
  })
  useImperativeHandle(ref, () => ({ data, focus }))
  return <Completion data={data} viewMode="retail" />
})

function setup() {
  const owner = createPortfolioReadingsOwner({ readSnapshot: vi.fn() })
  const boot = owner.begin('me', ['holdings'], { foreground: true })
  owner.settle(boot, {
    holdings: createPortfolioEventOutcome('me', 'holdings', [holding('2330')], 'cloud', 'v1'),
  })
  const ref = createRef()
  render(<Harness owner={owner} ref={ref} />)
  return { owner, ref }
}

function sameCodesQtyEdit(owner) {
  // useAppRuntimeCoreLifecycle handleStorage: begin (notify) -> await read -> settle(external)
  let token
  act(() => {
    token = owner.begin('me', ['holdings'], {
      foreground: true,
      activatePortfolio: false,
      reason: 'realtime-storage',
    })
  })
  act(() => {
    owner.settle(
      token,
      {
        holdings: createPortfolioEventOutcome(
          'me',
          'holdings',
          [holding('2330', { qty: 3 })],
          'cloud',
          'v2'
        ),
      },
      { projectionKind: 'external' }
    )
  })
}

it('manual expansion survives a same-codes holdings revision through the real readings lifecycle', () => {
  const { owner, ref } = setup()
  const before = ref.current.data
  expect(before.count).toBe(1)
  fireEvent.click(screen.getByTestId('holdings-completion-toggle'))
  expect(screen.getByTestId('holdings-completion-toggle')).toHaveAttribute('aria-expanded', 'true')
  sameCodesQtyEdit(owner)
  expect(ref.current.data.scope).not.toBe(before.scope)
  expect(ref.current.data.viewScope).toBe(before.viewScope)
  expect(screen.getByTestId('holdings-completion-toggle')).toHaveAttribute('aria-expanded', 'true')
})

it('a pending CTA focus intent survives a same-codes holdings revision through the real readings lifecycle', () => {
  const { owner, ref } = setup()
  act(() => ref.current.focus.open())
  const pending = ref.current.focus.intent
  expect(pending?.valid).toBe(true)
  const before = ref.current.data
  sameCodesQtyEdit(owner)
  expect(ref.current.data.viewScope).toBe(before.viewScope)
  expect(pending.valid).toBe(true)
  expect(ref.current.focus.intent).toBe(pending)
})
