// @ts-check

/**
 * Return `value` as an href only when it uses a script-safe scheme — an absolute
 * http(s):// URL or a root-relative /path. Everything else (javascript:, data:,
 * vbscript:, mailto:, protocol-relative //host or /\host, …) yields '' so callers
 * render inert text (or a hrefless element) instead of a live anchor.
 *
 * Link values sourced from RSS <link> tags, news/analyst feeds, and AI-generated
 * research/report content reach the UI via raw String().trim(). React does NOT
 * sanitize javascript: hrefs at runtime (dev-mode warning only), so an unguarded
 * `<a href>` would run arbitrary script in the app origin on click (which holds
 * the session/auth token). This is the shared guard for every such raw-link
 * anchor — extracted from the SWEEP-55 HoldingDetailPane relatedEvents fix
 * (SWEEP-56) so news / analyst / gemini citation sinks share one hardened path.
 *
 * @param {unknown} value
 * @returns {string} the safe href, or '' when the scheme is unsafe/unknown
 */
export function sanitizeHref(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  // Browsers strip tab/newline/other control chars from the scheme before
  // parsing, so "java\tscript:" collapses to "javascript:" and "/\t/host"
  // collapses to "//host". Strip C0 controls and DEL first (by code point, to
  // avoid a no-control-regex lint disable) or the checks below are bypassable.
  const cleaned = Array.from(raw)
    .filter((ch) => {
      const code = ch.charCodeAt(0)
      return code > 0x1f && code !== 0x7f
    })
    .join('')
  if (/^https?:\/\//i.test(cleaned)) return cleaned
  // Root-relative path: a single leading slash NOT followed by another slash or
  // a backslash. WHATWG URL treats "/\host", "/\\host" and "//host" as protocol-
  // relative — new URL('/\\evil.com', origin) resolves to https://evil.com — so
  // the lookahead rejects both, else a supposedly same-origin link silently
  // navigates off-origin.
  if (/^\/(?![\\/])/.test(cleaned)) return cleaned
  return ''
}
