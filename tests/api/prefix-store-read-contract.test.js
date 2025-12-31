import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { parse } from 'acorn'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPrefixStore } from '../../api/_lib/prefix-store.js'
import { RemoteCorruptError } from '../../api/_lib/store-read-errors.js'
import { snapshotPortfolioStateStore } from '../../api/_lib/snapshot-portfolio-state-store.js'
import { snapshotBrainStore } from '../../api/_lib/snapshot-brain-store.js'
import { snapshotResearchStore } from '../../api/_lib/snapshot-research-store.js'

const policy = (primary, shadowRead = false) => ({ primary, shadowRead, shadowWrite: false })
const originalEnv = { ...process.env }
afterEach(() => {
  process.env = { ...originalEnv }
})
// Synthetic grammar controls intentionally use Reflect.apply; inventory below
// audits literal factory sites, not runtime-computed calls or plugins.
const store = (extra = {}) =>
  Reflect.apply(createPrefixStore, undefined, [
    {
      keyspaceId: 'contract.prefix',
      vercelPrefix: 'contract/',
      format: 'json',
      resolveStoragePolicy: () => policy('gcs'),
      ...extra,
    },
  ])
const rawStream = (raw) =>
  new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode(raw))
      c.close()
    },
  })
const options = (backend, result) => ({
  storagePolicyOverride: policy(backend),
  token: 'fixture',
  gcsReadImpl: async () => result,
  getImpl: async () =>
    result == null ? null : { stream: rawStream(result.rawBody ?? result.body) },
})

function walk(node, visit) {
  if (!node || typeof node !== 'object') return
  if (node.type) visit(node)
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((child) => walk(child, visit))
    else if (value && typeof value === 'object') walk(value, visit)
  }
}
function factoryCalls(source) {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
  const names = new Set(['createPrefixStore'])
  const namespaces = new Set()
  walk(ast, (node) => {
    if (node.type !== 'ImportDeclaration' || !node.source.value.endsWith('/prefix-store.js')) return
    for (const spec of node.specifiers) {
      if (spec.imported?.name === 'createPrefixStore') names.add(spec.local.name)
      if (spec.type === 'ImportNamespaceSpecifier') namespaces.add(spec.local.name)
    }
  })
  const calls = []
  walk(ast, (node) => {
    if (node.type !== 'CallExpression') return
    if (
      (node.callee.type === 'Identifier' && names.has(node.callee.name)) ||
      (node.callee.type === 'MemberExpression' &&
        namespaces.has(node.callee.object.name) &&
        node.callee.property.name === 'createPrefixStore')
    )
      calls.push(node)
  })
  return { ast, calls }
}
const nullTable = new Map([
  ['api/_lib/snapshot-portfolio-state-store.js', snapshotPortfolioStateStore],
  ['api/_lib/snapshot-brain-store.js', snapshotBrainStore],
  ['api/_lib/snapshot-research-store.js', snapshotResearchStore],
  ['tests/api/prefix-store.test.js', null],
  ['tests/api/gcs-storage.credential-preflight.test.js', null],
  ['tests/deploy/fixtures/release-storage-probe.mjs', null],
])
function assertInventory(sites) {
  expect(sites.sort()).toEqual([...nullTable.keys()].sort())
}

