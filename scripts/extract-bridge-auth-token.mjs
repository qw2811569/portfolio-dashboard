#!/usr/bin/env node
// @ts-check
/**
 * extract-bridge-auth-token.mjs
 *
 * Per docs/runbooks/podcast-cron-deploy.md Step 3.5 (G7 fix):
 *   Extract `BRIDGE_AUTH_TOKEN` from a dotenv-style file and write the
 *   value to stdout — for piping directly into `htpasswd -mci ... -i`
 *   so the token never enters argv, env, or shell history.
 *
 * Usage:
 *   node scripts/extract-bridge-auth-token.mjs <env-file-path> | \
 *     sudo htpasswd -mci /etc/nginx/auth/podcast-cron.htpasswd podcast
 *
 * Rotation (no -c so existing entries aren't dropped):
 *   node scripts/extract-bridge-auth-token.mjs <env-file-path> | \
 *     sudo htpasswd -mi /etc/nginx/auth/podcast-cron.htpasswd podcast
 *
 * Codex Round 2 G7+G8 review pointed out the inline heredoc version
 * had a literal-dollar regex (`\$/m`) that broke for any line not
 * ending with a real `$`. This file is the durable replacement — checked
 * in, unit-tested, no shell-escape footguns.
 */
import { isMainModule } from './lib/is-main-module.mjs'
import { readFileSync } from 'node:fs'

/**
 * Extract `BRIDGE_AUTH_TOKEN` value from dotenv file content. Returns null
 * when the key is missing. Handles single-quoted, double-quoted, and
 * unquoted values. Per memory feedback_env_local_secret_must_single_quote,
 * production .env.local on the VM uses single quotes, but we accept all
 * forms so the script is safe across environments.
 *
 * @param {string} content
 * @returns {string | null}
 */
export function extractBridgeAuthToken(content) {
  // Match `BRIDGE_AUTH_TOKEN=<value>` (optionally wrapped in matching quotes)
  // on its own line. Value is anything except quote / newline.
  // The trailing `$` is the line-anchor, NOT a literal — `/m` flag makes
  // `^` and `$` match line boundaries.
  const match = content.match(
    /^BRIDGE_AUTH_TOKEN=(['"]?)([^'"\n]+)\1$/m
  )
  return match ? match[2] : null
}

if (isMainModule(import.meta.url)) {
  const envPath = process.argv[2]
  if (!envPath) {
    process.stderr.write('usage: node scripts/extract-bridge-auth-token.mjs <env-file>\n')
    process.exit(2)
  }
  let content
  try {
    content = readFileSync(envPath, 'utf8')
  } catch (err) {
    process.stderr.write(`failed to read ${envPath}: ${err?.message || err}\n`)
    process.exit(2)
  }
  const token = extractBridgeAuthToken(content)
  if (!token) {
    process.stderr.write(`BRIDGE_AUTH_TOKEN not found in ${envPath}\n`)
    process.exit(1)
  }
  process.stdout.write(token)
}
