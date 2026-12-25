#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_DATA_DIR = path.resolve(REPO_ROOT, 'data');
const SHARED_DIST_ENTRY = path.join(REPO_ROOT, 'packages', 'shared', 'dist', 'index.js');
const SERVER_DIST_ENTRY = path.join(REPO_ROOT, 'packages', 'server', 'dist', 'index.js');
const WEB_DIST_INDEX = path.join(REPO_ROOT, 'packages', 'web', 'dist', 'index.html');

function printHelp() {
  console.log(`Usage: npm run start:isolated -- [options]
       npm run dev:isolated -- [options]

Start agent-pm on an isolated loopback port and temporary DATA_DIR without touching production :3200 or ./data.

Options:
  --port <PORT>            Listen port (default: env PORT or 3299; refuses 3200 unless --allow-default-port)
  --host <HOST>            Bind host (default: env HOST or 127.0.0.1)
  --data-dir <DIR>         Isolated data dir (default: env DATA_DIR or <tmpdir>/agent-pm-isolated-<port>)
  --dev                    Run server with tsx watch instead of built dist/index.js
  --rebuild                Force rebuild before starting
  --clean                  Remove isolated data directory before starting
  --smoke                  Start server, verify GET /api/health, GET / and bootstrap-tokens.txt, then exit 0
  --timeout-ms <MS>        Readiness timeout for --smoke (default: 15000)
  --allow-default-port     Explicitly allow port 3200 (not recommended in agent worktrees)
  --allow-default-data-dir Explicitly allow repo ./data directory
  -h, --help               Show this help

Examples:
  PORT=3295 DATA_DIR=/tmp/apm-test-data npm run start:isolated
  npm run start:isolated -- --port 3295 --data-dir /tmp/apm-test-data --clean --smoke
  npm run dev:isolated -- --port 3295`);
}

function parseArgs(argv) {
  const opts = {
    port: process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 3299,
    host: process.env.HOST || '127.0.0.1',
    dataDir: process.env.DATA_DIR || '',
    dev: false,
    rebuild: false,
    clean: false,
    smoke: false,
    timeoutMs: 15000,
    allowDefaultPort: false,
    allowDefaultDataDir: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--dev') {
      opts.dev = true;
    } else if (arg === '--rebuild') {
      opts.rebuild = true;
    } else if (arg === '--clean') {
      opts.clean = true;
    } else if (arg === '--smoke') {
      opts.smoke = true;
    } else if (arg === '--allow-default-port') {
      opts.allowDefaultPort = true;
    } else if (arg === '--allow-default-data-dir') {
      opts.allowDefaultDataDir = true;
    } else if (arg === '--port' && argv[i + 1]) {
      opts.port = Number.parseInt(argv[++i], 10);
    } else if (arg === '--host' && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg === '--data-dir' && argv[i + 1]) {
      opts.dataDir = argv[++i];
    } else if (arg === '--timeout-ms' && argv[i + 1]) {
      opts.timeoutMs = Number.parseInt(argv[++i], 10);
    } else {
      console.error(`[start:isolated] Unknown or incomplete argument: ${arg}`);
      process.exit(2);
    }
  }

  if (!Number.isInteger(opts.port) || opts.port <= 0 || opts.port > 65535) {
    console.error(`[start:isolated] Invalid port: ${opts.port}`);
    process.exit(2);
  }
  if (!Number.isInteger(opts.timeoutMs) || opts.timeoutMs <= 0) {
    console.error(`[start:isolated] Invalid timeout-ms: ${opts.timeoutMs}`);
    process.exit(2);
  }

  const rawDataDir = opts.dataDir || path.join(os.tmpdir(), `agent-pm-isolated-${opts.port}`);
  opts.dataDir = path.isAbsolute(rawDataDir) ? rawDataDir : path.resolve(REPO_ROOT, rawDataDir);
  return opts;
}

