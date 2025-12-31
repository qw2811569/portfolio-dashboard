import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { API_ENDPOINTS } from '../../src/lib/apiEndpoints.js'

/**
 * R2 (Codex Wave 4a P3 ask): drift guard between the browser-facing
 * `API_ENDPOINTS.*` registry and the Vite local API bridge in
 * `vite.config.js`. Without this, a new route can ship correctly to
 * production (Vercel filesystem routing + VM dynamic-discovery via
 * `scripts/vercel-api-server.mjs`) but quietly 404 under `npm run
 * dev`. B-032 (Wave 4a R1) hit exactly this gap — the new
 * `/api/twse-announcement` proxy was missing from
 * `LOCAL_API_ROUTE_MODULES`.
 *
 * Whenever an entry is exempt (e.g. the route is intentionally
 * proxied elsewhere, or only used server-side), add it to
 * `INTENTIONALLY_EXEMPT_ROUTES` below with a one-line reason.
 */

const repoRoot = path.resolve(import.meta.dirname, '..', '..')
const viteConfigSource = fs.readFileSync(path.join(repoRoot, 'vite.config.js'), 'utf8')

// Each route either lives in LOCAL_API_ROUTE_MODULES, or is exempt
// here with a documented reason. The exempt set MUST stay small —
// any growth deserves a follow-up.
const INTENTIONALLY_EXEMPT_ROUTES = Object.freeze({
  // Stream variant of /api/analyze — same module/handler at runtime.
  ANALYZE_STREAM: 'shares handler with ANALYZE; no separate bridge entry needed',
  // Status-datasets is server-only / VM smoke harness; no browser SPA caller.
  STATUS_DATASETS: 'server / smoke harness only, not invoked from SPA dev runtime',
})

function extractBridgeRoutes(source) {
  const match = source.match(/const LOCAL_API_ROUTE_MODULES\s*=\s*\{([\s\S]*?)\}\s*\n/)
  if (!match) return new Set()
  const body = match[1]
  const routes = new Set()
  const re = /['"](\/api\/[^'"]+)['"]\s*:/g
  let m
  while ((m = re.exec(body)) !== null) {
    routes.add(m[1])
  }
  return routes
}

describe('vite local API bridge drift guard · B-032 Wave 4a R2', () => {
  const bridgeRoutes = extractBridgeRoutes(viteConfigSource)

  it('extracts a non-empty set of routes from vite.config.js (sanity)', () => {
    expect(bridgeRoutes.size).toBeGreaterThan(10)
  })

  it('every browser-facing API_ENDPOINTS entry is registered in the Vite local bridge', () => {
    const missing = []
    for (const [key, route] of Object.entries(API_ENDPOINTS)) {
      if (INTENTIONALLY_EXEMPT_ROUTES[key]) continue
      // Strip query string variants like '/api/analyze?stream=1' down to the base path.
      const basePath = String(route).split('?')[0]
      if (!bridgeRoutes.has(basePath)) {
        missing.push({ key, route: basePath })
      }
    }
    expect(
      missing,
      `Missing from LOCAL_API_ROUTE_MODULES: ${JSON.stringify(missing, null, 2)}`
    ).toEqual([])
  })

  it('B-032 regression check: /api/twse-announcement is in the bridge', () => {
    expect(bridgeRoutes.has('/api/twse-announcement')).toBe(true)
  })
})
