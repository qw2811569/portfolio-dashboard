// #1139 the read boundary: strict JSON, the schema engine, and the module boundary that keeps raw
// GitHub answers out of merge-pr.mjs (design `.tmp/merge-pr-transient/discussion.md` C⁗／D⁗, R12–R22).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import * as boundary from '../../scripts/lib/gh-projected.mjs'
import { ResponseShapeError } from '../../scripts/lib/gh-read-errors.mjs'
import {
  JsonInexactNumber,
  parseStrictJson,
  project,
} from '../../scripts/lib/strict-json-projection.mjs'

const ROOT = process.cwd()
const MERGE_PR_SOURCE = readFileSync(resolve(ROOT, 'scripts/merge-pr.mjs'), 'utf8')
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const BACKSLASH = String.fromCharCode(92)

describe('module boundary (D⁗-4／5): merge-pr.mjs never holds a raw response', () => {
  it('gh-projected exports exactly readProjected, ghMutate, the eight schemas and the error types', () => {
    expect(Object.keys(boundary).sort()).toEqual(
      [
        'readProjected',
        'ghMutate',
        'PR_VIEW',
        'PR_IDENTITY',
        'LANE_SOURCE',
        'CHECK_RUNS',
        'COMBINED_STATUS',
        'MERGE_STATE',
        'AFTER_MERGE',
        'RULESETS',
        'MergePrReadError',
        'TransientGhError',
        'BudgetExhaustedError',
        'RateLimitedGhError',
        'GhPermanentError',
        'GhLaunchError',
        'ResponseShapeError',
        'PolicyConflictError',
      ].sort()
    )
  })

  // A literal scan, deliberately simple: it stops the ACCIDENT (someone parsing a stdout or
  // spawning gh directly while editing merge-pr), not deliberate obfuscation such as
  // globalThis['JS'+'ON'] — that is code review's job (threat model signed in Codex R21).
  it.each([
    'JSON',
    'parseStrictJson',
    'ghRead',
    'spawnSync(GH',
    'GH_BIN',
    'strict-json-projection',
  ])('merge-pr.mjs does not contain %s', (needle) => {
    const lines = MERGE_PR_SOURCE.split('\n')
      .map((line, index) => [index + 1, line])
      .filter(([, line]) => line.includes(needle))
    expect(lines, `${needle} found in scripts/merge-pr.mjs`).toEqual([])
  })

  it('every GitHub read in merge-pr.mjs goes through readProjected with one of the schemas', () => {
    const reads = [...MERGE_PR_SOURCE.matchAll(/readProjected\(/g)].length
    expect(reads).toBeGreaterThanOrEqual(8)
    for (const schema of [
      'PR_VIEW',
      'PR_IDENTITY',
      'LANE_SOURCE',
      'CHECK_RUNS',
      'COMBINED_STATUS',
      'MERGE_STATE',
      'AFTER_MERGE',
      'RULESETS',
    ]) {
      expect(MERGE_PR_SOURCE, `${schema} is never used`).toMatch(
        new RegExp(`\\b${schema},\\s*\\n?\\s*clock`)
      )
    }
  })
})

describe('parseStrictJson (C⁗-1／C⁗-4)', () => {
  const parse = (text) => parseStrictJson(text, 'test')

  it('parses ordinary JSON into null-prototype objects', () => {
    const value = parse('{"a":[1,"x",true,false,null],"b":{"c":"d"}}')
    expect(Object.getPrototypeOf(value)).toBe(null)
    expect({ ...value, b: { ...value.b } }).toEqual({
      a: [1, 'x', true, false, null],
      b: { c: 'd' },
    })
  })

  it.each([
    ['a plain duplicate key', '{"nodes":[],"nodes":[]}'],
    ['a duplicate spelled with an escape', `{"nodes":[],"n${BACKSLASH}u006fdes":[]}`],
    ['a nested duplicate', '{"a":{"b":1,"b":2}}'],
  ])('rejects %s', (_label, text) => {
    expect(() => parse(text)).toThrow(ResponseShapeError)
    expect(() => parse(text)).toThrow(/重複/)
  })

  it('keeps a __proto__ key as an own data property instead of swallowing it', () => {
    const value = parse('{"__proto__":{"x":1},"y":2}')
    expect(Object.keys(value)).toEqual(['__proto__', 'y'])
    expect(() => parse('{"__proto__":1,"__proto__":2}')).toThrow(/重複/)
  })

  it.each([
    ['trailing content', '{"a":1} x'],
    ['two values', '{} {}'],
    ['a trailing comma', '{"a":1,}'],
    ['a leading plus', '+1'],
    ['a bare dot number', '.5'],
    ['a leading zero', '01'],
    ['an unescaped control character', `"a${String.fromCharCode(1)}b"`],
    ['a bad escape', `"${BACKSLASH}x"`],
    ['a short unicode escape', `"${BACKSLASH}u12"`],
    ['single quotes', "{'a':1}"],
    ['empty input', ''],
    ['NaN', 'NaN'],
  ])('rejects %s', (_label, text) => {
    expect(() => parse(text)).toThrow(ResponseShapeError)
  })

  it('decodes escapes and surrogate pairs', () => {
    expect(parse(`"${BACKSLASH}u0041${BACKSLASH}n${BACKSLASH}ud83d${BACKSLASH}ude00"`)).toBe(
      'A\n😀'
    )
  })

  it.each([
    ['15368', 15368],
    ['-3', -3],
    ['0', 0],
    ['9007199254740991', Number.MAX_SAFE_INTEGER],
  ])('keeps the integer lexeme %s as a number', (text, expected) => {
    expect(parse(text)).toBe(expected)
  })

  it.each(['15368.0000000000001', '1.0', '1e0', '1e-999', '9007199254740993', '0.5', '-1E+2'])(
    'turns %s into a JsonInexactNumber that is not a number',
    (text) => {
      const value = parse(text)
      expect(value).toBeInstanceOf(JsonInexactNumber)
      expect(typeof value).not.toBe('number')
      expect(value.lexeme).toBe(text)
      expect(Object.isFrozen(value)).toBe(true)
    }
  )

  it('rejects nesting beyond the depth limit instead of overflowing the stack', () => {
    expect(() => parse('['.repeat(300) + ']'.repeat(300))).toThrow(/巢狀超過/)
  })
})

// ── the schema engine ──────────────────────────────────────────────────────────────────────────

/** one valid response per schema; nullable objects are non-null so the walk reaches their leaves */
const SAMPLES = {
  PR_VIEW: { headRefOid: SHA_A, baseRefName: 'main', headRefName: 'topic', state: 'OPEN' },
  PR_IDENTITY: { headRefOid: SHA_A, baseRefOid: SHA_B },
  LANE_SOURCE: { headRefOid: SHA_A, body: 'approved source', state: 'OPEN', baseRefName: 'main' },
  CHECK_RUNS: {
    check_runs: [
      {
        id: 1,
        name: 'verify-local',
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-10-01T00:00:00Z',
        completed_at: '2026-10-01T00:05:00Z',
        app: { id: 15368 },
      },
    ],
    total_count: 1,
  },
  COMBINED_STATUS: {
    statuses: [
      {
        id: 2,
        context: 'ci',
        state: 'success',
        created_at: '2026-10-01T00:00:00Z',
        updated_at: '2026-10-01T00:01:00Z',
      },
    ],
    total_count: 1,
  },
  MERGE_STATE: { headRefOid: SHA_A, mergeStateStatus: 'CLEAN' },
  AFTER_MERGE: { state: 'MERGED', mergeCommit: { oid: SHA_B } },
  RULESETS: {
    data: {
      repository: {
        rulesets: {
          pageInfo: { hasNextPage: false },
          nodes: [
            {
              enforcement: 'ACTIVE',
              rules: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  {
                    parameters: {
                      __typename: 'RequiredStatusChecksParameters',
                      requiredStatusChecks: [{ context: 'verify-local', integrationId: 15368 }],
                    },
                  },
                  { parameters: { __typename: 'DeletionParameters' } },
                ],
              },
            },
          ],
        },
      },
    },
  },
}
const SCHEMA_NAMES = Object.keys(SAMPLES)

