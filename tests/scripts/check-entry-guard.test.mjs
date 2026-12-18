// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { unsafeLines } from '../../scripts/check-entry-guard.mjs'

it('runs the entry guard once in the static verification chain', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
  const steps = scripts['verify:local:static'].split(' && ')
  expect(steps.filter((step) => step === 'npm run check:entry-guard')).toHaveLength(1)
  expect(scripts['check:entry-guard'].split(' && ')[0]).toBe('node scripts/check-entry-guard.mjs')
})

it('finds direct argv comparisons across lines and in either order', () => {
  expect(
    unsafeLines(`if (process.argv[1] &&
    import.meta.url === pathToFileURL(process.argv[1]).href) main()
    const skip = url.pathToFileURL( /* entry */ process.argv[1] ).href
      !== (import.meta.url)
  `)
  ).toEqual([2, 3])
})

it('ignores documentation, strings, resolved paths and the shared guard', () => {
  expect(
    unsafeLines(`
    // import.meta.url === pathToFileURL(process.argv[1]).href
    const example = "import.meta.url === pathToFileURL(process.argv[1]).href"
    if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main()
    if (isMainModule(import.meta.url)) main()
  `)
  ).toEqual([])
})
