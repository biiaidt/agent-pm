import { useState, useEffect, type FormEvent } from 'react';
import { X, Plus, Trash2, AlertCircle, Zap } from 'lucide-react';
import type {
  AcceptanceCriterion,
  ProjectDTO,
  TaskDTO,
  TaskType,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { CAPABILITY_PRESETS, PRIORITY_META, TASK_TYPE_META } from '../utils';

interface CreateTaskModalProps {
  open: boolean;
  project: ProjectDTO;
  existingTasks: TaskDTO[];
  onClose: () => void;
  onCreated: (task: TaskDTO) => void;
}

export function CreateTaskModal({
  open,
  project,
  existingTasks,
  onClose,
  onCreated,
}: CreateTaskModalProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState<TaskType>('feature');
  const [priority, setPriority] = useState<number>(2);
  const [status, setStatus] = useState<'ready' | 'draft'>('ready');
  const [autoDispatch, setAutoDispatch] = useState(true);
  const [criteria, setCriteria] = useState<AcceptanceCriterion[]>([
    { id: 'AC-1', text: '' },
  ]);
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [customCap, setCustomCap] = useState('');
  const [targetRepos, setTargetRepos] = useState<string[]>([]);
  const [customRepo, setCustomRepo] = useState('');
  const [blockedBy, setBlockedBy] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  function reset() {
    setTitle('');
    setDescription('');
    setType('feature');
    setPriority(2);
    setStatus('ready');
    setAutoDispatch(true);
    setCriteria([{ id: 'AC-1', text: '' }]);
    setCapabilities([]);
    setCustomCap('');
    setTargetRepos([]);
    setCustomRepo('');
    setBlockedBy([]);
    setError(null);
  }

  function addCriterion() {
    const nextIdx = criteria.length + 1;
    setCriteria((prev) => [...prev, { id: `AC-${nextIdx}`, text: '' }]);
  }

  function updateCriterion(index: number, text: string) {
    setCriteria((prev) =>
      prev.map((item, i) => (i === index ? { ...item, text } : item)),
    );
  }

  function removeCriterion(index: number) {
    setCriteria((prev) =>
      prev
        .filter((_, i) => i !== index)
        .map((item, i) => ({ ...item, id: `AC-${i + 1}` })),
    );
  }

  function toggleChip(
    list: string[],
    setter: (next: string[]) => void,
    value: string,
  ) {
    if (list.includes(value)) {
      setter(list.filter((v) => v !== value));
    } else {
      setter([...list, value]);
    }
  }

  function addCustomCapability() {
    const val = customCap.trim().toLowerCase();
    if (val && !capabilities.includes(val)) {
      setCapabilities((prev) => [...prev, val]);
    }
    setCustomCap('');
  }

  function addCustomRepo() {
    const val = customRepo.trim();
    if (val && !targetRepos.includes(val)) {
      setTargetRepos((prev) => [...prev, val]);
    }
    setCustomRepo('');
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('请填写任务标题');
      return;
    }

    const cleanedCriteria = criteria
      .map((c) => ({ id: c.id, text: c.text.trim() }))
      .filter((c) => c.text.length > 0);

    setSubmitting(true);
    setError(null);
    try {
      const created = await api.tasks.create(project.id, {
        title: cleanTitle,
        description: description.trim(),
        type,
        priority,
        status,
        auto_dispatch: autoDispatch,
        acceptance_criteria: cleanedCriteria,
        required_capabilities: capabilities,
        target_repos: targetRepos,
        blocked_by: blockedBy,
        related_to: [],
      });
      reset();
      onCreated(created);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建任务失败');
    } finally {
      setSubmitting(false);
    }
  }

  const selectableBlockers = existingTasks.filter((t) => t.status !== 'canceled');
  const projectRepoNames = project.repos.map((r) => r.name);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-[#11161f] border border-[#232c3d] rounded-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#232c3d]">
          <div className="flex items-center gap-2.5">
            <span className="font-mono text-xs px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
              {project.key_prefix}-NEW
            </span>
            <h2 className="text-sm font-semibold text-slate-100">快速记单</h2>
            <span className="text-[11px] text-slate-500 hidden sm:inline">
              快捷键 <kbd className="px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] font-mono text-[10px]">N</kbd>
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-5 space-y-4 flex-1">
          {/* Title */}
          <div>
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="输入清晰的任务标题，如：修复 macOS 托盘唤醒后音频中断"
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm font-medium text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70 focus:ring-2 focus:ring-sky-500/15"
            />
          </div>

          {/* Type / Priority / Status / Auto-dispatch */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                类型
              </label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as TaskType)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
              >
                {(Object.keys(TASK_TYPE_META) as TaskType[]).map((t) => (
                  <option key={t} value={t}>
                    {TASK_TYPE_META[t].label} ({t})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                优先级
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
              >
                {[0, 1, 2, 3].map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_META[p].label}
                    {p === 0
                      ? ' 紧急'
                      : p === 1
                        ? ' 高'
                        : p === 2
                          ? ' 中'
                          : ' 低'}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                初始状态
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as 'ready' | 'draft')}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
              >
                <option value="ready">待派发 (ready)</option>
                <option value="draft">草稿 (draft)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                自动派发
              </label>
              <button
                type="button"
                onClick={() => setAutoDispatch((v) => !v)}
                className={`w-full flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border text-xs font-medium transition cursor-pointer ${
                  autoDispatch
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                <Zap className="w-3.5 h-3.5" />
                {autoDispatch ? '已开启' : '已暂停'}
              </button>
            </div>
          </div>

          {/* Description */}
          <div>
            <label className="block text-[11px] font-medium text-slate-400 mb-1">
              需求背景与技术说明 (Markdown)
            </label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="补充复现步骤、涉及模块、期望行为、约束条件..."
              className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70 leading-relaxed"
            />
          </div>

          {/* Acceptance Criteria */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[11px] font-medium text-slate-400">
                验收标准 (Acceptance Criteria)
              </label>
              <button
                type="button"
                onClick={addCriterion}
                className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                添加 AC
              </button>
            </div>
            <div className="space-y-1.5">
              {criteria.map((c, idx) => (
                <div key={c.id} className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-slate-400 bg-[#161c28] border border-[#232c3d] px-2 py-1.5 rounded-md w-14 text-center shrink-0">
                    {c.id}
                  </span>
                  <input
                    value={c.text}
                    onChange={(e) => updateCriterion(idx, e.target.value)}
                    placeholder="可验证的完成条件..."
                    className="flex-1 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                  />
                  {criteria.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeCriterion(idx)}
                      className="p-1.5 text-slate-500 hover:text-red-400 transition cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Capabilities */}
          <div>
            <label className="block text-[11px] font-medium text-slate-400 mb-1.5">
              所需运行能力 / 平台标签
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              {CAPABILITY_PRESETS.map((cap) => {
                const active = capabilities.includes(cap);
                return (
                  <button
                    key={cap}
                    type="button"
                    onClick={() => toggleChip(capabilities, setCapabilities, cap)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-mono border transition cursor-pointer ${
                      active
                        ? 'bg-sky-500/20 border-sky-500/50 text-sky-200'
                        : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {cap}
                  </button>
                );
              })}
              {capabilities
                .filter((c) => !(CAPABILITY_PRESETS as readonly string[]).includes(c))
                .map((cap) => (
                  <button
                    key={cap}
                    type="button"
                    onClick={() => toggleChip(capabilities, setCapabilities, cap)}
                    className="px-2.5 py-1 rounded-md text-[11px] font-mono border bg-sky-500/20 border-sky-500/50 text-sky-200 cursor-pointer"
                  >
                    {cap} ×
                  </button>
                ))}
              <div className="flex items-center gap-1 ml-1">
                <input
                  value={customCap}
                  onChange={(e) => setCustomCap(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addCustomCapability();
                    }
                  }}
                  placeholder="+ 自定义"
                  className="w-20 px-2 py-1 rounded-md bg-[#0b0e14] border border-[#232c3d] text-[11px] text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                />
              </div>
            </div>
          </div>

          {/* Target Repos */}
          <div>
            <label className="block text-[11px] font-medium text-slate-400 mb-1.5">
              目标仓库 (Target Repos)
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              {projectRepoNames.map((repo) => {
                const active = targetRepos.includes(repo);
                return (
                  <button
                    key={repo}
                    type="button"
                    onClick={() => toggleChip(targetRepos, setTargetRepos, repo)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-mono border transition cursor-pointer ${
                      active
                        ? 'bg-indigo-500/20 border-indigo-500/50 text-indigo-200'
                        : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {repo}
                  </button>
                );
              })}
              {targetRepos
                .filter((r) => !projectRepoNames.includes(r))
                .map((repo) => (
                  <button
                    key={repo}
                    type="button"
                    onClick={() => toggleChip(targetRepos, setTargetRepos, repo)}
                    className="px-2.5 py-1 rounded-md text-[11px] font-mono border bg-indigo-500/20 border-indigo-500/50 text-indigo-200 cursor-pointer"
                  >
                    {repo} ×
                  </button>
                ))}
              <input
                value={customRepo}
                onChange={(e) => setCustomRepo(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addCustomRepo();
                  }
                }}
                placeholder="+ 输入仓库名回车"
                className="w-32 px-2 py-1 rounded-md bg-[#0b0e14] border border-[#232c3d] text-[11px] font-mono text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>
          </div>

          {/* Blocked By */}
          {selectableBlockers.length > 0 && (
            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1.5">
                前置依赖 (blocked_by)
              </label>
              <div className="max-h-28 overflow-y-auto flex flex-wrap gap-1.5 p-2 rounded-lg bg-[#0b0e14] border border-[#232c3d]">
                {selectableBlockers.map((t) => {
                  const selected = blockedBy.includes(t.key);
                  return (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => toggleChip(blockedBy, setBlockedBy, t.key)}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] border transition cursor-pointer ${
                        selected
                          ? 'bg-amber-500/20 border-amber-500/50 text-amber-200'
                          : 'bg-[#161c28] border-[#232c3d] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <span className="font-mono font-semibold">{t.key}</span>
                      <span className="max-w-[140px] truncate">{t.title}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-between pt-3 border-t border-[#232c3d]">
            <span className="text-[11px] text-slate-500">
              {status === 'ready' && autoDispatch
                ? '保存后将进入待派发队列，等待空闲 Agent 认领'
                : status === 'draft'
                  ? '保存为草稿，不会自动派发'
                  : '保存为待派发，但已关闭自动派发'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-slate-200 hover:bg-[#161c28] transition cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition cursor-pointer"
              >
                {submitting ? '创建中...' : '创建任务'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
