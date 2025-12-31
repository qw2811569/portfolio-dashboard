// @ts-check
/**
 * Strict JSON parsing + declarative schema projection for `gh` responses (#1139).
 * Design: `.tmp/merge-pr-transient/discussion.md` C⁗ (R12–R14) and D⁗ (R20–R22).
 *
 * WHY A HAND-WRITTEN PARSER. `JSON.parse` silently keeps the LAST of two duplicate keys, so
 * `{"nodes":[<required check>],"nodes":[]}` reads as an empty policy (Codex R11); it also rounds a
 * number lexeme before anyone can look at it, so `15368.0000000000001` becomes App 15368 (R13).
 * Both are "the value the program sees is not the value GitHub sent". This parser rejects duplicate
 * keys AFTER decoding escapes (`"n\u006fdes"` is `nodes`), keeps only integer lexemes inside the
 * safe range as numbers, and turns every other number lexeme into a frozen `JsonInexactNumber`
 * that no numeric leaf accepts. Unused fields with such numbers do not fail the read.
 *
 * WHY A SCHEMA ENGINE. A hand-written projection can validate `raw.status` and still return
 * `raw.status_override` (R19). Here a schema is data: leaves are fixed checks, `obj` / `exactObj`
 * emit ONLY the keys the schema declares, and there is no "any value" leaf — so a raw value can
 * leave this module only by being declared under a leaf that validates it.
 *   obj       REST: undeclared keys are ignored (never read, never emitted); declared keys must exist
 *   exactObj  GraphQL: the INPUT key set must equal the declared set (extra or missing → reject)
 */
import { ResponseShapeError } from './gh-read-errors.mjs'

/** a JSON number that is not an integer lexeme within ±(2^53−1); never a JS number */
export class JsonInexactNumber {
  /** @param {string} lexeme */
  constructor(lexeme) {
    this.lexeme = lexeme
    Object.freeze(this)
  }
}

const MAX_DEPTH = 256
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER)
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)
const NUMBER_LEXEME = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y
const INTEGER_LEXEME = /^-?(?:0|[1-9][0-9]*)$/
const IDENTIFIER_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/

/** @param {string} path @param {string} key */
function childPath(path, key) {
  return IDENTIFIER_KEY.test(key) ? `${path}.${key}` : `${path}[${quote(key)}]`
}

/** @param {string} text */
function quote(text) {
  const shown = text.length > 40 ? `${text.slice(0, 40)}…` : text
  return `"${shown.replace(/["\\]/g, (c) => `\\${c}`)}"`
}

class StrictParser {
  /** @param {string} text @param {string} what */
  constructor(text, what) {
    this.text = text
    this.what = what
    this.i = 0
  }

  /** @param {string} path @param {string} message */
  fail(path, message) {
    return new ResponseShapeError(
      `${this.what}：回應不是嚴格 JSON（${path}，第 ${this.i} 字元）：${message}`
    )
  }

