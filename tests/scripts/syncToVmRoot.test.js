import { mkdtemp, readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  buildVercelMirror,
  parseArgs,
  resolveApiBaseUrl,
  resolveProdUrl,
} from '../../scripts/sync-to-vm-root.mjs'

function createMockResponse(
  body,
  { contentType = 'text/plain; charset=utf-8', status = 200, url } = {}
) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body)
  return {
    status,
    url,
    headers: new Headers({ 'content-type': contentType }),
    async text() {
      return buffer.toString('utf8')
    },
    async arrayBuffer() {
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    },
  }
}

describe('sync-to-vm-root', () => {
  afterEach(() => {
    delete process.env.PROD_VERCEL_URL
    delete process.env.VITE_API_BASE_URL
  })

  it('parses mirror mode without changing legacy flags', () => {
    expect(
      parseArgs([
        '--mirror-vercel',
        '--dry-run',
        '--prod-url=https://example.vercel.app',
        '--backup-dir=/tmp/backup',
      ])
    ).toMatchObject({
      mirrorVercel: true,
      dryRun: true,
      prodUrl: 'https://example.vercel.app',
      backupDir: '/tmp/backup',
    })
  })

  it('defaults local build API base to the VM root URL, not production Vercel', () => {
    const options = parseArgs(['--root-url=http://vm-root.test/'])

    expect(resolveProdUrl(options, {})).toMatchObject({
      url: '',
      source: 'none',
      warning: null,
    })
    expect(resolveApiBaseUrl(options)).toBe('http://vm-root.test/')
  })

  // Phase 9 R2 (Qwen R1 regression-safety -1): end-to-end subprocess
  // exercise of the script's main() entry point. The unit tests above
  // cover `parseArgs` / `resolveProdUrl` / `resolveApiBaseUrl` in
  // isolation, but did NOT prove that the `--help` and missing-prod-url
  // error paths actually surface through `main()` when the script is
  // invoked as a CLI. This subprocess test closes the gap.
  describe('main() CLI entrypoint (end-to-end)', () => {
    const scriptPath = path.resolve(process.cwd(), 'scripts/sync-to-vm-root.mjs')

    it('--help exits 0 and prints usage without touching the network', () => {
      const result = spawnSync('node', [scriptPath, '--help'], {
        encoding: 'utf8',
        timeout: 10000,
      })
      expect(result.status).toBe(0)
      // Help output goes to stdout; should mention CLI flag names.
      expect(result.stdout).toMatch(/--root-url|--prod-url|--mirror-vercel|--dry-run/)
    })

    it('exits with error when --mirror-vercel is set without --prod-url or PROD_VERCEL_URL', () => {
      const env = { ...process.env }
      // Ensure the env doesn't accidentally supply a prod URL
      delete env.PROD_VERCEL_URL
      delete env.VITE_API_BASE_URL
      const result = spawnSync('node', [scriptPath, '--mirror-vercel', '--dry-run'], {
        encoding: 'utf8',
        timeout: 10000,
        env,
      })
      // The script throws when required:true and no source supplies a URL.
      expect(result.status).not.toBe(0)
      expect((result.stderr || '') + (result.stdout || '')).toMatch(
        /--mirror-vercel requires --prod-url or PROD_VERCEL_URL/
      )
    })
  })

  it('requires an explicit production URL for mirror mode', () => {
    const missingUrlOptions = parseArgs(['--mirror-vercel'])

    expect(() => resolveProdUrl(missingUrlOptions, {}, { required: true })).toThrow(
      /--mirror-vercel requires --prod-url or PROD_VERCEL_URL/
    )

    expect(
      resolveProdUrl(
        parseArgs(['--mirror-vercel', '--prod-url=https://example.vercel.app']),
        {},
        { required: true }
      )
    ).toMatchObject({
      url: 'https://example.vercel.app',
      source: 'cli',
    })
  })

  it('builds dist-from-vercel by crawling same-origin html/css/js assets', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'sync-to-vm-root-'))
    const responses = new Map([
      [
        'https://example.vercel.app/',
        createMockResponse(
          `<!doctype html>
          <html>
            <head>
              <style>@font-face { src: url('/fonts/SourceHanSansTC-Regular.woff2'); }</style>
              <link rel="icon" href="/favicon.svg" />
              <link rel="stylesheet" href="/assets/index-BBB.css" />
              <script type="module" src="/assets/index-AAA.js"></script>
            </head>
          </html>`,
          { contentType: 'text/html; charset=utf-8', url: 'https://example.vercel.app/' }
        ),
      ],
      [
        'https://example.vercel.app/assets/index-AAA.js',
        createMockResponse(
          `import "./lazy-CCC.js";
          const featureLoader = () => import("./feature-DDD.js");
          const logo = "/icons/app.svg";
          const ignored = "/portfolio-report/progress.json";
          console.log(featureLoader, logo, ignored);`,
          {
            contentType: 'application/javascript',
            url: 'https://example.vercel.app/assets/index-AAA.js',
          }
        ),
      ],
      [
        'https://example.vercel.app/assets/index-BBB.css',
        createMockResponse(`body { background-image: url('/images/hero.png'); }`, {
          contentType: 'text/css',
          url: 'https://example.vercel.app/assets/index-BBB.css',
        }),
      ],
      [
        'https://example.vercel.app/assets/lazy-CCC.js',
        createMockResponse(`console.log('lazy chunk');`, {
          contentType: 'application/javascript',
          url: 'https://example.vercel.app/assets/lazy-CCC.js',
        }),
      ],
      [
        'https://example.vercel.app/assets/feature-DDD.js',
        createMockResponse(`console.log('feature chunk');`, {
          contentType: 'application/javascript',
          url: 'https://example.vercel.app/assets/feature-DDD.js',
        }),
      ],
      [
        'https://example.vercel.app/fonts/SourceHanSansTC-Regular.woff2',
        createMockResponse(Buffer.from('font-bytes'), {
          contentType: 'font/woff2',
          url: 'https://example.vercel.app/fonts/SourceHanSansTC-Regular.woff2',
        }),
      ],
      [
        'https://example.vercel.app/favicon.svg',
        createMockResponse('<svg></svg>', {
          contentType: 'image/svg+xml',
          url: 'https://example.vercel.app/favicon.svg',
        }),
      ],
      [
        'https://example.vercel.app/icons/app.svg',
        createMockResponse('<svg></svg>', {
          contentType: 'image/svg+xml',
          url: 'https://example.vercel.app/icons/app.svg',
        }),
      ],
      [
        'https://example.vercel.app/images/hero.png',
        createMockResponse(Buffer.from([137, 80, 78, 71]), {
          contentType: 'image/png',
          url: 'https://example.vercel.app/images/hero.png',
        }),
      ],
    ])

    const fetchImpl = async (url) => {
      const response = responses.get(String(url))
      if (!response) {
        return createMockResponse('not found', {
          contentType: 'text/plain',
          status: 404,
          url: String(url),
        })
      }
      return response
    }

    const result = await buildVercelMirror({
      prodUrl: 'https://example.vercel.app/',
      outputDir: tempDir,
      fetchImpl,
    })

    expect(result.indexInfo).toMatchObject({
      mainAsset: '/assets/index-AAA.js',
      cssAsset: '/assets/index-BBB.css',
    })

    await expect(readFile(path.join(tempDir, 'index.html'), 'utf8')).resolves.toContain(
      '/assets/index-AAA.js'
    )
    await expect(readFile(path.join(tempDir, 'assets', 'index-AAA.js'), 'utf8')).resolves.toContain(
      'featureLoader'
    )
    await expect(readFile(path.join(tempDir, 'assets', 'lazy-CCC.js'), 'utf8')).resolves.toContain(
      'lazy chunk'
    )
    await expect(
      readFile(path.join(tempDir, 'assets', 'feature-DDD.js'), 'utf8')
    ).resolves.toContain('feature chunk')
    await expect(
      readFile(path.join(tempDir, 'fonts', 'SourceHanSansTC-Regular.woff2'))
    ).resolves.toHaveLength(10)
    await expect(readFile(path.join(tempDir, 'favicon.svg'), 'utf8')).resolves.toContain('<svg>')
    await expect(readFile(path.join(tempDir, 'icons', 'app.svg'), 'utf8')).resolves.toContain(
      '<svg>'
    )
    await expect(readFile(path.join(tempDir, 'images', 'hero.png'))).resolves.toHaveLength(4)
    await expect(
      readFile(path.join(tempDir, 'portfolio-report', 'progress.json'), 'utf8')
    ).rejects.toThrow()
    expect(result.files.map((file) => file.relativePath)).toEqual(
      expect.arrayContaining([
        'assets/feature-DDD.js',
        'assets/index-AAA.js',
        'assets/index-BBB.css',
        'assets/lazy-CCC.js',
        'favicon.svg',
        'fonts/SourceHanSansTC-Regular.woff2',
        'icons/app.svg',
        'images/hero.png',
        'index.html',
      ])
    )
  })
})
