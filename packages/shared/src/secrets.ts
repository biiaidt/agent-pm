export interface SecretRule {
  name: string;
  pattern: RegExp;
}

export const SECRET_RULES: SecretRule[] = [
  {
    name: 'private_key_header',
    pattern: /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY-----/,
  },
  {
    name: 'openai_or_anthropic_key',
    pattern: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/,
  },
  {
    name: 'github_token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  },
  {
    name: 'linear_api_key',
    pattern: /\blin_api_[A-Za-z0-9]{20,}\b/,
  },
  {
    name: 'alibaba_access_key',
    pattern: /\bLTAI[A-Za-z0-9]{12,26}\b/,
  },
  {
    name: 'aws_access_key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/,
  },
  {
    name: 'database_password_uri',
    pattern: /\b(?:mysql|postgres|postgresql|mongodb|redis):\/\/[^:\s/]*:[^@\s/]+@[^\s/]+/i,
  },
  {
    name: 'agent_pm_token',
    pattern: /\bapm_[a-f0-9]{32,}\b/,
  },
];

function collectStrings(value: unknown, out: string[], visited: Set<unknown>): void {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (value === null || typeof value !== 'object') {
    return;
  }
  if (visited.has(value)) {
    return;
  }
  visited.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, out, visited);
    }
    return;
  }
  for (const v of Object.values(value as Record<string, unknown>)) {
    collectStrings(v, out, visited);
  }
}

/**
 * Recursively scans an arbitrary JSON-like payload for leaked credentials.
 * Returns the deduplicated list of matched rule names.
 */
export function scanForSecrets(input: unknown): string[] {
  const strings: string[] = [];
  collectStrings(input, strings, new Set());
  const matched = new Set<string>();
  for (const text of strings) {
    if (!text) continue;
    for (const rule of SECRET_RULES) {
      if (rule.pattern.test(text)) {
        matched.add(rule.name);
      }
    }
  }
  return Array.from(matched);
}
