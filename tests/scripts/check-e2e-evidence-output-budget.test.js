// @vitest-environment node
// @ts-check
// #1364: observe the same contract the tracked-tree case executes, independently of test registration.
// Threat model: accidental regressions that reintroduce an unbudgeted real scan.
// R3 also blocks known import bypasses; new deliberate bypasses (e.g. intermediary modules,
// eval or Reflect) are outside this witness's scope, per the #1364 Arbiter ruling.
import { readFileSync } from 'node:fs'
import { Linter } from 'eslint'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { trackedTreeTest } from './fixtures/tracked-tree-scan.mjs'

const SUMMARY_PARTS = [
  'OK · 700 tracked test sources',
  '12 path-writing .screenshot calls, all through guardScreenshotOptions(…)',
  '2 consumer wirings intact',
  '2 Playwright configs load the screenshot chokepoint first',
  '30 repo modules imported by browser code checked under rule 3 (12 npm packages / Node built-ins not followed)',
]
const SUMMARY = SUMMARY_PARTS.join(' · ')
const { requests } = vi.hoisted(() => ({ requests: [] }))
vi.mock('node:child_process', () => ({
  execFileSync: () => SUMMARY,
  execFile: (file, args, options, callback) => {
    requests.push({ file, args, options, callback })
    return { pid: 12345 }
  },
}))
beforeEach(() => requests.splice(0))

// Require a pending Promise and exactly one subprocess request before driving the callback.
// Rollbacks fail data assertions here, rather than failing on a missing callback or a timeout.
async function start() {
  expect(trackedTreeTest).toBeDefined()
  const run = trackedTreeTest.run()
  expect(run).toBeInstanceOf(Promise)
  let settled = false
  run.then(
    () => {
      settled = true
    },
    () => {
      settled = true
    }
  )
  await Promise.resolve()
  expect(settled).toBe(false)
  expect(requests).toHaveLength(1)
  return { run, request: requests[0] }
}

