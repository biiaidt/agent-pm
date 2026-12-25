import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  RotateCcw,
  Bug,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  FileCode2,
  Terminal,
  FlaskConical,
  Paperclip,
  Download,
  History,
  GitBranch,
  Link2,
  Zap,
  Trash2,
  CheckSquare,
  AlertCircle,
  Loader2,
  Eye,
  Copy,
  Check,
  Image as ImageIcon,
  FileText,
  ChevronRight,
  HardDriveDownload,
  X,
  ArrowUpRight,
} from 'lucide-react';
import {
  getFilenameExt,
  isSafeInlineImageArtifact,
  isTextArtifact,
  resolveEvidenceRef,
  type ArtifactDTO,
  type AuditVerdictDTO,
  type ProjectDTO,
  type ResolvedEvidenceRef,
  type RunDetailBundle,
  type TaskDTO,
  type TaskDetailResponse,
  type TaskStatus,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  getLightboxItemKey,
  reconcileSelectedArtifactId,
  resolvePinnedLightboxIndex,
} from '../lightboxState';
import { buildTaskHref, buildTestRunHref, isPlainLeftClick } from '../routing';
import {
  ARTIFACT_KIND_LABELS,
  CAPABILITY_PRESETS,
  copyToClipboard,
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  PRIORITY_META,
  TASK_STATUS_META,
} from '../utils';
import {
  HumanVerificationBadge,
  PriorityBadge,
  RunStatusBadge,
  TaskStatusBadge,
  TaskTypeBadge,
  VerificationTierBadge,
} from './Badges';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ImageLightbox, type LightboxImageItem } from './ImageLightbox';
import { ArtifactLogViewer } from './ArtifactLogViewer';
import {
  FailureHandoffCard,
  MeasurementReconciliationCard,
  VerificationSignalCard,
} from './TaskDiagnosticsCards';

export interface TaskDetailPageProps {
  taskKey: string;
  project: ProjectDTO | null;
  isAdmin: boolean;
  onBackToList: () => void;
  onSelectTask: (key: string) => void;
  onSelectSubmission?: (submissionId: string) => void;
  onSelectTestExecution?: (testTaskId: string, executionId: string) => void;
  onProjectResolved?: (projectId: string) => void;
  onTaskChanged: () => void;
}

type FeedbackMode = 'none' | 'reopen' | 'file_bug';

function formatImageTypeBadge(art: ArtifactDTO): string {
  const ext = getFilenameExt(art.filename).replace(/^\./, '').toUpperCase();
  if (ext) return ext;
  const sub = art.mime_type.split('/')[1]?.toUpperCase();
  return sub || 'IMAGE';
}

