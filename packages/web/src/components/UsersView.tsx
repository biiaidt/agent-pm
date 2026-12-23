import { useState, useEffect, useCallback, type FormEvent } from 'react';
import {
  Users,
  UserPlus,
  KeyRound,
  Trash2,
  Pencil,
  Dices,
  Copy,
  Check,
  AlertCircle,
  CheckCircle2,
  X,
  Loader2,
  Shield,
} from 'lucide-react';
import type { ProjectDTO, UserDTO, UserRole } from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  copyToClipboard,
  formatDateTime,
  generateClientRandomPassword,
  USER_ROLE_LABELS,
} from '../utils';

interface UsersViewProps {
  projects: ProjectDTO[];
  currentUserId: string | null;
}

export function UsersView({ projects, currentUserId }: UsersViewProps) {
  const [users, setUsers] = useState<UserDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Create user form state
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<UserRole>('member');
  const [allProjects, setAllProjects] = useState(true);
  const [selectedProjects, setSelectedProjects] = useState<string[]>([]);
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);

  // One-time credential reveal modal
  const [revealedCredential, setRevealedCredential] = useState<{
    title: string;
    username: string;
    displayName: string;
    password: string;
    note?: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Edit user modal
  const [editTarget, setEditTarget] = useState<UserDTO | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('member');
  const [editAllProjects, setEditAllProjects] = useState(true);
  const [editProjectIds, setEditProjectIds] = useState<string[]>([]);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Reset password modal
  const [resetTarget, setResetTarget] = useState<UserDTO | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  // Delete user confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<UserDTO | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.users.list();
      setUsers(res.users);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载用户列表失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const activeUsers = users.filter((u) => !u.deleted_at);
  const deletedUsers = users.filter((u) => Boolean(u.deleted_at));
  const activeAdminCount = activeUsers.filter((u) => u.role === 'admin').length;

  async function handleCopy(key: string, text: string) {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    }
  }

  function handleGenerateCreatePassword() {
    setPassword(generateClientRandomPassword(16));
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBanner(null);

    const cleanUsername = username.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(cleanUsername)) {
      setError('用户名需 2-32 位，以小写字母或数字开头，仅含小写字母、数字、._-');
      return;
    }
    if (!displayName.trim()) {
      setError('请填写显示名（用于展示提交人）');
      return;
    }
    if (password && password.length < 6) {
      setError('初始密码至少 6 位（或留空由服务端随机生成）');
      return;
    }

    const projectIds = allProjects ? [] : selectedProjects;

    setCreating(true);
    try {
      const res = await api.users.create({
        username: cleanUsername,
        display_name: displayName.trim(),
        role,
        project_ids: projectIds,
        ...(password ? { password } : { generate_password: true }),
      });

      const revealedPwd = res.generated_password ?? password;
      setRevealedCredential({
        title: '用户已创建，请立即复制初始密码',
        username: res.user.username,
        displayName: res.user.display_name,
        password: revealedPwd,
        note: '出于安全考虑，初始密码仅展示这一次，请通过安全渠道发给对应成员。',
      });

      setUsername('');
      setDisplayName('');
      setRole('member');
      setAllProjects(true);
      setSelectedProjects([]);
      setPassword('');
      await loadUsers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建用户失败');
    } finally {
      setCreating(false);
    }
  }

  function openEditModal(u: UserDTO) {
    setEditTarget(u);
    setEditDisplayName(u.display_name);
    setEditRole(u.role);
    setEditAllProjects(u.project_ids.length === 0);
    setEditProjectIds(u.project_ids);
    setEditError(null);
  }

  async function handleSaveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editTarget) return;
    if (!editDisplayName.trim()) {
      setEditError('显示名不能为空');
      return;
    }
    setSavingEdit(true);
    setEditError(null);
    try {
      await api.users.update(editTarget.id, {
        display_name: editDisplayName.trim(),
        role: editRole,
        project_ids: editAllProjects ? [] : editProjectIds,
      });
      setEditTarget(null);
      setBanner(`已更新用户 ${editTarget.username} 的配置`);
      await loadUsers();
    } catch (err) {
      setEditError(err instanceof ApiError ? err.message : '保存用户失败');
    } finally {
      setSavingEdit(false);
    }
  }

  function openResetModal(u: UserDTO) {
    setResetTarget(u);
    setResetPasswordVal('');
    setResetError(null);
  }

  async function handleConfirmReset(e: FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    if (resetPasswordVal && resetPasswordVal.length < 6) {
      setResetError('新密码至少 6 位（或留空由服务端随机生成）');
      return;
    }
    setResetting(true);
    setResetError(null);
    try {
      const res = await api.users.resetPassword(resetTarget.id, {
        ...(resetPasswordVal ? { new_password: resetPasswordVal } : { generate_password: true }),
      });
      const finalPwd = res.generated_password ?? resetPasswordVal;
      const targetUser = resetTarget;
      setResetTarget(null);
      setRevealedCredential({
        title: '密码已重置，请立即复制新密码',
        username: targetUser.username,
        displayName: targetUser.display_name,
        password: finalPwd,
        note: `已强制踢出该用户的 ${res.revoked_sessions} 个在线会话。新密码仅展示这一次。`,
      });
      await loadUsers();
    } catch (err) {
      setResetError(err instanceof ApiError ? err.message : '重置密码失败');
    } finally {
      setResetting(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await api.users.delete(deleteTarget.id);
      const deletedName = deleteTarget.display_name;
      setDeleteTarget(null);
      setBanner(
        `已软删除用户「${deletedName}」，并立即吊销其 ${res.revoked_sessions} 个在线会话（历史记录保留提交人显示名）`,
      );
      await loadUsers();
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : '删除用户失败');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-5">
      {banner && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-500/12 border border-emerald-500/35 text-xs text-emerald-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{banner}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Create User Form */}
      <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 md:p-5 space-y-4 min-w-0">
        <div className="flex items-center gap-2">
          <UserPlus className="w-4 h-4 text-sky-400" />
          <h2 className="text-sm font-semibold text-slate-100">新增团队成员</h2>
        </div>

        <form onSubmit={handleCreate} className="space-y-3.5">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label
                htmlFor="new-user-username"
                className="block text-[11px] text-slate-400 mb-1"
              >
                唯一用户名
              </label>
              <input
                id="new-user-username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="如 alice"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            <div>
              <label
                htmlFor="new-user-display-name"
                className="block text-[11px] text-slate-400 mb-1"
              >
                显示名（提交人展示用）
              </label>
              <input
                id="new-user-display-name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="如 张小艾"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            <div>
              <label
                htmlFor="new-user-role"
                className="block text-[11px] text-slate-400 mb-1"
              >
                角色权限
              </label>
              <select
                id="new-user-role"
                value={role}
                onChange={(e) => setRole(e.target.value as UserRole)}
                className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
              >
                {(Object.keys(USER_ROLE_LABELS) as UserRole[]).map((r) => (
                  <option key={r} value={r}>
                    {USER_ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="new-user-password"
                className="block text-[11px] text-slate-400 mb-1"
              >
                初始密码
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id="new-user-password"
                  type="text"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="手动输入或随机生成"
                  className="flex-1 min-w-0 min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                />
                <button
                  type="button"
                  onClick={handleGenerateCreatePassword}
                  className="shrink-0 inline-flex items-center justify-center gap-1 min-h-[44px] md:min-h-0 px-3 md:px-2.5 py-2 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs md:text-[11px] text-sky-300 cursor-pointer"
                  title="一键生成高强度随机密码"
                >
                  <Dices className="w-3.5 h-3.5" />
                  随机
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="text-[11px] text-slate-400">项目可见范围:</span>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer py-1">
                <input
                  type="radio"
                  name="create-user-scope"
                  checked={allProjects}
                  onChange={() => setAllProjects(true)}
                  className="accent-sky-500"
                />
                全部项目可见（默认留空）
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer py-1">
                <input
                  type="radio"
                  name="create-user-scope"
                  checked={!allProjects}
                  onChange={() => setAllProjects(false)}
                  className="accent-sky-500"
                />
                限定指定项目
              </label>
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
                        className={`min-h-[38px] md:min-h-0 px-2.5 py-1.5 md:py-1 rounded-md text-xs font-mono border cursor-pointer transition ${
                          selected
                            ? 'bg-sky-500/20 border-sky-500/50 text-sky-200'
                            : 'bg-[#161c28] border-[#232c3d] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {p.name} ({p.id})
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300"
            >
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
              <UserPlus className="w-3.5 h-3.5" />
              {creating ? '创建中...' : '创建用户'}
            </button>
          </div>
        </form>
      </section>

      {/* Users Table (desktop) & Cards (mobile) */}
      <section className="bg-[#11161f] border border-[#232c3d] rounded-xl overflow-hidden min-w-0">
        <div className="px-4 md:px-5 py-3 border-b border-[#232c3d] flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              成员列表 ({activeUsers.length} 有效
              {deletedUsers.length > 0 ? ` / ${deletedUsers.length} 已删除` : ''})
            </h3>
          </div>
          <span className="text-[11px] text-slate-500">
            有效管理员: {activeAdminCount}
          </span>
        </div>

        {/* Mobile User Cards (< md) */}
        <div
          data-testid="mobile-user-card-list"
          className="md:hidden p-3 space-y-2.5"
        >
          {loading ? (
            <div className="py-8 text-center text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
              加载中...
            </div>
          ) : users.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">暂无用户</div>
          ) : (
            users.map((u) => {
              const isDeleted = Boolean(u.deleted_at);
              const isSelf = currentUserId !== null && u.id === currentUserId;
              const isLastAdmin =
                !isDeleted && u.role === 'admin' && activeAdminCount <= 1;
              const deleteDisabled = isSelf || isLastAdmin;
              const deleteReason = isSelf
                ? '禁止管理员删除自己'
                : isLastAdmin
                  ? '禁止删除最后一个有效管理员'
                  : '软删除用户并立即吊销全部会话';

              return (
                <div
                  key={u.id}
                  data-testid={`mobile-user-card-${u.username}`}
                  className={`rounded-xl border p-3.5 space-y-3 min-w-0 ${
                    isDeleted
                      ? 'bg-[#0b0e14]/40 border-[#232c3d]/60 opacity-60'
                      : 'bg-[#0e131b] border-[#232c3d]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-sm font-semibold text-slate-100 truncate">
                          {u.display_name}
                        </span>
                        {isSelf && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                            当前登录
                          </span>
                        )}
                        {isDeleted && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-500/20 text-zinc-400 border border-zinc-600/40">
                            已删除
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-xs text-slate-500 truncate mt-0.5">
                        @{u.username}
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 font-mono text-[10px] px-2 py-0.5 rounded-full border shrink-0 ${
                        u.role === 'admin'
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                          : 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                      }`}
                    >
                      {u.role === 'admin' && <Shield className="w-2.5 h-2.5" />}
                      {u.role}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[11px] bg-[#11161f] border border-[#232c3d]/70 rounded-lg p-2.5">
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-500 mb-0.5">项目范围</div>
                      {u.project_ids.length === 0 ? (
                        <span className="text-emerald-300/90">全部项目</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {u.project_ids.map((pid) => (
                            <span
                              key={pid}
                              className="px-1.5 py-0.5 rounded font-mono text-[10px] bg-[#0b0e14] border border-[#232c3d] text-slate-300"
                            >
                              {pid}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-500 mb-0.5">会话 / 状态</div>
                      <div className="flex items-center gap-2 font-mono">
                        <span className="text-slate-200 tabular-nums">
                          {u.active_sessions_count} 在线
                        </span>
                        <span className={isDeleted ? 'text-zinc-500' : 'text-emerald-300'}>
                          {isDeleted ? '已删除' : '正常'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {!isDeleted && (
                    <div className="grid grid-cols-3 gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => openEditModal(u)}
                        className="min-h-[44px] inline-flex items-center justify-center gap-1 px-2 rounded-lg text-xs font-medium text-slate-200 bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] transition cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        编辑
                      </button>
                      <button
                        type="button"
                        data-testid={`mobile-reset-password-${u.username}`}
                        onClick={() => openResetModal(u)}
                        className="min-h-[44px] inline-flex items-center justify-center gap-1 px-2 rounded-lg text-xs font-medium text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/35 transition cursor-pointer"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        重置密码
                      </button>
                      <button
                        type="button"
                        disabled={deleteDisabled}
                        title={deleteReason}
                        onClick={() => {
                          setDeleteTarget(u);
                          setDeleteError(null);
                        }}
                        className="min-h-[44px] inline-flex items-center justify-center gap-1 px-2 rounded-lg text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/35 transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        删除
                      </button>
                    </div>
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
                <th className="py-2.5 px-5">显示名 / 用户名</th>
                <th className="py-2.5 px-3">角色</th>
                <th className="py-2.5 px-3">项目可见范围</th>
                <th className="py-2.5 px-3">在线会话</th>
                <th className="py-2.5 px-3">创建时间</th>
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
              ) : users.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    暂无用户
                  </td>
                </tr>
              ) : (
                users.map((u) => {
                  const isDeleted = Boolean(u.deleted_at);
                  const isSelf = currentUserId !== null && u.id === currentUserId;
                  const isLastAdmin =
                    !isDeleted && u.role === 'admin' && activeAdminCount <= 1;
                  const deleteDisabled = isSelf || isLastAdmin;
                  const deleteReason = isSelf
                    ? '禁止管理员删除自己'
                    : isLastAdmin
                      ? '禁止删除最后一个有效管理员'
                      : '软删除用户并立即吊销全部会话';

                  return (
                    <tr
                      key={u.id}
                      data-testid={`user-row-${u.username}`}
                      className={isDeleted ? 'opacity-55 bg-[#0b0e14]/30' : ''}
                    >
                      <td className="py-2.5 px-5">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-slate-100">
                            {u.display_name}
                          </span>
                          {isSelf && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                              当前登录
                            </span>
                          )}
                          {isDeleted && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-500/20 text-zinc-400 border border-zinc-600/40">
                              已删除
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          @{u.username}
                        </div>
                      </td>

                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex items-center gap-1 font-mono text-[10px] px-2 py-0.5 rounded-full border ${
                            u.role === 'admin'
                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                              : 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                          }`}
                        >
                          {u.role === 'admin' && <Shield className="w-2.5 h-2.5" />}
                          {u.role}
                        </span>
                      </td>

                      <td className="py-2.5 px-3">
                        {u.project_ids.length === 0 ? (
                          <span className="text-[11px] text-emerald-300/90">
                            全部项目
                          </span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {u.project_ids.map((pid) => (
                              <span
                                key={pid}
                                className="px-1.5 py-0.5 rounded font-mono text-[10px] bg-[#0b0e14] border border-[#232c3d] text-slate-300"
                              >
                                {pid}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-300 tabular-nums">
                        {u.active_sessions_count}
                      </td>

                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-400">
                        {formatDateTime(u.created_at)}
                      </td>

                      <td className="py-2.5 px-3">
                        {isDeleted ? (
                          <span className="text-[11px] text-zinc-500">
                            已删除 ({formatDateTime(u.deleted_at)})
                          </span>
                        ) : (
                          <span className="text-[11px] text-emerald-300">正常</span>
                        )}
                      </td>

                      <td className="py-2.5 px-5 text-right">
                        {!isDeleted && (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditModal(u)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-slate-300 hover:text-slate-100 hover:bg-[#161c28] border border-transparent hover:border-[#232c3d] transition cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              编辑
                            </button>
                            <button
                              type="button"
                              onClick={() => openResetModal(u)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-amber-300 hover:bg-amber-500/15 border border-transparent hover:border-amber-500/35 transition cursor-pointer"
                            >
                              <KeyRound className="w-3 h-3" />
                              重置密码
                            </button>
                            <button
                              type="button"
                              disabled={deleteDisabled}
                              title={deleteReason}
                              onClick={() => {
                                setDeleteTarget(u);
                                setDeleteError(null);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-red-300 hover:bg-red-500/15 border border-transparent hover:border-red-500/35 transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                            >
                              <Trash2 className="w-3 h-3" />
                              删除
                            </button>
                          </div>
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

      {/* Edit User Modal */}
      {editTarget && (
        <div
          className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/75 backdrop-blur-sm p-0 md:p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setEditTarget(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="w-full md:max-w-md bg-[#11161f] border-t md:border border-[#232c3d] rounded-t-2xl md:rounded-2xl shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col"
          >
            <div className="pt-2 pb-0.5 flex justify-center md:hidden shrink-0">
              <span className="w-10 h-1 rounded-full bg-slate-600/80" />
            </div>
            <div className="flex items-center justify-between px-4 md:px-5 py-3 md:py-3.5 border-b border-[#232c3d] shrink-0">
              <h3 className="text-sm font-semibold text-slate-100 truncate">
                编辑成员 @{editTarget.username}
              </h3>
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                aria-label="关闭编辑成员弹窗"
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1 -mr-2 md:mr-0 text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
              >
                <X className="w-5 h-5 md:w-4 md:h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="flex-1 min-h-0 flex flex-col">
              <div className="flex-1 overflow-y-auto overscroll-contain p-4 md:p-5 space-y-4">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">显示名</label>
                  <input
                    value={editDisplayName}
                    onChange={(e) => setEditDisplayName(e.target.value)}
                    className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                  />
                </div>

                <div>
                  <label className="block text-xs text-slate-400 mb-1">角色</label>
                  <select
                    value={editRole}
                    onChange={(e) => setEditRole(e.target.value as UserRole)}
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                  >
                    {(Object.keys(USER_ROLE_LABELS) as UserRole[]).map((r) => (
                      <option key={r} value={r}>
                        {USER_ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                  {editTarget.role === 'admin' && activeAdminCount <= 1 && (
                    <p className="mt-1 text-[11px] text-amber-300/80">
                      当前为最后一个有效管理员，系统禁止降级。
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <label className="block text-xs text-slate-400">项目可见范围</label>
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer py-1">
                      <input
                        type="radio"
                        checked={editAllProjects}
                        onChange={() => setEditAllProjects(true)}
                        className="accent-sky-500"
                      />
                      全部项目
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer py-1">
                      <input
                        type="radio"
                        checked={!editAllProjects}
                        onChange={() => setEditAllProjects(false)}
                        className="accent-sky-500"
                      />
                      限定指定项目
                    </label>
                  </div>
                  {!editAllProjects && (
                    <div className="flex flex-wrap gap-1.5 p-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d]">
                      {projects.map((p) => {
                        const selected = editProjectIds.includes(p.id);
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() =>
                              setEditProjectIds((prev) =>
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
                            {p.name} ({p.id})
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {editError && (
                  <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
                    {editError}
                  </div>
                )}
              </div>

              <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-3.5 py-2 rounded-lg text-xs text-slate-300 md:text-slate-400 hover:text-slate-200 bg-[#161c28] md:bg-transparent border border-[#232c3d] md:border-transparent cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  {savingEdit ? '保存中...' : '保存修改'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetTarget && (
        <div
          className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/75 backdrop-blur-sm p-0 md:p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setResetTarget(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="重置密码"
            data-testid="reset-password-modal"
            className="w-full md:max-w-md bg-[#11161f] border-t md:border border-amber-500/40 rounded-t-2xl md:rounded-2xl shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col"
          >
            <div className="pt-2 pb-0.5 flex justify-center md:hidden shrink-0 bg-amber-500/10">
              <span className="w-10 h-1 rounded-full bg-amber-400/50" />
            </div>
            <div className="flex items-center justify-between px-4 md:px-5 py-3 md:py-3.5 border-b border-[#232c3d] bg-amber-500/10 shrink-0">
              <div className="flex items-center gap-2 text-amber-200 min-w-0">
                <KeyRound className="w-4 h-4 shrink-0" />
                <h3 className="text-sm font-semibold truncate">
                  重置密码 · {resetTarget.display_name} (@{resetTarget.username})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                aria-label="关闭重置密码弹窗"
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1 -mr-2 md:mr-0 text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
              >
                <X className="w-5 h-5 md:w-4 md:h-4" />
              </button>
            </div>
            <form onSubmit={handleConfirmReset} className="flex-1 min-h-0 flex flex-col">
              <div className="flex-1 overflow-y-auto overscroll-contain p-4 md:p-5 space-y-4">
                <p className="text-xs text-slate-300 leading-relaxed">
                  无需校验旧密码。重置成功后，系统将
                  <span className="text-amber-300 font-semibold">
                    立即强制踢出该用户当前所有在线会话
                  </span>
                  。
                </p>

                <div>
                  <label
                    htmlFor="reset-password-input"
                    className="block text-xs text-slate-400 mb-1"
                  >
                    新密码（留空则自动生成高强度随机密码）
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      id="reset-password-input"
                      type="text"
                      value={resetPasswordVal}
                      onChange={(e) => setResetPasswordVal(e.target.value)}
                      placeholder="输入新密码或点右侧随机生成"
                      className="flex-1 min-w-0 min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/70"
                    />
                    <button
                      type="button"
                      onClick={() => setResetPasswordVal(generateClientRandomPassword(16))}
                      className="shrink-0 inline-flex items-center justify-center gap-1 min-h-[44px] md:min-h-0 px-3 md:px-2.5 py-2 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs md:text-[11px] text-amber-300 cursor-pointer"
                    >
                      <Dices className="w-3.5 h-3.5" />
                      随机生成
                    </button>
                  </div>
                </div>

                {resetError && (
                  <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
                    {resetError}
                  </div>
                )}
              </div>

              <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-3.5 py-2 rounded-lg text-xs text-slate-300 md:text-slate-400 hover:text-slate-200 bg-[#161c28] md:bg-transparent border border-[#232c3d] md:border-transparent cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  data-testid="reset-password-submit-btn"
                  disabled={resetting}
                  className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  {resetting ? '重置中...' : '确认重置并踢出旧会话'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Soft Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/75 backdrop-blur-sm p-0 md:p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDeleteTarget(null);
          }}
        >
          <div className="w-full md:max-w-md bg-[#11161f] border-t md:border border-red-500/40 rounded-t-2xl md:rounded-2xl shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col">
            <div className="pt-2 pb-0.5 flex justify-center md:hidden shrink-0 bg-red-500/10">
              <span className="w-10 h-1 rounded-full bg-red-400/50" />
            </div>
            <div className="flex items-center justify-between px-4 md:px-5 py-3 md:py-3.5 border-b border-[#232c3d] bg-red-500/10 shrink-0">
              <div className="flex items-center gap-2 text-red-200">
                <Trash2 className="w-4 h-4" />
                <h3 className="text-sm font-semibold">确认软删除用户</h3>
              </div>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                aria-label="关闭删除确认弹窗"
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1 -mr-2 md:mr-0 text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5 md:w-4 md:h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain p-4 md:p-5 space-y-4">
              <p className="text-xs text-slate-300 leading-relaxed">
                即将软删除成员{' '}
                <span className="font-semibold text-slate-100">
                  {deleteTarget.display_name} (@{deleteTarget.username})
                </span>
                ：
              </p>
              <ul className="text-xs text-slate-400 list-disc list-inside space-y-1">
                <li>立即吊销该用户所有在线 Session 并禁止再次登录；</li>
                <li>采用软删除，历史任务与操作记录完整保留提交人显示名。</li>
              </ul>

              {deleteError && (
                <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
                  {deleteError}
                </div>
              )}
            </div>
            <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-3.5 py-2 rounded-lg text-xs text-slate-300 md:text-slate-400 hover:text-slate-200 bg-[#161c28] md:bg-transparent border border-[#232c3d] md:border-transparent cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg bg-red-500 hover:bg-red-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                {deleting ? '删除中...' : '确认删除'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* One-time Password Reveal Modal */}
      {revealedCredential && (
        <div className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/80 backdrop-blur-sm p-0 md:p-4">
          <div
            role="dialog"
            aria-modal="true"
            data-testid="password-reveal-modal"
            className="w-full md:max-w-lg bg-[#11161f] border-t md:border border-amber-500/45 rounded-t-2xl md:rounded-2xl shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col"
          >
            <div className="pt-2 pb-0.5 flex justify-center md:hidden shrink-0 bg-amber-500/10">
              <span className="w-10 h-1 rounded-full bg-amber-400/50" />
            </div>
            <div className="flex items-center justify-between px-4 md:px-5 py-3 md:py-3.5 border-b border-[#232c3d] bg-amber-500/10 shrink-0">
              <div className="flex items-center gap-2 text-amber-200 min-w-0">
                <KeyRound className="w-4 h-4 shrink-0" />
                <h3 className="text-sm font-semibold truncate">{revealedCredential.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setRevealedCredential(null)}
                aria-label="关闭密码展示弹窗"
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1 -mr-2 md:mr-0 text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
              >
                <X className="w-5 h-5 md:w-4 md:h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain p-4 md:p-5 space-y-4">
              {revealedCredential.note && (
                <p className="text-xs text-slate-300 leading-relaxed">
                  {revealedCredential.note}
                </p>
              )}

              <div className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-2.5 text-xs">
                <div className="flex items-center justify-between text-slate-400">
                  <span className="break-words">
                    成员：{revealedCredential.displayName} (
                    <span className="font-mono text-slate-200">
                      {revealedCredential.username}
                    </span>
                    )
                  </span>
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
                  <code
                    data-testid="revealed-password"
                    className="flex-1 text-sm font-mono text-emerald-300 break-all select-all"
                  >
                    {revealedCredential.password}
                  </code>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy('revealed-pwd', revealedCredential.password)
                    }
                    className="shrink-0 min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-1 px-3 py-2 md:py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
                  >
                    {copiedKey === 'revealed-pwd' ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        已复制
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        复制密码
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
            <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex justify-end">
              <button
                type="button"
                data-testid="password-reveal-close-btn"
                onClick={() => setRevealedCredential(null)}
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
