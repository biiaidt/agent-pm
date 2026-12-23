import crypto from 'node:crypto';
import type { ActorRole, Role, UserRole } from '@agent-pm/shared';
import { type Db, hashToken, parseJson, withImmediateTransaction } from './db.js';
import { HttpError } from './errors.js';

export const SESSION_COOKIE_NAME = 'apm_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const DUMMY_PASSWORD_HASH = hashPassword('dummy-timing-constant-password');

export interface AuthActor {
  kind: 'bearer' | 'cookie';
  token_id: string | null;
  session_id: string | null;
  user_id: string | null;
  username: string | null;
  display_name: string | null;
  name: string;
  role: ActorRole;
  /** Effective project scope: `['*']` means all projects visible. */
  project_ids: string[];
  /** Raw user project_ids (`[]` means all projects visible); null for bearer tokens. */
  user_project_ids: string[] | null;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function verifyPassword(candidate: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }
  const N = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  if (
    !Number.isFinite(N) ||
    !Number.isFinite(r) ||
    !Number.isFinite(p) ||
    N < 1024 ||
    r < 1 ||
    p < 1
  ) {
    return false;
  }
  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(parts[4], 'hex');
    expected = Buffer.from(parts[5], 'hex');
  } catch {
    return false;
  }
  if (salt.length < 8 || expected.length < 16) {
    return false;
  }
  try {
    const derived = crypto.scryptSync(candidate, salt, expected.length, { N, r, p });
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Constant-time dummy verification executed when a username does not exist,
 * mitigating timing-based username enumeration.
 */
export function verifyPasswordDummy(candidate: string): void {
  verifyPassword(candidate, DUMMY_PASSWORD_HASH);
}

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '!@#$%^&*+-=';
const ALL_CHARS = UPPER + LOWER + DIGITS + SYMBOLS;

function pickRandomChar(charset: string): string {
  const idx = crypto.randomInt(0, charset.length);
  return charset[idx];
}

export function generateRandomPassword(length = 16): string {
  const targetLen = Math.max(12, Math.min(length, 64));
  const chars: string[] = [
    pickRandomChar(UPPER),
    pickRandomChar(LOWER),
    pickRandomChar(DIGITS),
    pickRandomChar(SYMBOLS),
  ];
  while (chars.length < targetLen) {
    chars.push(pickRandomChar(ALL_CHARS));
  }
  // Fisher-Yates shuffle using crypto.randomInt
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function createSession(
  db: Db,
  userId: string,
  options: {
    ttlMs?: number;
    ipAddress?: string | null;
    userAgent?: string | null;
    nowIso?: string;
  } = {},
): { sessionId: string; rawToken: string; expiresAt: string } {
  const ttlMs = options.ttlMs ?? SESSION_TTL_MS;
  const now = options.nowIso ?? new Date().toISOString();
  const expiresAt = new Date(Date.parse(now) + ttlMs).toISOString();
  const sessionId = crypto.randomUUID();
  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);

  db.prepare(
    `INSERT INTO user_sessions
      (id, user_id, token_hash, created_at, expires_at, last_seen_at, revoked_at, ip_address, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  ).run(
    sessionId,
    userId,
    tokenHash,
    now,
    expiresAt,
    now,
    options.ipAddress ?? null,
    options.userAgent ? options.userAgent.slice(0, 300) : null,
  );

  return { sessionId, rawToken, expiresAt };
}

export function authenticateSession(db: Db, rawToken: string | undefined): AuthActor | null {
  if (!rawToken || rawToken.length < 16) return null;
  const digest = hashToken(rawToken);

  const row = db
    .prepare(
      `SELECT
         s.id AS session_id,
         s.token_hash AS token_hash,
         s.expires_at AS expires_at,
         s.last_seen_at AS last_seen_at,
         s.revoked_at AS revoked_at,
         u.id AS user_id,
         u.username AS username,
         u.display_name AS display_name,
         u.role AS role,
         u.project_ids_json AS project_ids_json,
         u.deleted_at AS deleted_at
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(digest) as
    | {
        session_id: string;
        token_hash: string;
        expires_at: string;
        last_seen_at: string;
        revoked_at: string | null;
        user_id: string;
        username: string;
        display_name: string;
        role: UserRole;
        project_ids_json: string;
        deleted_at: string | null;
      }
    | undefined;

  if (!row) return null;

  const a = Buffer.from(digest, 'hex');
  const b = Buffer.from(row.token_hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  if (row.revoked_at !== null) return null;
  if (row.deleted_at !== null) return null;

  const nowMs = Date.now();
  if (!Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= nowMs) {
    return null;
  }

  // Throttle last_seen_at write to once per 60s
  if (nowMs - Date.parse(row.last_seen_at) >= 60_000) {
    db.prepare('UPDATE user_sessions SET last_seen_at = ? WHERE id = ?').run(
      new Date(nowMs).toISOString(),
      row.session_id,
    );
  }

  const rawProjectIds = parseJson<string[]>(row.project_ids_json, []);
  const effectiveProjectIds = rawProjectIds.length === 0 ? ['*'] : rawProjectIds;

  return {
    kind: 'cookie',
    token_id: null,
    session_id: row.session_id,
    user_id: row.user_id,
    username: row.username,
    display_name: row.display_name,
    name: row.display_name,
    role: row.role,
    project_ids: effectiveProjectIds,
    user_project_ids: rawProjectIds,
  };
}

export function revokeSessionByRawToken(db: Db, rawToken: string | undefined): boolean {
  if (!rawToken) return false;
  const digest = hashToken(rawToken);
  const now = new Date().toISOString();
  const res = db
    .prepare(
      'UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE token_hash = ? AND revoked_at IS NULL',
    )
    .run(now, digest);
  return Number(res.changes) > 0;
}

export function revokeAllUserSessions(db: Db, userId: string, nowIso?: string): number {
  const now = nowIso ?? new Date().toISOString();
  const res = db
    .prepare(
      'UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
    )
    .run(now, userId);
  return Number(res.changes);
}

export interface BootstrappedAdminResult {
  created: boolean;
  user_id?: string;
  username?: string;
}

export function bootstrapDefaultAdminUser(
  db: Db,
  options: {
    username: string;
    displayName: string;
    password: string;
    silent?: boolean;
  },
): BootstrappedAdminResult {
  let result: BootstrappedAdminResult = { created: false };

  withImmediateTransaction(db, () => {
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as
      | { cnt: number }
      | undefined;
    if (row && Number(row.cnt) > 0) {
      return;
    }

    const id = crypto.randomUUID();
    const username = options.username.trim().toLowerCase() || 'admin';
    const displayName = options.displayName.trim() || '管理员';
    const passwordHash = hashPassword(options.password);
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO users
        (id, username, display_name, role, project_ids_json, password_hash, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, 'admin', '[]', ?, ?, ?, NULL)`,
    ).run(id, username, displayName, passwordHash, now, now);

    result = { created: true, user_id: id, username };
  });

  if (result.created && !options.silent) {
    console.log(
      `[agent-pm] Bootstrapped initial admin user "${result.username}" (from ADMIN_USERNAME/ADMIN_PASSWORD config).`,
    );
  }

  return result;
}

export function authenticateBearer(db: Db, authHeader: string | undefined): AuthActor | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return null;
  const rawToken = match[1].trim();
  if (!rawToken) return null;

  const digest = hashToken(rawToken);
  const row = db
    .prepare(
      `SELECT id, name, role, project_ids_json, token_hash
       FROM api_tokens
       WHERE token_hash = ? AND revoked_at IS NULL`,
    )
    .get(digest) as
    | {
        id: string;
        name: string;
        role: Role;
        project_ids_json: string;
        token_hash: string;
      }
    | undefined;

  if (!row) return null;

  const a = Buffer.from(digest, 'hex');
  const b = Buffer.from(row.token_hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  const now = new Date().toISOString();
  db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(now, row.id);

  return {
    kind: 'bearer',
    token_id: row.id,
    session_id: null,
    user_id: null,
    username: null,
    display_name: null,
    name: row.name,
    role: row.role,
    project_ids: parseJson<string[]>(row.project_ids_json, ['*']),
    user_project_ids: null,
  };
}

export function assertRole(
  actor: AuthActor,
  allowed: readonly ActorRole[],
  message?: string,
): void {
  if (!allowed.includes(actor.role)) {
    throw new HttpError(
      403,
      'FORBIDDEN',
      message ?? `Role "${actor.role}" is not permitted for this action`,
    );
  }
}

export function hasProjectAccess(actor: AuthActor, projectId: string): boolean {
  return actor.project_ids.includes('*') || actor.project_ids.includes(projectId);
}

export function assertProjectAccess(actor: AuthActor, projectId: string): void {
  if (!hasProjectAccess(actor, projectId)) {
    throw new HttpError(
      403,
      'PROJECT_SCOPE_DENIED',
      `Actor is not authorized to access project "${projectId}"`,
    );
  }
}

// --- Brute-Force Login Rate Limiter (IP + Account dimensions) ---

export interface LoginRateLimiterOptions {
  windowMs: number;
  maxPerAccount: number;
  maxPerIp: number;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  retryAfterSeconds: number;
  dimension?: 'account' | 'ip';
}

export class LoginRateLimiter {
  private readonly windowMs: number;
  private readonly maxPerAccount: number;
  private readonly maxPerIp: number;
  private readonly ipAttempts = new Map<string, number[]>();
  private readonly accountAttempts = new Map<string, number[]>();

  constructor(options: LoginRateLimiterOptions) {
    this.windowMs = options.windowMs;
    this.maxPerAccount = options.maxPerAccount;
    this.maxPerIp = options.maxPerIp;
  }

  private prune(bucket: Map<string, number[]>, key: string, now: number): number[] {
    const cutoff = now - this.windowMs;
    const entries = bucket.get(key);
    if (!entries) return [];
    const active = entries.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      bucket.delete(key);
    } else if (active.length !== entries.length) {
      bucket.set(key, active);
    }
    return active;
  }

  private gcIfNeeded(now: number): void {
    if (this.ipAttempts.size + this.accountAttempts.size < 500) return;
    const cutoff = now - this.windowMs;
    for (const [k, v] of this.ipAttempts) {
      const kept = v.filter((ts) => ts > cutoff);
      if (kept.length === 0) this.ipAttempts.delete(k);
      else this.ipAttempts.set(k, kept);
    }
    for (const [k, v] of this.accountAttempts) {
      const kept = v.filter((ts) => ts > cutoff);
      if (kept.length === 0) this.accountAttempts.delete(k);
      else this.accountAttempts.set(k, kept);
    }
  }

  check(ip: string, username: string, now = Date.now()): RateLimitCheckResult {
    const normIp = ip.trim() || 'unknown';
    const normUser = username.trim().toLowerCase();

    const acctList = this.prune(this.accountAttempts, normUser, now);
    if (acctList.length >= this.maxPerAccount) {
      const oldest = acctList[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSeconds, dimension: 'account' };
    }

    const ipList = this.prune(this.ipAttempts, normIp, now);
    if (ipList.length >= this.maxPerIp) {
      const oldest = ipList[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSeconds, dimension: 'ip' };
    }

    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordFailure(ip: string, username: string, now = Date.now()): void {
    this.gcIfNeeded(now);
    const normIp = ip.trim() || 'unknown';
    const normUser = username.trim().toLowerCase();

    const ipList = this.prune(this.ipAttempts, normIp, now);
    ipList.push(now);
    this.ipAttempts.set(normIp, ipList);

    if (normUser) {
      const acctList = this.prune(this.accountAttempts, normUser, now);
      acctList.push(now);
      this.accountAttempts.set(normUser, acctList);
    }
  }

  recordSuccess(username: string): void {
    const normUser = username.trim().toLowerCase();
    if (normUser) {
      this.accountAttempts.delete(normUser);
    }
  }
}
