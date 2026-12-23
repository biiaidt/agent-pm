import { useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Download, ExternalLink, X } from 'lucide-react';
import { formatBytes } from '../utils';

export interface LightboxImageItem {
  id?: string;
  src: string;
  downloadHref?: string;
  filename: string;
  kindLabel?: string;
  sizeBytes?: number;
}

export interface ImageLightboxProps {
  src?: string;
  downloadHref?: string;
  filename?: string;
  sizeBytes?: number;
  items?: LightboxImageItem[];
  activeIndex?: number;
  onIndexChange?: (nextIndex: number) => void;
  showOpenInNewTab?: boolean;
  onClose: () => void;
}

function toDownloadUrl(src: string, explicitDownloadHref?: string): string {
  if (explicitDownloadHref) return explicitDownloadHref;
  if (!src) return '';
  if (/[?&]download=(1|true)\b/i.test(src)) return src;
  return `${src}${src.includes('?') ? '&' : '?'}download=1`;
}

export function ImageLightbox({
  src,
  downloadHref,
  filename,
  sizeBytes,
  items,
  activeIndex = 0,
  onIndexChange,
  showOpenInNewTab = false,
  onClose,
}: ImageLightboxProps) {
  const gallery: LightboxImageItem[] =
    items && items.length > 0
      ? items
      : src && filename
        ? [{ src, downloadHref, filename, sizeBytes }]
        : [];

  const total = gallery.length;
  const safeIndex =
    total > 0 ? ((activeIndex % total) + total) % total : 0;
  const current = gallery[safeIndex];
  const hasMultiple = total > 1 && Boolean(onIndexChange);

  const goPrev = useCallback(() => {
    if (!onIndexChange || total <= 1) return;
    onIndexChange((safeIndex - 1 + total) % total);
  }, [onIndexChange, safeIndex, total]);

  const goNext = useCallback(() => {
    if (!onIndexChange || total <= 1) return;
    onIndexChange((safeIndex + 1) % total);
  }, [onIndexChange, safeIndex, total]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (hasMultiple && e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        goPrev();
        return;
      }
      if (hasMultiple && e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        goNext();
      }
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, hasMultiple, goPrev, goNext]);

  if (typeof document === 'undefined' || !current) return null;

  const resolvedDownloadHref = toDownloadUrl(current.src, current.downloadHref);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`图片预览：${current.filename}`}
      data-testid="image-lightbox"
      className="fixed inset-0 z-[70] flex flex-col sm:items-center sm:justify-center bg-black/92 backdrop-blur-sm sm:p-4 md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full h-[100dvh] sm:h-auto sm:max-w-5xl sm:max-h-[92dvh] flex flex-col bg-[#0b0e14] sm:bg-[#11161f] sm:border sm:border-[#232c3d] sm:rounded-2xl overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar */}
        <div className="px-3.5 sm:px-4 py-2.5 bg-[#11161f] border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0 flex-1 flex items-center gap-2.5">
            {total > 1 && (
              <span
                data-testid="image-lightbox-counter"
                className="px-2 py-0.5 rounded-md bg-sky-500/18 border border-sky-400/45 font-mono text-xs font-semibold text-sky-200 tabular-nums shrink-0"
              >
                {safeIndex + 1} / {total}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div
                data-testid="image-lightbox-filename"
                className="font-mono text-xs text-slate-100 truncate"
                title={current.filename}
              >
                {current.filename}
              </div>
              <div className="flex items-center gap-2 text-[10px] font-mono text-slate-400">
                {current.kindLabel && <span>{current.kindLabel}</span>}
                {current.sizeBytes !== undefined && (
                  <span>{formatBytes(current.sizeBytes)}</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {showOpenInNewTab && (
              <a
                href={current.src}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center justify-center gap-1 px-2.5 min-h-[44px] sm:min-h-[34px] rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs sm:text-[11px] text-sky-300 whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">原图直链</span>
              </a>
            )}
            <a
              data-testid="image-lightbox-download-link"
              href={resolvedDownloadHref}
              download={current.filename}
              className="inline-flex items-center justify-center gap-1 px-2.5 min-h-[44px] sm:min-h-[34px] rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs sm:text-[11px] text-sky-300 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>下载原图</span>
            </a>
            <button
              type="button"
              data-testid="image-lightbox-close-btn"
              onClick={onClose}
              aria-label="关闭图片预览"
              className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] rounded-lg bg-[#161c28] sm:bg-transparent border border-[#232c3d] sm:border-transparent text-slate-200 sm:text-slate-400 hover:text-slate-100 cursor-pointer"
            >
              <X className="w-5 h-5 sm:w-4 sm:h-4" />
            </button>
          </div>
        </div>

        {/* Main Image Viewport + Left/Right Controls */}
        <div
          className="relative flex-1 min-h-0 p-3 sm:p-5 overflow-auto flex items-center justify-center bg-black/85"
          onClick={onClose}
        >
          {hasMultiple && (
            <button
              type="button"
              data-testid="image-lightbox-prev-btn"
              onClick={(e) => {
                e.stopPropagation();
                goPrev();
              }}
              aria-label="上一张图片"
              title="上一张 (←)"
              className="absolute left-2.5 sm:left-4 top-1/2 -translate-y-1/2 z-10 inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-full bg-[#11161f]/90 hover:bg-[#1a2232] border border-[#2d394f] text-slate-100 shadow-lg cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          )}

          <img
            data-testid="image-lightbox-img"
            src={current.src}
            alt={current.filename}
            onClick={(e) => e.stopPropagation()}
            className="max-w-full max-h-full sm:max-h-[70dvh] object-contain rounded select-none"
          />

          {hasMultiple && (
            <button
              type="button"
              data-testid="image-lightbox-next-btn"
              onClick={(e) => {
                e.stopPropagation();
                goNext();
              }}
              aria-label="下一张图片"
              title="下一张 (→)"
              className="absolute right-2.5 sm:right-4 top-1/2 -translate-y-1/2 z-10 inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-full bg-[#11161f]/90 hover:bg-[#1a2232] border border-[#2d394f] text-slate-100 shadow-lg cursor-pointer"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Bottom Multi-image Strip */}
        {hasMultiple && (
          <div
            data-testid="image-lightbox-thumbs"
            className="px-3.5 py-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] sm:pb-2.5 bg-[#11161f] border-t border-[#232c3d] flex items-center justify-between gap-3 shrink-0"
          >
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar max-w-full py-0.5">
              {gallery.map((item, idx) => {
                const active = idx === safeIndex;
                return (
                  <button
                    key={item.id ?? `${item.filename}-${idx}`}
                    type="button"
                    data-testid={`image-lightbox-thumb-${idx}`}
                    aria-selected={active}
                    onClick={() => onIndexChange?.(idx)}
                    className={`inline-flex items-center gap-2 min-h-[44px] px-2 py-1 rounded-lg border text-left shrink-0 cursor-pointer ${
                      active
                        ? 'bg-sky-500/20 border-sky-400 text-sky-100'
                        : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <img
                      src={item.src}
                      alt={item.filename}
                      className="w-8 h-8 rounded object-cover bg-black shrink-0"
                    />
                    <span className="font-mono text-[11px] max-w-[120px] truncate">
                      {idx + 1}. {item.filename}
                    </span>
                  </button>
                );
              })}
            </div>
            <span className="hidden md:inline text-[11px] text-slate-500 shrink-0">
              支持 <kbd className="font-mono px-1 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-slate-400">←</kbd>{' '}
              <kbd className="font-mono px-1 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-slate-400">→</kbd> 切换 ·{' '}
              <kbd className="font-mono px-1 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-slate-400">Esc</kbd> 关闭
            </span>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
