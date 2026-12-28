import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  Download,
  Edit3,
  Eye,
  FileCode2,
  FilePlus2,
  FileText,
  GitCompareArrows,
  History,
  Loader2,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  GLOBAL_SKILL_SLUG_RE,
  validateGlobalSkillFilePath,
  type GlobalSkillDetailDTO,
  type GlobalSkillDiffDTO,
  type GlobalSkillDiffLine,
  type GlobalSkillFileInput,
  type GlobalSkillSummaryDTO,
  type GlobalSkillVersionSummaryDTO,
} from '@agent-pm/shared';
import { api } from '../api';
import {
  buildGlobalSkillPullCommand,
  formatByteSize,
  formatGlobalSkillApiError,
  type FormattedSkillApiError,
} from '../globalSkillsClient';
import { copyToClipboard, formatDateTime, formatRelativeTime } from '../utils';
import { MarkdownRenderer } from './MarkdownRenderer';
import { GlobalSkillDeleteModal } from './GlobalSkillModals';

export interface GlobalSkillEditorDraft {
  slug: string;
  name: string;
  summary: string;
  tags: string[];
  changelog: string;
  files: GlobalSkillFileInput[];
}

interface GlobalSkillDetailProps {
  canWrite: boolean;
  skill: GlobalSkillDetailDTO | null;
  loadingSkill: boolean;
  isCreating: boolean;
  initialDraft: GlobalSkillEditorDraft | null;
  createSessionKey: number;
  onSelectTag?: (tag: string) => void;
  onOpenCommandModal: () => void;
  onSaved: (saved: GlobalSkillDetailDTO) => void;
  onStatusChanged: (updated: GlobalSkillSummaryDTO) => void;
  onDeleted: (slug: string) => void;
  onCancelCreate: () => void;
  onReloadCurrent: () => void;
  onMobileBack?: () => void;
}

type DetailTab = 'files' | 'versions';

const CHANGE_TYPE_LABELS: Record<string, string> = {
  create: '新建',
  update: '更新',
  rollback: '回滚',
};

const FILE_DIFF_STATUS_META: Record<
  'added' | 'modified' | 'removed' | 'unchanged',
  { label: string; cls: string }
> = {
  added: {
    label: '新增',
    cls: 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300',
  },
  modified: {
    label: '修改',
    cls: 'bg-amber-500/15 border-amber-500/35 text-amber-300',
  },
  removed: {
    label: '删除',
    cls: 'bg-rose-500/15 border-rose-500/35 text-rose-300',
  },
  unchanged: {
    label: '未变更',
    cls: 'bg-zinc-500/15 border-zinc-600/40 text-zinc-400',
  },
};

const METADATA_FIELD_LABELS: Record<string, string> = {
  name: '名称',
  summary: '摘要',
  tags: '标签',
  status: '状态',
};

const DEFAULT_NEW_SKILL_MD = `---
name: my-skill
description: 一句话说明该全局 Skill 的适用场景与核心能力
---

# My Skill

## 使用场景
- 描述何时加载与触发该 Skill

## 核心命令
\`\`\`bash
# 示例命令
\`\`\`
`;

