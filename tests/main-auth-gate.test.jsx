import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { bootstrap, installBoundary } = vi.hoisted(() => ({
  bootstrap: vi.fn(),
  installBoundary: vi.fn(),
}))

vi.mock('../src/lib/authSession.js', () => ({
  retryBootstrapAuthSession: bootstrap,
}))

vi.mock('../src/lib/authFetchBoundary.js', () => ({
  installAuthFetchBoundary: installBoundary,
}))

vi.mock('../src/lib/runtimeLogger.js', () => ({
  bootstrapRuntimeDiagnostics: vi.fn(),
}))

vi.mock('../src/theme.js', () => ({
  applyThemeVars: vi.fn(),
}))

vi.mock('../src/App.jsx', () => ({
  default: () => <div data-testid="portfolio-app">portfolio app mounted</div>,
}))

describe('main auth startup gate', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>'
    bootstrap.mockReset()
    installBoundary.mockReset()
  })

  it('does not mount App after failure and mounts it only after a successful retry', async () => {
    bootstrap
      .mockResolvedValueOnce({
        status: 'auth-required',
        reason: 'basic_auth_required',
        httpStatus: 401,
      })
      .mockResolvedValueOnce({
        status: 'ready',
        reason: 'bootstrap_succeeded',
        httpStatus: 200,
      })

    await act(async () => {
      await import('../src/main.jsx')
    })

    expect(await screen.findByRole('alertdialog')).toHaveTextContent('登入已失效，請重新登入')
    expect(screen.queryByTestId('portfolio-app')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '重新登入' }))
    await waitFor(() => expect(screen.getByTestId('portfolio-app')).toBeInTheDocument())
    expect(bootstrap).toHaveBeenCalledTimes(2)
    expect(installBoundary).toHaveBeenCalledTimes(1)
  })
})
