// @ts-check
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const installer = fs.readFileSync(path.join(repoRoot, 'deploy/install-https.sh'), 'utf8')
const nginxConfig = fs.readFileSync(path.join(repoRoot, 'deploy/nginx-jcv-https.conf'), 'utf8')

function extractBraceBlock(source, marker, fromIndex = 0) {
  const markerIndex = source.indexOf(marker, fromIndex)
  if (markerIndex < 0) throw new Error(`missing block marker: ${marker}`)
  const openIndex = source.indexOf('{', markerIndex)
  if (openIndex < 0) throw new Error(`missing opening brace after: ${marker}`)

  let depth = 0
  for (let index = openIndex; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1
    if (source[index] !== '}') continue
    depth -= 1
    if (depth === 0) return source.slice(markerIndex, index + 1)
  }

  throw new Error(`missing closing brace after: ${marker}`)
}

describe('jcv-dev HTTPS cutover config', () => {
  it('uses the current GCP project and a rollback-safe single active-site transaction', () => {
    expect(installer).toContain('GCP_PROJECT="${GCP_PROJECT:-jcv-dev-joyce-20260605}"')
    expect(installer).toContain('ENABLE_GCLOUD_FIREWALL="${ENABLE_GCLOUD_FIREWALL:-1}"')
    expect(installer).toContain(
      'NGINX_SITE_ENABLED="${NGINX_SITE_ENABLED:-/etc/nginx/sites-enabled/jcv-dev.conf}"'
    )
    expect(installer).toContain('BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/jcv-https}"')
    expect(installer).toContain('app-env')
    expect(installer).toContain('legacy-https-site-enabled')
    expect(installer).toContain("trap 'rollback_on_failure $?' ERR")
    expect(installer).toContain('restore_state || true')
    expect(installer).toContain('JCV_COOKIE_SECURE=1')
    expect(installer).toContain('JCV_PUBLIC_ORIGIN=')
    expect(installer).toContain('mv -Tf -- "$APP_ENV_TMP" "$APP_ENV_FILE"')
    expect(installer).toContain('"$PM2_BIN" reload jcv-api --update-env')
    expect(installer).toContain('mv -Tf -- "$ACTIVE_LINK_TMP" "$NGINX_SITE_ENABLED"')
    expect(installer).toContain('rm -f -- "$LEGACY_HTTPS_SITE_ENABLED"')
    expect(installer).not.toContain('systemctl reload nginx || systemctl restart nginx')
  })

  it('exposes only ACME during certificate issuance and verifies auth without argv credentials', () => {
    expect(installer).toMatch(
      /location \^~ \/\.well-known\/acme-challenge\/ \{[\s\S]*?location \/ \{\s*return 404;\s*\}/
    )
    expect(installer).toContain('[[ "$unauth_status" == "401" ]]')
    expect(installer).toContain('stat -c \'%a\' "$VERIFY_NETRC_FILE"')
    expect(installer).toContain('== "600"')
    expect(installer).toContain('--netrc --netrc-file "$VERIFY_NETRC_FILE"')
    expect(installer).not.toContain('--user')
  })

  it('keeps ACME on HTTP while redirecting IP and domain through the sole default server', () => {
    const httpServer = extractBraceBlock(nginxConfig, 'server {')
    const acmeLocation = extractBraceBlock(httpServer, 'location ^~ /.well-known/acme-challenge/')
    const fallbackLocation = extractBraceBlock(httpServer, 'location / {')

    expect(httpServer).toContain('listen 80 default_server;')
    expect(httpServer).toContain('listen [::]:80 default_server;')
    expect(httpServer).toContain('server_name 34-80-207-76.sslip.io 34.80.207.76 _;')
    expect(acmeLocation).not.toContain('return 308')
    expect(fallbackLocation).toContain('return 308 https://34-80-207-76.sslip.io$request_uri;')
  })

  it('preserves every live HTTPS route and exact verifier authentication boundaries', () => {
    const firstServer = extractBraceBlock(nginxConfig, 'server {')
    const httpsServer = extractBraceBlock(
      nginxConfig,
      'server {',
      nginxConfig.indexOf(firstServer) + firstServer.length
    )
    const apiLocation = extractBraceBlock(httpsServer, 'location ^~ /api/')
    const releaseManifestLocation = extractBraceBlock(
      httpsServer,
      'location = /release-manifest.json'
    )
    const healthLocation = extractBraceBlock(httpsServer, 'location = /healthz')
    const rootLocation = extractBraceBlock(httpsServer, 'location / {')

    for (const location of [
      'location ^~ /assets/',
      'location = /healthz',
      'location = /github/webhook',
      'location = /deploy/healthz',
      'location = /agent-bridge',
      'location ^~ /agent-bridge/',
    ]) {
      expect(httpsServer, location).toContain(location)
    }
    expect(httpsServer).toContain('root /var/www/app/current/dist;')
    expect(httpsServer).toContain('include /etc/nginx/snippets/podcast-cron-location.conf;')
    expect(apiLocation).toContain('include /etc/nginx/snippets/jcv-api-auth-secret.conf;')
    expect(releaseManifestLocation).toContain('auth_basic off;')
    expect(healthLocation).toContain('auth_basic off;')
    expect(rootLocation).toContain('include /etc/nginx/snippets/jcv-dashboard-basic-auth.conf;')
    expect(rootLocation).not.toContain('auth_basic off;')
    expect(extractBraceBlock(httpsServer, 'location = /deploy/healthz')).toContain(
      'proxy_pass http://127.0.0.1:3010/healthz;'
    )
  })

  it('does not pin the first cutover with HSTS or preload', () => {
    expect(nginxConfig).not.toContain('add_header Strict-Transport-Security')
    expect(nginxConfig).not.toMatch(/\bpreload\b/i)
    expect(nginxConfig).toContain('After 24 hours of stable TLS')
  })
})
