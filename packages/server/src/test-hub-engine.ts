import {
  ACTIVE_HUMAN_ACTION_TYPES,
  type ActiveHumanActionType,
  type DerivedCaseDTO,
  type DerivedStageDTO,
  type DerivedSuitePreviewDTO,
  type FrozenTestCheckpoint,
  type PostTestSelfCheckItemDTO,
  type PostTestSelfCheckSummaryDTO,
  type TestCaseDTO,
  type TestCaseOutcome,
  type TestCheckpoint,
  type TestCheckpointIssueDTO,
  type TestCheckpointResultDTO,
  type TestCheckpointStats,
  type TestDerivationSource,
  type TestFailurePolicy,
  type TestStageDTO,
  type TestStageMode,
  type TestSuiteDTO,
  type TestVariant,
  type TestVariantOverride,
  type TestVariantParams,
  type TestVariantParamValue,
  type TestVariantScope,
} from '@agent-pm/shared';
import { HttpError } from './errors.js';

// =====================================================================
// 0. APM-38: Human Queue Admission Hard Gate (422) & Warning Skip Helpers
// =====================================================================

const ACTIVE_HUMAN_ACTION_SET = new Set<string>(ACTIVE_HUMAN_ACTION_TYPES);

const FORBIDDEN_HUMAN_TAGS = new Set([
  'device_verify',
  'device-verify',
  'manual_device_verify',
  'manual-device-verify',
  'human_device_verify',
  'human-device-verify',
  'subjective_verify',
  'subjective-verify',
  'manual_subjective_verify',
]);

const FORBIDDEN_MANUAL_VERIFICATION_PATTERNS: ReadonlyArray<{
  code: string;
  pattern: RegExp;
  label: string;
}> = [
  {
    code: 'explicit_device_verify_token',
    pattern: /\bdevice_verify\b/i,
    label: '显式引用已禁用的 device_verify 类型',
  },
  {
    code: 'external_device_install_manual_test',
    pattern:
      /(?:真机|个人手机|个人设备|测试机).{0,18}(?:装包|安装.{0,10}(?:包|App|应用|APK|IPA)|手工(?:点测|验测|测试|验证|核验)|手测|点测)/i,
    label: '要求真人另找真机装包或手工点测',
  },
  {
    code: 'download_package_to_device_verify',
    pattern:
      /(?:下载|安装).{0,16}(?:\.apk|\.ipa|安装包).{0,18}(?:真机|测试机|个人手机|手机)/i,
    label: '要求真人下载安装包到外部设备手工核验',
  },
  {
    code: 'subjective_human_verify',
    pattern:
      /(?:真人|人工).{0,12}(?:主观|肉眼|观感|听感|手势|灵动岛|安全区|锁屏混音|横屏视频).{0,16}(?:验证|验测|检查|确认|核验|体验|测试)/i,
    label: '要求真人凭主观观感/听感/手势执行测试验证',
  },
  {
    code: 'real_device_subjective_compound',
    pattern:
      /(?:真机主观|真机手工|真机手势|真机听感|真机观感|真机验测|真机验证|主观验证|主观观感|主观听感)/i,
    label: '要求真机手工/主观验证',
  },
  {
    code: 'ui_hardware_manual_verify',
    pattern:
      /(?:灵动岛|安全区|锁屏混音|横屏视频|物理返回键).{0,16}(?:人工|真人|真机|手工).{0,12}(?:验证|验测|确认|检查|核验|手测)/i,
    label: '要求真人对硬件/观感/手势项进行手工验证',
  },
  {
    code: 'english_subjective_device_verify',
    pattern:
      /\b(?:manual[_\s-]?device[_\s-]?verify|subjective[_\s-]?(?:human[_\s-]?)?verify|human[_\s-]?visual[_\s-]?verify|install[_\s]+on[_\s]+real[_\s]+device[_\s]+and[_\s]+verify)\b/i,
    label: 'requests forbidden manual device or subjective verification',
  },
];

const HUMAN_ADMISSION_GUIDANCE =
  '仅允许测试主导发起的外部授权/支付配合（白名单：login / payment / auth_challenge），且后续由测试执行器自动采集日志与真值校验；严禁 device_verify 及任何“由真人主观验证/外部真机手工验测”任务入队。无法自动化完成的测试请直接上报 warning 跳过，测试结束后将在「测后自验提醒（Warning 跳过项）」中汇总供按需自查。';

export function assertActiveHumanActionTypeAllowed(
  rawType: unknown,
  context: string,
): ActiveHumanActionType | undefined {
  if (rawType === undefined || rawType === null || rawType === '') return undefined;
  const val = typeof rawType === 'string' ? rawType.trim() : String(rawType);
  if (!ACTIVE_HUMAN_ACTION_SET.has(val)) {
    throw new HttpError(
      422,
      'HUMAN_ACTION_TYPE_FORBIDDEN',
      `禁止在 ${context} 中使用 human_action_type="${val}"：${HUMAN_ADMISSION_GUIDANCE}`,
      {
        context,
        rejected_human_action_type: val,
        allowed_human_action_types: [...ACTIVE_HUMAN_ACTION_TYPES],
        recommended_action: 'report_warning_skip',
      },
    );
  }
  return val as ActiveHumanActionType;
}

/**
 * Recursively inspect raw untrusted input BEFORE Zod parsing so any forbidden
 * `human_action_type` (e.g. `device_verify`, `custom`) always yields HTTP 422
 * `HUMAN_ACTION_TYPE_FORBIDDEN` with actionable guidance rather than generic 400.
 */
export function assertNoForbiddenHumanActionInRawPayload(
  payload: unknown,
  context: string,
  depth = 0,
): void {
  if (!payload || typeof payload !== 'object' || depth > 12) return;
  if (Array.isArray(payload)) {
    for (let i = 0; i < payload.length; i++) {
      assertNoForbiddenHumanActionInRawPayload(payload[i], `${context}[${i}]`, depth + 1);
    }
    return;
  }
  const obj = payload as Record<string, unknown>;
  if ('human_action_type' in obj && obj.human_action_type !== undefined && obj.human_action_type !== null) {
    assertActiveHumanActionTypeAllowed(obj.human_action_type, context);
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'human_action_type') continue;
    if (v && typeof v === 'object') {
      assertNoForbiddenHumanActionInRawPayload(v, `${context}.${k}`, depth + 1);
    }
  }
}

export function assertNoForbiddenManualVerificationText(
  texts: ReadonlyArray<string | null | undefined>,
  context: string,
): void {
  const combined = texts
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .join('\n');
  if (!combined) return;
  for (const rule of FORBIDDEN_MANUAL_VERIFICATION_PATTERNS) {
    const match = combined.match(rule.pattern);
    if (match) {
      throw new HttpError(
        422,
        'HUMAN_VERIFICATION_FORBIDDEN',
        `拒绝 ${context}（命中禁入规则「${rule.label}」）：${HUMAN_ADMISSION_GUIDANCE}`,
        {
          context,
          rule: rule.code,
          matched_excerpt: match[0],
          allowed_human_action_types: [...ACTIVE_HUMAN_ACTION_TYPES],
          recommended_action: 'report_warning_skip',
        },
      );
    }
  }
}

export function validateCaseHumanAdmissionPolicy(input: {
  case_key: string;
  title?: string;
  feature_tags?: string[];
  required_capabilities?: string[];
  instructions?: string;
  human_action_type?: unknown;
  checkpoints?: ReadonlyArray<{
    checkpoint_key: string;
    title?: string;
    action?: string;
    expected?: string;
    execution_mode?: string;
    verify_type?: string;
    human_action_type?: unknown;
  }>;
}): void {
  const ctx = `case "${input.case_key}"`;
  assertActiveHumanActionTypeAllowed(input.human_action_type, ctx);

  for (const tag of input.feature_tags ?? []) {
    if (FORBIDDEN_HUMAN_TAGS.has(tag.trim().toLowerCase())) {
      throw new HttpError(
        422,
        'HUMAN_ACTION_TYPE_FORBIDDEN',
        `禁止在 ${ctx} 的 feature_tags 中配置 "${tag}"：${HUMAN_ADMISSION_GUIDANCE}`,
        {
          context: ctx,
          rejected_tag: tag,
          allowed_human_action_types: [...ACTIVE_HUMAN_ACTION_TYPES],
          recommended_action: 'report_warning_skip',
        },
      );
    }
  }

  for (const cap of input.required_capabilities ?? []) {
    if (FORBIDDEN_HUMAN_TAGS.has(cap.trim().toLowerCase())) {
      throw new HttpError(
        422,
        'HUMAN_ACTION_TYPE_FORBIDDEN',
        `禁止在 ${ctx} 的 required_capabilities 中配置 "${cap}"：${HUMAN_ADMISSION_GUIDANCE}`,
        {
          context: ctx,
          rejected_capability: cap,
          allowed_human_action_types: [...ACTIVE_HUMAN_ACTION_TYPES],
          recommended_action: 'report_warning_skip',
        },
      );
    }
  }

  // Explicitly referencing `device_verify` in case instructions is always forbidden
  if (input.instructions && /\bdevice_verify\b/i.test(input.instructions)) {
    assertNoForbiddenManualVerificationText([input.instructions], ctx);
  }

  let hasManualSignoff = false;
  for (const cp of input.checkpoints ?? []) {
    const cpCtx = `${ctx} checkpoint "${cp.checkpoint_key}"`;
    assertActiveHumanActionTypeAllowed(cp.human_action_type, cpCtx);
    if (cp.execution_mode === 'manual_signoff' || cp.verify_type === 'manual') {
      hasManualSignoff = true;
      assertNoForbiddenManualVerificationText([cp.title, cp.action, cp.expected], cpCtx);
    } else if (
      [cp.title, cp.action, cp.expected].some((s) => typeof s === 'string' && /\bdevice_verify\b/i.test(s))
    ) {
      assertNoForbiddenManualVerificationText([cp.title, cp.action, cp.expected], cpCtx);
    }
  }

  if (hasManualSignoff) {
    assertNoForbiddenManualVerificationText([input.title, input.instructions], ctx);
  }
}

