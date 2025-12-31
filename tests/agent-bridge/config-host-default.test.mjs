// @ts-check
/**
 * BRIDGE_HOST code default (2026-07-29, B1 #12 follow-up).
 *
 * The bearer limiter added in B1 #12 only trusts an `X-Real-IP` header when the socket peer is
 * loopback — i.e. when the request came through nginx. That trust assumption is only sound while
 * the bridge itself is not reachable directly, so the code default was changed from `0.0.0.0` to
 * `127.0.0.1`.
 *
 * Why this file exists at all: Qwen's independent review pointed out that the full suite passing
 * (8792 green) proved nothing about that default, because EVERY existing agent-bridge test sets
 * `BRIDGE_HOST` explicitly before importing the server. Reverting the default to `0.0.0.0` would
 * have kept all of them green. A security-relevant default with no test exercising it is exactly
 * the "gate without teeth" shape this repo keeps finding elsewhere — so here is the tooth.
 *
 * It asserts the DEFAULT (env absent), not the configured value, and separately asserts that an
 * explicit env still wins so the loopback default cannot be mistaken for a hard binding.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const CONFIG_MODULE = '../../agent-bridge-standalone/server/config.mjs'

/** Import config.mjs fresh, with BRIDGE_HOST set to `value` (or removed when undefined). */
async function loadConfigWithHost(value) {
  vi.resetModules()
  if (value === undefined) vi.stubEnv('BRIDGE_HOST', '')
  else vi.stubEnv('BRIDGE_HOST', value)
  // stubEnv('') leaves an empty string, which `||` treats as absent — the same branch a missing
  // variable takes. Delete it outright so the test drives the real "unset" path.
  if (value === undefined) delete process.env.BRIDGE_HOST
  return import(CONFIG_MODULE)
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('BRIDGE_HOST default', () => {
  it('binds loopback when BRIDGE_HOST is unset', async () => {
    const { HOST } = await loadConfigWithHost(undefined)

    expect(
      HOST,
      'the bearer limiter trusts X-Real-IP only from a loopback peer; a default of 0.0.0.0 would let a direct :9527 caller set that header itself'
    ).toBe('127.0.0.1')
  })

  it('still honours an explicit BRIDGE_HOST', async () => {
    const { HOST } = await loadConfigWithHost('0.0.0.0')

    expect(HOST, 'the loopback default must stay overridable, not a hard binding').toBe('0.0.0.0')
  })
})
