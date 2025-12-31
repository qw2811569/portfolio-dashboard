// @ts-check

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createGcsMock } from '../api/_lib/helpers/gcs-mock.js'

// Sealed close writes need an effective gcs primary (#1119 F1); the natural-Node witness seals into this.
const gcsFake = vi.hoisted(() => ({ current: /** @type {any} */ (null) }))
vi.mock('../../api/_lib/gcs-storage.js', async (importOriginal) => {
  const { switchableGcsStorageModule } = await import('../api/_lib/helpers/gcs-mock.js')
  return switchableGcsStorageModule(await importOriginal(), gcsFake)
})
import {
  buildClosePricePayload,
  collectClosePrices,
  runPythonCollector,
} from '../../api/cron/collect-close.js'
import closePriceHandler from '../../api/close-price.js'
import {
  readClosePricesWithHash,
  writeClosePricesCreateOnly,
} from '../../api/_lib/close-price-store.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const collectorPath = path.join(repoRoot, 'scripts/shioaji/collect_close.py')

function execCollector(args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      options.python || 'python3',
      [collectorPath, ...args],
      {
        cwd: repoRoot,
        env: options.env || process.env,
        encoding: 'utf8',
        timeout: 20_000,
      },
      (error, stdout = '', stderr = '') => {
        resolve({
          exitCode: typeof error?.code === 'number' ? error.code : error ? 1 : 0,
          stdout,
          stderr,
          error,
        })
      }
    )
  })
}

async function writeFakeShioajiModule(root) {
  await writeFile(
    path.join(root, 'shioaji.py'),
    `
import json
import os
import datetime as dt
import time

def _native_stdout(message):
    os.write(1, (message + "\\n").encode("utf-8"))

_native_stdout("Response Code: 0 | Event Code: 0 | Info: import Session up")

def _log(event):
    path = os.environ.get("SHIOAJI_FAKE_LOG")
    if path:
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(event, sort_keys=True) + "\\n")

class Contract:
    def __init__(self, code, exchange):
        self.code = code
        self.name = "Fake " + code
        self.exchange = exchange

class Group:
    def __init__(self, exchange):
        self.exchange = exchange

    def get(self, code):
        code = str(code)
        if self.exchange == "TSE" and code.startswith("7"):
            return None
        if self.exchange == "OTC" and not code.startswith("7"):
            return None
        return Contract(code, self.exchange)

class Stocks:
    TSE = Group("TSE")
    OTC = Group("OTC")

class Contracts:
    Stocks = Stocks()

class Kbars:
    def __init__(self, code):
        modes = {
            "date-object": dt.date(2026, 6, 18),
            "date-only": "2026-06-18",
            "intraday": "2026-06-18 10:00:00",
            "datetime": dt.datetime(2026, 6, 18, 13, 30),
            "unsupported": "not-a-timestamp",
            "minute": "2026-06-18 13:30",
        }
        self.ts = ["2026-06-17 13:30:00", modes.get(os.environ.get("SHIOAJI_FAKE_TIME"), "2026-06-18 13:30:00")]
        # 705200 simulates a warrant/index with no usable Close — drives the real
        # "kbars returned no Close values" path so reason classification is tested.
        if code == "705200":
            self.Close = []
        else:
            self.Close = [1.0, float(int(code[-3:]) or 1)]

class Shioaji:
    def __init__(self, simulation=False):
        self.simulation = simulation
        self.Contracts = Contracts()

    def login(self, **kwargs):
        _native_stdout("Response Code: 0 | Event Code: 0 | Info: login Session up")
        _log({
            "event": "login",
            "fetch_contract": kwargs.get("fetch_contract"),
            "subscribe_trade": kwargs.get("subscribe_trade"),
            "has_cert": "ca_path" in kwargs or "cert_path" in kwargs,
        })
        if kwargs.get("subscribe_trade") is not False:
            raise RuntimeError("subscribe_trade must be false")

    def kbars(self, contract, start, end, timeout):
        _native_stdout("Response Code: 200 | Event Code: 16 | Info: kbars")
        _log({
            "event": "kbars",
            "callStartedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
            "code": contract.code,
            "exchange": contract.exchange,
            "start": start,
            "end": end,
            "timeout": timeout,
        })
        if contract.code == "9999":
            suffix = os.environ.get("SHIOAJI_FAKE_ERROR_SUFFIX", "")
            message = "missing fake kbars"
            if suffix:
                message += " " + suffix
            raise RuntimeError(message)
        result = Kbars(contract.code)
        time.sleep(float(os.environ.get("SHIOAJI_FAKE_DELAY", "0")))
        _log({"event": "kbars-return", "callFinishedAt": dt.datetime.now(dt.timezone.utc).isoformat()})
        return result

    def logout(self):
        _native_stdout("Response Code: 0 | Event Code: 0 | Info: logout Session down")
        _log({"event": "logout"})
`,
    'utf8'
  )
}

