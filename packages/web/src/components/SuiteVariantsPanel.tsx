import { useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  FileJson,
  GitBranch,
  Layers,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type {
  TestCheckpointExecutionMode,
  TestCheckpointVerifyType,
  TestSuiteDTO,
  TestVariant,
  TestVariantOverride,
  TestVariantParamValue,
  TestVariantScope,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  copyToClipboard,
  TEST_CHECKPOINT_VERIFY_TYPE_LABELS,
  TEST_VARIANT_SCOPE_META,
} from '../utils';

interface SuiteVariantsPanelProps {
  suite: TestSuiteDTO;
  isAdmin: boolean;
  onUpdated: (updatedSuite: TestSuiteDTO) => void;
  onPreviewVariant: (variantKey: string, defaultScope: TestVariantScope) => void;
}

interface ParamDraftRow {
  id: string;
  key: string;
  type: 'string' | 'number' | 'boolean';
  value: string;
}

interface OverrideDraftRow {
  id: string;
  op: 'override' | 'disable' | 'add';
  case_key: string;
  checkpoint_key: string;
  reason: string;
  title: string;
  precondition: string;
  action: string;
  expected: string;
  when: string;
  verify_type: TestCheckpointVerifyType | '';
  execution_mode: TestCheckpointExecutionMode | '';
  smoke: boolean;
  required: boolean;
  evidence_required: boolean;
  stage_key: string;
  rawOverride?: TestVariantOverride;
}

function makeLocalId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function computeInheritanceChain(
  variantKey: string,
  byKey: Map<string, TestVariant>,
): string[] {
  const chain: string[] = [];
  const visited = new Set<string>();
  let cur: string | undefined = variantKey;
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    chain.unshift(cur);
    const v = byKey.get(cur);
    cur = v?.extends;
  }
  return chain;
}

function formatApiErrorDetail(err: unknown): { headline: string; details: string[] } {
  if (!(err instanceof ApiError)) {
    return {
      headline: err instanceof Error ? err.message : '保存渠道变体失败',
      details: [],
    };
  }
  const details: string[] = [];
  if (err.code) {
    details.push(`错误码: ${err.code} (HTTP ${err.status})`);
  }
  if (Array.isArray(err.details)) {
    for (const item of err.details) {
      if (typeof item === 'string') {
        details.push(item);
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const p = Array.isArray(obj.path) ? obj.path.join('.') : obj.path ? String(obj.path) : '';
        const m = obj.message ? String(obj.message) : JSON.stringify(obj);
        details.push(p ? `${p}: ${m}` : m);
      }
    }
  } else if (err.details && typeof err.details === 'object') {
    const obj = err.details as Record<string, unknown>;
    if (Array.isArray(obj.errors)) {
      for (const e of obj.errors) {
        details.push(typeof e === 'string' ? e : JSON.stringify(e));
      }
    } else if (Array.isArray(obj.issues)) {
      for (const issue of obj.issues) {
        if (issue && typeof issue === 'object') {
          const iObj = issue as Record<string, unknown>;
          const p = Array.isArray(iObj.path) ? iObj.path.join('.') : '';
          details.push(p ? `${p}: ${String(iObj.message ?? '')}` : String(iObj.message ?? ''));
        }
      }
    } else {
      details.push(JSON.stringify(obj, null, 2));
    }
  }
  return { headline: err.message, details };
}

function paramsToDraftRows(params: Record<string, TestVariantParamValue>): ParamDraftRow[] {
  return Object.entries(params).map(([key, val]) => {
    const type: 'string' | 'number' | 'boolean' =
      typeof val === 'boolean' ? 'boolean' : typeof val === 'number' ? 'number' : 'string';
    return {
      id: makeLocalId(),
      key,
      type,
      value: String(val),
    };
  });
}

function overrideToDraftRow(ov: TestVariantOverride): OverrideDraftRow {
  if (ov.op === 'disable') {
    return {
      id: makeLocalId(),
      op: 'disable',
      case_key: ov.case_key,
      checkpoint_key: ov.checkpoint_key ?? '',
      reason: ov.reason,
      title: '',
      precondition: '',
      action: '',
      expected: '',
      when: '',
      verify_type: '',
      execution_mode: '',
      smoke: false,
      required: true,
      evidence_required: false,
      stage_key: '',
      rawOverride: ov,
    };
  }
  if (ov.op === 'override') {
    const patch = ov.patch ?? {};
    return {
      id: makeLocalId(),
      op: 'override',
      case_key: ov.case_key,
      checkpoint_key: ov.checkpoint_key ?? '',
      reason: '',
      title: ov.title ?? patch.title ?? '',
      precondition: ov.precondition ?? patch.precondition ?? '',
      action: ov.action ?? patch.action ?? '',
      expected: ov.expected ?? patch.expected ?? '',
      when: ov.when ?? patch.when ?? '',
      verify_type: ov.verify_type ?? patch.verify_type ?? '',
      execution_mode: ov.execution_mode ?? patch.execution_mode ?? '',
      smoke: Boolean(ov.smoke ?? patch.smoke ?? false),
      required: ov.required ?? patch.required ?? true,
      evidence_required: Boolean(ov.evidence_required ?? patch.evidence_required ?? false),
      stage_key: '',
      rawOverride: ov,
    };
  }
  // op === 'add'
  const cp = ov.checkpoint;
  return {
    id: makeLocalId(),
    op: 'add',
    case_key: ov.case_key ?? ov.case?.case_key ?? '',
    checkpoint_key: cp?.checkpoint_key ?? ov.checkpoint_key ?? '',
    reason: '',
    title: cp?.title ?? ov.title ?? ov.case?.title ?? '',
    precondition: cp?.precondition ?? ov.precondition ?? '',
    action: cp?.action ?? ov.action ?? '',
    expected: cp?.expected ?? ov.expected ?? '',
    when: cp?.when ?? ov.when ?? '',
    verify_type: cp?.verify_type ?? ov.verify_type ?? 'other',
    execution_mode: cp?.execution_mode ?? ov.execution_mode ?? 'automated',
    smoke: Boolean(cp?.smoke ?? ov.smoke ?? false),
    required: cp?.required ?? ov.required ?? true,
    evidence_required: Boolean(cp?.evidence_required ?? ov.evidence_required ?? false),
    stage_key: ov.stage_key ?? '',
    rawOverride: ov,
  };
}

