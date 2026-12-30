import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import {
  buildProductSectionHref,
  buildProjectConfigHref,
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
  resolveParentGroupForRoute,
} from '../../web/src/navigation.js';

describe('APM-40: Standalone top-level Project Config navigation & pure Knowledge Base', () => {
  it('AC-1: top-level primary navigation strictly has 5 items with project_config immediately below test_hub', () => {
    assert.deepEqual([...TOP_LEVEL_NAV_MODULES], [
      'knowledge',
      'conversations',
      'pipelines',
      'product',
      'test_hub',
      'project_config',
    ]);
    const testHubIdx = TOP_LEVEL_NAV_MODULES.indexOf('test_hub');
    const configIdx = TOP_LEVEL_NAV_MODULES.indexOf('project_config');
    assert.equal(configIdx, testHubIdx + 1);
  });

  it('AC-2: Project Config coexists cleanly with APM-37/APM-43 footer admin entries (users, tokens, webhooks) and Product Workbench sub-items', () => {
    assert.deepEqual([...FOOTER_ADMIN_NAV_ITEMS], ['users', 'tokens', 'webhooks']);
    assert.deepEqual([...getVisibleFooterAdminNavItems(true)], ['users', 'tokens', 'webhooks']);
    assert.deepEqual([...getVisibleFooterAdminNavItems(false)], []);
    assert.deepEqual([...getVisibleProductSubItems(true)], [
      'cockpit',
      'device_test',
      'submissions',
      'analytics',
    ]);

    // Webhook route remains intact and independent of project_config
    assert.deepEqual(parseAppRoute('/webhooks'), { workbench: 'product', view: 'webhooks' });
    assert.equal(buildProductSectionHref('webhooks'), '/webhooks');
    assert.equal(
      resolveActiveNavLeaf({
        workbench: 'product',
        productNav: 'webhooks',
        routeTaskKey: null,
        testHubSection: 'runs',
      }),
      'webhooks',
    );
  });

  it('AC-3: /project-config route parsing, unique active leaf, null parent group & collapsed secondary menu preservation', () => {
    assert.equal(buildProjectConfigHref(), '/project-config');
    assert.equal(buildProductSectionHref('project_config'), '/project-config');

    for (const pathname of ['/project-config', '/project-config/', '/project-config/advanced?tab=1']) {
      const parsed = parseAppRoute(pathname);
      assert.deepEqual(parsed, { workbench: 'product', view: 'project_config' });
      assert.equal(getProductNavFromRoute(parsed!), 'project_config');
      assert.equal(resolveParentGroupForRoute(parsed!), null);
    }

    const activeLeaf = resolveActiveNavLeaf({
      workbench: 'product',
      productNav: 'project_config',
      routeTaskKey: null,
      testHubSection: 'runs',
    });
    assert.equal(activeLeaf, 'project_config');
    assert.equal(resolveParentGroupForLeaf(activeLeaf), null);

    // Selecting project_config NEVER force-expands collapsed Product Workbench or Test Hub
    const collapsed = { product: false, test_hub: false };
    assert.equal(reconcileExpandedGroupsOnLeaf(collapsed, 'project_config'), collapsed);
    assert.deepEqual(reconcileExpandedGroupsOnLeaf(collapsed, 'project_config'), {
      product: false,
      test_hub: false,
    });

    // Initial expand state on /project-config deep link remains deterministic
    assert.deepEqual(
      getInitialExpandedGroups({ workbench: 'product', view: 'project_config' }),
      { product: true, test_hub: true },
    );

    // Protected server endpoints still never match SPA routing
    for (const blocked of ['/api', '/api/projects', '/mcp', '/mcp/stream']) {
      assert.equal(isProtectedServerPath(blocked), true);
      assert.equal(parseAppRoute(blocked), null);
    }
  });

  it('AC-4: Test Hub mutually-exclusive human badge & mobile bottom badge remain regression-free', () => {
    assert.deepEqual(computeTestHubHumanBadgePlacement(4, true), {
      showOnGroupHeader: false,
      showOnHumanQueueChild: true,
      count: 4,
    });
    assert.deepEqual(computeTestHubHumanBadgePlacement(4, false), {
      showOnGroupHeader: true,
      showOnHumanQueueChild: false,
      count: 4,
    });
    assert.equal(computeMobileBottomTestHubBadge(4, false), 4);
    assert.equal(computeMobileBottomTestHubBadge(4, true), 0);
  });

  it('AC-5: server SPA fallback serves index.html for /project-config while returning 404 JSON for /api* and /mcp*', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm40-spa-test-'));
    const dataDir = path.join(tmpRoot, 'data');
    const webDistDir = path.join(tmpRoot, 'web-dist');
    fs.mkdirSync(path.join(webDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, 'index.html'),
      '<!doctype html><html><body><div id="root">APM40_PROJECT_CONFIG_SHELL</div></body></html>',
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
      for (const route of ['/project-config', '/project-config/', '/knowledge', '/webhooks']) {
        const res = await instance.app.request(`http://localhost${route}`);
        assert.equal(res.status, 200, `Expected 200 for ${route}`);
        assert.match(res.headers.get('content-type') ?? '', /text\/html/i);
        const body = await res.text();
        assert.match(body, /APM40_PROJECT_CONFIG_SHELL/);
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
