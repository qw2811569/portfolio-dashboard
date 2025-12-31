import { describe, expect, it } from 'vitest'

import {
  assertVmHostMatchesBaseUrl,
  extractApiLocationBlock,
  extractLocationBlock,
  extractSshHost,
  findIndexAsset,
  hostKey,
  normalizeAssetPath,
  releaseIdentityMatches,
} from '../../scripts/verify-vm-fullstack-helpers.mjs'

describe('verify-vm-fullstack helpers', () => {
  it('checks the active physical release rather than the deployment seed clone HEAD', () => {
    const sha = 'a'.repeat(40)
    const release = '/var/www/app/releases/approved'
    const identity = { expectedSha: sha, targetSha: sha, healthSha: sha, headerSha: sha,
      realPath: release, cwd: release, releasePath: release, sourceCloneSha: 'b'.repeat(40) }
    expect(releaseIdentityMatches(identity)).toBe(true)
    for (const mismatch of [
      { targetSha: 'b'.repeat(40) }, { healthSha: 'b'.repeat(40) }, { headerSha: 'unknown' },
      { realPath: '' }, { cwd: '/var/www/app/current' }, { releasePath: '/var/www/app/releases/other' },
      { expectedSha: undefined },
    ]) expect(releaseIdentityMatches({ ...identity, ...mismatch })).toBe(false)
  })
  it('normalizes SSH and sslip hosts to the same IPv4 key', () => {
    expect(extractSshHost('chenkuichen@35.236.155.62')).toBe('35.236.155.62')
    expect(hostKey('35.236.155.62.sslip.io')).toBe('35.236.155.62')
  })

  it('rejects accidental SSH/HTTP cross-VM verification', () => {
    expect(() =>
      assertVmHostMatchesBaseUrl({
        vmHost: 'chenkuichen@35.236.155.62',
        vmBaseUrl: 'http://34.80.207.76',
      })
    ).toThrow(/do not point to the same host/u)
  })

  it('allows intentional proxy mismatch only when explicitly enabled', () => {
    expect(() =>
      assertVmHostMatchesBaseUrl({
        vmHost: 'chenkuichen@35.236.155.62',
        vmBaseUrl: 'http://34.80.207.76',
        allowMismatch: true,
      })
    ).not.toThrow()
  })

  it('extracts the Vite index asset from HTML', () => {
    const html = '<script type="module" crossorigin src="/assets/index-abc123.js"></script>'

    expect(findIndexAsset(html)).toBe('/assets/index-abc123.js')
    expect(normalizeAssetPath('https://example.test/assets/index-abc123.js')).toBe(
      '/assets/index-abc123.js'
    )
  })

  it('extracts only the nginx API location block', () => {
    const config = `
server {
  location ^~ /api/ {
    proxy_pass http://127.0.0.1:3000;
  }
  location /internal/ {
    limit_req zone=jcv_rate burst=20 nodelay;
  }
}`

    const apiBlock = extractLocationBlock(config, 'location ^~ /api/')

    expect(apiBlock).toContain('proxy_pass')
    expect(apiBlock).not.toContain('limit_req')
  })

  it('supports jcv-dev nginx location /api/ syntax', () => {
    const config = `
server {
  location /api/ {
    proxy_pass http://127.0.0.1:3000;
  }
  location /github/webhook {
    limit_req zone=jcv_rate burst=20 nodelay;
  }
}`

    const apiBlock = extractApiLocationBlock(config)

    expect(apiBlock).toContain('location /api/')
    expect(apiBlock).not.toContain('limit_req')
  })
})
