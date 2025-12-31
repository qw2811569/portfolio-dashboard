// Shared by UI smoke and owner-bootstrap E2E: an explicit browser fixture,
// never a replacement for the real API's credential-less, fail-closed response.
export function isResearchHistoryRequest(request, origin) {
  const url = new URL(request.url())
  return (
    request.method() === 'GET' &&
    url.pathname === '/api/research' &&
    (!origin || url.origin === origin)
  )
}

export async function stubResearchHistory(page, { reports = [], origin } = {}) {
  await page.route(
    (url) => url.pathname === '/api/research' && (!origin || url.origin === origin),
    async (route) => {
      if (!isResearchHistoryRequest(route.request(), origin)) {
        await route.continue()
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ reports }),
      })
    }
  )
}
