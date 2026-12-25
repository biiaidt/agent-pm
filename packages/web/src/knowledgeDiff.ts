import type {
  ContextBlockDTO,
  ContextCardDTO,
  KnowledgeAppliesTo,
  KnowledgeKind,
  KnowledgeProposalAction,
  KnowledgeProposalDTO,
  KnowledgeProposalStatus,
} from '@agent-pm/shared';

// --- Tier & Kind Metadata (APM-26) ---

export type KnowledgeTierId = 'L0' | 'L1' | 'L2' | 'L3';

export interface KnowledgeTierMeta {
  id: KnowledgeTierId;
  shortLabel: string;
  label: string;
  description: string;
  kinds: KnowledgeKind[];
  badgeText: string;
  badgeBg: string;
  badgeBorder: string;
  accentDot: string;
}

export const KNOWLEDGE_TIERS: readonly KnowledgeTierMeta[] = [
  {
    id: 'L0',
    shortLabel: 'L0',
    label: 'L0 红线',
    description: '不可违背的安全与生产约束',
    kinds: ['redline'],
    badgeText: 'text-rose-300',
    badgeBg: 'bg-rose-500/15',
    badgeBorder: 'border-rose-500/35',
    accentDot: 'bg-rose-400',
  },
  {
    id: 'L1',
    shortLabel: 'L1',
    label: 'L1 拓扑',
    description: '系统架构、仓库地图与模块边界',
    kinds: ['topology'],
    badgeText: 'text-sky-300',
    badgeBg: 'bg-sky-500/15',
    badgeBorder: 'border-sky-500/35',
    accentDot: 'bg-sky-400',
  },
  {
    id: 'L2',
    shortLabel: 'L2',
    label: 'L2 避坑与决策',
    description: '高频踩坑经验与关键架构决策',
    kinds: ['pitfall', 'decision'],
    badgeText: 'text-amber-300',
    badgeBg: 'bg-amber-500/15',
    badgeBorder: 'border-amber-500/35',
    accentDot: 'bg-amber-400',
  },
  {
    id: 'L3',
    shortLabel: 'L3',
    label: 'L3 手册',
    description: '操作手册、构建验证流程与术语表',
    kinds: ['playbook', 'glossary'],
    badgeText: 'text-indigo-300',
    badgeBg: 'bg-indigo-500/15',
    badgeBorder: 'border-indigo-500/35',
    accentDot: 'bg-indigo-400',
  },
] as const;

export const KNOWLEDGE_KIND_META: Record<
  KnowledgeKind,
  {
    label: string;
    tier: KnowledgeTierId;
    tierLabel: string;
    text: string;
    bg: string;
    border: string;
  }
> = {
  redline: {
    label: '红线',
    tier: 'L0',
    tierLabel: 'L0 红线',
    text: 'text-rose-300',
    bg: 'bg-rose-500/15',
    border: 'border-rose-500/35',
  },
  topology: {
    label: '拓扑',
    tier: 'L1',
    tierLabel: 'L1 拓扑',
    text: 'text-sky-300',
    bg: 'bg-sky-500/15',
    border: 'border-sky-500/35',
  },
  pitfall: {
    label: '避坑',
    tier: 'L2',
    tierLabel: 'L2 避坑',
    text: 'text-amber-300',
    bg: 'bg-amber-500/15',
    border: 'border-amber-500/35',
  },
  decision: {
    label: '决策',
    tier: 'L2',
    tierLabel: 'L2 决策',
    text: 'text-orange-300',
    bg: 'bg-orange-500/15',
    border: 'border-orange-500/35',
  },
  playbook: {
    label: '手册',
    tier: 'L3',
    tierLabel: 'L3 手册',
    text: 'text-indigo-300',
    bg: 'bg-indigo-500/15',
    border: 'border-indigo-500/35',
  },
  glossary: {
    label: '术语',
    tier: 'L3',
    tierLabel: 'L3 术语',
    text: 'text-teal-300',
    bg: 'bg-teal-500/15',
    border: 'border-teal-500/35',
  },
};

