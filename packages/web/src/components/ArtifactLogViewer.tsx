import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Copy,
  Download,
  FileText,
  Loader2,
  Search,
  WrapText,
  X,
} from 'lucide-react';
import type { ArtifactContentResponse, ArtifactDTO } from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { splitHighlightSegments } from '../routing';
import { ARTIFACT_KIND_LABELS, copyToClipboard, formatBytes } from '../utils';

export const LOG_PAGE_SIZES = [100, 200, 500] as const;
export type LogPageSize = (typeof LOG_PAGE_SIZES)[number];

export interface ArtifactLogViewerItem {
  id: string;
  filename: string;
  kind: string;
  size_bytes: number;
  url: string;
  attachment_url?: string;
}

export interface ArtifactLogViewerProps {
  artifacts: Array<ArtifactDTO | ArtifactLogViewerItem>;
  selectedArtifactId: string | null;
  onSelectArtifact: (artifactId: string) => void;
  fetchContent?: (
    artifactId: string,
    params?: {
      page?: number;
      page_size?: number;
      tail?: boolean;
      q?: string;
    },
  ) => Promise<ArtifactContentResponse>;
  kindLabels?: Record<string, string>;
}

interface LogQueryState {
  artifactId: string;
  page: number;
  pageSize: LogPageSize;
  tail: boolean;
  q: string;
}

function classifyLogLineTone(text: string): 'error' | 'warn' | 'normal' {
  if (/\b(ERROR|FATAL|CRITICAL|EXCEPTION|FAIL|FAILED)\b/i.test(text)) {
    return 'error';
  }
  if (/\b(WARN|WARNING)\b/i.test(text)) {
    return 'warn';
  }
  return 'normal';
}

