import { z } from 'zod';

export const DEFAULT_MEASUREMENT_TOLERANCE_FRACTION = 0.1;

export const MeasurementParserSchema = z.enum(['wc-l', 'regex']);
export type MeasurementParser = z.infer<typeof MeasurementParserSchema>;

export const MeasurementSpecSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    command: z.string().trim().min(1).max(2000),
    parser: MeasurementParserSchema.default('wc-l'),
    /** Required when parser === 'regex'; captures group 1 when present, otherwise group 0. */
    regex_pattern: z.string().min(1).max(500).optional(),
    /** Optional unit suffix appended when command output is a bare numeric value (e.g. "MB", "passing"). */
    unit: z.string().trim().max(40).optional(),
    /** Relative drift tolerance fraction (default 0.1 = 10%). */
    tolerance_fraction: z.number().min(0).max(1).default(DEFAULT_MEASUREMENT_TOLERANCE_FRACTION),
    /** Optional per-command execution timeout in milliseconds (default 30000). */
    timeout_ms: z.number().int().min(100).max(120_000).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.parser === 'regex') {
      if (!data.regex_pattern) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['regex_pattern'],
          message: 'regex_pattern is required when parser === "regex"',
        });
      } else {
        try {
          // Validate regular expression syntax up front
          new RegExp(data.regex_pattern);
        } catch (err) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['regex_pattern'],
            message: `Invalid regex_pattern: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
    }
  });
export type MeasurementSpec = z.infer<typeof MeasurementSpecSchema>;

export const MeasurementOperatorSchema = z.enum(['→', '->', '<=', '>=', '==', '<', '>']);
export type MeasurementOperator = z.infer<typeof MeasurementOperatorSchema>;

export const MeasurementClaimSchema = z.object({
  name: z.string().trim().min(1).max(120),
  before: z.string().trim().max(200).optional(),
  op: MeasurementOperatorSchema.default('→'),
  after: z.string().trim().min(1).max(200),
});
export type MeasurementClaim = z.infer<typeof MeasurementClaimSchema>;

export const MeasurementCheckOutcomeSchema = z.enum([
  'match',
  'claim-missing',
  'value-mismatch',
  'command-failed',
  'parse-failed',
]);
export type MeasurementCheckOutcome = z.infer<typeof MeasurementCheckOutcomeSchema>;

export const MeasurementCheckSchema = z.object({
  name: z.string().trim().min(1).max(120),
  outcome: MeasurementCheckOutcomeSchema,
  claimed_before: z.string().max(200).nullable().optional(),
  claimed_op: MeasurementOperatorSchema.nullable().optional(),
  claimed_after: z.string().max(200).nullable().optional(),
  measured: z.string().max(500).nullable().optional(),
  tolerance_fraction: z.number().min(0).max(1).default(DEFAULT_MEASUREMENT_TOLERANCE_FRACTION),
  drift_fraction: z.number().min(0).nullable().optional(),
  detail: z.string().max(2000).optional(),
  command: z.string().max(2000).optional(),
  parser: MeasurementParserSchema.optional(),
  exit_code: z.number().int().nullable().optional(),
  duration_ms: z.number().int().min(0).nullable().optional(),
  checked_at: z.string().optional(),
});
export type MeasurementCheckDTO = z.infer<typeof MeasurementCheckSchema>;

export const RecordMeasurementChecksSchema = z
  .object({
    checks: z.array(MeasurementCheckSchema).optional(),
    /** When true, server executes task.measurements_spec in sandbox and compares against run report claims. */
    execute: z.boolean().optional(),
    /** Optional working directory for server-side sandboxed execution. */
    cwd: z.string().trim().min(1).max(500).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.execute && (!data.checks || data.checks.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['checks'],
        message: 'Provide either non-empty "checks" array or set "execute": true',
      });
    }
  });
export type RecordMeasurementChecksInput = z.infer<typeof RecordMeasurementChecksSchema>;

export interface ParsedMeasuredValue {
  raw: string;
  numeric: number;
  unit: string;
  normalizedUnit: string;
}

const NUMERIC_WITH_UNIT_PATTERN =
  /^\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*([a-zA-Z%µμ/_-][a-zA-Z0-9%µμ/._\s-]*)?\s*$/;

export function normalizeMeasurementUnit(unit: string | undefined | null): string {
  if (!unit) return '';
  return unit.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Parses a numeric value with an optional unit suffix (e.g. "2.41 MB", "84 passing", "1,024 ms", "42").
 * Returns null if the string is not a numeric measurement (e.g. "green", "v2.1.0").
 */
export function parseMeasuredValue(raw: string | null | undefined): ParsedMeasuredValue | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = NUMERIC_WITH_UNIT_PATTERN.exec(trimmed);
  if (!match) return null;

  const numStr = match[1].replace(/,/g, '');
  const numeric = Number(numStr);
  if (!Number.isFinite(numeric)) return null;

  const unit = (match[2] ?? '').trim().replace(/\s+/g, ' ');
  return {
    raw: trimmed,
    numeric,
    unit,
    normalizedUnit: normalizeMeasurementUnit(unit),
  };
}

export interface ParseMeasurementOutputResult {
  ok: boolean;
  value?: string;
  error?: string;
}

/**
 * Parses stdout from a measurement command according to `wc-l` or `regex` parser.
 */
export function parseMeasurementOutput(
  stdout: string,
  parser: MeasurementParser,
  options: { regexPattern?: string; unit?: string } = {},
): ParseMeasurementOutputResult {
  const normalized = stdout.replace(/\r\n?/g, '\n');

  if (parser === 'wc-l') {
    const trimmed = normalized.trim();
    if (!trimmed) {
      const zero = options.unit ? `0 ${options.unit}` : '0';
      return { ok: true, value: zero };
    }
    const lines = trimmed.split('\n');
    let countStr: string;
    if (lines.length === 1) {
      // Handle direct `wc -l` output such as "  42" or "  42 path/to/file.ts"
      const wcMatch = /^\s*(\d+)(?:\s+\S.*)?$/.exec(lines[0]);
      countStr = wcMatch ? wcMatch[1] : '1';
    } else {
      countStr = String(lines.length);
    }
    const value = options.unit ? `${countStr} ${options.unit}` : countStr;
    return { ok: true, value };
  }

  // parser === 'regex'
  if (!options.regexPattern) {
    return { ok: false, error: 'Missing regex_pattern for regex parser' };
  }
  let re: RegExp;
  try {
    re = new RegExp(options.regexPattern, 'm');
  } catch (err) {
    return {
      ok: false,
      error: `Invalid regex_pattern: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const match = re.exec(normalized);
  if (!match) {
    return { ok: false, error: `Regex /${options.regexPattern}/ did not match command output` };
  }
  const captured = (match[1] ?? match[0] ?? '').trim();
  if (!captured) {
    return { ok: false, error: 'Regex matched an empty string' };
  }

  if (options.unit) {
    const parsed = parseMeasuredValue(captured);
    if (parsed && !parsed.unit) {
      return { ok: true, value: `${captured} ${options.unit}` };
    }
  }
  return { ok: true, value: captured };
}