const clone = (value) => structuredClone(value)

/**
 * walk schema and sample together; returns every leaf position as [path[], leaf, nullable] — `nullable` when the leaf
 * itself is wrapped in nullable(...) (e.g. integrationId), so null is a legal value there
 */
function leafPositions(schema, value, path = []) {
  switch (schema.kind) {
    case 'leaf':
      return [[path, schema, false]]
    case 'nullable':
      if (schema.inner.kind === 'leaf') return [[path, schema.inner, true]]
      return value === null ? [] : leafPositions(schema.inner, value, path)
    case 'array':
      return value.flatMap((item, index) => leafPositions(schema.item, item, [...path, index]))
    case 'obj':
      return Object.entries(schema.shape).flatMap(([key, child]) =>
        leafPositions(child, value[key], [...path, key])
      )
    case 'typename': {
      const branch = schema.branches[value.__typename] ?? schema.other
      return leafPositions(branch, value, path)
    }
    case 'graphql':
      return leafPositions(schema.data, value.data, [...path, 'data'])
    default:
      throw new Error(`unknown kind ${schema.kind}`)
  }
}

function setAt(root, path, replacement) {
  const copy = clone(root)
  let node = copy
  for (const key of path.slice(0, -1)) node = node[key]
  const last = path.at(-1)
  if (replacement === MISSING) delete node[last]
  else node[last] = replacement
  return copy
}
const MISSING = Symbol('missing')

