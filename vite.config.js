import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import {
  moduleManifestPlugin,
  moduleManifestWorkerPlugin,
} from './scripts/lib/vite-module-manifest.mjs'

const DEV_HOST = '127.0.0.1'
const DEV_PORT = 3002
const API_PROXY_TARGET = process.env.VITE_API_PROXY_TARGET?.trim() || ''
const DEV_ALLOWED_HOSTS = ['mac-mini.taila0e378.ts.net', '.taila0e378.ts.net']

const shouldProxyApi = (() => {
  if (!API_PROXY_TARGET) return false
  try {
    const parsed = new URL(API_PROXY_TARGET)
    const port =
      parsed.port === '' ? (parsed.protocol === 'https:' ? 443 : 80) : Number(parsed.port)
    return !(parsed.hostname === DEV_HOST && port === DEV_PORT)
  } catch {
    return true
  }
})()

async function readJsonBody(req) {
  const chunks = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }

  if (chunks.length === 0) return {}

  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  return JSON.parse(raw)
}

function toQueryObject(searchParams) {
  const query = {}
  for (const [key, value] of searchParams.entries()) {
    if (key in query) {
      query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value]
    } else {
      query[key] = value
    }
  }
  return query
}

function createNodeStyleResponse(res) {
  return {
    statusCode: 200,
    setHeader(name, value) {
      res.setHeader(name, value)
    },
    status(code) {
      this.statusCode = code
      res.statusCode = code
      return this
    },
    json(payload) {
      if (!res.headersSent) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
      }
      res.statusCode = this.statusCode
      res.end(JSON.stringify(payload))
      return payload
    },
    end(payload = '') {
      res.statusCode = this.statusCode
      res.end(payload)
    },
  }
}

function withLocalDevPortfolioClaim(headers = {}) {
  const cookieHeader = String(headers.cookie || '')
  if (/\b(pf_auth_claim|portfolio_auth_claim|portfolio_claim)=/.test(cookieHeader)) {
    return headers
  }

  const localClaim = encodeURIComponent(JSON.stringify({ userId: 'local-dev', role: 'admin' }))
  const nextCookie = cookieHeader
    ? `${cookieHeader}; portfolio_auth_claim=${localClaim}`
    : `portfolio_auth_claim=${localClaim}`
  return { ...headers, cookie: nextCookie }
}

const LOCAL_API_ROUTE_MODULES = {
  '/api/analyze': './api/analyze.js',
  '/api/analyst-reports': './api/analyst-reports.js',
  '/api/blob-read': './api/blob-read.js',
  '/api/brain': './api/brain.js',
  '/api/close-price': './api/close-price.js',
  '/api/daily-snapshot-status': './api/daily-snapshot-status.js',
  '/api/event-calendar': './api/event-calendar.js',
  '/api/ex-rights': './api/ex-rights.js',
  '/api/finmind': './api/finmind.js',
  '/api/gemini-research': './api/gemini-research.js',
  '/api/holdings-price-index': './api/holdings-price-index.js',
  '/api/mops-announcements': './api/mops-announcements.js',
  '/api/mops-revenue': './api/mops-revenue.js',
  '/api/morning-note': './api/morning-note.js',
  '/api/news-feed': './api/news-feed.js',
  '/api/parse': './api/parse.js',
  '/api/portfolio-lists': './api/portfolio-lists.js',
  '/api/research-extract': './api/research-extract.js',
  '/api/research': './api/research.js',
  '/api/session/bootstrap': './api/session/bootstrap.js',
  '/api/silent-drop-log-summary': './api/silent-drop-log-summary.js',
  '/api/target-prices': './api/target-prices.js',
  '/api/telemetry': './api/telemetry.js',
  '/api/trade-audit': './api/trade-audit.js',
  '/api/trade-undo': './api/trade-undo.js',
  '/api/tracked-stocks': './api/tracked-stocks.js',
  '/api/twse-announcement': './api/twse-announcement.js',
  '/api/twse-institutional': './api/twse-institutional.js',
  '/api/twse': './api/twse.js',
  '/api/valuation': './api/valuation.js',
}

const LOCAL_API_ROUTE_PREFIXES = Object.keys(LOCAL_API_ROUTE_MODULES).sort(
  (a, b) => b.length - a.length
)

