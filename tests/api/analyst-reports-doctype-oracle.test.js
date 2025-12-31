// @vitest-environment node
// #1066 FIX3 differential DOCTYPE oracle. Every row's `expat` column is Python stdlib expat's verdict
// (`python3 -I`, xml.parsers.expat 2.6.1, non-validating, no external DTD, no namespace processing) on the exact
// body; `expected` follows from that verdict and the XML 1.0 5th ed. productions, never from the gate's output:
//   expat rejects                               -> 'not-rss' (the invariant: expat-rejected never reads healthy)
//   expat accepts, no internal subset           -> 'empty'   (legal empty RSS stays a healthy empty search)
//   expat accepts, internal subset present      -> 'not-rss' (contract change: every internal subset refused)
// Two rows are version differences, not malformed XML, and are the only expat rejections expected 'empty':
//   'ed5'   — XML 1.0 5th ed. [4] NameStartChar includes #x10000-#xEFFFF; expat keeps the 4th-ed. name tables.
//   'xml11' — XML 1.1 allows a reference to a restricted control character; expat implements XML 1.0 only.
// The fetch layer is stubbed and the real runAnalystReportsPipeline runs, as in the Codex R3 witness.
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

const E =
  '<rss version="2.0"><channel><title>fixture</title><link>https://example.test</link><description>fixture</description></channel></rss>'

