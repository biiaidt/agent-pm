import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Role } from '@agent-pm/shared';
import { type Db, hashToken, parseJson } from './db.js';
import { HttpError } from './errors.js';

export const SESSION_COOKIE_NAME = 'apm_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface AuthActor {
  kind: 'bearer' | 'cookie';
  token_id: string | null;
  name: string;
  role: Role;
  project_ids: string[];
}

interface SessionPayload {
  role: 'admin';
  name: 'web-admin';
  project_ids: ['*'];
  exp: number;
}

export function loadOrCreateSessionSecret(dataDir: string): Buffer {
  fs.mkdirSync(dataDir, { recursive: true });
  const secretPath = path.join(dataDir, '.session-secret');
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 32) {
      return Buffer.from(existing, 'utf8');
    }
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretPath, `${secret}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(secretPath, 0o600);
  } catch {
    // Best-effort on non-POSIX filesystems.
  }
  return Buffer.from(secret, 'utf8');
}

export function verifyAdminPassword(candidate: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function signSessionCookie(secret: Buffer, ttlMs = SESSION_TTL_MS): string {
  const payload: SessionPayload = {
    role: 'admin',
    name: 'web-admin',
    project_ids: ['*'],
    exp: Date.now() + ttlMs,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(encodedPayload, 'utf8')
    .digest('base64url');
  return `${encodedPayload}.${sig}`;
}

export function verifySessionCookie(token: string, secret: Buffer): AuthActor | null {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const encodedPayload = token.slice(0, dotIdx);
  const sigPart = token.slice(dotIdx + 1);
  if (!encodedPayload || !sigPart || sigPart.includes('.')) return null;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encodedPayload, 'utf8')
    .digest();
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigPart, 'base64url');
  } catch {
    return null;
  }
  if (actualSig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(actualSig, expectedSig)) return null;

  let parsed: Partial<SessionPayload>;
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as Partial<SessionPayload>;
  } catch {
    return null;
  }
  if (
    parsed.role !== 'admin' ||
    typeof parsed.exp !== 'number' ||
    !Number.isFinite(parsed.exp) ||
    parsed.exp <= Date.now()
  ) {
    return null;
  }

  return {
    kind: 'cookie',
    token_id: null,
    name: 'web-admin',
    role: 'admin',
    project_ids: ['*'],
  };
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
    name: row.name,
    role: row.role,
    project_ids: parseJson<string[]>(row.project_ids_json, ['*']),
  };
}

export function assertRole(actor: AuthActor, allowed: readonly Role[], message?: string): void {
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
      `Token is not scoped to project "${projectId}"`,
    );
  }
}
