import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { test } from 'node:test'

// Exercise the real smoke process and Chromium against a private HTTP server.
// UI_SMOKE_SUBJECT lets a reviewer run this same witness against a removed fix.
const subject = resolve(process.env.UI_SMOKE_SUBJECT || 'scripts/ui-smoke.cjs')

async function runSmoke(scenario, host = '127.0.0.1') {
  const requests = []
  let markersConsumed = false
  let pendingResearchRelease
  const releaseResearch = () => {
    if (!markersConsumed || !pendingResearchRelease) return
    requests.push('release post-marker research GET')
    pendingResearchRelease.writeHead(200)
    pendingResearchRelease.end()
    pendingResearchRelease = null
  }
  const foreignServer = createServer((req, res) => {
    requests.push(`foreign ${req.method} ${req.url}`)
    res.writeHead(503, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    })
    res.end(JSON.stringify({ reports: null, error: 'research-unavailable' }))
  })
  await new Promise((done) => foreignServer.listen(0, '127.0.0.1', done))
  const foreignUrl = `http://127.0.0.1:${foreignServer.address().port}/api/research`
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    requests.push(`${req.method} ${url.pathname}`)
    if (scenario === 'postMarker' && url.pathname === '/after-markers') {
      pendingResearchRelease = res
      releaseResearch()
      return
    }
    if (url.pathname === '/boot.js') {
      const timer = setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
        res.end("await fetch('/api/research'); document.body.textContent = '持倉看板 持倉 籌碼'")
      }, 22000)
      res.once('close', () => clearTimeout(timer))
      return
    }
    if (
      url.pathname === '/api/research' &&
      ['stalledBody', 'truncatedBody', 'invalidBody'].includes(scenario)
    ) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (scenario === 'stalledBody') res.write('{"reports":')
      else res.end(scenario === 'truncatedBody' ? '{"reports":' : 'not JSON')
      return
    }
    if (url.pathname === '/api/research' && scenario === 'remoteHealthy') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ reports: [] }))
      return
    }
    if (url.pathname === '/api/research' && url.searchParams.get('timing') === 'late') {
      // Keep this 503 behind browser close: the old gate can never observe it.
      // This establishes ordering without a sleep or a machine-speed assumption.
      res.writeHead(503, { 'Content-Type': 'application/json' })
      return
    }
    if (scenario === 'exRights500' && url.pathname === '/api/ex-rights') {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Internal error' }))
      return
    }
    if (url.pathname !== '/') {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ reports: null, error: 'research-unavailable' }))
      return
    }
    const research = `fetch('/api/research').then(r => r.json())`
    const marker = `document.body.textContent = '持倉看板 持倉 籌碼'`
    const scripts = {
      early: `await ${research}; ${marker}`,
      // The server withholds this response beyond marker readiness.
      late: `void fetch('/api/research?timing=late'); ${marker}`,
      postMarker: `${marker}; await fetch('/after-markers'); await ${research}`,
      other503: `${marker}; await fetch('/api/unexpected'); await ${research}`,
      exRights503: `${marker}; await fetch('/api/ex-rights?portfolioId=me&codes=2330'); await ${research}`,
      exRights500: `${marker}; await fetch('/api/ex-rights?portfolioId=me&codes=2330'); await ${research}`,
      exRightsWrongPath503: `${marker}; await fetch('/api/ex-rights-other?portfolioId=me'); await fetch('/x/api/ex-rights?portfolioId=me'); await ${research}`,
      wrongPath: `${marker}; await fetch('/api/research-extract')`,
      wrongMethod: `${marker}; await fetch('/api/research', {method:'POST'})`,
      absent: marker,
      remoteHealthy: `await ${research}; ${marker}`,
      stalledBody: `await fetch('/api/research'); ${marker}`,
      truncatedBody: `await fetch('/api/research'); ${marker}`,
      invalidBody: `await fetch('/api/research'); ${marker}`,
      foreignOrigin: `await fetch(${JSON.stringify(foreignUrl)}, {mode: "no-cors"}); await ${research}; ${marker}`,
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(
      scenario === 'slowBoot'
        ? '<html><body><script type="module" src="/boot.js"></script></body></html>'
        : `<html><body><script type="module">${scripts[scenario]}</script></body></html>`
    )
  })
  await new Promise((done) => server.listen(0, host, done))
  const { port } = server.address()
  try {
    return await new Promise((done, reject) => {
      const child = spawn(process.execPath, [subject], {
        env: {
          ...process.env,
          APP_URL: `http://${host}:${port}`,
          ...(scenario === 'postMarker' ? { DEBUG: 'pw:api' } : {}),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let output = ''
      child.stdout.on('data', (chunk) => {
        output += chunk
      })
      child.stderr.on('data', (chunk) => {
        output += chunk
        // Release from marker consumption, independently of the response wait.
        // Real Playwright diagnostics also prove which branch the child took.
        // Accumulate chunks so a split diagnostic line cannot lose the handshake.
        if (scenario === 'postMarker' && !markersConsumed &&
            output.includes('<= locator.innerText succeeded')) {
          markersConsumed = true
          requests.push('markers consumed before research GET')
          releaseResearch()
        }
      })
      const timer = setTimeout(() => child.kill('SIGKILL'), scenario === 'slowBoot' ? 65000 : 35000)
      child.on('error', reject)
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        console.log('smoke-witness', JSON.stringify({ scenario, code, signal, output, requests }))
        done({ code, signal, output, requests })
      })
    })
  } finally {
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
    foreignServer.closeAllConnections()
    await new Promise((done) => foreignServer.close(done))
  }
}

