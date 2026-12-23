import { useState, useEffect, useCallback, useRef } from 'react';
import {
  LayoutDashboard,
  FlaskConical,
  CheckSquare,
  BookOpen,
  KeyRound,
  Users,
  Plus,
  LogOut,
  Terminal,
  FolderPlus,
  Loader2,
  Lock,
  Inbox,
  Menu,
  X,
  MoreHorizontal,
  UserCircle2,
} from 'lucide-react';
import type {
  ActorRole,
  ProjectDTO,
  ProjectSnapshot,
  SubmissionDTO,
  TaskDTO,
} from '@agent-pm/shared';
import { api, setUnauthorizedHandler } from './api';
import { buildTaskHref, parseTaskRoute } from './routing';
import { isTypingTarget } from './utils';
import { LoginView } from './components/LoginView';
import { CreateProjectModal } from './components/CreateProjectModal';
import { SubmitIssueModal } from './components/SubmitIssueModal';
import { SubmissionsView } from './components/SubmissionsView';
import { CockpitView, type QueueTab } from './components/CockpitView';
import { TestHubView } from './components/TestHubView';
import { TaskDetailPage } from './components/TaskDetailPage';
import { ProjectContextView } from './components/ProjectContextView';
import { TokensMcpView } from './components/TokensMcpView';
import { UsersView } from './components/UsersView';
import { ChangePasswordModal } from './components/ChangePasswordModal';

type NavView =
  | 'cockpit'
  | 'test_hub'
  | 'submissions'
  | 'device_test'
  | 'context'
  | 'users'
  | 'tokens';

const STORAGE_PROJECT_KEY = 'agent_pm_active_project';

