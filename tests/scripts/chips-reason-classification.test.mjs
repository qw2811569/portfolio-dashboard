import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { splitStaticChain } from '../../scripts/ci-static-without-launcher.mjs'
import { inspectClassification } from '../../scripts/check-chips-reason-classification.mjs'

const read = (p) => readFileSync(p, 'utf8')
it('covers the default production closure, native timeout and separate unavailable set', () => {
  const result = inspectClassification()
  expect(result.status).toBe('PASS')
  expect(new Set(result.sites.map((s) => s.code))).toEqual(
    new Set([...result.classes.failures, ...result.classes.unavailable, 'unsupported_dataset'])
  )
  expect(result.symbols).toContain('api/_lib/twse-market-data.js:fetchInstitutionalInvestors')
  expect(result.symbols).toContain('api/_lib/finmind-governor.js:queryFinMindDataset')
})
it.each(['api/_lib/finmind-governor.js', 'api/_lib/twse-market-data.js'])(
  'new reachable unclassified throw-site in %s makes gate RED without editing the table',
  (path) => {
    const symbol = path.includes('governor')
      ? 'const config = getFinMindDatasetConfig(datasetKey)'
      : "const key = requestedDate ? requestedDate.replace(/-/g, '') : formatTaipeiYmdCompact()"
    const result = inspectClassification((p) =>
      p === path
        ? read(p).replace(
            symbol,
            `if (Date.now() > 0) throw Object.assign(new Error('mutation fixture'), { code: 'new_unclassified_throw_site' });\n${symbol}`
          )
        : read(p)
    )
    expect(result.status).toBe('FAIL')
    expect(result.failures.join('\n')).toContain('new_unclassified_throw_site')
  }
)
it('follows a newly referenced local helper rather than scanning a frozen code list', () => {
  const path = 'api/_lib/finmind-governor.js'
  const result = inspectClassification((p) =>
    p !== path
      ? read(p)
      : read(p).replace(
          'const config = getFinMindDatasetConfig(datasetKey)',
          'newFailureHelper(); const config = getFinMindDatasetConfig(datasetKey)'
        ) +
        "\nfunction newFailureHelper() { throw Object.assign(new Error('mutation'), { code: 'new_helper_failure' }) }\n"
  )
  expect(result.failures.join('\n')).toContain('new_helper_failure')
})

it('constant-bound new code still requires classification', () => {
  const path = 'api/_lib/finmind-governor.js'
  const result = inspectClassification((p) =>
    p !== path
      ? read(p)
      : read(p).replace(
          'const config = getFinMindDatasetConfig(datasetKey)',
          "const newCode = 'new_constant_code'; if (datasetKey === 'price') throw Object.assign(new Error('mutation'), { code: newCode }); const config = getFinMindDatasetConfig(datasetKey)"
        )
  )
  expect(result.failures.join('\n')).toContain('new_constant_code')
})

it('CI replay includes the new gate from the local static chain', () => {
  const pkg = JSON.parse(read('package.json'))
  expect(splitStaticChain(pkg)).toContain('npm run check:chips-reason-classification')
  expect(pkg.scripts['check:chips-reason-classification']).toContain(
    'tests/scripts/chips-reason-classification.test.mjs'
  )
})

it('new throw using the error class implicit unknown default is rejected', () => {
  const path = 'api/_lib/finmind-governor.js'
  expect(() =>
    inspectClassification((p) =>
      p !== path
        ? read(p)
        : read(p).replace(
            'const config = getFinMindDatasetConfig(datasetKey)',
            "if (datasetKey === 'price') throw new FinMindApiError('mutation'); const config = getFinMindDatasetConfig(datasetKey)"
          )
    )
  ).toThrow('implicit FinMindApiError unknown code')
})
