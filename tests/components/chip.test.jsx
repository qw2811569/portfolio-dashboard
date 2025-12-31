// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Chip } from '../../src/components/common/Chip.jsx'

/**
 * B-007 (full-sweep 2026-05-25): the shared chip primitive owns
 * the 44px touch-target standard for all interactive chips. Tests
 * lock the canonical defaults, the visual-only escape path, and
 * the keyboard/click activation contract.
 */
describe('components/Chip · B-007 primitive', () => {
  afterEach(() => cleanup())

  it('default interactive chip ships ≥ 44px tap target as a <button>', () => {
    render(
      <Chip testId="default-chip" onClick={() => {}}>
        篩選
      </Chip>
    )
    const chip = screen.getByTestId('default-chip')
    expect(chip.tagName).toBe('BUTTON')
    expect(chip.getAttribute('type')).toBe('button')
    expect(chip.style.minHeight).toBe('44px')
    expect(chip.style.minWidth).toBe('44px')
    expect(chip.getAttribute('data-chip-size')).toBe('touch')
  })

  it('visualOnly chip ships as a <span> with compact 24px height (no tap-target promotion)', () => {
    render(
      <Chip visualOnly testId="visual-chip" tone="positive">
        領先
      </Chip>
    )
    const chip = screen.getByTestId('visual-chip')
    expect(chip.tagName).toBe('SPAN')
    expect(chip.style.minHeight).toBe('24px')
    expect(chip.getAttribute('data-chip-size')).toBe('compact-visual')
    expect(chip.getAttribute('data-chip-tone')).toBe('positive')
  })

  it('selected chip sets data-chip-selected="true" and emphasizes the tone border', () => {
    render(
      <Chip selected testId="selected-chip" tone="neutral" onClick={() => {}}>
        全部
      </Chip>
    )
    const chip = screen.getByTestId('selected-chip')
    expect(chip.getAttribute('data-chip-selected')).toBe('true')
    expect(chip.style.border).toContain('1px solid')
  })

  it('non-selected chip omits data-chip-selected attribute entirely', () => {
    render(
      <Chip testId="unselected-chip" onClick={() => {}}>
        全部
      </Chip>
    )
    const chip = screen.getByTestId('unselected-chip')
    expect(chip.hasAttribute('data-chip-selected')).toBe(false)
  })

  it('forwards aria-pressed / aria-label / title / role attributes', () => {
    render(
      <Chip
        testId="aria-chip"
        aria-pressed="true"
        aria-label="aria-label-test"
        title="tooltip"
        onClick={() => {}}
      >
        chip
      </Chip>
    )
    const chip = screen.getByTestId('aria-chip')
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(chip.getAttribute('aria-label')).toBe('aria-label-test')
    expect(chip.getAttribute('title')).toBe('tooltip')
  })

  it('fires onClick when clicked + activates via Enter / Space (native button contract)', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(
      <Chip testId="activate-chip" onClick={onClick}>
        活動
      </Chip>
    )
    const chip = screen.getByTestId('activate-chip')
    fireEvent.click(chip)
    expect(onClick).toHaveBeenCalledTimes(1)
    chip.focus()
    await user.keyboard('{Enter}')
    expect(onClick).toHaveBeenCalledTimes(2)
    chip.focus()
    await user.keyboard(' ')
    expect(onClick).toHaveBeenCalledTimes(3)
  })

  it('visualOnly chip strips onClick (no accidental interactivity on a label)', () => {
    const onClick = vi.fn()
    render(
      <Chip visualOnly testId="visual-no-click" onClick={onClick}>
        label
      </Chip>
    )
    const chip = screen.getByTestId('visual-no-click')
    fireEvent.click(chip)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('auto-promotes a compact-visual interactive chip back to touch when escape hatch is absent', () => {
    render(
      <Chip size="compact-visual" testId="auto-promote-chip" onClick={() => {}}>
        chip
      </Chip>
    )
    const chip = screen.getByTestId('auto-promote-chip')
    // Despite asking for compact-visual, the chip ships at 44px because
    // `allowCompactTouch` was not set + the chip is interactive.
    expect(chip.style.minHeight).toBe('44px')
    expect(chip.getAttribute('data-chip-size')).toBe('touch')
  })

  it('allowCompactTouch with a compactReason keeps interactive chip at compact size', () => {
    render(
      <Chip
        size="compact-visual"
        allowCompactTouch
        compactReason="canonical screenshot capture"
        testId="compact-interactive-chip"
        onClick={() => {}}
      >
        chip
      </Chip>
    )
    const chip = screen.getByTestId('compact-interactive-chip')
    expect(chip.style.minHeight).toBe('24px')
    expect(chip.getAttribute('data-chip-size')).toBe('compact-visual')
  })

  it('renders the configured tone as data-chip-tone attribute (neutral / positive / negative)', () => {
    const { rerender } = render(
      <Chip visualOnly testId="tone-chip" tone="positive">
        +
      </Chip>
    )
    expect(screen.getByTestId('tone-chip').getAttribute('data-chip-tone')).toBe('positive')
    rerender(
      <Chip visualOnly testId="tone-chip" tone="negative">
        -
      </Chip>
    )
    expect(screen.getByTestId('tone-chip').getAttribute('data-chip-tone')).toBe('negative')
    rerender(
      <Chip visualOnly testId="tone-chip" tone="muted">
        ·
      </Chip>
    )
    expect(screen.getByTestId('tone-chip').getAttribute('data-chip-tone')).toBe('muted')
  })

  it('forwards arbitrary data-* props through to the rendered element', () => {
    render(
      <Chip testId="forward-chip" data-extra="value" onClick={() => {}}>
        chip
      </Chip>
    )
    expect(screen.getByTestId('forward-chip').getAttribute('data-extra')).toBe('value')
  })

  // R2 (Codex R1 P2): `visualOnly` is an absolute override — even
  // when `interactive={true}` is passed, the chip MUST stay non-
  // interactive. Pre-R2 the nullish-coalesce let `interactive`
  // override visualOnly, leaving a label with a live click handler.
  it('R2/R3: visualOnly + interactive + onClick — visualOnly is an ABSOLUTE override', () => {
    const onClick = vi.fn()
    render(
      <Chip visualOnly interactive selected onClick={onClick} testId="visual-interactive-chip">
        label
      </Chip>
    )
    const chip = screen.getByTestId('visual-interactive-chip')
    expect(chip.tagName).toBe('SPAN')
    expect(chip.getAttribute('data-chip-size')).toBe('compact-visual')
    // Click handler stripped.
    fireEvent.click(chip)
    expect(onClick).not.toHaveBeenCalled()
    // R3 (Codex R2 P2): the visual-interactivity affordances must
    // ALSO be stripped — cursor stays `default`, data-chip-selected
    // is absent even when `selected={true}` is passed. Pre-R3 the
    // `isInteractive` line nullish-coalesced `interactive` ahead of
    // `visualOnly`, so cursor + selected still leaked through (only
    // the onClick was stripped downstream).
    expect(chip.style.cursor).toBe('default')
    expect(chip.hasAttribute('data-chip-selected')).toBe(false)
  })

  // R2 (Codex R1 P3 coverage): exercise tone="warning" / as="a" /
  // density="tight" — three documented API surfaces previously
  // unexercised.
  it('R2/R3: tone="warning" maps through to the amber palette (real style assertion)', () => {
    render(
      <Chip visualOnly testId="warning-chip" tone="warning">
        提醒
      </Chip>
    )
    const chip = screen.getByTestId('warning-chip')
    expect(chip.getAttribute('data-chip-tone')).toBe('warning')
    // R3 (Codex R2 P3): also assert the actual style output, not
    // just the data-attribute label. Pre-R3 a future regression
    // that wired warning to a neutral palette while keeping the
    // attribute would silently pass.
    const style = chip.style
    expect(style.color).not.toBe('')
    expect(style.background).not.toBe('')
    expect(style.border).toContain('1px solid')
    // Negative assertion: warning palette must NOT use the neutral
    // palette's `C.textSec` color (which is what an accidental
    // regression to neutral would render).
    // (We assert presence of a distinct color rather than the exact
    // hex because token resolution may evolve over time.)
    expect(style.color).not.toBe('rgb(42, 49, 46)') // C.textSec
  })

  it('R2: as="a" renders an anchor element (link-style chip)', () => {
    render(
      <Chip as="a" href="/news" testId="anchor-chip">
        新聞
      </Chip>
    )
    const chip = screen.getByTestId('anchor-chip')
    expect(chip.tagName).toBe('A')
    expect(chip.getAttribute('href')).toBe('/news')
  })

  it('R2: density="tight" tightens horizontal padding without breaking min-height', () => {
    render(
      <Chip testId="tight-chip" density="tight" onClick={() => {}}>
        chip
      </Chip>
    )
    const chip = screen.getByTestId('tight-chip')
    // Tight density narrows horizontal padding (8px×10px vs default
    // 10px×14px) while keeping the touch min-height invariant.
    expect(chip.style.padding).toBe('8px 10px')
    expect(chip.style.minHeight).toBe('44px')
  })

  // B-027 (Wave 5): chip border-radius now sources from the theme
  // `radii.pill` token instead of a hardcoded 999, so future radius
  // policy changes only need to touch theme.js.
  it('B-027: borderRadius pulls from TOKENS.radii.pill (no hardcoded 999)', () => {
    render(
      <Chip testId="pill-chip" onClick={() => {}}>
        chip
      </Chip>
    )
    const chip = screen.getByTestId('pill-chip')
    // TOKENS.radii.pill is '999px' in the current theme.
    expect(chip.style.borderRadius).toBe('999px')
  })

  // R2 (Codex Wave 5 P3): the rendered `'999px'` would still pass
  // if a future contributor reverted `Chip.jsx` to a hardcoded
  // `borderRadius: 999`. Probe the actual token source from
  // `theme.js` and assert it ties back to the generated
  // `rPill` so a design-token regeneration flows through.
  it('R2: TOKENS.radii.pill derives from generated rPill (no drift)', async () => {
    const { TOKENS } = await import('../../src/theme.js')
    const { TOKENS: GENERATED } = await import('../../src/theme.generated.js')
    expect(TOKENS.radii.pill).toBe(GENERATED.rPill)
  })

  // R2 (Codex Wave 5 P3): if `theme.generated.js` later ships a
  // different pill radius (e.g. design promotes pill to a soft
  // 12px corner), the Chip primitive picks it up automatically.
  // Locks the canonical generated value so a future regen that
  // changes pill radius forces this assertion to update
  // intentionally (drift-as-design-decision).
  it('R2: TOKENS.radii.pill resolves to the canonical 999px value', async () => {
    const { TOKENS } = await import('../../src/theme.js')
    expect(TOKENS.radii.pill).toBe('999px')
  })

  // R3 (Codex Wave 5 R2 P3): R2 tests would still pass if Chip.jsx
  // reverted to `borderRadius: 999`, because the resolved value is
  // numerically identical to the token. R3 proves the IMPLEMENTATION
  // reads from the token by swapping `theme.js` via vi.doMock and
  // confirming the rendered Chip picks up the swapped value.
  it('R3: Chip render path actually consumes TOKENS.radii.pill (token swap reaches DOM)', async () => {
    vi.resetModules()
    vi.doMock('../../src/theme.js', async () => {
      const actual = await vi.importActual('../../src/theme.js')
      return {
        ...actual,
        TOKENS: {
          ...actual.TOKENS,
          radii: { ...actual.TOKENS.radii, pill: '12px' },
        },
      }
    })
    const { Chip: SwappedChip } = await import('../../src/components/common/Chip.jsx')
    render(
      <SwappedChip testId="swapped-chip" onClick={() => {}}>
        chip
      </SwappedChip>
    )
    expect(screen.getByTestId('swapped-chip').style.borderRadius).toBe('12px')
    vi.doUnmock('../../src/theme.js')
    vi.resetModules()
  })
})
