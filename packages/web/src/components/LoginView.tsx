import { useState, type FormEvent } from 'react';
import { Lock, User, ArrowRight, Terminal, AlertCircle, ShieldCheck } from 'lucide-react';
import { api, ApiError } from '../api';

interface LoginViewProps {
  onSuccess: () => void;
}

export function LoginView({ onSuccess }: LoginViewProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!username.trim()) {
      setError('请输入用户名');
      return;
    }
    if (!password) {
      setError('请输入密码');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.auth.login(username.trim(), password);
      onSuccess();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) {
          setError(
            err.retryAfterSeconds
              ? `登录尝试过于频繁，请 ${err.retryAfterSeconds} 秒后再试`
              : '登录尝试过于频繁，请稍后再试',
          );
        } else if (err.status === 401) {
          setError('用户名或密码错误，请重试');
        } else {
          setError(err.message);
        }
      } else {
        setError('网络请求失败，请确认后端服务正常运行');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-[100dvh] bg-[#0b0e14] flex flex-col items-center justify-center px-4 py-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] relative overflow-x-clip">
      {/* subtle radial glow */}
      <div className="pointer-events-none absolute -top-40 left-1/2 -translate-x-1/2 w-[640px] max-w-[100vw] h-[360px] rounded-full bg-sky-500/8 blur-3xl" />

      <div className="w-full max-w-[400px] relative">
        <div className="flex items-center gap-3 mb-7 justify-center">
          <div className="w-10 h-10 rounded-xl bg-[#161c28] border border-[#232c3d] flex items-center justify-center shadow-lg shrink-0">
            <Terminal className="w-5 h-5 text-sky-400" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-slate-100 leading-tight">
              Agent PM
            </h1>
            <p className="text-xs text-slate-400">多 Agent 研发调度与三轴审计指挥舱</p>
          </div>
        </div>

        <form
          onSubmit={handleSubmit}
          className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-5 sm:p-6 shadow-2xl shadow-black/40 space-y-4"
        >
          <div>
            <label
              htmlFor="login-username"
              className="flex items-center gap-1.5 text-xs font-medium text-slate-300 mb-2"
            >
              <User className="w-3.5 h-3.5 text-slate-400" />
              用户名
            </label>
            <input
              id="login-username"
              name="username"
              type="text"
              autoFocus
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="输入用户名（默认管理员为 admin）"
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-slate-100 placeholder-slate-500 text-base sm:text-sm focus:outline-none focus:border-sky-500/70 focus:ring-2 focus:ring-sky-500/15 transition"
            />
          </div>

          <div>
            <label
              htmlFor="login-password"
              className="flex items-center gap-1.5 text-xs font-medium text-slate-300 mb-2"
            >
              <Lock className="w-3.5 h-3.5 text-slate-400" />
              密码
            </label>
            <input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入登录密码"
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-slate-100 placeholder-slate-500 text-base sm:text-sm focus:outline-none focus:border-sky-500/70 focus:ring-2 focus:ring-sky-500/15 transition"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            data-testid="login-submit-btn"
            disabled={submitting}
            className="w-full min-h-[46px] flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 font-semibold text-sm transition cursor-pointer"
          >
            <span>{submitting ? '验证中...' : '登录指挥舱'}</span>
            {!submitting && <ArrowRight className="w-4 h-4" />}
          </button>

          <div className="pt-4 border-t border-[#232c3d]/80 flex items-center justify-center gap-1.5 text-[11px] text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>忘记密码请联系管理员重置</span>
          </div>
        </form>
      </div>
    </div>
  );
}
