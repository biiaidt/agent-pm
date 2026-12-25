export const DEFAULT_REDACT_MAX_LENGTH = 12_000;
export const DEFAULT_LOG_FLOOD_THRESHOLD = 5;

export type RedactionReason =
  | 'sensitive_kv_redacted'
  | 'host_path_redacted'
  | 'bare_sha_redacted'
  | 'log_flood_detected'
  | 'body_too_long';

export interface RedactBodyOptions {
  /** Max length before flagging `body_too_long` (default: 12000). */
  maxLength?: number;
  /** Minimum lines matching module log prefixes to flag `log_flood_detected` (default: 5). */
  logFloodLineThreshold?: number;
  /** Whether to truncate text when exceeding `maxLength` (default: true). */
  truncate?: boolean;
}

export interface RedactBodyResult {
  text: string;
  redacted: boolean;
  redaction_reasons: RedactionReason[];
}

/**
 * Matches sensitive key-value assignments such as:
 *   token=abc123
 *   api_key: "secret-val"
 *   password='my-password'
 *   secret = xyz
 *   Authorization: Bearer eyJ...
 *   access_token=foo
 * Avoids re-flagging already redacted values (`[redacted]`).
 */
const SENSITIVE_KV_PATTERN =
  /(^|[\s,({[;"'?&])(?:(")?([A-Za-z0-9_.-]*(?:token|secret|password|api[_-]?key)|authorization)(")?)\s*([:=])\s*(?:(?:Bearer|Basic|Token)\s+)?(\[redacted\]|"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;)\]}&]+)/gi;