function summarizeOverride(ov: TestVariantOverride): {
  badgeLabel: string;
  badgeClass: string;
  target: string;
  detail: string;
} {
  if (ov.op === 'disable') {
    return {
      badgeLabel: 'DISABLE 跳过',
      badgeClass: 'bg-rose-500/15 border-rose-500/40 text-rose-200',
      target: ov.checkpoint_key ? `${ov.case_key} / ${ov.checkpoint_key}` : ov.case_key,
      detail: `原因：${ov.reason}`,
    };
  }
  if (ov.op === 'override') {
    const patch = ov.patch ?? {};
    const changed: string[] = [];
    const exp = ov.expected ?? patch.expected;
    const ttl = ov.title ?? patch.title;
    const act = ov.action ?? patch.action;
    const pre = ov.precondition ?? patch.precondition;
    const wh = ov.when ?? patch.when;
    if (ttl) changed.push(`标题→${ttl}`);
    if (exp) changed.push(`期望→${exp}`);
    if (pre) changed.push(`前置→${pre}`);
    if (act) changed.push(`操作→${act}`);
    if (wh) changed.push(`条件→${wh}`);
    if (ov.execution_mode ?? patch.execution_mode) {
      changed.push(`模式→${ov.execution_mode ?? patch.execution_mode}`);
    }
    return {
      badgeLabel: 'OVERRIDE 覆写',
      badgeClass: 'bg-amber-500/18 border-amber-400/50 text-amber-200',
      target: ov.checkpoint_key ? `${ov.case_key} / ${ov.checkpoint_key}` : ov.case_key,
      detail: changed.length > 0 ? changed.join(' · ') : '覆写补丁配置',
    };
  }
  // add
  const cpKey = ov.checkpoint?.checkpoint_key ?? ov.checkpoint_key;
  const cpTitle = ov.checkpoint?.title ?? ov.title;
  const cpExpected = ov.checkpoint?.expected ?? ov.expected;
  if (ov.case) {
    return {
      badgeLabel: 'ADD 新增用例',
      badgeClass: 'bg-emerald-500/16 border-emerald-400/50 text-emerald-200',
      target: `${ov.stage_key ?? 'stage'} / ${ov.case.case_key}`,
      detail: `${ov.case.title} (${ov.case.checkpoints?.length ?? 0} 检查点)`,
    };
  }
  return {
    badgeLabel: 'ADD 新增检查点',
    badgeClass: 'bg-emerald-500/16 border-emerald-400/50 text-emerald-200',
    target: `${ov.case_key ?? ''} / ${cpKey ?? ''}`,
    detail: `${cpTitle ?? ''}${cpExpected ? ` · 期望：${cpExpected}` : ''}`,
  };
}