export function validateVariantHumanAdmissionPolicy(variants: ReadonlyArray<TestVariant>): void {
  for (const v of variants) {
    for (const ov of v.overrides ?? []) {
      const ovCtx = `variant "${v.variant_key}" override (${ov.op})`;
      if (ov.op === 'override') {
        assertActiveHumanActionTypeAllowed(ov.human_action_type, ovCtx);
        assertActiveHumanActionTypeAllowed(ov.patch?.human_action_type, ovCtx);
        const isManual =
          ov.execution_mode === 'manual_signoff' ||
          ov.verify_type === 'manual' ||
          ov.patch?.execution_mode === 'manual_signoff' ||
          ov.patch?.verify_type === 'manual';
        if (isManual) {
          assertNoForbiddenManualVerificationText(
            [ov.title, ov.action, ov.expected, ov.instructions, ov.patch?.title, ov.patch?.action, ov.patch?.expected, ov.patch?.instructions],
            ovCtx,
          );
        }
      } else if (ov.op === 'add') {
        if (ov.case) {
          validateCaseHumanAdmissionPolicy(ov.case);
        }
        if (ov.checkpoint) {
          assertActiveHumanActionTypeAllowed(ov.checkpoint.human_action_type, ovCtx);
          if (ov.checkpoint.execution_mode === 'manual_signoff' || ov.checkpoint.verify_type === 'manual') {
            assertNoForbiddenManualVerificationText(
              [ov.checkpoint.title, ov.checkpoint.action, ov.checkpoint.expected],
              ovCtx,
            );
          }
        }
        assertActiveHumanActionTypeAllowed(ov.human_action_type, ovCtx);
        if (ov.execution_mode === 'manual_signoff' || ov.verify_type === 'manual') {
          assertNoForbiddenManualVerificationText([ov.title, ov.action, ov.expected], ovCtx);
        }
      }
    }
  }
}

// =====================================================================
// 1. Safe `when` expression parser & evaluator (STRICTLY NO eval/Function)
// =====================================================================

type TokenType =
  | 'ident'
  | 'string'
  | 'number'
  | 'boolean'
  | 'null'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'not'
  | 'and'
  | 'or'
  | 'eof';

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function tokenizeWhen(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = expr.length;

  while (i < len) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen', value: '(', pos: i });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ')', pos: i });
      i += 1;
      continue;
    }
    if (ch === '&' && expr[i + 1] === '&') {
      tokens.push({ type: 'and', value: '&&', pos: i });
      i += 2;
      continue;
    }
    if (ch === '|' && expr[i + 1] === '|') {
      tokens.push({ type: 'or', value: '||', pos: i });
      i += 2;
      continue;
    }
    if (ch === '=' && expr[i + 1] === '=' && expr[i + 2] === '=') {
      tokens.push({ type: 'op', value: '==', pos: i });
      i += 3;
      continue;
    }
    if (ch === '!' && expr[i + 1] === '=' && expr[i + 2] === '=') {
      tokens.push({ type: 'op', value: '!=', pos: i });
      i += 3;
      continue;
    }
    if ((ch === '=' || ch === '!' || ch === '>' || ch === '<') && expr[i + 1] === '=') {
      tokens.push({ type: 'op', value: ch + '=', pos: i });
      i += 2;
      continue;
    }
    if (ch === '>' || ch === '<') {
      tokens.push({ type: 'op', value: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === '!') {
      tokens.push({ type: 'not', value: '!', pos: i });
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i += 1;
      let str = '';
      let closed = false;
      while (i < len) {
        const c = expr[i];
        if (c === '\\') {
          if (i + 1 >= len) break;
          const next = expr[i + 1];
          if (next === 'n') str += '\n';
          else if (next === 't') str += '\t';
          else if (next === 'r') str += '\r';
          else str += next;
          i += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          i += 1;
          break;
        }
        str += c;
        i += 1;
      }
      if (!closed) {
        throw new HttpError(
          422,
          'INVALID_WHEN_EXPRESSION',
          `Unterminated string literal at position ${start} in when expression`,
        );
      }
      tokens.push({ type: 'string', value: str, pos: start });
      continue;
    }
    if (
      /[0-9]/.test(ch) ||
      (ch === '-' && i + 1 < len && /[0-9]/.test(expr[i + 1]))
    ) {
      const start = i;
      if (ch === '-') i += 1;
      while (i < len && /[0-9]/.test(expr[i])) i += 1;
      if (i < len && expr[i] === '.' && i + 1 < len && /[0-9]/.test(expr[i + 1])) {
        i += 1;
        while (i < len && /[0-9]/.test(expr[i])) i += 1;
      }
      tokens.push({ type: 'number', value: expr.slice(start, i), pos: start });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_.-]/.test(expr[i])) i += 1;
      const word = expr.slice(start, i);
      if (word === 'true' || word === 'false') {
        tokens.push({ type: 'boolean', value: word, pos: start });
      } else if (word === 'null') {
        tokens.push({ type: 'null', value: word, pos: start });
      } else if (word.startsWith('params.') && word.length > 'params.'.length) {
        const paramKey = word.slice('params.'.length);
        if (
          !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/.test(paramKey) ||
          paramKey.split('.').some((seg) => FORBIDDEN_KEYS.has(seg))
        ) {
          throw new HttpError(
            422,
            'INVALID_WHEN_EXPRESSION',
            `Invalid parameter reference "${word}" in when expression`,
          );
        }
        tokens.push({ type: 'ident', value: paramKey, pos: start });
      } else {
        throw new HttpError(
          422,
          'INVALID_WHEN_EXPRESSION',
          `Unsupported identifier "${word}" in when expression (only params.<key>, booleans, null, numbers and strings are allowed)`,
        );
      }
      continue;
    }
    throw new HttpError(
      422,
      'INVALID_WHEN_EXPRESSION',
      `Unexpected character "${ch}" at position ${i} in when expression`,
    );
  }

  tokens.push({ type: 'eof', value: '', pos: len });
  return tokens;
}

type ExprNode =
  | { kind: 'literal'; value: string | number | boolean | null }
  | { kind: 'param'; key: string }
  | { kind: 'not'; operand: ExprNode }
  | { kind: 'logical'; op: '&&' | '||'; left: ExprNode; right: ExprNode }
  | { kind: 'compare'; op: '==' | '!=' | '>' | '>=' | '<' | '<='; left: ExprNode; right: ExprNode };

function parseWhenTokens(tokens: Token[]): ExprNode {
  let idx = 0;
  const peek = () => tokens[idx];
  const consume = () => tokens[idx++];

  const parseOr = (): ExprNode => {
    let left = parseAnd();
    while (peek().type === 'or') {
      consume();
      const right = parseAnd();
      left = { kind: 'logical', op: '||', left, right };
    }
    return left;
  };

  const parseAnd = (): ExprNode => {
    let left = parseUnary();
    while (peek().type === 'and') {
      consume();
      const right = parseUnary();
      left = { kind: 'logical', op: '&&', left, right };
    }
    return left;
  };

  const parseUnary = (): ExprNode => {
    if (peek().type === 'not') {
      consume();
      return { kind: 'not', operand: parseUnary() };
    }
    return parseComparison();
  };

  const parseComparison = (): ExprNode => {
    const left = parsePrimary();
    if (peek().type === 'op') {
      const op = consume().value as '==' | '!=' | '>' | '>=' | '<' | '<=';
      const right = parsePrimary();
      return { kind: 'compare', op, left, right };
    }
    return left;
  };

  const parsePrimary = (): ExprNode => {
    const tok = peek();
    if (tok.type === 'lparen') {
      consume();
      const inner = parseOr();
      if (peek().type !== 'rparen') {
        throw new HttpError(
          422,
          'INVALID_WHEN_EXPRESSION',
          `Expected ")" at position ${peek().pos} in when expression`,
        );
      }
      consume();
      return inner;
    }
    if (tok.type === 'ident') {
      consume();
      return { kind: 'param', key: tok.value };
    }
    if (tok.type === 'string') {
      consume();
      return { kind: 'literal', value: tok.value };
    }
    if (tok.type === 'number') {
      consume();
      const num = Number(tok.value);
      if (!Number.isFinite(num)) {
        throw new HttpError(
          422,
          'INVALID_WHEN_EXPRESSION',
          `Invalid number "${tok.value}" in when expression`,
        );
      }
      return { kind: 'literal', value: num };
    }
    if (tok.type === 'boolean') {
      consume();
      return { kind: 'literal', value: tok.value === 'true' };
    }
    if (tok.type === 'null') {
      consume();
      return { kind: 'literal', value: null };
    }
    throw new HttpError(
      422,
      'INVALID_WHEN_EXPRESSION',
      `Unexpected token "${tok.value || tok.type}" at position ${tok.pos} in when expression`,
    );
  };

  const ast = parseOr();
  if (peek().type !== 'eof') {
    throw new HttpError(
      422,
      'INVALID_WHEN_EXPRESSION',
      `Unexpected trailing token "${peek().value}" at position ${peek().pos} in when expression`,
    );
  }
  return ast;
}

