import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  GitBranch,
  Loader2,
  RefreshCw,
  Scissors,
  Sparkles,
} from 'lucide-react';
import type {
  DerivedSuitePreviewDTO,
  TestDerivationSource,
  TestSuiteDTO,
  TestVariantScope,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  TEST_CHECKPOINT_EXECUTION_MODE_META,
  TEST_CHECKPOINT_VERIFY_TYPE_LABELS,
  TEST_DERIVATION_SOURCE_META,
  TEST_STAGE_MODE_META,
  TEST_VARIANT_SCOPE_META,
} from '../utils';

interface SuiteDerivePreviewPanelProps {
  suite: TestSuiteDTO;
  initialVariantKey?: string;
  initialScope?: TestVariantScope;
}

type SourceFilter = 'all' | TestDerivationSource;

export function SuiteDerivePreviewPanel({
  suite,
  initialVariantKey,
  initialScope,
}: SuiteDerivePreviewPanelProps) {
  const variants = suite.variants ?? [];
  const [selectedVariantKey, setSelectedVariantKey] = useState<string>(() => {
    if (initialVariantKey !== undefined) return initialVariantKey;
    return variants[variants.length - 1]?.variant_key ?? '';
  });
  const [selectedScope, setSelectedScope] = useState<TestVariantScope>(() => {
    if (initialScope) return initialScope;
    const matched = variants.find(
      (v) => v.variant_key === (initialVariantKey ?? variants[variants.length - 1]?.variant_key),
    );
    return matched?.test_scope_default ?? 'full';
  });
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');

  const [preview, setPreview] = useState<DerivedSuitePreviewDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync when caller jumps from a specific variant card
  useEffect(() => {
    if (initialVariantKey !== undefined) {
      setSelectedVariantKey(initialVariantKey);
      const v = variants.find((x) => x.variant_key === initialVariantKey);
      setSelectedScope(initialScope ?? v?.test_scope_default ?? 'full');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialVariantKey, initialScope, suite.id]);

  const fetchPreview = useCallback(
    async (variantKey: string, scope: TestVariantScope) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.testHub.suites.previewDerived(suite.id, {
          ...(variantKey ? { variant_key: variantKey } : {}),
          scope,
        });
        setPreview(res);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '计算派生预览失败');
      } finally {
        setLoading(false);
      }
    },
    [suite.id],
  );

  useEffect(() => {
    void fetchPreview(selectedVariantKey, selectedScope);
  }, [fetchPreview, selectedVariantKey, selectedScope]);

  const handleVariantChange = (nextKey: string) => {
    setSelectedVariantKey(nextKey);
    const v = variants.find((x) => x.variant_key === nextKey);
    setSelectedScope(v?.test_scope_default ?? 'full');
  };

  const changedParamSet = useMemo(
    () => new Set(preview?.changed_params ?? []),
    [preview?.changed_params],
  );

  const effectiveParamEntries = useMemo(
    () => Object.entries(preview?.effective_params ?? {}),
    [preview?.effective_params],
  );

  return (
    <div data-testid="suite-derive-preview-panel" className="space-y-4 min-w-0">
      {/* Controls Card */}
      <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-3.5 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100">
              一键派生预览 (Derive Preview)
            </h3>
          </div>
          <button
            type="button"
            data-testid="derive-refresh-btn"
            onClick={() => void fetchPreview(selectedVariantKey, selectedScope)}
            className="min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-200 cursor-pointer shrink-0 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-sky-400' : ''}`} />
            <span>重新计算派生</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end min-w-0">
          {/* Variant Dropdown */}
          <div className="md:col-span-6 min-w-0">
            <label className="block text-[11px] font-medium text-slate-400 mb-1">
              选择目标渠道变体 (variant_key)
            </label>
            <select
              data-testid="derive-variant-select"
              value={selectedVariantKey}
              onChange={(e) => handleVariantChange(e.target.value)}
              className="w-full min-h-[44px] md:min-h-[38px] px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
            >
              <option value="">公共基线（不叠加任何渠道变体）</option>
              {variants.map((v) => (
                <option key={v.variant_key} value={v.variant_key}>
                  {v.variant_key} · {v.name}
                  {v.extends ? ` (extends ${v.extends})` : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Scope Instant Switcher (NO slow transition!) */}
          <div className="md:col-span-6 min-w-0">
            <label className="block text-[11px] font-medium text-slate-400 mb-1">
              派生执行范围 (scope)
            </label>
            <div className="grid grid-cols-2 gap-1.5 bg-[#0b0e14] p-1 rounded-xl border border-[#232c3d]">
              {(['full', 'delta_plus_smoke'] as const).map((sc) => {
                const active = selectedScope === sc;
                return (
                  <button
                    key={sc}
                    type="button"
                    data-testid={`derive-scope-${sc}`}
                    aria-pressed={active}
                    onClick={() => setSelectedScope(sc)}
                    className={`min-h-[44px] md:min-h-[34px] px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer whitespace-nowrap ${
                      active
                        ? sc === 'full'
                          ? 'bg-sky-500/20 border-sky-400 text-sky-100'
                          : 'bg-teal-500/20 border-teal-400 text-teal-100'
                        : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {sc === 'full' ? '全量 full' : '差量+冒烟'}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          data-testid="derive-error-alert"
          className="p-3.5 rounded-xl bg-red-500/12 border border-red-500/45 text-xs text-red-200 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          <span className="break-words">{error}</span>
        </div>
      )}

      {loading && !preview ? (
        <div className="py-14 bg-[#11161f] border border-[#232c3d] rounded-xl flex items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
          正在执行 Base + Variant 派生引擎计算...
        </div>
      ) : preview ? (
        <div className="space-y-4 min-w-0">
          {/* Summary Strip + Inheritance Chain + Effective Params + Pruned Stages */}
          <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-3.5 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <GitBranch className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                <span className="text-slate-400">生效继承链：</span>
                {preview.inheritance_chain.length > 0 ? (
                  preview.inheritance_chain.map((seg, idx) => (
                    <span key={seg} className="inline-flex items-center gap-1">
                      {idx > 0 && <ArrowRight className="w-3 h-3 text-slate-500" />}
                      <span
                        className={`px-2 py-0.5 rounded font-mono text-[11px] border ${
                          idx === preview.inheritance_chain.length - 1
                            ? 'bg-violet-500/20 border-violet-400/55 text-violet-100 font-semibold'
                            : 'bg-[#0b0e14] border-[#232c3d] text-slate-300'
                        }`}
                      >
                        {seg}
                      </span>
                    </span>
                  ))
                ) : (
                  <span className="font-mono text-slate-300">公共基线 (Base Only)</span>
                )}
              </div>

              <span
                data-testid="derive-active-scope-badge"
                className={`px-2.5 py-0.5 rounded-full font-mono text-[11px] font-semibold border ${TEST_VARIANT_SCOPE_META[preview.scope].bg} ${TEST_VARIANT_SCOPE_META[preview.scope].text} ${TEST_VARIANT_SCOPE_META[preview.scope].border}`}
              >
                {TEST_VARIANT_SCOPE_META[preview.scope].label}
              </span>
            </div>

            {/* KPI Counters */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="p-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d]">
                <div className="text-[10px] text-slate-500">纳入阶段 / 用例</div>
                <div className="font-mono text-sm font-bold text-slate-100 mt-0.5 tabular-nums">
                  {preview.summary.included_stages}/{preview.summary.total_stages} 阶段 ·{' '}
                  {preview.summary.included_cases} 用例
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#0b0e14] border border-amber-400/35">
                <div className="text-[10px] text-amber-300">本渠道覆写 (overridden)</div>
                <div className="font-mono text-sm font-bold text-amber-200 mt-0.5 tabular-nums">
                  {preview.summary.overridden_checkpoints} 项
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#0b0e14] border border-emerald-400/35">
                <div className="text-[10px] text-emerald-300">渠道新增 (added)</div>
                <div className="font-mono text-sm font-bold text-emerald-200 mt-0.5 tabular-nums">
                  {preview.summary.added_checkpoints} 项
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#0b0e14] border border-zinc-600/45">
                <div className="text-[10px] text-zinc-400">策略跳过 (not_applicable)</div>
                <div className="font-mono text-sm font-bold text-zinc-300 mt-0.5 tabular-nums">
                  {preview.summary.not_applicable_checkpoints} 项
                </div>
              </div>
            </div>

            {/* Effective Merged Params */}
            {effectiveParamEntries.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-slate-400">
                  最终合并参数 effective_params（高亮项为本渠道变更参数，所有模板变量均已展开为确定值）：
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {effectiveParamEntries.map(([k, v]) => {
                    const isChanged = changedParamSet.has(k);
                    return (
                      <span
                        key={k}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[11px] border max-w-full ${
                          isChanged
                            ? 'bg-amber-500/18 border-amber-400/55 text-amber-100 font-semibold'
                            : 'bg-[#0b0e14] border-[#232c3d] text-slate-300'
                        }`}
                      >
                        <span className={isChanged ? 'text-amber-200' : 'text-sky-300'}>{k}</span>
                        <span className="text-slate-500">=</span>
                        <span className="break-all">
                          {typeof v === 'string' ? `"${v}"` : String(v)}
                        </span>
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Pruned Stages Callout for delta_plus_smoke */}
            {preview.pruned_stage_keys.length > 0 && (
              <div
                data-testid="derive-pruned-stages-callout"
                className="p-3 rounded-xl bg-teal-500/10 border border-teal-500/35 text-xs text-teal-200 flex items-start gap-2"
              >
                <Scissors className="w-4 h-4 text-teal-300 shrink-0 mt-0.5" />
                <div className="space-y-0.5 min-w-0">
                  <div className="font-semibold">
                    差量+冒烟模式已自动剪枝 {preview.pruned_stage_keys.length} 个无变更非冒烟阶段
                  </div>
                  <div className="font-mono text-[11px] text-teal-200/85 break-words">
                    已剪枝阶段：{preview.pruned_stage_keys.join(', ')}
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Source Filter Pills (Instant Single-Active Highlight) */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `全部检查点 (${preview.summary.total_checkpoints})` },
                {
                  id: 'overridden',
                  label: `本渠道覆写 (${preview.summary.overridden_checkpoints})`,
                },
                { id: 'added', label: `渠道新增 (${preview.summary.added_checkpoints})` },
                {
                  id: 'not_applicable_by_variant',
                  label: `策略跳过 (${preview.summary.not_applicable_checkpoints})`,
                },
                {
                  id: 'base',
                  label: `基线继承 (${Math.max(
                    0,
                    preview.summary.applicable_checkpoints -
                      preview.summary.overridden_checkpoints -
                      preview.summary.added_checkpoints,
                  )})`,
                },
              ] as const
            ).map((pill) => {
              const active = sourceFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  data-testid={`derive-filter-${pill.id}`}
                  aria-pressed={active}
                  onClick={() => setSourceFilter(pill.id)}
                  className={`min-h-[40px] md:min-h-[32px] px-3 py-1 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-sky-500/20 border-sky-400 text-sky-100 font-semibold'
                      : 'bg-[#11161f] border-[#232c3d] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>

          {/* Expanded Concrete Stages -> Cases -> Checkpoints */}
          {preview.stages.length === 0 ? (
            <div className="py-10 bg-[#11161f] border border-dashed border-[#232c3d] rounded-xl text-center text-xs text-slate-500">
              当前派生范围下无纳入执行的阶段（请检查套件用例或切换至全量 full）
            </div>
          ) : (
            <div className="space-y-3.5 min-w-0">
              {preview.stages.map((stage, stageIdx) => {
                const modeMeta = TEST_STAGE_MODE_META[stage.mode];
                return (
                  <section
                    key={stage.stage_key}
                    data-testid={`derive-stage-${stage.stage_key}`}
                    className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-3 min-w-0"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#232c3d]">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="px-2 py-0.5 rounded bg-[#161c28] border border-[#2d394f] font-mono text-xs font-bold text-sky-300">
                          Stage #{stageIdx + 1}
                        </span>
                        <span className="text-sm font-semibold text-slate-100 break-words">
                          {stage.name}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          ({stage.stage_key})
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-mono border ${modeMeta.bg} ${modeMeta.text} ${modeMeta.border}`}
                        >
                          {modeMeta.shortLabel}
                        </span>
                        {stage.smoke && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-teal-500/15 border border-teal-500/35 text-teal-200">
                            smoke
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="space-y-3 min-w-0">
                      {stage.cases.map((tc) => {
                        const caseSrcMeta = TEST_DERIVATION_SOURCE_META[tc.derivation_source];
                        const visibleCheckpoints = tc.checkpoints.filter(
                          (cp) =>
                            sourceFilter === 'all' || cp.derivation_source === sourceFilter,
                        );
                        if (
                          sourceFilter !== 'all' &&
                          tc.checkpoints.length > 0 &&
                          visibleCheckpoints.length === 0
                        ) {
                          return null;
                        }

                        return (
                          <div
                            key={tc.case_key}
                            data-testid={`derive-case-${tc.case_key}`}
                            className={`rounded-xl border p-3.5 space-y-2.5 min-w-0 bg-[#0b0e14] ${caseSrcMeta.cardBorder}`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <span className="font-mono text-xs font-bold text-sky-300">
                                  {tc.case_key}
                                </span>
                                <span className="text-xs font-semibold text-slate-100 break-words">
                                  {tc.title}
                                </span>
                                {tc.smoke && (
                                  <span className="px-1.5 py-0.5 rounded bg-teal-500/15 border border-teal-500/35 font-mono text-[10px] text-teal-200">
                                    smoke
                                  </span>
                                )}
                              </div>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${caseSrcMeta.bg} ${caseSrcMeta.text} ${caseSrcMeta.border}`}
                              >
                                {caseSrcMeta.label}
                              </span>
                            </div>

                            {tc.skip_reason && (
                              <div className="px-2.5 py-1.5 rounded-lg bg-zinc-800/70 border border-zinc-700 text-[11px] text-zinc-300 break-words">
                                用例策略跳过原因：{tc.skip_reason}
                              </div>
                            )}

                            {visibleCheckpoints.length === 0 ? (
                              <div className="text-[11px] text-slate-500">
                                无结构化检查点（兼容传统用例指令执行模式）
                              </div>
                            ) : (
                              <div className="space-y-2 min-w-0">
                                {visibleCheckpoints.map((cp) => {
                                  const cpSrc = TEST_DERIVATION_SOURCE_META[cp.derivation_source];
                                  const modeInfo =
                                    TEST_CHECKPOINT_EXECUTION_MODE_META[cp.execution_mode];
                                  return (
                                    <div
                                      key={cp.checkpoint_key}
                                      data-testid={`derive-cp-${cp.checkpoint_key}`}
                                      className={`rounded-lg border p-3 space-y-1.5 text-xs min-w-0 bg-[#11161f] ${cpSrc.cardBorder}`}
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                          <span className="font-mono font-semibold text-slate-100">
                                            {cp.checkpoint_key}
                                          </span>
                                          <span className="text-slate-200 font-medium break-words">
                                            {cp.title}
                                          </span>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-1 shrink-0">
                                          <span
                                            data-testid={`derive-cp-source-${cp.checkpoint_key}`}
                                            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${cpSrc.bg} ${cpSrc.text} ${cpSrc.border}`}
                                          >
                                            {cpSrc.label}
                                          </span>
                                          <span
                                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${modeInfo.bg} ${modeInfo.text} ${modeInfo.border}`}
                                          >
                                            {modeInfo.shortLabel}
                                          </span>
                                          <span className="px-1.5 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-[10px] text-slate-400">
                                            {TEST_CHECKPOINT_VERIFY_TYPE_LABELS[cp.verify_type]}
                                          </span>
                                          {cp.smoke && (
                                            <span className="px-1.5 py-0.5 rounded bg-teal-500/15 text-teal-200 text-[10px] font-mono">
                                              smoke
                                            </span>
                                          )}
                                          {cp.evidence_required && (
                                            <span className="px-1.5 py-0.5 rounded bg-sky-500/12 text-sky-300 text-[10px]">
                                              必传证据
                                            </span>
                                          )}
                                        </div>
                                      </div>

                                      {cp.precondition && (
                                        <div className="text-[11px] text-slate-400 break-words">
                                          <span className="text-slate-500">前置条件：</span>
                                          {cp.precondition}
                                        </div>
                                      )}

                                      {cp.action && (
                                        <div className="text-[11px] text-slate-400 break-words">
                                          <span className="text-slate-500">操作步骤：</span>
                                          {cp.action}
                                        </div>
                                      )}

                                      <div className="text-[11px] text-emerald-200/95 bg-emerald-500/[0.06] border border-emerald-500/20 rounded px-2.5 py-1.5 break-words">
                                        <span className="text-emerald-400 font-semibold">
                                          确定期望值 (Expected)：
                                        </span>
                                        {cp.expected}
                                      </div>

                                      {cp.skip_reason && (
                                        <div className="text-[11px] text-zinc-300 bg-zinc-800/70 border border-zinc-700 rounded px-2.5 py-1.5 break-words">
                                          <span className="text-zinc-400 font-semibold">
                                            跳过原因：
                                          </span>
                                          {cp.skip_reason}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
