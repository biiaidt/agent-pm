import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eye,
  File,
  FileArchive,
  FileCode2,
  FileText,
  Film,
  Image as ImageIcon,
  ImageOff,
  Loader2,
  Package,
} from 'lucide-react';
import type { ArtifactContentResponse, HumanStage } from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  formatArtifactLinesPreview,
  type GroupedHumanArtifacts,
  type ResolvedHumanArtifact,
} from '../humanArtifacts';
import { copyToClipboard, formatBytes } from '../utils';
import type { LightboxImageItem } from './ImageLightbox';

interface HumanArtifactListProps {
  grouped: GroupedHumanArtifacts;
  stage: HumanStage;
  isRevoked: boolean;
  onOpenImageGallery: (items: LightboxImageItem[], activeIndex: number) => void;
}

interface TextPreviewState {
  expanded: boolean;
  loading: boolean;
  error: string | null;
  page: number;
  data: ArtifactContentResponse | null;
}

function BinaryIcon({ art }: { art: ResolvedHumanArtifact }) {
  const lower = art.filename.toLowerCase();
  if (/\.(apk|aab|ipa|exe|msi|dmg|pkg)$/.test(lower)) {
    return <Package className="w-4 h-4 text-amber-300 shrink-0" />;
  }
  if (/\.(zip|tar|gz|tgz|7z|rar)$/.test(lower)) {
    return <FileArchive className="w-4 h-4 text-violet-300 shrink-0" />;
  }
  if (art.mime_type.startsWith('video/') || /\.(mp4|webm|mov|mkv)$/.test(lower)) {
    return <Film className="w-4 h-4 text-sky-300 shrink-0" />;
  }
  return <File className="w-4 h-4 text-slate-300 shrink-0" />;
}

function TextIcon({ art }: { art: ResolvedHumanArtifact }) {
  const lower = art.filename.toLowerCase();
  if (lower.endsWith('.json') || art.mime_type === 'application/json') {
    return <FileCode2 className="w-4 h-4 text-cyan-300 shrink-0" />;
  }
  return <FileText className="w-4 h-4 text-cyan-300 shrink-0" />;
}

