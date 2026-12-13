#!/usr/bin/env node
// Offline regression. Only links dated JSON into a disposable store. Never print
// request codes, provider messages, payloads or paths, even on a failed assertion.
import { mkdir, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'

async function check(folder) {
  const root = await mkdtemp(path.join(tmpdir(), 'pd-overview-'))
  const dir = path.join(root, 'chips-snapshot')
  try {
    await mkdir(dir)
    process.env = {
      NODE_ENV: 'test',
      VITEST: 'true',
      STORAGE_LOCAL_DATA_DIR: root,
      PD_STORAGE_LOCAL_ONLY: '1',
      TZ: 'Asia/Taipei',
    }
    globalThis.fetch = async () => {
      throw new Error('offline')
    }
    net.Socket.prototype.connect = () => {
      throw new Error('offline')
    }
    const { default: overview } = await import('../api/chips-overview.js')
    const files = (await readdir(folder))
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .sort()
    if (!files.length) throw new Error()
    for (const name of files) {
      const date = name.slice(0, 10)
      const source = path.resolve(folder, name)
      const { holdings } = JSON.parse(await readFile(source, 'utf8'))
      await symlink(source, path.join(dir, name))
      const keys = Object.keys(holdings)
      let resolved = 0
      for (let offset = 0; offset < keys.length; offset += 32) {
        const codes = keys.slice(offset, offset + 32)
        const res = {
          status(n) {
            this.code = n
            return this
          },
          json(value) {
            this.body = value
          },
          setHeader() {},
        }
        await overview({ method: 'POST', body: { date, codes, portfolioId: 'me' } }, res)
        if (res.code !== 200 || res.body.meta.storage.source !== 'local') throw new Error()
        resolved += res.body.holdings.filter(
          (row) =>
            row.asOf?.inst === date &&
            row.asOf?.margin === date &&
            Number.isFinite(row.inst) &&
            Number.isFinite(row.margin)
        ).length
      }
      process.stdout.write(date + ' ' + resolved + '/' + keys.length + '\n')
      if (!resolved) throw new Error()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

for (const method of ['warn', 'error', 'info', 'log', 'debug']) console[method] = () => {}
try {
  if (process.argv.length !== 3) throw new Error()
  await check(process.argv[2])
} catch {
  process.stderr.write('Local chips overview check failed\n')
  process.exitCode = 1
}
