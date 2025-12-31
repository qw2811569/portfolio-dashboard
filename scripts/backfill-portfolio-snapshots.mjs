// @ts-check
import { pathToFileURL } from 'node:url'

import { getPrivateBlobToken } from '../api/_lib/blob-tokens.js'
import { loadLocalEnvIfPresent } from '../api/_lib/local-env.js'
import { getPortfolioSnapshotKey, writePortfolioSnapshot } from '../api/_lib/portfolio-snapshots.js'
import { readPortfolioSnapshotByKey } from '../api/_lib/portfolio-snapshots-store.js'
import {
  getSnapshotPortfolioStateObjectKey,
  getSnapshotPortfolioStatePrefix,
  listSnapshotPortfolioStateObjects,
  readSnapshotPortfolioStateObject,
} from '../api/_lib/snapshot-portfolio-state-store.js'
import { extractBlobPathname } from '../api/_lib/signed-url.js'
import { resolveHoldingPrice } from '../src/lib/holdings.js'

export const DEFAULT_BACKFILL_DAYS = 14
export const MAX_BACKFILL_DAYS = 60
const PORTFOLIO_STATE_ROOT_PREFIX = 'snapshot/portfolio-state/'

function normalizeOptionalText(value) {
  const normalized = String(value || '').trim()
  return normalized || null
}

function parsePositiveInteger(value, label) {
  const numeric = Number(value)
  if (!Number.isInteger(numeric) || numeric <= 0) {
    throw new Error(`${label} must be a positive integer`)
  }
  return numeric
}

export function parseArgs(argv = []) {
  const options = {
    days: DEFAULT_BACKFILL_DAYS,
    portfolioId: null,
    dryRun: false,
    force: false,
    json: false,
    markSuccess: true,
    help: false,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const rawArg = String(argv[index] || '').trim()
    if (!rawArg) continue

    if (rawArg === '--help' || rawArg === '-h') {
      options.help = true
      continue
    }
    if (rawArg === '--dry-run') {
      options.dryRun = true
      continue
    }
    if (rawArg === '--force') {
      options.force = true
      continue
    }
    if (rawArg === '--json') {
      options.json = true
      continue
    }
    if (rawArg === '--no-mark-success') {
      options.markSuccess = false
      continue
    }
    if (rawArg === '--days') {
      index += 1
      options.days = parsePositiveInteger(argv[index], '--days')
      continue
    }
    if (rawArg.startsWith('--days=')) {
      options.days = parsePositiveInteger(rawArg.slice('--days='.length), '--days')
      continue
    }
    if (rawArg === '--portfolio') {
      index += 1
      options.portfolioId = normalizeOptionalText(argv[index])
      if (!options.portfolioId) throw new Error('--portfolio requires a value')
      continue
    }
    if (rawArg.startsWith('--portfolio=')) {
      options.portfolioId = normalizeOptionalText(rawArg.slice('--portfolio='.length))
      if (!options.portfolioId) throw new Error('--portfolio requires a value')
      continue
    }

    throw new Error(`Unknown argument: ${rawArg}`)
  }

  if (options.days > MAX_BACKFILL_DAYS) {
    throw new Error(`--days must be <= ${MAX_BACKFILL_DAYS}`)
  }

  return options
}

export function printHelp(consoleImpl = console) {
  consoleImpl.log(`Usage:
  node scripts/backfill-portfolio-snapshots.mjs [--days 14] [--portfolio me] [--dry-run] [--force] [--json] [--no-mark-success]

Backfills canonical portfolio snapshots from snapshot/portfolio-state/YYYY-MM-DD/{pid}/holdings.json.

Options:
  --days N             Recent portfolio-state dates to inspect. Default ${DEFAULT_BACKFILL_DAYS}, max ${MAX_BACKFILL_DAYS}.
  --portfolio PID      Only backfill one portfolio id.
  --dry-run            Discover and report candidates without writing snapshots or markers.
  --force              Overwrite existing canonical snapshots.
  --json               Print machine-readable summary only.
  --no-mark-success    Compatibility no-op: backfill never writes the shared daily marker.`)
}

function getBlobToken(getPrivateBlobTokenImpl = getPrivateBlobToken) {
  return String(getPrivateBlobTokenImpl() || '').trim()
}

