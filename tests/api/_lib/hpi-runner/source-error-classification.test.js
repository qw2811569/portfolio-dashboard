// @ts-check
// #15 · `check:hpi-source-error-classification` (decision 2026-10-03-hpi-source-error-classification). The behaviour
// gate: the REAL producers (FinMind governor, TWSE adapter, retry loop) → the REAL security master / certification →
// both runner envelope stages → the REAL worker terminal → the supervisor's journal line. Stand-ins: fetch, GCS (in
// memory) and the worker↔supervisor IPC (two event emitters with a JSON clone and async delivery — no real
// process.send, stdout callback or natural process exit; the backoff timer's process-level cleanup has its own
// child-process witness). No credential, no network, no notification. Every expected value comes from a producer's
// contract or the decision (2026-09-09 §3.1 transient set, max-class precedence), never from the classifier under
// test.
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { anySignal, anySignalByHand } from '../../../../api/_lib/abort-signals.js'
import {
  IDENTITY_SOURCE_UNAVAILABLE,
  SecurityMasterContractError,
  classifySourceFailure,
  loadSecurityMaster,
} from '../../../../api/_lib/adapters/security-master.js'
import { FinMindApiError } from '../../../../api/_lib/finmind-errors.js'
import { queryFinMindDataset } from '../../../../api/_lib/finmind-governor.js'
import * as store from '../../../../api/_lib/holdings-price-index-store.js'
import { certifyHoldingsIdentities } from '../../../../api/_lib/instrument-identity-certificates.js'
import {
  _resetRetrySpacingForTest,
  retryWithBackoff,
} from '../../../../api/_lib/retry-with-backoff.js'
import { fetchListedStocksCatalog } from '../../../../api/_lib/twse-market-data.js'
import { IoTimeoutError, classifyIo, withDeadline } from '../../../../api/_lib/hpi-runner/io.js'
import { runTerminalDetail } from '../../../../api/_lib/hpi-runner/receipt.js'
import { runPortfolio } from '../../../../api/_lib/hpi-runner/runner.js'
import { realSources } from '../../../../api/_lib/hpi-runner/sources.js'
import { runWorker } from '../../../../api/_lib/hpi-runner/worker.js'
import { runSupervisor } from '../../../../scripts/compute-holdings-price-index.mjs'
import {
  ECONOMIC_DATES,
  createFakeGcs,
  goldenSources,
  resolvePolicyIdImpl,
  storeOptionsFor,
  useIsolatedStore,
} from './helpers/fake-store.js'

const FINMIND = 'https://api.finmindtrade.com/api/v4/data'
const TWSE_CATALOG = 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L'

// ---------- fake transport ----------

/** a Response stand-in; `json` / `text` may be functions (to throw / reject like a body read) */
function reply({ status = 200, json = undefined, text = undefined } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => (typeof json === 'function' ? json() : json),
    text: async () =>
      typeof text === 'function' ? text() : (text ?? JSON.stringify(json ?? null)),
  }
}
const finmindRows = (data) => reply({ json: { status: 200, msg: 'success', data } })
const STOCK_INFO = [
  {
    stock_id: '2330',
    type: 'twse',
    industry_category: '半導體業',
    stock_name: '台積電',
    date: '2026-09-10',
  },
]
const CATALOG = [
  {
    公司代號: '2330',
    公司名稱: '台灣積體電路製造股份有限公司',
    公司簡稱: '台積電',
    出表日期: '1150910',
    產業別: '24',
    上市日期: '830905',
  },
]
/** waits for the request signal, then rejects with its reason (what a signal-honouring fetch does) */
const untilAborted = (init) =>
  new Promise((_, reject) => {
    const signal = init?.signal
    if (!signal) return
    if (signal.aborted) reject(signal.reason)
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })

/**
 * Route fake fetch by URL. `finmind(dataset, init)` / `twse(init)` return a reply or throw; anything else is a
 * guard failure (no real endpoint is ever reached).
 */
function transport({
  stockInfo = () => finmindRows(STOCK_INFO),
  warrants = () => finmindRows([]),
  twse = () => reply({ json: CATALOG }),
} = {}) {
  const calls = { stockInfo: 0, warrants: 0, twse: 0 }
  const fetchImpl = vi.fn(async (url, init = {}) => {
    const href = String(url)
    if (href.startsWith(`${FINMIND}?`)) {
      const dataset = new URL(href).searchParams.get('dataset')
      if (dataset === 'TaiwanStockInfo') {
        calls.stockInfo += 1
        return stockInfo(init)
      }
      if (dataset === 'TaiwanStockInfoWithWarrant') {
        calls.warrants += 1
        return warrants(init)
      }
    }
    if (href === TWSE_CATALOG) {
      calls.twse += 1
      return twse(init)
    }
    throw new Error(`guard: unexpected fetch ${href}`)
  })
  return { fetchImpl, calls }
}

const noWait = { sleep: async () => {}, minSpacingMs: 0 }
/**
 * The real master over the real governor and the real strict TWSE catalog, on a fake transport. `governor` lets a
 * test pass a fresh module instance (quota locks are module state).
 */
function masterDeps(
  fetchImpl,
  { signal = null, timeoutMs = undefined, governor = queryFinMindDataset } = {}
) {
  return {
    queryFinMindDatasetImpl: (key, options = {}) =>
      governor(key, { ...options, fetchImpl, signal }),
    fetchListedStocksCatalogImpl: (options = {}) =>
      fetchListedStocksCatalog({
        ...options,
        fetchImpl,
        signal,
        retryOptions: noWait,
      }),
    timeoutMs,
    signal,
  }
}
const load = (fetchImpl, options) => loadSecurityMaster(masterDeps(fetchImpl, options))
const expectUnavailable = (result, why) =>
  expect(result).toMatchObject({
    ok: false,
    reason: IDENTITY_SOURCE_UNAVAILABLE,
    why: expect.stringMatching(why),
  })
async function expectContract(promise, failures) {
  const error = await promise.then(
    () => null,
    (caught) => caught
  )
  expect(error).toBeInstanceOf(SecurityMasterContractError)
  expect(error.failures).toMatchObject(failures)
  // nothing a transient classifier reads: no status, no code of its own
  expect(error.status).toBeUndefined()
  expect(error.code).toBeUndefined()
  expect(classifyIo(error)).toBeNull()
  return error
}

/** fresh governor + master + error class (quota locks are module state; the class must be the same instance) */
async function freshStack() {
  vi.resetModules()
  const governor = await import('../../../../api/_lib/finmind-governor.js')
  const master = await import('../../../../api/_lib/adapters/security-master.js')
  return { governor, master }
}

