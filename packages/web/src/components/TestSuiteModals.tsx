import { useState, useEffect, useRef, useMemo, type FormEvent, type ChangeEvent } from 'react';
import {
  X,
  AlertCircle,
  CheckCircle2,
  Upload,
  Download,
  Copy,
  Check,
  FileJson,
  Loader2,
  Sparkles,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import type {
  CreateTestCaseInput,
  ImportTestSuiteInput,
  TestCaseDTO,
  TestCheckpoint,
  TestCheckpointExecutionMode,
  TestCheckpointVerifyType,
  TestFailurePolicy,
  TestRerunMode,
  TestStageDTO,
  TestStageMode,
  TestSuiteDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  CAPABILITY_PRESETS,
  copyToClipboard,
  PRIORITY_META,
  TEST_CHECKPOINT_VERIFY_TYPE_LABELS,
  TEST_FAILURE_POLICY_META,
  TEST_STAGE_MODE_META,
} from '../utils';

function splitList(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\s,，;；]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
}

// =====================================================================
// 1. Suite Create / Edit Modal
// =====================================================================

interface SuiteFormModalProps {
  open: boolean;
  projectId: string;
  editingSuite: TestSuiteDTO | null;
  onClose: () => void;
  onSaved: (suite: TestSuiteDTO) => void;
}

