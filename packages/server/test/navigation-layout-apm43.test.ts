import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import {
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
  resolveParentGroupForRoute,
} from '../../web/src/navigation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_TSX_PATH = path.resolve(__dirname, '../../web/src/App.tsx');

describe('APM-43: Move Webhook Settings from top-right header into bottom-left sidebar footer', () => {
  it('AC-1: footer admin nav strictly includes users, tokens, and webhooks adjacent to user info; admin visible, member hidden', () => {
    assert.deepEqual([...FOOTER_ADMIN_NAV_ITEMS], ['users', 'tokens', 'webhooks']);
    assert.deepEqual([...getVisibleFooterAdminNavItems(true)], ['users', 'tokens', 'webhooks']);
    assert.deepEqual([...getVisibleFooterAdminNavItems(false)], []);

    // Top-level 5 business modules and Product Workbench sub-items never contain webhooks
    assert.deepEqual([...TOP_LEVEL_NAV_MODULES], [
      'knowledge',
      'conversations',
      'pipelines',
      'product',
      'test_hub',
      'project_config',
    ]);
    assert.equal(TOP_LEVEL_NAV_MODULES.includes('webhooks' as never), false);
    for (const isAdmin of [true, false]) {
      const subItems = [...getVisibleProductSubItems(isAdmin)];
      assert.deepEqual(subItems, ['cockpit', 'device_test', 'submissions', 'analytics']);
      assert.equal(subItems.includes('webhooks' as never), false);
    }

    // Static guard: top-bar webhook buttons removed; bottom-left sidebar-footer button present
    const appSource = fs.readFileSync(APP_TSX_PATH, 'utf8');
    assert.equal(appSource.includes('topbar-webhook-settings-btn'), false);
    assert.equal(appSource.includes('mobile-webhook-settings-btn'), false);
    assert.equal(appSource.includes('data-testid="nav-webhooks-btn"'), true);
    assert.equal(appSource.includes('data-nav-leaf="webhooks"'), true);

    const footerIdx = appSource.indexOf('data-testid="sidebar-admin-nav"');
    const usersIdx = appSource.indexOf('data-testid="nav-users-btn"');
    const tokensIdx = appSource.indexOf('data-testid="nav-tokens-btn"');
    const webhooksIdx = appSource.indexOf('data-testid="nav-webhooks-btn"');
    const userSectionIdx = appSource.indexOf('data-testid="sidebar-user-section"');
    assert.ok(footerIdx > 0 && usersIdx > footerIdx);
    assert.ok(tokensIdx > usersIdx);
    assert.ok(webhooksIdx > tokensIdx);
    assert.ok(userSectionIdx > webhooksIdx);
  });

  it('AC-2: selecting webhooks resolves a single active leaf with null parent group and never force-expands collapsed secondary menus', () => {
    const activeLeaf = resolveActiveNavLeaf({
      workbench: 'product',
      productNav: 'webhooks',
      routeTaskKey: null,
      testHubSection: 'runs',
    });
    assert.equal(activeLeaf, 'webhooks');
    assert.equal(resolveParentGroupForLeaf(activeLeaf), null);

    // Collapsed Product Workbench and Test Hub groups remain collapsed when entering webhooks
    const bothCollapsed = { product: false, test_hub: false };
    assert.equal(reconcileExpandedGroupsOnLeaf(bothCollapsed, 'webhooks'), bothCollapsed);
    assert.deepEqual(reconcileExpandedGroupsOnLeaf(bothCollapsed, 'webhooks'), {
      product: false,
      test_hub: false,
    });

    const partialCollapsed = { product: false, test_hub: true };
    assert.equal(reconcileExpandedGroupsOnLeaf(partialCollapsed, 'webhooks'), partialCollapsed);
  });

  it('AC-3: /webhooks & /settings/webhooks deep links, SPA fallback, and APM-36/37/40 nav & badge rules remain regression-free', async () => {
    assert.equal(buildProductSectionHref('webhooks'), '/webhooks');
    for (const pathname of ['/webhooks', '/webhooks/', '/settings/webhooks', '/settings/webhooks/']) {
      const parsed = parseAppRoute(pathname);
      assert.deepEqual(parsed, { workbench: 'product', view: 'webhooks' });
      assert.equal(getProductNavFromRoute(parsed!), 'webhooks');
      assert.equal(resolveParentGroupForRoute(parsed!), null);
    }

    assert.deepEqual(
      getInitialExpandedGroups({ workbench: 'product', view: 'webhooks' }),
      { product: true, test_hub: true },
    );

    // Test Hub mutually-exclusive waiting-human badge rules preserved
    assert.deepEqual(computeTestHubHumanBadgePlacement(3, true), {
      showOnGroupHeader: false,
      showOnHumanQueueChild: true,
      count: 3,
    });
    assert.deepEqual(computeTestHubHumanBadgePlacement(3, false), {
      showOnGroupHeader: true,
      showOnHumanQueueChild: false,
      count: 3,
    });
    assert.equal(computeMobileBottomTestHubBadge(3, false), 3);
    assert.equal(computeMobileBottomTestHubBadge(3, true), 0);

    // Protected server paths never match SPA routing
    for (const blocked of ['/api', '/api/webhooks/human-execution/config', '/mcp', '/mcp/stream']) {
      assert.equal(isProtectedServerPath(blocked), true);
      assert.equal(parseAppRoute(blocked), null);
    }

    // Server SPA fallback serves index.html for /webhooks & /settings/webhooks
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm43-spa-test-'));
    const dataDir = path.join(tmpRoot, 'data');
    const webDistDir = path.join(tmpRoot, 'web-dist');
    fs.mkdirSync(path.join(webDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, 'index.html'),
      '<!doctype html><html><body><div id="root">APM43_WEBHOOK_NAV_SHELL</div></body></html>',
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
      for (const route of ['/webhooks', '/webhooks/', '/settings/webhooks']) {
        const res = await instance.app.request(`http://localhost${route}`);
        assert.equal(res.status, 200, `Expected 200 for ${route}`);
        assert.match(res.headers.get('content-type') ?? '', /text\/html/i);
        const body = await res.text();
        assert.match(body, /APM43_WEBHOOK_NAV_SHELL/);
      }

      for (const blocked of ['/api/unknown', '/mcp/unknown']) {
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
