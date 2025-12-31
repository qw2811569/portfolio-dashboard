// @vitest-environment node
// #1066 FIX2: Codex R2's independent witness, kept verbatim (expected values fixed by the reviewer, only
// reformatted by prettier). The stub sits at the fetch layer and the real runAnalystReportsPipeline runs, so
// every body below goes through the production well-formedness + RSS structure gate.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runAnalystReportsPipeline } from '../../api/analyst-reports.js'

vi.mock('../../api/_lib/ai-provider.js', async () => ({
  ...(await vi.importActual('../../api/_lib/ai-provider.js')),
  ensureAiConfigured: vi.fn(() => {
    throw new Error('offline fixture')
  }),
}))

beforeEach(() => {
  vi.stubEnv('USE_GEMINI_GROUNDING', '')
  vi.stubEnv('USE_CMONEY_NOTES', '')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const empty =
  '<rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>'
const item = '<item><title>2330 台積電消息</title><link>https://example.test/news</link></item>'
const full = empty.replace('</channel>', item + '</channel>')
const cases = [
  ['R1 HTML item', '<html><body>' + item + '</body></html>', 'not-rss', 0],
  [
    'R1 HTML channel comment',
    '<!DOCTYPE html><html><body><!-- <channel> --><p>Consent required</p></body></html>',
    'not-rss',
    0,
  ],
  ['R1 truncated RSS', '<?xml version="1.0"?><rss version="2.0"><channel>', 'not-rss', 0],
  ['BOM valid RSS', '﻿<?xml version="1.0"?>' + full, 'ok', 1],
  ['multiple roots', empty + empty, 'not-rss', 0],
  [
    'DOCTYPE valid RSS',
    '<!DOCTYPE rss SYSTEM "https://fixture-only.invalid/rss.dtd">' + full,
    'ok',
    1,
  ],
  ['CDATA hidden channel', '<rss><![CDATA[<channel>' + item + '</channel>]]></rss>', 'not-rss', 0],
  [
    'RSS2 namespaced extension',
    full.replace(
      '<channel>',
      '<channel xmlns:atom="http://www.w3.org/2005/Atom"><atom:link href="https://example.test/feed" rel="self"/>'
    ),
    'ok',
    1,
  ],
  [
    'prefixed root unsupported dialect',
    '<r:rss xmlns:r="urn:fixture"><r:channel/></r:rss>',
    'not-rss',
    0,
  ],
  [
    '2 MiB valid document',
    empty.replace('<title>fixture</title>', '<title>' + 'x'.repeat(2 * 1024 * 1024) + '</title>'),
    'empty',
    0,
  ],
  ['legal empty search', empty, 'empty', 0],
  [
    'CDATA item is text only',
    empty.replace('</channel>', '<description><![CDATA[' + item + ']]></description></channel>'),
    'empty',
    0,
  ],
  ['malformed CDATA before root', '<![CDATA[Consent required]]>' + empty, 'not-rss', 0],
  ['malformed CDATA after root', empty + '<![CDATA[Consent required]]>', 'not-rss', 0],
  ['XML declaration after root', empty + '<?xml version="1.0"?>', 'not-rss', 0],
  [
    'undeclared entity',
    empty.replace(
      '<description>fixture</description>',
      '<description>&fixtureUndefined;</description>'
    ),
    'not-rss',
    0,
  ],
  [
    'legal predefined entity',
    empty.replace(
      '<description>fixture</description>',
      '<description>A &amp; B &lt; C</description>'
    ),
    'empty',
    0,
  ],
  // The one expectation that differs from Codex R2 ('empty' there). The document IS well-formed XML, but saxes
  // skips the internal DTD subset without registering its entity declarations, so &fixture; reads as an
  // undeclared entity and the gate fails closed: not-rss, failed=3, one warning. Accepting it would mean
  // hand-parsing <!ENTITY> out of the DTD — the self-written shape logic FIX2 removes. Google News RSS never
  // declares entities; the cost is a visible warning, never a silent healthy-empty exemption.
  [
    'legal declared entity without expansion',
    '<!DOCTYPE rss [<!ENTITY fixture "fixture value">]>' +
      empty.replace('<description>fixture</description>', '<description>&fixture;</description>'),
    'not-rss',
    0,
  ],
  // #1066 FIX3 contract change (was 'empty' in R2/FIX2, accepted by Codex R3 as a positive control): the same
  // internal subset with no reference to the declared entity. The document IS well-formed XML. saxes skips the
  // internal subset without checking it, and Codex R3 showed malformed subsets ([garbage], a broken
  // <!ELEMENT>, an unquoted <!ENTITY>) reading as healthy empty searches. The DOCTYPE gate is now a closed
  // allowlist of production [28] without an internal subset, so every internal subset — this legal one
  // included — is refused: not-rss, failed=3, one visible warning. Accepting legal subsets would need a full
  // markupdecl/PE-reference parser, i.e. the open-ended shape logic this round removes.
  [
    'internal DTD subset without entity reference',
    '<!DOCTYPE rss [<!ENTITY fixture "fixture value">]>' + empty,
    'not-rss',
    0,
  ],
]

describe('Codex R2 independent real-pipeline XML boundaries', () => {
  it.each(cases)('%s', async (name, body, outcome, itemCount) => {
    const requests = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input)
        requests.push(url)
        if (url.startsWith('https://news.google.com/rss/search?')) return new Response(body)
        if (url.startsWith('https://marketinfo.api.cnyes.com/'))
          return new Response('', { status: 404 })
        throw new Error('Unexpected URL ' + url)
      })
    )
    const start = performance.now()
    const payload = await runAnalystReportsPipeline({ code: '2330', name: '台積電' })
    console.log(
      'R2_OBSERVED',
      JSON.stringify({
        name,
        bytes: Buffer.byteLength(body),
        ms: performance.now() - start,
        outcomes: payload.rssSourceHealth.sources.map((s) => [s.outcome, s.itemCount]),
        failed: payload.rssSourceHealth.failed.length,
        warnings: console.warn.mock.calls.length,
        items: payload.items.length,
        requests: requests.length,
      })
    )
    expect(payload.rssSourceHealth.sources.map((s) => [s.outcome, s.itemCount])).toEqual(
      Array.from({ length: 3 }, () => [outcome, itemCount])
    )
    expect(payload.rssSourceHealth.failed).toHaveLength(outcome === 'not-rss' ? 3 : 0)
    expect(console.warn).toHaveBeenCalledTimes(outcome === 'not-rss' ? 1 : 0)
    if (outcome !== 'ok') expect(payload.items).toEqual([])
    expect(
      requests.every(
        (url) =>
          url.startsWith('https://news.google.com/rss/search?') ||
          url.startsWith('https://marketinfo.api.cnyes.com/')
      )
    ).toBe(true)
  })
})
