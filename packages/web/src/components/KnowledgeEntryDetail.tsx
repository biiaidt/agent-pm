import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Edit3,
  ExternalLink,
  Eye,
  History,
  Loader2,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import {
  defaultPriorityForKind,
  kindToDefaultCategory,
  type ContextBlockDTO,
  type ContextCategory,
  type ContextRevisionDTO,
  type KnowledgeKind,
  type KnowledgeStatus,
  type ProjectDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  KNOWLEDGE_KIND_META,
  REVISION_CHANGE_TYPE_LABELS,
} from '../knowledgeDiff';
import { buildTaskHref, isPlainLeftClick } from '../routing';
import {
  CONTEXT_CATEGORY_LABELS,
  formatRelativeTime,
  PRIORITY_META,
} from '../utils';
import { MarkdownRenderer } from './MarkdownRenderer';

interface KnowledgeEntryDetailProps {
  project: ProjectDTO;
  isAdmin: boolean;
  block: ContextBlockDTO | null;
  loadingBlock: boolean;
  isCreating: boolean;
  onSelectTask: (taskKey: string) => void;
  onSelectTag?: (tag: string) => void;
  onSelectSlug?: (slug: string) => void;
  onSaved: (saved: ContextBlockDTO) => void;
  onDeleted: (slug: string) => void;
  onCancelCreate: () => void;
  onMobileBack?: () => void;
}

const KNOWLEDGE_KINDS: KnowledgeKind[] = [
  'redline',
  'topology',
  'pitfall',
  'decision',
  'playbook',
  'glossary',
];