describe('#1364 tracked-tree test subprocess contract', () => {
  // Wiring and behavior are complementary: the main case must consume the verified contract.
  // ESLint is a declared dependency and parses without evaluating the main test or a Vitest shim.
  it('the real tracked-tree case consumes both contract fields', () => {
    const registrations = []
    const imports = []
    const source = readFileSync(
      new URL('./check-e2e-evidence-output.test.js', import.meta.url),
      'utf8'
    )
    const messages = new Linter().verify(source, [
      {
        languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
        plugins: {
          witness: {
            rules: {
              registration: {
                create: (context) => ({
                  // Every route to the fixture or to a subprocess is pinned, not just one binding.
                  ImportDeclaration(node) {
                    const source = node.source.value
                    if (
                      ![
                        './fixtures/tracked-tree-scan.mjs',
                        'node:child_process',
                        'child_process',
                      ].includes(source)
                    )
                      return
                    imports.push(
                      `${source}#${node.specifiers.map((s) => s.imported?.name ?? s.type).join(',')}`
                    )
                  },
                  ImportExpression() {
                    imports.push('import()')
                  },
                  CallExpression(node) {
                    const [, callback, budget] = node.arguments
                    if (node.callee.type !== 'Identifier' || node.callee.name !== 'it') return
                    if (callback?.object?.name !== 'trackedTreeTest') return
                    const scope = context.sourceCode.getScope(node)
                    const resolve = (identifier) =>
                      scope.references.find((ref) => ref.identifier === identifier)?.resolved
                    const binding = resolve(callback.object)
                    const readOnlyFields = binding?.references.every((ref) => {
                      const member = ref.identifier.parent
                      if (
                        !ref.isReadOnly() ||
                        member.type !== 'MemberExpression' ||
                        member.object !== ref.identifier ||
                        member.computed ||
                        !['run', 'timeout'].includes(member.property.name) ||
                        // run executes the real scanner: only the budgeted registration may consume it.
                        (member.property.name === 'run' && member !== callback)
                      )
                        return false
                      // Follow write-target syntax, not arbitrary ancestors: computed keys and
                      // destructuring defaults can read a field even inside an assignment's LHS.
                      let target = member
                      let parent = target.parent
                      while (
                        (parent.type === 'MemberExpression' && parent.object === target) ||
                        (parent.type === 'Property' &&
                          parent.value === target &&
                          parent.parent.type === 'ObjectPattern') ||
                        [
                          'ObjectPattern',
                          'ArrayPattern',
                          'RestElement',
                          'ChainExpression',
                        ].includes(parent.type) ||
                        (parent.type === 'AssignmentPattern' && parent.left === target)
                      ) {
                        target = parent
                        parent = target.parent
                      }
                      return !(
                        (parent.type === 'AssignmentExpression' && parent.left === target) ||
                        parent.type === 'UpdateExpression' ||
                        (parent.type === 'UnaryExpression' && parent.operator === 'delete') ||
                        (['ForInStatement', 'ForOfStatement'].includes(parent.type) &&
                          parent.left === target)
                      )
                    })
                    registrations.push({
                      callback: callback.property?.name,
                      budgetObject: budget?.object?.name,
                      budgetField: budget?.property?.name,
                      bindings: binding?.defs.map((def) =>
                        def.type === 'ImportBinding'
                          ? `${def.parent.source.value}#${def.node.imported?.name}`
                          : def.type
                      ),
                      sameBinding: Boolean(binding) && resolve(budget?.object) === binding,
                      readOnlyFields,
                    })
                  },
                }),
              },
            },
          },
        },
        rules: { 'witness/registration': 'error' },
      },
    ])
    expect(messages).toEqual([])
    expect(imports).toEqual(['./fixtures/tracked-tree-scan.mjs#trackedTreeTest'])
    expect(registrations).toEqual([
      {
        callback: 'run',
        budgetObject: 'trackedTreeTest',
        budgetField: 'timeout',
        bindings: ['./fixtures/tracked-tree-scan.mjs#trackedTreeTest'],
        sameBinding: true,
        readOnlyFields: true,
      },
    ])
  })

  it('waits for the real callback and budgets the child before the runner', async () => {
    const { run, request } = await start()
    expect(request.file).toBe(process.execPath)
    expect(request.args).toEqual(['scripts/check-e2e-evidence-output.mjs'])
    expect(request.options).toEqual({ encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL' })
    expect(trackedTreeTest.timeout).toBe(270000)
    request.callback(null, SUMMARY, '')
    await expect(run).resolves.toBeUndefined()
  })

  it.each(SUMMARY_PARTS.map((part, index) => [index + 1, part]))(
    'requires summary clause %i (%s)',
    async (_index, part) => {
      const { run, request } = await start()
      request.callback(null, SUMMARY_PARTS.filter((value) => value !== part).join(' · '), '')
      await expect(run).rejects.toMatchObject({ name: 'AssertionError' })
    }
  )

  it('names a terminated scan, its configured budget and stderr while retaining cause', async () => {
    const { run, request } = await start()
    const cause = Object.assign(new Error('Command failed'), {
      killed: true,
      signal: 'SIGKILL',
      code: null,
    })
    request.callback(cause, '', 'scanner diagnostic sentinel')
    await expect(run).rejects.toMatchObject({
      message:
        'check-e2e-evidence-output tracked-tree scan terminated (budget 240000ms): scanner diagnostic sentinel',
      cause,
    })
  })

  it('reports external SIGKILL with its signal rather than a budget diagnosis', async () => {
    const { run, request } = await start()
    const cause = Object.assign(new Error('Command failed'), {
      killed: false,
      signal: 'SIGKILL',
      code: null,
    })
    request.callback(cause, '', 'external kill sentinel')
    await expect(run).rejects.toMatchObject({
      message:
        'check-e2e-evidence-output tracked-tree scan failed (signal SIGKILL): external kill sentinel',
      cause,
    })
  })

  it('reports exit 1 as a scan failure, preserving stderr and cause', async () => {
    const { run, request } = await start()
    const cause = Object.assign(new Error('Command failed'), {
      killed: false,
      signal: null,
      code: 1,
    })
    request.callback(cause, '', 'unguarded screenshot sentinel')
    await expect(run).rejects.toMatchObject({
      message:
        'check-e2e-evidence-output tracked-tree scan failed (exit 1): unguarded screenshot sentinel',
      cause,
    })
  })

  it('uses the original command failure when stderr is empty', async () => {
    const { run, request } = await start()
    const cause = Object.assign(new Error('command failure sentinel'), {
      killed: false,
      signal: null,
      code: 1,
    })
    request.callback(cause, '', '')
    await expect(run).rejects.toMatchObject({
      message:
        'check-e2e-evidence-output tracked-tree scan failed (exit 1): command failure sentinel',
      cause,
    })
  })
})
