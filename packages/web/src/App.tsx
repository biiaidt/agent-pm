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
  Hand,
  Layers,
  Workflow,
} from 'lucide-react';
import type {
  ActorRole,
  AndonStatusDTO,
  HumanQueueCounts,
  ProjectDTO,
  ProjectSnapshot,
  SubmissionDTO,
  TaskDTO,
} from '@agent-pm/shared';
import { api, setUnauthorizedHandler } from './api';
import {
  isAbortError,
  reconcileHumanQueueForProject,
} from './humanQueueState';
import {
  buildProductHref,
  buildTaskHref,
  buildTestHubHref,
  buildTestRunHref,
  buildTestSuiteHref,
  parseAppRoute,
  type ParsedAppRoute,
  type TestHubSection,
  type WorkbenchId,
} from './routing';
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
import { AndonBanner } from './components/AndonBanner';
import { WorkflowPipelinesView } from './components/WorkflowPipelinesView';

type ProductNavView =
  | 'cockpit'
  | 'pipelines'
  | 'submissions'
  | 'device_test'
  | 'context'
  | 'users'
  | 'tokens';

const STORAGE_PROJECT_KEY = 'agent_pm_active_project';

function readInitialRoute(): ParsedAppRoute {
  if (typeof window === 'undefined') {
    return { workbench: 'product', view: 'workspace' };
  }
  return (
    parseAppRoute(window.location.pathname) ?? {
      workbench: 'product',
      view: 'workspace',
    }
  );
}

