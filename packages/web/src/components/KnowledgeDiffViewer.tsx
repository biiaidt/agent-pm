import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Eye, GitCompareArrows, ArrowRight, UnfoldVertical, FoldVertical } from 'lucide-react';
import {
  computeUnifiedDiff,
  type MetadataChangePill,
  type UnifiedDiffLine,
} from '../knowledgeDiff';
import { MarkdownRenderer } from './MarkdownRenderer';

export type ProposalDiffViewMode = 'diff' | 'preview';

interface KnowledgeDiffViewerProps {
  beforeContent: string;
  afterContent: string;
  metadataChanges: MetadataChangePill[];
  resetKey?: string;
  defaultMode?: ProposalDiffViewMode;
  beforeVersionLabel?: string;
  afterLabel?: string;
}

function renderDiffLineRow(line: UnifiedDiffLine, key: string) {
  const rowCls =
    line.type === 'add'
      ? 'bg-emerald-500/14 text-emerald-200'
      : line.type === 'remove'
        ? 'bg-rose-500/14 text-rose-200'
        : 'text-slate-300';
  const gutterCls =
    line.type === 'add'
      ? 'text-emerald-400/80 bg-emerald-500/10'
      : line.type === 'remove'
        ? 'text-rose-400/80 bg-rose-500/10'
        : 'text-slate-600 bg-[#0b0e14]/70';
  const prefix = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';

  return (
    <div
      key={key}
      data-diff-type={line.type}
      className={`flex items-stretch font-mono text-[11px] sm:text-xs leading-5 ${rowCls}`}
    >
      <span
        className={`w-9 sm:w-10 shrink-0 select-none text-right pr-2 py-0.5 border-r border-[#232c3d]/60 tabular-nums ${gutterCls}`}
      >
        {line.oldLineNumber ?? ''}
      </span>
      <span
        className={`w-9 sm:w-10 shrink-0 select-none text-right pr-2 py-0.5 border-r border-[#232c3d]/60 tabular-nums ${gutterCls}`}
      >
        {line.newLineNumber ?? ''}
      </span>
      <span className="w-5 shrink-0 select-none text-center py-0.5 font-bold opacity-85">
        {prefix}
      </span>
      <span className="flex-1 py-0.5 pr-3 whitespace-pre-wrap break-words [overflow-wrap:anywhere] min-w-0">
        {line.text.length > 0 ? line.text : '\u00a0'}
      </span>
    </div>
  );
}

