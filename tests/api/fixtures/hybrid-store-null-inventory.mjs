import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { SourceTextModule, SyntheticModule } from 'node:vm'
const root = process.cwd()
const { parse } = createRequire(`${root}/package.json`)('acorn')
const hybridPath = `${root}/api/_lib/hybrid-store.js`
const original = await readFile(hybridPath, 'utf8')
const anchor = '  return {\n    resolveDescriptor(params) {'
assert.equal(original.split(anchor).length, 2)
// Visibility only. The original factory config, validator and write body are unchanged.
const hybrid = new SourceTextModule(original.replace(anchor,
 '  return {\n    __nullProbe: { validatePayload, assertPayload },\n    resolveDescriptor(params) {'), { identifier: pathToFileURL(hybridPath).href })
const linked = new Map()
let io = 0
async function linker(specifier, parent) {
 if (specifier === './hybrid-store.js') return hybrid
 const url = specifier.startsWith('.') ? new URL(specifier, parent.identifier).href : specifier
 if (!linked.has(url)) {
  const actual = await import(url)
  const ns = { ...actual }
  if (specifier === './local-json-store.js') {
   ns.writeJsonFile = async () => { io++; return { ok: true } }
   ns.clearLocalTombstone = async () => {}
  }
  linked.set(url, new SyntheticModule(Object.keys(ns), function () {
   for (const k of Object.keys(ns)) this.setExport(k, ns[k])
  }, { identifier: url }))
 }
 return linked.get(url)
}
await hybrid.link(linker); await hybrid.evaluate()
// Scan current tracked source, then resolve import aliases / namespaces and injectable defaults by AST.
const files = execFileSync('git', ['ls-files', 'api/_lib'], { cwd: root, encoding: 'utf8' })
 .trim().split('\n').filter(file => file.endsWith('.js'))
