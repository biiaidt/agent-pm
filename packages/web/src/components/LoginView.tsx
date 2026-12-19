import { useState, type FormEvent } from 'react';
import { Lock, ArrowRight, Terminal, AlertCircle } from 'lucide-react';
import { api, ApiError } from '../api';

interface LoginViewProps {
  onSuccess: () => void;
}

export function LoginView({ onSuccess }: LoginViewProps) {
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!password.trim()) {
      setError('请输入管理口令');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.auth.login(password);
      onSuccess();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.status === 401 ? '口令错误，请重试' : err.message);
      } else {
        setError('网络请求失败，请确认后端服务运行在 :3200');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#0b0e14] flex flex-col items-center justify-center px-4 relative overflow-hidden">
      {/* subtle radial glow */}
      <div className="pointer-events-none absolute -top-40 left-1/2 -translate-x-1/2 w-[640px] h-[360px] rounded-full bg-sky-500/8 blur-3xl" />

      <div className="w-full max-w-[400px] relative">
        <div className="flex items-center gap-3 mb-7 justify-center">
          <div className="w-10 h-10 rounded-xl bg-[#161c28] border border-[#232c3d] flex items-center justify-center shadow-lg">
            <Terminal className="w-5 h-5 text-sky-400" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-100 leading-tight">
              Agent PM
            </h1>
            <p className="text-xs text-slate-400">多 Agent 研发调度与三轴审计指挥舱</p>
          </div>
        </div>

        <form
          onSubmit={handleSubmit}
          className="bg-[#11161f] border border-[#232c3d] rounded-2xl p-6 shadow-2xl shadow-black/40"
        >
          <div className="mb-5">
            <label
              htmlFor="login-password"
              className="flex items-center gap-1.5 text-xs font-medium text-slate-300 mb-2"
            >
              <Lock className="w-3.5 h-3.5 text-slate-400" />
              管理员口令
            </label>
            <input
              id="login-password"
              type="password"
              autoFocus
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入访问口令"
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-slate-100 placeholder-slate-500 text-sm focus:outline-none focus:border-sky-500/70 focus:ring-2 focus:ring-sky-500/15 transition"
            />
          </div>

          {error && (
            <div className="mb-4 flex items-start gap-2 px-3 py-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 font-semibold text-sm transition cursor-pointer"
          >
            <span>{submitting ? '验证中...' : '进入指挥舱'}</span>
            {!submitting && <ArrowRight className="w-4 h-4" />}
          </button>

          <div className="mt-5 pt-4 border-t border-[#232c3d]/80 flex items-center justify-between text-[11px] text-slate-500">
            <span>本地开发默认口令</span>
            <button
              type="button"
              onClick={() => setPassword('agent-pm-dev')}
              className="font-mono text-slate-400 hover:text-sky-300 bg-[#161c28] px-2 py-0.5 rounded border border-[#232c3d] transition cursor-pointer"
            >
              agent-pm-dev
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
