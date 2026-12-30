import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import {
  buildKnowledgeHref,
  buildPipelinesHref,
  buildProductHref,
  buildProductSectionHref,
  isProtectedServerPath,
  parseAppRoute,
} from '../../web/src/routing.js';
import {
  FOOTER_ADMIN_NAV_ITEMS,
  TOP_LEVEL_NAV_MODULES,
  computeMobileBottomTestHubBadge,
  computeTestHubHumanBadgePlacement,
  getInitialExpandedGroups,
  getProductNavFromRoute,
  getVisibleFooterAdminNavItems,
  getVisibleProductSubItems,
  reconcileExpandedGroupsOnLeaf,
  resolveActiveNavLeaf,
  resolveParentGroupForLeaf,
  toggleExpandedGroup,
} from '../../web/src/navigation.js';

describe('APM-36: Unified 4-module navigation layout, routing & mutually-exclusive Test Hub badge', () => {
  it('1. parseAppRoute & href builders support standalone Knowledge/Pipelines and all Product/Test Hub routes with strict /api & /mcp protection', () => {
    assert.deepEqual(parseAppRoute('/knowledge'), { workbench: 'product', view: 'knowledge' });
    assert.deepEqual(parseAppRoute('/knowledge/'), { workbench: 'product', view: 'knowledge' });
    assert.deepEqual(parseAppRoute('/knowledge/proposals?tab=pending'), {
      workbench: 'product',
      view: 'knowledge',
    });

    assert.deepEqual(parseAppRoute('/pipelines'), { workbench: 'product', view: 'pipelines' });
    assert.deepEqual(parseAppRoute('/pipelines/'), { workbench: 'product', view: 'pipelines' });
    assert.deepEqual(parseAppRoute('/pipelines/pipe-1'), { workbench: 'product', view: 'pipelines' });

    assert.deepEqual(parseAppRoute('/submissions'), { workbench: 'product', view: 'submissions' });
    assert.deepEqual(parseAppRoute('/device-test'), { workbench: 'product', view: 'device_test' });
    assert.deepEqual(parseAppRoute('/users'), { workbench: 'product', view: 'users' });
    assert.deepEqual(parseAppRoute('/tokens'), { workbench: 'product', view: 'tokens' });

    // Backward-compatible existing routes
    assert.deepEqual(parseAppRoute('/'), { workbench: 'product', view: 'workspace' });
    assert.deepEqual(parseAppRoute('/tasks/apm-36'), {
      workbench: 'product',
      view: 'task_detail',
      taskKey: 'APM-36',
    });
    assert.deepEqual(parseAppRoute('/test-hub/runs/tr-12'), {
      workbench: 'test_hub',
      section: 'runs',
      testTaskId: 'TR-12',
    });
    assert.deepEqual(parseAppRoute('/test-hub/human-queue'), {
      workbench: 'test_hub',
      section: 'human_queue',
    });
    assert.deepEqual(parseAppRoute('/test-hub/suites'), {
      workbench: 'test_hub',
      section: 'suites',
    });

    // URL builders
    assert.equal(buildProductHref(), '/');
    assert.equal(buildKnowledgeHref(), '/knowledge');
    assert.equal(buildPipelinesHref(), '/pipelines');
    assert.equal(buildProductSectionHref('cockpit'), '/');
    assert.equal(buildProductSectionHref('context'), '/knowledge');
    assert.equal(buildProductSectionHref('pipelines'), '/pipelines');
    assert.equal(buildProductSectionHref('submissions'), '/submissions');
    assert.equal(buildProductSectionHref('device_test'), '/device-test');
    assert.equal(buildProductSectionHref('users'), '/users');
    assert.equal(buildProductSectionHref('tokens'), '/tokens');

    // Protected endpoints never match SPA routes
    for (const p of ['/api', '/api/projects', '/mcp', '/mcp/stream']) {
      assert.equal(isProtectedServerPath(p), true);
      assert.equal(parseAppRoute(p), null);
    }
  });

  it('2. top-level module ordering, unique active leaf resolution & parent group mapping', () => {
    assert.deepEqual([...TOP_LEVEL_NAV_MODULES], [
      'knowledge',
      'conversations',
      'pipelines',
      'product',
      'test_hub',
      'project_config',
    ]);

    assert.equal(getProductNavFromRoute({ workbench: 'product', view: 'knowledge' }), 'context');
    assert.equal(getProductNavFromRoute({ workbench: 'product', view: 'pipelines' }), 'pipelines');
    assert.equal(getProductNavFromRoute({ workbench: 'product', view: 'submissions' }), 'submissions');
    assert.equal(getProductNavFromRoute({ workbench: 'product', view: 'device_test' }), 'device_test');
    assert.equal(getProductNavFromRoute({ workbench: 'product', view: 'users' }), 'users');
    assert.equal(getProductNavFromRoute({ workbench: 'product', view: 'tokens' }), 'tokens');
    assert.equal(getProductNavFromRoute({ workbench: 'product', view: 'workspace' }), 'cockpit');

    // Standalone top-level leaves have NO parent group
    const knowledgeLeaf = resolveActiveNavLeaf({
      workbench: 'product',
      productNav: 'context',
      routeTaskKey: null,
      testHubSection: 'runs',
    });
    assert.equal(knowledgeLeaf, 'knowledge');
    assert.equal(resolveParentGroupForLeaf(knowledgeLeaf), null);

    const pipelinesLeaf = resolveActiveNavLeaf({
      workbench: 'product',
      productNav: 'pipelines',
      routeTaskKey: null,
      testHubSection: 'runs',
    });
    assert.equal(pipelinesLeaf, 'pipelines');
    assert.equal(resolveParentGroupForLeaf(pipelinesLeaf), null);

    // Deep-linked /tasks/:key resolves to cockpit leaf under product group
    const taskDetailLeaf = resolveActiveNavLeaf({
      workbench: 'product',
      productNav: 'cockpit',
      routeTaskKey: 'APM-36',
      testHubSection: 'runs',
    });
    assert.equal(taskDetailLeaf, 'cockpit');
    assert.equal(resolveParentGroupForLeaf(taskDetailLeaf), 'product');

    // Test Hub sections resolve under test_hub group
    for (const [section, expectedLeaf] of [
      ['runs', 'test_runs'],
      ['human_queue', 'test_human_queue'],
      ['suites', 'test_suites'],
    ] as const) {
      const leaf = resolveActiveNavLeaf({
        workbench: 'test_hub',
        productNav: 'cockpit',
        routeTaskKey: null,
        testHubSection: section,
      });
      assert.equal(leaf, expectedLeaf);
      assert.equal(resolveParentGroupForLeaf(leaf), 'test_hub');
    }
  });

  it('3. expand/collapse toggles independently & deep-link navigation auto-expands only target group', () => {
    const initial = getInitialExpandedGroups({ workbench: 'product', view: 'workspace' });
    assert.deepEqual(initial, { product: true, test_hub: true });

    const collapsedTestHub = toggleExpandedGroup(initial, 'test_hub');
    assert.deepEqual(collapsedTestHub, { product: true, test_hub: false });

    // Switching to standalone knowledge or pipelines does NOT reset collapsed test_hub
    assert.equal(reconcileExpandedGroupsOnLeaf(collapsedTestHub, 'knowledge'), collapsedTestHub);
    assert.equal(reconcileExpandedGroupsOnLeaf(collapsedTestHub, 'pipelines'), collapsedTestHub);

    // Navigating into a test_hub deep link auto-expands test_hub without changing product
    const bothCollapsed = { product: false, test_hub: false };
    assert.deepEqual(reconcileExpandedGroupsOnLeaf(bothCollapsed, 'test_runs'), {
      product: false,
      test_hub: true,
    });
    assert.deepEqual(reconcileExpandedGroupsOnLeaf(bothCollapsed, 'submissions'), {
      product: true,
      test_hub: false,
    });
  });

  it('4. Test Hub interactive task badge strictly enforces mutually-exclusive placement (expanded=child only, collapsed=parent only, 0=none)', () => {
    // Count === 0: hidden in both expanded and collapsed states
    assert.deepEqual(computeTestHubHumanBadgePlacement(0, true), {
      showOnGroupHeader: false,
      showOnHumanQueueChild: false,
      count: 0,
    });
    assert.deepEqual(computeTestHubHumanBadgePlacement(0, false), {
      showOnGroupHeader: false,
      showOnHumanQueueChild: false,
      count: 0,
    });

    // Count > 0 & Expanded: ONLY on child "待人工配合", NEVER on parent "测试中心"
    const expanded = computeTestHubHumanBadgePlacement(3, true);
    assert.deepEqual(expanded, {
      showOnGroupHeader: false,
      showOnHumanQueueChild: true,
      count: 3,
    });
    assert.equal(expanded.showOnGroupHeader && expanded.showOnHumanQueueChild, false);

    // Count > 0 & Collapsed: ONLY on parent "测试中心", NEVER on child
    const collapsed = computeTestHubHumanBadgePlacement(3, false);
    assert.deepEqual(collapsed, {
      showOnGroupHeader: true,
      showOnHumanQueueChild: false,
      count: 3,
    });
    assert.equal(collapsed.showOnGroupHeader && collapsed.showOnHumanQueueChild, false);

    // Mobile bottom bar badge: shown when outside Test Hub, suppressed inside Test Hub
    assert.equal(computeMobileBottomTestHubBadge(2, false), 2);
    assert.equal(computeMobileBottomTestHubBadge(2, true), 0);
    assert.equal(computeMobileBottomTestHubBadge(0, false), 0);
  });

  it('5. RBAC visibility keeps Product Workbench pure and isolates admin-only footer entries from member role (APM-37)', () => {
    assert.deepEqual([...getVisibleProductSubItems(true)], [
      'cockpit',
      'device_test',
      'submissions',
      'analytics',
    ]);
    assert.deepEqual([...getVisibleProductSubItems(false)], [
      'cockpit',
      'device_test',
      'submissions',
      'analytics',
    ]);
    assert.deepEqual([...FOOTER_ADMIN_NAV_ITEMS], ['users', 'tokens', 'webhooks']);
    assert.deepEqual([...getVisibleFooterAdminNavItems(true)], ['users', 'tokens', 'webhooks']);
    assert.deepEqual([...getVisibleFooterAdminNavItems(false)], []);
  });

  it('6. server SPA fallback serves index.html for /knowledge, /pipelines & all Product/Test Hub routes while blocking /api* and /mcp*', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm36-spa-test-'));
    const dataDir = path.join(tmpRoot, 'data');
    const webDistDir = path.join(tmpRoot, 'web-dist');
    fs.mkdirSync(path.join(webDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, 'index.html'),
      '<!doctype html><html><body><div id="root">APM36_UNIFIED_NAV_SHELL</div></body></html>',
      'utf8',
    );

    const instance = createApp({
      dataDir,
      dbPath: path.join(dataDir, 'test.sqlite'),
      artifactsDir: path.join(dataDir, 'artifacts'),
      webDistDir,
      adminUsername: 'admin',
      adminPassword: 'test-only-local-fixture',
      silentBootstrap: true,
    });

    try {
      const routes = [
        '/',
        '/knowledge',
        '/pipelines',
        '/submissions',
        '/device-test',
        '/users',
        '/tokens',
        '/tasks/APM-36',
        '/test-hub/runs',
        '/test-hub/runs/TR-1',
        '/test-hub/human-queue',
        '/test-hub/suites',
      ];
      for (const route of routes) {
        const res = await instance.app.request(`http://localhost${route}`);
        assert.equal(res.status, 200, `Expected 200 for ${route}`);
        assert.match(res.headers.get('content-type') ?? '', /text\/html/i);
        const body = await res.text();
        assert.match(body, /APM36_UNIFIED_NAV_SHELL/);
      }

      for (const blocked of ['/api', '/api/unknown', '/mcp/unknown']) {
        const res = await instance.app.request(`http://localhost${blocked}`);
        assert.equal(res.status, 404, `Expected 404 JSON for ${blocked}`);
        assert.match(res.headers.get('content-type') ?? '', /application\/json/i);
      }
    } finally {
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
