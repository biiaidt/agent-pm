import { useState, useEffect, type FormEvent } from 'react';
import {
  X,
  Play,
  RotateCcw,
  AlertCircle,
  AlertTriangle,
  Package,
  GitCommit,
  ShieldCheck,
  GitBranch,
  Tag,
  Trash2,
  Loader2,
  Hand,
  ArrowRight,
} from 'lucide-react';
import type {
  DeleteTestRunResponse,
  TestBuildArtifact,
  TestRerunMode,
  TestRunDTO,
  TestRunStatusResponse,
  TestSuiteDTO,
  TestVariantScope,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  extractTestRunConflict,
  type ExtractedTestRunConflict,
} from '../testRunConflict';
import {
  formatRelativeTime,
  TEST_RUN_STATUS_META,
  TEST_VARIANT_SCOPE_META,
} from '../utils';

function TestRunConflictCard({
  conflict,
  submitting,
  onJump,
  onForceNew,
}: {
  conflict: ExtractedTestRunConflict;
  submitting: boolean;
  onJump?: (testTaskId: string) => void;
  onForceNew: () => void;
}) {
  const existing = conflict.existingRun;
  const stMeta = TEST_RUN_STATUS_META[existing.status] ?? TEST_RUN_STATUS_META.queued;
  const isDuplicateRerun = conflict.code === 'DUPLICATE_RERUN_CONFLICT';

  return (
    <div
      role="alert"
      data-testid="test-run-conflict-card"
      className="rounded-xl bg-amber-500/12 border border-amber-400/50 p-3.5 space-y-2.5 text-xs"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
        <div className="min-w-0 space-y-1">
          <div className="font-semibold text-amber-100">
            {isDuplicateRerun
              ? '同父单同包已存在重测测试单（409 防重拦截）'
              : '已存在进行中的同套件/变体测试单（409 防重拦截）'}
          </div>
          <p className="text-[11px] text-amber-200/85 leading-relaxed">
            为避免并发重复建单浪费单号与测试槽位，系统已自动拦截本次新建。建议直接复用下方已有测试单：
          </p>
        </div>
      </div>

      <div className="p-2.5 rounded-lg bg-[#0b0e14]/90 border border-amber-400/30 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            data-testid="test-run-conflict-key"
            className="font-mono text-xs font-bold text-sky-300"
          >
            {existing.test_task_id}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/35 font-mono text-[10px] font-semibold text-indigo-200">
            Round {existing.round}
          </span>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium border ${stMeta.bg} ${stMeta.text} ${stMeta.border}`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${stMeta.dot}`} />
            {stMeta.label}
          </span>
          {existing.variant_key && (
            <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-400/40 font-mono text-[10px] text-violet-200">
              {existing.variant_key}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 font-mono">
          {existing.artifact.version && (
            <span>
              v{existing.artifact.version}
              {existing.artifact.build_number ? ` #${existing.artifact.build_number}` : ''}
            </span>
          )}
          {existing.created_at && <span>创建于 {formatRelativeTime(existing.created_at)}</span>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {onJump && (
          <button
            type="button"
            data-testid="test-run-conflict-jump-btn"
            onClick={() => onJump(existing.test_task_id)}
            className="flex-1 sm:flex-none min-h-[44px] md:min-h-[34px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold text-xs cursor-pointer whitespace-nowrap"
          >
            <span>一键查看 {existing.test_task_id}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          data-testid="test-run-conflict-force-btn"
          disabled={submitting}
          onClick={onForceNew}
          className="flex-1 sm:flex-none min-h-[44px] md:min-h-[34px] inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] disabled:opacity-50 border border-[#2d394f] text-slate-300 hover:text-slate-100 text-xs cursor-pointer whitespace-nowrap"
        >
          仍要强制并行新建
        </button>
      </div>
    </div>
  );
}

function serializeCommits(commits: TestBuildArtifact['commits'] | undefined): string {
  if (!commits || commits.length === 0) return '';
  return commits
    .map((c) => {
      if (typeof c === 'string') return c;
      const parts = [c.repo, c.sha, c.message].filter(Boolean);
      return parts.join(' | ');
    })
    .join('\n');
}

function parseCommitsText(raw: string): TestBuildArtifact['commits'] {
  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.map((line) => {
    if (line.includes('|')) {
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length >= 3) {
        return {
          ...(parts[0] ? { repo: parts[0] } : {}),
          sha: parts[1] || parts[0],
          ...(parts.slice(2).join(' | ') ? { message: parts.slice(2).join(' | ') } : {}),
        };
      }
      if (parts.length === 2) {
        return {
          repo: parts[0],
          sha: parts[1],
        };
      }
    }
    return line;
  });
}

// =====================================================================
// 1. Manual Launch Test Run Modal (AC-2)
// =====================================================================

interface CreateTestRunModalProps {
  open: boolean;
  projectId: string;
  suites: TestSuiteDTO[];
  defaultSuiteId?: string | null;
  onClose: () => void;
  onOpenExistingRun?: (testTaskId: string) => void;
  onCreated: (created: TestRunStatusResponse) => void;
}

export function CreateTestRunModal({
  open,
  projectId,
  suites,
  defaultSuiteId,
  onClose,
  onOpenExistingRun,
  onCreated,
}: CreateTestRunModalProps) {
  const enabledSuites = suites.filter((s) => s.enabled);
  const [suiteId, setSuiteId] = useState('');
  const [variantKey, setVariantKey] = useState('');
  const [scope, setScope] = useState<TestVariantScope>('full');
  const [specRef, setSpecRef] = useState('');
  const [version, setVersion] = useState('');
  const [buildNumber, setBuildNumber] = useState('');
  const [channel, setChannel] = useState('rc');
  const [installerUrl, setInstallerUrl] = useState('');
  const [sha256, setSha256] = useState('');
  const [commitsText, setCommitsText] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflictInfo, setConflictInfo] = useState<ExtractedTestRunConflict | null>(null);

  const selectedSuite = enabledSuites.find((s) => s.id === suiteId) ?? null;
  const availableVariants = selectedSuite?.variants ?? [];

  useEffect(() => {
    if (!open) return;
    const preferred =
      defaultSuiteId && enabledSuites.some((s) => s.id === defaultSuiteId)
        ? defaultSuiteId
        : enabledSuites[0]?.id ?? '';
    const prefSuite = enabledSuites.find((s) => s.id === preferred);
    const firstVar = prefSuite?.variants?.[0];
    setSuiteId(preferred);
    setVariantKey(firstVar ? firstVar.variant_key : '');
    setScope(firstVar?.test_scope_default ?? 'full');
    setSpecRef('');
    setVersion('');
    setBuildNumber('');
    setChannel('rc');
    setInstallerUrl('');
    setSha256('');
    setCommitsText('');
    setNote('');
    setError(null);
    setConflictInfo(null);
    // Intentionally omit `suites` from deps so background polling never resets user input
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultSuiteId]);

  if (!open) return null;

  function handleSuiteChange(nextSuiteId: string) {
    setSuiteId(nextSuiteId);
    const nextSuite = enabledSuites.find((s) => s.id === nextSuiteId);
    const firstVar = nextSuite?.variants?.[0];
    setVariantKey(firstVar ? firstVar.variant_key : '');
    setScope(firstVar?.test_scope_default ?? 'full');
  }

  function handleVariantChange(nextKey: string) {
    setVariantKey(nextKey);
    const matched = availableVariants.find((v) => v.variant_key === nextKey);
    setScope(matched?.test_scope_default ?? 'full');
  }

  async function submitCreateRun(forceNew = false) {
    if (!suiteId) {
      setError('请先选择要执行的测试套件 (Suite)');
      return;
    }
    if (!version.trim()) {
      setError('请填写正式包版本号 (version)');
      return;
    }
    const cleanSha = sha256.trim();
    if (cleanSha && !/^[A-Fa-f0-9]{64}$/.test(cleanSha)) {
      setError(`SHA-256 必须为 64 位十六进制字符（当前 ${cleanSha.length} 位）`);
      return;
    }

    setSubmitting(true);
    setError(null);
    setConflictInfo(null);
    try {
      const res = await api.testHub.runs.create(projectId, {
        suite_id: suiteId,
        ...(variantKey.trim() ? { variant_key: variantKey.trim() } : {}),
        scope,
        ...(specRef.trim() ? { spec_ref: specRef.trim() } : {}),
        artifact: {
          version: version.trim(),
          ...(buildNumber.trim() ? { build_number: buildNumber.trim() } : {}),
          ...(channel.trim() ? { channel: channel.trim() } : {}),
          ...(installerUrl.trim() ? { installer_url: installerUrl.trim() } : {}),
          ...(cleanSha ? { sha256: cleanSha } : {}),
          commits: parseCommitsText(commitsText),
        },
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(forceNew ? { force_new: true } : {}),
      });
      onCreated(res);
    } catch (err) {
      const conflict = extractTestRunConflict(err);
      if (conflict) {
        setConflictInfo(conflict);
      } else {
        setError(err instanceof ApiError ? err.message : '发起测试失败');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await submitCreateRun(false);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/70 backdrop-blur-xs md:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        data-testid="create-test-run-modal"
        className="w-full md:max-w-xl h-[100dvh] md:h-auto md:max-h-[92dvh] bg-[#11161f] md:border border-[#232c3d] md:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="px-4 md:px-5 py-3.5 border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Package className="w-4 h-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              发起正式包测试 (Create Test Run)
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer shrink-0"
          >
            <X className="w-5 h-5 md:w-4 md:h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-3.5">
            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                选择测试套件 (Test Suite) *
              </label>
              {enabledSuites.length > 0 ? (
                <select
                  data-testid="create-run-suite-select"
                  value={suiteId}
                  onChange={(e) => handleSuiteChange(e.target.value)}
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                >
                  {enabledSuites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.suite_key} · {s.stage_count ?? 0} 阶段 / {s.case_count ?? 0} 用例
                      {(s.variants?.length ?? 0) > 0 ? ` · ${s.variants.length} 变体` : ''})
                    </option>
                  ))}
                </select>
              ) : (
                <div className="px-3 py-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                  当前项目暂无已启用的测试套件，请先在「用例库与流水线编排」中新建或导入 Suite。
                </div>
              )}
            </div>

            {/* APM-14 AC-2: Variant / Scope / Spec Ref */}
            <div className="p-3.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-3">
              <div className="text-[11px] font-semibold text-violet-300 flex items-center gap-1.5">
                <GitBranch className="w-3.5 h-3.5 shrink-0" />
                <span>渠道变体、派生范围与需求基线 (Variant / Scope / Spec Ref)</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] font-medium text-slate-400 mb-1">
                    目标渠道变体 (variant_key)
                  </label>
                  <select
                    data-testid="create-run-variant-select"
                    value={variantKey}
                    onChange={(e) => handleVariantChange(e.target.value)}
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-violet-500/70"
                  >
                    <option value="">公共基线（无变体）</option>
                    {availableVariants.map((v) => (
                      <option key={v.variant_key} value={v.variant_key}>
                        {v.variant_key} · {v.name} (默认 {v.test_scope_default ?? 'full'})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-medium text-slate-400 mb-1 flex items-center gap-1">
                    <Tag className="w-3 h-3 text-slate-400" />
                    <span>来源规格版本 (spec_ref · 可选)</span>
                  </label>
                  <input
                    data-testid="create-run-specref-input"
                    value={specRef}
                    onChange={(e) => setSpecRef(e.target.value)}
                    placeholder="如 specs/v3.2.0@a1b2c3d 或 Git Tag"
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[10px] font-medium text-slate-400">
                  派生范围 (scope · 随变体自动默认，支持手动覆盖)
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['full', 'delta_plus_smoke'] as const).map((sc) => {
                    const active = scope === sc;
                    const meta = TEST_VARIANT_SCOPE_META[sc];
                    return (
                      <button
                        key={sc}
                        type="button"
                        data-testid={`create-run-scope-${sc}`}
                        aria-pressed={active}
                        onClick={() => setScope(sc)}
                        className={`min-h-[44px] p-2.5 rounded-xl text-left cursor-pointer ${
                          active
                            ? sc === 'full'
                              ? 'bg-sky-500/18 border-2 border-sky-400 text-sky-100'
                              : 'bg-teal-500/18 border-2 border-teal-400 text-teal-100'
                            : 'bg-[#11161f] border border-[#232c3d] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <div className="text-xs font-semibold whitespace-nowrap">
                          {meta.shortLabel}
                        </div>
                        <div className="text-[10px] opacity-80 mt-0.5 line-clamp-2">
                          {sc === 'full' ? '执行全部适用检查点' : '差量变更 + 冒烟核心'}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  版本号 (version) *
                </label>
                <input
                  data-testid="create-run-version-input"
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                  placeholder="如 3.1.0"
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  构建号 (build_number)
                </label>
                <input
                  data-testid="create-run-build-input"
                  value={buildNumber}
                  onChange={(e) => setBuildNumber(e.target.value)}
                  placeholder="如 3100"
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  发布渠道 (channel)
                </label>
                <input
                  data-testid="create-run-channel-input"
                  value={channel}
                  onChange={(e) => setChannel(e.target.value)}
                  placeholder="如 rc / stable / beta"
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                安装包地址 (installer_url)
              </label>
              <input
                data-testid="create-run-url-input"
                value={installerUrl}
                onChange={(e) => setInstallerUrl(e.target.value)}
                placeholder="https://artifacts.example.com/app-3.1.0-3100.dmg"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] font-medium text-slate-400">
                  安装包校验值 (sha256 · 64 位 Hex)
                </label>
                {sha256.trim() && (
                  <span className="text-[10px] font-mono text-slate-500">
                    {sha256.trim().length}/64
                  </span>
                )}
              </div>
              <input
                data-testid="create-run-sha256-input"
                value={sha256}
                onChange={(e) => setSha256(e.target.value)}
                placeholder="可选，64 位十六进制 SHA-256 摘要"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1 flex items-center gap-1">
                <GitCommit className="w-3.5 h-3.5 text-sky-400" />
                <span>包含提交记录 (commits · 每行一条 SHA 或 repo | sha | message)</span>
              </label>
              <textarea
                data-testid="create-run-commits-input"
                rows={3}
                value={commitsText}
                onChange={(e) => setCommitsText(e.target.value)}
                placeholder={'如:\ndesktop-app | a1b2c3d | feat: add installer signature check'}
                className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                发版测试备注 (note)
              </label>
              <input
                data-testid="create-run-note-input"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="如 RC1 候选发版首轮全量验证"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-300"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
          </div>

          {conflictInfo && (
            <div className="shrink-0 px-4 md:px-5 pt-3 pb-1 border-t border-amber-400/25 bg-[#0e131b]">
              <TestRunConflictCard
                conflict={conflictInfo}
                submitting={submitting}
                onJump={onOpenExistingRun}
                onForceNew={() => void submitCreateRun(true)}
              />
            </div>
          )}

          <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg text-xs font-medium text-slate-300 bg-[#161c28] md:bg-transparent border border-[#232c3d] md:border-transparent hover:bg-[#161c28] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="create-run-submit-btn"
              disabled={submitting || enabledSuites.length === 0}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              {submitting ? '冻结快照并发起中...' : '立即发起测试'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// =====================================================================
// 2. One-Click Multi-Round Rerun Modal (AC-2: default full + optional from_failed)
// =====================================================================

interface RerunTestRunModalProps {
  open: boolean;
  parentRun: TestRunDTO | null;
  suites?: TestSuiteDTO[];
  onClose: () => void;
  onOpenExistingRun?: (testTaskId: string) => void;
  onCreated: (created: TestRunStatusResponse) => void;
}

export function RerunTestRunModal({
  open,
  parentRun,
  suites = [],
  onClose,
  onOpenExistingRun,
  onCreated,
}: RerunTestRunModalProps) {
  // Initialize state synchronously from parentRun so Frame #1 is pre-populated
  // and no passive effect can race with user toggles.
  const [rerunMode, setRerunMode] = useState<TestRerunMode>('full');
  const [variantKey, setVariantKey] = useState(() => parentRun?.variant_key ?? '');
  const [scope, setScope] = useState<TestVariantScope>(() => parentRun?.scope ?? 'full');
  const [specRef, setSpecRef] = useState(() => parentRun?.spec_ref ?? '');
  const [version, setVersion] = useState(() => parentRun?.artifact.version ?? '');
  const [buildNumber, setBuildNumber] = useState(() => parentRun?.artifact.build_number ?? '');
  const [channel, setChannel] = useState(() => parentRun?.artifact.channel ?? '');
  const [installerUrl, setInstallerUrl] = useState(
    () => parentRun?.artifact.installer_url ?? '',
  );
  const [sha256, setSha256] = useState(() => parentRun?.artifact.sha256 ?? '');
  const [commitsText, setCommitsText] = useState(() =>
    serializeCommits(parentRun?.artifact.commits),
  );
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflictInfo, setConflictInfo] = useState<ExtractedTestRunConflict | null>(null);

  const canResumeFromFailed = parentRun?.status === 'blocked';
  const parentId = parentRun?.id ?? null;
  const parentSuite = suites.find((s) => s.id === parentRun?.suite_id) ?? null;
  const availableVariants = parentSuite?.variants ?? [];

  useEffect(() => {
    if (!open || !parentRun) return;
    setRerunMode('full');
    setVariantKey(parentRun.variant_key ?? '');
    setScope(parentRun.scope ?? 'full');
    setSpecRef(parentRun.spec_ref ?? '');
    setVersion(parentRun.artifact.version ?? '');
    setBuildNumber(parentRun.artifact.build_number ?? '');
    setChannel(parentRun.artifact.channel ?? '');
    setInstallerUrl(parentRun.artifact.installer_url ?? '');
    setSha256(parentRun.artifact.sha256 ?? '');
    setCommitsText(serializeCommits(parentRun.artifact.commits));
    setNote('');
    setError(null);
    setConflictInfo(null);
    // Only reset when switching to a different parentRun id or reopening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, parentId]);

  if (!open || !parentRun) return null;

  const nextRound = parentRun.round + 1;

  function handleRerunVariantChange(nextKey: string) {
    setVariantKey(nextKey);
    const matched = availableVariants.find((v) => v.variant_key === nextKey);
    if (matched) {
      setScope(matched.test_scope_default ?? 'full');
    }
  }

  async function submitRerun(forceNew = false) {
    if (!parentRun) return;
    if (!version.trim()) {
      setError('请填写正式包版本号 (version)');
      return;
    }
    const cleanSha = sha256.trim();
    if (cleanSha && !/^[A-Fa-f0-9]{64}$/.test(cleanSha)) {
      setError(`SHA-256 必须为 64 位十六进制字符（当前 ${cleanSha.length} 位）`);
      return;
    }

    setSubmitting(true);
    setError(null);
    setConflictInfo(null);
    try {
      const res = await api.testHub.runs.rerun(parentRun.test_task_id, {
        rerun_mode: rerunMode,
        ...(variantKey.trim() ? { variant_key: variantKey.trim() } : {}),
        scope,
        ...(specRef.trim() ? { spec_ref: specRef.trim() } : {}),
        artifact: {
          version: version.trim(),
          ...(buildNumber.trim() ? { build_number: buildNumber.trim() } : {}),
          ...(channel.trim() ? { channel: channel.trim() } : {}),
          ...(installerUrl.trim() ? { installer_url: installerUrl.trim() } : {}),
          ...(cleanSha ? { sha256: cleanSha } : {}),
          commits: parseCommitsText(commitsText),
        },
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(forceNew ? { force_new: true } : {}),
      });
      onCreated(res);
    } catch (err) {
      const conflict = extractTestRunConflict(err);
      if (conflict) {
        setConflictInfo(conflict);
      } else {
        setError(err instanceof ApiError ? err.message : '发起新一轮重测失败');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await submitRerun(false);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/70 backdrop-blur-xs md:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        data-testid="rerun-test-run-modal"
        className="w-full md:max-w-2xl h-[100dvh] md:h-auto md:max-h-[92dvh] bg-[#11161f] md:border border-[#232c3d] md:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="px-4 md:px-5 py-3.5 border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <RotateCcw className="w-4 h-4 text-sky-400 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-100 truncate">
                发起重测 · Round {nextRound}
              </h3>
            </div>
            <p className="text-[11px] text-slate-400 truncate mt-0.5">
              父运行：<span className="font-mono text-sky-300">{parentRun.test_task_id}</span> (Round{' '}
              {parentRun.round}) · {parentRun.suite_name}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer shrink-0"
          >
            <X className="w-5 h-5 md:w-4 md:h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-4">
            {/* Rerun Mode Switch: Default FULL, Optional FROM_FAILED */}
            <div className="space-y-2">
              <label className="block text-[11px] font-medium text-slate-300">
                重测执行模式 (rerun_mode)
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  data-testid="rerun-mode-full"
                  aria-pressed={rerunMode === 'full'}
                  onClick={() => setRerunMode('full')}
                  className={`min-h-[44px] p-3 rounded-xl text-left cursor-pointer ${
                    rerunMode === 'full'
                      ? 'bg-sky-500/15 border-2 border-sky-400 text-sky-100'
                      : 'bg-[#0b0e14] border border-[#232c3d] text-slate-400 hover:bg-[#161c28]/60 hover:text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold whitespace-nowrap">
                      全量重跑 (full)
                    </span>
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded font-mono whitespace-nowrap shrink-0 ${
                        rerunMode === 'full'
                          ? 'bg-sky-500/30 text-sky-100 border border-sky-400/50 font-semibold'
                          : 'bg-[#161c28] text-slate-400 border border-[#232c3d]'
                      }`}
                    >
                      {rerunMode === 'full' ? '已选中 · 默认' : '默认推荐'}
                    </span>
                  </div>
                  <p
                    className={`text-[11px] mt-1.5 leading-relaxed ${
                      rerunMode === 'full' ? 'text-sky-100/80' : 'text-slate-500'
                    }`}
                  >
                    对新构建正式包从阶段 1 完整回归验证，防止修复引入前序回归问题。
                  </p>
                </button>

                <button
                  type="button"
                  data-testid="rerun-mode-from-failed"
                  aria-pressed={rerunMode === 'from_failed'}
                  disabled={!canResumeFromFailed}
                  onClick={() => {
                    if (canResumeFromFailed) setRerunMode('from_failed');
                  }}
                  className={`min-h-[44px] p-3 rounded-xl text-left ${
                    !canResumeFromFailed
                      ? 'bg-[#0b0e14]/50 border border-[#232c3d] text-slate-500 opacity-60 cursor-not-allowed'
                      : rerunMode === 'from_failed'
                        ? 'bg-violet-500/20 border-2 border-violet-400 text-violet-100 cursor-pointer'
                        : 'bg-[#0b0e14] border border-[#232c3d] text-slate-400 hover:bg-[#161c28]/60 hover:text-slate-200 cursor-pointer'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold whitespace-nowrap">
                      从失败阻断阶段续跑
                    </span>
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded font-mono whitespace-nowrap shrink-0 ${
                        rerunMode === 'from_failed'
                          ? 'bg-violet-500/30 text-violet-100 border border-violet-400/50 font-semibold'
                          : 'bg-[#161c28] text-slate-400 border border-[#232c3d]'
                      }`}
                    >
                      {rerunMode === 'from_failed' ? '已选中 · from_failed' : 'from_failed'}
                    </span>
                  </div>
                  <p
                    className={`text-[11px] mt-1.5 leading-relaxed ${
                      rerunMode === 'from_failed' ? 'text-violet-100/85' : 'text-slate-500'
                    }`}
                  >
                    {canResumeFromFailed
                      ? '继承阻断阶段前已通过/告警的快照结果，直接从失败阻断阶段加速续跑。'
                      : '仅父运行处于失败阻断 (blocked) 状态时可启用断点续跑。'}
                  </p>
                </button>
              </div>
            </div>

            {/* APM-14 AC-2: Rerun Variant / Scope / Spec Ref */}
            <div className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-2.5">
              <div className="text-[11px] font-semibold text-violet-300 flex items-center gap-1.5">
                <GitBranch className="w-3.5 h-3.5 shrink-0" />
                <span>变体与派生范围（默认承接父运行，可按需调整）</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-medium text-slate-400 mb-1">
                    渠道变体 (variant_key)
                  </label>
                  {availableVariants.length > 0 ? (
                    <select
                      data-testid="rerun-variant-select"
                      value={variantKey}
                      onChange={(e) => handleRerunVariantChange(e.target.value)}
                      className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-violet-500/70"
                    >
                      <option value="">公共基线（无变体）</option>
                      {availableVariants.map((v) => (
                        <option key={v.variant_key} value={v.variant_key}>
                          {v.variant_key} · {v.name}
                        </option>
                      ))}
                      {variantKey &&
                        !availableVariants.some((v) => v.variant_key === variantKey) && (
                          <option value={variantKey}>{variantKey} (历史变体)</option>
                        )}
                    </select>
                  ) : (
                    <input
                      data-testid="rerun-variant-select"
                      value={variantKey}
                      onChange={(e) => setVariantKey(e.target.value)}
                      placeholder="无变体（留空）"
                      className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-violet-500/70"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-[10px] font-medium text-slate-400 mb-1">
                    来源规格版本 (spec_ref · 可选)
                  </label>
                  <input
                    data-testid="rerun-specref-input"
                    value={specRef}
                    onChange={(e) => setSpecRef(e.target.value)}
                    placeholder="如 specs/v3.2.0@a1b2c3d"
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {(['full', 'delta_plus_smoke'] as const).map((sc) => {
                  const active = scope === sc;
                  return (
                    <button
                      key={sc}
                      type="button"
                      data-testid={`rerun-scope-${sc}`}
                      aria-pressed={active}
                      onClick={() => setScope(sc)}
                      className={`min-h-[44px] md:min-h-[34px] px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer whitespace-nowrap ${
                        active
                          ? sc === 'full'
                            ? 'bg-sky-500/20 border-sky-400 text-sky-100'
                            : 'bg-teal-500/20 border-teal-400 text-teal-100'
                          : 'bg-[#11161f] border-[#232c3d] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {sc === 'full' ? '全量 full' : '差量+冒烟 delta_plus_smoke'}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  新正式包信息（默认继承上一轮，可按修复后新包更新）
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[10px] font-medium text-slate-400 mb-1">
                    版本号 (version) *
                  </label>
                  <input
                    data-testid="rerun-version-input"
                    value={version}
                    onChange={(e) => setVersion(e.target.value)}
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-medium text-slate-400 mb-1">
                    新构建号 (build_number)
                  </label>
                  <input
                    data-testid="rerun-build-input"
                    value={buildNumber}
                    onChange={(e) => setBuildNumber(e.target.value)}
                    placeholder="如 3101"
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-medium text-slate-400 mb-1">
                    发布渠道 (channel)
                  </label>
                  <input
                    data-testid="rerun-channel-input"
                    value={channel}
                    onChange={(e) => setChannel(e.target.value)}
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-medium text-slate-400 mb-1">
                  新安装包地址 (installer_url)
                </label>
                <input
                  data-testid="rerun-url-input"
                  value={installerUrl}
                  onChange={(e) => setInstallerUrl(e.target.value)}
                  className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                />
              </div>

              <div>
                <label className="block text-[10px] font-medium text-slate-400 mb-1">
                  新包 SHA-256 (64 位 Hex)
                </label>
                <input
                  data-testid="rerun-sha256-input"
                  value={sha256}
                  onChange={(e) => setSha256(e.target.value)}
                  className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                />
              </div>

              <div>
                <label className="block text-[10px] font-medium text-slate-400 mb-1">
                  修复提交记录 (commits)
                </label>
                <textarea
                  data-testid="rerun-commits-input"
                  rows={2}
                  value={commitsText}
                  onChange={(e) => setCommitsText(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                重测说明 (note)
              </label>
              <input
                data-testid="rerun-note-input"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={`如 修复关联单后发起 Round ${nextRound} 回归验证`}
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-300"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
          </div>

          {conflictInfo && (
            <div className="shrink-0 px-4 md:px-5 pt-3 pb-1 border-t border-amber-400/25 bg-[#0e131b]">
              <TestRunConflictCard
                conflict={conflictInfo}
                submitting={submitting}
                onJump={onOpenExistingRun}
                onForceNew={() => void submitRerun(true)}
              />
            </div>
          )}

          <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg text-xs font-medium text-slate-300 bg-[#161c28] md:bg-transparent border border-[#232c3d] md:border-transparent hover:bg-[#161c28] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="rerun-submit-btn"
              disabled={submitting}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {submitting ? '正在创建新一轮测试...' : `启动 Round ${nextRound} 重测`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// =====================================================================
// 3. Delete Test Run Confirmation Modal (APM-28 AC-3 / AC-4)
//    - Never one-click deletes; shows full run/artifact/execution summary
//    - Strong protection for active (running / queued / waiting_for_human) runs
//    - APM-17 polling anti-flush guard: resets ONLY on (open, runId) change
//    - Mobile bottom drawer & desktop centered modal, touch targets >= 44px
// =====================================================================

export function isActiveProtectedTestRun(
  run: Pick<TestRunDTO, 'status' | 'counts'> | null,
  waitingHumanCountOverride?: number,
): boolean {
  if (!run) return false;
  const waitingHuman = waitingHumanCountOverride ?? run.counts?.waiting_for_human ?? 0;
  return run.status === 'running' || run.status === 'queued' || waitingHuman > 0;
}

export function canConfirmDeleteTestRun(options: {
  run: Pick<TestRunDTO, 'test_task_id' | 'status' | 'counts'> | null;
  waitingHumanCountOverride?: number;
  ackChecked: boolean;
  confirmText: string;
  submitting: boolean;
}): boolean {
  const { run, waitingHumanCountOverride, ackChecked, confirmText, submitting } = options;
  if (!run || submitting) return false;
  if (!isActiveProtectedTestRun(run, waitingHumanCountOverride)) return true;
  return (
    ackChecked &&
    confirmText.trim().toUpperCase() === run.test_task_id.trim().toUpperCase()
  );
}

export interface DeleteTestRunModalProps {
  open: boolean;
  run: TestRunDTO | null;
  executionCount?: number;
  artifactCount?: number;
  waitingHumanCount?: number;
  onClose: () => void;
  onDeleted: (deleted: DeleteTestRunResponse) => Promise<void> | void;
}

export function DeleteTestRunModal({
  open,
  run,
  executionCount,
  artifactCount,
  waitingHumanCount,
  onClose,
  onDeleted,
}: DeleteTestRunModalProps) {
  const [ackChecked, setAckChecked] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runId = run?.id ?? null;

  // APM-17 guard: reset confirmation inputs ONLY when opening or targeting a different run ID.
  // Background 4s/5s polling produces fresh `run` object references with the same `run.id`,
  // so user checkbox/text input state is never wiped or closed during polling.
  useEffect(() => {
    if (!open) return;
    setAckChecked(false);
    setConfirmText('');
    setSubmitting(false);
    setError(null);
  }, [open, runId]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  if (!open || !run) return null;

  const effectiveExecCount = executionCount ?? run.counts?.total ?? 0;
  const effectiveArtifactCount = artifactCount ?? run.artifact_count ?? 0;
  const effectiveWaitingHuman = waitingHumanCount ?? run.counts?.waiting_for_human ?? 0;
  const activeProtected = isActiveProtectedTestRun(run, effectiveWaitingHuman);
  const confirmEnabled = canConfirmDeleteTestRun({
    run,
    waitingHumanCountOverride: effectiveWaitingHuman,
    ackChecked,
    confirmText,
    submitting,
  });
  const stMeta = TEST_RUN_STATUS_META[run.status];

  async function handleConfirmDelete(e: FormEvent) {
    e.preventDefault();
    if (!run || !confirmEnabled) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.testHub.runs.delete(run.test_task_id);
      await onDeleted(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除测试单失败，请稍后重试');
      setSubmitting(false);
    }
  }

  return (
    <div
      data-testid="delete-test-run-modal-backdrop"
      className="fixed inset-0 z-[70] flex items-end md:items-center justify-center bg-black/75 backdrop-blur-xs md:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-test-run-modal-title"
        data-testid="delete-test-run-modal"
        className="w-full md:max-w-lg max-h-[92dvh] bg-[#11161f] border-t md:border border-red-500/35 rounded-t-2xl md:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 md:px-5 py-3.5 border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-red-500/15 border border-red-500/40 flex items-center justify-center shrink-0">
              <Trash2 className="w-3.5 h-3.5 text-red-400" />
            </div>
            <h3
              id="delete-test-run-modal-title"
              className="text-sm font-semibold text-slate-100 truncate"
            >
              确认删除测试单
            </h3>
          </div>
          <button
            type="button"
            data-testid="delete-run-close-btn"
            disabled={submitting}
            onClick={onClose}
            aria-label="关闭删除确认弹窗"
            className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] disabled:opacity-40 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5 md:w-4 md:h-4" />
          </button>
        </div>

        <form onSubmit={handleConfirmDelete} className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-3.5 min-w-0">
            {/* Run Summary Card */}
            <div
              data-testid="delete-run-summary"
              className="p-3.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-2.5 text-xs min-w-0"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  data-testid="delete-run-target-id"
                  className="font-mono text-sm font-bold text-sky-400"
                >
                  {run.test_task_id}
                </span>
                <span className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/35 font-mono text-[11px] font-semibold text-indigo-200">
                  Round {run.round}
                </span>
                <span
                  data-testid="delete-run-target-status"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${stMeta.bg} ${stMeta.text} ${stMeta.border}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${stMeta.dot}`} />
                  {stMeta.label}
                </span>
                {effectiveWaitingHuman > 0 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/55 text-[11px] font-semibold text-amber-200">
                    <Hand className="w-3 h-3" />
                    待人工配合 ({effectiveWaitingHuman})
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-[#232c3d]/70">
                <div className="min-w-0">
                  <span className="text-[10px] text-slate-500 block">版本号 / 渠道变体</span>
                  <span className="font-mono text-slate-200 break-words">
                    v{run.artifact.version}
                    {run.artifact.build_number ? ` #${run.artifact.build_number}` : ''}
                    {run.artifact.channel ? ` · ${run.artifact.channel}` : ''}
                    {run.variant_key ? ` · 变体 ${run.variant_key}` : ' · 公共基线'}
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] text-slate-500 block">包含数据摘要</span>
                  <span
                    data-testid="delete-run-counts-summary"
                    className="font-mono text-slate-200 tabular-nums"
                  >
                    {effectiveExecCount} 条执行项 · {effectiveArtifactCount} 个证据附件
                  </span>
                </div>
              </div>

              <div className="text-[11px] text-slate-400 truncate">
                所属套件：{run.suite_name} ({run.suite_key})
              </div>
            </div>

            {/* Permanent Cleanup & Ticket Preservation Notice */}
            <div
              data-testid="delete-run-impact-notice"
              className="p-3 rounded-xl bg-red-500/10 border border-red-500/35 text-xs text-red-200 leading-relaxed flex items-start gap-2.5"
            >
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <p className="min-w-0 break-words">
                删除后本测试单、执行记录及证据附件将被永久清理且不可恢复；
                <strong className="text-slate-100 font-semibold">
                  研发台已生成的关联修复 Ticket 不会被删除
                </strong>
                （仅安全解绑来源引用）。
              </p>
            </div>

            {/* Active Run Strong Protection */}
            {activeProtected && (
              <div
                data-testid="delete-run-active-protection"
                className="p-3.5 rounded-xl bg-amber-500/12 border border-amber-400/50 space-y-3"
              >
                <div className="flex items-start gap-2 text-xs text-amber-100 leading-relaxed">
                  <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold text-amber-200">
                      活跃测试单强保护警示
                    </div>
                    <p className="text-[11px] text-amber-100/90 break-words">
                      当前测试单处于
                      {run.status === 'running'
                        ? '「运行中」'
                        : run.status === 'queued'
                          ? '「排队中」'
                          : '活跃'}
                      状态
                      {effectiveWaitingHuman > 0
                        ? `，且包含 ${effectiveWaitingHuman} 条待人工配合挂起项`
                        : ''}
                      。删除后在途跑测 Worker 迟到的心跳与上报将收到 404，请先完成下方双项确认：
                    </p>
                  </div>
                </div>

                <label className="flex items-start gap-2.5 min-h-[44px] py-1.5 px-2.5 rounded-lg bg-[#0b0e14]/80 border border-amber-500/35 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    data-testid="delete-run-confirm-checkbox"
                    checked={ackChecked}
                    disabled={submitting}
                    onChange={(e) => setAckChecked(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded accent-red-500 shrink-0 cursor-pointer"
                  />
                  <span className="text-xs text-slate-200 leading-snug">
                    我已确认停止该活跃测试单并知晓删除后数据不可恢复
                  </span>
                </label>

                <div className="space-y-1.5">
                  <label
                    htmlFor="delete-run-confirm-input"
                    className="block text-[11px] font-medium text-amber-200"
                  >
                    请输入测试单号{' '}
                    <code className="px-1.5 py-0.5 rounded bg-[#0b0e14] border border-amber-400/40 font-mono text-sky-300">
                      {run.test_task_id}
                    </code>{' '}
                    以激活删除按钮：
                  </label>
                  <input
                    id="delete-run-confirm-input"
                    data-testid="delete-run-confirm-input"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={submitting}
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    placeholder={`输入 ${run.test_task_id}`}
                    className="w-full min-h-[44px] md:min-h-[38px] px-3 py-2 rounded-lg bg-[#0b0e14] border border-amber-400/45 text-base md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-red-400"
                  />
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                data-testid="delete-run-error"
                className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-red-500/10 border border-red-500/35 text-xs text-red-300"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="break-words min-w-0">{error}</span>
              </div>
            )}
          </div>

          {/* Sticky Mobile-Safe Footer */}
          <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex items-center justify-end gap-2.5">
            <button
              type="button"
              data-testid="delete-run-cancel-btn"
              disabled={submitting}
              onClick={onClose}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-[36px] px-4 py-2 rounded-lg text-xs font-medium text-slate-300 bg-[#161c28] md:bg-transparent border border-[#232c3d] md:border-transparent hover:bg-[#161c28] disabled:opacity-40 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="delete-run-confirm-btn"
              disabled={!confirmEnabled}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-45 disabled:hover:bg-red-600 text-white font-semibold text-xs cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>正在删除...</span>
                </>
              ) : (
                <>
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>确认删除</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
