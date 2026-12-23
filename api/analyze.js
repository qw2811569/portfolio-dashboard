// @arch-page: docs/architecture/pages.md#1-dailypage--daily
// @arch-decisions: 2026-04-11-staged-daily-analysis · 2026-05-13-daily-analysis-state-contract · 2026-04-25-vercel-full-decoupling
// HIGH-RISK SURFACE: AI provider call topology — changing prompt structure, output format, or stream/non-stream behavior affects T0/T1 staged analysis contract. VM-native (Vercel disconnected 2026-04-28). Read decisions before any payload change.
import { withApiAuth } from './_lib/auth-middleware.js'
import { PortfolioAccessError, requirePortfolioOrLocalDev } from './_lib/require-portfolio.js'
// VM-native API — AI 收盤策略分析 (Vercel hosting disconnected 2026-04-28 per `2026-04-25-vercel-full-decoupling`)
// API Key 安全地存在後端，前端不會暴露
import { callAiRaw, callAiRawStream, ensureAiConfigured } from './_lib/ai-provider.js'
import { applyAccuracyGatePrompt } from '../src/lib/accuracyGate.js'
import {
  applyUntrustedPromptBoundary,
  findPromptInjectionInSlices,
} from '../src/lib/promptInjectionGuard.js'
import { stripBuySellForInsider } from '../src/lib/tradeAiResponse.js'

function wantsStreamingResponse(req) {
  return String(req?.query?.stream || '').trim() === '1'
}

function writeSseEvent(res, event, payload) {
  res.write(`event: ${event}\n`)
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

export async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  let portfolio = null
  try {
    portfolio = requirePortfolioOrLocalDev(req, req.body?.portfolioId, { allowMissing: true })
  } catch (error) {
    if (error instanceof PortfolioAccessError) {
      return res.status(error.status).json({ error: error.message, code: error.code })
    }
    throw error
  }

  try {
    ensureAiConfigured()
  } catch {
    return res.status(503).json({
      error: '目前未設定 AI 金鑰，無法執行手動 AI 分析。',
      code: 'AI_NOT_CONFIGURED',
    })
  }

  try {
    const stream = wantsStreamingResponse(req)
    const {
      systemPrompt,
      userPrompt,
      untrustedSlices = [],
      maxTokens = 2200,
      allowThinking = false,
    } = req.body || {}
    // Z-#179: systemPrompt/userPrompt are assembled templates. Scanning the final
    // concatenated strings lets trusted scaffolding or adjacent quoted sections
    // create false positives. The caller now supplies the raw user/external
    // slices as a sidecar; scan each slice alone and label the same fields as
    // quoted evidence in the system boundary.
    const injectionAttempt = findPromptInjectionInSlices(untrustedSlices)

    if (injectionAttempt) {
      return res.status(400).json({
        error: 'Prompt injection attempt detected',
        detail: `${injectionAttempt.field} contains blocked prompt-injection text: ${injectionAttempt.excerpt}`,
      })
    }

    const decoratedSystemPrompt = applyAccuracyGatePrompt(
      stripBuySellForInsider(
        applyUntrustedPromptBoundary(systemPrompt, untrustedSlices),
        portfolio
      ),
      {
        portfolio,
        sourceLabel: '請求內提供的 dossier / tradeLog / events / fundamentals',
      }
    )
    const decoratedUserPrompt = applyAccuracyGatePrompt(
      stripBuySellForInsider(userPrompt, portfolio),
      {
        portfolio,
        sourceLabel: '請求內提供的 dossier / tradeLog / events / fundamentals',
      }
    )

    if (!decoratedUserPrompt) {
      return res.status(400).json({
        error: 'userPrompt is required',
        detail: 'The request body must include a non-empty userPrompt field',
      })
    }

    if (stream) {
      res.statusCode = 200
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
      res.setHeader('Cache-Control', 'no-cache, no-transform')
      res.setHeader('Connection', 'keep-alive')
      res.flushHeaders?.()

      // Tear down the upstream when the browser disconnects mid-stream. A closed socket does NOT make the
      // for-await throw (res.write() merely returns false), so without this the SSE generator — and the billed
      // Anthropic stream behind it — would keep running with no reader. On 'close' we (1) abort the provider
      // signal so the upstream tears down IMMEDIATELY (even if it is stalled between SSE events), and (2) set a
      // flag so we stop writing to the dead socket. (res.on is optional-chained so the unit-test mock without an
      // EventEmitter still works — those tests drive teardown via the generator's own return path.)
      const clientAbort = new AbortController()
      let clientGone = false
      const onClientGone = () => {
        clientGone = true
        clientAbort.abort()
      }
      res.on?.('close', onClientGone)

      let fullText = ''
      try {
        // callAiRawStream() itself can reject BEFORE any event (initial/TTFB timeout, non-2xx upstream, missing
        // body). It must stay INSIDE this try: the SSE 200 headers are already flushed above, so letting the
        // reject reach the outer catch (which does res.status(500).json()) would throw headers-already-sent and
        // leave the client a broken stream. Here we emit a clean `event: error` and end the stream instead.
        const upstream = await callAiRawStream({
          system: decoratedSystemPrompt,
          maxTokens,
          allowThinking,
          messages: [{ role: 'user', content: decoratedUserPrompt }],
          signal: clientAbort.signal,
        })
        for await (const event of upstream) {
          if (clientGone) break // browser gone → stop reading → generator finally aborts the upstream

          if (event?.type === 'message-start') {
            writeSseEvent(res, 'meta', {
              id: event?.message?.id || '',
              model: event?.message?.model || '',
              role: event?.message?.role || 'assistant',
            })
            continue
          }

          if (event?.type === 'text-delta' && event.text) {
            fullText += event.text
            writeSseEvent(res, 'delta', { text: event.text })
          }
        }

        if (!clientGone) writeSseEvent(res, 'done', { text: fullText })
      } catch (streamError) {
        if (!clientGone) {
          writeSseEvent(res, 'error', {
            error: 'AI 串流分析失敗',
            detail: streamError?.message || 'unknown error',
          })
        }
      } finally {
        res.off?.('close', onClientGone)
      }

      return res.end()
    }

    const data = await callAiRaw({
      system: decoratedSystemPrompt,
      maxTokens,
      allowThinking,
      messages: [{ role: 'user', content: decoratedUserPrompt }],
    })
    return res.status(200).json(data)
  } catch (err) {
    // If SSE headers were already flushed (or the response already ended), a res.status(500).json() here would
    // throw headers-already-sent. The streaming path handles its own errors as `event: error`; this guard covers
    // the residual case where writeSseEvent/res.end() itself threw after headers were sent.
    if (res.headersSent || res.writableEnded) {
      return res.end?.()
    }
    return res.status(500).json({ error: 'AI 分析失敗', detail: err.message })
  }
}

export default withApiAuth(handler)
