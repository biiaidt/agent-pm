import { useState, useEffect, useCallback, useRef } from 'react';
import {
  LayoutDashboard,
  BarChart3,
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
  UserCircle2,
  Hand,
  Layers,
  MessageSquareText,
  Workflow,
  ChevronDown,
  ChevronRight,
  Settings,
  Sparkles,
  Webhook,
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
  computeMobileBottomTestHubBadge,
  computeTestHubHumanBadgePlacement,
  getInitialExpandedGroups,
  getProductNavFromRoute,
  reconcileExpandedGroupsOnLeaf,
  resolveActiveNavLeaf,
  resolveParentGroupForLeaf,
  toggleExpandedGroup,
  type NavExpandedState,
  type NavGroupId,
  type ProductSubNavLeafId,
} from './navigation';
import {
  buildConversationsHref,
  buildGlobalSkillsHref,
  buildProductHref,
  buildProductSectionHref,
  buildTaskHref,
  buildTestHubHref,
  buildTestRunHref,
  buildTestSuiteHref,
  parseAppRoute,
  type ParsedAppRoute,
  type ProductNavView,
  type TestHubSection,
  type WorkbenchId,
} from './routing';
import { isTypingTarget } from './utils';
import { LoginView } from './components/LoginView';
import { CreateProjectModal } from './components/CreateProjectModal';
import { SubmitIssueModal } from './components/SubmitIssueModal';
import { SubmissionsView } from './components/SubmissionsView';
import { AnalyticsView } from './components/AnalyticsView';
import { CockpitView, type QueueTab } from './components/CockpitView';
import { TestHubView } from './components/TestHubView';
import { TaskDetailPage } from './components/TaskDetailPage';
import { ProjectConfigSection } from './components/ProjectConfigSection';
import { ProjectContextView } from './components/ProjectContextView';
import { TokensMcpView } from './components/TokensMcpView';
import { UsersView } from './components/UsersView';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { AndonBanner } from './components/AndonBanner';
import { WorkflowPipelinesView } from './components/WorkflowPipelinesView';
import { WebhookSettingsView } from './components/WebhookSettingsView';
import { GlobalSkillsView } from './components/GlobalSkillsView';
import { ConversationsView } from './components/ConversationsView';
import { canWriteConversationTopics } from './conversationsClient';

const STORAGE_PROJECT_KEY = 'agent_pm_active_project';

function readSkillSlugFromSearch(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const slug = new URLSearchParams(window.location.search).get('slug')?.trim();
    return slug && slug.length > 0 ? slug : null;
  } catch {
    return null;
  }
}