function evalNode(
  node: ExprNode,
  params: TestVariantParams,
): string | number | boolean | null | undefined {
  switch (node.kind) {
    case 'literal':
      return node.value;
    case 'param':
      return Object.prototype.hasOwnProperty.call(params, node.key) ? params[node.key] : undefined;
    case 'not':
      return !Boolean(evalNode(node.operand, params));
    case 'logical': {
      const left = Boolean(evalNode(node.left, params));
      if (node.op === '&&') return left && Boolean(evalNode(node.right, params));
      return left || Boolean(evalNode(node.right, params));
    }
    case 'compare': {
      const l = evalNode(node.left, params);
      const r = evalNode(node.right, params);
      switch (node.op) {
        case '==':
          return l === r;
        case '!=':
          return l !== r;
        case '>':
          return typeof l === 'number' && typeof r === 'number' ? l > r : String(l ?? '') > String(r ?? '');
        case '>=':
          return typeof l === 'number' && typeof r === 'number' ? l >= r : String(l ?? '') >= String(r ?? '');
        case '<':
          return typeof l === 'number' && typeof r === 'number' ? l < r : String(l ?? '') < String(r ?? '');
        case '<=':
          return typeof l === 'number' && typeof r === 'number' ? l <= r : String(l ?? '') <= String(r ?? '');
      }
    }
  }
}

function collectAstParamKeys(node: ExprNode, out: Set<string>): void {
  switch (node.kind) {
    case 'param':
      out.add(node.key);
      return;
    case 'not':
      collectAstParamKeys(node.operand, out);
      return;
    case 'logical':
    case 'compare':
      collectAstParamKeys(node.left, out);
      collectAstParamKeys(node.right, out);
      return;
    case 'literal':
      return;
  }
}

export function validateWhenExpression(expr: string | undefined | null, context: string): void {
  if (!expr || !expr.trim()) return;
  try {
    const tokens = tokenizeWhen(expr.trim());
    parseWhenTokens(tokens);
  } catch (err) {
    if (err instanceof HttpError) {
      throw new HttpError(422, 'INVALID_WHEN_EXPRESSION', `${context}: ${err.message}`, {
        when: expr,
      });
    }
    throw err;
  }
}

export function extractWhenParamKeys(expr: string | undefined | null): string[] {
  if (!expr || !expr.trim()) return [];
  const ast = parseWhenTokens(tokenizeWhen(expr.trim()));
  const keys = new Set<string>();
  collectAstParamKeys(ast, keys);
  return Array.from(keys);
}

export function evaluateWhenExpression(expr: string, params: TestVariantParams): boolean {
  const ast = parseWhenTokens(tokenizeWhen(expr.trim()));
  return Boolean(evalNode(ast, params));
}

// =====================================================================
// 2. Template placeholder extraction & rendering (`{{params.*}}`)
// =====================================================================

const TEMPLATE_PARAM_RE = /\{\{\s*params\.([A-Za-z0-9_][A-Za-z0-9._-]*)\s*\}\}/g;
const RAW_PARAMS_PLACEHOLDER_RE = /\{\{\s*params\b[^}]*\}\}/g;

export function extractTemplateParamKeys(text: string): string[] {
  if (!text) return [];
  const keys = new Set<string>();
  TEMPLATE_PARAM_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TEMPLATE_PARAM_RE.exec(text)) !== null) {
    keys.add(m[1]);
  }
  return Array.from(keys);
}

export function renderTemplateString(
  text: string,
  params: TestVariantParams,
  options: { strict: boolean; context: string; case_key?: string; checkpoint_key?: string },
): string {
  if (!text || !text.includes('{{')) return text;

  const missing: string[] = [];
  TEMPLATE_PARAM_RE.lastIndex = 0;
  const rendered = text.replace(TEMPLATE_PARAM_RE, (_full, key: string) => {
    if (FORBIDDEN_KEYS.has(key) || !Object.prototype.hasOwnProperty.call(params, key)) {
      missing.push(key);
      return options.strict ? _full : `[not_applicable:params.${key}]`;
    }
    return String(params[key]);
  });

  if (options.strict && missing.length > 0) {
    const uniq = Array.from(new Set(missing));
    throw new HttpError(
      422,
      'UNRESOLVED_TEMPLATE_PARAM',
      `Unresolved template parameter(s) in ${options.context}: ${uniq.map((k) => `params.${k}`).join(', ')}`,
      {
        missing_params: uniq,
        context: options.context,
        ...(options.case_key ? { case_key: options.case_key } : {}),
        ...(options.checkpoint_key ? { checkpoint_key: options.checkpoint_key } : {}),
      },
    );
  }

  // Catch malformed `{{params...}}` expressions (e.g. `{{params.}}`)
  RAW_PARAMS_PLACEHOLDER_RE.lastIndex = 0;
  const leftover = rendered.match(RAW_PARAMS_PLACEHOLDER_RE);
  if (leftover && leftover.length > 0) {
    if (options.strict) {
      throw new HttpError(
        422,
        'UNRESOLVED_TEMPLATE_PARAM',
        `Malformed template parameter placeholder in ${options.context}: ${leftover.join(', ')}`,
        {
          malformed: leftover,
          context: options.context,
          ...(options.case_key ? { case_key: options.case_key } : {}),
          ...(options.checkpoint_key ? { checkpoint_key: options.checkpoint_key } : {}),
        },
      );
    }
    return rendered.replace(RAW_PARAMS_PLACEHOLDER_RE, '[not_applicable:params]');
  }

  return rendered;
}

// =====================================================================
// 3. Checkpoints & Variants validation
// =====================================================================

export function normalizeCheckpoint(cp: TestCheckpoint): TestCheckpoint {
  const when = cp.when && cp.when.trim().length > 0 ? cp.when.trim() : undefined;
  return {
    checkpoint_key: cp.checkpoint_key,
    title: cp.title,
    precondition: cp.precondition ?? '',
    action: cp.action ?? '',
    expected: cp.expected,
    ...(when !== undefined ? { when } : {}),
    verify_type: cp.verify_type ?? 'other',
    execution_mode: cp.execution_mode ?? 'automated',
    ...(cp.human_action_type !== undefined ? { human_action_type: cp.human_action_type } : {}),
    required: cp.required ?? true,
    evidence_required: cp.evidence_required ?? false,
    smoke: cp.smoke ?? false,
  };
}

export function validateCheckpoints(checkpoints: TestCheckpoint[], caseKey: string): TestCheckpoint[] {
  const seen = new Set<string>();
  const normalized: TestCheckpoint[] = [];
  for (const raw of checkpoints) {
    const cp = normalizeCheckpoint(raw);
    if (seen.has(cp.checkpoint_key)) {
      throw new HttpError(
        422,
        'DUPLICATE_CHECKPOINT_KEY',
        `Duplicate checkpoint_key "${cp.checkpoint_key}" in case "${caseKey}"`,
        { case_key: caseKey, checkpoint_key: cp.checkpoint_key },
      );
    }
    seen.add(cp.checkpoint_key);
    validateWhenExpression(cp.when, `case "${caseKey}" checkpoint "${cp.checkpoint_key}"`);
    normalized.push(cp);
  }
  return normalized;
}

function extractAddCheckpoint(ov: Extract<TestVariantOverride, { op: 'add' }>, variantKey: string): TestCheckpoint | null {
  if (ov.checkpoint) {
    return normalizeCheckpoint(ov.checkpoint);
  }
  if (ov.checkpoint_key && ov.title && ov.expected) {
    return normalizeCheckpoint({
      checkpoint_key: ov.checkpoint_key,
      title: ov.title,
      precondition: ov.precondition ?? '',
      action: ov.action ?? '',
      expected: ov.expected,
      ...(ov.when !== undefined ? { when: ov.when } : {}),
      verify_type: ov.verify_type ?? 'other',
      execution_mode: ov.execution_mode ?? 'automated',
      required: ov.required ?? true,
      evidence_required: ov.evidence_required ?? false,
      smoke: ov.smoke ?? false,
    });
  }
  if (ov.case_key && !ov.case) {
    throw new HttpError(
      422,
      'INVALID_VARIANT_OVERRIDE',
      `Variant "${variantKey}" add override for case "${ov.case_key}" must specify "checkpoint" (or checkpoint_key + title + expected)`,
    );
  }
  return null;
}

export function validateVariants(variants: TestVariant[]): void {
  const byKey = new Map<string, TestVariant>();
  for (const v of variants) {
    if (byKey.has(v.variant_key)) {
      throw new HttpError(
        422,
        'DUPLICATE_VARIANT_KEY',
        `Duplicate variant_key "${v.variant_key}" in suite`,
        { variant_key: v.variant_key },
      );
    }
    byKey.set(v.variant_key, v);
  }

  // Validate extends references and detect inheritance cycles
  for (const v of variants) {
    if (v.extends && !byKey.has(v.extends)) {
      throw new HttpError(
        422,
        'VARIANT_PARENT_NOT_FOUND',
        `Variant "${v.variant_key}" extends unknown parent variant "${v.extends}"`,
        { variant_key: v.variant_key, extends: v.extends },
      );
    }
    const chain: string[] = [v.variant_key];
    const seen = new Set<string>([v.variant_key]);
    let cur: TestVariant | undefined = v;
    while (cur?.extends) {
      const parentKey: string = cur.extends;
      if (seen.has(parentKey)) {
        const cycleStart = chain.indexOf(parentKey);
        const cycle = [...chain.slice(cycleStart), parentKey];
        throw new HttpError(
          422,
          'VARIANT_INHERITANCE_CYCLE',
          `Variant inheritance cycle detected: ${cycle.join(' -> ')}`,
          { cycle },
        );
      }
      seen.add(parentKey);
      chain.push(parentKey);
      cur = byKey.get(parentKey);
    }

    // Validate overrides syntax
    for (const ov of v.overrides ?? []) {
      if (ov.op === 'override') {
        const w = ov.when ?? ov.patch?.when;
        if (w !== undefined && w !== null) {
          validateWhenExpression(w, `variant "${v.variant_key}" override on "${ov.case_key}"`);
        }
      } else if (ov.op === 'add') {
        if (ov.case_key) {
          const cp = extractAddCheckpoint(ov, v.variant_key);
          if (cp) {
            validateWhenExpression(
              cp.when,
              `variant "${v.variant_key}" add checkpoint "${cp.checkpoint_key}" on "${ov.case_key}"`,
            );
          }
        } else if (ov.stage_key && ov.case) {
          validateCheckpoints(ov.case.checkpoints ?? [], ov.case.case_key);
        } else {
          throw new HttpError(
            422,
            'INVALID_VARIANT_OVERRIDE',
            `Variant "${v.variant_key}" add override must provide either (case_key + checkpoint) or (stage_key + case)`,
          );
        }
      }
    }
  }
}