/**
 * What each FIELD must accept, written here from the contract (decision C‴／C⁗／D⁗, R22) — chosen by schema name and
 * field path, never by the production leaf or its nullable wrapper (Codex #1139 R27: filtering candidates through the
 * production predicate hid a loosened leaf; R29 Q04: choosing the rule by the production leaf still let a field
 * re-declared as nullable pass). A field not in this table, or a table entry the schema no longer has, is a failure.
 */
const RULES = {
  string: (v) => typeof v === 'string',
  'nullable-string': (v) => v === null || typeof v === 'string',
  sha: (v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v),
  'safe-int': (v) => typeof v === 'number' && Number.isSafeInteger(v),
  'nullable-int32': (v) =>
    v === null ||
    (typeof v === 'number' && Number.isInteger(v) && v >= -(2 ** 31) && v <= 2 ** 31 - 1),
  boolean: (v) => v === true || v === false,
  context: (v) => typeof v === 'string' && v.length > 0 && v.trim() === v,
  'graphql-name': (v) => typeof v === 'string' && /^[_A-Za-z][_0-9A-Za-z]*$/.test(v),
  timestamp: (v) => v === null || (typeof v === 'string' && !Number.isNaN(new Date(v).getTime())),
  'pr-state': (v) => typeof v === 'string' && ['OPEN', 'CLOSED', 'MERGED'].includes(v),
  enforcement: (v) => typeof v === 'string' && ['ACTIVE', 'DISABLED', 'EVALUATE'].includes(v),
}
const RULESET_NODE = 'data.repository.rulesets.nodes[]'
const RULE_NODE = `${RULESET_NODE}.rules.nodes[]`
const FIELD_CONTRACT = {
  PR_VIEW: {
    headRefOid: 'sha',
    baseRefName: 'string',
    headRefName: 'string',
    state: 'pr-state',
  },
  PR_IDENTITY: { headRefOid: 'sha', baseRefOid: 'sha' },
  LANE_SOURCE: { headRefOid: 'sha', body: 'string', state: 'string', baseRefName: 'string' },
  CHECK_RUNS: {
    'check_runs[].id': 'safe-int',
    'check_runs[].name': 'string',
    'check_runs[].status': 'string',
    'check_runs[].conclusion': 'nullable-string',
    'check_runs[].started_at': 'timestamp',
    'check_runs[].completed_at': 'timestamp',
    'check_runs[].app.id': 'safe-int',
    total_count: 'safe-int',
  },
  COMBINED_STATUS: {
    'statuses[].id': 'safe-int',
    'statuses[].context': 'string',
    'statuses[].state': 'string',
    'statuses[].created_at': 'timestamp',
    'statuses[].updated_at': 'timestamp',
    total_count: 'safe-int',
  },
  MERGE_STATE: { headRefOid: 'sha', mergeStateStatus: 'string' },
  AFTER_MERGE: { state: 'pr-state', 'mergeCommit.oid': 'sha' },
  RULESETS: {
    'data.repository.rulesets.pageInfo.hasNextPage': 'boolean',
    [`${RULESET_NODE}.enforcement`]: 'enforcement',
    [`${RULESET_NODE}.rules.pageInfo.hasNextPage`]: 'boolean',
    [`${RULE_NODE}.parameters.__typename`]: 'graphql-name',
    [`${RULE_NODE}.parameters.requiredStatusChecks[].context`]: 'context',
    [`${RULE_NODE}.parameters.requiredStatusChecks[].integrationId`]: 'nullable-int32',
  },
}
/** `check_runs.0.app.id` → `check_runs[].app.id` */
const fieldPath = (path) =>
  path.reduce(
    (out, key) => (typeof key === 'number' ? `${out}[]` : out ? `${out}.${key}` : key),
    ''
  )
