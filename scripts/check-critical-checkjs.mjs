#!/usr/bin/env node
// @ts-check

import { spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

import { findTsOptOuts } from './lib/checkjs-directive-guard.mjs'

const JS_SOURCE = /\.(?:c|m)?jsx?$/i
const RUNTIME_JS_SOURCE = /\.(?:c|m)?jsx?$/i
const canonical = (/** @type {string} */ value) => path.resolve(value.replace(/\\/g, '/'))
const NO_CHECK_TOKEN = `@ts-${'no'}check`
const NO_CHECK_PATTERN = new RegExp(`${NO_CHECK_TOKEN}\\b`, 'i')
const isWithin = (/** @type {string} */ root, /** @type {string} */ candidate) => {
  const relative = path.relative(root, candidate)
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
}
export const CRITICAL_CHECKJS_EXPECTED_ROOTS = Object.freeze([
  'scripts/lib/chips-correctness-gate.mjs',
  'scripts/lib/roster-group-policies.mjs',
  'scripts/check-roster-policy-parity.mjs',
  'scripts/lib/provider-identity-from-output.mjs',
  'scripts/model-handoff-identity-probe.mjs',
  'scripts/sandbox-gc.mjs',
  'scripts/check-test-output-isolation.mjs',
  'scripts/check-critical-checkjs.mjs',
  'scripts/worktree-new.mjs',
  'src/lib/analyzeRequest.js',
  'src/lib/holdingMath.js',
  'src/lib/safeErrorMessage.js',
  'src/lib/watchlistReference.js',
  'src/lib/weeklyPdfPrepare.js',
])

/**
 * @typedef {{kind:'esm'|'cjs',syntax:'import'|'export-from'|'import()'|'require()',specifier:string,importer:string,line:number,literal:import('typescript').StringLiteralLike,source:import('typescript').SourceFile}} RuntimeEdge
 */

/** @param {import('typescript').SourceFile} source */
function collectRuntimeEdges(source) {
  /** @type {RuntimeEdge[]} */
  const edges = []
  /** @type {string[]} */
  const unsupported = []
  let computedImportNonclaimCount = 0
  /** @param {'esm'|'cjs'} kind @param {RuntimeEdge['syntax']} syntax @param {import('typescript').Node} node @param {import('typescript').Expression} expression */
  const add = (kind, syntax, node, expression) => {
    if (!ts.isStringLiteralLike(expression)) {
      if (syntax === 'require()') {
        const position = source.getLineAndCharacterOfPosition(node.getStart(source))
        unsupported.push(`${source.fileName}:${position.line + 1} computed require() is outside the static runtime graph`)
      } else if (syntax === 'import()') {
        computedImportNonclaimCount += 1
      }
      // Computed import() is an explicit nonclaim of this static edge gate.
      return
    }
    const position = source.getLineAndCharacterOfPosition(node.getStart(source))
    edges.push({
      kind,
      syntax,
      specifier: expression.text,
      importer: canonical(source.fileName),
      line: position.line + 1,
      literal: expression,
      source,
    })
  }
  /** @param {import('typescript').Node} node @param {import('typescript').Node | undefined} parent */
  const visit = (node, parent) => {
    // Indirect CommonJS loaders cannot be matched to a static compiler edge.
    // Reject these forms instead of silently claiming their runtime closure.
    if ((ts.isIdentifier(node) && (node.text === 'createRequire' || node.text === 'getBuiltinModule')) ||
        (ts.isPropertyAccessExpression(node) && (node.name.text === 'require' ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) ||
        (ts.isElementAccessExpression(node) && (
          (ts.isStringLiteralLike(node.argumentExpression) &&
            (node.argumentExpression.text === 'require' || node.argumentExpression.text === 'getBuiltinModule')) ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) ||
        (ts.isIdentifier(node) && node.text === 'require' && parent &&
          !(ts.isCallExpression(parent) && parent.expression === node) &&
          !(ts.isVariableDeclaration(parent) && parent.name === node) &&
          !(ts.isFunctionDeclaration(parent) && parent.name === node))) {
      const position = source.getLineAndCharacterOfPosition(node.getStart(source))
      unsupported.push(`${source.fileName}:${position.line + 1} indirect CommonJS loader is outside the static runtime graph`)
    }
    if (ts.isImportDeclaration(node)) {
      add('esm', 'import', node, node.moduleSpecifier)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      add('esm', 'export-from', node, node.moduleSpecifier)
    } else if (ts.isCallExpression(node) && node.arguments.length > 0) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        add('esm', 'import()', node, node.arguments[0])
      } else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
        add('cjs', 'require()', node, node.arguments[0])
      }
    }
    ts.forEachChild(node, (child) => visit(child, node))
  }
  visit(source, undefined)
  return { edges, unsupported, computedImportNonclaimCount }
}

