// @vitest-environment node
// #1066 FIX3: Codex R3's two independent witnesses, kept verbatim (cases and expected values fixed by the
// reviewer, only reformatted by prettier). The stub sits at the fetch layer and the real
// runAnalystReportsPipeline runs. The first table is the malformed-DOCTYPE counterexamples (every one used to
// read as a healthy empty search); the second is the structural positive/negative controls that must not move.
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
const cases = [
  [
    'DTD raw garbage',
    '<!DOCTYPE rss [garbage]><rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>',
    'not-rss',
    0,
  ],
  [
    'DTD broken ELEMENT',
    '<!DOCTYPE rss [<!ELEMENT channel (>]><rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>',
    'not-rss',
    0,
  ],
  [
    'DTD unquoted ENTITY',
    '<!DOCTYPE rss [<!ENTITY fixture value>]><rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>',
    'not-rss',
    0,
  ],
  [
    'DOCTYPE missing name',
    '<!DOCTYPE ><rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>',
    'not-rss',
    0,
  ],
  [
    'DOCTYPE missing whitespace',
    '<!DOCTYPErss><rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>',
    'not-rss',
    0,
  ],
  [
    'DOCTYPE invalid external ID',
    '<!DOCTYPE rss BOGUS><rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>',
    'not-rss',
    0,
  ],
  [
    'DOCTYPE trailing garbage',
    '<!DOCTYPE rss SYSTEM "x" garbage><rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>',
    'not-rss',
    0,
  ],
  [
    'DOCTYPE unquoted system',
    '<!DOCTYPE rss SYSTEM x><rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>',
    'not-rss',
    0,
  ],
  [
    'DOCTYPE invalid name',
    '<!DOCTYPE 1rss><rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>',
    'not-rss',
    0,
  ],
  [
    'DOCTYPE public missing system',
    '<!DOCTYPE rss PUBLIC "x"><rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>',
    'not-rss',
    0,
  ],
]
const structuralCases = [
  [
    'root extra child',
    '<rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel><other/></rss>',
    'not-rss',
    0,
  ],
  [
    'double channel',
    '<rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel><channel/></rss>',
    'not-rss',
    0,
  ],
  [
    'nested item text structure',
    '<rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description><description><item><title>2330 台積電消息</title><link>https://example.test/news</link></item></description></channel></rss>',
    'empty',
    0,
  ],
  [
    'direct real item',
    '<rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description><item><title>2330 台積電消息</title><link>https://example.test/news</link></item></channel></rss>',
    'ok',
    1,
  ],
  [
    'two direct items',
    '<rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description><item><title>2330 台積電消息</title><link>https://example.test/news</link></item><item><title>2330 台積電消息</title><link>https://example.test/news</link></item></channel></rss>',
    'ok',
    2,
  ],
  ['nonchannel root child', '<rss><other/></rss>', 'not-rss', 0],
  [
    'legal comment PI outside',
    '<!--before--><?fixture ok?><rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss><!--after-->',
    'empty',
    0,
  ],
  [
    'default namespace unsupported',
    '<rss xmlns="urn:fixture" version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>',
    'not-rss',
    0,
  ],
]
const witness = async (name, body, outcome, itemCount) => {
  const requests = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) => {
      const url = String(input)
      requests.push(url)
      if (url.startsWith('https://news.google.com/rss/search?')) return new Response(body)
      if (url.startsWith('https://marketinfo.api.cnyes.com/'))
        return new Response('', { status: 404 })
      throw new Error('UNEXPECTED NETWORK ' + url)
    })
  )
  const start = performance.now()
  const p = await runAnalystReportsPipeline({ code: '2330', name: '台積電' })
  console.log(
    'R3_OBSERVED',
    JSON.stringify({
      name,
      bytes: Buffer.byteLength(body),
      ms: performance.now() - start,
      outcomes: p.rssSourceHealth.sources.map((s) => [s.outcome, s.itemCount]),
      failed: p.rssSourceHealth.failed.length,
      warnings: console.warn.mock.calls.length,
      requests: requests.length,
    })
  )
  expect(p.rssSourceHealth.sources.map((s) => [s.outcome, s.itemCount])).toEqual(
    Array.from({ length: 3 }, () => [outcome, itemCount])
  )
  expect(p.rssSourceHealth.failed).toHaveLength(outcome === 'not-rss' ? 3 : 0)
  expect(console.warn).toHaveBeenCalledTimes(outcome === 'not-rss' ? 1 : 0)
  if (outcome !== 'ok') expect(p.items).toEqual([])
}
describe('Codex R3 independent fetch-layer pipeline', () => {
  it.each(cases)('%s', witness)
})
describe('Codex R3 structural controls', () => {
  it.each(structuralCases)('%s', witness)
})
