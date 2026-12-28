import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Check,
  Copy,
  Download,
  FileCode2,
  FolderUp,
  Loader2,
  ShieldAlert,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  GLOBAL_SKILL_SLUG_RE,
  type GlobalSkillDetailDTO,
  type GlobalSkillFileInput,
  type GlobalSkillSummaryDTO,
} from '@agent-pm/shared';
import { api } from '../api';
import {
  buildGlobalSkillBootstrapCommand,
  buildGlobalSkillPullCommand,
  extractZipTextFiles,
  formatByteSize,
  formatGlobalSkillApiError,
  normalizeImportedBundle,
  type FormattedSkillApiError,
  type GlobalSkillCommandScope,
  type ImportedFileRaw,
  type SkippedImportFile,
} from '../globalSkillsClient';
import { copyToClipboard } from '../utils';

// --- 1. Pull / New-Machine Bootstrap Command Modal (AC-4) ---

interface GlobalSkillCommandModalProps {
  open: boolean;
  onClose: () => void;
  selectedSkill: GlobalSkillSummaryDTO | null;
  knownTags: string[];
  activeTagFilter?: string;
}

export function GlobalSkillCommandModal({
  open,
  onClose,
  selectedSkill,
  knownTags,
  activeTagFilter,
}: GlobalSkillCommandModalProps) {
  const [scope, setScope] = useState<GlobalSkillCommandScope>(() =>
    activeTagFilter ? 'tag' : selectedSkill ? 'slug' : 'all',
  );
  const [tag, setTag] = useState(() => activeTagFilter || knownTags[0] || '');
  const [targetDir, setTargetDir] = useState('~/.gemini/skills');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!open) return null;

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3200';

  const effectiveScope: GlobalSkillCommandScope =
    scope === 'slug' && !selectedSkill ? 'all' : scope;

  const cmdOptions = {
    origin,
    scope: effectiveScope,
    slug: selectedSkill?.slug,
    tag: tag.trim() || knownTags[0] || '',
    targetDir,
  };

  const pullCmd = buildGlobalSkillPullCommand(cmdOptions);
  const bootstrapCmd = buildGlobalSkillBootstrapCommand(cmdOptions);

  async function handleCopy(id: string, text: string) {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    }
  }

  return (
    <div
      data-testid="global-skills-command-modal"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto bg-[#11161f] border border-[#2d394f] rounded-2xl shadow-2xl shadow-black/60 p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#232c3d]">
          <div className="flex items-center gap-2 min-w-0">
            <Terminal className="w-4 h-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              拉取命令与新机器冷启动初始化
            </h3>
          </div>
          <button
            type="button"
            data-testid="global-skills-command-modal-close"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scope & Target Directory Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-slate-400">
              拉取范围
            </label>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                data-testid="cmd-scope-all"
                onClick={() => setScope('all')}
                className={`min-h-[44px] md:min-h-0 px-2.5 py-1.5 md:py-1 rounded-lg text-xs border cursor-pointer ${
                  effectiveScope === 'all'
                    ? 'bg-sky-500/18 border-sky-400/50 text-sky-100 font-medium'
                    : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                全部生效 Skill
              </button>
              {selectedSkill && (
                <button
                  type="button"
                  data-testid="cmd-scope-slug"
                  onClick={() => setScope('slug')}
                  className={`min-h-[44px] md:min-h-0 px-2.5 py-1.5 md:py-1 rounded-lg text-xs border cursor-pointer ${
                    effectiveScope === 'slug'
                      ? 'bg-sky-500/18 border-sky-400/50 text-sky-100 font-medium'
                      : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  当前 Skill ({selectedSkill.slug})
                </button>
              )}
              <button
                type="button"
                data-testid="cmd-scope-tag"
                onClick={() => setScope('tag')}
                className={`min-h-[44px] md:min-h-0 px-2.5 py-1.5 md:py-1 rounded-lg text-xs border cursor-pointer ${
                  effectiveScope === 'tag'
                    ? 'bg-sky-500/18 border-sky-400/50 text-sky-100 font-medium'
                    : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                按标签
              </button>
            </div>
            {effectiveScope === 'tag' && (
              <div className="pt-1">
                {knownTags.length > 0 ? (
                  <select
                    data-testid="cmd-tag-select"
                    value={tag}
                    onChange={(e) => setTag(e.target.value)}
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                  >
                    {knownTags.map((t) => (
                      <option key={t} value={t}>
                        #{t}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    data-testid="cmd-tag-input"
                    value={tag}
                    onChange={(e) => setTag(e.target.value)}
                    placeholder="输入标签，如 core"
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                  />
                )}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-slate-400">
              目标安装目录
            </label>
            <input
              data-testid="cmd-target-dir-input"
              value={targetDir}
              onChange={(e) => setTargetDir(e.target.value)}
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setTargetDir('~/.gemini/skills')}
                className="px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-[10px] font-mono text-slate-400 hover:text-sky-300 cursor-pointer"
              >
                ~/.gemini/skills
              </button>
              <button
                type="button"
                onClick={() => setTargetDir('./.agents/skills')}
                className="px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-[10px] font-mono text-slate-400 hover:text-sky-300 cursor-pointer"
              >
                ./.agents/skills
              </button>
            </div>
          </div>
        </div>

        {/* Command 1: 0-Token Incremental CLI Pull */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-200">
              1. 已有环境增量拉取（0-Token CLI，按 SHA-256 跳过未变更）
            </span>
            <button
              type="button"
              data-testid="copy-pull-cli-cmd-btn"
              onClick={() => void handleCopy('pull', pullCmd)}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 md:py-1 rounded-lg bg-sky-500/18 hover:bg-sky-500/28 border border-sky-400/45 text-xs font-medium text-sky-200 cursor-pointer shrink-0"
            >
              {copiedId === 'pull' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  已复制
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  一键复制
                </>
              )}
            </button>
          </div>
          <pre
            data-testid="pull-cli-cmd-preview"
            className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-[11px] font-mono text-slate-200 overflow-x-auto whitespace-pre-wrap break-all"
          >
            {pullCmd}
          </pre>
        </div>

        {/* Command 2: New Machine Cold-Start Bootstrap */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-200">
              2. 新机器冷启动初始化（零依赖 bootstrap.mjs）
            </span>
            <button
              type="button"
              data-testid="copy-bootstrap-cmd-btn"
              onClick={() => void handleCopy('bootstrap', bootstrapCmd)}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 md:py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer shrink-0"
            >
              {copiedId === 'bootstrap' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  已复制
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  一键复制
                </>
              )}
            </button>
          </div>
          <pre
            data-testid="bootstrap-cmd-preview"
            className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-[11px] font-mono text-slate-200 overflow-x-auto whitespace-pre-wrap break-all"
          >
            {bootstrapCmd}
          </pre>
          <p className="text-[11px] text-slate-500">
            安全提示：命令不含任何真实密钥，请将{' '}
            <code className="font-mono text-slate-300">&lt;YOUR_AGENT_PM_TOKEN&gt;</code>{' '}
            替换为 Worker / Member 只读 API Token 或设置环境变量{' '}
            <code className="font-mono text-slate-300">AGENT_PM_TOKEN</code>。
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#232c3d]">
          {selectedSkill ? (
            <a
              data-testid="cmd-modal-download-zip-link"
              href={api.globalSkills.downloadUrl(selectedSkill.slug)}
              download={`${selectedSkill.slug}-v${selectedSkill.version}.zip`}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-200"
            >
              <Download className="w-3.5 h-3.5 text-sky-400" />
              下载 {selectedSkill.slug} (.zip)
            </a>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] md:min-h-0 px-4 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
}

// --- 2. Upload / Import Modal (Folder / .zip / Drag-and-Drop SKILL.md) (AC-3) ---

interface GlobalSkillUploadModalProps {
  open: boolean;
  onClose: () => void;
  existingSkills: readonly GlobalSkillSummaryDTO[];
  onUploaded: (skill: GlobalSkillDetailDTO) => void;
  onLoadIntoEditor: (draft: {
    slug: string;
    name: string;
    summary: string;
    tags: string[];
    changelog: string;
    files: GlobalSkillFileInput[];
  }) => void;
}

interface WebkitFileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (cb: (file: File) => void, errCb?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      cb: (entries: WebkitFileSystemEntryLike[]) => void,
      errCb?: (err: unknown) => void,
    ) => void;
  };
}

async function readDroppedEntry(
  entry: WebkitFileSystemEntryLike,
  prefix: string,
): Promise<ImportedFileRaw[]> {
  const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => {
      entry.file!(resolve, reject);
    });
    const buf = new Uint8Array(await file.arrayBuffer());
    return [{ relativePath: rel, bytes: buf }];
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    const allChildren: WebkitFileSystemEntryLike[] = [];
    for (;;) {
      const batch = await new Promise<WebkitFileSystemEntryLike[]>(
        (resolve, reject) => {
          reader.readEntries(resolve, reject);
        },
      );
      if (batch.length === 0) break;
      allChildren.push(...batch);
    }
    const nested: ImportedFileRaw[] = [];
    for (const child of allChildren) {
      nested.push(...(await readDroppedEntry(child, rel)));
    }
    return nested;
  }
  return [];
}

function splitCommaTags(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function GlobalSkillUploadModal({
  open,
  onClose,
  existingSkills,
  onUploaded,
  onLoadIntoEditor,
}: GlobalSkillUploadModalProps) {
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dragging, setDragging] = useState(false);

  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [summary, setSummary] = useState('');
  const [tags, setTags] = useState('');
  const [changelog, setChangelog] = useState('');
  const [files, setFiles] = useState<GlobalSkillFileInput[]>([]);
  const [skipped, setSkipped] = useState<SkippedImportFile[]>([]);
  const [totalBytes, setTotalBytes] = useState(0);
  const [forceOverwrite, setForceOverwrite] = useState(false);
  const [error, setError] = useState<FormattedSkillApiError | null>(null);

  // Reset only when modal opens freshly (never reset while open during background polls!)
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setParsing(false);
      setSubmitting(false);
      setDragging(false);
      setSlug('');
      setName('');
      setSummary('');
      setTags('');
      setChangelog('');
      setFiles([]);
      setSkipped([]);
      setTotalBytes(0);
      setForceOverwrite(false);
      setError(null);
    }
    wasOpenRef.current = open;
  }, [open]);

  if (!open) return null;

  const matchedExisting = existingSkills.find(
    (s) => s.slug === slug.trim().toLowerCase(),
  );
  const hasSkillMd = files.some((f) => f.path === 'SKILL.md' && f.content.trim().length > 0);

  function applyBundleResult(bundle: {
    suggestedSlug: string | null;
    suggestedName: string | null;
    suggestedSummary: string | null;
    files: GlobalSkillFileInput[];
    skipped: SkippedImportFile[];
    totalBytes: number;
  }) {
    setFiles(bundle.files);
    setSkipped(bundle.skipped);
    setTotalBytes(bundle.totalBytes);
    setError(null);
    setForceOverwrite(false);
    if (bundle.suggestedSlug && !slug.trim()) {
      setSlug(bundle.suggestedSlug);
    }
    if (bundle.suggestedName && !name.trim()) {
      setName(bundle.suggestedName);
    }
    if (bundle.suggestedSummary && !summary.trim()) {
      setSummary(bundle.suggestedSummary);
    }
    if (!bundle.files.some((f) => f.path === 'SKILL.md')) {
      setError({
        kind: 'generic',
        title: '缺少 SKILL.md',
        message: '解析后的文件包中未找到根目录 SKILL.md，请确认所选目录/压缩包结构或拖拽 SKILL.md。',
      });
    }
  }

  async function handleZipFile(file: File) {
    setParsing(true);
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      const extracted = await extractZipTextFiles(buf, file.name);
      applyBundleResult(extracted);
    } catch (err) {
      setError({
        kind: 'generic',
        title: '解析 .zip 失败',
        message: err instanceof Error ? err.message : '无法解析 .zip 压缩包',
      });
    } finally {
      setParsing(false);
    }
  }

  async function handleFileList(fileList: FileList | File[]) {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;

    // Single .zip file dropped or picked -> unzip automatically
    if (arr.length === 1 && arr[0].name.toLowerCase().endsWith('.zip')) {
      await handleZipFile(arr[0]);
      return;
    }

    setParsing(true);
    setError(null);
    try {
      const rawEntries: ImportedFileRaw[] = [];
      for (const f of arr) {
        const rel =
          (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
        const bytes = new Uint8Array(await f.arrayBuffer());
        rawEntries.push({ relativePath: rel, bytes });
      }
      const normalized = normalizeImportedBundle(rawEntries);
      applyBundleResult(normalized);
    } catch (err) {
      setError({
        kind: 'generic',
        title: '读取文件失败',
        message: err instanceof Error ? err.message : '读取本地文件失败',
      });
    } finally {
      setParsing(false);
    }
  }

  async function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);

    const items = e.dataTransfer?.items;
    if (items && items.length > 0) {
      const entries: WebkitFileSystemEntryLike[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i] as DataTransferItem & {
          webkitGetAsEntry?: () => WebkitFileSystemEntryLike | null;
        };
        const entry = item.webkitGetAsEntry?.();
        if (entry) entries.push(entry);
      }

      if (entries.length > 0 && entries.some((ent) => ent.isDirectory)) {
        setParsing(true);
        setError(null);
        try {
          const rawEntries: ImportedFileRaw[] = [];
          for (const ent of entries) {
            rawEntries.push(...(await readDroppedEntry(ent, '')));
          }
          applyBundleResult(normalizeImportedBundle(rawEntries));
        } catch (err) {
          setError({
            kind: 'generic',
            title: '读取拖拽目录失败',
            message: err instanceof Error ? err.message : '无法读取拖拽目录',
          });
        } finally {
          setParsing(false);
        }
        return;
      }
    }

    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      await handleFileList(e.dataTransfer.files);
    }
  }

  function handleFolderInputChange(e: ChangeEvent<HTMLInputElement>) {
    if (e.target.files && e.target.files.length > 0) {
      void handleFileList(e.target.files);
    }
    e.target.value = '';
  }

  function handleZipInputChange(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (f) {
      void handleZipFile(f);
    }
    e.target.value = '';
  }

  function handleFilesInputChange(e: ChangeEvent<HTMLInputElement>) {
    if (e.target.files && e.target.files.length > 0) {
      void handleFileList(e.target.files);
    }
    e.target.value = '';
  }

  async function handleSubmitUpload(useForce = forceOverwrite) {
    const cleanSlug = slug.trim().toLowerCase();
    if (!GLOBAL_SKILL_SLUG_RE.test(cleanSlug)) {
      setError({
        kind: 'generic',
        title: 'Slug 格式无效',
        message: 'slug 需以小写字母/数字开头，长度 1-64，仅含小写字母、数字、.、_、-',
      });
      return;
    }
    if (!hasSkillMd) {
      setError({
        kind: 'generic',
        title: '缺少 SKILL.md',
        message: '请先导入包含非空根目录 SKILL.md 的目录、.zip 压缩包或文件。',
      });
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const parsedTags = splitCommaTags(tags);
      const payload = {
        name: name.trim() || undefined,
        summary: summary.trim() || undefined,
        tags: parsedTags.length > 0 ? parsedTags : undefined,
        changelog: changelog.trim() || undefined,
        files,
        ...(matchedExisting
          ? {
              base_version: useForce ? undefined : matchedExisting.version,
              force: useForce || undefined,
            }
          : {
              base_version: useForce ? undefined : 0,
              force: useForce || undefined,
            }),
      };

      const res = matchedExisting
        ? await api.globalSkills.upsert(cleanSlug, payload)
        : await api.globalSkills.create({ slug: cleanSlug, ...payload });

      onUploaded(res.skill);
      onClose();
    } catch (err) {
      setError(formatGlobalSkillApiError(err, '上传 Skill 失败'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      data-testid="global-skills-upload-modal"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto bg-[#11161f] border border-[#2d394f] rounded-2xl shadow-2xl shadow-black/60 p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#232c3d]">
          <div className="flex items-center gap-2 min-w-0">
            <Upload className="w-4 h-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              上传 / 导入全局 Skill
            </h3>
          </div>
          <button
            type="button"
            data-testid="global-skills-upload-modal-close"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Hidden Inputs */}
        <input
          ref={folderInputRef}
          data-testid="upload-folder-input"
          type="file"
          multiple
          webkitdirectory=""
          onChange={handleFolderInputChange}
          className="hidden"
        />
        <input
          ref={zipInputRef}
          data-testid="upload-zip-input"
          type="file"
          accept=".zip,application/zip"
          onChange={handleZipInputChange}
          className="hidden"
        />
        <input
          ref={fileInputRef}
          data-testid="upload-files-input"
          type="file"
          multiple
          accept=".md,.txt,.mjs,.js,.ts,.json,.yaml,.yml,.sh,.py,.ps1,.toml,.ini"
          onChange={handleFilesInputChange}
          className="hidden"
        />

        {/* Drop Zone + 3 Import Triggers */}
        <div
          data-testid="upload-drop-zone"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => void handleDrop(e)}
          className={`p-4 rounded-xl border border-dashed transition text-center space-y-3 ${
            dragging
              ? 'bg-sky-500/12 border-sky-400 text-sky-100'
              : 'bg-[#0b0e14] border-[#2d394f] text-slate-300'
          }`}
        >
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-200">
              拖拽本地 Skill 目录、.zip 压缩包或 SKILL.md 到此处
            </p>
            <p className="text-[11px] text-slate-500">
              前端自动过滤 .git / node_modules / .DS_Store / 二进制文件与 .env 敏感文件
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              data-testid="upload-pick-folder-btn"
              onClick={() => folderInputRef.current?.click()}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
            >
              <FolderUp className="w-3.5 h-3.5 text-sky-400" />
              导入本地目录
            </button>
            <button
              type="button"
              data-testid="upload-pick-zip-btn"
              onClick={() => zipInputRef.current?.click()}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5 text-indigo-400" />
              导入 .zip 压缩包
            </button>
            <button
              type="button"
              data-testid="upload-pick-files-btn"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
            >
              <FileCode2 className="w-3.5 h-3.5 text-emerald-400" />
              选择 SKILL.md / 文件
            </button>
          </div>
          {parsing && (
            <div className="inline-flex items-center gap-1.5 text-xs text-sky-300">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              正在解析文件包...
            </div>
          )}
        </div>

        {/* Error Display (including 409 Conflict & 422 Secret Block) */}
        {error && (
          <div
            data-testid="upload-modal-error"
            className={`p-3 rounded-xl border text-xs space-y-2 ${
              error.kind === 'conflict'
                ? 'bg-amber-500/12 border-amber-500/40 text-amber-100'
                : 'bg-rose-500/12 border-rose-500/40 text-rose-100'
            }`}
          >
            <div className="flex items-start gap-2">
              {error.kind === 'secret' ? (
                <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              ) : error.kind === 'conflict' ? (
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 space-y-1">
                <div className="font-semibold">{error.title}</div>
                <div className="break-words opacity-90">{error.message}</div>
                {error.rules && error.rules.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {error.rules.map((r) => (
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
            {error.kind === 'conflict' && (
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  data-testid="upload-force-overwrite-btn"
                  disabled={submitting}
                  onClick={() => void handleSubmitUpload(true)}
                  className="min-h-[44px] md:min-h-0 px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  强制覆盖远端版本 (force)
                </button>
              </div>
            )}
          </div>
        )}

        {/* Metadata Form */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Slug (全局唯一标识) *
            </label>
            <input
              data-testid="upload-slug-input"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="如 verify-this"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
            {matchedExisting && (
              <p className="text-[10px] text-amber-300 mt-1">
                已存在同名 Skill（当前 v{matchedExisting.version}），提交将发布为新版本 v
                {matchedExisting.version + 1}。
              </p>
            )}
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              显示名称（可选，默认取 SKILL.md frontmatter）
            </label>
            <input
              data-testid="upload-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="如 Verify This"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              标签（逗号分隔，可选）
            </label>
            <input
              data-testid="upload-tags-input"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="core, qa, cli"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              变更说明 (changelog，可选)
            </label>
            <input
              data-testid="upload-changelog-input"
              value={changelog}
              onChange={(e) => setChangelog(e.target.value)}
              placeholder="如 首次导入或更新脚本"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
            />
          </div>
        </div>

        <div>
          <label className="block text-[11px] text-slate-400 mb-1">
            摘要（可选，留空自动从 SKILL.md 提取）
          </label>
          <input
            data-testid="upload-summary-input"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="一句话说明该 Skill 的用途与触发条件"
            className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
          />
        </div>

        {/* Parsed File Preview */}
        {files.length > 0 && (
          <div
            data-testid="upload-parsed-files"
            className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-2"
          >
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-slate-200">
                已解析 {files.length} 个文本文件（{formatByteSize(totalBytes)}）
              </span>
              <span className={hasSkillMd ? 'text-emerald-300' : 'text-rose-300'}>
                {hasSkillMd ? '已包含 SKILL.md' : '缺少 SKILL.md'}
              </span>
            </div>
            <div className="max-h-36 overflow-y-auto divide-y divide-[#232c3d]/60">
              {files.map((f) => (
                <div
                  key={f.path}
                  className="py-1 flex items-center justify-between gap-2 text-[11px] font-mono"
                >
                  <span className="text-sky-300 truncate">{f.path}</span>
                  <span className="text-slate-500 shrink-0">
                    {formatByteSize(new TextEncoder().encode(f.content).byteLength)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {skipped.length > 0 && (
          <div
            data-testid="upload-skipped-files"
            className="p-3 rounded-xl bg-[#0b0e14] border border-amber-500/25 space-y-1.5"
          >
            <div className="text-[11px] font-semibold text-amber-300">
              已自动过滤 {skipped.length} 项文件
            </div>
            <div className="max-h-24 overflow-y-auto space-y-0.5 text-[11px]">
              {skipped.slice(0, 20).map((s, idx) => (
                <div key={`${s.path}-${idx}`} className="flex items-center justify-between gap-2">
                  <span className="font-mono text-slate-400 truncate">{s.path}</span>
                  <span className="text-slate-500 shrink-0">{s.reason}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#232c3d]">
          <button
            type="button"
            disabled={files.length === 0 || submitting}
            onClick={() => {
              onLoadIntoEditor({
                slug: slug.trim().toLowerCase(),
                name: name.trim(),
                summary: summary.trim(),
                tags: splitCommaTags(tags),
                changelog: changelog.trim(),
                files,
              });
              onClose();
            }}
            className="min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] disabled:opacity-50 border border-[#232c3d] text-xs text-slate-200 cursor-pointer"
          >
            载入编辑器继续修改
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              data-testid="upload-submit-btn"
              disabled={submitting || parsing || files.length === 0 || !hasSkillMd}
              onClick={() => void handleSubmitUpload(false)}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5" />
              )}
              {submitting ? '上传中...' : matchedExisting ? '发布新版本' : '确认上传'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// --- 3. Hard Delete Secondary Confirmation Modal (AC-3) ---

interface GlobalSkillDeleteModalProps {
  skill: GlobalSkillSummaryDTO | null;
  deleting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export function GlobalSkillDeleteModal({
  skill,
  deleting,
  error,
  onCancel,
  onConfirm,
}: GlobalSkillDeleteModalProps) {
  const [confirmSlug, setConfirmSlug] = useState('');

  useEffect(() => {
    setConfirmSlug('');
  }, [skill?.slug]);

  if (!skill) return null;

  const canConfirm = confirmSlug.trim().toLowerCase() === skill.slug.toLowerCase();

  return (
    <div
      data-testid="global-skill-delete-modal"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-md bg-[#11161f] border border-rose-500/40 rounded-2xl shadow-2xl shadow-black/60 p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-rose-500/15 border border-rose-500/35 flex items-center justify-center shrink-0">
            <Trash2 className="w-4 h-4 text-rose-400" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-100">
              彻底删除全局 Skill
            </h3>
            <p className="text-xs text-slate-400 mt-1 leading-relaxed">
              此操作将永久删除{' '}
              <code className="font-mono text-rose-300">{skill.slug}</code>{' '}
              及其全部历史版本（v1–v{skill.version}），且不可恢复。如仅需停用，建议使用「归档」。
            </p>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-[11px] text-slate-400">
            请输入 <code className="font-mono text-slate-200">{skill.slug}</code> 以确认彻底删除
          </label>
          <input
            data-testid="delete-skill-confirm-input"
            value={confirmSlug}
            onChange={(e) => setConfirmSlug(e.target.value)}
            placeholder={skill.slug}
            className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 focus:outline-none focus:border-rose-500/70"
          />
        </div>

        {error && (
          <div className="px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/35 text-xs text-rose-200 flex items-center gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            data-testid="delete-skill-cancel-btn"
            disabled={deleting}
            onClick={onCancel}
            className="min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="delete-skill-confirm-btn"
            disabled={deleting || !canConfirm}
            onClick={onConfirm}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 disabled:opacity-45 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {deleting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Trash2 className="w-3.5 h-3.5" />
            )}
            {deleting ? '删除中...' : '确认彻底删除'}
          </button>
        </div>
      </div>
    </div>
  );
}
