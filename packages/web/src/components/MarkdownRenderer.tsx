import React, { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Code2, Eye, ExternalLink } from 'lucide-react';

export type MarkdownAlign = 'left' | 'center' | 'right' | null;

export type MarkdownInlineNode =
  | { type: 'text'; text: string }
  | { type: 'br' }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: MarkdownInlineNode[] }
  | { type: 'em'; children: MarkdownInlineNode[] }
  | { type: 'del'; children: MarkdownInlineNode[] }
  | {
      type: 'link';
      href: string;
      isExternal: boolean;
      title?: string;
      children: MarkdownInlineNode[];
    }
  | {
      type: 'unsafe_link';
      children: MarkdownInlineNode[];
    }
  | {
      type: 'image';
      src: string;
      alt: string;
      title?: string;
    };

export interface MarkdownListItemNode {
  checked?: boolean;
  children: MarkdownBlockNode[];
}

export type MarkdownBlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: MarkdownInlineNode[] }
  | { type: 'paragraph'; children: MarkdownInlineNode[] }
  | { type: 'code_block'; lang?: string; code: string }
  | { type: 'blockquote'; children: MarkdownBlockNode[] }
  | {
      type: 'list';
      ordered: boolean;
      start: number;
      items: MarkdownListItemNode[];
    }
  | {
      type: 'table';
      alignments: MarkdownAlign[];
      headers: MarkdownInlineNode[][];
      rows: MarkdownInlineNode[][][];
    }
  | { type: 'hr' };

export interface SanitizedUrlResult {
  safeHref: string;
  isExternal: boolean;
}

const ESCAPABLE_PUNCTUATION = new Set(
  '!#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'.split(''),
);

/**
 * Escapes raw text into HTML-safe entities.
 * Used by pure HTML test/serialization helpers; React JSX path additionally
 * relies on DOM text nodes without ever invoking `dangerouslySetInnerHTML`.
 */
export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeHtmlEntitiesForSchemeCheck(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n');
}

/**
 * Strict URL protocol allowlist sanitizer (public-facing XSS defense).
 * Only permits `https://`, `http://`, `mailto:`, `#anchor`, and safe relative paths
 * (`/path`, `./path`, `../path`, excluding protocol-relative `//`).
 * Blocks `javascript:`, `data:`, `vbscript:`, `file:`, `blob:`, control-char obfuscation, etc.
 */
export function sanitizeMarkdownUrl(rawUrl: string): SanitizedUrlResult | null {
  if (!rawUrl) return null;

  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // Reject any URL containing raw ASCII control characters (0x00-0x1F, 0x7F)
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return null;
  }

  // Normalize entity/whitespace obfuscation before inspecting scheme
  const normalizedProbe = decodeHtmlEntitiesForSchemeCheck(trimmed)
    .replace(/[\u0000-\u0020\u007f]+/g, '')
    .toLowerCase();

  if (
    normalizedProbe.startsWith('javascript:') ||
    normalizedProbe.startsWith('data:') ||
    normalizedProbe.startsWith('vbscript:') ||
    normalizedProbe.startsWith('file:') ||
    normalizedProbe.startsWith('blob:') ||
    normalizedProbe.startsWith('filesystem:')
  ) {
    return null;
  }

  // Fragment anchor
  if (trimmed.startsWith('#')) {
    return { safeHref: trimmed, isExternal: false };
  }

  // Safe relative path (must NOT be protocol-relative `//` or `\\`)
  if (
    (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return { safeHref: trimmed, isExternal: false };
  }

  // Explicit scheme check: allow ONLY http://, https://, mailto:
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/.exec(trimmed);
  if (!schemeMatch) {
    return null;
  }

  const scheme = schemeMatch[1].toLowerCase();
  const rest = schemeMatch[2];

  if (scheme === 'http' || scheme === 'https') {
    if (!rest.startsWith('//') || rest.length <= 2) {
      return null;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      return { safeHref: trimmed, isExternal: true };
    } catch {
      return null;
    }
  }

  if (scheme === 'mailto') {
    const addr = rest.trim();
    if (!addr || /[\s<>]/.test(addr)) {
      return null;
    }
    return { safeHref: `mailto:${addr}`, isExternal: true };
  }

  return null;
}

function expandLeadingTabs(line: string): string {
  let i = 0;
  let prefix = '';
  while (i < line.length) {
    if (line[i] === ' ') {
      prefix += ' ';
      i++;
    } else if (line[i] === '\t') {
      const spacesToAdd = 4 - (prefix.length % 4);
      prefix += ' '.repeat(spacesToAdd);
      i++;
    } else {
      break;
    }
  }
  return prefix + line.slice(i);
}

function countLeadingSpaces(line: string): number {
  let count = 0;
  while (count < line.length && line[count] === ' ') {
    count++;
  }
  return count;
}

function isThematicBreak(line: string): boolean {
  return (
    /^ {0,3}(?:-[ \t]*){3,}$/.test(line) ||
    /^ {0,3}(?:\*[ \t]*){3,}$/.test(line) ||
    /^ {0,3}(?:_[ \t]*){3,}$/.test(line)
  );
}