async function loadBuildPortfolioSnapshot() {
  const mod = await import('../api/cron/snapshot-portfolios.js')
  return mod.buildPortfolioSnapshot
}

function normalizeListedKey(item) {
  return extractBlobPathname(item?.key || item?.pathname || item?.url)
}

async function listAllPortfolioStateKeys(
  prefix,
  { token, listPortfolioStateObjectsImpl = listSnapshotPortfolioStateObjects } = {}
) {
  const keys = []
  let cursor = null

  do {
    const page = await listPortfolioStateObjectsImpl(
      {
        prefix,
        cursor: cursor || undefined,
        limit: 1000,
      },
      { token }
    )
    for (const item of Array.isArray(page?.items) ? page.items : []) {
      const key = normalizeListedKey(item)
      if (key) keys.push(key)
    }
    cursor = page?.hasMore ? page?.nextCursor || null : null
  } while (cursor)

  return keys
}

function extractPortfolioStateDate(key) {
  const match = String(key || '').match(/^snapshot\/portfolio-state\/(\d{4}-\d{2}-\d{2})\//)
  return match?.[1] || null
}

export async function discoverRecentPortfolioStateDates({
  days = DEFAULT_BACKFILL_DAYS,
  token,
  listPortfolioStateObjectsImpl = listSnapshotPortfolioStateObjects,
} = {}) {
  const keys = await listAllPortfolioStateKeys(PORTFOLIO_STATE_ROOT_PREFIX, {
    token,
    listPortfolioStateObjectsImpl,
  })
  const dates = Array.from(new Set(keys.map(extractPortfolioStateDate).filter(Boolean)))
  return dates.sort((left, right) => right.localeCompare(left)).slice(0, days)
}

function extractPortfolioIdFromHoldingsKey(date, key) {
  const prefix = getSnapshotPortfolioStatePrefix(date)
  if (!String(key || '').startsWith(prefix) || !String(key || '').endsWith('/holdings.json')) {
    return null
  }
  const relative = String(key).slice(prefix.length)
  const parts = relative.split('/')
  return parts.length === 2 && parts[1] === 'holdings.json' ? parts[0] : null
}

export async function listPortfolioIdsForDate(
  date,
  {
    portfolioId = null,
    token,
    listPortfolioStateObjectsImpl = listSnapshotPortfolioStateObjects,
  } = {}
) {
  if (portfolioId) return [portfolioId]

  const keys = await listAllPortfolioStateKeys(getSnapshotPortfolioStatePrefix(date), {
    token,
    listPortfolioStateObjectsImpl,
  })
  return Array.from(
    new Set(keys.map((key) => extractPortfolioIdFromHoldingsKey(date, key)).filter(Boolean))
  ).sort((left, right) => left.localeCompare(right))
}

function getStoredQuotesFromHoldings(holdings = []) {
  const quotes = {}

  for (const item of Array.isArray(holdings) ? holdings : []) {
    const code = String(item?.code || '').trim()
    if (!code) continue

    const price = resolveHoldingPrice(item)
    if (Number.isFinite(price) && price > 0) {
      quotes[code] = { price }
    }
  }

  return Object.keys(quotes).length > 0 ? quotes : null
}

async function canonicalSnapshotExists(key, { readCanonicalSnapshotImpl } = {}) {
  return Boolean(await (readCanonicalSnapshotImpl || readPortfolioSnapshotByKey)(key))
}

function sanitizeErrorMessage(error, env = process.env) {
  let message = error?.message || String(error || 'unknown error')
  const sensitiveEnvNames = [
    'BLOB_READ_WRITE_TOKEN',
    'PUB_BLOB_READ_WRITE_TOKEN',
    'BLOB_SIGNING_SECRET',
    'CRON_SECRET',
    'GCS_BUCKET_PRIVATE',
    'GCS_BUCKET_PUBLIC',
    'GCS_BUCKET_ARCHIVE',
    'GOOGLE_APPLICATION_CREDENTIALS',
  ]

  for (const name of sensitiveEnvNames) {
    const value = String(env[name] || '').trim()
    if (value && value.length >= 3) {
      message = message.split(value).join(`[REDACTED:${name}]`)
    }
  }

  return message
    .replace(/https?:\/\/[^\s,]+/gi, '[REDACTED_URL]')
    .replace(/\b(token|secret|authorization)=([^\s,]+)/gi, '$1=[REDACTED]')
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/g, '$1 [REDACTED]')
}

