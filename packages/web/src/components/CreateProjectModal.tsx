import { useState, type FormEvent } from 'react';
import { X, Plus, Trash2, AlertCircle, FolderPlus } from 'lucide-react';
import type { ProjectDTO } from '@agent-pm/shared';
import { api, ApiError } from '../api';

interface CreateProjectModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (project: ProjectDTO) => void;
}

export function CreateProjectModal({
  open,
  onClose,
  onCreated,
}: CreateProjectModalProps) {
  const [id, setId] = useState('');
  const [keyPrefix, setKeyPrefix] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [maxConcurrency, setMaxConcurrency] = useState(1);
  const [defaultLeaseMinutes, setDefaultLeaseMinutes] = useState(30);
  const [maxRetries, setMaxRetries] = useState(2);
  const [redlines, setRedlines] = useState<string[]>([]);
  const [redlineDraft, setRedlineDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  function reset() {
    setId('');
    setKeyPrefix('');
    setName('');
    setDescription('');
    setMaxConcurrency(1);
    setDefaultLeaseMinutes(30);
    setMaxRetries(2);
    setRedlines([]);
    setRedlineDraft('');
    setError(null);
  }

  function addRedline() {
    const trimmed = redlineDraft.trim();
    if (!trimmed) return;
    setRedlines((prev) => [...prev, trimmed]);
    setRedlineDraft('');
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanId = id.trim().toLowerCase();
    const cleanPrefix = keyPrefix.trim().toUpperCase();
    const cleanName = name.trim();

    if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(cleanId)) {
      setError('项目 ID 需为小写字母/数字/连字符，长度 2-49，如 scenevoca');
      return;
    }
    if (!/^[A-Z][A-Z0-9]{1,5}$/.test(cleanPrefix)) {
      setError('任务前缀需为大写字母开头、仅含大写字母和数字，长度 2-6，如 SV');
      return;
    }
    if (!cleanName) {
      setError('请填写项目名称');
      return;
    }

    const finalRedlines = redlineDraft.trim()
      ? [...redlines, redlineDraft.trim()]
      : redlines;

    setSubmitting(true);
    setError(null);
    try {
      const created = await api.projects.create({
        id: cleanId,
        key_prefix: cleanPrefix,
        name: cleanName,
        description: description.trim(),
        max_concurrency: maxConcurrency,
        default_lease_minutes: defaultLeaseMinutes,
        max_retries: maxRetries,
        redlines: finalRedlines,
        repos: [],
      });
      reset();
      onCreated(created);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建项目失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg bg-[#11161f] border border-[#232c3d] rounded-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#232c3d]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center">
              <FolderPlus className="w-4 h-4 text-sky-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">新建项目</h2>
              <p className="text-[11px] text-slate-400">配置任务前缀、并发上限与全局红线</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                项目 ID <span className="text-red-400">*</span>
              </label>
              <input
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder="例如 scenevoca"
                className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                任务 Key 前缀 <span className="text-red-400">*</span>
              </label>
              <input
                value={keyPrefix}
                onChange={(e) => setKeyPrefix(e.target.value.toUpperCase())}
                placeholder="例如 SV"
                maxLength={6}
                className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm font-mono uppercase text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              项目名称 <span className="text-red-400">*</span>
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如 SceneVoca"
              className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              简介
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="描述项目目标与涉及端..."
              className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70 resize-none"
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                最大并发
              </label>
              <input
                type="number"
                min={1}
                max={16}
                value={maxConcurrency}
                onChange={(e) => setMaxConcurrency(Number(e.target.value) || 1)}
                className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm font-mono tabular-nums text-slate-100 focus:outline-none focus:border-sky-500/70"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                默认租约 (分钟)
              </label>
              <input
                type="number"
                min={5}
                max={240}
                value={defaultLeaseMinutes}
                onChange={(e) => setDefaultLeaseMinutes(Number(e.target.value) || 30)}
                className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm font-mono tabular-nums text-slate-100 focus:outline-none focus:border-sky-500/70"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                最大重试次数
              </label>
              <input
                type="number"
                min={0}
                max={10}
                value={maxRetries}
                onChange={(e) => setMaxRetries(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm font-mono tabular-nums text-slate-100 focus:outline-none focus:border-sky-500/70"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              初始红线约束 (Redlines)
            </label>
            <div className="flex gap-2 mb-2">
              <input
                value={redlineDraft}
                onChange={(e) => setRedlineDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addRedline();
                  }
                }}
                placeholder="例如：禁止修改现有测试断言以凑通过"
                className="flex-1 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
              <button
                type="button"
                onClick={addRedline}
                className="px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#232c3d] text-xs text-slate-200 flex items-center gap-1 transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                添加
              </button>
            </div>
            {redlines.length > 0 && (
              <ul className="space-y-1.5">
                {redlines.map((line, idx) => (
                  <li
                    key={idx}
                    className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-300"
                  >
                    <span className="truncate">{line}</span>
                    <button
                      type="button"
                      onClick={() => setRedlines((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-slate-500 hover:text-red-400 transition cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {error && (
            <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#232c3d]">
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
              {submitting ? '创建中...' : '创建项目'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
