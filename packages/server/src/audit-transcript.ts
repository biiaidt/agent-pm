import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {
  normalizeProjectAuditPolicy,
  type AuditorEvidenceSummary,
  type AuditorVerificationResult,
  type ProjectAuditPolicy,
  type VerificationTier,
} from '@agent-pm/shared';

export interface TranscriptLookupConfig {
  transcriptDirs?: string[];
  agyDataDir?: string | null;
  codexHomeDir?: string | null;
  includeDefaultTranscriptDirs?: boolean;
  maxLines?: number;
  maxBytes?: number;
}

export interface ParsedTranscriptStats {
  file_path: string;
  format: 'antigravity' | 'codex' | 'generic';
  tool_call_count: number;
  image_read_count: number;
  tool_names_sample: string[];
  inspected_artifact_ids: string[];
  lines_scanned: number;
  bytes_scanned: number;
  truncated: boolean;
}

const SAFE_CONVERSATION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/;

export function isSafeConversationId(raw: string): boolean {
  const id = raw.trim();
  if (!id || id.length > 200) return false;
  if (id.includes('..') || id.includes('/') || id.includes('\\') || id.includes('\0')) {
    return false;
  }
  return SAFE_CONVERSATION_ID_RE.test(id);
}

const EXCLUDED_NON_VERIFICATION_TOOLS = new Set([
  'send_message',
  'reply',
  'ask_question',
  'update_steps',
  'task_boundary',
  'notify_user',
  'schedule',
  'manage_task',
  'swarm',
  'worker_done',
  'final_answer',
  'submit_audit_verdict',
  'claim_task',
  'heartbeat_run',
  'submit_run_report',
]);

const FILE_OR_IMAGE_READ_TOOLS = new Set([
  'read_file',
  'view_file',
  'view_image',
  'read_image',
  'inspect_image',
  'open_image',
  'load_image',
  'read_resource',
]);

const DIRECT_IMAGE_ONLY_TOOLS = new Set([
  'view_image',
  'read_image',
  'inspect_image',
  'open_image',
  'load_image',
]);

const SHELL_TOOLS = new Set([
  'run_command',
  'shell',
  'shell_command',
  'exec',
  'exec_command',
  'bash',
  'powershell',
  'terminal',
]);

const IMAGE_EXT_PATTERN = /\.(?:png|jpe?g|webp|gif|bmp|tiff?|avif|heic)(?:["'\s?#)\]}>,;]|$)/i;
const ARTIFACT_API_PATTERN = /\/api\/artifacts\/([a-zA-Z0-9_-]{4,120})(?:\/(?:content|download))?/gi;
const SCREENSHOT_PATH_PATTERN =
  /(?:^|[\/\\"'=\s_-])(?:screenshot|screen[-_]?shot|capture|artifacts[\/\\])[a-zA-Z0-9._\/\\-]{0,120}\.(?:png|jpe?g|webp|gif|bmp|avif|heic)/i;
const PURE_COMMUNICATION_SHELL_RE =
  /^\s*(?:rtk\s+)?(?:orca\s+orchestration\s+(?:send|reply|task-update|ask|check)\b|echo\b|true\b|sleep\b)[^&|;]*$/i;
const SHELL_IMAGE_INSPECT_RE =
  /(?:\/api\/artifacts\/[a-zA-Z0-9_-]+|(?:curl|wget|fetch|file|sips|identify|magick|exiftool|python3?|node|stat|ls|sha256sum|shasum|base64|read_file|view_file|view_image|open)\b[\s\S]{0,400}\.(?:png|jpe?g|webp|gif|bmp|avif|heic)\b)/i;

function unwrapQuotedString(raw: unknown): string {
  if (typeof raw !== 'string') {
    if (raw === null || raw === undefined) return '';
    try {
      return JSON.stringify(raw);
    } catch {
      return String(raw);
    }
  }
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed === 'string') return parsed;
    } catch {
      // fall through to raw string
    }
  }
  return trimmed;
}

function normalizeToolName(rawName: string): string {
  let name = rawName.trim().toLowerCase();
  if (name.startsWith('default_api:')) name = name.slice('default_api:'.length);
  if (name.startsWith('functions.')) name = name.slice('functions.'.length);
  if (name.startsWith('tools.')) name = name.slice('tools.'.length);
  return name;
}

function isExcludedNonVerificationTool(toolName: string): boolean {
  if (EXCLUDED_NON_VERIFICATION_TOOLS.has(toolName)) return true;
  for (const excluded of EXCLUDED_NON_VERIFICATION_TOOLS) {
    if (toolName.endsWith(`_${excluded}`) || toolName.endsWith(`:${excluded}`)) {
      return true;
    }
  }
  return false;
}

function stripMcpToolPrefix(name: string): string {
  // e.g. mcp__agent_pm_orchestrator__submit_audit_verdict -> submit_audit_verdict
  const doubleUnderscoreIdx = name.lastIndexOf('__');
  if (name.startsWith('mcp') && doubleUnderscoreIdx !== -1) {
    return name.slice(doubleUnderscoreIdx + 2);
  }
  if (name.startsWith('mcp_')) {
    const parts = name.split('_');
    if (parts.length >= 3) {
      return parts.slice(2).join('_');
    }
  }
  return name;
}

function flattenArgsToText(args: unknown): string {
  if (args === null || args === undefined) return '';
  if (typeof args === 'string') return unwrapQuotedString(args);
  if (typeof args === 'object') {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
      parts.push(`${k}=${unwrapQuotedString(v)}`);
    }
    return parts.join(' ');
  }
  return String(args);
}

