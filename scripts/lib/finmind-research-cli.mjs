// @ts-check
// Research-only adapter. The P3 CLI debits and sends; this module never issues HTTP.
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { queryFinMindDataset } from '../../api/_lib/finmind-governor.js'
import { resolveFinMindDatasetRequest } from '../../src/lib/dataAdapters/finmindDatasetRegistry.js'

export const DEFAULT_RESEARCH_GATE_CLI =
  '/home/chenkuichen/app/jcv-podcast/podcast/tools/finmind-research-gate.mjs'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const MAX_OUTPUT_BYTES = 48 * 1024 * 1024

function blocked(reason) {
  return Object.assign(
    new Error(`RESEARCH_FINMIND_BLOCKED: ${reason}；停止研究，使用既有 cache／pin，不重試。`),
    {
      code: 'RESEARCH_FINMIND_BLOCKED',
      noRetry: true,
      retryable: false,
    }
  )
}

function send(payload, signal) {
  return new Promise((resolve, reject) => {
    const cli = process.env.JCV_FINMIND_RESEARCH_GATE_CLI || DEFAULT_RESEARCH_GATE_CLI
    if (!path.isAbsolute(cli)) return reject(blocked('CLI_PATH_INVALID'))
    if (signal?.aborted) return reject(blocked('CALLER_ABORTED'))
    // The gate requires no credential in its environment: the request travels via stdin.
    const env = Object.fromEntries(
      ['PATH', 'HOME', 'JCV_FINMIND_RESEARCH_STATE']
        .filter((key) => process.env[key] !== undefined)
        .map((key) => [key, process.env[key]])
    )
    const child = spawn(process.execPath, [cli, 'send'], { env, stdio: ['pipe', 'pipe', 'ignore'] })
    let output = '',
      bytes = 0,
      failure = null
    const stop = (reason) => {
      failure ??= blocked(reason)
      child.kill('SIGKILL')
    }
    const abort = () => stop('CALLER_ABORTED_OUTCOME_UNKNOWN')
    const timer = setTimeout(() => stop('CLI_TIMEOUT_OUTCOME_UNKNOWN'), 95000)
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > MAX_OUTPUT_BYTES) stop('CLI_OUTPUT_TOO_LARGE')
      else output += chunk
    })
    child.on('error', () => {
      failure ??= blocked('CLI_SPAWN_FAILED')
    })
    child.stdin.on('error', () => {
      failure ??= blocked('CLI_INPUT_FAILED')
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (failure) return reject(failure)
      if (code !== 0)
        return reject(
          blocked(code === 42 ? 'GATE_REFUSED_42' : code === 43 ? 'GATE_INVALID_43' : 'CLI_FAILED')
        )
      try {
        const result = JSON.parse(output)
        if (
          result.version !== 1 ||
          result.ok !== true ||
          !Number.isInteger(result.status) ||
          result.status < 200 ||
          result.status > 599 ||
          !result.headers ||
          typeof result.headers !== 'object' ||
          Array.isArray(result.headers) ||
          typeof result.bodyBase64 !== 'string' ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
            result.bodyBase64
          )
        )
          throw Error('schema')
        if ([402, 429].includes(result.status)) return reject(blocked('GATE_QUOTA_REFUSAL'))
        resolve(
          new Response(
            [204, 205, 304].includes(result.status)
              ? null
              : Buffer.from(result.bodyBase64, 'base64'),
            { status: result.status, headers: result.headers }
          )
        )
      } catch {
        reject(blocked('CLI_RESPONSE_INVALID'))
      }
    })
    const input = JSON.stringify(payload)
    if (Buffer.byteLength(input) > 2097152) stop('CLI_INPUT_TOO_LARGE')
    else child.stdin.end(input)
  })
}

export function createResearchFetch(entryUrl) {
  const sourcePath = fileURLToPath(entryUrl)
  const identity = {
    entry: `P1:${path.relative(root, sourcePath).split(path.sep).join('/')}`,
    sourceSha256: createHash('sha256').update(readFileSync(sourcePath)).digest('hex'),
    runId: randomUUID(),
  }
  const retries = new Map()
  let queue = Promise.resolve(),
    refusal = null
  return (url, init = {}) => {
    // Serialize this run so a refused probe stops pending probes before another CLI is started.
    const result = queue.then(async () => {
      if (refusal) throw refusal
      try {
        const descriptor = `${init.method || 'GET'}:${url}`
        const retry = retries.get(descriptor) || 0
        retries.set(descriptor, retry + 1)
        return await send(
          {
            ...identity,
            attemptId: randomUUID(),
            retry,
            url: String(url),
            method: init.method || 'GET',
            headers: Object.fromEntries(new Headers(init.headers)),
            bodyBase64:
              init.body === undefined
                ? null
                : Buffer.from(
                    init.body instanceof URLSearchParams ? init.body.toString() : init.body
                  ).toString('base64'),
          },
          init.signal
        )
      } catch (error) {
        refusal = error?.code === 'RESEARCH_FINMIND_BLOCKED' ? error : blocked('ADAPTER_FAILED')
        throw refusal
      }
    })
    queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }
}

export function createResearchQuery(entryUrl) {
  const fetchImpl = createResearchFetch(entryUrl)
  return (dataset, options = {}) =>
    queryFinMindDataset(dataset, {
      ...options,
      fetchImpl,
      silentDropRecorder: options.silentDropRecorder || (async () => {}),
    })
}

export function createResearchRawFetchers(entryUrl) {
  const fetchImpl = createResearchFetch(entryUrl)
  const custom = async (dataset, { code, startDate = '', endDate = '' } = {}) => {
    const params = new URLSearchParams({ dataset })
    for (const [key, value] of Object.entries({
      data_id: code,
      start_date: startDate,
      end_date: endDate,
    })) {
      if (value) params.set(key, String(value))
    }
    const response = await fetchImpl(`https://api.finmindtrade.com/api/v4/data?${params}`, {
      headers: { Authorization: `Bearer ${process.env.FINMIND_TOKEN || ''}` },
    })
    if (!response.ok) throw Error(`Research upstream HTTP_${response.status}`)
    const payload = await response.json()
    if (Number(payload?.status) !== 200 || !Array.isArray(payload.data))
      throw Error('Research upstream payload invalid')
    return payload.data
  }
  return {
    raw: (dataset, code, request = {}) => {
      const { finmindDataset, startDate, endDate } = resolveFinMindDatasetRequest(dataset, request)
      return custom(finmindDataset, { code, startDate, endDate })
    },
    custom,
  }
}
