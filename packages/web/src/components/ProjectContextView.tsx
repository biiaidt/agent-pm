import { useState, useEffect, useCallback } from 'react';
import {
  Save,
  Plus,
  Trash2,
  BookOpen,
  Settings,
  AlertCircle,
  CheckCircle2,
  GitFork,
  Loader2,
  ShieldAlert,
} from 'lucide-react';
import type {
  ContextBlockDTO,
  ContextCategory,
  ProjectDTO,
  RepoMapping,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { CONTEXT_CATEGORY_LABELS, formatRelativeTime } from '../utils';

interface ProjectContextViewProps {
  project: ProjectDTO;
  isAdmin: boolean;
  onProjectUpdated: (project: ProjectDTO) => void;
  onProjectDeleted: (projectId: string) => void;
}

type SubTab = 'config' | 'contexts';

export function ProjectContextView({
  project,
  isAdmin,
  onProjectUpdated,
  onProjectDeleted,
}: ProjectContextViewProps) {
  const [subTab, setSubTab] = useState<SubTab>('config');

  // --- Project Config state ---
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [maxConcurrency, setMaxConcurrency] = useState(project.max_concurrency);
  const [defaultLeaseMinutes, setDefaultLeaseMinutes] = useState(
    project.default_lease_minutes,
  );
  const [maxRetries, setMaxRetries] = useState(project.max_retries);
  const [redlines, setRedlines] = useState<string[]>(project.redlines);
  const [redlineDraft, setRedlineDraft] = useState('');
  const [repos, setRepos] = useState<RepoMapping[]>(project.repos);
  const [savingProject, setSavingProject] = useState(false);
  const [projectMsg, setProjectMsg] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [confirmDeleteProject, setConfirmDeleteProject] = useState(false);

  // --- Context Blocks state ---
  const [contexts, setContexts] = useState<ContextBlockDTO[]>([]);
  const [loadingContexts, setLoadingContexts] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [isNewBlock, setIsNewBlock] = useState(false);

  const [blockSlug, setBlockSlug] = useState('');
  const [blockTitle, setBlockTitle] = useState('');
  const [blockCategory, setBlockCategory] = useState<ContextCategory>('architecture');
  const [blockTags, setBlockTags] = useState('');
  const [blockSummary, setBlockSummary] = useState('');
  const [blockContent, setBlockContent] = useState('');
  const [savingBlock, setSavingBlock] = useState(false);
  const [deletingBlock, setDeletingBlock] = useState(false);
  const [blockMsg, setBlockMsg] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    setName(project.name);
    setDescription(project.description);
    setMaxConcurrency(project.max_concurrency);
    setDefaultLeaseMinutes(project.default_lease_minutes);
    setMaxRetries(project.max_retries);
    setRedlines(project.redlines);
    setRepos(project.repos);
    setProjectMsg(null);
    setConfirmDeleteProject(false);
  }, [project]);

  const loadContexts = useCallback(async () => {
    setLoadingContexts(true);
    try {
      const res = await api.contexts.list(
        project.id,
        categoryFilter !== 'all' ? { category: categoryFilter } : undefined,
      );
      setContexts(res.contexts);
    } catch (err) {
      setBlockMsg({
        type: 'error',
        text: err instanceof ApiError ? err.message : '加载上下文块失败',
      });
    } finally {
      setLoadingContexts(false);
    }
  }, [project.id, categoryFilter]);

  useEffect(() => {
    if (subTab === 'contexts') {
      void loadContexts();
    }
  }, [subTab, loadContexts]);

  function selectBlock(block: ContextBlockDTO) {
    setIsNewBlock(false);
    setSelectedSlug(block.slug);
    setBlockSlug(block.slug);
    setBlockTitle(block.title);
    setBlockCategory(block.category);
    setBlockTags(block.tags.join(', '));
    setBlockSummary(block.summary);
    setBlockContent(block.content);
    setBlockMsg(null);
  }

  function startNewBlock() {
    setIsNewBlock(true);
    setSelectedSlug(null);
    setBlockSlug('');
    setBlockTitle('');
    setBlockCategory('architecture');
    setBlockTags('');
    setBlockSummary('');
    setBlockContent('');
    setBlockMsg(null);
  }

  async function handleSaveProject() {
    if (!name.trim()) {
      setProjectMsg({ type: 'error', text: '项目名称不能为空' });
      return;
    }
    const invalidRepo = repos.find((r) => !r.name.trim() || !r.role.trim());
    if (invalidRepo) {
      setProjectMsg({ type: 'error', text: '请补全每个仓库的 name 和 role' });
      return;
    }

    setSavingProject(true);
    setProjectMsg(null);
    try {
      const updated = await api.projects.update(project.id, {
        name: name.trim(),
        description: description.trim(),
        max_concurrency: maxConcurrency,
        default_lease_minutes: defaultLeaseMinutes,
        max_retries: maxRetries,
        redlines: redlines.map((l) => l.trim()).filter(Boolean),
        repos: repos.map((r) => ({
          name: r.name.trim(),
          role: r.role.trim(),
          default_branch: r.default_branch.trim() || 'main',
          paths: {
            macos: r.paths.macos?.trim() || undefined,
            windows: r.paths.windows?.trim() || undefined,
            linux: r.paths.linux?.trim() || undefined,
          },
          build_cmd: r.build_cmd?.trim() || undefined,
          test_cmd: r.test_cmd?.trim() || undefined,
        })),
      });
      onProjectUpdated(updated);
      setProjectMsg({ type: 'success', text: '项目配置已保存' });
    } catch (err) {
      setProjectMsg({
        type: 'error',
        text: err instanceof ApiError ? err.message : '保存项目配置失败',
      });
    } finally {
      setSavingProject(false);
    }
  }

  async function handleDeleteProject() {
    try {
      await api.projects.delete(project.id);
      onProjectDeleted(project.id);
    } catch (err) {
      setProjectMsg({
        type: 'error',
        text: err instanceof ApiError ? err.message : '删除项目失败',
      });
      setConfirmDeleteProject(false);
    }
  }

  async function handleSaveBlock() {
    const cleanSlug = blockSlug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(cleanSlug)) {
      setBlockMsg({
        type: 'error',
        text: 'slug 需以小写字母/数字开头，仅含小写字母、数字、-、_',
      });
      return;
    }
    if (!blockTitle.trim() || !blockSummary.trim() || !blockContent.trim()) {
      setBlockMsg({ type: 'error', text: '请填写标题、摘要和正文内容' });
      return;
    }

    const tags = blockTags
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean);

    setSavingBlock(true);
    setBlockMsg(null);
    try {
      const saved = await api.contexts.upsert(project.id, cleanSlug, {
        slug: cleanSlug,
        title: blockTitle.trim(),
        category: blockCategory,
        summary: blockSummary.trim(),
        content: blockContent,
        tags,
      });
      setIsNewBlock(false);
      setSelectedSlug(saved.slug);
      setBlockMsg({ type: 'success', text: `上下文块 ${saved.slug} 已保存` });
      await loadContexts();
    } catch (err) {
      setBlockMsg({
        type: 'error',
        text: err instanceof ApiError ? err.message : '保存上下文块失败',
      });
    } finally {
      setSavingBlock(false);
    }
  }

  async function handleDeleteBlock() {
    if (!selectedSlug) return;
    setDeletingBlock(true);
    setBlockMsg(null);
    try {
      await api.contexts.delete(project.id, selectedSlug);
      setSelectedSlug(null);
      setIsNewBlock(false);
      setBlockSlug('');
      setBlockTitle('');
      setBlockSummary('');
      setBlockContent('');
      setBlockTags('');
      setBlockMsg({ type: 'success', text: '上下文块已删除' });
      await loadContexts();
    } catch (err) {
      setBlockMsg({
        type: 'error',
        text: err instanceof ApiError ? err.message : '删除上下文块失败',
      });
    } finally {
      setDeletingBlock(false);
    }
  }

  function addRepo() {
    setRepos((prev) => [
      ...prev,
      {
        name: '',
        role: '',
        default_branch: 'main',
        paths: {},
        build_cmd: '',
        test_cmd: '',
      },
    ]);
  }

  function updateRepo(idx: number, patch: Partial<RepoMapping>) {
    setRepos((prev) =>
      prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
    );
  }

  function updateRepoPath(
    idx: number,
    os: 'macos' | 'windows' | 'linux',
    value: string,
  ) {
    setRepos((prev) =>
      prev.map((r, i) =>
        i === idx ? { ...r, paths: { ...r.paths, [os]: value } } : r,
      ),
    );
  }

  function addRedline() {
    const trimmed = redlineDraft.trim();
    if (!trimmed) return;
    setRedlines((prev) => [...prev, trimmed]);
    setRedlineDraft('');
  }

  return (
    <div className="space-y-4">
      {/* Sub-tab switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
        <div className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto bg-[#11161f] border border-[#232c3d] rounded-xl p-1 gap-1">
          <button
            type="button"
            onClick={() => setSubTab('config')}
            className={`min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-1.5 px-3 sm:px-3.5 py-2 md:py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              subTab === 'config'
                ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            <Settings className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">项目配置</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('contexts')}
            className={`min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-1.5 px-3 sm:px-3.5 py-2 md:py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              subTab === 'contexts'
                ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">上下文块</span>
          </button>
        </div>

        <span className="font-mono text-xs text-slate-500 truncate">
          {project.id} · {project.key_prefix}
        </span>
      </div>

      {!isAdmin && (
        <div className="px-4 py-2 rounded-xl bg-sky-500/8 border border-sky-500/25 text-xs text-sky-200/85">
          只读模式：普通成员仅可查看授权项目的配置与上下文文档。
        </div>
      )}

      {subTab === 'config' ? (
        <div className="space-y-4">
          {projectMsg && (
            <div
              className={`px-4 py-2.5 rounded-xl border text-xs flex items-center gap-2 ${
                projectMsg.type === 'success'
                  ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                  : 'bg-red-500/12 border-red-500/35 text-red-200'
              }`}
            >
              {projectMsg.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{projectMsg.text}</span>
            </div>
          )}

          {/* Basic Settings */}
          <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 md:p-5 space-y-4 min-w-0">
            <h3 className="text-sm font-semibold text-slate-100">基础参数</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1">项目名称</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                />
              </div>
              <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">最大并发</label>
                  <input
                    type="number"
                    min={1}
                    max={16}
                    value={maxConcurrency}
                    onChange={(e) => setMaxConcurrency(Number(e.target.value) || 1)}
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 sm:px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">租约(分)</label>
                  <input
                    type="number"
                    min={5}
                    max={240}
                    value={defaultLeaseMinutes}
                    onChange={(e) =>
                      setDefaultLeaseMinutes(Number(e.target.value) || 30)
                    }
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 sm:px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">最大重试</label>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    value={maxRetries}
                    onChange={(e) => setMaxRetries(Number(e.target.value))}
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 sm:px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">项目简介</label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
              />
            </div>
          </section>

          {/* Redlines */}
          <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 md:p-5 space-y-3 min-w-0">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-100">
                全局红线约束 (Redlines)
              </h3>
            </div>
            <div className="flex gap-2">
              <input
                value={redlineDraft}
                onChange={(e) => setRedlineDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addRedline();
                  }
                }}
                placeholder="添加不可违背的项目约束..."
                className="flex-1 min-w-0 min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
              <button
                type="button"
                onClick={addRedline}
                className="min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#232c3d] text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                添加
              </button>
            </div>
            {redlines.length === 0 ? (
              <p className="text-xs text-slate-500">暂未配置红线</p>
            ) : (
              <ul className="space-y-1.5">
                {redlines.map((line, idx) => (
                  <li
                    key={idx}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-200"
                  >
                    <input
                      value={line}
                      onChange={(e) =>
                        setRedlines((prev) =>
                          prev.map((item, i) => (i === idx ? e.target.value : item)),
                        )
                      }
                      className="flex-1 bg-transparent focus:outline-none text-xs"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setRedlines((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="text-slate-500 hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Multi-repo path mappings */}
          <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <GitFork className="w-4 h-4 text-sky-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  多仓库与跨平台路径映射 (Mac / Windows / Linux)
                </h3>
              </div>
              <button
                type="button"
                onClick={addRepo}
                className="px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#232c3d] text-xs text-sky-300 inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                添加仓库
              </button>
            </div>

            {repos.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                暂无仓库映射，添加后 Worker 可自动获知不同系统下的路径与构建命令
              </p>
            ) : (
              <div className="space-y-3">
                {repos.map((repo, idx) => (
                  <div
                    key={idx}
                    className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 flex-1">
                        <input
                          value={repo.name}
                          onChange={(e) => updateRepo(idx, { name: e.target.value })}
                          placeholder="仓库名 (如 word-atlas)"
                          className="px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-100 placeholder-slate-500"
                        />
                        <input
                          value={repo.role}
                          onChange={(e) => updateRepo(idx, { role: e.target.value })}
                          placeholder="职责 (如 Electron 桌面客户端)"
                          className="px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500"
                        />
                        <input
                          value={repo.default_branch}
                          onChange={(e) =>
                            updateRepo(idx, { default_branch: e.target.value })
                          }
                          placeholder="默认分支 (main)"
                          className="px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-100 placeholder-slate-500"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setRepos((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="p-1.5 text-slate-500 hover:text-red-400 cursor-pointer shrink-0"
                        title="移除仓库"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[10px] text-slate-500 mb-1">
                          macOS 路径
                        </label>
                        <input
                          value={repo.paths.macos ?? ''}
                          onChange={(e) => updateRepoPath(idx, 'macos', e.target.value)}
                          placeholder="/Users/..."
                          className="w-full px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-[11px] font-mono text-slate-200 placeholder-slate-600"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-slate-500 mb-1">
                          Windows 路径
                        </label>
                        <input
                          value={repo.paths.windows ?? ''}
                          onChange={(e) =>
                            updateRepoPath(idx, 'windows', e.target.value)
                          }
                          placeholder="C:\\Code\\..."
                          className="w-full px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-[11px] font-mono text-slate-200 placeholder-slate-600"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-slate-500 mb-1">
                          Linux 路径
                        </label>
                        <input
                          value={repo.paths.linux ?? ''}
                          onChange={(e) => updateRepoPath(idx, 'linux', e.target.value)}
                          placeholder="/home/..."
                          className="w-full px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-[11px] font-mono text-slate-200 placeholder-slate-600"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[10px] text-slate-500 mb-1">
                          构建命令 (build_cmd)
                        </label>
                        <input
                          value={repo.build_cmd ?? ''}
                          onChange={(e) =>
                            updateRepo(idx, { build_cmd: e.target.value })
                          }
                          placeholder="npm run build"
                          className="w-full px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-[11px] font-mono text-slate-200 placeholder-slate-600"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-slate-500 mb-1">
                          测试命令 (test_cmd)
                        </label>
                        <input
                          value={repo.test_cmd ?? ''}
                          onChange={(e) =>
                            updateRepo(idx, { test_cmd: e.target.value })
                          }
                          placeholder="npm test"
                          className="w-full px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-[11px] font-mono text-slate-200 placeholder-slate-600"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {isAdmin && (
            <div className="flex items-center justify-between pt-2">
              <div>
                {!confirmDeleteProject ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteProject(true)}
                    className="px-3 py-2 rounded-lg text-xs text-red-400/80 hover:text-red-300 hover:bg-red-500/10 transition cursor-pointer"
                  >
                    删除项目
                  </button>
                ) : (
                  <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-red-500/12 border border-red-500/35 text-xs">
                    <span className="text-red-200">
                      确认删除 {project.name}？此操作不可撤销
                    </span>
                    <button
                      type="button"
                      onClick={handleDeleteProject}
                      className="font-semibold text-red-300 hover:underline cursor-pointer"
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteProject(false)}
                      className="text-slate-400 hover:text-slate-200 cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                disabled={savingProject}
                onClick={handleSaveProject}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {savingProject ? '保存中...' : '保存项目配置'}
              </button>
            </div>
          )}
        </div>
      ) : (
        /* Context Blocks Split Editor */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[540px] min-w-0">
          {/* List sidebar */}
          <div className="lg:col-span-4 min-w-0 bg-[#11161f] border border-[#232c3d] rounded-xl flex flex-col overflow-hidden max-h-[340px] lg:max-h-none">
            <div className="p-3 border-b border-[#232c3d] flex items-center justify-between gap-2">
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="flex-1 min-w-0 min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-200"
              >
                <option value="all">全部分类</option>
                {(Object.keys(CONTEXT_CATEGORY_LABELS) as ContextCategory[]).map(
                  (cat) => (
                    <option key={cat} value={cat}>
                      {CONTEXT_CATEGORY_LABELS[cat]}
                    </option>
                  ),
                )}
              </select>
              {isAdmin && (
                <button
                  type="button"
                  onClick={startNewBlock}
                  className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-3 md:px-2.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  新建
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#232c3d]/70">
              {loadingContexts ? (
                <div className="py-10 flex justify-center text-slate-400">
                  <Loader2 className="w-4 h-4 animate-spin" />
                </div>
              ) : contexts.length === 0 ? (
                <div className="py-10 px-4 text-center text-xs text-slate-500">
                  暂无上下文块，点击「新建」沉淀项目架构与测试规范
                </div>
              ) : (
                contexts.map((ctx) => {
                  const active = !isNewBlock && selectedSlug === ctx.slug;
                  return (
                    <button
                      key={ctx.slug}
                      type="button"
                      onClick={() => selectBlock(ctx)}
                      className={`w-full text-left p-3.5 transition cursor-pointer ${
                        active
                          ? 'bg-sky-500/12 border-l-2 border-l-sky-400'
                          : 'hover:bg-[#161c28]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="font-mono text-[11px] font-semibold text-sky-400 truncate">
                          {ctx.slug}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-400 shrink-0">
                          {CONTEXT_CATEGORY_LABELS[ctx.category]}
                        </span>
                      </div>
                      <div className="text-xs font-medium text-slate-100 truncate">
                        {ctx.title}
                      </div>
                      <div className="text-[11px] text-slate-500 line-clamp-2 mt-0.5">
                        {ctx.summary}
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <div className="flex flex-wrap gap-1">
                          {ctx.tags.slice(0, 3).map((t) => (
                            <span
                              key={t}
                              className="text-[10px] px-1 py-0.2 rounded bg-[#0b0e14] text-slate-400"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                        <span className="text-[10px] text-slate-600 shrink-0">
                          {formatRelativeTime(ctx.updated_at)}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Markdown editor */}
          <div className="lg:col-span-8 bg-[#11161f] border border-[#232c3d] rounded-xl p-5 flex flex-col gap-3.5">
            {!isNewBlock && !selectedSlug ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center py-12">
                <BookOpen className="w-7 h-7 text-slate-600 mb-2" />
                <p className="text-xs text-slate-400">
                  在左侧选择一个上下文块查看/编辑，或点击「新建」
                </p>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-100">
                    {isNewBlock ? '新建上下文块' : `编辑 ${selectedSlug}`}
                  </h3>
                  {isAdmin && !isNewBlock && selectedSlug && (
                    <button
                      type="button"
                      disabled={deletingBlock}
                      onClick={handleDeleteBlock}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-red-400 hover:bg-red-500/10 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      删除
                    </button>
                  )}
                </div>

                {blockMsg && (
                  <div
                    className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-2 ${
                      blockMsg.type === 'success'
                        ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                        : 'bg-red-500/12 border-red-500/35 text-red-200'
                    }`}
                  >
                    {blockMsg.type === 'success' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>{blockMsg.text}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      Slug (唯一标识)
                    </label>
                    <input
                      disabled={!isNewBlock}
                      value={blockSlug}
                      onChange={(e) => setBlockSlug(e.target.value)}
                      placeholder="如 repo-map"
                      className="w-full px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 disabled:opacity-60 focus:outline-none focus:border-sky-500/70"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">分类</label>
                    <select
                      value={blockCategory}
                      onChange={(e) =>
                        setBlockCategory(e.target.value as ContextCategory)
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                    >
                      {(Object.keys(CONTEXT_CATEGORY_LABELS) as ContextCategory[]).map(
                        (cat) => (
                          <option key={cat} value={cat}>
                            {CONTEXT_CATEGORY_LABELS[cat]}
                          </option>
                        ),
                      )}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      标签 (逗号分隔)
                    </label>
                    <input
                      value={blockTags}
                      onChange={(e) => setBlockTags(e.target.value)}
                      placeholder="macos, audio, build"
                      className="w-full px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">标题</label>
                  <input
                    value={blockTitle}
                    onChange={(e) => setBlockTitle(e.target.value)}
                    placeholder="上下文块标题"
                    className="w-full px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    摘要 (供 Agent 按需检索索引)
                  </label>
                  <input
                    value={blockSummary}
                    onChange={(e) => setBlockSummary(e.target.value)}
                    placeholder="一句话说明此文档涵盖的内容"
                    className="w-full px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                  />
                </div>

                <div className="flex-1 flex flex-col min-h-[260px]">
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Markdown 正文
                  </label>
                  <textarea
                    value={blockContent}
                    onChange={(e) => setBlockContent(e.target.value)}
                    placeholder="# 标题&#10;编写面向 Agent 的精确事实、命令与约束..."
                    className="flex-1 w-full px-3.5 py-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 leading-relaxed focus:outline-none focus:border-sky-500/70 resize-y"
                  />
                </div>

                {isAdmin && (
                  <div className="flex justify-end pt-1">
                    <button
                      type="button"
                      disabled={savingBlock}
                      onClick={handleSaveBlock}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingBlock ? '保存中...' : '保存上下文块'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
