import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import {
  buildProductHref,
  buildTaskHref,
  buildTestHubHref,
  buildTestRunHref,
  buildTestSuiteHref,
  isProtectedServerPath,
  parseAppRoute,
} from '../../web/src/routing.js';

describe('APM-16: Scheme A dual independent workbenches routing & SPA fallback protection', () => {
  it('1. parseAppRoute parses all Product Workbench & Test Hub Workbench routes accurately', () => {
    // Product Workbench routes
    assert.deepEqual(parseAppRoute('/'), { workbench: 'product', view: 'workspace' });
    assert.deepEqual(parseAppRoute('/workspace'), { workbench: 'product', view: 'workspace' });
    assert.deepEqual(parseAppRoute('/workspace/inbox'), { workbench: 'product', view: 'workspace' });
    assert.deepEqual(parseAppRoute('/tasks/apm-16'), {
      workbench: 'product',
      view: 'task_detail',
      taskKey: 'APM-16',
    });
    assert.deepEqual(parseAppRoute('/projects/agentpm/tasks/apm-16/'), {
      workbench: 'product',
      view: 'task_detail',
      projectId: 'agentpm',
      taskKey: 'APM-16',
    });

    // Test Hub Workbench routes
    assert.deepEqual(parseAppRoute('/test-hub'), {
      workbench: 'test_hub',
      section: 'runs',
    });
    assert.deepEqual(parseAppRoute('/test-hub/'), {
      workbench: 'test_hub',
      section: 'runs',
    });
    assert.deepEqual(parseAppRoute('/test-hub/runs'), {
      workbench: 'test_hub',
      section: 'runs',
    });
    assert.deepEqual(parseAppRoute('/test-hub/runs/tr-42'), {
      workbench: 'test_hub',
      section: 'runs',
      testTaskId: 'TR-42',
    });
    const runUuid = '50154a5b-964b-48ba-b6e8-b6eaee8ab339';
    assert.deepEqual(parseAppRoute(`/test-hub/runs/${runUuid}`), {
      workbench: 'test_hub',
      section: 'runs',
      testTaskId: runUuid,
    });
    assert.deepEqual(parseAppRoute('/test-hub/human-queue'), {
      workbench: 'test_hub',
      section: 'human_queue',
    });
    assert.deepEqual(parseAppRoute('/test-hub/human-queue/?from=badge'), {
      workbench: 'test_hub',
      section: 'human_queue',
    });
    assert.deepEqual(parseAppRoute('/test-hub/suites'), {
      workbench: 'test_hub',
      section: 'suites',
    });
    const suiteUuid = 'a1b2c3d4-e5f6-4789-9012-abcdef123456';
    assert.deepEqual(parseAppRoute(`/test-hub/suites/${suiteUuid}`), {
      workbench: 'test_hub',
      section: 'suites',
      suiteId: suiteUuid,
    });
    // Unknown /test-hub/* subpath stays inside Test Hub workbench
    assert.deepEqual(parseAppRoute('/test-hub/unknown-subpage'), {
      workbench: 'test_hub',
      section: 'runs',
    });

    // Protected server routes MUST never parse as SPA routes
    for (const protectedPath of [
      '/api',
      '/api/',
      '/api/projects',
      '/api/test-runs/TR-1',
      '/mcp',
      '/mcp/',
      '/mcp/tools',
    ]) {
      assert.equal(isProtectedServerPath(protectedPath), true);
      assert.equal(parseAppRoute(protectedPath), null);
    }
  });

  it('2. href builders produce canonical URLs for cross-workbench links and deep links', () => {
    assert.equal(buildProductHref(), '/');
    assert.equal(buildTaskHref('apm-16'), '/tasks/APM-16');
    assert.equal(buildTaskHref('apm-16', 'agentpm'), '/projects/agentpm/tasks/APM-16');
    assert.equal(buildTestHubHref(), '/test-hub/runs');
    assert.equal(buildTestHubHref('runs'), '/test-hub/runs');
    assert.equal(buildTestHubHref('human_queue'), '/test-hub/human-queue');
    assert.equal(buildTestHubHref('suites'), '/test-hub/suites');
    assert.equal(buildTestRunHref('tr-99'), '/test-hub/runs/TR-99');
    const runUuid = '50154a5b-964b-48ba-b6e8-b6eaee8ab339';
    assert.equal(buildTestRunHref(runUuid), `/test-hub/runs/${runUuid}`);
    assert.equal(
      buildTestSuiteHref('suite-abc-123'),
      '/test-hub/suites/suite-abc-123',
    );
  });

  it('3. server SPA fallback serves index.html on all Product & Test Hub deep links while blocking /api* and /mcp*', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm16-spa-test-'));
    const dataDir = path.join(tmpRoot, 'data');
    const webDistDir = path.join(tmpRoot, 'web-dist');
    fs.mkdirSync(path.join(webDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, 'index.html'),
      '<!doctype html><html><body><div id="root">APM16_DUAL_WORKBENCH_SHELL</div></body></html>',
      'utf8',
    );
    fs.writeFileSync(
      path.join(webDistDir, 'assets', 'bundle.js'),
      'console.log("apm16-bundle");',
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
      const spaRoutes = [
        '/',
        '/workspace',
        '/workspace/tasks',
        '/tasks/APM-16',
        '/projects/agentpm/tasks/APM-16',
        '/test-hub',
        '/test-hub/runs',
        '/test-hub/runs/TR-101',
        '/test-hub/human-queue',
        '/test-hub/suites',
        '/test-hub/suites/suite-001',
      ];

      for (const route of spaRoutes) {
        const res = await instance.app.request(`http://localhost${route}`);
        assert.equal(res.status, 200, `Expected 200 HTML for ${route}`);
        assert.match(res.headers.get('content-type') ?? '', /text\/html/i, `Expected HTML for ${route}`);
        const html = await res.text();
        assert.match(html, /APM16_DUAL_WORKBENCH_SHELL/, `Expected SPA shell for ${route}`);
      }

      // Root-relative static asset still served properly
      const assetRes = await instance.app.request('http://localhost/assets/bundle.js');
      assert.equal(assetRes.status, 200);
      assert.match(assetRes.headers.get('content-type') ?? '', /javascript/i);

      // /api and /api/* MUST ALWAYS return JSON 404 (never index.html)
      for (const apiPath of ['/api', '/api/', '/api/unknown-route', '/api/test-hub/fake']) {
        const res = await instance.app.request(`http://localhost${apiPath}`);
        assert.equal(res.status, 404, `Expected 404 for ${apiPath}`);
        assert.match(res.headers.get('content-type') ?? '', /application\/json/i);
        const body = await res.text();
        assert.doesNotMatch(body, /APM16_DUAL_WORKBENCH_SHELL/);
      }

      // /mcp and /mcp/* MUST NEVER serve index.html
      const mcpRoot = await instance.app.request('http://localhost/mcp');
      assert.equal(mcpRoot.status, 401);
      assert.match(mcpRoot.headers.get('content-type') ?? '', /application\/json/i);

      for (const mcpPath of ['/mcp/', '/mcp/unknown']) {
        const res = await instance.app.request(`http://localhost${mcpPath}`);
        assert.equal(res.status, 404, `Expected 404 for ${mcpPath}`);
        assert.match(res.headers.get('content-type') ?? '', /application\/json/i);
        const body = await res.text();
        assert.doesNotMatch(body, /APM16_DUAL_WORKBENCH_SHELL/);
      }
    } finally {
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