const rows = [], inventory = []
function walk(n, fn) { if (!n || typeof n !== 'object') return; if(n.type) fn(n); for(const v of Object.values(n)) if(Array.isArray(v)) v.forEach(c=>walk(c,fn)); else if(v && typeof v==='object') walk(v,fn) }
const hash = 'a'.repeat(64)
function keys(name, ns, mode) {
 if(name==='closePriceStore') return [ns.getClosePriceKey('2026-10-08'),ns.getClosePriceSupersessionKey('2026-10-08')]
 if(name==='benchmarkSnapshotStore') return [ns.getBenchmarkSnapshotStoreKey('2026-10-08')]
 if(name==='chipsSnapshotStore') return [ns.getChipsSnapshotKey('2026-10-08')]
 if(name==='portfolioSnapshotsStore') return [ns.getPortfolioSnapshotKey('me','2026-10-08')]
 if(name==='createCorporateActionManifestsStore') { const loc={market:'twse',code:'2330',periodStart:'2026-10-01',periodEnd:'2026-10-08',source:'official'}; return [ns.getRawObjectKey(hash),ns.getManifestHeadKey(loc),ns.getManifestVersionKey(loc,1)] }
 if(name==='createCorporateActionPreannouncementsStore') { const loc={market:'twse',table:ns.PREANNOUNCEMENT_TABLES?.twse?.[0] || 't05st16' ,capturedDate:'2026-10-08'}; return [ns.getCaptureIndexKey(loc),`${ns.getCaptureDirectory(loc)}/${hash}.json`] }
 if(name==='createHoldingsEvidenceStore') return [ns.getHoldingsEvidenceKey('me','2026-10-08'),`holdings-evidence/portfolios/me/supersessions/2026-10-08.json`]
 if(name==='createHoldingsPriceIndexStore') return [ns.pipelineKey(mode,'me'),ns.headKey(mode,'me'),ns.planKey(mode,'me',hash),ns.observationKey(mode,'me',hash,'2026-10-08'),ns.conflictKey(mode,'me',hash,'2026-10-08',hash),ns.staleKey(mode,'me',hash,'2026-10-08',hash,1),ns.runKey(mode,'me',ns.runIdFrom('2026-10-08','2026-10-08T01:00:00.000Z'))]
 return ['probe.json']
}
for(const file of files) {
 const source = await readFile(`${root}/${file}`,'utf8')
 const ast = parse(source,{ecmaVersion:'latest',sourceType:'module',locations:true})
 const imports = ast.body.filter(n => n.type === 'ImportDeclaration' && n.source.value === './hybrid-store.js')
 if (!imports.length) continue
 const names = new Set(), namespaces = new Set()
 for (const declaration of imports) for (const specifier of declaration.specifiers) {
  if (specifier.type === 'ImportSpecifier' && specifier.imported.name === 'createHybridStore') names.add(specifier.local.name)
  if (specifier.type === 'ImportNamespaceSpecifier') namespaces.add(specifier.local.name)
 }
 const factory = node => node?.type === 'Identifier' && names.has(node.name) ||
  node?.type === 'MemberExpression' && namespaces.has(node.object?.name) &&
  (node.computed ? node.property?.value : node.property?.name) === 'createHybridStore'
 // The four injectable factories default createHybridStoreImpl to the imported constructor.
 walk(ast, n => { if (n.type === 'AssignmentPattern' && factory(n.right) && n.left.type === 'Identifier') names.add(n.left.name) })
 const sites=[]
 walk(ast, n => { if(n.type==='CallExpression' && factory(n.callee)) sites.push(n.loc.start.line) })
 inventory.push({file,sites})
 const m=new SourceTextModule(source,{identifier:pathToFileURL(`${root}/${file}`).href}); await m.link(linker); await m.evaluate()
 const ns=m.namespace, instances=[]
 for(const [name,v] of Object.entries(ns)) if(v?.__nullProbe) instances.push({name,store:v,mode:null})
 for(const name of ['createCorporateActionManifestsStore','createCorporateActionPreannouncementsStore','createHoldingsEvidenceStore','createHoldingsPriceIndexStore']) if(typeof ns[name]==='function') {
  if(name==='createHoldingsPriceIndexStore') for(const mode of ns.HPI_MODES) instances.push({name,mode,store:ns[name](mode,{env:{}})})
  else instances.push({name,mode:null,store:ns[name]({env:{}})})
 }
 assert.equal(instances.length,sites.length+(file.endsWith('holdings-price-index-store.js')?ns.HPI_MODES.length-1:0),file)
 for(const {name,mode,store} of instances) for(const key of keys(name,ns,mode)) {
  const descriptor=store.resolveDescriptor(key), seam=store.__nullProbe
  let e=null; try {seam.validatePayload(null,descriptor)} catch(error){e=error}
  let we=null; const before=io
  try {await store.write(key,null,{storagePolicyOverride:{primary:'local',shadowRead:false,shadowWrite:false}})} catch(error){we=error}
  assert.equal(Boolean(e),Boolean(we),`${name}:${key}`)
  assert.equal(io-before,e?0:1)
  if(seam.assertPayload) { let custom=null; try{seam.assertPayload(null,descriptor)}catch(error){custom=error};assert.equal(Boolean(e),Boolean(custom)) }
  rows.push({file,site:sites[instances.findIndex(x=>x.name===name)]||sites[0],name,mode,keyspace:descriptor.keyspace,key:descriptor.key,validator:typeof seam.assertPayload==='function'?'custom':'default',outcome:e?'throw':'not-throw',error:e?{name:e.name,code:e.code??null,message:e.message}:null,publicWrite:we?'throw':'not-throw',ioCalls:io-before})
 }
}
const result={head:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),node:process.version,method:'memory-only closure visibility; real 17 domain modules/factory configs; real descriptor; same-instance validatePayload + public write; real custom assert call; write sink intercepted only',domainModules:inventory.length,callSites:inventory.reduce((n,x)=>n+x.sites.length,0),runtimeInstances:new Set(rows.map(x=>`${x.file}:${x.name}:${x.mode}`)).size,descriptorCases:rows.length,customInstances:new Set(rows.filter(x=>x.validator==='custom').map(x=>`${x.file}:${x.name}:${x.mode}`)).size,accepted:rows.filter(x=>x.outcome==='not-throw'),ioCalls:io,inventory,rows}
console.log(JSON.stringify(result))