const EDGE_RESOLVER_SOURCE = `
import { readFileSync } from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import { pathToFileURL } from 'node:url'
const requests = JSON.parse(readFileSync(0, 'utf8'))
const results = requests.map((request) => {
  try {
    let resolved = request.kind === 'cjs'
      ? createRequire(request.parent).resolve(request.specifier)
      : import.meta.resolve(request.specifier, request.parent)
    if (isBuiltin(resolved)) resolved = resolved.startsWith('node:') ? resolved : 'node:' + resolved
    else if (!resolved.includes(':')) resolved = pathToFileURL(resolved).href
    return { ok: true, resolved }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
})
process.stdout.write(JSON.stringify(results))
`

/** @param {RuntimeEdge[]} edges */
function resolveRuntimeEdges(edges) {
  if (edges.length === 0) return []
  const requests = edges.map((edge) => ({
    kind: edge.kind,
    specifier: edge.specifier,
    parent: pathToFileURL(edge.importer).href,
  }))
  const result = spawnSync(process.execPath, [
    '--no-warnings', '--experimental-import-meta-resolve', '--input-type=module', '--eval', EDGE_RESOLVER_SOURCE,
  ], {
    input: JSON.stringify(requests),
    encoding: 'utf8',
    timeout: 5_000,
    maxBuffer: 512 * 1024,
    env: { LC_ALL: 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', NODE_OPTIONS: '', NODE_PATH: '' },
  })
  if (result.error || result.signal || result.status !== 0 || result.stderr !== '') {
    fail('bounded static runtime-edge resolver failed', [
      `status=${result.status} signal=${result.signal ?? 'none'} error=${result.error?.message ?? 'none'}`,
      result.stderr.slice(0, 4096),
    ])
  }
  let parsed
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    fail('bounded static runtime-edge resolver returned malformed JSON')
  }
  if (!Array.isArray(parsed) || parsed.length !== edges.length || parsed.some((entry) => (
    !entry || typeof entry !== 'object' || typeof entry.ok !== 'boolean' ||
    (entry.ok ? typeof entry.resolved !== 'string' : typeof entry.error !== 'string')
  ))) {
    fail('bounded static runtime-edge resolver returned an invalid result shape')
  }
  return /** @type {({ok:true,resolved:string}|{ok:false,error:string})[]} */ (parsed)
}

/** @param {string} specifier */
function isFileLikeSpecifier(specifier) {
  return specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../') ||
    specifier.startsWith('/') || specifier.startsWith('file:') || /^[A-Za-z]:[\\/]/.test(specifier)
}

const flatten = (/** @type {import('typescript').Diagnostic} */ diagnostic) => (
  `TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`
)

export class CriticalCheckJsError extends Error {
  /** @param {string} message @param {string[]} [details] */
  constructor(message, details = []) {
    super(`critical checkJS FAIL-CLOSED: ${message}${details.length ? `\n${details.map((detail) => `  ${detail}`).join('\n')}` : ''}`)
    this.name = 'CriticalCheckJsError'
  }
}

/** @param {string} message @param {string[]} [details] @returns {never} */
function fail(message, details = []) {
  throw new CriticalCheckJsError(message, details)
}

/**
 * Testable engine. The production CLI below supplies the immutable critical-root
 * authority and a repository root derived from this installed script, never argv.
 * @param {{repositoryRoot:string,configPath:string,expectedRoots:readonly string[]}} input
 * @returns {{rootCount:number,closureCount:number,rootRelatives:string[],runtimeEdgeCount:number,computedImportNonclaimCount:number}}
 */
