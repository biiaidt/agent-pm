import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');

function execNodeAsync(args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, args, { cwd: REPO_ROOT, encoding: 'utf8' }, (error, stdout, stderr) => {
      const code = error && typeof (error as NodeJS.ErrnoException & { code?: number }).code === 'number'
        ? Number((error as NodeJS.ErrnoException & { code?: number }).code)
        : error
          ? 1
          : 0;
      resolve({ status: code, stdout, stderr });
    });
  });
}

async function getFreePort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  assert.ok(addr && typeof addr === 'object');
  const port = addr.port;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

describe('APM-23: agent-compatibility helper scripts & isolation guards', () => {
  it('run-focused-test.mjs prints help and fast-fails with exit code 2 on missing args or unknown file', () => {
    const script = path.join(REPO_ROOT, 'scripts', 'run-focused-test.mjs');

    const help = spawnSync(process.execPath, [script, '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /npm run test:file/);

    const missingArg = spawnSync(process.execPath, [script], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(missingArg.status, 2);
    assert.match(missingArg.stderr, /specify at least one test file/i);

    const missingFile = spawnSync(process.execPath, [script, 'does-not-exist-xyz.test.ts'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(missingFile.status, 2);
    assert.match(missingFile.stderr, /test file not found/i);
  });

  it('start-isolated.mjs refuses port 3200 and repo ./data by default', () => {
    const script = path.join(REPO_ROOT, 'scripts', 'start-isolated.mjs');

    const portGuard = spawnSync(process.execPath, [script, '--port', '3200'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(portGuard.status, 2);
    assert.match(portGuard.stderr, /Refusing port 3200/);

    const dataDirGuard = spawnSync(
      process.execPath,
      [script, '--port', '3298', '--data-dir', './data'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      },
    );
    assert.equal(dataDirGuard.status, 2);
    assert.match(dataDirGuard.stderr, /Refusing repo \.\/data/);
  });

  it('health-check.mjs exits 0 on healthy /api/health and exits 1 on unhealthy endpoint', async () => {
    const script = path.join(REPO_ROOT, 'scripts', 'health-check.mjs');

    const server = http.createServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            version: '0.1.0',
            timestamp: new Date().toISOString(),
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const ok = await execNodeAsync([script, '--url', baseUrl]);
      assert.equal(ok.status, 0, `stderr: ${ok.stderr}`);
      const parsed = JSON.parse(ok.stdout);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.http_status, 200);
      assert.equal(parsed.version, '0.1.0');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    const down = await execNodeAsync([script, '--url', baseUrl, '--timeout-ms', '500']);
    assert.equal(down.status, 1);
    const parsedErr = JSON.parse(down.stderr);
    assert.equal(parsedErr.ok, false);
  });

  it('vite.config.ts reads VITE_API_TARGET and VITE_PORT instead of hardcoding :3200', () => {
    const viteConfigPath = path.join(REPO_ROOT, 'packages', 'web', 'vite.config.ts');
    const source = fs.readFileSync(viteConfigPath, 'utf8');
    assert.match(source, /VITE_API_TARGET/);
    assert.match(source, /AGENT_PM_API_PORT/);
    assert.match(source, /VITE_PORT/);
  });

  it('start-isolated.mjs --smoke cleanly starts, verifies health & bootstrap tokens, and exits 0', async () => {
    const script = path.join(REPO_ROOT, 'scripts', 'start-isolated.mjs');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm23-smoke-'));
    const dataDir = path.join(tmpDir, 'data');
    const port = await getFreePort();

    try {
      const smoke = spawnSync(
        process.execPath,
        [script, '--port', String(port), '--data-dir', dataDir, '--clean', '--smoke'],
        {
          cwd: REPO_ROOT,
          encoding: 'utf8',
        },
      );
      assert.equal(smoke.status, 0, `stderr:\n${smoke.stderr}\nstdout:\n${smoke.stdout}`);
      const payload = JSON.parse(smoke.stdout);
      assert.equal(payload.ok, true);
      assert.equal(payload.health_status, 200);
      assert.equal(payload.web_status, 200);
      assert.equal(payload.bootstrap_tokens_exists, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
