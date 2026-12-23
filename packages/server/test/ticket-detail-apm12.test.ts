import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import {
  buildTaskHref,
  isPlainLeftClick,
  parseTaskRoute,
  splitHighlightSegments,
} from '../../web/src/routing.js';

describe('APM-12: standalone Ticket detail route, SPA fallback safety & log highlight helpers', () => {
  it('1. parseTaskRoute, buildTaskHref & isPlainLeftClick handle standalone URLs and new-tab modifiers', () => {
    assert.deepEqual(parseTaskRoute('/tasks/apm-12'), { taskKey: 'APM-12' });
    assert.deepEqual(parseTaskRoute('/tasks/APM-12/'), { taskKey: 'APM-12' });
    assert.deepEqual(parseTaskRoute('/projects/agentpm/tasks/apm-12'), {
      projectId: 'agentpm',
      taskKey: 'APM-12',
    });

    // Must never match root, API routes, or MCP endpoints
    assert.equal(parseTaskRoute('/'), null);
    assert.equal(parseTaskRoute('/api/tasks/APM-12'), null);
    assert.equal(parseTaskRoute('/mcp'), null);
    assert.equal(parseTaskRoute('/mcp/tasks/APM-12'), null);

    assert.equal(buildTaskHref('apm-12'), '/tasks/APM-12');
    assert.equal(buildTaskHref('apm-12', 'agentpm'), '/projects/agentpm/tasks/APM-12');

    // Plain left click enables SPA pushState; middle/right/modifier clicks allow native new tab
    assert.equal(
      isPlainLeftClick({
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
      }),
      true,
    );
    assert.equal(
      isPlainLeftClick({
        button: 1,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
      }),
      false,
    );
    assert.equal(
      isPlainLeftClick({
        button: 0,
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
      }),
      false,
    );
    assert.equal(
      isPlainLeftClick({
        button: 0,
        metaKey: false,
        ctrlKey: true,
        shiftKey: false,
        altKey: false,
      }),
      false,
    );
  });

  it('2. splitHighlightSegments safely matches case-insensitive keywords with regex metacharacters', () => {
    const raw = '2026-12-23 [ERROR] worker(slot+2) failed with code $ERR_42? Retry [error] now';
    const segs = splitHighlightSegments(raw, '[error]');
    assert.equal(
      segs.map((s) => s.text).join(''),
      raw,
    );
    const matched = segs.filter((s) => s.matched).map((s) => s.text);
    assert.deepEqual(matched, ['[ERROR]', '[error]']);

    const specialSegs = splitHighlightSegments(raw, '$err_42?');
    assert.deepEqual(
      specialSegs.filter((s) => s.matched).map((s) => s.text),
      ['$ERR_42?'],
    );
  });

  it('3. server SPA fallback serves index.html on /tasks/:key refresh while strictly protecting /api/* and /mcp*', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm12-spa-test-'));
    const dataDir = path.join(tmpRoot, 'data');
    const webDistDir = path.join(tmpRoot, 'web-dist');
    fs.mkdirSync(path.join(webDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, 'index.html'),
      '<!doctype html><html><body><div id="root">APM12_SPA_SHELL</div></body></html>',
      'utf8',
    );
    fs.writeFileSync(
      path.join(webDistDir, 'assets', 'app.js'),
      'console.log("apm12-asset");',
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
      // Direct access / F5 refresh on /tasks/APM-12 returns SPA index.html
      const resTask = await instance.app.request('http://localhost/tasks/APM-12');
      assert.equal(resTask.status, 200);
      assert.match(resTask.headers.get('content-type') ?? '', /text\/html/i);
      assert.match(await resTask.text(), /APM12_SPA_SHELL/);

      // Project-prefixed route /projects/agentpm/tasks/APM-12 also returns SPA index.html
      const resProjTask = await instance.app.request(
        'http://localhost/projects/agentpm/tasks/APM-12',
      );
      assert.equal(resProjTask.status, 200);
      assert.match(resProjTask.headers.get('content-type') ?? '', /text\/html/i);
      assert.match(await resProjTask.text(), /APM12_SPA_SHELL/);

      // Root-relative static asset still serves JS with proper MIME type
      const resAsset = await instance.app.request('http://localhost/assets/app.js');
      assert.equal(resAsset.status, 200);
      assert.match(resAsset.headers.get('content-type') ?? '', /javascript/i);
      assert.match(await resAsset.text(), /apm12-asset/);

      // Unknown /api and /api/* routes return 404 JSON, never index.html
      const resApiRoot = await instance.app.request('http://localhost/api');
      assert.equal(resApiRoot.status, 404);
      assert.match(resApiRoot.headers.get('content-type') ?? '', /application\/json/i);

      const resApiSub = await instance.app.request('http://localhost/api/not-a-real-endpoint');
      assert.equal(resApiSub.status, 404);
      assert.match(resApiSub.headers.get('content-type') ?? '', /application\/json/i);

      // /mcp and /mcp/* never fall back to index.html
      const resMcp = await instance.app.request('http://localhost/mcp');
      assert.equal(resMcp.status, 401);
      assert.match(resMcp.headers.get('content-type') ?? '', /application\/json/i);

      const resMcpSub = await instance.app.request('http://localhost/mcp/unknown');
      assert.equal(resMcpSub.status, 404);
      assert.match(resMcpSub.headers.get('content-type') ?? '', /application\/json/i);
    } finally {
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
