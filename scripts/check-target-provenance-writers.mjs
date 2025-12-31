// @ts-check
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { parse } = require('espree')

function files(root) {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? files(path.join(root, entry.name))
        : /\.(js|jsx|mjs)$/.test(entry.name)
          ? [path.join(root, entry.name)]
          : []
    )
}
function visit(node, fn) {
  if (!node || typeof node !== 'object') return
  if (node.type) fn(node)
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((item) => visit(item, fn))
    else if (value && typeof value === 'object') visit(value, fn)
  }
}

export function checkTargetProvenanceWriters(root = process.cwd()) {
  const errors = []
  const originWriters = new Set([
    'src/hooks/usePortfolioDossierActions.js',
    'src/hooks/useThesisTracking.js',
  ])
  for (const dir of ['src', 'api', 'scripts', 'agent-bridge-standalone/workers']) {
    if (!fs.existsSync(path.join(root, dir))) continue
    for (const full of files(path.join(root, dir))) {
      const file = path.relative(root, full).split(path.sep).join('/')
      let ast
      try {
        ast = parse(fs.readFileSync(full, 'utf8'), {
          ecmaVersion: 'latest',
          sourceType: 'module',
          ecmaFeatures: { jsx: true },
        })
      } catch {
        errors.push(`${file}: unparseable writer scope`)
        continue
      }
      if (/\bbuildOwnerTargetReport\b/.test(fs.readFileSync(full, 'utf8')) &&
          !['src/lib/ownerTargetReport.js', 'src/components/trade/TradePanel.jsx'].includes(file))
        errors.push(`${file}: unauthorized owner-form attestation factory access`)
      const originAliases = new Set(['createPersonalTargetOrigin'])
      const originNamespaces = new Set()
      visit(ast, (node) => {
        if (node.type === 'ImportDeclaration' && /targetProvenance/.test(node.source.value)) {
          for (const spec of node.specifiers) {
            if (spec.type === 'ImportNamespaceSpecifier') originNamespaces.add(spec.local.name)
            if (spec.imported?.name === 'createPersonalTargetOrigin') originAliases.add(spec.local.name)
          }
        }
      })
      const originCall = (callee) =>
        originAliases.has(callee?.name) ||
        (callee?.type === 'MemberExpression' && originNamespaces.has(callee.object?.name) &&
          (callee.property?.name || callee.property?.value) === 'createPersonalTargetOrigin')
      let addedAlias = true
      while (addedAlias) {
        addedAlias = false
        visit(ast, (node) => {
          if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && originCall(node.init) && !originAliases.has(node.id.name)) {
            originAliases.add(node.id.name)
            addedAlias = true
          }
        })
      }
      visit(ast, (node) => {
        if (
          node.type === 'Property' &&
          (node.key?.name || node.key?.value) === 'kind' &&
          node.value?.value === 'owner-personal' &&
          file !== 'src/lib/targetProvenance.js'
        )
          errors.push(`${file}: unauthorized personal origin literal`)
        // Fixed-base active quick thesis form carries reason/expectation/invalidation only.
        // A new target field there would invalidate the bounded legacy-thesis inference.
        if (
          file === 'src/hooks/usePortfolioThesisRuntime.js' &&
          node.type === 'Property' &&
          (node.key?.name || node.key?.value) === 'targetPrice'
        )
          errors.push(`${file}: new thesis target writer requires source audit`)
        if (
          node.type === 'CallExpression' &&
          ['addThesis', 'updateThesis', 'upsertThesis', 'onUpsertThesis'].includes(
            node.callee?.name || node.callee?.property?.name || node.callee?.property?.value
          )
        ) {
          for (const argument of node.arguments)
            visit(argument, (item) => {
              if (item.type === 'Property' && (item.key?.name || item.key?.value) === 'targetPrice')
                errors.push(`${file}: new thesis target call requires source audit`)
            })
        }

        if (
          node.type === 'CallExpression' &&
          originCall(node.callee) &&
          !originWriters.has(file)
        )
          errors.push(`${file}: unauthorized personal origin writer`)
        if (
          file === 'src/hooks/useTradeCaptureRuntime.js' &&
          node.type === 'CallExpression' &&
          node.callee?.name === 'updateTargetPrice'
        )
          errors.push(`${file}: OCR personal scalar write`)
        if (
          node.type === 'Property' &&
          (node.key?.name || node.key?.value) === 'evidenceKind' &&
          node.value?.value === 'owner-attested' &&
          !['src/lib/targetEligibility.js', 'src/lib/targetConsensus.js', 'src/lib/ownerTargetReport.js'].includes(file)
        )
          errors.push(`${file}: automatic owner-attested literal writer`)
        if (node.type === 'AssignmentExpression' && node.left?.type === 'MemberExpression') {
          const key = node.left.property?.name || node.left.property?.value
          if (key === 'kind' && node.right?.value === 'owner-personal' && file !== 'src/lib/targetProvenance.js')
            errors.push(`${file}: unauthorized personal origin assignment`)
          if (key === 'evidenceKind' && node.right?.value === 'owner-attested')
            errors.push(`${file}: automatic owner-attested assignment`)
        }
      })
    }
  }
  for (const file of originWriters) {
    if (
      !fs.existsSync(path.join(root, file)) ||
      !fs.readFileSync(path.join(root, file), 'utf8').includes('createPersonalTargetOrigin(')
    )
      errors.push(`${file}: personal origin not wired`)
  }
  return errors
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkTargetProvenanceWriters(process.argv[2] || process.cwd())
  if (errors.length) {
    errors.forEach((error) => console.error(error))
    process.exitCode = 1
  } else console.log('PASS target provenance writer boundary')
}