function localApiBridgePlugin() {
  const handlerPromiseByPrefix = new Map()

  const getHandler = async (prefix) => {
    if (!handlerPromiseByPrefix.has(prefix)) {
      handlerPromiseByPrefix.set(
        prefix,
        Promise.all([
          import('./api/_lib/local-env.js').then((mod) => mod.loadLocalEnvIfPresent()),
          import(LOCAL_API_ROUTE_MODULES[prefix]),
        ]).then(([, mod]) => mod.default)
      )
    }
    return handlerPromiseByPrefix.get(prefix)
  }

  return {
    name: 'local-api-bridge',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const matchedPrefix = LOCAL_API_ROUTE_PREFIXES.find((prefix) => req.url?.startsWith(prefix))
        if (!matchedPrefix) return next()

        try {
          // Production mints the HttpOnly claim behind nginx. Local Vite already
          // injects a local-only claim into every bridged API request, so report
          // bootstrap ready explicitly instead of depending on main.jsx fail-open.
          if (matchedPrefix === '/api/session/bootstrap' && req.method === 'POST') {
            res.statusCode = 200
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.setHeader('Cache-Control', 'no-store')
            res.end(JSON.stringify({ ok: true, localDev: true }))
            return
          }

          const handler = await getHandler(matchedPrefix)
          const requestUrl = new URL(req.url, `http://${DEV_HOST}:${DEV_PORT}`)
          const request = {
            method: req.method || 'GET',
            headers: withLocalDevPortfolioClaim(req.headers),
            query: toQueryObject(requestUrl.searchParams),
            body: req.method === 'POST' ? await readJsonBody(req) : undefined,
          }
          const response = createNodeStyleResponse(res)
          await handler(request, response)
        } catch (error) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: error?.message || 'local api bridge failed' }))
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), localApiBridgePlugin(), moduleManifestPlugin()],
  // Workers are separate Rollup builds; the worker half records their modules (#1126).
  worker: {
    plugins: () => [moduleManifestWorkerPlugin()],
  },
  // The local API bridge discovers these storage adapters after Vite's client
  // scan. Pre-bundle them so a cold CI run cannot trigger dependency
  // re-optimization and a full-page reload while Playwright pages are open.
  optimizeDeps: {
    include: ['@google-cloud/storage', '@vercel/blob'],
  },
  server: {
    host: DEV_HOST,
    port: DEV_PORT,
    strictPort: true,
    allowedHosts: DEV_ALLOWED_HOSTS,
    watch: {
      ignored: [
        '**/.archive/**',
        '**/*.bak*',
        '**/*.backup',
        '**/*.before-opt',
        '**/*.phase4-backup',
        '**/*.watchlist-backup',
        '**/*.broken',
        '**/*.fixed',
        // Playwright writes trace resources here while tests are still live.
        // Watching them causes Vite HMR reloads in the middle of the test.
        '**/.playwright-artifacts/**',
        // 2026-06-01: tests/agent-bridge/crash-boundary.test.mjs creates a
        // self-referential symlink at runtime to verify the agent-bridge
        // crash handler. When Vite dev runs concurrently in CI (background
        // process during verify:local) chokidar stat()s the symlink and
        // throws unhandled ELOOP → Vite process exits → healthcheck reports
        // "Server is NOT running". Diagnosed via Codex SSH live-tail
        // (.tmp/ci-runner-flake/codex-vite-death-live-tail-report.md).
        '**/agent-bridge-standalone/dashboard/crash-boundary-*',
      ],
    },
    proxy: {
      ...(shouldProxyApi
        ? {
            '/api/': {
              target: API_PROXY_TARGET,
              changeOrigin: true,
            },
          }
        : {}),
    },
  },
  build: {
    target: 'esnext',
    minify: 'esbuild',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return

          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) {
            return 'react-vendor'
          }

          if (id.includes('react-router') || id.includes('@remix-run')) {
            return 'router-vendor'
          }

          if (id.includes('@tanstack/react-query') || id.includes('/zustand/')) {
            return 'state-vendor'
          }

          if (id.includes('web-vitals')) {
            return 'telemetry-vendor'
          }
        },
      },
      onwarn(warning, warn) {
        if (String(warning?.message || '').startsWith('Circular chunk:')) return
        warn(warning)
      },
    },
  },
})
