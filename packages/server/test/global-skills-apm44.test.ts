import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { serve } from '@hono/node-server';
import { scanForSecrets } from '@agent-pm/shared';
import { createApp, type AppInstance } from '../src/app.js';
import { openDatabase } from '../src/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const SYNC_CLI = path.join(REPO_ROOT, 'skills', 'agent-pm', 'scripts', 'global-skills-sync.mjs');

interface TestEnv {
  tmpDir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  memberCookie: string;
  cleanup: () => void;
}

async function setupEnv(): Promise<TestEnv> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm44-'));
  const instance = createApp({
    dataDir: tmpDir,
    adminPassword: 'test-admin-password',
    silentBootstrap: true,
    webDistDir: path.join(tmpDir, 'no-web-dist'),
  });

  const tokenFile = fs.readFileSync(path.join(tmpDir, 'bootstrap-tokens.txt'), 'utf8');
  const extract = (label: string): string => {
    const match = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
    assert.ok(match, `Missing ${label} token`);
    return match[1];
  };

  const adminToken = extract('ADMIN');
  const orchestratorToken = extract('ORCHESTRATOR');
  const workerToken = extract('WORKER');

  // Create a member user and log in to get session cookie for member RBAC tests
  const createUserRes = await instance.app.request('http://localhost/api/users', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      username: 'skill-member',
      display_name: 'Skill Member',
      role: 'member',
      password: 'MemberPass123!',
    }),
  });
  assert.equal(createUserRes.status, 201);

  const loginRes = await instance.app.request('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'skill-member', password: 'MemberPass123!' }),
  });
  assert.equal(loginRes.status, 200);
  const setCookieHeader = loginRes.headers.get('set-cookie') ?? '';
  const cookieMatch = /apm_session=([^;]+)/.exec(setCookieHeader);
  assert.ok(cookieMatch, 'Expected apm_session cookie');

  return {
    tmpDir,
    instance,
    adminToken,
    orchestratorToken,
    workerToken,
    memberCookie: `apm_session=${cookieMatch[1]}`,
    cleanup: () => {
      try {
        instance.close();
      } catch {
        // ignore
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function req(
  instance: AppInstance,
  urlPath: string,
  options: {
    method?: string;
    token?: string;
    cookie?: string;
    body?: unknown;
  } = {},
): Promise<{ status: number; headers: Headers; text: string; buffer: Buffer; data: any }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await instance.app.request(`http://localhost${urlPath}`, {
    method: options.method ?? 'GET',
    headers,
    body,
  });
  const arrayBuf = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  const text = buffer.toString('utf8');
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, text, buffer, data };
}

async function mcpCall(
  instance: AppInstance,
  token: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ status: number; rpc: any; parsed: any; isError: boolean }> {
  const res = await instance.app.request('http://localhost/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    }),
  });
  const rpc = JSON.parse(await res.text());
  const text = rpc?.result?.content?.[0]?.text ?? '';
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: res.status, rpc, parsed, isError: Boolean(rpc?.result?.isError) };
}

function execNodeAsync(
  args: string[],
  options: { env?: NodeJS.ProcessEnv; cwd?: string } = {},
): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      args,
      {
        cwd: options.cwd ?? REPO_ROOT,
        env: options.env ?? process.env,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        const errCode = (error as (NodeJS.ErrnoException & { code?: unknown }) | null)?.code;
        const status = typeof errCode === 'number' ? errCode : error ? 1 : 0;
        resolve({ status, stdout, stderr });
      },
    );
  });
}

/**
 * Pure Node ZIP parser to verify standard PKZIP archives produced by /download
 * without relying on OS-specific unzip binaries.
 */
function parseZipEntries(buf: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  let offset = 0;
  while (offset + 30 <= buf.length) {
    const sig = buf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const method = buf.readUInt16LE(offset + 8);
    const compSize = buf.readUInt32LE(offset + 18);
    const uncompSize = buf.readUInt32LE(offset + 22);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const dataStart = nameStart + nameLen + extraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);
    let raw: Buffer;
    if (method === 0) {
      raw = compData;
    } else if (method === 8) {
      raw = zlib.inflateRawSync(compData);
    } else {
      throw new Error(`Unexpected ZIP compression method: ${method}`);
    }
    assert.equal(raw.length, uncompSize, `Uncompressed size mismatch for ${name}`);
    entries.set(name, raw.toString('utf8'));
    offset = dataStart + compSize;
  }
  // Verify End of Central Directory signature exists at tail
  assert.ok(buf.indexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) > 0, 'Missing ZIP EOCD record');
  return entries;
}

