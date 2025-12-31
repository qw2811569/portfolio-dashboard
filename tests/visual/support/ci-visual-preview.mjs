import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { preview } from 'vite'

const host = '127.0.0.1'

export async function withVisualPreviews(base, head, run) {
  const servers = []
  async function start(root) {
    await access(resolve(root, 'dist/index.html'))
    // Serve only the already-built SPA. Do not load the dev API proxy or local env files.
    const server = await preview({
      root,
      configFile: false,
      envFile: false,
      preview: { host, port: 0, strictPort: true },
    })
    servers.push(server)
    const address = server.httpServer.address()
    if (!address || typeof address === 'string' || !address.port)
      throw new Error(`Preview did not bind a TCP port: ${root}`)
    return `http://${host}:${address.port}`
  }

  try {
    const baseUrl = await start(base)
    const headUrl = await start(head)
    return await run({ baseUrl, headUrl })
  } finally {
    await Promise.all(servers.map((server) => server.close()))
  }
}

async function main(base, head, ...playwrightArgs) {
  if (!base || !head || !playwrightArgs.length)
    throw new Error(
      'Usage: node tests/visual/support/ci-visual-preview.mjs <base-root> <head-root> <Playwright args…>'
    )
  await withVisualPreviews(resolve(base), resolve(head), async ({ baseUrl, headUrl }) => {
    console.log(`Visual previews: base=${baseUrl} head=${headUrl}`)
    const child = spawn(
      process.execPath,
      [resolve('node_modules/@playwright/test/cli.js'), ...playwrightArgs],
      {
        stdio: 'inherit',
        env: { ...process.env, VISUAL_BASE_URL: baseUrl, CANONICAL_BASE_URL: headUrl },
      }
    )
    const [code, signal] = await once(child, 'exit')
    if (signal) console.error(`Playwright terminated by ${signal}`)
    process.exitCode = code ?? 1
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main(...process.argv.slice(2))