function splitCommaList(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function KnowledgeEntryDetail({
  project,
  isAdmin,
  block,
  loadingBlock,
  isCreating,
  onSelectTask,
  onSelectTag,
  onSelectSlug,
  onSaved,
  onDeleted,
  onCancelCreate,
  onMobileBack,
}: KnowledgeEntryDetailProps) {
  const [isEditing, setIsEditing] = useState<boolean>(isCreating && isAdmin);
  const [editorPreview, setEditorPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Form fields (admin create/edit only)
  const [slug, setSlug] = useState('');
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<KnowledgeKind>('playbook');
  const [priority, setPriority] = useState<number>(2);
  const [category, setCategory] = useState<ContextCategory>('other');
  const [status, setStatus] = useState<KnowledgeStatus>('active');
  const [oneLiner, setOneLiner] = useState('');
  const [summary, setSummary] = useState('');
  const [tags, setTags] = useState('');
  const [repos, setRepos] = useState('');
  const [modules, setModules] = useState('');
  const [capabilities, setCapabilities] = useState('');
  const [sourceTaskKeys, setSourceTaskKeys] = useState('');
  const [supersededBy, setSupersededBy] = useState('');
  const [content, setContent] = useState('');

  // Revisions state (collapsible bottom panel)
  const [revisions, setRevisions] = useState<ContextRevisionDTO[]>([]);
  const [loadingRevisions, setLoadingRevisions] = useState(false);
  const [revisionsExpanded, setRevisionsExpanded] = useState(false);
  const [previewRevisionId, setPreviewRevisionId] = useState<string | null>(null);

  // Sync form when switching to create mode or another block
  useEffect(() => {
    setMsg(null);
    setConfirmDelete(false);
    setEditorPreview(false);
    setRevisionsExpanded(false);
    setPreviewRevisionId(null);

    if (isCreating && isAdmin) {
      setIsEditing(true);
      setSlug('');
      setTitle('');
      setKind('playbook');
      setPriority(defaultPriorityForKind('playbook'));
      setCategory(kindToDefaultCategory('playbook'));
      setStatus('active');
      setOneLiner('');
      setSummary('');
      setTags('');
      setRepos('');
      setModules('');
      setCapabilities('');
      setSourceTaskKeys('');
      setSupersededBy('');
      setContent('');
      setRevisions([]);
      return;
    }

    setIsEditing(false);
    if (block) {
      setSlug(block.slug);
      setTitle(block.title);
      setKind(block.kind);
      setPriority(block.priority);
      setCategory(block.category);
      setStatus(block.status);
      setOneLiner(block.one_liner ?? '');
      setSummary(block.summary);
      setTags(block.tags.join(', '));
      setRepos(block.applies_to.repos.join(', '));
      setModules(block.applies_to.modules.join(', '));
      setCapabilities(block.applies_to.capabilities.join(', '));
      setSourceTaskKeys(block.source_task_keys.join(', '));
      setSupersededBy(block.superseded_by ?? '');
      setContent(block.content);
    } else {
      setRevisions([]);
    }
  }, [isCreating, isAdmin, block?.slug, block?.version]);

  // Load revision history whenever a real block is displayed
  useEffect(() => {
    if (isCreating || !block) {
      setRevisions([]);
      setLoadingRevisions(false);
      return;
    }
    let cancelled = false;
    setLoadingRevisions(true);
    api.knowledge
      .revisions(project.id, block.slug)
      .then((res) => {
        if (!cancelled) {
          setRevisions(res.revisions);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRevisions([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingRevisions(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, block?.slug, block?.version, isCreating]);

  function enterEditMode() {
    if (!isAdmin || !block) return;
    setSlug(block.slug);
    setTitle(block.title);
    setKind(block.kind);
    setPriority(block.priority);
    setCategory(block.category);
    setStatus(block.status);
    setOneLiner(block.one_liner ?? '');
    setSummary(block.summary);
    setTags(block.tags.join(', '));
    setRepos(block.applies_to.repos.join(', '));
    setModules(block.applies_to.modules.join(', '));
    setCapabilities(block.applies_to.capabilities.join(', '));
    setSourceTaskKeys(block.source_task_keys.join(', '));
    setSupersededBy(block.superseded_by ?? '');
    setContent(block.content);
    setEditorPreview(false);
    setMsg(null);
    setIsEditing(true);
  }

  function handleKindChange(nextKind: KnowledgeKind) {
    setKind(nextKind);
    if (isCreating) {
      setPriority(defaultPriorityForKind(nextKind));
      setCategory(kindToDefaultCategory(nextKind));
    }
  }

  async function handleSave() {
    if (!isAdmin) return;
    const cleanSlug = slug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(cleanSlug)) {
      setMsg({
        type: 'error',
        text: 'slug 需以小写字母/数字开头，仅含小写字母、数字、-、_',
      });
      return;
    }
    if (!title.trim() || !summary.trim() || !content.trim()) {
      setMsg({ type: 'error', text: '请填写标题、摘要和 Markdown 正文' });
      return;
    }

    setSaving(true);
    setMsg(null);
    try {
      const saved = await api.contexts.upsert(project.id, cleanSlug, {
        slug: cleanSlug,
        title: title.trim(),
        kind,
        priority,
        category,
        status,
        one_liner: oneLiner.trim() || undefined,
        summary: summary.trim(),
        content,
        tags: splitCommaList(tags),
        applies_to: {
          repos: splitCommaList(repos),
          modules: splitCommaList(modules),
          capabilities: splitCommaList(capabilities),
        },
        source_task_keys: splitCommaList(sourceTaskKeys).map((k) => k.toUpperCase()),
        superseded_by: status === 'deprecated' && supersededBy.trim() ? supersededBy.trim().toLowerCase() : null,
      });
      setIsEditing(false);
      setMsg({ type: 'success', text: `知识条目 ${saved.slug} (v${saved.version}) 已保存` });
      onSaved(saved);
    } catch (err) {
      setMsg({
        type: 'error',
        text: err instanceof ApiError ? err.message : '保存知识条目失败',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!isAdmin || !block) return;
    setDeleting(true);
    setMsg(null);
    try {
      await api.contexts.delete(project.id, block.slug);
      setConfirmDelete(false);
      onDeleted(block.slug);
    } catch (err) {
      setMsg({
        type: 'error',
        text: err instanceof ApiError ? err.message : '删除知识条目失败',
      });
    } finally {
      setDeleting(false);
    }
  }

  const previewRevision =
    revisions.find((r) => r.id === previewRevisionId) ?? null;

  if (loadingBlock) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center py-16 text-xs text-slate-400 gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-sky-400" />
        <span>加载知识正文...</span>
      </div>
    );
  }

  if (!isCreating && !block) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-center py-16 px-4">
        <BookOpen className="w-8 h-8 text-slate-600 mb-2.5" />
        <p className="text-xs text-slate-400">
          在左侧按 L0–L3 分层选择知识条目查看，或切换至待审提案队列
        </p>
      </div>
    );
  }

  // Strictly block editing mode for non-admin users (AC-1)
  if ((isCreating || isEditing) && isAdmin) {
    return (
      <div data-testid="kb-entry-editor" className="space-y-3.5 min-w-0 max-w-full">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#232c3d]">
          <div className="flex items-center gap-2 min-w-0">
            {onMobileBack && (
              <button
                type="button"
                data-testid="kb-mobile-back-btn"
                onClick={() => {
                  if (isCreating) onCancelCreate();
                  else setIsEditing(false);
                  onMobileBack();
                }}
                className="lg:hidden inline-flex items-center justify-center min-h-[44px] px-2.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-200 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4 mr-1" />
                返回
              </button>
            )}
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              {isCreating ? '新建知识条目' : `编辑 ${block?.slug}`}
            </h3>
          </div>

          <button
            type="button"
            onClick={() => {
              if (isCreating) onCancelCreate();
              else setIsEditing(false);
            }}
            className="min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
          >
            取消
          </button>
        </div>

        {msg && (
          <div
            className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-2 ${
              msg.type === 'success'
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                : 'bg-rose-500/12 border-rose-500/35 text-rose-200'
            }`}
          >
            {msg.type === 'success' ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{msg.text}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Slug (唯一标识)
            </label>
            <input
              data-testid="kb-editor-slug"
              disabled={!isCreating}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="如 api-auth-redline"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 disabled:opacity-60 focus:outline-none focus:border-sky-500/70"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              层级 / 类型 (kind)
            </label>
            <select
              data-testid="kb-editor-kind"
              value={kind}
              onChange={(e) => handleKindChange(e.target.value as KnowledgeKind)}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100"
            >
              {KNOWLEDGE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KNOWLEDGE_KIND_META[k].tierLabel} ({k})
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">优先级</label>
              <select
                data-testid="kb-editor-priority"
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
                className="w-full min-h-[44px] md:min-h-0 px-2 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100"
              >
                {[0, 1, 2, 3].map((p) => (
                  <option key={p} value={p}>
                    P{p}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">状态</label>
              <select
                data-testid="kb-editor-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as KnowledgeStatus)}
                className="w-full min-h-[44px] md:min-h-0 px-2 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100"
              >
                <option value="active">生效中</option>
                <option value="deprecated">已废弃</option>
              </select>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-[11px] text-slate-400 mb-1">标题</label>
            <input
              data-testid="kb-editor-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="知识条目标题"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">兼容分类</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as ContextCategory)}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100"
            >
              {(Object.keys(CONTEXT_CATEGORY_LABELS) as ContextCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {CONTEXT_CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              一句话速查 (one_liner, {oneLiner.length}/140)
            </label>
            <input
              data-testid="kb-editor-one-liner"
              maxLength={140}
              value={oneLiner}
              onChange={(e) => setOneLiner(e.target.value)}
              placeholder="140 字内提炼最核心事实/约束"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              摘要 (summary)
            </label>
            <input
              data-testid="kb-editor-summary"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="供 Agent 按需检索索引"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              标签（逗号分隔）
            </label>
            <input
              data-testid="kb-editor-tags"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="web, auth, sqlite"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              适用仓库（逗号分隔）
            </label>
            <input
              data-testid="kb-editor-repos"
              value={repos}
              onChange={(e) => setRepos(e.target.value)}
              placeholder={project.repos.map((r) => r.name).join(', ') || 'agent-pm'}
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              来源单号（逗号分隔）
            </label>
            <input
              data-testid="kb-editor-source-tasks"
              value={sourceTaskKeys}
              onChange={(e) => setSourceTaskKeys(e.target.value)}
              placeholder="APM-25, APM-26"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              适用模块（逗号分隔，可选）
            </label>
            <input
              value={modules}
              onChange={(e) => setModules(e.target.value)}
              placeholder="packages/web, packages/server"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              {status === 'deprecated'
                ? '替代条目 Slug（可选）'
                : '适用能力（逗号分隔，可选）'}
            </label>
            {status === 'deprecated' ? (
              <input
                value={supersededBy}
                onChange={(e) => setSupersededBy(e.target.value)}
                placeholder="new-replacement-slug"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
              />
            ) : (
              <input
                value={capabilities}
                onChange={(e) => setCapabilities(e.target.value)}
                placeholder="web, macos, node"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
              />
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="text-[11px] text-slate-400">Markdown 正文</label>
            <div className="inline-flex items-center p-0.5 rounded-lg bg-[#0b0e14] border border-[#232c3d]">
              <button
                type="button"
                onClick={() => setEditorPreview(false)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                  !editorPreview
                    ? 'bg-sky-500/18 text-sky-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Code2 className="w-3 h-3" />
                编辑
              </button>
              <button
                type="button"
                onClick={() => setEditorPreview(true)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                  editorPreview
                    ? 'bg-sky-500/18 text-sky-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Eye className="w-3 h-3" />
                预览
              </button>
            </div>
          </div>

          {editorPreview ? (
            <div className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] min-h-[240px]">
              <MarkdownRenderer content={content} emptyText="暂无正文内容" />
            </div>
          ) : (
            <textarea
              data-testid="kb-editor-content"
              rows={12}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="# 标题&#10;编写面向 Agent 与研发成员的精确事实、命令与红线约束..."
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 leading-relaxed focus:outline-none focus:border-sky-500/70 resize-y"
            />
          )}
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            data-testid="kb-editor-save-btn"
            disabled={saving}
            onClick={() => void handleSave()}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? '保存中...' : '保存知识条目'}
          </button>
        </div>
      </div>
    );
  }

  // Default Read-Only View (both admin and member default here!)
  if (!block) {
    return null;
  }
  const activeBlock = block;
  const kindMeta = KNOWLEDGE_KIND_META[activeBlock.kind];
  const prioMeta = PRIORITY_META[activeBlock.priority] ?? PRIORITY_META[2];

  return (
    <div data-testid="kb-entry-detail" className="space-y-4 min-w-0 max-w-full">
      {/* Top Action & Mobile Back Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#232c3d]">
        <div className="flex items-center gap-2 min-w-0">
          {onMobileBack && (
            <button
              type="button"
              data-testid="kb-mobile-back-btn"
              onClick={onMobileBack}
              className="lg:hidden inline-flex items-center justify-center min-h-[44px] px-2.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-4 h-4 mr-1" />
              返回列表
            </button>
          )}
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span
              className={`text-[11px] font-semibold px-2 py-0.5 rounded-md border ${kindMeta.bg} ${kindMeta.border} ${kindMeta.text}`}
            >
              {kindMeta.tierLabel}
            </span>
            <span
              className={`font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border ${prioMeta.bg} ${prioMeta.border} ${prioMeta.text}`}
            >
              {prioMeta.label}
            </span>
            <span className="font-mono text-xs text-sky-400 break-all">
              {activeBlock.slug}
            </span>
            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-400">
              v{activeBlock.version}
            </span>
            {activeBlock.status === 'deprecated' && (
              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-zinc-500/20 border border-zinc-500/40 text-zinc-300">
                已废弃
              </span>
            )}
          </div>
        </div>

        {isAdmin && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="kb-edit-entry-btn"
              onClick={enterEditMode}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5 text-sky-400" />
              编辑
            </button>
            {!confirmDelete ? (
              <button
                type="button"
                data-testid="kb-delete-entry-btn"
                onClick={() => setConfirmDelete(true)}
                className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-rose-400 hover:bg-rose-500/10 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除
              </button>
            ) : (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-500/12 border border-rose-500/35 text-xs">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void handleDelete()}
                  className="font-semibold text-rose-300 hover:underline cursor-pointer"
                >
                  {deleting ? '删除中...' : '确认删除'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  取消
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {msg && (
        <div
          className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-2 ${
            msg.type === 'success'
              ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
              : 'bg-rose-500/12 border-rose-500/35 text-rose-200'
          }`}
        >
          {msg.type === 'success' ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{msg.text}</span>
        </div>
      )}

      {/* Title & Metadata Bar */}
      <div className="space-y-2.5 min-w-0">
        <h2 className="text-base font-semibold text-slate-100 leading-snug break-words">
          {activeBlock.title}
        </h2>

        {(activeBlock.one_liner || activeBlock.summary) && (
          <p className="text-xs text-slate-300 leading-relaxed bg-[#0b0e14] border border-[#232c3d] rounded-lg px-3 py-2 break-words">
            {activeBlock.one_liner || activeBlock.summary}
          </p>
        )}

        {activeBlock.status === 'deprecated' && activeBlock.superseded_by && (
          <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 flex flex-wrap items-center gap-1.5">
            <span>该条目已废弃，推荐查阅替代条目：</span>
            {onSelectSlug ? (
              <button
                type="button"
                onClick={() => onSelectSlug(activeBlock.superseded_by!)}
                className="font-mono font-semibold text-sky-300 hover:underline cursor-pointer"
              >
                {activeBlock.superseded_by}
              </button>
            ) : (
              <span className="font-mono font-semibold text-sky-300">
                {activeBlock.superseded_by}
              </span>
            )}
          </div>
        )}

        <div
          data-testid="kb-entry-metadata-bar"
          className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[11px] text-slate-400"
        >
          <span className="inline-flex items-center gap-1">
            <Clock className="w-3 h-3 text-slate-500" />
            更新于 {formatRelativeTime(activeBlock.updated_at)}
          </span>
          <span>
            分类：{CONTEXT_CATEGORY_LABELS[activeBlock.category]}
          </span>
          {activeBlock.applies_to.repos.length > 0 && (
            <span className="inline-flex flex-wrap items-center gap-1">
              <span>适用仓：</span>
              {activeBlock.applies_to.repos.map((r) => (
                <span
                  key={r}
                  className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-sky-300"
                >
                  {r}
                </span>
              ))}
            </span>
          )}
          {activeBlock.applies_to.modules.length > 0 && (
            <span className="inline-flex flex-wrap items-center gap-1">
              <span>模块：</span>
              {activeBlock.applies_to.modules.map((m) => (
                <span
                  key={m}
                  className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-300"
                >
                  {m}
                </span>
              ))}
            </span>
          )}
        </div>

        {activeBlock.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {activeBlock.tags.map((t) =>
              onSelectTag ? (
                <button
                  key={t}
                  type="button"
                  onClick={() => onSelectTag(t)}
                  className="text-[11px] px-2 py-0.5 rounded-full bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d] text-slate-300 cursor-pointer"
                >
                  #{t}
                </button>
              ) : (
                <span
                  key={t}
                  className="text-[11px] px-2 py-0.5 rounded-full bg-[#0b0e14] border border-[#232c3d] text-slate-300"
                >
                  #{t}
                </span>
              ),
            )}
          </div>
        )}

        {/* Source Task Keys -> /tasks/:key (preserves middle-click / new-tab!) */}
        {activeBlock.source_task_keys.length > 0 && (
          <div
            data-testid="kb-source-task-keys"
            className="flex flex-wrap items-center gap-1.5 pt-0.5"
          >
            <span className="text-[11px] text-slate-400">来源单号：</span>
            {activeBlock.source_task_keys.map((key) => (
              <a
                key={key}
                href={buildTaskHref(key)}
                data-testid={`kb-source-task-link-${key}`}
                onClick={(e) => {
                  if (isPlainLeftClick(e)) {
                    e.preventDefault();
                    onSelectTask(key);
                  }
                }}
                className="inline-flex items-center gap-1 min-h-[44px] md:min-h-0 px-2.5 py-1 md:py-0.5 rounded-lg bg-sky-500/12 hover:bg-sky-500/20 border border-sky-500/35 font-mono text-[11px] font-semibold text-sky-300 cursor-pointer"
              >
                <ExternalLink className="w-3 h-3 shrink-0" />
                <span>{key}</span>
              </a>
            ))}
          </div>
        )}
      </div>

      {/* Rendered Markdown Body */}
      <div className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] min-w-0 max-w-full">
        <MarkdownRenderer
          content={activeBlock.content}
          title="知识正文"
          showToggle
          resetKey={`${activeBlock.slug}@v${activeBlock.version}`}
          emptyText="暂无正文内容"
        />
      </div>

      {/* Collapsible Revision History List (AC-2) */}
      <section
        data-testid="kb-revisions-section"
        className="rounded-xl bg-[#0b0e14] border border-[#232c3d] overflow-hidden min-w-0"
      >
        <button
          type="button"
          data-testid="kb-revisions-toggle"
          aria-expanded={revisionsExpanded}
          onClick={() => setRevisionsExpanded((v) => !v)}
          className="w-full min-h-[44px] px-4 py-2.5 flex items-center justify-between gap-2 text-xs font-semibold text-slate-200 hover:bg-[#161c28]/60 cursor-pointer"
        >
          <span className="inline-flex items-center gap-2">
            <History className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>
              历史版本 ({loadingRevisions ? '...' : revisions.length})
            </span>
          </span>
          {revisionsExpanded ? (
            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
          )}
        </button>

        {revisionsExpanded && (
          <div
            data-testid="kb-revisions-list"
            className="border-t border-[#232c3d] divide-y divide-[#232c3d]/70"
          >
            {loadingRevisions ? (
              <div className="py-6 flex justify-center text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin" />
              </div>
            ) : revisions.length === 0 ? (
              <div className="py-5 px-4 text-center text-xs text-slate-500">
                暂无历史版本记录
              </div>
            ) : (
              revisions.map((rev) => {
                const isSelected = previewRevisionId === rev.id;
                const changeLabel =
                  REVISION_CHANGE_TYPE_LABELS[rev.change_type] ?? rev.change_type;
                return (
                  <div key={rev.id} className="min-w-0">
                    <button
                      type="button"
                      data-testid={`kb-revision-item-v${rev.version}`}
                      onClick={() =>
                        setPreviewRevisionId((cur) => (cur === rev.id ? null : rev.id))
                      }
                      className={`w-full min-h-[44px] text-left px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 transition cursor-pointer ${
                        isSelected
                          ? 'bg-sky-500/12 text-sky-100'
                          : 'hover:bg-[#161c28]/60 text-slate-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-sky-300">
                          v{rev.version}
                        </span>
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-[#11161f] border border-[#232c3d] text-slate-300">
                          {changeLabel}
                        </span>
                        <span className="text-xs text-slate-200 truncate">
                          {rev.title}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-slate-400 shrink-0">
                        <span>{rev.actor_name}</span>
                        <span>{formatRelativeTime(rev.created_at)}</span>
                        <span className="text-sky-400">
                          {isSelected ? '收起预览' : '只读预览'}
                        </span>
                      </div>
                    </button>
                    {rev.change_note && (
                      <div className="px-4 pb-2 text-[11px] text-slate-400 break-words">
                        说明：{rev.change_note}
                      </div>
                    )}
                  </div>
                );
              })
            )}

            {previewRevision && (
              <div
                data-testid="kb-revision-preview"
                className="p-4 bg-[#11161f] border-t border-sky-500/30 space-y-3 min-w-0 max-w-full"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono font-semibold text-sky-300">
                      历史快照 v{previewRevision.version}
                    </span>
                    <span className="text-slate-400">
                      {previewRevision.title} · {previewRevision.actor_name}
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid="kb-revision-preview-close"
                    onClick={() => setPreviewRevisionId(null)}
                    className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
                    aria-label="关闭历史版本预览"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="p-3.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] min-w-0 max-w-full">
                  <MarkdownRenderer
                    content={previewRevision.content}
                    showToggle
                    resetKey={previewRevision.id}
                    emptyText="该历史版本正文为空"
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
