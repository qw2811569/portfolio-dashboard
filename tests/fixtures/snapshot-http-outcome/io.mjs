// File-backed IO only. Handler, builders, lock, outcome predicates, cron marker
// serializer, readLastSuccessMarker and server-health evaluation remain real.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
const root = process.env.SNAPSHOT_HTTP_WITNESS_ROOT
const config = JSON.parse(readFileSync(path.join(root, 'config.json'), 'utf8'))
export const fixtureNow = '2026-10-09T04:00:00.000Z'
export const fixtureLeak = 'https://fixture.invalid/private?sig=DO_NOT_SERIALIZE'
function event(value) {
  appendFileSync(path.join(root, 'io.jsonl'), JSON.stringify(value) + '\n')
}
export function getLastSuccessScopeDescriptor() {
  return { access: 'private' }
}
export async function readLastSuccess(job) {
  event({ op: 'marker-read', job })
  if (job !== 'snapshot-portfolios')
    return { lastSuccessAt: fixtureNow, lastAttemptStatus: 'success' }
  if (config.markerFailure === 'read') throw new Error(fixtureLeak)
  return JSON.parse(readFileSync(path.join(root, 'marker.json'), 'utf8'))
}
export async function writeLastSuccess(job, _date, payload) {
  event({ op: 'marker-write', job })
  if (config.markerFailure === 'write') throw new Error(fixtureLeak)
  writeFileSync(path.join(root, 'marker.json'), JSON.stringify(payload))
}
export async function blobList({ prefix }) {
  event({ op: 'list', prefix })
  if (prefix.startsWith('snapshot/portfolio-state/')) {
    const dates = config.dates || ['2026-06-15']
    return {
      blobs: dates
        .flatMap((date) =>
          config.ids.map((pid) => ({
            pathname: `snapshot/portfolio-state/${date}/${pid}/holdings.json`,
          }))
        )
        .filter((item) => item.pathname.startsWith(prefix)),
      hasMore: false,
    }
  }
  return { blobs: [{ pathname: prefix }] }
}
export const PORTFOLIO_SNAPSHOTS_AUTHORITY_SOURCE = 'remote'
export const portfolioSnapshotsStore = { resolveStoragePolicy: () => ({ primary: 'gcs' }) }
export const getPortfolioSnapshotKey = (pid, date) => `portfolio-snapshots/${pid}/${date}.json`
export async function readPortfolioSnapshotByKey(key) {
  event({ op: 'snapshot-read', key })
  return config.existing ? { date: '2026-06-15' } : null
}
export async function readPortfolioSnapshotByKeyWithMeta() {
  throw new Error('unexpected snapshot read')
}
export async function writePortfolioSnapshotStore(pid, date, payload) {
  event({ op: 'snapshot-write', pid, date })
  if (config.writeFailures?.includes(pid)) throw new Error(fixtureLeak)
  writeFileSync(path.join(root, `snapshot-${pid}.json`), JSON.stringify(payload))
  return { remoteResults: [{ backend: 'gcs', status: 'written' }] }
}
export async function readClosePrices() {
  if (config.priceFailure) throw new Error(fixtureLeak)
  return { prices: { 2330: { close: 120 } }, basis: 'shioaji-raw' }
}
export async function fetchAllStockDailyPrices() {
  return []
}
export async function notifyAlert() {
  event({ op: 'alert' })
  return { ok: true }
}
export async function fixtureFetch(input) {
  const url = new URL(input)
  if (url.pathname === '/api/brain') return Response.json(config.holdings.me)
  if (url.pathname === '/api/blob-read') {
    const key = url.searchParams.get('path')
    if (key === 'portfolios/active.json') {
      return config.registryCorrupt
        ? new Response('null')
        : Response.json({ portfolioIds: config.ids })
    }
    const pid = key?.split('/')[1]
    if (pid && Object.hasOwn(config.holdings, pid)) {
      const value = config.holdings[pid]
      return value === 'corrupt' ? new Response('null') : Response.json(value)
    }
  }
  throw new Error(`unexpected HTTP fixture IO: ${url.pathname}`)
}

export async function blobHead() {
  throw new Error('unexpected head')
}
export async function blobPut() {
  throw new Error('unexpected put')
}
export async function blobGet(key) {
  event({ op: 'state-read', key })
  const pid = key.split('/')[3]
  const value = config.holdings[pid]
  if (value === 'missing') return null
  if (value === 'transport') throw new Error('fixture transport failure')
  const raw = value === 'corrupt' ? 'null' : JSON.stringify(value?.holdings || [])
  return { stream: new Response(raw).body }
}
export async function blobDel() {
  throw new Error('unexpected del')
}
