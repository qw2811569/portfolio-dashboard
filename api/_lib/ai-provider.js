// Central AI adapter.
// If you want to swap Claude / endpoint / model later, update this file only.
//
// Preferred env vars:
// - AI_API_KEY
// - AI_MODE
// - AI_API_ENDPOINT
// - AI_ENABLE_EXTENDED_THINKING
// - AI_THINKING_BUDGET_TOKENS

import { loadLocalEnvIfPresent } from './local-env.js'
import { isProductionRuntimeEnv } from './runtime-env.js'

const DEFAULT_ENDPOINT = 'https://api.anthropic.com/v1/messages'
export const DEFAULT_MODEL = 'claude-opus-4-8'
const DEFAULT_VERSION = '2023-06-01'
const MIN_THINKING_BUDGET = 1024
// Streaming deadlines. The INITIAL deadline covers time-to-first-byte — extended-thinking can legitimately
// think for well over a minute before the first SSE event, so it must be generous (matches callAiRaw's 120s).
// Once ANY event arrives we switch to the shorter IDLE deadline, reset on every subsequent event, so a
// progressing stream is never cut off — only one that goes silent mid-stream is.
const STREAM_INITIAL_TIMEOUT_MS = 120_000
const STREAM_IDLE_TIMEOUT_MS = 60_000
const GEMINI_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'

function parseBoolean(value) {
  return ['1', 'true', 'yes', 'on'].includes(
    String(value || '')
      .trim()
      .toLowerCase()
  )
}

function isLocalRuntime() {
  return !isProductionRuntimeEnv(process.env)
}

export function getAiConfig() {
  loadLocalEnvIfPresent()
  const provider = process.env.AI_PROVIDER || 'anthropic'
  const anthropicKey = process.env.ANTHROPIC_API_KEY || ''
  const localFallbackKey = process.env.ANTHROPIC_VM_KEY_FALLBACK || ''
  const genericKey = process.env.AI_API_KEY || ''
  const preferredAnthropicKey =
    isLocalRuntime() && localFallbackKey ? localFallbackKey : anthropicKey
  const apiKey = genericKey || preferredAnthropicKey
  const apiKeyEnv =
    provider === 'anthropic' && genericKey
      ? 'AI_API_KEY'
      : provider === 'anthropic' && isLocalRuntime() && localFallbackKey
        ? 'ANTHROPIC_VM_KEY_FALLBACK'
        : provider === 'anthropic' && anthropicKey
          ? 'ANTHROPIC_API_KEY'
          : 'AI_API_KEY'
  const thinkingBudget = Number(process.env.AI_THINKING_BUDGET_TOKENS || 2048)
  return {
    provider,
    displayName: process.env.AI_PROVIDER_NAME || 'Claude',
    endpoint: process.env.AI_API_ENDPOINT || DEFAULT_ENDPOINT,
    apiKey,
    apiKeyEnv,
    model: process.env.AI_MODE || DEFAULT_MODEL,
    apiVersion: process.env.AI_API_VERSION || DEFAULT_VERSION,
    enableExtendedThinking: parseBoolean(process.env.AI_ENABLE_EXTENDED_THINKING),
    thinkingBudgetTokens: Number.isFinite(thinkingBudget) ? thinkingBudget : 2048,
  }
}

export function ensureAiConfigured() {
  const config = getAiConfig()
  if (!config.apiKey) {
    throw new Error('未設定 AI_API_KEY')
  }
  return config
}

export function getGeminiConfig() {
  loadLocalEnvIfPresent()
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim()

  return {
    apiKey,
    endpoint: process.env.GEMINI_API_ENDPOINT || GEMINI_ENDPOINT,
    model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  }
}

export function ensureGeminiConfigured() {
  const config = getGeminiConfig()
  if (!config.apiKey) {
    throw new Error('未設定 GEMINI_API_KEY')
  }
  return config
}

export function extractAiText(data) {
  const parts = Array.isArray(data?.content)
    ? data.content
        .filter((item) => item?.type === 'text' && typeof item.text === 'string')
        .map((item) => item.text)
    : []
  return parts.join('\n\n')
}

function buildThinkingConfig({ allowThinking, config, maxTokens }) {
  return allowThinking &&
    config.enableExtendedThinking &&
    config.thinkingBudgetTokens >= MIN_THINKING_BUDGET &&
    config.thinkingBudgetTokens < maxTokens
    ? {
        type: 'enabled',
        budget_tokens: config.thinkingBudgetTokens,
      }
    : undefined
}

