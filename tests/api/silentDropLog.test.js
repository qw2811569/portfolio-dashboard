import { mkdtemp, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  appendSilentDropLog,
  getSilentDropLogKey,
  normalizeSilentDropEntry,
  recordSilentDrop,
  redactEndpoint,
  redactSensitive,
} from '../../api/_lib/silentDropLog.js'

const originalCwd = process.cwd()

function localLogPath(root, key) {
  return path.join(root, 'data', key.replace(/\//g, '__'))
}

function localStoreOptions(options = {}) {
  return {
    storagePolicyOverride: {
      primary: 'local',
      shadowRead: false,
      shadowWrite: false,
    },
    getImpl: vi.fn().mockResolvedValue(null),
    putImpl: vi.fn().mockResolvedValue(undefined),
    ...options,
  }
}

describe('api/_lib/silentDropLog', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    process.chdir(originalCwd)
    vi.restoreAllMocks()
  })

  it('writes entry on silent fetch failure', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'silent-drop-log-'))
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
    const logger = { warn: vi.fn() }
    const now = new Date('2026-05-16T03:00:00.000Z')

    const result = await recordSilentDrop(
      {
        context: 'finmind-governor.queryFinMindDataset',
        reason: 'fetch-failed',
        code: '2330',
        dataset: 'TaiwanStockPER',
        error: new Error('upstream timeout'),
      },
      localStoreOptions({ now, logger })
    )

    expect(result.key).toBe('silent-drop-log/2026-05/2026-05-16.json')
    expect(logger.warn).toHaveBeenCalledWith(
      '[silent-drop]',
      expect.objectContaining({
        context: 'finmind-governor.queryFinMindDataset',
        reason: 'fetch-failed',
        code: '2330',
        dataset: 'TaiwanStockPER',
      })
    )

    const payload = JSON.parse(await readFile(localLogPath(tempDir, result.key), 'utf8'))
    expect(payload.entries).toHaveLength(1)
    expect(payload.entries[0]).toMatchObject({
      context: 'finmind-governor.queryFinMindDataset',
      code: '2330',
      dataset: 'TaiwanStockPER',
      error: 'upstream timeout',
    })
  })

  it('groups entries by month', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'silent-drop-month-'))
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
    const logger = { warn: vi.fn() }

    const may = await appendSilentDropLog(
      { context: 'may', reason: 'fetch-failed', error: 'may failed' },
      localStoreOptions({ now: new Date('2026-05-31T12:00:00.000Z'), logger })
    )
    const june = await appendSilentDropLog(
      { context: 'june', reason: 'fetch-failed', error: 'june failed' },
      localStoreOptions({ now: new Date('2026-06-01T01:00:00.000Z'), logger })
    )

    expect(may.key).toBe(getSilentDropLogKey(new Date('2026-05-31T12:00:00.000Z')))
    expect(june.key).toBe(getSilentDropLogKey(new Date('2026-06-01T01:00:00.000Z')))
    expect(may.key).toBe('silent-drop-log/2026-05/2026-05-31.json')
    expect(june.key).toBe('silent-drop-log/2026-06/2026-06-01.json')

    const mayPayload = JSON.parse(await readFile(localLogPath(tempDir, may.key), 'utf8'))
    const junePayload = JSON.parse(await readFile(localLogPath(tempDir, june.key), 'utf8'))
    expect(mayPayload.month).toBe('2026-05')
    expect(junePayload.month).toBe('2026-06')
  })

  it('redacts sensitive values from stored error messages and stacks', () => {
    const tokenError = new Error('GET https://x.com/y?token=secret-private&sig=xyz failed')
    const tokenEntry = normalizeSilentDropEntry(
      { context: 'fetch', reason: 'failed', error: tokenError },
      { now: new Date('2026-05-16T03:00:00.000Z') }
    )
    expect(tokenEntry.error).toContain('token=[redacted]')
    expect(tokenEntry.error).toContain('sig=[redacted]')
    expect(tokenEntry.error).not.toContain('secret-private')
    expect(tokenEntry.error).not.toContain('sig=xyz')

    const authError = new Error('authorization failed')
    authError.stack =
      'Error: authorization failed\nAuthorization: Bearer sk-live-secret\n    at run (/Users/chenkuichen/app/test/api/_lib/silentDropLog.js:1:1)'
    const authEntry = normalizeSilentDropEntry(
      { context: 'fetch', reason: 'failed', error: authError },
      { now: new Date('2026-05-16T03:00:00.000Z') }
    )
    expect(authEntry.stack).toContain('Authorization: Bearer [redacted]')
    expect(authEntry.stack).toContain('/Users/[redacted]/...')
    expect(authEntry.stack).not.toContain('sk-live-secret')
    expect(authEntry.stack).not.toContain('/Users/chenkuichen/app')
  })

  it('persists extended source/status/endpoint/timing fields and supports quiet mode', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'silent-drop-extended-'))
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
    const logger = { warn: vi.fn() }
    const now = new Date('2026-05-16T03:00:00.000Z')

    const result = await recordSilentDrop(
      {
        context: 'twse-market-data.fetchTwseArray',
        source: 'twse',
        reason: '5xx',
        status: 503,
        endpoint:
          'https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL?response=json&token=secret-private&X-Amz-Signature=abcdef',
        method: 'get',
        attempts: 3,
        durationMs: 1234.4,
        timeoutMs: 8000,
        dataset: 'twse-stock-day-all',
        error: new Error('upstream failed token=secret-private'),
      },
      localStoreOptions({ now, logger, quiet: true })
    )

    expect(logger.warn).not.toHaveBeenCalled()
    const payload = JSON.parse(await readFile(localLogPath(tempDir, result.key), 'utf8'))
    expect(payload.entries[0]).toMatchObject({
      context: 'twse-market-data.fetchTwseArray',
      source: 'twse',
      reason: '5xx',
      status: 503,
      endpoint:
        '/v1/exchangeReport/STOCK_DAY_ALL?response=[redacted]&token=[redacted]&X-Amz-Signature=[redacted]',
      method: 'GET',
      attempts: 3,
      durationMs: 1234,
      timeoutMs: 8000,
      dataset: 'twse-stock-day-all',
    })
    expect(JSON.stringify(payload.entries[0])).not.toContain('secret-private')
    expect(JSON.stringify(payload.entries[0])).not.toContain('abcdef')
  })

  it('redacts endpoint values down to path and query shape with truncation', () => {
    const longValue = 'x'.repeat(500)
    const endpoint = redactEndpoint(
      `https://example.com/private/path?api_key=${longValue}&response=json`
    )

    expect(endpoint).toContain('/private/path?api_key=[redacted]&response=[redacted]')
    expect(endpoint).not.toContain(longValue)
    expect(endpoint.length).toBeLessThanOrEqual(320)
  })

  it('redacts API keys, cookies, signed URLs, and keeps benign text intact', () => {
    expect(redactSensitive("api_key='private-key-123'")).toBe("api_key='[redacted]'")
    expect(redactSensitive('Cookie: session=abc; refresh=def')).toBe('Cookie: [redacted]')
    expect(redactSensitive('GET https://x.com/y?X-Amz-Signature=abcdef')).toContain(
      'X-Amz-Signature=[redacted]'
    )
    expect(redactSensitive('plain upstream timeout')).toBe('plain upstream timeout')
  })

  it('redacts JWT tokens', () => {
    expect(redactSensitive('JWT eyJ0eXAi.eyJpYXQi.signed')).toBe('JWT [redacted-jwt]')
    expect(redactSensitive('plain eyJ0eXAiWithoutDotSeparators')).toContain(
      'eyJ0eXAiWithoutDotSeparators'
    )
  })

  it('redacts Stripe sk_test_ keys', () => {
    expect(redactSensitive('failed: sk_test_4eC39HqLyjWDarjtT1zdp7dc')).not.toContain('4eC39')
  })

  it('redacts OpenAI sk- keys', () => {
    expect(redactSensitive('OPENAI_API_KEY=sk-proj-abc123def456...')).toBe(
      'OPENAI_API_KEY=[redacted]'
    )
    expect(redactSensitive('standalone sk-proj-abc123def4567890ABC')).not.toContain('proj-abc')
  })

  it('redacts AWS AKIA keys', () => {
    expect(redactSensitive('access key AKIAIOSFODNN7EXAMPLE rejected')).not.toContain('OSFODNN7')
  })

  it('redacts env var ending _API_KEY or _TOKEN or _SECRET', () => {
    expect(redactSensitive('OPENAI_API_KEY=secret-value-here')).not.toContain('secret-value')
    expect(redactSensitive('GH_TOKEN=ghp_realtoken')).not.toContain('ghp_real')
    expect(redactSensitive('DB_SECRET=mypass')).not.toContain('mypass')
  })

  it('redacts email / mailto without redacting stock venue codes', () => {
    expect(redactSensitive('user@example.com asked')).not.toContain('user@example.com')
    expect(redactSensitive('contact mailto:admin@corp.com')).not.toContain('admin@corp.com')
    expect(redactSensitive('listed as 2330@TWSE')).toContain('2330@TWSE')
  })

  it('redacts OAuth code=', () => {
    expect(redactSensitive('callback?code=abc123def456ghi789')).not.toContain('abc123def')
  })

  it('does not throw on unusual redact input strings', () => {
    expect(() => redactSensitive('plain text with $1 replacement-looking content')).not.toThrow()
  })
})
