import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_MEASUREMENT_TOLERANCE_FRACTION,
  compareMeasurement,
  parseMeasurementOutput,
  redactBody,
  type MeasurementCheckDTO,
  type MeasurementClaim,
  type MeasurementSpec,
} from '@agent-pm/shared';

export const DEFAULT_MEASUREMENT_TIMEOUT_MS = 30_000;
export const MAX_MEASUREMENT_BUFFER_BYTES = 2 * 1024 * 1024;

/**
 * Minimal environment allowlist for sandboxed measurement re-check commands.
 * Host credentials, tokens, SSH sockets, cloud keys, and user dotfiles are never inherited.
 */
export const MEASUREMENT_ENV_ALLOWLIST = [
  'PATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TERM',
] as const;

export function buildMeasurementEnv(
  sandboxHome: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of MEASUREMENT_ENV_ALLOWLIST) {
    const value = baseEnv[key];
    if (typeof value === 'string' && value.length > 0) {
      env[key] = value;
    }
  }
  if (!env.PATH) {
    env.PATH = '/usr/local/bin:/usr/bin:/bin';
  }
  if (!env.LANG) {
    env.LANG = 'C.UTF-8';
  }
  if (!env.TZ) {
    env.TZ = 'UTC';
  }
  if (!env.TERM) {
    env.TERM = 'dumb';
  }

  // Isolate HOME and temp/XDG roots to the ephemeral per-command sandbox directory.
  env.HOME = sandboxHome;
  env.TMPDIR = sandboxHome;
  env.XDG_CONFIG_HOME = path.join(sandboxHome, '.config');
  env.XDG_CACHE_HOME = path.join(sandboxHome, '.cache');
  env.XDG_DATA_HOME = path.join(sandboxHome, '.local', 'share');

  return env;
}

export interface RunMeasurementCommandOptions {
  cwd?: string;
  timeoutMs?: number;
  baseEnv?: NodeJS.ProcessEnv;
}

export interface RunMeasurementCommandResult {
  ok: boolean;
  exit_code: number;
  stdout: string;
  stderr: string;
  duration_ms: number;
  sandbox_home: string;
  error?: string;
}

/**
 * Executes a single measurement command in a strictly isolated sandbox:
 * - Allowlisted minimal environment variables (`buildMeasurementEnv`)
 * - Fresh ephemeral temporary `HOME` directory (mode 0700)
 * - Guaranteed cleanup of the temporary `HOME` directory in `finally`
 */
export async function runMeasurementCommand(
  command: string,
  options: RunMeasurementCommandOptions = {},
): Promise<RunMeasurementCommandResult> {
  const sandboxHome = fs.mkdtempSync(path.join(os.tmpdir(), 'apm-meas-home-'));
  try {
    fs.chmodSync(sandboxHome, 0o700);
  } catch {
    // Best effort on non-POSIX filesystems
  }

  const env = buildMeasurementEnv(sandboxHome, options.baseEnv);
  const timeoutMs = options.timeoutMs ?? DEFAULT_MEASUREMENT_TIMEOUT_MS;
  const cwd = options.cwd ?? process.cwd();
  const startedAt = Date.now();

  try {
    const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
    const args = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command];

    return await new Promise<RunMeasurementCommandResult>((resolve) => {
      execFile(
        shell,
        args,
        {
          cwd,
          env,
          timeout: timeoutMs,
          maxBuffer: MAX_MEASUREMENT_BUFFER_BYTES,
          encoding: 'utf8',
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          const durationMs = Math.max(0, Date.now() - startedAt);
          if (!error) {
            resolve({
              ok: true,
              exit_code: 0,
              stdout: String(stdout ?? ''),
              stderr: String(stderr ?? ''),
              duration_ms: durationMs,
              sandbox_home: sandboxHome,
            });
            return;
          }

          const errObj = error as NodeJS.ErrnoException & {
            code?: number | string;
            killed?: boolean;
            signal?: string;
          };
          const exitCode =
            typeof errObj.code === 'number' && Number.isInteger(errObj.code)
              ? errObj.code
              : 1;
          resolve({
            ok: false,
            exit_code: exitCode,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            duration_ms: durationMs,
            sandbox_home: sandboxHome,
            error: errObj.killed
              ? `Command timed out after ${timeoutMs}ms`
              : errObj.message || 'Measurement command failed',
          });
        },
      );
    });
  } finally {
    try {
      fs.rmSync(sandboxHome, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race errors
    }
  }
}

