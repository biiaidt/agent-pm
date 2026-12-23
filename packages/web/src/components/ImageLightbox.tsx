import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Download, ExternalLink, X } from 'lucide-react';
import { formatBytes } from '../utils';

export interface ImageLightboxProps {
  src: string;
  filename: string;
  sizeBytes?: number;
  showOpenInNewTab?: boolean;
  onClose: () => void;
}

export function ImageLightbox({
  src,
  filename,
  sizeBytes,
  showOpenInNewTab = false,
  onClose,
}: ImageLightboxProps) {
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`图片预览：${filename}`}
      data-testid="image-lightbox"
      className="fixed inset-0 z-[70] flex flex-col sm:items-center sm:justify-center bg-black/92 backdrop-blur-sm sm:p-6"
      onClick={onClose}
    >
      <div
        className="w-full h-[100dvh] sm:h-auto sm:max-w-4xl sm:max-h-[90dvh] flex flex-col bg-[#0b0e14] sm:bg-[#11161f] sm:border sm:border-[#232c3d] sm:rounded-2xl overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar */}
        <div className="px-3.5 sm:px-4 py-2.5 bg-[#11161f] border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="font-mono text-xs text-slate-100 truncate" title={filename}>
              {filename}
            </div>
            {sizeBytes !== undefined && (
              <div className="text-[10px] font-mono text-slate-400">
                {formatBytes(sizeBytes)}
              </div>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {showOpenInNewTab && (
              <a
                href={src}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 px-2.5 min-h-[44px] sm:min-h-0 sm:py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs sm:text-[11px] text-sky-300"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">新窗口</span>
              </a>
            )}
            <a
              href={src}
              download={filename}
              className="inline-flex items-center gap-1 px-2.5 min-h-[44px] sm:min-h-0 sm:py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs sm:text-[11px] text-sky-300"
            >
              <Download className="w-3.5 h-3.5" />
              <span>下载</span>
            </a>
            <button
              type="button"
              data-testid="image-lightbox-close-btn"
              onClick={onClose}
              aria-label="关闭图片预览"
              className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 sm:p-1.5 rounded-lg bg-[#161c28] sm:bg-transparent border border-[#232c3d] sm:border-transparent text-slate-200 sm:text-slate-400 hover:text-slate-100 cursor-pointer"
            >
              <X className="w-5 h-5 sm:w-4 sm:h-4" />
            </button>
          </div>
        </div>

        {/* Image viewport */}
        <div
          className="flex-1 min-h-0 p-3 sm:p-4 overflow-auto flex items-center justify-center bg-black/80 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pb-4"
          onClick={onClose}
        >
          <img
            src={src}
            alt={filename}
            onClick={(e) => e.stopPropagation()}
            className="max-w-full max-h-full sm:max-h-[75dvh] object-contain rounded"
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}