function buildAiRequestBody({ model, system, messages, maxTokens, thinking, stream = false }) {
  return {
    model,
    max_tokens: maxTokens,
    system,
    ...(thinking ? { thinking } : {}),
    ...(stream ? { stream: true } : {}),
    messages,
  }
}

async function parseAiErrorResponse(response) {
  const text = await response.text()
  try {
    const data = JSON.parse(text)
    return (
      data?.error?.message ||
      data?.error ||
      data?.detail ||
      text ||
      `AI request failed (${response.status})`
    )
  } catch {
    return text || `AI request failed (${response.status})`
  }
}

export function extractGeminiText(data) {
  const candidates = Array.isArray(data?.candidates) ? data.candidates : []
  return candidates
    .flatMap((candidate) =>
      Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []
    )
    .filter((part) => typeof part?.text === 'string')
    .map((part) => part.text)
    .join('\n\n')
}

async function* iterateSseEvents(stream) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done }).replace(/\r\n/g, '\n')

      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const chunk = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        boundary = buffer.indexOf('\n\n')

        const event = parseSseChunk(chunk)
        if (event) yield event
      }

      if (done) break
    }

    const tailEvent = parseSseChunk(buffer)
    if (tailEvent) yield tailEvent
  } finally {
    reader.releaseLock?.()
  }
}

function parseSseChunk(chunk = '') {
  const text = String(chunk || '').trim()
  if (!text) return null

  let event = 'message'
  const dataLines = []

  for (const line of text.split('\n')) {
    if (!line || line.startsWith(':')) continue
    if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trim() || 'message'
      continue
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).trimStart())
    }
  }

  if (dataLines.length === 0) return null
  return {
    event,
    data: dataLines.join('\n'),
  }
}

export async function callAiRaw({ system, messages, maxTokens = 3000, allowThinking = true }) {
  const config = ensureAiConfigured()
  const thinking = buildThinkingConfig({ allowThinking, config, maxTokens })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120_000) // 120s primary timeout (PR-δ)
  let response
  try {
    response = await fetch(config.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': config.apiVersion,
      },
      signal: controller.signal,
      body: JSON.stringify(
        buildAiRequestBody({
          model: config.model,
          system,
          maxTokens,
          thinking,
          messages,
        })
      ),
    })
  } catch (err) {
    clearTimeout(timer)
    if (err.name === 'AbortError') throw new Error('AI API 逾時（120秒），請稍後再試')
    throw err
  }
  // Keep the abort timer ARMED through the body read. Previously clearTimeout fired here, BEFORE
  // response.json() — a server that returns headers then stalls/trickles the body would hang this call
  // indefinitely (no deadline on the body). Now the 120s signal still covers response.json(); clear only after.
  let data
  try {
    data = await response.json()
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('AI API 逾時（120秒），請稍後再試')
    if (!response.ok) {
      throw Object.assign(new Error(`AI request failed (${response.status})`), {
        status: response.status,
      })
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok) {
    const detail =
      data?.error?.message ||
      data?.error ||
      data?.detail ||
      `AI request failed (${response.status})`
    throw Object.assign(new Error(detail), { status: response.status })
  }
  const payload = data && typeof data === 'object' ? data : {}
  return { ...payload, model: payload.model || config.model }
}

