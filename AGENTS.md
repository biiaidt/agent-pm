# AGENTS.md

Concise repo-specific workflow guide for coding agents working in `agent-pm`.

## 1. Repository Layout & Build Order

TypeScript npm workspaces monorepo requiring **Node.js >= 24.0.0** (uses native `node:sqlite`, zero C++ build steps):

- `packages/shared` (`@agent-pm/shared`) — Zod schemas, state machine, redaction/secret scanner, failure handoff, dedupe, and Test Hub contracts.
- `packages/server` (`@agent-pm/server`) — Hono REST API, `node:sqlite` WAL store, MCP Streamable HTTP (`/mcp`, 65 tools), static Web UI host, and all automated tests (`packages/server/test/*.test.ts`).
- `packages/web` (`@agent-pm/web`) — React 19 + Vite + Tailwind v4 dual-workbench SPA.
- `skills/` — Bundled `agent-pm`, `agent-pm-loop`, `agent-pm-ticket`, `continual-learning`, and `group-chat-router` (`<= 200` lines thin skill + pilot/rollout reference) skills + zero-dependency CLIs (`ticket-cli.mjs`, `continual-learning.mjs`, `route-group-chat.mjs`).
- `scripts/` — Agent-safe local helpers (`run-focused-test.mjs`, `start-isolated.mjs`, `health-check.mjs`, `test-group-chat-routing-e2e.mjs`, plus APM-33 0-Token poller recovery core `poller-recovery-core.mjs`, `agentpm-poller-watchdog.mjs`, and `templates/poller-recovery.ps1`).
- `PROJECT_MEMORY.md` — Controlled long-term memory entry maintained incrementally by `continual-learning` (`## Learned User Preferences` & `## Learned Workspace Facts`, hard-capped at `<= 12` plain bullets each).

**Dependency order**: `packages/server` and `packages/web` import `@agent-pm/shared` via its compiled `dist/index.js` and `dist/index.d.ts`. Always build `@agent-pm/shared` before running server/web typecheck or tests (handled automatically by `npm run typecheck`, `npm test`, `npm run test:file`, and `npm run start:isolated`).

## 2. Hard Safety Boundaries

- **Never touch production `:3200` or repo `./data`**: Port `3200` is the live control plane shared across projects. Always run local verification on an isolated port (e.g. `3295`–`3299`) and temporary `DATA_DIR` (e.g. `/tmp/apm-test-data`).
- **Never edit `.gitignore` proactively** and never commit `.env`, `data/`, SQLite files, tokens (`apm_*`), or local absolute paths containing personal usernames.
- **No `.env` auto-loading**: `packages/server/src/config.ts` reads `process.env` directly. Pass env vars inline or via `node --env-file=.env`.

## 3. Isolated Cold Start & Smoke Check

```bash
# Install dependencies cleanly
npm ci

# One-command isolated cold start + health/UI smoke verification (refuses :3200 and ./data)
npm run start:isolated -- --port 3295 --data-dir /tmp/apm-test-data --clean --smoke

# Keep an isolated server running for interactive/API/UI checks
PORT=3295 DATA_DIR=/tmp/apm-test-data npm run start:isolated

# Watch-mode isolated backend + Vite frontend dev proxy pointed safely at :3295 (NOT :3200)
PORT=3295 DATA_DIR=/tmp/apm-test-data npm run dev:isolated
VITE_API_TARGET=http://127.0.0.1:3295 VITE_PORT=5175 npm run dev:web

# Probe health of an isolated instance
npm run health -- --url http://127.0.0.1:3295
```

## 4. Fast Local Validation Loop

Use focused commands during iteration, then run full regression before committing:

| Scope | Command | Typical Time |
| --- | --- | --- |
| Single focused test file | `npm run test:file -- markdown-renderer.test.ts` | ~0.2s |
| Filtered test by name | `npm run test:file -- api.test.ts --test-name-pattern="auth matrix"` | ~0.3s |
| Typecheck single workspace | `npm run typecheck:shared` / `typecheck:server` / `typecheck:web` | ~0.9–2.2s |
| Typecheck all workspaces (builds `shared` first) | `npm run typecheck` | ~4s |
| Full validation (`typecheck` + all tests) | `npm run validate` | ~7s |
| Coverage run (Node 24 built-in) | `npm run test:coverage` | ~4s |
| Full regression before committing | `npm run build && npm test` | ~9s |

## 5. Testing & Change Conventions

- All automated tests (shared unit tests, server REST/MCP integration tests, `ticket-cli.mjs` tests, and pure web helper tests) live under `packages/server/test/*.test.ts` and use Node's built-in `node:test` runner via `tsx`.
- Tests create temporary SQLite directories in `os.tmpdir()` and never touch `./data` or port `3200`.
- When editing `packages/shared/src/*`, `npm run test:file` and `npm test` automatically rebuild `@agent-pm/shared` so tests never execute against stale compiled output.
- When adding or modifying REST/MCP tools or env vars, keep `README.md`, `.env.example`, and `skills/agent-pm/references/api-and-mcp.md` synchronized.