function runSyncOrExit(cmd, args, label) {
  console.error(`[start:isolated] ${label}...`);
  const res = spawnSync(cmd, args, { cwd: REPO_ROOT, stdio: 'inherit' });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

async function waitForSmoke(baseUrl, dataDir, timeoutMs, child) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'timeout waiting for /api/health';

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server exited prematurely with code ${child.exitCode}`);
    }
    try {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      if (healthRes.ok) {
        const healthBody = await healthRes.json();
        const webRes = await fetch(`${baseUrl}/`);
        const bootstrapPath = path.join(dataDir, 'bootstrap-tokens.txt');
        const bootstrapTokensCreated = fs.existsSync(bootstrapPath);
        return {
          ok: healthBody?.status === 'ok' && webRes.ok,
          base_url: baseUrl,
          health_status: healthRes.status,
          health: healthBody,
          web_status: webRes.status,
          data_dir: dataDir,
          bootstrap_tokens_exists: bootstrapTokensCreated,
        };
      }
      lastError = `HTTP ${healthRes.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  throw new Error(lastError);
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  printHelp();
  process.exit(0);
}

if (opts.port === 3200 && !opts.allowDefaultPort) {
  console.error(
    '[start:isolated] Refusing port 3200 to protect live agent-pm instance. Choose another port (e.g. --port 3295) or pass --allow-default-port.',
  );
  process.exit(2);
}

if (path.resolve(opts.dataDir) === DEFAULT_DATA_DIR && !opts.allowDefaultDataDir) {
  console.error(
    '[start:isolated] Refusing repo ./data directory to protect primary database. Use an isolated --data-dir (e.g. /tmp/apm-test-data) or pass --allow-default-data-dir.',
  );
  process.exit(2);
}

if (opts.clean) {
  const resolved = path.resolve(opts.dataDir);
  if (resolved === '/' || resolved === os.homedir() || resolved === REPO_ROOT || resolved === DEFAULT_DATA_DIR) {
    console.error(`[start:isolated] Refusing --clean on unsafe directory: ${resolved}`);
    process.exit(2);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

if (opts.dev) {
  if (opts.rebuild || !fs.existsSync(SHARED_DIST_ENTRY)) {
    runSyncOrExit('npm', ['run', '-w', '@agent-pm/shared', 'build'], 'Building @agent-pm/shared');
  }
} else if (
  opts.rebuild ||
  !fs.existsSync(SHARED_DIST_ENTRY) ||
  !fs.existsSync(SERVER_DIST_ENTRY) ||
  !fs.existsSync(WEB_DIST_INDEX)
) {
  runSyncOrExit('npm', ['run', 'build'], 'Building monorepo workspaces (shared, server, web)');
}

const childEnv = {
  ...process.env,
  HOST: opts.host,
  PORT: String(opts.port),
  DATA_DIR: opts.dataDir,
};

const childCmd = opts.dev ? 'npm' : process.execPath;
const childArgs = opts.dev
  ? ['run', '-w', '@agent-pm/server', 'dev']
  : [SERVER_DIST_ENTRY];

const child = spawn(childCmd, childArgs, {
  cwd: REPO_ROOT,
  env: childEnv,
  stdio: opts.smoke ? ['ignore', 'pipe', 'pipe'] : 'inherit',
});

let smokeLogs = '';
if (opts.smoke) {
  child.stdout?.on('data', (chunk) => {
    smokeLogs += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk) => {
    smokeLogs += chunk.toString('utf8');
  });
}

const forwardSignal = (signal) => {
  if (!child.killed) {
    child.kill(signal);
  }
};
process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

if (opts.smoke) {
  const probeHost = opts.host === '0.0.0.0' || opts.host === '::' ? '127.0.0.1' : opts.host;
  const baseUrl = `http://${probeHost}:${opts.port}`;
  try {
    const result = await waitForSmoke(baseUrl, opts.dataDir, opts.timeoutMs, child);
    console.log(JSON.stringify(result, null, 2));
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      child.once('exit', resolve);
      setTimeout(resolve, 2000).unref();
    });
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    console.error(
      `[start:isolated] Smoke check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    if (smokeLogs.trim()) {
      console.error(smokeLogs.trim());
    }
    child.kill('SIGTERM');
    process.exit(1);
  }
} else {
  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 0);
    }
  });
}