// =====================================================================
// 4. Suite Derive Engine
// =====================================================================

interface MutableCheckpoint extends TestCheckpoint {
  applicable: boolean;
  derivation_source: TestDerivationSource;
  skip_reason: string | null;
  delta_touched: boolean;
}

interface MutableCase {
  case_key: string;
  title: string;
  feature_tags: string[];
  priority: number;
  case_order: number;
  depends_on: string[];
  required_capabilities: string[];
  instructions: string;
  expected_criteria: TestCaseDTO['expected_criteria'];
  lease_minutes: number | null;
  smoke: boolean;
  applicable: boolean;
  derivation_source: TestDerivationSource;
  skip_reason: string | null;
  delta_touched: boolean;
  had_base_checkpoints: boolean;
  checkpoints: MutableCheckpoint[];
}

interface MutableStage {
  stage_key: string;
  name: string;
  stage_order: number;
  mode: TestStageMode;
  failure_policy: TestFailurePolicy;
  smoke: boolean;
  derivation_source: 'base' | 'added';
  cases: MutableCase[];
}

function defaultPolicy(mode: TestStageMode): TestFailurePolicy {
  return mode === 'serial' ? 'block_immediately' : 'finish_stage_then_block';
}

function resolveVariantChain(
  variants: TestVariant[],
  requestedKey?: string,
): {
  selected: TestVariant | null;
  chain: TestVariant[];
  effectiveParams: TestVariantParams;
  baselineParams: TestVariantParams;
  changedParams: string[];
  baselineVariantKey: string | null;
} {
  validateVariants(variants);
  const byKey = new Map(variants.map((v) => [v.variant_key, v]));

  let selected: TestVariant | null = null;
  if (requestedKey !== undefined) {
    const found = byKey.get(requestedKey);
    if (!found) {
      throw new HttpError(
        404,
        'VARIANT_NOT_FOUND',
        `Variant "${requestedKey}" not found in test suite`,
        { variant_key: requestedKey, available_variants: variants.map((v) => v.variant_key) },
      );
    }
    selected = found;
  } else if (byKey.has('default')) {
    selected = byKey.get('default') as TestVariant;
  }

  if (!selected) {
    return {
      selected: null,
      chain: [],
      effectiveParams: {},
      baselineParams: {},
      changedParams: [],
      baselineVariantKey: null,
    };
  }

  // Build root-first inheritance chain
  const chain: TestVariant[] = [];
  let cur: TestVariant | undefined = selected;
  while (cur) {
    chain.unshift(cur);
    cur = cur.extends ? byKey.get(cur.extends) : undefined;
  }

  const mergeParams = (list: TestVariant[]): TestVariantParams => {
    const out: TestVariantParams = {};
    for (const v of list) {
      for (const [k, val] of Object.entries(v.params ?? {})) {
        out[k] = val as TestVariantParamValue;
      }
    }
    return out;
  };

  const effectiveParams = mergeParams(chain);

  // Baseline params for delta_plus_smoke comparison:
  // - If inheritance chain has >= 2 levels (e.g. default -> promo-base -> ch-1008), baseline is root ancestor (chain[0]).
  // - Else if standalone variant != 'default' and 'default' exists, baseline is 'default'.
  // - Else (it IS 'default' or sole root variant), baseline equals effectiveParams (changed = []).
  let baselineParams: TestVariantParams;
  let baselineVariantKey: string | null = null;
  if (chain.length > 1) {
    baselineVariantKey = chain[0].variant_key;
    baselineParams = mergeParams([chain[0]]);
  } else if (selected.variant_key !== 'default' && byKey.has('default')) {
    const def = byKey.get('default') as TestVariant;
    baselineVariantKey = def.variant_key;
    baselineParams = mergeParams([def]);
  } else if (selected.variant_key !== 'default') {
    baselineVariantKey = null;
    baselineParams = {};
  } else {
    baselineVariantKey = selected.variant_key;
    baselineParams = { ...effectiveParams };
  }

  const allParamKeys = new Set([
    ...Object.keys(effectiveParams),
    ...Object.keys(baselineParams),
  ]);
  const changedParams: string[] = [];
  for (const k of allParamKeys) {
    if (effectiveParams[k] !== baselineParams[k]) {
      changedParams.push(k);
    }
  }
  changedParams.sort();

  return {
    selected,
    chain,
    effectiveParams,
    baselineParams,
    changedParams,
    baselineVariantKey,
  };
}

