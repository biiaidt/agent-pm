import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { buildZipArchive } from '../src/zip.js';
import { ApiError } from '../../web/src/api.js';
import {
  buildGlobalSkillBootstrapCommand,
  buildGlobalSkillPullCommand,
  extractZipTextFiles,
  formatGlobalSkillApiError,
  normalizeImportedBundle,
} from '../../web/src/globalSkillsClient.js';
import {
  buildGlobalSkillsHref,
  buildProductSectionHref,
  isProtectedServerPath,
  parseAppRoute,
} from '../../web/src/routing.js';
import {
  FOOTER_ADMIN_NAV_ITEMS,
  FOOTER_SYSTEM_NAV_ITEMS,
  TOP_LEVEL_NAV_MODULES,
  getInitialExpandedGroups,
  getProductNavFromRoute,
  getVisibleFooterAdminNavItems,
  getVisibleFooterSystemNavItems,
  getVisibleProductSubItems,
  reconcileExpandedGroupsOnLeaf,
  resolveActiveNavLeaf,
  resolveParentGroupForLeaf,
  resolveParentGroupForRoute,
} from '../../web/src/navigation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_TSX_PATH = path.resolve(__dirname, '../../web/src/App.tsx');

describe('APM-45: Global Skills Center Web UI, bottom-left nav placement, SPA fallback & client bundle helpers', () => {
  it('AC-1: places Global Skills immediately above Users in bottom-left sidebar footer with exact order & RBAC', () => {
    assert.deepEqual([...FOOTER_SYSTEM_NAV_ITEMS], [
      'global_skills',
      'users',
      'tokens',
      'webhooks',
    ]);
    assert.deepEqual([...getVisibleFooterSystemNavItems(true, true)], [
      'global_skills',
      'users',
      'tokens',
      'webhooks',
    ]);
    assert.deepEqual([...getVisibleFooterSystemNavItems(false, false)], [
      'global_skills',
    ]);

    // Backward-compatible admin footer & top-level 5 business modules untouched
    assert.deepEqual([...FOOTER_ADMIN_NAV_ITEMS], ['users', 'tokens', 'webhooks']);
    assert.deepEqual([...getVisibleFooterAdminNavItems(true)], ['users', 'tokens', 'webhooks']);
    assert.deepEqual([...getVisibleFooterAdminNavItems(false)], []);
    assert.deepEqual([...TOP_LEVEL_NAV_MODULES], [
      'knowledge',
      'conversations',
      'pipelines',
      'product',
      'test_hub',
      'project_config',
    ]);
    assert.equal(TOP_LEVEL_NAV_MODULES.includes('global_skills' as never), false);
    for (const isAdmin of [true, false]) {
      assert.deepEqual([...getVisibleProductSubItems(isAdmin)], [
        'cockpit',
        'device_test',
        'submissions',
        'analytics',
      ]);
    }

    // Verify strict DOM ordering inside App.tsx bottom-left footer
    const appSource = fs.readFileSync(APP_TSX_PATH, 'utf8');
    const systemNavIdx = appSource.indexOf('data-testid="sidebar-system-nav"');
    const globalSkillsIdx = appSource.indexOf('data-testid="nav-global-skills-btn"');
    const adminNavIdx = appSource.indexOf('data-testid="sidebar-admin-nav"');
    const usersIdx = appSource.indexOf('data-testid="nav-users-btn"');
    const tokensIdx = appSource.indexOf('data-testid="nav-tokens-btn"');
    const webhooksIdx = appSource.indexOf('data-testid="nav-webhooks-btn"');
    const userSectionIdx = appSource.indexOf('data-testid="sidebar-user-section"');

    assert.ok(systemNavIdx > 0, 'sidebar-system-nav must exist');
    assert.ok(globalSkillsIdx > systemNavIdx, 'nav-global-skills-btn must be inside sidebar-system-nav');
    assert.ok(adminNavIdx > globalSkillsIdx, 'sidebar-admin-nav must follow global skills');
    assert.ok(usersIdx > adminNavIdx, 'users must be immediately below global skills');
    assert.ok(tokensIdx > usersIdx, 'tokens must follow users');
    assert.ok(webhooksIdx > tokensIdx, 'webhooks must follow tokens');
    assert.ok(userSectionIdx > webhooksIdx, 'user section must be at the bottom');
    assert.equal(appSource.includes('data-nav-leaf="global_skills"'), true);
  });

  it('AC-1/AC-2: /global-skills & /global-skills/:slug resolve unique active leaf, null parent group, and preserve collapsed menus', () => {
    assert.equal(buildGlobalSkillsHref(), '/global-skills');
    assert.equal(buildGlobalSkillsHref('verify-this'), '/global-skills/verify-this');
    assert.equal(buildProductSectionHref('global_skills'), '/global-skills');

    assert.deepEqual(parseAppRoute('/global-skills'), {
      workbench: 'product',
      view: 'global_skills',
    });
    assert.deepEqual(parseAppRoute('/global-skills/'), {
      workbench: 'product',
      view: 'global_skills',
    });
    assert.deepEqual(parseAppRoute('/global-skills/verify-this'), {
      workbench: 'product',
      view: 'global_skills',
      skillSlug: 'verify-this',
    });
    assert.deepEqual(parseAppRoute('/global-skills/verify-this/'), {
      workbench: 'product',
      view: 'global_skills',
      skillSlug: 'verify-this',
    });

    const parsed = parseAppRoute('/global-skills/verify-this')!;
    assert.equal(getProductNavFromRoute(parsed), 'global_skills');
    assert.equal(resolveParentGroupForRoute(parsed), null);

    const activeLeaf = resolveActiveNavLeaf({
      workbench: 'product',
      productNav: 'global_skills',
      routeTaskKey: null,
      testHubSection: 'runs',
    });
    assert.equal(activeLeaf, 'global_skills');
    assert.equal(resolveParentGroupForLeaf(activeLeaf), null);

    // Entering global_skills NEVER expands collapsed Product Workbench or Test Hub menus
    const collapsed = { product: false, test_hub: false };
    assert.equal(reconcileExpandedGroupsOnLeaf(collapsed, 'global_skills'), collapsed);
    assert.deepEqual(reconcileExpandedGroupsOnLeaf(collapsed, 'global_skills'), {
      product: false,
      test_hub: false,
    });

    assert.deepEqual(getInitialExpandedGroups(parsed), {
      product: true,
      test_hub: true,
    });

    // Protected backend routes never match SPA router
    for (const blocked of ['/api/global-skills', '/api/global-skills/bootstrap.mjs', '/mcp']) {
      assert.equal(isProtectedServerPath(blocked), true);
      assert.equal(parseAppRoute(blocked), null);
    }
  });

  it('AC-1/AC-5: server SPA fallback serves index.html for /global-skills and /global-skills/:slug on F5 refresh', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm45-spa-test-'));
    const dataDir = path.join(tmpRoot, 'data');
    const webDistDir = path.join(tmpRoot, 'web-dist');
    fs.mkdirSync(path.join(webDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, 'index.html'),
      '<!doctype html><html><body><div id="root">APM45_GLOBAL_SKILLS_SHELL</div></body></html>',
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
      for (const route of ['/global-skills', '/global-skills/', '/global-skills/demo-skill']) {
        const res = await instance.app.request(`http://localhost${route}`);
        assert.equal(res.status, 200, `Expected 200 HTML for ${route}`);
        assert.match(res.headers.get('content-type') ?? '', /text\/html/i);
        const body = await res.text();
        assert.match(body, /APM45_GLOBAL_SKILLS_SHELL/);
      }

      // API route stays JSON/protected (not SPA HTML)
      const apiRes = await instance.app.request('http://localhost/api/global-skills');
      assert.equal(apiRes.status, 401);
      assert.match(apiRes.headers.get('content-type') ?? '', /application\/json/i);
    } finally {
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('AC-3: client zero-dependency zip & folder bundle extractor strips root dir and filters ignored/secret/binary files', async () => {
    const skillMd = [
      '---',
      'name: Demo Skill Pack',
      'description: Reusable CLI checks for local projects',
      '---',
      '',
      '# Demo Skill Pack',
      'Detailed usage instructions repeated for deflate compression coverage '.repeat(12),
    ].join('\n');

    const zipBuf = buildZipArchive([
      { name: 'demo-skill/SKILL.md', data: skillMd },
      { name: 'demo-skill/scripts/run.mjs', data: 'console.log("ok");\n' },
      { name: 'demo-skill/.git/config', data: '[core]\n' },
      { name: 'demo-skill/node_modules/pkg/index.js', data: 'module.exports = 1;\n' },
      { name: 'demo-skill/.DS_Store', data: 'junk' },
      { name: 'demo-skill/.env', data: 'API_KEY=should-not-upload\n' },
      { name: 'demo-skill/assets/logo.bin', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]) },
      { name: '__MACOSX/demo-skill/._SKILL.md', data: 'mac-resource-fork' },
    ]);

    const extracted = await extractZipTextFiles(new Uint8Array(zipBuf), 'demo-skill-v2.zip');
    assert.equal(extracted.suggestedSlug, 'demo-skill');
    assert.equal(extracted.suggestedName, 'Demo Skill Pack');
    assert.equal(extracted.suggestedSummary, 'Reusable CLI checks for local projects');
    assert.deepEqual(
      extracted.files.map((f) => f.path),
      ['SKILL.md', 'scripts/run.mjs'],
    );
    assert.ok(extracted.files[0].content.includes('Demo Skill Pack'));
    assert.ok(extracted.skipped.length >= 6);

    // Direct SKILL.md drop normalization
    const directDrop = normalizeImportedBundle([
      { relativePath: 'SKILL.md', bytes: new TextEncoder().encode(skillMd) },
    ]);
    assert.equal(directDrop.files.length, 1);
    assert.equal(directDrop.files[0].path, 'SKILL.md');
    assert.equal(directDrop.suggestedSlug, 'demo-skill-pack');
  });

  it('AC-3/AC-4: command builders generate safe all/slug/tag commands and error formatter distinguishes 409 & 422', () => {
    const pullAll = buildGlobalSkillPullCommand({
      origin: 'http://127.0.0.1:3297',
      scope: 'all',
    });
    assert.match(pullAll, /global-skills-sync\.mjs pull --all --url http:\/\/127\.0\.0\.1:3297 --target ~\/\.gemini\/skills/);

    const pullSlug = buildGlobalSkillPullCommand({
      origin: 'http://127.0.0.1:3297',
      scope: 'slug',
      slug: 'verify-this',
      targetDir: './.agents/skills',
    });
    assert.match(pullSlug, /pull verify-this --url http:\/\/127\.0\.0\.1:3297 --target \.\/\.agents\/skills/);

    const bootstrapTag = buildGlobalSkillBootstrapCommand({
      origin: 'http://127.0.0.1:3297',
      scope: 'tag',
      tag: 'qa',
    });
    assert.match(bootstrapTag, /curl -fsSL http:\/\/127\.0\.0\.1:3297\/api\/global-skills\/bootstrap\.mjs \| node -/);
    assert.match(bootstrapTag, /--token <YOUR_AGENT_PM_TOKEN>/);
    assert.match(bootstrapTag, /--tag qa/);

    const conflictErr = formatGlobalSkillApiError(
      new ApiError(409, 'Version conflict: remote is at v3', {
        code: 'VERSION_CONFLICT',
        details: { current_version: 3 },
      }),
      'fallback',
    );
    assert.equal(conflictErr.kind, 'conflict');
    assert.equal(conflictErr.currentVersion, 3);
    assert.match(conflictErr.message, /remote is at v3/);

    const secretErr = formatGlobalSkillApiError(
      new ApiError(422, 'Detected bearer token literal', {
        code: 'SECRET_LEAK_DETECTED',
        details: { rules: ['bearer_token_literal'] },
      }),
      'fallback',
    );
    assert.equal(secretErr.kind, 'secret');
    assert.deepEqual(secretErr.rules, ['bearer_token_literal']);
  });
});