function contractRule(name, path) {
  const kind = FIELD_CONTRACT[name]?.[fieldPath(path)]
  if (!kind) throw new Error(`${name} ${fieldPath(path)} has no entry in FIELD_CONTRACT`)
  return RULES[kind]
}

/** values offered to every leaf; the independent rule above decides which must be accepted and which refused */
const CANDIDATES = [
  ['a one-element array', ['OPEN']],
  ['an object', { value: 'x' }],
  ['an inexact number', parseStrictJson('15368.0000000000001', 'test')],
  ['null', null],
  ['true', true],
  ['a small integer', 7],
  ['zero', 0],
  ['a fraction', 1.5],
  ['the lowest int32', -(2 ** 31)],
  ['below int32 (R27 N02)', -(2 ** 31) - 1],
  ['above int32', 2 ** 31],
  ['an unsafe integer', 2 ** 53],
  ['a plain word', 'x'],
  ['an empty string', ''],
  ['a padded context (R27 N03)', ' ci '],
  ['a name with a space', 'Bad Name'],
  ['an unparsable date (R27 N04)', 'not a date'],
  ['an ISO timestamp', '2026-10-01T00:00:00Z'],
  ['a lower-case SHA', 'c'.repeat(40)],
  // Codex R31_E: a SHA spelled with digits too — a regex narrowed to a–f refused it and nothing turned red
  ['a lower-case SHA with digits', '0123456789abcdef0123456789abcdef01234567'],
  ['an upper-case SHA', 'C'.repeat(40)],
  ['a 39-hex SHA', 'c'.repeat(39)],
  // every member of every enum the contract names (Codex R31_D: DISABLED was never offered, so dropping it survived)
  ['PR state OPEN', 'OPEN'],
  ['PR state CLOSED', 'CLOSED'],
  ['PR state MERGED', 'MERGED'],
  ['enforcement ACTIVE', 'ACTIVE'],
  ['enforcement DISABLED', 'DISABLED'],
  ['enforcement EVALUATE', 'EVALUATE'],
]