beforeEach(() => {
  _resetRetrySpacingForTest()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ---------- 1 · the classifier's closed sets ----------

describe('classifySourceFailure · the closed transient set, producer-qualified (decision §3.1 + #15)', () => {
  const coded = (code) => Object.assign(new Error(`x ${code}`), { code })
  const status = (value) => Object.assign(new Error(`HTTP ${value}`), { status: value })
  const finmind = (code, value) => new FinMindApiError(`FinMind ${code}`, { code, status: value })

  it.each([
    ['ENOTFOUND', coded('ENOTFOUND')],
    ['ETIMEDOUT', coded('ETIMEDOUT')],
    ['ECONNRESET', coded('ECONNRESET')],
    ['EAI_AGAIN', coded('EAI_AGAIN')],
    ['AbortError (DOMException)', new DOMException('aborted', 'AbortError')],
    ['ABORT_ERR code', coded('ABORT_ERR')],
    ['runner IoTimeoutError', new IoTimeoutError('envelope', 5)],
    [
      'FinMind signal TimeoutError (DOMException code 23)',
      new DOMException('timed out', 'TimeoutError'),
    ],
    // another realm's DOMException (Node's internal one under a test DOM) is not `instanceof` the global: by tag
    [
      'TimeoutError code 23 from another realm',
      Object.assign(new Error('timed out'), { name: 'TimeoutError', code: 23 }),
    ],
    [
      'TWSE TimeoutError(reason timeout)',
      Object.assign(new Error('TWSE timed out'), { name: 'TimeoutError', reason: 'timeout' }),
    ],
    ['fetch TypeError ← ECONNRESET', new TypeError('fetch failed', { cause: coded('ECONNRESET') })],
    [
      'fetch TypeError ← wrapper ← ETIMEDOUT',
      new TypeError('fetch failed', { cause: new Error('socket', { cause: coded('ETIMEDOUT') }) }),
    ],
    [
      'fetch TypeError ← TimeoutError',
      new TypeError('fetch failed', { cause: new DOMException('t', 'TimeoutError') }),
    ],
    [
      'fetch TypeError ← AbortError (DOMException)',
      new TypeError('fetch failed', { cause: new DOMException('aborted', 'AbortError') }),
    ],
    [
      'fetch TypeError ← ABORT_ERR code',
      new TypeError('fetch failed', { cause: coded('ABORT_ERR') }),
    ],
    // Codex R8 (c): undici's exact transport codes, inside a fetch cause only
    [
      'fetch TypeError ← ECONNREFUSED',
      new TypeError('fetch failed', { cause: coded('ECONNREFUSED') }),
    ],
    [
      'fetch TypeError ← UND_ERR_SOCKET (other side closed)',
      new TypeError('fetch failed', { cause: coded('UND_ERR_SOCKET') }),
    ],
    [
      'fetch TypeError ← UND_ERR_CONNECT_TIMEOUT',
      new TypeError('fetch failed', {
        cause: Object.assign(coded('UND_ERR_CONNECT_TIMEOUT'), { name: 'ConnectTimeoutError' }),
      }),
    ],
    ['HTTP 429', status(429)],
    ['HTTP 500', status(500)],
    ['HTTP 503', status(503)],
    ['HTTP 599', status(599)],
    ['statusCode 502', Object.assign(new Error('x'), { statusCode: 502 })],
    ['FinMind rate_limited 402 (dataset upper limit)', finmind('rate_limited', 402)],
    ['FinMind rate_limited 429 (account)', finmind('rate_limited', 429)],
    ['FinMind rate_limited_cached 402', finmind('rate_limited_cached', 402)],
    ['FinMind rate_limited_cached 429', finmind('rate_limited_cached', 429)],
    ['FinMind governor_blocked 429 (burst)', finmind('governor_blocked', 429)],
    ['FinMind upstream_error 503 (real HTTP)', finmind('upstream_error', 503)],
    [
      'FinMind upstream_payload_error 503 (real payload status)',
      finmind('upstream_payload_error', 503),
    ],
  ])('%s → transient', (_name, error) => {
    expect(classifySourceFailure(error)).toBe('transient')
  })

  const cyclic = new TypeError('fetch failed')
  // @ts-ignore a cause cycle must not hang the walk
  cyclic.cause = cyclic
  const deep = new TypeError('fetch failed', {
    cause: new Error('1', {
      cause: new Error('2', {
        cause: new Error('3', { cause: new Error('4', { cause: coded('ECONNRESET') }) }),
      }),
    }),
  })
  it.each([
    ['null', null],
    ['a string', 'ETIMEDOUT'],
    ['a number', 503],
    ['bare TypeError', new TypeError("Cannot read properties of undefined (reading 'data')")],
    [
      'TypeError whose cause only carries status 503',
      new TypeError('fetch failed', { cause: status(503) }),
    ],
    ['TypeError with a cause cycle', cyclic],
    ['TypeError whose network code is past the walk bound', deep],
    ['plain Error that says timeout', new Error('request timeout after 8000ms')],
    ['plain Error that says upper limit 402', new Error('402 upper limit')],
    [
      'name TimeoutError without the TWSE reason tag',
      Object.assign(new Error('t'), { name: 'TimeoutError' }),
    ],
    [
      'name TimeoutError with another DOM code (20)',
      Object.assign(new Error('t'), { name: 'TimeoutError', code: 20 }),
    ],
    ['HTTP 400', status(400)],
    ['HTTP 401', status(401)],
    ['HTTP 403', status(403)],
    ['HTTP 404', status(404)],
    ['HTTP 408 (not in §3.1)', status(408)],
    ['HTTP 425 (not in §3.1)', status(425)],
    [
      'TWSE ShapeMismatchError',
      Object.assign(new Error('TWSE response shape mismatch'), {
        name: 'ShapeMismatchError',
        code: 'shape_mismatch',
      }),
    ],
    ['FinMind unsupported_dataset 400', finmind('unsupported_dataset', 400)],
    ['FinMind upstream_error 402 without upper limit', finmind('upstream_error', 402)],
    ['FinMind upstream_payload_error 400', finmind('upstream_payload_error', 400)],
    ['FinMind upstream_schema_error (status null)', finmind('upstream_schema_error', null)],
    [
      'FinMind upstream_payload_malformed (status null)',
      finmind('upstream_payload_malformed', null),
    ],
    // contract codes win over any status: even a (hypothetical) 503 on them never reads as an outage
    ['FinMind upstream_schema_error carrying 503', finmind('upstream_schema_error', 503)],
    ['FinMind rate_limited with a status it never throws (418)', finmind('rate_limited', 418)],
    ['an unknown code', coded('ECONNREFUSED_SOMETHING')],
    // the three undici codes are recognised only inside a fetch TypeError's cause, never on their own
    ['bare ECONNREFUSED outside a fetch cause', coded('ECONNREFUSED')],
    ['bare UND_ERR_SOCKET outside a fetch cause', coded('UND_ERR_SOCKET')],
    ['bare UND_ERR_CONNECT_TIMEOUT outside a fetch cause', coded('UND_ERR_CONNECT_TIMEOUT')],
    [
      'fetch TypeError ← a TLS code',
      new TypeError('fetch failed', { cause: coded('ERR_TLS_CERT_ALTNAME_INVALID') }),
    ],
    [
      'fetch TypeError ← an invalid-argument code',
      new TypeError('fetch failed', { cause: coded('ERR_INVALID_ARG_TYPE') }),
    ],
    [
      'fetch TypeError ← an unknown undici code',
      new TypeError('fetch failed', { cause: coded('UND_ERR_INFO') }),
    ],
  ])('%s → permanent', (_name, error) => {
    expect(classifySourceFailure(error)).toBe('permanent')
  })

  it.each(['ECONNREFUSED', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'])(
    '%s is source-only: transient in a fetch cause for the security master, unchanged for storage',
    (code) => {
      const wrapped = new TypeError('fetch failed', { cause: coded(code) })
      expect(classifySourceFailure(wrapped)).toBe('transient')
      // the storage / runner I/O boundary keeps the §3.1 set: neither shape is transient there
      expect(store.classifyStorageError(wrapped)).toBeNull()
      expect(store.classifyStorageError(coded(code))).toBeNull()
      expect(classifyIo(wrapped)).toBeNull()
      expect(classifyIo(coded(code))).toBeNull()
    }
  )
})

// ---------- 2 · real producers → real master ----------

describe('real FinMind governor → master', () => {
  it('a success payload whose data is not an array is upstream_schema_error with NO status, thrown as a contract failure', async () => {
    const { fetchImpl, calls } = transport({
      stockInfo: () => reply({ json: { status: 200, msg: 'success', data: {} } }),
    })
    const error = await expectContract(load(fetchImpl), [
      { source: 'TaiwanStockInfo', code: 'upstream_schema_error' },
    ])
    expect(error.cause).toBeInstanceOf(FinMindApiError)
    expect(error.cause).toMatchObject({ code: 'upstream_schema_error', status: null })
    expect(calls.stockInfo).toBe(1)
  })

  it('an error payload without a usable status is upstream_payload_malformed (status null), a contract failure', async () => {
    const { fetchImpl } = transport({ warrants: () => reply({ json: { msg: 'bad envelope' } }) })
    const error = await expectContract(load(fetchImpl), [
      { source: 'TaiwanStockInfoWithWarrant', code: 'upstream_payload_malformed' },
    ])
    expect(error.cause).toMatchObject({ status: null })
  })

  it('a real payload status 503 stays upstream_payload_error/503 — transient, unavailable', async () => {
    const { fetchImpl } = transport({
      stockInfo: () => reply({ json: { status: 503, msg: 'unavailable' } }),
    })
    expectUnavailable(
      await load(fetchImpl),
      /TaiwanStockInfo: FinMind TaiwanStockInfo: unavailable/u
    )
  })

  it.each([500, 503, 599])('HTTP %i is transient', async (code) => {
    const { fetchImpl } = transport({ warrants: () => reply({ status: code, text: 'down' }) })
    expectUnavailable(await load(fetchImpl), new RegExp(`failed \\(${code}\\)`, 'u'))
  })

  it.each([400, 401, 403, 404])('HTTP %i is a contract failure (upstream_error)', async (code) => {
    const { fetchImpl } = transport({ stockInfo: () => reply({ status: code, text: 'no' }) })
    await expectContract(load(fetchImpl), [{ source: 'TaiwanStockInfo', code: 'upstream_error' }])
  })

  it('HTTP 402 WITHOUT the upper-limit body is not quota: a contract failure', async () => {
    const { fetchImpl } = transport({
      stockInfo: () => reply({ status: 402, text: 'payment required' }),
    })
    await expectContract(load(fetchImpl), [{ source: 'TaiwanStockInfo', code: 'upstream_error' }])
  })

  it('an unsupported registry key (the governor refuses before any fetch) is a contract failure', async () => {
    const { fetchImpl, calls } = transport()
    const deps = masterDeps(fetchImpl)
    const error = await expectContract(
      loadSecurityMaster({
        ...deps,
        // the pre-#1205 bug: a FinMind dataset NAME where the governor wants a registry key
        queryFinMindDatasetImpl: (key, options = {}) =>
          queryFinMindDataset(key === 'stockInfo' ? 'TaiwanStockInfo' : key, {
            ...options,
            fetchImpl,
          }),
      }),
      [{ source: 'TaiwanStockInfo', code: 'unsupported_dataset' }]
    )
    expect(error.cause).toMatchObject({ status: 400 })
    expect(calls.stockInfo).toBe(0)
  })

  it("the request's own timeout (AbortSignal.timeout → DOMException TimeoutError) is transient", async () => {
    const { fetchImpl } = transport({ stockInfo: untilAborted })
    expectUnavailable(await load(fetchImpl, { timeoutMs: 5 }), /TaiwanStockInfo/u)
  })

  it("Node fetch's TypeError('fetch failed') is transient with a network cause and a contract failure without one", async () => {
    const reset = transport({
      stockInfo: () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
        })
      },
    })
    expectUnavailable(await load(reset.fetchImpl), /fetch failed/u)
    const bare = transport({
      stockInfo: () => {
        throw new TypeError('fetch failed')
      },
    })
    await expectContract(load(bare.fetchImpl), [{ source: 'TaiwanStockInfo', code: 'TypeError' }])
  })
})

