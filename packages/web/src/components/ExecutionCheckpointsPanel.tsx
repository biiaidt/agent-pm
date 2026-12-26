import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Image as ImageIcon,
  ListChecks,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type {
  FrozenTestCheckpoint,
  TestArtifactDTO,
  TestCheckpointResultDTO,
  TestExecutionDTO,
} from '@agent-pm/shared';
import {
  classifyHumanArtifact,
  toAttachmentDownloadUrl,
} from '../humanArtifacts';
import {
  TEST_CHECKPOINT_EXECUTION_MODE_META,
  TEST_CHECKPOINT_RESULT_STATUS_META,
  TEST_CHECKPOINT_VERIFY_TYPE_LABELS,
  TEST_DERIVATION_SOURCE_META,
} from '../utils';
import type { LightboxImageItem } from './ImageLightbox';

interface ExecutionCheckpointsPanelProps {
  execution: TestExecutionDTO;
  allRunArtifacts: TestArtifactDTO[];
  onOpenImageGallery: (items: LightboxImageItem[], activeIndex: number) => void;
  onOpenLogArtifact: (artifactId: string) => void;
  highlightedCheckpointKey?: string | null;
}

type CheckpointDisplayStatus =
  | 'passed'
  | 'warning'
  | 'failed'
  | 'skipped'
  | 'pending'
  | 'not_applicable_by_variant'
  | 'pending_manual_signoff';

type CheckpointFilter = 'all' | CheckpointDisplayStatus;

interface MergedCheckpointRow {
  checkpoint_key: string;
  title: string;
  precondition: string;
  action: string;
  expected: string;
  verify_type: FrozenTestCheckpoint['verify_type'];
  execution_mode: FrozenTestCheckpoint['execution_mode'];
  required: boolean;
  evidence_required: boolean;
  smoke: boolean;
  applicable: boolean;
  derivation_source: FrozenTestCheckpoint['derivation_source'];
  skip_reason: string | null;
  displayStatus: CheckpointDisplayStatus;
  observed: string;
  artifactIds: string[];
}

function sortWeight(status: CheckpointDisplayStatus): number {
  switch (status) {
    case 'failed':
      return 0;
    case 'warning':
      return 1;
    case 'pending_manual_signoff':
      return 2;
    case 'skipped':
      return 3;
    case 'passed':
      return 4;
    case 'pending':
      return 5;
    case 'not_applicable_by_variant':
      return 6;
  }
}

function StatusIcon({ status }: { status: CheckpointDisplayStatus }) {
  switch (status) {
    case 'passed':
      return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
    case 'warning':
      return <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
    case 'failed':
      return <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />;
    case 'pending_manual_signoff':
      return <UserCheck className="w-3.5 h-3.5 text-fuchsia-300 shrink-0" />;
    case 'not_applicable_by_variant':
      return <Ban className="w-3.5 h-3.5 text-zinc-500 shrink-0" />;
    default:
      return <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />;
  }
}

