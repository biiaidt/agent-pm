import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  GitFork,
  Plus,
  Save,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import type { ProjectDTO, RepoMapping } from '@agent-pm/shared';
import { api, ApiError } from '../api';

interface ProjectConfigSectionProps {
  project: ProjectDTO;
  isAdmin: boolean;
  onProjectUpdated: (project: ProjectDTO) => void;
  onProjectDeleted: (projectId: string) => void;
}

export function ProjectConfigSection({
  project,
  isAdmin,
  onProjectUpdated,
  onProjectDeleted,
}: ProjectConfigSectionProps) {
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

  // Fix APM-17 / AC-4 form reset trap: only reset state when switching to a
  // different project ID (never on every parent re-render or object churn).
  const syncedProjectIdRef = useRef<string>(project.id);
  useEffect(() => {
    if (syncedProjectIdRef.current === project.id) return;
    syncedProjectIdRef.current = project.id;
    setName(project.name);
    setDescription(project.description);
    setMaxConcurrency(project.max_concurrency);
    setDefaultLeaseMinutes(project.default_lease_minutes);
    setMaxRetries(project.max_retries);
    setRedlines(project.redlines);
    setRedlineDraft('');
    setRepos(project.repos);
    setProjectMsg(null);
    setConfirmDeleteProject(false);
  }, [project.id]);

  async function handleSaveProject() {
    if (!isAdmin) return;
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
      setName(updated.name);
      setDescription(updated.description);
      setMaxConcurrency(updated.max_concurrency);
      setDefaultLeaseMinutes(updated.default_lease_minutes);
      setMaxRetries(updated.max_retries);
      setRedlines(updated.redlines);
      setRepos(updated.repos);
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
    if (!isAdmin) return;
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

  function addRepo() {
    if (!isAdmin) return;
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
    if (!isAdmin) return;
    setRepos((prev) =>
      prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
    );
  }

  function updateRepoPath(
    idx: number,
    os: 'macos' | 'windows' | 'linux',
    value: string,
  ) {
    if (!isAdmin) return;
    setRepos((prev) =>
      prev.map((r, i) =>
        i === idx ? { ...r, paths: { ...r.paths, [os]: value } } : r,
      ),
    );
  }

  function addRedline() {
    if (!isAdmin) return;
    const trimmed = redlineDraft.trim();
    if (!trimmed) return;
    setRedlines((prev) => [...prev, trimmed]);
    setRedlineDraft('');
  }

  const readOnlyInputCls = !isAdmin
    ? 'disabled:opacity-75 disabled:cursor-not-allowed'
    : '';

  return (
    <div data-testid="project-config-section" className="space-y-4 min-w-0">
      {projectMsg && (
        <div
          data-testid="project-config-msg"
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
              data-testid="config-project-name"
              disabled={!isAdmin}
              readOnly={!isAdmin}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={`w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70 ${readOnlyInputCls}`}
            />
          </div>
          <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">最大并发</label>
              <input
                data-testid="config-max-concurrency"
                type="number"
                min={1}
                max={16}
                disabled={!isAdmin}
                readOnly={!isAdmin}
                value={maxConcurrency}
                onChange={(e) => setMaxConcurrency(Number(e.target.value) || 1)}
                className={`w-full min-h-[44px] md:min-h-0 px-2.5 sm:px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70 ${readOnlyInputCls}`}
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">租约(分)</label>
              <input
                data-testid="config-default-lease"
                type="number"
                min={5}
                max={240}
                disabled={!isAdmin}
                readOnly={!isAdmin}
                value={defaultLeaseMinutes}
                onChange={(e) =>
                  setDefaultLeaseMinutes(Number(e.target.value) || 30)
                }
                className={`w-full min-h-[44px] md:min-h-0 px-2.5 sm:px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70 ${readOnlyInputCls}`}
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">最大重试</label>
              <input
                data-testid="config-max-retries"
                type="number"
                min={0}
                max={10}
                disabled={!isAdmin}
                readOnly={!isAdmin}
                value={maxRetries}
                onChange={(e) => setMaxRetries(Number(e.target.value))}
                className={`w-full min-h-[44px] md:min-h-0 px-2.5 sm:px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70 ${readOnlyInputCls}`}
              />
            </div>
          </div>
        </div>

        <div>
          <label className="block text-xs text-slate-400 mb-1">项目简介</label>
          <textarea
            data-testid="config-project-description"
            rows={2}
            disabled={!isAdmin}
            readOnly={!isAdmin}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className={`w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70 ${readOnlyInputCls}`}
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
        {isAdmin && (
          <div className="flex gap-2">
            <input
              data-testid="config-redline-draft"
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
              data-testid="config-add-redline-btn"
              onClick={addRedline}
              className="min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#232c3d] text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              添加
            </button>
          </div>
        )}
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
                  disabled={!isAdmin}
                  readOnly={!isAdmin}
                  value={line}
                  onChange={(e) =>
                    setRedlines((prev) =>
                      prev.map((item, i) => (i === idx ? e.target.value : item)),
                    )
                  }
                  className={`flex-1 min-w-0 bg-transparent focus:outline-none text-xs ${readOnlyInputCls}`}
                />
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() =>
                      setRedlines((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center text-slate-500 hover:text-red-400 cursor-pointer shrink-0"
                    aria-label="删除红线"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Multi-repo path mappings */}
      <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 md:p-5 space-y-3 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <GitFork className="w-4 h-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              多仓库与跨平台路径映射 (Mac / Windows / Linux)
            </h3>
          </div>
          {isAdmin && (
            <button
              type="button"
              data-testid="config-add-repo-btn"
              onClick={addRepo}
              className="min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#232c3d] text-xs text-sky-300 inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              添加仓库
            </button>
          )}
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
                className="p-3.5 md:p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-3 min-w-0"
              >
                <div className="flex items-center justify-between gap-2 sm:gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 flex-1 min-w-0">
                    <input
                      disabled={!isAdmin}
                      readOnly={!isAdmin}
                      value={repo.name}
                      onChange={(e) => updateRepo(idx, { name: e.target.value })}
                      placeholder="仓库名 (如 word-atlas)"
                      className={`min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 ${readOnlyInputCls}`}
                    />
                    <input
                      disabled={!isAdmin}
                      readOnly={!isAdmin}
                      value={repo.role}
                      onChange={(e) => updateRepo(idx, { role: e.target.value })}
                      placeholder="职责 (如 Electron 桌面客户端)"
                      className={`min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 ${readOnlyInputCls}`}
                    />
                    <input
                      disabled={!isAdmin}
                      readOnly={!isAdmin}
                      value={repo.default_branch}
                      onChange={(e) =>
                        updateRepo(idx, { default_branch: e.target.value })
                      }
                      placeholder="默认分支 (main)"
                      className={`min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 ${readOnlyInputCls}`}
                    />
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() =>
                        setRepos((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 text-slate-500 hover:text-red-400 cursor-pointer shrink-0"
                      title="移除仓库"
                      aria-label="移除仓库"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-1">
                      macOS 路径
                    </label>
                    <input
                      disabled={!isAdmin}
                      readOnly={!isAdmin}
                      value={repo.paths.macos ?? ''}
                      onChange={(e) => updateRepoPath(idx, 'macos', e.target.value)}
                      placeholder="/Users/..."
                      className={`w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-xs md:text-[11px] font-mono text-slate-200 placeholder-slate-600 ${readOnlyInputCls}`}
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-1">
                      Windows 路径
                    </label>
                    <input
                      disabled={!isAdmin}
                      readOnly={!isAdmin}
                      value={repo.paths.windows ?? ''}
                      onChange={(e) =>
                        updateRepoPath(idx, 'windows', e.target.value)
                      }
                      placeholder="C:\\Code\\..."
                      className={`w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-xs md:text-[11px] font-mono text-slate-200 placeholder-slate-600 ${readOnlyInputCls}`}
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-1">
                      Linux 路径
                    </label>
                    <input
                      disabled={!isAdmin}
                      readOnly={!isAdmin}
                      value={repo.paths.linux ?? ''}
                      onChange={(e) => updateRepoPath(idx, 'linux', e.target.value)}
                      placeholder="/home/..."
                      className={`w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-xs md:text-[11px] font-mono text-slate-200 placeholder-slate-600 ${readOnlyInputCls}`}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-1">
                      构建命令 (build_cmd)
                    </label>
                    <input
                      disabled={!isAdmin}
                      readOnly={!isAdmin}
                      value={repo.build_cmd ?? ''}
                      onChange={(e) =>
                        updateRepo(idx, { build_cmd: e.target.value })
                      }
                      placeholder="npm run build"
                      className={`w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-xs md:text-[11px] font-mono text-slate-200 placeholder-slate-600 ${readOnlyInputCls}`}
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-1">
                      测试命令 (test_cmd)
                    </label>
                    <input
                      disabled={!isAdmin}
                      readOnly={!isAdmin}
                      value={repo.test_cmd ?? ''}
                      onChange={(e) =>
                        updateRepo(idx, { test_cmd: e.target.value })
                      }
                      placeholder="npm test"
                      className={`w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-md bg-[#11161f] border border-[#232c3d] text-xs md:text-[11px] font-mono text-slate-200 placeholder-slate-600 ${readOnlyInputCls}`}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {isAdmin && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div>
            {!confirmDeleteProject ? (
              <button
                type="button"
                onClick={() => setConfirmDeleteProject(true)}
                className="min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg text-xs text-red-400/80 hover:text-red-300 hover:bg-red-500/10 transition cursor-pointer"
              >
                删除项目
              </button>
            ) : (
              <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-lg bg-red-500/12 border border-red-500/35 text-xs">
                <span className="text-red-200">
                  确认删除 {project.name}？此操作不可撤销
                </span>
                <button
                  type="button"
                  onClick={() => void handleDeleteProject()}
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
            data-testid="config-save-btn"
            disabled={savingProject}
            onClick={() => void handleSaveProject()}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {savingProject ? '保存中...' : '保存项目配置'}
          </button>
        </div>
      )}
    </div>
  );
}