function matchFenceOpen(
  line: string,
): { indent: number; char: '`' | '~'; length: number; lang?: string } | null {
  const m = /^( {0,3})(`{3,}|~{3,})([^\n]*)$/.exec(line);
  if (!m) return null;
  const fence = m[2];
  const char = fence[0] as '`' | '~';
  const info = m[3];
  // CommonMark: backtick fence info string cannot contain backticks
  if (char === '`' && info.includes('`')) {
    return null;
  }
  const langToken = info.trim().split(/\s+/)[0];
  return {
    indent: m[1].length,
    char,
    length: fence.length,
    lang: langToken || undefined,
  };
}

function matchHeading(line: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  const m = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
  if (!m) return null;
  const rawAfterHashes = line.replace(/^ {0,3}#{1,6}/, '');
  if (rawAfterHashes.length > 0 && !/^[ \t]/.test(rawAfterHashes)) {
    return null;
  }
  const level = m[1].length as 1 | 2 | 3 | 4 | 5 | 6;
  const body = (m[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim();
  return { level, text: body };
}

function splitTableRow(rawLine: string): string[] | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;

  // Check if line contains at least one unescaped, unquoted pipe
  let hasPipe = false;
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let tickCount = 0;
      while (i + tickCount < trimmed.length && trimmed[i + tickCount] === '`') {
        tickCount++;
      }
      const closeIdx = trimmed.indexOf('`'.repeat(tickCount), i + tickCount);
      if (closeIdx !== -1) {
        i = closeIdx + tickCount;
        continue;
      }
      i += tickCount;
      continue;
    }
    if (ch === '|') {
      hasPipe = true;
      break;
    }
    i++;
  }

  if (!hasPipe) return null;

  let working = trimmed;
  if (working.startsWith('|')) {
    working = working.slice(1);
  }
  if (working.endsWith('|') && !working.endsWith('\\|')) {
    working = working.slice(0, -1);
  }

  const cells: string[] = [];
  let buf = '';
  let pos = 0;

  while (pos < working.length) {
    const ch = working[pos];
    if (ch === '\\' && pos + 1 < working.length) {
      if (working[pos + 1] === '|') {
        buf += '|';
      } else {
        buf += ch + working[pos + 1];
      }
      pos += 2;
      continue;
    }
    if (ch === '`') {
      let tickCount = 0;
      while (pos + tickCount < working.length && working[pos + tickCount] === '`') {
        tickCount++;
      }
      const fence = '`'.repeat(tickCount);
      const closeIdx = working.indexOf(fence, pos + tickCount);
      if (closeIdx !== -1) {
        buf += working.slice(pos, closeIdx + tickCount);
        pos = closeIdx + tickCount;
        continue;
      }
      buf += fence;
      pos += tickCount;
      continue;
    }
    if (ch === '|') {
      cells.push(buf.trim());
      buf = '';
      pos++;
      continue;
    }
    buf += ch;
    pos++;
  }
  cells.push(buf.trim());
  return cells;
}

function parseTableAlignments(delimiterLine: string, expectedCols: number): MarkdownAlign[] | null {
  const cells = splitTableRow(delimiterLine);
  if (!cells || cells.length === 0 || cells.length !== expectedCols) {
    return null;
  }
  const alignments: MarkdownAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) {
      return null;
    }
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) alignments.push('center');
    else if (right) alignments.push('right');
    else if (left) alignments.push('left');
    else alignments.push(null);
  }
  return alignments;
}

function isValidTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const headerCells = splitTableRow(lines[idx]);
  if (!headerCells || headerCells.length === 0) return false;
  return parseTableAlignments(lines[idx + 1], headerCells.length) !== null;
}

interface ListMarkerMatch {
  indent: number;
  ordered: boolean;
  start: number;
  contentIndent: number;
  rest: string;
}

function matchListMarker(rawLine: string): ListMarkerMatch | null {
  const line = expandLeadingTabs(rawLine);
  if (isThematicBreak(line)) return null;

  const ul = /^( *)([-*+])( +)(.*)$/.exec(line);
  if (ul) {
    return {
      indent: ul[1].length,
      ordered: false,
      start: 1,
      contentIndent: ul[1].length + ul[2].length + ul[3].length,
      rest: ul[4],
    };
  }

  const ol = /^( *)(\d{1,9})([.)])( +)(.*)$/.exec(line);
  if (ol) {
    return {
      indent: ol[1].length,
      ordered: true,
      start: Number.parseInt(ol[2], 10),
      contentIndent: ol[1].length + ol[2].length + ol[3].length + ol[4].length,
      rest: ol[5],
    };
  }

  return null;
}

function findMatchingBracket(text: string, openIdx: number): number {
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 0;
      while (i + ticks < text.length && text[i + ticks] === '`') ticks++;
      const closeTicks = text.indexOf('`'.repeat(ticks), i + ticks);
      if (closeTicks !== -1) {
        i = closeTicks + ticks;
        continue;
      }
      i += ticks;
      continue;
    }
    if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

function parseLinkTarget(
  text: string,
  openParenIdx: number,
): { href: string; title?: string; endIdx: number } | null {
  if (text[openParenIdx] !== '(') return null;
  let i = openParenIdx + 1;
  while (i < text.length && /[ \t\n]/.test(text[i])) i++;
  if (i >= text.length) return null;

  let href = '';
  if (text[i] === '<') {
    i++;
    while (i < text.length && text[i] !== '>' && text[i] !== '\n') {
      if (text[i] === '\\' && i + 1 < text.length) {
        href += text[i + 1];
        i += 2;
      } else {
        href += text[i];
        i++;
      }
    }
    if (text[i] !== '>') return null;
    i++;
  } else {
    let parenDepth = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\' && i + 1 < text.length) {
        href += text[i + 1];
        i += 2;
        continue;
      }
      if (/[ \t\n]/.test(ch)) {
        break;
      }
      if (ch === '(') {
        parenDepth++;
        href += ch;
        i++;
        continue;
      }
      if (ch === ')') {
        if (parenDepth === 0) break;
        parenDepth--;
        href += ch;
        i++;
        continue;
      }
      href += ch;
      i++;
    }
  }

  while (i < text.length && /[ \t\n]/.test(text[i])) i++;

  let title: string | undefined;
  if (i < text.length && (text[i] === '"' || text[i] === "'")) {
    const quote = text[i];
    i++;
    let titleBuf = '';
    while (i < text.length && text[i] !== quote) {
      if (text[i] === '\\' && i + 1 < text.length) {
        titleBuf += text[i + 1];
        i += 2;
      } else {
        titleBuf += text[i];
        i++;
      }
    }
    if (text[i] !== quote) return null;
    title = titleBuf;
    i++;
    while (i < text.length && /[ \t\n]/.test(text[i])) i++;
  }

  if (text[i] !== ')') return null;
  return { href, title, endIdx: i + 1 };
}