export function deriveSuite(
  suite: TestSuiteDTO & { stages: TestStageDTO[] },
  options: { variant_key?: string; scope?: TestVariantScope } = {},
): DerivedSuitePreviewDTO {
  const variants = suite.variants ?? [];
  const { selected, chain, effectiveParams, changedParams, baselineVariantKey } =
    resolveVariantChain(variants, options.variant_key);

  const scope: TestVariantScope = options.scope ?? selected?.test_scope_default ?? 'full';

  // 1. Clone enabled stages & enabled cases from base template
  const stages: MutableStage[] = (suite.stages ?? [])
    .filter((st) => st.enabled)
    .sort((a, b) => a.stage_order - b.stage_order || a.stage_key.localeCompare(b.stage_key))
    .map((st) => ({
      stage_key: st.stage_key,
      name: st.name,
      stage_order: st.stage_order,
      mode: st.mode,
      failure_policy: st.failure_policy,
      smoke: Boolean(st.smoke),
      derivation_source: 'base' as const,
      cases: (st.cases ?? [])
        .filter((c) => c.enabled)
        .sort((a, b) => a.case_order - b.case_order || a.case_key.localeCompare(b.case_key))
        .map((c) => {
          const cps = (c.checkpoints ?? []).map((cp) => ({
            ...normalizeCheckpoint(cp),
            applicable: true,
            derivation_source: 'base' as TestDerivationSource,
            skip_reason: null as string | null,
            delta_touched: false,
          }));
          return {
            case_key: c.case_key,
            title: c.title,
            feature_tags: [...c.feature_tags],
            priority: c.priority,
            case_order: c.case_order,
            depends_on: [...c.depends_on],
            required_capabilities: [...c.required_capabilities],
            instructions: c.instructions,
            expected_criteria: { ...c.expected_criteria },
            lease_minutes: c.lease_minutes,
            smoke: Boolean(c.smoke),
            applicable: true,
            derivation_source: 'base' as TestDerivationSource,
            skip_reason: null as string | null,
            delta_touched: false,
            had_base_checkpoints: cps.length > 0,
            checkpoints: cps,
          };
        }),
    }));

  const findCase = (caseKey: string): { stage: MutableStage; kase: MutableCase } | null => {
    for (const st of stages) {
      for (const c of st.cases) {
        if (c.case_key === caseKey) return { stage: st, kase: c };
      }
    }
    return null;
  };

  // 2. Apply overrides along inheritance chain (root -> child)
  for (const variant of chain) {
    const isDeltaVariant =
      baselineVariantKey !== null
        ? variant.variant_key !== baselineVariantKey
        : true;
    for (const ov of variant.overrides ?? []) {
      if (ov.op === 'add') {
        if (ov.case_key) {
          const found = findCase(ov.case_key);
          if (!found) {
            throw new HttpError(
              422,
              'INVALID_VARIANT_OVERRIDE',
              `Variant "${variant.variant_key}" add override references unknown or disabled case "${ov.case_key}"`,
              { variant_key: variant.variant_key, case_key: ov.case_key },
            );
          }
          const addedCp = extractAddCheckpoint(ov, variant.variant_key);
          if (!addedCp) continue;
          if (found.kase.checkpoints.some((c) => c.checkpoint_key === addedCp.checkpoint_key)) {
            throw new HttpError(
              422,
              'DUPLICATE_CHECKPOINT_KEY',
              `Variant "${variant.variant_key}" adds duplicate checkpoint_key "${addedCp.checkpoint_key}" to case "${ov.case_key}"`,
              { variant_key: variant.variant_key, case_key: ov.case_key, checkpoint_key: addedCp.checkpoint_key },
            );
          }
          found.kase.checkpoints.push({
            ...addedCp,
            applicable: found.kase.applicable,
            derivation_source: found.kase.applicable ? 'added' : 'not_applicable_by_variant',
            skip_reason: found.kase.applicable ? null : found.kase.skip_reason,
            delta_touched: isDeltaVariant,
          });
          found.kase.had_base_checkpoints = true;
        } else if (ov.stage_key && ov.case) {
          if (findCase(ov.case.case_key)) {
            throw new HttpError(
              422,
              'INVALID_VARIANT_OVERRIDE',
              `Variant "${variant.variant_key}" adds duplicate case_key "${ov.case.case_key}"`,
              { variant_key: variant.variant_key, case_key: ov.case.case_key },
            );
          }
          let targetStage = stages.find((s) => s.stage_key === ov.stage_key);
          if (!targetStage) {
            const maxOrder = stages.reduce((m, s) => Math.max(m, s.stage_order), 0);
            const mode = ov.stage_mode ?? 'parallel';
            targetStage = {
              stage_key: ov.stage_key,
              name: ov.stage_name ?? ov.stage_key,
              stage_order: ov.stage_order ?? maxOrder + 10,
              mode,
              failure_policy: ov.stage_failure_policy ?? defaultPolicy(mode),
              smoke: false,
              derivation_source: 'added',
              cases: [],
            };
            stages.push(targetStage);
          }
          const maxCaseOrder = targetStage.cases.reduce((m, c) => Math.max(m, c.case_order), 0);
          const validatedCps = validateCheckpoints(ov.case.checkpoints ?? [], ov.case.case_key);
          targetStage.cases.push({
            case_key: ov.case.case_key,
            title: ov.case.title,
            feature_tags: [...(ov.case.feature_tags ?? [])],
            priority: ov.case.priority ?? 2,
            case_order: ov.case.case_order ?? maxCaseOrder + 10,
            depends_on: [...(ov.case.depends_on ?? [])],
            required_capabilities: [...(ov.case.required_capabilities ?? [])],
            instructions: ov.case.instructions ?? '',
            expected_criteria: { ...(ov.case.expected_criteria ?? {}) },
            lease_minutes: ov.case.lease_minutes ?? null,
            smoke: Boolean(ov.case.smoke),
            applicable: true,
            derivation_source: 'added',
            skip_reason: null,
            delta_touched: isDeltaVariant,
            had_base_checkpoints: validatedCps.length > 0,
            checkpoints: validatedCps.map((cp) => ({
              ...cp,
              applicable: true,
              derivation_source: 'added' as TestDerivationSource,
              skip_reason: null,
              delta_touched: isDeltaVariant,
            })),
          });
        }
      } else if (ov.op === 'override') {
        const found = findCase(ov.case_key);
        if (!found) {
          throw new HttpError(
            422,
            'INVALID_VARIANT_OVERRIDE',
            `Variant "${variant.variant_key}" override references unknown or disabled case "${ov.case_key}"`,
            { variant_key: variant.variant_key, case_key: ov.case_key },
          );
        }
        const merged = { ...(ov.patch ?? {}), ...ov };
        if (ov.checkpoint_key) {
          const cp = found.kase.checkpoints.find((c) => c.checkpoint_key === ov.checkpoint_key);
          if (!cp) {
            throw new HttpError(
              422,
              'INVALID_VARIANT_OVERRIDE',
              `Variant "${variant.variant_key}" override references unknown checkpoint "${ov.checkpoint_key}" on case "${ov.case_key}"`,
              { variant_key: variant.variant_key, case_key: ov.case_key, checkpoint_key: ov.checkpoint_key },
            );
          }
          if (merged.title !== undefined) cp.title = merged.title;
          if (merged.precondition !== undefined) cp.precondition = merged.precondition;
          if (merged.action !== undefined) cp.action = merged.action;
          if (merged.expected !== undefined) cp.expected = merged.expected;
          if (merged.when !== undefined) {
            cp.when = merged.when === null || merged.when.trim() === '' ? undefined : merged.when.trim();
          }
          if (merged.verify_type !== undefined) cp.verify_type = merged.verify_type;
          if (merged.execution_mode !== undefined) cp.execution_mode = merged.execution_mode;
          if (merged.required !== undefined) cp.required = merged.required;
          if (merged.evidence_required !== undefined) cp.evidence_required = merged.evidence_required;
          if (merged.smoke !== undefined) cp.smoke = merged.smoke;
          if (cp.applicable && cp.derivation_source !== 'added') {
            cp.derivation_source = 'overridden';
          }
          if (isDeltaVariant) cp.delta_touched = true;
        } else {
          if (merged.title !== undefined) found.kase.title = merged.title;
          if (merged.instructions !== undefined) found.kase.instructions = merged.instructions;
          if (merged.expected_criteria !== undefined) found.kase.expected_criteria = { ...merged.expected_criteria };
          if (merged.priority !== undefined) found.kase.priority = merged.priority;
          if (merged.required_capabilities !== undefined) found.kase.required_capabilities = [...merged.required_capabilities];
          if (merged.feature_tags !== undefined) found.kase.feature_tags = [...merged.feature_tags];
          if (merged.lease_minutes !== undefined) found.kase.lease_minutes = merged.lease_minutes;
          if (merged.smoke !== undefined) found.kase.smoke = merged.smoke;
          if (found.kase.applicable && found.kase.derivation_source !== 'added') {
            found.kase.derivation_source = 'overridden';
          }
          if (isDeltaVariant) found.kase.delta_touched = true;
        }
      } else if (ov.op === 'disable') {
        const found = findCase(ov.case_key);
        if (!found) {
          throw new HttpError(
            422,
            'INVALID_VARIANT_OVERRIDE',
            `Variant "${variant.variant_key}" disable override references unknown or disabled case "${ov.case_key}"`,
            { variant_key: variant.variant_key, case_key: ov.case_key },
          );
        }
        if (ov.checkpoint_key) {
          const cp = found.kase.checkpoints.find((c) => c.checkpoint_key === ov.checkpoint_key);
          if (!cp) {
            throw new HttpError(
              422,
              'INVALID_VARIANT_OVERRIDE',
              `Variant "${variant.variant_key}" disable override references unknown checkpoint "${ov.checkpoint_key}" on case "${ov.case_key}"`,
              { variant_key: variant.variant_key, case_key: ov.case_key, checkpoint_key: ov.checkpoint_key },
            );
          }
          cp.applicable = false;
          cp.derivation_source = 'not_applicable_by_variant';
          cp.skip_reason = ov.reason;
          if (isDeltaVariant) cp.delta_touched = true;
        } else {
          found.kase.applicable = false;
          found.kase.derivation_source = 'not_applicable_by_variant';
          found.kase.skip_reason = ov.reason;
          if (isDeltaVariant) found.kase.delta_touched = true;
          for (const cp of found.kase.checkpoints) {
            cp.applicable = false;
            cp.derivation_source = 'not_applicable_by_variant';
            cp.skip_reason = ov.reason;
          }
        }
      }
    }
  }

  // Re-sort stages and cases after any additions
  stages.sort((a, b) => a.stage_order - b.stage_order || a.stage_key.localeCompare(b.stage_key));
  for (const st of stages) {
    st.cases.sort((a, b) => a.case_order - b.case_order || a.case_key.localeCompare(b.case_key));
  }

  // 3. Evaluate `when` conditions, extract param references, and render `{{params.*}}` templates
  const totalBaseStages = stages.length;
  const totalBaseCases = stages.reduce((n, s) => n + s.cases.length, 0);

  const renderedStages: Array<DerivedStageDTO & { _caseMeta: Map<string, { deltaTouched: boolean; instParams: string[]; cpMeta: Map<string, { deltaTouched: boolean }> }> }> = [];

  for (const st of stages) {
    const caseMeta = new Map<string, { deltaTouched: boolean; instParams: string[]; cpMeta: Map<string, { deltaTouched: boolean }> }>();
    const derivedCases: DerivedCaseDTO[] = [];

    for (const c of st.cases) {
      const instParams = extractTemplateParamKeys(c.instructions);
      const renderedInstructions = renderTemplateString(c.instructions, effectiveParams, {
        strict: c.applicable,
        context: `case "${c.case_key}" instructions`,
        case_key: c.case_key,
      });

      const cpMeta = new Map<string, { deltaTouched: boolean }>();
      const frozenCheckpoints: FrozenTestCheckpoint[] = [];

      for (const cp of c.checkpoints) {
        const refParams = Array.from(
          new Set([
            ...extractTemplateParamKeys(cp.title),
            ...extractTemplateParamKeys(cp.precondition),
            ...extractTemplateParamKeys(cp.action),
            ...extractTemplateParamKeys(cp.expected),
            ...extractWhenParamKeys(cp.when),
          ]),
        ).sort();

        let applicable = c.applicable && cp.applicable;
        let derivationSource: TestDerivationSource = cp.derivation_source;
        let skipReason: string | null = cp.skip_reason;

        if (applicable && cp.when && cp.when.trim().length > 0) {
          const passed = evaluateWhenExpression(cp.when, effectiveParams);
          if (!passed) {
            applicable = false;
            derivationSource = 'not_applicable_by_variant';
            skipReason = `when condition evaluated false: ${cp.when}`;
          }
        }

        const renderOpts = {
          strict: applicable,
          context: `case "${c.case_key}" checkpoint "${cp.checkpoint_key}"`,
          case_key: c.case_key,
          checkpoint_key: cp.checkpoint_key,
        };

        const renderedTitle = renderTemplateString(cp.title, effectiveParams, renderOpts);
        const renderedPrecondition = renderTemplateString(cp.precondition, effectiveParams, renderOpts);
        const renderedAction = renderTemplateString(cp.action, effectiveParams, renderOpts);
        const renderedExpected = renderTemplateString(cp.expected, effectiveParams, renderOpts);

        cpMeta.set(cp.checkpoint_key, { deltaTouched: cp.delta_touched });
        frozenCheckpoints.push({
          checkpoint_key: cp.checkpoint_key,
          title: renderedTitle,
          precondition: renderedPrecondition,
          action: renderedAction,
          expected: renderedExpected,
          ...(cp.when !== undefined ? { when: cp.when } : {}),
          verify_type: cp.verify_type,
          execution_mode: cp.execution_mode,
          required: cp.required,
          evidence_required: cp.evidence_required,
          smoke: cp.smoke,
          applicable,
          derivation_source: derivationSource,
          skip_reason: skipReason,
          referenced_params: refParams,
        });
      }

      let caseApplicable = c.applicable;
      let caseSource: TestDerivationSource = c.derivation_source;
      let caseSkipReason = c.skip_reason;

      if (
        caseApplicable &&
        frozenCheckpoints.length > 0 &&
        !frozenCheckpoints.some((cp) => cp.applicable)
      ) {
        caseApplicable = false;
        caseSource = 'not_applicable_by_variant';
        caseSkipReason = 'All checkpoints not applicable for this variant';
      }

      caseMeta.set(c.case_key, { deltaTouched: c.delta_touched, instParams, cpMeta });
      derivedCases.push({
        case_key: c.case_key,
        title: c.title,
        feature_tags: c.feature_tags,
        priority: c.priority,
        case_order: c.case_order,
        depends_on: c.depends_on,
        required_capabilities: c.required_capabilities,
        instructions: renderedInstructions,
        expected_criteria: c.expected_criteria,
        lease_minutes: c.lease_minutes,
        smoke: c.smoke,
        applicable: caseApplicable,
        derivation_source: caseSource,
        skip_reason: caseSkipReason,
        checkpoints: frozenCheckpoints,
      });
    }

    renderedStages.push({
      stage_key: st.stage_key,
      name: st.name,
      stage_order: st.stage_order,
      mode: st.mode,
      failure_policy: st.failure_policy,
      smoke: st.smoke,
      derivation_source: st.derivation_source,
      cases: derivedCases,
      _caseMeta: caseMeta,
    });
  }

  // 4. Scope filtering (`full` vs `delta_plus_smoke`) & stage pruning
  const changedParamSet = new Set(changedParams);
  const finalStages: DerivedStageDTO[] = [];
  const prunedStageKeys: string[] = [];

  for (const st of renderedStages) {
    if (scope === 'full') {
      const hasAnyCase = st.cases.length > 0;
      if (hasAnyCase) {
        finalStages.push({
          stage_key: st.stage_key,
          name: st.name,
          stage_order: st.stage_order,
          mode: st.mode,
          failure_policy: st.failure_policy,
          smoke: st.smoke,
          derivation_source: st.derivation_source,
          cases: st.cases,
        });
      } else {
        prunedStageKeys.push(st.stage_key);
      }
      continue;
    }

    // delta_plus_smoke
    const keptCases: DerivedCaseDTO[] = [];
    for (const c of st.cases) {
      if (!c.applicable) continue;
      const meta = st._caseMeta.get(c.case_key);
      const caseDelta = meta?.deltaTouched ?? false;

      if (c.checkpoints.length > 0) {
        const keptApplicable: FrozenTestCheckpoint[] = [];
        const notApplicableCps: FrozenTestCheckpoint[] = [];

        for (const cp of c.checkpoints) {
          if (!cp.applicable) {
            notApplicableCps.push(cp);
            continue;
          }
          const cpDelta = meta?.cpMeta.get(cp.checkpoint_key)?.deltaTouched ?? false;
          const matchedBy: string[] = [];
          if (cp.smoke || c.smoke || st.smoke) {
            matchedBy.push('smoke');
          }
          if (cpDelta || caseDelta || cp.derivation_source === 'added') {
            matchedBy.push('override');
          }
          for (const p of cp.referenced_params ?? []) {
            if (changedParamSet.has(p)) {
              matchedBy.push(`param_delta:${p}`);
            }
          }
          if (matchedBy.length > 0) {
            keptApplicable.push({ ...cp, matched_by: matchedBy });
          }
        }

        if (keptApplicable.length > 0) {
          // Preserve original ordering among kept applicable + not-applicable checkpoints
          const keptKeys = new Set(keptApplicable.map((x) => x.checkpoint_key));
          const matchedMap = new Map(keptApplicable.map((x) => [x.checkpoint_key, x]));
          const ordered: FrozenTestCheckpoint[] = [];
          for (const cp of c.checkpoints) {
            if (keptKeys.has(cp.checkpoint_key)) {
              ordered.push(matchedMap.get(cp.checkpoint_key) as FrozenTestCheckpoint);
            } else if (!cp.applicable) {
              ordered.push(cp);
            }
          }
          keptCases.push({
            ...c,
            checkpoints: ordered,
          });
        }
      } else {
        // Legacy 0-checkpoint case
        const matchedBy: string[] = [];
        if (st.smoke || c.smoke) matchedBy.push('smoke');
        if (caseDelta || c.derivation_source === 'added') matchedBy.push('override');
        for (const p of meta?.instParams ?? []) {
          if (changedParamSet.has(p)) matchedBy.push(`param_delta:${p}`);
        }
        if (matchedBy.length > 0) {
          keptCases.push(c);
        }
      }
    }

    if (keptCases.length > 0) {
      finalStages.push({
        stage_key: st.stage_key,
        name: st.name,
        stage_order: st.stage_order,
        mode: st.mode,
        failure_policy: st.failure_policy,
        smoke: st.smoke,
        derivation_source: st.derivation_source,
        cases: keptCases,
      });
    } else {
      prunedStageKeys.push(st.stage_key);
    }
  }

  // 5. Compute preview summary
  let includedCases = 0;
  let notApplicableCases = 0;
  let totalCheckpoints = 0;
  let applicableCheckpoints = 0;
  let notApplicableCheckpoints = 0;
  let overriddenCheckpoints = 0;
  let addedCheckpoints = 0;
  let smokeCheckpoints = 0;

  for (const st of finalStages) {
    for (const c of st.cases) {
      if (c.applicable) includedCases += 1;
      else notApplicableCases += 1;
      for (const cp of c.checkpoints) {
        totalCheckpoints += 1;
        if (cp.applicable) {
          applicableCheckpoints += 1;
          if (cp.smoke) smokeCheckpoints += 1;
        } else {
          notApplicableCheckpoints += 1;
        }
        if (cp.derivation_source === 'overridden') overriddenCheckpoints += 1;
        if (cp.derivation_source === 'added') addedCheckpoints += 1;
      }
    }
  }

  return {
    suite_id: suite.id,
    suite_key: suite.suite_key,
    suite_name: suite.name,
    variant_key: selected?.variant_key ?? null,
    variant_name: selected?.name ?? null,
    scope,
    inheritance_chain: chain.map((v) => v.variant_key),
    effective_params: effectiveParams,
    changed_params: changedParams,
    pruned_stage_keys: prunedStageKeys,
    summary: {
      total_stages: totalBaseStages,
      included_stages: finalStages.length,
      pruned_stages: prunedStageKeys.length,
      total_cases: totalBaseCases,
      included_cases: includedCases,
      not_applicable_cases: notApplicableCases,
      total_checkpoints: totalCheckpoints,
      applicable_checkpoints: applicableCheckpoints,
      not_applicable_checkpoints: notApplicableCheckpoints,
      overridden_checkpoints: overriddenCheckpoints,
      added_checkpoints: addedCheckpoints,
      smoke_checkpoints: smokeCheckpoints,
    },
    stages: finalStages,
  };
}