describe('APM-44: Global Skills Center (DB migration, REST API, Diff, Rollback, Zip, Security, MCP, CLI)', () => {
  let env: TestEnv;

  before(async () => {
    env = await setupEnv();
  });

  after(() => {
    env.cleanup();
  });

  it('AC-1: strictly additive SQLite migration upgrades existing DB without data loss', () => {
    const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm44-mig-'));
    const dbPath = path.join(migDir, 'legacy.db');
    try {
      const db1 = openDatabase(dbPath);
      const now = new Date().toISOString();
      db1
        .prepare(
          `INSERT INTO projects (id, key_prefix, name, created_at, updated_at)
           VALUES ('legacy-proj', 'LG', 'Legacy Project', ?, ?)`,
        )
        .run(now, now);
      // Simulate a pre-APM-44 database where global_skills tables did not exist yet
      db1.exec('DROP TABLE IF EXISTS global_skill_versions; DROP TABLE IF EXISTS global_skills;');
      db1.close();

      // Re-open -> additive migration must recreate tables cleanly while preserving legacy-proj
      const db2 = openDatabase(dbPath);
      const tables = db2
        .prepare(
          `SELECT name FROM sqlite_master WHERE type='table' AND name IN ('global_skills', 'global_skill_versions') ORDER BY name`,
        )
        .all() as Array<{ name: string }>;
      assert.deepEqual(
        tables.map((t) => t.name),
        ['global_skill_versions', 'global_skills'],
      );
      const proj = db2.prepare("SELECT id, name FROM projects WHERE id = 'legacy-proj'").get() as {
        id: string;
        name: string;
      };
      assert.equal(proj.name, 'Legacy Project');
      db2.close();
    } finally {
      fs.rmSync(migDir, { recursive: true, force: true });
    }
  });

  it('AC-1: REST CRUD, deterministic bundle_sha256, version history, Unified Diff, rollback, archive/restore, zip & delete', async () => {
    const skillMdV1 = `---
name: Verify This
description: Verify technical claims with baseline vs treatment artifacts and return VERIFIED, NOT VERIFIED, or INCONCLUSIVE. This extra text intentionally exceeds one hundred forty characters so we verify summary clamping cleanly.
---

# Verify This
Line A
Line B
`;
    const scriptV1 = '#!/usr/bin/env node\nconsole.log("v1 helper");\n';
    const refV1 = '# Guide\nOriginal reference notes.\n';

    // Create v1 via PUT
    const put1 = await req(env.instance, '/api/global-skills/verify-this', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        tags: ['QA', 'Verification', 'qa'],
        changelog: 'Initial v1 release',
        files: [
          { path: 'scripts/check.mjs', content: scriptV1 },
          { path: 'SKILL.md', content: skillMdV1 },
          { path: 'references/guide.md', content: refV1 },
        ],
      },
    });
    assert.equal(put1.status, 201);
    assert.equal(put1.data.created, true);
    assert.equal(put1.data.changed, true);
    assert.equal(put1.data.skill.version, 1);
    assert.equal(put1.data.skill.name, 'Verify This');
    assert.ok(Array.from(put1.data.skill.summary).length <= 140);
    assert.deepEqual(put1.data.skill.tags, ['qa', 'verification']);
    assert.equal(put1.data.skill.file_count, 3);
    assert.match(put1.data.skill.bundle_sha256, /^[a-f0-9]{64}$/);
    const v1Sha = put1.data.skill.bundle_sha256;

    // List endpoint: NEVER returns file content or skill_md
    const list1 = await req(env.instance, '/api/global-skills?q=verify&tag=qa', {
      token: env.workerToken,
    });
    assert.equal(list1.status, 200);
    assert.equal(list1.data.total, 1);
    const listItem = list1.data.skills[0];
    assert.equal(listItem.slug, 'verify-this');
    assert.equal(listItem.files, undefined);
    assert.equal(listItem.skill_md, undefined);
    assert.equal(listItem.content, undefined);

    // Detail endpoint default: SKILL.md + manifest only, no ancillary file contents
    const detailDefault = await req(env.instance, '/api/global-skills/verify-this', {
      token: env.workerToken,
    });
    assert.equal(detailDefault.status, 200);
    assert.equal(detailDefault.data.skill.skill_md, skillMdV1);
    assert.equal(detailDefault.data.skill.files, undefined);
    assert.equal(detailDefault.data.skill.files_manifest.length, 3);
    assert.deepEqual(
      detailDefault.data.skill.files_manifest.map((f: any) => f.path),
      ['SKILL.md', 'references/guide.md', 'scripts/check.mjs'],
    );

    // Detail endpoint on-demand file_paths
    const detailSelected = await req(
      env.instance,
      '/api/global-skills/verify-this?file_paths=scripts/check.mjs,missing.txt',
      { token: env.workerToken },
    );
    assert.equal(detailSelected.status, 200);
    assert.equal(detailSelected.data.skill.files.length, 1);
    assert.equal(detailSelected.data.skill.files[0].path, 'scripts/check.mjs');
    assert.equal(detailSelected.data.skill.files[0].content, scriptV1);
    assert.deepEqual(detailSelected.data.skill.missing_file_paths, ['missing.txt']);

    // Idempotent no-op PUT with identical bundle & metadata (even with reversed file order!) -> skipped
    const putSame = await req(env.instance, '/api/global-skills/verify-this', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        base_version: 1,
        tags: ['verification', 'qa'],
        files: [
          { path: 'references/guide.md', content: refV1 },
          { path: 'SKILL.md', content: skillMdV1 },
          { path: 'scripts/check.mjs', content: scriptV1 },
        ],
      },
    });
    assert.equal(putSame.status, 200);
    assert.equal(putSame.data.changed, false);
    assert.equal(putSame.data.skipped, true);
    assert.equal(putSame.data.skill.version, 1);
    assert.equal(putSame.data.skill.bundle_sha256, v1Sha);

    // Update to v2: modify SKILL.md, add references/new.md, remove references/guide.md
    const skillMdV2 = skillMdV1.replace('Line B', 'Line B updated\nLine C added');
    const put2 = await req(env.instance, '/api/global-skills/verify-this', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        base_version: 1,
        tags: ['qa', 'core'],
        changelog: 'Add new reference and remove legacy guide',
        files: [
          { path: 'SKILL.md', content: skillMdV2 },
          { path: 'scripts/check.mjs', content: scriptV1 },
          { path: 'references/new.md', content: '# New Ref\nFresh content.\n' },
        ],
      },
    });
    assert.equal(put2.status, 200);
    assert.equal(put2.data.skill.version, 2);
    assert.notEqual(put2.data.skill.bundle_sha256, v1Sha);

    // Version list & version detail
    const versionsRes = await req(env.instance, '/api/global-skills/verify-this/versions', {
      token: env.workerToken,
    });
    assert.equal(versionsRes.status, 200);
    assert.deepEqual(
      versionsRes.data.versions.map((v: any) => v.version),
      [2, 1],
    );
    const v1Detail = await req(env.instance, '/api/global-skills/verify-this/versions/1', {
      token: env.workerToken,
    });
    assert.equal(v1Detail.status, 200);
    assert.equal(v1Detail.data.version.bundle_sha256, v1Sha);
    assert.equal(v1Detail.data.version.files.length, 3);

    // Unified Diff v1 -> v2
    const diffRes = await req(env.instance, '/api/global-skills/verify-this/diff?from=1&to=2', {
      token: env.workerToken,
    });
    assert.equal(diffRes.status, 200);
    const diff = diffRes.data.diff;
    assert.equal(diff.has_changes, true);
    assert.equal(diff.summary.files_added, 1);
    assert.equal(diff.summary.files_modified, 1);
    assert.equal(diff.summary.files_removed, 1);
    assert.equal(diff.summary.files_unchanged, 1);
    assert.match(diff.unified_diff, /--- a\/SKILL\.md/);
    assert.match(diff.unified_diff, /\+\+\+ b\/SKILL\.md/);
    assert.match(diff.unified_diff, /\+Line C added/);
    assert.match(diff.unified_diff, /--- \/dev\/null\n\+\+\+ b\/references\/new\.md/);
    assert.match(diff.unified_diff, /--- a\/references\/guide\.md\n\+\+\+ \/dev\/null/);
    assert.ok(diff.metadata_changes.some((m: any) => m.field === 'tags'));

    // Rollback to v1 -> creates v3 without destroying v1/v2 history
    const rbRes = await req(env.instance, '/api/global-skills/verify-this/rollback', {
      method: 'POST',
      token: env.adminToken,
      body: { target_version: 1, changelog: 'Revert back to v1' },
    });
    assert.equal(rbRes.status, 200);
    assert.equal(rbRes.data.skill.version, 3);
    assert.equal(rbRes.data.skill.bundle_sha256, v1Sha);
    assert.equal(rbRes.data.rolled_back_from_version, 2);
    assert.equal(rbRes.data.restored_from_version, 1);

    const versionsAfterRb = await req(env.instance, '/api/global-skills/verify-this/versions', {
      token: env.workerToken,
    });
    assert.deepEqual(
      versionsAfterRb.data.versions.map((v: any) => `${v.version}:${v.change_type}`),
      ['3:rollback', '2:update', '1:create'],
    );

    // ZIP download (latest v3 and historical v2)
    const zipLatest = await req(env.instance, '/api/global-skills/verify-this/download', {
      token: env.workerToken,
    });
    assert.equal(zipLatest.status, 200);
    assert.equal(zipLatest.headers.get('content-type'), 'application/zip');
    assert.match(zipLatest.headers.get('content-disposition') ?? '', /verify-this-v3\.zip/);
    const zipMap = parseZipEntries(zipLatest.buffer);
    assert.equal(zipMap.get('verify-this/SKILL.md'), skillMdV1);
    assert.equal(zipMap.get('verify-this/scripts/check.mjs'), scriptV1);
    assert.equal(zipMap.get('verify-this/references/guide.md'), refV1);

    const zipV2 = await req(env.instance, '/api/global-skills/verify-this/download?version=2', {
      token: env.workerToken,
    });
    assert.equal(zipV2.status, 200);
    const zipMapV2 = parseZipEntries(zipV2.buffer);
    assert.equal(zipMapV2.get('verify-this/references/new.md'), '# New Ref\nFresh content.\n');
    assert.equal(zipMapV2.has('verify-this/references/guide.md'), false);

    // Archive & restore
    const archRes = await req(env.instance, '/api/global-skills/verify-this/archive', {
      method: 'POST',
      token: env.orchestratorToken,
    });
    assert.equal(archRes.status, 200);
    assert.equal(archRes.data.skill.status, 'archived');

    const activeList = await req(env.instance, '/api/global-skills?status=active', {
      token: env.workerToken,
    });
    assert.equal(activeList.data.skills.some((s: any) => s.slug === 'verify-this'), false);

    const archivedList = await req(env.instance, '/api/global-skills?status=archived', {
      token: env.workerToken,
    });
    assert.equal(archivedList.data.skills.some((s: any) => s.slug === 'verify-this'), true);

    const restoreRes = await req(env.instance, '/api/global-skills/verify-this/restore', {
      method: 'POST',
      token: env.orchestratorToken,
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.data.skill.status, 'active');

    // Delete & verify 404
    const delRes = await req(env.instance, '/api/global-skills/verify-this', {
      method: 'DELETE',
      token: env.adminToken,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.deleted, true);

    const afterDel = await req(env.instance, '/api/global-skills/verify-this', {
      token: env.workerToken,
    });
    assert.equal(afterDel.status, 404);
  });

  it('AC-2: secret scanning (422), path/binary/size guards, optimistic locking (409 + force), and strict RBAC (403/401)', async () => {
    // 1. Unauthenticated access denied (except bootstrap.mjs)
    const noAuth = await req(env.instance, '/api/global-skills');
    assert.equal(noAuth.status, 401);

    const bootRes = await req(env.instance, '/api/global-skills/bootstrap.mjs');
    assert.equal(bootRes.status, 200);
    assert.match(bootRes.headers.get('content-type') ?? '', /text\/javascript/);
    assert.deepEqual(scanForSecrets(bootRes.text), []);
    assert.equal(bootRes.text.includes('apm_'), false);

    // 2. Secret scanning -> 422
    const leakCases = [
      {
        label: 'API key',
        files: [{ path: 'SKILL.md', content: '# Leak\nsk-proj-abcdefghijklmnopqrstuvwxyz123456\n' }],
      },
      {
        label: 'AgentPM token',
        files: [{ path: 'SKILL.md', content: `# Token\napm_${'a'.repeat(48)}\n` }],
      },
      {
        label: '.env file',
        files: [
          { path: 'SKILL.md', content: '# Clean skill\n' },
          { path: '.env.local', content: 'FOO=bar\n' },
        ],
      },
      {
        label: 'hardcoded Bearer token',
        files: [
          {
            path: 'SKILL.md',
            content: '# Curl\nAuthorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload123\n',
          },
        ],
      },
    ];
    for (const tc of leakCases) {
      const res = await req(env.instance, '/api/global-skills/secret-test', {
        method: 'PUT',
        token: env.orchestratorToken,
        body: { files: tc.files },
      });
      assert.equal(res.status, 422, `Expected 422 for ${tc.label}, got ${res.status}`);
      assert.equal(res.data.error, 'SECRET_LEAK_DETECTED');
    }

    // 3. Path traversal, disallowed dirs, binary NUL, missing SKILL.md, oversized file
    const badPathRes = await req(env.instance, '/api/global-skills/bad-paths', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        files: [
          { path: 'SKILL.md', content: '# OK\n' },
          { path: '../escape.txt', content: 'nope' },
        ],
      },
    });
    assert.equal(badPathRes.status, 400);

    const absPathRes = await req(env.instance, '/api/global-skills/bad-paths', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        files: [
          { path: 'SKILL.md', content: '# OK\n' },
          { path: '/etc/passwd', content: 'nope' },
        ],
      },
    });
    assert.equal(absPathRes.status, 400);

    for (const forbidden of ['.git/config', 'node_modules/pkg/index.js', '.DS_Store']) {
      const disRes = await req(env.instance, '/api/global-skills/bad-paths', {
        method: 'PUT',
        token: env.orchestratorToken,
        body: {
          files: [
            { path: 'SKILL.md', content: '# OK\n' },
            { path: forbidden, content: 'ignored' },
          ],
        },
      });
      assert.equal(disRes.status, 400, `Expected 400 for ${forbidden}`);
      assert.equal(disRes.data.error, 'DISALLOWED_SKILL_FILE');
    }

    const binRes = await req(env.instance, '/api/global-skills/bad-bin', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        files: [
          { path: 'SKILL.md', content: '# OK\n' },
          { path: 'scripts/bin.dat', content: 'abc\0def' },
        ],
      },
    });
    assert.equal(binRes.status, 400);
    assert.equal(binRes.data.error, 'BINARY_FILE_NOT_ALLOWED');

    const noSkillMdRes = await req(env.instance, '/api/global-skills/no-md', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: { files: [{ path: 'README.md', content: '# Missing SKILL.md\n' }] },
    });
    assert.equal(noSkillMdRes.status, 400);
    assert.equal(noSkillMdRes.data.error, 'SKILL_MD_REQUIRED');

    const bigFileRes = await req(env.instance, '/api/global-skills/too-big', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        files: [
          { path: 'SKILL.md', content: '# Big\n' },
          { path: 'scripts/huge.txt', content: 'x'.repeat(520 * 1024) },
        ],
      },
    });
    assert.equal(bigFileRes.status, 413);
    assert.equal(bigFileRes.data.error, 'SKILL_FILE_TOO_LARGE');

    // 4. Optimistic locking (409 Conflict + force override)
    const createOk = await req(env.instance, '/api/global-skills', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        slug: 'lock-skill',
        tags: ['core'],
        files: [{ path: 'SKILL.md', content: '# Lock Skill v1\n' }],
      },
    });
    assert.equal(createOk.status, 201);

    const updateV2 = await req(env.instance, '/api/global-skills/lock-skill', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        base_version: 1,
        files: [{ path: 'SKILL.md', content: '# Lock Skill v2\n' }],
      },
    });
    assert.equal(updateV2.status, 200);
    assert.equal(updateV2.data.skill.version, 2);

    // Stale base_version=1 -> 409 with current_version & current_bundle_sha256
    const staleConflict = await req(env.instance, '/api/global-skills/lock-skill', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        base_version: 1,
        files: [{ path: 'SKILL.md', content: '# Conflicting edit\n' }],
      },
    });
    assert.equal(staleConflict.status, 409);
    assert.equal(staleConflict.data.error, 'VERSION_CONFLICT');
    assert.equal(staleConflict.data.current_version, 2);
    assert.equal(staleConflict.data.current_bundle_sha256, updateV2.data.skill.bundle_sha256);

    // Force=true overrides cleanly -> v3
    const forceOk = await req(env.instance, '/api/global-skills/lock-skill', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        base_version: 1,
        force: true,
        files: [{ path: 'SKILL.md', content: '# Force overwrite v3\n' }],
      },
    });
    assert.equal(forceOk.status, 200);
    assert.equal(forceOk.data.skill.version, 3);

    // Rollback also enforces secret scanning (422)
    const rbSecretRes = await req(env.instance, '/api/global-skills/lock-skill/rollback', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        target_version: 1,
        changelog: 'leaked key sk-proj-abcdefghijklmnopqrstuvwxyz123456',
      },
    });
    assert.equal(rbSecretRes.status, 422);
    assert.equal(rbSecretRes.data.error, 'SECRET_LEAK_DETECTED');

    // 5. Strict RBAC: worker & member can READ but get 403 on ALL writes
    for (const reader of [
      { label: 'worker', auth: { token: env.workerToken } },
      { label: 'member', auth: { cookie: env.memberCookie } },
    ]) {
      assert.equal((await req(env.instance, '/api/global-skills', reader.auth)).status, 200);
      assert.equal(
        (await req(env.instance, '/api/global-skills/lock-skill', reader.auth)).status,
        200,
      );
      assert.equal(
        (await req(env.instance, '/api/global-skills/lock-skill/download', reader.auth)).status,
        200,
      );

      assert.equal(
        (
          await req(env.instance, '/api/global-skills', {
            method: 'POST',
            ...reader.auth,
            body: { slug: 'deny-me', files: [{ path: 'SKILL.md', content: '# No\n' }] },
          })
        ).status,
        403,
        `${reader.label} POST should be 403`,
      );
      assert.equal(
        (
          await req(env.instance, '/api/global-skills/lock-skill', {
            method: 'PUT',
            ...reader.auth,
            body: { force: true, files: [{ path: 'SKILL.md', content: '# No\n' }] },
          })
        ).status,
        403,
        `${reader.label} PUT should be 403`,
      );
      assert.equal(
        (
          await req(env.instance, '/api/global-skills/lock-skill/rollback', {
            method: 'POST',
            ...reader.auth,
            body: { target_version: 1 },
          })
        ).status,
        403,
        `${reader.label} rollback should be 403`,
      );
      assert.equal(
        (
          await req(env.instance, '/api/global-skills/lock-skill/archive', {
            method: 'POST',
            ...reader.auth,
          })
        ).status,
        403,
        `${reader.label} archive should be 403`,
      );
      assert.equal(
        (
          await req(env.instance, '/api/global-skills/lock-skill', {
            method: 'DELETE',
            ...reader.auth,
          })
        ).status,
        403,
        `${reader.label} DELETE should be 403`,
      );
    }
  });

  it('AC-3: two-hop read-only MCP tools (list_global_skills + get_global_skill) & get_project_snapshot zero-bloat invariant', async () => {
    // Create a project and capture baseline snapshot BEFORE adding big global skill
    const projRes = await req(env.instance, '/api/projects', {
      method: 'POST',
      token: env.adminToken,
      body: { id: 'snap-guard', key_prefix: 'SG', name: 'Snapshot Guard Project' },
    });
    assert.equal(projRes.status, 201);

    const snapBefore = await mcpCall(env.instance, env.orchestratorToken, 'get_project_snapshot', {
      project_id: 'snap-guard',
    });
    assert.equal(snapBefore.isError, false);
    assert.equal('global_skills' in snapBefore.parsed, false);

    // Add a multi-file global skill with a large ancillary script
    const largeScript = '// big helper\n' + 'const x = 1;\n'.repeat(500);
    const putRes = await req(env.instance, '/api/global-skills/mcp-two-hop', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        name: 'MCP Two Hop Skill',
        summary: 'Compact summary for first-hop discovery',
        tags: ['mcp', 'token-saver'],
        files: [
          { path: 'SKILL.md', content: '# MCP Two Hop\nConcise instructions.\n' },
          { path: 'scripts/heavy.mjs', content: largeScript },
          { path: 'references/detail.md', content: '# Detailed Reference\nExtra docs.\n' },
        ],
      },
    });
    assert.equal(putRes.status, 201);

    // Snapshot AFTER adding global skill must remain completely untouched (no global_skills key or bloat)
    const snapAfter = await mcpCall(env.instance, env.orchestratorToken, 'get_project_snapshot', {
      project_id: 'snap-guard',
    });
    assert.equal(snapAfter.isError, false);
    assert.equal('global_skills' in snapAfter.parsed, false);
    assert.equal(JSON.stringify(snapAfter.parsed).includes('mcp-two-hop'), false);
    assert.equal(
      JSON.stringify(snapAfter.parsed).length,
      JSON.stringify(snapBefore.parsed).length,
    );

    // Hop 1: list_global_skills (both worker and orchestrator allowed; zero file content)
    for (const tok of [env.workerToken, env.orchestratorToken]) {
      const listCall = await mcpCall(env.instance, tok, 'list_global_skills', {
        query: 'two-hop',
        tag: 'mcp',
      });
      assert.equal(listCall.isError, false);
      assert.equal(listCall.parsed.skills.length, 1);
      const item = listCall.parsed.skills[0];
      assert.equal(item.slug, 'mcp-two-hop');
      assert.equal(item.file_count, 3);
      assert.ok(item.summary.length <= 140);
      assert.equal(item.skill_md, undefined);
      assert.equal(item.files, undefined);
      assert.equal(JSON.stringify(listCall.parsed).includes('const x = 1;'), false);
    }

    // Hop 2a: get_global_skill default -> ONLY SKILL.md + files_manifest (NO ancillary bodies)
    const getDefault = await mcpCall(env.instance, env.workerToken, 'get_global_skill', {
      slug: 'mcp-two-hop',
    });
    assert.equal(getDefault.isError, false);
    assert.equal(getDefault.parsed.skill.skill_md, '# MCP Two Hop\nConcise instructions.\n');
    assert.equal(getDefault.parsed.skill.files, undefined);
    assert.equal(getDefault.parsed.skill.files_manifest.length, 3);
    assert.equal(JSON.stringify(getDefault.parsed).includes('const x = 1;'), false);

    // Hop 2b: get_global_skill with file_paths -> fetches ONLY requested file
    const getOne = await mcpCall(env.instance, env.workerToken, 'get_global_skill', {
      slug: 'mcp-two-hop',
      file_paths: ['references/detail.md'],
    });
    assert.equal(getOne.isError, false);
    assert.equal(getOne.parsed.skill.files.length, 1);
    assert.equal(getOne.parsed.skill.files[0].path, 'references/detail.md');
    assert.equal(getOne.parsed.skill.files[0].content, '# Detailed Reference\nExtra docs.\n');
    assert.equal(JSON.stringify(getOne.parsed).includes('const x = 1;'), false);

    // Hop 2c: get_global_skill with include_files=true -> returns all files
    const getAll = await mcpCall(env.instance, env.workerToken, 'get_global_skill', {
      slug: 'mcp-two-hop',
      include_files: true,
    });
    assert.equal(getAll.isError, false);
    assert.equal(getAll.parsed.skill.files.length, 3);
    assert.ok(
      getAll.parsed.skill.files.some(
        (f: any) => f.path === 'scripts/heavy.mjs' && f.content === largeScript,
      ),
    );
  });

  it('AC-4 & AC-5: global-skills-sync.mjs CLI & bootstrap.mjs end-to-end against live local HTTP server', async () => {
    // Start an ephemeral local HTTP server on a random free port (0)
    const server = serve({
      fetch: env.instance.app.fetch,
      hostname: '127.0.0.1',
      port: 0,
    }) as http.Server;

    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once('listening', () => resolve());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const cliTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm44-cli-'));
    const machineADir = path.join(cliTmp, 'machine-a');
    const machineBDir = path.join(cliTmp, 'machine-b');
    const projectSkillsDir = path.join(cliTmp, 'new-project', '.agents', 'skills');
    const bootstrapDir = path.join(cliTmp, 'bootstrap-target');
    const mcpCfgPath = path.join(cliTmp, 'mcp_config.json');

    const cleanEnv = {
      ...process.env,
      AGENT_PM_URL: '',
      AGENT_PM_TOKEN: '',
      AGENT_PM_WORKER_TOKEN: '',
      AGENT_PM_ORCHESTRATOR_TOKEN: '',
    };

    try {
      // Write mock MCP config for credential auto-resolution verification
      fs.writeFileSync(
        mcpCfgPath,
        JSON.stringify({
          mcpServers: {
            'agent-pm-orchestrator': {
              serverUrl: `${baseUrl}/mcp`,
              headers: { Authorization: `Bearer ${env.orchestratorToken}` },
            },
            'agent-pm-worker': {
              serverUrl: `${baseUrl}/mcp`,
              headers: { Authorization: `Bearer ${env.workerToken}` },
            },
          },
        }),
        'utf8',
      );

      // 1. --help
      const help = await execNodeAsync([SYNC_CLI, '--help'], { env: cleanEnv });
      assert.equal(help.status, 0);
      assert.match(help.stdout, /push \[slug\.\.\.\|--all\]/);
      assert.match(help.stdout, /pull \[slug\.\.\.\|--all\]/);

      // Prepare Machine A local skill with ignored junk (.git, node_modules, .DS_Store, symlink, binary)
      const skillDirA = path.join(machineADir, 'cli-demo');
      fs.mkdirSync(path.join(skillDirA, 'scripts'), { recursive: true });
      fs.mkdirSync(path.join(skillDirA, '.git'), { recursive: true });
      fs.mkdirSync(path.join(skillDirA, 'node_modules', 'dep'), { recursive: true });
      fs.writeFileSync(
        path.join(skillDirA, 'SKILL.md'),
        '---\nname: CLI Demo\ndescription: Demo skill for 0-Token sync\n---\n# CLI Demo v1\n',
        'utf8',
      );
      fs.writeFileSync(path.join(skillDirA, 'scripts', 'run.mjs'), 'console.log("ok");\n', 'utf8');
      fs.writeFileSync(path.join(skillDirA, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
      fs.writeFileSync(path.join(skillDirA, 'node_modules', 'dep', 'x.js'), 'module.exports=1;\n', 'utf8');
      fs.writeFileSync(path.join(skillDirA, '.DS_Store'), 'mac-junk', 'utf8');
      fs.writeFileSync(path.join(skillDirA, 'scripts', 'raw.bin'), Buffer.from([0x00, 0x01, 0x02]));
      fs.symlinkSync(path.join(skillDirA, 'SKILL.md'), path.join(skillDirA, 'link.md'));

      // 2. Push from Machine A using auto-resolved MCP config (orchestrator for write)
      const push1 = await execNodeAsync(
        [
          SYNC_CLI,
          'push',
          'cli-demo',
          '--dir',
          machineADir,
          '--tag',
          'core',
          '-m',
          'initial cli push',
          '--mcp-config',
          mcpCfgPath,
          '--json',
        ],
        { env: cleanEnv },
      );
      assert.equal(push1.status, 0, `stderr: ${push1.stderr}\nstdout: ${push1.stdout}`);
      assert.equal(push1.stdout.includes(env.orchestratorToken), false, 'Never leak token in output');
      const push1Json = JSON.parse(push1.stdout);
      assert.equal(push1Json.ok, true);
      assert.equal(push1Json.results[0].action, 'created');
      assert.equal(push1Json.results[0].version, 1);
      assert.equal(push1Json.results[0].files, 2); // Only SKILL.md + scripts/run.mjs
      assert.ok(push1Json.results[0].filtered >= 5);

      // 3. Second push with no changes -> automatically skipped
      const push2 = await execNodeAsync(
        [
          SYNC_CLI,
          'push',
          'cli-demo',
          '--dir',
          machineADir,
          '--mcp-config',
          mcpCfgPath,
          '--json',
        ],
        { env: cleanEnv },
      );
      assert.equal(push2.status, 0);
      const push2Json = JSON.parse(push2.stdout);
      assert.equal(push2Json.results[0].action, 'skip');
      assert.equal(push2Json.results[0].version, 1);

      // 4. Pull to new project .agents/skills by --tag core (dry-run then real) using worker token
      const pullDry = await execNodeAsync(
        [
          SYNC_CLI,
          'pull',
          '--tag',
          'core',
          '--target',
          projectSkillsDir,
          '--dry-run',
          '--url',
          baseUrl,
          '--token',
          env.workerToken,
          '--json',
        ],
        { env: cleanEnv },
      );
      assert.equal(pullDry.status, 0);
      const pullDryJson = JSON.parse(pullDry.stdout);
      assert.ok(pullDryJson.results.some((r: any) => r.slug === 'cli-demo' && r.action === 'would-pull'));
      assert.equal(fs.existsSync(path.join(projectSkillsDir, 'cli-demo')), false);

      const pullProj = await execNodeAsync(
        [
          SYNC_CLI,
          'pull',
          '--tag',
          'core',
          '--target',
          projectSkillsDir,
          '--url',
          baseUrl,
          '--token',
          env.workerToken,
          '--json',
        ],
        { env: cleanEnv },
      );
      assert.equal(pullProj.status, 0);
      assert.equal(
        fs.readFileSync(path.join(projectSkillsDir, 'cli-demo', 'scripts', 'run.mjs'), 'utf8'),
        'console.log("ok");\n',
      );
      // Verify second pull skips (in-sync)
      const pullSkip = await execNodeAsync(
        [
          SYNC_CLI,
          'pull',
          'cli-demo',
          '--target',
          projectSkillsDir,
          '--url',
          baseUrl,
          '--token',
          env.workerToken,
          '--json',
        ],
        { env: cleanEnv },
      );
      assert.equal(pullSkip.status, 0);
      assert.equal(JSON.parse(pullSkip.stdout).results[0].action, 'skip');

      // 5. Machine B pulls cli-demo, edits it, pushes v2 -> Machine A edits locally and pushes -> 409 CONFLICT!
      const pullB = await execNodeAsync(
        [
          SYNC_CLI,
          'pull',
          'cli-demo',
          '--target',
          machineBDir,
          '--mcp-config',
          mcpCfgPath,
          '--json',
        ],
        { env: cleanEnv },
      );
      assert.equal(pullB.status, 0);

      fs.writeFileSync(
        path.join(machineBDir, 'cli-demo', 'SKILL.md'),
        '---\nname: CLI Demo\ndescription: Demo skill for 0-Token sync\n---\n# CLI Demo v2 from Machine B\n',
        'utf8',
      );
      // Remove scripts/run.mjs on Machine B so we also test stale file cleanup on pull!
      fs.unlinkSync(path.join(machineBDir, 'cli-demo', 'scripts', 'run.mjs'));
      const pushB = await execNodeAsync(
        [
          SYNC_CLI,
          'push',
          'cli-demo',
          '--dir',
          machineBDir,
          '-m',
          'v2 from machine B',
          '--mcp-config',
          mcpCfgPath,
          '--json',
        ],
        { env: cleanEnv },
      );
      assert.equal(pushB.status, 0);
      assert.equal(JSON.parse(pushB.stdout).results[0].version, 2);

      // Machine A edits locally (still at base_version=1) -> status shows diverged, push blocked by 409
      fs.writeFileSync(
        path.join(machineADir, 'cli-demo', 'SKILL.md'),
        '---\nname: CLI Demo\ndescription: Demo skill for 0-Token sync\n---\n# CLI Demo local edit A\n',
        'utf8',
      );
      const statusA = await execNodeAsync(
        [SYNC_CLI, 'status', '--dir', machineADir, '--mcp-config', mcpCfgPath, '--json'],
        { env: cleanEnv },
      );
      assert.equal(statusA.status, 0);
      const rowA = JSON.parse(statusA.stdout).skills.find((s: any) => s.slug === 'cli-demo');
      assert.equal(rowA.state, 'diverged');

      const pushConflict = await execNodeAsync(
        [SYNC_CLI, 'push', 'cli-demo', '--dir', machineADir, '--mcp-config', mcpCfgPath, '--json'],
        { env: cleanEnv },
      );
      assert.equal(pushConflict.status, 1);
      const pushConflictJson = JSON.parse(pushConflict.stdout);
      assert.equal(pushConflictJson.results[0].action, 'conflict');
      assert.equal(pushConflictJson.results[0].remote_version, 2);

      // 6. Local modification protection on pull: Machine A has unpushed local edit -> pull refuses overwrite
      const pullProtected = await execNodeAsync(
        [SYNC_CLI, 'pull', 'cli-demo', '--target', machineADir, '--mcp-config', mcpCfgPath, '--json'],
        { env: cleanEnv },
      );
      assert.equal(pullProtected.status, 1);
      assert.equal(JSON.parse(pullProtected.stdout).results[0].action, 'conflict');
      assert.match(
        fs.readFileSync(path.join(machineADir, 'cli-demo', 'SKILL.md'), 'utf8'),
        /local edit A/,
      );

      // Pull --force overwrites and cleans up removed scripts/run.mjs
      const pullForce = await execNodeAsync(
        [
          SYNC_CLI,
          'pull',
          'cli-demo',
          '--target',
          machineADir,
          '--force',
          '--mcp-config',
          mcpCfgPath,
          '--json',
        ],
        { env: cleanEnv },
      );
      assert.equal(pullForce.status, 0);
      assert.match(
        fs.readFileSync(path.join(machineADir, 'cli-demo', 'SKILL.md'), 'utf8'),
        /v2 from Machine B/,
      );
      assert.equal(fs.existsSync(path.join(machineADir, 'cli-demo', 'scripts', 'run.mjs')), false);

      // 7. Worker token cannot push (403)
      fs.writeFileSync(
        path.join(machineADir, 'cli-demo', 'SKILL.md'),
        '# Unauthorized worker edit\n',
        'utf8',
      );
      const workerPush = await execNodeAsync(
        [
          SYNC_CLI,
          'push',
          'cli-demo',
          '--dir',
          machineADir,
          '--url',
          baseUrl,
          '--token',
          env.workerToken,
          '--json',
        ],
        { env: cleanEnv },
      );
      assert.equal(workerPush.status, 1);
      assert.equal(JSON.parse(workerPush.stdout).results[0].status, 403);

      // 8. Cold-start bootstrap.mjs fetched from server, syntax-checked & executed to pull skills
      const bootResp = await fetch(`${baseUrl}/api/global-skills/bootstrap.mjs`);
      assert.equal(bootResp.status, 200);
      const bootScript = await bootResp.text();
      const bootFile = path.join(cliTmp, 'bootstrap.mjs');
      fs.writeFileSync(bootFile, bootScript, 'utf8');

      const bootCheck = await execNodeAsync(['--check', bootFile], { env: cleanEnv });
      assert.equal(bootCheck.status, 0, bootCheck.stderr);

      const bootRun = await execNodeAsync(
        [
          bootFile,
          '--url',
          baseUrl,
          '--token',
          env.workerToken,
          '--target',
          bootstrapDir,
          '--tag',
          'core',
          '--json',
        ],
        { env: cleanEnv },
      );
      assert.equal(bootRun.status, 0, `stderr: ${bootRun.stderr}\nstdout: ${bootRun.stdout}`);
      const bootJson = JSON.parse(bootRun.stdout);
      assert.equal(bootJson.ok, true);
      assert.ok(fs.existsSync(path.join(bootstrapDir, 'cli-demo', 'SKILL.md')));
      assert.ok(fs.existsSync(path.join(bootstrapDir, '.agentpm-skill-sync.json')));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(cliTmp, { recursive: true, force: true });
    }
  });
});