export const KNOWLEDGE_PROPOSAL_ACTION_META: Record<
  KnowledgeProposalAction,
  { label: string; text: string; bg: string; border: string }
> = {
  create: {
    label: '新建条目',
    text: 'text-emerald-300',
    bg: 'bg-emerald-500/15',
    border: 'border-emerald-500/35',
  },
  update: {
    label: '更新条目',
    text: 'text-sky-300',
    bg: 'bg-sky-500/15',
    border: 'border-sky-500/35',
  },
  deprecate: {
    label: '申请废弃',
    text: 'text-rose-300',
    bg: 'bg-rose-500/15',
    border: 'border-rose-500/35',
  },
};

export const KNOWLEDGE_PROPOSAL_STATUS_META: Record<
  KnowledgeProposalStatus,
  { label: string; text: string; bg: string; border: string }
> = {
  pending: {
    label: '待审阅',
    text: 'text-amber-300',
    bg: 'bg-amber-500/15',
    border: 'border-amber-500/35',
  },
  approved: {
    label: '已采纳',
    text: 'text-emerald-300',
    bg: 'bg-emerald-500/15',
    border: 'border-emerald-500/35',
  },
  rejected: {
    label: '已驳回',
    text: 'text-rose-300',
    bg: 'bg-rose-500/15',
    border: 'border-rose-500/35',
  },
  withdrawn: {
    label: '已撤回',
    text: 'text-zinc-400',
    bg: 'bg-zinc-500/15',
    border: 'border-zinc-600/40',
  },
};

export const REVISION_CHANGE_TYPE_LABELS: Record<string, string> = {
  create: '新建',
  update: '直接编辑',
  proposal_approved: '提案采纳',
  deprecate: '标记废弃',
  reactivate: '恢复生效',
};

export function getKnowledgeTierId(kind: KnowledgeKind): KnowledgeTierId {
  return KNOWLEDGE_KIND_META[kind]?.tier ?? 'L3';
}

export interface TierCardGroup {
  tier: KnowledgeTierMeta;
  cards: ContextCardDTO[];
}

export function groupContextCardsByTier(
  cards: readonly ContextCardDTO[],
): TierCardGroup[] {
  const buckets: Record<KnowledgeTierId, ContextCardDTO[]> = {
    L0: [],
    L1: [],
    L2: [],
    L3: [],
  };
  for (const card of cards) {
    const tierId = getKnowledgeTierId(card.kind);
    buckets[tierId].push(card);
  }
  return KNOWLEDGE_TIERS.map((tier) => ({
    tier,
    cards: buckets[tier.id],
  }));
}

// --- Zero-Dependency Pure TS Line-Level LCS Unified Diff ---

export type DiffLineType = 'context' | 'add' | 'remove';

export interface UnifiedDiffLine {
  type: DiffLineType;
  text: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface UnifiedDiffHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  header: string;
  lines: UnifiedDiffLine[];
}

export interface UnifiedDiffResult {
  lines: UnifiedDiffLine[];
  hunks: UnifiedDiffHunk[];
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
  hasChanges: boolean;
}

const MAX_LCS_CELLS = 400_000;

function splitNormalizedLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n?/g, '\n');
  return normalized.split('\n');
}

