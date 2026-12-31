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
  humanWebhookUrl: string | null;
  humanWebhookToken: string | null;
  humanWebhookHeaders: Record<string, string>;
  humanWebhookTimeoutMs: number;
  humanWebhookDedupeWindowMs: number;
  transcriptDirs: string[];
  agyDataDir: string | null;
  codexHomeDir: string | null;
  includeDefaultTranscriptDirs: boolean;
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

function parseNonNegativeInt(
  raw: string | undefined,
  fallback: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > max) {
    return fallback;
  }
  return parsed;
}

function parseWebhookUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return trimmed;
    }
  } catch {
    // Ignore invalid URL in env so server still boots safely
  }
  return null;
}

function parseWebhookHeadersJson(raw: string | undefined): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const key = k.trim();
      if (!key || v === null || v === undefined) continue;
      result[key] = String(v);
    }
    return result;
  } catch {
    return {};
  }
}

function parsePathList(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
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
    humanWebhookUrl:
      overrides.humanWebhookUrl !== undefined
        ? parseWebhookUrl(overrides.humanWebhookUrl)
        : parseWebhookUrl(process.env.AGENTPM_HUMAN_WEBHOOK_URL),
    humanWebhookToken:
      overrides.humanWebhookToken !== undefined
        ? overrides.humanWebhookToken?.trim() || null
        : process.env.AGENTPM_HUMAN_WEBHOOK_TOKEN?.trim() || null,
    humanWebhookHeaders:
      overrides.humanWebhookHeaders !== undefined
        ? overrides.humanWebhookHeaders
        : parseWebhookHeadersJson(process.env.AGENTPM_HUMAN_WEBHOOK_HEADERS_JSON),
    humanWebhookTimeoutMs: Math.min(
      5000,
      Math.max(
        100,
        overrides.humanWebhookTimeoutMs ??
          parsePositiveInt(process.env.AGENTPM_HUMAN_WEBHOOK_TIMEOUT_MS, 4500, 5000),
      ),
    ),
    humanWebhookDedupeWindowMs: Math.min(
      60_000,
      Math.max(
        0,
        overrides.humanWebhookDedupeWindowMs ??
          parseNonNegativeInt(process.env.AGENTPM_HUMAN_WEBHOOK_DEDUPE_WINDOW_MS, 5000, 60_000),
      ),
    ),
    transcriptDirs:
      overrides.transcriptDirs !== undefined
        ? [...overrides.transcriptDirs]
        : parsePathList(process.env.AGENT_PM_TRANSCRIPT_DIRS),
    agyDataDir:
      overrides.agyDataDir !== undefined
        ? overrides.agyDataDir?.trim() || null
        : process.env.AGENT_PM_AGY_DATA_DIR?.trim() || null,
    codexHomeDir:
      overrides.codexHomeDir !== undefined
        ? overrides.codexHomeDir?.trim() || null
        : process.env.CODEX_HOME?.trim() || null,
    includeDefaultTranscriptDirs:
      overrides.includeDefaultTranscriptDirs ??
      parseBool(process.env.AGENT_PM_INCLUDE_DEFAULT_TRANSCRIPT_DIRS, true),
  };
}