export default function App() {
  const initialRouteRef = useRef<ParsedAppRoute | null>(null);
  if (initialRouteRef.current === null) {
    initialRouteRef.current = readInitialRoute();
  }
  const initialRoute = initialRouteRef.current;

  const [authState, setAuthState] = useState<'checking' | 'unauthenticated' | 'authenticated'>('checking');
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [currentUsername, setCurrentUsername] = useState<string | null>(null);
  const [userName, setUserName] = useState('');
  const [userRole, setUserRole] = useState<ActorRole | ''>('');

  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() => {
    if (initialRoute.workbench === 'product' && initialRoute.view === 'task_detail' && initialRoute.projectId) {
      return initialRoute.projectId;
    }
    try {
      return localStorage.getItem(STORAGE_PROJECT_KEY);
    } catch {
      return null;
    }
  });
  const [loadingProjects, setLoadingProjects] = useState(false);

  // Dual independent workbench state (APM-16 Scheme A)
  const [workbench, setWorkbench] = useState<WorkbenchId>(initialRoute.workbench);
  const [productNav, setProductNav] = useState<ProductNavView>('cockpit');
  const [queueTab, setQueueTab] = useState<QueueTab>('all');

  const [routeTaskKey, setRouteTaskKey] = useState<string | null>(
    initialRoute.workbench === 'product' && initialRoute.view === 'task_detail'
      ? initialRoute.taskKey
      : null,
  );
  const [testHubSection, setTestHubSection] = useState<TestHubSection>(
    initialRoute.workbench === 'test_hub' ? initialRoute.section : 'runs',
  );
  const [routeTestTaskId, setRouteTestTaskId] = useState<string | null>(
    initialRoute.workbench === 'test_hub' && initialRoute.section === 'runs'
      ? (initialRoute.testTaskId ?? null)
      : null,
  );
  const [routeSuiteId, setRouteSuiteId] = useState<string | null>(
    initialRoute.workbench === 'test_hub' && initialRoute.section === 'suites'
      ? (initialRoute.suiteId ?? null)
      : null,
  );

  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [andonStatus, setAndonStatus] = useState<AndonStatusDTO | null>(null);
  const [tasks, setTasks] = useState<TaskDTO[]>([]);
  const [projectHumanCounts, setProjectHumanCounts] = useState<{
    projectId: string;
    counts: HumanQueueCounts;
  } | null>(null);
  const [loadingData, setLoadingData] = useState(false);

  const activeProjectIdRef = useRef<string | null>(activeProjectId);
  activeProjectIdRef.current = activeProjectId;
  const projectDataAbortRef = useRef<AbortController | null>(null);
  const projectDataSeqRef = useRef(0);

  const workspaceScrollRef = useRef<HTMLDivElement | null>(null);
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [showSubmitIssue, setShowSubmitIssue] = useState(false);
  const [editingSubmission, setEditingSubmission] = useState<SubmissionDTO | null>(null);
  const [submissionsRefreshSignal, setSubmissionsRefreshSignal] = useState(0);
  const [focusSubmissionId, setFocusSubmissionId] = useState<string | null>(null);
  const [focusTestExecutionId, setFocusTestExecutionId] = useState<string | null>(null);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isAdmin = userRole === 'admin';
  const isTestHub = workbench === 'test_hub';

  const applyParsedRoute = useCallback((parsed: ParsedAppRoute) => {
    setWorkbench(parsed.workbench);
    if (parsed.workbench === 'product') {
      setRouteTestTaskId(null);
      setRouteSuiteId(null);
      setFocusTestExecutionId(null);
      if (parsed.view === 'task_detail') {
        setRouteTaskKey(parsed.taskKey);
        if (parsed.projectId) {
          setActiveProjectId(parsed.projectId);
        }
      } else {
        setRouteTaskKey(null);
      }
    } else {
      setRouteTaskKey(null);
      setTestHubSection(parsed.section);
      setRouteTestTaskId(parsed.section === 'runs' ? (parsed.testTaskId ?? null) : null);
      setRouteSuiteId(parsed.section === 'suites' ? (parsed.suiteId ?? null) : null);
    }
  }, []);

  // Sync browser Back / Forward (popstate) across both workbenches & deep links
  useEffect(() => {
    function handlePopState() {
      const parsed = parseAppRoute(window.location.pathname) ?? {
        workbench: 'product' as const,
        view: 'workspace' as const,
      };
      applyParsedRoute(parsed);
      setMobileMenuOpen(false);
      workspaceScrollRef.current?.scrollTo({ top: 0 });
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [applyParsedRoute]);

  // Update browser tab title based on active workbench
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (isTestHub) {
      document.title = routeTestTaskId
        ? `${routeTestTaskId} · Agent PM 测试中心`
        : 'Agent PM · 测试中心';
    } else {
      document.title = routeTaskKey
        ? `${routeTaskKey} · Agent PM 产品研发台`
        : 'Agent PM · 产品研发台';
    }
  }, [isTestHub, routeTaskKey, routeTestTaskId]);

  const pushPath = useCallback((nextPath: string, state: Record<string, unknown> = {}) => {
    if (typeof window !== 'undefined' && window.location.pathname !== nextPath) {
      window.history.pushState(state, '', nextPath);
    }
  }, []);

  const switchWorkbench = useCallback(
    (next: WorkbenchId) => {
      setMobileMenuOpen(false);
      setFocusTestExecutionId(null);
      if (next === 'product') {
        setWorkbench('product');
        setRouteTaskKey(null);
        setRouteTestTaskId(null);
        setRouteSuiteId(null);
        pushPath(buildProductHref(), { workbench: 'product' });
      } else {
        setWorkbench('test_hub');
        setRouteTaskKey(null);
        setTestHubSection('runs');
        setRouteTestTaskId(null);
        setRouteSuiteId(null);
        pushPath(buildTestHubHref('runs'), { workbench: 'test_hub', section: 'runs' });
      }
      workspaceScrollRef.current?.scrollTo({ top: 0 });
    },
    [pushPath],
  );

  const navigateProductNav = useCallback(
    (next: ProductNavView) => {
      setWorkbench('product');
      setRouteTaskKey(null);
      setRouteTestTaskId(null);
      setRouteSuiteId(null);
      setProductNav(next);
      setMobileMenuOpen(false);
      if (next === 'device_test') {
        setQueueTab('awaiting_device_test');
      } else if (next === 'cockpit' && queueTab === 'awaiting_device_test') {
        setQueueTab('all');
      }
      pushPath(buildProductHref(), { workbench: 'product', nav: next });
      workspaceScrollRef.current?.scrollTo({ top: 0 });
    },
    [pushPath, queueTab],
  );

  const navigateTestHubSection = useCallback(
    (section: TestHubSection) => {
      setWorkbench('test_hub');
      setRouteTaskKey(null);
      setTestHubSection(section);
      setRouteTestTaskId(null);
      setRouteSuiteId(null);
      setFocusTestExecutionId(null);
      setMobileMenuOpen(false);
      pushPath(buildTestHubHref(section), { workbench: 'test_hub', section });
      workspaceScrollRef.current?.scrollTo({ top: 0 });
    },
    [pushPath],
  );

  const navigateToTask = useCallback(
    (rawKey: string) => {
      const normalized = rawKey.trim().toUpperCase();
      if (!normalized) return;
      const nextHref = buildTaskHref(normalized);
      pushPath(nextHref, { workbench: 'product', taskKey: normalized });
      setWorkbench('product');
      setRouteTaskKey(normalized);
      setRouteTestTaskId(null);
      setRouteSuiteId(null);
      setMobileMenuOpen(false);
      workspaceScrollRef.current?.scrollTo({ top: 0 });
    },
    [pushPath],
  );

  const navigateToTestRun = useCallback(
    (rawTestTaskId: string, executionId?: string) => {
      const trimmed = rawTestTaskId.trim();
      if (!trimmed) return;
      const nextHref = buildTestRunHref(trimmed);
      pushPath(nextHref, { workbench: 'test_hub', section: 'runs', testTaskId: trimmed });
      setWorkbench('test_hub');
      setRouteTaskKey(null);
      setTestHubSection('runs');
      setRouteTestTaskId(trimmed);
      setRouteSuiteId(null);
      setFocusTestExecutionId(executionId && executionId.trim() ? executionId : null);
      setMobileMenuOpen(false);
      workspaceScrollRef.current?.scrollTo({ top: 0 });
    },
    [pushPath],
  );

  const handleCloseTestRun = useCallback(() => {
    setRouteTestTaskId(null);
    setFocusTestExecutionId(null);
    pushPath(buildTestHubHref('runs'), { workbench: 'test_hub', section: 'runs' });
    workspaceScrollRef.current?.scrollTo({ top: 0 });
  }, [pushPath]);

  const navigateToTestSuite = useCallback(
    (suiteId: string | null) => {
      setWorkbench('test_hub');
      setRouteTaskKey(null);
      setTestHubSection('suites');
      setRouteTestTaskId(null);
      setRouteSuiteId(suiteId);
      pushPath(suiteId ? buildTestSuiteHref(suiteId) : buildTestHubHref('suites'), {
        workbench: 'test_hub',
        section: 'suites',
        suiteId,
      });
    },
    [pushPath],
  );

  const handleBackFromTaskDetail = useCallback(() => {
    setRouteTaskKey(null);
    setWorkbench('product');
    setProductNav((prev) => (prev === 'cockpit' || prev === 'device_test' ? prev : 'cockpit'));
    pushPath(buildProductHref(), { workbench: 'product' });
    workspaceScrollRef.current?.scrollTo({ top: 0 });
  }, [pushPath]);

  const handleProjectChange = useCallback(
    (nextProjectId: string) => {
      setActiveProjectId(nextProjectId);
      setMobileMenuOpen(false);
      if (workbench === 'test_hub') {
        if (routeTestTaskId) {
          setRouteTestTaskId(null);
          pushPath(buildTestHubHref('runs'), { workbench: 'test_hub', section: 'runs' });
        } else if (routeSuiteId) {
          setRouteSuiteId(null);
          pushPath(buildTestHubHref('suites'), { workbench: 'test_hub', section: 'suites' });
        }
      } else if (routeTaskKey) {
        setRouteTaskKey(null);
        pushPath(buildProductHref(), { workbench: 'product' });
      }
    },
    [workbench, routeTestTaskId, routeSuiteId, routeTaskKey, pushPath],
  );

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
        setProductNav((prev) => (prev === 'users' || prev === 'tokens' ? 'cockpit' : prev));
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

  const loadProjectData = useCallback(async (projectId: string, silent = false) => {
    projectDataAbortRef.current?.abort();
    const controller = new AbortController();
    projectDataAbortRef.current = controller;
    const seq = ++projectDataSeqRef.current;

    const isStale = () =>
      controller.signal.aborted ||
      projectDataSeqRef.current !== seq ||
      activeProjectIdRef.current !== projectId;

    if (!silent) setLoadingData(true);
    try {
      const [snap, taskRes, andonRes, humanQueueRes] = await Promise.all([
        api.projects.snapshot(projectId, undefined, { signal: controller.signal }),
        api.tasks.list(projectId, undefined, { signal: controller.signal }),
        api.andon.get(projectId, { signal: controller.signal }),
        api.testHub.humanQueue(
          { project_id: projectId },
          { signal: controller.signal },
        ),
      ]);
      if (isStale()) return;

      const reconciled = reconcileHumanQueueForProject(humanQueueRes, projectId);
      setSnapshot(snap);
      setTasks(taskRes.tasks);
      setAndonStatus(andonRes);
      setProjectHumanCounts({ projectId, counts: reconciled.counts });
    } catch (err) {
      if (isAbortError(err) || isStale()) return;
      // preserve last state on transient polling failure
    } finally {
      if (!silent && !isStale()) setLoadingData(false);
    }
  }, []);

  // Initial load + 5s polling for live agent monitor, Andon status & current-project waiting-human counts
  useEffect(() => {
    projectDataAbortRef.current?.abort();
    projectDataSeqRef.current += 1;

    if (authState !== 'authenticated') {
      setSnapshot(null);
      setAndonStatus(null);
      setTasks([]);
      setProjectHumanCounts(null);
      return;
    }
    if (!activeProjectId) {
      setSnapshot(null);
      setTasks([]);
      setProjectHumanCounts(null);
      void api.andon
        .get()
        .then((res) => setAndonStatus(res))
        .catch(() => {});
      return;
    }

    // Immediately clear previous project's cached view/badges before fetching target project
    setSnapshot(null);
    setTasks([]);
    setProjectHumanCounts(null);

    void loadProjectData(activeProjectId, false);
    const id = window.setInterval(() => {
      void loadProjectData(activeProjectId, true);
    }, 5000);
    return () => {
      window.clearInterval(id);
      projectDataAbortRef.current?.abort();
    };
  }, [authState, activeProjectId, loadProjectData]);

  const handleProjectResolved = useCallback((pid: string) => {
    setActiveProjectId((prev) => (prev === pid ? prev : pid));
  }, []);

  const handleClearInitialFocus = useCallback(() => {
    setFocusTestExecutionId(null);
  }, []);

  const handleClearInitialSubmission = useCallback(() => {
    setFocusSubmissionId(null);
  }, []);

  const handleSelectSubmissionFromTask = useCallback(
    (subId: string) => {
      navigateProductNav('submissions');
      setFocusSubmissionId(subId);
    },
    [navigateProductNav],
  );

  const handleTaskChanged = useCallback(() => {
    if (activeProjectId) void loadProjectData(activeProjectId, true);
  }, [activeProjectId, loadProjectData]);

  const handleTestHubDataMutated = useCallback(async () => {
    if (activeProjectId) await loadProjectData(activeProjectId, true);
  }, [activeProjectId, loadProjectData]);

  const handleHumanCountsSynced = useCallback(
    (projectId: string, nextCounts: HumanQueueCounts) => {
      if (activeProjectIdRef.current !== projectId) return;
      setProjectHumanCounts({ projectId, counts: nextCounts });
    },
    [],
  );

  const handleProjectUpdated = useCallback(
    (updated: ProjectDTO) => {
      setProjects((prev) =>
        prev.map((p) => (p.id === updated.id ? updated : p)),
      );
      void loadProjectData(updated.id, true);
    },
    [loadProjectData],
  );

  const handleProjectDeleted = useCallback(
    (deletedId: string) => {
      setProjects((prev) => {
        const remaining = prev.filter((p) => p.id !== deletedId);
        setActiveProjectId(remaining[0]?.id ?? null);
        return remaining;
      });
      navigateProductNav('cockpit');
    },
    [navigateProductNav],
  );

  const handleKnowledgeMutated = useCallback(() => {
    if (activeProjectId) void loadProjectData(activeProjectId, true);
  }, [activeProjectId, loadProjectData]);

  // Global shortcut: N to open Submit Issue modal (Product Workbench only)
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  useEffect(() => {
    if (authState !== 'authenticated' || !activeProject || isTestHub) return;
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
  }, [authState, activeProject, isTestHub]);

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
    setProjectHumanCounts(null);
    projectDataAbortRef.current?.abort();
    setWorkbench('product');
    setRouteTaskKey(null);
    setRouteTestTaskId(null);
    setRouteSuiteId(null);
    setProductNav('cockpit');
    pushPath(buildProductHref());
  }

  const activeSnapshot =
    snapshot && activeProjectId && snapshot.project.id === activeProjectId
      ? snapshot
      : null;
  const activeTasks = activeProjectId
    ? tasks.filter((t) => t.project_id === activeProjectId)
    : [];
  const activeHumanCounts =
    projectHumanCounts && activeProjectId && projectHumanCounts.projectId === activeProjectId
      ? projectHumanCounts.counts
      : null;

  const awaitingDeviceTestCount =
    activeSnapshot?.counts.awaiting_device_test ??
    activeTasks.filter((t) => t.status === 'done' && t.human_verification === 'pending')
      .length;

  const activeAgentCount =
    (activeSnapshot?.active_runs.length ?? 0) + (activeSnapshot?.stale_runs.length ?? 0);

  const pendingSubmissionsCount = activeSnapshot?.pending_submissions_count ?? 0;
  const pendingKnowledgeProposalsCount = isAdmin
    ? (activeSnapshot?.pending_knowledge_proposals_count ?? 0)
    : 0;
  const activePipelinesCount = activeSnapshot?.pipeline_counts?.active ?? activeSnapshot?.active_pipelines?.length ?? 0;
  const actionablePipelinesCount = activeSnapshot?.pipeline_counts?.actionable ?? activeSnapshot?.actionable_pipelines?.length ?? 0;
  const stalledPipelinesCount = activeSnapshot?.pipeline_counts?.stalled ?? activeSnapshot?.stalled_pipelines?.length ?? 0;
  const activeTestRunsCount = activeSnapshot?.active_test_runs?.length ?? 0;
  const blockedTestRunsCount = activeSnapshot?.blocked_test_runs?.length ?? 0;
  const waitingHumanExecutions = (activeSnapshot?.waiting_human_executions ?? []).filter(
    (item) => !item.project_id || item.project_id === activeProjectId,
  );
  const waitingHumanCount = activeHumanCounts?.total ?? waitingHumanExecutions.length;
  const humanAwaitingStartCount = activeHumanCounts?.awaiting_start ?? 0;
  const humanStartingCount = activeHumanCounts?.starting ?? 0;
  const humanReadyCount =
    (activeHumanCounts?.awaiting_action ?? 0) + (activeHumanCounts?.refresh_requested ?? 0);

  if (authState === 'checking') {
    return (
      <div className="min-h-screen bg-[#0b0e14] flex items-center justify-center text-slate-400 gap-2 text-xs">
        <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
        <span>正在连接工作台...</span>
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

  const desktopHeaderTitle = isTestHub
    ? routeTestTaskId
      ? `${activeProject?.name ?? 'Agent PM'} · 测试运行 / ${routeTestTaskId}`
      : testHubSection === 'human_queue'
        ? `${activeProject?.name ?? '项目'} · 待人工配合队列`
        : testHubSection === 'suites'
          ? `${activeProject?.name ?? '项目'} · 用例库与渠道变体`
          : `${activeProject?.name ?? '项目'} · 发版测试大盘`
    : routeTaskKey
      ? `${activeProject?.name ?? 'Agent PM'} · 任务详情 / ${routeTaskKey}`
      : productNav === 'users'
        ? '成员管理'
        : productNav === 'tokens'
          ? 'Token 管理'
          : productNav === 'pipelines'
            ? `${activeProject?.name ?? '项目'} · 流程记忆池`
            : productNav === 'submissions'
              ? `${activeProject?.name ?? '项目'} · 问题收件箱`
              : productNav === 'context'
                ? `${activeProject?.name ?? '项目'} · 项目知识库`
                : productNav === 'device_test'
                  ? `${activeProject?.name ?? '项目'} · 待真机试测`
                  : `${activeProject?.name ?? 'Agent PM'} · 总览看板`;

  return (
    <div
      data-testid="app-shell"
      data-workbench={workbench}
      className="min-h-[100dvh] h-[100dvh] flex bg-[#0b0e14] text-slate-100 overflow-hidden"
    >
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          data-testid="mobile-drawer-backdrop"
          className="fixed inset-0 z-30 bg-black/65 backdrop-blur-[1px] md:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Left Sidebar — Dedicated Brand & Navigation per Active Workbench */}
      <aside
        data-testid="app-sidebar"
        className={`fixed inset-y-0 left-0 z-40 w-[280px] max-w-[85vw] md:w-60 shrink-0 bg-[#11161f] border-r flex flex-col transition-transform duration-200 md:static md:translate-x-0 ${
          isTestHub ? 'border-violet-500/30' : 'border-[#232c3d]'
        } ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        {/* Dedicated Brand Identity */}
        <div
          data-testid="sidebar-brand"
          className={`px-4 py-3 md:py-3.5 border-b flex items-center justify-between gap-2 ${
            isTestHub ? 'border-violet-500/25 bg-violet-500/[0.04]' : 'border-[#232c3d]'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${
                isTestHub
                  ? 'bg-violet-500/15 border-violet-400/45'
                  : 'bg-[#161c28] border-[#2d394f]'
              }`}
            >
              {isTestHub ? (
                <FlaskConical className="w-4 h-4 text-violet-300" />
              ) : (
                <Terminal className="w-4 h-4 text-sky-400" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-semibold text-slate-100 leading-tight truncate">
                  Agent PM
                </span>
                {isTestHub && (
                  <span className="font-mono text-[9px] font-bold uppercase px-1.5 py-0.2 rounded bg-violet-500/20 border border-violet-400/40 text-violet-200 shrink-0">
                    QA
                  </span>
                )}
              </div>
              <div
                data-testid="sidebar-brand-subtitle"
                className={`text-[10px] truncate ${
                  isTestHub ? 'text-violet-300 font-medium' : 'text-sky-400/85 font-medium'
                }`}
              >
                {isTestHub ? 'AgentPM · 测试中心' : 'AgentPM · 产品研发台'}
              </div>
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

        {/* Shared Project Switcher */}
        <div className="p-3 border-b border-[#232c3d] space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              当前项目
            </span>
            {isAdmin && !isTestHub && (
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
              onChange={(e) => handleProjectChange(e.target.value)}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-medium text-slate-100 focus:outline-none focus:border-sky-500/70"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.key_prefix})
                </option>
              ))}
            </select>
          ) : isAdmin && !isTestHub ? (
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                setShowCreateProject(true);
              }}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 rounded-lg border border-dashed border-[#2d394f] text-xs text-slate-400 hover:text-sky-300 hover:border-sky-500/50 cursor-pointer"
            >
              + 创建首个项目
            </button>
          ) : (
            <div className="px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-[11px] text-slate-500">
              暂无授权项目
            </div>
          )}
        </div>

        {/* Product-only Submit Issue CTA (NEVER shown in Test Hub) */}
        {!isTestHub && activeProject && (
          <div className="px-3 pt-3">
            <button
              type="button"
              data-testid="sidebar-submit-issue-btn"
              onClick={() => {
                setMobileMenuOpen(false);
                setEditingSubmission(null);
                setShowSubmitIssue(true);
              }}
              className="w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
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

        {/* Workbench-Isolated Navigation */}
        {isTestHub ? (
          <nav
            data-testid="testhub-sidebar-nav"
            aria-label="测试中心导航"
            className="flex-1 p-3 space-y-1 overflow-y-auto"
          >
            <div className="pb-1 px-2 text-[10px] font-semibold uppercase tracking-wider text-violet-400/80">
              发版测试与放行
            </div>

            <button
              type="button"
              data-testid="nav-testhub-runs-btn"
              aria-current={testHubSection === 'runs' ? 'page' : undefined}
              onClick={() => navigateTestHubSection('runs')}
              className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                testHubSection === 'runs'
                  ? 'bg-violet-500/18 text-violet-100 border border-violet-400/45'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
              }`}
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap">
                <FlaskConical className="w-4 h-4 text-violet-400 shrink-0" />
                发版测试大盘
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
              data-testid="nav-testhub-human-queue-btn"
              aria-current={testHubSection === 'human_queue' ? 'page' : undefined}
              onClick={() => navigateTestHubSection('human_queue')}
              className={`w-full min-h-[44px] md:min-h-0 flex flex-col gap-1 px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                testHubSection === 'human_queue'
                  ? 'bg-amber-500/18 text-amber-100 border border-amber-400/50'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
              }`}
            >
              <span className="w-full flex items-center justify-between">
                <span className="inline-flex items-center gap-2 whitespace-nowrap">
                  <Hand className="w-4 h-4 text-amber-400 shrink-0" />
                  待人工配合
                </span>
                {waitingHumanCount > 0 && (
                  <span
                    data-testid="nav-testhub-human-queue-badge"
                    className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-400 text-slate-950 tabular-nums"
                  >
                    {waitingHumanCount}
                  </span>
                )}
              </span>
              {waitingHumanCount > 0 && (
                <span
                  data-testid="nav-testhub-human-queue-breakdown"
                  className="w-full flex flex-wrap items-center gap-1 pl-6 text-[10px] font-mono"
                >
                  {humanAwaitingStartCount > 0 && (
                    <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-200 tabular-nums">
                      待开始 {humanAwaitingStartCount}
                    </span>
                  )}
                  {humanStartingCount > 0 && (
                    <span className="px-1.5 py-0.2 rounded bg-sky-500/20 text-sky-200 tabular-nums">
                      发起中 {humanStartingCount}
                    </span>
                  )}
                  {humanReadyCount > 0 && (
                    <span className="px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-200 tabular-nums">
                      待操作 {humanReadyCount}
                    </span>
                  )}
                </span>
              )}
            </button>

            <button
              type="button"
              data-testid="nav-testhub-suites-btn"
              aria-current={testHubSection === 'suites' ? 'page' : undefined}
              onClick={() => navigateTestHubSection('suites')}
              className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                testHubSection === 'suites'
                  ? 'bg-violet-500/18 text-violet-100 border border-violet-400/45'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
              }`}
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap">
                <Layers className="w-4 h-4 text-teal-400 shrink-0" />
                用例库与渠道变体
              </span>
            </button>
          </nav>
        ) : (
          <nav
            data-testid="product-sidebar-nav"
            aria-label="产品研发台导航"
            className="flex-1 p-3 space-y-1 overflow-y-auto"
          >
            <button
              type="button"
              data-testid="nav-cockpit-btn"
              aria-current={!routeTaskKey && productNav === 'cockpit' ? 'page' : undefined}
              onClick={() => navigateProductNav('cockpit')}
              className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                !routeTaskKey && productNav === 'cockpit'
                  ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
              }`}
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap">
                <LayoutDashboard className="w-4 h-4 text-sky-400 shrink-0" />
                总览看板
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
              data-testid="nav-pipelines-btn"
              aria-current={!routeTaskKey && productNav === 'pipelines' ? 'page' : undefined}
              onClick={() => navigateProductNav('pipelines')}
              className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                !routeTaskKey && productNav === 'pipelines'
                  ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
              }`}
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap">
                <Workflow className="w-4 h-4 text-cyan-400 shrink-0" />
                流程记忆池
              </span>
              {actionablePipelinesCount > 0 ? (
                <span
                  data-testid="nav-pipelines-alert-badge"
                  className={`font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded-full tabular-nums ${
                    stalledPipelinesCount > 0
                      ? 'bg-amber-500/25 text-amber-200 border border-amber-400/50'
                      : 'bg-red-500/25 text-red-200 border border-red-400/50'
                  }`}
                >
                  {actionablePipelinesCount}
                </span>
              ) : activePipelinesCount > 0 ? (
                <span
                  data-testid="nav-pipelines-active-badge"
                  className="inline-flex items-center gap-1 font-mono text-[10px] px-1.5 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/35 tabular-nums"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse-soft" />
                  {activePipelinesCount}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              data-testid="nav-device-test-btn"
              aria-current={!routeTaskKey && productNav === 'device_test' ? 'page' : undefined}
              onClick={() => navigateProductNav('device_test')}
              className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                !routeTaskKey && productNav === 'device_test'
                  ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
              }`}
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap">
                <CheckSquare className="w-4 h-4 text-amber-400 shrink-0" />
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
              data-testid="nav-submissions-btn"
              aria-current={!routeTaskKey && productNav === 'submissions' ? 'page' : undefined}
              onClick={() => navigateProductNav('submissions')}
              className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                !routeTaskKey && productNav === 'submissions'
                  ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
              }`}
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap">
                <Inbox className="w-4 h-4 text-amber-400 shrink-0" />
                问题收件箱
              </span>
              {pendingSubmissionsCount > 0 && (
                <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 tabular-nums">
                  {pendingSubmissionsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              data-testid="nav-context-btn"
              aria-current={!routeTaskKey && productNav === 'context' ? 'page' : undefined}
              onClick={() => navigateProductNav('context')}
              className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                !routeTaskKey && productNav === 'context'
                  ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
              }`}
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap">
                <BookOpen className="w-4 h-4 text-indigo-400 shrink-0" />
                项目知识库
              </span>
              {pendingKnowledgeProposalsCount > 0 && (
                <span
                  data-testid="nav-context-proposals-badge"
                  className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-indigo-500/25 text-indigo-200 border border-indigo-400/45 tabular-nums"
                >
                  {pendingKnowledgeProposalsCount}
                </span>
              )}
            </button>

            {isAdmin && (
              <>
                <div className="pt-2 pb-1 px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-600">
                  系统管理
                </div>
                <button
                  type="button"
                  data-testid="nav-users-btn"
                  aria-current={!routeTaskKey && productNav === 'users' ? 'page' : undefined}
                  onClick={() => navigateProductNav('users')}
                  className={`w-full min-h-[44px] md:min-h-0 flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                    !routeTaskKey && productNav === 'users'
                      ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
                  }`}
                >
                  <Users className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="whitespace-nowrap">成员管理</span>
                </button>

                <button
                  type="button"
                  data-testid="nav-tokens-btn"
                  aria-current={!routeTaskKey && productNav === 'tokens' ? 'page' : undefined}
                  onClick={() => navigateProductNav('tokens')}
                  className={`w-full min-h-[44px] md:min-h-0 flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                    !routeTaskKey && productNav === 'tokens'
                      ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
                  }`}
                >
                  <KeyRound className="w-4 h-4 text-cyan-400 shrink-0" />
                  <span className="whitespace-nowrap">Token 管理</span>
                </button>
              </>
            )}
          </nav>
        )}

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
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-sky-300 hover:bg-sky-500/10 cursor-pointer"
                title="修改密码"
                aria-label="修改密码"
              >
                <Lock className="w-4 h-4 md:w-3.5 md:h-3.5" />
              </button>
              <button
                type="button"
                data-testid="sidebar-logout-btn"
                onClick={handleLogout}
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-red-300 hover:bg-red-500/10 cursor-pointer"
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
        {/* Mobile Compact Top Bar (< md) — Row 1: Menu/Project/Action, Row 2: >=44px Segmented Workbench Switcher */}
        <header
          data-testid="mobile-top-bar"
          className={`md:hidden shrink-0 px-2.5 py-2 bg-[#0e131b] border-b space-y-2 ${
            isTestHub ? 'border-violet-500/30' : 'border-[#232c3d]'
          }`}
        >
          <div className="flex items-center justify-between gap-2 min-w-0">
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
              {projects.length > 0 && (isTestHub || (productNav !== 'users' && productNav !== 'tokens')) ? (
                <select
                  data-testid="mobile-project-switcher"
                  aria-label="切换项目"
                  value={activeProjectId ?? ''}
                  onChange={(e) => handleProjectChange(e.target.value)}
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
                    {!isTestHub && productNav === 'users'
                      ? '成员管理'
                      : !isTestHub && productNav === 'tokens'
                        ? 'Token 管理'
                        : isTestHub
                          ? 'AgentPM · 测试中心'
                          : 'AgentPM · 产品研发台'}
                  </span>
                </div>
              )}
            </div>

            {!isTestHub && activeProject && productNav !== 'users' && productNav !== 'tokens' ? (
              <button
                type="button"
                data-testid="mobile-header-submit-issue-btn"
                onClick={() => {
                  setEditingSubmission(null);
                  setShowSubmitIssue(true);
                }}
                className="inline-flex items-center justify-center gap-1 min-h-[44px] px-3 rounded-xl bg-sky-500 hover:bg-sky-400 active:bg-sky-300 text-slate-950 text-xs font-semibold cursor-pointer shrink-0 whitespace-nowrap"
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
                <UserCircle2 className={`w-5 h-5 ${isTestHub ? 'text-violet-400' : 'text-sky-400'}`} />
              </button>
            )}
          </div>

          {/* Mobile Single-Hand Workbench Switcher (>=44px touch height, instant duration-0 single-active) */}
          <div
            role="group"
            aria-label="工作台切换"
            data-testid="mobile-workbench-switcher"
            className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#0b0e14] border border-[#232c3d]"
          >
            <button
              type="button"
              data-testid="mobile-switcher-product"
              aria-pressed={!isTestHub}
              onClick={() => switchWorkbench('product')}
              className={`min-h-[44px] px-2.5 rounded-lg border text-xs font-semibold duration-0 cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                !isTestHub
                  ? 'bg-sky-500/20 border-sky-400/60 text-sky-100'
                  : 'bg-transparent border-transparent text-slate-400'
              }`}
            >
              <Terminal className="w-3.5 h-3.5 shrink-0" />
              <span>产品研发台</span>
            </button>

            <button
              type="button"
              data-testid="mobile-switcher-testhub"
              aria-pressed={isTestHub}
              onClick={() => switchWorkbench('test_hub')}
              className={`min-h-[44px] px-2.5 rounded-lg border text-xs font-semibold duration-0 cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                isTestHub
                  ? 'bg-violet-500/22 border-violet-400/65 text-violet-100'
                  : 'bg-transparent border-transparent text-slate-400'
              }`}
            >
              <FlaskConical className="w-3.5 h-3.5 shrink-0" />
              <span>测试中心</span>
              {waitingHumanCount > 0 && (
                <span
                  data-testid="mobile-switcher-human-badge"
                  className="font-mono text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-amber-400 text-slate-950 tabular-nums leading-tight"
                >
                  {waitingHumanCount}
                </span>
              )}
            </button>
          </div>
        </header>

        {/* Desktop Top Bar (>= md) with Clean Top-Corner Workbench Switcher */}
        <header
          data-testid="desktop-top-bar"
          className={`hidden md:flex h-14 shrink-0 px-6 bg-[#0e131b] border-b items-center justify-between gap-4 ${
            isTestHub ? 'border-violet-500/30' : 'border-[#232c3d]'
          }`}
        >
          <div className="min-w-0 flex items-center gap-3">
            {isTestHub && (
              <span
                data-testid="desktop-qa-accent-badge"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-500/18 border border-violet-400/45 text-[11px] font-semibold text-violet-200 shrink-0 whitespace-nowrap"
              >
                <FlaskConical className="w-3 h-3 text-violet-300" />
                测试中心
              </span>
            )}
            <h1 className="text-sm font-semibold text-slate-100 truncate">
              {desktopHeaderTitle}
            </h1>
            {activeProject && (isTestHub || (productNav !== 'tokens' && productNav !== 'users')) && (
              <span className="inline-flex font-mono text-[11px] px-2 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-slate-400 shrink-0">
                {activeProject.key_prefix}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {/* Product-only quick Submit Issue CTA */}
            {!isTestHub && activeProject && productNav !== 'users' && productNav !== 'tokens' && (
              <button
                type="button"
                data-testid="header-submit-issue-btn"
                onClick={() => {
                  setEditingSubmission(null);
                  setShowSubmitIssue(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5 text-sky-400" />
                提交问题
              </button>
            )}

            {/* Desktop Top-Corner Segmented Workbench Switcher (Instant duration-0 Single-Active) */}
            <div
              role="group"
              aria-label="工作台切换"
              data-testid="desktop-workbench-switcher"
              className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#0b0e14] border border-[#232c3d]"
            >
              <button
                type="button"
                data-testid="workbench-switcher-product"
                aria-pressed={!isTestHub}
                onClick={() => switchWorkbench('product')}
                className={`px-3 py-1.5 rounded-lg border text-xs font-semibold duration-0 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
                  !isTestHub
                    ? 'bg-sky-500/20 border-sky-400/60 text-sky-100'
                    : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Terminal className="w-3.5 h-3.5 shrink-0" />
                <span>产品研发台</span>
              </button>

              <button
                type="button"
                data-testid="workbench-switcher-testhub"
                aria-pressed={isTestHub}
                onClick={() => switchWorkbench('test_hub')}
                className={`px-3 py-1.5 rounded-lg border text-xs font-semibold duration-0 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
                  isTestHub
                    ? 'bg-violet-500/22 border-violet-400/65 text-violet-100'
                    : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <FlaskConical className="w-3.5 h-3.5 shrink-0" />
                <span>测试中心</span>
                {waitingHumanCount > 0 && (
                  <span
                    data-testid="workbench-switcher-human-badge"
                    title={`当前项目有 ${waitingHumanCount} 项待人工配合的测试步骤`}
                    className="font-mono text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-amber-400 text-slate-950 tabular-nums leading-tight"
                  >
                    {waitingHumanCount}
                  </span>
                )}
              </button>
            </div>
          </div>
        </header>

        {/* Scrollable Workspace */}
        <div
          ref={workspaceScrollRef}
          className="flex-1 overflow-y-auto overflow-x-hidden p-3 sm:p-5 md:p-6"
        >
          <div className="max-w-[1440px] mx-auto min-w-0">
            <AndonBanner
              andon={andonStatus}
              project={activeProject}
              isAdmin={isAdmin}
              workbench={workbench}
              onStatusChanged={(next) => {
                setAndonStatus(next);
                if (activeProjectId) void loadProjectData(activeProjectId, true);
              }}
            />
            {isTestHub ? (
              loadingProjects && projects.length === 0 ? (
                <div className="py-24 flex items-center justify-center text-slate-400 text-xs gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-violet-400" />
                  加载项目列表...
                </div>
              ) : !activeProject ? (
                <div className="py-24 flex flex-col items-center justify-center text-center">
                  <div className="w-14 h-14 rounded-2xl bg-[#11161f] border border-violet-500/30 flex items-center justify-center mb-4">
                    <FlaskConical className="w-7 h-7 text-violet-400" />
                  </div>
                  <h2 className="text-base font-semibold text-slate-100">
                    {isAdmin ? '还没有任何项目' : '暂无可见项目'}
                  </h2>
                  <p className="text-xs text-slate-400 mt-1.5 max-w-sm leading-relaxed">
                    {isAdmin
                      ? '请先切回产品研发台创建首个项目，再进入测试中心配置发版测试套件。'
                      : '当前账号尚未分配可访问的项目，请联系管理员在成员管理中配置可见项目范围。'}
                  </p>
                  <button
                    type="button"
                    onClick={() => switchWorkbench('product')}
                    className="mt-5 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
                  >
                    返回产品研发台
                  </button>
                </div>
              ) : (
                <TestHubView
                  project={activeProject}
                  tasks={activeTasks}
                  isAdmin={isAdmin}
                  activeSection={testHubSection}
                  activeTestTaskId={routeTestTaskId}
                  activeSuiteId={routeSuiteId}
                  waitingHumanExecutions={waitingHumanExecutions}
                  initialExecutionId={focusTestExecutionId}
                  onClearInitialFocus={handleClearInitialFocus}
                  onNavigateSection={navigateTestHubSection}
                  onOpenRun={navigateToTestRun}
                  onCloseRun={handleCloseTestRun}
                  onSelectSuite={navigateToTestSuite}
                  onSelectTask={navigateToTask}
                  onProjectResolved={handleProjectResolved}
                  onDataMutated={handleTestHubDataMutated}
                  onHumanCountsSynced={handleHumanCountsSynced}
                />
              )
            ) : routeTaskKey ? (
              <TaskDetailPage
                taskKey={routeTaskKey}
                project={activeProject}
                isAdmin={isAdmin}
                onBackToList={handleBackFromTaskDetail}
                onSelectTask={navigateToTask}
                onSelectSubmission={handleSelectSubmissionFromTask}
                onSelectTestExecution={navigateToTestRun}
                onProjectResolved={handleProjectResolved}
                onTaskChanged={handleTaskChanged}
              />
            ) : productNav === 'users' && isAdmin ? (
              <UsersView projects={projects} currentUserId={currentUserId} />
            ) : productNav === 'tokens' && isAdmin ? (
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
                    : '当前账号尚未分配可访问的项目，请联系管理员在成员管理中配置可见项目范围。'}
                </p>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setShowCreateProject(true)}
                    className="mt-5 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    创建首个项目
                  </button>
                )}
              </div>
            ) : productNav === 'pipelines' ? (
              <WorkflowPipelinesView
                project={activeProject}
                isAdmin={isAdmin}
                pipelineCounts={activeSnapshot?.pipeline_counts ?? null}
                onSelectTask={navigateToTask}
                onSelectTestRun={navigateToTestRun}
                onDataMutated={() => {
                  if (activeProjectId) void loadProjectData(activeProjectId, true);
                }}
              />
            ) : productNav === 'submissions' ? (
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
                onSubmissionsChanged={handleTaskChanged}
                onClearInitialSubmission={handleClearInitialSubmission}
              />
            ) : productNav === 'context' ? (
              <ProjectContextView
                project={activeProject}
                isAdmin={isAdmin}
                pendingKnowledgeProposalsCount={pendingKnowledgeProposalsCount}
                onSelectTask={navigateToTask}
                onProjectUpdated={handleProjectUpdated}
                onProjectDeleted={handleProjectDeleted}
                onKnowledgeMutated={handleKnowledgeMutated}
              />
            ) : (
              <CockpitView
                snapshot={activeSnapshot}
                tasks={activeTasks}
                loading={loadingData}
                isAdmin={isAdmin}
                currentUserId={currentUserId}
                activeTab={queueTab}
                onTabChange={(tab) => {
                  setQueueTab(tab);
                  if (tab === 'awaiting_device_test' && productNav === 'cockpit') {
                    // keep nav synced smoothly
                  } else if (tab !== 'awaiting_device_test' && productNav === 'device_test') {
                    setProductNav('cockpit');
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
                onOpenSubmissions={() => navigateProductNav('submissions')}
              />
            )}
          </div>
        </div>

        {/* Mobile Bottom Navigation Bar (< md) — Dynamically Matches ONLY the Active Workbench */}
        <nav
          data-testid="mobile-bottom-nav"
          aria-label={isTestHub ? '测试中心移动端导航' : '产品研发台移动端导航'}
          className={`md:hidden shrink-0 z-20 bg-[#0e131b]/95 backdrop-blur-md border-t pb-[env(safe-area-inset-bottom)] ${
            isTestHub ? 'border-violet-500/30' : 'border-[#232c3d]'
          }`}
        >
          {isTestHub ? (
            <div data-testid="mobile-bottom-nav-testhub" className="grid grid-cols-3 px-1.5 py-1 gap-1">
              <button
                type="button"
                data-testid="mobile-nav-testhub-runs"
                aria-current={testHubSection === 'runs' ? 'page' : undefined}
                onClick={() => navigateTestHubSection('runs')}
                className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                  testHubSection === 'runs'
                    ? 'text-violet-200 bg-violet-500/18'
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
                <span>发版大盘</span>
              </button>

              <button
                type="button"
                data-testid="mobile-nav-testhub-human-queue"
                aria-current={testHubSection === 'human_queue' ? 'page' : undefined}
                onClick={() => navigateTestHubSection('human_queue')}
                className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                  testHubSection === 'human_queue'
                    ? 'text-amber-200 bg-amber-500/18'
                    : 'text-slate-400 active:bg-[#161c28]'
                }`}
              >
                <span className="relative">
                  <Hand className="w-5 h-5" />
                  {waitingHumanCount > 0 && (
                    <span
                      data-testid="mobile-nav-testhub-human-queue-badge"
                      className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-amber-400 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center"
                    >
                      {waitingHumanCount}
                    </span>
                  )}
                </span>
                <span>人工配合</span>
              </button>

              <button
                type="button"
                data-testid="mobile-nav-testhub-suites"
                aria-current={testHubSection === 'suites' ? 'page' : undefined}
                onClick={() => navigateTestHubSection('suites')}
                className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                  testHubSection === 'suites'
                    ? 'text-teal-200 bg-teal-500/18'
                    : 'text-slate-400 active:bg-[#161c28]'
                }`}
              >
                <Layers className="w-5 h-5" />
                <span>用例变体</span>
              </button>
            </div>
          ) : (
            <div data-testid="mobile-bottom-nav-product" className="grid grid-cols-4 px-1.5 py-1 gap-1">
              <button
                type="button"
                data-testid="mobile-nav-cockpit"
                aria-current={!routeTaskKey && productNav === 'cockpit' ? 'page' : undefined}
                onClick={() => navigateProductNav('cockpit')}
                className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                  !routeTaskKey && productNav === 'cockpit'
                    ? 'text-sky-200 bg-sky-500/15'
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
                <span>总览</span>
              </button>

              <button
                type="button"
                data-testid="mobile-nav-submissions"
                aria-current={!routeTaskKey && productNav === 'submissions' ? 'page' : undefined}
                onClick={() => navigateProductNav('submissions')}
                className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                  !routeTaskKey && productNav === 'submissions'
                    ? 'text-amber-200 bg-amber-500/15'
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
                aria-current={!routeTaskKey && productNav === 'device_test' ? 'page' : undefined}
                onClick={() => navigateProductNav('device_test')}
                className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                  !routeTaskKey && productNav === 'device_test'
                    ? 'text-amber-200 bg-amber-500/15'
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
                className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                  mobileMenuOpen ||
                  productNav === 'context' ||
                  productNav === 'users' ||
                  productNav === 'tokens'
                    ? 'text-sky-200 bg-sky-500/15'
                    : 'text-slate-400 active:bg-[#161c28]'
                }`}
              >
                <span className="relative">
                  <MoreHorizontal className="w-5 h-5" />
                  {pendingKnowledgeProposalsCount > 0 && (
                    <span
                      data-testid="mobile-nav-more-proposals-badge"
                      className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-indigo-400 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center"
                    >
                      {pendingKnowledgeProposalsCount}
                    </span>
                  )}
                </span>
                <span>{isAdmin ? '更多' : '我的'}</span>
              </button>
            </div>
          )}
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
            navigateProductNav('cockpit');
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
            navigateProductNav('submissions');
            setFocusSubmissionId(saved.id);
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
