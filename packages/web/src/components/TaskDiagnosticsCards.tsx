import { useState } from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  ListChecks,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import {
  VERIFICATION_TIERS,
  type FailureHandoffDTO,
  type MeasurementCheckDTO,
  type MeasurementClaim,
  type MeasurementSpec,
  type RedactionReason,
  type VerificationGateResult,
  type VerificationTier,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  FAILURE_TRIGGER_LABELS,
  formatDateTime,
  formatDurationMs,
  MEASUREMENT_OUTCOME_META,
  VERIFICATION_TIER_META,
} from '../utils';
import {
  FailureModeBadge,
  RedactionReasonsBadges,
  VerificationTierBadge,
} from './Badges';

export function FailureHandoffCard({
  handoff,
  title = '失败交接诊断卡 (Synthetic Failure Handoff)',
  runAttempt,
}: {
  handoff: FailureHandoffDTO;
  title?: string;
  runAttempt?: number;
}) {
  const retryExhausted = handoff.retry_count >= handoff.max_retries;

  return (
    <section
      data-testid="failure-handoff-card"
      data-failure-mode={handoff.failure_mode}
      className="rounded-2xl border border-red-500/45 bg-gradient-to-br from-red-950/35 via-red-950/15 to-[#11161f] p-4 sm:p-5 space-y-3.5 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <AlertOctagon className="w-4 h-4 text-red-400 shrink-0" />
          <h3 className="text-xs sm:text-sm font-semibold text-red-100">{title}</h3>
          {runAttempt !== undefined && (
            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-300">
              Attempt #{runAttempt}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <FailureModeBadge mode={handoff.failure_mode} />
          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#0b0e14] border border-[#232c3d] font-mono text-[10px] text-slate-300 whitespace-nowrap">
            {FAILURE_TRIGGER_LABELS[handoff.trigger] ?? handoff.trigger}
          </span>
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-md font-mono text-[10px] border whitespace-nowrap ${
              retryExhausted
                ? 'bg-red-500/20 border-red-500/50 text-red-200 font-semibold'
                : 'bg-[#0b0e14] border-[#232c3d] text-slate-300'
            }`}
          >
            重试 {handoff.retry_count}/{handoff.max_retries}
          </span>
        </div>
      </div>

      {/* Key Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
        <div className="rounded-xl bg-[#0b0e14]/80 border border-[#232c3d] p-2.5 space-y-0.5 min-w-0">
          <div className="text-[10px] text-slate-500 flex items-center gap-1">
            <Clock className="w-3 h-3 shrink-0" />
            <span>持续时长 (duration_ms)</span>
          </div>
          <div
            data-testid="failure-handoff-duration"
            className="font-mono text-xs font-semibold text-slate-100"
          >
            {formatDurationMs(handoff.duration_ms)}
            <span className="ml-1.5 text-[10px] font-normal text-slate-500">
              ({handoff.duration_ms.toLocaleString()}ms)
            </span>
          </div>
        </div>

        <div className="rounded-xl bg-[#0b0e14]/80 border border-[#232c3d] p-2.5 space-y-0.5 min-w-0">
          <div className="text-[10px] text-slate-500 flex items-center gap-1">
            <Activity className="w-3 h-3 shrink-0" />
            <span>最后活动 (last_activity)</span>
          </div>
          <div
            data-testid="failure-handoff-last-activity"
            className="text-xs text-slate-200 break-words"
          >
            {handoff.last_activity || '-'}
          </div>
        </div>

        <div className="rounded-xl bg-[#0b0e14]/80 border border-[#232c3d] p-2.5 space-y-0.5 min-w-0">
          <div className="text-[10px] text-slate-500">合成交接时间</div>
          <div className="font-mono text-xs text-slate-300">
            {formatDateTime(handoff.created_at)}
          </div>
        </div>
      </div>

      {/* Missing sections & Redaction audit reasons */}
      {handoff.missing_sections.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-amber-300 font-medium">缺失报告字段:</span>
          {handoff.missing_sections.map((sec) => (
            <span
              key={sec}
              className="font-mono text-[10px] px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-200"
            >
              {sec}
            </span>
          ))}
        </div>
      )}

      {handoff.redaction_reasons && handoff.redaction_reasons.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-slate-400">脱敏审计标记:</span>
          <RedactionReasonsBadges reasons={handoff.redaction_reasons} />
        </div>
      )}

      {/* Truncated redacted error snippet */}
      {handoff.truncated_error && (
        <div className="space-y-1 min-w-0">
          <div className="text-[11px] font-medium text-red-300 flex items-center gap-1">
            <Terminal className="w-3 h-3 shrink-0" />
            <span>脱敏错误片段 (truncated_error)</span>
          </div>
          <pre
            data-testid="failure-handoff-error"
            className="p-3 rounded-xl bg-[#070a0f] border border-red-500/30 text-[11px] font-mono text-red-200 whitespace-pre-wrap break-words overflow-x-auto max-h-56"
          >
            {handoff.truncated_error}
          </pre>
        </div>
      )}

      {/* Suggested Next Steps */}
      {handoff.suggested_next_steps.length > 0 && (
        <div
          data-testid="failure-handoff-next-steps"
          className="rounded-xl bg-[#0b0e14]/80 border border-[#232c3d] p-3 space-y-2 min-w-0"
        >
          <div className="text-[11px] font-semibold text-amber-200 flex items-center gap-1.5">
            <ListChecks className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>建议下一步行动 (suggested_next_steps)</span>
          </div>
          <ol className="space-y-1.5">
            {handoff.suggested_next_steps.map((step, idx) => (
              <li
                key={idx}
                className="flex items-start gap-2 text-xs text-slate-200 min-w-0"
              >
                <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 shrink-0 mt-0.5">
                  {idx + 1}
                </span>
                <span className="leading-relaxed break-words min-w-0">{step}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

export function VerificationSignalCard({
  runTier,
  reportTier,
  auditTier,
  gate,
  redactionReasons,
}: {
  runTier?: VerificationTier | null;
  reportTier?: VerificationTier | null;
  auditTier?: VerificationTier | null;
  gate?: VerificationGateResult;
  redactionReasons?: readonly RedactionReason[];
}) {
  const effectiveTier = gate?.effective_tier ?? auditTier ?? reportTier ?? runTier ?? null;
  const hasRedaction = Boolean(redactionReasons && redactionReasons.length > 0);
  const hasGateIssues =
    Boolean(gate?.blocking_reasons.length) || Boolean(gate?.warnings.length);

  if (!effectiveTier && !hasRedaction && !hasGateIssues) {
    return null;
  }

  return (
    <section
      data-testid="verification-signal-card"
      className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 sm:p-5 space-y-3 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {gate && !gate.allowed_to_pass ? (
            <ShieldAlert className="w-4 h-4 text-red-400 shrink-0" />
          ) : (
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
          )}
          <h3 className="text-xs sm:text-sm font-semibold text-slate-100">
            五级验证信号与脱敏审计门禁
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {effectiveTier && <VerificationTierBadge tier={effectiveTier} />}
          {gate?.is_ui_task && (
            <span className="px-2 py-0.5 rounded-full bg-violet-500/15 border border-violet-500/40 text-[10px] font-medium text-violet-200 whitespace-nowrap">
              UI 任务（需 live-ui-verified）
            </span>
          )}
          {gate && (
            <span
              data-testid="verification-gate-status"
              className={`px-2 py-0.5 rounded-full font-mono text-[10px] font-semibold border whitespace-nowrap ${
                gate.allowed_to_pass
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-red-500/20 border-red-500/50 text-red-200'
              }`}
            >
              {gate.allowed_to_pass ? '门禁可放行' : '门禁阻断 pass'}
            </span>
          )}
        </div>
      </div>

      {/* 5-tier scale indicator */}
      <div
        data-testid="verification-tier-scale"
        className="flex flex-wrap items-center gap-1.5"
      >
        {VERIFICATION_TIERS.map((tier) => {
          const meta = VERIFICATION_TIER_META[tier];
          const isCurrent = effectiveTier === tier;
          return (
            <span
              key={tier}
              title={meta.description}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-mono whitespace-nowrap ${
                isCurrent
                  ? `${meta.bg} ${meta.text} ${meta.border} font-bold ring-1 ring-current/30`
                  : 'bg-[#0b0e14] border-[#232c3d]/70 text-slate-500 opacity-65'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  isCurrent ? meta.dot : 'bg-slate-600'
                }`}
              />
              <span>{tier}</span>
            </span>
          );
        })}
      </div>

      {/* Gate blocking reasons */}
      {gate && gate.blocking_reasons.length > 0 && (
        <div
          data-testid="verification-gate-blocking"
          className="rounded-xl bg-red-500/10 border border-red-500/40 p-3 space-y-1.5 text-xs text-red-200"
        >
          <div className="font-semibold text-red-200 flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5 text-red-400 shrink-0" />
            <span>放行阻断原因 (blocking_reasons)</span>
          </div>
          <ul className="list-disc list-inside space-y-1 text-[11px] leading-relaxed break-words">
            {gate.blocking_reasons.map((reason, idx) => (
              <li key={idx}>{reason}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Gate warnings */}
      {gate && gate.warnings.length > 0 && (
        <div
          data-testid="verification-gate-warnings"
          className="rounded-xl bg-amber-500/10 border border-amber-500/40 p-3 space-y-1.5 text-xs text-amber-200"
        >
          <div className="font-semibold text-amber-200 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>审计提示 (warnings)</span>
          </div>
          <ul className="list-disc list-inside space-y-1 text-[11px] leading-relaxed break-words">
            {gate.warnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Redaction Audit Reasons */}
      {hasRedaction && (
        <div className="pt-1 border-t border-[#232c3d]/70 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[11px] font-medium text-slate-400">
            自动脱敏审计标记 (redaction_reasons):
          </span>
          <RedactionReasonsBadges reasons={redactionReasons} />
        </div>
      )}
    </section>
  );
}

interface MeasurementRow {
  name: string;
  claimedDisplay: string;
  measuredDisplay: string;
  driftFraction: number | null;
  toleranceFraction: number;
  outcome: MeasurementCheckDTO['outcome'] | 'pending';
  detail: string | null;
  command: string | null;
  parser: string | null;
  exitCode: number | null;
  isAnomaly: boolean;
}

export function MeasurementReconciliationCard({
  specs,
  claims,
  checks,
  runId,
  isAdmin,
  onRecheckSuccess,
}: {
  specs: readonly MeasurementSpec[];
  claims: readonly MeasurementClaim[];
  checks: readonly MeasurementCheckDTO[];
  runId: string;
  isAdmin: boolean;
  onRecheckSuccess?: () => void;
}) {
  const [rechecking, setRechecking] = useState(false);
  const [recheckError, setRecheckError] = useState<string | null>(null);

  const specByName = new Map(specs.map((s) => [s.name.trim(), s]));
  const claimByName = new Map(claims.map((c) => [c.name.trim(), c]));
  const checkByName = new Map(checks.map((ch) => [ch.name.trim(), ch]));

  const orderedNames: string[] = [];
  const seen = new Set<string>();
  for (const name of [
    ...checks.map((c) => c.name.trim()),
    ...specs.map((s) => s.name.trim()),
    ...claims.map((c) => c.name.trim()),
  ]) {
    if (name && !seen.has(name)) {
      seen.add(name);
      orderedNames.push(name);
    }
  }

  if (orderedNames.length === 0) return null;

  const rows: MeasurementRow[] = orderedNames.map((name) => {
    const spec = specByName.get(name);
    const claim = claimByName.get(name);
    const check = checkByName.get(name);

    const before = check?.claimed_before ?? claim?.before ?? null;
    const op = check?.claimed_op ?? claim?.op ?? '→';
    const after = check?.claimed_after ?? claim?.after ?? null;
    const claimedDisplay = after
      ? before
        ? `${before} ${op} ${after}`
        : `${op} ${after}`
      : '— (未宣称)';

    const measuredDisplay = check?.measured ?? '—';
    const outcome: MeasurementRow['outcome'] = check?.outcome ?? 'pending';
    const toleranceFraction =
      check?.tolerance_fraction ?? spec?.tolerance_fraction ?? 0.1;
    const driftFraction = check?.drift_fraction ?? null;
    const isAnomaly = outcome !== 'match' && outcome !== 'pending';

    return {
      name,
      claimedDisplay,
      measuredDisplay,
      driftFraction,
      toleranceFraction,
      outcome,
      detail: check?.detail ?? null,
      command: check?.command ?? spec?.command ?? null,
      parser: check?.parser ?? spec?.parser ?? null,
      exitCode: check?.exit_code ?? null,
      isAnomaly,
    };
  });

  const matchedCount = rows.filter((r) => r.outcome === 'match').length;
  const anomalyCount = rows.filter((r) => r.isAnomaly).length;

  async function handleRunSandboxedRecheck() {
    setRechecking(true);
    setRecheckError(null);
    try {
      await api.runs.recordMeasurementChecks(runId, { execute: true });
      onRecheckSuccess?.();
    } catch (err) {
      setRecheckError(err instanceof ApiError ? err.message : '沙盒复测失败');
    } finally {
      setRechecking(false);
    }
  }

  return (
    <section
      data-testid="measurement-reconciliation-card"
      className="bg-[#11161f] border border-[#232c3d] rounded-2xl overflow-hidden min-w-0"
    >
      <div className="px-4 py-3 border-b border-[#232c3d] flex flex-wrap items-center justify-between gap-2 bg-[#0e131b]">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <BarChart3 className="w-4 h-4 text-cyan-400 shrink-0" />
          <h3 className="text-xs sm:text-sm font-semibold text-slate-100">
            量化基线对账表 (Measurement Reconciliation)
          </h3>
          <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
            一致 {matchedCount}/{rows.length}
          </span>
          {anomalyCount > 0 && (
            <span
              data-testid="measurement-anomaly-count"
              className="font-mono text-[10px] font-semibold px-2 py-0.5 rounded-full bg-red-500/20 border border-red-500/50 text-red-200"
            >
              异常 {anomalyCount} 项
            </span>
          )}
        </div>

        {isAdmin && specs.length > 0 && (
          <button
            type="button"
            disabled={rechecking}
            data-testid="run-measurement-recheck-btn"
            onClick={() => void handleRunSandboxedRecheck()}
            className="inline-flex items-center gap-1.5 min-h-[36px] md:min-h-[28px] px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#2d394f] text-[11px] font-medium text-cyan-300 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3 h-3 ${rechecking ? 'animate-spin' : ''}`} />
            <span>{rechecking ? '复测中...' : '沙盒复测对账'}</span>
          </button>
        )}
      </div>

      {recheckError && (
        <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-red-500/12 border border-red-500/35 text-xs text-red-300">
          {recheckError}
        </div>
      )}

      {/* Mobile Stacked Cards (< md) */}
      <div className="md:hidden divide-y divide-[#232c3d]/70">
        {rows.map((row) => {
          const meta = MEASUREMENT_OUTCOME_META[row.outcome];
          const driftLabel =
            row.driftFraction !== null
              ? `${(row.driftFraction * 100).toFixed(2)}%`
              : '—';
          const tolLabel = `±${(row.toleranceFraction * 100).toFixed(1)}%`;
          return (
            <div
              key={row.name}
              data-testid={`measurement-row-${row.name}`}
              data-measurement-outcome={row.outcome}
              data-measurement-anomaly={row.isAnomaly ? 'true' : 'false'}
              className={`p-3.5 space-y-2 text-xs min-w-0 ${meta.rowClass}`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-mono font-semibold text-slate-100 break-all">
                  {row.name}
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
                >
                  {row.outcome === 'match' ? (
                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                  ) : row.isAnomaly ? (
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                  ) : null}
                  {meta.label}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg bg-[#0b0e14] border border-[#232c3d] p-2 min-w-0">
                  <div className="text-[10px] text-slate-500">宣称值 (claimed)</div>
                  <div className="font-mono text-xs text-slate-200 break-all mt-0.5">
                    {row.claimedDisplay}
                  </div>
                </div>
                <div
                  className={`rounded-lg border p-2 min-w-0 ${
                    row.isAnomaly
                      ? 'bg-red-950/35 border-red-500/45'
                      : 'bg-[#0b0e14] border-[#232c3d]'
                  }`}
                >
                  <div className="text-[10px] text-slate-500">独立复测 (measured)</div>
                  <div
                    className={`font-mono text-xs break-all mt-0.5 ${
                      row.isAnomaly ? 'text-red-200 font-semibold' : 'text-emerald-200'
                    }`}
                  >
                    {row.measuredDisplay}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                <span
                  className={
                    row.isAnomaly ? 'text-red-300 font-semibold' : 'text-slate-400'
                  }
                >
                  漂移率: {driftLabel} (容差 {tolLabel})
                </span>
                {row.parser && (
                  <span className="px-1.5 py-0.2 rounded bg-[#161c28] border border-[#232c3d] text-[10px] text-slate-400">
                    parser:{row.parser}
                  </span>
                )}
              </div>

              {row.detail && (
                <div
                  className={`text-[11px] leading-relaxed break-words ${
                    row.isAnomaly ? 'text-red-200' : 'text-slate-400'
                  }`}
                >
                  {row.detail}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Desktop Table (>= md) */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-[#232c3d] bg-[#0b0e14]/50 text-[11px] text-slate-400">
              <th className="py-2.5 px-4">指标名 / 解析器</th>
              <th className="py-2.5 px-3">宣称基线 (claimed)</th>
              <th className="py-2.5 px-3">独立复测 (measured)</th>
              <th className="py-2.5 px-3">漂移率 (drift_fraction)</th>
              <th className="py-2.5 px-4">对账结论与明细</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#232c3d]/70">
            {rows.map((row) => {
              const meta = MEASUREMENT_OUTCOME_META[row.outcome];
              const driftLabel =
                row.driftFraction !== null
                  ? `${(row.driftFraction * 100).toFixed(2)}%`
                  : '—';
              const tolLabel = `±${(row.toleranceFraction * 100).toFixed(1)}%`;
              return (
                <tr
                  key={row.name}
                  data-testid={`measurement-row-desktop-${row.name}`}
                  data-measurement-outcome={row.outcome}
                  data-measurement-anomaly={row.isAnomaly ? 'true' : 'false'}
                  className={meta.rowClass}
                >
                  <td className="py-3 px-4 align-top">
                    <div className="font-mono font-semibold text-slate-100">
                      {row.name}
                    </div>
                    {row.parser && (
                      <div className="font-mono text-[10px] text-slate-500 mt-0.5">
                        parser: {row.parser}
                        {row.exitCode !== null ? ` · exit ${row.exitCode}` : ''}
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-3 font-mono text-slate-200 align-top">
                    {row.claimedDisplay}
                  </td>
                  <td
                    className={`py-3 px-3 font-mono align-top ${
                      row.isAnomaly ? 'text-red-200 font-bold' : 'text-emerald-200'
                    }`}
                  >
                    {row.measuredDisplay}
                  </td>
                  <td className="py-3 px-3 font-mono align-top tabular-nums">
                    <span
                      className={
                        row.isAnomaly
                          ? 'px-1.5 py-0.5 rounded bg-red-500/20 border border-red-500/45 text-red-200 font-bold'
                          : 'text-slate-300'
                      }
                    >
                      {driftLabel}
                    </span>
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      容差 {tolLabel}
                    </div>
                  </td>
                  <td className="py-3 px-4 align-top space-y-1">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
                    >
                      {row.outcome === 'match' ? (
                        <CheckCircle2 className="w-3 h-3 shrink-0" />
                      ) : row.isAnomaly ? (
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                      ) : null}
                      {meta.label}
                    </span>
                    {row.detail && (
                      <div
                        className={`text-[11px] leading-relaxed break-words ${
                          row.isAnomaly ? 'text-red-200' : 'text-slate-400'
                        }`}
                      >
                        {row.detail}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