export function ExecutionCheckpointsPanel({
  execution,
  allRunArtifacts,
  onOpenImageGallery,
  onOpenLogArtifact,
  highlightedCheckpointKey,
}: ExecutionCheckpointsPanelProps) {
  const [statusFilter, setStatusFilter] = useState<CheckpointFilter>('all');

  const artifactsById = useMemo(() => {
    const map = new Map<string, TestArtifactDTO>();
    for (const a of allRunArtifacts) map.set(a.id, a);
    return map;
  }, [allRunArtifacts]);

  const rows = useMemo((): MergedCheckpointRow[] => {
    const frozen = execution.snapshot.checkpoints ?? [];
    const resultMap = new Map<string, TestCheckpointResultDTO>();
    for (const r of execution.manual_checkpoint_results ?? []) {
      resultMap.set(r.checkpoint_key, r);
    }
    for (const r of execution.checkpoint_results ?? []) {
      resultMap.set(r.checkpoint_key, r);
    }

    const list: MergedCheckpointRow[] = frozen.map((cp) => {
      const res = resultMap.get(cp.checkpoint_key);
      const isNotApplicable =
        cp.applicable === false || cp.derivation_source === 'not_applicable_by_variant';

      let displayStatus: CheckpointDisplayStatus;
      if (isNotApplicable) {
        displayStatus = 'not_applicable_by_variant';
      } else if (res) {
        displayStatus = res.status;
      } else if (cp.execution_mode === 'manual_signoff') {
        displayStatus = 'pending_manual_signoff';
      } else {
        displayStatus = 'pending';
      }

      return {
        checkpoint_key: cp.checkpoint_key,
        title: cp.title,
        precondition: cp.precondition ?? '',
        action: cp.action ?? '',
        expected: cp.expected,
        verify_type: cp.verify_type ?? 'other',
        execution_mode: cp.execution_mode ?? 'automated',
        required: cp.required ?? true,
        evidence_required: cp.evidence_required ?? false,
        smoke: cp.smoke ?? false,
        applicable: !isNotApplicable,
        derivation_source: cp.derivation_source ?? 'base',
        skip_reason: res?.skip_reason ?? cp.skip_reason ?? null,
        displayStatus,
        observed: res?.observed ?? '',
        artifactIds: res?.artifact_ids ?? [],
      };
    });

    // Include any extra checkpoint_results not in snapshot (defensive)
    const seenKeys = new Set(list.map((r) => r.checkpoint_key));
    for (const r of execution.checkpoint_results ?? []) {
      if (seenKeys.has(r.checkpoint_key)) continue;
      list.push({
        checkpoint_key: r.checkpoint_key,
        title: r.checkpoint_key,
        precondition: '',
        action: '',
        expected: '—',
        verify_type: 'other',
        execution_mode: 'automated',
        required: true,
        evidence_required: false,
        smoke: false,
        applicable: true,
        derivation_source: 'base',
        skip_reason: r.skip_reason ?? null,
        displayStatus: r.status,
        observed: r.observed ?? '',
        artifactIds: r.artifact_ids ?? [],
      });
    }

    // Pin failed & warning items at top while keeping relative order within same tier
    return list
      .map((item, originalIdx) => ({ item, originalIdx }))
      .sort((a, b) => {
        const diff = sortWeight(a.item.displayStatus) - sortWeight(b.item.displayStatus);
        return diff !== 0 ? diff : a.originalIdx - b.originalIdx;
      })
      .map((x) => x.item);
  }, [execution]);

  // Legacy runs with 0 checkpoints stay 100% clean
  if (rows.length === 0) return null;

  const applicableRows = rows.filter((r) => r.applicable);
  const manualSignoffRows = rows.filter(
    (r) => r.applicable && r.execution_mode === 'manual_signoff',
  );
  const notApplicableRows = rows.filter((r) => !r.applicable);

  const counts = useMemo(() => {
    const c = {
      all: rows.length,
      passed: 0,
      warning: 0,
      failed: 0,
      skipped: 0,
      not_applicable_by_variant: 0,
      pending_manual_signoff: 0,
      pending: 0,
    };
    for (const r of rows) c[r.displayStatus] += 1;
    return c;
  }, [rows]);

  const filteredRows = useMemo(() => {
    if (statusFilter === 'all') return applicableRows;
    if (statusFilter === 'not_applicable_by_variant') return notApplicableRows;
    return rows.filter((r) => r.displayStatus === statusFilter);
  }, [rows, applicableRows, notApplicableRows, statusFilter]);

  // Collect all image artifacts referenced by checkpoints for gallery navigation
  const allImageArtifacts = useMemo(() => {
    const imgs: LightboxImageItem[] = [];
    const seen = new Set<string>();
    for (const a of allRunArtifacts) {
      const isImage = classifyHumanArtifact(a.filename, a.mime_type, a.kind) === 'image';
      if (isImage && !seen.has(a.id)) {
        seen.add(a.id);
        imgs.push({
          id: a.id,
          src: a.download_url,
          downloadHref: toAttachmentDownloadUrl(a.download_url),
          filename: a.filename,
          kindLabel: a.kind === 'storyboard' ? '分镜图' : '测试截图',
          sizeBytes: a.size_bytes,
        });
      }
    }
    return imgs;
  }, [allRunArtifacts]);

  function renderEvidenceButtons(artifactIds: string[], cpKey: string) {
    if (artifactIds.length === 0) {
      return <span className="text-[11px] text-slate-600">—</span>;
    }
    return (
      <div className="flex flex-wrap gap-1.5">
        {artifactIds.map((aid) => {
          const art = artifactsById.get(aid);
          if (!art) {
            return (
              <span
                key={aid}
                className="px-1.5 py-0.5 rounded bg-[#161c28] font-mono text-[10px] text-slate-400"
              >
                {aid.slice(0, 8)}
              </span>
            );
          }
          const category = classifyHumanArtifact(art.filename, art.mime_type, art.kind);
          if (category === 'image') {
            const galleryIdx = Math.max(
              0,
              allImageArtifacts.findIndex((x) => x.id === art.id),
            );
            return (
              <button
                key={aid}
                type="button"
                data-testid={`cp-evidence-img-${cpKey}-${art.filename}`}
                onClick={() => onOpenImageGallery(allImageArtifacts, galleryIdx)}
                className="min-h-[44px] md:min-h-[28px] inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/45 text-[11px] font-mono text-sky-200 cursor-pointer max-w-[180px]"
                title={`点击灯箱查看大图：${art.filename}`}
              >
                <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{art.filename}</span>
              </button>
            );
          }
          if (category === 'text') {
            return (
              <button
                key={aid}
                type="button"
                data-testid={`cp-evidence-log-${cpKey}-${art.filename}`}
                onClick={() => onOpenLogArtifact(art.id)}
                className="min-h-[44px] md:min-h-[28px] inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/14 hover:bg-cyan-500/24 border border-cyan-400/45 text-[11px] font-mono text-cyan-200 cursor-pointer max-w-[180px]"
                title={`点击分页日志查看器阅读：${art.filename}`}
              >
                <FileText className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{art.filename}</span>
              </button>
            );
          }
          return (
            <a
              key={aid}
              href={toAttachmentDownloadUrl(art.download_url)}
              download={art.filename}
              data-testid={`cp-evidence-bin-${cpKey}-${art.filename}`}
              className="min-h-[44px] md:min-h-[28px] inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/14 hover:bg-amber-500/24 border border-amber-400/45 text-[11px] font-mono text-amber-200 max-w-[180px]"
              title={`点击下载附件：${art.filename}`}
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{art.filename}</span>
            </a>
          );
        })}
      </div>
    );
  }

  return (
    <section
      data-testid="execution-checkpoints-panel"
      className="bg-[#11161f] border border-[#232c3d] rounded-xl p-3.5 sm:p-4 space-y-3.5 min-w-0"
    >
      {/* Header & Coverage Summary */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs sm:text-sm font-semibold text-slate-100 flex items-center gap-2">
            <ListChecks className="w-4 h-4 text-sky-400 shrink-0" />
            <span>逐条检查点「期望值 vs 实测值」核验对照表</span>
          </h3>
          <span className="font-mono text-[11px] text-slate-400 tabular-nums">
            适用 {applicableRows.length} 项 · 策略跳过 {notApplicableRows.length} 项
          </span>
        </div>

        {/* Coverage Summary Bar + Quick Filter Pills (Instant Single-Active Highlight) */}
        <div
          data-testid="checkpoint-coverage-bar"
          className="flex flex-wrap items-center gap-1.5"
        >
          {(
            [
              { id: 'all' as const, label: '全部适用', count: applicableRows.length },
              { id: 'failed' as const, label: '失败', count: counts.failed },
              { id: 'warning' as const, label: '警告', count: counts.warning },
              { id: 'passed' as const, label: '通过', count: counts.passed },
              { id: 'skipped' as const, label: '跳过', count: counts.skipped },
              {
                id: 'pending_manual_signoff' as const,
                label: '待人工签核',
                count: counts.pending_manual_signoff,
              },
              {
                id: 'not_applicable_by_variant' as const,
                label: '策略不适用',
                count: counts.not_applicable_by_variant,
              },
            ] as const
          ).map((pill) => {
            const active = statusFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                data-testid={`cp-filter-${pill.id}`}
                aria-pressed={active}
                onClick={() => setStatusFilter(pill.id)}
                className={`min-h-[40px] md:min-h-[30px] px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
                  active
                    ? pill.id === 'failed'
                      ? 'bg-red-500/25 border-red-400 text-red-100'
                      : pill.id === 'warning'
                        ? 'bg-amber-500/25 border-amber-400 text-amber-100'
                        : pill.id === 'passed'
                          ? 'bg-emerald-500/22 border-emerald-400 text-emerald-100'
                          : pill.id === 'pending_manual_signoff'
                            ? 'bg-fuchsia-500/22 border-fuchsia-400 text-fuchsia-100'
                            : 'bg-sky-500/22 border-sky-400 text-sky-100'
                    : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                <span>{pill.label}</span>
                <span className="font-mono text-[10px] px-1 rounded bg-black/30 tabular-nums">
                  {pill.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Desktop Structured 7-Column Table */}
      {filteredRows.length === 0 ? (
        <div className="py-8 rounded-xl bg-[#0b0e14] border border-dashed border-[#232c3d] text-center text-xs text-slate-500">
          当前筛选条件下无匹配检查点
        </div>
      ) : (
        <>
          <div className="hidden md:block overflow-x-auto rounded-xl border border-[#232c3d] bg-[#0b0e14]">
            <table
              data-testid="checkpoints-comparison-table"
              className="w-full text-left border-collapse text-xs"
            >
              <thead>
                <tr className="bg-[#11161f] border-b border-[#232c3d] text-[11px] text-slate-400">
                  <th className="py-2.5 px-3 font-semibold w-[21%]">编号 & 标题</th>
                  <th className="py-2.5 px-2.5 font-semibold w-[9%]">校验类型</th>
                  <th className="py-2.5 px-2.5 font-semibold w-[12%]">前置条件</th>
                  <th className="py-2.5 px-3 font-semibold w-[21%]">期望值 (Expected)</th>
                  <th className="py-2.5 px-3 font-semibold w-[21%]">AI 实测观测值 (Observed)</th>
                  <th className="py-2.5 px-2.5 font-semibold w-[8%]">状态</th>
                  <th className="py-2.5 px-2.5 font-semibold w-[8%]">关联证据</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1a2232]">
                {filteredRows.map((row) => {
                  const stMeta = TEST_CHECKPOINT_RESULT_STATUS_META[row.displayStatus];
                  const modeMeta = TEST_CHECKPOINT_EXECUTION_MODE_META[row.execution_mode];
                  const srcMeta = TEST_DERIVATION_SOURCE_META[row.derivation_source];
                  const isHighlighted = highlightedCheckpointKey === row.checkpoint_key;

                  return (
                    <tr
                      key={row.checkpoint_key}
                      data-testid={`cp-row-${row.checkpoint_key}`}
                      className={`align-top ${stMeta.rowBg} ${
                        isHighlighted ? 'ring-2 ring-inset ring-sky-400' : ''
                      }`}
                    >
                      <td className="py-2.5 px-3 space-y-1">
                        <div className="font-mono text-[11px] font-bold text-sky-300 break-words">
                          {row.checkpoint_key}
                        </div>
                        <div className="text-slate-100 font-medium break-words leading-snug">
                          {row.title}
                        </div>
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {row.derivation_source !== 'base' && (
                            <span
                              className={`px-1.5 py-0.2 rounded text-[10px] border ${srcMeta.bg} ${srcMeta.text} ${srcMeta.border}`}
                            >
                              {srcMeta.label}
                            </span>
                          )}
                          {row.smoke && (
                            <span className="px-1.5 py-0.2 rounded bg-teal-500/15 text-teal-200 font-mono text-[10px]">
                              smoke
                            </span>
                          )}
                          {row.evidence_required && (
                            <span className="px-1.5 py-0.2 rounded bg-sky-500/12 text-sky-300 text-[10px]">
                              必传证据
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-2.5 space-y-1">
                        <span className="inline-block px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-[10px] text-slate-300 whitespace-nowrap">
                          {TEST_CHECKPOINT_VERIFY_TYPE_LABELS[row.verify_type]}
                        </span>
                        <div>
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-mono border whitespace-nowrap ${modeMeta.bg} ${modeMeta.text} ${modeMeta.border}`}
                          >
                            {modeMeta.shortLabel}
                          </span>
                        </div>
                      </td>

                      <td className="py-2.5 px-2.5 text-[11px] text-slate-400 break-words leading-relaxed">
                        {row.precondition || '—'}
                      </td>

                      <td className="py-2.5 px-3 space-y-1">
                        <div className="text-emerald-200/95 break-words leading-relaxed">
                          {row.expected}
                        </div>
                        {row.action && (
                          <div className="text-[10px] text-slate-500 break-words">
                            操作：{row.action}
                          </div>
                        )}
                      </td>

                      <td className="py-2.5 px-3">
                        {row.observed ? (
                          <div
                            className={`break-words leading-relaxed whitespace-pre-wrap ${
                              row.displayStatus === 'failed'
                                ? 'text-red-200 font-medium'
                                : row.displayStatus === 'warning'
                                  ? 'text-amber-100'
                                  : 'text-slate-200'
                            }`}
                          >
                            {row.observed}
                          </div>
                        ) : row.skip_reason ? (
                          <div className="text-zinc-400 italic break-words">
                            跳过原因：{row.skip_reason}
                          </div>
                        ) : (
                          <span className="text-slate-500 italic">尚未上报实测值</span>
                        )}
                      </td>

                      <td className="py-2.5 px-2.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border whitespace-nowrap ${stMeta.bg} ${stMeta.text} ${stMeta.border}`}
                        >
                          <StatusIcon status={row.displayStatus} />
                          {stMeta.label}
                        </span>
                      </td>

                      <td className="py-2.5 px-2.5">
                        {renderEvidenceButtons(row.artifactIds, row.checkpoint_key)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Single-Column Expected vs Observed Cards (375x812 Zero Overflow) */}
          <div
            data-testid="checkpoints-mobile-cards"
            className="md:hidden space-y-2.5 min-w-0"
          >
            {filteredRows.map((row) => {
              const stMeta = TEST_CHECKPOINT_RESULT_STATUS_META[row.displayStatus];
              const modeMeta = TEST_CHECKPOINT_EXECUTION_MODE_META[row.execution_mode];
              const srcMeta = TEST_DERIVATION_SOURCE_META[row.derivation_source];
              return (
                <article
                  key={row.checkpoint_key}
                  data-testid={`cp-mobile-card-${row.checkpoint_key}`}
                  className={`rounded-xl border border-[#232c3d] p-3 space-y-2.5 min-w-0 bg-[#0b0e14] ${stMeta.rowBg}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-mono text-xs font-bold text-sky-300 break-all">
                        {row.checkpoint_key}
                      </div>
                      <div className="text-xs font-semibold text-slate-100 break-words">
                        {row.title}
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 whitespace-nowrap ${stMeta.bg} ${stMeta.text} ${stMeta.border}`}
                    >
                      <StatusIcon status={row.displayStatus} />
                      {stMeta.label}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1.5 text-[10px]">
                    <span className="px-1.5 py-0.5 rounded bg-[#161c28] text-slate-300">
                      {TEST_CHECKPOINT_VERIFY_TYPE_LABELS[row.verify_type]}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded font-mono border ${modeMeta.bg} ${modeMeta.text} ${modeMeta.border}`}
                    >
                      {modeMeta.shortLabel}
                    </span>
                    {row.derivation_source !== 'base' && (
                      <span
                        className={`px-1.5 py-0.5 rounded border ${srcMeta.bg} ${srcMeta.text} ${srcMeta.border}`}
                      >
                        {srcMeta.label}
                      </span>
                    )}
                  </div>

                  {row.precondition && (
                    <div className="text-[11px] text-slate-400 break-words">
                      <span className="text-slate-500">前置条件：</span>
                      {row.precondition}
                    </div>
                  )}

                  <div className="space-y-1.5 min-w-0">
                    <div className="p-2.5 rounded-lg bg-emerald-500/[0.06] border border-emerald-500/25 text-xs min-w-0">
                      <div className="text-[10px] font-semibold text-emerald-400 mb-0.5">
                        期望值 (Expected)
                      </div>
                      <div className="text-emerald-100 break-words leading-relaxed">
                        {row.expected}
                      </div>
                    </div>

                    <div className="p-2.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs min-w-0">
                      <div className="text-[10px] font-semibold text-sky-300 mb-0.5">
                        AI 实测观测值 (Observed)
                      </div>
                      <div
                        className={`break-words leading-relaxed whitespace-pre-wrap ${
                          row.displayStatus === 'failed'
                            ? 'text-red-200 font-medium'
                            : row.displayStatus === 'warning'
                              ? 'text-amber-100'
                              : 'text-slate-200'
                        }`}
                      >
                        {row.observed || row.skip_reason || '尚未上报实测值'}
                      </div>
                    </div>
                  </div>

                  {row.artifactIds.length > 0 && (
                    <div className="pt-1 border-t border-[#1e2738]">
                      <div className="text-[10px] text-slate-400 mb-1.5">关联证据：</div>
                      {renderEvidenceButtons(row.artifactIds, row.checkpoint_key)}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </>
      )}

      {/* Dedicated Section 1: manual_signoff 真机签核项 */}
      {manualSignoffRows.length > 0 && (
        <div
          data-testid="drawer-manual-signoff-section"
          className="p-3.5 rounded-xl bg-fuchsia-500/[0.07] border border-fuchsia-400/40 space-y-2.5 min-w-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-fuchsia-200 flex items-center gap-1.5">
              <UserCheck className="w-4 h-4 text-fuchsia-300 shrink-0" />
              <span>外部授权/支付配合检查点 (manual_signoff · {manualSignoffRows.length} 项)</span>
            </h4>
            <span className="text-[11px] text-fuchsia-200/80">
              仅限测试主导拉起的外部授权/支付配合，完成后由执行器自动采集日志与真值校验
            </span>
          </div>

          <div className="space-y-2">
            {manualSignoffRows.map((row) => {
              const stMeta = TEST_CHECKPOINT_RESULT_STATUS_META[row.displayStatus];
              return (
                <div
                  key={row.checkpoint_key}
                  className="p-2.5 rounded-lg bg-[#0b0e14] border border-fuchsia-400/30 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 text-xs min-w-0"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-bold text-fuchsia-300">
                        {row.checkpoint_key}
                      </span>
                      <span className="font-semibold text-slate-100 break-words">
                        {row.title}
                      </span>
                    </div>
                    <div className="text-[11px] text-emerald-300/90 break-words">
                      期望：{row.expected}
                    </div>
                    <div className="text-[11px] text-slate-300 break-words">
                      签核实测：{row.observed || '等待管理员在顶部人工配合区签核'}
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 self-start ${stMeta.bg} ${stMeta.text} ${stMeta.border}`}
                  >
                    <StatusIcon status={row.displayStatus} />
                    {stMeta.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Dedicated Section 2: not_applicable_by_variant 策略跳过项 */}
      {notApplicableRows.length > 0 && (
        <div
          data-testid="drawer-not-applicable-section"
          className="p-3.5 rounded-xl bg-zinc-900/65 border border-zinc-700/70 space-y-2.5 min-w-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-zinc-300 flex items-center gap-1.5">
              <Ban className="w-4 h-4 text-zinc-400 shrink-0" />
              <span>
                策略不适用 / 变体跳过项 (not_applicable_by_variant · {notApplicableRows.length} 项)
              </span>
            </h4>
            <span className="text-[11px] text-zinc-500">
              由渠道变体 when 条件或 disable 规则自动排除，不计入失败
            </span>
          </div>

          <div className="space-y-1.5">
            {notApplicableRows.map((row) => (
              <div
                key={row.checkpoint_key}
                className="p-2.5 rounded-lg bg-[#0b0e14] border border-zinc-800 text-xs space-y-1 min-w-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-mono text-zinc-300 font-semibold">
                    {row.checkpoint_key} · {row.title}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 font-mono text-[10px] text-zinc-400">
                    策略跳过
                  </span>
                </div>
                <div className="text-[11px] text-zinc-400 break-words">
                  跳过原因：{row.skip_reason || '变体策略标记为不适用'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
