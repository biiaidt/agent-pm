import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { ApiError } from '../../web/src/api.js';
import {
  CONVERSATION_CATEGORY_LIST,
  CONVERSATION_CATEGORY_META,
  CONVERSATION_REVISION_ACTION_LABELS,
  CONVERSATION_SOURCE_LIST,
  CONVERSATION_SOURCE_META,
  CONVERSATION_STATUS_LIST,
  CONVERSATION_STATUS_META,
  buildDefaultKnowledgeContentFromTopic,
  buildDefaultTicketDescriptionFromTopic,
  canWriteConversationTopics,
  defaultKnowledgeKindForConversationCategory,
  defaultTaskTypeForConversationCategory,
  deriveKnowledgeSlugForTopic,
  formatConversationApiError,
  isConversationResponseForActiveProject,
  parseManualDiscussionTranscript,
} from '../../web/src/conversationsClient.js';
import {
  FOOTER_ADMIN_NAV_ITEMS,
  FOOTER_SYSTEM_NAV_ITEMS,
  TOP_LEVEL_NAV_MODULES,
  getInitialExpandedGroups,
  getProductNavFromRoute,
  getVisibleFooterAdminNavItems,
  getVisibleFooterSystemNavItems,
  reconcileExpandedGroupsOnLeaf,
  resolveActiveNavLeaf,
  resolveParentGroupForLeaf,
  resolveParentGroupForRoute,
} from '../../web/src/navigation.js';
import {
  buildConversationsHref,
  buildProductSectionHref,
  isProtectedServerPath,
  parseAppRoute,
} from '../../web/src/routing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_TSX_PATH = path.resolve(__dirname, '../../web/src/App.tsx');
const CONV_VIEW_PATH = path.resolve(__dirname, '../../web/src/components/ConversationsView.tsx');

