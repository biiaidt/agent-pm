import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  Bot,
  Clock,
  GitBranch,
  Loader2,
  MessageSquareText,
  Server,
  User,
  X,
} from 'lucide-react';
import {
  summarizeTaskDescription,
  type AgentRunDTO,
  type TaskDTO,
  type TaskType,
} from '@agent-pm/shared';
import { api } from '../api';
import { buildTaskHref, isPlainLeftClick } from '../routing';
import { formatRemainingSeconds } from '../utils';
import { PriorityBadge, RunStatusBadge, TaskTypeBadge } from './Badges';

const VIEWPORT_MARGIN = 12;
const ANCHOR_GAP = 8;
const MOBILE_BREAKPOINT = 768;
const DESKTOP_WIDTH = 396;

// On-demand fallback cache in case an older backend snapshot omits lightweight task fields
const previewTaskCache = new Map<string, TaskDTO>();

export interface ActiveRunPreviewPopoverProps {
  run: AgentRunDTO | null;
  anchorEl: HTMLElement | null;
  taskFromList?: TaskDTO;
  isStale: boolean;
  nowMs: number;
  onClose: () => void;
  onOpenDetail: (taskKey: string) => void;
}

interface PopoverCoords {
  top: number;
  left: number;
  maxHeight: number;
  placement: 'bottom' | 'top' | 'clamped';
}

