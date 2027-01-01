// Fixed set of internal calls used by the cron services. Never forward headers,
// bodies or unknown URLs to a network fetch. Public routes retain their auth wrappers.
const handlers = {
  '/api/analyze': () => import('../../api/analyze.js'),
  '/api/close-price': () => import('../../api/close-price.js'),
  '/api/twse': () => import('../../api/twse.js'),
  '/api/event-calendar': () => import('../../api/event-calendar.js'),
  '/api/mops-announcements': () => import('../../api/mops-announcements.js'),
  '/api/finmind': async () => ({
    handler: (await import('../../api/finmind.js')).coalesceShareholdingRequest,
  }),
  '/api/mops-revenue': () => import('../../api/mops-revenue.js'),
}

export async function internalFetch(input, init = {}) {
  const url = new URL(input)
  const route = url.pathname
  init.signal?.throwIfAborted()
  if (route === '/api/brain') {
    if (JSON.parse(init.body).action !== 'load-holdings') throw new Error('invalid holdings read')
    const { mapHoldingsReadAction } = await import('../../api/brain.js')
    const { status, body } = await mapHoldingsReadAction()
    return Response.json(body, { status })
  }
  if (route === '/api/analyst-reports') {
    const {
      assertAnalystSourcesAvailable,
      runAnalystReportsPipeline,
      writeAnalystReportsSnapshot,
    } = await import('../../api/analyst-reports.js')
    const stock = JSON.parse(init.body)
    const payload = await runAnalystReportsPipeline(stock)
    assertAnalystSourcesAvailable(payload, stock.code)
    init.signal?.throwIfAborted()
    await writeAnalystReportsSnapshot(stock.code, payload)
    return Response.json(payload)
  }
  if (!Object.hasOwn(handlers, route)) throw new Error('unsupported internal route')
  const { handler } = await handlers[route]()
  const req = {
    method: init.method ?? 'GET',
    headers: Object.fromEntries(new Headers(init.headers)),
    query: Object.fromEntries(url.searchParams),
    body: init.body ? JSON.parse(init.body) : undefined,
    url: url.pathname + url.search,
    internalFetch,
  }
  const headers = new Headers()
  let response
  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code
      return this
    },
    setHeader(name, value) {
      headers.set(name, value)
    },
    json(value) {
      response = Response.json(value, { status: this.statusCode, headers })
      return response
    },
  }
  await handler(req, res)
  init.signal?.throwIfAborted()
  if (!response) throw new Error('missing internal response')
  return response
}