describe('APM-47: Web Conversations Archive UI, top-level navigation order, routing, RBAC & anti-polling guards', () => {
  it('AC-1: places Conversations immediately below Project Knowledge Base in strict 6-module order while keeping bottom-left footer untouched', () => {
    assert.deepEqual([...TOP_LEVEL_NAV_MODULES], [
      'knowledge',
      'conversations',
      'pipelines',
      'product',
      'test_hub',
      'project_config',
    ]);
    assert.equal(
      TOP_LEVEL_NAV_MODULES.indexOf('conversations'),
      TOP_LEVEL_NAV_MODULES.indexOf('knowledge') + 1,
    );

    // Bottom-left footer entries remain 100% unchanged
    assert.deepEqual([...FOOTER_SYSTEM_NAV_ITEMS], [
      'global_skills',
      'users',
      'tokens',
      'webhooks',
    ]);
    assert.deepEqual([...FOOTER_ADMIN_NAV_ITEMS], ['users', 'tokens', 'webhooks']);
    assert.deepEqual([...getVisibleFooterSystemNavItems(true, true)], [
      'global_skills',
      'users',
      'tokens',
      'webhooks',
    ]);
    assert.deepEqual([...getVisibleFooterAdminNavItems(false)], []);

    // Verify exact DOM ordering in App.tsx (both desktop/drawer sidebar and mobile bottom nav)
    const appSource = fs.readFileSync(APP_TSX_PATH, 'utf8');
    const knowledgeIdx = appSource.indexOf('data-testid="nav-knowledge-btn"');
    const conversationsIdx = appSource.indexOf('data-testid="nav-conversations-btn"');
    const pipelinesIdx = appSource.indexOf('data-testid="nav-pipelines-btn"');
    const productIdx = appSource.indexOf('data-testid="nav-group-product"');
    const testHubIdx = appSource.indexOf('data-testid="nav-group-testhub"');
    const projectConfigIdx = appSource.indexOf('data-testid="nav-project-config-btn"');

    assert.ok(knowledgeIdx > 0, 'nav-knowledge-btn must exist');
    assert.ok(conversationsIdx > knowledgeIdx, 'nav-conversations-btn must immediately follow knowledge');
    assert.ok(pipelinesIdx > conversationsIdx, 'nav-pipelines-btn must follow conversations');
    assert.ok(productIdx > pipelinesIdx, 'nav-group-product must follow pipelines');
    assert.ok(testHubIdx > productIdx, 'nav-group-testhub must follow product');
    assert.ok(projectConfigIdx > testHubIdx, 'nav-project-config-btn must follow test_hub');

    // Mobile bottom bar order mirrors desktop order
    const mobKnowledgeIdx = appSource.indexOf('data-testid="mobile-nav-knowledge"');
    const mobConvIdx = appSource.indexOf('data-testid="mobile-nav-conversations"');
    const mobPipeIdx = appSource.indexOf('data-testid="mobile-nav-pipelines"');
    const mobProdIdx = appSource.indexOf('data-testid="mobile-nav-product"');
    const mobTestIdx = appSource.indexOf('data-testid="mobile-nav-testhub"');
    const mobConfigIdx = appSource.indexOf('data-testid="mobile-nav-project-config"');
    assert.ok(
      mobKnowledgeIdx > 0 &&
        mobConvIdx > mobKnowledgeIdx &&
        mobPipeIdx > mobConvIdx &&
        mobProdIdx > mobPipeIdx &&
        mobTestIdx > mobProdIdx &&
        mobConfigIdx > mobTestIdx,
      'mobile bottom navigation must strictly preserve the 6-module order',
    );
  });

  it('AC-1: /conversations and /conversations/:topicId resolve unique active leaf, null parent group, and never expand collapsed secondary menus', () => {
    assert.equal(buildConversationsHref(), '/conversations');
    assert.equal(buildConversationsHref('topic-123'), '/conversations/topic-123');
    assert.equal(buildProductSectionHref('conversations'), '/conversations');

    assert.deepEqual(parseAppRoute('/conversations'), {
      workbench: 'product',
      view: 'conversations',
    });
    assert.deepEqual(parseAppRoute('/conversations/'), {
      workbench: 'product',
      view: 'conversations',
    });
    assert.deepEqual(parseAppRoute('/conversations/topic-abc-1'), {
      workbench: 'product',
      view: 'conversations',
      topicId: 'topic-abc-1',
    });
    assert.deepEqual(parseAppRoute('/conversations/topic-abc-1/'), {
      workbench: 'product',
      view: 'conversations',
      topicId: 'topic-abc-1',
    });

    const parsed = parseAppRoute('/conversations/topic-abc-1')!;
    assert.equal(getProductNavFromRoute(parsed), 'conversations');
    assert.equal(resolveParentGroupForRoute(parsed), null);

    const activeLeaf = resolveActiveNavLeaf({
      workbench: 'product',
      productNav: 'conversations',
      routeTaskKey: null,
      testHubSection: 'runs',
    });
    assert.equal(activeLeaf, 'conversations');
    assert.equal(resolveParentGroupForLeaf(activeLeaf), null);

    // Entering conversations NEVER force-expands collapsed Product Workbench or Test Hub
    const collapsed = { product: false, test_hub: false };
    assert.equal(reconcileExpandedGroupsOnLeaf(collapsed, 'conversations'), collapsed);
    assert.deepEqual(reconcileExpandedGroupsOnLeaf(collapsed, 'conversations'), {
      product: false,
      test_hub: false,
    });
    assert.deepEqual(getInitialExpandedGroups(parsed), {
      product: true,
      test_hub: true,
    });

    // Protected backend endpoints still never match SPA routes
    for (const blocked of [
      '/api/projects/agentpm/conversations/topics',
      '/api/projects/agentpm/conversations/messages',
      '/mcp',
    ]) {
      assert.equal(isProtectedServerPath(blocked), true);
      assert.equal(parseAppRoute(blocked), null);
    }
  });

  it('AC-1/AC-5: server SPA fallback serves index.html for /conversations and /conversations/:topicId on F5 refresh', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm47-spa-test-'));
    const dataDir = path.join(tmpRoot, 'data');
    const webDistDir = path.join(tmpRoot, 'web-dist');
    fs.mkdirSync(path.join(webDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, 'index.html'),
      '<!doctype html><html><body><div id="root">APM47_CONVERSATIONS_SHELL</div></body></html>',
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
      for (const route of ['/conversations', '/conversations/', '/conversations/topic-demo-1']) {
        const res = await instance.app.request(`http://localhost${route}`);
        assert.equal(res.status, 200, `Expected 200 HTML for ${route}`);
        assert.match(res.headers.get('content-type') ?? '', /text\/html/i);
        const body = await res.text();
        assert.match(body, /APM47_CONVERSATIONS_SHELL/);
      }

      const apiRes = await instance.app.request(
        'http://localhost/api/projects/agentpm/conversations/topics',
      );
      assert.equal(apiRes.status, 401);
      assert.match(apiRes.headers.get('content-type') ?? '', /application\/json/i);
    } finally {
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('AC-2/AC-3: covers full 6-category, 4-status, 3-source enums and 4-role RBAC write gate', () => {
    assert.deepEqual([...CONVERSATION_CATEGORY_LIST], [
      'requirement',
      'bug',
      'decision',
      'question',
      'ops',
      'discussion',
    ]);
    assert.deepEqual([...CONVERSATION_STATUS_LIST], [
      'open',
      'ticketed',
      'resolved',
      'parked',
    ]);
    assert.deepEqual([...CONVERSATION_SOURCE_LIST], ['group', 'home', 'manual']);

    for (const cat of CONVERSATION_CATEGORY_LIST) {
      assert.ok(CONVERSATION_CATEGORY_META[cat].label.length > 0);
      assert.ok(defaultTaskTypeForConversationCategory(cat).length > 0);
      assert.ok(defaultKnowledgeKindForConversationCategory(cat).length > 0);
    }
    for (const st of CONVERSATION_STATUS_LIST) {
      assert.ok(CONVERSATION_STATUS_META[st].label.length > 0);
    }
    for (const src of CONVERSATION_SOURCE_LIST) {
      assert.ok(CONVERSATION_SOURCE_META[src].label.length > 0);
    }
    assert.ok(CONVERSATION_REVISION_ACTION_LABELS.convert_ticket.label.length > 0);
    assert.ok(CONVERSATION_REVISION_ACTION_LABELS.promote_knowledge.label.length > 0);

    // 4-role RBAC matrix
    assert.equal(canWriteConversationTopics('admin'), true);
    assert.equal(canWriteConversationTopics('orchestrator'), true);
    assert.equal(canWriteConversationTopics('member'), false);
    assert.equal(canWriteConversationTopics('worker'), false);
    assert.equal(canWriteConversationTopics(''), false);
    assert.equal(canWriteConversationTopics(null), false);
  });

  it('AC-2/AC-4/AC-5: enforces cross-project anti-race guard and verifies zero setInterval polling in ConversationsView', () => {
    // Rejects stale sequence, aborted signal, or mismatched project_id
    assert.equal(
      isConversationResponseForActiveProject({
        expectedProjectId: 'proj-a',
        activeProjectId: 'proj-a',
        responseProjectId: 'proj-a',
        expectedSeq: 3,
        currentSeq: 3,
        aborted: false,
      }),
      true,
    );
    assert.equal(
      isConversationResponseForActiveProject({
        expectedProjectId: 'proj-a',
        activeProjectId: 'proj-b',
        responseProjectId: 'proj-a',
        expectedSeq: 3,
        currentSeq: 3,
        aborted: false,
      }),
      false,
    );
    assert.equal(
      isConversationResponseForActiveProject({
        expectedProjectId: 'proj-a',
        activeProjectId: 'proj-a',
        responseProjectId: 'proj-b',
        expectedSeq: 3,
        currentSeq: 3,
        aborted: false,
      }),
      false,
    );
    assert.equal(
      isConversationResponseForActiveProject({
        expectedProjectId: 'proj-a',
        activeProjectId: 'proj-a',
        responseProjectId: 'proj-a',
        expectedSeq: 2,
        currentSeq: 3,
        aborted: false,
      }),
      false,
    );
    assert.equal(
      isConversationResponseForActiveProject({
        expectedProjectId: 'proj-a',
        activeProjectId: 'proj-a',
        responseProjectId: 'proj-a',
        expectedSeq: 3,
        currentSeq: 3,
        aborted: true,
      }),
      false,
    );

    // Static anti-polling guardrail: ConversationsView must NEVER call setInterval
    const convViewSource = fs.readFileSync(CONV_VIEW_PATH, 'utf8');
    assert.equal(
      convViewSource.includes('setInterval'),
      false,
      'ConversationsView must not run setInterval polling that wipes unsaved drafts',
    );
    // App.tsx must mount ConversationsView keyed by activeProject.id for instant zero-leak project switch
    const appSource = fs.readFileSync(APP_TSX_PATH, 'utf8');
    assert.equal(
      appSource.includes('<ConversationsView\n                key={activeProject.id}'),
      true,
    );
  });

  it('AC-3: manual transcript parser produces deterministic idempotent batch items and helpers format pre-filled payloads & errors', () => {
    const raw = [
      '老板：今天发现暗色主题下抽屉遮挡问题，需要修复。',
      '研发：收到，顺便确认 https://example.com 文档链接不需要拆成发言人。',
      '',
      '[QA]: 请同时验证 375x812 移动端零横向溢出。',
    ].join('\n');

    const batch1 = parseManualDiscussionTranscript({
      rawText: raw,
      mode: 'auto_split',
      source: 'manual',
      defaultSender: '默认人',
      threadKey: 'weekly-sync',
      idPrefix: 'sync',
      baseTimeIso: '2026-12-30T01:00:00.000Z',
    });
    const batch2 = parseManualDiscussionTranscript({
      rawText: raw,
      mode: 'auto_split',
      source: 'manual',
      defaultSender: '默认人',
      threadKey: 'weekly-sync',
      idPrefix: 'sync',
      baseTimeIso: '2026-12-30T01:00:00.000Z',
    });

    assert.equal(batch1.length, 3);
    assert.equal(batch1[0].sender, '老板');
    assert.equal(batch1[1].sender, '研发');
    assert.equal(batch1[2].sender, 'QA');
    assert.equal(batch1[0].thread_key, 'weekly-sync');
    // Deterministic external_msg_id for idempotent re-submission
    assert.deepEqual(
      batch1.map((m) => m.external_msg_id),
      batch2.map((m) => m.external_msg_id),
    );

    const single = parseManualDiscussionTranscript({
      rawText: raw,
      mode: 'single',
      source: 'group',
      defaultSender: '主持人',
    });
    assert.equal(single.length, 1);
    assert.equal(single[0].sender, '主持人');
    assert.equal(single[0].source, 'group');

    assert.equal(deriveKnowledgeSlugForTopic('ab12-cd34-ef56-7890'), 'conv-ab12cd34ef56');

    const sampleTopic = {
      id: 'topic-1',
      project_id: 'agentpm',
      category: 'bug' as const,
      title: '移动端抽屉热区核查',
      summary_preview: '确保热区 >= 44px',
      summary: '完整议题摘要内容',
      status: 'open' as const,
      version: 2,
      tags: ['mobile'],
      linked_task_keys: [],
      linked_task_urls: [],
      linked_knowledge_proposal_id: null,
      message_count: 1,
      sources: ['group' as const],
      created_by_role: 'admin',
      created_by_name: 'admin',
      updated_by_role: 'admin',
      updated_by_name: 'admin',
      created_at: '2026-12-30T00:00:00.000Z',
      updated_at: '2026-12-30T00:00:00.000Z',
      redaction_reasons: [],
      messages: [
        {
          link_id: 'link-1',
          message_id: 'msg-1',
          external_msg_id: 'ext-1',
          source: 'group' as const,
          thread_key: 't1',
          sender: '老板',
          sent_at: '2026-12-30T00:00:00.000Z',
          excerpt: '仅保留与抽屉相关的摘录片段',
          start_offset: 0,
          end_offset: 13,
          content: '原消息完整内容包含多个议题',
          auto_labels: {
            task_keys: [],
            categories: ['bug' as const],
            primary_category: 'bug' as const,
            matched_rules: ['bug_keywords'],
          },
          redaction_reasons: [],
          linked_at: '2026-12-30T00:00:00.000Z',
        },
      ],
      revisions: [],
    };
    assert.match(buildDefaultTicketDescriptionFromTopic(sampleTopic), /仅保留与抽屉相关的摘录片段/);
    assert.match(buildDefaultKnowledgeContentFromTopic(sampleTopic), /完整议题摘要内容/);

    const alreadyErr = formatConversationApiError(
      new ApiError(409, 'Already linked', {
        code: 'TOPIC_ALREADY_TICKETED',
        details: { linked_task_keys: ['APM-99'] },
      }),
      'fallback',
    );
    assert.equal(alreadyErr.kind, 'already_ticketed');
    assert.deepEqual(alreadyErr.linkedTaskKeys, ['APM-99']);

    const secretErr = formatConversationApiError(
      new ApiError(422, 'Secret found', {
        code: 'SECRET_LEAK_DETECTED',
        details: { rules: ['apm_token'] },
      }),
      'fallback',
    );
    assert.equal(secretErr.kind, 'secret');
    assert.deepEqual(secretErr.rules, ['apm_token']);
  });
});