function extractArgField(args: unknown, keys: string[]): string {
  if (!args) return '';
  let obj: Record<string, unknown> | null = null;
  if (typeof args === 'string') {
    const unwrapped = unwrapQuotedString(args);
    if (unwrapped.startsWith('{')) {
      try {
        const parsed = JSON.parse(unwrapped) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          obj = parsed as Record<string, unknown>;
        }
      } catch {
        return '';
      }
    }
  } else if (typeof args === 'object' && !Array.isArray(args)) {
    obj = args as Record<string, unknown>;
  }
  if (!obj) return '';
  for (const key of keys) {
    if (key in obj && obj[key] !== undefined && obj[key] !== null) {
      return unwrapQuotedString(obj[key]);
    }
  }
  return '';
}

function collectArtifactIds(text: string, into: Set<string>): void {
  const re = new RegExp(ARTIFACT_API_PATTERN.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match[1] && into.size < 50) {
      into.add(match[1]);
    }
  }
}

interface ExtractedToolCall {
  name: string;
  args: unknown;
}

function extractToolCallsFromRecord(
  record: Record<string, unknown>,
): {
  formatHint: 'antigravity' | 'codex' | 'generic' | null;
  calls: ExtractedToolCall[];
  toolResultImageCount: number;
} {
  const calls: ExtractedToolCall[] = [];
  let formatHint: 'antigravity' | 'codex' | 'generic' | null = null;
  let toolResultImageCount = 0;

  // 1. Antigravity format: { type: "PLANNER_RESPONSE", tool_calls: [{ name, args }] }
  if (Array.isArray(record.tool_calls)) {
    formatHint = 'antigravity';
    for (const tc of record.tool_calls) {
      if (!tc || typeof tc !== 'object') continue;
      const obj = tc as Record<string, unknown>;
      const fn = obj.function && typeof obj.function === 'object' ? (obj.function as Record<string, unknown>) : null;
      const rawName =
        typeof obj.name === 'string'
          ? obj.name
          : typeof obj.tool_name === 'string'
            ? obj.tool_name
            : fn && typeof fn.name === 'string'
              ? fn.name
              : '';
      if (!rawName) continue;
      const args = obj.args ?? obj.arguments ?? obj.input ?? fn?.arguments ?? {};
      calls.push({ name: rawName, args });
    }
  }

  // Direct Antigravity/generic TOOL_CALL line
  if (
    calls.length === 0 &&
    (record.type === 'TOOL_CALL' || record.type === 'tool_call') &&
    (typeof record.tool_name === 'string' || typeof record.name === 'string')
  ) {
    formatHint = record.type === 'TOOL_CALL' ? 'antigravity' : 'generic';
    calls.push({
      name: String(record.tool_name ?? record.name),
      args: record.args ?? record.arguments ?? record.input ?? {},
    });
  }

  // 2. Codex session JSONL format: { type: "response_item", payload: { type: "function_call" | "custom_tool_call" | ... } }
  if (
    record.type === 'response_item' &&
    record.payload &&
    typeof record.payload === 'object' &&
    !Array.isArray(record.payload)
  ) {
    formatHint = 'codex';
    const payload = record.payload as Record<string, unknown>;
    const pType = typeof payload.type === 'string' ? payload.type : '';
    if (
      pType === 'function_call' ||
      pType === 'custom_tool_call' ||
      pType === 'tool_call' ||
      pType === 'mcp_tool_call'
    ) {
      const rawName =
        typeof payload.name === 'string'
          ? payload.name
          : typeof payload.tool_name === 'string'
            ? payload.tool_name
            : '';
      if (rawName) {
        calls.push({
          name: rawName,
          args: payload.arguments ?? payload.input ?? payload.args ?? {},
        });
      }
    } else if (pType === 'function_call_output' || pType === 'custom_tool_call_output') {
      if (Array.isArray(payload.output)) {
        for (const item of payload.output) {
          if (
            item &&
            typeof item === 'object' &&
            ((item as Record<string, unknown>).type === 'input_image' ||
              (item as Record<string, unknown>).type === 'image_url' ||
              (item as Record<string, unknown>).type === 'local_image')
          ) {
            toolResultImageCount += 1;
          }
        }
      }
    }
  }

  // 3. Generic Anthropic/OpenAI JSONL fallback
  if (calls.length === 0) {
    const contentArr = Array.isArray(record.content)
      ? record.content
      : record.message &&
          typeof record.message === 'object' &&
          Array.isArray((record.message as Record<string, unknown>).content)
        ? ((record.message as Record<string, unknown>).content as unknown[])
        : null;
    if (contentArr) {
      for (const block of contentArr) {
        if (!block || typeof block !== 'object') continue;
        const b = block as Record<string, unknown>;
        if (b.type === 'tool_use' && typeof b.name === 'string') {
          formatHint = formatHint ?? 'generic';
          calls.push({ name: b.name, args: b.input ?? b.arguments ?? {} });
        }
      }
    }
    const msgObj =
      record.message && typeof record.message === 'object'
        ? (record.message as Record<string, unknown>)
        : null;
    if (msgObj && Array.isArray(msgObj.tool_calls)) {
      formatHint = formatHint ?? 'generic';
      for (const tc of msgObj.tool_calls) {
        if (!tc || typeof tc !== 'object') continue;
        const obj = tc as Record<string, unknown>;
        const fn =
          obj.function && typeof obj.function === 'object'
            ? (obj.function as Record<string, unknown>)
            : null;
        const rawName =
          typeof obj.name === 'string'
            ? obj.name
            : fn && typeof fn.name === 'string'
              ? fn.name
              : '';
        if (rawName) {
          calls.push({ name: rawName, args: obj.args ?? fn?.arguments ?? {} });
        }
      }
    }
  }

  return { formatHint, calls, toolResultImageCount };
}