// =====================================================================
// 5. AC-3: Anti-Skip 422 Hard Gate & Checkpoint Stats Aggregation
// =====================================================================

const PERFUNCTORY_OBSERVED = new Set([
  'ok',
  'okay',
  'pass',
  'passed',
  'done',
  'good',
  'fine',
  'yes',
  'yep',
  'true',
  'lgtm',
  'works',
  'worked',
  'success',
  'succeeded',
  'verified',
  'checked',
  'normal',
  'n/a',
  'na',
  'none',
  'null',
  'test',
  '通过',
  '已通过',
  '已验证',
  '验证通过',
  '正常',
  '没问题',
  '无问题',
  '无异常',
  '完成',
  '已完成',
  '好的',
  '可以',
  '符合',
  '符合预期',
]);

const PERFUNCTORY_WARNING_SKIP_REASONS = new Set([
  ...PERFUNCTORY_OBSERVED,
  'skip',
  'skipped',
  'warn',
  'warning',
  'ignore',
  'ignored',
  'untestable',
  'cannot test',
  'cant test',
  'not testable',
  'tbd',
  'todo',
  '跳过',
  '已跳过',
  '暂不测试',
  '略过',
  '忽略',
  '警告',
  '告警',
  '无法测试',
  '测不了',
  '不能测',
  '不支持',
  '暂无',
  '环境不支持',
]);

export function isInsufficientObserved(observed: string): { insufficient: boolean; reason?: string } {
  const trimmed = (observed ?? '').trim();
  if (trimmed.length < 4) {
    return {
      insufficient: true,
      reason: `observed is too short (${trimmed.length} chars; minimum 4 concrete characters required)`,
    };
  }
  const normalized = trimmed
    .toLowerCase()
    .replace(/[.!。！~～\s]+$/g, '')
    .trim();
  if (PERFUNCTORY_OBSERVED.has(normalized)) {
    return {
      insufficient: true,
      reason: `observed "${trimmed}" is a perfunctory placeholder; provide concrete measured values or verification facts`,
    };
  }
  return { insufficient: false };
}

/**
 * APM-38 AC-2: Validate concrete environment-limitation explanation for warning/skip reports.
 * Accepts substantive reasons (e.g. "iOS 模拟器无微信且不能安装，跳过原生微信登录自动化")
 * while rejecting empty, too-short, or perfunctory placeholders ("跳过", "无法测试", "skip", "ok").
 */
export function isInsufficientWarningReason(text: string): { insufficient: boolean; reason?: string } {
  const trimmed = (text ?? '').trim();
  if (trimmed.length < 4) {
    return {
      insufficient: true,
      reason: `warning skip_reason/observed is too short (${trimmed.length} chars; explain concrete environment constraint and objective reason)`,
    };
  }
  const normalized = trimmed
    .toLowerCase()
    .replace(/[.!。！~～\s]+$/g, '')
    .trim();
  if (PERFUNCTORY_WARNING_SKIP_REASONS.has(normalized)) {
    return {
      insufficient: true,
      reason: `warning explanation "${trimmed}" is a perfunctory placeholder; state the specific restricted environment and objective reason (e.g. "iOS 模拟器无微信且不能安装，跳过原生微信登录自动化")`,
    };
  }
  return { insufficient: false };
}