export function runCriticalCheckJs(input) {
  let repositoryRoot
  let configPath
  try {
    repositoryRoot = canonical(realpathSync(input.repositoryRoot))
    configPath = canonical(realpathSync(input.configPath))
  } catch (error) {
    fail(`cannot resolve repository/config root: ${/** @type {Error} */ (error).message}`)
  }
  if (path.dirname(configPath) !== repositoryRoot) {
    fail('critical tsconfig must live at the repository root')
  }

  const expectedRelatives = [...input.expectedRoots]
  if (expectedRelatives.length === 0 || new Set(expectedRelatives).size !== expectedRelatives.length ||
      expectedRelatives.some((relative) => typeof relative !== 'string' || path.isAbsolute(relative) ||
        relative === '' || relative !== relative.replace(/\\/g, '/') ||
        relative.split('/').some((part) => part === '' || part === '.' || part === '..'))) {
    fail('expected root authority is not a canonical unique nonempty relative-path list')
  }

  const read = ts.readConfigFile(configPath, ts.sys.readFile)
  if (read.error) fail('cannot read tsconfig', [flatten(read.error)])
  const hasInclude = Object.prototype.hasOwnProperty.call(read.config, 'include')
  const hasFiles = Object.prototype.hasOwnProperty.call(read.config, 'files')
  if (hasInclude === hasFiles) {
    fail('raw tsconfig must declare exactly one of include or files')
  }
  const rawRoots = hasInclude ? read.config.include : read.config.files
  if (!Array.isArray(rawRoots) || rawRoots.some((value) => typeof value !== 'string') ||
      JSON.stringify(rawRoots) !== JSON.stringify(expectedRelatives)) {
    fail('raw tsconfig root authority differs from exact critical root list; update CRITICAL_CHECKJS_EXPECTED_ROOTS in scripts/check-critical-checkjs.mjs and EXPECTED_ROOTS in tests/scripts/check-critical-checkjs.test.mjs together')
  }

  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, repositoryRoot, undefined, configPath)
  if (parsed.errors.length) fail('tsconfig parse/resolve errors', parsed.errors.map(flatten))
  if (parsed.fileNames.length === 0) fail('tsconfig matched no input files')
  if (typeof parsed.options.configFilePath !== 'string' ||
      canonical(parsed.options.configFilePath) !== configPath) {
    fail('resolved compiler program lost its exact config file identity')
  }
  if (parsed.projectReferences?.length) {
    fail('project references are forbidden in the exact critical compiler program')
  }

  const repositoryFile = (/** @type {string} */ file) => canonical(path.join(
    repositoryRoot,
    path.relative(repositoryRoot, canonical(file)),
  ))
  const expectedAbsolute = expectedRelatives.map((relative) => canonical(path.join(repositoryRoot, relative))).sort()
  const resolvedRoots = [...new Set(parsed.fileNames.map(repositoryFile))].sort()
  if (JSON.stringify(resolvedRoots) !== JSON.stringify(expectedAbsolute)) {
    fail('resolved root set differs from exact critical root set authority', [
      ...expectedAbsolute.filter((file) => !resolvedRoots.includes(file)).map((file) => `missing: ${file}`),
      ...resolvedRoots.filter((file) => !expectedAbsolute.includes(file)).map((file) => `unexpected: ${file}`),
    ])
  }

  const options = parsed.options
  if (
    options.allowJs !== true || options.checkJs !== true || options.noEmit !== true ||
    options.strict !== true || options.noCheck === true || options.noResolve === true ||
    options.noUncheckedSideEffectImports !== true
  ) {
    fail('resolved compiler options must keep allowJs=true checkJs=true noEmit=true strict=true noCheck!=true noResolve!=true and noUncheckedSideEffectImports=true', [
      `allowJs=${options.allowJs} checkJs=${options.checkJs} noEmit=${options.noEmit} strict=${options.strict} noCheck=${options.noCheck} noResolve=${options.noResolve} noUncheckedSideEffectImports=${options.noUncheckedSideEffectImports}`,
    ])
  }

  const strictApi = /** @type {typeof ts & {
   * optionDeclarations:readonly {name:string,strictFlag?:boolean}[],
   * getStrictOptionValue:(options:import('typescript').CompilerOptions,flag:string)=>boolean,
   * }} */ (ts)
  const strictFamily = strictApi.optionDeclarations.filter((option) => option.strictFlag === true)
  if (strictFamily.length === 0 || typeof strictApi.getStrictOptionValue !== 'function') {
    fail('TypeScript exposed no usable effective strict option family')
  }
  const ineffectiveStrict = strictFamily.filter((option) => (
    strictApi.getStrictOptionValue(options, option.name) !== true
  ))
  if (ineffectiveStrict.length) {
    fail('every effective strict-family option must remain true', ineffectiveStrict.map((option) => (
      `${option.name}=${options[/** @type {keyof import('typescript').CompilerOptions} */ (option.name)]}`
    )))
  }

  const rootOptOuts = findTsOptOuts(expectedAbsolute, (file) => readFileSync(file, 'utf8'))
  if (rootOptOuts.length) fail('exact critical JavaScript root opted out', rootOptOuts)

  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options,
    projectReferences: parsed.projectReferences,
  })
  const resolutionProgram = /** @type {import('typescript').Program & {
   * getResolvedModuleFromModuleSpecifier?: (literal:import('typescript').StringLiteralLike,source:import('typescript').SourceFile) => {resolvedModule?:import('typescript').ResolvedModuleFull}|undefined
   * }} */ (program)
  if (typeof resolutionProgram.getResolvedModuleFromModuleSpecifier !== 'function') {
    fail('TypeScript exposed no usable compiler module-binding API')
  }
  program.getTypeChecker()
  for (const expected of expectedAbsolute) {
    if (!program.getSourceFiles().some((source) => repositoryFile(source.fileName) === expected)) {
      fail(`exact critical root is absent from compiler program: ${expected}`)
    }
  }

  /** @type {import('typescript').SourceFile[]} */
  const firstPartyClosure = []
  /** @type {{source:import('typescript').SourceFile,lexical:string,physical:string}[]} */
  const dependencyCandidates = []
  /** @type {string[]} */
  const programAuthorityProblems = []
  const nodeModulesRoot = path.join(repositoryRoot, 'node_modules')
  let nodeModulesPhysicalRoot = null
  try {
    const physical = canonical(realpathSync(nodeModulesRoot))
    if (!lstatSync(physical).isDirectory()) {
      programAuthorityProblems.push(`repository node_modules physical root is not a directory: ${physical}`)
    } else {
      nodeModulesPhysicalRoot = physical
    }
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') {
      programAuthorityProblems.push(`cannot resolve repository node_modules authority: ${/** @type {Error} */ (error).message}`)
    }
  }
  // The first-party compiler surface is JavaScript only. A declaration or TS
  // sibling can lie about an imported JS target even when that JS is also a root.
  // Dependency declarations remain allowed inside the physical install root.
  for (const source of program.getSourceFiles()) {
    if (program.isSourceFileDefaultLibrary(source)) continue
    if (!source.isDeclarationFile && JS_SOURCE.test(source.fileName)) continue
    try {
      const physical = canonical(realpathSync(source.fileName))
      if (nodeModulesPhysicalRoot === null || !isWithin(nodeModulesPhysicalRoot, physical)) {
        programAuthorityProblems.push(`non-JavaScript compiler source outside dependency authority; first-party declaration/TypeScript shadows are unsupported: ${source.fileName}`)
      }
    } catch (error) {
      programAuthorityProblems.push(`cannot resolve non-JavaScript compiler source ${source.fileName}: ${/** @type {Error} */ (error).message}`)
    }
  }
  const directJavaScriptSources = program.getSourceFiles().filter((source) => (
    !source.isDeclarationFile && JS_SOURCE.test(source.fileName)
  ))
  /** @type {Set<string>} */
  const programJavaScriptPhysical = new Set()
  for (const source of directJavaScriptSources) {
    const lexical = canonical(source.fileName)
    let stat
    let physical
    try {
      stat = lstatSync(lexical)
      physical = canonical(realpathSync(lexical))
    } catch (error) {
      programAuthorityProblems.push(`cannot resolve JavaScript program source ${lexical}: ${/** @type {Error} */ (error).message}`)
      continue
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      programAuthorityProblems.push(`non-declaration JavaScript source is not a regular non-symlink file: ${lexical}`)
      continue
    }
    programJavaScriptPhysical.add(physical)
    const dependencyLexical = isWithin(nodeModulesRoot, lexical)
    const dependencyPhysical = nodeModulesPhysicalRoot !== null && isWithin(nodeModulesPhysicalRoot, physical)
    if (dependencyLexical || dependencyPhysical) {
      if (!dependencyPhysical) {
        programAuthorityProblems.push(`node_modules JavaScript dependency escapes repository dependency root: ${lexical} -> ${physical}`)
      } else {
        dependencyCandidates.push({ source, lexical, physical })
      }
      continue
    }
    if (!isWithin(repositoryRoot, lexical) || physical !== lexical || !isWithin(repositoryRoot, physical)) {
      programAuthorityProblems.push(`first-party JavaScript symlink or physical path outside repository: ${lexical} -> ${physical}`)
      continue
    }
    firstPartyClosure.push(source)
  }

  /** @type {RuntimeEdge[]} */
  const runtimeEdges = []
  /** @type {string[]} */
  const unsupportedRuntimeEdges = []
  let computedImportNonclaimCount = 0
  for (const source of firstPartyClosure) {
    const collected = collectRuntimeEdges(source)
    runtimeEdges.push(...collected.edges)
    unsupportedRuntimeEdges.push(...collected.unsupported)
    computedImportNonclaimCount += collected.computedImportNonclaimCount
  }
  if (unsupportedRuntimeEdges.length) {
    fail('unsupported CommonJS runtime edge in critical program', unsupportedRuntimeEdges)
  }
  const runtimeResolutions = resolveRuntimeEdges(runtimeEdges)
  /** @type {Set<string>} */
  const bareDependencyTargets = new Set()
  for (let index = 0; index < runtimeEdges.length; index += 1) {
    const edge = runtimeEdges[index]
    const resolution = runtimeResolutions[index]
    const label = `${edge.importer}:${edge.line} ${edge.syntax} ${JSON.stringify(edge.specifier)}`
    if (!resolution.ok) {
      programAuthorityProblems.push(`runtime edge resolution failed for ${label}: ${resolution.error}`)
      continue
    }
    if (resolution.resolved.startsWith('node:')) {
      if (resolution.resolved === 'node:module') {
        programAuthorityProblems.push(`module loader API is unsupported in first-party runtime closure for ${label}`)
      }
      try {
        const binding = resolutionProgram.getResolvedModuleFromModuleSpecifier(edge.literal, edge.source)?.resolvedModule
        if (binding) {
          const physical = canonical(realpathSync(binding.resolvedFileName))
          if (nodeModulesPhysicalRoot === null || !isWithin(nodeModulesPhysicalRoot, physical)) {
            programAuthorityProblems.push(`builtin compiler binding escapes dependency authority for ${label}: ${physical}`)
          }
        }
      } catch (error) {
        programAuthorityProblems.push(`cannot resolve compiler binding for builtin runtime edge ${label}: ${/** @type {Error} */ (error).message}`)
      }
      continue
    }
    if (!resolution.resolved.startsWith('file:')) {
      programAuthorityProblems.push(`runtime edge resolved to unsupported non-file authority for ${label}: ${resolution.resolved}`)
      continue
    }
    let target
    let targetStat
    let targetPhysical
    try {
      target = canonical(fileURLToPath(resolution.resolved))
      targetStat = lstatSync(target)
      targetPhysical = canonical(realpathSync(target))
    } catch (error) {
      programAuthorityProblems.push(`runtime edge target is unavailable for ${label}: ${/** @type {Error} */ (error).message}`)
      continue
    }
    const supportedRuntimeJavaScript = RUNTIME_JS_SOURCE.test(targetPhysical)
    if (!supportedRuntimeJavaScript) {
      programAuthorityProblems.push(`unsupported runtime target type for ${label}: ${targetPhysical}`)
    }
    if (!targetStat.isFile() || targetStat.isSymbolicLink()) {
      programAuthorityProblems.push(`runtime edge target is not a regular non-symlink file for ${label}: ${target}`)
    }
    let compilerTarget
    try {
      const binding = resolutionProgram.getResolvedModuleFromModuleSpecifier(edge.literal, edge.source)?.resolvedModule
      if (!binding) {
        programAuthorityProblems.push(`runtime edge has no resolved compiler module binding for ${label}`)
        continue
      }
      compilerTarget = canonical(realpathSync(binding.resolvedFileName))
    } catch (error) {
      programAuthorityProblems.push(`cannot resolve compiler binding for runtime edge ${label}: ${/** @type {Error} */ (error).message}`)
      continue
    }
    if (!isFileLikeSpecifier(edge.specifier)) {
      if (nodeModulesPhysicalRoot === null || !isWithin(nodeModulesPhysicalRoot, compilerTarget)) {
        programAuthorityProblems.push(`bare runtime dependency compiler binding escapes dependency authority for ${label}: ${compilerTarget}`)
      }
      if (nodeModulesPhysicalRoot === null || !isWithin(nodeModulesPhysicalRoot, targetPhysical)) {
        programAuthorityProblems.push(`bare runtime dependency escapes repository node_modules authority for ${label}: ${targetPhysical}`)
      } else if (supportedRuntimeJavaScript) {
        bareDependencyTargets.add(targetPhysical)
      }
      continue
    }
    if (compilerTarget !== targetPhysical) {
      programAuthorityProblems.push(`runtime edge compiler binding differs from its Node target for ${label}: ${compilerTarget} != ${targetPhysical}`)
    }
    if (!isWithin(repositoryRoot, targetPhysical)) {
      programAuthorityProblems.push(`file-like runtime edge escapes repository authority for ${label}: ${targetPhysical}`)
      continue
    }
    if (supportedRuntimeJavaScript && !programJavaScriptPhysical.has(targetPhysical)) {
      programAuthorityProblems.push(`runtime JavaScript edge is absent from non-declaration compiler graph (possible declaration shadow) for ${label}: ${targetPhysical}`)
    }
  }
  for (const candidate of dependencyCandidates) {
    if (!bareDependencyTargets.has(candidate.physical)) {
      programAuthorityProblems.push(`node_modules JavaScript source lacks an authorized bare runtime dependency edge: ${candidate.lexical} -> ${candidate.physical}`)
    }
  }
  if (programAuthorityProblems.length) {
    fail('JavaScript compiler program escaped its repository authority', programAuthorityProblems)
  }
  /** @type {string[]} */
  const closureOptOuts = []
  for (const source of firstPartyClosure) {
    const file = canonical(source.fileName)
    let text
    try {
      text = readFileSync(source.fileName, 'utf8')
    } catch {
      closureOptOuts.push(`cannot read first-party closure source: ${file}`)
      continue
    }
    if (NO_CHECK_PATTERN.test(text)) closureOptOuts.push(`${NO_CHECK_TOKEN} opt-out in ${file}`)
    const directive = /** @type {import('typescript').SourceFile & {checkJsDirective?:{enabled?:boolean}}} */ (source).checkJsDirective
    if (directive?.enabled === false) closureOptOuts.push(`TypeScript disabled checkJs for ${file}`)
  }
  if (closureOptOuts.length) fail('first-party JavaScript import closure opted out', closureOptOuts)

  const diagnostics = ts.getPreEmitDiagnostics(program)
  if (diagnostics.length) {
    fail(`${diagnostics.length} compiler diagnostic(s) in critical checkJS program`, diagnostics.map((diagnostic) => {
      if (!diagnostic.file) return flatten(diagnostic)
      const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start ?? 0)
      return `${diagnostic.file.fileName}(${position.line + 1},${position.character + 1}): ${flatten(diagnostic)}`
    }))
  }

  return {
    rootCount: expectedAbsolute.length,
    closureCount: firstPartyClosure.length,
    rootRelatives: [...expectedRelatives],
    runtimeEdgeCount: runtimeEdges.length,
    computedImportNonclaimCount,
  }
}