export function ActiveRunPreviewPopover({
  run,
  anchorEl,
  taskFromList,
  isStale,
  nowMs,
  onClose,
  onOpenDetail,
}: ActiveRunPreviewPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [enableTransition, setEnableTransition] = useState(false);
  const [cachedTask, setCachedTask] = useState<TaskDTO | null>(null);
  const [fetchingFallback, setFetchingFallback] = useState(false);

  const isMobile = viewport.width < MOBILE_BREAKPOINT;

  // Track viewport resizes cleanly
  useEffect(() => {
    function handleResize() {
      setViewport({
        width: window.innerWidth,
        height: window.innerHeight,
      });
    }
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // On-demand fallback fetch + cache only when neither snapshot nor task list provides metadata
  useEffect(() => {
    if (!run) {
      setCachedTask(null);
      setFetchingFallback(false);
      return;
    }

    const existingCache = previewTaskCache.get(run.task_key) ?? null;
    if (existingCache) {
      setCachedTask(existingCache);
    } else {
      setCachedTask(null);
    }

    const hasTitle = Boolean(run.task_title ?? taskFromList?.title ?? existingCache?.title);
    const hasSummary =
      run.task_summary !== undefined ||
      taskFromList !== undefined ||
      existingCache !== null;

    if (hasTitle && hasSummary) {
      setFetchingFallback(false);
      return;
    }

    let cancelled = false;
    setFetchingFallback(true);
    void api.tasks
      .get(run.task_key)
      .then((res) => {
        previewTaskCache.set(run.task_key, res.task);
        if (!cancelled) {
          setCachedTask(res.task);
        }
      })
      .catch(() => {
        // Keep whatever lightweight fields are already present
      })
      .finally(() => {
        if (!cancelled) {
          setFetchingFallback(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [run, taskFromList]);

  // Esc key closes preview
  useEffect(() => {
    if (!run) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [run, onClose]);

  // Desktop outside-click handler (ignores trigger cards so switching runs is 1-click smooth)
  useEffect(() => {
    if (!run || isMobile) return;
    function handlePointerDown(e: PointerEvent) {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (target.closest('[data-run-preview-trigger]')) return;
      onClose();
    }
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [run, isMobile, onClose]);

  // Compute desktop popover coordinates strictly inside viewport bounds
  useLayoutEffect(() => {
    if (!run || isMobile) {
      setCoords(null);
      setEnableTransition(false);
      return;
    }

    const updatePosition = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const maxHeight = Math.max(200, vh - VIEWPORT_MARGIN * 2);
      const popEl = popoverRef.current;
      const measuredRect = popEl?.getBoundingClientRect();
      const popWidth = Math.min(
        measuredRect && measuredRect.width > 0 ? measuredRect.width : DESKTOP_WIDTH,
        vw - VIEWPORT_MARGIN * 2,
      );
      const popHeight = Math.min(
        measuredRect && measuredRect.height > 0 ? measuredRect.height : 300,
        maxHeight,
      );

      if (!anchorEl || !anchorEl.isConnected) {
        setCoords({
          top: Math.max(VIEWPORT_MARGIN, Math.round((vh - popHeight) / 2)),
          left: Math.max(VIEWPORT_MARGIN, Math.round((vw - popWidth) / 2)),
          maxHeight,
          placement: 'clamped',
        });
        return;
      }

      const rect = anchorEl.getBoundingClientRect();
      let left = rect.left;
      const maxLeft = Math.max(VIEWPORT_MARGIN, vw - VIEWPORT_MARGIN - popWidth);
      left = Math.min(Math.max(VIEWPORT_MARGIN, left), maxLeft);

      const spaceBelow = vh - VIEWPORT_MARGIN - (rect.bottom + ANCHOR_GAP);
      const spaceAbove = rect.top - ANCHOR_GAP - VIEWPORT_MARGIN;

      let top: number;
      let placement: PopoverCoords['placement'];

      if (spaceBelow >= popHeight) {
        top = rect.bottom + ANCHOR_GAP;
        placement = 'bottom';
      } else if (spaceAbove >= popHeight) {
        top = rect.top - ANCHOR_GAP - popHeight;
        placement = 'top';
      } else if (spaceBelow >= spaceAbove) {
        top = Math.max(VIEWPORT_MARGIN, vh - VIEWPORT_MARGIN - popHeight);
        placement = 'clamped';
      } else {
        top = VIEWPORT_MARGIN;
        placement = 'clamped';
      }

      setCoords({
        top: Math.round(top),
        left: Math.round(left),
        maxHeight,
        placement,
      });
    };

    updatePosition();
    const rafId = window.requestAnimationFrame(() => {
      updatePosition();
      setEnableTransition(true);
    });
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [run, anchorEl, isMobile, viewport, cachedTask, taskFromList]);

  if (!run || typeof document === 'undefined') {
    return null;
  }

  const resolvedTask = taskFromList ?? cachedTask ?? undefined;
  const taskTitle = run.task_title ?? resolvedTask?.title ?? '';
  const taskType: TaskType | undefined = run.task_type ?? resolvedTask?.type;
  const taskPriority: number | undefined = run.task_priority ?? resolvedTask?.priority;
  const rawSummary =
    run.task_summary !== undefined
      ? run.task_summary
      : resolvedTask?.description
        ? summarizeTaskDescription(resolvedTask.description)
        : '';
  const taskSummary = rawSummary.trim();
  const reporterName =
    run.task_reporter_name ??
    resolvedTask?.reporter_name ??
    resolvedTask?.created_by_name ??
    null;
  const reporterDeleted = Boolean(
    resolvedTask && (resolvedTask.reporter_deleted || resolvedTask.created_by_deleted),
  );
  const rem = formatRemainingSeconds(run.lease_expires_at, nowMs);

  const cardBody = (
    <>
      {/* Header: Key + Priority + Type + Close */}
      <div className="flex items-center justify-between gap-2 px-4 pt-3.5 pb-2.5 border-b border-[#232c3d]">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          <span
            data-testid="run-preview-task-key"
            className="font-mono text-xs font-bold text-sky-400 px-1.5 py-0.5 rounded bg-sky-500/10 border border-sky-500/25 shrink-0"
          >
            {run.task_key}
          </span>
          {taskPriority !== undefined && <PriorityBadge priority={taskPriority} />}
          {taskType && <TaskTypeBadge type={taskType} />}
        </div>
        <button
          type="button"
          data-testid="run-preview-close-btn"
          onClick={onClose}
          className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1 -mr-2 md:mr-0 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] transition cursor-pointer shrink-0"
          aria-label="关闭任务预览"
          title="关闭 (Esc)"
        >
          <X className="w-5 h-5 md:w-4 md:h-4" />
        </button>
      </div>

      {/* Body */}
      <div className="px-4 py-3 space-y-3">
        {/* Complete Task Title */}
        <div>
          {taskTitle ? (
            <h3
              data-testid="run-preview-title"
              className="text-sm font-semibold text-slate-100 leading-snug break-words"
            >
              {taskTitle}
            </h3>
          ) : fetchingFallback ? (
            <div className="flex items-center gap-1.5 text-xs text-slate-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
              <span>正在加载任务标题...</span>
            </div>
          ) : (
            <h3
              data-testid="run-preview-title"
              className="text-sm font-semibold text-slate-300 leading-snug"
            >
              {run.task_key}
            </h3>
          )}
        </div>

        {/* Concise 2-3 Line Problem Summary */}
        <div className="rounded-lg bg-[#0b0e14]/80 border border-[#232c3d]/90 px-3 py-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
            问题概要
          </div>
          {taskSummary ? (
            <p
              data-testid="run-preview-summary"
              className="text-xs text-slate-300 leading-relaxed line-clamp-3 break-words"
            >
              {taskSummary}
            </p>
          ) : fetchingFallback ? (
            <p className="text-xs text-slate-500">正在加载概要...</p>
          ) : (
            <p
              data-testid="run-preview-summary"
              className="text-xs text-slate-500 italic"
            >
              暂无任务描述概要
            </p>
          )}
        </div>

        {/* Execution Snapshot */}
        <div className="space-y-2 text-[11px]">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5">
              <RunStatusBadge status={isStale ? 'stale' : run.status} />
              <span
                className={`inline-flex items-center gap-1 font-mono tabular-nums ${
                  isStale || rem.isWarning ? 'text-amber-300' : 'text-emerald-300'
                }`}
              >
                <Clock className="w-3 h-3" />
                {rem.text}
              </span>
            </div>
            {reporterName && (
              <span
                data-testid="run-preview-reporter"
                className="inline-flex items-center gap-1 text-slate-400 max-w-full"
              >
                <User className="w-3 h-3 text-slate-500 shrink-0" />
                <span className="truncate max-w-[140px]" title={reporterName}>
                  提交人: {reporterName}
                </span>
                {reporterDeleted && (
                  <span className="px-1 rounded bg-zinc-500/20 border border-zinc-600/40 text-[9px] text-zinc-400 shrink-0">
                    已删除
                  </span>
                )}
              </span>
            )}
          </div>

          <div
            data-testid="run-preview-runtime-meta"
            className="grid grid-cols-1 gap-1 rounded-lg bg-[#161c28]/70 border border-[#232c3d]/70 px-2.5 py-2 text-slate-300"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <Bot className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="font-medium truncate">{run.agent_name}</span>
              <span className="font-mono text-[10px] text-slate-500 shrink-0">
                #{run.attempt}
              </span>
              <span className="text-slate-600">·</span>
              <Server className="w-3 h-3 text-slate-500 shrink-0" />
              <span className="font-mono text-slate-400 truncate">{run.host}</span>
            </div>
            {run.branch && (
              <div className="flex items-center gap-1.5 min-w-0 text-slate-400">
                <GitBranch className="w-3 h-3 text-slate-500 shrink-0" />
                <span className="font-mono truncate">{run.branch}</span>
              </div>
            )}
          </div>

          {run.phase_note && (
            <div
              data-testid="run-preview-phase-note"
              className="flex items-start gap-1.5 rounded-lg bg-sky-500/8 border border-sky-500/20 px-2.5 py-1.5 text-slate-200"
            >
              <MessageSquareText className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
              <p className="leading-relaxed line-clamp-2 break-words">{run.phase_note}</p>
            </div>
          )}
        </div>
      </div>

      {/* Footer: Esc hint + Primary "查看详情" CTA */}
      <div className="px-4 py-3 border-t border-[#232c3d] bg-[#0e131b]/80 flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 md:gap-3">
        <span className="text-[11px] text-slate-500 hidden md:inline">
          按 <kbd className="font-mono px-1 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-slate-400">Esc</kbd> 或点击空白处关闭
        </span>
        <a
          href={buildTaskHref(run.task_key)}
          data-testid="run-preview-view-detail-btn"
          onClick={(e) => {
            if (isPlainLeftClick(e)) {
              e.preventDefault();
              const key = run.task_key;
              onClose();
              onOpenDetail(key);
            }
          }}
          className="w-full md:w-auto min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs transition cursor-pointer shrink-0 shadow-sm"
        >
          <span>查看详情</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </a>
      </div>
    </>
  );

  if (isMobile) {
    return createPortal(
      <div
        data-testid="active-run-preview-backdrop"
        className="fixed inset-0 z-50 flex items-end justify-center bg-black/65 backdrop-blur-[1px]"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          ref={popoverRef}
          role="dialog"
          aria-modal="true"
          aria-label={`任务 ${run.task_key} 快速预览`}
          data-testid="active-run-preview"
          data-preview-mode="sheet"
          data-preview-task-key={run.task_key}
          className="w-full max-w-full rounded-t-2xl bg-[#11161f] border-t border-x border-[#2d394f] shadow-2xl max-h-[82dvh] overflow-y-auto pb-[env(safe-area-inset-bottom)]"
        >
          <div className="pt-2 pb-0.5 flex justify-center">
            <span className="w-10 h-1 rounded-full bg-slate-600/80" />
          </div>
          {cardBody}
        </div>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-modal="false"
      aria-label={`任务 ${run.task_key} 快速预览`}
      data-testid="active-run-preview"
      data-preview-mode="popover"
      data-preview-task-key={run.task_key}
      style={
        coords
          ? {
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              maxHeight: `${coords.maxHeight}px`,
            }
          : {
              position: 'fixed',
              top: `${VIEWPORT_MARGIN}px`,
              left: `${VIEWPORT_MARGIN}px`,
              visibility: 'hidden',
            }
      }
      className={`z-30 w-[396px] max-w-[calc(100vw-24px)] rounded-xl bg-[#11161f] border border-[#2d394f] shadow-2xl shadow-black/50 overflow-y-auto ${
        enableTransition ? 'transition-[top,left] duration-150 ease-out' : ''
      }`}
    >
      {cardBody}
    </div>,
    document.body,
  );
}
