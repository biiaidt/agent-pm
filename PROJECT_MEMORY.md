# PROJECT_MEMORY (agentpm)

## Learned User Preferences
- Isolated verification: never touch production port 3200 or repo ./data; run local checks on ports 3295-3299 with a temporary DATA_DIR.
- Git hygiene: never proactively edit .gitignore and never commit .env, data/, .local/ state/index files, or personal host paths.
- Fast feedback loop: use npm run test:file -- <file> during iteration and run npm run build && npm run typecheck && npm test before committing.
- Documentation sync: keep README.md, AGENTS.md, and skills/agent-pm/references/api-and-mcp.md aligned when changing tools, scripts, or env vars.
- Single-project scope: never propagate one project's rules or model selections into other projects.

## Learned Workspace Facts
- Runtime requirement: Node.js >= 24.0.0 using native node:sqlite WAL storage with zero C++ native build dependencies.
- Build dependency order: compile @agent-pm/shared before running server or web typecheck and tests.
- Env loading: packages/server/src/config.ts reads process.env directly and does not auto-load root .env files.
- Isolated dev proxy: packages/web/vite.config.ts reads VITE_API_TARGET and VITE_PORT instead of hardcoding :3200.
- Test layout: all automated tests live under packages/server/test/*.test.ts and run via node --import tsx --test using os.tmpdir().
- Long-term memory engine: skills/continual-learning/scripts/continual-learning.mjs maintains <=12 plain bullets per section with 0-Token throttling and APM-20 guardrails.