export function TaskDetailPage({
  taskKey,
  project,
  isAdmin,
  onBackToList,
  onSelectTask,
  onSelectSubmission,
  onSelectTestExecution,
  onProjectResolved,
  onTaskChanged,
}: TaskDetailPageProps) {
  const [detail, setDetail] = useState<TaskDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  // Evidence media viewer state (pinned by stable artifact key so 5s refreshes never close or shift index)
  const [lightboxArtifactKey, setLightboxArtifactKey] = useState<string | null>(null);
  const [selectedLogArtifactId, setSelectedLogArtifactId] = useState<string | null>(null);
  const [copiedSha, setCopiedSha] = useState<string | null>(null);

  const logSectionRef = useRef<HTMLDivElement | null>(null);
  const deviceVerificationRef = useRef<HTMLElement | null>(null);
  const onProjectResolvedRef = useRef(onProjectResolved);
  onProjectResolvedRef.current = onProjectResolved;
  const loadSeqRef = useRef(0);
  const prevRunIdRef = useRef<string | null>(null);

  // Feedback state
  const [feedbackMode, setFeedbackMode] = useState<FeedbackMode>('none');
  const [feedbackText, setFeedbackText] = useState('');
  const [feedbackPriority, setFeedbackPriority] = useState<number>(1);
  const [bugTitle, setBugTitle] = useState('');
  const [bugCaps, setBugCaps] = useState<string[]>([]);
  const [bugRepos, setBugRepos] = useState<string[]>([]);
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: 'success' | 'error';
    text: string;
    bugKey?: string;
  } | null>(null);

  // Inline edits
  const [updatingMeta, setUpdatingMeta] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadDetail = useCallback(async (key: string, silent = false) => {
    const seq = ++loadSeqRef.current;
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const res = await api.tasks.get(key);
      if (seq !== loadSeqRef.current) return;
      setDetail(res);
      onProjectResolvedRef.current?.(res.task.project_id);
      if (res.runs.length > 0) {
        const sorted = [...res.runs].sort((a, b) => b.run.attempt - a.run.attempt);
        setSelectedRunId((prev) =>
          prev && res.runs.some((r) => r.run.id === prev) ? prev : sorted[0].run.id,
        );
      } else {
        setSelectedRunId(null);
      }
      if (!silent) {
        setBugCaps(res.task.required_capabilities);
        setBugRepos(res.task.target_repos);
      }
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      if (!silent) {
        setError(err instanceof ApiError ? err.message : '加载任务详情失败');
      }
    } finally {
      if (seq === loadSeqRef.current && !silent) {
        setLoading(false);
      }
    }
  }, []);

  // Reset per-task view state ONLY when taskKey itself changes
  useEffect(() => {
    setDetail(null);
    setError(null);
    setFeedbackMode('none');
    setFeedbackText('');
    setBugTitle('');
    setFeedbackBanner(null);
    setConfirmDelete(false);
    setSelectedRunId(null);
    setLightboxArtifactKey(null);
    setSelectedLogArtifactId(null);
    prevRunIdRef.current = null;
    void loadDetail(taskKey, false);
  }, [taskKey, loadDetail]);

  // Silent 5s background refresh keeps task status, runs, events & artifacts live without disrupting UI state
  useEffect(() => {
    const id = window.setInterval(() => {
      void loadDetail(taskKey, true);
    }, 5000);
    return () => window.clearInterval(id);
  }, [taskKey, loadDetail]);

  const sortedRuns = useMemo(() => {
    if (!detail) return [];
    return [...detail.runs].sort((a, b) => b.run.attempt - a.run.attempt);
  }, [detail]);

  const selectedBundle: RunDetailBundle | null = useMemo(() => {
    if (sortedRuns.length === 0) return null;
    return sortedRuns.find((b) => b.run.id === selectedRunId) ?? sortedRuns[0];
  }, [sortedRuns, selectedRunId]);

  const { imageArtifacts, textArtifacts, otherArtifacts } = useMemo(() => {
    const imgs: ArtifactDTO[] = [];
    const txts: ArtifactDTO[] = [];
    const others: ArtifactDTO[] = [];
    for (const art of selectedBundle?.artifacts ?? []) {
      const isImg =
        art.is_image ?? isSafeInlineImageArtifact(art.filename, art.mime_type);
      const isTxt =
        !isImg && (art.is_text ?? isTextArtifact(art.filename, art.mime_type, art.kind));
      if (isImg) {
        imgs.push(art);
      } else if (isTxt) {
        txts.push(art);
      } else {
        others.push(art);
      }
    }
    return { imageArtifacts: imgs, textArtifacts: txts, otherArtifacts: others };
  }, [selectedBundle]);

  // Close lightbox ONLY when the active Run Attempt genuinely switches to a different Run
  useEffect(() => {
    const nextRunId = selectedBundle?.run.id ?? null;
    if (prevRunIdRef.current !== null && prevRunIdRef.current !== nextRunId) {
      setLightboxArtifactKey(null);
    }
    prevRunIdRef.current = nextRunId;
  }, [selectedBundle?.run.id]);

  // Keep selectedLogArtifactId pointed at a valid text artifact of the active Run without disturbing lightbox or log pagination
  useEffect(() => {
    setSelectedLogArtifactId((prev) => reconcileSelectedArtifactId(prev, textArtifacts));
  }, [textArtifacts]);

  const lightboxItems: LightboxImageItem[] = useMemo(
    () =>
      imageArtifacts.map((art) => ({
        id: art.id,
        src: art.url || art.download_url,
        downloadHref: art.attachment_url || `${art.download_url}?download=1`,
        filename: art.filename,
        kindLabel: `${ARTIFACT_KIND_LABELS[art.kind]} · ${formatImageTypeBadge(art)}`,
        sizeBytes: art.size_bytes,
      })),
    [imageArtifacts],
  );

  const lightboxIndex = useMemo(
    () => resolvePinnedLightboxIndex(lightboxItems, lightboxArtifactKey),
    [lightboxItems, lightboxArtifactKey],
  );

  // Safely clear pinned lightbox key ONLY if the image was genuinely deleted after detail is loaded
  useEffect(() => {
    if (!lightboxArtifactKey || !detail) return;
    if (lightboxIndex === null) {
      setLightboxArtifactKey(null);
    }
  }, [lightboxArtifactKey, lightboxIndex, detail]);

  const openImageByArtifactId = useCallback(
    (artifactId: string) => {
      const target = lightboxItems.find((item) => item.id === artifactId);
      if (target) {
        setLightboxArtifactKey(getLightboxItemKey(target));
      }
    },
    [lightboxItems],
  );

  const handleLightboxIndexChange = useCallback(
    (nextIdx: number) => {
      const target = lightboxItems[nextIdx];
      if (target) {
        setLightboxArtifactKey(getLightboxItemKey(target));
      }
    },
    [lightboxItems],
  );

  const focusLogByArtifactId = useCallback((artifactId: string) => {
    setSelectedLogArtifactId(artifactId);
    window.requestAnimationFrame(() => {
      logSectionRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    });
  }, []);

  const latestPassedChecklist = useMemo(() => {
    const passed = sortedRuns.find(
      (b) =>
        b.run.status === 'audit_passed' ||
        b.audits.some((a) => a.verdict.decision === 'pass'),
    );
    return (
      passed?.report?.report.device_test_checklist ??
      sortedRuns[0]?.report?.report.device_test_checklist ??
      []
    );
  }, [sortedRuns]);

  const task: TaskDTO | undefined = detail?.task;
  const showDeviceTestBanner =
    task?.status === 'done' && task.human_verification === 'pending';
  const latestAudit: AuditVerdictDTO | undefined =
    selectedBundle && selectedBundle.audits.length > 0
      ? selectedBundle.audits[selectedBundle.audits.length - 1]
      : undefined;

  async function handleStatusChange(nextStatus: TaskStatus) {
    if (!task) return;
    setUpdatingMeta(true);
    try {
      await api.tasks.update(task.key, { status: nextStatus });
      await loadDetail(task.key);
      onTaskChanged();
    } catch (err) {
      setFeedbackBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : '更新状态失败',
      });
    } finally {
      setUpdatingMeta(false);
    }
  }

  async function handleToggleAutoDispatch() {
    if (!task) return;
    setUpdatingMeta(true);
    try {
      await api.tasks.update(task.key, { auto_dispatch: !task.auto_dispatch });
      await loadDetail(task.key);
      onTaskChanged();
    } catch (err) {
      setFeedbackBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : '更新派发开关失败',
      });
    } finally {
      setUpdatingMeta(false);
    }
  }

  async function handleVerifyPass() {
    if (!task) return;
    setSubmittingFeedback(true);
    setFeedbackBanner(null);
    try {
      await api.tasks.feedback(task.key, { action: 'verified' });
      setFeedbackMode('none');
      setFeedbackBanner({ type: 'success', text: '已标记为真机实测通过' });
      await loadDetail(task.key);
      onTaskChanged();
    } catch (err) {
      setFeedbackBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : '提交核验失败',
      });
    } finally {
      setSubmittingFeedback(false);
    }
  }

  async function handleReopen() {
    if (!task) return;
    if (!feedbackText.trim()) {
      setFeedbackBanner({ type: 'error', text: '请填写问题描述后再回炉重做' });
      return;
    }
    setSubmittingFeedback(true);
    setFeedbackBanner(null);
    try {
      await api.tasks.feedback(task.key, {
        action: 'reopen',
        feedback: feedbackText.trim(),
        priority: feedbackPriority,
      });
      setFeedbackMode('none');
      setFeedbackText('');
      setFeedbackBanner({ type: 'success', text: '已回炉重做并退回待派发队列' });
      await loadDetail(task.key);
      onTaskChanged();
    } catch (err) {
      setFeedbackBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : '回炉重做失败',
      });
    } finally {
      setSubmittingFeedback(false);
    }
  }

  async function handleFileBug() {
    if (!task) return;
    if (!bugTitle.trim() || !feedbackText.trim()) {
      setFeedbackBanner({ type: 'error', text: '请填写 Bug 标题和复现反馈' });
      return;
    }
    setSubmittingFeedback(true);
    setFeedbackBanner(null);
    try {
      const res = await api.tasks.feedback(task.key, {
        action: 'file_bug',
        title: bugTitle.trim(),
        feedback: feedbackText.trim(),
        priority: feedbackPriority,
        required_capabilities: bugCaps,
        target_repos: bugRepos,
      });
      setFeedbackMode('none');
      setBugTitle('');
      setFeedbackText('');
      setFeedbackBanner({
        type: 'success',
        text: res.created_bug
          ? `已提关联 Bug ${res.created_bug.key}`
          : '已提关联 Bug',
        bugKey: res.created_bug?.key,
      });
      await loadDetail(task.key);
      onTaskChanged();
    } catch (err) {
      setFeedbackBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : '提 Bug 失败',
      });
    } finally {
      setSubmittingFeedback(false);
    }
  }

  async function handleDelete() {
    if (!task) return;
    setDeleting(true);
    try {
      await api.tasks.delete(task.key);
      onTaskChanged();
      onBackToList();
    } catch (err) {
      setFeedbackBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : '删除任务失败',
      });
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  }

  async function handleCopySha(sha: string) {
    const ok = await copyToClipboard(sha);
    if (ok) {
      setCopiedSha(sha);
      window.setTimeout(() => setCopiedSha(null), 1600);
    }
  }

  const toggleArr = (
    arr: string[],
    setter: (next: string[]) => void,
    val: string,
  ) => {
    setter(arr.includes(val) ? arr.filter((v) => v !== val) : [...arr, val]);
  };

  return (
    <div data-testid="task-detail-page" className="space-y-5 pb-8 min-w-0">
      {/* =====================================================================
          SECTION 1: Top Breadcrumb Bar & Task Metadata / Actions Header
      ===================================================================== */}
      <div className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-3.5 sm:p-5 space-y-4 min-w-0">
        {/* Top Breadcrumb + Back Button + Global Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pb-3 border-b border-[#232c3d]">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <a
              href="/"
              data-testid="task-detail-back-btn"
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onBackToList();
                }
              }}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-[34px] px-3 rounded-xl bg-[#161c28] hover:bg-[#1e2738] border border-[#2d394f] text-xs font-medium text-slate-100 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span>返回任务列表</span>
            </a>

            <nav
              aria-label="面包屑导航"
              data-testid="task-detail-breadcrumb"
              className="hidden sm:flex items-center gap-1.5 text-xs text-slate-400 min-w-0"
            >
              <a
                href="/"
                onClick={(e) => {
                  if (isPlainLeftClick(e)) {
                    e.preventDefault();
                    onBackToList();
                  }
                }}
                className="hover:text-slate-200 truncate max-w-[180px]"
              >
                {project?.name ?? task?.project_id ?? '项目'}
              </a>
              <ChevronRight className="w-3.5 h-3.5 text-slate-600 shrink-0" />
              <a
                href="/"
                onClick={(e) => {
                  if (isPlainLeftClick(e)) {
                    e.preventDefault();
                    onBackToList();
                  }
                }}
                className="hover:text-slate-200 whitespace-nowrap"
              >
                任务列表
              </a>
              <ChevronRight className="w-3.5 h-3.5 text-slate-600 shrink-0" />
              <span className="font-mono font-semibold text-sky-400 whitespace-nowrap">
                {task?.key ?? taskKey}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {showDeviceTestBanner && (
              <button
                type="button"
                onClick={() =>
                  deviceVerificationRef.current?.scrollIntoView({
                    behavior: 'smooth',
                    block: 'start',
                  })
                }
                className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-[34px] px-3 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/45 text-xs font-semibold text-amber-200 cursor-pointer whitespace-nowrap"
              >
                <CheckSquare className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                <span>待真机试测 · 跳转验收</span>
              </button>
            )}

            {task && isAdmin && !confirmDelete && (
              <button
                type="button"
                data-testid="task-detail-delete-btn"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-[34px] md:min-w-[34px] rounded-xl text-slate-400 hover:text-red-300 hover:bg-red-500/10 border border-[#232c3d] cursor-pointer"
                title="删除任务"
                aria-label="删除任务"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}

            {isAdmin && confirmDelete && (
              <div className="flex items-center gap-2 bg-red-500/10 border border-red-500/35 rounded-xl px-3 py-1.5 min-h-[44px] md:min-h-[34px]">
                <span className="text-xs text-red-200 whitespace-nowrap">确认删除?</span>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleDelete}
                  className="text-xs font-semibold text-red-200 underline cursor-pointer whitespace-nowrap"
                >
                  {deleting ? '删除中' : '确认删除'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer whitespace-nowrap"
                >
                  取消
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Loading & Error states */}
        {loading && !detail && (
          <div className="py-16 flex flex-col items-center justify-center text-slate-400 gap-2">
            <Loader2 className="w-5 h-5 animate-spin text-sky-400" />
            <span className="text-xs">正在加载独立 Ticket 详情与运行证据...</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-300 flex items-center gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {feedbackBanner && (
          <div
            className={`px-4 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
              feedbackBanner.type === 'success'
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                : 'bg-red-500/12 border-red-500/35 text-red-200'
            }`}
          >
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              {feedbackBanner.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{feedbackBanner.text}</span>
              {feedbackBanner.bugKey && (
                <a
                  href={buildTaskHref(feedbackBanner.bugKey)}
                  onClick={(e) => {
                    if (isPlainLeftClick(e)) {
                      e.preventDefault();
                      onSelectTask(feedbackBanner.bugKey!);
                    }
                  }}
                  className="font-mono font-semibold underline text-sky-300 hover:text-sky-200"
                >
                  查看 {feedbackBanner.bugKey}
                </a>
              )}
            </div>
            <button
              type="button"
              onClick={() => setFeedbackBanner(null)}
              className="inline-flex items-center justify-center min-h-[36px] min-w-[36px] opacity-75 hover:opacity-100 cursor-pointer shrink-0"
              aria-label="关闭提示"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Task Badges, Title & Control Strip */}
        {task && (
          <div className="space-y-3 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="task-detail-key"
                className="font-mono text-sm font-bold text-sky-300 px-2.5 py-0.5 rounded-lg bg-sky-500/12 border border-sky-500/30"
              >
                {task.key}
              </span>
              <PriorityBadge priority={task.priority} />
              <TaskTypeBadge type={task.type} />
              <TaskStatusBadge status={task.status} />
              <HumanVerificationBadge status={task.human_verification} />
              {(selectedBundle?.verification_gate?.effective_tier ??
                selectedBundle?.report?.verification_tier ??
                selectedBundle?.run.verification_tier) && (
                <VerificationTierBadge
                  tier={
                    (selectedBundle?.verification_gate?.effective_tier ??
                      selectedBundle?.report?.verification_tier ??
                      selectedBundle?.run.verification_tier)!
                  }
                  compact
                />
              )}
              {task.recurrence_count > 1 && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full font-mono text-[11px] font-semibold bg-orange-500/18 border border-orange-400/50 text-orange-200">
                  复发 ×{task.recurrence_count}
                </span>
              )}
            </div>

            <h1
              data-testid="task-detail-title"
              className="text-base sm:text-xl font-bold text-slate-100 leading-snug break-words"
            >
              {task.title}
            </h1>

            <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 text-xs pt-1">
              {isAdmin ? (
                <>
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-400 whitespace-nowrap">状态:</span>
                    <select
                      aria-label="任务状态"
                      disabled={updatingMeta}
                      value={task.status}
                      onChange={(e) => handleStatusChange(e.target.value as TaskStatus)}
                      className="min-h-[44px] md:min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                    >
                      {(Object.keys(TASK_STATUS_META) as TaskStatus[]).map((s) => (
                        <option key={s} value={s}>
                          {TASK_STATUS_META[s].label} ({s})
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    disabled={updatingMeta}
                    aria-pressed={task.auto_dispatch}
                    onClick={handleToggleAutoDispatch}
                    className={`inline-flex items-center gap-1.5 min-h-[44px] md:min-h-[34px] px-3 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap ${
                      task.auto_dispatch
                        ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-200'
                        : 'bg-[#0b0e14] border-[#232c3d] text-slate-400'
                    }`}
                  >
                    <Zap className="w-3.5 h-3.5 shrink-0" />
                    <span>自动派发: {task.auto_dispatch ? '开启' : '暂停'}</span>
                  </button>
                </>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-[11px] text-slate-400">
                  自动派发: {task.auto_dispatch ? '开启' : '暂停'}
                </span>
              )}

              {(task.reporter_name ?? task.created_by_name) && (
                <span
                  data-testid="task-detail-reporter"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-[11px] text-slate-400"
                >
                  <span>提交人:</span>
                  <span className="text-slate-200 font-medium">
                    {task.reporter_name ?? task.created_by_name}
                  </span>
                  {(task.reporter_deleted || task.created_by_deleted) && (
                    <span className="px-1.5 py-0.2 rounded bg-zinc-500/20 border border-zinc-600/40 text-[10px] text-zinc-400">
                      已删除
                    </span>
                  )}
                </span>
              )}

              {task.source_submission_id && (
                <button
                  type="button"
                  onClick={() => onSelectSubmission?.(task.source_submission_id!)}
                  className="inline-flex items-center gap-1 min-h-[44px] md:min-h-[30px] px-2.5 py-1 rounded-lg bg-amber-500/12 hover:bg-amber-500/20 border border-amber-500/35 text-[11px] font-mono text-amber-300 cursor-pointer"
                >
                  来源问题 #{task.source_submission_id.slice(0, 8)}
                </button>
              )}

              {detail?.linked_test_executions &&
                detail.linked_test_executions.length > 0 &&
                detail.linked_test_executions.map((lte) => (
                  <a
                    key={lte.execution_id}
                    href={buildTestRunHref(lte.test_task_id)}
                    data-testid={`task-linked-test-exec-${lte.test_task_id}-${lte.case_key}`}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        onSelectTestExecution?.(lte.test_task_id, lte.execution_id);
                      }
                    }}
                    className="inline-flex items-center gap-1 min-h-[44px] md:min-h-[30px] px-2.5 py-1 rounded-lg bg-violet-500/14 hover:bg-violet-500/25 border border-violet-500/35 text-[11px] font-mono text-violet-200 cursor-pointer"
                    title={`跳转至独立测试中心 ${lte.test_task_id} (Round ${lte.round}) · ${lte.case_key}`}
                  >
                    <FlaskConical className="w-3 h-3 text-violet-300 shrink-0" />
                    <span>
                      来源测试运行 {lte.test_task_id} · R{lte.round} · {lte.case_key}
                    </span>
                    <ArrowUpRight className="w-3 h-3 text-violet-300 shrink-0" />
                  </a>
                ))}

              {task.source_test_run_id &&
                (!detail?.linked_test_executions ||
                  detail.linked_test_executions.length === 0) && (
                  <a
                    href={buildTestRunHref(task.source_test_run_id)}
                    data-testid="task-source-test-run-link"
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        onSelectTestExecution?.(
                          task.source_test_run_id!,
                          task.source_test_execution_id ?? '',
                        );
                      }
                    }}
                    className="inline-flex items-center gap-1 min-h-[44px] md:min-h-[30px] px-2.5 py-1 rounded-lg bg-violet-500/14 hover:bg-violet-500/25 border border-violet-500/35 text-[11px] font-mono text-violet-200 cursor-pointer"
                    title="跳转至独立测试中心查看来源测试运行"
                  >
                    <FlaskConical className="w-3 h-3 text-violet-300 shrink-0" />
                    <span>
                      来源测试运行
                      {task.source_test_case_key ? ` · ${task.source_test_case_key}` : ''}
                    </span>
                    <ArrowUpRight className="w-3 h-3 text-violet-300 shrink-0" />
                  </a>
                )}

              <span className="text-slate-500 font-mono text-[11px]">
                重试 {task.retry_count}/{task.max_retries ?? project?.max_retries ?? 2}
              </span>

              <span className="text-slate-500 text-[11px]">
                更新于 {formatRelativeTime(task.updated_at)}
              </span>
            </div>
          </div>
        )}
      </div>

      {task && (
        <>
          {/* =====================================================================
              SECTION 2: Requirement Markdown Description, Acceptance Criteria & Meta
          ===================================================================== */}
          <section className="grid grid-cols-1 xl:grid-cols-12 gap-4 min-w-0">
            <div className="xl:col-span-8 min-w-0 bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 sm:p-5 space-y-4">
              <MarkdownRenderer
                content={task.description}
                title="需求描述"
                showToggle
                resetKey={task.id}
                emptyText="暂无详细描述"
              />

              {task.acceptance_criteria.length > 0 && (
                <div className="pt-4 border-t border-[#232c3d] min-w-0">
                  <h2 className="text-xs sm:text-sm font-semibold text-slate-200 mb-2.5">
                    验收标准 ({task.acceptance_criteria.length})
                  </h2>
                  <ul className="space-y-2">
                    {task.acceptance_criteria.map((ac) => (
                      <li
                        key={ac.id}
                        className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#0b0e14]/70 border border-[#232c3d]/80 text-xs text-slate-200 min-w-0"
                      >
                        <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded-md bg-[#161c28] border border-[#232c3d] text-sky-300 shrink-0 mt-0.5">
                          {ac.id}
                        </span>
                        <span className="leading-relaxed break-words min-w-0">
                          {ac.text}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Side Meta: Capabilities, Repos, Links, Feedback Note */}
            <div className="xl:col-span-4 min-w-0 bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 sm:p-5 space-y-4 text-xs h-fit">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  所需能力 (Capabilities)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {task.required_capabilities.length > 0 ? (
                    task.required_capabilities.map((c) => (
                      <span
                        key={c}
                        className="px-2.5 py-0.5 rounded-md font-mono text-[11px] bg-[#0b0e14] border border-[#232c3d] text-slate-200"
                      >
                        {c}
                      </span>
                    ))
                  ) : (
                    <span className="text-slate-500">未限定</span>
                  )}
                </div>
              </div>

              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  目标仓库 (Target Repos)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {task.target_repos.length > 0 ? (
                    task.target_repos.map((r) => (
                      <span
                        key={r}
                        className="px-2.5 py-0.5 rounded-md font-mono text-[11px] bg-indigo-500/12 border border-indigo-500/30 text-indigo-300"
                      >
                        {r}
                      </span>
                    ))
                  ) : (
                    <span className="text-slate-500">未指定</span>
                  )}
                </div>
              </div>

              {detail && detail.blocking_tasks.length > 0 && (
                <div>
                  <div className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                    <Link2 className="w-3.5 h-3.5" />
                    <span>前置依赖</span>
                    {!detail.blockers_resolved && (
                      <span className="text-amber-300 ml-1">(未解锁)</span>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {detail.blocking_tasks.map((bt) => (
                      <a
                        key={bt.key}
                        href={buildTaskHref(bt.key)}
                        onClick={(e) => {
                          if (isPlainLeftClick(e)) {
                            e.preventDefault();
                            onSelectTask(bt.key);
                          }
                        }}
                        className="w-full min-h-[44px] md:min-h-[36px] flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d]"
                      >
                        <span className="font-mono font-semibold text-sky-400 shrink-0">
                          {bt.key}
                        </span>
                        <span className="truncate text-slate-300 flex-1">
                          {bt.title}
                        </span>
                        <TaskStatusBadge status={bt.status} />
                      </a>
                    ))}
                  </div>
                </div>
              )}

              {detail && detail.related_tasks.length > 0 && (
                <div>
                  <div className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                    <Link2 className="w-3.5 h-3.5" />
                    <span>关联任务</span>
                  </div>
                  <div className="space-y-1.5">
                    {detail.related_tasks.map((rt) => (
                      <a
                        key={rt.key}
                        href={buildTaskHref(rt.key)}
                        onClick={(e) => {
                          if (isPlainLeftClick(e)) {
                            e.preventDefault();
                            onSelectTask(rt.key);
                          }
                        }}
                        className="w-full min-h-[44px] md:min-h-[36px] flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d]"
                      >
                        <span className="font-mono font-semibold text-sky-400 shrink-0">
                          {rt.key}
                        </span>
                        <span className="truncate text-slate-300 flex-1">
                          {rt.title}
                        </span>
                        <TaskStatusBadge status={rt.status} />
                      </a>
                    ))}
                  </div>
                </div>
              )}

              {task.blocked_reason && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-200 space-y-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-red-300">
                    阻塞原因
                  </div>
                  <p className="text-xs leading-relaxed break-words">
                    {task.blocked_reason}
                  </p>
                </div>
              )}

              {task.human_feedback_note && (
                <div className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-1">
                  <div className="text-[11px] font-medium text-slate-400">
                    最近人工反馈记录
                  </div>
                  <p className="text-slate-200 whitespace-pre-wrap leading-relaxed break-words">
                    {task.human_feedback_note}
                  </p>
                </div>
              )}
            </div>
          </section>

          {/* Latest Synthetic Failure Handoff Banner when not already rendered inside selected Run */}
          {detail?.latest_failure_handoff &&
            selectedBundle?.failure_handoff?.id !== detail.latest_failure_handoff.id && (
              <FailureHandoffCard
                handoff={detail.latest_failure_handoff}
                title="最新失败交接诊断卡 (Latest Failure Handoff)"
              />
            )}

          {/* =====================================================================
              SECTION 3: Run History Switcher & Structured Run Report
          ===================================================================== */}
          <section data-testid="run-history-section" className="space-y-4 min-w-0">
            <div className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <History className="w-4 h-4 text-sky-400 shrink-0" />
                <h2 className="text-sm font-semibold text-slate-100 truncate">
                  Run 执行历史与实测报告 ({sortedRuns.length})
                </h2>
              </div>

              {sortedRuns.length > 0 && (
                <div
                  role="tablist"
                  aria-label="Run 轮次切换"
                  data-testid="run-attempt-switcher"
                  className="flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full pb-0.5"
                >
                  {sortedRuns.map((b) => {
                    const active = selectedBundle?.run.id === b.run.id;
                    return (
                      <button
                        key={b.run.id}
                        role="tab"
                        type="button"
                        aria-selected={active}
                        data-testid={`run-attempt-tab-${b.run.attempt}`}
                        onClick={() => {
                          if (b.run.id !== selectedBundle?.run.id) {
                            setLightboxArtifactKey(null);
                          }
                          setSelectedRunId(b.run.id);
                        }}
                        className={`inline-flex items-center gap-2 min-h-[44px] md:min-h-[36px] px-3 py-1.5 rounded-xl border text-xs font-mono cursor-pointer shrink-0 ${
                          active
                            ? 'bg-sky-500/22 border-sky-400 text-sky-100 font-semibold'
                            : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <span>Attempt #{b.run.attempt}</span>
                        <RunStatusBadge status={b.run.status} />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {!selectedBundle ? (
              <div className="bg-[#11161f] border border-[#232c3d] rounded-2xl py-12 text-center text-xs text-slate-500">
                暂无 Agent 执行记录
              </div>
            ) : (
              <RunStructuredReportSection
                task={task}
                bundle={selectedBundle}
                isAdmin={isAdmin}
                onOpenImageArtifact={openImageByArtifactId}
                onFocusLogArtifact={focusLogByArtifactId}
                onMeasurementRechecked={() => {
                  void loadDetail(task.key, true);
                  onTaskChanged();
                }}
              />
            )}
          </section>

          {/* =====================================================================
              SECTION 4: Evidence Media Center (Image Gallery + Paginated Log Viewer)
          ===================================================================== */}
          {selectedBundle && (
            <section
              data-testid="evidence-media-section"
              className="space-y-4 min-w-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-2">
                  <Paperclip className="w-4 h-4 text-sky-400 shrink-0" />
                  <h2 className="text-sm font-semibold text-slate-100">
                    证据媒体区 · Attempt #{selectedBundle.run.attempt}
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400">
                  <span>图片 {imageArtifacts.length}</span>
                  <span>·</span>
                  <span>日志/文本 {textArtifacts.length}</span>
                  {otherArtifacts.length > 0 && (
                    <>
                      <span>·</span>
                      <span>其他附件 {otherArtifacts.length}</span>
                    </>
                  )}
                </div>
              </div>

              {selectedBundle.artifacts.length === 0 ? (
                <div className="bg-[#11161f] border border-[#232c3d] rounded-2xl py-10 px-4 text-center text-xs text-slate-500">
                  本轮运行尚未上传图片或日志附件到服务端产物库
                </div>
              ) : (
                <div className="space-y-4 min-w-0">
                  {/* 4A. Image Thumbnail Gallery */}
                  {imageArtifacts.length > 0 && (
                    <div
                      data-testid="evidence-image-gallery"
                      className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 sm:p-5 space-y-3.5 min-w-0"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <ImageIcon className="w-4 h-4 text-emerald-400 shrink-0" />
                          <h3 className="text-xs sm:text-sm font-semibold text-slate-100">
                            证据截图画廊 ({imageArtifacts.length})
                          </h3>
                        </div>
                        <span className="text-[11px] text-slate-400">
                          点击任意缩略图打开多图全屏灯箱（支持 ← → 切图与原图下载）
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 min-w-0">
                        {imageArtifacts.map((art, idx) => {
                          const imgSrc = art.url || art.download_url;
                          const dlHref =
                            art.attachment_url || `${art.download_url}?download=1`;
                          const fmtTag = formatImageTypeBadge(art);
                          return (
                            <div
                              key={art.id}
                              data-testid={`gallery-image-card-${idx}`}
                              data-artifact-id={art.id}
                              className="rounded-xl bg-[#0b0e14] border border-[#232c3d] overflow-hidden flex flex-col min-w-0"
                            >
                              <button
                                type="button"
                                data-testid={`artifact-image-preview-${art.id}`}
                                onClick={() => {
                                  const item = lightboxItems[idx];
                                  if (item) {
                                    setLightboxArtifactKey(getLightboxItemKey(item));
                                  }
                                }}
                                className="relative group block w-full h-44 sm:h-40 bg-[#070a0f] border-b border-[#232c3d] overflow-hidden cursor-pointer"
                              >
                                <img
                                  data-testid={`gallery-image-thumb-${idx}`}
                                  src={imgSrc}
                                  alt={art.filename}
                                  loading="lazy"
                                  className="w-full h-full object-contain"
                                />
                                <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-black/75 border border-white/15 font-mono text-[10px] text-slate-200 tabular-nums">
                                  {idx + 1} / {imageArtifacts.length}
                                </span>
                                <span className="absolute inset-0 bg-black/40 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 flex items-end sm:items-center justify-end sm:justify-center p-2 sm:p-0">
                                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/80 border border-white/15 text-white text-[11px] font-medium">
                                    <Eye className="w-3.5 h-3.5 text-sky-300" />
                                    <span>灯箱放大</span>
                                  </span>
                                </span>
                              </button>

                              <div className="p-3 flex items-start justify-between gap-2 text-xs min-w-0">
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div
                                    className="font-mono text-xs text-slate-100 truncate"
                                    title={art.filename}
                                  >
                                    {art.filename}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-slate-400">
                                    <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
                                      {ARTIFACT_KIND_LABELS[art.kind]}
                                    </span>
                                    <span className="px-1.5 py-0.2 rounded bg-[#161c28] border border-[#232c3d] text-slate-300">
                                      {fmtTag}
                                    </span>
                                    <span>{formatBytes(art.size_bytes)}</span>
                                    <button
                                      type="button"
                                      onClick={() => void handleCopySha(art.sha256)}
                                      className="inline-flex items-center gap-0.5 text-slate-500 hover:text-sky-300 cursor-pointer"
                                      title={`复制 SHA-256: ${art.sha256}`}
                                    >
                                      sha:{art.sha256.slice(0, 8)}
                                      {copiedSha === art.sha256 ? (
                                        <Check className="w-2.5 h-2.5 text-emerald-400" />
                                      ) : (
                                        <Copy className="w-2.5 h-2.5" />
                                      )}
                                    </button>
                                  </div>
                                </div>

                                <a
                                  href={dlHref}
                                  download={art.filename}
                                  className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-slate-200 shrink-0"
                                  title="下载原图"
                                  aria-label={`下载 ${art.filename}`}
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </a>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* 4B. Online Paginated Large Log / Text / JSON Viewer */}
                  {textArtifacts.length > 0 && (
                    <div
                      ref={logSectionRef}
                      id="evidence-log-section"
                      data-testid="evidence-log-section"
                      className="scroll-mt-4 min-w-0"
                    >
                      <ArtifactLogViewer
                        artifacts={textArtifacts}
                        selectedArtifactId={selectedLogArtifactId}
                        onSelectArtifact={setSelectedLogArtifactId}
                      />
                    </div>
                  )}

                  {/* 4C. Other Binary / Archive Attachments (safe attachment download) */}
                  {otherArtifacts.length > 0 && (
                    <div
                      data-testid="evidence-other-artifacts"
                      className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 space-y-3 min-w-0"
                    >
                      <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                        <HardDriveDownload className="w-3.5 h-3.5 text-slate-400" />
                        <span>其他归档与二进制产物 ({otherArtifacts.length})</span>
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {otherArtifacts.map((art) => (
                          <div
                            key={art.id}
                            className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] flex items-center justify-between gap-2 text-xs min-w-0"
                          >
                            <div className="min-w-0">
                              <div className="font-mono text-slate-200 truncate">
                                {art.filename}
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-500 mt-0.5">
                                <span>{ARTIFACT_KIND_LABELS[art.kind]}</span>
                                <span>{formatBytes(art.size_bytes)}</span>
                              </div>
                            </div>
                            <a
                              href={art.attachment_url || `${art.download_url}?download=1`}
                              download={art.filename}
                              className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-slate-200 shrink-0"
                              title="下载附件"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* =====================================================================
              SECTION 5: 3-Axis Audit Verdict + Real-Device Verification + Timeline
          ===================================================================== */}
          <section className="space-y-4 min-w-0">
            {/* 5A. 3-Axis Audit Verdict Card */}
            {latestAudit && <AuditVerdictCard audit={latestAudit} />}

            {/* 5B. Real-Device Verification Action Panel */}
            {showDeviceTestBanner && (
              <section
                ref={deviceVerificationRef}
                id="device-verification-section"
                data-testid="device-verification-section"
                className="scroll-mt-4 rounded-2xl border border-amber-500/45 bg-gradient-to-br from-amber-500/12 via-amber-500/6 to-[#11161f] p-4 sm:p-5 space-y-3.5 shadow-lg shadow-amber-950/20 min-w-0"
              >
                <div className="flex items-start gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center shrink-0 mt-0.5">
                    <CheckSquare className="w-4 h-4 text-amber-300" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold text-amber-200">
                      AI 已审计通过并自动放行 — 请部署到真机试测
                    </h3>
                    <p className="text-xs text-amber-200/75 mt-0.5">
                      所有自动化验收与三轴审计已完成。请在真机核验以下清单并给出结论：
                    </p>
                  </div>
                </div>

                {latestPassedChecklist.length > 0 && (
                  <div className="rounded-xl bg-[#0b0e14]/75 border border-amber-500/25 p-3.5">
                    <div className="text-[11px] font-medium text-amber-300/90 mb-2">
                      真机测试检查清单 (device_test_checklist)
                    </div>
                    <ul className="space-y-1.5">
                      {latestPassedChecklist.map((item, idx) => (
                        <li
                          key={idx}
                          className="flex items-start gap-2 text-xs text-slate-200 min-w-0"
                        >
                          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 shrink-0 mt-0.5">
                            {idx + 1}
                          </span>
                          <span className="break-words min-w-0">{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {isAdmin ? (
                  <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={submittingFeedback}
                      onClick={handleVerifyPass}
                      className="w-full sm:w-auto min-h-[44px] md:min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      真机实测通过
                    </button>
                    <button
                      type="button"
                      aria-pressed={feedbackMode === 'reopen'}
                      onClick={() => {
                        setFeedbackMode(feedbackMode === 'reopen' ? 'none' : 'reopen');
                        setFeedbackPriority(task.priority);
                      }}
                      className={`w-full sm:w-auto min-h-[44px] md:min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium cursor-pointer ${
                        feedbackMode === 'reopen'
                          ? 'bg-amber-500/25 border-amber-400 text-amber-100'
                          : 'bg-[#11161f] hover:bg-amber-500/15 border-amber-500/40 text-amber-200'
                      }`}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      有问题：回炉重做
                    </button>
                    <button
                      type="button"
                      aria-pressed={feedbackMode === 'file_bug'}
                      onClick={() => {
                        setFeedbackMode(
                          feedbackMode === 'file_bug' ? 'none' : 'file_bug',
                        );
                        setFeedbackPriority(Math.min(task.priority, 1));
                        if (!bugTitle) setBugTitle(`[真机反馈] ${task.title}`);
                      }}
                      className={`w-full sm:w-auto min-h-[44px] md:min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium cursor-pointer ${
                        feedbackMode === 'file_bug'
                          ? 'bg-rose-500/25 border-rose-400 text-rose-100'
                          : 'bg-[#11161f] hover:bg-rose-500/15 border-rose-500/40 text-rose-200'
                      }`}
                    >
                      <Bug className="w-3.5 h-3.5" />
                      有问题：提关联 Bug
                    </button>
                  </div>
                ) : (
                  <div className="text-[11px] text-amber-200/75 pt-1">
                    仅管理员可提交真机验收反馈（verified / reopen / file_bug）。
                  </div>
                )}

                {isAdmin && feedbackMode !== 'none' && (
                  <div
                    data-testid="device-feedback-form"
                    className="w-full bg-[#0b0e14] border border-[#232c3d] rounded-xl p-4 space-y-3 mt-2"
                  >
                    {feedbackMode === 'file_bug' && (
                      <div>
                        <label className="block text-xs font-medium text-slate-400 mb-1">
                          Bug 标题
                        </label>
                        <input
                          value={bugTitle}
                          onChange={(e) => setBugTitle(e.target.value)}
                          className="w-full min-h-[44px] md:min-h-[36px] px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-rose-500/70"
                        />
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">
                        {feedbackMode === 'reopen'
                          ? '回炉修改意见 / 复现现象'
                          : 'Bug 复现步骤与预期行为'}
                      </label>
                      <textarea
                        rows={3}
                        value={feedbackText}
                        onChange={(e) => setFeedbackText(e.target.value)}
                        placeholder="描述真机环境、操作步骤、实际异常..."
                        className="w-full px-3 py-2 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/70"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-slate-400">优先级:</span>
                        <select
                          value={feedbackPriority}
                          onChange={(e) => setFeedbackPriority(Number(e.target.value))}
                          className="min-h-[44px] md:min-h-[34px] px-2.5 py-1 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-200"
                        >
                          {[0, 1, 2, 3].map((p) => (
                            <option key={p} value={p}>
                              {PRIORITY_META[p].label}
                            </option>
                          ))}
                        </select>
                      </div>

                      {feedbackMode === 'file_bug' && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {CAPABILITY_PRESETS.map((cap) => (
                            <button
                              key={cap}
                              type="button"
                              onClick={() => toggleArr(bugCaps, setBugCaps, cap)}
                              className={`min-h-[36px] md:min-h-0 px-2.5 py-1 rounded text-xs md:text-[10px] font-mono border cursor-pointer ${
                                bugCaps.includes(cap)
                                  ? 'bg-sky-500/20 border-sky-500/45 text-sky-200'
                                  : 'bg-[#11161f] border-[#232c3d] text-slate-500'
                              }`}
                            >
                              {cap}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {feedbackMode === 'file_bug' && project && project.repos.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs text-slate-400">目标仓库:</span>
                        {project.repos.map((r) => (
                          <button
                            key={r.name}
                            type="button"
                            onClick={() => toggleArr(bugRepos, setBugRepos, r.name)}
                            className={`min-h-[36px] md:min-h-0 px-2.5 py-1 rounded text-xs md:text-[10px] font-mono border cursor-pointer ${
                              bugRepos.includes(r.name)
                                ? 'bg-indigo-500/20 border-indigo-500/45 text-indigo-200'
                                : 'bg-[#11161f] border-[#232c3d] text-slate-500'
                            }`}
                          >
                            {r.name}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="flex justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setFeedbackMode('none')}
                        className="min-h-[44px] md:min-h-[34px] px-3.5 py-1.5 rounded-lg text-xs text-slate-300 bg-[#161c28] border border-[#232c3d] cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={submittingFeedback}
                        onClick={
                          feedbackMode === 'reopen' ? handleReopen : handleFileBug
                        }
                        className={`min-h-[44px] md:min-h-[34px] px-4 py-1.5 rounded-lg text-xs font-semibold text-slate-950 disabled:opacity-50 cursor-pointer ${
                          feedbackMode === 'reopen'
                            ? 'bg-amber-400 hover:bg-amber-300'
                            : 'bg-rose-400 hover:bg-rose-300'
                        }`}
                      >
                        {submittingFeedback
                          ? '提交中...'
                          : feedbackMode === 'reopen'
                            ? '确认回炉重做'
                            : '确认创建关联 Bug'}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* 5C. Event Timeline */}
            {detail && detail.events.length > 0 && (
              <section
                data-testid="task-event-timeline"
                className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 sm:p-5 min-w-0"
              >
                <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider mb-3.5">
                  事件时间线 ({detail.events.length})
                </h3>
                <div className="relative pl-4 space-y-3 min-w-0 before:absolute before:left-[5px] before:top-1.5 before:bottom-1.5 before:w-px before:bg-[#232c3d]">
                  {detail.events.map((ev) => (
                    <div key={ev.id} className="relative text-xs min-w-0">
                      <span className="absolute -left-4 top-1.5 w-2.5 h-2.5 rounded-full bg-[#161c28] border border-sky-500/60" />
                      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                        <span className="font-mono text-[11px] text-slate-200 font-medium break-all">
                          {ev.event_type}
                        </span>
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-[#161c28] border border-[#232c3d] text-slate-400">
                          <span>
                            {ev.actor_name} ({ev.actor_role})
                          </span>
                          {ev.actor_deleted && (
                            <span className="text-[9px] px-1 rounded bg-zinc-500/20 text-zinc-400">
                              已删除
                            </span>
                          )}
                        </span>
                        <span className="text-[11px] text-slate-500 font-mono">
                          {formatDateTime(ev.created_at)}
                        </span>
                      </div>
                      {Object.keys(ev.payload).length > 0 && (
                        <pre className="mt-1.5 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d]/70 text-[11px] font-mono text-slate-400 overflow-x-auto max-w-full">
                          {JSON.stringify(ev.payload, null, 2)}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </section>
        </>
      )}

      {/* Multi-Image Fullscreen Lightbox */}
      {lightboxIndex !== null && lightboxItems.length > 0 && (
        <ImageLightbox
          items={lightboxItems}
          activeIndex={lightboxIndex}
          onIndexChange={handleLightboxIndexChange}
          showOpenInNewTab
          onClose={() => setLightboxArtifactKey(null)}
        />
      )}
    </div>
  );
}

function EvidenceRefChip({
  rawRef,
  bundle,
  onOpenImageArtifact,
  onFocusLogArtifact,
}: {
  rawRef: string;
  bundle: RunDetailBundle;
  onOpenImageArtifact: (artifactId: string) => void;
  onFocusLogArtifact: (artifactId: string) => void;
}) {
  const resolved: ResolvedEvidenceRef = useMemo(() => {
    const preResolved = bundle.resolved_evidence_refs?.[rawRef];
    if (preResolved) return preResolved;
    return resolveEvidenceRef(rawRef, bundle.artifacts);
  }, [rawRef, bundle]);

  if (resolved.matched && resolved.artifact_id) {
    const displayLabel = resolved.filename ?? rawRef;
    if (resolved.is_image) {
      return (
        <button
          type="button"
          data-testid={`evidence-ref-image-${resolved.filename ?? resolved.artifact_id}`}
          data-evidence-kind="image"
          data-raw-ref={rawRef}
          onClick={() => onOpenImageArtifact(resolved.artifact_id!)}
          title={`点击在灯箱中查看截图：${displayLabel} (${rawRef})`}
          className="inline-flex items-center gap-1.5 min-h-[36px] md:min-h-[26px] max-w-full px-2.5 py-1 rounded-lg bg-emerald-500/14 hover:bg-emerald-500/24 border border-emerald-500/40 font-mono text-[11px] text-emerald-200 cursor-pointer"
        >
          <ImageIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span className="truncate max-w-[200px] sm:max-w-[280px]">{displayLabel}</span>
          <span className="px-1.5 py-0.2 rounded bg-emerald-500/20 text-[10px] font-sans font-medium text-emerald-100 shrink-0">
            看截图
          </span>
        </button>
      );
    }

    if (resolved.is_text) {
      return (
        <button
          type="button"
          data-testid={`evidence-ref-log-${resolved.filename ?? resolved.artifact_id}`}
          data-evidence-kind="log"
          data-raw-ref={rawRef}
          onClick={() => onFocusLogArtifact(resolved.artifact_id!)}
          title={`点击定位到在线日志查看器：${displayLabel} (${rawRef})`}
          className="inline-flex items-center gap-1.5 min-h-[36px] md:min-h-[26px] max-w-full px-2.5 py-1 rounded-lg bg-cyan-500/14 hover:bg-cyan-500/24 border border-cyan-500/40 font-mono text-[11px] text-cyan-200 cursor-pointer"
        >
          <FileText className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span className="truncate max-w-[200px] sm:max-w-[280px]">{displayLabel}</span>
          <span className="px-1.5 py-0.2 rounded bg-cyan-500/20 text-[10px] font-sans font-medium text-cyan-100 shrink-0">
            看日志
          </span>
        </button>
      );
    }

    const dlHref =
      resolved.attachment_url ??
      (resolved.download_url ? `${resolved.download_url}?download=1` : '#');
    return (
      <a
        href={dlHref}
        download={resolved.filename ?? undefined}
        data-evidence-kind="download"
        data-raw-ref={rawRef}
        title={`下载附件：${displayLabel}`}
        className="inline-flex items-center gap-1.5 min-h-[36px] md:min-h-[26px] max-w-full px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#2d394f] font-mono text-[11px] text-sky-200"
      >
        <Download className="w-3.5 h-3.5 text-sky-400 shrink-0" />
        <span className="truncate max-w-[220px]">{displayLabel}</span>
      </a>
    );
  }

  // Legacy local-only path fallback (never renders broken image)
  return (
    <span
      data-testid="evidence-ref-local-only"
      data-evidence-kind="local_only"
      data-raw-ref={rawRef}
      title={`${rawRef} — 仅记录本机路径，未上传到服务端附件库`}
      className="inline-flex flex-wrap items-center gap-1.5 max-w-full px-2.5 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-[11px]"
    >
      <span className="font-mono text-slate-400 break-all">{rawRef}</span>
      <span className="px-1.5 py-0.2 rounded bg-zinc-500/18 border border-zinc-600/40 text-[10px] text-zinc-400 whitespace-nowrap">
        仅本地路径，未上传附件
      </span>
    </span>
  );
}

function RunStructuredReportSection({
  task,
  bundle,
  isAdmin,
  onOpenImageArtifact,
  onFocusLogArtifact,
  onMeasurementRechecked,
}: {
  task: TaskDTO;
  bundle: RunDetailBundle;
  isAdmin: boolean;
  onOpenImageArtifact: (artifactId: string) => void;
  onFocusLogArtifact: (artifactId: string) => void;
  onMeasurementRechecked: () => void;
}) {
  const { run, report } = bundle;
  const r = report?.report;
  const latestAuditTier =
    bundle.audits.length > 0
      ? bundle.audits[bundle.audits.length - 1].verification_tier
      : null;
  const effectiveChecks =
    bundle.measurement_checks ?? report?.measurement_checks ?? [];
  const combinedRedactionReasons = Array.from(
    new Set([
      ...(report?.redaction_reasons ?? []),
      ...(bundle.failure_handoff?.redaction_reasons ?? []),
    ]),
  );

  return (
    <div className="space-y-4 min-w-0">
      {/* Run Meta Header */}
      <div className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs min-w-0">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-mono font-semibold text-slate-100">
              Attempt #{run.attempt}
            </span>
            <RunStatusBadge status={run.status} />
            {(bundle.verification_gate?.effective_tier ??
              report?.verification_tier ??
              run.verification_tier) && (
              <VerificationTierBadge
                tier={
                  (bundle.verification_gate?.effective_tier ??
                    report?.verification_tier ??
                    run.verification_tier)!
                }
                compact
              />
            )}
            <span className="text-slate-200 font-medium">{run.agent_name}</span>
            <span className="text-slate-500 font-mono">@ {run.host}</span>
            {run.model && (
              <span className="px-2 py-0.5 rounded-md bg-[#161c28] border border-[#232c3d] text-[10px] font-mono text-slate-300">
                {run.model}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400 font-mono">
            {run.branch && (
              <span className="inline-flex items-center gap-1 break-all">
                <GitBranch className="w-3 h-3 shrink-0" />
                {run.branch}
              </span>
            )}
            <span>开始: {formatDateTime(run.started_at)}</span>
            {run.submitted_at && <span>提交: {formatDateTime(run.submitted_at)}</span>}
          </div>
        </div>
        <div className="text-[11px] font-mono text-slate-500 break-all">
          conv: {run.conversation_id}
        </div>
      </div>

      {/* Synthetic Failure Handoff Diagnostic Card (APM-19 / APM-22 AC-2) */}
      {bundle.failure_handoff && (
        <FailureHandoffCard
          handoff={bundle.failure_handoff}
          runAttempt={run.attempt}
        />
      )}

      {/* Five-Tier Verification Signal & Redaction Audit Card (APM-20 / APM-22 AC-2) */}
      <VerificationSignalCard
        runTier={run.verification_tier}
        reportTier={report?.verification_tier}
        auditTier={latestAuditTier}
        gate={bundle.verification_gate}
        redactionReasons={combinedRedactionReasons}
      />

      {/* Quantitative Measurement Reconciliation Table (APM-20 / APM-22 AC-2) */}
      <MeasurementReconciliationCard
        specs={task.measurements_spec ?? []}
        claims={r?.measurements_claims ?? []}
        checks={effectiveChecks}
        runId={run.id}
        isAdmin={isAdmin}
        onRecheckSuccess={onMeasurementRechecked}
      />

      {/* Report Summary */}
      {r && (
        <div className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 sm:p-5 min-w-0">
          <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1.5">
            执行总结 (Report Summary)
          </div>
          <p className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed break-words">
            {r.summary}
          </p>
        </div>
      )}

      {/* Implementation Diffs Card */}
      {r && (
        <div className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 sm:p-5 space-y-2.5 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-200">
              实现偏差声明 (Implementation Diffs)
            </h3>
            {r.implementation_diffs.length === 0 && r.no_diff_confirmed && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
                <CheckCircle2 className="w-3 h-3 shrink-0" />
                <span>已确认无需求偏差 (no_diff_confirmed)</span>
              </span>
            )}
          </div>
          {r.implementation_diffs.length > 0 && (
            <div className="space-y-2">
              {r.implementation_diffs.map((diff, idx) => {
                const style =
                  diff.kind === 'gap'
                    ? 'bg-red-500/10 border-red-500/35 text-red-200'
                    : diff.kind === 'deviation'
                      ? 'bg-amber-500/10 border-amber-500/35 text-amber-200'
                      : 'bg-sky-500/10 border-sky-500/35 text-sky-200';
                const badgeLabel =
                  diff.kind === 'gap'
                    ? 'GAP 缺口'
                    : diff.kind === 'deviation'
                      ? 'DEVIATION 偏差'
                      : 'ASSUMPTION 假设';
                return (
                  <div
                    key={idx}
                    className={`rounded-xl border p-3 text-xs space-y-1 min-w-0 ${style}`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded bg-black/25">
                        {badgeLabel}
                      </span>
                      <span className="font-medium break-words">{diff.summary}</span>
                    </div>
                    <p className="text-[11px] opacity-85 break-words">原因: {diff.reason}</p>
                    <p className="text-[11px] opacity-85 break-words">影响: {diff.impact}</p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Requirement-to-Test Matrix */}
      {r && r.requirement_matrix.length > 0 && (
        <div
          data-testid="requirement-matrix-card"
          className="bg-[#11161f] border border-[#232c3d] rounded-2xl overflow-hidden min-w-0"
        >
          <div className="px-4 py-3 border-b border-[#232c3d] text-xs font-semibold text-slate-200">
            需求-测试对照矩阵 (Requirement Matrix)
          </div>

          {/* Mobile stacked cards (< md) */}
          <div className="md:hidden divide-y divide-[#232c3d]/70">
            {r.requirement_matrix.map((item, idx) => {
              const stStyle =
                item.status === 'met'
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : item.status === 'partial'
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                    : item.status === 'blocked_manual'
                      ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                      : 'bg-red-500/15 text-red-300 border-red-500/30';
              return (
                <div key={idx} className="p-3.5 space-y-2 text-xs min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold text-sky-300">
                      {item.criterion_id}
                    </span>
                    <span
                      className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-mono border ${stStyle}`}
                    >
                      {item.status}
                    </span>
                  </div>
                  <div className="text-slate-100 leading-relaxed break-words">
                    {item.criterion_text}
                  </div>
                  <div className="text-[11px] text-slate-400 break-words">
                    用例: {item.test_case}
                  </div>
                  <div className="text-[11px] text-slate-300 bg-[#0b0e14] border border-[#232c3d]/80 rounded-lg p-2.5 break-words">
                    {item.result}
                  </div>
                  {item.evidence_refs.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 max-w-full pt-0.5">
                      {item.evidence_refs.map((ref, i) => (
                        <EvidenceRefChip
                          key={`${ref}-${i}`}
                          rawRef={ref}
                          bundle={bundle}
                          onOpenImageArtifact={onOpenImageArtifact}
                          onFocusLogArtifact={onFocusLogArtifact}
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Desktop table (>= md) */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#232c3d] bg-[#0b0e14]/50 text-[11px] text-slate-400">
                  <th className="py-2.5 px-4 w-20">AC</th>
                  <th className="py-2.5 px-3 w-24">状态</th>
                  <th className="py-2.5 px-3 w-[40%]">需求条款 / 测试用例</th>
                  <th className="py-2.5 px-4">实测结果与关联证据</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#232c3d]/70">
                {r.requirement_matrix.map((item, idx) => {
                  const stStyle =
                    item.status === 'met'
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : item.status === 'partial'
                        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                        : item.status === 'blocked_manual'
                          ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                          : 'bg-red-500/15 text-red-300 border-red-500/30';
                  return (
                    <tr key={idx}>
                      <td className="py-3 px-4 font-mono text-[11px] font-semibold text-sky-300 align-top">
                        {item.criterion_id}
                      </td>
                      <td className="py-3 px-3 align-top">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-mono border ${stStyle}`}
                        >
                          {item.status}
                        </span>
                      </td>
                      <td className="py-3 px-3 align-top space-y-1">
                        <div className="text-slate-200 leading-relaxed break-words">
                          {item.criterion_text}
                        </div>
                        <div className="text-[11px] text-slate-400 break-words">
                          用例: {item.test_case}
                        </div>
                      </td>
                      <td className="py-3 px-4 align-top space-y-2">
                        <div className="text-slate-300 leading-relaxed break-words">
                          {item.result}
                        </div>
                        {item.evidence_refs.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {item.evidence_refs.map((ref, i) => (
                              <EvidenceRefChip
                                key={`${ref}-${i}`}
                                rawRef={ref}
                                bundle={bundle}
                                onOpenImageArtifact={onOpenImageArtifact}
                                onFocusLogArtifact={onFocusLogArtifact}
                              />
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Build & Test Results */}
      {r && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 min-w-0">
          {/* Build Results */}
          <div className="min-w-0 bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 sm:p-5 space-y-3">
            <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5 text-cyan-400" />
              <span>构建结果 (Build Results)</span>
            </h3>
            <div className="space-y-2.5 min-w-0">
              {r.build_results.map((br, idx) => (
                <div
                  key={idx}
                  className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-xs space-y-1.5 min-w-0"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-slate-200 truncate">
                      {br.repo}
                    </span>
                    <span
                      className={`font-mono text-[10px] px-1.5 py-0.5 rounded border shrink-0 ${
                        br.exit_code === 0
                          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                          : 'bg-red-500/15 border-red-500/35 text-red-300'
                      }`}
                    >
                      exit {br.exit_code}
                    </span>
                  </div>
                  <div className="overflow-x-auto max-w-full rounded bg-[#11161f]/60 px-2.5 py-1.5">
                    <code className="block text-[11px] font-mono text-slate-400 whitespace-pre">
                      $ {br.command}
                    </code>
                  </div>
                  <div className="flex flex-wrap gap-2 text-[10px] font-mono text-slate-500">
                    {br.branch && <span className="break-all">branch: {br.branch}</span>}
                    {br.commit_sha && <span>sha: {br.commit_sha.slice(0, 8)}</span>}
                    {br.duration_ms !== undefined && (
                      <span>{(br.duration_ms / 1000).toFixed(1)}s</span>
                    )}
                  </div>
                  {br.notes && (
                    <p className="text-[11px] text-slate-300 pt-0.5 break-words">
                      {br.notes}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Test Results */}
          <div
            data-testid="test-results-card"
            className="min-w-0 bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 sm:p-5 space-y-3"
          >
            <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
              <FlaskConical className="w-3.5 h-3.5 text-teal-400" />
              <span>L1 / L2 / L3 测试结果</span>
            </h3>
            <div className="space-y-2.5 min-w-0">
              {r.test_results.map((tr, idx) => {
                const lvlColor =
                  tr.level === 'L1_unit'
                    ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                    : tr.level === 'L2_runtime'
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/30';
                return (
                  <div
                    key={idx}
                    className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-xs space-y-2 min-w-0"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                        <span
                          className={`font-mono text-[10px] px-1.5 py-0.5 rounded border shrink-0 ${lvlColor}`}
                        >
                          {tr.level}
                        </span>
                        <span className="font-medium text-slate-200 break-words">
                          {tr.name}
                        </span>
                      </div>
                      {tr.exit_code !== undefined && (
                        <span
                          className={`font-mono text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
                            tr.exit_code === 0
                              ? 'text-emerald-300 bg-emerald-500/10'
                              : 'text-red-300 bg-red-500/10'
                          }`}
                        >
                          exit {tr.exit_code}
                        </span>
                      )}
                    </div>
                    {tr.command && (
                      <div className="overflow-x-auto max-w-full rounded bg-[#11161f]/60 px-2.5 py-1.5">
                        <code className="block text-[11px] font-mono text-slate-400 whitespace-pre">
                          $ {tr.command}
                        </code>
                      </div>
                    )}
                    <p className="text-[11px] text-slate-300 leading-relaxed break-words">
                      {tr.summary}
                    </p>
                    {(tr.passed_count !== undefined || tr.failed_count !== undefined) && (
                      <div className="text-[10px] font-mono flex gap-2">
                        <span className="text-emerald-300">
                          pass: {tr.passed_count ?? 0}
                        </span>
                        <span
                          className={
                            (tr.failed_count ?? 0) > 0
                              ? 'text-red-300'
                              : 'text-slate-500'
                          }
                        >
                          fail: {tr.failed_count ?? 0}
                        </span>
                      </div>
                    )}
                    {tr.evidence_refs && tr.evidence_refs.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {tr.evidence_refs.map((ref, i) => (
                          <EvidenceRefChip
                            key={`${ref}-${i}`}
                            rawRef={ref}
                            bundle={bundle}
                            onOpenImageArtifact={onOpenImageArtifact}
                            onFocusLogArtifact={onFocusLogArtifact}
                          />
                        ))}
                      </div>
                    )}
                    {tr.manual_steps.length > 0 && (
                      <div className="pt-1.5 border-t border-[#232c3d]/70">
                        <div className="text-[10px] text-amber-300 font-medium mb-1">
                          人工步骤 (manual_steps):
                        </div>
                        <ol className="list-decimal list-inside space-y-0.5 text-[11px] text-slate-300 break-words">
                          {tr.manual_steps.map((step, i) => (
                            <li key={i}>{step}</li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Device Test Checklist Card (when report has checklist & banner isn't already showing it) */}
      {r && r.device_test_checklist && r.device_test_checklist.length > 0 && (
        <div className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 sm:p-5 space-y-2.5 min-w-0">
          <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <CheckSquare className="w-3.5 h-3.5 text-amber-400" />
            <span>真机验收核对清单 (device_test_checklist)</span>
          </h3>
          <ul className="space-y-1.5">
            {r.device_test_checklist.map((item, idx) => (
              <li
                key={idx}
                className="flex items-start gap-2 text-xs text-slate-200 min-w-0"
              >
                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-amber-300 shrink-0 mt-0.5">
                  {idx + 1}
                </span>
                <span className="leading-relaxed break-words min-w-0">{item}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Diff File Summary */}
      {r && r.diff_summary.repos.length > 0 && (
        <div className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-4 sm:p-5 space-y-2.5 min-w-0">
          <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <FileCode2 className="w-3.5 h-3.5 text-indigo-400" />
            <span>代码变更摘要 (Diff Summary)</span>
          </h3>
          <div className="space-y-2.5 min-w-0">
            {r.diff_summary.repos.map((ds, idx) => (
              <div
                key={idx}
                className={`p-3 rounded-xl border text-xs min-w-0 ${
                  ds.touched_existing_tests
                    ? 'bg-amber-500/8 border-amber-500/45'
                    : 'bg-[#0b0e14] border-[#232c3d]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-semibold text-slate-100">
                      {ds.repo}
                    </span>
                    {ds.touched_existing_tests && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/20 border border-amber-500/50 text-amber-200">
                        <AlertTriangle className="w-3 h-3" />
                        改动了现有测试 (touched_existing_tests)
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] flex items-center gap-2 tabular-nums">
                    <span className="text-slate-400">{ds.files_changed} 文件</span>
                    <span className="text-emerald-400">+{ds.insertions}</span>
                    <span className="text-red-400">-{ds.deletions}</span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 max-w-full">
                  {ds.changed_files.map((file, i) => (
                    <span
                      key={i}
                      className="max-w-full overflow-x-auto whitespace-nowrap px-2 py-0.5 rounded bg-[#161c28] border border-[#232c3d] font-mono text-[10px] text-slate-300"
                    >
                      {file}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function AuditVerdictCard({ audit }: { audit: AuditVerdictDTO }) {
  const v = audit.verdict;
  const decisionMeta =
    v.decision === 'pass'
      ? {
          label: '放行 PASS',
          bg: 'bg-emerald-500/10 border-emerald-500/40',
          badge: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/45',
          Icon: ShieldCheck,
          iconColor: 'text-emerald-400',
        }
      : v.decision === 'retry'
        ? {
            label: '打回重试 RETRY',
            bg: 'bg-amber-500/10 border-amber-500/40',
            badge: 'bg-amber-500/20 text-amber-200 border-amber-500/45',
            Icon: RotateCcw,
            iconColor: 'text-amber-400',
          }
        : v.decision === 'reject_fabrication'
          ? {
              label: '造假驳回 REJECT',
              bg: 'bg-red-500/12 border-red-500/45',
              badge: 'bg-red-500/25 text-red-200 border-red-500/50',
              Icon: ShieldAlert,
              iconColor: 'text-red-400',
            }
          : {
              label: '阻塞 BLOCK',
              bg: 'bg-red-500/10 border-red-500/40',
              badge: 'bg-red-500/20 text-red-200 border-red-500/45',
              Icon: AlertTriangle,
              iconColor: 'text-red-400',
            };

  const axisStyle = (status: string) => {
    if (status === 'pass' || status === 'verified')
      return 'text-emerald-300 bg-emerald-500/15 border-emerald-500/35';
    if (status === 'warn' || status === 'suspicious')
      return 'text-amber-300 bg-amber-500/15 border-amber-500/35';
    return 'text-red-300 bg-red-500/15 border-red-500/35';
  };

  return (
    <div
      data-testid="audit-verdict-card"
      className={`rounded-2xl border p-4 sm:p-5 space-y-3.5 min-w-0 ${decisionMeta.bg}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <decisionMeta.Icon className={`w-4 h-4 ${decisionMeta.iconColor}`} />
          <h3 className="text-xs sm:text-sm font-semibold text-slate-100">
            三轴证据审计结论 (3-Axis Audit Verdict)
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {audit.verification_tier && (
            <VerificationTierBadge tier={audit.verification_tier} compact />
          )}
          <span
            className={`font-mono text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${decisionMeta.badge}`}
          >
            {decisionMeta.label}
          </span>
          <span className="text-[11px] font-mono text-slate-400">
            {formatDateTime(audit.created_at)}
          </span>
        </div>
      </div>

      <p className="text-xs text-slate-200 leading-relaxed break-words">{v.summary}</p>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {/* Rationality */}
        <div className="p-3.5 rounded-xl bg-[#0b0e14]/75 border border-[#232c3d] space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-300">
              合理性 Rationality
            </span>
            <span
              className={`font-mono text-[10px] px-1.5 py-0.5 rounded border uppercase ${axisStyle(v.rationality.status)}`}
            >
              {v.rationality.status}
            </span>
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed break-words">
            {v.rationality.notes}
          </p>
        </div>

        {/* Completeness */}
        <div className="p-3.5 rounded-xl bg-[#0b0e14]/75 border border-[#232c3d] space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-300">
              完整性 Completeness
            </span>
            <span
              className={`font-mono text-[10px] px-1.5 py-0.5 rounded border uppercase ${axisStyle(v.completeness.status)}`}
            >
              {v.completeness.status}
            </span>
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed break-words">
            {v.completeness.notes}
          </p>
          {v.completeness.missing_items.length > 0 && (
            <ul className="list-disc list-inside text-[10px] text-amber-300 space-y-0.5 pt-1 break-words">
              {v.completeness.missing_items.map((mi, i) => (
                <li key={i}>{mi}</li>
              ))}
            </ul>
          )}
        </div>

        {/* Authenticity */}
        <div className="p-3.5 rounded-xl bg-[#0b0e14]/75 border border-[#232c3d] space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-300">
              真实性 Authenticity
            </span>
            <span
              className={`font-mono text-[10px] px-1.5 py-0.5 rounded border uppercase ${axisStyle(v.authenticity.status)}`}
            >
              {v.authenticity.status}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <span
              className={`text-[10px] px-1.5 py-0.5 rounded border font-mono ${
                v.authenticity.transcript_checked
                  ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-300'
                  : 'bg-zinc-500/10 border-zinc-600 text-zinc-400'
              }`}
            >
              transcript: {v.authenticity.transcript_checked ? '已核验' : '未核验'}
            </span>
            <span
              className={`text-[10px] px-1.5 py-0.5 rounded border font-mono ${
                v.authenticity.evidence_checked
                  ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-300'
                  : 'bg-zinc-500/10 border-zinc-600 text-zinc-400'
              }`}
            >
              evidence: {v.authenticity.evidence_checked ? '已核验' : '未核验'}
            </span>
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed break-words">
            {v.authenticity.notes}
          </p>
        </div>
      </div>

      {v.retry_instructions && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs">
          <div className="text-[11px] font-semibold text-amber-300 mb-1">
            打回整改指令 (retry_instructions)
          </div>
          <p className="text-amber-100 whitespace-pre-wrap leading-relaxed break-words">
            {v.retry_instructions}
          </p>
        </div>
      )}
    </div>
  );
}