export interface RecheckMeasurementsOptions {
  cwd?: string;
  baseEnv?: NodeJS.ProcessEnv;
}

/**
 * Independently re-runs every spec in `specs` inside isolated sandboxes and reconciles
 * outputs against worker-submitted `claims`.
 */
export async function recheckMeasurements(
  specs: readonly MeasurementSpec[],
  claims: readonly MeasurementClaim[],
  options: RecheckMeasurementsOptions = {},
): Promise<MeasurementCheckDTO[]> {
  const claimByName = new Map<string, MeasurementClaim>();
  for (const claim of claims) {
    claimByName.set(claim.name.trim(), claim);
  }

  const results: MeasurementCheckDTO[] = [];

  for (const spec of specs) {
    const checkedAt = new Date().toISOString();
    const tolerance = spec.tolerance_fraction ?? DEFAULT_MEASUREMENT_TOLERANCE_FRACTION;
    const claim = claimByName.get(spec.name.trim());

    if (!claim) {
      results.push({
        name: spec.name,
        outcome: 'claim-missing',
        claimed_before: null,
        claimed_op: null,
        claimed_after: null,
        measured: null,
        tolerance_fraction: tolerance,
        drift_fraction: null,
        detail: `No matching claim submitted for measurement "${spec.name}"`,
        command: spec.command,
        parser: spec.parser,
        exit_code: null,
        duration_ms: 0,
        checked_at: checkedAt,
      });
      continue;
    }

    const execRes = await runMeasurementCommand(spec.command, {
      cwd: options.cwd,
      timeoutMs: spec.timeout_ms,
      baseEnv: options.baseEnv,
    });

    if (!execRes.ok) {
      const rawErr = [execRes.error, execRes.stderr.trim()].filter(Boolean).join(' | ');
      const safeErr = redactBody(rawErr, { maxLength: 1000 }).text;
      results.push({
        name: spec.name,
        outcome: 'command-failed',
        claimed_before: claim.before ?? null,
        claimed_op: claim.op,
        claimed_after: claim.after,
        measured: null,
        tolerance_fraction: tolerance,
        drift_fraction: null,
        detail: safeErr || `Command failed with exit code ${execRes.exit_code}`,
        command: spec.command,
        parser: spec.parser,
        exit_code: execRes.exit_code,
        duration_ms: execRes.duration_ms,
        checked_at: checkedAt,
      });
      continue;
    }

    const parsed = parseMeasurementOutput(execRes.stdout, spec.parser, {
      regexPattern: spec.regex_pattern,
      unit: spec.unit,
    });
    if (!parsed.ok || !parsed.value) {
      results.push({
        name: spec.name,
        outcome: 'parse-failed',
        claimed_before: claim.before ?? null,
        claimed_op: claim.op,
        claimed_after: claim.after,
        measured: null,
        tolerance_fraction: tolerance,
        drift_fraction: null,
        detail: parsed.error ?? 'Failed to parse measurement command output',
        command: spec.command,
        parser: spec.parser,
        exit_code: execRes.exit_code,
        duration_ms: execRes.duration_ms,
        checked_at: checkedAt,
      });
      continue;
    }

    const compared = compareMeasurement({
      claimed: claim.after,
      measured: parsed.value,
      toleranceFraction: tolerance,
      op: claim.op,
    });

    results.push({
      name: spec.name,
      outcome: compared.outcome,
      claimed_before: claim.before ?? null,
      claimed_op: claim.op,
      claimed_after: claim.after,
      measured: parsed.value,
      tolerance_fraction: tolerance,
      drift_fraction: compared.drift_fraction,
      detail: compared.detail,
      command: spec.command,
      parser: spec.parser,
      exit_code: execRes.exit_code,
      duration_ms: execRes.duration_ms,
      checked_at: checkedAt,
    });
  }

  return results;
}