export function KnowledgeDiffViewer({
  beforeContent,
  afterContent,
  metadataChanges,
  resetKey,
  defaultMode = 'diff',
  beforeVersionLabel,
  afterLabel = '提案内容',
}: KnowledgeDiffViewerProps) {
  const [viewMode, setViewMode] = useState<ProposalDiffViewMode>(defaultMode);
  const [expandAllLines, setExpandAllLines] = useState(false);

  useEffect(() => {
    setViewMode(defaultMode);
    setExpandAllLines(false);
  }, [resetKey, defaultMode]);

  const diff = useMemo(
    () => computeUnifiedDiff(beforeContent, afterContent, { contextLines: 3 }),
    [beforeContent, afterContent],
  );

  const hasCollapsedLines = useMemo(() => {
    if (!diff.hasChanges) return false;
    const shownInHunks = diff.hunks.reduce((sum, h) => sum + h.lines.length, 0);
    return shownInHunks < diff.lines.length;
  }, [diff]);

  return (
    <div className="space-y-3 min-w-0 max-w-full">
      {/* Top Metadata Change Pills (prevent silent AI mutation of tier/title/repos) */}
      {metadataChanges.length > 0 && (
        <div
          data-testid="proposal-metadata-diff-pills"
          className="p-3 rounded-xl bg-[#0b0e14] border border-amber-500/30 space-y-2 min-w-0"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>元数据变更提示（{metadataChanges.length} 项）</span>
          </div>
          <div className="flex flex-wrap gap-1.5 min-w-0">
            {metadataChanges.map((pill) => (
              <span
                key={pill.field}
                data-testid={`metadata-pill-${pill.field}`}
                data-severity={pill.severity}
                className={`inline-flex flex-wrap items-center gap-1 px-2 py-1 rounded-lg border text-[11px] max-w-full break-words ${
                  pill.severity === 'high'
                    ? 'bg-amber-500/15 border-amber-400/45 text-amber-100'
                    : 'bg-sky-500/12 border-sky-500/35 text-sky-100'
                }`}
              >
                <span className="font-semibold shrink-0">{pill.label}:</span>
                <span className="line-through text-rose-300/90 break-all">
                  {pill.before}
                </span>
                <ArrowRight className="w-3 h-3 shrink-0 text-slate-400" />
                <span className="text-emerald-300 font-medium break-all">
                  {pill.after}
                </span>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Mode Switcher Bar: Unified Diff | Adopted Preview */}
      <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
        <div
          role="group"
          aria-label="提案对比视图切换"
          className="inline-flex items-center p-0.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] shrink-0"
        >
          <button
            type="button"
            data-testid="proposal-view-mode-diff"
            aria-pressed={viewMode === 'diff'}
            onClick={() => setViewMode('diff')}
            className={`min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 md:px-2.5 py-1.5 md:py-1 rounded-md text-xs md:text-[11px] font-medium border cursor-pointer whitespace-nowrap ${
              viewMode === 'diff'
                ? 'bg-sky-500/18 text-sky-200 border-sky-400/45'
                : 'bg-transparent text-slate-400 hover:text-slate-200 border-transparent'
            }`}
          >
            <GitCompareArrows className="w-3.5 h-3.5 shrink-0" />
            <span>变更对比 Diff</span>
          </button>
          <button
            type="button"
            data-testid="proposal-view-mode-preview"
            aria-pressed={viewMode === 'preview'}
            onClick={() => setViewMode('preview')}
            className={`min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 md:px-2.5 py-1.5 md:py-1 rounded-md text-xs md:text-[11px] font-medium border cursor-pointer whitespace-nowrap ${
              viewMode === 'preview'
                ? 'bg-sky-500/18 text-sky-200 border-sky-400/45'
                : 'bg-transparent text-slate-400 hover:text-slate-200 border-transparent'
            }`}
          >
            <Eye className="w-3.5 h-3.5 shrink-0" />
            <span>采纳后预览</span>
          </button>
        </div>

        <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
          {beforeVersionLabel && (
            <span className="text-slate-500 hidden sm:inline">
              {beforeVersionLabel} → {afterLabel}
            </span>
          )}
          <span
            data-testid="diff-stats-added"
            className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300"
          >
            +{diff.addedCount}
          </span>
          <span
            data-testid="diff-stats-removed"
            className="px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-rose-300"
          >
            -{diff.removedCount}
          </span>
          {viewMode === 'diff' && hasCollapsedLines && (
            <button
              type="button"
              onClick={() => setExpandAllLines((v) => !v)}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-[11px] text-slate-300 cursor-pointer"
            >
              {expandAllLines ? (
                <>
                  <FoldVertical className="w-3 h-3" />
                  <span>仅看变更</span>
                </>
              ) : (
                <>
                  <UnfoldVertical className="w-3 h-3" />
                  <span>展开全部</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      {viewMode === 'preview' ? (
        <div
          data-testid="proposal-adopted-preview"
          className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] min-w-0 max-w-full"
        >
          <MarkdownRenderer
            content={afterContent}
            showToggle
            resetKey={`${resetKey ?? 'proposal'}-preview`}
            emptyText="正文为空"
          />
        </div>
      ) : (
        <div
          data-testid="proposal-unified-diff"
          className="rounded-xl border border-[#232c3d] bg-[#0b0e14] overflow-hidden min-w-0 max-w-full"
        >
          {!diff.hasChanges ? (
            <div className="px-4 py-6 text-center text-xs text-slate-400">
              正文内容无行级变化（仅元数据调整或内容一致）。
            </div>
          ) : (
            <div className="overflow-x-auto max-w-full divide-y divide-[#232c3d]/40">
              {expandAllLines
                ? diff.lines.map((line, idx) =>
                    renderDiffLineRow(line, `all-${idx}`),
                  )
                : diff.hunks.map((hunk, hIdx) => (
                    <div key={`hunk-${hIdx}`} className="min-w-0">
                      <div className="px-3 py-1 bg-[#161c28]/85 border-y border-[#232c3d]/70 font-mono text-[11px] text-sky-300/85 select-none">
                        {hunk.header}
                      </div>
                      <div>
                        {hunk.lines.map((line, lIdx) =>
                          renderDiffLineRow(line, `h${hIdx}-l${lIdx}`),
                        )}
                      </div>
                    </div>
                  ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