export async function callGeminiGrounded({ prompt }) {
  const config = ensureGeminiConfigured()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 55_000)

  try {
    const response = await fetch(config.endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': config.apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: String(prompt || '') }],
          },
        ],
        tools: [{ google_search: {} }],
      }),
    })

    if (!response.ok) {
      throw new Error(await parseAiErrorResponse(response))
    }

    return await response.json()
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error('Gemini API 逾時（55秒），請稍後再試')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export async function callAiRawStream({
  system,
  messages,
  maxTokens = 3000,
  allowThinking = true,
  signal,
} = {}) {
  const config = ensureAiConfigured()
  if (config.provider !== 'anthropic') {
    throw new Error(`目前僅支援 anthropic streaming，收到 provider=${config.provider}`)
  }

  const thinking = buildThinkingConfig({ allowThinking, config, maxTokens })

  // Bound BOTH the initial request AND the stream. The signal caps time-to-first-byte; an IDLE deadline
  // (reset on every SSE event below) aborts a stream that stops sending. Without this, a stalled upstream
  // connection would hang this generator — and every consumer awaiting it — indefinitely.
  const controller = new AbortController()
  // An external signal (e.g. the HTTP response 'close' when the browser disconnects) aborts the upstream
  // IMMEDIATELY — without it, a stall between SSE events wouldn't be noticed until the next event or the idle
  // deadline (up to 60s of billed streaming with no reader).
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', () => controller.abort(), { once: true })
  }
  // Arm the generous INITIAL (time-to-first-byte) deadline before the fetch; the first event switches to idle.
  let idleTimer = setTimeout(() => controller.abort(), STREAM_INITIAL_TIMEOUT_MS)
  const resetIdleDeadline = () => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => controller.abort(), STREAM_IDLE_TIMEOUT_MS)
  }

  let response
  try {
    response = await fetch(config.endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': config.apiVersion,
      },
      body: JSON.stringify(
        buildAiRequestBody({
          model: config.model,
          system,
          maxTokens,
          thinking,
          messages,
          stream: true,
        })
      ),
    })
  } catch (err) {
    clearTimeout(idleTimer)
    if (err?.name === 'AbortError') throw new Error('AI streaming 逾時，請稍後再試')
    throw err
  }

  if (!response.ok) {
    // Read the error body while the abort deadline is STILL armed. parseAiErrorResponse does an unbounded
    // response.text(); a server that returns error headers (429/500) then stalls the body would otherwise hang
    // here forever — the same unbounded-body-read class this PR fixes for callAiRaw. Clear only after it resolves.
    let detail
    try {
      detail = await parseAiErrorResponse(response)
    } catch (err) {
      clearTimeout(idleTimer)
      controller.abort()
      if (err?.name === 'AbortError') throw new Error('AI streaming 逾時，請稍後再試')
      throw err
    }
    clearTimeout(idleTimer)
    throw new Error(detail)
  }

  if (!response.body) {
    clearTimeout(idleTimer)
    throw new Error('AI streaming 回應缺少 body')
  }

  return (async function* () {
    let receivedMessageStop = false
    try {
      for await (const event of iterateSseEvents(response.body)) {
        resetIdleDeadline() // an event arrived → push the idle deadline forward
        if (!event?.data || event.data === '[DONE]') continue

        let payload = null
        try {
          payload = JSON.parse(event.data)
        } catch {
          continue
        }

        if (event.event === 'message_start') {
          const message =
            payload?.message && typeof payload.message === 'object'
              ? {
                  ...payload.message,
                  model: payload.message.model || config.model,
                }
              : { model: config.model }
          yield { type: 'message-start', message }
          continue
        }

        if (event.event === 'content_block_delta' && payload?.delta?.type === 'text_delta') {
          yield {
            type: 'text-delta',
            text: String(payload.delta.text || ''),
            // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
            index: Number(payload.index) || 0,
          }
          continue
        }

        if (event.event === 'message_delta') {
          yield { type: 'message-delta', delta: payload?.delta || null }
          continue
        }

        if (event.event === 'message_stop') {
          receivedMessageStop = true
          yield { type: 'message-stop' }
          continue
        }

        if (event.event === 'error') {
          throw new Error(
            payload?.error?.message || payload?.message || 'AI streaming 過程發生錯誤'
          )
        }
      }
      // A clean EOF WITHOUT a terminal `message_stop` means the upstream/proxy closed mid-response. The SSE
      // iterator ends normally, so without this check the consumer would emit `done` and surface a TRUNCATED
      // analysis as if it were complete. Fail closed: surface it as an error the route reports as `event: error`.
      if (!receivedMessageStop) {
        throw new Error('AI streaming 在收到 message_stop 前結束（回應可能被截斷）')
      }
    } catch (streamErr) {
      if (streamErr?.name === 'AbortError') throw new Error('AI streaming 逾時，請稍後再試')
      throw streamErr
    } finally {
      clearTimeout(idleTimer)
      // Tear down the upstream connection if the consumer stopped early (break / return / browser disconnect).
      // Without this the Anthropic socket keeps streaming (and billing) with no reader attached; the generator
      // finally only cleared the timer before. Aborting after a fully-drained stream is a harmless no-op.
      controller.abort()
    }
  })()
}

export async function callAiText({ system, user, maxTokens = 3000 }) {
  const data = await callAiRaw({
    system,
    maxTokens,
    messages: [{ role: 'user', content: user }],
  })
  return extractAiText(data)
}

export async function callAiImage({
  system,
  base64,
  mediaType = 'image/jpeg',
  prompt = '解析這張成交截圖',
  maxTokens = 600,
}) {
  return callAiRaw({
    system,
    maxTokens,
    allowThinking: false,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: mediaType,
              data: base64,
            },
          },
          { type: 'text', text: prompt },
        ],
      },
    ],
  })
}