describe('real FinMind quota producers → master (fresh governor per case: the locks are module state)', () => {
  it('HTTP 402 + upper-limit body is rate_limited/402 (transient); the dataset lock then answers rate_limited_cached/402 with no fetch', async () => {
    const { governor, master } = await freshStack()
    const { fetchImpl, calls } = transport({
      stockInfo: () => reply({ status: 402, text: '{"msg":"Requests reach the upper limit."}' }),
    })
    const deps = masterDeps(fetchImpl, { governor: governor.queryFinMindDataset })
    expect(await master.loadSecurityMaster(deps)).toMatchObject({
      ok: false,
      why: expect.stringMatching(/upper limit/u),
    })
    expect(calls.stockInfo).toBe(1)
    expect(await master.loadSecurityMaster(deps)).toMatchObject({
      ok: false,
      why: expect.stringMatching(/temporarily rate limited/u),
    })
    expect(calls.stockInfo).toBe(1)
  })

  it('a payload quota (HTTP 200, status 402) is rate_limited/402 — transient', async () => {
    const { governor, master } = await freshStack()
    const { fetchImpl } = transport({
      warrants: () => reply({ json: { status: 402, msg: 'upper limit' } }),
    })
    expect(
      await master.loadSecurityMaster(
        masterDeps(fetchImpl, { governor: governor.queryFinMindDataset })
      )
    ).toMatchObject({
      ok: false,
      reason: IDENTITY_SOURCE_UNAVAILABLE,
    })
  })

  it('HTTP 429 locks the account: rate_limited/429, then every dataset answers rate_limited_cached/429 with no fetch', async () => {
    const { governor, master } = await freshStack()
    const { fetchImpl, calls } = transport({
      stockInfo: () => reply({ status: 429, text: 'slow down' }),
      warrants: untilAborted,
    })
    const deps = masterDeps(fetchImpl, { governor: governor.queryFinMindDataset, timeoutMs: 5 })
    expect(await master.loadSecurityMaster(deps)).toMatchObject({
      ok: false,
      reason: IDENTITY_SOURCE_UNAVAILABLE,
    })
    const before = { ...calls }
    expect(await master.loadSecurityMaster(deps)).toMatchObject({
      ok: false,
      why: expect.stringMatching(/rate limited \(global\)/u),
    })
    expect(calls.stockInfo).toBe(before.stockInfo)
    expect(calls.warrants).toBe(before.warrants)
  })

  it('the burst bucket: request 1601 inside one frozen instant is governor_blocked/429 — transient — and locks the account', async () => {
    const { governor, master } = await freshStack()
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-03T00:00:00.000Z'))
    const { fetchImpl } = transport()
    for (let i = 0; i < 1600; i += 1) await governor.queryFinMindDataset('stockInfo', { fetchImpl })
    const blocked = await governor
      .queryFinMindDataset('stockInfo', { fetchImpl })
      .catch((error) => error)
    expect(blocked).toMatchObject({ code: 'governor_blocked', status: 429 })
    expect(master.classifySourceFailure(blocked)).toBe('transient')
    expect(
      await master.loadSecurityMaster(
        masterDeps(fetchImpl, { governor: governor.queryFinMindDataset })
      )
    ).toMatchObject({
      ok: false,
      why: expect.stringMatching(/rate limited \(global\)/u),
    })
  })
})

