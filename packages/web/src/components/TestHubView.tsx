import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  FlaskConical,
  Play,
  RotateCcw,
  Plus,
  Upload,
  Download,
  RefreshCw,
  Search,
  Pencil,
  Trash2,
  ArrowUp,
  ArrowDown,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  Layers,
  Power,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ArrowRight,
  Package,
  GitBranch,
  Sparkles,
  Hand,
  Tag,
  ChevronDown,
  ChevronRight,
  ListChecks,
  Eye,
  EyeOff,
} from 'lucide-react';
import type {
  DeleteTestRunResponse,
  HumanQueueCounts,
  ProjectDTO,
  TaskDTO,
  TestCaseDTO,
  TestRunDTO,
  TestStageDTO,
  TestSuiteDTO,
  TestVariantScope,
  WaitingHumanExecutionDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { isAbortError } from '../humanQueueState';
import { buildTestRunHref, isPlainLeftClick, type TestHubSection } from '../routing';
import { filterTestHubRuns, getTestRunReasonBanner } from '../testRunConflict';
import {
  formatRelativeTime,
  TEST_CHECKPOINT_EXECUTION_MODE_META,
  TEST_CHECKPOINT_VERIFY_TYPE_LABELS,
  TEST_FAILURE_POLICY_META,
  TEST_RERUN_MODE_META,
  TEST_RUN_STATUS_META,
  TEST_STAGE_MODE_META,
  TEST_VARIANT_SCOPE_META,
} from '../utils';
import { PriorityBadge } from './Badges';
import {
  CaseFormModal,
  StageFormModal,
  SuiteFormModal,
  SuiteJsonModal,
} from './TestSuiteModals';
import {
  CreateTestRunModal,
  DeleteTestRunModal,
  RerunTestRunModal,
} from './TestRunModals';
import { TestRunDetailView } from './TestRunDetailView';
import { SuiteVariantsPanel } from './SuiteVariantsPanel';
import { SuiteDerivePreviewPanel } from './SuiteDerivePreviewPanel';
import { TestHubHumanQueueView } from './TestHubHumanQueueView';

type SuiteSubTab = 'pipeline' | 'variants' | 'preview';

interface TestHubViewProps {
  project: ProjectDTO;
  tasks: TaskDTO[];
  isAdmin: boolean;
  activeSection: TestHubSection;
  activeTestTaskId: string | null;
  activeSuiteId: string | null;
  waitingHumanExecutions: WaitingHumanExecutionDTO[];
  initialExecutionId?: string | null;
  onClearInitialFocus?: () => void;
  onNavigateSection: (section: TestHubSection) => void;
  onOpenRun: (testTaskId: string, executionId?: string) => void;
  onCloseRun: () => void;
  onSelectSuite: (suiteId: string | null) => void;
  onSelectTask: (taskKey: string) => void;
  onProjectResolved?: (projectId: string) => void;
  onDataMutated?: () => Promise<void> | void;
  onHumanCountsSynced?: (projectId: string, counts: HumanQueueCounts) => void;
}

export function TestHubView({
  project,
  tasks,
  isAdmin,
  activeSection,
  activeTestTaskId,
  activeSuiteId,
  waitingHumanExecutions,
  initialExecutionId,
  onClearInitialFocus,
  onNavigateSection,
  onOpenRun,
  onCloseRun,
  onSelectSuite,
  onSelectTask,
  onProjectResolved,
  onDataMutated,
  onHumanCountsSynced,
}: TestHubViewProps) {
  const [suiteSubTab, setSuiteSubTab] = useState<SuiteSubTab>('pipeline');
  const [derivePreviewTarget, setDerivePreviewTarget] = useState<{
    variantKey?: string;
    scope?: TestVariantScope;
  }>({});
  const [expandedCaseIds, setExpandedCaseIds] = useState<Record<string, boolean>>({});

  // Suites & active suite detail
  const [suites, setSuites] = useState<TestSuiteDTO[]>([]);
  const [selectedSuiteId, setSelectedSuiteId] = useState<string | null>(null);
  const [rawSuiteDetail, setSuiteDetail] = useState<TestSuiteDTO | null>(null);
  const [loadingSuites, setLoadingSuites] = useState(false);
  const [loadingSuiteDetail, setLoadingSuiteDetail] = useState(false);

  // Runs list
  const [runs, setRuns] = useState<TestRunDTO[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [pendingFocusExecId, setPendingFocusExecId] = useState<string | null>(null);

  // Runs filters
  const [runStatusFilter, setRunStatusFilter] = useState<string>('all');
  const [runSuiteFilter, setRunSuiteFilter] = useState<string>('all');
  const [hideCanceledRuns, setHideCanceledRuns] = useState<boolean>(false);
  const [runSearch, setRunSearch] = useState('');

  // Feedback banners
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Modals
  const [showSuiteModal, setShowSuiteModal] = useState(false);
  const [editingSuite, setEditingSuite] = useState<TestSuiteDTO | null>(null);
  const [showStageModal, setShowStageModal] = useState(false);
  const [editingStage, setEditingStage] = useState<TestStageDTO | null>(null);
  const [showCaseModal, setShowCaseModal] = useState(false);
  const [targetStageForCase, setTargetStageForCase] = useState<TestStageDTO | null>(null);
  const [editingCase, setEditingCase] = useState<TestCaseDTO | null>(null);
  const [jsonModalState, setJsonModalState] = useState<{
    open: boolean;
    mode: 'import' | 'export';
    targetSuite: TestSuiteDTO | null;
  }>({ open: false, mode: 'import', targetSuite: null });

  const [showCreateRunModal, setShowCreateRunModal] = useState(false);
  const [createRunDefaultSuiteId, setCreateRunDefaultSuiteId] = useState<string | null>(null);
  const [rerunParentRun, setRerunParentRun] = useState<TestRunDTO | null>(null);
  const [deleteTargetRun, setDeleteTargetRun] = useState<TestRunDTO | null>(null);

  // Delete confirmations
  const [confirmDeleteSuiteId, setConfirmDeleteSuiteId] = useState<string | null>(null);
  const [confirmDeleteStageId, setConfirmDeleteStageId] = useState<string | null>(null);
  const [confirmDeleteCaseId, setConfirmDeleteCaseId] = useState<string | null>(null);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);

  const activeProjectIdRef = useRef(project.id);
  activeProjectIdRef.current = project.id;
  const suitesAbortRef = useRef<AbortController | null>(null);
  const suitesSeqRef = useRef(0);
  const suiteDetailAbortRef = useRef<AbortController | null>(null);
  const suiteDetailSeqRef = useRef(0);
  const runsAbortRef = useRef<AbortController | null>(null);
  const runsSeqRef = useRef(0);

  const loadSuites = useCallback(
    async (preferredSuiteId?: string, silent = false) => {
      const targetProjectId = project.id;
      suitesAbortRef.current?.abort();
      const controller = new AbortController();
      suitesAbortRef.current = controller;
      const seq = ++suitesSeqRef.current;

      const isStale = () =>
        controller.signal.aborted ||
        suitesSeqRef.current !== seq ||
        activeProjectIdRef.current !== targetProjectId;

      if (!silent) setLoadingSuites(true);
      try {
        const res = await api.testHub.suites.list(targetProjectId, {
          signal: controller.signal,
        });
        if (isStale()) return;
        const scopedSuites = res.suites.filter((s) => s.project_id === targetProjectId);
        setSuites(scopedSuites);
        setSelectedSuiteId((prev) => {
          if (preferredSuiteId && scopedSuites.some((s) => s.id === preferredSuiteId)) {
            return preferredSuiteId;
          }
          if (prev && scopedSuites.some((s) => s.id === prev)) return prev;
          return scopedSuites[0]?.id ?? null;
        });
      } catch (err) {
        if (isAbortError(err) || isStale()) return;
        if (!silent) {
          setError(err instanceof ApiError ? err.message : '加载测试套件列表失败');
        }
      } finally {
        if (!silent && !isStale()) setLoadingSuites(false);
      }
    },
    [project.id],
  );

  const loadSuiteDetail = useCallback(
    async (suiteId: string, silent = false) => {
      const targetProjectId = project.id;
      suiteDetailAbortRef.current?.abort();
      const controller = new AbortController();
      suiteDetailAbortRef.current = controller;
      const seq = ++suiteDetailSeqRef.current;

      const isStale = () =>
        controller.signal.aborted ||
        suiteDetailSeqRef.current !== seq ||
        activeProjectIdRef.current !== targetProjectId;

      if (!silent) setLoadingSuiteDetail(true);
      try {
        const detail = await api.testHub.suites.get(suiteId, {
          signal: controller.signal,
        });
        if (isStale()) return;
        if (detail.project_id !== targetProjectId) {
          setSuiteDetail(null);
          return;
        }
        setSuiteDetail(detail);
      } catch (err) {
        if (isAbortError(err) || isStale()) return;
        if (!silent) {
          setError(err instanceof ApiError ? err.message : '加载套件编排详情失败');
        }
      } finally {
        if (!silent && !isStale()) setLoadingSuiteDetail(false);
      }
    },
    [project.id],
  );

  const loadRuns = useCallback(
    async (silent = false) => {
      const targetProjectId = project.id;
      runsAbortRef.current?.abort();
      const controller = new AbortController();
      runsAbortRef.current = controller;
      const seq = ++runsSeqRef.current;

      const isStale = () =>
        controller.signal.aborted ||
        runsSeqRef.current !== seq ||
        activeProjectIdRef.current !== targetProjectId;

      if (!silent) setLoadingRuns(true);
      try {
        const res = await api.testHub.runs.list(
          targetProjectId,
          { limit: 100 },
          { signal: controller.signal },
        );
        if (isStale()) return;
        setRuns(res.runs.filter((r) => r.project_id === targetProjectId));
      } catch (err) {
        if (isAbortError(err) || isStale()) return;
        if (!silent) {
          setError(err instanceof ApiError ? err.message : '加载测试运行列表失败');
        }
      } finally {
        if (!silent && !isStale()) setLoadingRuns(false);
      }
    },
    [project.id],
  );

  // Reset state immediately on project switch & abort stale requests
  useEffect(() => {
    suitesAbortRef.current?.abort();
    suiteDetailAbortRef.current?.abort();
    runsAbortRef.current?.abort();
    suitesSeqRef.current += 1;
    suiteDetailSeqRef.current += 1;
    runsSeqRef.current += 1;

    setPendingFocusExecId(null);
    setSuites([]);
    setRuns([]);
    setSelectedSuiteId(activeSuiteId ?? null);
    setSuiteDetail(null);
    setRunSuiteFilter('all');
    setDeleteTargetRun(null);
    setError(null);
    setBanner(null);
    void loadSuites(activeSuiteId ?? undefined, false);
    void loadRuns(false);

    return () => {
      suitesAbortRef.current?.abort();
      suiteDetailAbortRef.current?.abort();
      runsAbortRef.current?.abort();
    };
  }, [project.id, loadSuites, loadRuns]);

  // Sync controlled suiteId from URL (/test-hub/suites/:suiteId)
  useEffect(() => {
    if (activeSuiteId && activeSuiteId !== selectedSuiteId) {
      setSelectedSuiteId(activeSuiteId);
    }
  }, [activeSuiteId, selectedSuiteId]);

  const onClearInitialFocusRef = useRef(onClearInitialFocus);
  onClearInitialFocusRef.current = onClearInitialFocus;

  const handleClearPendingFocusExec = useCallback(() => {
    setPendingFocusExecId(null);
  }, []);

  // Handle deep-link execution focus
  useEffect(() => {
    if (!initialExecutionId) return;
    setPendingFocusExecId(initialExecutionId);
    onClearInitialFocusRef.current?.();
  }, [initialExecutionId]);

  useEffect(() => {
    if (!selectedSuiteId) {
      setSuiteDetail(null);
      return;
    }
    void loadSuiteDetail(selectedSuiteId, false);
  }, [selectedSuiteId, loadSuiteDetail]);

  const scopedRuns = useMemo(
    () => runs.filter((r) => r.project_id === project.id),
    [runs, project.id],
  );
  const scopedSuites = useMemo(
    () => suites.filter((s) => s.project_id === project.id),
    [suites, project.id],
  );
  const suiteDetail =
    rawSuiteDetail && rawSuiteDetail.project_id === project.id ? rawSuiteDetail : null;

  // Live poll runs list when any run is queued/running (depend on boolean so interval doesn't reset every poll)
  const hasActiveRuns = useMemo(
    () => scopedRuns.some((r) => r.status === 'queued' || r.status === 'running'),
    [scopedRuns],
  );
  useEffect(() => {
    if (!hasActiveRuns) return;
    const id = window.setInterval(() => {
      void loadRuns(true);
    }, 5000);
    return () => window.clearInterval(id);
  }, [hasActiveRuns, loadRuns]);

  const runStats = useMemo(() => {
    const active = scopedRuns.filter((r) => r.status === 'queued' || r.status === 'running').length;
    const blocked = scopedRuns.filter((r) => r.status === 'blocked').length;
    const canceled = scopedRuns.filter((r) => r.status === 'canceled').length;
    const qualified = scopedRuns.filter((r) => r.release_qualified).length;
    const withWarnings = scopedRuns.filter(
      (r) => (r.counts?.warning ?? r.warnings_summary.length) > 0,
    ).length;
    const waitingHumanRuns = scopedRuns.filter((r) => (r.counts?.waiting_for_human ?? 0) > 0);
    return {
      total: scopedRuns.length,
      active,
      blocked,
      canceled,
      qualified,
      withWarnings,
      waitingHumanRuns,
    };
  }, [scopedRuns]);

  const filteredRuns = useMemo(
    () =>
      filterTestHubRuns(scopedRuns, {
        statusFilter: runStatusFilter,
        suiteFilter: runSuiteFilter,
        hideCanceled: hideCanceledRuns,
        search: runSearch,
      }),
    [scopedRuns, runStatusFilter, runSuiteFilter, hideCanceledRuns, runSearch],
  );

  // --- Suite / Stage / Case mutations (admin only) ---

  async function handleToggleSuiteEnabled(suite: TestSuiteDTO) {
    setBusyActionKey(`suite-${suite.id}`);
    setError(null);
    try {
      await api.testHub.suites.update(suite.id, { enabled: !suite.enabled });
      await loadSuites(suite.id, true);
      if (selectedSuiteId === suite.id) await loadSuiteDetail(suite.id, true);
      setBanner(`测试套件「${suite.name}」已${suite.enabled ? '停用' : '启用'}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '切换套件状态失败');
    } finally {
      setBusyActionKey(null);
    }
  }

  async function handleDeleteSuite(suite: TestSuiteDTO) {
    setBusyActionKey(`del-suite-${suite.id}`);
    setError(null);
    try {
      await api.testHub.suites.delete(suite.id);
      setConfirmDeleteSuiteId(null);
      setBanner(`已删除测试套件「${suite.name}」`);
      await loadSuites(undefined, true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除测试套件失败');
    } finally {
      setBusyActionKey(null);
    }
  }

  async function handleMoveStage(stagesList: TestStageDTO[], index: number, dir: -1 | 1) {
    const targetIdx = index + dir;
    if (targetIdx < 0 || targetIdx >= stagesList.length || !selectedSuiteId) return;
    const cur = stagesList[index];
    const other = stagesList[targetIdx];
    const curOrder = cur.stage_order === other.stage_order ? index * 10 + 10 : cur.stage_order;
    const otherOrder =
      cur.stage_order === other.stage_order ? targetIdx * 10 + 10 : other.stage_order;

    setBusyActionKey(`move-stage-${cur.id}`);
    setError(null);
    try {
      await api.testHub.stages.update(cur.id, { stage_order: otherOrder });
      await api.testHub.stages.update(other.id, { stage_order: curOrder });
      await loadSuiteDetail(selectedSuiteId, true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '调整阶段顺序失败');
    } finally {
      setBusyActionKey(null);
    }
  }

  async function handleToggleStageEnabled(stage: TestStageDTO) {
    if (!selectedSuiteId) return;
    setBusyActionKey(`toggle-stage-${stage.id}`);
    setError(null);
    try {
      await api.testHub.stages.update(stage.id, { enabled: !stage.enabled });
      await loadSuiteDetail(selectedSuiteId, true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '切换阶段状态失败');
    } finally {
      setBusyActionKey(null);
    }
  }

  async function handleDeleteStage(stage: TestStageDTO) {
    if (!selectedSuiteId) return;
    setBusyActionKey(`del-stage-${stage.id}`);
    setError(null);
    try {
      await api.testHub.stages.delete(stage.id);
      setConfirmDeleteStageId(null);
      await loadSuites(selectedSuiteId, true);
      await loadSuiteDetail(selectedSuiteId, true);
      setBanner(`已删除阶段「${stage.name}」`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除阶段失败');
    } finally {
      setBusyActionKey(null);
    }
  }

  async function handleMoveCase(casesList: TestCaseDTO[], index: number, dir: -1 | 1) {
    const targetIdx = index + dir;
    if (targetIdx < 0 || targetIdx >= casesList.length || !selectedSuiteId) return;
    const cur = casesList[index];
    const other = casesList[targetIdx];
    const curOrder = cur.case_order === other.case_order ? index * 10 + 10 : cur.case_order;
    const otherOrder =
      cur.case_order === other.case_order ? targetIdx * 10 + 10 : other.case_order;

    setBusyActionKey(`move-case-${cur.id}`);
    setError(null);
    try {
      await api.testHub.cases.update(cur.id, { case_order: otherOrder });
      await api.testHub.cases.update(other.id, { case_order: curOrder });
      await loadSuiteDetail(selectedSuiteId, true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '调整用例顺序失败');
    } finally {
      setBusyActionKey(null);
    }
  }

  async function handleToggleCaseEnabled(tc: TestCaseDTO) {
    if (!selectedSuiteId) return;
    setBusyActionKey(`toggle-case-${tc.id}`);
    setError(null);
    try {
      await api.testHub.cases.update(tc.id, { enabled: !tc.enabled });
      await loadSuiteDetail(selectedSuiteId, true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '切换用例启用状态失败');
    } finally {
      setBusyActionKey(null);
    }
  }

  async function handleDeleteCase(tc: TestCaseDTO) {
    if (!selectedSuiteId) return;
    setBusyActionKey(`del-case-${tc.id}`);
    setError(null);
    try {
      await api.testHub.cases.delete(tc.id);
      setConfirmDeleteCaseId(null);
      await loadSuites(selectedSuiteId, true);
      await loadSuiteDetail(selectedSuiteId, true);
      setBanner(`已删除用例「${tc.case_key}」`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除用例失败');
    } finally {
      setBusyActionKey(null);
    }
  }

  const handleRunDeleted = useCallback(
    async (deleted: DeleteTestRunResponse, navigateBack = false) => {
      setDeleteTargetRun(null);
      setRuns((prev) => prev.filter((r) => r.id !== deleted.id));
      const unboundNote =
        deleted.unbound_task_keys.length > 0
          ? `；已保留并解绑 ${deleted.unbound_task_keys.length} 条研发修复单`
          : '';
      setBanner(
        `已永久删除测试单 ${deleted.test_task_id}（清理 ${deleted.deleted_executions_count} 条执行项、${deleted.deleted_artifacts_count} 个附件${unboundNote}）`,
      );
      if (navigateBack) {
        onCloseRun();
      }
      await Promise.all([loadRuns(true), Promise.resolve(onDataMutated?.())]);
    },
    [loadRuns, onCloseRun, onDataMutated],
  );

  // Live snapshot of the targeted run while keeping modal state stable across 5s polling
  const liveDeleteTargetRun = useMemo(() => {
    if (!deleteTargetRun) return null;
    return scopedRuns.find((r) => r.id === deleteTargetRun.id) ?? deleteTargetRun;
  }, [deleteTargetRun, scopedRuns]);

  return (
    <div data-testid="test-hub-view" className="space-y-4 min-w-0">
      {/* Contextual Top Bar for Runs Dashboard / Suites (Dedicated Test Hub Sidebar & Bottom Nav handle section navigation) */}
      {activeSection !== 'human_queue' && !(activeSection === 'runs' && activeTestTaskId) && (
        <div className="bg-[#11161f] border border-violet-500/25 rounded-xl p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-violet-500/15 border border-violet-400/40 flex items-center justify-center shrink-0">
              {activeSection === 'runs' ? (
                <FlaskConical className="w-4 h-4 text-violet-300" />
              ) : (
                <Layers className="w-4 h-4 text-violet-300" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-100 truncate">
                  {activeSection === 'runs' ? '发版测试大盘' : '用例库与渠道变体'}
                </h2>
                <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-violet-500/15 border border-violet-400/35 text-violet-200 tabular-nums">
                  {activeSection === 'runs'
                    ? `${scopedRuns.length} 条运行`
                    : `${scopedSuites.length} 个套件`}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                {activeSection === 'runs'
                  ? '正式包回归、多轮追踪、阻断门禁与 Release Qualified 放行状态'
                  : 'Base 检查点编排、渠道变体继承/Diff 与 full / delta_plus_smoke 派生预览'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isAdmin && (
              <>
                <button
                  type="button"
                  data-testid="testhub-import-json-btn"
                  onClick={() => {
                    if (activeSection !== 'suites') {
                      onNavigateSection('suites');
                    }
                    setJsonModalState({ open: true, mode: 'import', targetSuite: null });
                  }}
                  className="flex-1 sm:flex-none min-h-[44px] md:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5 text-violet-400" />
                  导入 JSON
                </button>

                <button
                  type="button"
                  data-testid="testhub-open-create-run-btn"
                  onClick={() => {
                    setCreateRunDefaultSuiteId(selectedSuiteId);
                    setShowCreateRunModal(true);
                  }}
                  className="flex-1 sm:flex-none min-h-[44px] md:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-violet-500 hover:bg-violet-400 text-slate-950 font-semibold text-xs cursor-pointer whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  发起测试
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Feedback Alerts */}
      {banner && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-500/12 border border-emerald-500/35 text-xs text-emerald-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="truncate">{banner}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-emerald-300 hover:text-white text-[11px] cursor-pointer shrink-0"
          >
            关闭
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="px-4 py-2.5 rounded-xl bg-red-500/10 border border-red-500/35 text-xs text-red-200 flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            <span className="break-words min-w-0">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-300 hover:text-white text-[11px] cursor-pointer shrink-0"
          >
            关闭
          </button>
        </div>
      )}

      {/* =================================================================
          SECTION: HUMAN QUEUE | TEST RUNS DASHBOARD | SUITES & VARIANTS
      ================================================================= */}
      {activeSection === 'human_queue' ? (
        <TestHubHumanQueueView
          project={project}
          waitingExecutions={waitingHumanExecutions}
          isAdmin={isAdmin}
          onOpenRun={(ttId, execId) => onOpenRun(ttId, execId)}
          onGoToRuns={() => onNavigateSection('runs')}
          onCountsSynced={onHumanCountsSynced}
          onResumed={async () => {
            await loadRuns(true);
            await onDataMutated?.();
          }}
        />
      ) : activeSection === 'runs' ? (
        activeTestTaskId ? (
          <TestRunDetailView
            testTaskId={activeTestTaskId}
            project={project}
            tasks={tasks}
            isAdmin={isAdmin}
            initialExecutionId={pendingFocusExecId}
            onClearInitialExecution={handleClearPendingFocusExec}
            onBackToList={onCloseRun}
            onSelectRun={(nextTT) => onOpenRun(nextTT)}
            onOpenRerun={(parent) => setRerunParentRun(parent)}
            onSelectTask={onSelectTask}
            onProjectResolved={onProjectResolved}
            onRunMutated={() => {
              void loadRuns(true);
              void onDataMutated?.();
            }}
            onRunDeleted={(deleted) => {
              void handleRunDeleted(deleted, true);
            }}
          />
        ) : (
          <div className="space-y-4 min-w-0">
            {/* Top Alert Banner on Runs Dashboard if any run has waiting_for_human */}
            {runStats.waitingHumanRuns.length > 0 && (
              <section
                data-testid="dashboard-waiting-human-alert"
                className="p-3.5 sm:p-4 rounded-xl bg-gradient-to-r from-amber-500/15 via-fuchsia-500/12 to-violet-500/15 border border-amber-400/55 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <Hand className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-bold text-amber-100">
                      有 {runStats.waitingHumanRuns.length} 条测试运行正在等待老板人工配合（倒计时已暂停）
                    </div>
                    <div className="text-[11px] text-amber-200/85 mt-0.5">
                      可进入「待人工配合队列」完成测试主导的外部授权/支付配合，或点击对应单号直达流水线
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    data-testid="dashboard-open-human-queue-btn"
                    onClick={() => onNavigateSection('human_queue')}
                    className="min-h-[44px] md:min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0b0e14]/85 hover:bg-[#161c28] border border-amber-400/55 text-amber-200 font-semibold text-xs cursor-pointer whitespace-nowrap"
                  >
                    <Hand className="w-3.5 h-3.5" />
                    <span>打开待人工配合队列</span>
                  </button>
                  {runStats.waitingHumanRuns.map((wr) => (
                    <a
                      key={wr.id}
                      href={buildTestRunHref(wr.test_task_id)}
                      data-testid={`dashboard-waiting-jump-${wr.test_task_id}`}
                      onClick={(e) => {
                        if (isPlainLeftClick(e)) {
                          e.preventDefault();
                          onOpenRun(wr.test_task_id);
                        }
                      }}
                      className="min-h-[44px] md:min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold text-xs cursor-pointer whitespace-nowrap"
                    >
                      <span className="font-mono">{wr.test_task_id}</span>
                      <span>去处理 ({wr.counts?.waiting_for_human ?? 1})</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </a>
                  ))}
                </div>
              </section>
            )}

            {/* Summary KPI Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
              <div className="p-3.5 rounded-xl bg-[#11161f] border border-[#232c3d]">
                <div className="text-[11px] text-slate-400">测试运行总数</div>
                <div className="font-mono text-xl font-bold text-slate-100 mt-1 tabular-nums">
                  {runStats.total}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-[#11161f] border border-[#232c3d]">
                <div className="text-[11px] text-sky-300">执行中 / 排队中</div>
                <div className="font-mono text-xl font-bold text-sky-300 mt-1 tabular-nums">
                  {runStats.active}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-[#11161f] border border-red-500/25">
                <div className="text-[11px] text-red-300">失败阻断待修复</div>
                <div className="font-mono text-xl font-bold text-red-300 mt-1 tabular-nums">
                  {runStats.blocked}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-[#11161f] border border-emerald-500/25">
                <div className="text-[11px] text-emerald-300">达标可放行 (Qualified)</div>
                <div className="font-mono text-xl font-bold text-emerald-300 mt-1 tabular-nums">
                  {runStats.qualified}
                </div>
              </div>
            </div>

            {/* Filter & Search Bar */}
            <div className="bg-[#11161f] border border-[#232c3d] rounded-xl p-3 sm:p-3.5 space-y-3 min-w-0">
              <div className="flex flex-col md:flex-row gap-2.5 min-w-0">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    data-testid="testhub-runs-search"
                    value={runSearch}
                    onChange={(e) => setRunSearch(e.target.value)}
                    placeholder="搜索单号 TR-xxx、版本号、构建号、渠道或套件..."
                    className="w-full min-h-[44px] md:min-h-0 pl-8 pr-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <select
                    aria-label="按套件筛选"
                    value={runSuiteFilter}
                    onChange={(e) => setRunSuiteFilter(e.target.value)}
                    className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-200 focus:outline-none focus:border-sky-500/70"
                  >
                    <option value="all">全部套件</option>
                    {scopedSuites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.suite_key})
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => void loadRuns(false)}
                    className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:px-3 md:py-2 rounded-lg bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 cursor-pointer shrink-0"
                    title="刷新运行列表"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingRuns ? 'animate-spin text-sky-400' : ''}`} />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { id: 'all', label: '全部运行' },
                    { id: 'active', label: '进行中' },
                    { id: 'blocked', label: '失败阻断' },
                    { id: 'passed_with_warnings', label: '带告警通过' },
                    { id: 'passed', label: '全绿通过' },
                    {
                      id: 'canceled',
                      label: runStats.canceled > 0 ? `已取消 (${runStats.canceled})` : '已取消',
                    },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      data-testid={`testhub-status-tab-${tab.id}`}
                      onClick={() => {
                        setRunStatusFilter(tab.id);
                        if (tab.id === 'canceled') {
                          setHideCanceledRuns(false);
                        }
                      }}
                      className={`min-h-[44px] md:min-h-0 px-3 py-1.5 md:py-1 rounded-lg text-xs font-medium border duration-0 cursor-pointer ${
                        runStatusFilter === tab.id
                          ? 'bg-sky-500/15 border-sky-500/45 text-sky-200'
                          : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  data-testid="testhub-toggle-canceled-btn"
                  aria-pressed={hideCanceledRuns}
                  onClick={() => {
                    const next = !hideCanceledRuns;
                    setHideCanceledRuns(next);
                    if (next && runStatusFilter === 'canceled') {
                      setRunStatusFilter('all');
                    }
                  }}
                  className={`min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 md:py-1 rounded-lg text-xs font-medium border duration-0 cursor-pointer whitespace-nowrap ${
                    hideCanceledRuns
                      ? 'bg-zinc-500/20 border-zinc-400/50 text-zinc-100'
                      : 'bg-[#0b0e14] border-[#232c3d] text-slate-300 hover:text-slate-100 hover:border-slate-500'
                  }`}
                >
                  {hideCanceledRuns ? (
                    <>
                      <Eye className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                      <span>
                        显示已取消{runStats.canceled > 0 ? `（已隐藏 ${runStats.canceled}）` : ''}
                      </span>
                    </>
                  ) : (
                    <>
                      <EyeOff className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      <span>
                        隐藏已取消{runStats.canceled > 0 ? ` (${runStats.canceled})` : ''}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Runs List */}
            {loadingRuns && scopedRuns.length === 0 ? (
              <div className="py-16 flex items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                加载发版测试运行记录...
              </div>
            ) : filteredRuns.length === 0 ? (
              <div className="py-16 px-4 bg-[#11161f] border border-[#232c3d] rounded-xl flex flex-col items-center justify-center text-center">
                <Package className="w-8 h-8 text-slate-500 mb-2.5" />
                <div className="text-sm font-semibold text-slate-200">
                  {scopedRuns.length === 0 ? '暂无正式包发版测试运行记录' : '没有匹配的测试运行'}
                </div>
                <p className="text-xs text-slate-400 mt-1 max-w-md leading-relaxed">
                  {scopedRuns.length > 0 && hideCanceledRuns && runStats.canceled > 0
                    ? `当前已隐藏 ${runStats.canceled} 条已取消测试单，可点击下方按钮恢复显示。`
                    : isAdmin
                      ? '可先在「用例库与编排」新建或 JSON 批量导入测试套件，随后点击右上角「发起测试」冻结用例快照启动首轮发版验证。'
                      : '当前项目暂未发起发版测试运行，待管理员或编排器发起后可在此实时查看进度与报告。'}
                </p>
                {scopedRuns.length > 0 && hideCanceledRuns && runStats.canceled > 0 && (
                  <button
                    type="button"
                    onClick={() => setHideCanceledRuns(false)}
                    className="mt-3 min-h-[44px] md:min-h-0 px-3.5 py-2 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
                  >
                    显示已取消测试单 ({runStats.canceled})
                  </button>
                )}
                {isAdmin && scopedRuns.length === 0 && (
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => onNavigateSection('suites')}
                      className="min-h-[44px] md:min-h-0 px-3.5 py-2 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
                    >
                      去编排 / 导入套件
                    </button>
                    {scopedSuites.some((s) => s.enabled) && (
                      <button
                        type="button"
                        onClick={() => setShowCreateRunModal(true)}
                        className="min-h-[44px] md:min-h-0 px-3.5 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
                      >
                        + 发起首个测试
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div data-testid="testhub-runs-list" className="space-y-2.5 min-w-0">
                {filteredRuns.map((run) => {
                  const stMeta = TEST_RUN_STATUS_META[run.status];
                  const rerunMeta = TEST_RERUN_MODE_META[run.rerun_mode];
                  const counts = run.counts;
                  const passedCnt = counts?.passed ?? 0;
                  const warnCnt = counts?.warning ?? run.warnings_summary.length;
                  const failedCnt =
                    counts?.failed ?? (run.blocked_detail?.failed_cases.length ?? 0);
                  const skippedCnt =
                    counts?.skipped ?? (run.blocked_detail?.skipped_execution_count ?? 0);
                  const waitingHumanCnt = counts?.waiting_for_human ?? 0;
                  const scopeMeta = TEST_VARIANT_SCOPE_META[run.scope ?? 'full'];

                  return (
                    <div
                      key={run.id}
                      data-testid={`testhub-run-card-${run.test_task_id}`}
                      onClick={() => onOpenRun(run.test_task_id)}
                      className="bg-[#11161f] hover:bg-[#151c27] border border-[#232c3d] hover:border-slate-600 rounded-xl p-3.5 sm:p-4 cursor-pointer space-y-3 min-w-0"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5 min-w-0">
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-bold text-sky-400">
                              {run.test_task_id}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/35 font-mono text-[11px] font-semibold text-indigo-200">
                              Round {run.round}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${stMeta.bg} ${stMeta.text} ${stMeta.border}`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${stMeta.dot} ${
                                  run.status === 'running' ? 'animate-pulse-soft' : ''
                                }`}
                              />
                              {stMeta.label}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-mono border ${rerunMeta.bg} ${rerunMeta.text} ${rerunMeta.border}`}
                            >
                              {rerunMeta.shortLabel}
                            </span>

                            {run.variant_key && (
                              <span
                                data-testid={`run-card-variant-${run.test_task_id}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-violet-500/16 border border-violet-400/45 font-mono text-[10px] font-semibold text-violet-200"
                              >
                                <GitBranch className="w-3 h-3" />
                                {run.variant_key}
                              </span>
                            )}

                            <span
                              data-testid={`run-card-scope-${run.test_task_id}`}
                              className={`px-2 py-0.5 rounded text-[10px] font-mono border ${scopeMeta.bg} ${scopeMeta.text} ${scopeMeta.border}`}
                            >
                              范围: {scopeMeta.shortLabel}
                            </span>

                            {run.spec_ref && (
                              <span
                                data-testid={`run-card-specref-${run.test_task_id}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] font-mono text-[10px] text-slate-300 max-w-[180px] truncate"
                                title={`spec_ref: ${run.spec_ref}`}
                              >
                                <Tag className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                                <span className="truncate">{run.spec_ref}</span>
                              </span>
                            )}

                            {waitingHumanCnt > 0 && (
                              <span
                                data-testid={`run-card-waiting-human-${run.test_task_id}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/22 border border-amber-400/60 text-[11px] font-bold text-amber-200 animate-pulse-soft"
                              >
                                <Hand className="w-3 h-3" />
                                待人工配合 ({waitingHumanCnt})
                              </span>
                            )}

                            {warnCnt > 0 && (
                              <span
                                data-testid={`run-card-self-check-${run.test_task_id}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/18 border border-amber-400/50 text-[11px] font-semibold text-amber-200"
                              >
                                <AlertTriangle className="w-3 h-3" />
                                测后自验提醒 ({warnCnt})
                              </span>
                            )}

                            {run.release_qualified ? (
                              <span
                                data-testid={`run-card-qualified-${run.test_task_id}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/45 text-[11px] font-semibold text-emerald-300"
                              >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                Release Qualified
                              </span>
                            ) : run.status === 'blocked' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-500/15 border border-red-500/40 text-[11px] font-medium text-red-300">
                                <ShieldAlert className="w-3.5 h-3.5" />
                                阻断禁发
                              </span>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                            <span className="font-semibold text-slate-100">
                              {run.suite_name}
                            </span>
                            <span className="font-mono text-slate-300 bg-[#0b0e14] px-2 py-0.5 rounded border border-[#232c3d]">
                              v{run.artifact.version}
                              {run.artifact.build_number ? ` #${run.artifact.build_number}` : ''}
                              {run.artifact.channel ? ` (${run.artifact.channel})` : ''}
                            </span>
                            {run.parent_test_task_id && (
                              <span className="font-mono text-[11px] text-slate-400">
                                承接自 {run.parent_test_task_id}
                              </span>
                            )}
                            <span className="text-[11px] text-slate-500">
                              {formatRelativeTime(run.updated_at)}
                            </span>
                          </div>
                        </div>

                        {/* Right: Counts & Rerun Button */}
                        <div className="flex flex-wrap items-center justify-between lg:justify-end gap-2 shrink-0">
                          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
                            <span className="px-2 py-0.5 rounded bg-emerald-500/12 border border-emerald-500/30 text-emerald-300">
                              通过 {passedCnt}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded border ${
                                warnCnt > 0
                                  ? 'bg-amber-500/20 border-amber-400/50 text-amber-200 font-semibold'
                                  : 'bg-amber-500/10 border-amber-500/20 text-amber-300/70'
                              }`}
                            >
                              {warnCnt > 0 && (
                                <AlertTriangle className="w-3 h-3 inline mr-0.5 -mt-0.5" />
                              )}
                              警告 {warnCnt}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded border ${
                                failedCnt > 0
                                  ? 'bg-red-500/20 border-red-500/50 text-red-200 font-semibold'
                                  : 'bg-red-500/10 border-red-500/20 text-red-300/70'
                              }`}
                            >
                              失败 {failedCnt}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-zinc-500/15 border border-zinc-600/40 text-zinc-300">
                              阻塞 {skippedCnt}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {isAdmin &&
                              (run.status === 'blocked' ||
                                run.status === 'passed' ||
                                run.status === 'passed_with_warnings') && (
                                <button
                                  type="button"
                                  data-testid={`testhub-rerun-btn-${run.test_task_id}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setRerunParentRun(run);
                                  }}
                                  className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#161c28] hover:bg-sky-500/20 border border-sky-500/40 text-xs font-medium text-sky-300 transition cursor-pointer"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  重测 R{run.round + 1}
                                </button>
                              )}

                            {isAdmin && (
                              <button
                                type="button"
                                data-testid={`testhub-delete-run-btn-${run.test_task_id}`}
                                aria-label={`删除测试单 ${run.test_task_id}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDeleteTargetRun(run);
                                }}
                                className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/35 text-xs font-medium text-red-300 transition cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                删除
                              </button>
                            )}

                            <span className="inline-flex items-center gap-0.5 text-xs text-slate-400">
                              拓扑
                              <ArrowRight className="w-3.5 h-3.5" />
                            </span>
                          </div>
                        </div>
                      </div>

                      {(() => {
                        const reasonBanner = getTestRunReasonBanner(run);
                        if (!reasonBanner) return null;
                        if (reasonBanner.kind === 'canceled') {
                          return (
                            <div
                              data-testid={`run-card-cancel-reason-${run.test_task_id}`}
                              className="text-[11px] text-zinc-300 bg-zinc-500/10 border border-zinc-600/40 rounded-lg px-3 py-1.5 break-words"
                            >
                              <span className="font-medium text-zinc-400">
                                {reasonBanner.label}：
                              </span>
                              {reasonBanner.reason}
                            </div>
                          );
                        }
                        return (
                          <div
                            data-testid={`run-card-blocked-reason-${run.test_task_id}`}
                            className="text-[11px] text-red-300 bg-red-500/10 border border-red-500/25 rounded-lg px-3 py-1.5 break-words"
                          >
                            <span className="font-medium text-red-200">
                              {reasonBanner.label}：
                            </span>
                            {reasonBanner.reason}
                          </div>
                        );
                      })()}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )
      ) : (
        /* =================================================================
            TAB 2: TEST SUITES & PIPELINE VISUAL ORCHESTRATION (AC-1)
        ================================================================= */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-w-0">
          {/* Suites Sidebar */}
          <div className="lg:col-span-4 space-y-3 min-w-0">
            <div className="bg-[#11161f] border border-[#232c3d] rounded-xl p-3.5 space-y-3 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  项目测试套件 ({scopedSuites.length})
                </h2>
                {isAdmin && (
                  <div className="flex items-center gap-1.5">
                    {scopedSuites.length > 0 && (
                      <button
                        type="button"
                        data-testid="testhub-export-all-btn"
                        onClick={() =>
                          setJsonModalState({
                            open: true,
                            mode: 'export',
                            targetSuite: null,
                          })
                        }
                        className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-[11px] text-slate-300 cursor-pointer"
                        title="导出项目全部套件 JSON"
                      >
                        <Download className="w-3 h-3 text-sky-400" />
                        导出全部
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="testhub-create-suite-btn"
                      onClick={() => {
                        setEditingSuite(null);
                        setShowSuiteModal(true);
                      }}
                      className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-[11px] cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      新建套件
                    </button>
                  </div>
                )}
              </div>

              {loadingSuites && scopedSuites.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400">
                  <Loader2 className="w-4 h-4 animate-spin inline mr-1.5 text-sky-400" />
                  加载套件列表...
                </div>
              ) : scopedSuites.length === 0 ? (
                <div className="py-8 px-3 rounded-xl bg-[#0b0e14] border border-dashed border-[#2d394f] text-center space-y-2.5">
                  <div className="text-xs text-slate-400">当前项目尚未定义测试套件</div>
                  {isAdmin && (
                    <div className="flex flex-wrap justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSuite(null);
                          setShowSuiteModal(true);
                        }}
                        className="min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-sky-500 text-slate-950 font-semibold text-xs cursor-pointer"
                      >
                        + 新建 Suite
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setJsonModalState({ open: true, mode: 'import', targetSuite: null })
                        }
                        className="min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-200 cursor-pointer"
                      >
                        导入 JSON
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  {scopedSuites.map((s) => {
                    const active = selectedSuiteId === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        data-testid={`testhub-suite-item-${s.suite_key}`}
                        onClick={() => {
                          setSelectedSuiteId(s.id);
                          onSelectSuite(s.id);
                        }}
                        className={`w-full min-h-[52px] p-3 rounded-xl border text-left duration-0 cursor-pointer space-y-1.5 ${
                          active
                            ? 'bg-[#161c28] border-sky-400/60 ring-1 ring-sky-400/15'
                            : 'bg-[#0b0e14] border-[#232c3d] hover:border-slate-600'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-100 truncate">
                              {s.name}
                            </div>
                            <div className="font-mono text-[11px] text-sky-300 truncate">
                              {s.suite_key}
                            </div>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-medium border shrink-0 ${
                              s.enabled
                                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                                : 'bg-zinc-500/15 border-zinc-600/40 text-zinc-400'
                            }`}
                          >
                            {s.enabled ? '已启用' : '已停用'}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 font-mono">
                          <span>{s.stage_count ?? 0} 阶段</span>
                          <span>·</span>
                          <span>{s.case_count ?? 0} 用例</span>
                          {(s.variants?.length ?? 0) > 0 && (
                            <>
                              <span>·</span>
                              <span className="text-violet-300">{s.variants.length} 变体</span>
                            </>
                          )}
                          <span>·</span>
                          <span>{TEST_RERUN_MODE_META[s.default_rerun_mode].shortLabel}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Active Suite Pipeline Orchestration Editor */}
          <div className="lg:col-span-8 space-y-4 min-w-0">
            {loadingSuiteDetail && !suiteDetail ? (
              <div className="py-16 bg-[#11161f] border border-[#232c3d] rounded-xl flex items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                正在加载流水线阶段与用例编排...
              </div>
            ) : !suiteDetail ? (
              <div className="py-16 bg-[#11161f] border border-[#232c3d] rounded-xl text-center text-xs text-slate-500">
                请选择或新建一个测试套件查看流水线编排
              </div>
            ) : (
              <div data-testid="testhub-suite-editor" className="space-y-4 min-w-0">
                {/* Suite Detail Header */}
                <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-3 min-w-0">
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 min-w-0">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm sm:text-base font-semibold text-slate-100 break-words">
                          {suiteDetail.name}
                        </h3>
                        <span className="font-mono text-xs px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-sky-300">
                          {suiteDetail.suite_key}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                            suiteDetail.enabled
                              ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                              : 'bg-zinc-500/15 border-zinc-600/40 text-zinc-400'
                          }`}
                        >
                          {suiteDetail.enabled ? '启用中' : '已停用'}
                        </span>
                      </div>
                      {suiteDetail.description && (
                        <p className="text-xs text-slate-400 leading-relaxed break-words">
                          {suiteDetail.description}
                        </p>
                      )}
                    </div>

                    {isAdmin && (
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          data-testid="testhub-export-suite-btn"
                          onClick={() =>
                            setJsonModalState({
                              open: true,
                              mode: 'export',
                              targetSuite: suiteDetail,
                            })
                          }
                          className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-sky-300 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          导出 JSON
                        </button>

                        <button
                          type="button"
                          data-testid="testhub-edit-suite-btn"
                          onClick={() => {
                            setEditingSuite(suiteDetail);
                            setShowSuiteModal(true);
                          }}
                          className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-200 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          编辑
                        </button>

                        <button
                          type="button"
                          data-testid="testhub-toggle-suite-btn"
                          disabled={busyActionKey === `suite-${suiteDetail.id}`}
                          onClick={() => void handleToggleSuiteEnabled(suiteDetail)}
                          className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-200 cursor-pointer"
                        >
                          <Power className="w-3.5 h-3.5 text-amber-400" />
                          {suiteDetail.enabled ? '停用' : '启用'}
                        </button>

                        {confirmDeleteSuiteId === suiteDetail.id ? (
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-red-500/15 border border-red-500/40 text-xs">
                            <span className="text-red-200">确认删除?</span>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSuite(suiteDetail)}
                              className="font-semibold text-red-200 underline cursor-pointer"
                            >
                              删除
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteSuiteId(null)}
                              className="text-slate-400 cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSuiteId(suiteDetail.id)}
                            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-300 hover:bg-red-500/10 cursor-pointer"
                            title="删除套件"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* APM-14 AC-1: Suite Detail Sub-Tab Switcher (Instant Single-Active Highlight) */}
                  <div className="pt-2.5 border-t border-[#232c3d] flex flex-col md:flex-row md:items-center md:justify-between gap-2.5">
                    <div
                      role="tablist"
                      aria-label="套件详情页签"
                      className="grid grid-cols-3 sm:inline-flex items-center gap-1 bg-[#0b0e14] p-1 rounded-xl border border-[#232c3d]"
                    >
                      {(
                        [
                          {
                            id: 'pipeline' as const,
                            label: '流水线与用例',
                            count: suiteDetail.case_count ?? 0,
                          },
                          {
                            id: 'variants' as const,
                            label: '渠道变体',
                            count: suiteDetail.variants?.length ?? 0,
                          },
                          {
                            id: 'preview' as const,
                            label: '派生预览',
                            count: null,
                          },
                        ] as const
                      ).map((tab) => {
                        const active = suiteSubTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            role="tab"
                            type="button"
                            data-testid={`suite-subtab-${tab.id}`}
                            aria-selected={active}
                            onClick={() => setSuiteSubTab(tab.id)}
                            className={`min-h-[44px] md:min-h-[34px] px-2.5 sm:px-3 py-1.5 rounded-lg border text-xs font-semibold duration-0 cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                              active
                                ? tab.id === 'variants'
                                  ? 'bg-violet-500/20 border-violet-400 text-violet-100'
                                  : tab.id === 'preview'
                                    ? 'bg-teal-500/20 border-teal-400 text-teal-100'
                                    : 'bg-sky-500/20 border-sky-400 text-sky-100'
                                : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {tab.id === 'variants' && <GitBranch className="w-3.5 h-3.5 shrink-0 hidden sm:inline" />}
                            {tab.id === 'preview' && <Sparkles className="w-3.5 h-3.5 shrink-0 hidden sm:inline" />}
                            <span>{tab.label}</span>
                            {tab.count !== null && (
                              <span
                                className={`font-mono text-[10px] px-1.5 rounded-full tabular-nums ${
                                  active ? 'bg-black/30 text-white' : 'bg-[#161c28] text-slate-400'
                                }`}
                              >
                                {tab.count}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {isAdmin && (
                      <div className="flex flex-wrap items-center gap-2">
                        {suiteSubTab === 'pipeline' && (
                          <button
                            type="button"
                            data-testid="testhub-add-stage-btn"
                            onClick={() => {
                              setEditingStage(null);
                              setShowStageModal(true);
                            }}
                            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-sky-500/40 text-xs font-medium text-sky-300 cursor-pointer whitespace-nowrap"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            新增阶段 (Stage)
                          </button>
                        )}

                        {suiteDetail.enabled && (suiteDetail.case_count ?? 0) > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setCreateRunDefaultSuiteId(suiteDetail.id);
                              setShowCreateRunModal(true);
                            }}
                            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer whitespace-nowrap"
                          >
                            <Play className="w-3.5 h-3.5" />
                            以此套件发起测试
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </section>

                {/* Sub-Tab Content: Variants | Derive Preview | Pipeline */}
                {suiteSubTab === 'variants' ? (
                  <SuiteVariantsPanel
                    suite={suiteDetail}
                    isAdmin={isAdmin}
                    onUpdated={(updated) => {
                      setSuiteDetail(updated);
                      void loadSuites(updated.id, true);
                    }}
                    onPreviewVariant={(variantKey, defaultScope) => {
                      setDerivePreviewTarget({ variantKey, scope: defaultScope });
                      setSuiteSubTab('preview');
                    }}
                  />
                ) : suiteSubTab === 'preview' ? (
                  <SuiteDerivePreviewPanel
                    suite={suiteDetail}
                    initialVariantKey={derivePreviewTarget.variantKey}
                    initialScope={derivePreviewTarget.scope}
                  />
                ) : (suiteDetail.stages ?? []).length === 0 ? (
                  <div className="py-12 bg-[#11161f] border border-dashed border-[#2d394f] rounded-xl text-center space-y-2">
                    <div className="text-xs text-slate-400">
                      该套件暂无流水线阶段，请新增串行或并行阶段后添加测试用例
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3.5 min-w-0">
                    {(suiteDetail.stages ?? []).map((stage, stageIdx, allStages) => {
                      const modeMeta = TEST_STAGE_MODE_META[stage.mode];
                      const policyMeta = TEST_FAILURE_POLICY_META[stage.failure_policy];
                      const stageCases = stage.cases ?? [];

                      return (
                        <section
                          key={stage.id}
                          data-testid={`editor-stage-${stage.stage_key}`}
                          className={`bg-[#11161f] border rounded-xl p-4 space-y-3.5 min-w-0 ${
                            stage.enabled
                              ? 'border-[#232c3d]'
                              : 'border-[#232c3d]/60 opacity-65'
                          }`}
                        >
                          {/* Stage Bar */}
                          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 pb-3 border-b border-[#232c3d] min-w-0">
                            <div className="space-y-1.5 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="px-2 py-0.5 rounded bg-[#161c28] border border-[#2d394f] font-mono text-xs font-bold text-sky-300">
                                  Stage #{stageIdx + 1}
                                </span>
                                <span className="text-sm font-semibold text-slate-100 break-words">
                                  {stage.name}
                                </span>
                                <span className="font-mono text-[11px] text-slate-400">
                                  ({stage.stage_key})
                                </span>
                                {!stage.enabled && (
                                  <span className="px-1.5 py-0.5 rounded bg-zinc-500/20 text-[10px] text-zinc-400">
                                    已停用
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono font-semibold border ${modeMeta.bg} ${modeMeta.text} ${modeMeta.border}`}
                                >
                                  {modeMeta.label}
                                </span>
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${policyMeta.bg} ${policyMeta.text} ${policyMeta.border}`}
                                >
                                  失败策略：{policyMeta.label}
                                </span>
                              </div>
                            </div>

                            {isAdmin && (
                              <div className="flex flex-wrap items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  disabled={stageIdx === 0 || Boolean(busyActionKey)}
                                  onClick={() => void handleMoveStage(allStages, stageIdx, -1)}
                                  aria-label="上移阶段"
                                  title="上移阶段"
                                  className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d] text-slate-300 disabled:opacity-35 cursor-pointer"
                                >
                                  <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={
                                    stageIdx === allStages.length - 1 || Boolean(busyActionKey)
                                  }
                                  onClick={() => void handleMoveStage(allStages, stageIdx, 1)}
                                  aria-label="下移阶段"
                                  title="下移阶段"
                                  className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d] text-slate-300 disabled:opacity-35 cursor-pointer"
                                >
                                  <ArrowDown className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleToggleStageEnabled(stage)}
                                  className="min-h-[44px] md:min-h-0 px-2 py-1 rounded-lg bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d] text-[11px] text-slate-300 cursor-pointer"
                                >
                                  {stage.enabled ? '停用' : '启用'}
                                </button>
                                <button
                                  type="button"
                                  data-testid={`editor-edit-stage-${stage.stage_key}`}
                                  onClick={() => {
                                    setEditingStage(stage);
                                    setShowStageModal(true);
                                  }}
                                  className="min-h-[44px] md:min-h-0 px-2 py-1 rounded-lg bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d] text-[11px] text-slate-200 cursor-pointer"
                                >
                                  编辑
                                </button>
                                <button
                                  type="button"
                                  data-testid={`testhub-add-case-btn-${stage.stage_key}`}
                                  onClick={() => {
                                    setTargetStageForCase(stage);
                                    setEditingCase(null);
                                    setShowCaseModal(true);
                                  }}
                                  className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-[11px] font-semibold text-sky-200 cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" />
                                  新增用例
                                </button>

                                {confirmDeleteStageId === stage.id ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-500/15 border border-red-500/40 text-[11px]">
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteStage(stage)}
                                      className="text-red-200 font-semibold underline cursor-pointer"
                                    >
                                      确认删阶段
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteStageId(null)}
                                      className="text-slate-400 cursor-pointer"
                                    >
                                      取消
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteStageId(stage.id)}
                                    className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-red-300 cursor-pointer"
                                    title="删除阶段"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Cases inside Stage */}
                          {stageCases.length === 0 ? (
                            <div className="py-6 text-center text-xs text-slate-500 bg-[#0b0e14]/60 rounded-xl border border-dashed border-[#232c3d]">
                              本阶段暂无用例
                            </div>
                          ) : (
                            <div
                              className={
                                stage.mode === 'parallel'
                                  ? 'grid grid-cols-1 md:grid-cols-2 gap-2.5 min-w-0'
                                  : 'space-y-2.5 min-w-0'
                              }
                            >
                              {stageCases.map((tc, caseIdx) => (
                                <div
                                  key={tc.id}
                                  data-testid={`editor-case-${tc.case_key}`}
                                  className={`rounded-xl border p-3 space-y-2 min-w-0 ${
                                    tc.enabled
                                      ? 'bg-[#0b0e14] border-[#232c3d]'
                                      : 'bg-[#0b0e14]/50 border-[#232c3d]/60 opacity-60'
                                  }`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#161c28] text-slate-400">
                                        {stage.mode === 'serial'
                                          ? `#${caseIdx + 1}`
                                          : '并发'}
                                      </span>
                                      <span className="font-mono text-xs font-semibold text-sky-300 truncate">
                                        {tc.case_key}
                                      </span>
                                      <PriorityBadge priority={tc.priority} />
                                      {tc.smoke && (
                                        <span className="px-1.5 py-0.5 rounded bg-teal-500/15 border border-teal-500/35 font-mono text-[10px] text-teal-200">
                                          smoke
                                        </span>
                                      )}
                                      {(tc.checkpoints?.length ?? 0) > 0 && (
                                        <button
                                          type="button"
                                          data-testid={`case-cp-badge-${tc.case_key}`}
                                          onClick={() =>
                                            setExpandedCaseIds((prev) => ({
                                              ...prev,
                                              [tc.id]: !prev[tc.id],
                                            }))
                                          }
                                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 font-mono text-[10px] text-sky-200 cursor-pointer"
                                          title="点击展开/收起结构化检查点清单"
                                        >
                                          <ListChecks className="w-3 h-3 shrink-0" />
                                          <span>
                                            {tc.checkpoints.length} 项 ·{' '}
                                            {
                                              tc.checkpoints.filter(
                                                (c) => c.execution_mode !== 'manual_signoff',
                                              ).length
                                            }{' '}
                                            自动 /{' '}
                                            {
                                              tc.checkpoints.filter(
                                                (c) => c.execution_mode === 'manual_signoff',
                                              ).length
                                            }{' '}
                                            人工
                                          </span>
                                          {expandedCaseIds[tc.id] ? (
                                            <ChevronDown className="w-3 h-3 shrink-0" />
                                          ) : (
                                            <ChevronRight className="w-3 h-3 shrink-0" />
                                          )}
                                        </button>
                                      )}
                                      {!tc.enabled && (
                                        <span className="px-1.5 py-0.5 rounded bg-zinc-500/20 text-[10px] text-zinc-400">
                                          停用
                                        </span>
                                      )}
                                    </div>

                                    {isAdmin && (
                                      <div className="flex flex-wrap items-center gap-1 shrink-0">
                                        <button
                                          type="button"
                                          disabled={caseIdx === 0 || Boolean(busyActionKey)}
                                          onClick={() =>
                                            void handleMoveCase(stageCases, caseIdx, -1)
                                          }
                                          title="上移用例"
                                          className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-100 hover:bg-[#161c28] disabled:opacity-30 cursor-pointer"
                                        >
                                          <ArrowUp className="w-3.5 h-3.5" />
                                        </button>
                                        <button
                                          type="button"
                                          disabled={
                                            caseIdx === stageCases.length - 1 ||
                                            Boolean(busyActionKey)
                                          }
                                          onClick={() =>
                                            void handleMoveCase(stageCases, caseIdx, 1)
                                          }
                                          title="下移用例"
                                          className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-100 hover:bg-[#161c28] disabled:opacity-30 cursor-pointer"
                                        >
                                          <ArrowDown className="w-3.5 h-3.5" />
                                        </button>
                                        <button
                                          type="button"
                                          data-testid={`editor-toggle-case-${tc.case_key}`}
                                          onClick={() => void handleToggleCaseEnabled(tc)}
                                          className="min-h-[44px] md:min-h-0 px-1.5 py-0.5 rounded text-[10px] text-slate-400 hover:text-amber-300 hover:bg-[#161c28] cursor-pointer"
                                        >
                                          {tc.enabled ? '停用' : '启用'}
                                        </button>
                                        <button
                                          type="button"
                                          data-testid={`editor-edit-case-${tc.case_key}`}
                                          onClick={() => {
                                            setTargetStageForCase(stage);
                                            setEditingCase(tc);
                                            setShowCaseModal(true);
                                          }}
                                          className="min-h-[44px] md:min-h-0 px-1.5 py-0.5 rounded text-[10px] text-sky-300 hover:bg-[#161c28] cursor-pointer"
                                        >
                                          编辑
                                        </button>
                                        {confirmDeleteCaseId === tc.id ? (
                                          <button
                                            type="button"
                                            onClick={() => void handleDeleteCase(tc)}
                                            className="px-1.5 py-0.5 rounded bg-red-500/20 text-[10px] text-red-200 font-semibold cursor-pointer"
                                          >
                                            确认删
                                          </button>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() => setConfirmDeleteCaseId(tc.id)}
                                            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1 inline-flex items-center justify-center rounded text-slate-500 hover:text-red-300 cursor-pointer"
                                            title="删除用例"
                                          >
                                            <Trash2 className="w-3 h-3" />
                                          </button>
                                        )}
                                      </div>
                                    )}
                                  </div>

                                  <div className="text-xs font-medium text-slate-100 break-words">
                                    {tc.title}
                                  </div>

                                  <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
                                    {tc.feature_tags.map((tag) => (
                                      <span
                                        key={tag}
                                        className="px-1.5 py-0.5 rounded bg-[#161c28] text-slate-300"
                                      >
                                        #{tag}
                                      </span>
                                    ))}
                                    {tc.required_capabilities.map((cap) => (
                                      <span
                                        key={cap}
                                        className="px-1.5 py-0.5 rounded bg-sky-500/12 border border-sky-500/30 text-sky-300"
                                      >
                                        {cap}
                                      </span>
                                    ))}
                                    {tc.depends_on.map((dep) => (
                                      <span
                                        key={dep}
                                        className="px-1.5 py-0.5 rounded bg-violet-500/12 border border-violet-500/30 text-violet-300"
                                      >
                                        依赖:{dep}
                                      </span>
                                    ))}
                                    {tc.lease_minutes !== null && (
                                      <span className="px-1.5 py-0.5 rounded bg-[#161c28] text-slate-400">
                                        租约 {tc.lease_minutes}m
                                      </span>
                                    )}
                                  </div>

                                  {tc.instructions && (
                                    <div className="text-[11px] text-slate-400 line-clamp-2 break-words">
                                      指令：{tc.instructions}
                                    </div>
                                  )}

                                  {expandedCaseIds[tc.id] && (tc.checkpoints?.length ?? 0) > 0 && (
                                    <div
                                      data-testid={`case-cp-preview-${tc.case_key}`}
                                      className="pt-2 border-t border-[#232c3d] space-y-1.5"
                                    >
                                      {tc.checkpoints.map((cp) => {
                                        const execModeMeta =
                                          TEST_CHECKPOINT_EXECUTION_MODE_META[cp.execution_mode];
                                        return (
                                          <div
                                            key={cp.checkpoint_key}
                                            className="p-2 rounded-lg bg-[#11161f] border border-[#232c3d] text-[11px] space-y-1 min-w-0"
                                          >
                                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                                              <span className="font-mono font-semibold text-sky-300">
                                                {cp.checkpoint_key} · {cp.title}
                                              </span>
                                              <div className="flex flex-wrap items-center gap-1">
                                                <span
                                                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${execModeMeta.bg} ${execModeMeta.text} ${execModeMeta.border}`}
                                                >
                                                  {execModeMeta.shortLabel}
                                                </span>
                                                <span className="px-1.5 py-0.5 rounded bg-[#0b0e14] text-[10px] text-slate-400">
                                                  {TEST_CHECKPOINT_VERIFY_TYPE_LABELS[cp.verify_type]}
                                                </span>
                                                {cp.when && (
                                                  <span className="px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-200 font-mono text-[10px]">
                                                    when: {cp.when}
                                                  </span>
                                                )}
                                              </div>
                                            </div>
                                            <div className="text-emerald-300/90 font-mono break-words">
                                              期望：{cp.expected}
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </section>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Admin Modals */}
      {isAdmin && (
        <>
          <SuiteFormModal
            open={showSuiteModal}
            projectId={project.id}
            editingSuite={editingSuite}
            onClose={() => {
              setShowSuiteModal(false);
              setEditingSuite(null);
            }}
            onSaved={async (saved) => {
              setShowSuiteModal(false);
              setEditingSuite(null);
              await loadSuites(saved.id, true);
              setSelectedSuiteId(saved.id);
              onSelectSuite(saved.id);
              await loadSuiteDetail(saved.id, true);
              setBanner(`已保存测试套件「${saved.name}」`);
            }}
          />

          {suiteDetail && (
            <StageFormModal
              open={showStageModal}
              suiteId={suiteDetail.id}
              editingStage={editingStage}
              onClose={() => {
                setShowStageModal(false);
                setEditingStage(null);
              }}
              onSaved={async () => {
                setShowStageModal(false);
                setEditingStage(null);
                await loadSuites(suiteDetail.id, true);
                await loadSuiteDetail(suiteDetail.id, true);
                setBanner('已保存流水线阶段');
              }}
            />
          )}

          <CaseFormModal
            open={showCaseModal}
            stage={targetStageForCase}
            suiteDetail={suiteDetail}
            editingCase={editingCase}
            onClose={() => {
              setShowCaseModal(false);
              setEditingCase(null);
              setTargetStageForCase(null);
            }}
            onSaved={async () => {
              setShowCaseModal(false);
              setEditingCase(null);
              setTargetStageForCase(null);
              if (suiteDetail) {
                await loadSuites(suiteDetail.id, true);
                await loadSuiteDetail(suiteDetail.id, true);
              }
              setBanner('已保存测试用例');
            }}
          />

          <SuiteJsonModal
            open={jsonModalState.open}
            mode={jsonModalState.mode}
            projectId={project.id}
            projectPrefix={project.key_prefix}
            targetSuite={jsonModalState.targetSuite}
            onClose={() => setJsonModalState((prev) => ({ ...prev, open: false }))}
            onImported={async (firstSuiteId) => {
              await loadSuites(firstSuiteId, true);
              if (firstSuiteId) {
                setSelectedSuiteId(firstSuiteId);
                onSelectSuite(firstSuiteId);
                await loadSuiteDetail(firstSuiteId, true);
              }
            }}
          />

          <CreateTestRunModal
            open={showCreateRunModal}
            projectId={project.id}
            suites={suites}
            defaultSuiteId={createRunDefaultSuiteId}
            onClose={() => setShowCreateRunModal(false)}
            onOpenExistingRun={(existingTestTaskId) => {
              setShowCreateRunModal(false);
              setBanner(null);
              onOpenRun(existingTestTaskId);
            }}
            onCreated={async (created) => {
              setShowCreateRunModal(false);
              setBanner(null);
              await loadRuns(true);
              onOpenRun(created.run.test_task_id);
              void onDataMutated?.();
            }}
          />

          {rerunParentRun && (
            <RerunTestRunModal
              key={rerunParentRun.id}
              open={true}
              parentRun={rerunParentRun}
              suites={suites}
              onClose={() => setRerunParentRun(null)}
              onOpenExistingRun={(existingTestTaskId) => {
                setRerunParentRun(null);
                setBanner(null);
                onOpenRun(existingTestTaskId);
              }}
              onCreated={async (created) => {
                setRerunParentRun(null);
                setBanner(null);
                await loadRuns(true);
                onOpenRun(created.run.test_task_id);
                void onDataMutated?.();
              }}
            />
          )}

          <DeleteTestRunModal
            open={Boolean(liveDeleteTargetRun)}
            run={liveDeleteTargetRun}
            onClose={() => setDeleteTargetRun(null)}
            onDeleted={async (deleted) => {
              await handleRunDeleted(deleted, false);
            }}
          />
        </>
      )}
    </div>
  );
}