describe('scripts/shioaji/collect_close.py', () => {
  let tmpDir = ''
  let envFile = ''
  let logFile = ''

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'shioaji-collector-test-'))
    envFile = path.join(tmpDir, '.env.local')
    logFile = path.join(tmpDir, 'fake-log.jsonl')
    await writeFakeShioajiModule(tmpDir)
    await writeFile(
      envFile,
      [
        'SHIOAJI_READONLY=true',
        'SHIOAJI_ALLOW_ORDER=false',
        'SHIOAJI_API_KEY=SENTINEL_ALPHA_1234',
        'SHIOAJI_SECRET_KEY=SENTINEL_BRAVO_1234',
        'SHIOAJI_CERT_PASSWORD=SENTINEL_CHARLIE_1234',
      ].join('\n'),
      'utf8'
    )
  })

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  function env(overrides = {}) {
    return {
      ...process.env,
      PYTHONPATH: tmpDir,
      SHIOAJI_FAKE_LOG: logFile,
      ...overrides,
    }
  }

  it('real Python flag-off payload matches base fake SDK golden bytes', async () => {
    const saved = { ...process.env }
    try {
      delete process.env.CLOSE_PRICE_EVIDENCE_WRITE
      const input = JSON.parse(
        await readFile(
          path.join(repoRoot, 'tests/fixtures/close-price/s3-base-c937aafb-input.json'),
          'utf8'
        )
      )
      input.merged = await runPythonCollector(['1503', '2308'], {
        script: collectorPath,
        envFile,
        env: env(),
      })
      expect(input.merged.prices['1503'].observation.rawTimestampIdentity).toEqual({
        kind: 'string',
        value: '2026-06-18 13:30:00',
      })
      const expected = await readFile(
        path.join(repoRoot, 'tests/fixtures/close-price/s3-base-c937aafb.golden'),
        'utf8'
      )
      expect(JSON.stringify(buildClosePricePayload(input))).toBe(expected)
    } finally {
      process.env = saved
    }
  })

  it.each([undefined, '0', '1'])(
    'real Python -> natural Node -> store (in-memory GCS) -> API with write flag %s',
    async (flag) => {
      const saved = { ...process.env }
      try {
        process.env.CLOSE_PRICE_DATA_DIR = path.join(tmpDir, 'store')
        process.env.STORAGE_PRIMARY_CLOSE_PRICE = 'gcs'
        process.env.GCS_BUCKET_PRIVATE = 'unit-test-private'
        gcsFake.current = createGcsMock()
        if (flag === undefined) delete process.env.CLOSE_PRICE_EVIDENCE_WRITE
        else process.env.CLOSE_PRICE_EVIDENCE_WRITE = flag
        const summary = await collectClosePrices({
          now: new Date('2026-06-18T22:00:00+08:00'),
          trackedResult: {
            source: 'legacy-global-blob',
            trackedStocks: [{ code: '1503', name: 'Fake', type: '股票' }],
          },
          loadActivePortfolioIdsImpl: async () => [],
          readEvidenceImpl: async () => null,
          runCollector: (codes) =>
            runPythonCollector(codes, { script: collectorPath, envFile, env: env() }),
          writeSnapshotCreateOnly: writeClosePricesCreateOnly,
          pruneSnapshots: async () => [],
          logger: { info() {}, warn() {} },
        })
        expect(summary.close.outcome).toBe('sealed')
        const stored = await readClosePricesWithHash('2026-06-18')
        expect(stored.sourceRecordHash).toBe(summary.close.sourceRecordHash)
        expect(stored.payload.prices['1503']).toEqual({
          close: 503,
          ts: '2026-06-18T13:30:00+08:00',
          exchange: 'TSE',
          previousClose: 1,
        })
        const proof = stored.payload.meta.closeEvidence?.rows['1503']
        if (flag === '1') {
          expect(proof.observation.rawTimestampIdentity).toEqual({
            kind: 'string',
            value: '2026-06-18 13:30:00',
          })
          expect(proof.certification.status).toBe('unverified')
          expect(Date.parse(proof.observation.requestFinishedAt)).toBeGreaterThanOrEqual(
            Date.parse(proof.observation.requestStartedAt)
          )
        } else {
          expect(Object.hasOwn(stored.payload.meta, 'closeEvidence')).toBe(false)
        }
        // Turn the writer off before reading even the S4 store: reader is always enabled.
        delete process.env.CLOSE_PRICE_EVIDENCE_WRITE
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-06-18T22:05:00+08:00'))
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
            return this
          },
        }
        // Drop any local copy so the API can only be served by the remote bucket.
        await rm(path.join(tmpDir, 'store'), { recursive: true, force: true })
        await closePriceHandler({ method: 'GET', headers: { host: 'localhost:3002' } }, res)
        expect(res.statusCode).toBe(200)
        expect(res.payload.storage).toMatchObject({ source: 'remote', degraded: false })
        expect(res.payload.asOf).toBe('2026-06-18')
        expect(res.payload.prices['1503']).toEqual({ close: 503, previousClose: 1 })
        expect(res.payload.evidence.rows['1503'].proof).toEqual(proof ?? null)
        expect(res.payload.evidence.rows['1503'].eligibility.status).toBe('unverified')
        if (flag !== '1')
          expect(res.payload.evidence.rows['1503'].eligibility.reason).toBe('EVIDENCE_MISSING')
      } finally {
        vi.useRealTimers()
        process.env = saved
        gcsFake.current = null
      }
    }
  )

  it.each([
    ['date-object', 'date', 'date', '2026-06-18'],
    ['date-only', 'string', 'date', '2026-06-18'],
    ['intraday', 'string', 'second', '2026-06-18 10:00:00'],
    ['datetime', 'datetime', 'second', '2026-06-18T13:30:00'],
    ['minute', 'string', 'unknown', '2026-06-18 13:30'],
  ])(
    'real binary retains raw %s and actual acquisition separately',
    async (mode, kind, precision, raw) => {
      const result = await execCollector(['--env-file', envFile, '--codes', '1503'], {
        env: env({ SHIOAJI_FAKE_TIME: mode, SHIOAJI_FAKE_DELAY: '0.02' }),
      })
      expect(result.exitCode).toBe(0)
      const obs = JSON.parse(result.stdout).prices['1503'].observation
      expect(obs.rawTimestampIdentity).toEqual({ kind, value: raw })
      expect(obs.timestampPrecision).toBe(precision)
      expect(obs.requestedTo).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      const calls = (await readFile(logFile, 'utf8')).trim().split('\n').map(JSON.parse)
      const entered = calls.find((call) => call.event === 'kbars')
      const returned = calls.find((call) => call.event === 'kbars-return')
      expect(Date.parse(obs.requestStartedAt)).toBeLessThanOrEqual(
        Date.parse(entered.callStartedAt)
      )
      expect(Date.parse(obs.requestFinishedAt)).toBeGreaterThanOrEqual(
        Date.parse(returned.callFinishedAt)
      )
      expect(obs.requestedFrom).toBe(calls.find((call) => call.event === 'kbars').start)
      expect(obs.requestedTo).toBe(calls.find((call) => call.event === 'kbars').end)
      expect(Date.parse(obs.requestFinishedAt)).toBeGreaterThanOrEqual(
        Date.parse(obs.requestStartedAt)
      )
      expect(obs.normalizedTimestamp).toBe(
        mode === 'intraday' ? '2026-06-18T10:00:00+08:00' : '2026-06-18T13:30:00+08:00'
      )
    }
  )
  it('unsupported last timestamp keeps legacy previous valid row, not fake finality', async () => {
    const result = await execCollector(['--env-file', envFile, '--codes', '1503'], {
      env: env({ SHIOAJI_FAKE_TIME: 'unsupported' }),
    })
    const row = JSON.parse(result.stdout).prices['1503']
    expect(row.ts).toBe('2026-06-17T13:30:00+08:00')
    expect(row.observation.rawTimestampIdentity.value).toBe('2026-06-17 13:30:00')
  })

  it('hard-fails before login when read-only guard is not exact', async () => {
    await writeFile(
      envFile,
      [
        'SHIOAJI_READONLY=false',
        'SHIOAJI_ALLOW_ORDER=false',
        'SHIOAJI_API_KEY=SENTINEL_ALPHA_1234',
        'SHIOAJI_SECRET_KEY=SENTINEL_BRAVO_1234',
      ].join('\n'),
      'utf8'
    )

    const result = await execCollector(['--env-file', envFile, '--codes', '1503'], { env: env() })
    const payload = JSON.parse(result.stdout)

    expect(result.exitCode).toBe(2)
    expect(payload.errors[0]).toMatchObject({ stage: 'readonly_guard' })
    expect(`${result.stdout}\n${result.stderr}`).not.toContain('SENTINEL_ALPHA_1234')
    await expect(readFile(logFile, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('redacts broker cert-password and account-like values in JSON errors', async () => {
    const result = await execCollector(['--env-file', envFile, '--codes', '9999'], {
      env: env({
        SHIOAJI_CERT_PASSWORD: 'SENTINEL_DELTA_1234',
        SHIOAJI_ACCOUNT: 'SENTINEL_ECHO_1234',
        SHIOAJI_PERSON_ID: 'SENTINEL_FOXTROT_1234',
        SHIOAJI_ID_NO: 'SENTINEL_GOLF_1234',
        SHIOAJI_FAKE_ERROR_SUFFIX: [
          'SENTINEL_DELTA_1234',
          'SENTINEL_ECHO_1234',
          'SENTINEL_FOXTROT_1234',
          'SENTINEL_GOLF_1234',
        ].join(' '),
      }),
    })
    const payload = JSON.parse(result.stdout)
    const serialized = JSON.stringify(payload)

    expect(result.exitCode).toBe(0)
    expect(serialized).toContain('[REDACTED:SHIOAJI_CERT_PASSWORD]')
    expect(serialized).toContain('[REDACTED:SHIOAJI_ACCOUNT]')
    expect(serialized).toContain('[REDACTED:SHIOAJI_PERSON_ID]')
    expect(serialized).toContain('[REDACTED:SHIOAJI_ID_NO]')
    for (const sentinel of [
      'SENTINEL_DELTA_1234',
      'SENTINEL_ECHO_1234',
      'SENTINEL_FOXTROT_1234',
      'SENTINEL_GOLF_1234',
    ]) {
      expect(`${result.stdout}\n${result.stderr}`).not.toContain(sentinel)
    }
  })

  it('emits the expected JSON shape and never activates cert/order paths', async () => {
    const result = await execCollector(
      ['--env-file', envFile, '--codes', '1503,2308,702157,9999'],
      { env: env() }
    )
    const payload = JSON.parse(result.stdout)
    const log = (await readFile(logFile, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))

    expect(result.exitCode).toBe(0)
    expect(payload).toMatchObject({
      date: '2026-06-18',
      asOf: '2026-06-18T13:30:00+08:00',
      prices: {
        1503: { close: 503, ts: '2026-06-18T13:30:00+08:00', exchange: 'TSE' },
        2308: { close: 308, ts: '2026-06-18T13:30:00+08:00', exchange: 'TSE' },
        702157: { close: 157, ts: '2026-06-18T13:30:00+08:00', exchange: 'OTC' },
      },
    })
    // Unrecognized per-symbol failures are classified reason='error' (transient).
    expect(payload.errors).toEqual([
      { code: '9999', message: 'missing fake kbars', stage: 'kbars', reason: 'error' },
    ])
    expect(log.find((entry) => entry.event === 'login')).toMatchObject({
      fetch_contract: true,
      subscribe_trade: false,
      has_cert: false,
    })
    expect(log.filter((entry) => entry.event === 'logout')).toHaveLength(1)
  })

  it('classifies a real "no Close values" kbars failure as reason=no_data', async () => {
    const result = await execCollector(['--env-file', envFile, '--codes', '1503,705200'], {
      env: env(),
    })
    const payload = JSON.parse(result.stdout)

    expect(result.exitCode).toBe(0)
    expect(payload.prices['1503'].close).toBe(503)
    expect(payload.prices['705200']).toBeUndefined()
    expect(payload.errors).toEqual([
      expect.objectContaining({ code: '705200', stage: 'kbars', reason: 'no_data' }),
    ])
  })

  it('keeps OS-level Shioaji stdout noise out of final stdout', async () => {
    const result = await execCollector(['--env-file', envFile, '--codes', '1503'], {
      env: env(),
    })
    const payload = JSON.parse(result.stdout)

    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim().split(/\r?\n/)).toHaveLength(1)
    expect(result.stdout).not.toContain('Response Code')
    expect(result.stderr).toContain('Response Code: 0')
    expect(result.stderr).toContain('Response Code: 200')
    expect(payload.prices['1503'].close).toBe(503)
  })

  it('chunks more than 200 codes without exceeding the Shioaji batch ceiling', async () => {
    const source = `
import importlib.util
import json
spec = importlib.util.spec_from_file_location("collect_close", ${JSON.stringify(collectorPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
print(json.dumps([len(chunk) for chunk in module.chunk_codes([str(i) for i in range(405)], 200)]))
`
    const result = await new Promise((resolve) => {
      execFile(
        'python3',
        ['-c', source],
        { encoding: 'utf8' },
        (error, stdout = '', stderr = '') => {
          resolve({ error, stdout, stderr })
        }
      )
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.stdout)).toEqual([200, 200, 5])
  })

  it('normalizes Shioaji numeric kbar timestamps as Taipei wall-clock', async () => {
    const source = `
import importlib.util
spec = importlib.util.spec_from_file_location("collect_close", ${JSON.stringify(collectorPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
print(module.normalize_timestamp(1781789400000000000))
`
    const result = await new Promise((resolve) => {
      execFile(
        'python3',
        ['-c', source],
        { encoding: 'utf8' },
        (error, stdout = '', stderr = '') => {
          resolve({ error, stdout, stderr })
        }
      )
    })
    expect(result.error).toBeNull()
    expect(result.stdout.trim()).toBe('2026-06-18T13:30:00+08:00')
  })
})