function findClosingDelimiter(
  text: string,
  startIdx: number,
  delim: string,
  intrawordProtected: boolean,
): number {
  const ch = delim[0];
  const len = delim.length;
  let i = startIdx;

  while (i <= text.length - len) {
    if (text[i] === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (text[i] === '`') {
      let ticks = 0;
      while (i + ticks < text.length && text[i + ticks] === '`') ticks++;
      const closeTicks = text.indexOf('`'.repeat(ticks), i + ticks);
      if (closeTicks !== -1) {
        i = closeTicks + ticks;
        continue;
      }
      i += ticks;
      continue;
    }

    if (text.startsWith(delim, i)) {
      // Ensure exact delimiter run check for single char so `*` does not prematurely close on `**` if inner `*` fails
      const prevChar = i > 0 ? text[i - 1] : '';
      const nextChar = i + len < text.length ? text[i + len] : '';
      const prevIsSpace = !prevChar || /\s/.test(prevChar);

      if (!prevIsSpace) {
        if (len === 1 && nextChar === ch) {
          // Skip multi-char run when searching for single-char closer
          let run = 0;
          while (i + run < text.length && text[i + run] === ch) run++;
          i += run;
          continue;
        }
        if (!intrawordProtected || !/[a-zA-Z0-9]/.test(nextChar)) {
          return i;
        }
      }
    }
    i++;
  }

  return -1;
}

function trimAutolinkUrl(candidate: string): string {
  let url = candidate;
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (/[.,;:!?'"`~。，；：！？、】》]/.test(last)) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const opens = (url.match(/\(/g) ?? []).length;
      const closes = (url.match(/\)/g) ?? []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    if (last === ']') {
      const opens = (url.match(/\[/g) ?? []).length;
      const closes = (url.match(/\]/g) ?? []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return url;
}

export function parseInline(text: string): MarkdownInlineNode[] {
  const nodes: MarkdownInlineNode[] = [];
  let textBuf = '';

  const flushText = () => {
    if (textBuf.length > 0) {
      nodes.push({ type: 'text', text: textBuf });
      textBuf = '';
    }
  };

  let pos = 0;
  while (pos < text.length) {
    const ch = text[pos];

    // 1. Line break (preserves plain-text & GFM soft breaks without swallowing lines)
    if (ch === '\n') {
      textBuf = textBuf.replace(/ +$/, '');
      flushText();
      nodes.push({ type: 'br' });
      pos++;
      continue;
    }

    // 2. Backslash escape
    if (ch === '\\' && pos + 1 < text.length) {
      const next = text[pos + 1];
      if (next === '\n') {
        flushText();
        nodes.push({ type: 'br' });
        pos += 2;
        continue;
      }
      if (ESCAPABLE_PUNCTUATION.has(next)) {
        textBuf += next;
        pos += 2;
        continue;
      }
    }

    // 3. Inline code span (`...` or ``...``)
    if (ch === '`') {
      let ticks = 0;
      while (pos + ticks < text.length && text[pos + ticks] === '`') {
        ticks++;
      }
      let searchPos = pos + ticks;
      let foundClose = -1;
      while (searchPos < text.length) {
        if (text[searchPos] === '`') {
          let closeTicks = 0;
          while (
            searchPos + closeTicks < text.length &&
            text[searchPos + closeTicks] === '`'
          ) {
            closeTicks++;
          }
          if (closeTicks === ticks) {
            foundClose = searchPos;
            break;
          }
          searchPos += closeTicks;
        } else {
          searchPos++;
        }
      }

      if (foundClose !== -1) {
        flushText();
        let rawCode = text.slice(pos + ticks, foundClose).replace(/\n/g, ' ');
        if (
          rawCode.length >= 2 &&
          rawCode.startsWith(' ') &&
          rawCode.endsWith(' ') &&
          rawCode.trim().length > 0
        ) {
          rawCode = rawCode.slice(1, -1);
        }
        nodes.push({ type: 'code', text: rawCode });
        pos = foundClose + ticks;
        continue;
      } else {
        textBuf += '`'.repeat(ticks);
        pos += ticks;
        continue;
      }
    }

    // 4. Image `![alt](src)` or Link `[label](href)`
    if ((ch === '!' && text[pos + 1] === '[') || ch === '[') {
      const isImage = ch === '!';
      const bracketOpen = isImage ? pos + 1 : pos;
      const bracketClose = findMatchingBracket(text, bracketOpen);
      if (bracketClose !== -1 && text[bracketClose + 1] === '(') {
        const target = parseLinkTarget(text, bracketClose + 1);
        if (target) {
          flushText();
          const innerLabel = text.slice(bracketOpen + 1, bracketClose);
          const sanitized = sanitizeMarkdownUrl(target.href);

          if (isImage) {
            const isSafeImageUrl =
              sanitized !== null &&
              !sanitized.safeHref.startsWith('#') &&
              !sanitized.safeHref.toLowerCase().startsWith('mailto:');
            if (isSafeImageUrl && sanitized) {
              nodes.push({
                type: 'image',
                src: sanitized.safeHref,
                alt: innerLabel,
                title: target.title,
              });
            } else {
              nodes.push({
                type: 'unsafe_link',
                children: [{ type: 'text', text: innerLabel || '[已拦截图片链接]' }],
              });
            }
          } else {
            const labelChildren = parseInline(innerLabel);
            if (sanitized) {
              nodes.push({
                type: 'link',
                href: sanitized.safeHref,
                isExternal: sanitized.isExternal,
                title: target.title,
                children:
                  labelChildren.length > 0
                    ? labelChildren
                    : [{ type: 'text', text: sanitized.safeHref }],
              });
            } else {
              nodes.push({
                type: 'unsafe_link',
                children:
                  labelChildren.length > 0
                    ? labelChildren
                    : [{ type: 'text', text: '[已拦截不安全链接]' }],
              });
            }
          }

          pos = target.endIdx;
          continue;
        }
      }
    }

    // 5. Angle-bracket safe autolink `<https://...>` or `<mailto:...>`
    // Raw HTML tags like `<script>` or `<img onerror=...>` NEVER match this and fall through as safe literal text.
    if (ch === '<') {
      const autoMatch = /^<((?:https?:\/\/|mailto:)[^>\s]+)>/i.exec(text.slice(pos));
      if (autoMatch) {
        const rawAutoUrl = autoMatch[1];
        const sanitized = sanitizeMarkdownUrl(rawAutoUrl);
        if (sanitized) {
          flushText();
          const displayLabel = rawAutoUrl.replace(/^mailto:/i, '');
          nodes.push({
            type: 'link',
            href: sanitized.safeHref,
            isExternal: sanitized.isExternal,
            children: [{ type: 'text', text: displayLabel }],
          });
          pos += autoMatch[0].length;
          continue;
        }
      }
    }

    // 6. Strikethrough `~~...~~`
    if (ch === '~' && text[pos + 1] === '~' && text[pos + 2] !== '~') {
      const nextChar = text[pos + 2] ?? '';
      if (nextChar && !/\s/.test(nextChar)) {
        const closeIdx = findClosingDelimiter(text, pos + 2, '~~', false);
        if (closeIdx !== -1) {
          flushText();
          nodes.push({
            type: 'del',
            children: parseInline(text.slice(pos + 2, closeIdx)),
          });
          pos = closeIdx + 2;
          continue;
        }
      }
    }

    // 7. Bold / Italic (`***`, `**`, `*`, `___`, `__`, `_`)
    if (ch === '*' || ch === '_') {
      const intraword = ch === '_';
      const prevChar = pos > 0 ? text[pos - 1] : '';
      const blockedByPrevWord = intraword && /[a-zA-Z0-9]/.test(prevChar);

      if (!blockedByPrevWord) {
        const triple = ch.repeat(3);
        const double = ch.repeat(2);

        if (text.startsWith(triple, pos)) {
          const afterOpen = text[pos + 3] ?? '';
          if (afterOpen && !/\s/.test(afterOpen)) {
            const closeIdx = findClosingDelimiter(text, pos + 3, triple, intraword);
            if (closeIdx !== -1) {
              flushText();
              nodes.push({
                type: 'strong',
                children: [
                  {
                    type: 'em',
                    children: parseInline(text.slice(pos + 3, closeIdx)),
                  },
                ],
              });
              pos = closeIdx + 3;
              continue;
            }
          }
        }

        if (text.startsWith(double, pos)) {
          const afterOpen = text[pos + 2] ?? '';
          if (afterOpen && !/\s/.test(afterOpen) && afterOpen !== ch) {
            const closeIdx = findClosingDelimiter(text, pos + 2, double, intraword);
            if (closeIdx !== -1) {
              flushText();
              nodes.push({
                type: 'strong',
                children: parseInline(text.slice(pos + 2, closeIdx)),
              });
              pos = closeIdx + 2;
              continue;
            }
          }
        }

        const afterSingle = text[pos + 1] ?? '';
        if (afterSingle && !/\s/.test(afterSingle) && afterSingle !== ch) {
          const closeIdx = findClosingDelimiter(text, pos + 1, ch, intraword);
          if (closeIdx !== -1) {
            flushText();
            nodes.push({
              type: 'em',
              children: parseInline(text.slice(pos + 1, closeIdx)),
            });
            pos = closeIdx + 1;
            continue;
          }
        }
      }
    }

    // 8. Bare GFM URL autolink (`https://...` / `http://...`)
    if (
      (ch === 'h' || ch === 'H') &&
      (pos === 0 || !/[a-zA-Z0-9/]/.test(text[pos - 1]))
    ) {
      const bareMatch = /^https?:\/\/[^\s<>\u3000-\u303f\uff00-\uffef“”‘’]+/i.exec(
        text.slice(pos),
      );
      if (bareMatch) {
        const cleanedUrl = trimAutolinkUrl(bareMatch[0]);
        const sanitized = sanitizeMarkdownUrl(cleanedUrl);
        if (sanitized && cleanedUrl.length > 8) {
          flushText();
          nodes.push({
            type: 'link',
            href: sanitized.safeHref,
            isExternal: true,
            children: [{ type: 'text', text: cleanedUrl }],
          });
          pos += cleanedUrl.length;
          continue;
        }
      }
    }

    textBuf += ch;
    pos++;
  }

  flushText();
  return nodes;
}

function parseListBlock(
  lines: string[],
  startIdx: number,
): { node: MarkdownBlockNode; nextIdx: number } {
  const firstMarker = matchListMarker(lines[startIdx])!;
  const baseIndent = firstMarker.indent;
  const ordered = firstMarker.ordered;
  const start = firstMarker.start;
  const items: MarkdownListItemNode[] = [];

  let i = startIdx;
  while (i < lines.length) {
    if (lines[i].trim() === '') {
      // Peek past blank lines to see if the same list continues
      let peek = i + 1;
      while (peek < lines.length && lines[peek].trim() === '') peek++;
      if (peek >= lines.length) {
        i = peek;
        break;
      }
      const nextMarker = matchListMarker(lines[peek]);
      if (
        nextMarker &&
        nextMarker.indent >= baseIndent &&
        nextMarker.indent <= baseIndent + 1 &&
        nextMarker.ordered === ordered
      ) {
        i = peek;
      } else {
        break;
      }
    }

    const marker = matchListMarker(lines[i]);
    if (
      !marker ||
      marker.indent < baseIndent ||
      marker.indent > baseIndent + 1 ||
      marker.ordered !== ordered
    ) {
      break;
    }

    let firstLineText = marker.rest;
    let checked: boolean | undefined;
    const taskMatch = /^\[([ xX])\](?:[ \t]+(.*)|$)/.exec(firstLineText);
    if (taskMatch) {
      checked = taskMatch[1].toLowerCase() === 'x';
      firstLineText = taskMatch[2] ?? '';
    }

    const rawContLines: string[] = [];
    let j = i + 1;
    let inIndentedFence: { char: '`' | '~'; length: number } | null = null;

    while (j < lines.length) {
      const candidateRaw = lines[j];
      if (candidateRaw.trim() === '') {
        // Blank line: include only if followed by deeply indented continuation content
        let peek = j + 1;
        while (peek < lines.length && lines[peek].trim() === '') peek++;
        if (peek >= lines.length) break;
        const peekExpanded = expandLeadingTabs(lines[peek]);
        const peekIndent = countLeadingSpaces(peekExpanded);
        if (inIndentedFence || peekIndent >= baseIndent + 2) {
          rawContLines.push('');
          j++;
          continue;
        }
        break;
      }

      const expanded = expandLeadingTabs(candidateRaw);
      const indent = countLeadingSpaces(expanded);

      if (inIndentedFence) {
        rawContLines.push(expanded);
        const trimmedFence = expanded.trim();
        if (
          new RegExp(`^${inIndentedFence.char}{${inIndentedFence.length},}\\s*$`).test(
            trimmedFence,
          )
        ) {
          inIndentedFence = null;
        }
        j++;
        continue;
      }

      // Deeply indented line (>= baseIndent + 2): nested list, nested code block, or indented paragraph line
      if (indent >= baseIndent + 2) {
        const strippedProbe = expanded.slice(Math.min(marker.contentIndent, indent));
        const fenceProbe = matchFenceOpen(strippedProbe);
        if (fenceProbe) {
          inIndentedFence = { char: fenceProbe.char, length: fenceProbe.length };
        }
        rawContLines.push(expanded);
        j++;
        continue;
      }

      break;
    }

    // Determine consistent indentation to strip from continuation lines
    let minNonBlankIndent = marker.contentIndent;
    for (const cl of rawContLines) {
      if (cl.trim() !== '') {
        minNonBlankIndent = Math.min(minNonBlankIndent, countLeadingSpaces(cl));
      }
    }
    const stripCols = Math.max(baseIndent + 2, Math.min(marker.contentIndent, minNonBlankIndent));
    const strippedContLines = rawContLines.map((cl) =>
      cl.trim() === '' ? '' : cl.slice(Math.min(stripCols, countLeadingSpaces(cl))),
    );

    const itemLines =
      firstLineText.length > 0
        ? [firstLineText, ...strippedContLines]
        : strippedContLines;

    const itemBlocks = itemLines.length > 0 ? parseBlocks(itemLines) : [];
    items.push({
      checked,
      children: itemBlocks,
    });

    i = j;
  }

  return {
    node: {
      type: 'list',
      ordered,
      start,
      items,
    },
    nextIdx: i,
  };
}

function isBlockStarter(lines: string[], idx: number): boolean {
  const line = lines[idx];
  if (line.trim() === '') return true;
  if (matchFenceOpen(line)) return true;
  if (matchHeading(line)) return true;
  if (isThematicBreak(line)) return true;
  if (/^ {0,3}>/.test(line)) return true;
  if (isValidTableStart(lines, idx)) return true;
  const listMatch = matchListMarker(line);
  if (listMatch && listMatch.indent <= 3) return true;
  return false;
}

function parseBlocks(lines: string[]): MarkdownBlockNode[] {
  const blocks: MarkdownBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 1. Skip blank lines
    if (line.trim() === '') {
      i++;
      continue;
    }

    // 2. Fenced code block
    const fence = matchFenceOpen(line);
    if (fence) {
      const codeLines: string[] = [];
      i++;
      const closeRe = new RegExp(`^ {0,3}${fence.char}{${fence.length},}[ \\t]*$`);
      while (i < lines.length && !closeRe.test(lines[i])) {
        const rawCodeLine = lines[i];
        let strip = 0;
        while (
          strip < fence.indent &&
          strip < rawCodeLine.length &&
          rawCodeLine[strip] === ' '
        ) {
          strip++;
        }
        codeLines.push(rawCodeLine.slice(strip));
        i++;
      }
      if (i < lines.length) {
        i++; // consume closing fence
      }
      blocks.push({
        type: 'code_block',
        lang: fence.lang,
        code: codeLines.join('\n'),
      });
      continue;
    }

    // 3. ATX Heading (# ~ ######)
    const heading = matchHeading(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading.level,
        children: parseInline(heading.text),
      });
      i++;
      continue;
    }

    // 4. GFM Table (checked before thematic break so valid table headers + `--- | ---` work cleanly)
    if (isValidTableStart(lines, i)) {
      const headerCells = splitTableRow(lines[i])!;
      const alignments = parseTableAlignments(lines[i + 1], headerCells.length)!;
      const headers = headerCells.map((cell) => parseInline(cell));
      const rows: MarkdownInlineNode[][][] = [];
      i += 2;

      while (i < lines.length) {
        const rowLine = lines[i];
        if (
          rowLine.trim() === '' ||
          matchFenceOpen(rowLine) ||
          matchHeading(rowLine) ||
          isThematicBreak(rowLine) ||
          /^ {0,3}>/.test(rowLine)
        ) {
          break;
        }
        const rowCells = splitTableRow(rowLine);
        if (!rowCells) break;

        const normalizedRow: MarkdownInlineNode[][] = [];
        for (let col = 0; col < alignments.length; col++) {
          normalizedRow.push(parseInline(rowCells[col] ?? ''));
        }
        rows.push(normalizedRow);
        i++;
      }

      blocks.push({
        type: 'table',
        alignments,
        headers,
        rows,
      });
      continue;
    }

    // 5. Thematic break / horizontal rule
    if (isThematicBreak(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // 6. Blockquote
    if (/^ {0,3}>/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^ {0,3}> ?/, ''));
        i++;
      }
      blocks.push({
        type: 'blockquote',
        children: parseBlocks(quoteLines),
      });
      continue;
    }

    // 7. Unordered / Ordered / Task List
    const listMarker = matchListMarker(line);
    if (listMarker && listMarker.indent <= 3) {
      const { node, nextIdx } = parseListBlock(lines, i);
      blocks.push(node);
      i = nextIdx;
      continue;
    }

    // 8. Paragraph (preserves internal single line breaks for backward-compatible plain text)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStarter(lines, i)) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push({
      type: 'paragraph',
      children: parseInline(paraLines.join('\n')),
    });
  }

  return blocks;
}