  ws() {
    for (;;) {
      const c = this.text.charCodeAt(this.i)
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) this.i += 1
      else return
    }
  }

  /** @param {string} path @param {number} depth @returns {unknown} */
  value(path, depth) {
    if (depth > MAX_DEPTH) throw this.fail(path, `巢狀超過 ${MAX_DEPTH} 層`)
    this.ws()
    const c = this.text[this.i]
    if (c === '{') return this.object(path, depth)
    if (c === '[') return this.array(path, depth)
    if (c === '"') return this.string(path)
    if (c === '-' || (c >= '0' && c <= '9')) return this.number(path)
    for (const [word, result] of /** @type {const} */ ([
      ['true', true],
      ['false', false],
      ['null', null],
    ])) {
      if (this.text.startsWith(word, this.i)) {
        this.i += word.length
        return result
      }
    }
    throw this.fail(path, c === undefined ? '內容提早結束' : `無法辨識的字元 ${quote(c)}`)
  }

  /** @param {string} path @param {number} depth */
  object(path, depth) {
    this.i += 1
    /** @type {Record<string, unknown>} */
    const out = Object.create(null)
    const seen = new Set()
    this.ws()
    if (this.text[this.i] === '}') {
      this.i += 1
      return out
    }
    for (;;) {
      this.ws()
      if (this.text[this.i] !== '"') throw this.fail(path, '物件的鍵必須是字串')
      const key = this.string(path)
      // Compare DECODED keys: `"nodes"` and `"n\u006fdes"` are the same key (Codex R13/R15).
      if (seen.has(key)) throw this.fail(path, `鍵 ${quote(key)} 重複`)
      seen.add(key)
      this.ws()
      if (this.text[this.i] !== ':') throw this.fail(path, '鍵後面缺冒號')
      this.i += 1
      const value = this.value(childPath(path, key), depth + 1)
      // defineProperty, not assignment: a `__proto__` key must stay an own data property.
      Object.defineProperty(out, key, { value, enumerable: true })
      this.ws()
      const next = this.text[this.i]
      this.i += 1
      if (next === '}') return out
      if (next !== ',') throw this.fail(path, '物件元素之間缺逗號')
    }
  }

  /** @param {string} path @param {number} depth */
  array(path, depth) {
    this.i += 1
    /** @type {unknown[]} */
    const out = []
    this.ws()
    if (this.text[this.i] === ']') {
      this.i += 1
      return out
    }
    for (;;) {
      out.push(this.value(`${path}[${out.length}]`, depth + 1))
      this.ws()
      const next = this.text[this.i]
      this.i += 1
      if (next === ']') return out
      if (next !== ',') throw this.fail(path, '陣列元素之間缺逗號')
    }
  }

  /** @param {string} path */
  string(path) {
    this.i += 1
    let out = ''
    for (;;) {
      const c = this.text[this.i]
      if (c === undefined) throw this.fail(path, '字串沒有結尾')
      const code = c.charCodeAt(0)
      if (code < 0x20) throw this.fail(path, '字串裡有未跳脫的控制字元')
      this.i += 1
      if (c === '"') return out
      if (c !== '\\') {
        out += c
        continue
      }
      const e = this.text[this.i]
      this.i += 1
      if (e === '"' || e === '\\' || e === '/') out += e
      else if (e === 'b') out += '\b'
      else if (e === 'f') out += '\f'
      else if (e === 'n') out += '\n'
      else if (e === 'r') out += '\r'
      else if (e === 't') out += '\t'
      else if (e === 'u') {
        const hex = this.text.slice(this.i, this.i + 4)
        if (!/^[0-9A-Fa-f]{4}$/.test(hex)) throw this.fail(path, '\\u 後面要四個十六進位字元')
        this.i += 4
        out += String.fromCharCode(Number.parseInt(hex, 16))
      } else throw this.fail(path, `不合法的跳脫 \\${e ?? ''}`)
    }
  }

  /** @param {string} path */
  number(path) {
    NUMBER_LEXEME.lastIndex = this.i
    const match = NUMBER_LEXEME.exec(this.text)
    if (!match) throw this.fail(path, '數字格式不對')
    const lexeme = match[0]
    this.i += lexeme.length
    if (INTEGER_LEXEME.test(lexeme)) {
      const exact = BigInt(lexeme)
      if (exact >= MIN_SAFE && exact <= MAX_SAFE) return Number(lexeme)
    }
    return new JsonInexactNumber(lexeme)
  }
}

/**
 * RFC 8259 grammar, character by character. Rejects duplicate keys (after escape decoding),
 * trailing content and anything that is not JSON. Objects come back with a null prototype.
 *
 * @param {string} text
 * @param {string} what human label of the read, used in the error message
 * @returns {unknown}
 */
export function parseStrictJson(text, what) {
  if (typeof text !== 'string') throw new ResponseShapeError(`${what}：回應不是文字`)
  const parser = new StrictParser(text, what)
  const value = parser.value('$', 0)
  parser.ws()
  if (parser.i !== text.length) throw parser.fail('$', 'JSON 結尾後還有多餘內容')
  return value
}