// [name, body, expat verdict, internal subset, version difference, expected outcome]
const corpus = [
  ['R3 DTD raw garbage', '<!DOCTYPE rss [garbage]>' + E, 'reject', true, null, 'not-rss'],
  [
    'R3 DTD broken ELEMENT',
    '<!DOCTYPE rss [<!ELEMENT channel (>]>' + E,
    'reject',
    true,
    null,
    'not-rss',
  ],
  [
    'R3 DTD unquoted ENTITY',
    '<!DOCTYPE rss [<!ENTITY fixture value>]>' + E,
    'reject',
    true,
    null,
    'not-rss',
  ],
  ['R3 missing name', '<!DOCTYPE >' + E, 'reject', false, null, 'not-rss'],
  ['R3 missing whitespace', '<!DOCTYPErss>' + E, 'reject', false, null, 'not-rss'],
  ['R3 invalid external ID', '<!DOCTYPE rss BOGUS>' + E, 'reject', false, null, 'not-rss'],
  [
    'R3 trailing garbage',
    '<!DOCTYPE rss SYSTEM "x" garbage>' + E,
    'reject',
    false,
    null,
    'not-rss',
  ],
  ['R3 unquoted system', '<!DOCTYPE rss SYSTEM x>' + E, 'reject', false, null, 'not-rss'],
  ['R3 invalid name start', '<!DOCTYPE 1rss>' + E, 'reject', false, null, 'not-rss'],
  ['R3 public missing system', '<!DOCTYPE rss PUBLIC "x">' + E, 'reject', false, null, 'not-rss'],
  ['name only', '<!DOCTYPE rss>' + E, 'accept', false, null, 'empty'],
  [
    'SYSTEM double-quoted',
    '<!DOCTYPE rss SYSTEM "https://fixture-only.invalid/rss.dtd">' + E,
    'accept',
    false,
    null,
    'empty',
  ],
  [
    'SYSTEM single-quoted',
    "<!DOCTYPE rss SYSTEM 'https://fixture-only.invalid/rss.dtd'>" + E,
    'accept',
    false,
    null,
    'empty',
  ],
  [
    'PUBLIC RSS 0.91',
    '<!DOCTYPE rss PUBLIC "-//Netscape Communications//DTD RSS 0.91//EN" "http://my.netscape.com/publish/formats/rss-0.91.dtd">' +
      E,
    'accept',
    false,
    null,
    'empty',
  ],
  [
    'PUBLIC single-quoted both',
    "<!DOCTYPE rss PUBLIC '-//A//B' 'x.dtd'>" + E,
    'accept',
    false,
    null,
    'empty',
  ],
  [
    'PUBLIC mixed quotes',
    '<!DOCTYPE rss PUBLIC "-//A//B" \'x.dtd\'>' + E,
    'accept',
    false,
    null,
    'empty',
  ],
  ['PUBLIC empty literals', '<!DOCTYPE rss PUBLIC "" "">' + E, 'accept', false, null, 'empty'],
  ['SYSTEM empty literal', '<!DOCTYPE rss SYSTEM "">' + E, 'accept', false, null, 'empty'],
  [
    'tab newline CRLF separators',
    '<!DOCTYPE\trss\nSYSTEM\r\n"x"\t>' + E,
    'accept',
    false,
    null,
    'empty',
  ],
  ['extra spaces around name', '<!DOCTYPE   rss   >' + E, 'accept', false, null, 'empty'],
  [
    'trailing spaces after literal',
    '<!DOCTYPE rss SYSTEM "x"  >' + E,
    'accept',
    false,
    null,
    'empty',
  ],
  ['gt inside system literal', '<!DOCTYPE rss SYSTEM "a>b">' + E, 'accept', false, null, 'empty'],
  [
    'brackets inside system literal',
    '<!DOCTYPE rss SYSTEM "a[b]">' + E,
    'accept',
    false,
    null,
    'empty',
  ],
  ['non-ASCII name', '<!DOCTYPE 名稱>' + E, 'accept', false, null, 'empty'],
  [
    'supplementary-plane name start',
    '<!DOCTYPE \u{10000}rss>' + E,
    'reject',
    false,
    'ed5',
    'empty',
  ],
  ['name with - . _ digits', '<!DOCTYPE rss-1.0_x>' + E, 'accept', false, null, 'empty'],
  ['name with U+00D7', '<!DOCTYPE r×ss>' + E, 'reject', false, null, 'not-rss'],
  [
    'PubidLiteral with brace',
    '<!DOCTYPE rss PUBLIC "a{b}" "x">' + E,
    'reject',
    false,
    null,
    'not-rss',
  ],
  ['PubidLiteral with lt', '<!DOCTYPE rss PUBLIC "a<b" "x">' + E, 'reject', false, null, 'not-rss'],
  [
    'PubidLiteral with tab',
    '<!DOCTYPE rss PUBLIC "a\tb" "x">' + E,
    'reject',
    false,
    null,
    'not-rss',
  ],
  [
    'single-quoted PubidLiteral with apostrophe',
    "<!DOCTYPE rss PUBLIC 'it's' \"x\">" + E,
    'reject',
    false,
    null,
    'not-rss',
  ],
  [
    'double-quoted PubidLiteral with apostrophe',
    '<!DOCTYPE rss PUBLIC "it\'s" "x">' + E,
    'accept',
    false,
    null,
    'empty',
  ],
  [
    'PUBLIC literals not separated',
    '<!DOCTYPE rss PUBLIC "x""y">' + E,
    'reject',
    false,
    null,
    'not-rss',
  ],
  [
    'SYSTEM literal not separated',
    '<!DOCTYPE rss SYSTEM"x">' + E,
    'reject',
    false,
    null,
    'not-rss',
  ],
  ['lowercase SYSTEM', '<!DOCTYPE rss system "x">' + E, 'reject', false, null, 'not-rss'],
  ['lowercase doctype keyword', '<!doctype rss>' + E, 'reject', false, null, 'not-rss'],
  ['SYSTEM missing literal', '<!DOCTYPE rss SYSTEM>' + E, 'reject', false, null, 'not-rss'],
  ['unterminated system literal', '<!DOCTYPE rss SYSTEM "x>' + E, 'reject', false, null, 'not-rss'],
  [
    'two external IDs',
    '<!DOCTYPE rss SYSTEM "x" PUBLIC "y" "z">' + E,
    'reject',
    false,
    null,
    'not-rss',
  ],
  [
    'PUBLIC three literals',
    '<!DOCTYPE rss PUBLIC "x" "y" "z">' + E,
    'reject',
    false,
    null,
    'not-rss',
  ],
  [
    'control char in system literal',
    '<!DOCTYPE rss SYSTEM "a\u0001b">' + E,
    'reject',
    false,
    null,
    'not-rss',
  ],
  ['NBSP as separator', '<!DOCTYPE\u00a0rss>' + E, 'reject', false, null, 'not-rss'],
  [
    'ideographic space separator',
    '<!DOCTYPE rss\u3000SYSTEM "x">' + E,
    'reject',
    false,
    null,
    'not-rss',
  ],
  ['DOCTYPE twice', '<!DOCTYPE rss><!DOCTYPE rss>' + E, 'reject', false, null, 'not-rss'],
  ['DOCTYPE after root', E + '<!DOCTYPE rss>', 'reject', false, null, 'not-rss'],
  [
    'DOCTYPE after XML declaration',
    '<?xml version="1.0"?><!DOCTYPE rss SYSTEM "x">' + E,
    'accept',
    false,
    null,
    'empty',
  ],
  [
    'DOCTYPE before XML declaration',
    '<!DOCTYPE rss><?xml version="1.0"?>' + E,
    'reject',
    false,
    null,
    'not-rss',
  ],
  [
    'malformed DOCTYPE inside comment',
    '<!-- <!DOCTYPE 1rss BOGUS [garbage]> -->' + E,
    'accept',
    false,
    null,
    'empty',
  ],
  [
    'comment between DOCTYPE and root',
    '<!DOCTYPE rss SYSTEM "x"><!-- c -->' + E,
    'accept',
    false,
    null,
    'empty',
  ],
  ['legal empty internal subset', '<!DOCTYPE rss []>' + E, 'accept', true, null, 'not-rss'],
  [
    'legal subset unreferenced entity',
    '<!DOCTYPE rss [<!ENTITY fixture "fixture value">]>' + E,
    'accept',
    true,
    null,
    'not-rss',
  ],
  [
    'legal subset after SYSTEM id',
    '<!DOCTYPE rss SYSTEM "x" [<!ELEMENT rss ANY>]>' + E,
    'accept',
    true,
    null,
    'not-rss',
  ],
  ['legal subset comment only', '<!DOCTYPE rss [<!-- c -->]>' + E, 'accept', true, null, 'not-rss'],
  [
    'XML 1.1 control-character reference',
    '<?xml version="1.1"?>' +
      E.replace('<description>fixture</description>', '<description>&#x1;</description>'),
    'reject',
    false,
    'xml11',
    'empty',
  ],
]

