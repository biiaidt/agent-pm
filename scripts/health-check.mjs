#!/usr/bin/env node

function printHelp() {
  console.log(`Usage: npm run health -- [--url <BASE_URL>] [--timeout-ms <MS>]

Probe an agent-pm instance via GET /api/health and print structured JSON status.

Defaults:
  --url         AGENT_PM_URL env var, or http://127.0.0.1:\${PORT || 3200}
  --timeout-ms  3000

Examples:
  npm run health -- --url http://127.0.0.1:3295
  PORT=3295 npm run health`);
}

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) {
  printHelp();
  process.exit(0);
}

let baseUrl = process.env.AGENT_PM_URL || `http://127.0.0.1:${process.env.PORT || 3200}`;
let timeoutMs = 3000;

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--') continue;
  if (arg === '--url' && args[i + 1]) {
    baseUrl = args[++i];
  } else if (arg === '--timeout-ms' && args[i + 1]) {
    timeoutMs = Number.parseInt(args[++i], 10);
  } else {
    console.error(`[health] Unknown argument: ${arg}`);
    process.exit(2);
  }
}

if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
  console.error(`[health] Invalid --timeout-ms: ${timeoutMs}`);
  process.exit(2);
}

const healthUrl = `${baseUrl.replace(/\/+$/, '')}/api/health`;
const startedAt = Date.now();

try {
  const res = await fetch(healthUrl, { signal: AbortSignal.timeout(timeoutMs) });
  const latencyMs = Date.now() - startedAt;
  const body = await res.json().catch(() => null);
  const ok = res.ok && body?.status === 'ok';
  const payload = {
    ok,
    url: healthUrl,
    http_status: res.status,
    latency_ms: latencyMs,
    version: body?.version ?? null,
    timestamp: body?.timestamp ?? null,
  };
  if (ok) {
    console.log(JSON.stringify(payload, null, 2));
    process.exit(0);
  } else {
    console.error(JSON.stringify({ ...payload, body }, null, 2));
    process.exit(1);
  }
} catch (err) {
  console.error(
    JSON.stringify(
      {
        ok: false,
        url: healthUrl,
        latency_ms: Date.now() - startedAt,
        error: err instanceof Error ? err.message : String(err),
      },
      null,
      2,
    ),
  );
  process.exit(1);
}
