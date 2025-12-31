export function extractSshHost(target) {
  return String(target || '')
    .trim()
    .replace(/^[^@]+@/u, '')
    .replace(/:\d+$/u, '')
}

// Values are captured on the VM. A deployment seed clone is not the running
// artifact: atomic releases deliberately leave the seed clone HEAD unchanged.
export function releaseIdentityMatches({ expectedSha, targetSha, healthSha, headerSha, realPath, cwd, releasePath }) {
  return /^[a-f0-9]{40}$/u.test(String(expectedSha || '')) && targetSha === expectedSha
    && healthSha === expectedSha && headerSha === expectedSha
    && typeof realPath === 'string' && realPath.startsWith('/')
    && cwd === realPath && releasePath === realPath
}

export function hostKey(value) {
  const host = String(value || '')
    .trim()
    .toLowerCase()
  const ipv4 = host.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/u)?.[0]
  return ipv4 || host
}

export function assertVmHostMatchesBaseUrl({ vmHost, vmBaseUrl, allowMismatch = false } = {}) {
  if (allowMismatch) return
  const sshHost = hostKey(extractSshHost(vmHost))
  const baseHost = hostKey(new URL(vmBaseUrl).hostname)
  if (sshHost === baseHost) return
  throw new Error(
    `VM_HOST (${extractSshHost(vmHost)}) and VM_BASE_URL (${new URL(vmBaseUrl).hostname}) do not point to the same host; set ALLOW_VM_HOST_URL_MISMATCH=1 only for an intentional proxy`
  )
}

export function normalizeAssetPath(assetPath) {
  const normalized = String(assetPath || '').replace(/^https?:\/\/[^/]+/i, '')
  const match = normalized.match(/\/?assets\/([^"'<>\s)]+\.js)/u)
  return match ? `/assets/${match[1]}` : ''
}

export function findIndexAsset(html) {
  const match = String(html || '').match(/(?:src|href)=["']([^"']*\/assets\/index-[^"']+\.js)["']/u)
  return normalizeAssetPath(match?.[1] || '')
}

export function extractLocationBlock(config, marker) {
  const start = config.indexOf(marker)
  if (start < 0) return ''
  const firstBrace = config.indexOf('{', start)
  if (firstBrace < 0) return ''
  let depth = 0
  for (let index = firstBrace; index < config.length; index += 1) {
    const char = config[index]
    if (char === '{') depth += 1
    if (char === '}') {
      depth -= 1
      if (depth === 0) return config.slice(start, index + 1)
    }
  }
  return config.slice(start)
}

export function extractApiLocationBlock(config) {
  return (
    extractLocationBlock(config, 'location ^~ /api/') ||
    extractLocationBlock(config, 'location /api/') ||
    extractLocationBlock(config, 'location /api {')
  )
}