describe('real TWSE catalog (strict, the HPI path) → master', () => {
  it.each([
    { label: 'all-bad', rows: [{ ...CATALOG[0], 公司代號: undefined }] },
    { label: 'mixed', rows: [CATALOG[0], { ...CATALOG[0], 公司代號: undefined }] },
  ])('catalog-hpi-row: $label raw rows are permanent contract failures', async ({ rows }) => {
    const { fetchImpl } = transport({ twse: () => reply({ json: rows }) })
    await expectContract(load(fetchImpl), [
      { source: 'twse listed catalog', code: 'shape_mismatch' },
    ])
  })

  it('a 200 that is not the catalog array is a contract failure — never "no listed stocks"', async () => {
    const { fetchImpl, calls } = transport({ twse: () => reply({ json: { unexpected: true } }) })
    await expectContract(load(fetchImpl), [
      { source: 'twse listed catalog', code: 'shape_mismatch' },
    ])
    expect(calls.twse).toBe(1)
  })

  it('invalid JSON (SyntaxError) is a contract failure', async () => {
    const { fetchImpl } = transport({
      twse: () =>
        reply({
          json: () => {
            throw new SyntaxError('Unexpected token < in JSON at position 0')
          },
        }),
    })
    await expectContract(load(fetchImpl), [
      { source: 'twse listed catalog', code: 'shape_mismatch' },
    ])
  })

  it('a body read that fails in transport stays transient — AbortError (as a timeout, retried) and ECONNRESET', async () => {
    const aborted = transport({
      twse: () =>
        reply({
          json: () => {
            throw new DOMException('body aborted', 'AbortError')
          },
        }),
    })
    expectUnavailable(await load(aborted.fetchImpl), /timed out/u)
    expect(aborted.calls.twse).toBe(3)
    const reset = transport({
      twse: () =>
        reply({
          json: () => {
            throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
          },
        }),
    })
    expectUnavailable(await load(reset.fetchImpl), /ECONNRESET/u)
  })

  it.each([429, 500, 503, 599])(
    'HTTP %i keeps its status through the retries — transient',
    async (code) => {
      const { fetchImpl, calls } = transport({ twse: () => reply({ status: code }) })
      expectUnavailable(await load(fetchImpl), new RegExp(`\\(${code}\\)`, 'u'))
      expect(calls.twse).toBe(3)
    }
  )

  it('a legitimate empty catalog is a result, not a failure', async () => {
    const { fetchImpl } = transport({ twse: () => reply({ json: [] }) })
    expect(await load(fetchImpl)).toMatchObject({ ok: true, sources: { twseCatalogRows: [] } })
  })

  it('catalog is strict for every caller: non-array / invalid JSON → typed rejection', async () => {
    for (const twse of [
      () => reply({ json: { unexpected: true } }),
      () =>
        reply({
          json: () => {
            throw new SyntaxError('bad')
          },
        }),
    ]) {
      const { fetchImpl } = transport({ twse })
      await expect(
        fetchListedStocksCatalog({ fetchImpl, retryOptions: noWait })
      ).rejects.toMatchObject({
        name: 'ShapeMismatchError',
        reason: 'shape-mismatch',
        code: 'shape_mismatch',
        url: TWSE_CATALOG,
      })
    }
  })
})

// ---------- 3 · the batch: permanent wins, settle order never decides, cancellable ----------

