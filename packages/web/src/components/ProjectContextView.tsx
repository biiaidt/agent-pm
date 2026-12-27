import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  GitPullRequest,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import type {
  ContextBlockDTO,
  ContextCardDTO,
  KnowledgeProposalDTO,
  ProjectDTO,
  SkillDistillationCandidateCountsDTO,
  SkillDistillationCandidateDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  groupContextCardsByTier,
  KNOWLEDGE_KIND_META,
} from '../knowledgeDiff';
import { formatRelativeTime, PRIORITY_META } from '../utils';
import { KnowledgeEntryDetail } from './KnowledgeEntryDetail';
import { KnowledgeProposalPanel } from './KnowledgeProposalPanel';
import { SkillDistillationPanel } from './SkillDistillationPanel';

interface ProjectContextViewProps {
  project: ProjectDTO;
  isAdmin: boolean;
  /** Primitive pending proposals counter from App snapshot (prevents APM-17 5s polling resets) */
  pendingKnowledgeProposalsCount: number;
  /** Primitive pending skill distillation counter from App snapshot */
  pendingSkillDistillationCount?: number;
  onSelectTask: (taskKey: string) => void;
  onKnowledgeMutated?: () => void;
}

type RightMode = 'entry' | 'proposals' | 'skill_distillation';
type MobilePane = 'list' | 'detail';