// ── schema language ─────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {{ kind: 'leaf', name: string, test: (value: unknown) => boolean }} Leaf
 * @typedef {{ kind: 'obj', exact: boolean, shape: Readonly<Record<string, Schema>> }} ObjSchema
 * @typedef {{ kind: 'array', item: Schema }} ArraySchema
 * @typedef {{ kind: 'nullable', inner: Schema }} NullableSchema
 * @typedef {{ kind: 'typename', branches: Readonly<Record<string, Schema>>, other: Schema }} TypenameSchema
 * @typedef {{ kind: 'graphql', data: Schema }} GraphqlSchema
 * @typedef {Leaf | ObjSchema | ArraySchema | NullableSchema | TypenameSchema | GraphqlSchema} Schema
 */

/** @param {string} name @param {(value: unknown) => boolean} test @returns {Leaf} */
function leaf(name, test) {
  return Object.freeze({ kind: /** @type {const} */ ('leaf'), name, test })
}

const SHA_PATTERN = /^[0-9a-f]{40}$/
const GRAPHQL_NAME_PATTERN = /^[_A-Za-z][_0-9A-Za-z]*$/

export const STRING = leaf('字串', (v) => typeof v === 'string')
export const NULLABLE_STRING = leaf('字串或 null', (v) => v === null || typeof v === 'string')
/** GitHub returns lower-case 40-hex; nothing is case-folded here */
export const SHA = leaf(
  '40 位小寫十六進位 SHA',
  (v) => typeof v === 'string' && SHA_PATTERN.test(v)
)
export const SAFE_INT = leaf('安全整數', (v) => typeof v === 'number' && Number.isSafeInteger(v))
export const INT32 = leaf(
  'signed 32-bit 整數',
  (v) => typeof v === 'number' && Number.isInteger(v) && v >= -2147483648 && v <= 2147483647
)
export const BOOLEAN = leaf('布林', (v) => typeof v === 'boolean')
/** a required-check context: a string, non-empty after trim, and equal to its own trim */
export const CONTEXT_STRING = leaf(
  '沒有首尾空白的非空字串',
  (v) => typeof v === 'string' && v.trim() !== '' && v.trim() === v
)
export const GRAPHQL_NAME = leaf(
  'GraphQL 型別名稱',
  (v) => typeof v === 'string' && GRAPHQL_NAME_PATTERN.test(v)
)
/** null, or a string that Date.parse turns into a finite time */
export const TIMESTAMP = leaf(
  '時間字串或 null',
  (v) => v === null || (typeof v === 'string' && Number.isFinite(Date.parse(v)))
)

/** @param {...string} values @returns {Leaf} */
export function enumOf(...values) {
  const allowed = new Set(values)
  return leaf(`其中之一：${values.join('／')}`, (v) => typeof v === 'string' && allowed.has(v))
}

/** @param {Record<string, Schema>} shape @returns {ObjSchema} */
export function obj(shape) {
  return Object.freeze({
    kind: /** @type {const} */ ('obj'),
    exact: false,
    shape: Object.freeze({ ...shape }),
  })
}

/** @param {Record<string, Schema>} shape @returns {ObjSchema} */
export function exactObj(shape) {
  return Object.freeze({
    kind: /** @type {const} */ ('obj'),
    exact: true,
    shape: Object.freeze({ ...shape }),
  })
}

/** @param {Schema} item @returns {ArraySchema} */
export function arrayOf(item) {
  return Object.freeze({ kind: /** @type {const} */ ('array'), item })
}

/** @param {Schema} inner @returns {NullableSchema} */
export function nullable(inner) {
  return Object.freeze({ kind: /** @type {const} */ ('nullable'), inner })
}

/**
 * Pick the branch by `__typename` (validated as a GraphQL name), then validate the WHOLE object
 * with that branch — so `{"__typename":"OtherParameters","requiredStatusChecks":[…]}` lands in
 * `other`, whose exact key set has no `requiredStatusChecks`, and is rejected (Codex R9).
 *
 * @param {Record<string, Schema>} branches
 * @param {Schema} other
 * @returns {TypenameSchema}
 */
export function byTypename(branches, other) {
  return Object.freeze({
    kind: /** @type {const} */ ('typename'),
    branches: Object.freeze({ ...branches }),
    other,
  })
}

/**
 * GraphQL response envelope (C⁗-2): `data` required and projected; any `errors` key rejects;
 * `extensions` optional, must be an object, contents not read; every other top-level key rejects.
 *
 * @param {Schema} data
 * @returns {GraphqlSchema}
 */
