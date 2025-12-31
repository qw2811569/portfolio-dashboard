import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { UpstreamHealthBanner } from '../../src/components/common/UpstreamHealthBanner.jsx'

const SERVICE_BANNER = {
  kind: 'service',
  headline: '資料源暫時卡住',
  body: '系統先沿用前一版數字。',
  action: 'retry',
  actionLabel: '重新檢查',
}

describe('components/UpstreamHealthBanner', () => {
  it('keeps fixed atomic polite and assertive regions mounted before publishing polite content', async () => {
    const { container, rerender } = render(
      <UpstreamHealthBanner banner={null} onRetryAll={vi.fn()} />
    )
    const politeRegion = screen.getByRole('status')
    const assertiveRegion = screen.getByRole('alert')
    const mutationBatches = []
    const observer = new MutationObserver((records) => mutationBatches.push(records))
    observer.observe(politeRegion, { childList: true, characterData: true, subtree: true })

    expect(politeRegion).toBeEmptyDOMElement()
    expect(assertiveRegion).toBeEmptyDOMElement()
    expect(screen.queryByTestId('upstream-health-banner')).not.toBeInTheDocument()

    rerender(<UpstreamHealthBanner banner={SERVICE_BANNER} onRetryAll={vi.fn()} />)

    expect(screen.getByRole('status')).toBe(politeRegion)
    expect(screen.getByRole('alert')).toBe(assertiveRegion)
    expect(politeRegion).toBeEmptyDOMElement()
    expect(assertiveRegion).toBeEmptyDOMElement()
    expect(politeRegion).toHaveAttribute('aria-live', 'polite')
    expect(politeRegion).toHaveAttribute('aria-atomic', 'true')
    expect(assertiveRegion).toHaveAttribute('aria-live', 'assertive')
    expect(assertiveRegion).toHaveAttribute('aria-atomic', 'true')
    await waitFor(() => expect(politeRegion).toHaveTextContent('資料源暫時卡住'))
    await waitFor(() => expect(mutationBatches.length).toBeGreaterThan(0))
    expect(politeRegion).toHaveTextContent('系統先沿用前一版數字。')
    expect(politeRegion).not.toHaveTextContent('重新檢查')
    expect(assertiveRegion).toBeEmptyDOMElement()
    expect(container.querySelectorAll('[aria-live]')).toHaveLength(2)
    expect(politeRegion.querySelector('[aria-live]')).toBeNull()
    expect(assertiveRegion.querySelector('[aria-live]')).toBeNull()

    mutationBatches.length = 0

    rerender(
      <UpstreamHealthBanner
        banner={{
          ...SERVICE_BANNER,
          headline: '資料源仍在恢復',
          body: '稍後會再自動補正。',
        }}
        onRetryAll={vi.fn()}
      />
    )

    expect(screen.getByRole('status')).toBe(politeRegion)
    expect(screen.getByRole('alert')).toBe(assertiveRegion)
    expect(politeRegion).toBeEmptyDOMElement()
    expect(assertiveRegion).toBeEmptyDOMElement()
    await waitFor(() => expect(politeRegion).toHaveTextContent('資料源仍在恢復'))
    await waitFor(() => expect(mutationBatches.length).toBeGreaterThan(0))
    expect(politeRegion).toHaveTextContent('資料源仍在恢復')
    expect(politeRegion).toHaveTextContent('稍後會再自動補正。')
    expect(assertiveRegion).toBeEmptyDOMElement()
    expect(container.querySelectorAll('[aria-live]')).toHaveLength(2)
    observer.disconnect()
  })

  it('keeps retry-only auth degradation polite instead of treating auth kind alone as blocking', async () => {
    render(
      <UpstreamHealthBanner
        banner={{
          kind: 'auth',
          headline: '資料授權沒跟上',
          body: '沿用前一版數字。',
          action: 'retry',
          actionLabel: '重新檢查',
        }}
        onRetryAll={vi.fn()}
      />
    )

    const announcement = screen.getByRole('status')
    const inactiveAlert = screen.getByRole('alert')
    expect(announcement).toHaveAttribute('aria-live', 'polite')
    expect(inactiveAlert).toHaveAttribute('aria-live', 'assertive')
    expect(announcement).toBeEmptyDOMElement()
    expect(inactiveAlert).toBeEmptyDOMElement()
    await waitFor(() => expect(announcement).toHaveTextContent('資料授權沒跟上'))
    expect(inactiveAlert).toBeEmptyDOMElement()
  })

  it('publishes only to the permanent assertive alert when re-authentication is blocking', async () => {
    const { container } = render(
      <UpstreamHealthBanner
        banner={{
          kind: 'auth',
          headline: '登入已失效',
          body: '重新登入後才能繼續取得資料。',
          action: 'login',
          actionLabel: '前往登入',
        }}
        enableLogin
        loginHref="/login"
      />
    )

    const announcement = screen.getByRole('alert')
    const inactiveStatus = screen.getByRole('status')
    expect(announcement).toHaveAttribute('aria-live', 'assertive')
    expect(announcement).toHaveAttribute('aria-atomic', 'true')
    expect(inactiveStatus).toHaveAttribute('aria-live', 'polite')
    expect(inactiveStatus).toHaveAttribute('aria-atomic', 'true')
    expect(container.querySelectorAll('[aria-live]')).toHaveLength(2)
    expect(announcement).toBeEmptyDOMElement()
    expect(inactiveStatus).toBeEmptyDOMElement()
    await waitFor(() => expect(announcement).toHaveTextContent('登入已失效'))
    expect(announcement).not.toHaveTextContent('前往登入')
    expect(inactiveStatus).toBeEmptyDOMElement()
    expect(screen.getByRole('link', { name: '前往登入' })).toHaveAttribute('href', '/login')
  })
})