const thisFile = canonical(realpathSync(fileURLToPath(import.meta.url)))
export function runProductionCriticalCheckJs() {
  const repositoryRoot = realpathSync(path.resolve(path.dirname(thisFile), '..'))
  return runCriticalCheckJs({
    repositoryRoot,
    configPath: path.join(repositoryRoot, 'tsconfig.checkjs.json'),
    expectedRoots: CRITICAL_CHECKJS_EXPECTED_ROOTS,
  })
}

let invokedFile = null
try {
  if (process.argv[1]) invokedFile = canonical(realpathSync(process.argv[1]))
} catch {
  invokedFile = null
}
if (invokedFile === thisFile) {
  try {
    if (process.argv.length !== 2) fail('production CLI accepts no arguments')
    const result = runProductionCriticalCheckJs()
    console.log(`critical checkJS clean (${result.rootCount} exact roots, ${result.closureCount} first-party closure sources, ${result.computedImportNonclaimCount} computed import nonclaims, no opt-outs)`)
    console.log(
      'Nonclaims: arbitrary indirect loading (dependency loaders/CommonJS module internals), computed dispatch, eval/Function, worker/child code and computed import(); ' +
      'dependency declarations, augmentations and tsconfig remaps to dependency declarations (including builtin bindings) are trusted.',
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