describe('DOCTYPE differential corpus: table invariants', () => {
  it('has at least 30 rows with unique names', () => {
    expect(corpus.length).toBeGreaterThanOrEqual(30)
    expect(new Set(corpus.map(([name]) => name)).size).toBe(corpus.length)
  })
  it('expected follows from the expat verdict and the internal-subset contract, with only the listed version differences exempt', () => {
    for (const [name, , expat, internalSubset, versionDifference, expected] of corpus) {
      const derived = versionDifference
        ? 'empty'
        : expat === 'reject' || internalSubset
          ? 'not-rss'
          : 'empty'
      expect({ name, expected }).toEqual({ name, expected: derived })
    }
    expect(
      corpus.filter(([, , , , versionDifference]) => versionDifference).map(([name]) => name)
    ).toEqual(['supplementary-plane name start', 'XML 1.1 control-character reference'])
  })
})

describe('DOCTYPE differential corpus: real pipeline', () => {
  it.each(corpus)('%s', async (name, body, expat, internalSubset, versionDifference, expected) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input)
        if (url.startsWith('https://news.google.com/rss/search?')) return new Response(body)
        if (url.startsWith('https://marketinfo.api.cnyes.com/'))
          return new Response('', { status: 404 })
        throw new Error('UNEXPECTED NETWORK ' + url)
      })
    )
    const payload = await runAnalystReportsPipeline({ code: '2330', name: '台積電' })
    const outcomes = payload.rssSourceHealth.sources.map((s) => [s.outcome, s.itemCount])
    console.log(
      'DOCTYPE_ORACLE',
      JSON.stringify({ name, expat, internalSubset, versionDifference, expected, outcomes })
    )
    expect(outcomes).toEqual(Array.from({ length: 3 }, () => [expected, 0]))
    expect(payload.rssSourceHealth.failed).toHaveLength(expected === 'not-rss' ? 3 : 0)
    expect(console.warn).toHaveBeenCalledTimes(expected === 'not-rss' ? 1 : 0)
    expect(payload.items).toEqual([])
  })
})
