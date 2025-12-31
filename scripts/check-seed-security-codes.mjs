// @ts-check
// Offline static src identity gate: parse data, never import modules or write a store.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse } from 'espree'
import { COMPANY_SOURCES, SNAPSHOT_PATH } from './refresh-seed-security-codes.mjs'

export const DECLARATIONS_PATH = 'scripts/data/seed-security-instruments.json'
const CODE = /^[0-9]{4,6}[A-Z]?$/u
const SOURCE_PATH = /^src\/.+\.(?:js|jsx|json)$/u
const SEED_PATH = /^src\/(?:seed[^/]*\.(?:js|json)|data\/events[^/]*\.json)$/u
// No explicit exclusions: supplyChain.json rejoined the gate after #1408 corrections.
export const EXCLUDED_SOURCES = new Set()
const PAIRS = [
  ['code', 'name'],
  ['underlyingCode', 'underlying'],
]
const DESCRIPTOR = /^(.+?)\s+([0-9]{4,6}[A-Z]?)(?:（標的）)?$/u
const UNSUPPORTED = new Set([
  'stockCode',
  'stockName',
  'ticker',
  'symbol',
  'displayName',
  'stockCodes',
])

export function sourceFiles(root = process.cwd()) {
  return execFileSync('git', ['ls-files', '-z', '--', 'src'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((file) => SOURCE_PATH.test(file))
}

export function seedFiles(root = process.cwd()) {
  return sourceFiles(root).filter((file) => SEED_PATH.test(file))
}

/** Official names plus explicit instrument declarations; no prefix/class guessing. */
export function identityAuthority(snapshot, manifest) {
  if (
    snapshot?.schemaVersion !== 1 ||
    typeof snapshot.fetchedAt !== 'string' ||
    !Number.isFinite(Date.parse(snapshot.fetchedAt))
  )
    throw new Error('invalid snapshot schema/fetchedAt')
  if (
    Object.keys(snapshot.sources ?? {})
      .sort()
      .join() !== Object.keys(COMPANY_SOURCES).sort().join()
  )
    throw new Error('snapshot must contain exactly TWSE L / TPEx O / TPEx R')
  const companies = new Map()
  for (const [key, url] of Object.entries(COMPANY_SOURCES)) {
    const source = snapshot.sources[key]
    const names = source?.names
    if (
      source?.url !== url ||
      !/^[a-f0-9]{64}$/u.test(source.rawSha256 ?? '') ||
      !Array.isArray(source.sourceDates) ||
      !source.sourceDates.length ||
      source.sourceDates.some((date) => typeof date !== 'string' || !date.trim()) ||
      !names ||
      Array.isArray(names) ||
      source.rowCount !== Object.keys(names).length ||
      source.rowCount < 1
    )
      throw new Error(`${key}: invalid snapshot provenance/count`)
    for (const [code, name] of Object.entries(names)) {
      if (
        !/^\d{4,6}$/u.test(code) ||
        typeof name !== 'string' ||
        !name.trim() ||
        companies.has(code)
      )
        throw new Error(`${key}: invalid/duplicate company ${code}`)
      companies.set(code, name)
    }
  }
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.instruments))
    throw new Error('invalid declaration schema')
  const instruments = new Map()
  for (const row of manifest.instruments) {
    if (
      typeof row?.code !== 'string' ||
      !CODE.test(row.code) ||
      /^[1-9]\d{3}$/u.test(row.code) ||
      companies.has(row.code) ||
      instruments.has(row.code) ||
      !['etf', 'warrant'].includes(row.instrumentType) ||
      !Array.isArray(row.names) ||
      row.names.some((name) => typeof name !== 'string' || !name.trim()) ||
      (!row.names.length && row.codeOnly !== true) ||
      !Array.isArray(row.files) ||
      !row.files.length ||
      row.files.some((file) => typeof file !== 'string' || !SOURCE_PATH.test(file)) ||
      (row.namesByFile !== undefined &&
        (!row.namesByFile ||
          Array.isArray(row.namesByFile) ||
          typeof row.namesByFile !== 'object' ||
          Object.entries(row.namesByFile).some(
            ([file, names]) =>
              !row.files.includes(file) ||
              !Array.isArray(names) ||
              !names.length ||
              names.some((name) => typeof name !== 'string' || !name.trim())
          ))) ||
      typeof row.reason !== 'string' ||
      !row.reason.trim() ||
      !Array.isArray(row.sources) ||
      !row.sources.length ||
      row.sources.some((url) => typeof url !== 'string' || !/^https:\/\//u.test(url))
    )
      throw new Error(`invalid/duplicate non-company declaration ${row?.code ?? '(missing)'}`)
    instruments.set(row.code, row)
  }
  return { companies, instruments }
}

const keyOf = (node) =>
  ['Identifier', 'JSXIdentifier'].includes(node?.type)
    ? node.name
    : node?.type === 'Literal'
      ? String(node.value)
      : ''
const literal = (node) =>
  node?.type === 'Literal' && typeof node.value === 'string' && node.value.trim()
    ? node.value
    : null

/** Strict seeds fail on uncertain shapes; other src only checks literal pairs. */
export function checkSeedText(source, file, authority) {
  const strict = SEED_PATH.test(file)
  const errors = []
  const claims = []
  const fail = (node, message) => errors.push(`${file}:${node?.loc?.start?.line ?? 1}: ${message}`)
  const claim = (codeNode, nameNode, node, role = 'security', codeValue = null) => {
    const code = codeValue ?? literal(codeNode)
    const name = nameNode ? literal(nameNode) : null
    if (!code || !CODE.test(code) || (nameNode && !name))
      return fail(node, 'identity requires literal string code/name')
    if (nameNode === undefined && role !== 'keyed')
      return fail(node, 'identity code is missing its name')
    const officialName = authority.companies.get(code)
    const declaration = authority.instruments.get(code)
    if (officialName) {
      if (name && name !== officialName)
        fail(
          node,
          `${code} name ${JSON.stringify(name)} does not match official ${JSON.stringify(officialName)}`
        )
    } else if (role === 'underlying' || !declaration || !declaration.files.includes(file)) {
      fail(
        node,
        `${code} ${JSON.stringify(name ?? '')}: unknown company/instrument; official snapshot or scoped declaration required`
      )
    } else if (name && !(declaration.namesByFile?.[file] ?? declaration.names).includes(name)) {
      fail(
        node,
        `${code} name ${JSON.stringify(name)} does not match declared ${declaration.instrumentType} names`
      )
    }
    claims.push({ code, name, role, file, line: node.loc.start.line })
  }
  let ast
  try {
    if (file.endsWith('.json')) JSON.parse(source)
    ast = parse(file.endsWith('.json') ? `(${source})` : source, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      ecmaFeatures: { jsx: true },
      loc: true,
    })
  } catch {
    fail(null, 'source is not parseable JS/JSX/strict JSON')
    return { errors, claims }
  }
  function walk(node, keyedContainer = false, keyedIdentity = false) {
    if (!node || typeof node !== 'object') return
    if (!strict) {
      if (node.type === 'ObjectExpression') {
        const properties = node.properties.filter(
          (prop) => prop.type === 'Property' && !prop.computed && prop.kind === 'init'
        )
        const props = new Map(properties.map((prop) => [keyOf(prop.key), prop]))
        const staticShape =
          properties.length === node.properties.length && props.size === properties.length
        for (const [codeKey, nameKey] of PAIRS) {
          const code = props.get(codeKey)
          const name = props.get(nameKey)
          if (staticShape && CODE.test(literal(code?.value) ?? '') && literal(name?.value))
            claim(
              code.value,
              name.value,
              code,
              codeKey === 'underlyingCode' ? 'underlying' : 'security'
            )
        }
      }
      if (node.type === 'JSXOpeningElement') {
        const attrs = node.attributes.filter((attr) => attr.type === 'JSXAttribute')
        const props = new Map(attrs.map((attr) => [keyOf(attr.name), attr]))
        const staticShape = attrs.length === node.attributes.length && props.size === attrs.length
        for (const [codeKey, nameKey] of PAIRS) {
          const code = props.get(codeKey)
          const name = props.get(nameKey)
          const valueOf = (attr) =>
            attr?.value?.type === 'JSXExpressionContainer' ? attr.value.expression : attr?.value
          if (staticShape && CODE.test(literal(valueOf(code)) ?? '') && literal(valueOf(name)))
            claim(
              valueOf(code),
              valueOf(name),
              code,
              codeKey === 'underlyingCode' ? 'underlying' : 'security'
            )
        }
      }
      // Ignore shape/descriptor rules, but still find nested literal pairs, including JSX.
      for (const [key, value] of Object.entries(node)) {
        if (key === 'loc') continue
        if (Array.isArray(value)) value.forEach((child) => walk(child))
        else if (value && typeof value === 'object') walk(value)
      }
      return
    }
    if (node.type === 'ObjectExpression') {
      const props = new Map()
      for (const prop of node.properties) {
        if (prop.type !== 'Property') {
          fail(prop, 'spread in seed object cannot certify identities')
          continue
        }
        const key = keyOf(prop.key)
        if (prop.computed) fail(prop, 'computed seed property cannot certify identities')
        if (!key) fail(prop, 'unknown seed property syntax')
        if (props.has(key)) fail(prop, `duplicate property ${key}`)
        if (UNSUPPORTED.has(key))
          fail(prop, `unsupported identity field ${key}; add a certified shape`)
        props.set(key, prop)
      }
      for (const [codeKey, nameKey] of PAIRS) {
        const code = props.get(codeKey)
        const name = props.get(nameKey)
        if (code || (name && (nameKey === 'underlying' || !keyedIdentity)))
          claim(
            code?.value,
            name?.value,
            code ?? name,
            codeKey === 'underlyingCode' ? 'underlying' : 'security'
          )
      }
      const stocks = props.get('stocks')
      if (stocks) {
        if (stocks.value.type !== 'ArrayExpression') fail(stocks, 'stocks must be a literal array')
        else
          for (const item of stocks.value.elements) {
            const text = literal(item)
            // Every entry is one name/code pair; no partial/fuzzy match or coercion.
            const match = text?.match(DESCRIPTOR)
            if (match) claim(null, { type: 'Literal', value: match[1] }, item, 'security', match[2])
            else if (item?.type !== 'ObjectExpression')
              fail(
                item ?? stocks,
                'stocks entry must be one literal name/code pair or a code/name object'
              )
            else if (!item.properties.some((prop) => keyOf(prop.key) === 'code'))
              fail(item, 'stocks object requires code/name')
          }
      }
      for (const prop of node.properties) {
        if (prop.type !== 'Property') continue
        const key = keyOf(prop.key)
        if (keyedContainer) {
          if (!CODE.test(key) || prop.value.type !== 'ObjectExpression')
            fail(prop, 'keyed security must have a code key and literal object')
          else {
            const name = prop.value.properties.find((entry) => keyOf(entry.key) === 'name')
            claim(null, name?.value, prop, 'keyed', key)
          }
        }
        // Stock entries were validated above; recurse only into object entries to
        // validate their code/name properties without counting literal entries twice.
        if (key === 'stocks' && prop.value.type === 'ArrayExpression') {
          for (const item of prop.value.elements) if (item?.type === 'ObjectExpression') walk(item)
        } else walk(prop.value, false, keyedContainer)
      }
      return
    }
    if (node.type === 'Literal' && typeof node.value === 'string') {
      const match = node.value.match(DESCRIPTOR)
      if (match) claim(null, { type: 'Literal', value: match[1] }, node, 'security', match[2])
    }
    if (node.type === 'SpreadElement') {
      fail(node, 'spread in seed data cannot certify identities')
      return
    }
    if (
      node.type === 'VariableDeclarator' &&
      /^(?:INIT_HOLDINGS(?:_|$)|INIT_WATCHLIST$|NEWS_EVENTS$)/u.test(node.id?.name ?? '') &&
      node.init?.type !== 'ArrayExpression'
    )
      fail(node, 'security seed list must be a literal array')
    if (
      node.type === 'VariableDeclarator' &&
      /^STOCK_META$|^INIT_TARGETS(?:_|$)/u.test(node.id?.name ?? '')
    ) {
      if (node.init?.type !== 'ObjectExpression')
        fail(node, 'security map must be a literal object')
      else walk(node.init, true)
      return
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc') continue
      if (Array.isArray(value)) value.forEach((child) => walk(child))
      else if (value && typeof value === 'object') walk(value)
    }
  }
  walk(ast)
  return { errors, claims }
}