export function SuiteVariantsPanel({
  suite,
  isAdmin,
  onUpdated,
  onPreviewVariant,
}: SuiteVariantsPanelProps) {
  const variants = suite.variants ?? [];

  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [showVariantModal, setShowVariantModal] = useState(false);
  const [showJsonModal, setShowJsonModal] = useState(false);
  const [jsonDraft, setJsonDraft] = useState('');
  const [jsonCopied, setJsonCopied] = useState(false);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorBox, setErrorBox] = useState<{ headline: string; details: string[] } | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Modal draft states
  const [vKey, setVKey] = useState('');
  const [vName, setVName] = useState('');
  const [vDesc, setVDesc] = useState('');
  const [vExtends, setVExtends] = useState('');
  const [vScope, setVScope] = useState<TestVariantScope>('full');
  const [vParams, setVParams] = useState<ParamDraftRow[]>([]);
  const [vOverrides, setVOverrides] = useState<OverrideDraftRow[]>([]);
  const [modalError, setModalError] = useState<{ headline: string; details: string[] } | null>(null);

  const variantMap = useMemo(() => {
    const map = new Map<string, TestVariant>();
    for (const v of variants) map.set(v.variant_key, v);
    return map;
  }, [variants]);

  const caseOptions = useMemo(() => {
    const list: Array<{ case_key: string; title: string; checkpoints: string[] }> = [];
    for (const st of suite.stages ?? []) {
      for (const tc of st.cases ?? []) {
        list.push({
          case_key: tc.case_key,
          title: tc.title,
          checkpoints: (tc.checkpoints ?? []).map((cp) => cp.checkpoint_key),
        });
      }
    }
    return list;
  }, [suite.stages]);

  // Build inheritance tree depth for visual display
  const treeItems = useMemo(() => {
    const roots = variants.filter((v) => !v.extends || !variantMap.has(v.extends));
    const childrenMap = new Map<string, TestVariant[]>();
    for (const v of variants) {
      if (v.extends && variantMap.has(v.extends)) {
        const arr = childrenMap.get(v.extends) ?? [];
        arr.push(v);
        childrenMap.set(v.extends, arr);
      }
    }
    const ordered: Array<{ variant: TestVariant; depth: number; chain: string[] }> = [];
    const visited = new Set<string>();
    const visit = (v: TestVariant, depth: number) => {
      if (visited.has(v.variant_key)) return;
      visited.add(v.variant_key);
      ordered.push({
        variant: v,
        depth,
        chain: computeInheritanceChain(v.variant_key, variantMap),
      });
      for (const child of childrenMap.get(v.variant_key) ?? []) {
        visit(child, depth + 1);
      }
    };
    for (const r of roots) visit(r, 0);
    for (const v of variants) {
      if (!visited.has(v.variant_key)) visit(v, 0);
    }
    return ordered;
  }, [variants, variantMap]);

  function openCreateModal() {
    setEditingKey(null);
    setVKey('');
    setVName('');
    setVDesc('');
    setVExtends(variants[0]?.variant_key ?? '');
    setVScope('delta_plus_smoke');
    setVParams([]);
    setVOverrides([]);
    setModalError(null);
    setShowVariantModal(true);
  }

  function openEditModal(v: TestVariant) {
    setEditingKey(v.variant_key);
    setVKey(v.variant_key);
    setVName(v.name);
    setVDesc(v.description);
    setVExtends(v.extends ?? '');
    setVScope(v.test_scope_default ?? 'full');
    setVParams(paramsToDraftRows(v.params ?? {}));
    setVOverrides((v.overrides ?? []).map(overrideToDraftRow));
    setModalError(null);
    setShowVariantModal(true);
  }

  function openJsonEditor() {
    setJsonDraft(JSON.stringify(variants, null, 2));
    setModalError(null);
    setJsonCopied(false);
    setShowJsonModal(true);
  }

  async function persistVariants(nextVariants: TestVariant[], message: string) {
    setSaving(true);
    setErrorBox(null);
    setModalError(null);
    setSuccessMsg(null);
    try {
      const updated = await api.testHub.suites.update(suite.id, {
        variants: nextVariants,
      });
      onUpdated(updated);
      setSuccessMsg(message);
      return true;
    } catch (err) {
      const formatted = formatApiErrorDetail(err);
      setErrorBox(formatted);
      setModalError(formatted);
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveVariantModal(e: FormEvent) {
    e.preventDefault();
    const cleanKey = vKey.trim();
    if (!cleanKey) {
      setModalError({ headline: '请填写渠道变体标识 (variant_key)', details: [] });
      return;
    }
    if (!vName.trim()) {
      setModalError({ headline: '请填写渠道变体名称', details: [] });
      return;
    }

    const paramsObj: Record<string, TestVariantParamValue> = {};
    for (const row of vParams) {
      const k = row.key.trim();
      if (!k) continue;
      if (row.type === 'boolean') {
        paramsObj[k] = row.value === 'true';
      } else if (row.type === 'number') {
        const num = Number(row.value);
        if (!Number.isFinite(num)) {
          setModalError({
            headline: `参数 "${k}" 的数值无效`,
            details: [`期望合法数字，收到 "${row.value}"`],
          });
          return;
        }
        paramsObj[k] = num;
      } else {
        paramsObj[k] = row.value;
      }
    }

    const overridesList: TestVariantOverride[] = [];
    for (const row of vOverrides) {
      if (row.op === 'disable') {
        if (!row.case_key.trim() || !row.reason.trim()) {
          setModalError({
            headline: 'DISABLE 规则缺少 case_key 或跳过原因 (reason)',
            details: [],
          });
          return;
        }
        overridesList.push({
          op: 'disable',
          case_key: row.case_key.trim(),
          ...(row.checkpoint_key.trim() ? { checkpoint_key: row.checkpoint_key.trim() } : {}),
          reason: row.reason.trim(),
        });
      } else if (row.op === 'override') {
        if (!row.case_key.trim()) {
          setModalError({ headline: 'OVERRIDE 规则缺少目标 case_key', details: [] });
          return;
        }
        overridesList.push({
          op: 'override',
          case_key: row.case_key.trim(),
          ...(row.checkpoint_key.trim() ? { checkpoint_key: row.checkpoint_key.trim() } : {}),
          ...(row.title.trim() ? { title: row.title.trim() } : {}),
          ...(row.precondition.trim() ? { precondition: row.precondition.trim() } : {}),
          ...(row.action.trim() ? { action: row.action.trim() } : {}),
          ...(row.expected.trim() ? { expected: row.expected.trim() } : {}),
          ...(row.when.trim() ? { when: row.when.trim() } : {}),
          ...(row.verify_type ? { verify_type: row.verify_type } : {}),
          ...(row.execution_mode ? { execution_mode: row.execution_mode } : {}),
        });
      } else {
        // add checkpoint to case (or preserve raw variant-only case if untouched)
        if (row.rawOverride && row.rawOverride.op === 'add' && row.rawOverride.case) {
          overridesList.push(row.rawOverride);
          continue;
        }
        if (
          !row.case_key.trim() ||
          !row.checkpoint_key.trim() ||
          !row.title.trim() ||
          !row.expected.trim()
        ) {
          setModalError({
            headline: 'ADD 新增检查点需填写 case_key、checkpoint_key、title 与 expected',
            details: [],
          });
          return;
        }
        overridesList.push({
          op: 'add',
          case_key: row.case_key.trim(),
          checkpoint: {
            checkpoint_key: row.checkpoint_key.trim(),
            title: row.title.trim(),
            precondition: row.precondition,
            action: row.action,
            expected: row.expected.trim(),
            ...(row.when.trim() ? { when: row.when.trim() } : {}),
            verify_type: (row.verify_type || 'other') as TestCheckpointVerifyType,
            execution_mode: (row.execution_mode || 'automated') as TestCheckpointExecutionMode,
            smoke: row.smoke,
            required: row.required,
            evidence_required: row.evidence_required,
          },
        });
      }
    }

    const draftVariant: TestVariant = {
      variant_key: cleanKey,
      name: vName.trim(),
      description: vDesc,
      ...(vExtends.trim() ? { extends: vExtends.trim() } : {}),
      test_scope_default: vScope,
      params: paramsObj,
      overrides: overridesList,
    };

    const nextList = editingKey
      ? variants.map((v) => (v.variant_key === editingKey ? draftVariant : v))
      : [...variants, draftVariant];

    const ok = await persistVariants(
      nextList,
      editingKey ? `已更新渠道变体「${cleanKey}」` : `已创建渠道变体「${cleanKey}」`,
    );
    if (ok) {
      setShowVariantModal(false);
    }
  }

  async function handleDeleteVariant(variantKey: string) {
    const nextList = variants.filter((v) => v.variant_key !== variantKey);
    const ok = await persistVariants(nextList, `已删除渠道变体「${variantKey}」`);
    if (ok) {
      setConfirmDeleteKey(null);
    }
  }

  async function handleSaveJsonModal(e: FormEvent) {
    e.preventDefault();
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonDraft);
    } catch (err) {
      setModalError({
        headline: 'JSON 语法解析失败',
        details: [err instanceof Error ? err.message : '格式非法'],
      });
      return;
    }
    const arr = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { variants?: unknown }).variants)
        ? (parsed as { variants: unknown[] }).variants
        : null;
    if (!arr) {
      setModalError({
        headline: 'JSON 格式需为 variants 数组或包含 { "variants": [...] } 对象',
        details: [],
      });
      return;
    }
    const ok = await persistVariants(
      arr as TestVariant[],
      `已通过 JSON 同步 ${arr.length} 个渠道变体`,
    );
    if (ok) {
      setShowJsonModal(false);
    }
  }

  return (
    <div data-testid="suite-variants-panel" className="space-y-4 min-w-0">
      {/* Header & Actions */}
      <div className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 min-w-0">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-violet-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100">
              渠道变体与继承 Diff 管理 ({variants.length})
            </h3>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            维护 Base + Variant 继承树（<code className="font-mono text-violet-300">extends</code>）、渠道参数（<code className="font-mono text-sky-300">params</code>）与结构化差量补丁（<code className="font-mono text-amber-300">override / disable / add</code>）。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="variants-json-btn"
            onClick={openJsonEditor}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap"
          >
            <FileJson className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span>{isAdmin ? 'JSON 导入 / 导出' : '查看 / 导出 JSON'}</span>
          </button>

          {isAdmin && (
            <button
              type="button"
              data-testid="variants-create-btn"
              onClick={openCreateModal}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-violet-500 hover:bg-violet-400 text-slate-950 font-semibold text-xs cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span>新建渠道变体</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Alerts */}
      {successMsg && (
        <div
          data-testid="variants-success-banner"
          className="px-3.5 py-2.5 rounded-xl bg-emerald-500/12 border border-emerald-500/35 text-xs text-emerald-200 flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="break-words">{successMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="text-emerald-300 hover:text-white text-[11px] cursor-pointer shrink-0"
          >
            关闭
          </button>
        </div>
      )}

      {errorBox && !showVariantModal && !showJsonModal && (
        <div
          role="alert"
          data-testid="variants-error-alert"
          className="p-3.5 rounded-xl bg-red-500/12 border border-red-500/45 text-xs text-red-200 space-y-1.5"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span className="font-semibold break-words">{errorBox.headline}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorBox(null)}
              className="text-red-300 hover:text-white text-[11px] cursor-pointer shrink-0"
            >
              关闭
            </button>
          </div>
          {errorBox.details.length > 0 && (
            <ul className="pl-6 space-y-1 font-mono text-[11px] text-red-200/90 list-disc">
              {errorBox.details.map((d, i) => (
                <li key={i} className="break-all">
                  {d}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {variants.length === 0 ? (
        <div className="py-12 px-4 bg-[#11161f] border border-dashed border-[#2d394f] rounded-xl text-center space-y-2.5">
          <Layers className="w-7 h-7 text-slate-500 mx-auto" />
          <div className="text-xs font-medium text-slate-300">
            当前套件未配置渠道变体（将直接运行公共基线用例）
          </div>
          <p className="text-[11px] text-slate-500 max-w-md mx-auto">
            如需按推广渠道、OEM 定制包或环境参数派生差异检查点，可新建多层继承变体并一键预览 Derive 结果。
          </p>
        </div>
      ) : (
        <>
          {/* Inheritance Tree Visualization */}
          <section
            data-testid="variants-inheritance-tree"
            className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-2.5 min-w-0"
          >
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              变体继承树拓扑 (Inheritance Chains)
            </div>
            <div className="space-y-2">
              {treeItems.map(({ variant, depth, chain }) => {
                const scopeMeta = TEST_VARIANT_SCOPE_META[variant.test_scope_default ?? 'full'];
                return (
                  <div
                    key={variant.variant_key}
                    data-testid={`variant-tree-row-${variant.variant_key}`}
                    style={{ paddingLeft: `${Math.min(depth, 4) * 16}px` }}
                    className="flex flex-wrap items-center justify-between gap-2 min-w-0"
                  >
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      {depth > 0 && (
                        <span className="font-mono text-xs text-slate-500 select-none">└─</span>
                      )}
                      {chain.map((seg, idx) => (
                        <span key={`${seg}-${idx}`} className="inline-flex items-center gap-1">
                          {idx > 0 && <ArrowRight className="w-3 h-3 text-slate-500 shrink-0" />}
                          <span
                            className={`px-2 py-0.5 rounded font-mono text-[11px] border ${
                              idx === chain.length - 1
                                ? 'bg-violet-500/20 border-violet-400/55 text-violet-100 font-semibold'
                                : 'bg-[#0b0e14] border-[#232c3d] text-slate-400'
                            }`}
                          >
                            {seg}
                          </span>
                        </span>
                      ))}
                      <span className="text-xs text-slate-300 truncate">{variant.name}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-mono border ${scopeMeta.bg} ${scopeMeta.text} ${scopeMeta.border}`}
                      >
                        默认:{scopeMeta.shortLabel}
                      </span>
                      <button
                        type="button"
                        data-testid={`variant-quick-preview-${variant.variant_key}`}
                        onClick={() =>
                          onPreviewVariant(variant.variant_key, variant.test_scope_default ?? 'full')
                        }
                        className="min-h-[36px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-sky-500/20 border border-sky-500/40 text-[11px] font-medium text-sky-300 cursor-pointer whitespace-nowrap"
                      >
                        <Eye className="w-3 h-3 shrink-0" />
                        <span>派生预览</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Detailed Variant Cards */}
          <div className="space-y-3 min-w-0">
            {treeItems.map(({ variant, chain }) => {
              const scopeMeta = TEST_VARIANT_SCOPE_META[variant.test_scope_default ?? 'full'];
              const paramEntries = Object.entries(variant.params ?? {});
              const ovs = variant.overrides ?? [];

              return (
                <article
                  key={variant.variant_key}
                  data-testid={`variant-card-${variant.variant_key}`}
                  className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-3 min-w-0"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5 min-w-0">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-violet-300">
                          {variant.variant_key}
                        </span>
                        <span className="text-xs font-semibold text-slate-100">
                          {variant.name}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-mono border ${scopeMeta.bg} ${scopeMeta.text} ${scopeMeta.border}`}
                        >
                          {scopeMeta.shortLabel}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                        <span>继承链：</span>
                        <span className="font-mono text-slate-300">{chain.join(' → ')}</span>
                      </div>

                      {variant.description && (
                        <p className="text-xs text-slate-400 break-words">{variant.description}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          onPreviewVariant(variant.variant_key, variant.test_scope_default ?? 'full')
                        }
                        className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-sky-500/20 border border-sky-500/40 text-xs text-sky-300 cursor-pointer whitespace-nowrap"
                      >
                        <Eye className="w-3.5 h-3.5 shrink-0" />
                        <span>预览派生</span>
                      </button>

                      {isAdmin && (
                        <>
                          <button
                            type="button"
                            data-testid={`variant-edit-btn-${variant.variant_key}`}
                            onClick={() => openEditModal(variant)}
                            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-200 cursor-pointer whitespace-nowrap"
                          >
                            <Pencil className="w-3.5 h-3.5 shrink-0" />
                            <span>编辑</span>
                          </button>

                          {confirmDeleteKey === variant.variant_key ? (
                            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-red-500/15 border border-red-500/40 text-xs">
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void handleDeleteVariant(variant.variant_key)}
                                className="font-semibold text-red-200 underline cursor-pointer"
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteKey(null)}
                                className="text-slate-400 cursor-pointer"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              data-testid={`variant-delete-btn-${variant.variant_key}`}
                              onClick={() => setConfirmDeleteKey(variant.variant_key)}
                              aria-label={`删除变体 ${variant.variant_key}`}
                              className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-300 hover:bg-red-500/10 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {/* Params Key-Value Grid */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-400">
                      本层渠道参数 params ({paramEntries.length})
                    </div>
                    {paramEntries.length === 0 ? (
                      <div className="text-[11px] text-slate-500 italic">无本层覆写参数（完全继承父变体）</div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {paramEntries.map(([k, v]) => (
                          <span
                            key={k}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#0b0e14] border border-[#232c3d] font-mono text-[11px] max-w-full"
                          >
                            <span className="text-sky-300">{k}</span>
                            <span className="text-slate-500">=</span>
                            <span className="text-emerald-200 break-all">
                              {typeof v === 'string' ? `"${v}"` : String(v)}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Overrides Diff List */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-400">
                      差量补丁 overrides ({ovs.length})
                    </div>
                    {ovs.length === 0 ? (
                      <div className="text-[11px] text-slate-500 italic">无显式补丁（仅通过 params 模板替换与 when 条件驱动）</div>
                    ) : (
                      <div className="space-y-1.5">
                        {ovs.map((ov, idx) => {
                          const sum = summarizeOverride(ov);
                          return (
                            <div
                              key={idx}
                              className="p-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2.5 text-xs min-w-0"
                            >
                              <span
                                className={`px-2 py-0.5 rounded font-mono text-[10px] font-semibold border shrink-0 self-start ${sum.badgeClass}`}
                              >
                                {sum.badgeLabel}
                              </span>
                              <span className="font-mono text-[11px] text-sky-300 shrink-0 break-all">
                                {sum.target}
                              </span>
                              <span className="text-[11px] text-slate-300 break-words min-w-0">
                                {sum.detail}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      {/* Create / Edit Variant Modal */}
      {showVariantModal && isAdmin && (
        <div
          className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/70 backdrop-blur-xs md:p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowVariantModal(false);
          }}
        >
          <div
            data-testid="variant-form-modal"
            className="w-full md:max-w-3xl h-[100dvh] md:h-auto md:max-h-[92dvh] bg-[#11161f] md:border border-[#232c3d] md:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="px-4 md:px-5 py-3.5 border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
              <h3 className="text-sm font-semibold text-slate-100">
                {editingKey ? `编辑渠道变体 · ${editingKey}` : '新建渠道变体 (Variant)'}
              </h3>
              <button
                type="button"
                onClick={() => setShowVariantModal(false)}
                aria-label="关闭弹窗"
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
              >
                <X className="w-5 h-5 md:w-4 md:h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveVariantModal} className="flex-1 flex flex-col min-h-0">
              <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      变体标识 (variant_key) *
                    </label>
                    <input
                      data-testid="variant-key-input"
                      disabled={Boolean(editingKey)}
                      value={vKey}
                      onChange={(e) => setVKey(e.target.value)}
                      placeholder="如 channel-1008"
                      className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 disabled:opacity-60 focus:outline-none focus:border-violet-500/70"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      变体名称 (name) *
                    </label>
                    <input
                      data-testid="variant-name-input"
                      value={vName}
                      onChange={(e) => setVName(e.target.value)}
                      placeholder="如 1008 渠道推广包"
                      className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-violet-500/70"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      继承父变体 (extends)
                    </label>
                    <select
                      data-testid="variant-extends-select"
                      value={vExtends}
                      onChange={(e) => setVExtends(e.target.value)}
                      className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-violet-500/70"
                    >
                      <option value="">无父变体 (根节点)</option>
                      {variants
                        .filter((v) => v.variant_key !== editingKey)
                        .map((v) => (
                          <option key={v.variant_key} value={v.variant_key}>
                            {v.variant_key} ({v.name})
                          </option>
                        ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      说明描述
                    </label>
                    <input
                      data-testid="variant-desc-input"
                      value={vDesc}
                      onChange={(e) => setVDesc(e.target.value)}
                      placeholder="如 继承 promo-base，覆盖渠道号与专属活动页"
                      className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-violet-500/70"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      默认测试范围 (test_scope_default)
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(['full', 'delta_plus_smoke'] as const).map((sc) => {
                        const active = vScope === sc;
                        return (
                          <button
                            key={sc}
                            type="button"
                            data-testid={`variant-scope-${sc}`}
                            aria-pressed={active}
                            onClick={() => setVScope(sc)}
                            className={`min-h-[44px] md:min-h-[36px] px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap ${
                              active
                                ? 'bg-violet-500/20 border-violet-400 text-violet-100 font-semibold'
                                : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {sc === 'full' ? '全量 full' : '差量+冒烟'}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Params Key-Value Editor */}
                <div className="p-3.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-200">
                      渠道参数 (params · 用于替换 {'{{params.*}}'} 与 when 条件)
                    </span>
                    <button
                      type="button"
                      data-testid="variant-add-param-btn"
                      onClick={() =>
                        setVParams((prev) => [
                          ...prev,
                          { id: makeLocalId(), key: '', type: 'string', value: '' },
                        ])
                      }
                      className="min-h-[36px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-[11px] text-sky-300 cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-3 h-3" />
                      添加参数
                    </button>
                  </div>

                  {vParams.length === 0 ? (
                    <div className="text-[11px] text-slate-500">暂无参数，点击「添加参数」新增键值对</div>
                  ) : (
                    <div className="space-y-2">
                      {vParams.map((row, idx) => (
                        <div
                          key={row.id}
                          className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                        >
                          <input
                            data-testid={`variant-param-key-${idx}`}
                            value={row.key}
                            onChange={(e) =>
                              setVParams((prev) =>
                                prev.map((p) => (p.id === row.id ? { ...p, key: e.target.value } : p)),
                              )
                            }
                            placeholder="参数键名，如 channel_id"
                            className="sm:col-span-4 min-h-[40px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-100"
                          />
                          <select
                            value={row.type}
                            onChange={(e) => {
                              const nextType = e.target.value as 'string' | 'number' | 'boolean';
                              setVParams((prev) =>
                                prev.map((p) =>
                                  p.id === row.id
                                    ? {
                                        ...p,
                                        type: nextType,
                                        value: nextType === 'boolean' ? 'true' : p.value,
                                      }
                                    : p,
                                ),
                              );
                            }}
                            className="sm:col-span-2 min-h-[40px] md:min-h-0 px-2 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-200"
                          >
                            <option value="string">string</option>
                            <option value="number">number</option>
                            <option value="boolean">boolean</option>
                          </select>
                          {row.type === 'boolean' ? (
                            <select
                              data-testid={`variant-param-val-${idx}`}
                              value={row.value}
                              onChange={(e) =>
                                setVParams((prev) =>
                                  prev.map((p) =>
                                    p.id === row.id ? { ...p, value: e.target.value } : p,
                                  ),
                                )
                              }
                              className="sm:col-span-5 min-h-[40px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-100"
                            >
                              <option value="true">true</option>
                              <option value="false">false</option>
                            </select>
                          ) : (
                            <input
                              data-testid={`variant-param-val-${idx}`}
                              value={row.value}
                              onChange={(e) =>
                                setVParams((prev) =>
                                  prev.map((p) =>
                                    p.id === row.id ? { ...p, value: e.target.value } : p,
                                  ),
                                )
                              }
                              placeholder={row.type === 'number' ? '如 1008' : '如 ch-1008'}
                              className="sm:col-span-5 min-h-[40px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-100"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setVParams((prev) => prev.filter((p) => p.id !== row.id))
                            }
                            className="sm:col-span-1 min-h-[40px] md:min-h-0 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-300 hover:bg-red-500/10 cursor-pointer"
                            title="删除参数"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Overrides Editor */}
                <div className="p-3.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-200">
                      差量补丁规则 (overrides · {vOverrides.length} 条)
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(['override', 'disable', 'add'] as const).map((op) => (
                        <button
                          key={op}
                          type="button"
                          data-testid={`variant-add-override-${op}`}
                          onClick={() =>
                            setVOverrides((prev) => [
                              ...prev,
                              {
                                id: makeLocalId(),
                                op,
                                case_key: caseOptions[0]?.case_key ?? '',
                                checkpoint_key: '',
                                reason: '',
                                title: '',
                                precondition: '',
                                action: '',
                                expected: '',
                                when: '',
                                verify_type: op === 'add' ? 'ui_state' : '',
                                execution_mode: op === 'add' ? 'automated' : '',
                                smoke: false,
                                required: true,
                                evidence_required: false,
                                stage_key: '',
                              },
                            ])
                          }
                          className="min-h-[36px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-[11px] font-mono text-sky-300 cursor-pointer whitespace-nowrap"
                        >
                          + {op}
                        </button>
                      ))}
                    </div>
                  </div>

                  {vOverrides.length === 0 ? (
                    <div className="text-[11px] text-slate-500">暂无显式补丁，可添加 override / disable / add 规则</div>
                  ) : (
                    <div className="space-y-2.5">
                      {vOverrides.map((row, idx) => {
                        const matchedCase = caseOptions.find((c) => c.case_key === row.case_key);
                        return (
                          <div
                            key={row.id}
                            className="p-3 rounded-xl bg-[#11161f] border border-[#232c3d] space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-[11px] font-semibold text-amber-300">
                                #{idx + 1} · {row.op.toUpperCase()}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setVOverrides((prev) => prev.filter((o) => o.id !== row.id))
                                }
                                className="text-slate-400 hover:text-red-300 cursor-pointer p-1"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[10px] text-slate-400 mb-0.5">
                                  目标 case_key *
                                </label>
                                <input
                                  list={`variant-case-list-${row.id}`}
                                  value={row.case_key}
                                  onChange={(e) =>
                                    setVOverrides((prev) =>
                                      prev.map((o) =>
                                        o.id === row.id ? { ...o, case_key: e.target.value } : o,
                                      ),
                                    )
                                  }
                                  placeholder="选择或输入 case_key"
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100"
                                />
                                <datalist id={`variant-case-list-${row.id}`}>
                                  {caseOptions.map((c) => (
                                    <option key={c.case_key} value={c.case_key}>
                                      {c.title}
                                    </option>
                                  ))}
                                </datalist>
                              </div>

                              <div>
                                <label className="block text-[10px] text-slate-400 mb-0.5">
                                  {row.op === 'add'
                                    ? '新增 checkpoint_key *'
                                    : '目标 checkpoint_key（留空作用于整条用例）'}
                                </label>
                                <input
                                  list={`variant-cp-list-${row.id}`}
                                  value={row.checkpoint_key}
                                  onChange={(e) =>
                                    setVOverrides((prev) =>
                                      prev.map((o) =>
                                        o.id === row.id
                                          ? { ...o, checkpoint_key: e.target.value }
                                          : o,
                                      ),
                                    )
                                  }
                                  placeholder={row.op === 'add' ? '如 cp-promo-banner' : '可选 checkpoint_key'}
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100"
                                />
                                {matchedCase && row.op !== 'add' && (
                                  <datalist id={`variant-cp-list-${row.id}`}>
                                    {matchedCase.checkpoints.map((cpk) => (
                                      <option key={cpk} value={cpk} />
                                    ))}
                                  </datalist>
                                )}
                              </div>
                            </div>

                            {row.op === 'disable' ? (
                              <div>
                                <label className="block text-[10px] text-slate-400 mb-0.5">
                                  策略跳过原因 (reason) *
                                </label>
                                <input
                                  value={row.reason}
                                  onChange={(e) =>
                                    setVOverrides((prev) =>
                                      prev.map((o) =>
                                        o.id === row.id ? { ...o, reason: e.target.value } : o,
                                      ),
                                    )
                                  }
                                  placeholder="如 该推广渠道无会员弹窗入口"
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                                />
                              </div>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <input
                                  value={row.title}
                                  onChange={(e) =>
                                    setVOverrides((prev) =>
                                      prev.map((o) =>
                                        o.id === row.id ? { ...o, title: e.target.value } : o,
                                      ),
                                    )
                                  }
                                  placeholder={row.op === 'add' ? '检查点标题 *' : '覆写标题 (可选)'}
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                                />
                                <input
                                  value={row.expected}
                                  onChange={(e) =>
                                    setVOverrides((prev) =>
                                      prev.map((o) =>
                                        o.id === row.id ? { ...o, expected: e.target.value } : o,
                                      ),
                                    )
                                  }
                                  placeholder={
                                    row.op === 'add'
                                      ? '期望值 expected (支持 {{params.*}}) *'
                                      : '覆写期望值 expected (可选)'
                                  }
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100"
                                />
                                {row.op === 'add' && (
                                  <>
                                    <select
                                      value={row.verify_type || 'other'}
                                      onChange={(e) =>
                                        setVOverrides((prev) =>
                                          prev.map((o) =>
                                            o.id === row.id
                                              ? {
                                                  ...o,
                                                  verify_type: e.target
                                                    .value as TestCheckpointVerifyType,
                                                }
                                              : o,
                                          ),
                                        )
                                      }
                                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                                    >
                                      {Object.entries(TEST_CHECKPOINT_VERIFY_TYPE_LABELS).map(
                                        ([k, lbl]) => (
                                          <option key={k} value={k}>
                                            {lbl} ({k})
                                          </option>
                                        ),
                                      )}
                                    </select>
                                    <select
                                      value={row.execution_mode || 'automated'}
                                      onChange={(e) =>
                                        setVOverrides((prev) =>
                                          prev.map((o) =>
                                            o.id === row.id
                                              ? {
                                                  ...o,
                                                  execution_mode: e.target
                                                    .value as TestCheckpointExecutionMode,
                                                }
                                              : o,
                                          ),
                                        )
                                      }
                                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                                    >
                                      <option value="automated">AI 自动 (automated)</option>
                                      <option value="manual_signoff">
                                        外部授权/支付配合 (manual_signoff)
                                      </option>
                                    </select>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {modalError && (
                  <div
                    role="alert"
                    data-testid="variant-modal-error"
                    className="p-3 rounded-xl bg-red-500/12 border border-red-500/45 text-xs text-red-200 space-y-1"
                  >
                    <div className="flex items-start gap-2 font-semibold">
                      <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                      <span>{modalError.headline}</span>
                    </div>
                    {modalError.details.length > 0 && (
                      <ul className="pl-6 list-disc font-mono text-[11px] space-y-0.5">
                        {modalError.details.map((d, i) => (
                          <li key={i} className="break-all">
                            {d}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowVariantModal(false)}
                  className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg text-xs font-medium text-slate-300 bg-[#161c28] border border-[#232c3d] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  data-testid="variant-save-btn"
                  disabled={saving}
                  className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg bg-violet-500 hover:bg-violet-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  {saving ? '校验并保存中...' : '保存渠道变体'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Variants JSON Bulk Import / Export Modal (highlights 422 validation errors clearly!) */}
      {showJsonModal && (
        <div
          className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/70 backdrop-blur-xs md:p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowJsonModal(false);
          }}
        >
          <div
            data-testid="variants-json-modal"
            className="w-full md:max-w-2xl h-[100dvh] md:h-auto md:max-h-[90dvh] bg-[#11161f] md:border border-[#232c3d] md:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="px-4 md:px-5 py-3.5 border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <FileJson className="w-4 h-4 text-violet-400 shrink-0" />
                <h3 className="text-sm font-semibold text-slate-100 truncate">
                  {isAdmin ? '渠道变体 JSON 批量编辑 / 导入导出' : '渠道变体 JSON 导出查看'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowJsonModal(false)}
                aria-label="关闭弹窗"
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
              >
                <X className="w-5 h-5 md:w-4 md:h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveJsonModal} className="flex-1 flex flex-col min-h-0">
              <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-400">
                    提交时后端将严格校验继承环路、父变体存在性与 key 合法性（非法配置将返回 422 明细）
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await copyToClipboard(jsonDraft);
                      if (ok) {
                        setJsonCopied(true);
                        window.setTimeout(() => setJsonCopied(false), 1600);
                      }
                    }}
                    className="inline-flex items-center gap-1 min-h-[36px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-sky-300 cursor-pointer"
                  >
                    {jsonCopied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span className="text-emerald-300">已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>复制 JSON</span>
                      </>
                    )}
                  </button>
                </div>

                <textarea
                  data-testid="variants-json-textarea"
                  readOnly={!isAdmin}
                  rows={14}
                  value={jsonDraft}
                  onChange={(e) => setJsonDraft(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 focus:outline-none focus:border-violet-500/70 leading-relaxed"
                />

                {modalError && (
                  <div
                    role="alert"
                    data-testid="variants-json-error"
                    className="p-3.5 rounded-xl bg-red-500/12 border border-red-500/50 text-xs text-red-200 space-y-1.5"
                  >
                    <div className="flex items-start gap-2 font-semibold">
                      <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                      <span>{modalError.headline}</span>
                    </div>
                    {modalError.details.length > 0 && (
                      <ul className="pl-6 list-disc font-mono text-[11px] space-y-0.5">
                        {modalError.details.map((d, i) => (
                          <li key={i} className="break-all">
                            {d}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowJsonModal(false)}
                  className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg text-xs font-medium text-slate-300 bg-[#161c28] border border-[#232c3d] cursor-pointer"
                >
                  关闭
                </button>
                {isAdmin && (
                  <button
                    type="submit"
                    data-testid="variants-json-save-btn"
                    disabled={saving}
                    className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg bg-violet-500 hover:bg-violet-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
                  >
                    {saving ? '校验并同步中...' : '校验并保存 JSON'}
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
