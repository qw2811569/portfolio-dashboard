import { describe, expect, it } from 'vitest'
import { sanitizeHref } from '../src/lib/safeHref.js'

describe('sanitizeHref', () => {
  it('keeps absolute http(s):// URLs verbatim (any case, port, IDN, query)', () => {
    const keep = [
      'https://mops.twse.com.tw/mops/web/t05st01',
      'http://example.com/a',
      'HTTPS://MOPS.TWSE.COM.TW/x',
      'https://host.example:8443/path',
      'https://例子.測試/路徑',
      'https://host/x?q=javascript:alert(1)', // javascript in query is inert
      '  https://example.com/trimmed  ', // surrounding whitespace trimmed
    ]
    for (const url of keep) {
      expect(sanitizeHref(url)).toBe(url.trim())
    }
  })

  it('keeps a single-slash root-relative path', () => {
    expect(sanitizeHref('/portfolio/me/events/123')).toBe('/portfolio/me/events/123')
    // percent-encoded slashes stay same-origin, so they are allowed as-is
    expect(sanitizeHref('/%2F%2Fevil.com')).toBe('/%2F%2Fevil.com')
  })

  it('drops dangerous schemes (any case) to empty string', () => {
    const drop = [
      'javascript:alert(document.cookie)',
      'JaVaScRiPt:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:MsgBox(1)',
      'file:///etc/passwd',
      'mailto:a@b.com',
      '  javascript:alert(1)', // leading whitespace trimmed then rejected
    ]
    for (const url of drop) {
      expect(sanitizeHref(url)).toBe('')
    }
  })

  it('strips C0 control chars that browsers collapse into a live scheme', () => {
    // "java\tscript:" collapses to "javascript:" in the browser scheme parser.
    expect(sanitizeHref('java\tscript:alert(1)')).toBe('')
    expect(sanitizeHref('java\nscript:alert(1)')).toBe('')
    expect(sanitizeHref('java\rscript:alert(1)')).toBe('')
    expect(sanitizeHref('java\x00script:alert(1)')).toBe('')
  })

  it('drops protocol-relative //host and /\\ backslash confusion', () => {
    // WHATWG URL resolves all of these off-origin.
    expect(sanitizeHref('//evil.example.com/phish')).toBe('')
    expect(sanitizeHref('/\\evil.example.com/phish')).toBe('')
    expect(sanitizeHref('/\\\\evil.com')).toBe('')
    expect(sanitizeHref('\\/evil.com')).toBe('')
    expect(sanitizeHref('\\\\evil.com')).toBe('')
  })

  it('drops C0-authority confusion (/\\t/, /\\n/, /\\r/ collapse to //host)', () => {
    // Without the control-char strip these survive ^\/(?![\\/]) (2nd char is a
    // control char, not / or \) and the browser then collapses them to //evil.
    expect(sanitizeHref('/\t/evil.example.com/phish')).toBe('')
    expect(sanitizeHref('/\n/evil.example.com/phish')).toBe('')
    expect(sanitizeHref('/\r/evil.example.com/phish')).toBe('')
  })

  it('drops scheme-only / malformed values', () => {
    expect(sanitizeHref('https:evil')).toBe('') // missing //
    expect(sanitizeHref('https:/\\evil.com')).toBe('') // not //
    expect(sanitizeHref('')).toBe('')
    expect(sanitizeHref(null)).toBe('')
    expect(sanitizeHref(undefined)).toBe('')
    expect(sanitizeHref(42)).toBe('') // non-URL primitive
  })
})
