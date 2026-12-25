import { z } from 'zod';
import type { RedactionReason } from './redaction.js';

export const DEFAULT_CAP_WINDOW_MIN_MS = 70 * 60 * 1000;
export const DEFAULT_CAP_WINDOW_MAX_MS = 80 * 60 * 1000;
export const FAILURE_ERROR_MAX_LENGTH = 1000;

export const FailureModeSchema = z.enum([
  'oom',
  'cap-hit',
  'tool-error',
  'network-drop',
  'no-handoff',
  'unknown',
]);
export type FailureMode = z.infer<typeof FailureModeSchema>;

export const FailureHandoffTriggerSchema = z.enum([
  'recover_stale_run',
  'run_aborted',
  'incomplete_report',
  'stale_detected',
]);
export type FailureHandoffTrigger = z.infer<typeof FailureHandoffTriggerSchema>;

export interface ClassifyFailureModeInput {
  errorText?: string | null;
  durationMs?: number | null;
  /** Lower bound of cap-hit duration window in ms (default: 70 minutes). */
  capWindowMinMs?: number;
  /** Upper bound of cap-hit duration window in ms (default: 80 minutes). */
  capWindowMaxMs?: number;
  /** Optional configured maximum duration cap in ms; durations >= maxDurationMs classify as cap-hit. */
  maxDurationMs?: number | null;
  /** True when the run ended/stalled/submitted without a valid structured handoff report. */
  noHandoff?: boolean;
  /** Optional process exit code (137 maps to oom). */
  exitCode?: number | null;
}

const OOM_PATTERN = /(?:out\s+of\s+memory|oomkilled|oom[-_\s]killed|exit\s+code\s+137)/i;
const TOOL_ERROR_PATTERN = /(?:tool_use_failed|tool-error|tool_error)/i;
const NETWORK_DROP_PATTERN =
  /(?:network|econn|etimedout|socket|dns|fetch\s+failed|disconnect)/i;

/**
 * Classifies a failed/interrupted run strictly by priority:
 *   oom > cap-hit > tool-error > network-drop > no-handoff > unknown
 */
export function classifyFailureMode(input: ClassifyFailureModeInput): FailureMode {
  const errorText = (input.errorText ?? '').trim();
  const durationMs =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
      ? Math.max(0, input.durationMs)
      : 0;
  const capWindowMinMs = input.capWindowMinMs ?? DEFAULT_CAP_WINDOW_MIN_MS;
  const capWindowMaxMs = input.capWindowMaxMs ?? DEFAULT_CAP_WINDOW_MAX_MS;
  const maxDurationMs =
    typeof input.maxDurationMs === 'number' &&
    Number.isFinite(input.maxDurationMs) &&
    input.maxDurationMs > 0
      ? input.maxDurationMs
      : null;

  // 1. oom
  if (input.exitCode === 137 || (errorText.length > 0 && OOM_PATTERN.test(errorText))) {
    return 'oom';
  }

  // 2. cap-hit (duration entered cap window such as 70-80 min, or exceeded configured cap)
  const inCapWindow = durationMs >= capWindowMinMs && durationMs <= capWindowMaxMs;
  const exceededCap =
    (maxDurationMs !== null && durationMs >= maxDurationMs) || durationMs > capWindowMaxMs;
  if (inCapWindow || exceededCap) {
    return 'cap-hit';
  }

  // 3. tool-error
  if (errorText.length > 0 && TOOL_ERROR_PATTERN.test(errorText)) {
    return 'tool-error';
  }

  // 4. network-drop
  if (errorText.length > 0 && NETWORK_DROP_PATTERN.test(errorText)) {
    return 'network-drop';
  }

  // 5. no-handoff
  if (input.noHandoff) {
    return 'no-handoff';
  }

  // 6. unknown
  return 'unknown';
}

export interface BuildSuggestedNextStepsOptions {
  retryCount: number;
  maxRetries: number;
  trigger?: FailureHandoffTrigger;
  missingSections?: string[];
}

/**
 * Builds differentiated, actionable next-step recommendations based on the
 * classified failure mode and retry budget.
 */