export default function App() {
  const [authState, setAuthState] = useState<'checking' | 'unauthenticated' | 'authenticated'>('checking');
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [currentUsername, setCurrentUsername] = useState<string | null>(null);
  const [userName, setUserName] = useState('');
  const [userRole, setUserRole] = useState<ActorRole | ''>('');

  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const fromUrl = parseTaskRoute(window.location.pathname)?.projectId;
      if (fromUrl) return fromUrl;
    }
    try {
      return localStorage.getItem(STORAGE_PROJECT_KEY);
    } catch {
      return null;
    }
  });
  const [loadingProjects, setLoadingProjects] = useState(false);

  const [nav, setNav] = useState<NavView>('cockpit');
  const [queueTab, setQueueTab] = useState<QueueTab>('all');

  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [tasks, setTasks] = useState<TaskDTO[]>([]);
  const [loadingData, setLoadingData] = useState(false);

  const [routeTaskKey, setRouteTaskKey] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return parseTaskRoute(window.location.pathname)?.taskKey ?? null;
  });
  const workspaceScrollRef = useRef<HTMLDivElement | null>(null);
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [showSubmitIssue, setShowSubmitIssue] = useState(false);
  const [editingSubmission, setEditingSubmission] = useState<SubmissionDTO | null>(null);
  const [submissionsRefreshSignal, setSubmissionsRefreshSignal] = useState(0);
  const [focusSubmissionId, setFocusSubmissionId] = useState<string | null>(null);
  const [focusTestRunTaskId, setFocusTestRunTaskId] = useState<string | null>(null);
  const [focusTestExecutionId, setFocusTestExecutionId] = useState<string | null>(null);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isAdmin = userRole === 'admin';

  // Sync browser Back / Forward (popstate) with standalone /tasks/:key route
  useEffect(() => {
    function handlePopState() {
      const parsed = parseTaskRoute(window.location.pathname);
      if (parsed) {
        setRouteTaskKey(parsed.taskKey);
        if (parsed.projectId) {
          setActiveProjectId(parsed.projectId);
        }
      } else {
        setRouteTaskKey(null);
      }
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const exitTaskRouteToRoot = useCallback(() => {
    if (
      typeof window !== 'undefined' &&
      parseTaskRoute(window.location.pathname) !== null
    ) {
      window.history.pushState({}, '', '/');
    }
    setRouteTaskKey(null);
  }, []);

  const navigateToTask = useCallback((rawKey: string) => {
    const normalized = rawKey.trim().toUpperCase();
    if (!normalized) return;
    const nextHref = buildTaskHref(normalized);
    if (typeof window !== 'undefined' && window.location.pathname !== nextHref) {
      window.history.pushState({ taskKey: normalized }, '', nextHref);
    }
    setRouteTaskKey(normalized);
    setMobileMenuOpen(false);
    workspaceScrollRef.current?.scrollTo({ top: 0 });
  }, []);

  const handleBackFromTaskDetail = useCallback(() => {
    exitTaskRouteToRoot();
    setNav((prev) => (prev === 'cockpit' || prev === 'device_test' ? prev : 'cockpit'));
    workspaceScrollRef.current?.scrollTo({ top: 0 });
  }, [exitTaskRouteToRoot]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthState('unauthenticated');
      setCurrentUserId(null);
      setCurrentUsername(null);
      setUserName('');
      setUserRole('');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const checkAuth = useCallback(async () => {
    try {
      const me = await api.auth.me();
      setCurrentUserId(me.user_id);
      setCurrentUsername(me.username);
      setUserName(me.display_name || me.name);
      setUserRole(me.role);
      setAuthState('authenticated');
      if (me.role !== 'admin') {
        setNav((prev) => (prev === 'users' || prev === 'tokens' ? 'cockpit' : prev));
      }
    } catch {
      setAuthState('unauthenticated');
    }
  }, []);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    try {
      const res = await api.projects.list();
      setProjects(res.projects);
      setActiveProjectId((prev) => {
        if (prev && res.projects.some((p) => p.id === prev)) return prev;
        return res.projects[0]?.id ?? null;
      });
    } catch {
      // handled by unauthorized callback or kept empty
    } finally {
      setLoadingProjects(false);
    }
  }, []);

  useEffect(() => {
    if (authState === 'authenticated') {
      void loadProjects();
    }
  }, [authState, loadProjects]);

  useEffect(() => {
    if (!activeProjectId) return;
    try {
      localStorage.setItem(STORAGE_PROJECT_KEY, activeProjectId);
    } catch {
      // ignore storage errors
    }
  }, [activeProjectId]);

  const loadProjectData = useCallback(
    async (projectId: string, silent = false) => {
      if (!silent) setLoadingData(true);
      try {
        const [snap, taskRes] = await Promise.all([
          api.projects.snapshot(projectId),
          api.tasks.list(projectId),
        ]);
        setSnapshot(snap);
        setTasks(taskRes.tasks);
      } catch {
        // preserve last state on transient polling failure
      } finally {
        if (!silent) setLoadingData(false);
      }
    },
    [],
  );

  // Initial load + 5s polling for live agent monitor & counts
  useEffect(() => {
    if (authState !== 'authenticated' || !activeProjectId) {
      setSnapshot(null);
      setTasks([]);
      return;
    }
    void loadProjectData(activeProjectId, false);
    const id = window.setInterval(() => {
      void loadProjectData(activeProjectId, true);
    }, 5000);
    return () => window.clearInterval(id);
  }, [authState, activeProjectId, loadProjectData]);

  // Global shortcut: N to open Submit Issue modal (all logged-in users with a project)
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  useEffect(() => {
    if (authState !== 'authenticated' || !activeProject) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        setEditingSubmission(null);
        setShowSubmitIssue(true);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authState, activeProject]);

  async function handleLogout() {
    try {
      await api.auth.logout();
    } catch {
      // ignore
    }
    setAuthState('unauthenticated');
    setCurrentUserId(null);
    setCurrentUsername(null);
    setUserName('');
    setUserRole('');
    setProjects([]);
    setSnapshot(null);
    setTasks([]);
    exitTaskRouteToRoot();
    setNav('cockpit');
  }

  function handleNavClick(next: NavView) {
    exitTaskRouteToRoot();
    setNav(next);
    setMobileMenuOpen(false);
    if (next === 'device_test') {
      setQueueTab('awaiting_device_test');
    } else if (next === 'cockpit' && queueTab === 'awaiting_device_test') {
      setQueueTab('all');
    }
  }

  const awaitingDeviceTestCount =
    snapshot?.counts.awaiting_device_test ??
    tasks.filter((t) => t.status === 'done' && t.human_verification === 'pending')
      .length;

  const activeAgentCount =
    (snapshot?.active_runs.length ?? 0) + (snapshot?.stale_runs.length ?? 0);

  const pendingSubmissionsCount = snapshot?.pending_submissions_count ?? 0;
  const activeTestRunsCount = snapshot?.active_test_runs?.length ?? 0;
  const blockedTestRunsCount = snapshot?.blocked_test_runs?.length ?? 0;

  if (authState === 'checking') {
    return (
      <div className="min-h-screen bg-[#0b0e14] flex items-center justify-center text-slate-400 gap-2 text-xs">
        <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
        <span>正在连接指挥舱...</span>
      </div>
    );
  }

  if (authState === 'unauthenticated') {
    return (
      <LoginView
        onSuccess={() => {
          void checkAuth();
        }}
      />
    );
  }

  return (
    <div className="min-h-[100dvh] h-[100dvh] flex bg-[#0b0e14] text-slate-100 overflow-hidden">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          data-testid="mobile-drawer-backdrop"
          className="fixed inset-0 z-30 bg-black/65 backdrop-blur-[1px] md:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Compact Left Sidebar (slide-over drawer on < md so narrow viewports never clip main content) */}
      <aside
        data-testid="app-sidebar"
        className={`fixed inset-y-0 left-0 z-40 w-[280px] max-w-[85vw] md:w-60 shrink-0 bg-[#11161f] border-r border-[#232c3d] flex flex-col transition-transform duration-200 md:static md:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Brand */}
        <div className="px-4 py-3 md:py-3.5 border-b border-[#232c3d] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-[#161c28] border border-[#2d394f] flex items-center justify-center shrink-0">
              <Terminal className="w-4 h-4 text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-100 leading-tight truncate">
                Agent PM
              </div>
              <div className="text-[10px] text-slate-500 truncate">开发者指挥舱</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] -mr-2 rounded-lg text-slate-400 hover:text-slate-100 md:hidden cursor-pointer"
            aria-label="关闭导航菜单"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Project Switcher */}
        <div className="p-3 border-b border-[#232c3d] space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              当前项目
            </span>
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setShowCreateProject(true);
                }}
                className="inline-flex items-center gap-0.5 text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer py-1"
                title="新建项目"
              >
                <Plus className="w-3 h-3" />
                新建
              </button>
            )}
          </div>
          {projects.length > 0 ? (
            <select
              aria-label="选择项目"
              value={activeProjectId ?? ''}
              onChange={(e) => {
                setActiveProjectId(e.target.value);
                exitTaskRouteToRoot();
                setMobileMenuOpen(false);
              }}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-medium text-slate-100 focus:outline-none focus:border-sky-500/70"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.key_prefix})
                </option>
              ))}
            </select>
          ) : isAdmin ? (
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                setShowCreateProject(true);
              }}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 rounded-lg border border-dashed border-[#2d394f] text-xs text-slate-400 hover:text-sky-300 hover:border-sky-500/50 transition cursor-pointer"
            >
              + 创建首个项目
            </button>
          ) : (
            <div className="px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-[11px] text-slate-500">
              暂无授权项目
            </div>
          )}
        </div>

        {/* Submit Issue Entry (Problem Inbox — replaces direct Ticket creation) */}
        {activeProject && (
          <div className="px-3 pt-3">
            <button
              type="button"
              data-testid="sidebar-submit-issue-btn"
              onClick={() => {
                setMobileMenuOpen(false);
                setEditingSubmission(null);
                setShowSubmitIssue(true);
              }}
              className="w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs transition cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Plus className="w-3.5 h-3.5" />
                提交问题
              </span>
              <kbd className="hidden md:inline font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-950/15">
                N
              </kbd>
            </button>
          </div>
        )}

        {/* Navigation */}
        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          <button
            type="button"
            onClick={() => handleNavClick('cockpit')}
            className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium cursor-pointer ${
              !routeTaskKey && nav === 'cockpit'
                ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <LayoutDashboard className="w-4 h-4 text-sky-400" />
              态势与任务
            </span>
            {activeAgentCount > 0 && (
              <span className="inline-flex items-center gap-1 font-mono text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse-soft" />
                {activeAgentCount}
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="nav-test-hub-btn"
            onClick={() => handleNavClick('test_hub')}
            className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium cursor-pointer ${
              nav === 'test_hub'
                ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-violet-400" />
              Test Hub 发版测试
            </span>
            {blockedTestRunsCount > 0 ? (
              <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-red-500/20 text-red-300 border border-red-500/40 tabular-nums">
                {blockedTestRunsCount}
              </span>
            ) : activeTestRunsCount > 0 ? (
              <span className="inline-flex items-center gap-1 font-mono text-[10px] px-1.5 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/35 tabular-nums">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse-soft" />
                {activeTestRunsCount}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            onClick={() => handleNavClick('submissions')}
            data-testid="nav-submissions-btn"
            className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
              nav === 'submissions'
                ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <Inbox className="w-4 h-4 text-amber-400" />
              问题反馈
            </span>
            {pendingSubmissionsCount > 0 && (
              <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 tabular-nums">
                {pendingSubmissionsCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => handleNavClick('device_test')}
            className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
              nav === 'device_test'
                ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <CheckSquare className="w-4 h-4 text-amber-400" />
              待真机试测
            </span>
            {awaitingDeviceTestCount > 0 && (
              <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 tabular-nums">
                {awaitingDeviceTestCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => handleNavClick('context')}
            className={`w-full min-h-[44px] md:min-h-0 flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
              nav === 'context'
                ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
            }`}
          >
            <BookOpen className="w-4 h-4 text-indigo-400" />
            项目上下文
          </button>

          {isAdmin && (
            <>
              <div className="pt-2 pb-1 px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-600">
                系统管理
              </div>
              <button
                type="button"
                data-testid="nav-users-btn"
                onClick={() => handleNavClick('users')}
                className={`w-full min-h-[44px] md:min-h-0 flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                  nav === 'users'
                    ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
                }`}
              >
                <Users className="w-4 h-4 text-emerald-400" />
                用户管理
              </button>

              <button
                type="button"
                data-testid="nav-tokens-btn"
                onClick={() => handleNavClick('tokens')}
                className={`w-full min-h-[44px] md:min-h-0 flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                  nav === 'tokens'
                    ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
                }`}
              >
                <KeyRound className="w-4 h-4 text-cyan-400" />
                接入与 Token
              </button>
            </>
          )}
        </nav>

        {/* User Footer / Personal Menu */}
        <div className="p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3 border-t border-[#232c3d] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-200 truncate">
                {userName || '管理员'}
              </div>
              <div className="text-[10px] font-mono text-slate-500 truncate">
                {currentUsername ? `@${currentUsername} · ` : ''}
                {userRole === 'admin' ? '管理员' : userRole === 'member' ? '普通成员' : userRole}
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                data-testid="sidebar-change-password-btn"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setShowChangePassword(true);
                }}
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-sky-300 hover:bg-sky-500/10 transition cursor-pointer"
                title="修改密码"
                aria-label="修改密码"
              >
                <Lock className="w-4 h-4 md:w-3.5 md:h-3.5" />
              </button>
              <button
                type="button"
                data-testid="sidebar-logout-btn"
                onClick={handleLogout}
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-red-300 hover:bg-red-500/10 transition cursor-pointer"
                title="退出登录"
                aria-label="退出登录"
              >
                <LogOut className="w-4 h-4 md:w-3.5 md:h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Mobile Compact Top Bar (< md) */}
        <header
          data-testid="mobile-top-bar"
          className="md:hidden shrink-0 px-2.5 py-2 bg-[#0e131b] border-b border-[#232c3d] flex items-center justify-between gap-2"
        >
          <button
            type="button"
            data-testid="mobile-menu-btn"
            onClick={() => setMobileMenuOpen(true)}
            className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-xl text-slate-200 hover:text-white bg-[#11161f] border border-[#232c3d] active:bg-[#161c28] cursor-pointer shrink-0"
            aria-label="打开导航与个人菜单"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex-1 min-w-0">
            {projects.length > 0 && nav !== 'users' && nav !== 'tokens' ? (
              <select
                data-testid="mobile-project-switcher"
                aria-label="切换项目"
                value={activeProjectId ?? ''}
                onChange={(e) => {
                  setActiveProjectId(e.target.value);
                  exitTaskRouteToRoot();
                }}
                className="w-full min-h-[44px] px-2.5 py-1.5 rounded-xl bg-[#11161f] border border-[#232c3d] text-sm font-medium text-slate-100 focus:outline-none focus:border-sky-500/70 truncate"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.key_prefix})
                  </option>
                ))}
              </select>
            ) : (
              <div className="min-h-[44px] flex items-center px-1.5">
                <span className="text-sm font-semibold text-slate-100 truncate">
                  {nav === 'users'
                    ? '用户与权限管理'
                    : nav === 'tokens'
                      ? '接入与 Token'
                      : 'Agent PM'}
                </span>
              </div>
            )}
          </div>

          {activeProject && nav !== 'users' && nav !== 'tokens' ? (
            <button
              type="button"
              data-testid="mobile-header-submit-issue-btn"
              onClick={() => {
                setEditingSubmission(null);
                setShowSubmitIssue(true);
              }}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] px-3 rounded-xl bg-sky-500 hover:bg-sky-400 active:bg-sky-300 text-slate-950 text-xs font-semibold transition cursor-pointer shrink-0"
            >
              <Plus className="w-4 h-4" />
              <span>提问题</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-xl text-slate-300 bg-[#11161f] border border-[#232c3d] cursor-pointer shrink-0"
              aria-label="个人账号菜单"
            >
              <UserCircle2 className="w-5 h-5 text-sky-400" />
            </button>
          )}
        </header>

        {/* Desktop Top Bar (>= md) */}
        <header className="hidden md:flex h-14 shrink-0 px-6 bg-[#0e131b] border-b border-[#232c3d] items-center justify-between gap-4">
          <div className="min-w-0 flex items-center gap-3">
            <h1 className="text-sm font-semibold text-slate-100 truncate">
              {routeTaskKey
                ? `${activeProject?.name ?? 'Agent PM'} · 任务详情 / ${routeTaskKey}`
                : nav === 'users'
                  ? '用户与权限管理'
                  : nav === 'tokens'
                    ? '接入与 Token 管理'
                    : nav === 'test_hub'
                      ? `${activeProject?.name ?? '项目'} · Test Hub 发版测试中心`
                      : nav === 'submissions'
                        ? `${activeProject?.name ?? '项目'} · 问题反馈与我的提交`
                        : nav === 'context'
                          ? `${activeProject?.name ?? '项目'} · 配置与上下文`
                          : nav === 'device_test'
                            ? `${activeProject?.name ?? '项目'} · 待真机试测`
                            : `${activeProject?.name ?? 'Agent PM'} · 态势与任务`}
            </h1>
            {activeProject && nav !== 'tokens' && nav !== 'users' && (
              <span className="inline-flex font-mono text-[11px] px-2 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-slate-400">
                {activeProject.key_prefix}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeProject && nav !== 'users' && nav !== 'tokens' && (
              <button
                type="button"
                data-testid="header-submit-issue-btn"
                onClick={() => {
                  setEditingSubmission(null);
                  setShowSubmitIssue(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-sky-400" />
                提交问题
              </button>
            )}
          </div>
        </header>

        {/* Scrollable Workspace */}
        <div
          ref={workspaceScrollRef}
          className="flex-1 overflow-y-auto overflow-x-hidden p-3 sm:p-5 md:p-6"
        >
          <div className="max-w-[1440px] mx-auto min-w-0">
            {routeTaskKey ? (
              <TaskDetailPage
                taskKey={routeTaskKey}
                project={activeProject}
                isAdmin={isAdmin}
                onBackToList={handleBackFromTaskDetail}
                onSelectTask={navigateToTask}
                onSelectSubmission={(subId) => {
                  exitTaskRouteToRoot();
                  setNav('submissions');
                  setFocusSubmissionId(subId);
                }}
                onSelectTestExecution={(ttId, execId) => {
                  exitTaskRouteToRoot();
                  setNav('test_hub');
                  setFocusTestRunTaskId(ttId);
                  setFocusTestExecutionId(execId);
                }}
                onProjectResolved={(pid) => {
                  setActiveProjectId((prev) => (prev === pid ? prev : pid));
                }}
                onTaskChanged={() => {
                  if (activeProjectId) void loadProjectData(activeProjectId, true);
                }}
              />
            ) : nav === 'users' && isAdmin ? (
              <UsersView projects={projects} currentUserId={currentUserId} />
            ) : nav === 'tokens' && isAdmin ? (
              <TokensMcpView
                projects={projects}
                activeProjectId={activeProjectId}
              />
            ) : loadingProjects && projects.length === 0 ? (
              <div className="py-24 flex items-center justify-center text-slate-400 text-xs gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                加载项目列表...
              </div>
            ) : !activeProject ? (
              <div className="py-24 flex flex-col items-center justify-center text-center">
                <div className="w-14 h-14 rounded-2xl bg-[#11161f] border border-[#232c3d] flex items-center justify-center mb-4">
                  <FolderPlus className="w-7 h-7 text-sky-400" />
                </div>
                <h2 className="text-base font-semibold text-slate-100">
                  {isAdmin ? '还没有任何项目' : '暂无可见项目'}
                </h2>
                <p className="text-xs text-slate-400 mt-1.5 max-w-sm leading-relaxed">
                  {isAdmin
                    ? '创建首个项目以配置任务前缀、并发槽位、红线约束及跨平台仓库路径，随后即可通过 MCP 接入多个 Agent。'
                    : '当前账号尚未分配可访问的项目，请联系管理员在用户管理中配置可见项目范围。'}
                </p>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setShowCreateProject(true)}
                    className="mt-5 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs transition cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    创建首个项目
                  </button>
                )}
              </div>
            ) : nav === 'test_hub' ? (
              <TestHubView
                project={activeProject}
                tasks={tasks}
                isAdmin={isAdmin}
                initialTestTaskId={focusTestRunTaskId}
                initialExecutionId={focusTestExecutionId}
                onClearInitialFocus={() => {
                  setFocusTestRunTaskId(null);
                  setFocusTestExecutionId(null);
                }}
                onSelectTask={navigateToTask}
                onDataMutated={() => {
                  if (activeProjectId) void loadProjectData(activeProjectId, true);
                }}
              />
            ) : nav === 'submissions' ? (
              <SubmissionsView
                project={activeProject}
                tasks={tasks}
                currentUserId={currentUserId}
                isAdmin={isAdmin}
                initialSubmissionId={focusSubmissionId}
                refreshSignal={submissionsRefreshSignal}
                onOpenSubmitModal={() => {
                  setEditingSubmission(null);
                  setShowSubmitIssue(true);
                }}
                onEditSubmission={(sub) => {
                  setEditingSubmission(sub);
                  setShowSubmitIssue(true);
                }}
                onSelectTask={navigateToTask}
                onSubmissionsChanged={() => {
                  if (activeProjectId) void loadProjectData(activeProjectId, true);
                }}
                onClearInitialSubmission={() => setFocusSubmissionId(null)}
              />
            ) : nav === 'context' ? (
              <ProjectContextView
                project={activeProject}
                isAdmin={isAdmin}
                onProjectUpdated={(updated) => {
                  setProjects((prev) =>
                    prev.map((p) => (p.id === updated.id ? updated : p)),
                  );
                  void loadProjectData(updated.id, true);
                }}
                onProjectDeleted={(deletedId) => {
                  const remaining = projects.filter((p) => p.id !== deletedId);
                  setProjects(remaining);
                  setActiveProjectId(remaining[0]?.id ?? null);
                  setNav('cockpit');
                }}
              />
            ) : (
              <CockpitView
                snapshot={snapshot}
                tasks={tasks}
                loading={loadingData}
                isAdmin={isAdmin}
                currentUserId={currentUserId}
                activeTab={queueTab}
                onTabChange={(tab) => {
                  setQueueTab(tab);
                  if (tab === 'awaiting_device_test' && nav === 'cockpit') {
                    // keep nav synced smoothly
                  } else if (tab !== 'awaiting_device_test' && nav === 'device_test') {
                    setNav('cockpit');
                  }
                }}
                onSelectTask={navigateToTask}
                onRefresh={() => {
                  if (activeProjectId) void loadProjectData(activeProjectId, false);
                }}
                onTaskUpdated={(updated) => {
                  setTasks((prev) =>
                    prev.map((t) => (t.key === updated.key ? updated : t)),
                  );
                  if (activeProjectId) void loadProjectData(activeProjectId, true);
                }}
                onOpenSubmitIssue={() => {
                  setEditingSubmission(null);
                  setShowSubmitIssue(true);
                }}
                onOpenSubmissions={() => setNav('submissions')}
              />
            )}
          </div>
        </div>

        {/* Mobile Bottom Core Navigation Bar (< md, single-hand thumb friendly, safe-area-inset-bottom) */}
        <nav
          data-testid="mobile-bottom-nav"
          aria-label="移动端主导航"
          className="md:hidden shrink-0 z-20 bg-[#0e131b]/95 backdrop-blur-md border-t border-[#232c3d] pb-[env(safe-area-inset-bottom)]"
        >
          <div className="grid grid-cols-5 px-1 py-1">
            <button
              type="button"
              data-testid="mobile-nav-cockpit"
              onClick={() => handleNavClick('cockpit')}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-medium transition cursor-pointer ${
                nav === 'cockpit'
                  ? 'text-sky-300 bg-sky-500/10'
                  : 'text-slate-400 active:bg-[#161c28]'
              }`}
            >
              <span className="relative">
                <LayoutDashboard className="w-5 h-5" />
                {activeAgentCount > 0 && (
                  <span className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-emerald-500 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center">
                    {activeAgentCount}
                  </span>
                )}
              </span>
              <span>任务</span>
            </button>

            <button
              type="button"
              data-testid="mobile-nav-test-hub"
              onClick={() => handleNavClick('test_hub')}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-medium cursor-pointer ${
                nav === 'test_hub'
                  ? 'text-violet-300 bg-violet-500/12'
                  : 'text-slate-400 active:bg-[#161c28]'
              }`}
            >
              <span className="relative">
                <FlaskConical className="w-5 h-5" />
                {blockedTestRunsCount > 0 ? (
                  <span className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white font-mono text-[9px] font-bold flex items-center justify-center">
                    {blockedTestRunsCount}
                  </span>
                ) : activeTestRunsCount > 0 ? (
                  <span className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-sky-400 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center">
                    {activeTestRunsCount}
                  </span>
                ) : null}
              </span>
              <span>发版</span>
            </button>

            <button
              type="button"
              data-testid="mobile-nav-submissions"
              onClick={() => handleNavClick('submissions')}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-medium transition cursor-pointer ${
                nav === 'submissions'
                  ? 'text-amber-300 bg-amber-500/10'
                  : 'text-slate-400 active:bg-[#161c28]'
              }`}
            >
              <span className="relative">
                <Inbox className="w-5 h-5" />
                {pendingSubmissionsCount > 0 && (
                  <span className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-amber-400 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center">
                    {pendingSubmissionsCount}
                  </span>
                )}
              </span>
              <span>问题</span>
            </button>

            <button
              type="button"
              data-testid="mobile-nav-device-test"
              onClick={() => handleNavClick('device_test')}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-medium transition cursor-pointer ${
                nav === 'device_test'
                  ? 'text-amber-300 bg-amber-500/10'
                  : 'text-slate-400 active:bg-[#161c28]'
              }`}
            >
              <span className="relative">
                <CheckSquare className="w-5 h-5" />
                {awaitingDeviceTestCount > 0 && (
                  <span className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-amber-400 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center">
                    {awaitingDeviceTestCount}
                  </span>
                )}
              </span>
              <span>试测</span>
            </button>

            <button
              type="button"
              data-testid="mobile-nav-more"
              onClick={() => setMobileMenuOpen(true)}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-medium transition cursor-pointer ${
                mobileMenuOpen || nav === 'context' || nav === 'users' || nav === 'tokens'
                  ? 'text-sky-300 bg-sky-500/10'
                  : 'text-slate-400 active:bg-[#161c28]'
              }`}
            >
              <MoreHorizontal className="w-5 h-5" />
              <span>{isAdmin ? '更多' : '我的'}</span>
            </button>
          </div>
        </nav>
      </main>

      {/* Modals & Drawer */}
      {isAdmin && (
        <CreateProjectModal
          open={showCreateProject}
          onClose={() => setShowCreateProject(false)}
          onCreated={(created) => {
            setProjects((prev) => [...prev, created]);
            setActiveProjectId(created.id);
            setNav('cockpit');
            setQueueTab('all');
          }}
        />
      )}

      {activeProject && (
        <SubmitIssueModal
          open={showSubmitIssue}
          projects={projects}
          defaultProjectId={activeProject.id}
          currentUserName={userName || currentUsername || '当前用户'}
          editingSubmission={editingSubmission}
          onClose={() => {
            setShowSubmitIssue(false);
            setEditingSubmission(null);
          }}
          onSaved={(saved) => {
            setSubmissionsRefreshSignal((n) => n + 1);
            if (saved.project_id === activeProject.id) {
              void loadProjectData(activeProject.id, true);
            } else {
              setActiveProjectId(saved.project_id);
            }
            setNav('submissions');
            setFocusSubmissionId(saved.id);
            exitTaskRouteToRoot();
          }}
        />
      )}

      <ChangePasswordModal
        open={showChangePassword}
        username={currentUsername}
        onClose={() => setShowChangePassword(false)}
      />
    </div>
  );
}
