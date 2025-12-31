// @ts-check
// Run in a network namespace with synthetic credentials; the parent owns the receiver.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'

const root = path.resolve(import.meta.dirname, '..')
const cli =
  process.env.JCV_FINMIND_RESEARCH_GATE_CLI ||
  '/home/chenkuichen/app/jcv-podcast/podcast/tools/finmind-research-gate.mjs'
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-research-entries-'))
const project = path.join(temporary, 'p1'),
  gateProject = path.join(temporary, 'p3')
const entries = [
  'scripts/audit-kb-availability.mjs',
  'scripts/podcast-momentum-backtest.mjs',
  'scripts/podcast-walk-forward-smoke.mjs',
  'scripts/backtest.mjs',
  'scripts/hpi-history-export.mjs',
]
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, value)
}
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
for (const file of execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter(Boolean)) {
  const source = path.join(root, file)
  if (!path.basename(file).startsWith('.env') && fs.statSync(source).isFile())
    write(path.join(project, file), fs.readFileSync(source))
}
write(
  path.join(project, 'scripts/lib/finmind-research-cli.mjs'),
  fs.readFileSync(path.join(root, 'scripts/lib/finmind-research-cli.mjs'))
)
fs.symlinkSync(path.join(root, 'node_modules'), path.join(project, 'node_modules'))
for (const relative of [
  'finmind-research-gate.mjs',
  'lib/finmind-research-gate.mjs',
  'lib/finmind-research-calendar.mjs',
]) {
  write(
    path.join(gateProject, 'podcast/tools', relative),
    fs.readFileSync(path.join(path.dirname(cli), relative))
  )
}
write(
  path.join(gateProject, 'podcast/episode-registry.json'),
  JSON.stringify({
    schema_version: 1,
    active_episode: 'ep1',
    episodes: { ep1: { episode: 1, air_date: '2026-10-24' } },
  })
)
const gate = path.join(gateProject, 'podcast/tools/finmind-research-gate.mjs')
// Fixed synthetic Monday. Date and uptime agree; real registry/ledger are untouched.
const preload = path.join(temporary, 'clock.mjs')
write(
  preload,
  `
import fs from 'node:fs'
const read=fs.readFileSync.bind(fs), RealDate=Date
const at=RealDate.parse('2026-10-19T04:00:00Z'), anchor=${Date.now()}
const now=()=>at+RealDate.now()-anchor
fs.readFileSync=(file,...args)=>String(file)==='/proc/uptime'?String((now()-RealDate.parse('2026-01-01T00:00:00Z'))/1000)+' 0':read(file,...args)
globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[now()]))}static now(){return now()}}
const original=globalThis.fetch
globalThis.fetch=(input,init={})=>original(process.env.TEST_RECEIVER+new URL(input).pathname+new URL(input).search,{...init,headers:{...init.headers,'x-test-bypass':'direct-fetch'}})
`
)
let received = [],
  mode = 'ok'