test('research fixture completes with a post-marker GET through the response wait', async () => {
  const result = await runSmoke('postMarker')
  assert.equal(result.code, 0, JSON.stringify(result))
  assert.equal(result.signal, null)
  assert.match(result.output, /UI smoke passed/)
  const markerRead = result.output.indexOf('<= locator.innerText succeeded')
  const waitStarted = result.output.indexOf('=> page.waitForResponse started')
  const fixtureStarted = result.output.indexOf('=> route.fulfill started')
  const fixtureCompleted = result.output.indexOf('<= route.fulfill succeeded')
  assert.ok(markerRead >= 0 && waitStarted > markerRead, JSON.stringify(result))
  assert.ok(fixtureStarted > waitStarted && fixtureCompleted > fixtureStarted, JSON.stringify(result))
  assert.ok(result.requests.includes('GET /after-markers'), JSON.stringify(result))
  assert.ok(result.requests.includes('markers consumed before research GET'), JSON.stringify(result))
  assert.ok(result.requests.includes('release post-marker research GET'), JSON.stringify(result))
  assert.ok(!result.requests.includes('GET /api/research'), JSON.stringify(result))
})

for (const timing of ['early', 'late']) {
  test(`research fixture completes with ${timing} bootstrap request`, async () => {
    const result = await runSmoke(timing)
    assert.equal(result.code, 0, JSON.stringify(result))
    assert.match(result.output, /UI smoke passed/)
    // The real fixture owns only research GET, not the API server.
    assert.ok(!result.requests.includes('GET /api/research'), JSON.stringify(result))
  })
}

test('an unrelated 503 after markers still fails', async () => {
  const result = await runSmoke('other503')
  assert.equal(result.code, 1, JSON.stringify(result))
  assert.match(result.output, /response:503:.*\/api\/unexpected/)
})

test('expected 503 on /api/ex-rights with query string passes smoke', async () => {
  const result = await runSmoke('exRights503')
  assert.equal(result.code, 0, JSON.stringify(result))
  assert.match(result.output, /UI smoke passed/)
  assert.ok(result.requests.includes('GET /api/ex-rights'))
})

test('500 on /api/ex-rights still fails smoke', async () => {
  const result = await runSmoke('exRights500')
  assert.equal(result.code, 1, JSON.stringify(result))
  assert.match(result.output, /response:500:.*\/api\/ex-rights/)
})

test('503 on lookalike /api/ex-rights paths still fails smoke', async () => {
  const result = await runSmoke('exRightsWrongPath503')
  assert.equal(result.code, 1, JSON.stringify(result))
  assert.match(result.output, /response:503:.*\/api\/ex-rights-other/)
  assert.match(result.output, /response:503:.*\/x\/api\/ex-rights/)
})

for (const scenario of ['wrongPath', 'wrongMethod', 'absent']) {
  test(`missing research GET fails closed: ${scenario}`, { timeout: 35000 }, async () => {
    const result = await runSmoke(scenario)
    assert.equal(result.code, 1, JSON.stringify(result))
    assert.match(result.output, /waitForResponse.*Timeout|Timeout.*exceeded/s)
    if (scenario === 'wrongMethod') assert.ok(result.requests.includes('POST /api/research'))
    if (scenario === 'wrongPath') assert.ok(result.requests.includes('GET /api/research-extract'))
  })
}

test(
  'cold bootstrap keeps the 90s marker budget before the research wait',
  { timeout: 70000 },
  async () => {
    const result = await runSmoke('slowBoot')
    assert.equal(result.code, 0, JSON.stringify(result))
    assert.ok(result.requests.includes('GET /boot.js'))
    assert.ok(!result.requests.includes('GET /api/research'), JSON.stringify(result))
  }
)

test('APP_URL outside fixture host allowlist observes real research 503', async () => {
  const result = await runSmoke('early', '127.0.0.2')
  assert.equal(result.code, 1, JSON.stringify(result))
  assert.match(result.output, /response:503:.*127\.0\.0\.2.*\/api\/research/)
  assert.ok(result.requests.includes('GET /api/research'))
})

test('APP_URL outside fixture host allowlist can pass a real healthy response', async () => {
  const result = await runSmoke('remoteHealthy', '127.0.0.2')
  assert.equal(result.code, 0, JSON.stringify(result))
  assert.ok(result.requests.includes('GET /api/research'), JSON.stringify(result))
})

test('fixture does not intercept research on a different origin', async () => {
  const result = await runSmoke('foreignOrigin')
  assert.equal(result.code, 1, JSON.stringify(result))
  assert.match(result.output, /response:503:.*\/api\/research/)
  assert.ok(result.requests.includes('foreign GET /api/research'), JSON.stringify(result))
  assert.ok(!result.requests.includes('GET /api/research'), JSON.stringify(result))
})

for (const scenario of ['stalledBody', 'truncatedBody', 'invalidBody']) {
  test(`research 200 does not hide a broken body: ${scenario}`, { timeout: 40000 }, async () => {
    const result = await runSmoke(scenario, '127.0.0.2')
    assert.equal(result.code, 1, JSON.stringify(result))
    assert.match(result.output, /research history response:/)
    if (scenario === 'stalledBody') assert.match(result.output, /Timeout.*headers\/body/)
    else assert.match(result.output, /JSON/)
  })
}
