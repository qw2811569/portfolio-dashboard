// @vitest-environment jsdom
// Data-source charter PR #4 (2026-05-24): regression-lock the new `degraded`
// state added to `StaleBadge`. Pre-PR-#4 a missing-data state surfaced as
// "待補" regardless of whether the cron tried-and-failed or never-ran.
// PR #4 adds the `degraded` variant so the holdings-table can show
// "卡住" + amber dot when /api/status-datasets reports degraded=true.

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { StaleBadge, normalizeStaleBadgeStatus } from '../../src/components/common/StaleBadge.jsx'

afterEach(() => cleanup())

describe('StaleBadge · PR #4 degraded variant', () => {
  it('normalizeStaleBadgeStatus passes "degraded" through', () => {
    expect(normalizeStaleBadgeStatus('degraded')).toBe('degraded')
    expect(normalizeStaleBadgeStatus('DEGRADED')).toBe('degraded')
    expect(normalizeStaleBadgeStatus(' degraded ')).toBe('degraded')
  })

  it('renders "卡住" label with amber dot for degraded status', () => {
    render(<StaleBadge status="degraded" />)
    const badge = screen.getByText(/卡住/)
    expect(badge).toBeInTheDocument()
    // amber dot color (C.amber = #C28A2A approx) — check the dot exists
    const dot = badge.querySelector('span[aria-hidden="true"]')
    expect(dot).not.toBeNull()
    // dot background reflects amber (computed style varies; verify it's a non-empty color)
    expect(dot.style.background).toBeTruthy()
  })

  it('states the current source condition without implying repair is running', () => {
    render(<StaleBadge status="degraded" />)
    const badge = screen.getByText(/卡住/)
    expect(badge.getAttribute('title')).toBe('資料源暫時卡住')
  })

  it('preserves an explicit caller title and aria-label', () => {
    render(<StaleBadge status="degraded" title="來源暫時不可用；截至 6/12" aria-label="來源狀態" />)
    const badge = screen.getByText('卡住')
    expect(badge.getAttribute('title')).toBe('來源暫時不可用；截至 6/12')
    expect(badge.getAttribute('aria-label')).toBe('來源狀態')
  })

  it('still renders "待補" (NOT 卡住) when status is missing', () => {
    // Regression-lock: degraded variant must NOT replace missing copy
    render(<StaleBadge status="missing" />)
    expect(screen.getByText(/待補/)).toBeInTheDocument()
    expect(screen.queryByText(/卡住/)).not.toBeInTheDocument()
  })

  it('still renders "偏舊" for stale (regression-lock)', () => {
    render(<StaleBadge status="stale" />)
    expect(screen.getByText(/偏舊/)).toBeInTheDocument()
  })

  it('honors caller-provided label suffix in degraded mode', () => {
    render(<StaleBadge status="degraded" label="法人" />)
    // label-only path (no resolvedText) → renders the label
    expect(screen.getByText(/法人/)).toBeInTheDocument()
  })
})