function diffMiddleExactLcs(
  a: readonly string[],
  b: readonly string[],
  oldBase: number,
  newBase: number,
): UnifiedDiffLine[] {
  const n = a.length;
  const m = b.length;
  const stride = m + 1;
  const dp = new Int32Array((n + 1) * stride);

  for (let i = n - 1; i >= 0; i--) {
    const rowOff = i * stride;
    const nextRowOff = (i + 1) * stride;
    const lineA = a[i];
    for (let j = m - 1; j >= 0; j--) {
      if (lineA === b[j]) {
        dp[rowOff + j] = dp[nextRowOff + j + 1] + 1;
      } else {
        const down = dp[nextRowOff + j];
        const right = dp[rowOff + j + 1];
        dp[rowOff + j] = down >= right ? down : right;
      }
    }
  }

  const out: UnifiedDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({
        type: 'context',
        text: a[i],
        oldLineNumber: oldBase + i,
        newLineNumber: newBase + j,
      });
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      out.push({
        type: 'remove',
        text: a[i],
        oldLineNumber: oldBase + i,
        newLineNumber: null,
      });
      i++;
    } else {
      out.push({
        type: 'add',
        text: b[j],
        oldLineNumber: null,
        newLineNumber: newBase + j,
      });
      j++;
    }
  }
  while (i < n) {
    out.push({
      type: 'remove',
      text: a[i],
      oldLineNumber: oldBase + i,
      newLineNumber: null,
    });
    i++;
  }
  while (j < m) {
    out.push({
      type: 'add',
      text: b[j],
      oldLineNumber: null,
      newLineNumber: newBase + j,
    });
    j++;
  }
  return out;
}

/**
 * Linear-memory greedy anchor fallback used only when a single middle diff
 * block exceeds `MAX_LCS_CELLS` (e.g. >630x630 totally different lines), so the
 * browser stays responsive on arbitrarily large documents.
 */
function diffMiddleFallback(
  a: readonly string[],
  b: readonly string[],
  oldBase: number,
  newBase: number,
): UnifiedDiffLine[] {
  const bPositions = new Map<string, number[]>();
  for (let j = 0; j < b.length; j++) {
    const arr = bPositions.get(b[j]);
    if (arr) arr.push(j);
    else bPositions.set(b[j], [j]);
  }

  const out: UnifiedDiffLine[] = [];
  let i = 0;
  let j = 0;

  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({
        type: 'context',
        text: a[i],
        oldLineNumber: oldBase + i,
        newLineNumber: newBase + j,
      });
      i++;
      j++;
      continue;
    }

    const candidates = bPositions.get(a[i]);
    let matchedJ = -1;
    if (candidates) {
      for (const pos of candidates) {
        if (pos >= j && pos - j <= 32) {
          matchedJ = pos;
          break;
        }
      }
    }

    if (matchedJ !== -1) {
      while (j < matchedJ) {
        out.push({
          type: 'add',
          text: b[j],
          oldLineNumber: null,
          newLineNumber: newBase + j,
        });
        j++;
      }
    } else {
      out.push({
        type: 'remove',
        text: a[i],
        oldLineNumber: oldBase + i,
        newLineNumber: null,
      });
      i++;
    }
  }

  while (i < a.length) {
    out.push({
      type: 'remove',
      text: a[i],
      oldLineNumber: oldBase + i,
      newLineNumber: null,
    });
    i++;
  }
  while (j < b.length) {
    out.push({
      type: 'add',
      text: b[j],
      oldLineNumber: null,
      newLineNumber: newBase + j,
    });
    j++;
  }
  return out;
}

function buildHunks(
  lines: readonly UnifiedDiffLine[],
  contextLines: number,
): UnifiedDiffHunk[] {
  const changeIndices: number[] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    if (lines[idx].type !== 'context') {
      changeIndices.push(idx);
    }
  }
  if (changeIndices.length === 0) return [];

  const ranges: Array<{ start: number; end: number }> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(lines.length - 1, idx + contextLines);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  return ranges.map(({ start, end }) => {
    const slice = lines.slice(start, end + 1);
    let oldStart = 0;
    let newStart = 0;
    let oldCount = 0;
    let newCount = 0;
    for (const ln of slice) {
      if (ln.oldLineNumber !== null) {
        if (oldStart === 0) oldStart = ln.oldLineNumber;
        oldCount++;
      }
      if (ln.newLineNumber !== null) {
        if (newStart === 0) newStart = ln.newLineNumber;
        newCount++;
      }
    }
    return {
      oldStart,
      oldCount,
      newStart,
      newCount,
      header: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
      lines: slice,
    };
  });
}

