// @ts-check

import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { STANDALONE_ROOT } from './config.mjs'

const explicitDashboardDir = process.env.AGENT_BRIDGE_DASHBOARD_DIR
if (explicitDashboardDir && !path.isAbsolute(explicitDashboardDir)) {
  throw new Error('AGENT_BRIDGE_DASHBOARD_DIR must be an absolute path')
}
export const dashboardDir = explicitDashboardDir
  ? path.resolve(explicitDashboardDir)
  : path.join(STANDALONE_ROOT, 'dashboard')
export const dashboardPath = path.join(dashboardDir, 'index.html')
export const dashboardLoginPath = path.join(dashboardDir, 'login.html')
export const dashboardFallbackHtml = '<html><body><h1>Agent Bridge</h1><p>Dashboard not found</p></body></html>'
export const dashboardLoginFallbackHtml = '<html><body><h1>Agent Bridge</h1><p>Login page not found</p></body></html>'

export const DASHBOARD_STATIC_MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
])

export function readDashboardHtml(filePath, fallbackHtml) {
  try {
    if (fs.existsSync(filePath)) return fs.readFileSync(filePath, 'utf-8')
  } catch {}
  return fallbackHtml
}

export function resolveDashboardStaticFile(pathname) {
  let relPath = null
  if (pathname.startsWith('/assets/')) relPath = pathname.slice(1)
  else if (pathname.startsWith('/dashboard/')) relPath = pathname.slice('/dashboard/'.length)
  else if (/^\/[a-zA-Z0-9_-]+\.(js|css|html|png|jpg|jpeg|svg|webp|ico|json|map)$/.test(pathname)) {
    relPath = pathname.slice(1)
  }
  if (!relPath || relPath.endsWith('/')) return null
  const normalized = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '')
  const resolvedDashboard = path.resolve(dashboardDir)
  const resolvedFile = path.resolve(path.join(dashboardDir, normalized))
  if (!resolvedFile.startsWith(resolvedDashboard + path.sep) && resolvedFile !== resolvedDashboard) return null
  return resolvedFile
}

export async function serveDashboardStaticFile(pathname, res) {
  const filePath = resolveDashboardStaticFile(pathname)
  if (!filePath) return false
  const ext = path.extname(filePath).toLowerCase()
  const mimeType = DASHBOARD_STATIC_MIME_TYPES.get(ext)
  if (!mimeType) return false
  try {
    const stat = await fsPromises.stat(filePath)
    if (!stat.isFile()) return false
    const content = await fsPromises.readFile(filePath)
    res.writeHead(200, {
      'Content-Type': mimeType,
      'Cache-Control': ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp'
        ? 'public, max-age=300'
        : 'no-cache, no-store, must-revalidate',
    })
    res.end(content)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}
