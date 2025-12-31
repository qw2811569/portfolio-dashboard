#!/usr/bin/env node
// @ts-check

/**
 * check:primary-account-store
 *
 * The brain, holdings, events, and analysis-history stores are global
 * singletons owned by the primary account. This gate keeps their HTTP surface
 * finite:
 *
 * - every dashboard-facing route over those stores must use the fixed
 *   primary-owner/admin boundary;
 * - a new route may not import a primary singleton store without being added to
 *   the reviewed allowlist.
 *
 * /api/report stays in the allowlist rather than being deleted: it is the weekly
 * podcast source material (owner intent, 2026-07-30), and it is unreachable from
 * outside the box anyway — nginx answers 401 on /api/ before the handler runs, so
 * the operator-token path is the only way in. Deleting it would remove a product
 * surface to close a hole the gate already closes.
 *
 * Runtime tests verify the authorization semantics and store non-mutation. This
 * static gate guards discovery/wiring so another route cannot silently recreate
 * the same class outside those runtime tests.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { extname, join, relative, resolve, sep } from 'node:path'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const API_ROOT = join(ROOT, 'api')

export const PRIMARY_ACCOUNT_ROUTE = 'api/brain.js'
export const WEEKLY_MATERIAL_ROUTE = 'api/report.js'

/** Routes that serve primary-account singleton data to a caller and must carry the fixed boundary. */
export const GUARDED_PRIMARY_ROUTES = Object.freeze([PRIMARY_ACCOUNT_ROUTE, WEEKLY_MATERIAL_ROUTE])

export const ALLOWED_PRIMARY_STORE_ROUTES = Object.freeze({
  [PRIMARY_ACCOUNT_ROUTE]:
    'dashboard primary-account data route; guarded by withPrimaryAccountOwnerAuth',
  [WEEKLY_MATERIAL_ROUTE]:
    'weekly podcast source material (holdings + brain + recent analysis); guarded by withPrimaryAccountOwnerAuth',
  'api/cron/confirm-daily-report.js':
    'cron-only analysis-history producer/consumer with its own CRON_SECRET boundary',
  'api/cron/generate-daily-analysis.js':
    'cron-only analysis-history producer/consumer with its own CRON_SECRET boundary',
})

const PRIMARY_STORE_IMPORT =
  /from\s+['"](?:\.\.\/|\.\/)+_lib\/(?:brain-store|analysis-history(?:-store)?)\.js['"]/u
const PRIMARY_AUTH_IMPORT =
  /import\s*\{\s*withPrimaryAccountOwnerAuth\s*\}\s*from\s*['"]\.\/_lib\/primary-account-auth\.js['"]/u
const PRIMARY_AUTH_EXPORT = /export\s+default\s+withPrimaryAccountOwnerAuth\s*\(\s*handler\s*\)/u
const LEGACY_AUTH_EXPORT = /export\s+default\s+withApiAuth\s*\(\s*handler\s*\)/u

function toPosix(file) {
  return file.split(sep).join('/')
}

function walkHandlerFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return []
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '_lib') return []
      return walkHandlerFiles(absolute)
    }
    return entry.isFile() && extname(entry.name) === '.js' ? [absolute] : []
  })
}

export function readApiRouteEntries(root = ROOT) {
  const apiRoot = join(root, 'api')
  return walkHandlerFiles(apiRoot).map((absolute) => ({
    file: toPosix(relative(root, absolute)),
    source: readFileSync(absolute, 'utf8'),
  }))
}

/**
 * @param {ReadonlyArray<{file: string, source: string}>} entries
 */
export function collectPrimaryAccountStoreViolations(entries) {
  const violations = []
  const byFile = new Map(entries.map((entry) => [entry.file, entry.source]))

  for (const { file, source } of entries) {
    if (!PRIMARY_STORE_IMPORT.test(source)) continue
    if (!Object.hasOwn(ALLOWED_PRIMARY_STORE_ROUTES, file)) {
      violations.push(
        `${file}: imports a primary-account singleton store but is not in ALLOWED_PRIMARY_STORE_ROUTES`
      )
    }
  }

  for (const route of GUARDED_PRIMARY_ROUTES) {
    const source = byFile.get(route)
    if (source == null) {
      violations.push(`${route}: guarded primary-account route is missing`)
      continue
    }

    if (!PRIMARY_STORE_IMPORT.test(source)) {
      violations.push(
        `${route}: no primary singleton-store import found; update the gate if the canonical producer moved`
      )
    }
    if (!PRIMARY_AUTH_IMPORT.test(source)) {
      violations.push(
        `${route}: must import withPrimaryAccountOwnerAuth from ./_lib/primary-account-auth.js`
      )
    }
    if (!PRIMARY_AUTH_EXPORT.test(source)) {
      violations.push(`${route}: default export must wrap handler with withPrimaryAccountOwnerAuth`)
    }
    if (LEGACY_AUTH_EXPORT.test(source)) {
      violations.push(
        `${route}: withApiAuth alone authenticates but does not enforce primary ownership`
      )
    }
  }

  return violations
}

export function main() {
  const entries = readApiRouteEntries(ROOT)
  const violations = collectPrimaryAccountStoreViolations(entries)
  if (violations.length > 0) {
    console.error('check:primary-account-store failed:')
    for (const violation of violations) console.error(`- ${violation}`)
    process.exitCode = 1
    return
  }

  const consumers = entries
    .filter(({ source }) => PRIMARY_STORE_IMPORT.test(source))
    .map(({ file }) => file)
    .sort()
  console.log(
    `check:primary-account-store OK (${consumers.length} reviewed singleton-store routes; ${GUARDED_PRIMARY_ROUTES.length} carry the primary-owner boundary)`
  )
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main()
}
