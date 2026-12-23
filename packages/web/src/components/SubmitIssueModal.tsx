import { useState, useEffect, useRef, type FormEvent, type ChangeEvent } from 'react';
import {
  X,
  Upload,
  Paperclip,
  Trash2,
  AlertCircle,
  Image as ImageIcon,
  FileText,
  Inbox,
  UserCheck,
} from 'lucide-react';
import type {
  ProjectDTO,
  SubmissionAttachmentDTO,
  SubmissionCategory,
  SubmissionDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { formatBytes, SUBMISSION_CATEGORY_META } from '../utils';

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const ACCEPTED_FILE_TYPES =
  '.png,.jpg,.jpeg,.webp,.gif,.bmp,.log,.txt,.md,.json,.csv,.xml,.yaml,.yml,.har,.crash,.ips,.trace';

interface SubmitIssueModalProps {
  open: boolean;
  projects: ProjectDTO[];
  defaultProjectId: string | null;
  currentUserName: string;
  editingSubmission?: SubmissionDTO | null;
  onClose: () => void;
  onSaved: (submission: SubmissionDTO) => void;
}

interface PendingFile {
  id: string;
  file: File;
  previewUrl: string | null;
}

export function SubmitIssueModal({
  open,
  projects,
  defaultProjectId,
  currentUserName,
  editingSubmission = null,
  onClose,
  onSaved,
}: SubmitIssueModalProps) {
  const isEditing = Boolean(editingSubmission);
  const [projectId, setProjectId] = useState(defaultProjectId ?? projects[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<SubmissionCategory>('bug');
  const [description, setDescription] = useState('');
  const [pendingFiles, setPendingFiles] = useState<PendingFile[]>([]);
  const [existingAttachments, setExistingAttachments] = useState<SubmissionAttachmentDTO[]>([]);
  const [removingAttachmentId, setRemovingAttachmentId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    if (editingSubmission) {
      setProjectId(editingSubmission.project_id);
      setTitle(editingSubmission.title);
      setCategory(editingSubmission.category);
      setDescription(editingSubmission.description);
      setExistingAttachments(editingSubmission.attachments);
    } else {
      setProjectId(defaultProjectId ?? projects[0]?.id ?? '');
      setTitle('');
      setCategory('bug');
      setDescription('');
      setExistingAttachments([]);
    }
    setPendingFiles([]);
    setError(null);
  }, [open, editingSubmission, defaultProjectId, projects]);

  useEffect(() => {
    return () => {
      for (const pf of pendingFiles) {
        if (pf.previewUrl) URL.revokeObjectURL(pf.previewUrl);
      }
    };
  }, [pendingFiles]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setError(null);

    const added: PendingFile[] = [];
    for (const file of Array.from(files)) {
      if (file.size === 0) {
        setError(`文件「${file.name}」为空文件，已跳过`);
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setError(`文件「${file.name}」超过单文件 10MB 上限 (${formatBytes(file.size)})`);
        continue;
      }
      const isImage = file.type.startsWith('image/');
      added.push({
        id: `${file.name}-${file.size}-${Date.now()}-${Math.random()}`,
        file,
        previewUrl: isImage ? URL.createObjectURL(file) : null,
      });
    }

    if (added.length > 0) {
      setPendingFiles((prev) => [...prev, ...added]);
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  function removePendingFile(id: string) {
    setPendingFiles((prev) => {
      const target = prev.find((f) => f.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((f) => f.id !== id);
    });
  }

  async function handleRemoveExistingAttachment(attId: string) {
    if (!editingSubmission) return;
    setRemovingAttachmentId(attId);
    setError(null);
    try {
      await api.submissions.deleteAttachment(editingSubmission.id, attId);
      setExistingAttachments((prev) => prev.filter((a) => a.id !== attId));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除附件失败');
    } finally {
      setRemovingAttachmentId(null);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!projectId) {
      setError('请选择目标项目');
      return;
    }
    if (!cleanTitle) {
      setError('请填写问题标题');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      let saved: SubmissionDTO;
      if (editingSubmission) {
        saved = await api.submissions.update(editingSubmission.id, {
          title: cleanTitle,
          category,
          description: description.trim(),
        });
      } else {
        saved = await api.submissions.create(projectId, {
          title: cleanTitle,
          category,
          description: description.trim(),
        });
      }

      // Upload selected attachments sequentially so any 413/415/422 error is clearly surfaced
      if (pendingFiles.length > 0) {
        const uploaded: SubmissionAttachmentDTO[] = [];
        for (const pf of pendingFiles) {
          const res = await api.submissions.uploadAttachment(saved.id, pf.file);
          uploaded.push(res.attachment);
        }
        saved = await api.submissions.get(saved.id);
      } else if (editingSubmission) {
        saved = await api.submissions.get(saved.id);
      }

      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : isEditing ? '更新问题失败' : '提交问题失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isEditing ? '编辑问题反馈' : '提交问题'}
        className="w-full max-w-2xl bg-[#11161f] border border-[#232c3d] rounded-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#232c3d]">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex items-center gap-1 font-mono text-xs px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35">
              <Inbox className="w-3 h-3" />
              收件箱
            </span>
            <h2 className="text-sm font-semibold text-slate-100">
              {isEditing ? '编辑问题反馈' : '提交问题 / 需求反馈'}
            </h2>
            {!isEditing && (
              <span className="text-[11px] text-slate-500 hidden sm:inline">
                快捷键{' '}
                <kbd className="px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] font-mono text-[10px]">
                  N
                </kbd>
              </span>
            )}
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
          {/* Project & Category */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="submission-project"
                className="block text-[11px] font-medium text-slate-400 mb-1"
              >
                目标项目
              </label>
              <select
                id="submission-project"
                disabled={isEditing}
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70 disabled:opacity-60"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.key_prefix})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="submission-category"
                className="block text-[11px] font-medium text-slate-400 mb-1"
              >
                建议类型
              </label>
              <select
                id="submission-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as SubmissionCategory)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
              >
                {(Object.keys(SUBMISSION_CATEGORY_META) as SubmissionCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {SUBMISSION_CATEGORY_META[cat].label} ({cat})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Title */}
          <div>
            <label
              htmlFor="submission-title"
              className="block text-[11px] font-medium text-slate-400 mb-1"
            >
              标题
            </label>
            <input
              id="submission-title"
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="简明描述问题现象、需求想法或咨询事项..."
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm font-medium text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70 focus:ring-2 focus:ring-sky-500/15"
            />
          </div>

          {/* Description */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label
                htmlFor="submission-description"
                className="text-[11px] font-medium text-slate-400"
              >
                详细描述（支持 Markdown）
              </label>
              <span className="text-[10px] text-slate-500">
                请勿在正文或日志中粘贴明文密钥 / Token
              </span>
            </div>
            <textarea
              id="submission-description"
              rows={5}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="补充复现步骤、环境版本、期望行为、报错日志片段等..."
              className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70 leading-relaxed font-mono"
            />
          </div>

          {/* Attachments */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-medium text-slate-400 flex items-center gap-1.5">
                <Paperclip className="w-3.5 h-3.5 text-sky-400" />
                附件 / 截图上传（图片及常见日志，单文件上限 10MB）
              </label>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-[11px] text-sky-300 transition cursor-pointer"
              >
                <Upload className="w-3 h-3" />
                选择文件
              </button>
              <input
                ref={fileInputRef}
                data-testid="submission-file-input"
                type="file"
                multiple
                accept={ACCEPTED_FILE_TYPES}
                onChange={handleFileChange}
                className="hidden"
              />
            </div>

            {existingAttachments.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10px] text-slate-500">已上传附件：</div>
                {existingAttachments.map((att) => (
                  <div
                    key={att.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {att.mime_type.startsWith('image/') ? (
                        <ImageIcon className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                      ) : (
                        <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                      <span className="truncate text-slate-200 font-mono text-[11px]">
                        {att.filename}
                      </span>
                      <span className="text-[10px] text-slate-500 shrink-0">
                        {formatBytes(att.size_bytes)}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={removingAttachmentId === att.id}
                      onClick={() => handleRemoveExistingAttachment(att.id)}
                      className="p-1 text-slate-500 hover:text-red-400 transition cursor-pointer"
                      title="删除附件"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {pendingFiles.length > 0 && (
              <div className="space-y-1.5">
                {pendingFiles.map((pf) => (
                  <div
                    key={pf.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0b0e14] border border-sky-500/30 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {pf.previewUrl ? (
                        <img
                          src={pf.previewUrl}
                          alt={pf.file.name}
                          className="w-8 h-8 rounded object-cover border border-[#232c3d] shrink-0"
                        />
                      ) : (
                        <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="truncate text-slate-200 font-mono text-[11px]">
                          {pf.file.name}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {formatBytes(pf.file.size)} · 待上传
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removePendingFile(pf.id)}
                      className="p-1 text-slate-500 hover:text-red-400 transition cursor-pointer"
                      title="移除"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Submitter Binding Hint */}
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#0b0e14]/70 border border-[#232c3d] text-[11px] text-slate-400">
            <UserCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>
              提交人由服务端自动绑定为{' '}
              <strong className="text-slate-200 font-medium">{currentUserName}</strong>
              ；提交后状态为「等待审核」，由拥有项目权限的 AI 分拣拆解后正式入库。
            </span>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300"
            >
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
              {submitting
                ? isEditing
                  ? '保存中...'
                  : '提交中...'
                : isEditing
                  ? '保存修改'
                  : '提交问题'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