export function ProjectContextView({
  project,
  isAdmin,
  pendingKnowledgeProposalsCount,
  pendingSkillDistillationCount = 0,
  onSelectTask,
  onKnowledgeMutated,
}: ProjectContextViewProps) {

  // --- Knowledge Base List & Filter State (NO 5s polling!) ---
  const [cards, setCards] = useState<ContextCardDTO[]>([]);
  const [loadingCards, setLoadingCards] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [repoFilter, setRepoFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [showDeprecated, setShowDeprecated] = useState(false);

  // Preserve known tags & repos across narrow filters so filter controls don't vanish
  const [knownTags, setKnownTags] = useState<string[]>([]);
  const [knownRepos, setKnownRepos] = useState<string[]>([]);

  // Selection & right pane state
  const [rightMode, setRightMode] = useState<RightMode>('entry');
  const [mobilePane, setMobilePane] = useState<MobilePane>('list');
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [selectedBlock, setSelectedBlock] = useState<ContextBlockDTO | null>(null);
  const [loadingBlock, setLoadingBlock] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  // --- Candidate Proposals Queue State ---
  const [proposals, setProposals] = useState<KnowledgeProposalDTO[]>([]);
  const [proposalStatusFilter, setProposalStatusFilter] = useState<string>('pending');
  const [loadingProposals, setLoadingProposals] = useState(false);
  const [selectedProposalId, setSelectedProposalId] = useState<string | null>(null);
  const [localPendingCount, setLocalPendingCount] = useState<number>(
    pendingKnowledgeProposalsCount,
  );

  // --- Skill Distillation Candidates State (APM-41) ---
  const [skillCandidates, setSkillCandidates] = useState<SkillDistillationCandidateDTO[]>([]);
  const [skillCounts, setSkillCounts] = useState<SkillDistillationCandidateCountsDTO>({
    pending: pendingSkillDistillationCount,
    approved: 0,
    rejected: 0,
    ignored: 0,
  });
  const [skillStatusFilter, setSkillStatusFilter] = useState<string>('pending');
  const [loadingSkillCandidates, setLoadingSkillCandidates] = useState(false);

  // Soft new-proposal notification banner (AC-4: never auto-wipes active edits/diffs)
  const syncedPendingCountRef = useRef<number>(pendingKnowledgeProposalsCount);
  const [hasNewProposalNotice, setHasNewProposalNotice] = useState(false);

  // Debounce FTS5 search input (250ms)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Reset knowledge view state only when project.id changes
  const activeProjectIdRef = useRef<string>(project.id);
  useEffect(() => {
    if (activeProjectIdRef.current === project.id) return;
    activeProjectIdRef.current = project.id;
    setCards([]);
    setListError(null);
    setSearchInput('');
    setDebouncedQuery('');
    setRepoFilter('');
    setTagFilter('');
    setShowDeprecated(false);
    setKnownTags([]);
    setKnownRepos([]);
    setRightMode('entry');
    setMobilePane('list');
    setSelectedSlug(null);
    setSelectedBlock(null);
    setIsCreating(false);
    setProposals([]);
    setProposalStatusFilter('pending');
    setSelectedProposalId(null);
    syncedPendingCountRef.current = pendingKnowledgeProposalsCount;
    setLocalPendingCount(pendingKnowledgeProposalsCount);
    setHasNewProposalNotice(false);
    setSkillCandidates([]);
    setSkillCounts({
      pending: pendingSkillDistillationCount,
      approved: 0,
      rejected: 0,
      ignored: 0,
    });
    setSkillStatusFilter('pending');
  }, [project.id, pendingKnowledgeProposalsCount, pendingSkillDistillationCount]);

  // Detect newly arrived proposals via primitive counter without resetting any form/state
  useEffect(() => {
    if (pendingKnowledgeProposalsCount > syncedPendingCountRef.current) {
      setHasNewProposalNotice(true);
    } else if (pendingKnowledgeProposalsCount < syncedPendingCountRef.current) {
      syncedPendingCountRef.current = pendingKnowledgeProposalsCount;
      setLocalPendingCount(pendingKnowledgeProposalsCount);
      setHasNewProposalNotice(false);
    }
  }, [pendingKnowledgeProposalsCount]);

  const loadCards = useCallback(async () => {
    setLoadingCards(true);
    setListError(null);
    try {
      const res = await api.contexts.listCards(project.id, {
        query: debouncedQuery || undefined,
        repos: repoFilter || undefined,
        tags: tagFilter || undefined,
        status: showDeprecated ? 'all' : 'active',
        limit: 200,
      });
      setCards(res.contexts);

      // Accumulate known tags & repos for stable dropdown/pill UX
      setKnownTags((prev) => {
        const merged = new Set(prev);
        for (const c of res.contexts) {
          for (const t of c.tags) merged.add(t);
        }
        return Array.from(merged).sort((a, b) => a.localeCompare(b));
      });
      setKnownRepos((prev) => {
        const merged = new Set(prev);
        for (const c of res.contexts) {
          for (const r of c.applies_to.repos) merged.add(r);
        }
        return Array.from(merged).sort((a, b) => a.localeCompare(b));
      });
    } catch (err) {
      setListError(err instanceof ApiError ? err.message : '加载项目知识库失败');
    } finally {
      setLoadingCards(false);
    }
  }, [project.id, debouncedQuery, repoFilter, tagFilter, showDeprecated]);

  const loadBlockDetail = useCallback(
    async (slug: string) => {
      setLoadingBlock(true);
      try {
        const res = await api.contexts.list(project.id, {
          slugs: slug,
          status: 'all',
          include_content: true,
        });
        setSelectedBlock(res.contexts[0] ?? null);
      } catch (err) {
        setListError(err instanceof ApiError ? err.message : '加载知识条目正文失败');
        setSelectedBlock(null);
      } finally {
        setLoadingBlock(false);
      }
    },
    [project.id],
  );

  const loadProposals = useCallback(
    async (statusOverride?: string) => {
      if (!isAdmin) return;
      const effectiveStatus = statusOverride ?? proposalStatusFilter;
      setLoadingProposals(true);
      try {
        const res = await api.knowledge.proposals.list(project.id, {
          status: effectiveStatus,
          limit: 100,
        });
        setProposals(res.proposals);
        if (effectiveStatus === 'pending') {
          syncedPendingCountRef.current = res.total;
          setLocalPendingCount(res.total);
          setHasNewProposalNotice(false);
        }
        setSelectedProposalId((prev) => {
          if (prev && res.proposals.some((p) => p.id === prev)) return prev;
          return res.proposals[0]?.id ?? null;
        });
      } catch (err) {
        setListError(err instanceof ApiError ? err.message : '加载候选提案失败');
      } finally {
        setLoadingProposals(false);
      }
    },
    [isAdmin, project.id, proposalStatusFilter],
  );

  const loadSkillCandidates = useCallback(
    async (statusOverride?: string) => {
      const effectiveStatus = statusOverride ?? skillStatusFilter;
      setLoadingSkillCandidates(true);
      try {
        const res = await api.knowledge.skillDistillation.list(project.id, {
          status: effectiveStatus,
          limit: 100,
        });
        setSkillCandidates(res.candidates);
        setSkillCounts(res.counts);
      } catch (err) {
        setListError(err instanceof ApiError ? err.message : '加载 Skill 提炼候选失败');
      } finally {
        setLoadingSkillCandidates(false);
      }
    },
    [project.id, skillStatusFilter],
  );

  // Load cards on mount or when filters change
  useEffect(() => {
    void loadCards();
  }, [loadCards]);

  // Load proposals when opening proposals queue or changing status filter (admin only)
  useEffect(() => {
    if (isAdmin && rightMode === 'proposals') {
      void loadProposals();
    }
  }, [isAdmin, rightMode, loadProposals]);

  // Load skill distillation candidates when opening skill distillation tab or changing filter
  useEffect(() => {
    if (rightMode === 'skill_distillation') {
      void loadSkillCandidates();
    }
  }, [rightMode, loadSkillCandidates]);

  // Keep skill pending count synced with snapshot when panel is not open
  useEffect(() => {
    setSkillCounts((prev) => ({ ...prev, pending: pendingSkillDistillationCount }));
  }, [pendingSkillDistillationCount]);

  // Also fetch initial pending count once per project mount to align baseline cleanly (admin only)
  useEffect(() => {
    if (!isAdmin) {
      syncedPendingCountRef.current = 0;
      setLocalPendingCount(0);
      setHasNewProposalNotice(false);
      return;
    }
    let cancelled = false;
    api.knowledge.proposals
      .list(project.id, { status: 'pending', limit: 1 })
      .then((res) => {
        if (!cancelled) {
          syncedPendingCountRef.current = res.total;
          setLocalPendingCount(res.total);
          setHasNewProposalNotice(false);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isAdmin, project.id]);

  // Auto-select first card on desktop when no entry is selected and not creating
  useEffect(() => {
    if (
      rightMode === 'entry' &&
      !isCreating &&
      !selectedSlug &&
      cards.length > 0
    ) {
      const first = cards[0];
      setSelectedSlug(first.slug);
      void loadBlockDetail(first.slug);
    }
  }, [rightMode, isCreating, selectedSlug, cards, loadBlockDetail]);

  const tierGroups = useMemo(() => groupContextCardsByTier(cards), [cards]);

  const repoOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of project.repos) {
      if (r.name.trim()) set.add(r.name.trim());
    }
    for (const r of knownRepos) {
      if (r.trim()) set.add(r.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [project.repos, knownRepos]);

  const hasActiveFilters = Boolean(
    debouncedQuery || repoFilter || tagFilter || showDeprecated,
  );

  const displayedPendingCount = hasNewProposalNotice
    ? pendingKnowledgeProposalsCount
    : localPendingCount;

  function handleSelectCard(slug: string) {
    setRightMode('entry');
    setIsCreating(false);
    setSelectedSlug(slug);
    setMobilePane('detail');
    void loadBlockDetail(slug);
  }

  function handleStartCreate() {
    if (!isAdmin) return;
    setRightMode('entry');
    setIsCreating(true);
    setSelectedSlug(null);
    setSelectedBlock(null);
    setMobilePane('detail');
  }

  function handleOpenProposals() {
    if (!isAdmin) return;
    setRightMode('proposals');
    setIsCreating(false);
    setMobilePane('detail');
    void loadProposals();
  }

  function handleOpenSkillDistillation() {
    setRightMode('skill_distillation');
    setIsCreating(false);
    setMobilePane('detail');
    void loadSkillCandidates();
  }

  function handleSoftRefresh() {
    setHasNewProposalNotice(false);
    syncedPendingCountRef.current = pendingKnowledgeProposalsCount;
    setLocalPendingCount(pendingKnowledgeProposalsCount);
    void loadCards();
    if (!isAdmin) return;
    if (rightMode === 'proposals') {
      void loadProposals();
    } else {
      // Refresh baseline pending count
      void api.knowledge.proposals
        .list(project.id, { status: 'pending', limit: 1 })
        .then((res) => {
          syncedPendingCountRef.current = res.total;
          setLocalPendingCount(res.total);
        })
        .catch(() => {});
    }
  }

  function clearAllFilters() {
    setSearchInput('');
    setDebouncedQuery('');
    setRepoFilter('');
    setTagFilter('');
    setShowDeprecated(false);
  }

  return (
    <div data-testid="project-knowledge-view" className="space-y-4 min-w-0 max-w-full">
      {/* Pure Knowledge Base Header (Project Config is now a standalone top-level module, APM-40) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="w-4 h-4 text-indigo-400 shrink-0" />
          <h2 className="text-sm font-semibold text-slate-100 truncate">
            项目知识库
          </h2>
          {isAdmin && displayedPendingCount > 0 && (
            <span className="font-mono text-[10px] font-semibold px-1.5 py-0.2 rounded-full bg-indigo-500/25 text-indigo-200 border border-indigo-400/45 tabular-nums">
              {displayedPendingCount}
            </span>
          )}
          {skillCounts.pending > 0 && (
            <button
              type="button"
              data-testid="kb-header-skill-pill"
              onClick={handleOpenSkillDistillation}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/18 hover:bg-emerald-500/28 border border-emerald-400/45 text-[10px] font-semibold text-emerald-200 cursor-pointer tabular-nums"
            >
              <Wand2 className="w-3 h-3 shrink-0" />
              Skill 候选 {skillCounts.pending}
            </button>
          )}
        </div>

        <span className="font-mono text-xs text-slate-500 truncate">
          {project.id} · {project.key_prefix}
        </span>
      </div>

      {/* Member read-only notice */}
      {!isAdmin && (
        <div
          data-testid="kb-member-readonly-banner"
          className="px-4 py-2 rounded-xl bg-sky-500/8 border border-sky-500/25 text-xs text-sky-200/85"
        >
          只读模式：普通成员仅可浏览项目知识库，管理员负责编辑与提案审阅。
        </div>
      )}

      {/* Soft new-proposal notification bar (AC-4: non-intrusive, never auto-wipes edits) */}
      {isAdmin && hasNewProposalNotice && (
        <div
          data-testid="kb-new-proposals-banner"
          className="px-3.5 py-2.5 rounded-xl bg-indigo-500/12 border border-indigo-400/40 flex flex-wrap items-center justify-between gap-2 text-xs text-indigo-100"
        >
          <span className="inline-flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-indigo-300 shrink-0" />
            <span>
              发现新候选提案（当前待审{' '}
              <strong className="font-mono">{pendingKnowledgeProposalsCount}</strong>{' '}
              条），当前编辑与阅读状态已保留
            </span>
          </span>
          <button
            type="button"
            data-testid="kb-refresh-proposals-btn"
            onClick={handleSoftRefresh}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-slate-950 font-semibold text-xs cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            点击刷新
          </button>
        </div>
      )}

      {/* Knowledge Base Split (Desktop lg:grid-cols-12) / Master-Detail Drill-Down (Mobile < lg) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[560px] min-w-0 max-w-full">
          {/* Left Navigation & L0-L3 Grouped List */}
          <aside
            data-testid="kb-left-pane"
            className={`${
              mobilePane === 'detail' ? 'hidden lg:flex' : 'flex'
            } lg:col-span-4 min-w-0 bg-[#11161f] border border-[#232c3d] rounded-xl flex-col overflow-hidden`}
          >
            {/* Top actions: Admin Pending Proposals Entry + Admin New Button */}
            <div className="p-3 border-b border-[#232c3d] space-y-2.5">
              {isAdmin && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="kb-proposals-queue-btn"
                    aria-pressed={rightMode === 'proposals'}
                    onClick={handleOpenProposals}
                    className={`flex-1 min-h-[44px] md:min-h-0 flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                      rightMode === 'proposals'
                        ? 'bg-indigo-500/20 border-indigo-400/55 text-indigo-100'
                        : 'bg-[#0b0e14] border-[#232c3d] text-slate-200 hover:bg-[#161c28]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <GitPullRequest className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                      <span className="truncate">待审提案</span>
                    </span>
                    <span
                      data-testid="kb-proposals-queue-badge"
                      className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded-full tabular-nums shrink-0 ${
                        displayedPendingCount > 0
                          ? 'bg-indigo-400 text-slate-950'
                          : 'bg-[#161c28] text-slate-400 border border-[#232c3d]'
                      }`}
                    >
                      {displayedPendingCount}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="kb-new-entry-btn"
                    onClick={handleStartCreate}
                    className="min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    新建
                  </button>
                </div>
              )}

              {/* Skill Distillation Candidates Entry (APM-41: visible to all, actions admin-only) */}
              <button
                type="button"
                data-testid="kb-skill-distillation-btn"
                aria-pressed={rightMode === 'skill_distillation'}
                onClick={handleOpenSkillDistillation}
                className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                  rightMode === 'skill_distillation'
                    ? 'bg-emerald-500/18 border-emerald-400/55 text-emerald-100'
                    : 'bg-[#0b0e14] border-[#232c3d] text-slate-200 hover:bg-[#161c28]'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Wand2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate">Skill 提炼候选</span>
                </span>
                <span
                  data-testid="kb-skill-distillation-badge"
                  className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded-full tabular-nums shrink-0 ${
                    skillCounts.pending > 0
                      ? 'bg-emerald-400 text-slate-950'
                      : 'bg-[#161c28] text-slate-400 border border-[#232c3d]'
                  }`}
                >
                  {skillCounts.pending}
                </span>
              </button>

              {/* Debounced FTS5 Search Input */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  data-testid="kb-search-input"
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setDebouncedQuery(searchInput.trim());
                    }
                  }}
                  placeholder="FTS5 全文检索（支持中文短词、slug、标签）..."
                  className="w-full min-h-[44px] md:min-h-0 pl-8 pr-8 py-2 md:py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                />
                {searchInput && (
                  <button
                    type="button"
                    data-testid="kb-search-clear-btn"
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

              {/* Single-Repo Dropdown + Show Deprecated Switch */}
              <div className="flex flex-wrap items-center gap-2">
                <select
                  data-testid="kb-repo-filter"
                  aria-label="按适用仓库筛选"
                  value={repoFilter}
                  onChange={(e) => setRepoFilter(e.target.value)}
                  className="flex-1 min-w-[130px] min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-200 focus:outline-none focus:border-sky-500/70"
                >
                  <option value="">全部仓库</option>
                  {repoOptions.map((r) => (
                    <option key={r} value={r}>
                      仓库: {r}
                    </option>
                  ))}
                </select>

                <label
                  data-testid="kb-show-deprecated-label"
                  className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-300 cursor-pointer select-none shrink-0"
                >
                  <input
                    data-testid="kb-show-deprecated-toggle"
                    type="checkbox"
                    checked={showDeprecated}
                    onChange={(e) => setShowDeprecated(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-[#2d394f] bg-[#11161f] accent-sky-400 cursor-pointer"
                  />
                  <span>显示已废弃</span>
                </label>
              </div>

              {/* Tag Pills Filter Bar */}
              {knownTags.length > 0 && (
                <div
                  data-testid="kb-tag-filter-bar"
                  className="flex flex-wrap items-center gap-1.5 pt-0.5"
                >
                  {knownTags.slice(0, 14).map((tag) => {
                    const active = tagFilter === tag;
                    return (
                      <button
                        key={tag}
                        type="button"
                        data-testid={`kb-tag-pill-${tag}`}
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
                      data-testid="kb-clear-filters-btn"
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

            {/* L0-L3 Grouped Knowledge List */}
            <div
              data-testid="kb-tier-list"
              className="flex-1 overflow-y-auto divide-y divide-[#232c3d]/80"
            >
              {loadingCards ? (
                <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
                  <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                  检索知识库...
                </div>
              ) : cards.length === 0 ? (
                <div
                  data-testid="kb-list-empty"
                  className="py-12 px-4 text-center space-y-2"
                >
                  <p className="text-xs text-slate-400">
                    {hasActiveFilters
                      ? '没有匹配当前搜索或筛选条件的知识条目'
                      : '暂无知识条目'}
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
                tierGroups
                  .filter((group) => group.cards.length > 0)
                  .map(({ tier, cards: tierCards }) => (
                    <div
                      key={tier.id}
                      data-testid={`kb-tier-group-${tier.id}`}
                      className="min-w-0"
                    >
                      <div className="sticky top-0 z-10 px-3.5 py-2 bg-[#0e131b]/95 backdrop-blur-sm border-b border-[#232c3d]/70 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${tier.accentDot}`}
                          />
                          <span
                            className={`text-[11px] font-semibold truncate ${tier.badgeText}`}
                          >
                            {tier.label}
                          </span>
                        </div>
                        <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-[#161c28] border border-[#232c3d] text-slate-400 tabular-nums shrink-0">
                          {tierCards.length}
                        </span>
                      </div>

                      <div className="divide-y divide-[#232c3d]/60">
                        {tierCards.map((card) => {
                          const active =
                            rightMode === 'entry' &&
                            !isCreating &&
                            selectedSlug === card.slug;
                          const kindMeta = KNOWLEDGE_KIND_META[card.kind];
                          const prioMeta =
                            PRIORITY_META[card.priority] ?? PRIORITY_META[2];
                          return (
                            <button
                              key={card.slug}
                              type="button"
                              data-testid={`kb-card-${card.slug}`}
                              onClick={() => handleSelectCard(card.slug)}
                              className={`w-full min-h-[44px] text-left p-3.5 transition cursor-pointer ${
                                active
                                  ? 'bg-sky-500/12 border-l-2 border-l-sky-400'
                                  : 'hover:bg-[#161c28]'
                              } ${card.status === 'deprecated' ? 'opacity-70' : ''}`}
                            >
                              <div className="flex items-center justify-between gap-1.5 mb-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-mono text-[11px] font-semibold text-sky-400 truncate">
                                    {card.slug}
                                  </span>
                                  {card.status === 'deprecated' && (
                                    <span className="text-[9px] px-1 py-0.2 rounded bg-zinc-500/20 border border-zinc-500/40 text-zinc-300 shrink-0">
                                      已废弃
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  <span
                                    className={`font-mono text-[9px] font-semibold px-1 py-0.2 rounded border ${prioMeta.bg} ${prioMeta.border} ${prioMeta.text}`}
                                  >
                                    {prioMeta.label}
                                  </span>
                                  <span
                                    className={`text-[10px] px-1.5 py-0.2 rounded border ${kindMeta.bg} ${kindMeta.border} ${kindMeta.text}`}
                                  >
                                    {kindMeta.label}
                                  </span>
                                </div>
                              </div>

                              <div className="text-xs font-medium text-slate-100 truncate">
                                {card.title}
                              </div>

                              <div className="text-[11px] text-slate-400 line-clamp-2 mt-0.5 break-words">
                                {debouncedQuery && card.snippet
                                  ? card.snippet
                                  : card.one_liner || card.summary}
                              </div>

                              <div className="mt-1.5 flex items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1 min-w-0">
                                  {card.applies_to.repos.slice(0, 1).map((r) => (
                                    <span
                                      key={r}
                                      className="font-mono text-[10px] px-1 py-0.2 rounded bg-[#0b0e14] border border-[#232c3d] text-sky-300/90 truncate max-w-[110px]"
                                    >
                                      {r}
                                    </span>
                                  ))}
                                  {card.tags.slice(0, 2).map((t) => (
                                    <span
                                      key={t}
                                      className="text-[10px] px-1 py-0.2 rounded bg-[#0b0e14] text-slate-400 truncate max-w-[90px]"
                                    >
                                      #{t}
                                    </span>
                                  ))}
                                </div>
                                <span className="font-mono text-[10px] text-slate-500 shrink-0">
                                  v{card.version} · {formatRelativeTime(card.updated_at)}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))
              )}
            </div>
          </aside>

          {/* Right Detail / Proposal Review Workspace */}
          <section
            data-testid="kb-right-pane"
            className={`${
              mobilePane === 'list' ? 'hidden lg:flex' : 'flex'
            } lg:col-span-8 min-w-0 max-w-full bg-[#11161f] border border-[#232c3d] rounded-xl p-4 md:p-5 flex-col overflow-hidden`}
          >
            {rightMode === 'skill_distillation' ? (
              <SkillDistillationPanel
                project={project}
                isAdmin={isAdmin}
                candidates={skillCandidates}
                counts={skillCounts}
                statusFilter={skillStatusFilter}
                onStatusFilterChange={(nextStatus) => {
                  setSkillStatusFilter(nextStatus);
                  void loadSkillCandidates(nextStatus);
                }}
                loading={loadingSkillCandidates}
                onRefresh={() => {
                  void loadSkillCandidates();
                }}
                onSelectTask={onSelectTask}
                onMutated={onKnowledgeMutated}
                onBackToKnowledgeList={() => setMobilePane('list')}
              />
            ) : isAdmin && rightMode === 'proposals' ? (
              <KnowledgeProposalPanel
                project={project}
                isAdmin={isAdmin}
                proposals={proposals}
                statusFilter={proposalStatusFilter}
                onStatusFilterChange={(nextStatus) => {
                  setProposalStatusFilter(nextStatus);
                  void loadProposals(nextStatus);
                }}
                loading={loadingProposals}
                selectedProposalId={selectedProposalId}
                onSelectProposal={setSelectedProposalId}
                onSelectTask={onSelectTask}
                onReviewed={(result) => {
                  void loadProposals();
                  void loadCards();
                  if (result.applied_context && selectedSlug === result.applied_context.slug) {
                    setSelectedBlock(result.applied_context);
                  }
                  onKnowledgeMutated?.();
                }}
                onBackToKnowledgeList={() => setMobilePane('list')}
              />
            ) : (
              <KnowledgeEntryDetail
                project={project}
                isAdmin={isAdmin}
                block={selectedBlock}
                loadingBlock={loadingBlock}
                isCreating={isCreating}
                onSelectTask={onSelectTask}
                onSelectTag={(tag) => {
                  setTagFilter(tag);
                  setMobilePane('list');
                }}
                onSelectSlug={(targetSlug) => {
                  setShowDeprecated(true);
                  handleSelectCard(targetSlug);
                }}
                onSaved={(saved) => {
                  setIsCreating(false);
                  setSelectedSlug(saved.slug);
                  setSelectedBlock(saved);
                  void loadCards();
                  onKnowledgeMutated?.();
                }}
                onDeleted={(deletedSlug) => {
                  if (selectedSlug === deletedSlug) {
                    setSelectedSlug(null);
                    setSelectedBlock(null);
                  }
                  setMobilePane('list');
                  void loadCards();
                  onKnowledgeMutated?.();
                }}
                onCancelCreate={() => {
                  setIsCreating(false);
                  if (!selectedSlug && cards[0]) {
                    setSelectedSlug(cards[0].slug);
                    void loadBlockDetail(cards[0].slug);
                  }
                }}
                onMobileBack={() => setMobilePane('list')}
              />
            )}
          </section>
        </div>
    </div>
  );
}