describe('#1107 B prefix read contract', () => {
  it('factory-inventory: tracked literal calls match the null table and public write rejects before IO', async () => {
    const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
      .split('\0')
      .filter((file) => /\.(js|mjs|cjs|jsx|ts|tsx)$/.test(file))
    const sites = []
    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      if (!source.includes('prefix-store.js') && !source.includes('createPrefixStore')) continue
      // Current matching files are JS/MJS; a new unsupported syntax fails closed.
      const { ast, calls } = factoryCalls(source)
      for (const call of calls) {
        sites.push(file)
        let instance = nullTable.get(file)
        if (!instance) {
          let prelude = ''
          walk(ast, (node) => {
            if (node.type === 'VariableDeclarator' && node.id.name === 'localOnly') {
              prelude = `const localOnly = ${source.slice(node.init.start, node.init.end)};`
            }
          })
          const config = Function(
            `${prelude} return (${source.slice(call.arguments[0].start, call.arguments[0].end)})`
          )()
          instance = Reflect.apply(createPrefixStore, undefined, [config])
        }
        const write = vi.fn()
        await expect(
          instance.write('probe.json', null, {
            storagePolicyOverride: policy('local'),
            localBackend: { write },
          })
        ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
        expect(write).not.toHaveBeenCalled()
      }
    }
    assertInventory(sites)
  })

  it('factory-inventory ratchet rejects an added alias or namespace call without changing checkout', () => {
    for (const source of [
      "import { createPrefixStore as make } from './prefix-store.js'; make({})",
      "import * as prefix from './prefix-store.js'; prefix.createPrefixStore({})",
    ]) {
      expect(factoryCalls(source).calls).toHaveLength(1)
      expect(() => assertInventory([...nullTable.keys(), 'api/_lib/new-factory.js'])).toThrow()
    }
    expect(
      factoryCalls("import { helper } from './prefix-store.js'; helper({})").calls
    ).toHaveLength(0)
  })

  it.each(['gcs', 'vercel'])(
    'prefix-payload-provenance/%s native bytes use shared typed errors; miss stays null',
    async (backend) => {
      process.env.GCS_BUCKET_PRIVATE = 'fixture-bucket'
      for (const raw of ['{ broken', 'null']) {
        const error = await store()
          .read('a.json', options(backend, { body: Buffer.from(raw), rawBody: raw }))
          .catch((e) => e)
        expect(error).toBeInstanceOf(RemoteCorruptError)
        expect(error).toMatchObject({
          code: 'REMOTE_CORRUPT',
          backend,
          key: 'contract/a.json',
          context: { backend, key: 'contract/a.json' },
        })
        if (raw === 'null') expect(error.cause.code).toBe('STORED_NULL_PAYLOAD')
        else expect(error.cause).toBeInstanceOf(SyntaxError)
      }
      await expect(store().read('a.json', options(backend, null))).resolves.toBeNull()
      await expect(
        store().read('a.json', options(backend, { rawBody: '{"ok":true}' }))
      ).resolves.toEqual({ ok: true })
    }
  )

  it('native-child: real wrapper imports parse bytes and preserve native adapter/get/stream SyntaxError identity', () => {
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import { readSnapshotPortfolioStateObject as read } from './api/_lib/snapshot-portfolio-state-store.js';
      import { RemoteCorruptError } from './api/_lib/store-read-errors.js';
      const key='snapshot/portfolio-state/2026-06-15/me/holdings.json';
      const p=primary=>({primary,shadowRead:false,shadowWrite:false});
      for (const primary of ['gcs','vercel']) {
        for (const raw of ['{bad','null']) {
          const o={storagePolicyOverride:p(primary),token:'fixture',gcsReadImpl:async()=>({body:Buffer.from(raw)}),getImpl:async()=>({stream:new Response(raw).body})};
          const e=await read(key,o).catch(e=>e); assert.ok(e instanceof RemoteCorruptError); assert.equal(e.backend,primary);
          assert.equal(e.key,key); if(raw==='null') assert.equal(e.cause.code,'STORED_NULL_PAYLOAD'); else assert.ok(e.cause instanceof SyntaxError);
        }
      }
      const protocol = new SyntaxError('adapter metadata');
      await assert.rejects(read(key,{storagePolicyOverride:p('gcs'),gcsReadImpl:async()=>{throw protocol}}),e=>e===protocol);
      const getError = new SyntaxError('get protocol');
      await assert.rejects(read(key,{storagePolicyOverride:p('vercel'),token:'fixture',getImpl:async()=>{throw getError}}),e=>e===getError);
      const streamError = new SyntaxError('body transport');
      await assert.rejects(read(key,{storagePolicyOverride:p('vercel'),token:'fixture',getImpl:async()=>({stream:new ReadableStream({start(c){c.error(streamError)}})})}),e=>e===streamError);
      console.log('native-child PASS');
    `,
      ],
      { encoding: 'utf8', env: { ...process.env, GCS_BUCKET_PRIVATE: 'fixture-bucket' } }
    )
    expect(child.status, child.stdout + child.stderr).toBe(0)
    expect(child.stdout).toContain('native-child PASS')
  })

  it('injected-provenance: native/cross-realm parse rejection is a seam contract; transport and typed errors keep identity', async () => {
    // Untagged SyntaxError is declared content by this injected payload-read seam.
    // Injectors must tag IO/protocol errors; this predicate cannot prove provenance.
    for (const backend of ['gcs', 'vercel', 'local']) {
      for (const cause of [
        new SyntaxError('bad payload'),
        runInNewContext("new SyntaxError('foreign payload')"),
      ]) {
        const error = await store()
          .read('a.json', {
            storagePolicyOverride: policy(backend),
            [`${backend}Backend`]: {
              read: async () => {
                throw cause
              },
            },
          })
          .catch((e) => e)
        expect(error.code).toBe(backend === 'local' ? 'LOCAL_CORRUPT' : 'REMOTE_CORRUPT')
        expect(error.cause).toBe(cause)
      }
      for (const error of [
        Object.assign(new SyntaxError('IO'), { code: 'ECONNRESET' }),
        Object.assign(new SyntaxError('IO'), { code: 23 }),
        new RemoteCorruptError('gcs', 'x', new SyntaxError()),
        new TypeError('envelope'),
      ]) {
        await expect(
          store().read('a.json', {
            storagePolicyOverride: policy(backend),
            [`${backend}Backend`]: {
              read: async () => {
                throw error
              },
            },
          })
        ).rejects.toBe(error)
      }
    }
  })

  it('prefix-raw-authority: raw beats cache, including null/empty/invalid envelopes and subarray bytes', async () => {
    const read = (result) => store().read('a.json', { gcsBackend: { read: async () => result } })
    await expect(read({ rawBody: '{bad', body: { ok: true } })).rejects.toMatchObject({
      code: 'REMOTE_CORRUPT',
    })
    await expect(read({ rawBody: 'null', body: { ok: true } })).rejects.toMatchObject({
      cause: { code: 'STORED_NULL_PAYLOAD' },
    })
    await expect(read({ rawBody: '{"ok":true}', body: { stale: true } })).resolves.toEqual({
      ok: true,
    })
    const bytes = new TextEncoder().encode('xxx{"ok":true}yyy').subarray(3, 14)
    await expect(read({ rawBody: bytes, body: 'bad' })).resolves.toEqual({ ok: true })
    for (const body of [
      '{"ok":true}',
      Buffer.from('{"ok":true}'),
      new TextEncoder().encode('{"ok":true}'),
    ])
      await expect(read({ body })).resolves.toEqual({ ok: true })
    for (const rawBody of [undefined, null, 0, false, {}])
      await expect(read({ rawBody, body: '{"ok":true}' })).rejects.toBeInstanceOf(TypeError)
    for (const rawBody of ['', Buffer.alloc(0)])
      await expect(read({ rawBody, body: { ok: true } })).rejects.toMatchObject({
        code: 'REMOTE_CORRUPT',
        cause: expect.any(SyntaxError),
      })
    await expect(read({ body: null })).rejects.toMatchObject({
      cause: { code: 'STORED_NULL_PAYLOAD' },
    })
    await expect(read({ body: {} })).rejects.toMatchObject({ code: 'REMOTE_CORRUPT' })
    for (const result of [false, 0, ''])
      await expect(read(result)).rejects.toBeInstanceOf(TypeError)
    await expect(read(undefined)).resolves.toBeNull()
  })

  it('prefix-null-contract: same instance validator receives real descriptor on each read; accepting grammar remains legal', async () => {
    const reject = store({
      assertPayload: vi.fn((payload, descriptor) => {
        if (payload === null && descriptor.key.endsWith('/reject.json'))
          throw new Error('reject by key')
      }),
    })
    const readOptions = { gcsBackend: { read: async () => ({ rawBody: 'null' }), write: vi.fn() } }
    await expect(reject.write('reject.json', null, readOptions)).rejects.toThrow('reject by key')
    await expect(reject.read('reject.json', readOptions)).rejects.toMatchObject({
      cause: { code: 'STORED_NULL_PAYLOAD' },
    })
    await expect(reject.write('accept.json', null, readOptions)).resolves.toBeUndefined()
    await expect(reject.read('accept.json', readOptions)).resolves.toBeNull()
    const validate = vi.fn()
    await expect(
      store({ assertPayload: validate }).read('a.json', {
        gcsBackend: { read: async () => ({ rawBody: '{"ok":true}' }) },
      })
    ).resolves.toEqual({ ok: true })
    expect(validate).not.toHaveBeenCalled() // No general read-side schema expansion.
  })

  it.each([{ rawBody: 'null' }, { body: null }])(
    'prefix-shadow-null-accepted: legal present null %j preserves primary without warnings',
    async (shadowResult) => {
      const tasks = []
      const logger = { warn: vi.fn() }
      const validate = vi.fn()
      const primaryRead = vi.fn(async () => ({ rawBody: 'null' }))
      const shadowRead = vi.fn(async () => shadowResult)
      await expect(
        store({ assertPayload: validate }).read('accept.json', {
          storagePolicyOverride: policy('gcs', true),
          logger,
          scheduleBackgroundTask: (task) => tasks.push(task),
          appendMetricImpl: vi.fn(),
          gcsBackend: { read: primaryRead },
          vercelBackend: { read: shadowRead },
        })
      ).resolves.toBeNull()
      expect(primaryRead).toHaveBeenCalledOnce()
      expect(shadowRead).toHaveBeenCalledOnce()
      expect(tasks).toHaveLength(1)
      await Promise.all(tasks.map((task) => task()))
      expect(logger.warn).not.toHaveBeenCalled()
      expect(validate).toHaveBeenCalledTimes(2)
      expect(validate).toHaveBeenCalledWith(
        null,
        expect.objectContaining({ key: 'contract/accept.json', format: 'json' })
      )
    }
  )

  it('prefix-validator-required: direct read without a validator is TypeError rather than REMOTE_CORRUPT', () => {
    // Export the real private read path in an isolated child; production exports stay unchanged.
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import { readFileSync } from 'node:fs';
      import { pathToFileURL } from 'node:url';
      import { parse } from 'acorn';
      const moduleUrl = pathToFileURL(process.cwd() + '/api/_lib/prefix-store.js');
      let source = readFileSync(moduleUrl, 'utf8');
      const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
      for (const node of ast.body.slice().reverse()) {
        if (node.type !== 'ImportDeclaration' || !node.source.value.startsWith('.')) continue;
        source = source.slice(0, node.source.start) + JSON.stringify(new URL(node.source.value, moduleUrl).href) + source.slice(node.source.end);
      }
      source += '\\nexport { readFromStore };';
      const { readFromStore } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
      const descriptor = { keyspace: 'contract.prefix', key: 'contract/accept.json', format: 'json' };
      for (const result of [{ rawBody: 'null' }, { body: null }]) {
        for (const validatePayload of [undefined, null, false, {}]) {
          const options = { gcsBackend: { read: async () => result } };
          if (validatePayload !== undefined) options.validatePayload = validatePayload;
          await assert.rejects(readFromStore('gcs', descriptor, options), error => {
            assert.ok(error instanceof TypeError);
            assert.equal(error.message, 'prefix-store read requires validatePayload');
            assert.equal(error.code, undefined);
            assert.equal(error.cause, undefined);
            return true;
          });
        }
      }
      console.log('prefix-validator-required PASS');
    `,
      ],
      { encoding: 'utf8', env: process.env }
    )
    expect(child.status, child.stdout + child.stderr).toBe(0)
    expect(child.stdout).toContain('prefix-validator-required PASS')
  })

  it('prefix-text-contract: text null and empty bytes stay text; injected text SyntaxError is unchanged', async () => {
    const text = store({ format: 'text' })
    for (const rawBody of ['null', '', '{bad'])
      await expect(
        text.read('a.txt', { gcsBackend: { read: async () => ({ rawBody, body: 'stale' }) } })
      ).resolves.toBe(rawBody)
    await expect(
      text.read('a.txt', { gcsBackend: { read: async () => ({ body: null }) } })
    ).resolves.toBe('')
    const error = new SyntaxError('text IO')
    await expect(
      text.read('a.txt', {
        gcsBackend: {
          read: async () => {
            throw error
          },
        },
      })
    ).rejects.toBe(error)
  })

  it('prefix-local-contract: native local parse/null are LOCAL_CORRUPT and absence/IO/version behavior stays intact', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'prefix-contract-'))
    try {
      await mkdir(path.join(root, 'contract'))
      for (const raw of ['{bad', 'null']) {
        await writeFile(path.join(root, 'contract/a.json'), raw)
        const error = await store()
          .read('a.json', { storagePolicyOverride: policy('local'), localDataDir: root })
          .catch((e) => e)
        expect(error.code).toBe('LOCAL_CORRUPT')
        if (raw === 'null') expect(error.cause.code).toBe('STORED_NULL_PAYLOAD')
        else expect(error.cause).toBeInstanceOf(SyntaxError)
      }
      await expect(
        store().read('missing.json', { storagePolicyOverride: policy('local'), localDataDir: root })
      ).resolves.toBeNull()
      await mkdir(path.join(root, 'contract/directory.json'))
      await expect(
        store().read('directory.json', {
          storagePolicyOverride: policy('local'),
          localDataDir: root,
        })
      ).rejects.toMatchObject({ code: 'EISDIR' })
      await writeFile(path.join(root, 'contract/a.json'), '{"ok":true}')
      await expect(
        store().read('a.json', { storagePolicyOverride: policy('local'), localDataDir: root })
      ).resolves.toEqual({ ok: true })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('prefix-shadow-corrupt: primary payload/miss preserved, typed logger retained, sample errors warn only, writes zero', async () => {
    for (const primaryBody of ['{"ok":true}', null]) {
      for (const bad of ['{bad', 'null']) {
        const tasks = []
        const logger = { warn: vi.fn() }
        const write = vi.fn()
        const o = {
          storagePolicyOverride: policy('gcs', true),
          logger,
          scheduleBackgroundTask: (task) => tasks.push(task),
          gcsBackend: {
            read: async () => (primaryBody == null ? null : { rawBody: primaryBody }),
            write,
          },
          vercelBackend: { read: async () => ({ rawBody: bad }), write },
        }
        await expect(store().read('a.json', o)).resolves.toEqual(
          primaryBody == null ? null : { ok: true }
        )
        await Promise.all(tasks.map((task) => task()))
        expect(logger.warn.mock.calls.at(-1)[1]).toBeInstanceOf(RemoteCorruptError)
        expect(write).not.toHaveBeenCalled()
      }
    }
    process.env.GCS_BUCKET_PRIVATE = 'fixture-bucket'
    for (const badBackend of ['gcs', 'vercel']) {
      const tasks = []
      const logger = { warn: vi.fn() }
      const o = {
        storagePolicyOverride: policy('gcs', true),
        shadowSampleSize: 1,
        logger,
        scheduleBackgroundTask: (task) => tasks.push(task),
      }
      for (const backend of ['gcs', 'vercel'])
        o[`${backend}Backend`] = {
          listPage: async () => ({ items: [{ key: 'contract/a.json' }] }),
          read: async () => ({ rawBody: backend === badBackend ? 'null' : '{"ok":true}' }),
          write: vi.fn(),
        }
      await expect(store().list({}, o)).resolves.toMatchObject({
        items: [expect.objectContaining({ key: 'contract/a.json' })],
      })
      await Promise.all(tasks.map((task) => task()))
      expect(logger.warn.mock.calls.some((call) => call[1] instanceof RemoteCorruptError)).toBe(
        true
      )
      expect(o.gcsBackend.write).not.toHaveBeenCalled()
      expect(o.vercelBackend.write).not.toHaveBeenCalled()
    }
  })

  it('prefix-raw-comparable: shadow compares parsed raw instead of cached payload', async () => {
    const tasks = []
    const logger = { warn: vi.fn() }
    const append = vi.fn()
    await expect(
      store().read('a.json', {
        storagePolicyOverride: policy('gcs', true),
        logger,
        scheduleBackgroundTask: (task) => tasks.push(task),
        appendMetricImpl: append,
        gcsBackend: { read: async () => ({ rawBody: '{"ok":true}', body: { stale: true } }) },
        vercelBackend: { read: async () => ({ rawBody: '{"ok":true}', body: { other: true } }) },
      })
    ).resolves.toEqual({ ok: true })
    await Promise.all(tasks.map((task) => task()))
    expect(logger.warn).not.toHaveBeenCalled()
  })
})