/**
 * Pure TypeScript zero-dependency line-level LCS unified diff.
 * Trims common prefix/suffix first, then runs exact DP LCS on the differing slice.
 */
export function computeUnifiedDiff(
  beforeText: string,
  afterText: string,
  options: { contextLines?: number } = {},
): UnifiedDiffResult {
  const contextLines = Math.max(0, options.contextLines ?? 3);
  const a = splitNormalizedLines(beforeText);
  const b = splitNormalizedLines(afterText);

  let prefixLen = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefixLen < minLen && a[prefixLen] === b[prefixLen]) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    a[a.length - 1 - suffixLen] === b[b.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const lines: UnifiedDiffLine[] = [];

  for (let i = 0; i < prefixLen; i++) {
    lines.push({
      type: 'context',
      text: a[i],
      oldLineNumber: i + 1,
      newLineNumber: i + 1,
    });
  }

  const midA = a.slice(prefixLen, a.length - suffixLen);
  const midB = b.slice(prefixLen, b.length - suffixLen);

  if (midA.length > 0 || midB.length > 0) {
    const midLines =
      midA.length * midB.length <= MAX_LCS_CELLS
        ? diffMiddleExactLcs(midA, midB, prefixLen + 1, prefixLen + 1)
        : diffMiddleFallback(midA, midB, prefixLen + 1, prefixLen + 1);
    for (const ln of midLines) {
      lines.push(ln);
    }
  }

  for (let k = 0; k < suffixLen; k++) {
    const oldIdx = a.length - suffixLen + k;
    const newIdx = b.length - suffixLen + k;
    lines.push({
      type: 'context',
      text: a[oldIdx],
      oldLineNumber: oldIdx + 1,
      newLineNumber: newIdx + 1,
    });
  }

  let addedCount = 0;
  let removedCount = 0;
  let unchangedCount = 0;
  for (const ln of lines) {
    if (ln.type === 'add') addedCount++;
    else if (ln.type === 'remove') removedCount++;
    else unchangedCount++;
  }

  const hunks = buildHunks(lines, contextLines);

  return {
    lines,
    hunks,
    addedCount,
    removedCount,
    unchangedCount,
    hasChanges: addedCount > 0 || removedCount > 0,
  };
}

// --- Proposal Metadata Change Pills (AC-3) ---

export interface MetadataChangePill {
  field: string;
  label: string;
  before: string;
  after: string;
  severity: 'high' | 'normal';
}

export interface ProposalMetadataComparable {
  title: string;
  kind: KnowledgeKind;
  priority: number;
  category: string;
  one_liner: string;
  summary: string;
  tags: string[];
  applies_to: KnowledgeAppliesTo;
  source_task_keys: string[];
  superseded_by: string | null;
}

function normalizeListDisplay(list: readonly string[]): string {
  const clean = [...list].map((s) => s.trim()).filter(Boolean).sort();
  return clean.length > 0 ? clean.join(', ') : '（空）';
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  const normA = Array.from(new Set(a.map((s) => s.trim()).filter(Boolean))).sort();
  const normB = Array.from(new Set(b.map((s) => s.trim()).filter(Boolean))).sort();
  if (normA.length !== normB.length) return false;
  return normA.every((v, idx) => v === normB[idx]);
}

/**
 * Computes metadata change pills between the existing knowledge block and an
 * incoming update proposal (or edited override), flagging sensitive changes
 * (kind/tier, priority, title, applies_to.repos) as high severity so admins
 * catch accidental AI mutations at a glance.
 */