function splitCommaTags(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function formatMetadataValue(val: unknown): string {
  if (Array.isArray(val)) {
    return val.length > 0 ? val.join(', ') : '（空）';
  }
  if (val === null || val === undefined || val === '') return '（空）';
  return String(val);
}

function renderSkillDiffLine(line: GlobalSkillDiffLine, key: string) {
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
        {line.old_line ?? ''}
      </span>
      <span
        className={`w-9 sm:w-10 shrink-0 select-none text-right pr-2 py-0.5 border-r border-[#232c3d]/60 tabular-nums ${gutterCls}`}
      >
        {line.new_line ?? ''}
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

export function GlobalSkillDetail({
  canWrite,
  skill,
  loadingSkill,
  isCreating,
  initialDraft,
  createSessionKey,
  onSelectTag,
  onOpenCommandModal,
  onSaved,
  onStatusChanged,
  onDeleted,
  onCancelCreate,
  onReloadCurrent,
  onMobileBack,
}: GlobalSkillDetailProps) {
  const [activeTab, setActiveTab] = useState<DetailTab>('files');
  const [isEditing, setIsEditing] = useState(false);
  const [loadingEditFiles, setLoadingEditFiles] = useState(false);
  const [saving, setSaving] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [apiError, setApiError] = useState<FormattedSkillApiError | null>(null);

  // Read-only on-demand file viewer state
  const [activeReadFilePath, setActiveReadFilePath] = useState<string>('SKILL.md');
  const [fileContentCache, setFileContentCache] = useState<Record<string, string>>({});
  const [loadingFilePath, setLoadingFilePath] = useState<string | null>(null);

  // Multi-file editor state
  const [draftSlug, setDraftSlug] = useState('');
  const [draftName, setDraftName] = useState('');
  const [draftSummary, setDraftSummary] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [draftChangelog, setDraftChangelog] = useState('');
  const [draftBaseVersion, setDraftBaseVersion] = useState<number>(0);
  const [draftFiles, setDraftFiles] = useState<GlobalSkillFileInput[]>([
    { path: 'SKILL.md', content: DEFAULT_NEW_SKILL_MD },
  ]);
  const [activeEditFilePath, setActiveEditFilePath] = useState('SKILL.md');
  const [editorPreview, setEditorPreview] = useState(false);
  const [newFilePathInput, setNewFilePathInput] = useState('');
  const [newFileError, setNewFileError] = useState<string | null>(null);

  // Version history & arbitrary two-version diff state
  const [versions, setVersions] = useState<GlobalSkillVersionSummaryDTO[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [diffFromVersion, setDiffFromVersion] = useState<number | null>(null);
  const [diffToVersion, setDiffToVersion] = useState<number | null>(null);
  const [diffData, setDiffData] = useState<GlobalSkillDiffDTO | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [confirmRollbackVer, setConfirmRollbackVer] = useState<number | null>(null);
  const [rollbackChangelog, setRollbackChangelog] = useState('');
  const [rollingBack, setRollingBack] = useState(false);

  // Initialize create mode only when explicitly triggered by createSessionKey
  useEffect(() => {
    if (!isCreating || !canWrite) return;
    setIsEditing(true);
    setActiveTab('files');
    setBannerMsg(null);
    setApiError(null);
    setEditorPreview(false);
    setNewFilePathInput('');
    setNewFileError(null);
    if (initialDraft) {
      setDraftSlug(initialDraft.slug);
      setDraftName(initialDraft.name);
      setDraftSummary(initialDraft.summary);
      setDraftTags(initialDraft.tags.join(', '));
      setDraftChangelog(initialDraft.changelog);
      setDraftBaseVersion(0);
      const filesCopy =
        initialDraft.files.length > 0
          ? initialDraft.files.map((f) => ({ ...f }))
          : [{ path: 'SKILL.md', content: DEFAULT_NEW_SKILL_MD }];
      setDraftFiles(filesCopy);
      setActiveEditFilePath(
        filesCopy.some((f) => f.path === 'SKILL.md')
          ? 'SKILL.md'
          : filesCopy[0].path,
      );
    } else {
      setDraftSlug('');
      setDraftName('');
      setDraftSummary('');
      setDraftTags('');
      setDraftChangelog('');
      setDraftBaseVersion(0);
      setDraftFiles([{ path: 'SKILL.md', content: DEFAULT_NEW_SKILL_MD }]);
      setActiveEditFilePath('SKILL.md');
    }
  }, [isCreating, canWrite, createSessionKey, initialDraft]);

  // Reset read view state when switching to a different skill slug (never when editing same skill!)
  useEffect(() => {
    if (isCreating) return;
    setIsEditing(false);
    setActiveTab('files');
    setActiveReadFilePath('SKILL.md');
    setBannerMsg(null);
    setApiError(null);
    setShowDeleteModal(false);
    setDeleteError(null);
    setVersions([]);
    setDiffData(null);
    setDiffFromVersion(null);
    setDiffToVersion(null);
    setConfirmRollbackVer(null);
  }, [skill?.slug, isCreating]);

  // Populate cache with SKILL.md (and any returned files) when skill detail updates
  useEffect(() => {
    if (!skill) return;
    setFileContentCache((prev) => {
      const next = { ...prev };
      next[`${skill.slug}@${skill.version}:SKILL.md`] = skill.skill_md;
      if (skill.files) {
        for (const f of skill.files) {
          next[`${skill.slug}@${skill.version}:${f.path}`] = f.content;
        }
      }
      return next;
    });
  }, [skill]);

  // Load versions lazily when switching to versions tab or after version changes while on versions tab
  const loadVersions = useCallback(async (slug: string) => {
    setLoadingVersions(true);
    try {
      const res = await api.globalSkills.listVersions(slug);
      setVersions(res.versions);
      if (res.versions.length >= 2) {
        const latest = res.versions[0].version;
        const prev = res.versions[1].version;
        setDiffFromVersion((cur) =>
          cur && res.versions.some((v) => v.version === cur) ? cur : prev,
        );
        setDiffToVersion((cur) =>
          cur && res.versions.some((v) => v.version === cur) ? cur : latest,
        );
      } else if (res.versions.length === 1) {
        setDiffFromVersion(res.versions[0].version);
        setDiffToVersion(res.versions[0].version);
        setDiffData(null);
      }
    } catch (err) {
      setApiError(formatGlobalSkillApiError(err, '加载版本历史失败'));
    } finally {
      setLoadingVersions(false);
    }
  }, []);

  useEffect(() => {
    if (!isCreating && !isEditing && activeTab === 'versions' && skill?.slug) {
      void loadVersions(skill.slug);
    }
  }, [activeTab, isCreating, isEditing, skill?.slug, skill?.version, loadVersions]);

  // Fetch diff whenever selected from/to versions change
  useEffect(() => {
    if (
      activeTab !== 'versions' ||
      !skill?.slug ||
      !diffFromVersion ||
      !diffToVersion ||
      diffFromVersion === diffToVersion
    ) {
      if (diffFromVersion && diffToVersion && diffFromVersion === diffToVersion) {
        setDiffData(null);
      }
      return;
    }

    const controller = new AbortController();
    setLoadingDiff(true);
    api.globalSkills
      .diff(skill.slug, diffFromVersion, diffToVersion, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setDiffData(res.diff);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setApiError(formatGlobalSkillApiError(err, '加载版本 Diff 失败'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingDiff(false);
        }
      });

    return () => controller.abort();
  }, [activeTab, skill?.slug, diffFromVersion, diffToVersion]);

  async function handleSelectReadFile(filePath: string) {
    if (!skill) return;
    setActiveReadFilePath(filePath);
    const cacheKey = `${skill.slug}@${skill.version}:${filePath}`;
    if (fileContentCache[cacheKey] !== undefined) return;

    setLoadingFilePath(filePath);
    try {
      const res = await api.globalSkills.get(skill.slug, {
        version: skill.version,
        file_paths: [filePath],
      });
      const hit = res.skill.files?.find((f) => f.path === filePath);
      setFileContentCache((prev) => ({
        ...prev,
        [cacheKey]: hit?.content ?? '',
      }));
    } catch (err) {
      setApiError(formatGlobalSkillApiError(err, `按需加载文件 ${filePath} 失败`));
    } finally {
      setLoadingFilePath(null);
    }
  }

  async function handleEnterEditMode() {
    if (!canWrite || !skill) return;
    setLoadingEditFiles(true);
    setApiError(null);
    setBannerMsg(null);
    try {
      const res = await api.globalSkills.get(skill.slug, { include_files: true });
      const full = res.skill;
      const loadedFiles: GlobalSkillFileInput[] =
        full.files && full.files.length > 0
          ? full.files.map((f) => ({ path: f.path, content: f.content }))
          : [{ path: 'SKILL.md', content: full.skill_md }];
      loadedFiles.sort((a, b) => {
        if (a.path === 'SKILL.md') return -1;
        if (b.path === 'SKILL.md') return 1;
        return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
      });
      setDraftSlug(full.slug);
      setDraftName(full.name);
      setDraftSummary(full.summary);
      setDraftTags(full.tags.join(', '));
      setDraftChangelog('');
      setDraftBaseVersion(full.version);
      setDraftFiles(loadedFiles);
      setActiveEditFilePath('SKILL.md');
      setEditorPreview(false);
      setNewFilePathInput('');
      setNewFileError(null);
      setIsEditing(true);
    } catch (err) {
      setApiError(formatGlobalSkillApiError(err, '加载 Skill 全部文件失败'));
    } finally {
      setLoadingEditFiles(false);
    }
  }

  function handleAddDraftFile() {
    const raw = newFilePathInput.trim();
    const check = validateGlobalSkillFilePath(raw);
    if (!check.ok || !check.normalized) {
      setNewFileError(check.reason ?? '文件路径格式非法');
      return;
    }
    const normalized = check.normalized;
    if (draftFiles.some((f) => f.path === normalized)) {
      setNewFileError(`文件 "${normalized}" 已存在`);
      return;
    }
    setNewFileError(null);
    setDraftFiles((prev) => [
      ...prev,
      {
        path: normalized,
        content: normalized.endsWith('.md') ? `# ${normalized}\n` : '',
      },
    ]);
    setActiveEditFilePath(normalized);
    setNewFilePathInput('');
    setEditorPreview(false);
  }

  function handleDeleteDraftFile(filePath: string) {
    if (filePath === 'SKILL.md') return;
    setDraftFiles((prev) => {
      const next = prev.filter((f) => f.path !== filePath);
      if (activeEditFilePath === filePath) {
        setActiveEditFilePath(next[0]?.path ?? 'SKILL.md');
      }
      return next;
    });
  }

  function handleUpdateDraftFileContent(filePath: string, nextContent: string) {
    setDraftFiles((prev) =>
      prev.map((f) => (f.path === filePath ? { ...f, content: nextContent } : f)),
    );
  }

  async function handleSaveSkill(force = false) {
    if (!canWrite) return;
    const cleanSlug = draftSlug.trim().toLowerCase();
    if (!GLOBAL_SKILL_SLUG_RE.test(cleanSlug)) {
      setApiError({
        kind: 'generic',
        title: 'Slug 格式无效',
        message: 'slug 需以小写字母/数字开头，长度 1-64，仅含小写字母、数字、.、_、-',
      });
      return;
    }
    const skillMdFile = draftFiles.find((f) => f.path === 'SKILL.md');
    if (!skillMdFile || !skillMdFile.content.trim()) {
      setApiError({
        kind: 'generic',
        title: '缺少 SKILL.md 正文',
        message: '根目录 SKILL.md 不能为空。',
      });
      return;
    }

    setSaving(true);
    setApiError(null);
    setBannerMsg(null);
    try {
      const parsedTags = splitCommaTags(draftTags);
      const payload = {
        name: draftName.trim() || undefined,
        summary: draftSummary.trim() || undefined,
        tags: parsedTags,
        changelog: draftChangelog.trim() || undefined,
        files: draftFiles,
        base_version: force ? undefined : draftBaseVersion,
        force: force || undefined,
      };
      const res = isCreating
        ? await api.globalSkills.create({ slug: cleanSlug, ...payload })
        : await api.globalSkills.upsert(cleanSlug, payload);

      setIsEditing(false);
      setBannerMsg({
        type: 'success',
        text: res.skipped
          ? `内容无变更，保持当前版本 v${res.skill.version}`
          : `全局 Skill ${res.skill.slug} (v${res.skill.version}) 已保存`,
      });
      onSaved(res.skill);
    } catch (err) {
      setApiError(formatGlobalSkillApiError(err, '保存全局 Skill 失败'));
    } finally {
      setSaving(false);
    }
  }

  async function handleRollback(targetVersion: number) {
    if (!canWrite || !skill) return;
    setRollingBack(true);
    setApiError(null);
    setBannerMsg(null);
    try {
      const res = await api.globalSkills.rollback(skill.slug, {
        target_version: targetVersion,
        base_version: skill.version,
        changelog: rollbackChangelog.trim() || `Rollback to v${targetVersion}`,
      });
      setConfirmRollbackVer(null);
      setRollbackChangelog('');
      setBannerMsg({
        type: 'success',
        text: `已将 ${skill.slug} 回滚至 v${res.restored_from_version}（发布为 v${res.skill.version}）`,
      });
      onSaved(res.skill);
      void loadVersions(skill.slug);
    } catch (err) {
      setApiError(formatGlobalSkillApiError(err, '回滚版本失败'));
    } finally {
      setRollingBack(false);
    }
  }

  async function handleToggleArchive() {
    if (!canWrite || !skill) return;
    setTogglingStatus(true);
    setApiError(null);
    setBannerMsg(null);
    try {
      const res =
        skill.status === 'archived'
          ? await api.globalSkills.restore(skill.slug)
          : await api.globalSkills.archive(skill.slug);
      setBannerMsg({
        type: 'success',
        text:
          res.skill.status === 'archived'
            ? `已归档 ${skill.slug}`
            : `已恢复 ${skill.slug} 为生效状态`,
      });
      onStatusChanged(res.skill);
    } catch (err) {
      setApiError(formatGlobalSkillApiError(err, '更新归档状态失败'));
    } finally {
      setTogglingStatus(false);
    }
  }

  async function handleConfirmDelete() {
    if (!canWrite || !skill) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.globalSkills.delete(skill.slug);
      setShowDeleteModal(false);
      onDeleted(skill.slug);
    } catch (err) {
      const formatted = formatGlobalSkillApiError(err, '彻底删除 Skill 失败');
      setDeleteError(formatted.message);
    } finally {
      setDeleting(false);
    }
  }

  async function handleCopyText(id: string, text: string) {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    }
  }

  const orderedManifest = useMemo(() => {
    if (!skill) return [];
    return [...skill.files_manifest].sort((a, b) => {
      if (a.path === 'SKILL.md') return -1;
      if (b.path === 'SKILL.md') return 1;
      return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
    });
  }, [skill]);

  const activeDraftFile =
    draftFiles.find((f) => f.path === activeEditFilePath) ?? draftFiles[0] ?? null;

  const renderApiErrorBanner = () => {
    if (!apiError) return null;
    return (
      <div
        data-testid="global-skill-api-error"
        data-error-kind={apiError.kind}
        className={`p-3 rounded-xl border text-xs space-y-2 ${
          apiError.kind === 'conflict'
            ? 'bg-amber-500/12 border-amber-500/40 text-amber-100'
            : 'bg-rose-500/12 border-rose-500/40 text-rose-100'
        }`}
      >
        <div className="flex items-start gap-2">
          {apiError.kind === 'secret' ? (
            <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          ) : apiError.kind === 'conflict' ? (
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          )}
          <div className="min-w-0 space-y-1">
            <div className="font-semibold">{apiError.title}</div>
            <div className="break-words opacity-95">{apiError.message}</div>
            {apiError.rules && apiError.rules.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {apiError.rules.map((r) => (
                  <span
                    key={r}
                    className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-400/40 text-rose-200"
                  >
                    {r}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
        {apiError.kind === 'conflict' && (isEditing || isCreating) && (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {!isCreating && (
              <button
                type="button"
                data-testid="conflict-reload-btn"
                onClick={() => {
                  setIsEditing(false);
                  setApiError(null);
                  onReloadCurrent();
                }}
                className="min-h-[44px] md:min-h-0 px-3 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-200 cursor-pointer"
              >
                重新加载远端最新
              </button>
            )}
            <button
              type="button"
              data-testid="conflict-force-save-btn"
              disabled={saving}
              onClick={() => void handleSaveSkill(true)}
              className="min-h-[44px] md:min-h-0 px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              强制覆盖保存 (force)
            </button>
          </div>
        )}
      </div>
    );
  };

  if (loadingSkill) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center py-16 text-xs text-slate-400 gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-sky-400" />
        <span>按需加载 Skill 详情...</span>
      </div>
    );
  }

  if (!isCreating && !skill) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-center py-16 px-4">
        <Sparkles className="w-8 h-8 text-slate-600 mb-2.5" />
        <p className="text-xs text-slate-400">
          在左侧选择一个全局 Skill 按需查看内容，或点击上方按钮上传/新建
        </p>
      </div>
    );
  }

  // --- Create / Edit Multi-File Editor (canWrite ONLY) ---
  if ((isCreating || isEditing) && canWrite) {
    const isActiveMarkdown = activeDraftFile?.path.toLowerCase().endsWith('.md') ?? false;
    return (
      <div data-testid="global-skill-editor" className="space-y-4 min-w-0 max-w-full">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#232c3d]">
          <div className="flex items-center gap-2 min-w-0">
            {onMobileBack && (
              <button
                type="button"
                data-testid="gs-mobile-back-btn"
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
              {isCreating
                ? '在线新建多文件全局 Skill'
                : `编辑 ${skill?.slug} (当前 v${draftBaseVersion})`}
            </h3>
          </div>

          <button
            type="button"
            data-testid="editor-cancel-btn"
            onClick={() => {
              setApiError(null);
              if (isCreating) onCancelCreate();
              else setIsEditing(false);
            }}
            className="min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
          >
            取消
          </button>
        </div>

        {renderApiErrorBanner()}

        {/* Metadata Inputs */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Slug (全局唯一标识) *
            </label>
            <input
              data-testid="gs-editor-slug"
              disabled={!isCreating}
              value={draftSlug}
              onChange={(e) => setDraftSlug(e.target.value)}
              placeholder="如 release-checklist"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 disabled:opacity-60 focus:outline-none focus:border-sky-500/70"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              显示名称 (name)
            </label>
            <input
              data-testid="gs-editor-name"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="如 Release Checklist"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-[11px] text-slate-400 mb-1">
              摘要 (summary，留空自动提取)
            </label>
            <input
              data-testid="gs-editor-summary"
              value={draftSummary}
              onChange={(e) => setDraftSummary(e.target.value)}
              placeholder="供列表索引展示的精简说明"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              标签（逗号分隔）
            </label>
            <input
              data-testid="gs-editor-tags"
              value={draftTags}
              onChange={(e) => setDraftTags(e.target.value)}
              placeholder="core, qa, cli"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
        </div>

        <div>
          <label className="block text-[11px] text-slate-400 mb-1">
            变更说明 (changelog)
          </label>
          <input
            data-testid="gs-editor-changelog"
            value={draftChangelog}
            onChange={(e) => setDraftChangelog(e.target.value)}
            placeholder={isCreating ? '首次创建' : '说明本次改动内容，便于版本历史追溯'}
            className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
          />
        </div>

        {/* Multi-File Tree + Content Editor */}
        <div className="rounded-xl border border-[#232c3d] bg-[#0b0e14] overflow-hidden min-w-0">
          <div className="p-3 border-b border-[#232c3d] space-y-2.5 bg-[#0e131b]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                文件树（共 {draftFiles.length} 个文件）
              </span>
              <div className="flex items-center gap-1.5 w-full sm:w-auto">
                <input
                  data-testid="editor-new-file-path-input"
                  value={newFilePathInput}
                  onChange={(e) => {
                    setNewFilePathInput(e.target.value);
                    if (newFileError) setNewFileError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddDraftFile();
                    }
                  }}
                  placeholder="新增附属文件，如 scripts/run.mjs"
                  className="flex-1 sm:w-56 min-h-[44px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                />
                <button
                  type="button"
                  data-testid="editor-add-file-btn"
                  onClick={handleAddDraftFile}
                  className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-sky-300 cursor-pointer shrink-0"
                >
                  <FilePlus2 className="w-3.5 h-3.5" />
                  新增文件
                </button>
              </div>
            </div>

            {newFileError && (
              <div className="text-[11px] text-rose-300 flex items-center gap-1">
                <AlertCircle className="w-3 h-3 shrink-0" />
                <span>{newFileError}</span>
              </div>
            )}

            <div
              data-testid="editor-file-tabs"
              className="flex flex-wrap items-center gap-1.5"
            >
              {draftFiles.map((f) => {
                const active = f.path === activeDraftFile?.path;
                return (
                  <div
                    key={f.path}
                    className={`inline-flex items-center rounded-lg border text-xs font-mono ${
                      active
                        ? 'bg-sky-500/18 border-sky-400/50 text-sky-100'
                        : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <button
                      type="button"
                      data-testid={`editor-file-tab-${f.path}`}
                      onClick={() => {
                        setActiveEditFilePath(f.path);
                        setEditorPreview(false);
                      }}
                      className="min-h-[38px] md:min-h-0 px-2.5 py-1 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {f.path.endsWith('.md') ? (
                        <FileText className="w-3 h-3 text-indigo-400 shrink-0" />
                      ) : (
                        <FileCode2 className="w-3 h-3 text-sky-400 shrink-0" />
                      )}
                      <span>{f.path}</span>
                    </button>
                    {f.path !== 'SKILL.md' && (
                      <button
                        type="button"
                        data-testid={`editor-delete-file-${f.path}`}
                        onClick={() => handleDeleteDraftFile(f.path)}
                        className="min-h-[38px] md:min-h-0 pr-2 pl-1 py-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                        title={`删除 ${f.path}`}
                        aria-label={`删除 ${f.path}`}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {activeDraftFile && (
            <div className="p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-slate-400">
                  正在编辑：{activeDraftFile.path}
                </span>
                {isActiveMarkdown && (
                  <div className="inline-flex items-center p-0.5 rounded-lg bg-[#11161f] border border-[#232c3d]">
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
                )}
              </div>

              {isActiveMarkdown && editorPreview ? (
                <div className="p-4 rounded-xl bg-[#11161f] border border-[#232c3d] min-h-[240px]">
                  <MarkdownRenderer
                    content={activeDraftFile.content}
                    emptyText="暂无正文内容"
                  />
                </div>
              ) : (
                <textarea
                  data-testid="gs-editor-file-content"
                  rows={14}
                  value={activeDraftFile.content}
                  onChange={(e) =>
                    handleUpdateDraftFileContent(activeDraftFile.path, e.target.value)
                  }
                  placeholder={
                    activeDraftFile.path === 'SKILL.md'
                      ? '# Skill 说明与用法...'
                      : '输入文本文件内容...'
                  }
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-100 leading-relaxed focus:outline-none focus:border-sky-500/70 resize-y"
                />
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            data-testid="gs-editor-save-btn"
            disabled={saving}
            onClick={() => void handleSaveSkill(false)}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition cursor-pointer"
          >
            {saving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            {saving ? '保存中...' : isCreating ? '发布全局 Skill' : '保存为新版本'}
          </button>
        </div>
      </div>
    );
  }

  // --- Read View (All Roles; Write Controls Admin/Orchestrator Only) ---
  if (!skill) return null;

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3200';
  const singleSkillPullCmd = buildGlobalSkillPullCommand({
    origin,
    scope: 'slug',
    slug: skill.slug,
  });

  const activeCacheKey = `${skill.slug}@${skill.version}:${activeReadFilePath}`;
  const activeFileContent =
    activeReadFilePath === 'SKILL.md'
      ? skill.skill_md
      : fileContentCache[activeCacheKey];
  const isReadFileMarkdown = activeReadFilePath.toLowerCase().endsWith('.md');

  return (
    <div data-testid="global-skill-detail" className="space-y-4 min-w-0 max-w-full">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#232c3d]">
        <div className="flex items-center gap-2 min-w-0">
          {onMobileBack && (
            <button
              type="button"
              data-testid="gs-mobile-back-btn"
              onClick={onMobileBack}
              className="lg:hidden inline-flex items-center justify-center min-h-[44px] px-2.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-4 h-4 mr-1" />
              返回列表
            </button>
          )}
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className="font-mono text-xs font-semibold text-sky-400 break-all">
              {skill.slug}
            </span>
            <span
              data-testid="detail-skill-version"
              className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-300"
            >
              v{skill.version}
            </span>
            {skill.status === 'archived' ? (
              <span
                data-testid="detail-skill-status-archived"
                className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-zinc-500/20 border border-zinc-500/40 text-zinc-300"
              >
                已归档
              </span>
            ) : (
              <span
                data-testid="detail-skill-status-active"
                className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300"
              >
                生效中
              </span>
            )}
            <span className="font-mono text-[10px] text-slate-500">
              {skill.file_count} 文件 · {formatByteSize(skill.total_bytes)}
            </span>
          </div>
        </div>

        {/* Right Action Buttons (RBAC-isolated) */}
        <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
          <button
            type="button"
            data-testid="detail-copy-pull-cmd-btn"
            onClick={() => void handleCopyText('detail-pull', singleSkillPullCmd)}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
            title="一键复制当前 Skill 的 0-Token 拉取命令"
          >
            {copiedId === 'detail-pull' ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                已复制命令
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-sky-400" />
                复制拉取命令
              </>
            )}
          </button>

          <a
            data-testid="detail-download-zip-btn"
            href={api.globalSkills.downloadUrl(skill.slug)}
            download={`${skill.slug}-v${skill.version}.zip`}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200"
          >
            <Download className="w-3.5 h-3.5 text-indigo-400" />
            下载 .zip
          </a>

          {canWrite && (
            <>
              <button
                type="button"
                data-testid="detail-edit-skill-btn"
                disabled={loadingEditFiles}
                onClick={() => void handleEnterEditMode()}
                className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
              >
                {loadingEditFiles ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                ) : (
                  <Edit3 className="w-3.5 h-3.5 text-sky-400" />
                )}
                编辑
              </button>

              <button
                type="button"
                data-testid={
                  skill.status === 'archived'
                    ? 'detail-restore-btn'
                    : 'detail-archive-btn'
                }
                disabled={togglingStatus}
                onClick={() => void handleToggleArchive()}
                className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
              >
                {skill.status === 'archived' ? (
                  <>
                    <ArchiveRestore className="w-3.5 h-3.5 text-emerald-400" />
                    恢复
                  </>
                ) : (
                  <>
                    <Archive className="w-3.5 h-3.5 text-amber-400" />
                    归档
                  </>
                )}
              </button>

              <button
                type="button"
                data-testid="detail-delete-skill-btn"
                onClick={() => {
                  setDeleteError(null);
                  setShowDeleteModal(true);
                }}
                className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-rose-400 hover:bg-rose-500/10 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除
              </button>
            </>
          )}
        </div>
      </div>

      {bannerMsg && (
        <div
          data-testid="global-skill-banner-msg"
          className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-2 ${
            bannerMsg.type === 'success'
              ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
              : 'bg-rose-500/12 border-rose-500/35 text-rose-200'
          }`}
        >
          {bannerMsg.type === 'success' ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{bannerMsg.text}</span>
        </div>
      )}

      {renderApiErrorBanner()}

      {/* Title, Summary & Metadata */}
      <div className="space-y-2.5 min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-100 leading-snug break-words">
            {skill.name}
          </h2>
          <button
            type="button"
            data-testid="detail-open-bootstrap-modal-btn"
            onClick={onOpenCommandModal}
            className="text-[11px] text-sky-400 hover:text-sky-300 hover:underline cursor-pointer shrink-0"
          >
            新机冷启动 / 按标签命令 →
          </button>
        </div>

        {skill.summary && (
          <p className="text-xs text-slate-300 leading-relaxed bg-[#0b0e14] border border-[#232c3d] rounded-lg px-3 py-2 break-words">
            {skill.summary}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1">
            <Clock className="w-3 h-3 text-slate-500" />
            更新于 {formatRelativeTime(skill.updated_at)}
          </span>
          <span>维护人：{skill.updated_by}</span>
          <span className="font-mono text-slate-500">
            SHA: {skill.bundle_sha256.slice(0, 10)}
          </span>
          {skill.changelog && (
            <span className="text-slate-300 truncate max-w-full">
              变更：{skill.changelog}
            </span>
          )}
        </div>

        {skill.tags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {skill.tags.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => onSelectTag?.(t)}
                className="px-2 py-0.5 rounded-full bg-[#0b0e14] border border-[#232c3d] text-[11px] text-slate-300 hover:border-sky-400/50 hover:text-sky-200 cursor-pointer"
              >
                #{t}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Sub-Tabs: Files & Content | Version History & Unified Diff */}
      <div className="flex items-center gap-1.5 border-b border-[#232c3d] pb-2">
        <button
          type="button"
          data-testid="detail-tab-files"
          aria-pressed={activeTab === 'files'}
          onClick={() => setActiveTab('files')}
          className={`min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
            activeTab === 'files'
              ? 'bg-sky-500/18 border-sky-400/50 text-sky-100'
              : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200 hover:bg-[#161c28]'
          }`}
        >
          <FileCode2 className="w-3.5 h-3.5" />
          文件与内容 ({skill.file_count})
        </button>

        <button
          type="button"
          data-testid="detail-tab-versions"
          aria-pressed={activeTab === 'versions'}
          onClick={() => setActiveTab('versions')}
          className={`min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
            activeTab === 'versions'
              ? 'bg-indigo-500/18 border-indigo-400/50 text-indigo-100'
              : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200 hover:bg-[#161c28]'
          }`}
        >
          <History className="w-3.5 h-3.5" />
          版本历史与 Diff (v{skill.version})
        </button>
      </div>

      {/* TAB 1: Multi-File Tree + Content Preview */}
      {activeTab === 'files' && (
        <div className="space-y-3 min-w-0 max-w-full">
          {/* File Tree Strip */}
          <div
            data-testid="detail-file-tree"
            className="flex flex-wrap items-center gap-1.5 p-2.5 rounded-xl bg-[#0b0e14] border border-[#232c3d]"
          >
            {orderedManifest.map((fileMeta) => {
              const active = activeReadFilePath === fileMeta.path;
              return (
                <button
                  key={fileMeta.path}
                  type="button"
                  data-testid={`detail-file-btn-${fileMeta.path}`}
                  aria-pressed={active}
                  onClick={() => void handleSelectReadFile(fileMeta.path)}
                  className={`min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 md:py-1 rounded-lg text-xs font-mono border transition cursor-pointer ${
                    active
                      ? 'bg-sky-500/18 border-sky-400/50 text-sky-100'
                      : 'bg-[#11161f] border-[#232c3d] text-slate-300 hover:bg-[#161c28]'
                  }`}
                >
                  {fileMeta.path.endsWith('.md') ? (
                    <FileText className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  ) : (
                    <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  )}
                  <span className="truncate max-w-[200px]">{fileMeta.path}</span>
                  <span className="text-[10px] text-slate-500">
                    {formatByteSize(fileMeta.size_bytes)}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Active File Content Viewer */}
          <div
            data-testid="detail-file-viewer"
            className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] min-w-0 max-w-full"
          >
            <div className="flex items-center justify-between gap-2 pb-2.5 mb-3 border-b border-[#232c3d]/70">
              <span className="font-mono text-xs text-sky-300 truncate">
                {activeReadFilePath}
              </span>
              {activeFileContent !== undefined && (
                <button
                  type="button"
                  data-testid="detail-copy-file-content-btn"
                  onClick={() => void handleCopyText('file-content', activeFileContent)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-[11px] text-slate-300 cursor-pointer shrink-0"
                >
                  {copiedId === 'file-content' ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      复制源码
                    </>
                  )}
                </button>
              )}
            </div>

            {loadingFilePath === activeReadFilePath ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                按需拉取文件内容...
              </div>
            ) : isReadFileMarkdown ? (
              <MarkdownRenderer
                content={activeFileContent ?? ''}
                showToggle
                resetKey={`${skill.slug}-${skill.version}-${activeReadFilePath}`}
                emptyText="文件内容为空"
              />
            ) : (
              <pre
                data-testid="detail-code-viewer"
                className="font-mono text-xs text-slate-200 leading-relaxed overflow-x-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] max-h-[560px] overflow-y-auto"
              >
                {activeFileContent ?? ''}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Version History + Arbitrary Two-Version Unified Diff + Rollback */}
      {activeTab === 'versions' && (
        <div data-testid="detail-versions-panel" className="space-y-4 min-w-0 max-w-full">
          {loadingVersions ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
              加载版本历史...
            </div>
          ) : (
            <>
              {/* Arbitrary Two-Version Diff Comparison Box */}
              {versions.length >= 2 && (
                <div
                  data-testid="version-diff-section"
                  className="space-y-3 p-3.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] min-w-0"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                      <GitCompareArrows className="w-4 h-4 text-sky-400 shrink-0" />
                      <span>版本行级对比 (Unified Diff)</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        data-testid="diff-from-select"
                        aria-label="基准版本"
                        value={diffFromVersion ?? ''}
                        onChange={(e) => setDiffFromVersion(Number(e.target.value))}
                        className="min-h-[44px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-100"
                      >
                        {versions.map((v) => (
                          <option key={v.version} value={v.version}>
                            From v{v.version}
                          </option>
                        ))}
                      </select>
                      <ArrowRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <select
                        data-testid="diff-to-select"
                        aria-label="目标版本"
                        value={diffToVersion ?? ''}
                        onChange={(e) => setDiffToVersion(Number(e.target.value))}
                        className="min-h-[44px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-100"
                      >
                        {versions.map((v) => (
                          <option key={v.version} value={v.version}>
                            To v{v.version}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {diffFromVersion === diffToVersion ? (
                    <div className="py-4 text-center text-xs text-slate-500">
                      请选择两个不同的版本进行行级对比。
                    </div>
                  ) : loadingDiff ? (
                    <div className="py-6 flex items-center justify-center gap-2 text-xs text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                      计算行级 Diff...
                    </div>
                  ) : diffData ? (
                    <div data-testid="skill-unified-diff" className="space-y-3 min-w-0">
                      {/* Summary stats */}
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums">
                        <span className="text-slate-400">
                          v{diffData.from_version} → v{diffData.to_version}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                          +{diffData.summary.lines_added}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-rose-300">
                          -{diffData.summary.lines_removed}
                        </span>
                        <span className="text-slate-500">
                          新增 {diffData.summary.files_added} · 修改 {diffData.summary.files_modified} · 删除 {diffData.summary.files_removed}
                        </span>
                      </div>

                      {/* Metadata changes pills (same style as KnowledgeDiffViewer) */}
                      {diffData.metadata_changes.length > 0 && (
                        <div className="p-2.5 rounded-xl bg-[#11161f] border border-amber-500/30 space-y-1.5">
                          <div className="text-[11px] font-semibold text-amber-300">
                            元数据变更（{diffData.metadata_changes.length} 项）
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {diffData.metadata_changes.map((mc) => (
                              <span
                                key={mc.field}
                                className="inline-flex flex-wrap items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/12 border border-amber-400/35 text-[11px] text-amber-100"
                              >
                                <span className="font-semibold">
                                  {METADATA_FIELD_LABELS[mc.field] ?? mc.field}:
                                </span>
                                <span className="line-through text-rose-300/90 break-all">
                                  {formatMetadataValue(mc.before)}
                                </span>
                                <ArrowRight className="w-3 h-3 text-slate-400" />
                                <span className="text-emerald-300 font-medium break-all">
                                  {formatMetadataValue(mc.after)}
                                </span>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {!diffData.has_changes ? (
                        <div className="py-4 text-center text-xs text-slate-400">
                          两个版本内容与元数据完全一致。
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {diffData.files
                            .filter((fd) => fd.status !== 'unchanged')
                            .map((fd) => {
                              const badge = FILE_DIFF_STATUS_META[fd.status];
                              return (
                                <div
                                  key={fd.path}
                                  data-testid={`skill-diff-file-${fd.path}`}
                                  className="rounded-xl border border-[#232c3d] bg-[#0b0e14] overflow-hidden min-w-0"
                                >
                                  <div className="px-3 py-2 bg-[#11161f] border-b border-[#232c3d] flex flex-wrap items-center justify-between gap-2 text-xs">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span
                                        className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${badge.cls}`}
                                      >
                                        {badge.label}
                                      </span>
                                      <span className="font-mono text-sky-300 truncate">
                                        {fd.path}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
                                      <span className="text-emerald-300">
                                        +{fd.added_lines}
                                      </span>
                                      <span className="text-rose-300">
                                        -{fd.removed_lines}
                                      </span>
                                    </div>
                                  </div>

                                  <div className="overflow-x-auto max-w-full">
                                    {fd.hunks.map((hunk, hIdx) => (
                                      <div key={`${fd.path}-h${hIdx}`} className="min-w-0">
                                        <div className="px-3 py-1 bg-[#161c28]/85 border-y border-[#232c3d]/70 font-mono text-[11px] text-sky-300/85 select-none">
                                          {hunk.header}
                                        </div>
                                        <div>
                                          {hunk.lines.map((ln, lIdx) =>
                                            renderSkillDiffLine(
                                              ln,
                                              `${fd.path}-h${hIdx}-l${lIdx}`,
                                            ),
                                          )}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              );
                            })}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              )}

              {/* Version History Timeline List */}
              <div className="rounded-xl border border-[#232c3d] bg-[#0b0e14] divide-y divide-[#232c3d]/70">
                {versions.map((ver) => {
                  const isCurrent = ver.version === skill.version;
                  const confirming = confirmRollbackVer === ver.version;
                  return (
                    <div
                      key={ver.id}
                      data-testid={`skill-version-row-v${ver.version}`}
                      className="p-3.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="font-mono text-xs font-semibold text-sky-300">
                            v{ver.version}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-slate-300">
                            {CHANGE_TYPE_LABELS[ver.change_type] ?? ver.change_type}
                          </span>
                          {isCurrent && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
                              当前版本
                            </span>
                          )}
                          <span className="font-mono text-[10px] text-slate-500">
                            {ver.file_count} 文件 · {ver.bundle_sha256.slice(0, 8)}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {versions.length >= 2 && !isCurrent && (
                            <button
                              type="button"
                              onClick={() => {
                                setDiffFromVersion(ver.version);
                                setDiffToVersion(skill.version);
                              }}
                              className="min-h-[38px] md:min-h-0 px-2 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-[11px] text-sky-300 cursor-pointer"
                            >
                              与当前对比
                            </button>
                          )}

                          {canWrite && !isCurrent && !confirming && (
                            <button
                              type="button"
                              data-testid={`rollback-version-btn-v${ver.version}`}
                              onClick={() => {
                                setConfirmRollbackVer(ver.version);
                                setRollbackChangelog(`Rollback to v${ver.version}`);
                              }}
                              className="min-h-[38px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-[11px] font-medium text-amber-200 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              一键回滚
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="text-xs text-slate-300 break-words">
                        {ver.changelog || '（无变更说明）'}
                      </div>

                      <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span>{ver.updated_by}</span>
                        <span>{formatDateTime(ver.created_at)}</span>
                      </div>

                      {canWrite && confirming && (
                        <div
                          data-testid={`rollback-confirm-box-v${ver.version}`}
                          className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/35 flex flex-wrap items-center gap-2"
                        >
                          <input
                            data-testid="rollback-changelog-input"
                            value={rollbackChangelog}
                            onChange={(e) => setRollbackChangelog(e.target.value)}
                            placeholder={`回滚至 v${ver.version} 原因说明`}
                            className="flex-1 min-w-[160px] min-h-[44px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                          />
                          <button
                            type="button"
                            data-testid={`rollback-confirm-submit-v${ver.version}`}
                            disabled={rollingBack}
                            onClick={() => void handleRollback(ver.version)}
                            className="min-h-[44px] md:min-h-0 px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
                          >
                            {rollingBack ? '回滚中...' : `确认回滚到 v${ver.version}`}
                          </button>
                          <button
                            type="button"
                            disabled={rollingBack}
                            onClick={() => setConfirmRollbackVer(null)}
                            className="min-h-[44px] md:min-h-0 px-2.5 py-1 rounded-lg text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                          >
                            取消
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {/* Delete Secondary Confirmation Modal */}
      {canWrite && (
        <GlobalSkillDeleteModal
          skill={showDeleteModal ? skill : null}
          deleting={deleting}
          error={deleteError}
          onCancel={() => {
            if (!deleting) setShowDeleteModal(false);
          }}
          onConfirm={() => void handleConfirmDelete()}
        />
      )}
    </div>
  );
}