const seenByLedger = new Map()
const server = http.createServer(async (req, res) => {
  for await (const _ of req) {
    /* drain */
  }
  const url = new URL(req.url, 'http://127.0.0.1')
  const finmind = url.pathname === '/api/v4/data' || url.pathname === '/v4/data'
  let debits = 0
  if (process.env.TEST_LEDGER && fs.existsSync(process.env.TEST_LEDGER))
    debits = fs
      .readFileSync(process.env.TEST_LEDGER, 'utf8')
      .split('\n')
      .filter((line) => line && JSON.parse(line).type === 'debit').length
  const ledgerKey = process.env.TEST_LEDGER
  const prior = seenByLedger.get(ledgerKey) || 0
  if (finmind) seenByLedger.set(ledgerKey, prior + 1)
  received.push({
    debitBeforeSend: !finmind || debits >= prior + 1,
    finmind,
    bypass: Boolean(req.headers['x-test-bypass']),
    dataset: url.searchParams.get('dataset'),
    debits,
  })
  res.writeHead(mode === '402' && finmind ? 402 : 200, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify(
      finmind
        ? {
            status: mode === '402' ? 402 : 200,
            msg: 'success',
            data: [{ date: '2026-10-16', close: 100, PER: 15, PBR: 2, dividend_yield: 3 }],
          }
        : [
            {
              公司代號: '2330',
              公司名稱: 'fixture',
              公司簡稱: 'fixture',
              出表日期: '1151019',
              產業別: '01',
              上市日期: '19900101',
            },
          ]
    )
  )
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const receiver = `http://127.0.0.1:${server.address().port}`
const gateWrapper = path.join(temporary, 'test-gate-cli.mjs')
write(
  gateWrapper,
  `await import(${JSON.stringify(preload)});await import(${JSON.stringify(gate)});`
)
const env = {
  ...process.env,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --import=${preload}`,
  FINMIND_TOKEN: 'SYNTHETIC_P1_CANARY',
  PODCAST_SKIP_DOTENV: '1',
  AS_OF_DAYS_BACK: '1',
  BACKTEST_DATE: '2026-10-16',
  BACKTEST_CODE: '2330',
  BACKTEST_ROUNDS: '1',
  JCV_FINMIND_RESEARCH_GATE_CLI: gateWrapper,
  TEST_RECEIVER: receiver,
  TEST_CLOCK_ANCHOR: String(Date.now()),
}
function child(args, extra = {}, input) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, args, {
      cwd: project,
      env: { ...env, ...extra },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = '',
      stderr = ''
    const timer = setTimeout(() => {
      proc.kill('SIGKILL')
      reject(Error('fixture child timeout'))
    }, 90000)
    proc.stdout.on('data', (data) => {
      stdout += data
    })
    proc.stderr.on('data', (data) => {
      stderr += data
    })
    proc.on('error', reject)
    proc.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
    proc.stdin.end(input === undefined ? '' : JSON.stringify(input))
  })
}
let sequence = 0
async function state(cap = 100) {
  const dir = path.join(temporary, `state-${sequence++}`)
  const entryList = entries.map((entry) => ({
    entry: `P1:${entry}`,
    sourcePath: path.join(project, entry),
    sourceSha256: sha(path.join(project, entry)),
  }))
  const extra = { JCV_FINMIND_RESEARCH_STATE: dir }
  const init = await child([gate, 'init'], extra, {
    pool: 'synthetic-p1',
    cap: Math.max(1, cap),
    entries: entryList,
    testReceiver: receiver,
  })
  assert.equal(init.code, 0, init.stdout)
  if (cap > 0) {
    const activation = await child([gate, 'activate'], extra, {
      operator: 'test',
      reason: 'offline synthetic',
      approval: 'consensus.md:R13:B_trial',
      expiry: '2026-10-20T04:00:00Z',
    })
    assert.equal(activation.code, 0, activation.stdout)
  }
  process.env.TEST_LEDGER = path.join(dir, 'ledger.jsonl')
  return extra
}
const count = () => received.filter((row) => row.finmind).length
const receipts = []
// Keep the real universe parser; limit only the fixture's input rows.
const universe = path.join(project, 'docs/podcast/tracking-universe.md')
write(
  universe,
  fs
    .readFileSync(universe, 'utf8')
    .split('\n')
    .filter((line) => !/^\|\s*[2-9]\s*\|/.test(line))
    .join('\n')
)
try {
  for (const entry of entries) {
    let command = [entry]
    if (entry.endsWith('hpi-history-export.mjs'))
      command = [
        '--input-type=module',
        '-e',
        `const m=await import('./${entry}');const d=await m.realSecurityMasterDeps();const {loadSecurityMaster}=await import('./api/_lib/adapters/security-master.js');const loaded=await loadSecurityMaster(d);if(!loaded.ok)throw Error('synthetic security master failed');`,
      ]
    const extra = await state()
    const before = count()
    const result = await child(command, extra)
    assert(count() > before, `${entry}: positive never reached receiver: ${result.stderr}`)
    assert(
      received.filter((row) => row.finmind).every((row) => !row.bypass),
      `${entry}: direct bypass observed`
    )
    receipts.push({ entry, mode: 'positive', exit: result.code, sends: count() - before })
    const denied = await state(0),
      old = count()
    const negative = await child(command, denied)
    assert.notEqual(negative.code, 0, `${entry}: refusal swallowed`)
    assert.match(negative.stderr, /RESEARCH_FINMIND_BLOCKED/)
    assert.equal(count(), old, `${entry}: denied entry sent HTTP`)
    receipts.push({ entry, mode: 'not-activated', exit: negative.code, sends: count() - old })
  }
  // Explicit forward-return branch: snapshot sparse failures must not hide this second query.
  for (const entry of [
    'scripts/podcast-momentum-backtest.mjs',
    'scripts/podcast-walk-forward-smoke.mjs',
  ]) {
    const command = entry.includes('momentum')
      ? `const m=await import('./${entry}');await m.fetchAdjustedForwardReturn('2330','2026-10-15','2026-10-16');`
      : `const m=await import('./${entry}');await m.fetchLatestClose('2330',new Date('2026-10-19'));`
    // Walk's private function is exported only in the isolated test copy.
    const file = path.join(project, entry),
      exact = fs.readFileSync(file, 'utf8')
    if (entry.includes('walk-forward')) write(file, exact + '\nexport {fetchLatestClose}\n')
    const extra = await state(),
      old = count()
    const result = await child(['--input-type=module', '-e', command], extra)
    assert.equal(result.code, 0, result.stderr)
    assert.equal(count() - old, 1)
    write(file, exact)
    receipts.push({ entry, mode: 'forward-branch', sends: 1 })
  }
  // Run latch: one 402 stops all pending probes in the same run.
  const extra = await state(),
    old = count()
  mode = '402'
  const command = `const m=await import('./scripts/audit-kb-availability.mjs');await Promise.allSettled(Array.from({length:5},()=>m.queryFinMind('SYNTHETIC','TaiwanStockInfo')));`
  await child(['--input-type=module', '-e', command], extra)
  assert.equal(count() - old, 1, 'parallel probes continued after 402')
  mode = 'ok'
  receipts.push({ mode: '402-parallel-latch', sends: count() - old })
  const last = await state(1),
    beforeLast = count()
  const capResult = await child(
    [
      '--input-type=module',
      '-e',
      `const m=await import('./scripts/audit-kb-availability.mjs');await m.queryFinMind('SYNTHETIC','TaiwanStockInfo');for(let i=0;i<3;i++){try{await m.queryFinMind('SYNTHETIC','TaiwanStockInfo')}catch(e){if(e.code!=='RESEARCH_FINMIND_BLOCKED')throw e}}`,
    ],
    last
  )
  assert.equal(capResult.code, 0, capResult.stderr)
  assert.equal(count() - beforeLast, 1)
  receipts.push({ mode: 'last-slot-and-latch', sends: count() - beforeLast })
  assert(
    received.filter((row) => row.finmind).every((row) => row.debitBeforeSend),
    'receiver saw send without its durable debit'
  )
  const hung = path.join(temporary, 'hung.mjs'),
    pidFile = path.join(temporary, 'hung.pid')
  write(
    hung,
    `import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setInterval(()=>{},1000)`
  )
  const oldAbort = count()
  const abortResult = await child(
    [
      '--input-type=module',
      '-e',
      `const {createResearchFetch}=await import('./scripts/lib/finmind-research-cli.mjs');const f=createResearchFetch(new URL('./scripts/audit-kb-availability.mjs',import.meta.url));try{await f('https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockInfo',{signal:AbortSignal.timeout(1000)});throw Error('abort not propagated')}catch(e){if(e.code!=='RESEARCH_FINMIND_BLOCKED')throw e}`,
    ],
    { JCV_FINMIND_RESEARCH_GATE_CLI: hung }
  )
  assert.equal(abortResult.code, 0, abortResult.stderr)
  assert.equal(count(), oldAbort)
  const hungPid = Number(fs.readFileSync(pidFile, 'utf8'))
  assert.throws(
    () => process.kill(hungPid, 0),
    (error) => error.code === 'ESRCH',
    'aborted CLI still alive'
  )
  receipts.push({ mode: 'abort-kills-and-reaps-cli', sends: 0 })
  // Malformed/missing CLI never falls back to fetch.
  const malformed = path.join(temporary, 'malformed.mjs')
  write(malformed, "console.log('SYNTHETIC_P1_CANARY invalid json')")
  for (const bad of [path.join(temporary, 'missing.mjs'), malformed]) {
    const extra = await state(),
      old = count()
    const result = await child(['scripts/audit-kb-availability.mjs'], {
      ...extra,
      JCV_FINMIND_RESEARCH_GATE_CLI: bad,
    })
    assert.notEqual(result.code, 0)
    assert.match(result.stderr, /RESEARCH_FINMIND_BLOCKED/)
    assert(!result.stderr.includes('SYNTHETIC_P1_CANARY'))
    assert.equal(count(), old)
    receipts.push({ mode: path.basename(bad), sends: 0 })
  }
  const quotaCli = path.join(temporary, 'quota-envelope.mjs'),
    quotaRuns = path.join(temporary, 'quota-runs')
  write(
    quotaCli,
    `import fs from 'node:fs';fs.appendFileSync(${JSON.stringify(quotaRuns)},'start\\n');console.log(JSON.stringify({version:1,ok:true,status:402,headers:{},bodyBase64:''}))`
  )
  const quotaResult = await child(['scripts/audit-kb-availability.mjs'], {
    JCV_FINMIND_RESEARCH_GATE_CLI: quotaCli,
  })
  assert.notEqual(quotaResult.code, 0)
  assert.match(quotaResult.stderr, /RESEARCH_FINMIND_BLOCKED/)
  assert.equal(fs.readFileSync(quotaRuns, 'utf8'), 'start\n')
  receipts.push({ mode: 'exit0-quota-envelope-latch', cliStarts: 1, sends: 0 })
  // Mutation changes only the send site. Actual receiver evidence must invalidate the unactivated gate.
  const adapter = path.join(project, 'scripts/lib/finmind-research-cli.mjs'),
    original = fs.readFileSync(adapter, 'utf8')
  const needle = 'return await send('
  assert(original.includes(needle))
  write(
    adapter,
    original.replace(
      needle,
      'return await (async (payload) => fetch(payload.url, {headers: payload.headers}))('
    )
  )
  for (const entry of entries) {
    const mutantState = await state(0),
      beforeMutation = count()
    let command = [entry]
    if (entry.endsWith('hpi-history-export.mjs'))
      command = [
        '--input-type=module',
        '-e',
        `const m=await import('./${entry}');const d=await m.realSecurityMasterDeps();const {loadSecurityMaster}=await import('./api/_lib/adapters/security-master.js');await loadSecurityMaster(d);`,
      ]
    const mutant = await child(command, mutantState)
    let red = false
    try {
      assert.equal(count(), beforeMutation, 'denied entry sent HTTP')
    } catch (error) {
      red = /denied entry sent HTTP/.test(error.message)
    }
    assert(
      red && count() > beforeMutation,
      `${entry}: mutation must fail the same external 0-send assertion`
    )
    receipts.push({
      entry,
      mode: 'bypass-mutation',
      validRed: red,
      sends: count() - beforeMutation,
      exit: mutant.code,
    })
  }
  write(adapter, original)
  console.log(
    JSON.stringify(
      {
        ok: true,
        receipts,
        received,
        gateSourceSha256: sha(cli),
        clock: '2026-10-19(Mon) synthetic only',
      },
      null,
      2
    )
  )
} finally {
  await new Promise((resolve) => server.close(resolve))
  fs.rmSync(temporary, { recursive: true, force: true })
}
