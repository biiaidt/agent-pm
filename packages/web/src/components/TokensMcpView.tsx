import { useState, useEffect, useCallback, type FormEvent } from 'react';
import {
  KeyRound,
  Plus,
  Copy,
  Check,
  ShieldOff,
  Terminal,
  AlertCircle,
  X,
  Loader2,
  Plug,
} from 'lucide-react';
import type { ApiTokenDTO, ProjectDTO, Role } from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { copyToClipboard, formatDateTime, ROLE_LABELS } from '../utils';

interface TokensMcpViewProps {
  projects: ProjectDTO[];
  activeProjectId: string | null;
}

export function TokensMcpView({ projects, activeProjectId }: TokensMcpViewProps) {
  const [tokens, setTokens] = useState<ApiTokenDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Create form
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('worker');
  const [allProjects, setAllProjects] = useState(true);
  const [selectedProjects, setSelectedProjects] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  // One-time plaintext modal
  const [revealedToken, setRevealedToken] = useState<{
    token: string;
    record: ApiTokenDTO;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadTokens = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.tokens.list();
      setTokens(res.tokens);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载 Token 列表失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写 Token 名称');
      return;
    }
    const projectIds = allProjects
      ? ['*']
      : selectedProjects.length > 0
        ? selectedProjects
        : ['*'];

    setCreating(true);
    setError(null);
    try {
      const res = await api.tokens.create({
        name: name.trim(),
        role,
        project_ids: projectIds,
      });
      setName('');
      setRevealedToken(res);
      await loadTokens();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建 Token 失败');
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(id: string) {
    setRevokingId(id);
    try {
      await api.tokens.revoke(id);
      await loadTokens();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '吊销 Token 失败');
    } finally {
      setRevokingId(null);
    }
  }

  async function handleCopy(id: string, text: string) {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
    }
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3200';
  const mcpUrl = `${origin}/mcp`;
  const mcpConfigJson = JSON.stringify(
    {
      mcpServers: {
        'agent-pm': {
          url: mcpUrl,
          headers: {
            Authorization: 'Bearer <YOUR_AGENT_PM_TOKEN>',
          },
        },
      },
    },
    null,
    2,
  );

  const sampleProjectId = activeProjectId ?? projects[0]?.id ?? 'scenevoca';
  const curlCmd = `curl -sS -H "Authorization: Bearer <YOUR_AGENT_PM_TOKEN>" \\\n  "${origin}/api/projects/${sampleProjectId}/snapshot" | jq .`;

  return (
    <div className="space-y-5">
      {/* Create Token Card */}
      <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 md:p-5 space-y-4 min-w-0">
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-sky-400" />
          <h2 className="text-sm font-semibold text-slate-100">签发 API Token</h2>
        </div>

        <form onSubmit={handleCreate} className="space-y-3.5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                Token 名称
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如 macbook-worker / orchestrator-main"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">角色权限</label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
                className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
              >
                {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">项目范围</label>
              <div className="flex flex-wrap items-center gap-3 min-h-[44px] md:min-h-0 md:h-[34px]">
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer py-1">
                  <input
                    type="radio"
                    checked={allProjects}
                    onChange={() => setAllProjects(true)}
                    className="accent-sky-500"
                  />
                  全部项目 (*)
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer py-1">
                  <input
                    type="radio"
                    checked={!allProjects}
                    onChange={() => setAllProjects(false)}
                    className="accent-sky-500"
                  />
                  指定项目
                </label>
              </div>
            </div>
          </div>

          {!allProjects && (
            <div className="flex flex-wrap gap-1.5 p-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d]">
              {projects.length === 0 ? (
                <span className="text-xs text-slate-500">暂无可选项目</span>
              ) : (
                projects.map((p) => {
                  const selected = selectedProjects.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() =>
                        setSelectedProjects((prev) =>
                          prev.includes(p.id)
                            ? prev.filter((id) => id !== p.id)
                            : [...prev, p.id],
                        )
                      }
                      className={`min-h-[38px] md:min-h-0 px-2.5 py-1.5 md:py-1 rounded-md text-xs font-mono border cursor-pointer ${
                        selected
                          ? 'bg-sky-500/20 border-sky-500/50 text-sky-200'
                          : 'bg-[#161c28] border-[#232c3d] text-slate-400'
                      }`}
                    >
                      {p.id}
                    </button>
                  );
                })
              )}
            </div>
          )}

          {error && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={creating}
              className="w-full md:w-auto min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {creating ? '签发中...' : '生成 Token'}
            </button>
          </div>
        </form>
      </section>

      {/* Tokens Table (desktop) & Cards (mobile) */}
      <section className="bg-[#11161f] border border-[#232c3d] rounded-xl overflow-hidden min-w-0">
        <div className="px-4 md:px-5 py-3 border-b border-[#232c3d] flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-100">
            已签发 Token ({tokens.length})
          </h3>
        </div>

        {/* Mobile Token Cards (< md) */}
        <div
          data-testid="mobile-token-card-list"
          className="md:hidden p-3 space-y-2.5"
        >
          {loading ? (
            <div className="py-8 text-center text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
              加载中...
            </div>
          ) : tokens.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              暂未签发任何 API Token
            </div>
          ) : (
            tokens.map((t) => {
              const revoked = Boolean(t.revoked_at);
              const roleBadge =
                t.role === 'admin'
                  ? 'bg-red-500/15 text-red-300 border-red-500/35'
                  : t.role === 'orchestrator'
                    ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/35'
                    : 'bg-sky-500/15 text-sky-300 border-sky-500/35';
              return (
                <div
                  key={t.id}
                  className={`rounded-xl border p-3.5 space-y-2.5 min-w-0 ${
                    revoked
                      ? 'bg-[#0b0e14]/40 border-[#232c3d]/60 opacity-55'
                      : 'bg-[#0e131b] border-[#232c3d]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-100 truncate">
                        {t.name}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400 mt-0.5">
                        {t.token_prefix}…
                      </div>
                    </div>
                    <span
                      className={`inline-block font-mono text-[10px] px-2 py-0.5 rounded-full border shrink-0 ${roleBadge}`}
                    >
                      {t.role}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[11px] bg-[#11161f] border border-[#232c3d]/70 rounded-lg p-2.5">
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-500 mb-0.5">项目范围</div>
                      <div className="font-mono text-slate-200 truncate">
                        {t.project_ids.join(', ')}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-500 mb-0.5">状态 / 使用</div>
                      <div className={revoked ? 'text-zinc-500' : 'text-emerald-300'}>
                        {revoked ? '已吊销' : '有效'}
                      </div>
                    </div>
                  </div>

                  {!revoked && (
                    <button
                      type="button"
                      disabled={revokingId === t.id}
                      onClick={() => handleRevoke(t.id)}
                      className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/35 transition cursor-pointer disabled:opacity-50"
                    >
                      <ShieldOff className="w-3.5 h-3.5" />
                      吊销此 Token
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table (>= md) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#232c3d] bg-[#0b0e14]/40 text-[11px] text-slate-400">
                <th className="py-2.5 px-5">名称</th>
                <th className="py-2.5 px-3">前缀</th>
                <th className="py-2.5 px-3">角色</th>
                <th className="py-2.5 px-3">项目范围</th>
                <th className="py-2.5 px-3">最近使用</th>
                <th className="py-2.5 px-3">状态</th>
                <th className="py-2.5 px-5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#232c3d]/70">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-400">
                    <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
                    加载中...
                  </td>
                </tr>
              ) : tokens.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    暂未签发任何 API Token
                  </td>
                </tr>
              ) : (
                tokens.map((t) => {
                  const revoked = Boolean(t.revoked_at);
                  const roleBadge =
                    t.role === 'admin'
                      ? 'bg-red-500/15 text-red-300 border-red-500/35'
                      : t.role === 'orchestrator'
                        ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/35'
                        : 'bg-sky-500/15 text-sky-300 border-sky-500/35';
                  return (
                    <tr key={t.id} className={revoked ? 'opacity-50' : ''}>
                      <td className="py-2.5 px-5 font-medium text-slate-100">
                        {t.name}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-400">
                        {t.token_prefix}…
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-block font-mono text-[10px] px-2 py-0.5 rounded-full border ${roleBadge}`}
                        >
                          {t.role}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-300">
                        {t.project_ids.join(', ')}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-400">
                        {t.last_used_at ? formatDateTime(t.last_used_at) : '未使用'}
                      </td>
                      <td className="py-2.5 px-3">
                        {revoked ? (
                          <span className="text-[11px] text-zinc-500">已吊销</span>
                        ) : (
                          <span className="text-[11px] text-emerald-300">有效</span>
                        )}
                      </td>
                      <td className="py-2.5 px-5 text-right">
                        {!revoked && (
                          <button
                            type="button"
                            disabled={revokingId === t.id}
                            onClick={() => handleRevoke(t.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] text-red-300 hover:bg-red-500/15 border border-transparent hover:border-red-500/35 transition cursor-pointer disabled:opacity-50"
                          >
                            <ShieldOff className="w-3 h-3" />
                            吊销
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* MCP Config & Quick Curl */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 min-w-0">
        <section className="min-w-0 bg-[#11161f] border border-[#232c3d] rounded-xl p-4 md:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Plug className="w-4 h-4 text-emerald-400 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-100">
                Antigravity MCP 接入配置
              </h3>
            </div>
            <button
              type="button"
              onClick={() => handleCopy('mcp-json', mcpConfigJson)}
              className="inline-flex items-center gap-1 min-h-[38px] md:min-h-0 px-3 md:px-2.5 py-1.5 md:py-1 rounded-md bg-[#161c28] hover:bg-[#1e2636] border border-[#232c3d] text-xs md:text-[11px] text-slate-200 cursor-pointer shrink-0"
            >
              {copiedId === 'mcp-json' ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  已复制
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  复制 JSON
                </>
              )}
            </button>
          </div>
          <p className="text-[11px] text-slate-400">
            粘贴到 Antigravity <span className="font-mono">mcp_config.json</span> 并替换上方签发的 Bearer Token：
          </p>
          <pre className="p-3.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-[11px] font-mono text-sky-200 overflow-x-auto max-w-full leading-relaxed">
            {mcpConfigJson}
          </pre>
        </section>

        <section className="min-w-0 bg-[#11161f] border border-[#232c3d] rounded-xl p-4 md:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-cyan-400 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-100">
                Snapshot 快速验证 (curl)
              </h3>
            </div>
            <button
              type="button"
              onClick={() => handleCopy('curl-cmd', curlCmd)}
              className="inline-flex items-center gap-1 min-h-[38px] md:min-h-0 px-3 md:px-2.5 py-1.5 md:py-1 rounded-md bg-[#161c28] hover:bg-[#1e2636] border border-[#232c3d] text-xs md:text-[11px] text-slate-200 cursor-pointer shrink-0"
            >
              {copiedId === 'curl-cmd' ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  已复制
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  复制命令
                </>
              )}
            </button>
          </div>
          <p className="text-[11px] text-slate-400">
            验证 Token 连通性与当前项目 <span className="font-mono">{sampleProjectId}</span> 的实时态势快照：
          </p>
          <pre className="p-3.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-[11px] font-mono text-emerald-200 overflow-x-auto max-w-full leading-relaxed">
            {curlCmd}
          </pre>
        </section>
      </div>

      {/* One-time Plaintext Token Reveal Modal */}
      {revealedToken && (
        <div className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/80 backdrop-blur-sm p-0 md:p-4">
          <div className="w-full md:max-w-lg bg-[#11161f] border-t md:border border-amber-500/45 rounded-t-2xl md:rounded-2xl shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col">
            <div className="pt-2 pb-0.5 flex justify-center md:hidden shrink-0 bg-amber-500/10">
              <span className="w-10 h-1 rounded-full bg-amber-400/50" />
            </div>
            <div className="flex items-center justify-between px-4 md:px-5 py-3 md:py-3.5 border-b border-[#232c3d] bg-amber-500/10 shrink-0">
              <div className="flex items-center gap-2 text-amber-200 min-w-0">
                <KeyRound className="w-4 h-4 shrink-0" />
                <h3 className="text-sm font-semibold truncate">请立即复制并妥善保存 Token</h3>
              </div>
              <button
                type="button"
                onClick={() => setRevealedToken(null)}
                aria-label="关闭 Token 展示弹窗"
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1 -mr-2 md:mr-0 text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
              >
                <X className="w-5 h-5 md:w-4 md:h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain p-4 md:p-5 space-y-4">
              <p className="text-xs text-slate-300 leading-relaxed">
                出于安全考虑，明文 Token <span className="text-amber-300 font-semibold">仅显示这一次</span>，关闭窗口后将无法再次查看。
              </p>

              <div className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] flex flex-col sm:flex-row sm:items-center gap-2">
                <code className="flex-1 text-xs font-mono text-emerald-300 break-all select-all">
                  {revealedToken.token}
                </code>
                <button
                  type="button"
                  onClick={() => handleCopy('revealed', revealedToken.token)}
                  className="shrink-0 min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-1 px-3 py-2 md:py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  {copiedId === 'revealed' ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      复制
                    </>
                  )}
                </button>
              </div>

              <div className="text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2 font-mono">
                <span>name: {revealedToken.record.name}</span>
                <span>role: {revealedToken.record.role}</span>
                <span>scope: {revealedToken.record.project_ids.join(', ')}</span>
              </div>
            </div>
            <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex justify-end">
              <button
                type="button"
                onClick={() => setRevealedToken(null)}
                className="w-full md:w-auto min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
              >
                我已保存，关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
