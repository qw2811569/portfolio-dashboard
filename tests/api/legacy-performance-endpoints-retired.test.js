// @vitest-environment node
/**
 * #1214 retirement witnesses for /api/portfolio-mdd and /api/portfolio-benchmark-zscore
 * (docs/decisions/2026-10-15-legacy-performance-endpoints-retired.md).
 *
 * The two handlers answered "unavailable" for every history after #1097; the only consumer they had
 * (the Overview card and the dashboard hero) moved to /api/holdings-price-index in PR-HPI-6. Deleting
 * them removes three things the old suites pinned, and each one gets a witness here instead:
 *
 *   W-HTTP  the URI itself: a real scripts/vercel-api-server.mjs child, spawned over this repo's
 *           api/ tree, answers the router's JSON 404 for both paths (with a query and with a trailing
 *           slash), while the successor route still dispatches. Observed from outside the process —
 *           a source assertion "the file is gone" cannot tell that the router stopped serving it.
 *   W-RAW   the class the z-score suite guarded (a book-value series printed as a return): the HPI
 *           handler, with its head missing and every legacy snapshot reader armed to throw, answers
 *           head_missing and never touches the legacy readers.
 *   W-QTY   the incident shape itself (a half-sale at unchanged prices read as −50%): the HPI record
 *           builder prices it as 0%, because an edge is weighted by the previous close's quantity.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { build } from '../../api/_lib/holdings-price-index-record.js'

const repoRoot = path.resolve(import.meta.dirname, '..', '..')
const RETIRED_ROUTES = ['/api/portfolio-mdd', '/api/portfolio-benchmark-zscore']
const ROUTER_CLAIM_SECRET = 'synthetic-900-router-secret'

const { legacyReader, readHead, readObservation } = vi.hoisted(() => {
  const trap = (name) =>
    vi.fn(async () => {
      throw new Error(`W-RAW: ${name} is a legacy book-value reader and must never be called`)
    })
  return {
    legacyReader: {
      readRawPortfolioSnapshots: trap('readRawPortfolioSnapshots'),
      readPortfolioSnapshots: trap('readPortfolioSnapshots'),
      calculateMDD: trap('calculateMDD'),
    },
    readHead: vi.fn(),
    readObservation: vi.fn(),
  }
})

vi.mock('../../api/_lib/portfolio-snapshots.js', async (importOriginal) => ({
  ...(await importOriginal()),
  ...legacyReader,
}))

vi.mock('../../api/_lib/holdings-price-index-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readHead,
  readObservation,
}))

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
      server.close(() => resolve(port))
    })
  })
}

async function getJson(url, headers = {}) {
  const response = await fetch(url, { headers: { accept: 'application/json', ...headers } })
  const text = await response.text()
  let body = null
  try {
    body = JSON.parse(text)
  } catch {
    body = { unparsed: text.slice(0, 200) }
  }
  return { status: response.status, contentType: response.headers.get('content-type') || '', body }
}

describe('W-HTTP · the retired URIs are not served by the real API server', () => {
  /** @type {import('node:child_process').ChildProcess | null} */
  let child = null
  let origin = ''
  let tmpDir = ''
  const logs = { stdout: '', stderr: '' }

  beforeAll(async () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'retired-routes-'))
    const port = await freePort()
    const env = { ...process.env }
    for (const key of [
      'PORT',
      'VERCEL_API_PORT',
      'EXPECTED_REPO_DIR',
      'NODE_APP_INSTANCE',
      'pm_id',
    ]) {
      delete env[key]
    }
    child = spawn(process.execPath, [path.join(repoRoot, 'scripts', 'vercel-api-server.mjs')], {
      // An empty cwd and DEPLOY_ENV_DIR: the server's dotenv loader finds no .env.local to read.
      cwd: tmpDir,
      env: {
        ...env,
        HOST: '127.0.0.1',
        PORT: String(port),
        VERCEL_API_ROOT: path.join(repoRoot, 'api'),
        DEPLOY_ENV_DIR: tmpDir,
        APP_ENV: 'production',
        NODE_ENV: 'production',
        APP_BUILD_SHA: 'retired-routes-witness',
        PORTFOLIO_AUTH_SECRET: ROUTER_CLAIM_SECRET,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout?.on('data', (chunk) => {
      logs.stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk) => {
      logs.stderr += chunk.toString('utf8')
    })
    origin = `http://127.0.0.1:${port}`
    const deadline = Date.now() + 20_000
    for (;;) {
      if (child.exitCode != null) {
        throw new Error(`api server exited ${child.exitCode}: ${logs.stderr.slice(-800)}`)
      }
      try {
        const health = await getJson(`${origin}/healthz`)
        if (health.status === 200 && health.body?.ok === true) {
          // the server walked the real tree, not an empty or wrong one
          expect(health.body.apiRoot).toBe(path.join(repoRoot, 'api'))
          expect(health.body.routeCount).toBeGreaterThan(20)
          break
        }
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) {
        throw new Error(`api server never became healthy: ${logs.stderr.slice(-800)}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }, 30_000)

  afterAll(async () => {
    if (child && child.exitCode == null) {
      const exited = new Promise((resolve) => child?.once('exit', resolve))
      child.kill('SIGTERM')
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))])
      if (child.exitCode == null) child.kill('SIGKILL')
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true })
  })

  it.each(
    RETIRED_ROUTES.flatMap((route) => [
      ...['me', '9990', 'p-900', 'other-owner'].flatMap((pid) => [
        [route, `?portfolioId=${pid}`],
        [`${route}/`, `?portfolioId=${pid}`],
      ]),
      [route, ''],
    ])
  )('%s%s → the router 404, as JSON', async (route, query) => {
    const { status, contentType, body } = await getJson(`${origin}${route}${query}`)
    expect(status).toBe(404)
    expect(contentType).toMatch(/^application\/json/)
    // the router's own payload: no handler ran, so no auth answer and no "unavailable" body
    expect(body).toEqual({
      error: 'Not found',
      detail: `No Vercel-compatible handler for ${route}`,
    })
  })

  it('positive control: the successor route is still dispatched to its handler', async () => {
    const { signAuthClaim } = await import('../../api/_lib/portfolio-policy.js')
    const cookie = `pf_auth_claim=${encodeURIComponent(
      signAuthClaim({ userId: 'retail-900', role: 'user' }, { secret: ROUTER_CLAIM_SECRET })
    )}`
    const { status, body } = await getJson(
      `${origin}/api/holdings-price-index?portfolioId=p-mf3k9x2`,
      { cookie }
    )
    expect(status).toBe(200)
    expect(body).toMatchObject({
      status: 'unavailable',
      reason: 'portfolio_not_scoped',
      index: null,
      asOf: null,
      vsBenchmark: { portfolioReturnPct: null, benchmarkReturnPct: null, diffPct: null },
    })
  })
})

describe('W-RAW · the HPI handler never falls back to a legacy book-value reader', () => {
  const CLAIM_SECRET = 'retired-routes-secret'
  let savedSecret

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    readHead.mockResolvedValue(null)
    readObservation.mockResolvedValue(null)
    savedSecret = process.env.PORTFOLIO_AUTH_SECRET
    process.env.PORTFOLIO_AUTH_SECRET = CLAIM_SECRET
    return () => {
      if (savedSecret === undefined) delete process.env.PORTFOLIO_AUTH_SECRET
      else process.env.PORTFOLIO_AUTH_SECRET = savedSecret
    }
  })

  it('the trap is armed: each legacy reader throws when called', async () => {
    const legacy = await import('../../api/_lib/portfolio-snapshots.js')
    await expect(legacy.readRawPortfolioSnapshots('me')).rejects.toThrow(/W-RAW/)
    await expect(legacy.readPortfolioSnapshots('me')).rejects.toThrow(/W-RAW/)
    await expect(legacy.calculateMDD('me')).rejects.toThrow(/W-RAW/)
  })

  it('a missing HPI head is head_missing with every reading null — never a legacy series', async () => {
    const { signAuthClaim } = await import('../../api/_lib/portfolio-policy.js')
    const cookie = `pf_auth_claim=${encodeURIComponent(
      signAuthClaim({ userId: 'xiaokui', role: 'user' }, { secret: CLAIM_SECRET })
    )}`
    const { default: handler } = await import('../../api/holdings-price-index.js')
    const res = {
      statusCode: 200,
      payload: null,
      headers: {},
      setHeader(key, value) {
        this.headers[key] = value
      },
      status(code) {
        this.statusCode = code
        return this
      },
      json(payload) {
        this.payload = payload
        return payload
      },
      end() {
        return this
      },
    }

    await handler({ method: 'GET', query: { portfolioId: 'me' }, headers: { cookie } }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      status: 'unavailable',
      reason: 'head_missing',
      asOf: null,
      index: null,
    })
    for (const layer of ['drawdown', 'vsBenchmark']) {
      const value = res.payload[layer]
      if (value != null)
        expect(value, `${layer} must carry no number`).not.toMatchObject({ status: 'ready' })
    }
    expect(readHead).toHaveBeenCalled()
    for (const [name, reader] of Object.entries(legacyReader)) {
      expect(reader, `${name} was called`).not.toHaveBeenCalled()
    }
  })
})

describe('W-QTY · a half-sale at unchanged prices is 0%, not −50%', () => {
  const golden = JSON.parse(
    readFileSync(path.join(repoRoot, 'tests/fixtures/hpi/golden-link-v1.json'), 'utf8')
  )
  const clone = (value) => JSON.parse(JSON.stringify(value))
  const halve = (rows) => rows.map((row) => ({ ...row, qty: String(Number(row.qty) / 2) }))
  const bookValue = (holdings, prices) =>
    holdings.reduce((sum, row) => {
      const close = Number(prices.find((price) => price.code === row.code).close)
      return sum + Number(row.qty) * close
    }, 0)

  it('flat closes, every position halved: dailyReturnPct 0.00000000 and the index does not move', () => {
    const envelope = clone(golden.envelope)
    envelope.prices.current.rows = clone(envelope.prices.previous.rows)
    envelope.holdings.current.rows = halve(envelope.holdings.previous.rows)

    // The trap the old endpoints fell into, spelled out: the book value halves.
    const before = bookValue(envelope.holdings.previous.rows, envelope.prices.previous.rows)
    const after = bookValue(envelope.holdings.current.rows, envelope.prices.current.rows)
    expect(after / before - 1).toBe(-0.5)

    const record = build(envelope)
    expect(record.kind).toBe('candidate')
    // Independent oracle: no close moved, so a price index cannot move either.
    expect(record.payload.dailyReturnPct).toBe('0.00000000')
    expect(record.payload.indexLevel).toBe(envelope.predecessor.indexLevel)
    // The edge is weighted by the previous close's quantity, not today's halved one.
    expect(record.payload.weights.map(({ code, qty }) => ({ code, qty }))).toEqual(
      envelope.holdings.previous.rows.map(({ code, qty }) => ({ code, qty }))
    )
  })

  it('with the golden price move, selling half of one position today leaves the golden return unchanged', () => {
    // Halving ONE position, not all of them: a uniform halving keeps the weight proportions, so it
    // could not tell previous-quantity weights from today's. Selling half of 2330 can.
    const envelope = clone(golden.envelope)
    envelope.holdings.current.rows = envelope.holdings.previous.rows.map((row) =>
      row.code === '2330' ? { ...row, qty: String(Number(row.qty) / 2) } : { ...row }
    )

    const record = build(envelope)
    expect(record.kind).toBe('candidate')
    // Hand arithmetic, independent of the builder: previous quantities 0050×2000, 2330×1000;
    // (2000×199 + 1000×1003) / (2000×200 + 1000×1000) − 1 = 1,401,000 / 1,400,000 − 1 = +0.07142857%.
    // Today's quantities would give (2000×199 + 500×1003) / (2000×200 + 500×1000) − 1 = −0.05555556%.
    expect(record.payload.dailyReturnPct).toBe('0.07142857')
    expect(record.payload.indexLevel).toBe('1.000714285714')
    // and it is the un-sold day's byte oracle (tests/fixtures/hpi/golden-link-v1.json)
    expect(record.payload.dailyReturnPct).toBe(golden.expectedRecord.payload.dailyReturnPct)
    expect(record.payload.indexLevel).toBe(golden.expectedRecord.payload.indexLevel)
  })
})

describe('check:performance-basis-contract runs the witnesses that replaced the retired suites', () => {
  // Dropping a file from the named gate's list leaves it green: the gate simply stops running it.
  // This assertion still runs in the full test step, so a shrunken list turns that step red.
  it('the script keeps the retirement witnesses and the HPI core', () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
    const files = String(pkg.scripts['check:performance-basis-contract'] || '').split(/\s+/)
    for (const required of [
      'tests/api/legacy-performance-endpoints-retired.test.js',
      'tests/api/_lib/snapshotPricingQuality.test.js',
      'tests/lib/x1ZScore.test.js',
      'tests/api/metric-storage-policy.test.js',
      'tests/api/holdings-price-index.test.js',
      'tests/api/holdings-price-index.hostile.test.js',
      'tests/api/_lib/holdings-price-index-record.test.js',
      'tests/lib/holdingsPriceIndexAdmission.test.js',
    ]) {
      expect(files, `${required} left check:performance-basis-contract`).toContain(required)
    }
  })
})