export function computeProposalMetadataChanges(
  current: Pick<
    ContextBlockDTO,
    | 'title'
    | 'kind'
    | 'priority'
    | 'category'
    | 'one_liner'
    | 'summary'
    | 'tags'
    | 'applies_to'
    | 'source_task_keys'
    | 'superseded_by'
  >,
  proposed: ProposalMetadataComparable | KnowledgeProposalDTO,
): MetadataChangePill[] {
  const pills: MetadataChangePill[] = [];

  if (current.kind !== proposed.kind) {
    const beforeMeta = KNOWLEDGE_KIND_META[current.kind];
    const afterMeta = KNOWLEDGE_KIND_META[proposed.kind];
    pills.push({
      field: 'kind',
      label: '层级/类型',
      before: beforeMeta ? beforeMeta.tierLabel : current.kind,
      after: afterMeta ? afterMeta.tierLabel : proposed.kind,
      severity: 'high',
    });
  }

  if (current.priority !== proposed.priority) {
    pills.push({
      field: 'priority',
      label: '优先级',
      before: `P${current.priority}`,
      after: `P${proposed.priority}`,
      severity: 'high',
    });
  }

  if (current.title.trim() !== proposed.title.trim()) {
    pills.push({
      field: 'title',
      label: '标题',
      before: current.title,
      after: proposed.title,
      severity: 'high',
    });
  }

  const curRepos = current.applies_to?.repos ?? [];
  const nextRepos = proposed.applies_to?.repos ?? [];
  if (!sameStringSet(curRepos, nextRepos)) {
    pills.push({
      field: 'applies_to.repos',
      label: '适用仓库',
      before: normalizeListDisplay(curRepos),
      after: normalizeListDisplay(nextRepos),
      severity: 'high',
    });
  }

  const curModules = current.applies_to?.modules ?? [];
  const nextModules = proposed.applies_to?.modules ?? [];
  if (!sameStringSet(curModules, nextModules)) {
    pills.push({
      field: 'applies_to.modules',
      label: '适用模块',
      before: normalizeListDisplay(curModules),
      after: normalizeListDisplay(nextModules),
      severity: 'normal',
    });
  }

  const curCaps = current.applies_to?.capabilities ?? [];
  const nextCaps = proposed.applies_to?.capabilities ?? [];
  if (!sameStringSet(curCaps, nextCaps)) {
    pills.push({
      field: 'applies_to.capabilities',
      label: '适用能力',
      before: normalizeListDisplay(curCaps),
      after: normalizeListDisplay(nextCaps),
      severity: 'normal',
    });
  }

  if (!sameStringSet(current.tags, proposed.tags)) {
    pills.push({
      field: 'tags',
      label: '标签',
      before: normalizeListDisplay(current.tags),
      after: normalizeListDisplay(proposed.tags),
      severity: 'normal',
    });
  }

  if ((current.one_liner ?? '').trim() !== (proposed.one_liner ?? '').trim()) {
    pills.push({
      field: 'one_liner',
      label: '一句话速查',
      before: current.one_liner || '（空）',
      after: proposed.one_liner || '（空）',
      severity: 'normal',
    });
  }

  if ((current.summary ?? '').trim() !== (proposed.summary ?? '').trim()) {
    pills.push({
      field: 'summary',
      label: '摘要',
      before: current.summary || '（空）',
      after: proposed.summary || '（空）',
      severity: 'normal',
    });
  }

  if (current.category !== proposed.category) {
    pills.push({
      field: 'category',
      label: '分类',
      before: current.category,
      after: proposed.category,
      severity: 'normal',
    });
  }

  if (!sameStringSet(current.source_task_keys, proposed.source_task_keys)) {
    pills.push({
      field: 'source_task_keys',
      label: '来源单号',
      before: normalizeListDisplay(current.source_task_keys),
      after: normalizeListDisplay(proposed.source_task_keys),
      severity: 'normal',
    });
  }

  if ((current.superseded_by ?? null) !== (proposed.superseded_by ?? null)) {
    pills.push({
      field: 'superseded_by',
      label: '替代条目',
      before: current.superseded_by ?? '（无）',
      after: proposed.superseded_by ?? '（无）',
      severity: 'normal',
    });
  }

  return pills;
}