export function validateManualOrPartialCheckpointResults(
  frozenCheckpoints: FrozenTestCheckpoint[],
  results: TestCheckpointResultDTO[],
  validArtifactIds: Set<string>,
): void {
  const byKey = new Map(frozenCheckpoints.map((cp) => [cp.checkpoint_key, cp]));
  const seen = new Set<string>();
  const duplicateKeys: string[] = [];
  const unknownKeys: string[] = [];
  const notApplicableKeys: string[] = [];

  for (const r of results) {
    if (seen.has(r.checkpoint_key)) {
      duplicateKeys.push(r.checkpoint_key);
      continue;
    }
    seen.add(r.checkpoint_key);
    const def = byKey.get(r.checkpoint_key);
    if (!def) {
      unknownKeys.push(r.checkpoint_key);
    } else if (!def.applicable) {
      notApplicableKeys.push(r.checkpoint_key);
    }
  }

  if (duplicateKeys.length > 0 || unknownKeys.length > 0 || notApplicableKeys.length > 0) {
    throw new HttpError(
      422,
      'CHECKPOINT_INVALID_KEY',
      'Checkpoint results contain duplicate, unknown, or not_applicable_by_variant checkpoint_key(s)',
      {
        duplicate_keys: Array.from(new Set(duplicateKeys)),
        unknown_keys: Array.from(new Set(unknownKeys)),
        not_applicable_keys: Array.from(new Set(notApplicableKeys)),
      },
    );
  }

  const insufficient: Array<{ checkpoint_key: string; observed: string; reason: string }> = [];
  const missingEvidence: Array<{ checkpoint_key: string; reason: string; invalid_artifact_ids?: string[] }> = [];

  for (const r of results) {
    const def = byKey.get(r.checkpoint_key) as FrozenTestCheckpoint;
    const obsTrim = (r.observed ?? '').trim();
    const skipTrim = (r.skip_reason ?? '').trim();
    let hasConcreteWarningSkipReason = false;

    if (r.status === 'skipped') {
      const hasReason = skipTrim.length > 0 || obsTrim.length > 0;
      if (!hasReason) {
        insufficient.push({
          checkpoint_key: r.checkpoint_key,
          observed: r.observed,
          reason: 'skipped checkpoint must provide skip_reason or observed explanation',
        });
      }
    } else if (r.status === 'warning') {
      // APM-38 AC-2: Warning checkpoints may explain an environment-restricted skip in
      // `skip_reason`, `observed`, or both. At least one must contain a concrete, non-perfunctory
      // explanation; when `skip_reason` is concrete, `evidence_required` is exempted because
      // an un-runnable environment (e.g. iOS simulator without WeChat) cannot capture target artifacts.
      const skipCheck = skipTrim.length > 0 ? isInsufficientWarningReason(skipTrim) : { insufficient: true };
      const obsCheck = obsTrim.length > 0 ? isInsufficientWarningReason(obsTrim) : { insufficient: true };
      hasConcreteWarningSkipReason = skipTrim.length > 0 && !skipCheck.insufficient;
      if (skipCheck.insufficient && obsCheck.insufficient) {
        insufficient.push({
          checkpoint_key: r.checkpoint_key,
          observed: obsTrim || skipTrim,
          reason:
            (skipTrim.length > 0 ? skipCheck.reason : obsCheck.reason) ??
            'warning checkpoint must provide concrete observed facts or objective skip_reason explaining the environment constraint',
        });
      }
    } else {
      const check = isInsufficientObserved(r.observed);
      if (check.insufficient) {
        insufficient.push({
          checkpoint_key: r.checkpoint_key,
          observed: r.observed,
          reason: check.reason as string,
        });
      }
    }

    const rArtIds = Array.from(new Set(r.artifact_ids ?? []));
    const invalidArt = rArtIds.filter((id) => !validArtifactIds.has(id));
    if (invalidArt.length > 0) {
      missingEvidence.push({
        checkpoint_key: r.checkpoint_key,
        reason: `References unknown or foreign artifact_ids: ${invalidArt.join(', ')}`,
        invalid_artifact_ids: invalidArt,
      });
    } else if (
      def.evidence_required &&
      r.status !== 'skipped' &&
      !hasConcreteWarningSkipReason &&
      rArtIds.length === 0
    ) {
      missingEvidence.push({
        checkpoint_key: r.checkpoint_key,
        reason: 'Checkpoint has evidence_required=true and must bind at least one valid artifact_id',
      });
    }
  }

  if (insufficient.length > 0) {
    throw new HttpError(
      422,
      'CHECKPOINT_OBSERVED_INSUFFICIENT',
      `Checkpoint observed value is empty, too short, or perfunctory for: ${insufficient.map((i) => i.checkpoint_key).join(', ')}`,
      { checkpoints: insufficient },
    );
  }

  if (missingEvidence.length > 0) {
    throw new HttpError(
      422,
      'CHECKPOINT_EVIDENCE_REQUIRED',
      `Checkpoint evidence validation failed for: ${missingEvidence.map((i) => i.checkpoint_key).join(', ')}`,
      { checkpoints: missingEvidence },
    );
  }
}

export function validateCheckpointResultsForReport(options: {
  frozenCheckpoints: FrozenTestCheckpoint[];
  submittedResults: TestCheckpointResultDTO[] | undefined;
  storedManualResults: TestCheckpointResultDTO[];
  topLevelResult: TestCaseOutcome;
  validArtifactIds: Set<string>;
}): TestCheckpointResultDTO[] {
  const { frozenCheckpoints, submittedResults, storedManualResults, topLevelResult, validArtifactIds } = options;
  const applicableCheckpoints = frozenCheckpoints.filter((cp) => cp.applicable !== false);

  // Legacy 0-checkpoint compatibility
  if (applicableCheckpoints.length === 0) {
    if (submittedResults && submittedResults.length > 0) {
      throw new HttpError(
        422,
        'CHECKPOINT_INVALID_KEY',
        'Execution has no applicable frozen checkpoints, but checkpoint_results were provided',
        { unknown_keys: submittedResults.map((r) => r.checkpoint_key) },
      );
    }
    return [];
  }

  // 1. Validate submittedResults has no internal duplicates first
  const submitted = submittedResults ?? [];
  const seenSubmitted = new Set<string>();
  const dupSubmitted: string[] = [];
  for (const r of submitted) {
    if (seenSubmitted.has(r.checkpoint_key)) dupSubmitted.push(r.checkpoint_key);
    seenSubmitted.add(r.checkpoint_key);
  }
  if (dupSubmitted.length > 0) {
    throw new HttpError(
      422,
      'CHECKPOINT_INVALID_KEY',
      `Duplicate checkpoint_key(s) in checkpoint_results: ${Array.from(new Set(dupSubmitted)).join(', ')}`,
      { duplicate_keys: Array.from(new Set(dupSubmitted)) },
    );
  }

  // Merge stored manual_checkpoint_results with submitted checkpoint_results
  // (explicit submitted entry overrides stored manual entry for the same checkpoint_key)
  const mergedMap = new Map<string, TestCheckpointResultDTO>();
  for (const m of storedManualResults) {
    mergedMap.set(m.checkpoint_key, m);
  }
  for (const s of submitted) {
    mergedMap.set(s.checkpoint_key, s);
  }
  const mergedResults = Array.from(mergedMap.values());

  // 2. Validate keys, observed quality, and evidence_required
  validateManualOrPartialCheckpointResults(frozenCheckpoints, mergedResults, validArtifactIds);

  // 3. Validate coverage of all required automated applicable checkpoints
  const missingRequiredAutomated: string[] = [];
  for (const cp of applicableCheckpoints) {
    if (cp.required && cp.execution_mode === 'automated' && !mergedMap.has(cp.checkpoint_key)) {
      missingRequiredAutomated.push(cp.checkpoint_key);
    }
  }
  if (missingRequiredAutomated.length > 0) {
    throw new HttpError(
      422,
      'CHECKPOINT_COVERAGE_INCOMPLETE',
      `Missing required automated checkpoint result(s): ${missingRequiredAutomated.join(', ')}`,
      { missing_checkpoint_keys: missingRequiredAutomated },
    );
  }

  // 4. Validate verdict consistency
  const cpByKey = new Map(applicableCheckpoints.map((cp) => [cp.checkpoint_key, cp]));
  const failedOrSkippedRequired: Array<{ checkpoint_key: string; status: string }> = [];
  const warningCheckpoints: string[] = [];

  for (const r of mergedResults) {
    const def = cpByKey.get(r.checkpoint_key);
    if (!def) continue;
    if (def.required && (r.status === 'failed' || r.status === 'skipped')) {
      failedOrSkippedRequired.push({ checkpoint_key: r.checkpoint_key, status: r.status });
    }
    if (r.status === 'warning') {
      warningCheckpoints.push(r.checkpoint_key);
    }
  }

  if (failedOrSkippedRequired.length > 0 && topLevelResult !== 'failed') {
    throw new HttpError(
      422,
      'CHECKPOINT_VERDICT_MISMATCH',
      `Top-level result "${topLevelResult}" is forbidden because required checkpoint(s) are failed/skipped: ${failedOrSkippedRequired.map((x) => `${x.checkpoint_key}(${x.status})`).join(', ')}. Must report "failed".`,
      {
        reported_result: topLevelResult,
        expected_result: 'failed',
        failed_or_skipped_required: failedOrSkippedRequired,
      },
    );
  }

  if (warningCheckpoints.length > 0 && topLevelResult === 'passed') {
    throw new HttpError(
      422,
      'CHECKPOINT_VERDICT_MISMATCH',
      `Top-level result "passed" is forbidden because checkpoint(s) reported warning: ${warningCheckpoints.join(', ')}. Must report "warning" or "failed".`,
      {
        reported_result: topLevelResult,
        allowed_results: ['warning', 'failed'],
        warning_checkpoints: warningCheckpoints,
      },
    );
  }

  // Return ordered in frozen checkpoint order
  const ordered: TestCheckpointResultDTO[] = [];
  for (const cp of frozenCheckpoints) {
    const res = mergedMap.get(cp.checkpoint_key);
    if (res) ordered.push(res);
  }
  return ordered;
}

