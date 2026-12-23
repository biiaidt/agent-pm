import { useMemo } from 'react';

interface FormattedTextProps {
  text: string;
  className?: string;
}

interface TextSegment {
  type: 'text' | 'code';
  lang?: string;
  content: string;
}

function parseFencedSegments(input: string): TextSegment[] {
  const segments: TextSegment[] = [];
  const regex = /```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      const before = input.slice(lastIndex, match.index);
      if (before.trim().length > 0) {
        segments.push({ type: 'text', content: before.replace(/^\n+|\n+$/g, '') });
      }
    }
    segments.push({
      type: 'code',
      lang: match[1] || undefined,
      content: match[2].replace(/\n$/, ''),
    });
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < input.length) {
    const rest = input.slice(lastIndex);
    if (rest.trim().length > 0 || segments.length === 0) {
      segments.push({ type: 'text', content: rest.replace(/^\n+|\n+$/g, '') });
    }
  }

  return segments;
}

/**
 * Renders plain/Markdown-ish descriptions cleanly:
 * - Normal prose wraps safely without breaking narrow mobile viewports.
 * - Fenced code blocks scroll horizontally inside their own container (`overflow-x-auto`).
 */
export function FormattedText({ text, className = '' }: FormattedTextProps) {
  const segments = useMemo(() => parseFencedSegments(text), [text]);

  return (
    <div className={`space-y-2.5 min-w-0 max-w-full ${className}`}>
      {segments.map((seg, idx) =>
        seg.type === 'code' ? (
          <div
            key={idx}
            className="rounded-lg bg-[#0b0e14] border border-[#232c3d] overflow-hidden min-w-0 max-w-full"
          >
            {seg.lang && (
              <div className="px-3 py-1 border-b border-[#232c3d]/80 text-[10px] font-mono uppercase tracking-wider text-slate-500 bg-[#0e131b]">
                {seg.lang}
              </div>
            )}
            <pre
              data-testid="formatted-code-block"
              className="p-3 text-[11px] font-mono text-sky-200 leading-relaxed overflow-x-auto max-w-full whitespace-pre"
            >
              <code>{seg.content}</code>
            </pre>
          </div>
        ) : (
          <pre
            key={idx}
            className="text-xs text-slate-200 whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-sans leading-relaxed max-w-full overflow-x-auto"
          >
            {seg.content}
          </pre>
        ),
      )}
    </div>
  );
}
