import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Upload,
  X,
} from 'lucide-react';
import type {
  GlobalSkillDetailDTO,
  GlobalSkillSummaryDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { buildGlobalSkillPullCommand, formatByteSize } from '../globalSkillsClient';
import { copyToClipboard, formatRelativeTime } from '../utils';
import {
  GlobalSkillDetail,
  type GlobalSkillEditorDraft,
} from './GlobalSkillDetail';
import {
  GlobalSkillCommandModal,
  GlobalSkillUploadModal,
} from './GlobalSkillModals';

interface GlobalSkillsViewProps {
  /** True for `admin` and `orchestrator`; false for `member` (strictly read-only). */
  canWrite: boolean;
  /** Optional deep-linked slug from `/global-skills/:slug` or `?slug=`. */
  routeSkillSlug: string | null;
  /** Synchronizes URL when the user explicitly selects/clears a skill. */
  onSelectSkillSlug: (slug: string | null, options?: { replace?: boolean }) => void;
}

type MobilePane = 'list' | 'detail';

export const GlobalSkillsView = memo(function GlobalSkillsView({
  canWrite,
  routeSkillSlug,
  onSelectSkillSlug,
}: GlobalSkillsViewProps) {
  // Lightweight summary list state (NO 5s polling — strictly immune to background refresh!)
  const [skills, setSkills] = useState<GlobalSkillSummaryDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [knownTags, setKnownTags] = useState<string[]>([]);

  // Right pane selection & on-demand detail loading
  const [mobilePane, setMobilePane] = useState<MobilePane>(
    routeSkillSlug ? 'detail' : 'list',
  );
  const [selectedSlug, setSelectedSlug] = useState<string | null>(routeSkillSlug);
  const [selectedDetail, setSelectedDetail] = useState<GlobalSkillDetailDTO | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Create mode & Modals
  const [isCreating, setIsCreating] = useState(false);
  const [createSessionKey, setCreateSessionKey] = useState(0);
  const [editorInitialDraft, setEditorInitialDraft] =
    useState<GlobalSkillEditorDraft | null>(null);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [showCommandModal, setShowCommandModal] = useState(false);
  const [copiedHeaderCmd, setCopiedHeaderCmd] = useState(false);

  const detailAbortRef = useRef<AbortController | null>(null);

  // Debounce search input (250ms, same as ProjectContextView)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Fetch lightweight summary index ONLY (never includes SKILL.md or files content)
  const loadSummaryList = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const res = await api.globalSkills.list({
        q: debouncedQuery || undefined,
        tag: tagFilter || undefined,
        status: showArchived ? 'all' : 'active',
        limit: 200,
      });
      setSkills(res.skills);
      setTotal(res.total);
      setKnownTags((prev) => {
        const merged = new Set(prev);
        for (const s of res.skills) {
          for (const t of s.tags) merged.add(t);
        }
        return Array.from(merged).sort((a, b) => a.localeCompare(b));
      });
    } catch (err) {
      setListError(err instanceof ApiError ? err.message : '加载全局 Skill 列表失败');
    } finally {
      setLoadingList(false);
    }
  }, [debouncedQuery, tagFilter, showArchived]);

  // On-demand single Skill detail loader (SKILL.md + files_manifest, without pulling all auxiliary file bodies)
  const loadSkillDetail = useCallback(async (slug: string) => {
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;
    setLoadingDetail(true);
    try {
      const res = await api.globalSkills.get(
        slug,
        { include_files: false },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) {
        setSelectedDetail(res.skill);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setSelectedDetail(null);
      setListError(err instanceof ApiError ? err.message : `加载 Skill "${slug}" 失败`);
    } finally {
      if (!controller.signal.aborted) {
        setLoadingDetail(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadSummaryList();
  }, [loadSummaryList]);

  useEffect(() => {
    return () => detailAbortRef.current?.abort();
  }, []);

  // Sync when browser Back/Forward or deep-link updates routeSkillSlug
  const prevRouteSlugRef = useRef<string | null>(routeSkillSlug);
  useEffect(() => {
    if (prevRouteSlugRef.current === routeSkillSlug) return;
    prevRouteSlugRef.current = routeSkillSlug;
    if (routeSkillSlug) {
      setIsCreating(false);
      setSelectedSlug(routeSkillSlug);
      setMobilePane('detail');
      void loadSkillDetail(routeSkillSlug);
    } else if (!isCreating) {
      setMobilePane('list');
    }
  }, [routeSkillSlug, isCreating, loadSkillDetail]);

  // Initial load for deep-linked slug
  const initialLoadedSlugRef = useRef<string | null>(null);
  useEffect(() => {
    if (routeSkillSlug && initialLoadedSlugRef.current !== routeSkillSlug) {
      initialLoadedSlugRef.current = routeSkillSlug;
      setSelectedSlug(routeSkillSlug);
      void loadSkillDetail(routeSkillSlug);
    }
  }, [routeSkillSlug, loadSkillDetail]);

  // Auto-select first skill on desktop when none selected and not creating (without pushing extra history)
  useEffect(() => {
    if (!isCreating && !selectedSlug && skills.length > 0) {
      const first = skills[0];
      setSelectedSlug(first.slug);
      void loadSkillDetail(first.slug);
    }
  }, [isCreating, selectedSlug, skills, loadSkillDetail]);

  const selectedSummary = useMemo(
    () =>
      skills.find((s) => s.slug === selectedSlug) ??
      (selectedDetail && selectedDetail.slug === selectedSlug ? selectedDetail : null),
    [skills, selectedSlug, selectedDetail],
  );

  const hasActiveFilters = Boolean(debouncedQuery || tagFilter || showArchived);

  function handleSelectCard(slug: string) {
    setIsCreating(false);
    setEditorInitialDraft(null);
    setSelectedSlug(slug);
    setMobilePane('detail');
    prevRouteSlugRef.current = slug;
    onSelectSkillSlug(slug);
    void loadSkillDetail(slug);
  }

  function handleStartCreate(draft?: GlobalSkillEditorDraft | null) {
    if (!canWrite) return;
    setEditorInitialDraft(draft ?? null);
    setIsCreating(true);
    setCreateSessionKey((k) => k + 1);
    setMobilePane('detail');
  }

  function handleSavedOrUploaded(saved: GlobalSkillDetailDTO) {
    setIsCreating(false);
    setEditorInitialDraft(null);
    setSelectedSlug(saved.slug);
    setSelectedDetail(saved);
    prevRouteSlugRef.current = saved.slug;
    onSelectSkillSlug(saved.slug, { replace: true });
    void loadSummaryList();
  }

  function handleStatusChanged(updated: GlobalSkillSummaryDTO) {
    setSelectedDetail((prev) =>
      prev && prev.slug === updated.slug
        ? { ...prev, status: updated.status, updated_at: updated.updated_at, changelog: updated.changelog }
        : prev,
    );
    void loadSummaryList();
  }

  function handleDeleted(deletedSlug: string) {
    setSelectedDetail(null);
    setSelectedSlug(null);
    setMobilePane('list');
    prevRouteSlugRef.current = null;
    onSelectSkillSlug(null, { replace: true });
    setSkills((prev) => prev.filter((s) => s.slug !== deletedSlug));
    void loadSummaryList();
  }

  function clearAllFilters() {
    setSearchInput('');
    setDebouncedQuery('');
    setTagFilter('');
    setShowArchived(false);
  }

  async function handleQuickCopyHeaderPull() {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3200';
    const cmd = buildGlobalSkillPullCommand({
      origin,
      scope: tagFilter ? 'tag' : 'all',
      tag: tagFilter || undefined,
    });
    const ok = await copyToClipboard(cmd);
    if (ok) {
      setCopiedHeaderCmd(true);
      window.setTimeout(() => setCopiedHeaderCmd(false), 1800);
    }
  }

  return (
    <div data-testid="global-skills-view" className="space-y-4 min-w-0 max-w-full">
      {/* Header Bar (100% consistent with ProjectContextView header) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-indigo-400 shrink-0" />
          <h2 className="text-sm font-semibold text-slate-100 truncate">
            全局 Skill 中心
          </h2>
          <span
            data-testid="global-skills-count-badge"
            className="font-mono text-[10px] font-semibold px-1.5 py-0.2 rounded-full bg-indigo-500/20 text-indigo-200 border border-indigo-400/40 tabular-nums"
          >
            {total}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="gs-header-quick-copy-btn"
            onClick={() => void handleQuickCopyHeaderPull()}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
          >
            {copiedHeaderCmd ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                已复制拉取命令
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-sky-400" />
                一键复制拉取命令
              </>
            )}
          </button>

          <button
            type="button"
            data-testid="gs-header-command-modal-btn"
            onClick={() => setShowCommandModal(true)}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
          >
            <Terminal className="w-3.5 h-3.5 text-indigo-400" />
            新机初始化 / 同步命令
          </button>
        </div>
      </div>

      {/* Member read-only notice (identical style to ProjectContextView) */}
      {!canWrite && (
        <div
          data-testid="gs-member-readonly-banner"
          className="px-4 py-2 rounded-xl bg-sky-500/8 border border-sky-500/25 text-xs text-sky-200/85"
        >
          只读模式：普通成员仅可查看全局 Skill、复制拉取/初始化命令与下载 .zip 包，管理员负责上传与维护。
        </div>
      )}

      {/* Split Dual-Pane (Desktop lg:grid-cols-12) / Master-Detail Drill-Down (Mobile < lg) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[560px] min-w-0 max-w-full">
        {/* Left Lightweight Summary Index */}
        <aside
          data-testid="gs-left-pane"
          className={`${
            mobilePane === 'detail' ? 'hidden lg:flex' : 'flex'
          } lg:col-span-4 min-w-0 bg-[#11161f] border border-[#232c3d] rounded-xl flex-col overflow-hidden`}
        >
          <div className="p-3 border-b border-[#232c3d] space-y-2.5">
            {canWrite && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="gs-open-upload-btn"
                  onClick={() => setShowUploadModal(true)}
                  className="flex-1 min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d] text-xs font-semibold text-slate-200 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  上传 / 导入
                </button>
                <button
                  type="button"
                  data-testid="gs-new-skill-btn"
                  onClick={() => handleStartCreate(null)}
                  className="min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold cursor-pointer shrink-0 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  新建
                </button>
              </div>
            )}

            {/* Search Input */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                data-testid="gs-search-input"
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') setDebouncedQuery(searchInput.trim());
                }}
                placeholder="搜索 Skill 名称、slug、摘要或标签..."
                className="w-full min-h-[44px] md:min-h-0 pl-8 pr-8 py-2 md:py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
              {searchInput && (
                <button
                  type="button"
                  data-testid="gs-search-clear-btn"
                  onClick={() => {
                    setSearchInput('');
                    setDebouncedQuery('');
                  }}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
                  aria-label="清空搜索"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Show Archived Toggle + Manual Refresh */}
            <div className="flex items-center justify-between gap-2">
              <label
                data-testid="gs-show-archived-label"
                className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-300 cursor-pointer select-none"
              >
                <input
                  data-testid="gs-show-archived-toggle"
                  type="checkbox"
                  checked={showArchived}
                  onChange={(e) => setShowArchived(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-[#2d394f] bg-[#11161f] accent-sky-400 cursor-pointer"
                />
                <span>显示已归档</span>
              </label>

              <button
                type="button"
                data-testid="gs-refresh-list-btn"
                onClick={() => void loadSummaryList()}
                className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
                title="手动刷新列表"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin text-sky-400' : ''}`}
                />
                <span className="hidden sm:inline">刷新</span>
              </button>
            </div>

            {/* Tag Pills Filter Bar */}
            {knownTags.length > 0 && (
              <div
                data-testid="gs-tag-filter-bar"
                className="flex flex-wrap items-center gap-1.5 pt-0.5"
              >
                {knownTags.slice(0, 14).map((tag) => {
                  const active = tagFilter === tag;
                  return (
                    <button
                      key={tag}
                      type="button"
                      data-testid={`gs-tag-pill-${tag}`}
                      aria-pressed={active}
                      onClick={() => setTagFilter((cur) => (cur === tag ? '' : tag))}
                      className={`min-h-[32px] md:min-h-0 px-2 py-0.5 rounded-full text-[11px] border transition cursor-pointer ${
                        active
                          ? 'bg-sky-500/20 border-sky-400/55 text-sky-200 font-medium'
                          : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200 hover:border-[#2d394f]'
                      }`}
                    >
                      #{tag}
                    </button>
                  );
                })}
                {hasActiveFilters && (
                  <button
                    type="button"
                    data-testid="gs-clear-filters-btn"
                    onClick={clearAllFilters}
                    className="min-h-[32px] md:min-h-0 px-2 py-0.5 rounded-full text-[11px] text-amber-300 hover:underline cursor-pointer"
                  >
                    清除筛选
                  </button>
                )}
              </div>
            )}
          </div>

          {listError && (
            <div className="mx-3 mt-3 px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/35 text-xs text-rose-200 flex items-center gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="break-words">{listError}</span>
            </div>
          )}

          {/* Lightweight Summary Cards */}
          <div
            data-testid="gs-summary-list"
            className="flex-1 overflow-y-auto divide-y divide-[#232c3d]/70"
          >
            {loadingList ? (
              <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                加载 Skill 索引...
              </div>
            ) : skills.length === 0 ? (
              <div
                data-testid="gs-list-empty"
                className="py-12 px-4 text-center space-y-2"
              >
                <p className="text-xs text-slate-400">
                  {hasActiveFilters
                    ? '没有匹配当前筛选条件的全局 Skill'
                    : '暂无全局 Skill，点击上方「上传 / 导入」或「新建」开始沉淀'}
                </p>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-sky-300 cursor-pointer"
                  >
                    重置筛选条件
                  </button>
                )}
              </div>
            ) : (
              skills.map((item) => {
                const active = !isCreating && selectedSlug === item.slug;
                return (
                  <button
                    key={item.slug}
                    type="button"
                    data-testid={`gs-card-${item.slug}`}
                    onClick={() => handleSelectCard(item.slug)}
                    className={`w-full min-h-[44px] text-left p-3.5 transition cursor-pointer ${
                      active
                        ? 'bg-sky-500/12 border-l-2 border-l-sky-400'
                        : 'hover:bg-[#161c28]'
                    } ${item.status === 'archived' ? 'opacity-70' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-1.5 mb-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-[11px] font-semibold text-sky-400 truncate">
                          {item.slug}
                        </span>
                        {item.status === 'archived' && (
                          <span className="text-[9px] px-1 py-0.2 rounded bg-zinc-500/20 border border-zinc-500/40 text-zinc-300 shrink-0">
                            已归档
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0 font-mono text-[10px]">
                        <span className="px-1.5 py-0.2 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-300">
                          v{item.version}
                        </span>
                        <span className="text-slate-500">
                          {item.file_count} 文件
                        </span>
                      </div>
                    </div>

                    <div className="text-xs font-medium text-slate-100 truncate">
                      {item.name}
                    </div>

                    {item.summary && (
                      <div className="text-[11px] text-slate-400 line-clamp-2 mt-0.5 break-words">
                        {item.summary}
                      </div>
                    )}

                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1 min-w-0">
                        {item.tags.slice(0, 3).map((t) => (
                          <span
                            key={t}
                            className="text-[10px] px-1 py-0.2 rounded bg-[#0b0e14] text-slate-400 truncate max-w-[90px]"
                          >
                            #{t}
                          </span>
                        ))}
                      </div>
                      <span className="font-mono text-[10px] text-slate-500 shrink-0">
                        {formatByteSize(item.total_bytes)} · {formatRelativeTime(item.updated_at)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Detail / Multi-File Editor / Version Diff Pane */}
        <section
          data-testid="gs-right-pane"
          className={`${
            mobilePane === 'list' ? 'hidden lg:flex' : 'flex'
          } lg:col-span-8 min-w-0 bg-[#11161f] border border-[#232c3d] rounded-xl p-4 sm:p-5 flex-col overflow-hidden`}
        >
          <GlobalSkillDetail
            canWrite={canWrite}
            skill={selectedDetail}
            loadingSkill={loadingDetail}
            isCreating={isCreating}
            initialDraft={editorInitialDraft}
            createSessionKey={createSessionKey}
            onSelectTag={(t) => {
              setTagFilter((cur) => (cur === t ? '' : t));
              setMobilePane('list');
            }}
            onOpenCommandModal={() => setShowCommandModal(true)}
            onSaved={handleSavedOrUploaded}
            onStatusChanged={handleStatusChanged}
            onDeleted={handleDeleted}
            onCancelCreate={() => {
              setIsCreating(false);
              setEditorInitialDraft(null);
            }}
            onReloadCurrent={() => {
              if (selectedSlug) void loadSkillDetail(selectedSlug);
              void loadSummaryList();
            }}
            onMobileBack={() => setMobilePane('list')}
          />
        </section>
      </div>

      {/* Upload / Import Modal (Admin/Orchestrator Only) */}
      {canWrite && (
        <GlobalSkillUploadModal
          open={showUploadModal}
          onClose={() => setShowUploadModal(false)}
          existingSkills={skills}
          onUploaded={handleSavedOrUploaded}
          onLoadIntoEditor={(draft) => handleStartCreate(draft)}
        />
      )}

      {/* Pull & Cold-Start Bootstrap Command Modal (All Roles) */}
      {showCommandModal && (
        <GlobalSkillCommandModal
          open={showCommandModal}
          onClose={() => setShowCommandModal(false)}
          selectedSkill={selectedSummary}
          knownTags={knownTags}
          activeTagFilter={tagFilter}
        />
      )}
    </div>
  );
});
