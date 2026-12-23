import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Repo root resolved relative to this file so paths remain valid whether run
 * from `packages/server/src` (tsx) or `packages/server/dist` (node).
 */
export const REPO_ROOT = path.resolve(__dirname, '../../..');

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  artifactsDir: string;
  adminUsername: string;
  adminDisplayName: string;
  adminPassword: string;
  cookieSecure: boolean;
  trustProxy: boolean;
  loginRateLimitWindowMs: number;
  loginRateLimitMaxPerAccount: number;
  loginRateLimitMaxPerIp: number;
  webDistDir: string;
  staleSweepIntervalMs: number;
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > max) {
    return fallback;
  }
  return parsed;
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return fallback;
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const dataDirRaw = overrides.dataDir ?? process.env.DATA_DIR ?? './data';
  const dataDir = path.isAbsolute(dataDirRaw)
    ? dataDirRaw
    : path.resolve(REPO_ROOT, dataDirRaw);

  const webDistRaw =
    overrides.webDistDir ?? process.env.WEB_DIST_DIR ?? 'packages/web/dist';
  const webDistDir = path.isAbsolute(webDistRaw)
    ? webDistRaw
    : path.resolve(REPO_ROOT, webDistRaw);

  return {
    host: overrides.host ?? process.env.HOST ?? '0.0.0.0',
    port: overrides.port ?? parsePositiveInt(process.env.PORT, 3200, 65535),
    dataDir,
    dbPath: overrides.dbPath ?? path.join(dataDir, 'agent-pm.sqlite'),
    artifactsDir: overrides.artifactsDir ?? path.join(dataDir, 'artifacts'),
    adminUsername:
      (overrides.adminUsername ?? process.env.ADMIN_USERNAME ?? 'admin').trim().toLowerCase() ||
      'admin',
    adminDisplayName:
      (overrides.adminDisplayName ?? process.env.ADMIN_DISPLAY_NAME ?? '管理员').trim() || '管理员',
    adminPassword: overrides.adminPassword ?? process.env.ADMIN_PASSWORD ?? 'agent-pm-dev',
    cookieSecure: overrides.cookieSecure ?? parseBool(process.env.COOKIE_SECURE, false),
    trustProxy: overrides.trustProxy ?? parseBool(process.env.TRUST_PROXY, true),
    loginRateLimitWindowMs:
      overrides.loginRateLimitWindowMs ??
      parsePositiveInt(process.env.LOGIN_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
    loginRateLimitMaxPerAccount:
      overrides.loginRateLimitMaxPerAccount ??
      parsePositiveInt(process.env.LOGIN_RATE_LIMIT_MAX_PER_ACCOUNT, 5),
    loginRateLimitMaxPerIp:
      overrides.loginRateLimitMaxPerIp ??
      parsePositiveInt(process.env.LOGIN_RATE_LIMIT_MAX_PER_IP, 15),
    webDistDir,
    staleSweepIntervalMs: overrides.staleSweepIntervalMs ?? 60_000,
  };
}