function readTopicIdFromSearch(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const topicId = new URLSearchParams(window.location.search).get('topic')?.trim();
    return topicId && topicId.length > 0 ? topicId : null;
  } catch {
    return null;
  }
}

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
  const initialProductNav = getProductNavFromRoute(initialRoute);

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

  // Unified 4-module navigation state (APM-36)
  const [workbench, setWorkbench] = useState<WorkbenchId>(initialRoute.workbench);
  const [productNav, setProductNav] = useState<ProductNavView>(initialProductNav);
  const [queueTab, setQueueTab] = useState<QueueTab>(
    initialProductNav === 'device_test' ? 'awaiting_device_test' : 'all',
  );
  const [expandedGroups, setExpandedGroups] = useState<NavExpandedState>(() =>
    getInitialExpandedGroups(initialRoute),
  );
  const lastProductSubLeafRef = useRef<ProductSubNavLeafId>(
    initialProductNav === 'device_test' ||
      initialProductNav === 'submissions' ||
      initialProductNav === 'analytics'
      ? initialProductNav
      : 'cockpit',
  );
  const [analyticsSearch, setAnalyticsSearch] = useState<string>(() =>
    typeof window !== 'undefined' &&
    initialRoute.workbench === 'product' &&
    initialRoute.view === 'analytics'
      ? window.location.search
      : '',
  );
  const lastAnalyticsUrlRef = useRef<string>(
    typeof window !== 'undefined' &&
      initialRoute.workbench === 'product' &&
      initialRoute.view === 'analytics'
      ? `${window.location.pathname}${window.location.search}`
      : '/analytics',
  );

  const [routeTaskKey, setRouteTaskKey] = useState<string | null>(
    initialRoute.workbench === 'product' && initialRoute.view === 'task_detail'
      ? initialRoute.taskKey
      : null,
  );
  const [routeSkillSlug, setRouteSkillSlug] = useState<string | null>(
    initialRoute.workbench === 'product' && initialRoute.view === 'global_skills'
      ? (initialRoute.skillSlug ?? readSkillSlugFromSearch())
      : null,
  );
  const [routeConversationTopicId, setRouteConversationTopicId] = useState<string | null>(
    initialRoute.workbench === 'product' && initialRoute.view === 'conversations'
      ? (initialRoute.topicId ?? readTopicIdFromSearch())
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
  const mobileUserMenuRef = useRef<HTMLDivElement | null>(null);
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [showSubmitIssue, setShowSubmitIssue] = useState(false);
  const [editingSubmission, setEditingSubmission] = useState<SubmissionDTO | null>(null);
  const [submissionsRefreshSignal, setSubmissionsRefreshSignal] = useState(0);
  const [focusSubmissionId, setFocusSubmissionId] = useState<string | null>(null);
  const [focusTestExecutionId, setFocusTestExecutionId] = useState<string | null>(null);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const isAdmin = userRole === 'admin';
  const canManageWebhooks = userRole === 'admin' || userRole === 'orchestrator';
  const canManageGlobalSkills = userRole === 'admin' || userRole === 'orchestrator';
  const canWriteConversations = canWriteConversationTopics(userRole);
  const isTestHub = workbench === 'test_hub';

  const activeNavLeaf = resolveActiveNavLeaf({
    workbench,
    productNav,
    routeTaskKey,
    testHubSection,
  });
  const activeParentGroup = resolveParentGroupForLeaf(activeNavLeaf);

  const pushPath = useCallback((nextPath: string, state: Record<string, unknown> = {}) => {
    if (
      typeof window !== 'undefined' &&
      `${window.location.pathname}${window.location.search}` !== nextPath
    ) {
      window.history.pushState(state, '', nextPath);
    }
  }, []);

  const replacePath = useCallback((nextPath: string, state: Record<string, unknown> = {}) => {
    if (
      typeof window !== 'undefined' &&
      `${window.location.pathname}${window.location.search}` !== nextPath
    ) {
      window.history.replaceState(state, '', nextPath);
    }
  }, []);

  const applyParsedRoute = useCallback(
    (parsed: ParsedAppRoute) => {
      setWorkbench(parsed.workbench);
      setUserMenuOpen(false);
      if (parsed.workbench === 'product') {
        setRouteTestTaskId(null);
        setRouteSuiteId(null);
        setFocusTestExecutionId(null);
        if (parsed.view === 'task_detail') {
          setRouteTaskKey(parsed.taskKey);
          setRouteSkillSlug(null);
          setRouteConversationTopicId(null);
          if (parsed.projectId) {
            setActiveProjectId(parsed.projectId);
          }
          setExpandedGroups((prev) => reconcileExpandedGroupsOnLeaf(prev, 'cockpit'));
        } else {
          const nextNav = getProductNavFromRoute(parsed);
          const guardedNav =
            (!isAdmin && (nextNav === 'users' || nextNav === 'tokens')) ||
            (!canManageWebhooks && nextNav === 'webhooks')
              ? 'cockpit'
              : nextNav;
          setRouteTaskKey(null);
          setRouteSkillSlug(
            parsed.view === 'global_skills'
              ? (parsed.skillSlug ?? readSkillSlugFromSearch())
              : null,
          );
          setRouteConversationTopicId(
            parsed.view === 'conversations'
              ? (parsed.topicId ?? readTopicIdFromSearch())
              : null,
          );
          setProductNav(guardedNav);
          if (guardedNav === 'device_test') {
            setQueueTab('awaiting_device_test');
          } else if (guardedNav === 'cockpit') {
            setQueueTab((prev) => (prev === 'awaiting_device_test' ? 'all' : prev));
          }
          if (
            guardedNav === 'cockpit' ||
            guardedNav === 'device_test' ||
            guardedNav === 'submissions' ||
            guardedNav === 'analytics'
          ) {
            lastProductSubLeafRef.current = guardedNav;
          }
          if (guardedNav === 'analytics' && typeof window !== 'undefined') {
            setAnalyticsSearch(window.location.search);
            lastAnalyticsUrlRef.current = `${window.location.pathname}${window.location.search}`;
          }
          const nextLeaf = resolveActiveNavLeaf({
            workbench: 'product',
            productNav: guardedNav,
            routeTaskKey: null,
            testHubSection,
          });
          setExpandedGroups((prev) => reconcileExpandedGroupsOnLeaf(prev, nextLeaf));
          if (guardedNav !== nextNav) {
            replacePath(buildProductHref(), { workbench: 'product', nav: 'cockpit' });
          }
        }
      } else {
        setRouteTaskKey(null);
        setRouteSkillSlug(null);
        setRouteConversationTopicId(null);
        setTestHubSection(parsed.section);
        setRouteTestTaskId(parsed.section === 'runs' ? (parsed.testTaskId ?? null) : null);
        setRouteSuiteId(parsed.section === 'suites' ? (parsed.suiteId ?? null) : null);
        const nextLeaf = resolveActiveNavLeaf({
          workbench: 'test_hub',
          productNav,
          routeTaskKey: null,
          testHubSection: parsed.section,
        });
        setExpandedGroups((prev) => reconcileExpandedGroupsOnLeaf(prev, nextLeaf));
      }
    },
    [canManageWebhooks, isAdmin, productNav, replacePath, testHubSection],
  );

  // Sync browser Back / Forward (popstate) across all 4 modules & deep links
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

  // Close compact top-right user menu on outside click or Escape
  useEffect(() => {
    if (!userMenuOpen) return;
    function handlePointerDown(e: MouseEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (mobileUserMenuRef.current?.contains(target)) return;
      setUserMenuOpen(false);
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setUserMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [userMenuOpen]);

  // Enforce RBAC guard when non-admin lands directly on /users, /tokens, or /webhooks
  useEffect(() => {
    if (authState !== 'authenticated') return;
    if (
      !isTestHub &&
      ((!isAdmin && (productNav === 'users' || productNav === 'tokens')) ||
        (!canManageWebhooks && productNav === 'webhooks'))
    ) {
      setProductNav('cockpit');
      lastProductSubLeafRef.current = 'cockpit';
      replacePath(buildProductHref(), { workbench: 'product', nav: 'cockpit' });
    }
  }, [authState, canManageWebhooks, isAdmin, isTestHub, productNav, replacePath]);

  // Update browser tab title based on active module/view
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (isTestHub) {
      document.title = routeTestTaskId
        ? `${routeTestTaskId} · Agent PM 测试中心`
        : 'Agent PM · 测试中心';
    } else if (routeTaskKey) {
      document.title = `${routeTaskKey} · Agent PM 产品研发台`;
    } else if (productNav === 'context') {
      document.title = 'Agent PM · 项目知识库';
    } else if (productNav === 'conversations') {
      document.title = 'Agent PM · 对话留存';
    } else if (productNav === 'pipelines') {
      document.title = 'Agent PM · 流程记忆池';
    } else if (productNav === 'project_config') {
      document.title = 'Agent PM · 项目配置';
    } else if (productNav === 'global_skills') {
      document.title = 'Agent PM · 全局 Skill';
    } else if (productNav === 'users') {
      document.title = 'Agent PM · 成员管理';
    } else if (productNav === 'tokens') {
      document.title = 'Agent PM · 接入与 Token';
    } else if (productNav === 'webhooks') {
      document.title = 'Agent PM · Webhook 设置';
    } else if (productNav === 'analytics') {
      document.title = 'Agent PM · 效能复盘';
    } else {
      document.title = 'Agent PM · 产品研发台';
    }
  }, [isTestHub, productNav, routeTaskKey, routeTestTaskId]);

  const handleToggleGroup = useCallback((group: NavGroupId) => {
    setExpandedGroups((prev) => toggleExpandedGroup(prev, group));
  }, []);

  const navigateProductNav = useCallback(
    (next: ProductNavView) => {
      const target =
        (!isAdmin && (next === 'users' || next === 'tokens')) ||
        (!canManageWebhooks && next === 'webhooks')
          ? 'cockpit'
          : next;
      setWorkbench('product');
      setRouteTaskKey(null);
      setRouteSkillSlug(null);
      setRouteConversationTopicId(null);
      setRouteTestTaskId(null);
      setRouteSuiteId(null);
      setProductNav(target);
      setMobileMenuOpen(false);
      setUserMenuOpen(false);
      if (target === 'device_test') {
        setQueueTab('awaiting_device_test');
      } else if (target === 'cockpit' && queueTab === 'awaiting_device_test') {
        setQueueTab('all');
      }
      if (
        target === 'cockpit' ||
        target === 'device_test' ||
        target === 'submissions' ||
        target === 'analytics'
      ) {
        lastProductSubLeafRef.current = target;
      }
      const nextLeaf = resolveActiveNavLeaf({
        workbench: 'product',
        productNav: target,
        routeTaskKey: null,
        testHubSection,
      });
      setExpandedGroups((prev) => reconcileExpandedGroupsOnLeaf(prev, nextLeaf));
      if (target === 'analytics') {
        const nextUrl = buildProductSectionHref('analytics');
        setAnalyticsSearch('');
        lastAnalyticsUrlRef.current = nextUrl;
        pushPath(nextUrl, { workbench: 'product', nav: target });
      } else {
        pushPath(buildProductSectionHref(target), { workbench: 'product', nav: target });
      }
      workspaceScrollRef.current?.scrollTo({ top: 0 });
    },
    [canManageWebhooks, isAdmin, pushPath, queueTab, testHubSection],
  );

  const handleSelectSkillSlug = useCallback(
    (slug: string | null, options?: { replace?: boolean }) => {
      const clean = slug?.trim() || null;
      setRouteSkillSlug(clean);
      const nextHref = buildGlobalSkillsHref(clean);
      const state = { workbench: 'product', nav: 'global_skills', skillSlug: clean };
      if (options?.replace) {
        replacePath(nextHref, state);
      } else {
        pushPath(nextHref, state);
      }
    },
    [pushPath, replacePath],
  );

  const handleSelectConversationTopic = useCallback(
    (topicId: string | null, options?: { replace?: boolean }) => {
      const clean = topicId?.trim() || null;
      setRouteConversationTopicId(clean);
      const nextHref = buildConversationsHref(clean);
      const state = { workbench: 'product', nav: 'conversations', topicId: clean };
      if (options?.replace) {
        replacePath(nextHref, state);
      } else {
        pushPath(nextHref, state);
      }
    },
    [pushPath, replacePath],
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
      setUserMenuOpen(false);
      const nextLeaf = resolveActiveNavLeaf({
        workbench: 'test_hub',
        productNav,
        routeTaskKey: null,
        testHubSection: section,
      });
      setExpandedGroups((prev) => reconcileExpandedGroupsOnLeaf(prev, nextLeaf));
      pushPath(buildTestHubHref(section), { workbench: 'test_hub', section });
      workspaceScrollRef.current?.scrollTo({ top: 0 });
    },
    [productNav, pushPath],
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
      setUserMenuOpen(false);
      setExpandedGroups((prev) => reconcileExpandedGroupsOnLeaf(prev, 'cockpit'));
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
      setUserMenuOpen(false);
      setExpandedGroups((prev) => reconcileExpandedGroupsOnLeaf(prev, 'test_runs'));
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
      setExpandedGroups((prev) => reconcileExpandedGroupsOnLeaf(prev, 'test_suites'));
      pushPath(suiteId ? buildTestSuiteHref(suiteId) : buildTestHubHref('suites'), {
        workbench: 'test_hub',
        section: 'suites',
        suiteId,
      });
    },
    [pushPath],
  );

  const handleSyncAnalyticsUrl = useCallback(
    (nextUrl: string) => {
      lastAnalyticsUrlRef.current = nextUrl;
      const qIdx = nextUrl.indexOf('?');
      setAnalyticsSearch(qIdx >= 0 ? nextUrl.slice(qIdx) : '');
      replacePath(nextUrl, { workbench: 'product', nav: 'analytics' });
    },
    [replacePath],
  );

  const handleBackFromTaskDetail = useCallback(() => {
    const targetNav: ProductNavView =
      productNav === 'device_test'
        ? 'device_test'
        : productNav === 'analytics'
          ? 'analytics'
          : 'cockpit';
    setRouteTaskKey(null);
    setWorkbench('product');
    setProductNav(targetNav);
    setExpandedGroups((prev) => reconcileExpandedGroupsOnLeaf(prev, targetNav));
    if (targetNav === 'analytics') {
      const targetUrl = lastAnalyticsUrlRef.current || '/analytics';
      const qIdx = targetUrl.indexOf('?');
      setAnalyticsSearch(qIdx >= 0 ? targetUrl.slice(qIdx) : '');
      pushPath(targetUrl, { workbench: 'product', nav: 'analytics' });
    } else {
      pushPath(buildProductSectionHref(targetNav), { workbench: 'product', nav: targetNav });
    }
    workspaceScrollRef.current?.scrollTo({ top: 0 });
  }, [productNav, pushPath]);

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
        pushPath(buildProductHref(), { workbench: 'product', nav: 'cockpit' });
      } else if (productNav === 'conversations' && routeConversationTopicId) {
        setRouteConversationTopicId(null);
        replacePath(buildConversationsHref(), {
          workbench: 'product',
          nav: 'conversations',
        });
      }
    },
    [
      workbench,
      routeTestTaskId,
      routeSuiteId,
      routeTaskKey,
      productNav,
      routeConversationTopicId,
      pushPath,
      replacePath,
    ],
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
        setProductNav((prev) => {
          if (
            prev === 'users' ||
            prev === 'tokens' ||
            (prev === 'webhooks' && me.role !== 'orchestrator')
          ) {
            replacePath(buildProductHref(), { workbench: 'product', nav: 'cockpit' });
            return 'cockpit';
          }
          return prev;
        });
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

  // Initial load + 5s polling for live agent monitor, Andon status & current-project waiting-human counts.
  // Strictly adheres to APM-17 guardrail: never resets navigation expand/collapse, modal, or lightbox state.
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

  const handleProjectSynced = useCallback((synced: ProjectDTO) => {
    setProjects((prev) => {
      const existing = prev.find((p) => p.id === synced.id);
      if (existing && existing.updated_at === synced.updated_at) {
        return prev;
      }
      return prev.map((p) => (p.id === synced.id ? synced : p));
    });
  }, []);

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

  // Global shortcut: N to open Submit Issue modal (Product Workbench views)
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  useEffect(() => {
    if (
      authState !== 'authenticated' ||
      !activeProject ||
      isTestHub ||
      productNav === 'global_skills'
    ) {
      return;
    }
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
  }, [authState, activeProject, isTestHub, productNav]);

  async function handleLogout() {
    try {
      await api.auth.logout();
    } catch {
      // ignore
    }
    setUserMenuOpen(false);
    setMobileMenuOpen(false);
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
    setRouteSkillSlug(null);
    setRouteConversationTopicId(null);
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
  const pendingSkillDistillationCount =
    activeSnapshot?.pending_skill_distillation_count ?? 0;
  const knowledgeNavBadgeCount =
    pendingKnowledgeProposalsCount + (isAdmin ? pendingSkillDistillationCount : 0);
  const activePipelinesCount =
    activeSnapshot?.pipeline_counts?.active ?? activeSnapshot?.active_pipelines?.length ?? 0;
  const actionablePipelinesCount =
    activeSnapshot?.pipeline_counts?.actionable ?? activeSnapshot?.actionable_pipelines?.length ?? 0;
  const stalledPipelinesCount =
    activeSnapshot?.pipeline_counts?.stalled ?? activeSnapshot?.stalled_pipelines?.length ?? 0;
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

  const testHubHumanBadge = computeTestHubHumanBadgePlacement(
    waitingHumanCount,
    expandedGroups.test_hub,
  );
  const mobileBottomTestHubBadge = computeMobileBottomTestHubBadge(
    waitingHumanCount,
    activeParentGroup === 'test_hub',
  );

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

  const roleLabel =
    userRole === 'admin' ? '管理员' : userRole === 'member' ? '普通成员' : userRole;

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
      : productNav === 'global_skills'
        ? '全局 Skill'
        : productNav === 'users'
        ? '成员管理'
        : productNav === 'tokens'
          ? '接入与 Token'
          : productNav === 'webhooks'
            ? 'Webhook 设置'
            : productNav === 'pipelines'
            ? `${activeProject?.name ?? '项目'} · 流程记忆池`
            : productNav === 'project_config'
              ? `${activeProject?.name ?? '项目'} · 项目配置`
              : productNav === 'submissions'
              ? `${activeProject?.name ?? '项目'} · 问题收件箱`
              : productNav === 'analytics'
                ? `${activeProject?.name ?? '项目'} · 效能复盘`
              : productNav === 'context'
                ? `${activeProject?.name ?? '项目'} · 项目知识库`
                : productNav === 'conversations'
                  ? `${activeProject?.name ?? '项目'} · 对话留存`
                  : productNav === 'device_test'
                  ? `${activeProject?.name ?? '项目'} · 待真机试测`
                  : `${activeProject?.name ?? 'Agent PM'} · 总览看板`;

  const renderCompactUserMenuPopover = (testId: string) =>
    userMenuOpen ? (
      <div
        data-testid={testId}
        role="menu"
        className="absolute right-0 top-full mt-2 w-52 rounded-xl bg-[#11161f] border border-[#2d394f] shadow-xl shadow-black/50 p-1.5 z-50"
      >
        <div className="px-2.5 py-2 border-b border-[#232c3d]">
          <div className="text-xs font-semibold text-slate-100 truncate">
            {userName || '管理员'}
          </div>
          <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">
            {currentUsername ? `@${currentUsername} · ` : ''}
            {roleLabel}
          </div>
        </div>
        <div className="pt-1 space-y-0.5">
          <button
            type="button"
            role="menuitem"
            data-testid={`${testId}-change-password`}
            onClick={() => {
              setUserMenuOpen(false);
              setShowChangePassword(true);
            }}
            className="w-full min-h-[44px] md:min-h-0 flex items-center gap-2 px-2.5 py-2 md:py-1.5 rounded-lg text-xs text-slate-200 hover:bg-[#161c28] cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span>修改密码</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid={`${testId}-logout`}
            onClick={handleLogout}
            className="w-full min-h-[44px] md:min-h-0 flex items-center gap-2 px-2.5 py-2 md:py-1.5 rounded-lg text-xs text-red-300 hover:bg-red-500/10 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            <span>退出登录</span>
          </button>
        </div>
      </div>
    ) : null;

  return (
    <div
      data-testid="app-shell"
      data-workbench={workbench}
      data-active-leaf={activeNavLeaf}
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

      {/* Unified Left Sidebar (4 Top-Level Modules + 2 Collapsible Secondary Groups) */}
      <aside
        data-testid="app-sidebar"
        className={`fixed inset-y-0 left-0 z-40 w-[280px] max-w-[85vw] md:w-60 shrink-0 bg-[#11161f] border-r border-[#232c3d] flex flex-col transition-transform duration-200 md:static md:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Unified Brand Identity */}
        <div
          data-testid="sidebar-brand"
          className="px-4 py-3 md:py-3.5 border-b border-[#232c3d] flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-[#161c28] border border-[#2d394f] flex items-center justify-center shrink-0">
              <Terminal className="w-4 h-4 text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-100 leading-tight truncate">
                Agent PM
              </div>
              <div
                data-testid="sidebar-brand-subtitle"
                className="text-[10px] text-slate-400 font-medium truncate"
              >
                项目研发与测试控制面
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
              onChange={(e) => handleProjectChange(e.target.value)}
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

        {/* Unified 4-Module Primary Navigation */}
        <nav
          data-testid="unified-sidebar-nav"
          aria-label="主导航"
          className="flex-1 p-3 space-y-1.5 overflow-y-auto"
        >
          {/* 1. 项目知识库 (Standalone Top-Level Entry) */}
          <button
            type="button"
            data-testid="nav-knowledge-btn"
            data-top-level-module="knowledge"
            data-nav-leaf="knowledge"
            aria-current={activeNavLeaf === 'knowledge' ? 'page' : undefined}
            onClick={() => navigateProductNav('context')}
            className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
              activeNavLeaf === 'knowledge'
                ? 'bg-indigo-500/18 text-indigo-100 border border-indigo-400/50'
                : 'text-slate-300 hover:text-slate-100 hover:bg-[#161c28]/60 border border-transparent'
            }`}
          >
            <span className="inline-flex items-center gap-2 whitespace-nowrap">
              <BookOpen className="w-4 h-4 text-indigo-400 shrink-0" />
              项目知识库
            </span>
            {knowledgeNavBadgeCount > 0 && (
              <span
                data-testid="nav-context-proposals-badge"
                className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-indigo-500/25 text-indigo-200 border border-indigo-400/45 tabular-nums"
              >
                {knowledgeNavBadgeCount}
              </span>
            )}
          </button>

          {/* 2. 对话留存 (Standalone Top-Level Entry, Immediately Below 项目知识库, APM-47) */}
          <button
            type="button"
            data-testid="nav-conversations-btn"
            data-top-level-module="conversations"
            data-nav-leaf="conversations"
            aria-current={activeNavLeaf === 'conversations' ? 'page' : undefined}
            onClick={() => navigateProductNav('conversations')}
            className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
              activeNavLeaf === 'conversations'
                ? 'bg-sky-500/18 text-sky-100 border border-sky-400/50'
                : 'text-slate-300 hover:text-slate-100 hover:bg-[#161c28]/60 border border-transparent'
            }`}
          >
            <span className="inline-flex items-center gap-2 whitespace-nowrap">
              <MessageSquareText className="w-4 h-4 text-sky-400 shrink-0" />
              对话留存
            </span>
          </button>

          {/* 3. 流程记忆池 (Standalone Top-Level Entry) */}
          <button
            type="button"
            data-testid="nav-pipelines-btn"
            data-top-level-module="pipelines"
            data-nav-leaf="pipelines"
            aria-current={activeNavLeaf === 'pipelines' ? 'page' : undefined}
            onClick={() => navigateProductNav('pipelines')}
            className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
              activeNavLeaf === 'pipelines'
                ? 'bg-cyan-500/18 text-cyan-100 border border-cyan-400/50'
                : 'text-slate-300 hover:text-slate-100 hover:bg-[#161c28]/60 border border-transparent'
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

          {/* 3. 产品研发台 (Collapsible Group + Secondary Sub-Menu) */}
          <div
            data-testid="nav-group-product"
            data-top-level-module="product"
            data-expanded={expandedGroups.product ? 'true' : 'false'}
            className="pt-1 space-y-1"
          >
            <button
              type="button"
              data-testid="nav-group-product-toggle"
              aria-expanded={expandedGroups.product}
              aria-controls="nav-group-product-children"
              onClick={() => handleToggleGroup('product')}
              className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold duration-0 cursor-pointer border border-transparent hover:bg-[#161c28]/50 ${
                activeParentGroup === 'product'
                  ? 'text-slate-100'
                  : 'text-slate-300 hover:text-slate-100'
              }`}
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap">
                <Terminal className="w-4 h-4 text-sky-400 shrink-0" />
                产品研发台
              </span>
              {expandedGroups.product ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              )}
            </button>

            {expandedGroups.product && (
              <div
                id="nav-group-product-children"
                data-testid="nav-group-product-children"
                className="ml-3 pl-2.5 border-l border-[#232c3d] space-y-1"
              >
                <button
                  type="button"
                  data-testid="nav-cockpit-btn"
                  data-nav-leaf="cockpit"
                  aria-current={activeNavLeaf === 'cockpit' ? 'page' : undefined}
                  onClick={() => navigateProductNav('cockpit')}
                  className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                    activeNavLeaf === 'cockpit'
                      ? 'bg-sky-500/18 text-sky-100 border border-sky-400/50'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <LayoutDashboard className="w-3.5 h-3.5 text-sky-400 shrink-0" />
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
                  data-testid="nav-device-test-btn"
                  data-nav-leaf="device_test"
                  aria-current={activeNavLeaf === 'device_test' ? 'page' : undefined}
                  onClick={() => navigateProductNav('device_test')}
                  className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                    activeNavLeaf === 'device_test'
                      ? 'bg-sky-500/18 text-sky-100 border border-sky-400/50'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <CheckSquare className="w-3.5 h-3.5 text-amber-400 shrink-0" />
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
                  data-nav-leaf="submissions"
                  aria-current={activeNavLeaf === 'submissions' ? 'page' : undefined}
                  onClick={() => navigateProductNav('submissions')}
                  className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                    activeNavLeaf === 'submissions'
                      ? 'bg-sky-500/18 text-sky-100 border border-sky-400/50'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <Inbox className="w-3.5 h-3.5 text-amber-400 shrink-0" />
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
                  data-testid="nav-analytics-btn"
                  data-nav-leaf="analytics"
                  aria-current={activeNavLeaf === 'analytics' ? 'page' : undefined}
                  onClick={() => navigateProductNav('analytics')}
                  className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                    activeNavLeaf === 'analytics'
                      ? 'bg-sky-500/18 text-sky-100 border border-sky-400/50'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <BarChart3 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    效能复盘
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* 4. 测试中心 (Collapsible Group + Secondary Sub-Menu + Mutually-Exclusive Interactive Task Badge) */}
          <div
            data-testid="nav-group-testhub"
            data-top-level-module="test_hub"
            data-expanded={expandedGroups.test_hub ? 'true' : 'false'}
            className="pt-1 space-y-1"
          >
            <button
              type="button"
              data-testid="nav-group-testhub-toggle"
              aria-expanded={expandedGroups.test_hub}
              aria-controls="nav-group-testhub-children"
              onClick={() => handleToggleGroup('test_hub')}
              className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold duration-0 cursor-pointer border border-transparent hover:bg-[#161c28]/50 ${
                activeParentGroup === 'test_hub'
                  ? 'text-slate-100'
                  : 'text-slate-300 hover:text-slate-100'
              }`}
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap">
                <FlaskConical className="w-4 h-4 text-violet-400 shrink-0" />
                测试中心
              </span>
              <span className="inline-flex items-center gap-1.5 shrink-0">
                {testHubHumanBadge.showOnGroupHeader && (
                  <span
                    data-testid="nav-group-testhub-human-badge"
                    title={`当前项目有 ${testHubHumanBadge.count} 项待人工配合任务`}
                    className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-400 text-slate-950 tabular-nums"
                  >
                    {testHubHumanBadge.count}
                  </span>
                )}
                {expandedGroups.test_hub ? (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                )}
              </span>
            </button>

            {expandedGroups.test_hub && (
              <div
                id="nav-group-testhub-children"
                data-testid="nav-group-testhub-children"
                className="ml-3 pl-2.5 border-l border-violet-500/25 space-y-1"
              >
                <button
                  type="button"
                  data-testid="nav-testhub-runs-btn"
                  data-nav-leaf="test_runs"
                  aria-current={activeNavLeaf === 'test_runs' ? 'page' : undefined}
                  onClick={() => navigateTestHubSection('runs')}
                  className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                    activeNavLeaf === 'test_runs'
                      ? 'bg-violet-500/18 text-violet-100 border border-violet-400/50'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <FlaskConical className="w-3.5 h-3.5 text-violet-400 shrink-0" />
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
                  data-nav-leaf="test_human_queue"
                  aria-current={activeNavLeaf === 'test_human_queue' ? 'page' : undefined}
                  onClick={() => navigateTestHubSection('human_queue')}
                  className={`w-full min-h-[44px] md:min-h-0 flex flex-col gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                    activeNavLeaf === 'test_human_queue'
                      ? 'bg-amber-500/18 text-amber-100 border border-amber-400/50'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
                  }`}
                >
                  <span className="w-full flex items-center justify-between">
                    <span className="inline-flex items-center gap-2 whitespace-nowrap">
                      <Hand className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      待人工配合
                    </span>
                    {testHubHumanBadge.showOnHumanQueueChild && (
                      <span
                        data-testid="nav-testhub-human-queue-badge"
                        className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-400 text-slate-950 tabular-nums"
                      >
                        {testHubHumanBadge.count}
                      </span>
                    )}
                  </span>
                  {testHubHumanBadge.showOnHumanQueueChild && (
                    <span
                      data-testid="nav-testhub-human-queue-breakdown"
                      className="w-full flex flex-wrap items-center gap-1 pl-5 text-[10px] font-mono"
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
                  data-nav-leaf="test_suites"
                  aria-current={activeNavLeaf === 'test_suites' ? 'page' : undefined}
                  onClick={() => navigateTestHubSection('suites')}
                  className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                    activeNavLeaf === 'test_suites'
                      ? 'bg-violet-500/18 text-violet-100 border border-violet-400/50'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <Layers className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                    用例库与渠道变体
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* 5. 项目配置 (Standalone Top-Level Entry, Sibling Below 测试中心, APM-40) */}
          <button
            type="button"
            data-testid="nav-project-config-btn"
            data-top-level-module="project_config"
            data-nav-leaf="project_config"
            aria-current={activeNavLeaf === 'project_config' ? 'page' : undefined}
            onClick={() => navigateProductNav('project_config')}
            className={`w-full min-h-[44px] md:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
              activeNavLeaf === 'project_config'
                ? 'bg-teal-500/18 text-teal-100 border border-teal-400/50'
                : 'text-slate-300 hover:text-slate-100 hover:bg-[#161c28]/60 border border-transparent'
            }`}
          >
            <span className="inline-flex items-center gap-2 whitespace-nowrap">
              <Settings className="w-4 h-4 text-teal-400 shrink-0" />
              项目配置
            </span>
          </button>
        </nav>

        {/* Bottom-Left Fixed Footer: Global Skills + System Admin Entries + User Info (APM-37, APM-43, APM-45) */}
        <div
          data-testid="sidebar-footer"
          className="shrink-0 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3 border-t border-[#232c3d] bg-[#0f141d] space-y-2"
        >
          <div
            data-testid="sidebar-system-nav"
            aria-label="全局与系统入口"
            className="space-y-1 pb-2 border-b border-[#232c3d]/70"
          >
            <button
              type="button"
              data-testid="nav-global-skills-btn"
              data-nav-leaf="global_skills"
              data-nav-region="sidebar-footer"
              aria-current={activeNavLeaf === 'global_skills' ? 'page' : undefined}
              onClick={() => navigateProductNav('global_skills')}
              className={`w-full min-h-[44px] md:min-h-0 flex items-center gap-2 px-2.5 py-2 md:py-1.5 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                activeNavLeaf === 'global_skills'
                  ? 'bg-indigo-500/18 text-indigo-100 border border-indigo-400/50'
                  : 'text-slate-300 hover:text-slate-100 hover:bg-[#161c28]/70 border border-transparent'
              }`}
            >
              <Sparkles className="w-4 h-4 md:w-3.5 md:h-3.5 text-indigo-400 shrink-0" />
              <span className="whitespace-nowrap">全局 Skill</span>
            </button>

            {(isAdmin || canManageWebhooks) && (
              <div
                data-testid="sidebar-admin-nav"
                aria-label="系统管理"
                className="space-y-1"
              >
                {isAdmin && (
                  <>
                    <button
                      type="button"
                      data-testid="nav-users-btn"
                      data-nav-leaf="users"
                      data-nav-region="sidebar-footer"
                      aria-current={activeNavLeaf === 'users' ? 'page' : undefined}
                      onClick={() => navigateProductNav('users')}
                      className={`w-full min-h-[44px] md:min-h-0 flex items-center gap-2 px-2.5 py-2 md:py-1.5 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                        activeNavLeaf === 'users'
                          ? 'bg-emerald-500/18 text-emerald-100 border border-emerald-400/50'
                          : 'text-slate-300 hover:text-slate-100 hover:bg-[#161c28]/70 border border-transparent'
                      }`}
                    >
                      <Users className="w-4 h-4 md:w-3.5 md:h-3.5 text-emerald-400 shrink-0" />
                      <span className="whitespace-nowrap">成员管理</span>
                    </button>

                    <button
                      type="button"
                      data-testid="nav-tokens-btn"
                      data-nav-leaf="tokens"
                      data-nav-region="sidebar-footer"
                      aria-current={activeNavLeaf === 'tokens' ? 'page' : undefined}
                      onClick={() => navigateProductNav('tokens')}
                      className={`w-full min-h-[44px] md:min-h-0 flex items-center gap-2 px-2.5 py-2 md:py-1.5 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                        activeNavLeaf === 'tokens'
                          ? 'bg-cyan-500/18 text-cyan-100 border border-cyan-400/50'
                          : 'text-slate-300 hover:text-slate-100 hover:bg-[#161c28]/70 border border-transparent'
                      }`}
                    >
                      <KeyRound className="w-4 h-4 md:w-3.5 md:h-3.5 text-cyan-400 shrink-0" />
                      <span className="whitespace-nowrap">接入与 Token</span>
                    </button>
                  </>
                )}

                {canManageWebhooks && (
                  <button
                    type="button"
                    data-testid="nav-webhooks-btn"
                    data-nav-leaf="webhooks"
                    data-nav-region="sidebar-footer"
                    aria-current={activeNavLeaf === 'webhooks' ? 'page' : undefined}
                    onClick={() => navigateProductNav('webhooks')}
                    className={`w-full min-h-[44px] md:min-h-0 flex items-center gap-2 px-2.5 py-2 md:py-1.5 rounded-lg text-xs font-medium duration-0 cursor-pointer ${
                      activeNavLeaf === 'webhooks'
                        ? 'bg-sky-500/18 text-sky-100 border border-sky-400/50'
                        : 'text-slate-300 hover:text-slate-100 hover:bg-[#161c28]/70 border border-transparent'
                    }`}
                  >
                    <Webhook className="w-4 h-4 md:w-3.5 md:h-3.5 text-sky-400 shrink-0" />
                    <span className="whitespace-nowrap">Webhook 设置</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <div
            data-testid="sidebar-user-section"
            className="flex items-center justify-between gap-2 px-1"
          >
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-full bg-[#161c28] border border-[#2d394f] flex items-center justify-center shrink-0">
                <UserCircle2 className="w-4 h-4 text-sky-400" />
              </div>
              <div className="min-w-0">
                <div
                  data-testid="sidebar-user-name"
                  className="text-xs font-medium text-slate-200 truncate"
                >
                  {userName || '管理员'}
                </div>
                <div
                  data-testid="sidebar-user-role"
                  className="text-[10px] font-mono text-slate-500 truncate"
                >
                  {currentUsername ? `@${currentUsername} · ` : ''}
                  {roleLabel}
                </div>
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
        {/* Mobile Slim Top Bar (< md) — ZERO Submit Issue button, ZERO Workbench Switcher */}
        <header
          data-testid="mobile-top-bar"
          className="md:hidden shrink-0 px-2.5 py-2 bg-[#0e131b] border-b border-[#232c3d]"
        >
          <div className="flex items-center justify-between gap-2 min-w-0">
            <button
              type="button"
              data-testid="mobile-menu-btn"
              onClick={() => setMobileMenuOpen(true)}
              className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-xl text-slate-200 hover:text-white bg-[#11161f] border border-[#232c3d] active:bg-[#161c28] cursor-pointer shrink-0"
              aria-label="打开主导航菜单"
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
                    {!isTestHub && productNav === 'global_skills'
                      ? '全局 Skill'
                      : !isTestHub && productNav === 'users'
                      ? '成员管理'
                      : !isTestHub && productNav === 'tokens'
                        ? '接入与 Token'
                        : !isTestHub && productNav === 'webhooks'
                          ? 'Webhook 设置'
                          : 'Agent PM'}
                  </span>
                </div>
              )}
            </div>

            <div ref={mobileUserMenuRef} className="relative flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                data-testid="mobile-user-menu-btn"
                aria-haspopup="menu"
                aria-expanded={userMenuOpen}
                onClick={() => setUserMenuOpen((prev) => !prev)}
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-xl text-slate-200 bg-[#11161f] border border-[#232c3d] active:bg-[#161c28] cursor-pointer"
                aria-label="个人账号菜单"
              >
                <UserCircle2 className="w-5 h-5 text-sky-400" />
              </button>
              {renderCompactUserMenuPopover('mobile-user-menu-popover')}
            </div>
          </div>
        </header>

        {/* Mobile Lightweight Secondary Sub-Nav Strip (< md, only inside 产品研发台 or 测试中心) */}
        {activeParentGroup && (
          <div
            data-testid="mobile-sub-nav"
            data-group={activeParentGroup}
            aria-label={activeParentGroup === 'test_hub' ? '测试中心子菜单' : '产品研发台子菜单'}
            className="md:hidden shrink-0 flex items-center gap-1.5 px-2.5 py-1.5 bg-[#0b0e14] border-b border-[#232c3d] overflow-x-auto no-scrollbar max-w-full"
          >
            {activeParentGroup === 'product' ? (
              <>
                <button
                  type="button"
                  data-testid="mobile-subnav-cockpit"
                  aria-current={activeNavLeaf === 'cockpit' ? 'page' : undefined}
                  onClick={() => navigateProductNav('cockpit')}
                  className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 duration-0 cursor-pointer ${
                    activeNavLeaf === 'cockpit'
                      ? 'bg-sky-500/18 text-sky-100 border border-sky-400/50'
                      : 'text-slate-400 bg-[#11161f] border border-[#232c3d]'
                  }`}
                >
                  <LayoutDashboard className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span>总览看板</span>
                  {activeAgentCount > 0 && (
                    <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-emerald-500/20 text-emerald-300 tabular-nums">
                      {activeAgentCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  data-testid="mobile-subnav-device-test"
                  aria-current={activeNavLeaf === 'device_test' ? 'page' : undefined}
                  onClick={() => navigateProductNav('device_test')}
                  className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 duration-0 cursor-pointer ${
                    activeNavLeaf === 'device_test'
                      ? 'bg-sky-500/18 text-sky-100 border border-sky-400/50'
                      : 'text-slate-400 bg-[#11161f] border border-[#232c3d]'
                  }`}
                >
                  <CheckSquare className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>待真机试测</span>
                  {awaitingDeviceTestCount > 0 && (
                    <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-300 tabular-nums">
                      {awaitingDeviceTestCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  data-testid="mobile-subnav-submissions"
                  aria-current={activeNavLeaf === 'submissions' ? 'page' : undefined}
                  onClick={() => navigateProductNav('submissions')}
                  className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 duration-0 cursor-pointer ${
                    activeNavLeaf === 'submissions'
                      ? 'bg-sky-500/18 text-sky-100 border border-sky-400/50'
                      : 'text-slate-400 bg-[#11161f] border border-[#232c3d]'
                  }`}
                >
                  <Inbox className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>问题收件箱</span>
                  {pendingSubmissionsCount > 0 && (
                    <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-300 tabular-nums">
                      {pendingSubmissionsCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  data-testid="mobile-subnav-analytics"
                  aria-current={activeNavLeaf === 'analytics' ? 'page' : undefined}
                  onClick={() => navigateProductNav('analytics')}
                  className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 duration-0 cursor-pointer ${
                    activeNavLeaf === 'analytics'
                      ? 'bg-sky-500/18 text-sky-100 border border-sky-400/50'
                      : 'text-slate-400 bg-[#11161f] border border-[#232c3d]'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span>效能复盘</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="mobile-subnav-testhub-runs"
                  aria-current={activeNavLeaf === 'test_runs' ? 'page' : undefined}
                  onClick={() => navigateTestHubSection('runs')}
                  className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 duration-0 cursor-pointer ${
                    activeNavLeaf === 'test_runs'
                      ? 'bg-violet-500/18 text-violet-100 border border-violet-400/50'
                      : 'text-slate-400 bg-[#11161f] border border-[#232c3d]'
                  }`}
                >
                  <FlaskConical className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                  <span>发版测试大盘</span>
                  {blockedTestRunsCount > 0 ? (
                    <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-red-500/20 text-red-300 tabular-nums">
                      {blockedTestRunsCount}
                    </span>
                  ) : activeTestRunsCount > 0 ? (
                    <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-sky-500/20 text-sky-300 tabular-nums">
                      {activeTestRunsCount}
                    </span>
                  ) : null}
                </button>

                <button
                  type="button"
                  data-testid="mobile-subnav-testhub-human-queue"
                  aria-current={activeNavLeaf === 'test_human_queue' ? 'page' : undefined}
                  onClick={() => navigateTestHubSection('human_queue')}
                  className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 duration-0 cursor-pointer ${
                    activeNavLeaf === 'test_human_queue'
                      ? 'bg-amber-500/18 text-amber-100 border border-amber-400/50'
                      : 'text-slate-400 bg-[#11161f] border border-[#232c3d]'
                  }`}
                >
                  <Hand className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>待人工配合</span>
                  {waitingHumanCount > 0 && (
                    <span
                      data-testid="mobile-subnav-testhub-human-badge"
                      className="font-mono text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-amber-400 text-slate-950 tabular-nums"
                    >
                      {waitingHumanCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  data-testid="mobile-subnav-testhub-suites"
                  aria-current={activeNavLeaf === 'test_suites' ? 'page' : undefined}
                  onClick={() => navigateTestHubSection('suites')}
                  className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 duration-0 cursor-pointer ${
                    activeNavLeaf === 'test_suites'
                      ? 'bg-violet-500/18 text-violet-100 border border-violet-400/50'
                      : 'text-slate-400 bg-[#11161f] border border-[#232c3d]'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                  <span>用例库与渠道变体</span>
                </button>
              </>
            )}
          </div>
        )}

        {/* Desktop Slim Top Bar (>= md) — ZERO top-right system settings buttons (APM-43) */}
        <header
          data-testid="desktop-top-bar"
          className="hidden md:flex h-14 shrink-0 px-6 bg-[#0e131b] border-b border-[#232c3d] items-center justify-between gap-4"
        >
          <div className="min-w-0 flex items-center gap-3">
            <h1 className="text-sm font-semibold text-slate-100 truncate">
              {desktopHeaderTitle}
            </h1>
            {activeProject &&
              (isTestHub ||
                (productNav !== 'global_skills' &&
                  productNav !== 'tokens' &&
                  productNav !== 'users' &&
                  productNav !== 'webhooks')) && (
                <span className="inline-flex font-mono text-[11px] px-2 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-slate-400 shrink-0">
                  {activeProject.key_prefix}
                </span>
              )}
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
                      ? '请先创建首个项目，再进入测试中心配置发版测试套件。'
                      : '当前账号尚未分配可访问的项目，请联系管理员在成员管理中配置可见项目范围。'}
                  </p>
                  <button
                    type="button"
                    onClick={() => navigateProductNav('cockpit')}
                    className="mt-5 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
                  >
                    返回总览看板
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
            ) : productNav === 'global_skills' ? (
              <GlobalSkillsView
                canWrite={canManageGlobalSkills}
                routeSkillSlug={routeSkillSlug}
                onSelectSkillSlug={handleSelectSkillSlug}
              />
            ) : productNav === 'users' && isAdmin ? (
              <UsersView projects={projects} currentUserId={currentUserId} />
            ) : productNav === 'tokens' && isAdmin ? (
              <TokensMcpView
                projects={projects}
                activeProjectId={activeProjectId}
              />
            ) : productNav === 'webhooks' && canManageWebhooks ? (
              <WebhookSettingsView
                projects={projects}
                activeProjectId={activeProjectId}
                onSelectProject={handleProjectChange}
              />
            ) : productNav === 'analytics' ? (
              <AnalyticsView
                activeProject={activeProject}
                projects={projects}
                locationSearch={analyticsSearch}
                onSyncUrl={handleSyncAnalyticsUrl}
                onSelectTask={navigateToTask}
                onSelectProject={(pid) => setActiveProjectId(pid)}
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
                pendingSkillDistillationCount={pendingSkillDistillationCount}
                onSelectTask={navigateToTask}
                onKnowledgeMutated={handleKnowledgeMutated}
              />
            ) : productNav === 'conversations' ? (
              <ConversationsView
                key={activeProject.id}
                project={activeProject}
                canWrite={canWriteConversations}
                currentUserName={userName || currentUsername || '管理员'}
                routeTopicId={routeConversationTopicId}
                onSelectTopicRoute={handleSelectConversationTopic}
                onSelectTask={navigateToTask}
                onDataMutated={handleKnowledgeMutated}
              />
            ) : productNav === 'project_config' ? (
              <ProjectConfigSection
                project={activeProject}
                isAdmin={isAdmin}
                onProjectUpdated={handleProjectUpdated}
                onProjectDeleted={handleProjectDeleted}
                onProjectSynced={handleProjectSynced}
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
                  if (tab === 'awaiting_device_test' && productNav !== 'device_test') {
                    setProductNav('device_test');
                    lastProductSubLeafRef.current = 'device_test';
                    pushPath(buildProductSectionHref('device_test'), {
                      workbench: 'product',
                      nav: 'device_test',
                    });
                  } else if (tab !== 'awaiting_device_test' && productNav === 'device_test') {
                    setProductNav('cockpit');
                    lastProductSubLeafRef.current = 'cockpit';
                    pushPath(buildProductSectionHref('cockpit'), {
                      workbench: 'product',
                      nav: 'cockpit',
                    });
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

        {/* Mobile Unified Bottom Navigation Bar (< md) — 6 Top-Level Modules in Strict Order (APM-47) */}
        <nav
          data-testid="mobile-bottom-nav"
          aria-label="移动端主导航"
          className="md:hidden shrink-0 z-20 bg-[#0e131b]/95 backdrop-blur-md border-t border-[#232c3d] pb-[env(safe-area-inset-bottom)]"
        >
          <div
            data-testid="mobile-bottom-nav-unified"
            className="grid grid-cols-6 px-1 py-1 gap-0.5"
          >
            {/* 1. 项目知识库 */}
            <button
              type="button"
              data-testid="mobile-nav-knowledge"
              aria-current={activeNavLeaf === 'knowledge' ? 'page' : undefined}
              onClick={() => navigateProductNav('context')}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                activeNavLeaf === 'knowledge'
                  ? 'text-indigo-200 bg-indigo-500/18'
                  : 'text-slate-400 active:bg-[#161c28]'
              }`}
            >
              <span className="relative">
                <BookOpen className="w-5 h-5" />
                {pendingKnowledgeProposalsCount > 0 && (
                  <span
                    data-testid="mobile-nav-knowledge-badge"
                    className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-indigo-400 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center"
                  >
                    {pendingKnowledgeProposalsCount}
                  </span>
                )}
              </span>
              <span>知识库</span>
            </button>

            {/* 2. 对话留存 */}
            <button
              type="button"
              data-testid="mobile-nav-conversations"
              aria-current={activeNavLeaf === 'conversations' ? 'page' : undefined}
              onClick={() => navigateProductNav('conversations')}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                activeNavLeaf === 'conversations'
                  ? 'text-sky-200 bg-sky-500/18'
                  : 'text-slate-400 active:bg-[#161c28]'
              }`}
            >
              <MessageSquareText className="w-5 h-5" />
              <span>对话</span>
            </button>

            {/* 3. 流程记忆池 */}
            <button
              type="button"
              data-testid="mobile-nav-pipelines"
              aria-current={activeNavLeaf === 'pipelines' ? 'page' : undefined}
              onClick={() => navigateProductNav('pipelines')}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                activeNavLeaf === 'pipelines'
                  ? 'text-cyan-200 bg-cyan-500/18'
                  : 'text-slate-400 active:bg-[#161c28]'
              }`}
            >
              <span className="relative">
                <Workflow className="w-5 h-5" />
                {actionablePipelinesCount > 0 ? (
                  <span
                    data-testid="mobile-nav-pipelines-badge"
                    className={`absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full font-mono text-[9px] font-bold flex items-center justify-center ${
                      stalledPipelinesCount > 0
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-red-500 text-white'
                    }`}
                  >
                    {actionablePipelinesCount}
                  </span>
                ) : activePipelinesCount > 0 ? (
                  <span
                    data-testid="mobile-nav-pipelines-active-badge"
                    className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-cyan-400 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center"
                  >
                    {activePipelinesCount}
                  </span>
                ) : null}
              </span>
              <span>记忆池</span>
            </button>

            {/* 3. 产品研发台 */}
            <button
              type="button"
              data-testid="mobile-nav-product"
              aria-current={activeParentGroup === 'product' ? 'page' : undefined}
              onClick={() => {
                const target =
                  activeParentGroup === 'product'
                    ? 'cockpit'
                    : lastProductSubLeafRef.current;
                navigateProductNav(target);
              }}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                activeParentGroup === 'product'
                  ? 'text-sky-200 bg-sky-500/18'
                  : 'text-slate-400 active:bg-[#161c28]'
              }`}
            >
              <span className="relative">
                <Terminal className="w-5 h-5" />
                {pendingSubmissionsCount > 0 && activeParentGroup !== 'product' && (
                  <span
                    data-testid="mobile-nav-product-badge"
                    className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-amber-400 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center"
                  >
                    {pendingSubmissionsCount}
                  </span>
                )}
              </span>
              <span>研发台</span>
            </button>

            {/* 4. 测试中心 */}
            <button
              type="button"
              data-testid="mobile-nav-testhub"
              aria-current={activeParentGroup === 'test_hub' ? 'page' : undefined}
              onClick={() => navigateTestHubSection(testHubSection)}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                activeParentGroup === 'test_hub'
                  ? 'text-violet-200 bg-violet-500/18'
                  : 'text-slate-400 active:bg-[#161c28]'
              }`}
            >
              <span className="relative">
                <FlaskConical className="w-5 h-5" />
                {mobileBottomTestHubBadge > 0 && (
                  <span
                    data-testid="mobile-nav-testhub-human-badge"
                    className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-amber-400 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center"
                  >
                    {mobileBottomTestHubBadge}
                  </span>
                )}
              </span>
              <span>测试中心</span>
            </button>

            {/* 5. 项目配置 */}
            <button
              type="button"
              data-testid="mobile-nav-project-config"
              aria-current={activeNavLeaf === 'project_config' ? 'page' : undefined}
              onClick={() => navigateProductNav('project_config')}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[10px] font-semibold duration-0 cursor-pointer whitespace-nowrap ${
                activeNavLeaf === 'project_config'
                  ? 'text-teal-200 bg-teal-500/18'
                  : 'text-slate-400 active:bg-[#161c28]'
              }`}
            >
              <Settings className="w-5 h-5" />
              <span>项目配置</span>
            </button>
          </div>
        </nav>
      </main>

      {/* Modals */}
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
