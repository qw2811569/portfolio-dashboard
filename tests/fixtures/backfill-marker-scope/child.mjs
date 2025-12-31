import { register } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
const root = process.env.SNAPSHOT_HTTP_WITNESS_ROOT
const config = JSON.parse(readFileSync(path.join(root, 'config.json'), 'utf8'))
register('../snapshot-http-outcome/loader.mjs', import.meta.url)
const { fixtureNow } = await import('../snapshot-http-outcome/io.mjs')
const RealDate = Date
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length ? args : [fixtureNow]))
  }
  static now() {
    return RealDate.parse(fixtureNow)
  }
}
const { main } = await import('../../../scripts/backfill-portfolio-snapshots.mjs')
const summary = await main(['--json', ...(config.args || [])], {
  loadLocalEnvIfPresentImpl: false,
})
writeFileSync(
  path.join(root, 'response.json'),
  JSON.stringify({ statusCode: summary.failed ? 500 : 200, body: summary })
)
await import('./monitor.mjs')