function createSkipEntry(date, portfolioId, reason, extra = {}) {
  return {
    date,
    portfolioId: portfolioId || null,
    reason,
    ...extra,
  }
}

function safeErrorCode(value) {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : null
}

function createErrorEntry(date, portfolioId, stage, error) {
  return {
    date,
    portfolioId: portfolioId || null,
    stage,
    error: sanitizeErrorMessage(error),
    code: safeErrorCode(error?.code),
    causeCode: safeErrorCode(error?.cause?.code),
  }
}

function normalizeDateList(dates = [], days = DEFAULT_BACKFILL_DAYS) {
  return Array.from(
    new Set(
      (Array.isArray(dates) ? dates : [])
        .map((date) => String(date || '').trim())
        .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    )
  )
    .sort((left, right) => right.localeCompare(left))
    .slice(0, days)
}

export async function backfillPortfolioSnapshots(options = {}, deps = {}) {
  const resolvedOptions = {
    days: DEFAULT_BACKFILL_DAYS,
    portfolioId: null,
    dryRun: false,
    force: false,
    markSuccess: true,
    dates: null,
    ...options,
  }
  if (resolvedOptions.days > MAX_BACKFILL_DAYS) {
    throw new Error(`days must be <= ${MAX_BACKFILL_DAYS}`)
  }

  const token = String(
    deps.token || getBlobToken(deps.getPrivateBlobTokenImpl || getPrivateBlobToken)
  ).trim()
  if (!token) {
    throw new Error('BLOB_READ_WRITE_TOKEN is required for portfolio snapshot backfill')
  }

  const listPortfolioStateObjectsImpl =
    deps.listPortfolioStateObjectsImpl || listSnapshotPortfolioStateObjects
  let buildPortfolioSnapshotImpl = deps.buildPortfolioSnapshotImpl || null
  const dates = Array.isArray(resolvedOptions.dates)
    ? normalizeDateList(resolvedOptions.dates, resolvedOptions.days)
    : await discoverRecentPortfolioStateDates({
        days: resolvedOptions.days,
        token,
        listPortfolioStateObjectsImpl,
      })

  const summary = {
    dryRun: Boolean(resolvedOptions.dryRun),
    force: Boolean(resolvedOptions.force),
    requestedDays: resolvedOptions.days,
    portfolioId: resolvedOptions.portfolioId || null,
    dates,
    processedDates: dates.length,
    processed: 0,
    written: 0,
    wouldWrite: 0,
    skipped: 0,
    failed: 0,
    writtenSnapshots: [],
    skippedSnapshots: [],
    errors: [],
    marker: {
      attempted: false,
      succeeded: false,
      error: null,
    },
  }

  for (const date of dates) {
    let portfolioIds = []
    try {
      portfolioIds = await listPortfolioIdsForDate(date, {
        portfolioId: resolvedOptions.portfolioId,
        token,
        listPortfolioStateObjectsImpl,
      })
    } catch (error) {
      summary.failed += 1
      summary.errors.push(createErrorEntry(date, null, 'list_portfolios', error))
      continue
    }

    if (portfolioIds.length === 0) {
      summary.skipped += 1
      summary.skippedSnapshots.push(createSkipEntry(date, null, 'no_holdings_objects'))
      continue
    }

    for (const portfolioId of portfolioIds) {
      summary.processed += 1
      const snapshotKey = getPortfolioSnapshotKey(portfolioId, date)

      try {
        const exists =
          !resolvedOptions.force &&
          (await canonicalSnapshotExists(snapshotKey, {
            readCanonicalSnapshotImpl: deps.readCanonicalSnapshotImpl,
          }))
        if (exists) {
          summary.skipped += 1
          summary.skippedSnapshots.push(
            createSkipEntry(date, portfolioId, 'canonical_exists', { key: snapshotKey })
          )
          continue
        }

        const holdings = await (
          deps.readPortfolioStateObjectImpl || readSnapshotPortfolioStateObject
        )(getSnapshotPortfolioStateObjectKey(date, portfolioId, 'holdings.json'), {
          token,
          getImpl: deps.getPortfolioStateObjectImpl,
        })

        if (!Array.isArray(holdings) || holdings.length === 0) {
          summary.skipped += 1
          summary.skippedSnapshots.push(
            createSkipEntry(date, portfolioId, 'missing_or_empty_holdings', { key: snapshotKey })
          )
          continue
        }

        const quotes = getStoredQuotesFromHoldings(holdings)
        if (!buildPortfolioSnapshotImpl) {
          buildPortfolioSnapshotImpl = await loadBuildPortfolioSnapshot()
        }
        const snapshot = buildPortfolioSnapshotImpl(portfolioId, holdings, quotes, date)

        if (resolvedOptions.dryRun) {
          summary.wouldWrite += 1
          summary.writtenSnapshots.push({
            date,
            portfolioId,
            key: snapshotKey,
            totalValue: snapshot.totalValue,
            dryRun: true,
          })
          continue
        }

        await (deps.writePortfolioSnapshotImpl || writePortfolioSnapshot)(portfolioId, snapshot, {})
        summary.written += 1
        summary.writtenSnapshots.push({
          date,
          portfolioId,
          key: snapshotKey,
          totalValue: snapshot.totalValue,
        })
      } catch (error) {
        summary.failed += 1
        summary.errors.push(createErrorEntry(date, portfolioId, 'backfill_snapshot', error))
      }
    }
  }

  summary.outcome =
    summary.failed > 0
      ? summary.written > 0
        ? 'partial'
        : 'failed'
      : summary.written > 0
        ? 'success'
        : 'noop'
  summary.scope = {
    producer: 'backfill',
    mode: 'repair',
    requestedPortfolioIds: resolvedOptions.portfolioId ? [resolvedOptions.portfolioId] : null,
    requestedDates: dates,
  }
  // Repair artifacts are not evidence that the canonical daily job succeeded.
  summary.markerStatus = resolvedOptions.dryRun
    ? 'dry_run'
    : !resolvedOptions.markSuccess
      ? 'not_requested'
      : 'suppressed_scope'

  return summary
}

