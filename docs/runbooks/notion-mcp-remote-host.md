# Notion MCP On The Remote Mac Host

**Status**: active  
**Updated**: 2026-07-15  
**Scope**: Codex sessions running in `/Users/chenkuichen/app/test`

## Why This Exists

The user normally remote-controls this Mac. A non-interactive shell cannot
reliably open the macOS Keychain prompt used by Notion OAuth, so an OAuth MCP
can appear connected in one UI session and fail in the next shell with
`invalid_grant` or Keychain interaction errors.

The canonical Codex connection is therefore the MCP server named `notion`,
running the official `@notionhq/notion-mcp-server` over stdio with a long-lived
integration token. It does not consume Claude quota and does not require a
desktop OAuth callback.

## Expected Configuration

Run these read-only checks:

```bash
codex mcp get notion
codex mcp list
```

Healthy output has all of these properties:

- name: `notion`
- status: `enabled`
- transport: `stdio`
- command launches `@notionhq/notion-mcp-server`
- environment lists `OPENAPI_MCP_HEADERS=*****`, never the secret value

If the server is shown as `https://mcp.notion.com/mcp` with OAuth, the host has
drifted back to the configuration that fails in remote shells.

## Required Workflow

1. Call the live Notion MCP directly with Codex's own `notion` connection; do
   not relay Codex's Notion work through Claude or share this token. Since
   2026-10-01 (owner ruling R052) Claude Code and the Cowork routine also
   maintain Notion through their own claude.ai connectors — see
   `docs/decisions/2026-10-01-notion-joint-maintenance.md` for the shared
   rules (episode pages only through the podcast programs; fetch, narrow
   update and readback elsewhere). Only the delivery job holds the production
   lock; the sync tools do not.
2. Search or fetch the exact page and verify its title before using the body.
3. Treat local Markdown as a draft and the Notion desktop SQLite database as a
   read-only diagnostic cache, never as proof that an edit reached Notion.
4. Use a narrow block or content-range update. Do not replace an entire page
   merely to insert markers.
5. Fetch the page again after every mutation and verify the changed text,
   ordering, and expected marker counts.

For podcast short-video work, also follow
`docs/self-media/podcast/short-video-tagging.md`.

## Recovery

### Tools Are Missing In An Existing Codex Conversation

MCP tools are discovered when a Codex session starts. First confirm the host
configuration with `codex mcp get notion`, then start a fresh Codex session.
Do not reinstall OAuth and do not ask the user to reconnect the desktop app.

For a one-off read-only health check before restarting the UI session, write a
one-line read-only brief (for example `.tmp/notion-health/brief.md`: "Use the
configured notion MCP and fetch the requested page. Do not use local files.")
and dispatch it through the repo launcher, which pipes output through the
redact filter:

```bash
bash scripts/launch-codex.sh --local .tmp/notion-health/brief.md
```

Do not call `codex exec` directly: it bypasses the redact filter and is on the
CLAUDE.md DEAD list.

### Token Or Permission Failure

If the stdio server itself returns `invalid_token` or `object_not_found`, check
these separately:

- `invalid_token`: the integration secret was revoked or rotated.
- `object_not_found`: the page may not be shared with the integration.
- a missing `npx` command: the local Node/NVM path changed.

Rotate or update the integration secret without printing it to terminal logs,
keep `~/.codex/config.toml` mode `600`, and repeat a live fetch. Do not fall
back to OAuth merely because the user is remote.

## Verification Contract

A Notion task is complete only when a fresh MCP fetch confirms the requested
live state. A local draft match, a desktop-cache row, or a mutation tool's
success message alone is not sufficient.
