import { register } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
const root = process.env.SNAPSHOT_HTTP_WITNESS_ROOT
const config = JSON.parse(readFileSync(path.join(root, 'config.json'), 'utf8'))
register('./loader.mjs', import.meta.url)
const { fixtureFetch, fixtureNow } = await import('./io.mjs')
const RealDate = Date
// Clock injection only; no manual epoch arithmetic.
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length ? args : [fixtureNow]))
  }
  static now() {
    return RealDate.parse(fixtureNow)
  }
}
globalThis.fetch = fixtureFetch
const { default: handler } = await import('../../../api/cron/snapshot-portfolios.js')
const { acquireLock, releaseLock } = await import('../../../api/_lib/cron-lock.js')
const heldLock = config.locked ? await acquireLock('snapshot-portfolios') : null
const req = {
  method: 'POST',
  headers: { authorization: 'Bearer fixture-cron', host: 'localhost:3002' },
  body: {},
  query: {},
  ...config.request,
}
const res = {
  statusCode: 0,
  body: null,
  headers: {},
  setHeader(key, value) {
    this.headers[key] = value
  },
  status(code) {
    this.statusCode = code
    return this
  },
  json(body) {
    this.body = body
    return this
  },
  end() {
    return this
  },
}
try {
  await handler(req, res)
} finally {
  if (heldLock) await releaseLock(heldLock)
}
// Observable terminal response, persisted outside the handler before monitoring.
writeFileSync(path.join(root, 'response.json'), JSON.stringify(res))
await import('../backfill-marker-scope/monitor.mjs')
