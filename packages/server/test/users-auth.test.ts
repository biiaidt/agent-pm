import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { createApp, type AppInstance, type CreateAppOptions } from '../src/app.js';
import { generateRandomPassword, hashPassword, verifyPassword } from '../src/auth.js';

interface TestEnv {
  dir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  adminPassword: string;
}

function makeTempEnv(overrides: CreateAppOptions = {}): TestEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm1-test-'));
  const adminPassword = overrides.adminPassword ?? 'InitialAdmin#2026';
  const instance = createApp({
    dataDir: dir,
    adminPassword,
    silentBootstrap: true,
    webDistDir: path.join(dir, 'no-web-dist'),
    ...overrides,
  });

  const tokenFile = fs.readFileSync(path.join(dir, 'bootstrap-tokens.txt'), 'utf8');
  const extract = (label: string): string => {
    const match = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
    assert.ok(match, `Missing bootstrap token for ${label}`);
    return match[1];
  };

  return {
    dir,
    instance,
    adminToken: extract('ADMIN'),
    orchestratorToken: extract('ORCHESTRATOR'),
    workerToken: extract('WORKER'),
    adminPassword,
  };
}

function cleanupEnv(env: TestEnv): void {
  try {
    env.instance.close();
  } catch {
    // ignore if already closed
  }
  fs.rmSync(env.dir, { recursive: true, force: true });
}

async function reqJson(
  instance: AppInstance,
  urlPath: string,
  options: {
    method?: string;
    token?: string;
    cookie?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; headers: Headers; data: Record<string, any> }> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await instance.app.request(urlPath, {
    method: options.method ?? 'GET',
    headers,
    body,
  });
  const text = await res.text();
  let data: Record<string, any> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, any>;
    } catch {
      data = { raw: text };
    }
  }
  return { status: res.status, headers: res.headers, data };
}

function extractCookiePair(headers: Headers): string {
  const raw = headers.get('set-cookie') ?? '';
  assert.ok(raw.includes('apm_session='), `Expected apm_session cookie, got: ${raw}`);
  return raw.split(';')[0];
}

async function loginAs(
  instance: AppInstance,
  username: string,
  password: string,
  extraHeaders: Record<string, string> = {},
) {
  const res = await reqJson(instance, '/api/auth/login', {
    method: 'POST',
    headers: extraHeaders,
    body: { username, password },
  });
  return {
    ...res,
    cookie: res.status === 200 ? extractCookiePair(res.headers) : '',
  };
}