/**
 * Pure entry point: parses GFM Markdown / historical plain text into a safe,
 * strongly-typed AST (zero raw HTML DOM nodes).
 */
export function parseMarkdown(markdown: string): MarkdownBlockNode[] {
  if (!markdown) return [];
  const normalized = markdown.replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];
  return parseBlocks(normalized.split('\n'));
}

function renderInlinesToHtml(nodes: MarkdownInlineNode[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text':
          return escapeHtml(node.text);
        case 'br':
          return '<br />';
        case 'code':
          return `<code>${escapeHtml(node.text)}</code>`;
        case 'strong':
          return `<strong>${renderInlinesToHtml(node.children)}</strong>`;
        case 'em':
          return `<em>${renderInlinesToHtml(node.children)}</em>`;
        case 'del':
          return `<del>${renderInlinesToHtml(node.children)}</del>`;
        case 'link': {
          const hrefAttr = ` href="${escapeHtml(node.href)}"`;
          const titleAttr = node.title ? ` title="${escapeHtml(node.title)}"` : '';
          const extAttrs = node.isExternal
            ? ' target="_blank" rel="noopener noreferrer"'
            : '';
          return `<a${hrefAttr}${titleAttr}${extAttrs}>${renderInlinesToHtml(node.children)}</a>`;
        }
        case 'unsafe_link':
          return `<span data-blocked-link="true">${renderInlinesToHtml(node.children)}</span>`;
        case 'image': {
          const titleAttr = node.title ? ` title="${escapeHtml(node.title)}"` : '';
          return `<img src="${escapeHtml(node.src)}" alt="${escapeHtml(node.alt)}"${titleAttr} loading="lazy" referrerpolicy="no-referrer" />`;
        }
      }
    })
    .join('');
}