const HOST_PATH_PATTERNS: RegExp[] = [
  // macOS/Linux /Users/<...>
  /(?:file:\/\/)?\/Users\/[^\s"'`<>|)\]},;]+/g,
  // Container/workspace root /workspace/<...>
  /(?:file:\/\/)?\/workspace(?:\/[^\s"'`<>|)\]},;]*)?/g,
  // Windows C:\Users\<...> or C:/Users/<...> (single or escaped slashes)
  /[A-Za-z]:[\\/]+Users[\\/]+[^\s"'`<>|)\]},;]+/gi,
  // .pnpm store paths (with optional leading path segment)
  /(?:[A-Za-z]:\\[^\s"'`<>|)\]},;]*|[^\s"'`<>|)\]},;]*[\\/])?\.pnpm[\\/][^\s"'`<>|)\]},;]+/g,
];

const BARE_SHA40_PATTERN = /\b[0-9a-fA-F]{40}\b/g;

/**
 * Splits text into code segments (fenced ```...``` blocks and inline `...` spans)
 * versus normal prose so 40-char SHAs inside backticks are exempt from redaction.
 */
const BACKTICK_SEGMENT_PATTERN = /(```[\s\S]*?```|`[^`\r\n]+`)/g;

/**
 * Detects lines starting with module/logger prefixes, e.g.:
 *   [agent-pm] ...
 *   2026-12-25T10:00:00Z [worker] ...
 *   [2026-12-25 10:00:00] INFO ...
 *   INFO: ... / ERROR [mod]: ... / DEBUG: ...
 * Excludes acceptance criteria tags like [AC-1] and markdown checkboxes like [x].
 */
const MODULE_LOG_LINE_PATTERN =
  /^(?:\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s+)?(?:\[(?!AC-\d+\]|x\]| \])[A-Za-z0-9_.:/@-]{2,48}\]|(?:INFO|WARN|WARNING|ERROR|DEBUG|TRACE|LOG)(?:\s*\[[A-Za-z0-9_.:/@-]{1,48}\])?:)\s+\S/i;

function isAlreadyRedactedValue(rawVal: string): boolean {
  const unquoted = rawVal.replace(/^["']|["']$/g, '').trim();
  return unquoted === '[redacted]';
}

function redactBareShasOutsideBackticks(input: string): { text: string; changed: boolean } {
  let changed = false;
  const parts = input.split(BACKTICK_SEGMENT_PATTERN);
  const out = parts.map((segment, idx) => {
    // Odd indices are captured backtick segments (```...``` or `...`) -> exempt!
    if (idx % 2 === 1) {
      return segment;
    }
    return segment.replace(BARE_SHA40_PATTERN, () => {
      changed = true;
      return '[redacted-sha]';
    });
  });
  return { text: out.join(''), changed };
}

/**
 * Sanitizes free-form text (run summaries, failure handoffs, public submissions, exports):
 * 1. Sensitive key-value assignments -> `key=[redacted]`
 * 2. Host filesystem paths (`/Users/`, `/workspace/`, `C:\Users\`, `.pnpm/`) -> `[redacted-path]`
 * 3. Bare 40-hex SHAs outside backticks -> `[redacted-sha]` (backticked SHAs exempt)
 * 4. Flags `log_flood_detected` when >= 5 lines carry module log prefixes
 * 5. Flags `body_too_long` (and optionally truncates) when exceeding `maxLength`
 *
 * Note: This engine complements (and never replaces) the 422 `SECRET_LEAK_DETECTED` hard gate.
 */
export function redactBody(text: string, options: RedactBodyOptions = {}): RedactBodyResult {
  if (!text) {
    return { text: text ?? '', redacted: false, redaction_reasons: [] };
  }

  const maxLength = Math.max(32, Math.floor(options.maxLength ?? DEFAULT_REDACT_MAX_LENGTH));
  const logFloodThreshold = Math.max(
    1,
    Math.floor(options.logFloodLineThreshold ?? DEFAULT_LOG_FLOOD_THRESHOLD),
  );
  const shouldTruncate = options.truncate !== false;

  const reasons = new Set<RedactionReason>();
  let current = text;

  // 1. Sensitive key=value / key: value redaction
  let kvChanged = false;
  current = current.replace(
    SENSITIVE_KV_PATTERN,
    (match, prefix: string, _q1: string | undefined, key: string, _q2: string | undefined, _sep: string, rawVal: string) => {
      if (isAlreadyRedactedValue(rawVal)) {
        return match;
      }
      kvChanged = true;
      return `${prefix}${key}=[redacted]`;
    },
  );
  if (kvChanged) {
    reasons.add('sensitive_kv_redacted');
  }

  // 2. Host path redaction (/Users/, /workspace/, C:\Users\, .pnpm/)
  let pathChanged = false;
  for (const pattern of HOST_PATH_PATTERNS) {
    current = current.replace(pattern, () => {
      pathChanged = true;
      return '[redacted-path]';
    });
  }
  if (pathChanged) {
    reasons.add('host_path_redacted');
  }

  // 3. Bare 40-char SHA outside backticks (inline `...` & fenced ```...``` exempt)
  const shaResult = redactBareShasOutsideBackticks(current);
  current = shaResult.text;
  if (shaResult.changed) {
    reasons.add('bare_sha_redacted');
  }

  // 4. Module log flood detection (>= 5 lines with module log prefix)
  const lines = current.replace(/\r\n?/g, '\n').split('\n');
  let logPrefixLines = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && MODULE_LOG_LINE_PATTERN.test(trimmed)) {
      logPrefixLines += 1;
      if (logPrefixLines >= logFloodThreshold) {
        reasons.add('log_flood_detected');
        break;
      }
    }
  }

  // 5. Excessive length detection (and optional clean truncation)
  if (current.length > maxLength) {
    reasons.add('body_too_long');
    if (shouldTruncate) {
      const suffix = '\n...[redacted-truncated]';
      const cut = Math.max(1, maxLength - suffix.length);
      current = `${current.slice(0, cut).trimEnd()}${suffix}`;
    }
  }

  const reasonList = Array.from(reasons);
  return {
    text: current,
    redacted: reasonList.length > 0,
    redaction_reasons: reasonList,
  };
}

export function mergeRedactionReasons(
  ...lists: Array<readonly string[] | undefined | null>
): RedactionReason[] {
  const seen = new Set<RedactionReason>();
  for (const list of lists) {
    if (!list) continue;
    for (const item of list) {
      if (
        item === 'sensitive_kv_redacted' ||
        item === 'host_path_redacted' ||
        item === 'bare_sha_redacted' ||
        item === 'log_flood_detected' ||
        item === 'body_too_long'
      ) {
        seen.add(item);
      }
    }
  }
  return Array.from(seen);
}