describe('APM-1 multi-user auth, user governance & public-net security', () => {
  it('AC-1: scrypt password hashing, bootstrap admin, persistent sessions across restart & additive migration', async () => {
    // 1) scrypt hashing unit checks
    const h1 = hashPassword('SecretPass!123');
    const h2 = hashPassword('SecretPass!123');
    assert.ok(h1.startsWith('scrypt$16384$8$1$'));
    assert.notEqual(h1, h2, 'Each hash must use a unique random salt');
    assert.ok(!h1.includes('SecretPass!123'));
    assert.equal(verifyPassword('SecretPass!123', h1), true);
    assert.equal(verifyPassword('WrongPass!123', h1), false);
    assert.equal(verifyPassword('SecretPass!123', 'plaintext-hash'), false);

    const rnd = generateRandomPassword(16);
    assert.equal(rnd.length, 16);

    // 2) Bootstrap admin user on empty DB + persistent session across restart
    const env = makeTempEnv({
      adminUsername: 'superadmin',
      adminDisplayName: '初始主管理员',
      adminPassword: 'BootPass#2026',
    });
    try {
      const userRows = env.instance.db
        .prepare('SELECT id, username, display_name, role, project_ids_json, password_hash, deleted_at FROM users')
        .all() as Array<Record<string, any>>;
      assert.equal(userRows.length, 1);
      assert.equal(userRows[0].username, 'superadmin');
      assert.equal(userRows[0].display_name, '初始主管理员');
      assert.equal(userRows[0].role, 'admin');
      assert.equal(userRows[0].project_ids_json, '[]');
      assert.ok(String(userRows[0].password_hash).startsWith('scrypt$'));
      assert.equal(userRows[0].deleted_at, null);

      const login = await loginAs(env.instance, 'superadmin', 'BootPass#2026');
      assert.equal(login.status, 200);
      assert.equal(login.data.username, 'superadmin');
      assert.equal(login.data.display_name, '初始主管理员');
      assert.equal(login.data.role, 'admin');

      // Session stored hashed in user_sessions table
      const sessionRows = env.instance.db
        .prepare('SELECT id, user_id, token_hash, revoked_at FROM user_sessions')
        .all() as Array<Record<string, any>>;
      assert.equal(sessionRows.length, 1);
      assert.equal(sessionRows[0].token_hash.length, 64);
      assert.ok(!login.cookie.includes(sessionRows[0].token_hash));

      // Simulate server restart with a DIFFERENT env ADMIN_PASSWORD:
      // existing admin password & persisted session MUST remain intact!
      env.instance.close();
      const restarted = createApp({
        dataDir: env.dir,
        adminUsername: 'superadmin',
        adminPassword: 'DifferentPasswordAfterUpgrade!',
        silentBootstrap: true,
        webDistDir: path.join(env.dir, 'no-web-dist'),
      });
      env.instance = restarted;

      const meAfterRestart = await reqJson(restarted, '/api/auth/me', {
        cookie: login.cookie,
      });
      assert.equal(meAfterRestart.status, 200);
      assert.equal(meAfterRestart.data.username, 'superadmin');
      assert.equal(meAfterRestart.data.role, 'admin');

      const userCount = restarted.db
        .prepare('SELECT COUNT(*) AS cnt FROM users')
        .get() as { cnt: number };
      assert.equal(Number(userCount.cnt), 1);
    } finally {
      cleanupEnv(env);
    }

    // 3) Smooth additive migration on a legacy DB lacking new columns
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-legacy-'));
    try {
      const legacyDbPath = path.join(legacyDir, 'agent-pm.sqlite');
      const rawDb = new DatabaseSync(legacyDbPath);
      rawDb.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          key_prefix TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          repos_json TEXT NOT NULL DEFAULT '[]',
          redlines_json TEXT NOT NULL DEFAULT '[]',
          max_concurrency INTEGER NOT NULL DEFAULT 1,
          default_lease_minutes INTEGER NOT NULL DEFAULT 30,
          max_retries INTEGER NOT NULL DEFAULT 2,
          next_task_seq INTEGER NOT NULL DEFAULT 2,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE tasks (
          id TEXT PRIMARY KEY,
          key TEXT NOT NULL UNIQUE,
          project_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          type TEXT NOT NULL DEFAULT 'feature',
          priority INTEGER NOT NULL DEFAULT 2,
          status TEXT NOT NULL DEFAULT 'ready',
          auto_dispatch INTEGER NOT NULL DEFAULT 1,
          human_verification TEXT NOT NULL DEFAULT 'none',
          human_feedback_note TEXT,
          acceptance_criteria_json TEXT NOT NULL DEFAULT '[]',
          required_capabilities_json TEXT NOT NULL DEFAULT '[]',
          target_repos_json TEXT NOT NULL DEFAULT '[]',
          blocked_by_json TEXT NOT NULL DEFAULT '[]',
          related_to_json TEXT NOT NULL DEFAULT '[]',
          active_run_id TEXT,
          retry_count INTEGER NOT NULL DEFAULT 0,
          max_retries INTEGER,
          blocked_reason TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT
        );
        CREATE TABLE events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id TEXT NOT NULL,
          task_id TEXT,
          task_key TEXT,
          run_id TEXT,
          actor_role TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        INSERT INTO projects (id, key_prefix, name, created_at, updated_at)
          VALUES ('legacy', 'LG', 'Legacy Project', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO tasks (id, key, project_id, seq, title, created_at, updated_at)
          VALUES ('t-legacy', 'LG-1', 'legacy', 1, 'Existing task', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      `);
      rawDb.close();

      const migrated = createApp({
        dataDir: legacyDir,
        adminPassword: 'LegacyUpgradePass#1',
        silentBootstrap: true,
        webDistDir: path.join(legacyDir, 'no-web-dist'),
      });
      try {
        const login = await loginAs(migrated, 'admin', 'LegacyUpgradePass#1');
        assert.equal(login.status, 200);
        const taskDetail = await reqJson(migrated, '/api/tasks/LG-1', { cookie: login.cookie });
        assert.equal(taskDetail.status, 200);
        assert.equal(taskDetail.data.task.title, 'Existing task');
        assert.equal(taskDetail.data.task.created_by_user_id, null);
        assert.equal(taskDetail.data.task.created_by_deleted, false);
      } finally {
        migrated.close();
      }
    } finally {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }
  });

  it('AC-2: admin user governance (create with manual/random password, project scope, edit, anti-lockout)', async () => {
    const env = makeTempEnv();
    try {
      const adminLogin = await loginAs(env.instance, 'admin', env.adminPassword);
      assert.equal(adminLogin.status, 200);
      const adminCookie = adminLogin.cookie;
      const adminUserId = adminLogin.data.user_id as string;

      // Create two projects
      assert.equal(
        (
          await reqJson(env.instance, '/api/projects', {
            method: 'POST',
            cookie: adminCookie,
            body: { id: 'proj-a', key_prefix: 'PA', name: 'Project A' },
          })
        ).status,
        201,
      );
      assert.equal(
        (
          await reqJson(env.instance, '/api/projects', {
            method: 'POST',
            cookie: adminCookie,
            body: { id: 'proj-b', key_prefix: 'PB', name: 'Project B' },
          })
        ).status,
        201,
      );

      // Create member with auto-generated password & default empty project_ids (all visible)
      const createAlice = await reqJson(env.instance, '/api/users', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          username: 'alice',
          display_name: '张小艾',
          role: 'member',
          generate_password: true,
        },
      });
      assert.equal(createAlice.status, 201);
      assert.equal(createAlice.data.user.username, 'alice');
      assert.equal(createAlice.data.user.display_name, '张小艾');
      assert.equal(createAlice.data.user.role, 'member');
      assert.deepEqual(createAlice.data.user.project_ids, []);
      assert.equal(typeof createAlice.data.generated_password, 'string');
      assert.ok(createAlice.data.generated_password.length >= 12);
      assert.equal(createAlice.data.user.password_hash, undefined);

      // Alice can log in with the generated password and sees both projects
      const aliceLogin = await loginAs(
        env.instance,
        'alice',
        createAlice.data.generated_password,
      );
      assert.equal(aliceLogin.status, 200);
      const aliceProjects = await reqJson(env.instance, '/api/projects', {
        cookie: aliceLogin.cookie,
      });
      assert.equal(aliceProjects.status, 200);
      assert.deepEqual(
        aliceProjects.data.projects.map((p: { id: string }) => p.id),
        ['proj-a', 'proj-b'],
      );

      // Duplicate username rejected (case-insensitive)
      const dup = await reqJson(env.instance, '/api/users', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          username: 'ALICE',
          display_name: 'Duplicate',
          role: 'member',
          password: 'Password123!',
        },
      });
      assert.equal(dup.status, 409);
      assert.equal(dup.data.error, 'USERNAME_EXISTS');

      // Unknown project_id rejected
      const badProj = await reqJson(env.instance, '/api/users', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          username: 'charlie',
          display_name: 'Charlie',
          role: 'member',
          project_ids: ['nonexistent-proj'],
          password: 'Password123!',
        },
      });
      assert.equal(badProj.status, 400);
      assert.equal(badProj.data.error, 'INVALID_PROJECT_ID');

      // Anti-lockout: cannot delete self
      const delSelf = await reqJson(env.instance, `/api/users/${adminUserId}`, {
        method: 'DELETE',
        cookie: adminCookie,
      });
      assert.equal(delSelf.status, 409);
      assert.equal(delSelf.data.error, 'CANNOT_DELETE_SELF');

      // Anti-lockout: cannot demote last active admin
      const demoteLast = await reqJson(env.instance, `/api/users/${adminUserId}`, {
        method: 'PATCH',
        cookie: adminCookie,
        body: { role: 'member' },
      });
      assert.equal(demoteLast.status, 409);
      assert.equal(demoteLast.data.error, 'LAST_ADMIN_PROTECTED');

      // Anti-lockout: even via admin Bearer token, cannot delete last active admin
      const delLastViaBearer = await reqJson(env.instance, `/api/users/${adminUserId}`, {
        method: 'DELETE',
        token: env.adminToken,
      });
      assert.equal(delLastViaBearer.status, 409);
      assert.equal(delLastViaBearer.data.error, 'LAST_ADMIN_PROTECTED');

      // Create second admin -> now demoting/deleting second admin succeeds, then original is protected again
      const createAdmin2 = await reqJson(env.instance, '/api/users', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          username: 'admin2',
          display_name: '副管理员',
          role: 'admin',
          password: 'Admin2Pass#123',
        },
      });
      assert.equal(createAdmin2.status, 201);
      const admin2Id = createAdmin2.data.user.id as string;

      const demoteAdmin2 = await reqJson(env.instance, `/api/users/${admin2Id}`, {
        method: 'PATCH',
        cookie: adminCookie,
        body: { role: 'member', project_ids: ['proj-a'] },
      });
      assert.equal(demoteAdmin2.status, 200);
      assert.equal(demoteAdmin2.data.user.role, 'member');
      assert.deepEqual(demoteAdmin2.data.user.project_ids, ['proj-a']);

      // Original admin still cannot be demoted now that admin2 is a member
      const demoteAgain = await reqJson(env.instance, `/api/users/${adminUserId}`, {
        method: 'PATCH',
        cookie: adminCookie,
        body: { role: 'member' },
      });
      assert.equal(demoteAgain.status, 409);
      assert.equal(demoteAgain.data.error, 'LAST_ADMIN_PROTECTED');
    } finally {
      cleanupEnv(env);
    }
  });

  it('AC-3: password reset & soft delete immediately revoke all sessions (401) and preserve submitter display_name', async () => {
    const env = makeTempEnv();
    try {
      const adminLogin = await loginAs(env.instance, 'admin', env.adminPassword);
      const adminCookie = adminLogin.cookie;

      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: adminCookie,
        body: { id: 'hist-proj', key_prefix: 'HP', name: 'History Project' },
      });

      // Create a second admin who will create a task so we can verify historical display_name after soft delete
      const createSub = await reqJson(env.instance, '/api/users', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          username: 'wang',
          display_name: '王测试',
          role: 'admin',
          password: 'WangPass#123',
        },
      });
      assert.equal(createSub.status, 201);
      const wangId = createSub.data.user.id as string;

      // Wang logs in on two devices (2 active sessions)
      const s1 = await loginAs(env.instance, 'wang', 'WangPass#123');
      const s2 = await loginAs(env.instance, 'wang', 'WangPass#123');
      assert.equal(s1.status, 200);
      assert.equal(s2.status, 200);

      // Wang creates a task -> records created_by_user_id & created_by_name
      const createdTask = await reqJson(env.instance, '/api/projects/hist-proj/tasks', {
        method: 'POST',
        cookie: s1.cookie,
        body: { title: '王测试提交的历史任务' },
      });
      assert.equal(createdTask.status, 201);
      assert.equal(createdTask.data.created_by_user_id, wangId);
      assert.equal(createdTask.data.created_by_name, '王测试');
      assert.equal(createdTask.data.created_by_deleted, false);

      // Admin resets Wang's password -> both s1 and s2 immediately return 401
      const resetRes = await reqJson(env.instance, `/api/users/${wangId}/reset-password`, {
        method: 'POST',
        cookie: adminCookie,
        body: { new_password: 'WangNewPass#456' },
      });
      assert.equal(resetRes.status, 200);
      assert.equal(resetRes.data.revoked_sessions, 2);

      assert.equal((await reqJson(env.instance, '/api/auth/me', { cookie: s1.cookie })).status, 401);
      assert.equal((await reqJson(env.instance, '/api/auth/me', { cookie: s2.cookie })).status, 401);
      assert.equal((await loginAs(env.instance, 'wang', 'WangPass#123')).status, 401);

      // Wang logs in with reset password -> succeeds
      const s3 = await loginAs(env.instance, 'wang', 'WangNewPass#456');
      assert.equal(s3.status, 200);
      assert.equal((await reqJson(env.instance, '/api/auth/me', { cookie: s3.cookie })).status, 200);

      // Admin soft-deletes Wang -> s3 immediately returns 401 & Wang cannot log in
      const delRes = await reqJson(env.instance, `/api/users/${wangId}`, {
        method: 'DELETE',
        cookie: adminCookie,
      });
      assert.equal(delRes.status, 200);
      assert.equal(delRes.data.revoked_sessions, 1);
      assert.ok(delRes.data.user.deleted_at);

      assert.equal((await reqJson(env.instance, '/api/auth/me', { cookie: s3.cookie })).status, 401);
      assert.equal((await loginAs(env.instance, 'wang', 'WangNewPass#456')).status, 401);

      // Historical task & event timeline retain submitter display_name with deleted indicator
      const detail = await reqJson(env.instance, '/api/tasks/HP-1', { cookie: adminCookie });
      assert.equal(detail.status, 200);
      assert.equal(detail.data.task.created_by_user_id, wangId);
      assert.equal(detail.data.task.created_by_name, '王测试');
      assert.equal(detail.data.task.created_by_deleted, true);

      const createdEvent = detail.data.events.find(
        (e: { event_type: string }) => e.event_type === 'task_created',
      );
      assert.ok(createdEvent);
      assert.equal(createdEvent.actor_name, '王测试');
      assert.equal(createdEvent.actor_user_id, wangId);
      assert.equal(createdEvent.actor_deleted, true);

      // Soft-deleted user row still exists in SQLite
      const dbUser = env.instance.db
        .prepare('SELECT id, display_name, deleted_at FROM users WHERE id = ?')
        .get(wangId) as Record<string, any> | undefined;
      assert.ok(dbUser);
      assert.equal(dbUser.display_name, '王测试');
      assert.ok(dbUser.deleted_at);
    } finally {
      cleanupEnv(env);
    }
  });

  it('AC-4: member project scope isolation, strict 403 RBAC matrix & self change-password revoking old sessions', async () => {
    const env = makeTempEnv();
    try {
      const adminLogin = await loginAs(env.instance, 'admin', env.adminPassword);
      const adminCookie = adminLogin.cookie;

      // Setup proj-a (allowed) and proj-b (forbidden) with tasks
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: adminCookie,
        body: { id: 'proj-a', key_prefix: 'PA', name: 'Allowed Project' },
      });
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: adminCookie,
        body: { id: 'proj-b', key_prefix: 'PB', name: 'Secret Project' },
      });
      await reqJson(env.instance, '/api/projects/proj-a/tasks', {
        method: 'POST',
        cookie: adminCookie,
        body: { title: 'Task in A' },
      });
      await reqJson(env.instance, '/api/projects/proj-b/tasks', {
        method: 'POST',
        cookie: adminCookie,
        body: { title: 'Task in B' },
      });

      // Create member scoped strictly to proj-a
      const createMem = await reqJson(env.instance, '/api/users', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          username: 'bob',
          display_name: '普通成员小博',
          role: 'member',
          project_ids: ['proj-a'],
          password: 'BobInitPass#1',
        },
      });
      assert.equal(createMem.status, 201);
      const bobId = createMem.data.user.id as string;

      // Bob logs in on two sessions
      const bobS1 = await loginAs(env.instance, 'bob', 'BobInitPass#1');
      const bobS2 = await loginAs(env.instance, 'bob', 'BobInitPass#1');
      assert.equal(bobS1.status, 200);
      assert.equal(bobS2.status, 200);

      // Project visibility scoping
      const projs = await reqJson(env.instance, '/api/projects', { cookie: bobS1.cookie });
      assert.equal(projs.status, 200);
      assert.deepEqual(
        projs.data.projects.map((p: { id: string }) => p.id),
        ['proj-a'],
      );

      // Allowed read on proj-a
      assert.equal(
        (await reqJson(env.instance, '/api/projects/proj-a', { cookie: bobS1.cookie })).status,
        200,
      );
      assert.equal(
        (await reqJson(env.instance, '/api/projects/proj-a/snapshot', { cookie: bobS1.cookie })).status,
        200,
      );
      assert.equal(
        (await reqJson(env.instance, '/api/projects/proj-a/tasks', { cookie: bobS1.cookie })).status,
        200,
      );
      assert.equal(
        (await reqJson(env.instance, '/api/tasks/PA-1', { cookie: bobS1.cookie })).status,
        200,
      );

      // Forbidden access to unauthorized proj-b -> 403
      assert.equal(
        (await reqJson(env.instance, '/api/projects/proj-b', { cookie: bobS1.cookie })).status,
        403,
      );
      assert.equal(
        (await reqJson(env.instance, '/api/projects/proj-b/snapshot', { cookie: bobS1.cookie })).status,
        403,
      );
      assert.equal(
        (await reqJson(env.instance, '/api/projects/proj-b/tasks', { cookie: bobS1.cookie })).status,
        403,
      );
      assert.equal(
        (await reqJson(env.instance, '/api/tasks/PB-1', { cookie: bobS1.cookie })).status,
        403,
      );

      // Forbidden management, mutation & human feedback endpoints -> 403
      assert.equal(
        (await reqJson(env.instance, '/api/users', { cookie: bobS1.cookie })).status,
        403,
      );
      assert.equal(
        (
          await reqJson(env.instance, '/api/users', {
            method: 'POST',
            cookie: bobS1.cookie,
            body: { username: 'hacker', display_name: 'H', role: 'admin', password: 'Password1!' },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await reqJson(env.instance, `/api/users/${bobId}/reset-password`, {
            method: 'POST',
            cookie: bobS1.cookie,
            body: { new_password: 'Password2!' },
          })
        ).status,
        403,
      );
      assert.equal(
        (await reqJson(env.instance, '/api/tokens', { cookie: bobS1.cookie })).status,
        403,
      );
      assert.equal(
        (
          await reqJson(env.instance, '/api/projects', {
            method: 'POST',
            cookie: bobS1.cookie,
            body: { id: 'proj-c', key_prefix: 'PC', name: 'No' },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await reqJson(env.instance, '/api/projects/proj-a', {
            method: 'PATCH',
            cookie: bobS1.cookie,
            body: { name: 'Hacked' },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await reqJson(env.instance, '/api/projects/proj-a/tasks', {
            method: 'POST',
            cookie: bobS1.cookie,
            body: { title: 'Nope' },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await reqJson(env.instance, '/api/tasks/PA-1', {
            method: 'PATCH',
            cookie: bobS1.cookie,
            body: { status: 'canceled' },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await reqJson(env.instance, '/api/tasks/PA-1/feedback', {
            method: 'POST',
            cookie: bobS1.cookie,
            body: { action: 'verified' },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await reqJson(env.instance, '/api/tasks/PA-1/claim', {
            method: 'POST',
            cookie: bobS1.cookie,
            body: { host: 'mac', agent_name: 'bob', conversation_id: 'c1' },
          })
        ).status,
        403,
      );

      // Member self password change: wrong current password -> 400
      const badPwd = await reqJson(env.instance, '/api/auth/change-password', {
        method: 'POST',
        cookie: bobS1.cookie,
        body: { current_password: 'WrongCurrentPassword', new_password: 'BobNewPass#2' },
      });
      assert.equal(badPwd.status, 400);
      assert.equal(badPwd.data.error, 'INVALID_CURRENT_PASSWORD');

      // Correct current password -> 200, revokes BOTH old sessions, rotates to new cookie
      const okPwd = await reqJson(env.instance, '/api/auth/change-password', {
        method: 'POST',
        cookie: bobS1.cookie,
        body: { current_password: 'BobInitPass#1', new_password: 'BobNewPass#2' },
      });
      assert.equal(okPwd.status, 200);
      assert.equal(okPwd.data.revoked_sessions, 2);
      const bobRotatedCookie = extractCookiePair(okPwd.headers);
      assert.notEqual(bobRotatedCookie, bobS1.cookie);

      // Old cookies immediately return 401
      assert.equal((await reqJson(env.instance, '/api/auth/me', { cookie: bobS1.cookie })).status, 401);
      assert.equal((await reqJson(env.instance, '/api/auth/me', { cookie: bobS2.cookie })).status, 401);
      // Rotated cookie works
      assert.equal(
        (await reqJson(env.instance, '/api/auth/me', { cookie: bobRotatedCookie })).status,
        200,
      );
      // Old password rejected, new password accepted
      assert.equal((await loginAs(env.instance, 'bob', 'BobInitPass#1')).status, 401);
      assert.equal((await loginAs(env.instance, 'bob', 'BobNewPass#2')).status, 200);
    } finally {
      cleanupEnv(env);
    }
  });

  it('AC-5: login rate limiting (account + IP), cookie security flags under proxy/HTTPS & Bearer/MCP compatibility', async () => {
    const env = makeTempEnv({
      loginRateLimitWindowMs: 60_000,
      loginRateLimitMaxPerAccount: 3,
      loginRateLimitMaxPerIp: 5,
    });
    try {
      // 1) Cookie security flags under HTTP vs X-Forwarded-Proto: https
      const httpLogin = await loginAs(env.instance, 'admin', env.adminPassword, {
        'X-Forwarded-For': '198.51.100.10',
      });
      assert.equal(httpLogin.status, 200);
      const httpSetCookie = (httpLogin.headers.get('set-cookie') ?? '').toLowerCase();
      assert.ok(httpSetCookie.includes('httponly'));
      assert.ok(httpSetCookie.includes('samesite=lax'));
      assert.ok(!httpSetCookie.includes('; secure'));

      const httpsProxyLogin = await loginAs(env.instance, 'admin', env.adminPassword, {
        'X-Forwarded-For': '198.51.100.11',
        'X-Forwarded-Proto': 'https',
      });
      assert.equal(httpsProxyLogin.status, 200);
      const httpsSetCookie = (httpsProxyLogin.headers.get('set-cookie') ?? '').toLowerCase();
      assert.ok(httpsSetCookie.includes('httponly'));
      assert.ok(httpsSetCookie.includes('samesite=lax'));
      assert.ok(httpsSetCookie.includes('secure'));

      // 2) Account-dimension rate limit (across different IPs)
      for (let i = 1; i <= 3; i++) {
        const res = await loginAs(env.instance, 'victim-acct', 'wrong', {
          'X-Forwarded-For': `198.51.100.${20 + i}`,
        });
        assert.equal(res.status, 401);
      }
      const acctBlocked = await loginAs(env.instance, 'victim-acct', 'wrong', {
        'X-Forwarded-For': '198.51.100.99',
      });
      assert.equal(acctBlocked.status, 429);
      assert.equal(acctBlocked.data.error, 'TOO_MANY_ATTEMPTS');
      assert.equal(acctBlocked.data.dimension, 'account');
      assert.ok(Number(acctBlocked.headers.get('retry-after')) >= 1);

      // 3) IP-dimension rate limit (single IP trying different usernames)
      const attackerIp = '203.0.113.77';
      for (let i = 1; i <= 5; i++) {
        const res = await loginAs(env.instance, `spray-user-${i}`, 'wrong', {
          'X-Forwarded-For': attackerIp,
        });
        assert.equal(res.status, 401);
      }
      const ipBlocked = await loginAs(env.instance, 'admin', env.adminPassword, {
        'X-Forwarded-For': attackerIp,
      });
      assert.equal(ipBlocked.status, 429);
      assert.equal(ipBlocked.data.error, 'TOO_MANY_ATTEMPTS');
      assert.equal(ipBlocked.data.dimension, 'ip');
      assert.ok(Number(ipBlocked.headers.get('retry-after')) >= 1);

      // 4) Bearer token & /mcp backward compatibility (and cookie rejected on /mcp)
      const mcpWithCookie = await env.instance.app.request('/mcp', {
        method: 'POST',
        headers: {
          Cookie: httpLogin.cookie,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'list_projects', arguments: {} },
        }),
      });
      assert.equal(mcpWithCookie.status, 401);

      const mcpWithBearer = await env.instance.app.request('/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.orchestratorToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'list_projects', arguments: {} },
        }),
      });
      assert.equal(mcpWithBearer.status, 200);
      const mcpJson = (await mcpWithBearer.json()) as { result: { content: Array<{ text: string }> } };
      const parsed = JSON.parse(mcpJson.result.content[0].text) as { projects: unknown[] };
      assert.ok(Array.isArray(parsed.projects));
    } finally {
      cleanupEnv(env);
    }
  });
});