export function ArtifactLogViewer({
  artifacts,
  selectedArtifactId,
  onSelectArtifact,
  fetchContent,
  kindLabels,
}: ArtifactLogViewerProps) {
  const activeArtifact = useMemo(() => {
    if (artifacts.length === 0) return null;
    if (selectedArtifactId) {
      const found = artifacts.find((a) => a.id === selectedArtifactId);
      if (found) return found;
    }
    return artifacts[0];
  }, [artifacts, selectedArtifactId]);

  const [queryState, setQueryState] = useState<LogQueryState>(() => ({
    artifactId: activeArtifact?.id ?? '',
    page: 1,
    pageSize: 200,
    tail: false,
    q: '',
  }));
  const [searchInput, setSearchInput] = useState('');
  const [jumpInput, setJumpInput] = useState('1');
  const [wrapLines, setWrapLines] = useState(false);
  const [copiedPage, setCopiedPage] = useState(false);

  const [data, setData] = useState<ArtifactContentResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const linesViewportRef = useRef<HTMLDivElement | null>(null);
  const jumpInputRef = useRef<HTMLInputElement | null>(null);
  const requestSeqRef = useRef(0);
  const activeArtifactId = activeArtifact?.id ?? '';
  const prevArtifactIdRef = useRef<string>(activeArtifactId);
  const fetchContentRef = useRef(fetchContent);
  fetchContentRef.current = fetchContent;

  // Synchronize queryState atomically ONLY when activeArtifactId genuinely changes to a different artifact
  useEffect(() => {
    if (prevArtifactIdRef.current === activeArtifactId) return;
    prevArtifactIdRef.current = activeArtifactId;
    setQueryState((prev) => ({
      artifactId: activeArtifactId,
      page: 1,
      pageSize: prev.pageSize,
      tail: false,
      q: '',
    }));
    setSearchInput('');
    setJumpInput('1');
    setError(null);
  }, [activeArtifactId]);

  // Debounce searchInput -> queryState.q (180ms) so live typing filters smoothly without lag
  useEffect(() => {
    if (!activeArtifactId) return;
    const trimmed = searchInput.trim();
    if (queryState.artifactId === activeArtifactId && queryState.q === trimmed) {
      return;
    }
    const timer = window.setTimeout(() => {
      setQueryState((prev) => {
        if (prev.artifactId !== activeArtifactId) return prev;
        if (prev.q === trimmed) return prev;
        return {
          ...prev,
          page: 1,
          tail: false,
          q: trimmed,
        };
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [searchInput, activeArtifactId, queryState.artifactId, queryState.q]);

  const effectiveQuery: LogQueryState | null = useMemo(() => {
    if (!activeArtifactId) return null;
    if (queryState.artifactId === activeArtifactId) {
      return queryState;
    }
    return {
      artifactId: activeArtifactId,
      page: 1,
      pageSize: queryState.pageSize,
      tail: false,
      q: '',
    };
  }, [activeArtifactId, queryState]);

  // Fetch paginated lines from APM-11 streaming API
  useEffect(() => {
    if (!effectiveQuery || !effectiveQuery.artifactId) {
      setData(null);
      return;
    }

    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);

    const contentLoader = fetchContentRef.current ?? api.artifacts.content;
    void contentLoader(effectiveQuery.artifactId, {
        page: effectiveQuery.tail ? undefined : effectiveQuery.page,
        page_size: effectiveQuery.pageSize,
        tail: effectiveQuery.tail || undefined,
        q: effectiveQuery.q || undefined,
      })
      .then((res) => {
        if (seq !== requestSeqRef.current) return;
        setData(res);
        if (
          typeof document === 'undefined' ||
          document.activeElement !== jumpInputRef.current
        ) {
          setJumpInput(String(res.page));
        }
        // Scroll viewport to bottom on tail=true so trailing ERROR lines are immediately visible
        window.requestAnimationFrame(() => {
          const vp = linesViewportRef.current;
          if (!vp) return;
          if (res.tail) {
            vp.scrollTop = vp.scrollHeight;
          } else {
            vp.scrollTop = 0;
          }
        });
      })
      .catch((err) => {
        if (seq !== requestSeqRef.current) return;
        setError(err instanceof ApiError ? err.message : '加载日志分页内容失败');
      })
      .finally(() => {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      });
  }, [effectiveQuery]);

  const handleSelectFile = useCallback(
    (artifactId: string) => {
      onSelectArtifact(artifactId);
      setSearchInput('');
      setJumpInput('1');
      setError(null);
      setQueryState((prev) => ({
        artifactId,
        page: 1,
        pageSize: prev.pageSize,
        tail: false,
        q: '',
      }));
    },
    [onSelectArtifact],
  );

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!activeArtifact) return;
    const trimmed = searchInput.trim();
    setQueryState((prev) => ({
      artifactId: activeArtifact.id,
      page: 1,
      pageSize: prev.pageSize,
      tail: false,
      q: trimmed,
    }));
  };

  const handleClearSearch = () => {
    if (!activeArtifact) return;
    setSearchInput('');
    setQueryState((prev) => ({
      artifactId: activeArtifact.id,
      page: 1,
      pageSize: prev.pageSize,
      tail: false,
      q: '',
    }));
  };

  const handlePageSizeChange = (nextSize: LogPageSize) => {
    if (!activeArtifact) return;
    setQueryState((prev) => ({
      artifactId: activeArtifact.id,
      page: 1,
      pageSize: nextSize,
      tail: false,
      q: prev.artifactId === activeArtifact.id ? prev.q : '',
    }));
  };

  const goToFirstPage = () => {
    if (!activeArtifact) return;
    setQueryState((prev) => ({
      ...prev,
      artifactId: activeArtifact.id,
      page: 1,
      tail: false,
    }));
  };

  const goToPrevPage = () => {
    if (!activeArtifact || !data || !data.has_prev) return;
    setQueryState((prev) => ({
      ...prev,
      artifactId: activeArtifact.id,
      page: Math.max(1, data.page - 1),
      tail: false,
    }));
  };

  const goToNextPage = () => {
    if (!activeArtifact || !data || !data.has_next) return;
    setQueryState((prev) => ({
      ...prev,
      artifactId: activeArtifact.id,
      page: data.page + 1,
      tail: false,
    }));
  };

  const goToTailPage = () => {
    if (!activeArtifact) return;
    setQueryState((prev) => ({
      ...prev,
      artifactId: activeArtifact.id,
      tail: true,
    }));
  };

  const handleJumpSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!activeArtifact || !data || data.total_pages <= 0) return;
    const parsed = Number.parseInt(jumpInput, 10);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(data.total_pages, Math.max(1, parsed));
    setJumpInput(String(clamped));
    setQueryState((prev) => ({
      ...prev,
      artifactId: activeArtifact.id,
      page: clamped,
      tail: false,
    }));
  };

  const handleCopyCurrentPage = async () => {
    if (!data || data.lines.length === 0) return;
    const text = data.lines.map((l) => l.text).join('\n');
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedPage(true);
      window.setTimeout(() => setCopiedPage(false), 1600);
    }
  };

  if (!activeArtifact) {
    return null;
  }

  const downloadHref =
    activeArtifact.attachment_url || `${activeArtifact.url}?download=1`;
  const activeQueryText = data?.query ?? effectiveQuery?.q ?? '';
  const currentPageSize = effectiveQuery?.pageSize ?? 200;
  const isAtTail = Boolean(
    data &&
      data.total_pages > 0 &&
      (data.tail || data.page >= data.total_pages),
  );
  const lineNumDigits = Math.max(
    4,
    String(data?.end_line || data?.raw_total_lines || 1).length,
  );

  const rangeSummaryText = useMemo(() => {
    if (!data) return '正在读取日志行...';
    if (data.query) {
      if (data.total_lines === 0) {
        return `匹配 0 行 / 原文件共 ${data.raw_total_lines.toLocaleString('en-US')} 行`;
      }
      return `匹配 ${data.total_lines.toLocaleString('en-US')} 行（原始行号 #${data.start_line.toLocaleString('en-US')}–#${data.end_line.toLocaleString('en-US')} / 共 ${data.raw_total_lines.toLocaleString('en-US')} 行）`;
    }
    if (data.total_lines === 0) {
      return '空文件（共 0 行）';
    }
    return `第 ${data.start_line.toLocaleString('en-US')}–${data.end_line.toLocaleString('en-US')} 行 / 共 ${data.total_lines.toLocaleString('en-US')} 行`;
  }, [data]);

  return (
    <div
      data-testid="artifact-log-viewer"
      className="bg-[#11161f] border border-[#232c3d] rounded-2xl overflow-hidden min-w-0"
    >
      {/* 1. File Switcher Header */}
      <div className="px-3.5 sm:px-4 py-3 border-b border-[#232c3d] bg-[#0e131b] space-y-2.5 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-4 h-4 text-cyan-400 shrink-0" />
            <h4 className="text-xs sm:text-sm font-semibold text-slate-100 truncate">
              在线日志与文本分页查看器 ({artifacts.length})
            </h4>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="log-wrap-toggle-btn"
              aria-pressed={wrapLines}
              onClick={() => setWrapLines((v) => !v)}
              className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-[34px] px-2.5 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap ${
                wrapLines
                  ? 'bg-sky-500/20 border-sky-400 text-sky-100'
                  : 'bg-[#11161f] border-[#232c3d] text-slate-300 hover:text-slate-100'
              }`}
            >
              <WrapText className="w-3.5 h-3.5 shrink-0" />
              <span>{wrapLines ? '自动换行: 开' : '自动换行: 关'}</span>
            </button>

            <button
              type="button"
              data-testid="log-copy-page-btn"
              disabled={!data || data.lines.length === 0}
              onClick={() => void handleCopyCurrentPage()}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] md:min-h-[34px] px-2.5 rounded-lg bg-[#11161f] hover:bg-[#161c28] disabled:opacity-45 border border-[#232c3d] text-xs text-slate-200 cursor-pointer whitespace-nowrap"
              title="复制当前页日志文本"
            >
              {copiedPage ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="text-emerald-300">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="hidden sm:inline">复制当前页</span>
                  <span className="sm:hidden">复制</span>
                </>
              )}
            </button>

            <a
              data-testid="log-download-btn"
              href={downloadHref}
              download={activeArtifact.filename}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] md:min-h-[34px] px-2.5 rounded-lg bg-[#11161f] hover:bg-[#161c28] border border-[#232c3d] text-xs text-sky-300 hover:text-sky-200 whitespace-nowrap"
              title={`下载完整原文件 (${activeArtifact.filename})`}
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">下载原文件</span>
              <span className="sm:hidden">下载</span>
            </a>
          </div>
        </div>

        {/* File Tabs (no CSS transition so active tab highlight never ghosts) */}
        <div
          role="tablist"
          aria-label="日志文件切换"
          data-testid="log-file-tabs"
          className="flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full pb-0.5"
        >
          {artifacts.map((art) => {
            const active = art.id === activeArtifact.id;
            return (
              <button
                key={art.id}
                role="tab"
                type="button"
                aria-selected={active}
                data-testid={`log-file-tab-${art.filename}`}
                data-artifact-id={art.id}
                onClick={() => handleSelectFile(art.id)}
                className={`inline-flex items-center gap-2 min-h-[44px] md:min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-mono shrink-0 cursor-pointer ${
                  active
                    ? 'bg-cyan-500/18 border-cyan-400/70 text-cyan-100 font-semibold'
                    : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className="truncate max-w-[190px] sm:max-w-[260px]">
                  {art.filename}
                </span>
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded whitespace-nowrap ${
                    active
                      ? 'bg-cyan-500/25 text-cyan-100'
                      : 'bg-[#161c28] text-slate-400'
                  }`}
                >
                  {(kindLabels ?? (ARTIFACT_KIND_LABELS as Record<string, string>))[art.kind] ?? art.kind} · {formatBytes(art.size_bytes)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Search & Page Size Toolbar */}
      <div className="px-3.5 sm:px-4 py-2.5 border-b border-[#232c3d] bg-[#11161f] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5 min-w-0">
        {/* Search Form */}
        <form
          onSubmit={handleSearchSubmit}
          className="flex items-center gap-1.5 flex-1 min-w-0"
        >
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              data-testid="log-search-input"
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="输入关键词筛选日志（保留真实原始行号）..."
              className="w-full min-h-[44px] md:min-h-[36px] pl-9 pr-9 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-500/70"
            />
            {(searchInput.length > 0 || activeQueryText.length > 0) && (
              <button
                type="button"
                data-testid="log-search-clear-btn"
                onClick={handleClearSearch}
                aria-label="清空搜索关键词"
                title="清空恢复全量日志"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center w-7 h-7 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <button
            type="submit"
            data-testid="log-search-submit-btn"
            className="min-h-[44px] md:min-h-[36px] px-3 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer shrink-0 whitespace-nowrap"
          >
            筛选
          </button>
          {activeQueryText && (
            <button
              type="button"
              data-testid="log-search-reset-pill"
              onClick={handleClearSearch}
              className="min-h-[44px] md:min-h-[36px] px-2.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-xs text-amber-200 cursor-pointer shrink-0 whitespace-nowrap"
            >
              清空筛选
            </button>
          )}
        </form>

        {/* Page Size Switcher */}
        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
          <span className="text-[11px] text-slate-400 whitespace-nowrap">
            每页行数:
          </span>
          <div
            role="group"
            aria-label="每页行数"
            className="inline-flex items-center rounded-lg bg-[#0b0e14] border border-[#232c3d] p-0.5"
          >
            {LOG_PAGE_SIZES.map((sz) => {
              const active = currentPageSize === sz;
              return (
                <button
                  key={sz}
                  type="button"
                  data-testid={`log-page-size-${sz}`}
                  aria-pressed={active}
                  onClick={() => handlePageSizeChange(sz)}
                  className={`min-h-[40px] md:min-h-[30px] px-2.5 rounded-md font-mono text-xs cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-sky-500/25 text-sky-100 border border-sky-400/60 font-semibold'
                      : 'bg-transparent text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {sz} 行
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 3. Top Pagination Strip */}
      <div className="px-3.5 sm:px-4 py-2.5 border-b border-[#232c3d] bg-[#0b0e14]/75 flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 min-w-0">
        <div className="flex flex-wrap items-center gap-2 text-xs min-w-0">
          <span
            data-testid="log-range-summary"
            className="font-mono text-slate-200 break-words"
          >
            {rangeSummaryText}
          </span>
          {data && data.total_pages > 0 && (
            <span
              data-testid="log-page-indicator"
              className="px-2 py-0.5 rounded bg-[#161c28] border border-[#232c3d] font-mono text-[11px] text-sky-300 tabular-nums whitespace-nowrap"
            >
              第 {data.page} / {data.total_pages} 页
            </span>
          )}
          {loading && (
            <span className="inline-flex items-center gap-1 text-[11px] text-sky-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>加载中</span>
            </span>
          )}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2 min-w-0">
          <div className="grid grid-cols-4 sm:inline-flex items-center gap-1.5">
            <button
              type="button"
              data-testid="log-first-page-btn"
              disabled={!data || data.page <= 1 || data.total_pages === 0}
              onClick={goToFirstPage}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] md:min-h-[32px] px-2.5 rounded-lg bg-[#11161f] hover:bg-[#161c28] disabled:opacity-40 disabled:cursor-not-allowed border border-[#232c3d] text-xs text-slate-200 cursor-pointer whitespace-nowrap"
              title="回到首页 (第 1 页)"
            >
              <ChevronsLeft className="w-3.5 h-3.5 shrink-0 hidden sm:inline" />
              <span>首页</span>
            </button>

            <button
              type="button"
              data-testid="log-prev-page-btn"
              disabled={!data || !data.has_prev}
              onClick={goToPrevPage}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] md:min-h-[32px] px-2.5 rounded-lg bg-[#11161f] hover:bg-[#161c28] disabled:opacity-40 disabled:cursor-not-allowed border border-[#232c3d] text-xs text-slate-200 cursor-pointer whitespace-nowrap"
              title="上一页"
            >
              <ChevronLeft className="w-3.5 h-3.5 shrink-0 hidden sm:inline" />
              <span>上一页</span>
            </button>

            <button
              type="button"
              data-testid="log-next-page-btn"
              disabled={!data || !data.has_next}
              onClick={goToNextPage}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] md:min-h-[32px] px-2.5 rounded-lg bg-[#11161f] hover:bg-[#161c28] disabled:opacity-40 disabled:cursor-not-allowed border border-[#232c3d] text-xs text-slate-200 cursor-pointer whitespace-nowrap"
              title="下一页"
            >
              <span>下一页</span>
              <ChevronRight className="w-3.5 h-3.5 shrink-0 hidden sm:inline" />
            </button>

            <button
              type="button"
              data-testid="log-tail-page-btn"
              disabled={!data || data.total_lines === 0}
              aria-pressed={isAtTail}
              onClick={goToTailPage}
              className={`inline-flex items-center justify-center gap-1 min-h-[44px] md:min-h-[32px] px-2.5 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed border text-xs font-medium cursor-pointer whitespace-nowrap ${
                isAtTail
                  ? 'bg-amber-500/20 border-amber-400/70 text-amber-100'
                  : 'bg-[#11161f] hover:bg-[#161c28] border-[#232c3d] text-amber-300'
              }`}
              title="直达尾页 (tail=true，快速定位末尾报错)"
            >
              <ArrowDownToLine className="w-3.5 h-3.5 shrink-0 hidden sm:inline" />
              <span>直达尾页</span>
              <ChevronsRight className="w-3.5 h-3.5 shrink-0 hidden lg:inline" />
            </button>
          </div>

          {/* Page Jump Form */}
          <form
            onSubmit={handleJumpSubmit}
            className="flex items-center gap-1.5 shrink-0"
          >
            <input
              ref={jumpInputRef}
              data-testid="log-page-jump-input"
              aria-label="跳转页码"
              type="number"
              min={1}
              max={Math.max(1, data?.total_pages ?? 1)}
              value={jumpInput}
              onChange={(e) => setJumpInput(e.target.value)}
              disabled={!data || data.total_pages <= 1}
              className="w-20 sm:w-16 min-h-[44px] md:min-h-[32px] px-2 rounded-lg bg-[#11161f] border border-[#232c3d] font-mono text-xs text-center text-slate-100 disabled:opacity-45 focus:outline-none focus:border-sky-500/70 tabular-nums"
            />
            <button
              type="submit"
              data-testid="log-page-jump-btn"
              disabled={!data || data.total_pages <= 1}
              className="min-h-[44px] md:min-h-[32px] px-2.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] disabled:opacity-40 disabled:cursor-not-allowed border border-[#232c3d] text-xs text-slate-200 cursor-pointer whitespace-nowrap"
            >
              跳页
            </button>
          </form>
        </div>
      </div>

      {/* 4. Monospace Log Viewport */}
      {error ? (
        <div className="p-4 bg-red-500/10 text-xs text-red-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : !data && loading ? (
        <div className="py-16 flex items-center justify-center gap-2 text-xs text-slate-400 bg-[#070a0f]">
          <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
          <span>正在流式读取日志内容...</span>
        </div>
      ) : data && data.lines.length === 0 ? (
        <div
          data-testid="log-empty-state"
          className="py-14 px-4 text-center bg-[#070a0f] space-y-2"
        >
          <p className="text-xs text-slate-400 font-mono">
            {data.query
              ? `未找到包含「${data.query}」的匹配日志行（原文件共 ${data.raw_total_lines.toLocaleString('en-US')} 行）`
              : '该日志文件为空（0 行）'}
          </p>
          {data.query && (
            <button
              type="button"
              onClick={handleClearSearch}
              className="min-h-[44px] md:min-h-[32px] px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-sky-300 cursor-pointer"
            >
              清空关键词恢复全量
            </button>
          )}
        </div>
      ) : (
        <div
          ref={linesViewportRef}
          data-testid="log-lines-viewport"
          data-wrap-mode={wrapLines ? 'wrap' : 'nowrap'}
          className={`max-h-[540px] overflow-y-auto bg-[#070a0f] font-mono text-xs leading-5 ${
            wrapLines ? 'overflow-x-hidden' : 'overflow-x-auto'
          }`}
        >
          <div className={wrapLines ? 'min-w-0' : 'min-w-full w-max'}>
            {data?.lines.map((line) => {
              const tone = classifyLogLineTone(line.text);
              const segments = splitHighlightSegments(line.text, activeQueryText);
              const rowBg =
                tone === 'error'
                  ? 'bg-red-500/[0.08] hover:bg-red-500/[0.14]'
                  : tone === 'warn'
                    ? 'bg-amber-500/[0.06] hover:bg-amber-500/[0.11]'
                    : 'hover:bg-[#11161f]/80';
              const textColor =
                tone === 'error'
                  ? 'text-red-200'
                  : tone === 'warn'
                    ? 'text-amber-100'
                    : 'text-slate-200';

              return (
                <div
                  key={line.line_number}
                  data-testid={`log-line-${line.line_number}`}
                  data-line-number={line.line_number}
                  className={`flex items-start border-b border-[#141a24]/70 ${rowBg}`}
                >
                  <span
                    data-testid={`log-line-num-${line.line_number}`}
                    style={{ minWidth: `${lineNumDigits + 2.5}ch` }}
                    className="select-none shrink-0 px-2.5 py-0.5 text-right text-[11px] text-slate-500 bg-[#0a0e15] border-r border-[#1a2232] tabular-nums"
                  >
                    {line.line_number}
                  </span>
                  <span
                    data-testid={`log-line-text-${line.line_number}`}
                    className={`px-3 py-0.5 flex-1 ${textColor} ${
                      wrapLines
                        ? 'whitespace-pre-wrap break-all min-w-0'
                        : 'whitespace-pre'
                    }`}
                  >
                    {segments.length === 0
                      ? ' '
                      : segments.map((seg, idx) =>
                          seg.matched ? (
                            <mark
                              key={idx}
                              className="bg-amber-400/35 text-amber-100 rounded px-0.5 font-semibold"
                            >
                              {seg.text}
                            </mark>
                          ) : (
                            <span key={idx}>{seg.text}</span>
                          ),
                        )}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