export function emptyCheckpointStats(): TestCheckpointStats {
  return {
    total: 0,
    applicable: 0,
    passed: 0,
    warning: 0,
    failed: 0,
    skipped: 0,
    not_applicable_by_variant: 0,
    pending_manual_signoff: 0,
  };
}

export function addCheckpointStats(target: TestCheckpointStats, delta: TestCheckpointStats): void {
  target.total += delta.total;
  target.applicable += delta.applicable;
  target.passed += delta.passed;
  target.warning += delta.warning;
  target.failed += delta.failed;
  target.skipped += delta.skipped;
  target.not_applicable_by_variant += delta.not_applicable_by_variant;
  target.pending_manual_signoff += delta.pending_manual_signoff;
}

export function computeExecutionCheckpointSummary(input: {
  execution_id: string;
  stage_key: string;
  stage_name?: string;
  case_key: string;
  case_title: string;
  frozenCheckpoints: FrozenTestCheckpoint[];
  checkpointResults: TestCheckpointResultDTO[];
  manualCheckpointResults: TestCheckpointResultDTO[];
}): {
  stats: TestCheckpointStats;
  failed_checkpoints: TestCheckpointIssueDTO[];
  warning_checkpoints: TestCheckpointIssueDTO[];
} {
  const stats = emptyCheckpointStats();
  const failed: TestCheckpointIssueDTO[] = [];
  const warning: TestCheckpointIssueDTO[] = [];

  const effectiveResults =
    input.checkpointResults.length > 0 ? input.checkpointResults : input.manualCheckpointResults;
  const resultByKey = new Map(effectiveResults.map((r) => [r.checkpoint_key, r]));

  for (const cp of input.frozenCheckpoints) {
    stats.total += 1;
    if (cp.applicable === false) {
      stats.not_applicable_by_variant += 1;
      continue;
    }
    stats.applicable += 1;
    const res = resultByKey.get(cp.checkpoint_key);
    if (!res) {
      if (cp.execution_mode === 'manual_signoff') {
        stats.pending_manual_signoff += 1;
      }
      continue;
    }
    if (res.status === 'passed') stats.passed += 1;
    else if (res.status === 'warning') {
      stats.warning += 1;
      const artIds = Array.from(new Set(res.artifact_ids ?? []));
      warning.push({
        execution_id: input.execution_id,
        stage_key: input.stage_key,
        ...(input.stage_name ? { stage_name: input.stage_name } : {}),
        case_key: input.case_key,
        case_title: input.case_title,
        checkpoint_key: cp.checkpoint_key,
        checkpoint_title: cp.title,
        status: 'warning',
        required: cp.required,
        execution_mode: cp.execution_mode,
        expected: cp.expected,
        observed: res.observed,
        skip_reason: res.skip_reason ?? null,
        artifact_ids: artIds,
        artifact_urls: artIds.map((id) => `/api/test-artifacts/${id}`),
      });
    } else if (res.status === 'failed') {
      stats.failed += 1;
      const artIds = Array.from(new Set(res.artifact_ids ?? []));
      failed.push({
        execution_id: input.execution_id,
        stage_key: input.stage_key,
        ...(input.stage_name ? { stage_name: input.stage_name } : {}),
        case_key: input.case_key,
        case_title: input.case_title,
        checkpoint_key: cp.checkpoint_key,
        checkpoint_title: cp.title,
        status: 'failed',
        required: cp.required,
        execution_mode: cp.execution_mode,
        expected: cp.expected,
        observed: res.observed,
        skip_reason: res.skip_reason ?? null,
        artifact_ids: artIds,
        artifact_urls: artIds.map((id) => `/api/test-artifacts/${id}`),
      });
    } else if (res.status === 'skipped') {
      stats.skipped += 1;
    }
  }

  return { stats, failed_checkpoints: failed, warning_checkpoints: warning };
}

/**
 * APM-38 AC-3: Build the structured "测后自验提醒（Warning 跳过项）" summary
 * aggregating warning executions and warning checkpoints with skip_reason, variant/channel,
 * and associated modules (feature_tags).
 */
export function buildPostTestSelfCheckSummary(input: {
  test_task_id?: string;
  round?: number;
  variant_key: string | null;
  spec_ref: string | null;
  channel: string | null;
  entries: ReadonlyArray<{
    execution_id: string;
    stage_key: string;
    stage_name: string;
    case_key: string;
    case_title: string;
    status: string;
    summary: string | null;
    skip_reason: string | null;
    feature_tags: string[];
    inherited: boolean;
    artifact_urls: string[];
    warning_checkpoints: ReadonlyArray<TestCheckpointIssueDTO>;
  }>;
}): PostTestSelfCheckSummaryDTO {
  const items: PostTestSelfCheckItemDTO[] = [];
  const warningExecIds = new Set<string>();
  const modulesSet = new Set<string>();
  let totalWarningCheckpoints = 0;

  for (const entry of input.entries) {
    const hasWarnCps = entry.warning_checkpoints.length > 0;
    const isWarnExec = entry.status === 'warning';
    if (!isWarnExec && !hasWarnCps) continue;

    warningExecIds.add(entry.execution_id);
    const tags = Array.from(new Set(entry.feature_tags.filter((t) => t.trim().length > 0)));
    for (const tag of tags) modulesSet.add(tag);

    if (hasWarnCps) {
      for (const wc of entry.warning_checkpoints) {
        totalWarningCheckpoints += 1;
        const skipReason = (wc.skip_reason ?? '').trim() || (entry.skip_reason ?? '').trim() || null;
        const observed = (wc.observed ?? '').trim() || null;
        const reason =
          skipReason ??
          observed ??
          (entry.summary ?? '').trim() ??
          '自动化环境受限跳过，建议测后按需实机抽查';
        items.push({
          item_type: 'checkpoint',
          execution_id: entry.execution_id,
          ...(input.test_task_id ? { test_task_id: input.test_task_id } : {}),
          ...(input.round !== undefined ? { round: input.round } : {}),
          stage_key: entry.stage_key,
          stage_name: entry.stage_name,
          case_key: entry.case_key,
          case_title: entry.case_title,
          checkpoint_key: wc.checkpoint_key,
          checkpoint_title: wc.checkpoint_title,
          reason,
          skip_reason: skipReason,
          observed,
          summary: entry.summary,
          variant_key: input.variant_key,
          spec_ref: input.spec_ref,
          channel: input.channel,
          feature_tags: tags,
          inherited: entry.inherited,
          artifact_urls: wc.artifact_urls.length > 0 ? wc.artifact_urls : entry.artifact_urls,
        });
      }
    } else {
      const skipReason = (entry.skip_reason ?? '').trim() || null;
      const reason =
        skipReason ??
        (entry.summary ?? '').trim() ??
        '自动化环境受限跳过，建议测后按需实机抽查';
      items.push({
        item_type: 'execution',
        execution_id: entry.execution_id,
        ...(input.test_task_id ? { test_task_id: input.test_task_id } : {}),
        ...(input.round !== undefined ? { round: input.round } : {}),
        stage_key: entry.stage_key,
        stage_name: entry.stage_name,
        case_key: entry.case_key,
        case_title: entry.case_title,
        checkpoint_key: null,
        checkpoint_title: null,
        reason,
        skip_reason: skipReason,
        observed: null,
        summary: entry.summary,
        variant_key: input.variant_key,
        spec_ref: input.spec_ref,
        channel: input.channel,
        feature_tags: tags,
        inherited: entry.inherited,
        artifact_urls: entry.artifact_urls,
      });
    }
  }

  return {
    title: '测后自验提醒（Warning 跳过项）',
    total_warning_executions: warningExecIds.size,
    total_warning_checkpoints: totalWarningCheckpoints,
    total_items: items.length,
    variant_key: input.variant_key,
    channel: input.channel,
    modules: Array.from(modulesSet),
    items,
  };
}

export function mergePostTestSelfCheckSummaries(
  summaries: ReadonlyArray<PostTestSelfCheckSummaryDTO>,
): PostTestSelfCheckSummaryDTO {
  const items: PostTestSelfCheckItemDTO[] = [];
  const execIds = new Set<string>();
  const modulesSet = new Set<string>();
  let totalWarnCps = 0;
  let variantKey: string | null = null;
  let channel: string | null = null;

  for (const s of summaries) {
    if (!variantKey && s.variant_key) variantKey = s.variant_key;
    if (!channel && s.channel) channel = s.channel;
    for (const m of s.modules) modulesSet.add(m);
    totalWarnCps += s.total_warning_checkpoints;
    for (const item of s.items) {
      items.push(item);
      execIds.add(item.execution_id);
    }
  }

  return {
    title: '测后自验提醒（Warning 跳过项）',
    total_warning_executions: execIds.size,
    total_warning_checkpoints: totalWarnCps,
    total_items: items.length,
    variant_key: variantKey,
    channel,
    modules: Array.from(modulesSet),
    items,
  };
}