function resolveRealInsideRoot(rootDir: string, candidatePath: string): string | null {
  try {
    const rootReal = fs.realpathSync(rootDir);
    const resolved = path.resolve(candidatePath);
    if (resolved !== rootReal && !resolved.startsWith(rootReal + path.sep)) {
      return null;
    }
    if (!fs.existsSync(resolved)) return null;
    const realCandidate = fs.realpathSync(resolved);
    if (realCandidate !== rootReal && !realCandidate.startsWith(rootReal + path.sep)) {
      return null;
    }
    const stat = fs.statSync(realCandidate);
    if (!stat.isFile()) return null;
    return realCandidate;
  } catch {
    return null;
  }
}

function findMatchingFilesInSubtree(
  rootDir: string,
  conversationId: string,
  maxDepth = 4,
  maxEntries = 2000,
): string | null {
  let rootReal: string;
  try {
    rootReal = fs.realpathSync(rootDir);
    if (!fs.statSync(rootReal).isDirectory()) return null;
  } catch {
    return null;
  }

  const matches: Array<{ filePath: string; mtimeMs: number }> = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootReal, depth: 0 }];
  let visited = 0;
  const idLower = conversationId.toLowerCase();

  while (queue.length > 0 && visited < maxEntries) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (++visited > maxEntries) break;
      const fullPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < maxDepth) {
          queue.push({ dir: fullPath, depth: current.depth + 1 });
        }
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
        const lower = entry.name.toLowerCase();
        if (
          lower === `${idLower}.jsonl` ||
          lower.endsWith(`-${idLower}.jsonl`) ||
          lower.endsWith(`_${idLower}.jsonl`)
        ) {
          const safe = resolveRealInsideRoot(rootReal, fullPath);
          if (safe) {
            try {
              matches.push({ filePath: safe, mtimeMs: fs.statSync(safe).mtimeMs });
            } catch {
              // ignore stat race
            }
          }
        }
      }
    }
  }

  if (matches.length === 0) return null;
  matches.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matches[0]!.filePath;
}

