import { useState, type FormEvent } from 'react';
import { KeyRound, X, AlertCircle, CheckCircle2 } from 'lucide-react';
import { api, ApiError } from '../api';

interface ChangePasswordModalProps {
  open: boolean;
  username: string | null;
  onClose: () => void;
}

export function ChangePasswordModal({
  open,
  username,
  onClose,
}: ChangePasswordModalProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  if (!open) return null;

  function resetAndClose() {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setError(null);
    setSuccessMsg(null);
    onClose();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (!currentPassword) {
      setError('请输入当前密码');
      return;
    }
    if (newPassword.length < 6) {
      setError('新密码长度至少为 6 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.auth.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccessMsg(`密码修改成功，已撤销 ${res.revoked_sessions} 个旧会话并刷新当前登录状态`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '修改密码失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/75 backdrop-blur-sm p-0 md:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) resetAndClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="修改本人密码"
        className="w-full md:max-w-md bg-[#11161f] border-t md:border border-[#232c3d] rounded-t-2xl md:rounded-2xl shadow-2xl overflow-hidden max-h-[92dvh] md:max-h-[90vh] flex flex-col"
      >
        <div className="pt-2 pb-0.5 flex justify-center md:hidden shrink-0">
          <span className="w-10 h-1 rounded-full bg-slate-600/80" />
        </div>
        <div className="flex items-center justify-between px-4 md:px-5 py-3 md:py-3.5 border-b border-[#232c3d] shrink-0">
          <div className="flex items-center gap-2 text-slate-100 min-w-0">
            <KeyRound className="w-4 h-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold truncate">修改本人密码</h3>
            {username && (
              <span className="font-mono text-[11px] text-slate-400 truncate">@{username}</span>
            )}
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="关闭修改密码弹窗"
            className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1 -mr-2 md:mr-0 text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5 md:w-4 md:h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 overflow-y-auto overscroll-contain p-4 md:p-5 space-y-3.5">
            <p className="text-[11px] text-slate-400 leading-relaxed">
              修改密码后，您名下的其他在线会话及旧 Cookie 将立即失效。
            </p>

            <div>
              <label
                htmlFor="self-current-password"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                当前密码
              </label>
              <input
                id="self-current-password"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="输入原密码"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            <div>
              <label
                htmlFor="self-new-password"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                新密码（至少 6 位）
              </label>
              <input
                id="self-new-password"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="输入新密码"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            <div>
              <label
                htmlFor="self-confirm-password"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                确认新密码
              </label>
              <input
                id="self-confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="再次输入新密码"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-base md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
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

            {successMsg && (
              <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-emerald-500/12 border border-emerald-500/35 text-xs text-emerald-200">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{successMsg}</span>
              </div>
            )}
          </div>

          <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={resetAndClose}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-3.5 py-2 rounded-lg text-xs text-slate-300 md:text-slate-400 hover:text-slate-200 bg-[#161c28] md:bg-transparent border border-[#232c3d] md:border-transparent cursor-pointer"
            >
              关闭
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition cursor-pointer"
            >
              {submitting ? '提交中...' : '确认修改密码'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