export function SuiteFormModal({
  open,
  projectId,
  editingSuite,
  onClose,
  onSaved,
}: SuiteFormModalProps) {
  const isEditing = Boolean(editingSuite);
  const [suiteKey, setSuiteKey] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [defaultRerunMode, setDefaultRerunMode] = useState<TestRerunMode>('full');
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (editingSuite) {
      setSuiteKey(editingSuite.suite_key);
      setName(editingSuite.name);
      setDescription(editingSuite.description);
      setDefaultRerunMode(editingSuite.default_rerun_mode);
      setEnabled(editingSuite.enabled);
    } else {
      setSuiteKey('');
      setName('');
      setDescription('');
      setDefaultRerunMode('full');
      setEnabled(true);
    }
    setError(null);
  }, [open, editingSuite]);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!isEditing && !suiteKey.trim()) {
      setError('请填写 Suite 唯一标识 (suite_key)');
      return;
    }
    if (!name.trim()) {
      setError('请填写 Suite 名称');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = editingSuite
        ? await api.testHub.suites.update(editingSuite.id, {
            name: name.trim(),
            description,
            default_rerun_mode: defaultRerunMode,
            enabled,
          })
        : await api.testHub.suites.create(projectId, {
            suite_key: suiteKey.trim(),
            name: name.trim(),
            description,
            default_rerun_mode: defaultRerunMode,
            enabled,
          });
      onSaved(saved);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存测试套件失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/70 backdrop-blur-xs md:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        data-testid="suite-form-modal"
        className="w-full md:max-w-lg h-[100dvh] md:h-auto md:max-h-[90dvh] bg-[#11161f] md:border border-[#232c3d] md:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="px-4 md:px-5 py-3.5 border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
          <h3 className="text-sm font-semibold text-slate-100">
            {isEditing ? `编辑测试套件 · ${editingSuite?.suite_key}` : '新建测试套件 (Test Suite)'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
          >
            <X className="w-5 h-5 md:w-4 md:h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  套件标识 (suite_key) *
                </label>
                <input
                  data-testid="suite-key-input"
                  disabled={isEditing}
                  value={suiteKey}
                  onChange={(e) => setSuiteKey(e.target.value)}
                  placeholder="如 desktop-release-gate"
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70 disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  默认重测策略
                </label>
                <select
                  data-testid="suite-rerun-mode-select"
                  value={defaultRerunMode}
                  onChange={(e) => setDefaultRerunMode(e.target.value as TestRerunMode)}
                  className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                >
                  <option value="full">全量重跑 (full)</option>
                  <option value="from_failed">从失败阶段续跑 (from_failed)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                套件名称 *
              </label>
              <input
                data-testid="suite-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如 正式包发版回归测试流水线"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                说明描述
              </label>
              <textarea
                data-testid="suite-desc-input"
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="描述该发版测试流水线覆盖的端、阶段与发版准入要求..."
                className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] cursor-pointer min-h-[44px]">
              <div>
                <div className="text-xs font-medium text-slate-200">启用该测试套件</div>
                <div className="text-[11px] text-slate-500">
                  停用后不可用于发起新的发版测试运行（历史快照不受影响）
                </div>
              </div>
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="w-4 h-4 accent-sky-500"
              />
            </label>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
          </div>

          <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg text-xs font-medium text-slate-300 bg-[#161c28] md:bg-transparent border border-[#232c3d] md:border-transparent hover:bg-[#161c28] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="suite-save-btn"
              disabled={saving}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              {saving ? '保存中...' : isEditing ? '保存修改' : '创建套件'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// =====================================================================
// 2. Stage Create / Edit Modal
// =====================================================================

interface StageFormModalProps {
  open: boolean;
  suiteId: string;
  editingStage: TestStageDTO | null;
  onClose: () => void;
  onSaved: () => void;
}

export function StageFormModal({
  open,
  suiteId,
  editingStage,
  onClose,
  onSaved,
}: StageFormModalProps) {
  const isEditing = Boolean(editingStage);
  const [stageKey, setStageKey] = useState('');
  const [name, setName] = useState('');
  const [mode, setMode] = useState<TestStageMode>('serial');
  const [failurePolicy, setFailurePolicy] = useState<TestFailurePolicy>('block_immediately');
  const [stageOrder, setStageOrder] = useState<string>('');
  const [enabled, setEnabled] = useState(true);
  const [smoke, setSmoke] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (editingStage) {
      setStageKey(editingStage.stage_key);
      setName(editingStage.name);
      setMode(editingStage.mode);
      setFailurePolicy(editingStage.failure_policy);
      setStageOrder(String(editingStage.stage_order));
      setEnabled(editingStage.enabled);
      setSmoke(Boolean(editingStage.smoke));
    } else {
      setStageKey('');
      setName('');
      setMode('serial');
      setFailurePolicy('block_immediately');
      setStageOrder('');
      setEnabled(true);
      setSmoke(false);
    }
    setError(null);
  }, [open, editingStage]);

  if (!open) return null;

  function handleModeChange(nextMode: TestStageMode) {
    setMode(nextMode);
    if (nextMode === 'serial') {
      setFailurePolicy('block_immediately');
    } else if (failurePolicy === 'block_immediately') {
      setFailurePolicy('finish_stage_then_block');
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!isEditing && !stageKey.trim()) {
      setError('请填写阶段标识 (stage_key)');
      return;
    }
    if (!name.trim()) {
      setError('请填写阶段名称');
      return;
    }
    const parsedOrder =
      stageOrder.trim() !== '' ? Number.parseInt(stageOrder.trim(), 10) : undefined;
    if (parsedOrder !== undefined && (!Number.isFinite(parsedOrder) || parsedOrder < 0)) {
      setError('阶段序号必须为非负整数');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      if (editingStage) {
        await api.testHub.stages.update(editingStage.id, {
          name: name.trim(),
          mode,
          failure_policy: failurePolicy,
          ...(parsedOrder !== undefined ? { stage_order: parsedOrder } : {}),
          enabled,
          smoke,
        });
      } else {
        await api.testHub.stages.create(suiteId, {
          stage_key: stageKey.trim(),
          name: name.trim(),
          mode,
          failure_policy: failurePolicy,
          ...(parsedOrder !== undefined ? { stage_order: parsedOrder } : {}),
          enabled,
          smoke,
        });
      }
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存阶段失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/70 backdrop-blur-xs md:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        data-testid="stage-form-modal"
        className="w-full md:max-w-lg h-[100dvh] md:h-auto md:max-h-[90dvh] bg-[#11161f] md:border border-[#232c3d] md:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="px-4 md:px-5 py-3.5 border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
          <h3 className="text-sm font-semibold text-slate-100">
            {isEditing ? `编辑阶段 · ${editingStage?.stage_key}` : '新增流水线阶段 (Stage)'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
          >
            <X className="w-5 h-5 md:w-4 md:h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  阶段标识 (stage_key) *
                </label>
                <input
                  data-testid="stage-key-input"
                  disabled={isEditing}
                  value={stageKey}
                  onChange={(e) => setStageKey(e.target.value)}
                  placeholder="如 bootstrap-install"
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70 disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  阶段排序序号 (stage_order)
                </label>
                <input
                  data-testid="stage-order-input"
                  type="number"
                  min={0}
                  value={stageOrder}
                  onChange={(e) => setStageOrder(e.target.value)}
                  placeholder="留空自动追加到末尾"
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                阶段名称 *
              </label>
              <input
                data-testid="stage-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如 安装与首次冷启动验证"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            {/* Execution Mode */}
            <div className="space-y-1.5">
              <label className="block text-[11px] font-medium text-slate-400">
                调度执行模式 (mode)
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(['serial', 'parallel'] as const).map((m) => {
                  const active = mode === m;
                  const meta = TEST_STAGE_MODE_META[m];
                  return (
                    <button
                      key={m}
                      type="button"
                      data-testid={`stage-mode-${m}`}
                      onClick={() => handleModeChange(m)}
                      className={`min-h-[44px] p-3 rounded-xl border text-left cursor-pointer ${
                        active
                          ? `${meta.bg} ${meta.border} ${meta.text}`
                          : 'bg-[#0b0e14] border-[#232c3d] text-slate-300 hover:bg-[#161c28]/60'
                      }`}
                    >
                      <div className="text-xs font-semibold">{meta.label}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {m === 'serial'
                          ? '严格按顺序逐条执行，前一条通过后解锁下一条'
                          : '多 Agent 并发领单并行跑，全部收敛后进入下一阶段'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Failure Policy */}
            <div className="space-y-1.5">
              <label className="block text-[11px] font-medium text-slate-400">
                失败阻断策略 (failure_policy)
              </label>
              {mode === 'serial' ? (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
                  <div className="font-semibold">
                    {TEST_FAILURE_POLICY_META.block_immediately.label}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {TEST_FAILURE_POLICY_META.block_immediately.description}
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  {(['finish_stage_then_block', 'fail_fast'] as const).map((p) => {
                    const active = failurePolicy === p;
                    const meta = TEST_FAILURE_POLICY_META[p];
                    return (
                      <button
                        key={p}
                        type="button"
                        data-testid={`stage-policy-${p}`}
                        onClick={() => setFailurePolicy(p)}
                        className={`w-full min-h-[44px] p-3 rounded-xl border text-left cursor-pointer ${
                          active
                            ? `${meta.bg} ${meta.border} ${meta.text}`
                            : 'bg-[#0b0e14] border-[#232c3d] text-slate-300 hover:bg-[#161c28]/60'
                        }`}
                      >
                        <div className="text-xs font-semibold">{meta.label}</div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {meta.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] cursor-pointer min-h-[44px]">
              <div>
                <div className="text-xs font-medium text-slate-200">标记为冒烟阶段 (smoke)</div>
                <div className="text-[11px] text-slate-500">
                  开启后在差量+冒烟 (delta_plus_smoke) 模式下始终保留本阶段
                </div>
              </div>
              <input
                data-testid="stage-smoke-checkbox"
                type="checkbox"
                checked={smoke}
                onChange={(e) => setSmoke(e.target.checked)}
                className="w-4 h-4 accent-teal-500"
              />
            </label>

            <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] cursor-pointer min-h-[44px]">
              <div>
                <div className="text-xs font-medium text-slate-200">启用该阶段</div>
                <div className="text-[11px] text-slate-500">
                  停用后发起新 Test Run 时跳过本阶段下所有用例
                </div>
              </div>
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="w-4 h-4 accent-sky-500"
              />
            </label>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
          </div>

          <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg text-xs font-medium text-slate-300 bg-[#161c28] md:bg-transparent border border-[#232c3d] md:border-transparent hover:bg-[#161c28] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="stage-save-btn"
              disabled={saving}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              {saving ? '保存中...' : isEditing ? '保存阶段' : '创建阶段'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// =====================================================================
// 3. Test Case Create / Edit Modal
// =====================================================================

interface CaseFormModalProps {
  open: boolean;
  stage: TestStageDTO | null;
  suiteDetail: TestSuiteDTO | null;
  editingCase: TestCaseDTO | null;
  onClose: () => void;
  onSaved: () => void;
}

export function CaseFormModal({
  open,
  stage,
  suiteDetail,
  editingCase,
  onClose,
  onSaved,
}: CaseFormModalProps) {
  const isEditing = Boolean(editingCase);
  const [caseKey, setCaseKey] = useState('');
  const [title, setTitle] = useState('');
  const [featureTagsText, setFeatureTagsText] = useState('');
  const [priority, setPriority] = useState<number>(1);
  const [enabled, setEnabled] = useState(true);
  const [smoke, setSmoke] = useState(false);
  const [selectedCaps, setSelectedCaps] = useState<string[]>([]);
  const [extraCapsText, setExtraCapsText] = useState('');
  const [selectedDeps, setSelectedDeps] = useState<string[]>([]);
  const [extraDepsText, setExtraDepsText] = useState('');
  const [leaseMinutesText, setLeaseMinutesText] = useState('');
  const [instructions, setInstructions] = useState('');
  const [criteriaPassed, setCriteriaPassed] = useState('');
  const [criteriaWarning, setCriteriaWarning] = useState('');
  const [criteriaFailed, setCriteriaFailed] = useState('');
  const [checkpoints, setCheckpoints] = useState<Array<TestCheckpoint & { _localId: string }>>([]);
  const [expandedCpIds, setExpandedCpIds] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const candidateDepKeys = useMemo(() => {
    if (!suiteDetail?.stages || !stage) return [];
    const stages = suiteDetail.stages;
    const stageIdx = stages.findIndex((s) => s.id === stage.id);
    if (stageIdx < 0) return [];
    const keys: string[] = [];
    for (let i = 0; i <= stageIdx; i++) {
      const st = stages[i];
      for (const c of st.cases ?? []) {
        if (editingCase && c.case_key === editingCase.case_key) continue;
        if (
          i === stageIdx &&
          stage.mode === 'serial' &&
          editingCase &&
          c.case_order >= editingCase.case_order
        ) {
          continue;
        }
        keys.push(c.case_key);
      }
    }
    return keys;
  }, [suiteDetail, stage, editingCase]);

  useEffect(() => {
    if (!open) return;
    if (editingCase) {
      setCaseKey(editingCase.case_key);
      setTitle(editingCase.title);
      setFeatureTagsText(editingCase.feature_tags.join(', '));
      setPriority(editingCase.priority);
      setEnabled(editingCase.enabled);
      setSmoke(Boolean(editingCase.smoke));
      const presetSet = new Set<string>(CAPABILITY_PRESETS);
      setSelectedCaps(editingCase.required_capabilities.filter((c) => presetSet.has(c)));
      setExtraCapsText(
        editingCase.required_capabilities.filter((c) => !presetSet.has(c)).join(', '),
      );
      const candSet = new Set<string>(candidateDepKeys);
      setSelectedDeps(editingCase.depends_on.filter((d) => candSet.has(d)));
      setExtraDepsText(editingCase.depends_on.filter((d) => !candSet.has(d)).join(', '));
      setLeaseMinutesText(
        editingCase.lease_minutes !== null ? String(editingCase.lease_minutes) : '',
      );
      setInstructions(editingCase.instructions);
      setCriteriaPassed(editingCase.expected_criteria.passed ?? '');
      setCriteriaWarning(editingCase.expected_criteria.warning ?? '');
      setCriteriaFailed(editingCase.expected_criteria.failed ?? '');
      const mappedCps = (editingCase.checkpoints ?? []).map((cp, idx) => ({
        ...cp,
        _localId: `${cp.checkpoint_key}-${idx}`,
      }));
      setCheckpoints(mappedCps);
      const initialExpanded: Record<string, boolean> = {};
      if (mappedCps[0]) initialExpanded[mappedCps[0]._localId] = true;
      setExpandedCpIds(initialExpanded);
    } else {
      setCaseKey('');
      setTitle('');
      setFeatureTagsText('');
      setPriority(1);
      setEnabled(true);
      setSmoke(false);
      setSelectedCaps([]);
      setExtraCapsText('');
      setSelectedDeps([]);
      setExtraDepsText('');
      setLeaseMinutesText('');
      setInstructions('');
      setCriteriaPassed('');
      setCriteriaWarning('');
      setCriteriaFailed('');
      setCheckpoints([]);
      setExpandedCpIds({});
    }
    setError(null);
  }, [open, editingCase, candidateDepKeys]);

  if (!open || !stage) return null;

  const toggleItem = (list: string[], setter: (v: string[]) => void, item: string) => {
    setter(list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
  };

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!stage) return;
    if (!isEditing && !caseKey.trim()) {
      setError('请填写用例唯一标识 (case_key)');
      return;
    }
    if (!title.trim()) {
      setError('请填写用例标题');
      return;
    }

    let leaseMinutes: number | null = null;
    if (leaseMinutesText.trim() !== '') {
      const parsed = Number.parseInt(leaseMinutesText.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 240) {
        setError('默认租约分钟数需在 1 ~ 240 之间（或留空跟随项目默认）');
        return;
      }
      leaseMinutes = parsed;
    }

    const featureTags = splitList(featureTagsText);
    const requiredCapabilities = Array.from(
      new Set([...selectedCaps, ...splitList(extraCapsText)]),
    );
    const dependsOn = Array.from(new Set([...selectedDeps, ...splitList(extraDepsText)]));
    const expectedCriteria = {
      ...(criteriaPassed.trim() ? { passed: criteriaPassed.trim() } : {}),
      ...(criteriaWarning.trim() ? { warning: criteriaWarning.trim() } : {}),
      ...(criteriaFailed.trim() ? { failed: criteriaFailed.trim() } : {}),
    };

    const normalizedCheckpoints: TestCheckpoint[] = [];
    const seenCpKeys = new Set<string>();
    for (let i = 0; i < checkpoints.length; i++) {
      const cp = checkpoints[i];
      const ck = cp.checkpoint_key.trim();
      const ct = cp.title.trim();
      const ce = cp.expected.trim();
      if (!ck || !ct || !ce) {
        setError(`第 ${i + 1} 条检查点缺少必填项（checkpoint_key / title / expected）`);
        return;
      }
      if (seenCpKeys.has(ck)) {
        setError(`检查点标识 "${ck}" 重复，请保证同一用例内唯一`);
        return;
      }
      seenCpKeys.add(ck);
      normalizedCheckpoints.push({
        checkpoint_key: ck,
        title: ct,
        precondition: cp.precondition ?? '',
        action: cp.action ?? '',
        expected: ce,
        ...(cp.when && cp.when.trim() ? { when: cp.when.trim() } : {}),
        verify_type: cp.verify_type ?? 'other',
        execution_mode: cp.execution_mode ?? 'automated',
        required: cp.required ?? true,
        evidence_required: cp.evidence_required ?? false,
        smoke: cp.smoke ?? false,
      });
    }

    setSaving(true);
    setError(null);
    try {
      if (editingCase) {
        await api.testHub.cases.update(editingCase.id, {
          title: title.trim(),
          feature_tags: featureTags,
          priority,
          enabled,
          smoke,
          depends_on: dependsOn,
          required_capabilities: requiredCapabilities,
          instructions,
          expected_criteria: expectedCriteria,
          checkpoints: normalizedCheckpoints,
          lease_minutes: leaseMinutes,
        });
      } else {
        const payload: CreateTestCaseInput = {
          case_key: caseKey.trim(),
          title: title.trim(),
          feature_tags: featureTags,
          priority,
          enabled,
          smoke,
          depends_on: dependsOn,
          required_capabilities: requiredCapabilities,
          instructions,
          expected_criteria: expectedCriteria,
          checkpoints: normalizedCheckpoints,
          lease_minutes: leaseMinutes,
        };
        await api.testHub.cases.create(stage.id, payload);
      }
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.details) {
        setError(`${err.message} (${JSON.stringify(err.details)})`);
      } else {
        setError(err instanceof ApiError ? err.message : '保存测试用例失败');
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/70 backdrop-blur-xs md:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        data-testid="case-form-modal"
        className="w-full md:max-w-3xl h-[100dvh] md:h-auto md:max-h-[92dvh] bg-[#11161f] md:border border-[#232c3d] md:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="px-4 md:px-5 py-3.5 border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              {isEditing
                ? `编辑测试用例 · ${editingCase?.case_key}`
                : `新增测试用例 · 阶段「${stage.name}」`}
            </h3>
            <p className="text-[11px] text-slate-400 truncate">
              所属阶段：{stage.stage_key} ({TEST_STAGE_MODE_META[stage.mode].shortLabel})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer shrink-0"
          >
            <X className="w-5 h-5 md:w-4 md:h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  用例标识 (case_key) *
                </label>
                <input
                  data-testid="case-key-input"
                  disabled={isEditing}
                  value={caseKey}
                  onChange={(e) => setCaseKey(e.target.value)}
                  placeholder="如 silent-install"
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70 disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  优先级 (priority)
                </label>
                <select
                  data-testid="case-priority-select"
                  value={priority}
                  onChange={(e) => setPriority(Number(e.target.value))}
                  className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                >
                  {[0, 1, 2, 3].map((p) => (
                    <option key={p} value={p}>
                      {PRIORITY_META[p].label} ({p === 0 ? '最高阻断' : p === 1 ? '核心' : p === 2 ? '常规' : '边缘'})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  默认租约 (分钟 1-240)
                </label>
                <input
                  data-testid="case-lease-input"
                  type="number"
                  min={1}
                  max={240}
                  value={leaseMinutesText}
                  onChange={(e) => setLeaseMinutesText(e.target.value)}
                  placeholder="默认继承项目设置"
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  用例标题 (title) *
                </label>
                <input
                  data-testid="case-title-input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="如 静默安装正式包并校验进程启动"
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  功能域标签 (逗号分隔)
                </label>
                <input
                  data-testid="case-tags-input"
                  value={featureTagsText}
                  onChange={(e) => setFeatureTagsText(e.target.value)}
                  placeholder="如 installer, smoke"
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                />
              </div>
            </div>

            {/* Required Capabilities */}
            <div className="space-y-1.5">
              <label className="block text-[11px] font-medium text-slate-400">
                执行环境能力要求 (required_capabilities)
              </label>
              <div className="flex flex-wrap gap-1.5">
                {CAPABILITY_PRESETS.map((cap) => {
                  const active = selectedCaps.includes(cap);
                  return (
                    <button
                      key={cap}
                      type="button"
                      data-testid={`case-cap-${cap}`}
                      onClick={() => toggleItem(selectedCaps, setSelectedCaps, cap)}
                      className={`min-h-[44px] md:min-h-0 px-2.5 py-1.5 md:py-1 rounded-lg text-xs font-mono border cursor-pointer ${
                        active
                          ? 'bg-sky-500/20 border-sky-500/50 text-sky-200'
                          : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {cap}
                    </button>
                  );
                })}
              </div>
              <input
                data-testid="case-extra-caps-input"
                value={extraCapsText}
                onChange={(e) => setExtraCapsText(e.target.value)}
                placeholder="补充自定义能力标签（逗号分隔，如 win11-vm, gpu）"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            {/* Depends On */}
            <div className="space-y-1.5">
              <label className="block text-[11px] font-medium text-slate-400">
                前置依赖用例 (depends_on — 仅可依赖前置阶段或同阶段前序用例)
              </label>
              {candidateDepKeys.length > 0 && (
                <div className="flex flex-wrap gap-1.5 p-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] max-h-28 overflow-y-auto">
                  {candidateDepKeys.map((dk) => {
                    const active = selectedDeps.includes(dk);
                    return (
                      <button
                        key={dk}
                        type="button"
                        data-testid={`case-dep-${dk}`}
                        onClick={() => toggleItem(selectedDeps, setSelectedDeps, dk)}
                        className={`min-h-[44px] md:min-h-0 px-2 py-1 rounded text-[11px] font-mono border cursor-pointer ${
                          active
                            ? 'bg-violet-500/20 border-violet-500/50 text-violet-200'
                            : 'bg-[#161c28] border-[#232c3d] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {dk}
                      </button>
                    );
                  })}
                </div>
              )}
              <input
                data-testid="case-extra-deps-input"
                value={extraDepsText}
                onChange={(e) => setExtraDepsText(e.target.value)}
                placeholder="手动填写依赖的 case_key（逗号分隔，可留空）"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            {/* Instructions */}
            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                执行指令 (instructions · 支持 Markdown)
              </label>
              <textarea
                data-testid="case-instructions-input"
                rows={4}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="写明测试 Agent 领单后需要执行的真实操作步骤、命令行、检查路径与证据上传要求..."
                className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70 leading-relaxed"
              />
            </div>

            {/* Expected Criteria */}
            <div className="space-y-2 p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d]">
              <div className="text-[11px] font-semibold text-slate-300">
                三级结果判定标准 (expected_criteria)
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[10px] font-medium text-emerald-300 mb-1">
                    通过标准 (passed)
                  </label>
                  <textarea
                    data-testid="case-criteria-passed-input"
                    rows={2}
                    value={criteriaPassed}
                    onChange={(e) => setCriteriaPassed(e.target.value)}
                    placeholder="如 安装退出码 0，主窗口 3s 内就绪"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-emerald-500/25 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-emerald-500/60"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-medium text-amber-300 mb-1">
                    告警标准 (warning · 不阻断)
                  </label>
                  <textarea
                    data-testid="case-criteria-warning-input"
                    rows={2}
                    value={criteriaWarning}
                    onChange={(e) => setCriteriaWarning(e.target.value)}
                    placeholder="如 冷启动耗时 >3s 但功能正常"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-amber-500/25 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/60"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-medium text-red-300 mb-1">
                    失败阻断标准 (failed)
                  </label>
                  <textarea
                    data-testid="case-criteria-failed-input"
                    rows={2}
                    value={criteriaFailed}
                    onChange={(e) => setCriteriaFailed(e.target.value)}
                    placeholder="如 安装崩溃、进程退出或核心校验失败"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-red-500/25 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-red-500/60"
                  />
                </div>
              </div>
            </div>

            {/* Structured Atomic Checkpoints Editor (APM-14 AC-1) */}
            <div
              data-testid="case-checkpoints-editor"
              className="space-y-2.5 p-3.5 rounded-xl bg-[#0b0e14] border border-[#232c3d]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-slate-200 flex flex-wrap items-center gap-2">
                    <span>原子检查点清单 (checkpoints[])</span>
                    <span className="px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/35 font-mono text-[10px] text-sky-200">
                      {checkpoints.length} 项 ·{' '}
                      {checkpoints.filter((c) => c.execution_mode !== 'manual_signoff').length} 自动 /{' '}
                      {checkpoints.filter((c) => c.execution_mode === 'manual_signoff').length} 人工
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    期望值与步骤支持 <code className="font-mono text-sky-300">{'{{params.*}}'}</code> 模板变量与安全{' '}
                    <code className="font-mono text-violet-300">when</code> 条件表达式
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="case-add-checkpoint-btn"
                  onClick={() => {
                    const nextNum = checkpoints.length + 1;
                    const localId = `cp-new-${Date.now()}-${nextNum}`;
                    setCheckpoints((prev) => [
                      ...prev,
                      {
                        _localId: localId,
                        checkpoint_key: `cp-${String(nextNum).padStart(2, '0')}`,
                        title: '',
                        precondition: '',
                        action: '',
                        expected: '',
                        when: '',
                        verify_type: 'ui_state',
                        execution_mode: 'automated',
                        required: true,
                        evidence_required: false,
                        smoke: false,
                      },
                    ]);
                    setExpandedCpIds((prev) => ({ ...prev, [localId]: true }));
                  }}
                  className="min-h-[40px] md:min-h-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-xs font-semibold text-sky-200 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  新增检查点
                </button>
              </div>

              {checkpoints.length === 0 ? (
                <div className="py-5 px-3 rounded-lg border border-dashed border-[#232c3d] text-center text-[11px] text-slate-500">
                  暂无结构化检查点（保持空数组将兼容传统自由指令执行模式）
                </div>
              ) : (
                <div className="space-y-2">
                  {checkpoints.map((cp, idx) => {
                    const isOpen = Boolean(expandedCpIds[cp._localId]);
                    const updateCp = (patch: Partial<TestCheckpoint>) => {
                      setCheckpoints((prev) =>
                        prev.map((item) =>
                          item._localId === cp._localId ? { ...item, ...patch } : item,
                        ),
                      );
                    };
                    const moveCp = (dir: -1 | 1) => {
                      const target = idx + dir;
                      if (target < 0 || target >= checkpoints.length) return;
                      setCheckpoints((prev) => {
                        const copy = [...prev];
                        const [picked] = copy.splice(idx, 1);
                        copy.splice(target, 0, picked);
                        return copy;
                      });
                    };

                    return (
                      <div
                        key={cp._localId}
                        data-testid={`checkpoint-editor-row-${idx}`}
                        className="rounded-xl bg-[#11161f] border border-[#232c3d] overflow-hidden"
                      >
                        <div className="px-3 py-2 flex items-center justify-between gap-2 bg-[#141b27]/70">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedCpIds((prev) => ({
                                ...prev,
                                [cp._localId]: !isOpen,
                              }))
                            }
                            className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                          >
                            {isOpen ? (
                              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            )}
                            <span className="font-mono text-[11px] font-bold text-sky-300 shrink-0">
                              #{idx + 1} {cp.checkpoint_key || '(未命名)'}
                            </span>
                            <span className="text-xs text-slate-200 truncate">
                              {cp.title || '点击展开编辑检查点'}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0 ${
                                cp.execution_mode === 'manual_signoff'
                                  ? 'bg-fuchsia-500/20 text-fuchsia-200'
                                  : 'bg-sky-500/15 text-sky-200'
                              }`}
                            >
                              {cp.execution_mode === 'manual_signoff' ? '人工' : '自动'}
                            </span>
                          </button>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveCp(-1)}
                              aria-label="上移检查点"
                              className="p-1 rounded text-slate-400 hover:text-slate-100 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === checkpoints.length - 1}
                              onClick={() => moveCp(1)}
                              aria-label="下移检查点"
                              className="p-1 rounded text-slate-400 hover:text-slate-100 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              data-testid={`checkpoint-delete-btn-${idx}`}
                              onClick={() =>
                                setCheckpoints((prev) =>
                                  prev.filter((item) => item._localId !== cp._localId),
                                )
                              }
                              aria-label="删除检查点"
                              className="p-1 rounded text-slate-400 hover:text-red-300 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {isOpen && (
                          <div className="p-3 space-y-2.5 border-t border-[#232c3d]">
                            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                              <div className="sm:col-span-4">
                                <label className="block text-[10px] text-slate-400 mb-0.5">
                                  检查点标识 (checkpoint_key) *
                                </label>
                                <input
                                  data-testid={`cp-key-input-${idx}`}
                                  value={cp.checkpoint_key}
                                  onChange={(e) => updateCp({ checkpoint_key: e.target.value })}
                                  placeholder="如 cp-reg-channel"
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100"
                                />
                              </div>
                              <div className="sm:col-span-8">
                                <label className="block text-[10px] text-slate-400 mb-0.5">
                                  检查点标题 (title) *
                                </label>
                                <input
                                  data-testid={`cp-title-input-${idx}`}
                                  value={cp.title}
                                  onChange={(e) => updateCp({ title: e.target.value })}
                                  placeholder="如 注册表写入渠道号校验"
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                                />
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <div>
                                <label className="block text-[10px] text-slate-400 mb-0.5">
                                  校验类型 (verify_type)
                                </label>
                                <select
                                  data-testid={`cp-verify-type-${idx}`}
                                  value={cp.verify_type}
                                  onChange={(e) =>
                                    updateCp({
                                      verify_type: e.target.value as TestCheckpointVerifyType,
                                    })
                                  }
                                  className="w-full px-2 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                                >
                                  {Object.entries(TEST_CHECKPOINT_VERIFY_TYPE_LABELS).map(
                                    ([k, lbl]) => (
                                      <option key={k} value={k}>
                                        {lbl} ({k})
                                      </option>
                                    ),
                                  )}
                                </select>
                              </div>

                              <div>
                                <label className="block text-[10px] text-slate-400 mb-0.5">
                                  执行模式 (execution_mode)
                                </label>
                                <select
                                  data-testid={`cp-exec-mode-${idx}`}
                                  value={cp.execution_mode}
                                  onChange={(e) =>
                                    updateCp({
                                      execution_mode: e.target
                                        .value as TestCheckpointExecutionMode,
                                    })
                                  }
                                  className="w-full px-2 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                                >
                                  <option value="automated">AI 自动 (automated)</option>
                                  <option value="manual_signoff">
                                    外部授权/支付配合 (manual_signoff)
                                  </option>
                                </select>
                              </div>

                              <div>
                                <label className="block text-[10px] text-slate-400 mb-0.5">
                                  生效条件 (when · 可选)
                                </label>
                                <input
                                  data-testid={`cp-when-input-${idx}`}
                                  value={cp.when ?? ''}
                                  onChange={(e) => updateCp({ when: e.target.value })}
                                  placeholder="如 params.has_promo == true"
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100"
                                />
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[10px] text-slate-400 mb-0.5">
                                  前置条件 (precondition)
                                </label>
                                <input
                                  data-testid={`cp-precondition-input-${idx}`}
                                  value={cp.precondition}
                                  onChange={(e) => updateCp({ precondition: e.target.value })}
                                  placeholder="如 静默安装退出码为 0"
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                                />
                              </div>
                              <div>
                                <label className="block text-[10px] text-slate-400 mb-0.5">
                                  核验操作 (action)
                                </label>
                                <input
                                  data-testid={`cp-action-input-${idx}`}
                                  value={cp.action}
                                  onChange={(e) => updateCp({ action: e.target.value })}
                                  placeholder="如 读取注册表 HKLM\...\Channel"
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                                />
                              </div>
                            </div>

                            <div>
                              <label className="block text-[10px] text-emerald-300 mb-0.5">
                                确定期望值 (expected · 支持 {'{{params.*}}'}) *
                              </label>
                              <input
                                data-testid={`cp-expected-input-${idx}`}
                                value={cp.expected}
                                onChange={(e) => updateCp({ expected: e.target.value })}
                                placeholder="如 Channel == {{params.channel_id}} 且主进程正常运行"
                                className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-emerald-500/30 text-xs font-mono text-slate-100"
                              />
                            </div>

                            <div className="flex flex-wrap items-center gap-4 pt-1 text-[11px] text-slate-300">
                              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={cp.smoke}
                                  onChange={(e) => updateCp({ smoke: e.target.checked })}
                                  className="accent-teal-500"
                                />
                                <span>smoke (冒烟核心)</span>
                              </label>
                              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={cp.required}
                                  onChange={(e) => updateCp({ required: e.target.checked })}
                                  className="accent-sky-500"
                                />
                                <span>required (必检)</span>
                              </label>
                              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={cp.evidence_required}
                                  onChange={(e) =>
                                    updateCp({ evidence_required: e.target.checked })
                                  }
                                  className="accent-amber-500"
                                />
                                <span>evidence_required (必传证据)</span>
                              </label>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] cursor-pointer min-h-[44px]">
                <div>
                  <div className="text-xs font-medium text-slate-200">标记为冒烟用例 (smoke)</div>
                  <div className="text-[11px] text-slate-500">
                    在差量+冒烟模式下始终纳入验证
                  </div>
                </div>
                <input
                  data-testid="case-smoke-checkbox"
                  type="checkbox"
                  checked={smoke}
                  onChange={(e) => setSmoke(e.target.checked)}
                  className="w-4 h-4 accent-teal-500"
                />
              </label>

              <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] cursor-pointer min-h-[44px]">
                <div>
                  <div className="text-xs font-medium text-slate-200">启用该测试用例</div>
                  <div className="text-[11px] text-slate-500">
                    停用后发起新 Test Run 时不会冻结执行此用例
                  </div>
                </div>
                <input
                  data-testid="case-enabled-checkbox"
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="w-4 h-4 accent-sky-500"
                />
              </label>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
          </div>

          <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg text-xs font-medium text-slate-300 bg-[#161c28] md:bg-transparent border border-[#232c3d] md:border-transparent hover:bg-[#161c28] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="case-save-btn"
              disabled={saving}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              {saving ? '保存中...' : isEditing ? '保存用例' : '创建用例'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// =====================================================================
// 4. Bulk JSON Import / Export Modal
// =====================================================================

interface SuiteJsonModalProps {
  open: boolean;
  mode: 'import' | 'export';
  projectId: string;
  projectPrefix: string;
  targetSuite?: TestSuiteDTO | null;
  onClose: () => void;
  onImported: (firstSuiteId?: string) => void;
}

const SAMPLE_IMPORT_TEMPLATE = {
  suites: [
    {
      suite_key: 'release-gate',
      name: '正式包发版准入流水线',
      description: '串行安装冷启动 -> 并行核心功能矩阵 -> 串行干净卸载',
      default_rerun_mode: 'full',
      enabled: true,
      stages: [
        {
          stage_key: 'bootstrap',
          name: '安装与冷启动 (串行)',
          mode: 'serial',
          failure_policy: 'block_immediately',
          cases: [
            {
              case_key: 'pkg-install',
              title: '正式包静默安装与签名校验',
              priority: 0,
              feature_tags: ['installer', 'smoke'],
              required_capabilities: ['macos'],
              instructions: '安装新构建包并校验签名与版本号',
              expected_criteria: {
                passed: '退出码 0 且二进制签名有效',
                warning: '安装耗时超过预期阈值但成功完成',
                failed: '安装失败或签名异常',
              },
            },
          ],
        },
        {
          stage_key: 'core-matrix',
          name: '核心业务并发验证 (并行)',
          mode: 'parallel',
          failure_policy: 'finish_stage_then_block',
          cases: [
            {
              case_key: 'account-sync',
              title: '账号登录与云端同步',
              priority: 1,
              feature_tags: ['auth', 'sync'],
              depends_on: ['pkg-install'],
            },
            {
              case_key: 'offline-export',
              title: '离线报表导出校验',
              priority: 1,
              feature_tags: ['export'],
              depends_on: ['pkg-install'],
            },
          ],
        },
      ],
    },
  ],
};

export function SuiteJsonModal({
  open,
  mode,
  projectId,
  projectPrefix,
  targetSuite,
  onClose,
  onImported,
}: SuiteJsonModalProps) {
  const [jsonText, setJsonText] = useState('');
  const [prune, setPrune] = useState(false);
  const [loadingExport, setLoadingExport] = useState(false);
  const [importing, setImporting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<{
    message: string;
    firstSuiteId?: string;
    details: Array<{
      suite_key: string;
      created: boolean;
      stages: { created: number; updated: number; pruned: number };
      cases: { created: number; updated: number; pruned: number };
    }>;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setImportSuccess(null);
    setCopied(false);
    setPrune(false);
    if (mode === 'import') {
      setJsonText('');
    } else {
      setLoadingExport(true);
      const loader = targetSuite
        ? api.testHub.suites.exportOne(targetSuite.id)
        : api.testHub.suites.exportProject(projectId);
      loader
        .then((res) => {
          setJsonText(JSON.stringify(res, null, 2));
        })
        .catch((err) => {
          setError(err instanceof ApiError ? err.message : '导出 JSON 失败');
        })
        .finally(() => {
          setLoadingExport(false);
        });
    }
  }, [open, mode, projectId, targetSuite]);

  if (!open) return null;

  function handleFileSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setImportSuccess(null);
    const reader = new FileReader();
    reader.onload = () => {
      setJsonText(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => {
      setError(`读取文件「${file.name}」失败`);
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  }

  async function handleImportSubmit(e: FormEvent) {
    e.preventDefault();
    if (!jsonText.trim()) {
      setError('请粘贴或选择要导入的 JSON 内容');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch (err) {
      setError(`JSON 语法解析失败：${err instanceof Error ? err.message : '格式错误'}`);
      return;
    }

    let suitesPayload: ImportTestSuiteInput[] | null = null;
    let payloadPrune = prune;
    if (Array.isArray(parsed)) {
      suitesPayload = parsed as ImportTestSuiteInput[];
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.suites)) {
        suitesPayload = obj.suites as ImportTestSuiteInput[];
        if (typeof obj.prune === 'boolean' && !prune) {
          payloadPrune = obj.prune;
        }
      } else if (typeof obj.suite_key === 'string') {
        suitesPayload = [obj as unknown as ImportTestSuiteInput];
      }
    }

    if (!suitesPayload || suitesPayload.length === 0) {
      setError('JSON 必须包含非空的 suites 数组或单个含 suite_key 的套件对象');
      return;
    }

    setImporting(true);
    setError(null);
    setImportSuccess(null);
    try {
      const res = await api.testHub.suites.import(projectId, {
        suites: suitesPayload,
        prune: payloadPrune,
      });
      const totalStages = res.suites.reduce(
        (n, s) => n + s.stages.created + s.stages.updated,
        0,
      );
      const totalCases = res.suites.reduce(
        (n, s) => n + s.cases.created + s.cases.updated,
        0,
      );
      const firstId = res.suites[0]?.suite_id;
      setImportSuccess({
        message: `导入成功：同步 ${res.suites.length} 个测试套件、${totalStages} 个阶段、${totalCases} 条用例`,
        firstSuiteId: firstId,
        details: res.suites,
      });
      onImported(firstId);
    } catch (err) {
      if (err instanceof ApiError) {
        const extra =
          err.details && typeof err.details === 'object'
            ? ` (${JSON.stringify(err.details)})`
            : '';
        setError(`${err.message}${extra}`);
      } else {
        setError('导入失败，请检查字段格式与依赖关系');
      }
    } finally {
      setImporting(false);
    }
  }

  async function handleCopy() {
    const ok = await copyToClipboard(jsonText);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  }

  function handleDownload() {
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const slug = targetSuite ? targetSuite.suite_key : `${projectPrefix.toLowerCase()}-all-suites`;
    a.href = url;
    a.download = `test-suites-${slug}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/70 backdrop-blur-xs md:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        data-testid="suite-json-modal"
        className="w-full md:max-w-2xl h-[100dvh] md:h-auto md:max-h-[90dvh] bg-[#11161f] md:border border-[#232c3d] md:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="px-4 md:px-5 py-3.5 border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FileJson className="w-4 h-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              {mode === 'import'
                ? 'JSON 批量导入测试套件与流水线'
                : targetSuite
                  ? `导出套件 JSON · ${targetSuite.suite_key}`
                  : '导出当前项目全部测试套件 JSON'}
            </h3>
          </div>
          <button
            type="button"
            data-testid="suite-json-close-btn"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer shrink-0"
          >
            <X className="w-5 h-5 md:w-4 md:h-4" />
          </button>
        </div>

        <form onSubmit={handleImportSubmit} className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-3.5">
            {mode === 'import' ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-400">
                    支持按 <code className="font-mono text-sky-300">suite_key / stage_key / case_key</code>{' '}
                    幂等新增或更新
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="testhub-fill-sample-json-btn"
                      onClick={() => {
                        setError(null);
                        setImportSuccess(null);
                        setJsonText(JSON.stringify(SAMPLE_IMPORT_TEMPLATE, null, 2));
                      }}
                      className="inline-flex items-center gap-1 min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                      填入示例模板
                    </button>
                    <button
                      type="button"
                      data-testid="testhub-pick-json-file-btn"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-sky-300 font-medium cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      选择 JSON 文件
                    </button>
                    <input
                      ref={fileInputRef}
                      data-testid="testhub-json-file-input"
                      type="file"
                      accept=".json,application/json"
                      onChange={handleFileSelected}
                      className="hidden"
                    />
                  </div>
                </div>

                <textarea
                  data-testid="testhub-json-textarea"
                  rows={13}
                  value={jsonText}
                  onChange={(e) => {
                    setJsonText(e.target.value);
                    if (importSuccess) setImportSuccess(null);
                  }}
                  placeholder='粘贴 { "suites": [ ... ] } 或单个套件 JSON...'
                  className="w-full px-3 py-2.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70 leading-relaxed"
                />

                <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] cursor-pointer min-h-[44px]">
                  <div>
                    <div className="text-xs font-medium text-slate-200">
                      清理未包含的旧阶段与用例 (prune)
                    </div>
                    <div className="text-[11px] text-slate-500">
                      开启后，同名 Suite 下不在本次 JSON 内的旧阶段/用例将被同步移除
                    </div>
                  </div>
                  <input
                    data-testid="testhub-json-prune-checkbox"
                    type="checkbox"
                    checked={prune}
                    onChange={(e) => setPrune(e.target.checked)}
                    className="w-4 h-4 accent-sky-500"
                  />
                </label>
              </>
            ) : loadingExport ? (
              <div className="py-16 flex items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                正在生成标准 JSON...
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-400">
                    标准格式 <code className="font-mono text-sky-300">agent-pm.test-suites/v1</code>
                    ，可直接版本化入库或跨项目导入
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid="testhub-copy-json-btn"
                      onClick={handleCopy}
                      className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-200 cursor-pointer"
                    >
                      {copied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                          <span className="text-emerald-300">已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-sky-400" />
                          <span>复制 JSON</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid="testhub-download-json-btn"
                      onClick={handleDownload}
                      className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      下载 .json
                    </button>
                  </div>
                </div>

                <textarea
                  data-testid="testhub-export-json-output"
                  readOnly
                  rows={15}
                  value={jsonText}
                  className="w-full px-3 py-2.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-200 focus:outline-none leading-relaxed"
                />
              </>
            )}

            {importSuccess && (
              <div
                data-testid="testhub-import-success"
                className="p-3.5 rounded-xl bg-emerald-500/12 border border-emerald-500/35 text-xs text-emerald-200 space-y-1.5"
              >
                <div className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{importSuccess.message}</span>
                </div>
                <div className="space-y-1 pl-6 text-[11px] font-mono text-emerald-300/90">
                  {importSuccess.details.map((d) => (
                    <div key={d.suite_key}>
                      {d.suite_key} ({d.created ? '新建' : '更新'}) · Stages +{d.stages.created}/~
                      {d.stages.updated}
                      {d.stages.pruned > 0 ? `/-${d.stages.pruned}` : ''} · Cases +{d.cases.created}
                      /~{d.cases.updated}
                      {d.cases.pruned > 0 ? `/-${d.cases.pruned}` : ''}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                data-testid="testhub-json-error"
                className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-300"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="break-words min-w-0">{error}</span>
              </div>
            )}
          </div>

          <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg text-xs font-medium text-slate-300 bg-[#161c28] md:bg-transparent border border-[#232c3d] md:border-transparent hover:bg-[#161c28] cursor-pointer"
            >
              {mode === 'export' || importSuccess ? '完成并关闭' : '取消'}
            </button>
            {mode === 'import' && (
              <button
                type="submit"
                data-testid="testhub-import-submit-btn"
                disabled={importing}
                className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                {importing ? '导入校验中...' : '执行批量导入'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