export interface CompareMeasurementInput {
  claimed: string | null | undefined;
  measured: string | null | undefined;
  toleranceFraction?: number;
  op?: MeasurementOperator | null;
}

export interface CompareMeasurementResult {
  outcome: 'match' | 'claim-missing' | 'value-mismatch';
  drift_fraction: number | null;
  detail: string;
}

const FLOAT_EPSILON = 1e-9;

function roundDrift(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * Compares a worker-claimed measurement value against an independently re-measured value.
 * Supports:
 * - Unit-aware numeric tolerance comparison (`→`, `->`, `==`, `<=`, `>=`, `<`, `>`)
 * - Strict unit-mismatch rejection (e.g. "2.41 MB" vs "2.41 KB" or "2.41 MB" vs "2.41")
 * - Exact string comparison fallback for non-numeric measurements
 */
export function compareMeasurement(input: CompareMeasurementInput): CompareMeasurementResult {
  const claimedRaw = typeof input.claimed === 'string' ? input.claimed.trim() : '';
  if (!claimedRaw) {
    return {
      outcome: 'claim-missing',
      drift_fraction: null,
      detail: 'No claimed measurement value provided',
    };
  }

  const measuredRaw = typeof input.measured === 'string' ? input.measured.trim() : '';
  if (!measuredRaw) {
    return {
      outcome: 'value-mismatch',
      drift_fraction: null,
      detail: `Measured value is empty (claimed "${claimedRaw}")`,
    };
  }

  const tolerance = Math.max(
    0,
    Math.min(1, input.toleranceFraction ?? DEFAULT_MEASUREMENT_TOLERANCE_FRACTION),
  );
  const op: MeasurementOperator = input.op ?? '→';

  const claimedParsed = parseMeasuredValue(claimedRaw);
  const measuredParsed = parseMeasuredValue(measuredRaw);

  if (claimedParsed && measuredParsed) {
    // Reject mismatched units strictly (including unit vs unitless)
    if (claimedParsed.normalizedUnit !== measuredParsed.normalizedUnit) {
      return {
        outcome: 'value-mismatch',
        drift_fraction: null,
        detail: `Unit mismatch: claimed "${claimedParsed.unit || '(none)'}" vs measured "${measuredParsed.unit || '(none)'}"`,
      };
    }

    const cVal = claimedParsed.numeric;
    const mVal = measuredParsed.numeric;
    const rawDrift =
      cVal === 0 ? (mVal === 0 ? 0 : null) : Math.abs(mVal - cVal) / Math.abs(cVal);
    const drift = rawDrift === null ? null : roundDrift(rawDrift);

    // Inequality operators enforce directional bounds
    if (op === '<=') {
      if (mVal <= cVal + FLOAT_EPSILON) {
        return {
          outcome: 'match',
          drift_fraction: 0,
          detail: `Measured ${measuredRaw} satisfies <= ${claimedRaw}`,
        };
      }
      return {
        outcome: 'value-mismatch',
        drift_fraction: drift,
        detail: `Measured ${measuredRaw} violates <= ${claimedRaw}${drift !== null ? ` (drift ${(drift * 100).toFixed(2)}%)` : ''}`,
      };
    }

    if (op === '<') {
      if (mVal < cVal - FLOAT_EPSILON) {
        return {
          outcome: 'match',
          drift_fraction: 0,
          detail: `Measured ${measuredRaw} satisfies < ${claimedRaw}`,
        };
      }
      return {
        outcome: 'value-mismatch',
        drift_fraction: drift,
        detail: `Measured ${measuredRaw} violates < ${claimedRaw}${drift !== null ? ` (drift ${(drift * 100).toFixed(2)}%)` : ''}`,
      };
    }

    if (op === '>=') {
      if (mVal >= cVal - FLOAT_EPSILON) {
        return {
          outcome: 'match',
          drift_fraction: 0,
          detail: `Measured ${measuredRaw} satisfies >= ${claimedRaw}`,
        };
      }
      return {
        outcome: 'value-mismatch',
        drift_fraction: drift,
        detail: `Measured ${measuredRaw} violates >= ${claimedRaw}${drift !== null ? ` (drift ${(drift * 100).toFixed(2)}%)` : ''}`,
      };
    }

    if (op === '>') {
      if (mVal > cVal + FLOAT_EPSILON) {
        return {
          outcome: 'match',
          drift_fraction: 0,
          detail: `Measured ${measuredRaw} satisfies > ${claimedRaw}`,
        };
      }
      return {
        outcome: 'value-mismatch',
        drift_fraction: drift,
        detail: `Measured ${measuredRaw} violates > ${claimedRaw}${drift !== null ? ` (drift ${(drift * 100).toFixed(2)}%)` : ''}`,
      };
    }

    // Point-value operators: '→', '->', '=='
    if (rawDrift !== null && rawDrift <= tolerance + FLOAT_EPSILON) {
      return {
        outcome: 'match',
        drift_fraction: drift,
        detail: `Measured ${measuredRaw} matches claimed ${claimedRaw} within ${(tolerance * 100).toFixed(1)}% tolerance (drift ${((drift ?? 0) * 100).toFixed(2)}%)`,
      };
    }

    return {
      outcome: 'value-mismatch',
      drift_fraction: drift,
      detail: `Measured ${measuredRaw} diverges from claimed ${claimedRaw} beyond ${(tolerance * 100).toFixed(1)}% tolerance${drift !== null ? ` (drift ${(drift * 100).toFixed(2)}%)` : ''}`,
    };
  }

  // Non-numeric exact string comparison (only valid for equality / transition operators)
  if (op === '<' || op === '<=' || op === '>' || op === '>=') {
    return {
      outcome: 'value-mismatch',
      drift_fraction: null,
      detail: `Cannot apply numeric operator "${op}" to non-numeric values (claimed "${claimedRaw}" vs measured "${measuredRaw}")`,
    };
  }

  if (claimedRaw === measuredRaw) {
    return {
      outcome: 'match',
      drift_fraction: 0,
      detail: `Exact string match: "${measuredRaw}"`,
    };
  }

  return {
    outcome: 'value-mismatch',
    drift_fraction: null,
    detail: `String mismatch: claimed "${claimedRaw}" vs measured "${measuredRaw}"`,
  };
}
