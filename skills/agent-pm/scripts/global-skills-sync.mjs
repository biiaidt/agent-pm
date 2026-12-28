#!/usr/bin/env node
/**
 * Zero-dependency 0-Token incremental Global Skills sync CLI for AgentPM.
 *
 * Talks directly to /api/global-skills over HTTP/JSON (never MCP), compares
 * deterministic bundle_sha256 checksums, skips unchanged skills, guards against
 * remote version conflicts on push and local unpushed edits on pull, and emits
 * ultra-compact output to minimize terminal/Agent token usage.
 *
 * Requires Node.js >= 20 (native fetch). Zero external dependencies.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_URL = 'http://127.0.0.1:3200';
const SYNC_STATE_FILENAME = '.agentpm-skill-sync.json';
const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 100;
const MAX_BUNDLE_BYTES = 2 * 1024 * 1024;
const IGNORED_SEGMENTS = new Set([
  '.git',
  'node_modules',
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
  '.svn',
  '.hg',
  '__pycache__',
  SYNC_STATE_FILENAME,
]);

function printHelp() {
  console.log(`Usage: node global-skills-sync.mjs <command> [args] [options]

Zero-dependency 0-Token Global Skills sync CLI (HTTP/JSON, never MCP).

Commands:
  push [slug...|--all]   Push local skills to AgentPM (skip unchanged, 409 conflict guard)
  pull [slug...|--all]   Pull skills from AgentPM (skip in-sync, protect local edits)
  status                 Show compact local vs remote sync table

Common Options:
  --dir <DIR>            Local skills directory (default: ~/.gemini/skills)
  --target <DIR>         Alias of --dir for pull/status (e.g. ./.agents/skills)
  --tag <TAG>            Filter by tag (pull/status) or attach tag(s) (push, repeatable)
  -m, --message <MSG>    Changelog message for push
  --dry-run              Preview planned changes without writing remote/local
  --force                Force overwrite on push conflict or local edit conflict
  --url <URL>            Override AgentPM base URL (or env AGENT_PM_URL)
  --token <TOKEN>        Override Bearer token (or env AGENT_PM_TOKEN)
  --mcp-config <PATH>    Explicit MCP config path for auto credential resolution
  --json                 Output compact machine-readable JSON
  -h, --help             Show this help

Examples:
  node global-skills-sync.mjs status
  node global-skills-sync.mjs push --all -m "sync local updates"
  node global-skills-sync.mjs push verify-this -m "improve checks" --tag qa
  node global-skills-sync.mjs pull --all --target ~/.gemini/skills
  node global-skills-sync.mjs pull --tag core --target ./.agents/skills --dry-run`);
}

function expandHome(rawPath) {
  if (!rawPath) return path.join(os.homedir(), '.gemini', 'skills');
  if (rawPath === '~') return os.homedir();
  if (rawPath.startsWith('~/')) return path.join(os.homedir(), rawPath.slice(2));
  return path.resolve(rawPath);
}

function parseArgs(argv) {
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help' || argv[0] === 'help') {
    return { command: 'help', help: true };
  }

  const command = argv[0];
  const opts = {
    command,
    slugs: [],
    all: false,
    dir: '',
    target: '',
    tags: [],
    message: '',
    dryRun: false,
    force: false,
    urlOverride: '',
    tokenOverride: '',
    mcpConfigPath: '',
    json: false,
    help: false,
  };

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--all') {
      opts.all = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--dir' && argv[i + 1]) {
      opts.dir = argv[++i];
    } else if (arg === '--target' && argv[i + 1]) {
      opts.target = argv[++i];
    } else if (arg === '--tag' && argv[i + 1]) {
      opts.tags.push(argv[++i]);
    } else if ((arg === '-m' || arg === '--message' || arg === '--changelog') && argv[i + 1]) {
      opts.message = argv[++i];
    } else if (arg === '--url' && argv[i + 1]) {
      opts.urlOverride = argv[++i];
    } else if (arg === '--token' && argv[i + 1]) {
      opts.tokenOverride = argv[++i];
    } else if (arg === '--mcp-config' && argv[i + 1]) {
      opts.mcpConfigPath = argv[++i];
    } else if (arg.startsWith('-')) {
      console.error(`[global-skills-sync] Unknown or incomplete option: ${arg}`);
      process.exit(2);
    } else {
      opts.slugs.push(arg);
    }
  }

  return opts;
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function stripMcpSuffix(rawUrl) {
  return String(rawUrl || '').trim().replace(/\/+$/, '').replace(/\/mcp$/i, '');
}

function extractBearer(authHeader) {
  const m = /^\s*Bearer\s+(\S+)\s*$/i.exec(String(authHeader || ''));
  return m ? m[1] : '';
}

/**
 * Resolves AgentPM URL & minimal-privilege token without ever printing tokens:
 * - read operations (`pull`/`status`): prefer worker credentials, fallback to orchestrator
 * - write operations (`push`): prefer orchestrator/ticket credentials, fallback to worker
 */