describe('the source batch', () => {
  const deferred = () => {
    let resolve
    let reject
    const promise = new Promise((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }
  const schema = () =>
    new FinMindApiError('schema', { code: 'upstream_schema_error', status: null })
  const timeout = () => new DOMException('t', 'TimeoutError')

  it('permanent + transient: a contract failure in BOTH settle orders', async () => {
    for (const permanentFirst of [true, false]) {
      const a = deferred()
      const b = deferred()
      const call = loadSecurityMaster({
        queryFinMindDatasetImpl: (key) => (key === 'stockInfo' ? a.promise : b.promise),
        fetchListedStocksCatalogImpl: async () => [],
      })
      if (permanentFirst) {
        a.reject(schema())
        await Promise.resolve()
        b.reject(timeout())
      } else {
        b.reject(timeout())
        await Promise.resolve()
        a.reject(schema())
      }
      await expectContract(call, [{ source: 'TaiwanStockInfo', code: 'upstream_schema_error' }])
    }
  })

  it('a fulfilled malformed payload is seen even when another source rejected transiently', async () => {
    const call = loadSecurityMaster({
      queryFinMindDatasetImpl: async (key) => {
        if (key === 'stockInfo') throw timeout()
        return { unexpected: true }
      },
      fetchListedStocksCatalogImpl: async () => [],
    })
    await expectContract(call, [{ source: 'TaiwanStockInfoWithWarrant', code: 'no_rows' }])
  })

  it('two permanent failures are reported in source order, whatever order they settle in', async () => {
    const catalog = deferred()
    const call = loadSecurityMaster({
      queryFinMindDatasetImpl: async (key) => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        if (key === 'stockInfo') throw schema()
        return []
      },
      fetchListedStocksCatalogImpl: () => catalog.promise,
    })
    catalog.reject(Object.assign(new Error('shape'), { code: 'shape_mismatch' }))
    const error = await expectContract(call, [
      { source: 'TaiwanStockInfo', code: 'upstream_schema_error' },
      { source: 'twse listed catalog', code: 'shape_mismatch' },
    ])
    expect(error.cause).toMatchObject({ code: 'upstream_schema_error' })
  })

  it('cancel after a permanent failure was observed → the contract failure, without waiting for a source that ignores the signal', async () => {
    const controller = new AbortController()
    const call = loadSecurityMaster({
      queryFinMindDatasetImpl: async (key) => {
        if (key === 'stockInfo') throw schema()
        return []
      },
      fetchListedStocksCatalogImpl: () => new Promise(() => {}), // never settles, ignores the signal
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(new IoTimeoutError('envelope', 20)), 20)
    const started = Date.now()
    await expectContract(call, [{ source: 'TaiwanStockInfo', code: 'upstream_schema_error' }])
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('cancel with nothing permanent observed → unavailable (transient), also without waiting', async () => {
    const controller = new AbortController()
    const call = loadSecurityMaster({
      queryFinMindDatasetImpl: async () => [],
      fetchListedStocksCatalogImpl: () => new Promise(() => {}),
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(new IoTimeoutError('envelope', 20)), 20)
    expectUnavailable(await call, /aborted: \[hpi-runner\] envelope exceeded 20 ms/u)
  })

  it('a late rejection after the cancel is handled (no unhandled rejection), and an already-cancelled call fetches nothing', async () => {
    const late = deferred()
    const controller = new AbortController()
    const call = loadSecurityMaster({
      queryFinMindDatasetImpl: async () => [],
      fetchListedStocksCatalogImpl: () => late.promise,
      signal: controller.signal,
    })
    controller.abort()
    expectUnavailable(await call, /aborted/u)
    late.reject(new Error('late'))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const preAborted = new AbortController()
    preAborted.abort()
    const query = vi.fn(async () => [])
    const catalog = vi.fn(async () => [])
    expectUnavailable(
      await loadSecurityMaster({
        queryFinMindDatasetImpl: query,
        fetchListedStocksCatalogImpl: catalog,
        signal: preAborted.signal,
      }),
      /aborted before fetching/u
    )
    expect(query).not.toHaveBeenCalled()
    expect(catalog).not.toHaveBeenCalled()
  })
})

// ---------- 4 · cancellation vs retry, signal composition ----------

describe('caller cancellation stops the TWSE retries; a local timeout keeps the profile', () => {
  const catalogCall = (fetchImpl, signal, sleep = vi.fn(async () => {})) =>
    fetchListedStocksCatalog({
      fetchImpl,
      signal,
      retryOptions: { sleep, minSpacingMs: 0 },
    })

  it('caller abort during the fetch: one attempt, no backoff, the caller reason itself', async () => {
    const controller = new AbortController()
    const reason = new IoTimeoutError('envelope', 1)
    const { fetchImpl, calls } = transport({ twse: untilAborted })
    const sleep = vi.fn(async () => {})
    const call = catalogCall(fetchImpl, controller.signal, sleep)
    setTimeout(() => controller.abort(reason), 5)
    await expect(call).rejects.toBe(reason)
    expect(calls.twse).toBe(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it("caller abort with the default reason (an AbortError) during the fetch: the caller's own reason, not a local TimeoutError", async () => {
    const controller = new AbortController()
    const { fetchImpl, calls } = transport({ twse: untilAborted })
    const call = catalogCall(fetchImpl, controller.signal)
    setTimeout(() => controller.abort(), 5)
    const error = await call.catch((caught) => caught)
    expect(error).toBe(controller.signal.reason)
    expect(error).toMatchObject({ name: 'AbortError' })
    expect(calls.twse).toBe(1)
  })

  it('caller abort during the backoff wait: the wait ends, no next attempt', async () => {
    const controller = new AbortController()
    const { fetchImpl, calls } = transport({ twse: () => reply({ status: 503 }) })
    const sleep = vi.fn(() => {
      setTimeout(() => controller.abort(), 0)
      return new Promise(() => {}) // a backoff that would never end by itself
    })
    const call = catalogCall(fetchImpl, controller.signal, sleep)
    await expect(call).rejects.toMatchObject({ name: 'AbortError' })
    expect(calls.twse).toBe(1)
    expect(sleep).toHaveBeenCalledTimes(1)
  })

  it('a caller that already cancelled gets no attempt at all', async () => {
    const controller = new AbortController()
    controller.abort()
    const { fetchImpl, calls } = transport()
    await expect(catalogCall(fetchImpl, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(calls.twse).toBe(0)
  })

  it('local per-attempt timeouts with the caller still live: retried as before, the third attempt succeeds', async () => {
    const controller = new AbortController()
    let n = 0
    const { fetchImpl, calls } = transport({
      twse: (init) => {
        n += 1
        return n < 3 ? untilAborted(init) : reply({ json: CATALOG })
      },
    })
    const rows = await fetchListedStocksCatalog({
      fetchImpl,
      signal: controller.signal,
      timeoutMs: 5,
      retryOptions: noWait,
    })
    expect(rows.map((row) => row.code)).toEqual(['2330'])
    expect(calls.twse).toBe(3)
  })

  it('a cancel that lands while the spacing wait resolves: no attempt starts (Codex R8 F1)', async () => {
    const controller = new AbortController()
    const reason = new Error('caller cancel')
    const task = vi.fn(async () => 'done')
    const call = retryWithBackoff(task, { signal: controller.signal, minSpacingMs: 0 })
    queueMicrotask(() => controller.abort(reason))
    await expect(call).rejects.toBe(reason)
    expect(task).not.toHaveBeenCalled()
  })

  it('a cancel BEFORE the default backoff wait leaves no timer: the process exits at once (Codex R8 F2, observed from outside)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hpi-retry-exit-'))
    try {
      const retryUrl = pathToFileURL(path.resolve('api/_lib/retry-with-backoff.js')).href
      const child = path.join(dir, 'child.mjs')
      // the caller cancels inside onFailedAttempt — before the 5 s backoff is scheduled; the abort event has already
      // fired when the default sleep starts, so a listener-only cleanup would leave a 5 s ref'd timer behind
      writeFileSync(
        child,
        [
          `import { retryWithBackoff } from ${JSON.stringify(retryUrl)}`,
          'const controller = new AbortController()',
          "const reason = new Error('caller cancel')",
          'let attempts = 0',
          'const out = await retryWithBackoff(',
          "  async () => { attempts += 1; throw Object.assign(new Error('503'), { status: 503 }) },",
          '  { maxAttempts: 3, shouldRetry: () => true, resolveDelayMs: () => 5000, signal: controller.signal,',
          '    onFailedAttempt: () => controller.abort(reason) }',
          ").then(() => 'resolved', (error) => (error === reason ? 'caller-reason' : `other: ${error?.message}`))",
          'process.stdout.write(JSON.stringify({ attempts, out }))',
        ].join('\n')
      )
      const started = Date.now()
      const result = spawnSync(process.execPath, [child], { encoding: 'utf8', timeout: 20_000 })
      const elapsed = Date.now() - started
      expect(result.status).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({ attempts: 1, out: 'caller-reason' })
      // the bug keeps the child alive ≥ 5 s after its work is done; node start-up is well under 2.5 s
      expect(elapsed).toBeLessThan(2500)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a cancel AFTER the default backoff timer starts clears it: prompt natural process exit (Codex R10 M16)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hpi-retry-exit-'))
    try {
      const retryUrl = pathToFileURL(path.resolve('api/_lib/retry-with-backoff.js')).href
      const child = path.join(dir, 'child.mjs')
      // setImmediate cancels after defaultSleep has synchronously registered its 5 s timer; unlike the
      // pre-aborted case above, this one requires the abort handler to clear a timer that was actually created
      writeFileSync(
        child,
        [
          `import { retryWithBackoff } from ${JSON.stringify(retryUrl)}`,
          'const controller = new AbortController()',
          "const reason = new Error('caller cancel')",
          'let attempts = 0',
          'let backoffTimers = 0',
          'const realSetTimeout = globalThis.setTimeout',
          'globalThis.setTimeout = (callback, delay, ...args) => {',
          '  if (delay === 5000) backoffTimers += 1',
          '  return realSetTimeout(callback, delay, ...args)',
          '}',
          'const out = await retryWithBackoff(',
          "  async () => { attempts += 1; throw Object.assign(new Error('503'), { status: 503 }) },",
          '  { maxAttempts: 3, shouldRetry: () => true, resolveDelayMs: () => 5000, signal: controller.signal,',
          '    onFailedAttempt: () => setImmediate(() => controller.abort(reason)) }',
          ").then(() => 'resolved', (error) => (error === reason ? 'caller-reason' : `other: ${error?.message}`))",
          'process.stdout.write(JSON.stringify({ attempts, out, backoffTimers }))',
        ].join('\n')
      )
      const started = Date.now()
      const result = spawnSync(process.execPath, [child], { encoding: 'utf8', timeout: 20_000 })
      const elapsed = Date.now() - started
      expect(result.status).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({
        attempts: 1,
        out: 'caller-reason',
        backoffTimers: 1,
      })
      // the bug keeps the child alive ≥ 5 s after its work is done; node start-up is well under 2.5 s
      expect(elapsed).toBeLessThan(2500)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('FinMind: a caller that already cancelled spends no governor token and no fetch', async () => {
    const { governor } = await freshStack()
    const controller = new AbortController()
    const reason = new IoTimeoutError('envelope', 1)
    controller.abort(reason)
    const { fetchImpl, calls } = transport()
    const tokens = governor.getFinMindGovernorState().tokens
    await expect(
      governor.queryFinMindDataset('stockInfo', { fetchImpl, signal: controller.signal })
    ).rejects.toBe(reason)
    expect(calls.stockInfo).toBe(0)
    expect(governor.getFinMindGovernorState().tokens).toBeGreaterThanOrEqual(tokens)
  })
})

describe('signal composition', () => {
  it('anySignal and the by-hand fallback abort on the first input with its reason; an already-aborted input wins', () => {
    for (const compose of [(list) => anySignal(list), (list) => anySignalByHand(list)]) {
      const a = new AbortController()
      const b = new AbortController()
      const both = /** @type {AbortSignal} */ (compose([a.signal, b.signal]))
      b.abort('local')
      a.abort('caller')
      expect(both.aborted).toBe(true)
      expect(both.reason).toBe('local')
      const pre = new AbortController()
      pre.abort('pre')
      expect(compose([new AbortController().signal, pre.signal]).reason).toBe('pre')
    }
    expect(anySignal([null, undefined])).toBeNull()
    const only = new AbortController().signal
    expect(anySignal([null, only])).toBe(only)
  })

  it('without AbortSignal.any the governor still keeps its own timeout when a caller signal is passed', async () => {
    vi.stubGlobal(
      'AbortSignal',
      Object.assign(Object.create(AbortSignal), {
        timeout: AbortSignal.timeout.bind(AbortSignal),
        any: undefined,
      })
    )
    const { fetchImpl } = transport({ stockInfo: untilAborted })
    const error = await queryFinMindDataset('stockInfo', {
      fetchImpl,
      signal: new AbortController().signal,
      timeoutMs: 5,
    }).catch((e) => e)
    expect(error).toMatchObject({ name: 'TimeoutError' })
    expect(classifySourceFailure(error)).toBe('transient')
  })
})

describe('the production default: realSources → real certification → real master → real strict catalog', () => {
  it('a non-catalog 200 from TWSE reaches the master as a contract failure (the catalog parses strictly)', async () => {
    const { fetchImpl, calls } = transport({ twse: () => reply({ json: { unexpected: true } }) })
    vi.stubGlobal('fetch', fetchImpl)
    const call = realSources.certifyIdentities(
      { previousRows: [{ code: '2330' }], currentRows: null },
      { signal: new AbortController().signal }
    )
    await expectContract(call, [{ source: 'twse listed catalog', code: 'shape_mismatch' }])
    expect(calls).toMatchObject({ stockInfo: 1, warrants: 1, twse: 1 })
  })

  it('the caller signal reaches the catalog: a cancel ends its retry loop after one attempt', async () => {
    const { fetchImpl, calls } = transport({ twse: () => reply({ status: 503 }) })
    vi.stubGlobal('fetch', fetchImpl)
    const controller = new AbortController()
    const call = realSources.certifyIdentities(
      { previousRows: [{ code: '2330' }], currentRows: null },
      { signal: controller.signal }
    )
    setTimeout(() => controller.abort(new IoTimeoutError('envelope', 30)), 30)
    const started = Date.now()
    expect(await call).toMatchObject({ status: 'unavailable', reason: IDENTITY_SOURCE_UNAVAILABLE })
    // the production backoff is ≥ 1 s; the cancel ends it, so one attempt and well under a second
    expect(Date.now() - started).toBeLessThan(900)
    expect(calls.twse).toBe(1)
  })
})

// ---------- 5 · the deadline keeps an observed permanent failure only where the caller opts in ----------

describe('withDeadline · preservePermanentSourceContract (default off, opt-in AND the typed class)', () => {
  const contract = () =>
    new SecurityMasterContractError([{ source: 'TaiwanStockInfo', error: new Error('x') }])
  /** rejects with `error` only after the deadline has aborted the signal */
  const afterAbort = (error) => (signal) =>
    new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(error), { once: true })
    )

  it('the same contract error after the same deadline: IoTimeoutError by default, kept with the opt-in', async () => {
    const error = contract()
    await expect(withDeadline(afterAbort(error), { ms: 5, label: 'io' })).rejects.toBeInstanceOf(
      IoTimeoutError
    )
    await expect(
      withDeadline(afterAbort(error), {
        ms: 5,
        label: 'envelope',
        preservePermanentSourceContract: true,
      })
    ).rejects.toBe(error)
  })

  it('with the opt-in, any other rejection still becomes IoTimeoutError — a flag or a nested cause is not the class', async () => {
    for (const error of [
      Object.assign(new Error('econnreset'), { code: 'ECONNRESET' }),
      Object.assign(new Error('flagged'), {
        permanentSourceContract: true,
        name: 'SecurityMasterContractError',
      }),
      new Error('wrapper', { cause: contract() }),
    ]) {
      await expect(
        withDeadline(afterAbort(error), { ms: 5, preservePermanentSourceContract: true })
      ).rejects.toBeInstanceOf(IoTimeoutError)
    }
  })

  it('Codex R3 counter-example A: a permanent failure seen, a slow sibling waiting for the deadline → the contract error survives', async () => {
    const { fetchImpl } = transport({
      stockInfo: () => reply({ json: { status: 200, msg: 'success', data: {} } }),
      twse: untilAborted,
    })
    const run = (opts) =>
      withDeadline((signal) => loadSecurityMaster(masterDeps(fetchImpl, { signal })), {
        ms: 20,
        ...opts,
      })
    await expect(run({ preservePermanentSourceContract: true })).rejects.toBeInstanceOf(
      SecurityMasterContractError
    )
    await expect(run({})).rejects.toBeInstanceOf(IoTimeoutError)
  })
})

// ---------- 6 · both runner envelope stages, real store over an in-memory GCS ----------

describe('runner · catch-up and revision scan over the real master', () => {
  useIsolatedStore()
  const START = '2026-09-10T00:00:00.000Z'
  const noTimers = { setInterval: () => 0, clearInterval: () => {} }
  const runAt = (gcs, deps, targetDate, startedAt, extra = {}) =>
    runPortfolio({
      mode: 'shadow',
      pid: 'golden',
      targetDate,
      runId: store.runIdFrom(targetDate, startedAt),
      now: () => Date.parse(startedAt),
      storeOptions: storeOptionsFor(gcs),
      sources: deps,
      timers: noTimers,
      onProgress: () => {},
      ...extra,
    })
  /** golden sources whose identity gate is the real master on `fetchImpl` */
  const withRealIdentity = (sources, fetchImpl) => ({
    ...sources.deps,
    certifyIdentities: (input, { signal }) =>
      certifyHoldingsIdentities({ ...input, deps: masterDeps(fetchImpl, { signal }) }),
  })
  const observationKeys = (gcs) =>
    [...gcs.objects.keys()].filter((key) => key.includes('/observations/'))
  const SCHEMA = () =>
    transport({ stockInfo: () => reply({ json: { status: 200, msg: 'success', data: {} } }) })
  const OUTAGE = () => transport({ stockInfo: () => reply({ status: 503, text: 'down' }) })
  const NOT_CATALOG = () => transport({ twse: () => reply({ json: { unexpected: true } }) })

  it.each([
    ['FinMind schema drift', SCHEMA, 'upstream_schema_error'],
    ['TWSE non-catalog 200', NOT_CATALOG, 'shape_mismatch'],
  ])(
    'catch-up · %s → runner_bug (class 1), the cause in the detail, nothing written',
    async (_name, make, code) => {
      const gcs = createFakeGcs()
      const entry = await runAt(
        gcs,
        withRealIdentity(goldenSources(), make().fetchImpl),
        ECONOMIC_DATES[0],
        START
      )
      expect(entry).toMatchObject({ outcome: 'runner_bug', outcomeClass: 1, stage: 'catch_up' })
      expect(entry.detail).toContain(`security master: `)
      expect(entry.detail).toContain(code)
      expect(observationKeys(gcs)).toEqual([])
      // the pre-fix world wrote an `instrument_identity_uncertified` rejected record here (Codex R1, class 0)
      expect(JSON.stringify([...gcs.objects.values()])).not.toContain(
        'instrument_identity_uncertified'
      )
    }
  )

  /** the real governor's fetch rejects the way Node fetch does when undici fails underneath */
  const UNDICI = (code) =>
    transport({
      stockInfo: () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error(`undici ${code}`), { code }),
        })
      },
    })

  it.each(['ECONNREFUSED', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'])(
    'undici %s under fetch → storage_unavailable (class 2) at catch-up and at the revision scan',
    async (code) => {
      const fresh = createFakeGcs()
      const first = await runAt(
        fresh,
        withRealIdentity(goldenSources(), UNDICI(code).fetchImpl),
        ECONOMIC_DATES[0],
        START
      )
      expect(first).toMatchObject({
        outcome: 'storage_unavailable',
        outcomeClass: 2,
        stage: 'catch_up',
      })
      expect(observationKeys(fresh)).toEqual([])

      const gcs = createFakeGcs()
      const sources = goldenSources()
      expect((await runAt(gcs, sources.deps, ECONOMIC_DATES[0], START)).outcome).toBe('written')
      const scan = await runAt(
        gcs,
        withRealIdentity(sources, UNDICI(code).fetchImpl),
        ECONOMIC_DATES[1],
        '2026-09-11T00:00:00.000Z'
      )
      expect(scan).toMatchObject({
        outcome: 'storage_unavailable',
        outcomeClass: 2,
        stage: 'revision_scan',
      })
    }
  )

  it('catch-up · a FinMind outage (HTTP 503) → storage_unavailable (class 2) with a storage_error row', async () => {
    const gcs = createFakeGcs()
    const entry = await runAt(
      gcs,
      withRealIdentity(goldenSources(), OUTAGE().fetchImpl),
      ECONOMIC_DATES[0],
      START
    )
    expect(entry).toMatchObject({
      outcome: 'storage_unavailable',
      outcomeClass: 2,
      stage: 'catch_up',
    })
    expect(entry.dates.map((row) => row.stage)).toEqual(['storage_error'])
  })

  it('revision scan · the same pair on an existing head: runner_bug (1) vs storage_unavailable (2), stage revision_scan', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    expect((await runAt(gcs, sources.deps, ECONOMIC_DATES[0], START)).outcome).toBe('written')
    expect(
      (await runAt(gcs, sources.deps, ECONOMIC_DATES[2], '2026-09-11T00:00:00.000Z')).outcome
    ).toBe('written')
    const before = observationKeys(gcs)
    const bug = await runAt(
      gcs,
      withRealIdentity(sources, SCHEMA().fetchImpl),
      ECONOMIC_DATES[3],
      '2026-09-12T00:00:00.000Z'
    )
    expect(bug).toMatchObject({
      outcome: 'runner_bug',
      outcomeClass: 1,
      stage: 'revision_scan',
      dates: [],
    })
    expect(bug.detail).toContain('upstream_schema_error')
    const outage = await runAt(
      gcs,
      withRealIdentity(sources, OUTAGE().fetchImpl),
      ECONOMIC_DATES[3],
      '2026-09-12T01:00:00.000Z'
    )
    expect(outage).toMatchObject({
      outcome: 'storage_unavailable',
      outcomeClass: 2,
      stage: 'revision_scan',
    })
    expect(observationKeys(gcs)).toEqual(before)
  })

  it('the envelope deadline: an observed permanent failure stays runner_bug; with nothing permanent it is storage_unavailable', async () => {
    const slowCatalog = (stockInfo) => transport({ stockInfo, twse: () => new Promise(() => {}) }) // the catalog ignores every signal
    const bug = await runAt(
      createFakeGcs(),
      withRealIdentity(
        goldenSources(),
        slowCatalog(() => reply({ json: { status: 200, msg: 'success', data: {} } })).fetchImpl
      ),
      ECONOMIC_DATES[0],
      START,
      { ioTimeoutMs: 50 }
    )
    expect(bug).toMatchObject({ outcome: 'runner_bug', outcomeClass: 1 })
    expect(bug.detail).toContain('upstream_schema_error')
    const outage = await runAt(
      createFakeGcs(),
      withRealIdentity(goldenSources(), slowCatalog(() => finmindRows(STOCK_INFO)).fetchImpl),
      ECONOMIC_DATES[0],
      START,
      { ioTimeoutMs: 50 }
    )
    expect(outage).toMatchObject({ outcome: 'storage_unavailable', outcomeClass: 2 })
  })
})

// ---------- 7 · the journal line: real worker terminal → real supervisor → stdout ----------

describe('journal · the run terminal carries the representative reason', () => {
  const entry = (portfolioId, outcome, outcomeClass, detail) => ({
    portfolioId,
    outcome,
    outcomeClass,
    detail,
  })

  it('the representative is max class, then the outcome order; the reason is that outcome AND class, first pid with one', () => {
    // first ok, second bug, third transient: max class 2 → storage_unavailable is the representative
    expect(
      runTerminalDetail([
        entry('a', 'written', 0, null),
        entry('b', 'runner_bug', 1, 'envelope: security master: x'),
        entry('c', 'storage_unavailable', 2, 'identity source: 503'),
      ])
    ).toBe('c: identity source: 503')
    // a tie at the representative: the first portfolioId that recorded a reason, never input order
    expect(
      runTerminalDetail([
        entry('z', 'runner_bug', 1, 'later'),
        entry('m', 'runner_bug', 1, null),
        entry('k', 'runner_bug', 1, 'first'),
      ])
    ).toBe('k: first')
    // all clean: null
    expect(runTerminalDetail([entry('a', 'written', 0, 'completed_by_another_run')])).toBeNull()
    // cleanup-only failure (a written portfolio raised to class 2 by its repair) without a reason: not borrowed
    expect(
      runTerminalDetail([
        entry('a', 'written', 2, null),
        entry('b', 'runner_bug', 1, 'a different outcome'),
      ])
    ).toBeNull()
    // the representative's own outcome recorded no reason: another outcome at the same class is not borrowed
    expect(
      runTerminalDetail([
        entry('a', 'storage_unavailable', 2, null),
        entry('b', 'written', 2, 'completed_by_another_run'),
      ])
    ).toBeNull()
    expect(runTerminalDetail([])).toBeNull()
    expect(runTerminalDetail([entry('a', 'runner_bug', 1, 'x'.repeat(900))])).toHaveLength(500)
  })

  useIsolatedStore()
  /**
   * The real supervisor with an in-process "fork": the worker side is the real `runWorker` over the real runner and
   * the real store (in-memory GCS). IPC is two event emitters carrying JSON clones (the supervisor forks with
   * `serialization: 'json'`) delivered on a later tick; not modelled: real process.send flush, the stdout callback,
   * watchdogs, OS signals, natural process exit. The journal line is read from the supervisor's injectable
   * `writeLine` sink.
   */
  async function supervise({
    sources,
    targetDate = ECONOMIC_DATES[0],
    nowIso = '2026-06-02T08:00:00.000Z',
  }) {
    const gcs = createFakeGcs()
    const lines = []
    const logs = []
    const fork = (_file, args) => {
      const child = /** @type {any} */ (new EventEmitter())
      const workerSide = new EventEmitter()
      child.connected = true
      child.stdout = null
      const clone = (value) => JSON.parse(JSON.stringify(value))
      child.send = (message, callback) => {
        const copy = clone(message)
        setImmediate(() => {
          workerSide.emit('message', copy)
          if (callback) callback(null)
        })
        return true
      }
      child.kill = (signal) => {
        workerSide.emit(signal)
        return true
      }
      runWorker({
        argv: args,
        signals: workerSide,
        send: (frame) =>
          new Promise((resolve) => {
            const copy = clone(frame)
            setImmediate(() => {
              child.emit('message', copy)
              resolve(undefined)
            })
          }),
        deps: {
          acquireAuthorization: async () => true,
          enumerate: async () => ['golden'],
          resolvePolicyId: resolvePolicyIdImpl,
          storeOptions: storeOptionsFor(gcs),
          sources,
          notifyAlert: async () => ({ ok: true }),
        },
        now: () => new Date(nowIso),
        onLog: (line) => logs.push(line),
      }).then((code) => {
        child.connected = false
        child.emit('exit', code, null)
        child.emit('close', code, null)
      })
      return child
    }
    const exitCode = await runSupervisor({
      argv: ['--mode', 'shadow', '--target-date', targetDate, '--portfolio', 'golden'],
      now: () => Date.parse(nowIso),
      fork,
      workerPath: '/in-process/worker.js',
      signals: new EventEmitter(),
      writeLine: async (line) => {
        lines.push(JSON.parse(line))
      },
      log: (line) => logs.push(line),
      resolvePolicyId: resolvePolicyIdImpl,
    })
    return { exitCode, lines, logs }
  }

  it('a permanent source failure: exit 1, one journal line runner_bug/1 whose detail names the portfolio and the cause', async () => {
    const sources = {
      ...goldenSources().deps,
      certifyIdentities: (input, { signal }) =>
        certifyHoldingsIdentities({
          ...input,
          deps: masterDeps(
            transport({
              stockInfo: () => reply({ json: { status: 200, msg: 'success', data: {} } }),
            }).fetchImpl,
            { signal }
          ),
        }),
    }
    const { exitCode, lines } = await supervise({ sources })
    expect(exitCode).toBe(1)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ stage: 'run', outcome: 'runner_bug', exitCode: 1 })
    expect(lines[0].detail).toMatch(
      /^golden: \[hpi-runner\] runner bug: envelope 2026-06-01: security master: TaiwanStockInfo: upstream_schema_error: /u
    )
    expect(lines[0].portfolios[0]).toMatchObject({
      portfolioId: 'golden',
      outcome: 'runner_bug',
      outcomeClass: 1,
    })
  })

  it('a source outage: exit 2, storage_unavailable/2 with the outage as the detail', async () => {
    const sources = {
      ...goldenSources().deps,
      certifyIdentities: (input, { signal }) =>
        certifyHoldingsIdentities({
          ...input,
          deps: masterDeps(
            transport({ warrants: () => reply({ status: 503, text: 'down' }) }).fetchImpl,
            { signal }
          ),
        }),
    }
    const { exitCode, lines } = await supervise({ sources })
    expect(exitCode).toBe(2)
    expect(lines[0]).toMatchObject({ stage: 'run', outcome: 'storage_unavailable', exitCode: 2 })
    expect(lines[0].detail).toMatch(
      /^golden: \[hpi-runner\] envelope source unavailable: identity source: TaiwanStockInfoWithWarrant: FinMind TaiwanStockInfoWithWarrant failed \(503\)/u
    )
  })

  it('an undici transport failure under fetch: exit 2, storage_unavailable/2 (Codex R8 (c))', async () => {
    const sources = {
      ...goldenSources().deps,
      certifyIdentities: (input, { signal }) =>
        certifyHoldingsIdentities({
          ...input,
          deps: masterDeps(
            transport({
              warrants: () => {
                throw new TypeError('fetch failed', {
                  cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
                })
              },
            }).fetchImpl,
            { signal }
          ),
        }),
    }
    const { exitCode, lines } = await supervise({ sources })
    expect(exitCode).toBe(2)
    expect(lines[0]).toMatchObject({ stage: 'run', outcome: 'storage_unavailable', exitCode: 2 })
    expect(lines[0].detail).toMatch(/TaiwanStockInfoWithWarrant: fetch failed/u)
  })

  it('a clean run: exit 0 and detail null', async () => {
    const { exitCode, lines } = await supervise({ sources: goldenSources().deps })
    expect(exitCode).toBe(0)
    expect(lines[0]).toMatchObject({ stage: 'run', outcome: 'written', exitCode: 0, detail: null })
  })
})
