// @ts-check
import { describe, it, expect } from 'vitest'
import { extractBridgeAuthToken } from '../../scripts/extract-bridge-auth-token.mjs'

describe('extractBridgeAuthToken', () => {
  it('handles single-quoted value (the canonical .env.local form)', () => {
    expect(extractBridgeAuthToken("BRIDGE_AUTH_TOKEN='abc123xyz'")).toBe('abc123xyz')
  })

  it('handles double-quoted value', () => {
    expect(extractBridgeAuthToken('BRIDGE_AUTH_TOKEN="abc123xyz"')).toBe('abc123xyz')
  })

  it('handles unquoted value', () => {
    expect(extractBridgeAuthToken('BRIDGE_AUTH_TOKEN=abc123xyz')).toBe('abc123xyz')
  })

  it('handles multi-line file with token in middle', () => {
    const content = [
      'FINMIND_TOKEN=foo',
      "BRIDGE_AUTH_TOKEN='secret-value-with-special-chars-!@#$%'",
      'OTHER_VAR=bar',
    ].join('\n')
    expect(extractBridgeAuthToken(content)).toBe('secret-value-with-special-chars-!@#$%')
  })

  it('returns null when key is missing', () => {
    expect(extractBridgeAuthToken('OTHER=value\nFOO=bar')).toBeNull()
  })

  it('returns null on commented-out key', () => {
    expect(extractBridgeAuthToken('# BRIDGE_AUTH_TOKEN=disabled')).toBeNull()
  })

  it('regression: literal $-anchor regex (old broken version) would have failed', () => {
    // Codex Round 2 G7+G8 review caught a runbook regex bug `...\$/m` which
    // matched literal $. This test pins the fix — token without trailing $
    // must extract correctly.
    expect(extractBridgeAuthToken('BRIDGE_AUTH_TOKEN=abc123')).toBe('abc123')
    expect(extractBridgeAuthToken("BRIDGE_AUTH_TOKEN='abc123'")).toBe('abc123')
  })

  it('handles token with literal $ in value (single-quoted)', () => {
    // single quotes preserve $ literally in shell; node-side just sees chars
    expect(extractBridgeAuthToken("BRIDGE_AUTH_TOKEN='value$with$dollars'")).toBe('value$with$dollars')
  })
})
