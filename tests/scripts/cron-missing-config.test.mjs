// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { safeDiagnostic } from '../../scripts/cron/diagnostics.mjs'
import { ensureAiConfigured } from '../../api/_lib/ai-provider.js'

afterEach(() => vi.unstubAllEnvs())

function thrownBy(work) {
  try {
    work()
  } catch (error) {
    return error
  }
  throw new Error('expected an exception')
}

it.each(['morning-note error', 'generate-daily-analysis warn'])(
  '%s names the AI key that the real provider reports as missing',
  (context) => {
    vi.stubEnv('NODE_ENV', 'production')
    for (const key of ['AI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_VM_KEY_FALLBACK'])
      vi.stubEnv(key, '')
    expect(safeDiagnostic(thrownBy(ensureAiConfigured), context)).toBe(
      'name=Error code=UNKNOWN message=missing config: AI_API_KEY'
    )
  }
)

it('keeps any longer or unknown message redacted', () => {
  for (const message of [
    '未設定 AI_API_KEY PRIVATE_MARKER',
    '未設定 PRIVATE_MARKER',
    'PRIVATE_MARKER',
  ])
    expect(safeDiagnostic(new Error(message), 'morning-note warn')).toBe(
      'name=Error code=UNKNOWN message=[redacted]'
    )
})