describe('schema engine (D⁗-1～3, R22)', () => {
  it.each(SCHEMA_NAMES)(
    '%s: the sample projects and the output is frozen all the way down',
    (name) => {
      const out = project(boundary[name], clone(SAMPLES[name]), 'test')
      const frozen = (value) =>
        value === null || typeof value !== 'object'
          ? true
          : Object.isFrozen(value) && Object.values(value).every(frozen)
      expect(frozen(out)).toBe(true)
    }
  )

  it.each(SCHEMA_NAMES)(
    '%s: every leaf accepts exactly what the independent rule accepts, and refuses a missing key',
    (name) => {
      const schema = boundary[name]
      const positions = leafPositions(schema, SAMPLES[name])
      expect(positions.length).toBeGreaterThan(0)
      let refused = 0
      for (const [path] of positions) {
        const accepts = contractRule(name, path)
        // parameters.__typename picks the branch, so a different valid name is a different (rejected) shape
        const picksBranch = path.at(-1) === '__typename'
        for (const [label, value] of CANDIDATES) {
          const attempt = () => project(schema, setAt(SAMPLES[name], path, value), 'test')
          if (!accepts(value)) {
            refused += 1
            expect(attempt, `${name} ${path.join('.')} accepted ${label}`).toThrow(
              ResponseShapeError
            )
          } else if (!picksBranch) {
            expect(attempt, `${name} ${path.join('.')} refused ${label}`).not.toThrow()
            // accepted means passed through as is (Codex R31_F: -1 rewritten to 0 still type-checked)
            const projected = path.reduce((node, key) => node[key], attempt())
            expect(projected, `${name} ${path.join('.')} rewrote ${label}`).toBe(value)
          }
        }
        expect(
          () => project(schema, setAt(SAMPLES[name], path, MISSING), 'test'),
          `${name} ${path.join('.')} accepted a missing key`
        ).toThrow(ResponseShapeError)
      }
      expect(refused).toBeGreaterThanOrEqual(positions.length * 5)
    }
  )

  it.each(SCHEMA_NAMES)('%s: every projected leaf satisfies the independent rule', (name) => {
    const out = project(boundary[name], clone(SAMPLES[name]), 'test')
    for (const [path] of leafPositions(boundary[name], SAMPLES[name])) {
      const value = path.reduce((node, key) => node[key], out)
      expect(contractRule(name, path)(value), `${name} ${path.join('.')}`).toBe(true)
    }
  })

  it.each(SCHEMA_NAMES)(
    '%s: the schema has exactly the fields the contract table lists',
    (name) => {
      const visited = new Set(
        leafPositions(boundary[name], SAMPLES[name]).map(([path]) => fieldPath(path))
      )
      expect([...visited].sort()).toEqual(Object.keys(FIELD_CONTRACT[name]).sort())
    }
  )

  // Codex R29: two fields whose type is fixed here, independent of how the schema declares them
  it.each([
    ['a string', 'main', true],
    ['null', null, false],
  ])('PR_VIEW.baseRefName: %s is %s', (_label, value, accepted) => {
    const attempt = () =>
      project(boundary.PR_VIEW, setAt(SAMPLES.PR_VIEW, ['baseRefName'], value), 'test')
    if (accepted) expect(attempt).not.toThrow()
    else expect(attempt).toThrow(ResponseShapeError)
  })

  const INTEGRATION_ID = [
    'data',
    'repository',
    'rulesets',
    'nodes',
    0,
    'rules',
    'nodes',
    0,
    'parameters',
    'requiredStatusChecks',
    0,
    'integrationId',
  ]
  it.each([
    [null, true],
    [-(2 ** 31), true],
    [2 ** 31 - 1, true],
    [-1, true],
    [0, true],
    [-(2 ** 31) - 1, false],
    [2 ** 31, false],
    ['1', false],
    [1.5, false],
  ])('RULESETS requiredStatusChecks[].integrationId = %s accepted: %s', (value, accepted) => {
    const attempt = () =>
      project(boundary.RULESETS, setAt(SAMPLES.RULESETS, INTEGRATION_ID, value), 'test')
    if (accepted) expect(INTEGRATION_ID.reduce((node, key) => node[key], attempt())).toBe(value)
    else expect(attempt).toThrow(ResponseShapeError)
  })

  // the five loosened leaves Codex R27 showed the old matrix could not see, by name
  it.each([
    ['N01 a boolean as a string', 'PR_VIEW', ['baseRefName'], true],
    [
      'N02 below int32',
      'RULESETS',
      [
        'data',
        'repository',
        'rulesets',
        'nodes',
        0,
        'rules',
        'nodes',
        0,
        'parameters',
        'requiredStatusChecks',
        0,
        'integrationId',
      ],
      -(2 ** 31) - 1,
    ],
    [
      'N03 a padded context',
      'RULESETS',
      [
        'data',
        'repository',
        'rulesets',
        'nodes',
        0,
        'rules',
        'nodes',
        0,
        'parameters',
        'requiredStatusChecks',
        0,
        'context',
      ],
      ' ci ',
    ],
    ['N04 an unparsable timestamp', 'CHECK_RUNS', ['check_runs', 0, 'started_at'], 'not a date'],
    ['N05 an enum wrapped in an array', 'PR_VIEW', ['state'], ['OPEN']],
  ])('R27 %s is refused', (_label, name, path, value) => {
    expect(() => project(boundary[name], setAt(SAMPLES[name], path, value), 'test')).toThrow(
      ResponseShapeError
    )
  })

  it.each(SCHEMA_NAMES)('%s: a root of the wrong type is rejected', (name) => {
    for (const root of [[], 'x', 1, null, true]) {
      expect(() => project(boundary[name], root, 'test')).toThrow(ResponseShapeError)
    }
  })

  /** add an unknown key next to every object in the value */
  function sprinkleExtraKeys(value) {
    if (Array.isArray(value)) return value.map(sprinkleExtraKeys)
    if (value === null || typeof value !== 'object') return value
    const out = { status_override: ['completed'], nested: { deep: { raw: 1 } } }
    for (const [key, child] of Object.entries(value)) out[key] = sprinkleExtraKeys(child)
    return out
  }

  /** the key set of an output must be exactly what the schema declares, recursively */
  function expectOnlyDeclaredKeys(schema, out, path = '$') {
    switch (schema.kind) {
      case 'leaf':
        expect(out === null || typeof out !== 'object', `${path} leaked an object`).toBe(true)
        return
      case 'nullable':
        if (out !== null) expectOnlyDeclaredKeys(schema.inner, out, path)
        return
      case 'array':
        out.forEach((item, index) => expectOnlyDeclaredKeys(schema.item, item, `${path}[${index}]`))
        return
      case 'obj':
        expect(Object.keys(out).sort(), path).toEqual(Object.keys(schema.shape).sort())
        for (const [key, child] of Object.entries(schema.shape))
          expectOnlyDeclaredKeys(child, out[key], `${path}.${key}`)
        return
      case 'typename':
        expectOnlyDeclaredKeys(schema.branches[out.__typename] ?? schema.other, out, path)
        return
      case 'graphql':
        expect(Object.keys(out), path).toEqual(['data'])
        expectOnlyDeclaredKeys(schema.data, out.data, `${path}.data`)
        return
    }
  }

  it.each([
    'PR_VIEW',
    'PR_IDENTITY',
    'CHECK_RUNS',
    'COMBINED_STATUS',
    'MERGE_STATE',
    'AFTER_MERGE',
  ])(
    '%s (REST obj): undeclared keys are ignored and never emitted (R19 status_override)',
    (name) => {
      const out = project(boundary[name], sprinkleExtraKeys(SAMPLES[name]), 'test')
      expectOnlyDeclaredKeys(boundary[name], out)
      expect(JSON.stringify(out)).not.toContain('status_override')
    }
  )

  it('RULESETS (GraphQL exactObj): an extra or a missing key at ANY level is rejected', () => {
    const objectPaths = []
    const collect = (value, path) => {
      if (Array.isArray(value)) value.forEach((item, index) => collect(item, [...path, index]))
      else if (value !== null && typeof value === 'object') {
        objectPaths.push(path)
        for (const [key, child] of Object.entries(value)) collect(child, [...path, key])
      }
    }
    collect(SAMPLES.RULESETS.data, ['data'])
    expect(objectPaths.length).toBeGreaterThanOrEqual(9)
    for (const path of objectPaths) {
      const extra = clone(SAMPLES.RULESETS)
      let node = extra
      for (const key of path) node = node[key]
      node.unexpected = 1
      expect(
        () => project(boundary.RULESETS, extra, 'test'),
        `extra key at ${path.join('.')}`
      ).toThrow(ResponseShapeError)
    }
    expectOnlyDeclaredKeys(
      boundary.RULESETS,
      project(boundary.RULESETS, clone(SAMPLES.RULESETS), 'test')
    )
  })

  it('RULESETS envelope: errors rejected, extensions must be an object, other top-level keys rejected', () => {
    const base = SAMPLES.RULESETS
    // The dedicated message; an `errors` key would also fall to the "other top-level key" rule, so the
    // two rules reject the same inputs — this pins which one speaks (self-mutation M23 is equivalent).
    expect(() => project(boundary.RULESETS, { ...base, errors: [] }, 'test')).toThrow(
      /GraphQL 回了 errors/
    )
    expect(() => project(boundary.RULESETS, { ...base, extensions: 'x' }, 'test')).toThrow(
      ResponseShapeError
    )
    expect(() => project(boundary.RULESETS, { ...base, foo: 1 }, 'test')).toThrow(
      ResponseShapeError
    )
    expect(project(boundary.RULESETS, { ...base, extensions: { cost: 1 } }, 'test')).toEqual(
      project(boundary.RULESETS, base, 'test')
    )
  })

  it('RULESETS byTypename: another type may carry only __typename (R9)', () => {
    const contradictory = clone(SAMPLES.RULESETS)
    contradictory.data.repository.rulesets.nodes[0].rules.nodes[0].parameters.__typename =
      'OtherParameters'
    expect(() => project(boundary.RULESETS, contradictory, 'test')).toThrow(/requiredStatusChecks/)
  })
})
