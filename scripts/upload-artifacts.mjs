#!/usr/bin/env node
/**
 * Zero-dependency 0-Token batch artifact uploader for agent-pm.
 *
 * Resolves minimal-privilege `agent-pm-worker` credentials locally (never prints or logs tokens)
 * and uploads screenshots / videos / logs via multipart/form-data to:
 * - POST /api/runs/:runId/artifacts          (--run-id <RUN_ID>)
 * - POST /api/test-executions/:execId/artifacts (--execution-id <EXECUTION_ID>)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_URL = 'http://127.0.0.1:3200';

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.log': 'text/plain',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.diff': 'text/plain',
};

function printHelp() {
  console.log(`Usage: node scripts/upload-artifacts.mjs --run-id <RUN_ID> <file-or-dir...>
       node scripts/upload-artifacts.mjs --execution-id <EXECUTION_ID> <file-or-dir...>

Zero-dependency 0-Token batch artifact uploader (multipart/form-data).
Automatically resolves minimal-privilege agent-pm-worker credentials without printing tokens.

Options:
  --run-id <ID>          Upload to agent run (/api/runs/:runId/artifacts)
  --execution-id <ID>    Upload to Test Hub execution (/api/test-executions/:executionId/artifacts)
  --kind <KIND>          Override artifact kind (auto-detects screenshot/log/video by extension)
  --url <URL>            Override agent-pm base URL
  --mcp-config <PATH>    Explicit MCP config JSON path (reads ONLY mcpServers["agent-pm-worker"])
  --dry-run              Resolve target & files without uploading
  -h, --help             Show this help
`);
}

function parseArgs(argv) {
  const opts = {
    runId: '',
    executionId: '',
    kind: '',
    urlOverride: '',
    mcpConfigPath: '',
    dryRun: false,
    help: false,
    inputs: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--run-id' && argv[i + 1]) opts.runId = argv[++i];
    else if (arg === '--execution-id' && argv[i + 1]) opts.executionId = argv[++i];
    else if (arg === '--kind' && argv[i + 1]) opts.kind = argv[++i];
    else if (arg === '--url' && argv[i + 1]) opts.urlOverride = argv[++i];
    else if (arg === '--mcp-config' && argv[i + 1]) opts.mcpConfigPath = argv[++i];
    else if (arg.startsWith('-')) {
      console.error(`[upload-artifacts] Unknown or incomplete flag: ${arg}`);
      process.exit(2);
    } else {
      opts.inputs.push(arg);
    }
  }
  return opts;
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function stripMcpSuffix(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  return trimmed.replace(/\/mcp$/i, '');
}

function extractBearer(authHeader) {
  const m = /^\s*Bearer\s+(\S+)\s*$/i.exec(String(authHeader || ''));
  return m ? m[1] : '';
}

function resolveWorkerCredentials(opts) {
  // 1. Explicit worker env vars (never log token)
  const envToken = String(
    process.env.AGENT_PM_WORKER_TOKEN || process.env.AGENT_PM_TOKEN || '',
  ).trim();
  if (envToken) {
    return {
      baseUrl: stripMcpSuffix(opts.urlOverride || process.env.AGENT_PM_URL || DEFAULT_URL),
      token: envToken,
      source: 'env',
    };
  }

  // 2. Local worker json configs
  const localCandidates = [
    path.resolve(process.cwd(), '.local', 'agent-pm.json'),
    path.join(os.homedir(), '.agent-pm', 'worker.json'),
  ];
  for (const p of localCandidates) {
    const cfg = readJsonSafe(p);
    const tok = String(cfg?.worker_token || cfg?.token || '').trim();
    if (tok) {
      return {
        baseUrl: stripMcpSuffix(opts.urlOverride || cfg?.url || DEFAULT_URL),
        token: tok,
        source: 'local_json',
      };
    }
  }

  // 3. Minimal-privilege `agent-pm-worker` entry in local MCP config (strictly ignores orchestrator/admin)
  const mcpCandidates = opts.mcpConfigPath
    ? [path.resolve(opts.mcpConfigPath)]
    : [
        path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json'),
        path.join(os.homedir(), '.gemini', 'antigravity', 'mcp_config.json'),
        path.join(os.homedir(), '.gemini', 'mcp_config.json'),
      ];

  for (const p of mcpCandidates) {
    const cfg = readJsonSafe(p);
    const workerEntry = cfg?.mcpServers?.['agent-pm-worker'];
    if (!workerEntry || typeof workerEntry !== 'object') continue;
    const rawUrl = workerEntry.serverUrl || workerEntry.url || '';
    const headers = workerEntry.headers || {};
    const authVal = headers.Authorization || headers.authorization || '';
    const tok = extractBearer(authVal);
    if (tok) {
      return {
        baseUrl: stripMcpSuffix(opts.urlOverride || rawUrl || DEFAULT_URL),
        token: tok,
        source: 'mcp_worker_config',
      };
    }
  }

  return null;
}

function expandInputFiles(inputs) {
  const out = [];
  const seen = new Set();
  for (const raw of inputs) {
    const resolved = path.resolve(raw);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Input path not found: ${raw}`);
    }
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      const entries = fs.readdirSync(resolved).sort();
      for (const name of entries) {
        if (name.startsWith('.')) continue;
        const child = path.join(resolved, name);
        if (fs.statSync(child).isFile() && !seen.has(child)) {
          seen.add(child);
          out.push(child);
        }
      }
    } else if (stat.isFile() && !seen.has(resolved)) {
      seen.add(resolved);
      out.push(resolved);
    }
  }
  return out;
}

function detectKind(filePath, isExecution, overrideKind) {
  if (overrideKind) return overrideKind;
  const ext = path.extname(filePath).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) return 'screenshot';
  if (['.mp4', '.webm'].includes(ext)) return isExecution ? 'video' : 'other';
  if (ext === '.json') return isExecution ? 'report_json' : 'other';
  if (['.log', '.txt', '.md'].includes(ext)) return isExecution ? 'log' : 'test_log';
  return 'other';
}

function detectMime(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if ((!opts.runId && !opts.executionId) || (opts.runId && opts.executionId)) {
    console.error(
      '[upload-artifacts] Specify exactly one of --run-id <RUN_ID> or --execution-id <EXECUTION_ID>.',
    );
    process.exit(2);
  }

  if (opts.inputs.length === 0) {
    console.error('[upload-artifacts] Provide at least one file or directory to upload.');
    process.exit(2);
  }

  const files = expandInputFiles(opts.inputs);
  if (files.length === 0) {
    console.error('[upload-artifacts] No files found to upload.');
    process.exit(2);
  }

  const creds = resolveWorkerCredentials(opts);
  if (!creds) {
    console.error(
      '[upload-artifacts] Could not resolve agent-pm-worker credentials from env, .local/agent-pm.json, or MCP config.',
    );
    process.exit(1);
  }

  const isExecution = Boolean(opts.executionId);
  const endpoint = isExecution
    ? `${creds.baseUrl}/api/test-executions/${encodeURIComponent(opts.executionId)}/artifacts`
    : `${creds.baseUrl}/api/runs/${encodeURIComponent(opts.runId)}/artifacts`;

  if (opts.dryRun) {
    const planned = files.map((f) => ({
      filename: path.basename(f),
      kind: detectKind(f, isExecution, opts.kind),
      mime_type: detectMime(f),
      size_bytes: fs.statSync(f).size,
    }));
    console.log(
      JSON.stringify(
        {
          ok: true,
          dry_run: true,
          endpoint,
          credential_source: creds.source,
          planned_count: planned.length,
          screenshot_count: planned.filter((p) => p.kind === 'screenshot').length,
          files: planned,
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }

  const uploaded = [];
  for (const filePath of files) {
    const filename = path.basename(filePath);
    const kind = detectKind(filePath, isExecution, opts.kind);
    const mimeType = detectMime(filePath);
    const bytes = fs.readFileSync(filePath);

    const form = new FormData();
    form.append('kind', kind);
    form.append('filename', filename);
    form.append('file', new Blob([bytes], { type: mimeType }), filename);

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.token}`,
      },
      body: form,
    });

    const text = await res.text();
    let body = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { raw: text.slice(0, 300) };
    }

    if (!res.ok) {
      console.error(
        `[upload-artifacts] Failed to upload ${filename} (HTTP ${res.status}): ${body.message || body.error || text.slice(0, 200)}`,
      );
      process.exit(1);
    }

    const art = body.artifact || body;
    uploaded.push({
      artifact_id: art.id,
      filename: art.filename || filename,
      kind: art.kind || kind,
      mime_type: art.mime_type || mimeType,
      size_bytes: art.size_bytes ?? bytes.byteLength,
      sha256: art.sha256 ?? null,
    });
  }

  const screenshotCount = uploaded.filter((a) => a.kind === 'screenshot').length;
  console.log(
    JSON.stringify(
      {
        ok: true,
        endpoint,
        credential_source: creds.source,
        uploaded_count: uploaded.length,
        screenshot_count: screenshotCount,
        artifacts: uploaded,
        evidence_refs: uploaded.map((a) => `${a.artifact_id} (${a.filename})`),
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(
    `[upload-artifacts] Error: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