export function graphqlEnvelope(data) {
  return Object.freeze({ kind: /** @type {const} */ ('graphql'), data })
}

/** @param {unknown} value */
function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof JsonInexactNumber)
  )
}

/** @param {unknown} value */
function describe(value) {
  if (value === null) return 'null'
  if (value === undefined) return '（缺欄位）'
  if (Array.isArray(value)) return `陣列（${value.length} 個元素）`
  if (value instanceof JsonInexactNumber) return `不精確的數字 ${value.lexeme}`
  if (typeof value === 'string') return `字串 ${quote(value)}`
  if (typeof value === 'object') return '物件'
  return `${typeof value} ${value}`
}

/**
 * The one function that touches raw response values. Returns frozen output built only from the
 * schema's declared keys and validated primitives.
 *
 * @param {Schema} schema
 * @param {unknown} value
 * @param {string} what
 * @param {string} [path]
 * @returns {any}
 */
export function project(schema, value, what, path = '$') {
  const reject = (/** @type {string} */ message) =>
    new ResponseShapeError(`${what}：${path} ${message}`)

  switch (schema.kind) {
    case 'leaf':
      if (!schema.test(value)) throw reject(`應為${schema.name}，實際是${describe(value)}`)
      return value
    case 'nullable':
      return value === null ? null : project(schema.inner, value, what, path)
    case 'array': {
      if (!Array.isArray(value)) throw reject(`應為陣列，實際是${describe(value)}`)
      return Object.freeze(
        value.map((item, index) => project(schema.item, item, what, `${path}[${index}]`))
      )
    }
    case 'obj': {
      if (!isPlainObject(value)) throw reject(`應為物件，實際是${describe(value)}`)
      const record = /** @type {Record<string, unknown>} */ (value)
      if (schema.exact) {
        const extra = Object.keys(record).filter((key) => !Object.hasOwn(schema.shape, key))
        if (extra.length) throw reject(`多了沒宣告的鍵 ${extra.map(quote).join('、')}`)
      }
      /** @type {Record<string, unknown>} */
      const out = {}
      for (const [key, child] of Object.entries(schema.shape)) {
        const childAt = childPath(path, key)
        if (!Object.hasOwn(record, key)) {
          throw new ResponseShapeError(`${what}：${childAt} 缺欄位`)
        }
        out[key] = project(child, record[key], what, childAt)
      }
      return Object.freeze(out)
    }
    case 'typename': {
      if (!isPlainObject(value)) throw reject(`應為物件，實際是${describe(value)}`)
      const record = /** @type {Record<string, unknown>} */ (value)
      const typenamePath = childPath(path, '__typename')
      if (!Object.hasOwn(record, '__typename')) {
        throw new ResponseShapeError(`${what}：${typenamePath} 缺欄位`)
      }
      const typename = project(GRAPHQL_NAME, record.__typename, what, typenamePath)
      const branch = Object.hasOwn(schema.branches, typename)
        ? schema.branches[typename]
        : schema.other
      return project(branch, value, what, path)
    }
    case 'graphql': {
      if (!isPlainObject(value)) throw reject(`應為物件，實際是${describe(value)}`)
      const record = /** @type {Record<string, unknown>} */ (value)
      if (Object.hasOwn(record, 'errors')) throw reject('GraphQL 回了 errors')
      const extra = Object.keys(record).filter((key) => key !== 'data' && key !== 'extensions')
      if (extra.length) throw reject(`頂層多了沒宣告的鍵 ${extra.map(quote).join('、')}`)
      if (Object.hasOwn(record, 'extensions') && !isPlainObject(record.extensions)) {
        throw new ResponseShapeError(
          `${what}：${childPath(path, 'extensions')} 應為物件，實際是${describe(record.extensions)}`
        )
      }
      if (!Object.hasOwn(record, 'data'))
        throw new ResponseShapeError(`${what}：${childPath(path, 'data')} 缺欄位`)
      return Object.freeze({
        data: project(schema.data, record.data, what, childPath(path, 'data')),
      })
    }
    default:
      throw new Error(`unknown schema kind ${/** @type {any} */ (schema).kind}`)
  }
}