function resolveCredentials(opts, mode) {
  const isWrite = mode === 'write';

  // 1. Explicit CLI flag
  if (opts.tokenOverride) {
    return {
      baseUrl: stripMcpSuffix(opts.urlOverride || process.env.AGENT_PM_URL || DEFAULT_URL),
      token: opts.tokenOverride.trim(),
      source: 'flag',
    };
  }

  // 2. Environment variables
  const envToken = String(
    isWrite
      ? process.env.AGENT_PM_TOKEN ||
          process.env.AGENT_PM_ORCHESTRATOR_TOKEN ||
          process.env.AGENT_PM_WORKER_TOKEN ||
          ''
      : process.env.AGENT_PM_TOKEN ||
          process.env.AGENT_PM_WORKER_TOKEN ||
          process.env.AGENT_PM_ORCHESTRATOR_TOKEN ||
          '',
  ).trim();
  if (envToken) {
    return {
      baseUrl: stripMcpSuffix(opts.urlOverride || process.env.AGENT_PM_URL || DEFAULT_URL),
      token: envToken,
      source: 'env',
    };
  }

  // 3. Local JSON config files
  const localCandidates = isWrite
    ? [
        path.resolve(process.cwd(), '.local', 'agent-pm.json'),
        path.join(os.homedir(), '.agent-pm', 'ticket.json'),
        path.join(os.homedir(), '.agent-pm', 'worker.json'),
      ]
    : [
        path.resolve(process.cwd(), '.local', 'agent-pm.json'),
        path.join(os.homedir(), '.agent-pm', 'worker.json'),
        path.join(os.homedir(), '.agent-pm', 'ticket.json'),
      ];

  for (const p of localCandidates) {
    const cfg = readJsonSafe(p);
    const tok = String(
      isWrite ? cfg?.token || cfg?.worker_token || '' : cfg?.worker_token || cfg?.token || '',
    ).trim();
    if (tok) {
      return {
        baseUrl: stripMcpSuffix(opts.urlOverride || process.env.AGENT_PM_URL || cfg?.url || DEFAULT_URL),
        token: tok,
        source: 'local_json',
      };
    }
  }

  // 4. Local MCP config JSON
  const mcpCandidates = opts.mcpConfigPath
    ? [path.resolve(opts.mcpConfigPath)]
    : [
        path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json'),
        path.join(os.homedir(), '.gemini', 'antigravity', 'mcp_config.json'),
        path.join(os.homedir(), '.gemini', 'mcp_config.json'),
      ];
  const serverPriority = isWrite
    ? ['agent-pm-orchestrator', 'agent-pm-worker']
    : ['agent-pm-worker', 'agent-pm-orchestrator'];

  for (const p of mcpCandidates) {
    const cfg = readJsonSafe(p);
    if (!cfg?.mcpServers || typeof cfg.mcpServers !== 'object') continue;
    for (const serverName of serverPriority) {
      const entry = cfg.mcpServers[serverName];
      if (!entry || typeof entry !== 'object') continue;
      const rawUrl = entry.serverUrl || entry.url || '';
      const headers = entry.headers || {};
      const authVal = headers.Authorization || headers.authorization || '';
      const tok = extractBearer(authVal);
      if (tok) {
        return {
          baseUrl: stripMcpSuffix(opts.urlOverride || process.env.AGENT_PM_URL || rawUrl || DEFAULT_URL),
          token: tok,
          source: `mcp:${serverName}`,
        };
      }
    }
  }

  return null;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function compareCanonicalPath(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function computeBundleSha256(files) {
  const sorted = [...files].sort((a, b) => compareCanonicalPath(a.path, b.path));
  const lines = ['global-skill-bundle/v1'];
  for (const f of sorted) {
    lines.push(`${f.path}\t${f.sha256}`);
  }
  return sha256Buffer(Buffer.from(`${lines.join('\n')}\n`, 'utf8'));
}

function isValidUtf8TextBuffer(buf) {
  if (buf.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

/**
 * Scans a single local skill directory, filtering out .git, node_modules, .DS_Store,
 * symlinks, binary files, and oversized files.
 */
function scanLocalSkill(skillDir, slug) {
  if (!fs.existsSync(skillDir)) return null;
  const rootStat = fs.lstatSync(skillDir);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return null;

  const files = [];
  const filtered = [];
  let totalBytes = 0;

  function walk(absDir, relPrefix) {
    const entries = fs
      .readdirSync(absDir, { withFileTypes: true })
      .sort((a, b) => compareCanonicalPath(a.name, b.name));

    for (const ent of entries) {
      const lower = ent.name.toLowerCase();
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (IGNORED_SEGMENTS.has(lower)) {
        filtered.push({ path: rel, reason: 'ignored' });
        continue;
      }

      const full = path.join(absDir, ent.name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        filtered.push({ path: rel, reason: 'symlink' });
        continue;
      }
      if (st.isDirectory()) {
        walk(full, rel);
      } else if (st.isFile()) {
        if (st.size > MAX_FILE_BYTES) {
          filtered.push({ path: rel, reason: 'oversized' });
          continue;
        }
        const buf = fs.readFileSync(full);
        const text = isValidUtf8TextBuffer(buf);
        if (text === null) {
          filtered.push({ path: rel, reason: 'binary' });
          continue;
        }
        if (files.length >= MAX_FILES) {
          filtered.push({ path: rel, reason: 'max_files' });
          continue;
        }
        if (totalBytes + buf.byteLength > MAX_BUNDLE_BYTES) {
          filtered.push({ path: rel, reason: 'max_bundle_bytes' });
          continue;
        }
        totalBytes += buf.byteLength;
        files.push({
          path: rel,
          sha256: sha256Buffer(buf),
          size_bytes: buf.byteLength,
          content: text,
        });
      }
    }
  }

  walk(skillDir, '');
  files.sort((a, b) => compareCanonicalPath(a.path, b.path));
  if (!files.some((f) => f.path === 'SKILL.md')) return null;

  return {
    slug,
    dir: skillDir,
    files,
    file_count: files.length,
    total_bytes: totalBytes,
    bundle_sha256: computeBundleSha256(files),
    filtered,
  };
}

function scanLocalSkillsRoot(rootDir) {
  const map = new Map();
  if (!fs.existsSync(rootDir)) return map;
  const entries = fs
    .readdirSync(rootDir, { withFileTypes: true })
    .sort((a, b) => compareCanonicalPath(a.name, b.name));

  for (const ent of entries) {
    if (!SLUG_RE.test(ent.name)) continue;
    if (IGNORED_SEGMENTS.has(ent.name.toLowerCase())) continue;
    const childDir = path.join(rootDir, ent.name);
    const st = fs.lstatSync(childDir);
    if (!st.isDirectory() || st.isSymbolicLink()) continue;
    const scanned = scanLocalSkill(childDir, ent.name);
    if (scanned) map.set(ent.name, scanned);
  }
  return map;
}

function readSyncState(rootDir) {
  const statePath = path.join(rootDir, SYNC_STATE_FILENAME);
  const parsed = readJsonSafe(statePath);
  if (parsed && parsed.skills && typeof parsed.skills === 'object') {
    return { version: 1, skills: { ...parsed.skills } };
  }
  return { version: 1, skills: {} };
}

function writeSyncState(rootDir, state) {
  fs.mkdirSync(rootDir, { recursive: true });
  const statePath = path.join(rootDir, SYNC_STATE_FILENAME);
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

function safeResolveSkillFile(skillDir, relPath) {
  if (!relPath || relPath.startsWith('/') || relPath.includes('\\') || relPath.includes('\0')) {
    throw new Error(`Unsafe relative path: ${relPath}`);
  }
  const segs = relPath.split('/');
  for (const seg of segs) {
    if (!seg || seg === '.' || seg === '..' || IGNORED_SEGMENTS.has(seg.toLowerCase())) {
      throw new Error(`Unsafe path segment "${seg}" in "${relPath}"`);
    }
  }
  const dest = path.resolve(skillDir, relPath);
  if (dest !== skillDir && !dest.startsWith(`${skillDir}${path.sep}`)) {
    throw new Error(`Path traversal rejected: ${relPath}`);
  }
  return dest;
}

function pruneEmptyDirs(dir, stopAt) {
  let cur = dir;
  while (cur !== stopAt && cur.startsWith(`${stopAt}${path.sep}`)) {
    try {
      const entries = fs.readdirSync(cur);
      if (entries.length === 0) {
        fs.rmdirSync(cur);
        cur = path.dirname(cur);
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

async function apiRequest(creds, apiPath, { method = 'GET', body } = {}) {
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${creds.token}`,
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res;
  try {
    res = await fetch(`${creds.baseUrl}${apiPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: 'NETWORK_ERROR',
      message: `Cannot reach AgentPM at ${creds.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
      data: null,
    };
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 300) };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: String(data?.error || `HTTP_${res.status}`),
      message: String(data?.message || `HTTP ${res.status}`),
      data,
    };
  }

  return { ok: true, status: res.status, data };
}

function classifySkillState(local, remote, syncEntry) {
  if (local && !remote) return 'local-only';
  if (!local && remote) return 'remote-only';
  if (!local && !remote) return 'unknown';
  if (local.bundle_sha256 === remote.bundle_sha256) return 'in-sync';
  if (syncEntry) {
    if (syncEntry.bundle_sha256 === remote.bundle_sha256) return 'local-modified';
    if (syncEntry.bundle_sha256 === local.bundle_sha256) return 'remote-ahead';
  }
  return 'diverged';
}

function shortSha(sha) {
  return sha ? sha.slice(0, 8) : '-';
}

async function cmdStatus(opts) {
  const creds = resolveCredentials(opts, 'read');
  if (!creds) {
    console.error('[global-skills-sync] Missing AgentPM credentials (env, .local/agent-pm.json, or MCP config).');
    process.exit(2);
  }
  const dir = expandHome(opts.target || opts.dir);
  const qs = new URLSearchParams({ status: 'active', limit: '500' });
  if (opts.tags.length > 0) qs.set('tag', opts.tags[0]);

  const res = await apiRequest(creds, `/api/global-skills?${qs.toString()}`);
  if (!res.ok) {
    console.error(`[global-skills-sync] ${res.error}: ${res.message}`);
    process.exit(res.status === 0 ? 3 : 1);
  }

  const remoteList = Array.isArray(res.data?.skills) ? res.data.skills : [];
  const remoteMap = new Map(remoteList.map((s) => [s.slug, s]));
  const localMap = scanLocalSkillsRoot(dir);
  const state = readSyncState(dir);

  const allSlugs = opts.tags.length > 0
    ? Array.from(remoteMap.keys()).sort(compareCanonicalPath)
    : Array.from(new Set([...localMap.keys(), ...remoteMap.keys()])).sort(compareCanonicalPath);

  const rows = allSlugs.map((slug) => {
    const local = localMap.get(slug) || null;
    const remote = remoteMap.get(slug) || null;
    const syncEntry = state.skills[slug] || null;
    const syncState = classifySkillState(local, remote, syncEntry);
    return {
      slug,
      state: syncState,
      local_sha: local ? shortSha(local.bundle_sha256) : null,
      remote_version: remote ? remote.version : null,
      remote_sha: remote ? shortSha(remote.bundle_sha256) : null,
      files: local ? local.file_count : remote ? remote.file_count : 0,
    };
  });

  if (opts.json) {
    console.log(JSON.stringify({ ok: true, dir, count: rows.length, skills: rows }));
    return;
  }

  if (rows.length === 0) {
    console.log(`No global skills found (dir=${dir}).`);
    return;
  }

  const slugW = Math.max(4, ...rows.map((r) => r.slug.length));
  console.log(`${'SLUG'.padEnd(slugW)}  STATE           LOCAL     REMOTE       FILES`);
  for (const r of rows) {
    const remStr = r.remote_version !== null ? `v${r.remote_version}:${r.remote_sha}` : '-';
    console.log(
      `${r.slug.padEnd(slugW)}  ${r.state.padEnd(14)}  ${(r.local_sha || '-').padEnd(8)}  ${remStr.padEnd(12)} ${r.files}`,
    );
  }
}

async function cmdPush(opts) {
  if (!opts.all && opts.slugs.length === 0) {
    console.error('[global-skills-sync] push requires <slug...> or --all. See --help.');
    process.exit(2);
  }
  const creds = resolveCredentials(opts, 'write');
  if (!creds) {
    console.error('[global-skills-sync] Missing AgentPM credentials for push.');
    process.exit(2);
  }

  const dir = expandHome(opts.dir || opts.target);
  const localMap = scanLocalSkillsRoot(dir);
  const targetSlugs = opts.all
    ? Array.from(localMap.keys()).sort(compareCanonicalPath)
    : Array.from(new Set(opts.slugs));

  if (targetSlugs.length === 0) {
    if (opts.json) console.log(JSON.stringify({ ok: true, dir, results: [] }));
    else console.log(`No local skills found in ${dir}.`);
    return;
  }

  const listRes = await apiRequest(creds, '/api/global-skills?status=all&limit=500');
  if (!listRes.ok) {
    console.error(`[global-skills-sync] ${listRes.error}: ${listRes.message}`);
    process.exit(listRes.status === 0 ? 3 : 1);
  }

  const remoteMap = new Map(
    (Array.isArray(listRes.data?.skills) ? listRes.data.skills : []).map((s) => [s.slug, s]),
  );
  const state = readSyncState(dir);
  const results = [];
  let hasError = false;

  for (const slug of targetSlugs) {
    if (!SLUG_RE.test(slug)) {
      hasError = true;
      results.push({ slug, action: 'error', error: 'INVALID_SLUG', message: `Invalid slug "${slug}"` });
      continue;
    }
    const local = localMap.get(slug);
    if (!local) {
      hasError = true;
      results.push({ slug, action: 'error', error: 'LOCAL_NOT_FOUND', message: `Skill "${slug}" (with SKILL.md) not found in ${dir}` });
      continue;
    }

    const remote = remoteMap.get(slug) || null;
    const syncEntry = state.skills[slug] || null;
    const wantTags = opts.tags.length > 0 ? opts.tags : undefined;

    if (remote && remote.bundle_sha256 === local.bundle_sha256 && !wantTags) {
      state.skills[slug] = {
        version: remote.version,
        bundle_sha256: remote.bundle_sha256,
        synced_at: new Date().toISOString(),
      };
      results.push({ slug, action: 'skip', version: remote.version, reason: 'unchanged' });
      continue;
    }

    const expectedBase = syncEntry ? syncEntry.version : 0;

    if (opts.dryRun) {
      if (remote && !opts.force && expectedBase !== remote.version) {
        hasError = true;
        results.push({
          slug,
          action: 'conflict',
          expected_base_version: expectedBase,
          remote_version: remote.version,
          reason: 'remote-ahead',
        });
      } else {
        results.push({
          slug,
          action: remote ? 'would-update' : 'would-create',
          files: local.file_count,
          filtered: local.filtered.length,
        });
      }
      continue;
    }

    const payload = {
      files: local.files.map((f) => ({ path: f.path, content: f.content })),
      ...(opts.message ? { changelog: opts.message } : {}),
      ...(wantTags ? { tags: wantTags } : {}),
      ...(opts.force ? { force: true } : { base_version: expectedBase }),
    };

    const putRes = await apiRequest(creds, `/api/global-skills/${encodeURIComponent(slug)}`, {
      method: 'PUT',
      body: payload,
    });

    if (!putRes.ok) {
      hasError = true;
      const isConflict = putRes.status === 409;
      results.push({
        slug,
        action: isConflict ? 'conflict' : 'error',
        status: putRes.status,
        error: putRes.error,
        message: putRes.message,
        ...(putRes.data?.current_version !== undefined
          ? { remote_version: putRes.data.current_version }
          : {}),
      });
      continue;
    }

    const skill = putRes.data?.skill;
    if (skill) {
      state.skills[slug] = {
        version: skill.version,
        bundle_sha256: skill.bundle_sha256,
        synced_at: new Date().toISOString(),
      };
    }

    const action = putRes.data?.skipped
      ? 'skip'
      : putRes.data?.created
        ? 'created'
        : 'updated';
    results.push({
      slug,
      action,
      version: skill?.version ?? null,
      files: local.file_count,
      filtered: local.filtered.length,
    });
  }

  if (!opts.dryRun) {
    writeSyncState(dir, state);
  }

  if (opts.json) {
    console.log(JSON.stringify({ ok: !hasError, dir, dry_run: opts.dryRun, results }));
  } else {
    for (const r of results) {
      const ver = r.version ? ` v${r.version}` : '';
      const extra =
        r.action === 'conflict'
          ? ` (remote v${r.remote_version ?? '?'}, use --force)`
          : r.action === 'error'
            ? ` (${r.error}: ${r.message})`
            : r.reason
              ? ` (${r.reason})`
              : r.filtered
                ? ` (${r.files} files, ${r.filtered} filtered)`
                : r.files
                  ? ` (${r.files} files)`
                  : '';
      console.log(`${r.action.toUpperCase().padEnd(12)} ${r.slug}${ver}${extra}`);
    }
    const pushed = results.filter((r) => r.action === 'created' || r.action === 'updated').length;
    const skipped = results.filter((r) => r.action === 'skip').length;
    const conflicts = results.filter((r) => r.action === 'conflict').length;
    const errors = results.filter((r) => r.action === 'error').length;
    console.log(`Summary: pushed=${pushed} skipped=${skipped} conflicts=${conflicts} errors=${errors}`);
  }

  if (hasError) process.exit(1);
}

async function cmdPull(opts) {
  if (!opts.all && opts.slugs.length === 0 && opts.tags.length === 0) {
    console.error('[global-skills-sync] pull requires <slug...>, --all, or --tag <TAG>. See --help.');
    process.exit(2);
  }
  const creds = resolveCredentials(opts, 'read');
  if (!creds) {
    console.error('[global-skills-sync] Missing AgentPM credentials for pull.');
    process.exit(2);
  }

  const targetDir = expandHome(opts.target || opts.dir);
  const qs = new URLSearchParams({ status: 'active', limit: '500' });
  if (opts.tags.length > 0) qs.set('tag', opts.tags[0]);

  const listRes = await apiRequest(creds, `/api/global-skills?${qs.toString()}`);
  if (!listRes.ok) {
    console.error(`[global-skills-sync] ${listRes.error}: ${listRes.message}`);
    process.exit(listRes.status === 0 ? 3 : 1);
  }

  const remoteList = Array.isArray(listRes.data?.skills) ? listRes.data.skills : [];
  const remoteMap = new Map(remoteList.map((s) => [s.slug, s]));
  const targetSlugs =
    opts.slugs.length > 0
      ? Array.from(new Set(opts.slugs))
      : Array.from(remoteMap.keys()).sort(compareCanonicalPath);

  const state = readSyncState(targetDir);
  const results = [];
  let hasError = false;

  for (const slug of targetSlugs) {
    if (!SLUG_RE.test(slug)) {
      hasError = true;
      results.push({ slug, action: 'error', error: 'INVALID_SLUG', message: `Invalid slug "${slug}"` });
      continue;
    }
    const remote = remoteMap.get(slug);
    if (!remote) {
      hasError = true;
      results.push({ slug, action: 'error', error: 'REMOTE_NOT_FOUND', message: `Remote active skill "${slug}" not found` });
      continue;
    }

    const skillDir = path.join(targetDir, slug);
    const local = scanLocalSkill(skillDir, slug);
    const syncEntry = state.skills[slug] || null;

    if (local && local.bundle_sha256 === remote.bundle_sha256) {
      state.skills[slug] = {
        version: remote.version,
        bundle_sha256: remote.bundle_sha256,
        synced_at: new Date().toISOString(),
      };
      results.push({ slug, action: 'skip', version: remote.version, reason: 'in-sync' });
      continue;
    }

    // Protect local unpushed edits unless --force
    if (local && !opts.force) {
      const localUnmodified = syncEntry && local.bundle_sha256 === syncEntry.bundle_sha256;
      if (!localUnmodified) {
        hasError = true;
        results.push({
          slug,
          action: 'conflict',
          version: remote.version,
          reason: 'local-modified',
          message: `Local "${slug}" has unpushed changes; rerun with --force to overwrite`,
        });
        continue;
      }
    }

    if (opts.dryRun) {
      results.push({
        slug,
        action: 'would-pull',
        version: remote.version,
        files: remote.file_count,
      });
      continue;
    }

    const detailRes = await apiRequest(
      creds,
      `/api/global-skills/${encodeURIComponent(slug)}?include_files=true`,
    );
    if (!detailRes.ok) {
      hasError = true;
      results.push({
        slug,
        action: 'error',
        status: detailRes.status,
        error: detailRes.error,
        message: detailRes.message,
      });
      continue;
    }

    const files = Array.isArray(detailRes.data?.skill?.files) ? detailRes.data.skill.files : [];
    fs.mkdirSync(skillDir, { recursive: true });
    const nextPathSet = new Set();
    for (const f of files) {
      const dest = safeResolveSkillFile(skillDir, f.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, f.content, 'utf8');
      nextPathSet.add(f.path);
    }

    // Remove stale files that were removed from remote bundle
    if (local) {
      for (const oldFile of local.files) {
        if (!nextPathSet.has(oldFile.path)) {
          try {
            const oldAbs = safeResolveSkillFile(skillDir, oldFile.path);
            fs.unlinkSync(oldAbs);
            pruneEmptyDirs(path.dirname(oldAbs), skillDir);
          } catch {
            // ignore cleanup errors
          }
        }
      }
    }

    state.skills[slug] = {
      version: remote.version,
      bundle_sha256: remote.bundle_sha256,
      synced_at: new Date().toISOString(),
    };
    results.push({
      slug,
      action: 'pulled',
      version: remote.version,
      files: files.length,
    });
  }

  if (!opts.dryRun) {
    writeSyncState(targetDir, state);
  }

  if (opts.json) {
    console.log(JSON.stringify({ ok: !hasError, target: targetDir, dry_run: opts.dryRun, results }));
  } else {
    for (const r of results) {
      const ver = r.version ? ` v${r.version}` : '';
      const extra =
        r.action === 'conflict'
          ? ' (local modified, use --force)'
          : r.action === 'error'
            ? ` (${r.error}: ${r.message})`
            : r.reason
              ? ` (${r.reason})`
              : r.files
                ? ` (${r.files} files)`
                : '';
      console.log(`${r.action.toUpperCase().padEnd(12)} ${r.slug}${ver}${extra}`);
    }
    const pulled = results.filter((r) => r.action === 'pulled').length;
    const skipped = results.filter((r) => r.action === 'skip').length;
    const conflicts = results.filter((r) => r.action === 'conflict').length;
    const errors = results.filter((r) => r.action === 'error').length;
    console.log(`Summary: pulled=${pulled} skipped=${skipped} conflicts=${conflicts} errors=${errors} target=${targetDir}`);
  }

  if (hasError) process.exit(1);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.command === 'help') {
    printHelp();
    process.exit(0);
  }

  if (opts.command === 'status') {
    await cmdStatus(opts);
  } else if (opts.command === 'push') {
    await cmdPush(opts);
  } else if (opts.command === 'pull') {
    await cmdPull(opts);
  } else {
    console.error(`[global-skills-sync] Unknown command "${opts.command}". Expected: push | pull | status`);
    process.exit(2);
  }
}

main().catch((err) => {
  console.error(`[global-skills-sync] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