function searchAgySessionsRoot(rootDir: string, conversationId: string): string | null {
  let rootReal: string;
  try {
    rootReal = fs.realpathSync(rootDir);
    if (!fs.statSync(rootReal).isDirectory()) return null;
  } catch {
    return null;
  }

  // Direct patterns inside rootDir
  const directCandidates = [
    path.join(rootReal, conversationId, '.system_generated', 'logs', 'transcript.jsonl'),
    path.join(rootReal, 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl'),
    path.join(rootReal, conversationId, 'transcript.jsonl'),
    path.join(rootReal, `${conversationId}.jsonl`),
  ];
  for (const cand of directCandidates) {
    const safe = resolveRealInsideRoot(rootReal, cand);
    if (safe) return safe;
  }

  // Scan 1-level session directories (e.g. agy-sessions/<sessionHash>/brain/<id>/.system_generated/logs/transcript.jsonl)
  const matches: Array<{ filePath: string; mtimeMs: number }> = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(rootReal, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const subCandidates = [
      path.join(rootReal, entry.name, 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl'),
      path.join(rootReal, entry.name, conversationId, '.system_generated', 'logs', 'transcript.jsonl'),
    ];
    for (const cand of subCandidates) {
      const safe = resolveRealInsideRoot(rootReal, cand);
      if (safe) {
        try {
          matches.push({ filePath: safe, mtimeMs: fs.statSync(safe).mtimeMs });
        } catch {
          // ignore
        }
      }
    }
  }
  if (matches.length > 0) {
    matches.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return matches[0]!.filePath;
  }

  // Check Codex sessions nested date layout inside rootDir (or rootDir/sessions)
  const codexSub = path.join(rootReal, 'sessions');
  if (fs.existsSync(codexSub)) {
    const found = findMatchingFilesInSubtree(codexSub, conversationId, 4, 2000);
    if (found) return found;
  }
  return findMatchingFilesInSubtree(rootReal, conversationId, 3, 1000);
}

export function resolveTranscriptSearchRoots(config: TranscriptLookupConfig = {}): {
  agyRoots: string[];
  codexRoots: string[];
} {
  const agyRoots: string[] = [];
  const codexRoots: string[] = [];
  const seenAgy = new Set<string>();
  const seenCodex = new Set<string>();

  const addAgy = (dir: string | null | undefined) => {
    if (!dir) return;
    const trimmed = dir.trim();
    if (!trimmed) return;
    const resolved = path.resolve(trimmed);
    if (!seenAgy.has(resolved)) {
      seenAgy.add(resolved);
      agyRoots.push(resolved);
    }
  };

  const addCodex = (dir: string | null | undefined) => {
    if (!dir) return;
    const trimmed = dir.trim();
    if (!trimmed) return;
    const resolved = path.resolve(trimmed);
    if (!seenCodex.has(resolved)) {
      seenCodex.add(resolved);
      codexRoots.push(resolved);
    }
  };

  if (config.transcriptDirs) {
    for (const d of config.transcriptDirs) addAgy(d);
  }
  const envDirs = process.env.AGENT_PM_TRANSCRIPT_DIRS;
  if (envDirs) {
    for (const d of envDirs.split(path.delimiter)) addAgy(d);
  }

  addAgy(config.agyDataDir ?? process.env.AGENT_PM_AGY_DATA_DIR);

  const codexHome = config.codexHomeDir ?? process.env.CODEX_HOME;
  if (codexHome && codexHome.trim()) {
    addCodex(path.join(codexHome.trim(), 'sessions'));
    addCodex(codexHome.trim());
  }

  if (config.includeDefaultTranscriptDirs !== false) {
    const home = os.homedir();
    if (home) {
      // macOS Orca AGY sessions
      addAgy(path.join(home, 'Library', 'Application Support', 'orca', 'agy-sessions'));
      // Linux / XDG Orca AGY sessions
      addAgy(path.join(home, '.config', 'orca', 'agy-sessions'));
      addAgy(path.join(home, '.local', 'share', 'orca', 'agy-sessions'));
      // Standard Antigravity brain directory
      addAgy(path.join(home, '.gemini', 'antigravity', 'brain'));
      // Standard Codex sessions directory
      addCodex(path.join(home, '.codex', 'sessions'));
    }
    if (process.env.APPDATA) {
      addAgy(path.join(process.env.APPDATA, 'orca', 'agy-sessions'));
      addAgy(path.join(process.env.APPDATA, 'antigravity', 'brain'));
    }
    if (process.env.LOCALAPPDATA) {
      addAgy(path.join(process.env.LOCALAPPDATA, 'orca', 'agy-sessions'));
    }
  }

  return { agyRoots, codexRoots };
}

export function findLocalTranscriptPath(
  conversationId: string,
  config: TranscriptLookupConfig = {},
): string | null {
  if (!isSafeConversationId(conversationId)) {
    return null;
  }
  const id = conversationId.trim();
  const { agyRoots, codexRoots } = resolveTranscriptSearchRoots(config);

  for (const root of agyRoots) {
    if (!fs.existsSync(root)) continue;
    const found = searchAgySessionsRoot(root, id);
    if (found) return found;
  }

  for (const root of codexRoots) {
    if (!fs.existsSync(root)) continue;
    const found = findMatchingFilesInSubtree(root, id, 4, 2000);
    if (found) return found;
  }

  return null;
}

/**
 * Strictly read-only, streaming line-by-line parser for Antigravity / Orca / Codex transcript JSONL files.
 * Never loads the entire file into memory, preventing OOM on large sessions.
 */
export async function parseTranscriptFileStream(
  filePath: string,
  options: { maxLines?: number; maxBytes?: number } = {},
): Promise<ParsedTranscriptStats> {
  const maxLines = options.maxLines ?? 200_000;
  const maxBytes = options.maxBytes ?? 256 * 1024 * 1024;

  let toolCallCount = 0;
  let imageReadCount = 0;
  let linesScanned = 0;
  let bytesScanned = 0;
  let truncated = false;
  let detectedFormat: 'antigravity' | 'codex' | 'generic' = 'generic';
  const toolNamesSample = new Set<string>();
  const inspectedArtifactIds = new Set<string>();

  const stream = fs.createReadStream(filePath, {
    encoding: 'utf8',
    highWaterMark: 64 * 1024,
  });
  const rl = readline.createInterface({
    input: stream,
    crlfDelay: Infinity,
  });

  try {
    for await (const rawLine of rl) {
      linesScanned += 1;
      bytesScanned += Buffer.byteLength(rawLine, 'utf8') + 1;
      if (linesScanned > maxLines || bytesScanned > maxBytes) {
        truncated = true;
        break;
      }

      const trimmed = rawLine.trim();
      if (!trimmed || !trimmed.startsWith('{')) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;

      const { formatHint, calls, toolResultImageCount } = extractToolCallsFromRecord(
        parsed as Record<string, unknown>,
      );
      if (formatHint && detectedFormat === 'generic') {
        detectedFormat = formatHint;
      }
      if (toolResultImageCount > 0) {
        imageReadCount += toolResultImageCount;
      }

      for (const call of calls) {
        const normalizedName = normalizeToolName(call.name);
        let effectiveToolName = normalizedName;

        // Unwrap call_mcp_tool({ ServerName, ToolName, Arguments })
        if (normalizedName === 'call_mcp_tool') {
          const mcpTool = extractArgField(call.args, ['ToolName', 'tool_name', 'toolName', 'name']);
          if (mcpTool) {
            effectiveToolName = normalizeToolName(mcpTool);
          }
        } else {
          effectiveToolName = stripMcpToolPrefix(normalizedName);
        }

        if (isExcludedNonVerificationTool(effectiveToolName)) {
          continue;
        }

        const argsText = flattenArgsToText(call.args);

        // Exclude pure orchestration/messaging shell commands (e.g., `orca orchestration send`)
        if (SHELL_TOOLS.has(effectiveToolName)) {
          const cmd =
            extractArgField(call.args, ['CommandLine', 'command', 'cmd', 'script', 'input']) ||
            argsText;
          if (PURE_COMMUNICATION_SHELL_RE.test(cmd.trim())) {
            continue;
          }
        }

        // Count as real verification tool call
        toolCallCount += 1;
        if (toolNamesSample.size < 15) {
          toolNamesSample.add(effectiveToolName);
        }
        collectArtifactIds(argsText, inspectedArtifactIds);

        // Determine if this call performed real image / visual artifact inspection
        let isImageInspection = false;
        if (DIRECT_IMAGE_ONLY_TOOLS.has(effectiveToolName)) {
          isImageInspection = true;
        } else if (FILE_OR_IMAGE_READ_TOOLS.has(effectiveToolName)) {
          const targetPath =
            extractArgField(call.args, ['Path', 'path', 'AbsolutePath', 'file_path', 'Uri', 'uri']) ||
            argsText;
          if (
            IMAGE_EXT_PATTERN.test(targetPath) ||
            /\/api\/artifacts\/[a-zA-Z0-9_-]+/i.test(targetPath) ||
            SCREENSHOT_PATH_PATTERN.test(targetPath)
          ) {
            isImageInspection = true;
          }
        } else if (SHELL_TOOLS.has(effectiveToolName)) {
          const cmd =
            extractArgField(call.args, ['CommandLine', 'command', 'cmd', 'script', 'input']) ||
            argsText;
          if (SHELL_IMAGE_INSPECT_RE.test(cmd)) {
            isImageInspection = true;
          }
        } else if (
          /(?:screenshot|image|artifact|visual|capture)/i.test(effectiveToolName) ||
          IMAGE_EXT_PATTERN.test(argsText) ||
          /\/api\/artifacts\/[a-zA-Z0-9_-]+/i.test(argsText)
        ) {
          // Exclude metadata-only task detail lookups unless they explicitly fetch an image/artifact
          if (
            effectiveToolName !== 'get_task_detail' &&
            effectiveToolName !== 'get_run_audit_gate' &&
            effectiveToolName !== 'get_project_snapshot'
          ) {
            isImageInspection = true;
          }
        }

        if (isImageInspection) {
          imageReadCount += 1;
        }
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }

  return {
    file_path: filePath,
    format: detectedFormat,
    tool_call_count: toolCallCount,
    image_read_count: imageReadCount,
    tool_names_sample: Array.from(toolNamesSample),
    inspected_artifact_ids: Array.from(inspectedArtifactIds),
    lines_scanned: linesScanned,
    bytes_scanned: bytesScanned,
    truncated,
  };
}

export interface EvaluateAuditorVerificationInput {
  auditorConversationId?: string | null;
  runConversationId: string;
  auditPolicy?: ProjectAuditPolicy | null;
  effectiveTier?: VerificationTier | null;
  screenshotArtifactCount: number;
  auditorEvidenceSummary?: AuditorEvidenceSummary | null;
  transcriptLookupConfig?: TranscriptLookupConfig;
}

export async function evaluateAuditorVerification(
  input: EvaluateAuditorVerificationInput,
): Promise<AuditorVerificationResult> {
  const policy = normalizeProjectAuditPolicy(input.auditPolicy);
  const rawAuditorId = input.auditorConversationId ?? '';
  const auditorId = rawAuditorId.trim();
  const runConvId = input.runConversationId.trim();
  const requiresImageInspection =
    input.screenshotArtifactCount > 0 || input.effectiveTier === 'live-ui-verified';

  const blockingReasons: string[] = [];
  const warnings: string[] = [];
  const remediation: string[] = [];

  // 1. Empty auditor_conversation_id
  if (!auditorId) {
    blockingReasons.push(
      'auditor_conversation_id is required when submitting a passing audit verdict.',
    );
    remediation.push(
      'Provide the independent blind-audit session ID in auditor_conversation_id (must differ from the worker run.conversation_id).',
    );
    return {
      auditor_conversation_id: null,
      transcript_found: false,
      tool_call_count: 0,
      image_read_count: 0,
      self_audit_conflict: false,
      source: 'not_provided',
      requires_image_inspection: requiresImageInspection,
      screenshot_artifact_count: input.screenshotArtifactCount,
      allowed_to_pass: false,
      error_code: 'AUDITOR_CONVERSATION_ID_REQUIRED',
      tool_names_sample: [],
      inspected_artifact_ids: [],
      transcript_format: null,
      blocking_reasons: blockingReasons,
      warnings,
      remediation,
    };
  }

  // 2. Same-session self-audit conflict (case/whitespace normalized)
  if (runConvId && auditorId.toLowerCase() === runConvId.toLowerCase()) {
    blockingReasons.push(
      `Self-audit forbidden: auditor_conversation_id "${auditorId}" matches worker run.conversation_id "${runConvId}".`,
    );
    remediation.push(
      'Execute the 3-axis blind audit in a separate, independent auditor conversation and pass that auditor session ID in auditor_conversation_id.',
    );
    return {
      auditor_conversation_id: auditorId,
      transcript_found: false,
      tool_call_count: 0,
      image_read_count: 0,
      self_audit_conflict: true,
      source: 'not_provided',
      requires_image_inspection: requiresImageInspection,
      screenshot_artifact_count: input.screenshotArtifactCount,
      allowed_to_pass: false,
      error_code: 'SELF_AUDIT_FORBIDDEN',
      tool_names_sample: [],
      inspected_artifact_ids: [],
      transcript_format: null,
      blocking_reasons: blockingReasons,
      warnings,
      remediation,
    };
  }

  // 3. Path traversal & character safety validation
  if (!isSafeConversationId(auditorId)) {
    blockingReasons.push(
      'Invalid auditor_conversation_id: contains disallowed path characters or traversal sequences.',
    );
    remediation.push(
      'Pass a valid session/conversation ID matching ^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$ without path separators or "..".',
    );
    return {
      auditor_conversation_id: auditorId,
      transcript_found: false,
      tool_call_count: 0,
      image_read_count: 0,
      self_audit_conflict: false,
      source: 'invalid_id',
      requires_image_inspection: requiresImageInspection,
      screenshot_artifact_count: input.screenshotArtifactCount,
      allowed_to_pass: false,
      error_code: 'INVALID_AUDITOR_CONVERSATION_ID',
      tool_names_sample: [],
      inspected_artifact_ids: [],
      transcript_format: null,
      blocking_reasons: blockingReasons,
      warnings,
      remediation,
    };
  }

  // 4. Local transcript streaming lookup — authoritative whenever present on disk!
  const localPath = findLocalTranscriptPath(auditorId, input.transcriptLookupConfig);
  if (localPath) {
    const parsed = await parseTranscriptFileStream(localPath, {
      maxLines: input.transcriptLookupConfig?.maxLines,
      maxBytes: input.transcriptLookupConfig?.maxBytes,
    });

    if (
      input.auditorEvidenceSummary &&
      (input.auditorEvidenceSummary.tool_call_count > parsed.tool_call_count ||
        input.auditorEvidenceSummary.image_read_count > parsed.image_read_count)
    ) {
      warnings.push(
        `Caller-supplied auditor_evidence_summary (tools=${input.auditorEvidenceSummary.tool_call_count}, images=${input.auditorEvidenceSummary.image_read_count}) exceeded local transcript counts (tools=${parsed.tool_call_count}, images=${parsed.image_read_count}); authoritative local transcript counts enforced.`,
      );
    }

    let errorCode: string | null = null;
    if (parsed.tool_call_count < 1) {
      errorCode = 'AUDITOR_ZERO_TOOL_CALLS';
      blockingReasons.push(
        `Blind audit transcript for "${auditorId}" recorded 0 real verification tool calls (messaging/submission-only calls do not count).`,
      );
      remediation.push(
        'Inspect the worker transcript, artifacts, test outputs, or git diff with real verification tools (read_file, run_command, get_task_detail, etc.) before calling submit_audit_verdict(decision="pass").',
      );
    } else if (requiresImageInspection && parsed.image_read_count < 1) {
      errorCode = 'AUDITOR_NO_IMAGE_INSPECTION';
      blockingReasons.push(
        `Run requires visual inspection (screenshots=${input.screenshotArtifactCount}, tier=${input.effectiveTier ?? 'none'}), but blind audit transcript for "${auditorId}" recorded 0 image/screenshot reads.`,
      );
      remediation.push(
        'Download/open and visually inspect at least one uploaded screenshot artifact (via read_file/view_file/view_image on .png/.jpg/.webp or /api/artifacts/<id>) in the auditor session before approving.',
      );
    }

    return {
      auditor_conversation_id: auditorId,
      transcript_found: true,
      tool_call_count: parsed.tool_call_count,
      image_read_count: parsed.image_read_count,
      self_audit_conflict: false,
      source: 'local_transcript',
      requires_image_inspection: requiresImageInspection,
      screenshot_artifact_count: input.screenshotArtifactCount,
      allowed_to_pass: errorCode === null,
      error_code: errorCode,
      tool_names_sample: parsed.tool_names_sample,
      inspected_artifact_ids: parsed.inspected_artifact_ids,
      transcript_format: parsed.format,
      blocking_reasons: blockingReasons,
      warnings,
      remediation,
    };
  }

  // 5. Cross-host fallback when local transcript is not on this machine
  if (input.auditorEvidenceSummary) {
    const summary = input.auditorEvidenceSummary;
    const toolCount = summary.tool_call_count;
    const imageCount = summary.image_read_count ?? 0;
    let errorCode: string | null = null;

    if (toolCount < 1) {
      errorCode = 'AUDITOR_ZERO_TOOL_CALLS';
      blockingReasons.push(
        `Cross-host auditor_evidence_summary for "${auditorId}" reported 0 verification tool calls.`,
      );
      remediation.push(
        'Execute real evidence verification tool calls in the blind auditor session and report accurate tool_call_count >= 1 in auditor_evidence_summary.',
      );
    } else if (requiresImageInspection && imageCount < 1) {
      errorCode = 'AUDITOR_NO_IMAGE_INSPECTION';
      blockingReasons.push(
        `Run requires visual inspection (screenshots=${input.screenshotArtifactCount}, tier=${input.effectiveTier ?? 'none'}), but cross-host auditor_evidence_summary reported image_read_count=0.`,
      );
      remediation.push(
        'Visually inspect at least one screenshot artifact in the blind auditor session and report image_read_count >= 1 with inspected_artifact_ids.',
      );
    }

    return {
      auditor_conversation_id: auditorId,
      transcript_found: false,
      tool_call_count: toolCount,
      image_read_count: imageCount,
      self_audit_conflict: false,
      source: 'cross_host_summary',
      requires_image_inspection: requiresImageInspection,
      screenshot_artifact_count: input.screenshotArtifactCount,
      allowed_to_pass: errorCode === null,
      error_code: errorCode,
      tool_names_sample: [],
      inspected_artifact_ids: summary.inspected_artifact_ids ?? [],
      transcript_format: null,
      blocking_reasons: blockingReasons,
      warnings,
      remediation,
    };
  }

  // 6. Local transcript unavailable and no auditor_evidence_summary supplied
  if (policy.transcript_verification_mode === 'warn_if_unavailable') {
    warnings.push(
      `Local transcript for "${auditorId}" was not found on this host and no auditor_evidence_summary was provided; permitted only because project audit_policy.transcript_verification_mode="warn_if_unavailable".`,
    );
    return {
      auditor_conversation_id: auditorId,
      transcript_found: false,
      tool_call_count: 0,
      image_read_count: 0,
      self_audit_conflict: false,
      source: 'unavailable',
      requires_image_inspection: requiresImageInspection,
      screenshot_artifact_count: input.screenshotArtifactCount,
      allowed_to_pass: true,
      error_code: null,
      tool_names_sample: [],
      inspected_artifact_ids: [],
      transcript_format: null,
      blocking_reasons: [],
      warnings,
      remediation: [],
    };
  }

  blockingReasons.push(
    `Local transcript for auditor_conversation_id "${auditorId}" could not be located on this host, and no cross-host auditor_evidence_summary was provided.`,
  );
  remediation.push(
    'Either run the blind audit on a host whose transcript directory is accessible via AGENT_PM_TRANSCRIPT_DIRS / standard session paths, or submit structured auditor_evidence_summary ({ tool_call_count, image_read_count, inspected_artifact_ids, transcript_host, transcript_path_redacted }).',
  );
  return {
    auditor_conversation_id: auditorId,
    transcript_found: false,
    tool_call_count: 0,
    image_read_count: 0,
    self_audit_conflict: false,
    source: 'unavailable',
    requires_image_inspection: requiresImageInspection,
    screenshot_artifact_count: input.screenshotArtifactCount,
    allowed_to_pass: false,
    error_code: 'AUDITOR_TRANSCRIPT_UNVERIFIED',
    tool_names_sample: [],
    inspected_artifact_ids: [],
    transcript_format: null,
    blocking_reasons: blockingReasons,
    warnings,
    remediation,
  };
}