function renderBlocksToHtml(blocks: MarkdownBlockNode[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case 'heading':
          return `<h${block.level}>${renderInlinesToHtml(block.children)}</h${block.level}>`;
        case 'paragraph':
          return `<p>${renderInlinesToHtml(block.children)}</p>`;
        case 'code_block': {
          const langAttr = block.lang ? ` data-lang="${escapeHtml(block.lang)}"` : '';
          return `<pre${langAttr}><code>${escapeHtml(block.code)}</code></pre>`;
        }
        case 'blockquote':
          return `<blockquote>${renderBlocksToHtml(block.children)}</blockquote>`;
        case 'list': {
          const tag = block.ordered ? 'ol' : 'ul';
          const startAttr =
            block.ordered && block.start !== 1 ? ` start="${block.start}"` : '';
          const itemsHtml = block.items
            .map((item) => {
              const checkbox =
                typeof item.checked === 'boolean'
                  ? `<input type="checkbox" disabled readonly${item.checked ? ' checked' : ''} />`
                  : '';
              return `<li>${checkbox}${renderBlocksToHtml(item.children)}</li>`;
            })
            .join('');
          return `<${tag}${startAttr}>${itemsHtml}</${tag}>`;
        }
        case 'table': {
          const ths = block.headers
            .map((cell, idx) => {
              const align = block.alignments[idx];
              const alignAttr = align ? ` data-align="${align}"` : '';
              return `<th${alignAttr}>${renderInlinesToHtml(cell)}</th>`;
            })
            .join('');
          const trs = block.rows
            .map(
              (row) =>
                `<tr>${row
                  .map((cell, idx) => {
                    const align = block.alignments[idx];
                    const alignAttr = align ? ` data-align="${align}"` : '';
                    return `<td${alignAttr}>${renderInlinesToHtml(cell)}</td>`;
                  })
                  .join('')}</tr>`,
            )
            .join('');
          return `<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
        }
        case 'hr':
          return '<hr />';
      }
    })
    .join('');
}

/**
 * Pure test & verification helper: serializes the safe AST into escaped HTML
 * using the exact same parser & URL protocol sanitizer as the React component.
 */
export function renderMarkdownToSafeHtml(markdown: string): string {
  return renderBlocksToHtml(parseMarkdown(markdown));
}

function alignClass(align: MarkdownAlign): string {
  if (align === 'center') return 'text-center';
  if (align === 'right') return 'text-right';
  return 'text-left';
}

function renderInlineNodes(nodes: MarkdownInlineNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return <React.Fragment key={key}>{node.text}</React.Fragment>;
      case 'br':
        return <br key={key} />;
      case 'code':
        return (
          <code
            key={key}
            className="px-1.5 py-0.5 mx-0.5 rounded bg-[#0b0e14] border border-[#232c3d] font-mono text-[11px] text-sky-300 break-words [overflow-wrap:anywhere]"
          >
            {node.text}
          </code>
        );
      case 'strong':
        return (
          <strong key={key} className="font-semibold text-slate-100">
            {renderInlineNodes(node.children, key)}
          </strong>
        );
      case 'em':
        return (
          <em key={key} className="italic text-slate-200">
            {renderInlineNodes(node.children, key)}
          </em>
        );
      case 'del':
        return (
          <del key={key} className="line-through text-slate-400">
            {renderInlineNodes(node.children, key)}
          </del>
        );
      case 'link':
        return (
          <a
            key={key}
            href={node.href}
            title={node.title}
            target={node.isExternal ? '_blank' : undefined}
            rel={node.isExternal ? 'noopener noreferrer' : undefined}
            className="inline text-sky-400 hover:text-sky-300 underline underline-offset-2 decoration-sky-500/45 hover:decoration-sky-300 break-all [overflow-wrap:anywhere] transition-colors"
          >
            {renderInlineNodes(node.children, key)}
            {node.isExternal && (
              <ExternalLink className="inline-block w-2.5 h-2.5 ml-0.5 -mt-0.5 align-middle opacity-75" />
            )}
          </a>
        );
      case 'unsafe_link':
        return (
          <span
            key={key}
            data-testid="markdown-blocked-link"
            data-blocked-link="true"
            title="已拦截不安全协议链接"
            className="text-slate-400 underline decoration-dotted decoration-slate-600 break-words [overflow-wrap:anywhere] cursor-not-allowed"
          >
            {renderInlineNodes(node.children, key)}
          </span>
        );
      case 'image':
        return (
          <img
            key={key}
            src={node.src}
            alt={node.alt}
            title={node.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="max-w-full h-auto rounded-lg border border-[#232c3d] my-1.5 inline-block"
          />
        );
    }
  });
}

function renderListItemContent(
  blocks: MarkdownBlockNode[],
  keyPrefix: string,
): ReactNode {
  if (blocks.length === 0) return null;
  // Tight list rendering when item is a single paragraph ( optionally followed by nested lists )
  if (blocks[0].type === 'paragraph') {
    const firstPara = blocks[0];
    const rest = blocks.slice(1);
    return (
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="leading-relaxed break-words [overflow-wrap:anywhere]">
          {renderInlineNodes(firstPara.children, `${keyPrefix}-p0`)}
        </div>
        {rest.length > 0 && renderBlockNodes(rest, `${keyPrefix}-rest`, true)}
      </div>
    );
  }
  return (
    <div className="min-w-0 flex-1 space-y-2">
      {renderBlockNodes(blocks, keyPrefix, true)}
    </div>
  );
}

function renderBlockNodes(
  blocks: MarkdownBlockNode[],
  keyPrefix: string,
  nested = false,
): ReactNode[] {
  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (block.type) {
      case 'heading': {
        const content = renderInlineNodes(block.children, key);
        const common = 'leading-snug break-words [overflow-wrap:anywhere]';
        if (block.level === 1) {
          return (
            <h1
              key={key}
              className={`text-base sm:text-[17px] font-bold text-slate-50 pb-1.5 border-b border-[#232c3d]/85 ${idx > 0 ? 'pt-1.5' : ''} ${common}`}
            >
              {content}
            </h1>
          );
        }
        if (block.level === 2) {
          return (
            <h2
              key={key}
              className={`text-sm sm:text-[15px] font-semibold text-slate-100 pb-1 border-b border-[#232c3d]/65 ${idx > 0 ? 'pt-1' : ''} ${common}`}
            >
              {content}
            </h2>
          );
        }
        if (block.level === 3) {
          return (
            <h3
              key={key}
              className={`text-[13px] sm:text-sm font-semibold text-slate-100 ${idx > 0 ? 'pt-0.5' : ''} ${common}`}
            >
              {content}
            </h3>
          );
        }
        if (block.level === 4) {
          return (
            <h4
              key={key}
              className={`text-xs sm:text-[13px] font-semibold text-slate-200 ${common}`}
            >
              {content}
            </h4>
          );
        }
        if (block.level === 5) {
          return (
            <h5 key={key} className={`text-xs font-semibold text-slate-300 ${common}`}>
              {content}
            </h5>
          );
        }
        return (
          <h6
            key={key}
            className={`text-[11px] font-semibold uppercase tracking-wider text-slate-400 ${common}`}
          >
            {content}
          </h6>
        );
      }

      case 'paragraph':
        return (
          <p
            key={key}
            className="text-xs sm:text-[13px] text-slate-200 leading-relaxed break-words [overflow-wrap:anywhere]"
          >
            {renderInlineNodes(block.children, key)}
          </p>
        );

      case 'code_block':
        return (
          <div
            key={key}
            className="rounded-lg bg-[#0b0e14] border border-[#232c3d] overflow-hidden min-w-0 max-w-full"
          >
            {block.lang && (
              <div className="px-3 py-1 border-b border-[#232c3d]/80 text-[10px] font-mono uppercase tracking-wider text-slate-400 bg-[#0e131b]">
                {block.lang}
              </div>
            )}
            <pre
              data-testid="markdown-code-block"
              className="p-3 text-[11px] sm:text-xs font-mono text-sky-200 leading-relaxed overflow-x-auto max-w-full whitespace-pre"
            >
              <code>{block.code}</code>
            </pre>
          </div>
        );

      case 'blockquote':
        return (
          <blockquote
            key={key}
            className="border-l-2 border-sky-500/50 bg-[#0b0e14]/60 pl-3.5 pr-3 py-2 rounded-r-lg text-slate-300 space-y-2 min-w-0 max-w-full"
          >
            {renderBlockNodes(block.children, key, true)}
          </blockquote>
        );

      case 'list': {
        const hasTaskItems = block.items.some((it) => typeof it.checked === 'boolean');
        if (block.ordered) {
          return (
            <ol
              key={key}
              start={block.start}
              className={`space-y-1.5 text-xs sm:text-[13px] text-slate-200 min-w-0 ${
                hasTaskItems ? 'list-none pl-0' : 'list-decimal pl-5 marker:text-slate-400 marker:font-mono'
              }`}
            >
              {block.items.map((item, itemIdx) => {
                const itemKey = `${key}-li-${itemIdx}`;
                if (typeof item.checked === 'boolean') {
                  return (
                    <li key={itemKey} className="flex items-start gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={item.checked}
                        disabled
                        readOnly
                        aria-label={item.checked ? '已完成任务项' : '未完成任务项'}
                        className="mt-1 h-3.5 w-3.5 shrink-0 rounded border-[#2d394f] bg-[#0b0e14] accent-sky-400 cursor-default"
                      />
                      {renderListItemContent(item.children, itemKey)}
                    </li>
                  );
                }
                return (
                  <li key={itemKey} className="min-w-0 pl-0.5">
                    {renderListItemContent(item.children, itemKey)}
                  </li>
                );
              })}
            </ol>
          );
        }

        return (
          <ul
            key={key}
            className={`space-y-1.5 text-xs sm:text-[13px] text-slate-200 min-w-0 ${
              hasTaskItems
                ? 'list-none pl-0'
                : nested
                  ? 'list-[circle] pl-5 marker:text-slate-500'
                  : 'list-disc pl-5 marker:text-sky-400/75'
            }`}
          >
            {block.items.map((item, itemIdx) => {
              const itemKey = `${key}-li-${itemIdx}`;
              if (typeof item.checked === 'boolean') {
                return (
                  <li key={itemKey} className="flex items-start gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={item.checked}
                      disabled
                      readOnly
                      aria-label={item.checked ? '已完成任务项' : '未完成任务项'}
                      className="mt-1 h-3.5 w-3.5 shrink-0 rounded border-[#2d394f] bg-[#0b0e14] accent-sky-400 cursor-default"
                    />
                    {renderListItemContent(item.children, itemKey)}
                  </li>
                );
              }
              return (
                <li key={itemKey} className="min-w-0 pl-0.5">
                  {renderListItemContent(item.children, itemKey)}
                </li>
              );
            })}
          </ul>
        );
      }

      case 'table':
        return (
          <div
            key={key}
            data-testid="markdown-table-wrapper"
            className="w-full max-w-full min-w-0 overflow-x-auto rounded-lg border border-[#232c3d] bg-[#0b0e14]/75"
          >
            <table className="min-w-full border-collapse text-xs">
              <thead className="bg-[#161c28] border-b border-[#232c3d] text-slate-100">
                <tr>
                  {block.headers.map((cell, colIdx) => (
                    <th
                      key={`${key}-th-${colIdx}`}
                      className={`px-3 py-2 font-semibold whitespace-nowrap border-r last:border-r-0 border-[#232c3d]/70 ${alignClass(
                        block.alignments[colIdx] ?? null,
                      )}`}
                    >
                      {renderInlineNodes(cell, `${key}-th-${colIdx}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#232c3d]/70">
                {block.rows.map((row, rowIdx) => (
                  <tr
                    key={`${key}-tr-${rowIdx}`}
                    className="odd:bg-[#0b0e14]/45 even:bg-[#11161f]/65 hover:bg-[#161c28]/55 transition-colors"
                  >
                    {row.map((cell, colIdx) => (
                      <td
                        key={`${key}-td-${rowIdx}-${colIdx}`}
                        className={`px-3 py-2 text-slate-300 align-top border-r last:border-r-0 border-[#232c3d]/50 ${alignClass(
                          block.alignments[colIdx] ?? null,
                        )}`}
                      >
                        {renderInlineNodes(cell, `${key}-td-${rowIdx}-${colIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );

      case 'hr':
        return <hr key={key} className="border-0 border-t border-[#232c3d] my-3" />;
    }
  });
}

export type MarkdownViewMode = 'rendered' | 'raw';

export interface MarkdownRendererProps {
  content: string | null | undefined;
  /** Optional section heading rendered on the top-left of the description block */
  title?: string;
  /** Show the lightweight "渲染视图 / 查看原文" toggle on the top-right */
  showToggle?: boolean;
  /** Reset view mode back to `defaultMode` when switching to another ticket/submission */
  resetKey?: string;
  /** Initial view mode (defaults to 'rendered') */
  defaultMode?: MarkdownViewMode;
  /** Placeholder text when content is empty */
  emptyText?: string;
  className?: string;
}

/**
 * Unified GFM Markdown renderer for AgentPM Ticket & Submission descriptions.
 * - Zero `dangerouslySetInnerHTML`: renders pure React elements from a safe AST.
 * - Strict URL protocol allowlist (`http`, `https`, `mailto`, `#`, relative paths).
 * - Mobile-safe overflow containment (`overflow-x-auto` on tables & code blocks, `overflow-wrap:anywhere` on prose/URLs).
 * - Optional lightweight "渲染视图 / 查看原文" segmented toggle with box-attached highlight (zero offset/shift).
 */
export function MarkdownRenderer({
  content,
  title,
  showToggle = false,
  resetKey,
  defaultMode = 'rendered',
  emptyText = '暂无详细描述',
  className = '',
}: MarkdownRendererProps) {
  const [mode, setMode] = useState<MarkdownViewMode>(defaultMode);

  useEffect(() => {
    setMode(defaultMode);
  }, [resetKey, defaultMode]);

  const normalized = useMemo(
    () => (content ? content.replace(/\r\n?/g, '\n') : ''),
    [content],
  );
  const hasContent = normalized.trim().length > 0;
  const ast = useMemo(
    () => (hasContent ? parseBlocks(normalized.split('\n')) : []),
    [hasContent, normalized],
  );

  const showHeader = Boolean(title) || (showToggle && hasContent);

  return (
    <div className={`space-y-2.5 min-w-0 max-w-full ${className}`}>
      {showHeader && (
        <div
          className={`flex items-center gap-2 min-w-0 ${
            title ? 'justify-between' : 'justify-end'
          }`}
        >
          {title && (
            <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider truncate">
              {title}
            </h3>
          )}

          {showToggle && hasContent && (
            <div
              role="group"
              aria-label="描述视图切换"
              data-testid="markdown-view-toggle"
              className="inline-flex items-center p-0.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] shrink-0"
            >
              <button
                type="button"
                data-testid="markdown-mode-rendered"
                data-active={mode === 'rendered' ? 'true' : 'false'}
                aria-pressed={mode === 'rendered'}
                onClick={() => setMode('rendered')}
                className={`inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium leading-none whitespace-nowrap border cursor-pointer ${
                  mode === 'rendered'
                    ? 'bg-sky-500/15 text-sky-300 border-sky-500/45'
                    : 'bg-transparent text-slate-400 hover:text-slate-200 border-transparent'
                }`}
              >
                <Eye className="w-3 h-3 shrink-0" />
                <span>渲染视图</span>
              </button>
              <button
                type="button"
                data-testid="markdown-mode-raw"
                data-active={mode === 'raw' ? 'true' : 'false'}
                aria-pressed={mode === 'raw'}
                onClick={() => setMode('raw')}
                className={`inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium leading-none whitespace-nowrap border cursor-pointer ${
                  mode === 'raw'
                    ? 'bg-sky-500/15 text-sky-300 border-sky-500/45'
                    : 'bg-transparent text-slate-400 hover:text-slate-200 border-transparent'
                }`}
              >
                <Code2 className="w-3 h-3 shrink-0" />
                <span>查看原文</span>
              </button>
            </div>
          )}
        </div>
      )}

      {!hasContent ? (
        <p className="text-xs text-slate-500">{emptyText}</p>
      ) : mode === 'raw' ? (
        <pre
          data-testid="markdown-raw-view"
          className="p-3 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-200 whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed max-w-full overflow-x-auto"
        >
          {normalized}
        </pre>
      ) : (
        <div
          data-testid="markdown-rendered-view"
          className="space-y-2.5 min-w-0 max-w-full"
        >
          {renderBlockNodes(ast, 'md')}
        </div>
      )}
    </div>
  );
}