export function buildSuggestedNextSteps(
  mode: FailureMode,
  options: BuildSuggestedNextStepsOptions,
): string[] {
  const steps: string[] = [];
  const retryCount = Math.max(0, Math.floor(options.retryCount));
  const maxRetries = Math.max(0, Math.floor(options.maxRetries));

  if (retryCount >= maxRetries) {
    steps.push(
      `已触达重试上限 (${retryCount}/${maxRetries} >= max_retries)：建议将任务转为 blocked，等待人工或总管介入排查后再决定是否重新派单。`,
    );
  }

  switch (mode) {
    case 'oom':
      steps.push(
        '检测到 OOM 内存耗尽：建议缩范围拆单（拆分任务粒度/减少单次加载文件或并发构建规模）后再重试。',
      );
      steps.push('检查最后活跃阶段的构建/测试内存峰值及大文件处理逻辑，避免再次触发 OOMKilled。');
      break;
    case 'cap-hit':
      steps.push(
        '检测到运行耗时触达上限窗口（cap-hit）：建议缩范围拆单，将剩余验收项拆分为更小的子任务逐个闭环。',
      );
      steps.push('保留当前分支已完成进度，在续接单中仅验证未完成部分以缩短单次执行耗时。');
      break;
    case 'tool-error':
      steps.push(
        '检测到工具调用故障（tool-error）：建议换模型或重建 Agent 会话环境后再重试本任务。',
      );
      steps.push('核对失败 Run 的 transcript 中工具参数与 MCP schema 兼容性，排除偶发工具协议错误。');
      break;
    case 'network-drop':
      steps.push(
        '检测到网络抖动/连接中断（network-drop）：建议原样重试，无需缩小任务范围或改动需求。',
      );
      steps.push('确认远端依赖/网络恢复后重新认领，并检查无重复副作用即可继续执行。');
      break;
    case 'no-handoff': {
      const missing =
        options.missingSections && options.missingSections.length > 0
          ? `（缺失字段：${options.missingSections.join(', ')}）`
          : '';
      steps.push(
        `检测到 Run 结束/回收时缺少必需结构化交接报告${missing}：建议检查 Worker transcript 与分支 diff，补全结构化报告或明确交接清单后重试。`,
      );
      steps.push(
        '确保 submit_run_report 完整提供 summary、requirement_matrix、build_results、test_results、diff_summary 及 no_diff_confirmed/implementation_diffs。',
      );
      break;
    }
    case 'unknown':
    default:
      steps.push(
        '故障模式暂未命中已知分类（unknown）：请结合 truncated_error、last_activity 与 Worker transcript 定位根因后再决定重试策略。',
      );
      steps.push('若同一故障连续复现，建议缩范围拆单或转为 blocked 人工排查。');
      break;
  }

  return steps;
}

export function truncateFailureError(
  raw: string | null | undefined,
  maxLength = FAILURE_ERROR_MAX_LENGTH,
): string | null {
  if (!raw) return null;
  const normalized = raw.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return null;
  if (normalized.length <= maxLength) {
    return normalized;
  }
  const limit = Math.max(1, maxLength - 1);
  return `${normalized.slice(0, limit).trimEnd()}…`;
}

export interface FailureHandoffDTO {
  id: string;
  run_id: string;
  task_id: string;
  task_key: string;
  project_id: string;
  trigger: FailureHandoffTrigger;
  failure_mode: FailureMode;
  duration_ms: number;
  last_activity: string;
  truncated_error: string | null;
  suggested_next_steps: string[];
  missing_sections: string[];
  retry_count: number;
  max_retries: number;
  redaction_reasons?: RedactionReason[];
  created_at: string;
}

export interface FailureHandoffSummaryDTO {
  run_id: string;
  trigger: FailureHandoffTrigger;
  failure_mode: FailureMode;
  duration_ms: number;
  last_activity: string;
  truncated_error: string | null;
  suggested_next_steps: string[];
  redaction_reasons?: RedactionReason[];
  created_at: string;
}