export function checkSeedFiles(root = process.cwd()) {
  const snapshot = JSON.parse(readFileSync(resolve(root, SNAPSHOT_PATH), 'utf8'))
  const manifest = JSON.parse(readFileSync(resolve(root, DECLARATIONS_PATH), 'utf8'))
  const authority = identityAuthority(snapshot, manifest)
  const files = sourceFiles(root)
  if (
    !files.includes('src/seedData.js') ||
    !files.includes('src/seedDataEvents.js') ||
    !files.includes('src/data/events.json')
  )
    throw new Error('missing tracked seed/event entry points')
  const checkedFiles = files.filter((file) => !EXCLUDED_SOURCES.has(file))
  const results = checkedFiles.map((file) =>
    checkSeedText(readFileSync(resolve(root, file), 'utf8'), file, authority)
  )
  const claims = results.flatMap((result) => result.claims)
  const errors = results.flatMap((result) => result.errors)
  for (const row of manifest.instruments) {
    for (const file of row.files)
      if (!claims.some((claim) => claim.code === row.code && claim.file === file))
        errors.push(`${DECLARATIONS_PATH}: unused declaration ${row.code} in ${file}`)
  }
  if (!claims.length) errors.push('no identity claims discovered')
  return {
    files: checkedFiles,
    excludedFiles: files.filter((file) => EXCLUDED_SOURCES.has(file)),
    claims,
    errors,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = checkSeedFiles()
    if (result.errors.length) {
      console.error(`check:seed-security-codes FAIL\n${result.errors.join('\n')}`)
      process.exitCode = 1
    } else
      console.log(
        `check:seed-security-codes PASS: ${result.files.length} tracked files, ${result.claims.length} static identities, ${result.excludedFiles.length} explicit source exclusions`
      )
  } catch (error) {
    console.error(`check:seed-security-codes FAIL: ${error.message}`)
    process.exitCode = 1
  }
}