export function printHumanSummary(summary, consoleImpl = console) {
  const mode = summary.dryRun ? 'dry-run' : 'write'
  consoleImpl.log(
    `[backfill-portfolio-snapshots] mode=${mode} dates=${summary.dates.join(', ') || '<none>'}`
  )

  for (const item of summary.writtenSnapshots) {
    const verb = item.dryRun ? 'would-write' : 'written'
    consoleImpl.log(
      `[backfill-portfolio-snapshots] ${verb} ${item.date} ${item.portfolioId} totalValue=${item.totalValue} key=${item.key}`
    )
  }

  for (const item of summary.skippedSnapshots) {
    consoleImpl.log(
      `[backfill-portfolio-snapshots] skipped ${item.date} ${item.portfolioId || '<date>'} reason=${item.reason}`
    )
  }

  for (const item of summary.errors) {
    consoleImpl.error(
      `[backfill-portfolio-snapshots] error ${item.date} ${item.portfolioId || '<date>'} stage=${item.stage}: ${item.error}`
    )
  }

  consoleImpl.log(
    `[backfill-portfolio-snapshots] outcome=${summary.outcome} markerStatus=${summary.markerStatus} scope=repair`
  )

  consoleImpl.log(
    `[backfill-portfolio-snapshots] summary processed=${summary.processed} written=${summary.written} wouldWrite=${summary.wouldWrite} skipped=${summary.skipped} failed=${summary.failed}`
  )
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  if (deps.loadLocalEnvIfPresentImpl !== false) {
    ;(deps.loadLocalEnvIfPresentImpl || loadLocalEnvIfPresent)()
  }

  const options = parseArgs(argv)
  if (options.help) {
    printHelp(deps.consoleImpl || console)
    return null
  }

  const summary = await backfillPortfolioSnapshots(options, deps)
  const consoleImpl = deps.consoleImpl || console
  if (options.json) {
    consoleImpl.log(JSON.stringify(summary, null, 2))
  } else {
    printHumanSummary(summary, consoleImpl)
  }

  if (summary.failed > 0) {
    process.exitCode = 1
  }

  return summary
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[backfill-portfolio-snapshots] fatal: ${sanitizeErrorMessage(error)}`)
    process.exitCode = 1
  })
}