export function HumanArtifactList({
  grouped,
  stage,
  isRevoked,
  onOpenImageGallery,
}: HumanArtifactListProps) {
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [textStates, setTextStates] = useState<Record<string, TextPreviewState>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const lightboxItems: LightboxImageItem[] = useMemo(
    () =>
      grouped.images.map((img) => ({
        id: img.id,
        src: img.download_url,
        downloadHref: img.attachment_url,
        filename: img.filename,
        kindLabel: img.typeLabel,
        sizeBytes: img.size_bytes ?? undefined,
      })),
    [grouped.images],
  );

  async function loadTextPage(art: ResolvedHumanArtifact, page: number) {
    setTextStates((prev) => ({
      ...prev,
      [art.id]: {
        expanded: true,
        loading: true,
        error: null,
        page,
        data: prev[art.id]?.data ?? null,
      },
    }));
    try {
      const res = await api.testHub.artifacts.content(art.id, {
        page,
        page_size: 500,
      });
      setTextStates((prev) => ({
        ...prev,
        [art.id]: {
          expanded: true,
          loading: false,
          error: null,
          page: res.page,
          data: res,
        },
      }));
    } catch (err) {
      setTextStates((prev) => ({
        ...prev,
        [art.id]: {
          expanded: true,
          loading: false,
          error:
            err instanceof ApiError
              ? err.message
              : '读取文本正文失败，请尝试直接下载原文件',
          page,
          data: prev[art.id]?.data ?? null,
        },
      }));
    }
  }

  function handleToggleTextPreview(art: ResolvedHumanArtifact) {
    const cur = textStates[art.id];
    if (cur?.expanded) {
      setTextStates((prev) => ({
        ...prev,
        [art.id]: { ...cur, expanded: false },
      }));
      return;
    }
    if (cur?.data && !cur.error) {
      setTextStates((prev) => ({
        ...prev,
        [art.id]: { ...cur, expanded: true },
      }));
      return;
    }
    void loadTextPage(art, 1);
  }

  async function handleCopyText(artId: string, content: string) {
    await copyToClipboard(content);
    setCopiedId(artId);
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === artId ? null : cur));
    }, 1800);
  }

  if (grouped.all.length === 0) return null;

  return (
    <div data-testid="human-artifacts-section" className="space-y-3 min-w-0">
      {/* 1. Image Preview Cards (strictly image/*) */}
      {grouped.images.length > 0 && (
        <div data-testid="human-artifacts-images" className="space-y-2 min-w-0">
          <div className="text-[11px] font-semibold text-sky-300 flex items-center gap-1.5">
            <ImageIcon className="w-3.5 h-3.5 shrink-0" />
            <span>
              实操截图 / 二维码 ({grouped.images.length} 张 · 点击全屏放大)
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
            {grouped.images.map((img, idx) => {
              const hasLoadError = Boolean(failedImages[img.id]);
              return (
                <div
                  key={img.id}
                  data-testid={`human-image-card-${idx}`}
                  data-artifact-filename={img.filename}
                  data-artifact-category="image"
                  className={`relative w-full rounded-xl overflow-hidden border bg-black/75 min-w-0 ${
                    isRevoked || stage === 'refresh_requested'
                      ? 'border-slate-700 opacity-60'
                      : 'border-sky-400/50 hover:border-sky-300'
                  }`}
                >
                  {hasLoadError ? (
                    <div
                      data-testid={`human-image-error-fallback-${idx}`}
                      className="px-4 py-6 flex flex-col items-center justify-center text-center gap-2 bg-[#11161f]/90"
                    >
                      <ImageOff className="w-6 h-6 text-amber-400" />
                      <div className="text-xs font-semibold text-amber-200">
                        图片加载失败
                      </div>
                      <div className="text-[11px] text-slate-400 break-all">
                        无法在页内解码「{img.filename}」，可点击下方按钮直接下载原图或刷新画面。
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={isRevoked}
                      data-testid={`waiting-human-qr-thumb-${idx}`}
                      onClick={() => {
                        if (!isRevoked) onOpenImageGallery(lightboxItems, idx);
                      }}
                      className={`group relative block w-full text-left min-h-[44px] ${
                        isRevoked || stage === 'refresh_requested'
                          ? 'cursor-not-allowed'
                          : 'cursor-zoom-in'
                      }`}
                    >
                      <img
                        src={img.download_url}
                        alt={img.filename}
                        onError={() =>
                          setFailedImages((prev) => ({ ...prev, [img.id]: true }))
                        }
                        className="w-full max-h-56 object-contain mx-auto p-2"
                      />
                      {stage === 'refresh_requested' && (
                        <div className="absolute inset-0 bg-slate-950/65 flex items-center justify-center">
                          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-cyan-500/20 border border-cyan-400/55 text-xs font-semibold text-cyan-200">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            正在生成新图...
                          </span>
                        </div>
                      )}
                    </button>
                  )}

                  <div className="px-3 py-2 bg-[#11161f]/95 border-t border-[#232c3d] flex flex-wrap items-center justify-between gap-2 min-h-[44px]">
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-[11px] text-slate-100 truncate">
                        {img.filename}
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono flex items-center gap-1.5">
                        <span>{img.typeLabel}</span>
                        {img.size_bytes !== null && (
                          <>
                            <span>·</span>
                            <span>{formatBytes(img.size_bytes)}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {!hasLoadError && !isRevoked && (
                        <button
                          type="button"
                          data-testid={`human-image-zoom-btn-${idx}`}
                          onClick={() => onOpenImageGallery(lightboxItems, idx)}
                          className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/45 text-xs font-semibold text-sky-200 cursor-pointer whitespace-nowrap"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>放大查看</span>
                        </button>
                      )}
                      <a
                        href={img.attachment_url}
                        download={img.filename}
                        data-testid={`human-image-download-btn-${idx}`}
                        className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>下载</span>
                      </a>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 2. Text / Guide / JSON Inline Preview Cards */}
      {grouped.texts.length > 0 && (
        <div data-testid="human-artifacts-texts" className="space-y-2 min-w-0">
          <div className="text-[11px] font-semibold text-cyan-300 flex items-center gap-1.5">
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span>
              文本 / 指引附件 ({grouped.texts.length} 个 · 支持页内展开阅读)
            </span>
          </div>
          <div className="space-y-2 min-w-0">
            {grouped.texts.map((art, idx) => {
              const st = textStates[art.id];
              const expanded = Boolean(st?.expanded);
              const previewText = st?.data ? formatArtifactLinesPreview(st.data) : '';
              return (
                <div
                  key={art.id}
                  data-testid={`human-text-card-${idx}`}
                  data-artifact-filename={art.filename}
                  data-artifact-category="text"
                  className="rounded-xl bg-[#11161f] border border-cyan-500/35 overflow-hidden min-w-0"
                >
                  <div className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <div className="w-8 h-8 rounded-lg bg-cyan-500/15 border border-cyan-400/35 flex items-center justify-center shrink-0 mt-0.5">
                        <TextIcon art={art} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="font-mono text-xs font-semibold text-slate-100 break-all">
                          {art.filename}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-slate-400">
                          <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/35 text-cyan-200">
                            {art.typeLabel}
                          </span>
                          <span>{art.mime_type}</span>
                          {art.size_bytes !== null && (
                            <>
                              <span>·</span>
                              <span>{formatBytes(art.size_bytes)}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        data-testid={`human-text-preview-toggle-${idx}`}
                        aria-expanded={expanded}
                        onClick={() => handleToggleTextPreview(art)}
                        className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/50 text-xs font-semibold text-cyan-200 cursor-pointer whitespace-nowrap"
                      >
                        {expanded ? (
                          <>
                            <ChevronUp className="w-3.5 h-3.5" />
                            <span>收起预览</span>
                          </>
                        ) : (
                          <>
                            <ChevronDown className="w-3.5 h-3.5" />
                            <span>展开预览</span>
                          </>
                        )}
                      </button>

                      <a
                        href={art.attachment_url}
                        download={art.filename}
                        data-testid={`human-text-download-${idx}`}
                        className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>下载</span>
                      </a>
                    </div>
                  </div>

                  {expanded && (
                    <div
                      data-testid={`human-text-preview-body-${idx}`}
                      className="border-t border-[#232c3d] bg-[#0b0e14] min-w-0"
                    >
                      {st?.loading && !st.data ? (
                        <div className="px-3.5 py-4 flex items-center gap-2 text-xs text-slate-400">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
                          <span>正在以 UTF-8 解码并加载正文内容...</span>
                        </div>
                      ) : st?.error ? (
                        <div className="px-3.5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-red-200 bg-red-500/10">
                          <div className="flex items-center gap-2 min-w-0">
                            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                            <span className="break-words">{st.error}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void loadTextPage(art, st.page || 1)}
                            className="px-2 py-1 rounded bg-red-500/20 hover:bg-red-500/30 border border-red-400/45 text-[11px] font-medium text-red-100 cursor-pointer"
                          >
                            重试
                          </button>
                        </div>
                      ) : st?.data ? (
                        <div className="min-w-0">
                          <div className="px-3 py-1.5 bg-[#11161f]/90 border-b border-[#232c3d] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                            <div className="flex items-center gap-2">
                              <span className="text-cyan-300">UTF-8</span>
                              <span>
                                第 {st.data.start_line}–{st.data.end_line} 行 / 共{' '}
                                {st.data.raw_total_lines} 行
                              </span>
                              {st.data.total_pages > 1 && (
                                <span>
                                  (第 {st.data.page}/{st.data.total_pages} 页)
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              {st.data.has_prev && (
                                <button
                                  type="button"
                                  disabled={st.loading}
                                  onClick={() =>
                                    void loadTextPage(art, Math.max(1, st.data!.page - 1))
                                  }
                                  className="px-2 py-0.5 rounded bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-slate-200 cursor-pointer disabled:opacity-50"
                                >
                                  上一页
                                </button>
                              )}
                              {st.data.has_next && (
                                <button
                                  type="button"
                                  disabled={st.loading}
                                  onClick={() =>
                                    void loadTextPage(art, st.data!.page + 1)
                                  }
                                  className="px-2 py-0.5 rounded bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-slate-200 cursor-pointer disabled:opacity-50"
                                >
                                  下一页
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleCopyText(art.id, previewText)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-slate-200 cursor-pointer"
                              >
                                {copiedId === art.id ? (
                                  <>
                                    <Check className="w-3 h-3 text-emerald-400" />
                                    <span>已复制</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    <span>复制正文</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                          <pre className="p-3.5 max-h-72 overflow-auto text-xs font-mono text-slate-100 leading-relaxed whitespace-pre-wrap break-words">
                            {previewText || '(文件内容为空)'}
                          </pre>
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. Binary / Package Download Cards (never rendered in <img>) */}
      {grouped.binaries.length > 0 && (
        <div data-testid="human-artifacts-binaries" className="space-y-2 min-w-0">
          <div className="text-[11px] font-semibold text-amber-300 flex items-center gap-1.5">
            <Package className="w-3.5 h-3.5 shrink-0" />
            <span>
              安装包 / 二进制附件 ({grouped.binaries.length} 个 · 点击下载)
            </span>
          </div>
          <div className="space-y-2 min-w-0">
            {grouped.binaries.map((art, idx) => (
              <div
                key={art.id}
                data-testid={`human-binary-card-${idx}`}
                data-artifact-filename={art.filename}
                data-artifact-category="binary"
                className="px-3 py-2.5 rounded-xl bg-[#11161f] border border-amber-500/35 flex flex-wrap items-center justify-between gap-2 min-w-0"
              >
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-400/35 flex items-center justify-center shrink-0 mt-0.5">
                    <BinaryIcon art={art} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-xs font-semibold text-slate-100 break-all">
                      {art.filename}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-slate-400">
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-400/35 text-amber-200">
                        {art.typeLabel}
                      </span>
                      <span>{art.mime_type}</span>
                      {art.size_bytes !== null && (
                        <>
                          <span>·</span>
                          <span>{formatBytes(art.size_bytes)}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <a
                  href={art.attachment_url}
                  download={art.filename}
                  data-testid={`human-binary-download-${idx}`}
                  className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400/18 hover:bg-amber-400/28 border border-amber-400/50 text-xs font-semibold text-amber-100 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>下载文件</span>
                </a>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
