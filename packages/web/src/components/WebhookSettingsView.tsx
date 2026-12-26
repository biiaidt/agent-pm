import { useState, useEffect, useCallback, type FormEvent } from 'react';
import {
  Webhook,
  Globe,
  FolderKanban,
  Send,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  AlertCircle,
  AlertTriangle,
  Clock,
  Loader2,
  Plus,
  Trash2,
  EyeOff,
  Save,
} from 'lucide-react';
import type {
  GlobalWebhookConfigResponse,
  HumanWebhookConfigDTO,
  HumanWebhookConfigSource,
  HumanWebhookDeliveryDTO,
  HumanWebhookDeliveryStatus,
  ProjectDTO,
  ProjectWebhookConfigResponse,
  UpsertHumanWebhookConfigInput,
  WebhookTestPingResultDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { formatDateTime } from '../utils';

interface WebhookSettingsViewProps {
  projects: ProjectDTO[];
  activeProjectId: string | null;
  onSelectProject: (projectId: string) => void;
}

type ScopeTab = 'project' | 'global';
type DeliveriesFilter = 'current_project' | 'all';

interface HeaderDraftRow {
  id: string;
  key: string;
  value: string;
}

const SOURCE_META: Record<
  HumanWebhookConfigSource,
  { label: string; shortLabel: string; badgeClass: string; desc: string }
> = {
  project_db: {
    label: '项目级覆盖 (project_db)',
    shortLabel: 'project_db',
    badgeClass: 'bg-sky-500/20 text-sky-200 border-sky-400/50',
    desc: '当前使用此项目的独立数据库覆盖配置（最高优先级）',
  },
  global_db: {
    label: '全局默认 (global_db)',
    shortLabel: 'global_db',
    badgeClass: 'bg-violet-500/20 text-violet-200 border-violet-400/50',
    desc: '当前继承自全局数据库默认配置',
  },
  env: {
    label: '环境变量 (env)',
    shortLabel: 'env',
    badgeClass: 'bg-amber-500/20 text-amber-200 border-amber-400/50',
    desc: '当前回退至服务端环境变量默认配置',
  },
  none: {
    label: '未配置 (none)',
    shortLabel: 'none',
    badgeClass: 'bg-slate-700/40 text-slate-300 border-slate-600/60',
    desc: '当前未配置任何可用 Webhook 地址',
  },
};

const DELIVERY_STATUS_META: Record<
  HumanWebhookDeliveryStatus,
  { label: string; badgeClass: string }
> = {
  delivered: {
    label: '成功',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  },
  failed: {
    label: '失败',
    badgeClass: 'bg-red-500/20 text-red-300 border-red-500/40',
  },
  deduped: {
    label: '去重跳过',
    badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  },
  pending: {
    label: '推送中',
    badgeClass: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  },
  not_configured: {
    label: '未配置',
    badgeClass: 'bg-slate-700/40 text-slate-400 border-slate-600/50',
  },
};

function SourceBadge({
  source,
  testId,
}: {
  source: HumanWebhookConfigSource;
  testId?: string;
}) {
  const meta = SOURCE_META[source] ?? SOURCE_META.none;
  return (
    <span
      data-testid={testId}
      data-source={source}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono border ${meta.badgeClass}`}
    >
      {meta.label}
    </span>
  );
}

function DeliveryStatusBadge({ status }: { status: HumanWebhookDeliveryStatus }) {
  const meta = DELIVERY_STATUS_META[status] ?? {
    label: status,
    badgeClass: 'bg-slate-700/40 text-slate-300 border-slate-600/50',
  };
  return (
    <span
      data-status={status}
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border whitespace-nowrap ${meta.badgeClass}`}
    >
      {meta.label}
    </span>
  );
}

function validateHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function WebhookSettingsView({
  projects,
  activeProjectId,
  onSelectProject,
}: WebhookSettingsViewProps) {
  const selectedProjectId = activeProjectId ?? projects[0]?.id ?? null;
  const selectedProject = projects.find((p) => p.id === selectedProjectId) ?? null;

  const [scopeTab, setScopeTab] = useState<ScopeTab>(selectedProjectId ? 'project' : 'global');
  const [globalConfig, setGlobalConfig] = useState<GlobalWebhookConfigResponse | null>(null);
  const [projectConfig, setProjectConfig] = useState<ProjectWebhookConfigResponse | null>(null);
  const [loadingConfigs, setLoadingConfigs] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Form draft state (URL & token inputs ALWAYS start empty and clear immediately after save!)
  const [enabled, setEnabled] = useState(true);
  const [urlInput, setUrlInput] = useState('');
  const [clearUrl, setClearUrl] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [clearToken, setClearToken] = useState(false);
  const [headerRows, setHeaderRows] = useState<HeaderDraftRow[]>([]);
  const [clearHeaders, setClearHeaders] = useState(false);
  const [timeoutMsInput, setTimeoutMsInput] = useState('4500');
  const [dedupeWindowMsInput, setDedupeWindowMsInput] = useState('5000');

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  // Two-step confirmation for deleting project override / global override
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);

  // One-click test ping state
  const [testingPing, setTestingPing] = useState(false);
  const [testPingResult, setTestPingResult] = useState<WebhookTestPingResultDTO | null>(null);
  const [testPingError, setTestPingError] = useState<string | null>(null);

  // Recent deliveries list
  const [deliveriesFilter, setDeliveriesFilter] = useState<DeliveriesFilter>(
    selectedProjectId ? 'current_project' : 'all',
  );
  const [deliveriesStatusFilter, setDeliveriesStatusFilter] = useState<string>('');
  const [deliveries, setDeliveries] = useState<HumanWebhookDeliveryDTO[]>([]);
  const [loadingDeliveries, setLoadingDeliveries] = useState(false);
  const [deliveriesError, setDeliveriesError] = useState<string | null>(null);

  const hydrateFormFromConfig = useCallback(
    (override: HumanWebhookConfigDTO | null, effective: HumanWebhookConfigDTO | null) => {
      const base = override ?? effective;
      // Default to enabled=true when creating a new override; preserve exact toggle when override exists
      setEnabled(override ? override.enabled : true);
      setUrlInput('');
      setClearUrl(false);
      setTokenInput('');
      setClearToken(false);
      setHeaderRows([]);
      setClearHeaders(false);
      setTimeoutMsInput(String(base?.timeout_ms ?? 4500));
      setDedupeWindowMsInput(String(base?.dedupe_window_ms ?? 5000));
      setConfirmReset(false);
    },
    [],
  );

  const loadConfigs = useCallback(async () => {
    setLoadingConfigs(true);
    setLoadError(null);
    try {
      const [gRes, pRes] = await Promise.all([
        api.webhooks.getGlobalConfig(),
        selectedProjectId ? api.webhooks.getProjectConfig(selectedProjectId) : Promise.resolve(null),
      ]);
      setGlobalConfig(gRes);
      setProjectConfig(pRes);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : '加载 Webhook 配置失败');
    } finally {
      setLoadingConfigs(false);
    }
  }, [selectedProjectId]);

  const loadDeliveries = useCallback(async () => {
    setLoadingDeliveries(true);
    setDeliveriesError(null);
    try {
      const res = await api.webhooks.listDeliveries({
        project_id:
          deliveriesFilter === 'current_project' && selectedProjectId
            ? selectedProjectId
            : undefined,
        status: deliveriesStatusFilter || undefined,
        limit: 50,
      });
      setDeliveries(res.items);
    } catch (err) {
      setDeliveriesError(err instanceof ApiError ? err.message : '加载推送记录失败');
    } finally {
      setLoadingDeliveries(false);
    }
  }, [deliveriesFilter, deliveriesStatusFilter, selectedProjectId]);

  useEffect(() => {
    void loadConfigs();
  }, [loadConfigs]);

  useEffect(() => {
    void loadDeliveries();
  }, [loadDeliveries]);

  // Keep form synchronized when switching tab, changing project, or reloading configs
  useEffect(() => {
    if (scopeTab === 'project') {
      hydrateFormFromConfig(projectConfig?.override ?? null, projectConfig?.effective ?? null);
    } else {
      hydrateFormFromConfig(globalConfig?.override ?? null, globalConfig?.effective ?? null);
    }
  }, [scopeTab, projectConfig, globalConfig, hydrateFormFromConfig]);

  // Clear test ping result & feedback banners when switching project or tab
  useEffect(() => {
    setFormError(null);
    setFormSuccess(null);
    setTestPingError(null);
    setTestPingResult(null);
    setConfirmReset(false);
  }, [scopeTab, selectedProjectId]);

  const currentScopeOverride: HumanWebhookConfigDTO | null =
    scopeTab === 'project' ? (projectConfig?.override ?? null) : (globalConfig?.override ?? null);
  const currentScopeEffective: HumanWebhookConfigDTO | null =
    scopeTab === 'project' ? (projectConfig?.effective ?? null) : (globalConfig?.effective ?? null);

  const hasSavedOverrideUrl = Boolean(currentScopeOverride?.has_url);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    if (scopeTab === 'project' && !selectedProjectId) {
      setFormError('请先选择一个项目再保存项目级配置');
      return;
    }

    const trimmedUrl = urlInput.trim();
    if (trimmedUrl && !validateHttpUrl(trimmedUrl)) {
      setFormError('Webhook URL 必须是合法的 http:// 或 https:// 地址');
      return;
    }

    const willHaveUrl = clearUrl ? false : Boolean(trimmedUrl || hasSavedOverrideUrl);
    if (enabled && !willHaveUrl) {
      setFormError('启用 Webhook 时必须提供有效的 Webhook URL（或先保留已有配置）');
      return;
    }

    const timeoutMs = Number(timeoutMsInput);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 5000) {
      setFormError('超时时间 timeout_ms 必须是 100 ~ 5000 之间的整数（毫秒）');
      return;
    }

    const dedupeWindowMs = Number(dedupeWindowMsInput);
    if (!Number.isInteger(dedupeWindowMs) || dedupeWindowMs < 0 || dedupeWindowMs > 60000) {
      setFormError('去重窗口 dedupe_window_ms 必须是 0 ~ 60000 之间的整数（毫秒）');
      return;
    }

    const payload: UpsertHumanWebhookConfigInput = {
      enabled,
      timeout_ms: timeoutMs,
      dedupe_window_ms: dedupeWindowMs,
    };

    if (clearUrl) {
      payload.clear_url = true;
    } else if (trimmedUrl) {
      payload.url = trimmedUrl;
    }

    const trimmedToken = tokenInput.trim();
    if (clearToken) {
      payload.clear_token = true;
    } else if (trimmedToken) {
      payload.token = trimmedToken;
    }

    if (clearHeaders) {
      payload.clear_headers = true;
    } else if (headerRows.length > 0) {
      const headersMap: Record<string, string> = {};
      for (const row of headerRows) {
        const k = row.key.trim();
        if (!k) {
          setFormError('自定义 Header 名称不能为空，请填写或移除空行');
          return;
        }
        headersMap[k] = row.value;
      }
      payload.headers = headersMap;
    }

    setSaving(true);
    try {
      if (scopeTab === 'project' && selectedProjectId) {
        await api.webhooks.upsertProjectConfig(selectedProjectId, payload);
        setFormSuccess(`项目「${selectedProject?.name ?? selectedProjectId}」的 Webhook 覆盖配置已保存（URL 与密钥已脱敏保护）`);
      } else {
        await api.webhooks.upsertGlobalConfig(payload);
        setFormSuccess('全局默认 Webhook 配置已保存（URL 与密钥已脱敏保护）');
      }
      // Immediately wipe plaintext fields from React state before reloading masked DTOs
      setUrlInput('');
      setTokenInput('');
      setHeaderRows([]);
      setClearUrl(false);
      setClearToken(false);
      setClearHeaders(false);
      await loadConfigs();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : '保存 Webhook 配置失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmReset() {
    setFormError(null);
    setFormSuccess(null);
    setResetting(true);
    try {
      if (scopeTab === 'project' && selectedProjectId) {
        const res = await api.webhooks.deleteProjectConfig(selectedProjectId);
        setFormSuccess(
          `已删除项目级覆盖，当前恢复继承「${SOURCE_META[res.effective.source].label}」`,
        );
      } else {
        const res = await api.webhooks.deleteGlobalConfig();
        setFormSuccess(
          `已清空全局数据库覆盖，当前回退至「${SOURCE_META[res.effective.source].label}」`,
        );
      }
      setConfirmReset(false);
      await loadConfigs();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : '重置配置失败');
    } finally {
      setResetting(false);
    }
  }

  async function handleTestPing() {
    if (testingPing) return;
    setTestPingError(null);
    setTestPingResult(null);
    if (scopeTab === 'project' && !selectedProjectId) {
      setTestPingError('请先选择项目后再发起测试推送');
      return;
    }
    setTestingPing(true);
    try {
      const result =
        scopeTab === 'project' && selectedProjectId
          ? await api.webhooks.testProject(selectedProjectId)
          : await api.webhooks.testGlobal();
      setTestPingResult(result);
      await loadDeliveries();
    } catch (err) {
      setTestPingError(err instanceof ApiError ? err.message : '测试推送请求失败');
    } finally {
      setTestingPing(false);
    }
  }

  function addHeaderRow() {
    setClearHeaders(false);
    setHeaderRows((prev) => [
      ...prev,
      { id: `hdr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, key: '', value: '' },
    ]);
  }

  function updateHeaderRow(id: string, field: 'key' | 'value', val: string) {
    setHeaderRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: val } : row)),
    );
  }

  function removeHeaderRow(id: string) {
    setHeaderRows((prev) => prev.filter((row) => row.id !== id));
  }

  return (
    <div data-testid="webhook-settings-view" className="space-y-5 min-w-0">
      {/* Header & Precedence Explanation */}
      <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 md:p-5 space-y-3.5 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-400/35 flex items-center justify-center shrink-0 mt-0.5">
              <Webhook className="w-5 h-5 text-sky-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-100">
                Webhook 推送设置
              </h2>
              <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                配置人工配合队列与流水线异常的秒级异步 Webhook 唤起地址。直接粘贴 Orca Copy URL 保存后自动脱敏存储，绝不回显完整密钥。
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="webhook-reload-all-btn"
            onClick={() => {
              void loadConfigs();
              void loadDeliveries();
            }}
            disabled={loadingConfigs || loadingDeliveries}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#2d394f] text-xs text-slate-200 cursor-pointer shrink-0 disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loadingConfigs || loadingDeliveries ? 'animate-spin' : ''}`}
            />
            刷新状态
          </button>
        </div>

        {/* Precedence Chain Banner */}
        <div
          data-testid="webhook-precedence-banner"
          className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs"
        >
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="text-slate-400 font-medium">生效优先级：</span>
          <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-200 border border-sky-400/35 font-mono text-[11px]">
            项目级覆盖 (project_db)
          </span>
          <span className="text-slate-500">&gt;</span>
          <span className="px-2 py-0.5 rounded bg-violet-500/15 text-violet-200 border border-violet-400/35 font-mono text-[11px]">
            全局默认 (global_db)
          </span>
          <span className="text-slate-500">&gt;</span>
          <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-200 border border-amber-400/35 font-mono text-[11px]">
            环境变量 (env)
          </span>
        </div>

        {loadError && (
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{loadError}</span>
          </div>
        )}
      </section>

      {/* Scope Tabs (Project Override vs Global Default) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <button
          type="button"
          data-testid="webhook-tab-project"
          aria-pressed={scopeTab === 'project'}
          onClick={() => setScopeTab('project')}
          className={`text-left p-4 rounded-xl border transition cursor-pointer ${
            scopeTab === 'project'
              ? 'bg-sky-500/12 border-sky-400/60 shadow-sm shadow-sky-950/30'
              : 'bg-[#11161f] border-[#232c3d] hover:border-[#34425c]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-100">
              <FolderKanban className="w-4 h-4 text-sky-400" />
              当前项目级覆盖（project_db）
            </span>
            {projectConfig && (
              <SourceBadge
                source={projectConfig.effective.source}
                testId="webhook-tab-project-source"
              />
            )}
          </div>
          <p className="text-[11px] text-slate-400 mt-1.5">
            {selectedProject
              ? `针对项目「${selectedProject.name} (${selectedProject.id})」独立配置直连 Webhook，优先级高于全局默认。`
              : '针对单个项目配置专属 Webhook 覆盖地址。'}
          </p>
        </button>

        <button
          type="button"
          data-testid="webhook-tab-global"
          aria-pressed={scopeTab === 'global'}
          onClick={() => setScopeTab('global')}
          className={`text-left p-4 rounded-xl border transition cursor-pointer ${
            scopeTab === 'global'
              ? 'bg-violet-500/12 border-violet-400/60 shadow-sm shadow-violet-950/30'
              : 'bg-[#11161f] border-[#232c3d] hover:border-[#34425c]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Globe className="w-4 h-4 text-violet-400" />
              全局默认配置（global_db）
            </span>
            {globalConfig && (
              <SourceBadge
                source={globalConfig.effective.source}
                testId="webhook-tab-global-source"
              />
            )}
          </div>
          <p className="text-[11px] text-slate-400 mt-1.5">
            未配置项目级覆盖的所有项目自动继承此配置；删除全局覆盖后回退至环境变量。
          </p>
        </button>
      </div>

      {/* Main Config Card */}
      <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 md:p-5 space-y-5 min-w-0">
        {/* Project Selector Bar (in Project tab) */}
        {scopeTab === 'project' && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#232c3d]">
            <div className="flex items-center gap-2.5 flex-wrap">
              <label
                htmlFor="webhook-project-selector"
                className="text-xs font-medium text-slate-300"
              >
                目标项目：
              </label>
              {projects.length > 0 ? (
                <select
                  id="webhook-project-selector"
                  data-testid="webhook-project-selector"
                  value={selectedProjectId ?? ''}
                  onChange={(e) => onSelectProject(e.target.value)}
                  className="min-h-[40px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#2d394f] text-xs font-medium text-slate-100 focus:outline-none focus:border-sky-500/70"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.id})
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-xs text-slate-500">暂无项目</span>
              )}
            </div>

            {projectConfig && (
              <div className="text-[11px] text-slate-400">
                {projectConfig.override ? (
                  <span
                    data-testid="webhook-project-override-status"
                    className="inline-flex items-center gap-1.5 text-sky-300 font-medium"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    已启用项目级独立覆盖
                  </span>
                ) : (
                  <span
                    data-testid="webhook-project-override-status"
                    className="inline-flex items-center gap-1.5 text-slate-400"
                  >
                    未设置项目级覆盖（当前继承自 {SOURCE_META[projectConfig.effective.source].label}）
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Current Effective Summary Box */}
        {currentScopeEffective && (
          <div
            data-testid="webhook-effective-summary"
            className="rounded-xl bg-[#0b0e14] border border-[#232c3d] p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold text-slate-200">
                  {scopeTab === 'project' ? '当前项目实际生效配置' : '当前全局实际生效配置'}
                </span>
                <SourceBadge
                  source={currentScopeEffective.source}
                  testId="webhook-effective-source-badge"
                />
                <span
                  data-testid="webhook-effective-enabled-badge"
                  className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                    currentScopeEffective.enabled && currentScopeEffective.has_url
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                      : 'bg-slate-700/40 text-slate-400 border-slate-600/50'
                  }`}
                >
                  {currentScopeEffective.enabled && currentScopeEffective.has_url
                    ? '生效中'
                    : currentScopeEffective.enabled
                      ? '缺少 URL'
                      : '已停用'}
                </span>
              </div>
              {currentScopeEffective.updated_at && (
                <span className="text-[11px] text-slate-500 font-mono">
                  更新于 {formatDateTime(currentScopeEffective.updated_at)}
                  {currentScopeEffective.updated_by_name
                    ? ` · ${currentScopeEffective.updated_by_name}`
                    : ''}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="md:col-span-2 bg-[#11161f] border border-[#232c3d] rounded-lg px-3 py-2 min-w-0">
                <div className="text-[10px] uppercase tracking-wider text-slate-500 flex items-center gap-1">
                  <EyeOff className="w-3 h-3 text-slate-400" />
                  生效地址（已脱敏）
                </div>
                <div
                  data-testid="webhook-effective-url"
                  className="font-mono text-xs text-slate-200 mt-0.5 break-all"
                >
                  {currentScopeEffective.url_masked ?? currentScopeEffective.url ?? '未配置'}
                </div>
              </div>

              <div className="bg-[#11161f] border border-[#232c3d] rounded-lg px-3 py-2 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase tracking-wider text-slate-500">
                    Bearer Token
                  </span>
                  <span
                    data-testid="webhook-effective-token"
                    className="font-mono text-[11px] text-slate-200"
                  >
                    {currentScopeEffective.has_token
                      ? `已配置 (${currentScopeEffective.token_preview ?? '****'})`
                      : '未配置'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase tracking-wider text-slate-500">
                    超时 / 去重
                  </span>
                  <span className="font-mono text-[11px] text-slate-300 tabular-nums">
                    {currentScopeEffective.timeout_ms}ms / {currentScopeEffective.dedupe_window_ms}ms
                  </span>
                </div>
                {currentScopeEffective.header_names.length > 0 && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] uppercase tracking-wider text-slate-500">
                      自定义头
                    </span>
                    <span className="font-mono text-[11px] text-sky-300 truncate">
                      {currentScopeEffective.header_names.join(', ')}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {scopeTab === 'global' && globalConfig && (
              <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-2 pt-1 border-t border-[#1e2636]">
                <span className="text-slate-500">环境变量默认 (env)：</span>
                <span className="font-mono text-slate-300">
                  {globalConfig.env_default.has_url
                    ? (globalConfig.env_default.url_masked ?? globalConfig.env_default.url)
                    : '未配置'}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Configuration Edit Form */}
        <form
          data-testid="webhook-config-form"
          onSubmit={handleSave}
          className="space-y-4"
        >
          {/* Enabled Switch */}
          <div className="flex items-center justify-between gap-4 p-3 rounded-lg bg-[#0b0e14] border border-[#232c3d]">
            <div>
              <div className="text-xs font-semibold text-slate-100">
                启用此作用域 Webhook 推送
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {scopeTab === 'project'
                  ? '关闭并保存项目级覆盖后，将显式停用该项目的 Webhook 推送（如需恢复继承全局，请点击下方「恢复继承全局」）。'
                  : '关闭后所有继承全局默认的项目将暂停 Webhook 推送。'}
              </div>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
              <input
                type="checkbox"
                data-testid="webhook-enabled-toggle"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="w-4 h-4 accent-sky-500 cursor-pointer"
              />
              <span className="text-xs font-medium text-slate-200">
                {enabled ? '已启用' : '已停用'}
              </span>
            </label>
          </div>

          {/* Webhook URL Input */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="webhook-url-input"
                className="text-xs font-medium text-slate-200"
              >
                Webhook URL（支持直接粘贴 Orca Copy URL）
              </label>
              {hasSavedOverrideUrl && (
                <span
                  data-testid="webhook-saved-url-masked"
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-emerald-500/12 border border-emerald-500/35 text-[11px] font-mono text-emerald-200"
                >
                  <EyeOff className="w-3 h-3 shrink-0" />
                  已保存：{currentScopeOverride?.url_masked ?? currentScopeOverride?.url}
                </span>
              )}
            </div>
            <input
              id="webhook-url-input"
              data-testid="webhook-url-input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              disabled={clearUrl}
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder={
                hasSavedOverrideUrl
                  ? '留空则保持已保存的加密/脱敏 URL 不变；粘贴新 URL 可覆盖更新'
                  : 'https://... 或 http://...（粘贴 Orca Webhook Copy URL）'
              }
              className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70 disabled:opacity-50"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                仅允许 <code className="font-mono text-slate-300">http://</code> 或{' '}
                <code className="font-mono text-slate-300">https://</code>；保存后服务端与界面均严格脱敏，绝不回显明文完整密钥 URL。
              </span>
              {hasSavedOverrideUrl && !enabled && (
                <label className="inline-flex items-center gap-1.5 text-amber-300 cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid="webhook-clear-url-checkbox"
                    checked={clearUrl}
                    onChange={(e) => {
                      setClearUrl(e.target.checked);
                      if (e.target.checked) setUrlInput('');
                    }}
                    className="accent-amber-500"
                  />
                  保存时清空已存 URL
                </label>
              )}
            </div>
          </div>

          {/* Optional Bearer Token + Timeout + Dedupe */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="webhook-token-input"
                  className="text-xs font-medium text-slate-200"
                >
                  Bearer Token（可选）
                </label>
                <span
                  data-testid="webhook-saved-token-status"
                  className="text-[11px] font-mono text-slate-400"
                >
                  {currentScopeOverride?.has_token
                    ? `已存 ${currentScopeOverride.token_preview ?? '****'}`
                    : '未配置'}
                </span>
              </div>
              <input
                id="webhook-token-input"
                data-testid="webhook-token-input"
                type="password"
                autoComplete="new-password"
                disabled={clearToken}
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder={
                  currentScopeOverride?.has_token
                    ? '留空保持已有 Token 不变'
                    : '可选，自动作为 Authorization: Bearer ...'
                }
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70 disabled:opacity-50"
              />
              {currentScopeOverride?.has_token && (
                <label className="inline-flex items-center gap-1.5 text-[11px] text-amber-300 cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid="webhook-clear-token-checkbox"
                    checked={clearToken}
                    onChange={(e) => {
                      setClearToken(e.target.checked);
                      if (e.target.checked) setTokenInput('');
                    }}
                    className="accent-amber-500"
                  />
                  清空已保存 Token
                </label>
              )}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="webhook-timeout-input"
                className="block text-xs font-medium text-slate-200"
              >
                超时时间 timeout_ms
              </label>
              <input
                id="webhook-timeout-input"
                data-testid="webhook-timeout-input"
                type="number"
                min={100}
                max={5000}
                step={100}
                value={timeoutMsInput}
                onChange={(e) => setTimeoutMsInput(e.target.value)}
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
              />
              <div className="text-[11px] text-slate-400">
                范围 100 ~ 5000 ms（短超时上限 5000ms）
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="webhook-dedupe-input"
                className="block text-xs font-medium text-slate-200"
              >
                去重窗口 dedupe_window_ms
              </label>
              <input
                id="webhook-dedupe-input"
                data-testid="webhook-dedupe-input"
                type="number"
                min={0}
                max={60000}
                step={500}
                value={dedupeWindowMsInput}
                onChange={(e) => setDedupeWindowMsInput(e.target.value)}
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
              />
              <div className="text-[11px] text-slate-400">
                范围 0 ~ 60000 ms（0 表示不去重）
              </div>
            </div>
          </div>

          {/* Optional Custom Headers */}
          <div className="space-y-2 p-3 rounded-lg bg-[#0b0e14] border border-[#232c3d]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="text-xs font-medium text-slate-200">
                  自定义请求头（可选）
                </div>
                <div className="text-[11px] text-slate-400">
                  {currentScopeOverride && currentScopeOverride.header_names.length > 0
                    ? `已保存 Header 键名（值已隐藏）：${currentScopeOverride.header_names.join(', ')}。不添加新行时保持原有自定义头不变。`
                    : '如需附加自定义 Header（如 X-Webhook-Channel），可在此新增。'}
                </div>
              </div>
              <div className="flex items-center gap-3">
                {currentScopeOverride && currentScopeOverride.header_names.length > 0 && (
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-amber-300 cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="webhook-clear-headers-checkbox"
                      checked={clearHeaders}
                      onChange={(e) => {
                        setClearHeaders(e.target.checked);
                        if (e.target.checked) setHeaderRows([]);
                      }}
                      className="accent-amber-500"
                    />
                    清空自定义头
                  </label>
                )}
                <button
                  type="button"
                  data-testid="webhook-add-header-btn"
                  onClick={addHeaderRow}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#161c28] hover:bg-[#1e2636] border border-[#2d394f] text-[11px] text-slate-200 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  添加 Header
                </button>
              </div>
            </div>

            {headerRows.length > 0 && (
              <div className="space-y-2 pt-1">
                {headerRows.map((row, idx) => (
                  <div
                    key={row.id}
                    className="grid grid-cols-1 sm:grid-cols-[1fr_1.5fr_auto] gap-2 items-center"
                  >
                    <input
                      type="text"
                      data-testid={`webhook-header-key-${idx}`}
                      value={row.key}
                      onChange={(e) => updateHeaderRow(row.id, 'key', e.target.value)}
                      placeholder="Header 名称，如 X-Channel"
                      className="px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                    />
                    <input
                      type="password"
                      autoComplete="new-password"
                      data-testid={`webhook-header-val-${idx}`}
                      value={row.value}
                      onChange={(e) => updateHeaderRow(row.id, 'value', e.target.value)}
                      placeholder="Header 值（保存后不回显）"
                      className="px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                    />
                    <button
                      type="button"
                      onClick={() => removeHeaderRow(row.id)}
                      className="inline-flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-red-300 hover:bg-red-500/10 cursor-pointer"
                      aria-label="删除此 Header"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Feedback Banners */}
          {formError && (
            <div
              data-testid="webhook-form-error"
              className="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-red-500/10 border border-red-500/35 text-xs text-red-300"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {formSuccess && (
            <div
              data-testid="webhook-form-success"
              className="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/35 text-xs text-emerald-200"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
              <span>{formSuccess}</span>
            </div>
          )}

          {/* Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#232c3d]">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                data-testid="webhook-save-btn"
                disabled={saving || (scopeTab === 'project' && !selectedProjectId)}
                className="min-h-[42px] md:min-h-0 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition cursor-pointer"
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                {saving
                  ? '保存中...'
                  : scopeTab === 'project'
                    ? '保存项目级覆盖'
                    : '保存全局默认配置'}
              </button>

              <button
                type="button"
                data-testid="webhook-test-ping-btn"
                disabled={testingPing || (scopeTab === 'project' && !selectedProjectId)}
                onClick={handleTestPing}
                className="min-h-[42px] md:min-h-0 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500/18 hover:bg-emerald-500/28 border border-emerald-400/45 disabled:opacity-50 text-emerald-200 font-semibold text-xs transition cursor-pointer"
              >
                {testingPing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                {testingPing ? '测试推送中...' : '一键测试推送'}
              </button>
            </div>

            {/* Reset / Inherit Global with two-step confirmation */}
            {currentScopeOverride && (
              <div className="flex items-center gap-2">
                {!confirmReset ? (
                  <button
                    type="button"
                    data-testid={
                      scopeTab === 'project'
                        ? 'webhook-reset-project-btn'
                        : 'webhook-reset-global-btn'
                    }
                    onClick={() => setConfirmReset(true)}
                    className="min-h-[40px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/12 hover:bg-amber-500/20 border border-amber-500/40 text-amber-200 text-xs font-medium cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    {scopeTab === 'project' ? '恢复继承全局' : '重置全局覆盖'}
                  </button>
                ) : (
                  <div
                    data-testid="webhook-reset-confirm-bar"
                    className="flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-lg bg-red-500/12 border border-red-500/40 text-xs"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                    <span className="text-red-200">
                      {scopeTab === 'project'
                        ? '确认删除项目级覆盖并恢复继承全局？'
                        : '确认清空全局覆盖并回退至环境变量？'}
                    </span>
                    <button
                      type="button"
                      data-testid="webhook-reset-confirm-btn"
                      disabled={resetting}
                      onClick={handleConfirmReset}
                      className="px-2.5 py-1 rounded bg-red-500 hover:bg-red-400 text-white font-semibold text-[11px] cursor-pointer disabled:opacity-50"
                    >
                      {resetting ? '处理中...' : '确认执行'}
                    </button>
                    <button
                      type="button"
                      data-testid="webhook-reset-cancel-btn"
                      onClick={() => setConfirmReset(false)}
                      className="px-2 py-1 rounded bg-[#161c28] text-slate-300 hover:text-white text-[11px] cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </form>

        {/* Test Ping Error */}
        {testPingError && (
          <div
            data-testid="webhook-test-error"
            className="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-red-500/10 border border-red-500/35 text-xs text-red-300"
          >
            <XCircle className="w-4 h-4 shrink-0" />
            <span>测试推送失败：{testPingError}</span>
          </div>
        )}

        {/* Test Ping Result Card */}
        {testPingResult && (
          <div
            data-testid="webhook-test-result"
            data-status={testPingResult.status}
            className={`rounded-xl border p-4 space-y-2.5 ${
              testPingResult.status === 'delivered'
                ? 'bg-emerald-500/8 border-emerald-500/40'
                : testPingResult.status === 'not_configured'
                  ? 'bg-amber-500/8 border-amber-500/40'
                  : 'bg-red-500/8 border-red-500/40'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                {testPingResult.status === 'delivered' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <XCircle className="w-4 h-4 text-red-400 shrink-0" />
                )}
                <span className="text-xs font-semibold text-slate-100">
                  一键测试推送结果（webhook.test_ping）
                </span>
                <DeliveryStatusBadge status={testPingResult.status} />
                <SourceBadge
                  source={testPingResult.source}
                  testId="webhook-test-source"
                />
              </div>
              <span className="text-[11px] font-mono text-slate-400">
                {formatDateTime(testPingResult.completed_at)}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <div className="px-3 py-2 rounded-lg bg-[#0b0e14]/80 border border-[#232c3d]">
                <div className="text-[10px] text-slate-500">HTTP 状态码</div>
                <div
                  data-testid="webhook-test-http-status"
                  className="font-mono text-sm font-semibold text-slate-100 mt-0.5 tabular-nums"
                >
                  {testPingResult.http_status !== null ? testPingResult.http_status : '—'}
                </div>
              </div>
              <div className="px-3 py-2 rounded-lg bg-[#0b0e14]/80 border border-[#232c3d]">
                <div className="text-[10px] text-slate-500">探测耗时</div>
                <div
                  data-testid="webhook-test-duration"
                  className="font-mono text-sm font-semibold text-slate-100 mt-0.5 tabular-nums"
                >
                  {testPingResult.duration_ms} ms
                </div>
              </div>
              <div className="px-3 py-2 rounded-lg bg-[#0b0e14]/80 border border-[#232c3d] min-w-0">
                <div className="text-[10px] text-slate-500">Delivery ID</div>
                <div
                  data-testid="webhook-test-delivery-id"
                  className="font-mono text-[11px] text-sky-300 mt-1 truncate"
                  title={testPingResult.delivery_id}
                >
                  {testPingResult.delivery_id}
                </div>
              </div>
            </div>

            {testPingResult.target_url && (
              <div className="text-[11px] text-slate-400 font-mono break-all">
                目标地址（已脱敏）：
                <span data-testid="webhook-test-target-url" className="text-slate-200">
                  {testPingResult.target_url}
                </span>
              </div>
            )}

            {(testPingResult.response_preview || testPingResult.error_message) && (
              <div
                data-testid="webhook-test-detail"
                className="px-3 py-2 rounded-lg bg-[#0b0e14]/80 border border-[#232c3d] font-mono text-[11px] text-slate-200 break-all"
              >
                {testPingResult.error_message ?? testPingResult.response_preview}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Recent Deliveries Panel */}
      <section
        data-testid="webhook-deliveries-panel"
        className="bg-[#11161f] border border-[#232c3d] rounded-xl overflow-hidden min-w-0"
      >
        <div className="px-4 md:px-5 py-3.5 border-b border-[#232c3d] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100">
              最近推送记录 ({deliveries.length})
            </h3>
            <span className="hidden sm:inline font-mono text-[11px] text-slate-500">
              webhook_deliveries
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg bg-[#0b0e14] border border-[#232c3d] p-0.5">
              <button
                type="button"
                data-testid="deliveries-filter-project"
                disabled={!selectedProjectId}
                onClick={() => setDeliveriesFilter('current_project')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer disabled:opacity-40 ${
                  deliveriesFilter === 'current_project'
                    ? 'bg-sky-500/20 text-sky-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                当前项目
              </button>
              <button
                type="button"
                data-testid="deliveries-filter-all"
                onClick={() => setDeliveriesFilter('all')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  deliveriesFilter === 'all'
                    ? 'bg-sky-500/20 text-sky-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                全部
              </button>
            </div>

            <select
              data-testid="deliveries-status-filter"
              aria-label="按推送状态筛选"
              value={deliveriesStatusFilter}
              onChange={(e) => setDeliveriesStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-200 focus:outline-none focus:border-sky-500/70"
            >
              <option value="">全部状态</option>
              <option value="delivered">成功 (delivered)</option>
              <option value="failed">失败 (failed)</option>
              <option value="deduped">去重 (deduped)</option>
              <option value="not_configured">未配置 (not_configured)</option>
              <option value="pending">推送中 (pending)</option>
            </select>

            <button
              type="button"
              data-testid="deliveries-refresh-btn"
              onClick={() => void loadDeliveries()}
              disabled={loadingDeliveries}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#2d394f] text-xs text-slate-200 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingDeliveries ? 'animate-spin' : ''}`}
              />
              刷新
            </button>
          </div>
        </div>

        {deliveriesError && (
          <div className="m-4 flex items-center gap-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{deliveriesError}</span>
          </div>
        )}

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#232c3d] bg-[#0e131b] text-[11px] font-medium text-slate-400">
                <th className="px-4 py-2.5">时间</th>
                <th className="px-3 py-2.5">项目</th>
                <th className="px-3 py-2.5">事件类型</th>
                <th className="px-3 py-2.5">状态</th>
                <th className="px-3 py-2.5">HTTP</th>
                <th className="px-3 py-2.5">耗时</th>
                <th className="px-3 py-2.5">来源</th>
                <th className="px-4 py-2.5">脱敏地址 / 错误详情</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1e2636] text-xs">
              {loadingDeliveries && deliveries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                    <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
                    加载推送记录...
                  </td>
                </tr>
              ) : deliveries.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    data-testid="deliveries-empty"
                    className="px-4 py-10 text-center text-slate-500"
                  >
                    暂无符合条件的 Webhook 推送记录。可点击上方「一键测试推送」验证连通性。
                  </td>
                </tr>
              ) : (
                deliveries.map((item) => (
                  <tr
                    key={item.id}
                    data-testid="delivery-row"
                    data-delivery-id={item.id}
                    data-event-type={item.event_type}
                    className="hover:bg-[#161c28]/50"
                  >
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                      {formatDateTime(item.created_at)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-slate-200 whitespace-nowrap">
                      {item.project_id ?? (
                        <span className="text-violet-300">全局</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-[#161c28] border border-[#2d394f] text-slate-200">
                        {item.event_type}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <DeliveryStatusBadge status={item.status} />
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-slate-300 tabular-nums whitespace-nowrap">
                      {item.http_status !== null ? item.http_status : '—'}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-slate-300 tabular-nums whitespace-nowrap">
                      {item.duration_ms !== null ? `${item.duration_ms} ms` : '—'}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span className="font-mono text-[11px] text-slate-300">
                        {item.config_source}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 max-w-[360px]">
                      {item.target_url && (
                        <div className="font-mono text-[11px] text-slate-400 truncate" title={item.target_url}>
                          {item.target_url}
                        </div>
                      )}
                      {item.error_message ? (
                        <div
                          className="text-[11px] text-red-300 break-words mt-0.5"
                          title={item.error_message}
                        >
                          {item.error_message}
                        </div>
                      ) : (
                        !item.target_url && <span className="text-slate-500">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards */}
        <div className="md:hidden p-3 space-y-2.5">
          {loadingDeliveries && deliveries.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
              加载推送记录...
            </div>
          ) : deliveries.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              暂无符合条件的 Webhook 推送记录。
            </div>
          ) : (
            deliveries.map((item) => (
              <div
                key={item.id}
                className="p-3 rounded-lg bg-[#0b0e14] border border-[#232c3d] space-y-1.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-slate-200 truncate">
                    {item.event_type}
                  </span>
                  <DeliveryStatusBadge status={item.status} />
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400">
                  <span>{formatDateTime(item.created_at)}</span>
                  <span>·</span>
                  <span>{item.project_id ?? '全局'}</span>
                  <span>·</span>
                  <span>HTTP {item.http_status ?? '—'}</span>
                  <span>·</span>
                  <span>{item.duration_ms !== null ? `${item.duration_ms}ms` : '—'}</span>
                  <span>·</span>
                  <span>{item.config_source}</span>
                </div>
                {item.target_url && (
                  <div className="font-mono text-[11px] text-slate-400 break-all">
                    {item.target_url}
                  </div>
                )}
                {item.error_message && (
                  <div className="text-[11px] text-red-300 break-words">
                    {item.error_message}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
