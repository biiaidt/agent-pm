import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import {
  CONVERSATION_CHAT_STATUS_LIST,
  CONVERSATION_CHAT_STATUS_META,
  CONVERSATION_ROUTE_ACTION_META,
  CONVERSATION_ROUTE_SCENARIO_META,
  CONVERSATION_ROUTE_STATUS_META,
  applyBindingUpdateToTopicDetail,
  applyBindingUpdateToTopicSummary,
  canManageTopicChatBinding,
  getRouteActionMeta,
  getRouteStatusMeta,
  isConversationResponseForActiveProject,
  mergeTopicDetailPreservingRoutes,
  resolveDisplayTargetBot,
  resolveEffectiveChatStatus,
  shouldPromptLinkedChatClose,
  validateChatBindingForm,
} from '../../web/src/conversationsClient.js';
import { TOP_LEVEL_NAV_MODULES } from '../../web/src/navigation.js';
import type {
  ConversationTopicChatBindingDTO,
  ConversationTopicDetailDTO,
  ConversationTopicSummaryDTO,
} from '@agent-pm/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONV_VIEW_PATH = path.resolve(
  __dirname,
  '../../web/src/components/ConversationsView.tsx',
);
const CONV_DETAIL_PATH = path.resolve(
  __dirname,
  '../../web/src/components/ConversationTopicDetail.tsx',
);
const CONV_MODALS_PATH = path.resolve(
  __dirname,
  '../../web/src/components/ConversationModals.tsx',
);

function makeSampleSummary(
  overrides: Partial<ConversationTopicSummaryDTO> = {},
): ConversationTopicSummaryDTO {
  return {
    id: 'topic-apm49-1',
    project_id: 'agentpm',
    category: 'bug',
    title: '群聊拆条路由展示验证',
    summary_preview: '独立对话归属 agentpm-main',
    status: 'open',
    version: 1,
    tags: ['routing'],
    linked_task_keys: [],
    linked_task_urls: [],
    linked_knowledge_proposal_id: null,
    message_count: 2,
    sources: ['group'],
    target_bot: 'agentpm-main',
    orca_chat_id: 'chat_agentpm_001',
    chat_title: '群聊拆条路由展示验证',
    chat_status: 'active',
    source_group_id: 'group_agentpm_work',
    chat_bound_at: '2026-12-30T01:00:00.000Z',
    chat_closed_at: null,
    last_routed_at: '2026-12-30T01:05:00.000Z',
    created_by_role: 'orchestrator',
    created_by_name: 'agentpm-main',
    updated_by_role: 'orchestrator',
    updated_by_name: 'agentpm-main',
    created_at: '2026-12-30T01:00:00.000Z',
    updated_at: '2026-12-30T01:05:00.000Z',
    ...overrides,
  };
}

function makeSampleDetail(
  overrides: Partial<ConversationTopicDetailDTO> = {},
): ConversationTopicDetailDTO {
  return {
    ...makeSampleSummary(),
    summary: '完整精炼摘要内容',
    redaction_reasons: [],
    messages: [],
    revisions: [],
    routes: [
      {
        id: 'route-1',
        project_id: 'agentpm',
        source: 'group',
        source_group_id: 'group_agentpm_work',
        source_message_id: 'msg-100',
        topic_id: 'topic-apm49-1',
        scenario: 'single_topic_new',
        action: 'create_new_chat',
        target_bot: 'agentpm-main',
        orca_chat_id: 'chat_agentpm_001',
        previous_orca_chat_id: null,
        chat_title: '群聊拆条路由展示验证',
        excerpt: '纯净拆出摘录：只包含该议题内容',
        handoff_summary: null,
        status: 'sent',
        retry_count: 0,
        error_message: null,
        receipt: {},
        redaction_reasons: [],
        actor_role: 'orchestrator',
        actor_name: 'agentpm-main',
        dispatched_at: '2026-12-30T01:04:00.000Z',
        completed_at: '2026-12-30T01:05:00.000Z',
        created_at: '2026-12-30T01:04:00.000Z',
        updated_at: '2026-12-30T01:05:00.000Z',
      },
    ],
    ...overrides,
  };
}

describe('APM-49: Web Conversations independent chat binding card, route timeline, lifecycle RBAC & isolation', () => {
  it('AC-1: covers all 4 chat binding statuses, <project>-main bot default, dark-theme consistency & untouched top-level nav', () => {
    assert.deepEqual([...CONVERSATION_CHAT_STATUS_LIST], [
      'active',
      'closed',
      'unbound',
      'failed',
    ]);
    for (const status of CONVERSATION_CHAT_STATUS_LIST) {
      const meta = CONVERSATION_CHAT_STATUS_META[status];
      assert.ok(meta.label.length > 0);
      assert.ok(meta.bg.startsWith('bg-'));
      assert.ok(meta.border.startsWith('border-'));
      assert.ok(meta.text.startsWith('text-'));
      assert.ok(meta.dot.startsWith('bg-'));
    }

    assert.equal(resolveEffectiveChatStatus('active'), 'active');
    assert.equal(resolveEffectiveChatStatus('closed'), 'closed');
    assert.equal(resolveEffectiveChatStatus('unbound'), 'unbound');
    assert.equal(resolveEffectiveChatStatus('failed'), 'failed');
    assert.equal(resolveEffectiveChatStatus(null), 'unbound');
    assert.equal(resolveEffectiveChatStatus(undefined), 'unbound');

    assert.equal(resolveDisplayTargetBot('agentpm', null), 'agentpm-main');
    assert.equal(resolveDisplayTargetBot('scenevoca', '  '), 'scenevoca-main');
    assert.equal(resolveDisplayTargetBot('agentpm', 'custom-bot'), 'custom-bot');

    // Left primary navigation structure must stay 100% untouched
    assert.deepEqual([...TOP_LEVEL_NAV_MODULES], [
      'knowledge',
      'conversations',
      'pipelines',
      'product',
      'test_hub',
      'project_config',
    ]);

    // Verify zero bright/light theme regressions in Conversations UI components
    for (const filePath of [CONV_VIEW_PATH, CONV_DETAIL_PATH, CONV_MODALS_PATH]) {
      const src = fs.readFileSync(filePath, 'utf8');
      assert.equal(
        /\bbg-(?:white|gray-50|slate-50|zinc-50)\b/.test(src),
        false,
        `${path.basename(filePath)} must strictly reuse AgentPM dark theme`,
      );
    }
  });

  it('AC-2: maps all APM-48 route actions, scenarios, and statuses cleanly and preserves routes on partial detail updates', () => {
    assert.equal(CONVERSATION_ROUTE_ACTION_META.create_new_chat.shortCode, 'create_new');
    assert.equal(CONVERSATION_ROUTE_ACTION_META.send_existing_chat.shortCode, 'reuse_active');
    assert.equal(CONVERSATION_ROUTE_ACTION_META.rebuild_new_chat.shortCode, 'rebuild_closed');
    assert.equal(getRouteActionMeta('create_new_chat').label, '新建独立对话');
    assert.equal(getRouteActionMeta('send_existing_chat').label, '复用活跃会话');
    assert.equal(getRouteActionMeta('rebuild_new_chat').label, '关闭摘要重建');
    assert.equal(getRouteActionMeta('custom_future_action').shortCode, 'custom_future_action');

    assert.ok(CONVERSATION_ROUTE_SCENARIO_META.single_topic_new.label.length > 0);
    assert.ok(CONVERSATION_ROUTE_SCENARIO_META.multi_topic_split.label.length > 0);
    assert.ok(CONVERSATION_ROUTE_SCENARIO_META.resume_active.label.length > 0);
    assert.ok(CONVERSATION_ROUTE_SCENARIO_META.rebuild_closed.label.length > 0);
    assert.ok(CONVERSATION_ROUTE_SCENARIO_META.light_interaction_skip.label.length > 0);

    assert.equal(getRouteStatusMeta('sent').label, '已投递');
    assert.equal(getRouteStatusMeta('succeeded').label, '已投递');
    assert.equal(getRouteStatusMeta('failed').label, '投递失败');
    assert.equal(getRouteStatusMeta('skipped').label, '已跳过');
    assert.equal(getRouteStatusMeta('dispatched').label, '已派发');
    assert.equal(getRouteStatusMeta('planned').label, '已规划');
    assert.ok(CONVERSATION_ROUTE_STATUS_META.failed.text.includes('rose'));

    // Preserves on-demand routes when status/merge returns detail without include_routes
    const prevDetail = makeSampleDetail();
    const statusUpdatedWithoutRoutes = makeSampleDetail({
      status: 'resolved',
      version: 2,
      routes: undefined,
    });
    const merged = mergeTopicDetailPreservingRoutes(
      prevDetail,
      statusUpdatedWithoutRoutes,
    );
    assert.equal(merged.status, 'resolved');
    assert.equal(merged.routes?.length, 1);
    assert.equal(merged.routes?.[0].id, 'route-1');

    // Never leaks routes across different topics or projects
    const otherProjectDetail = makeSampleDetail({
      id: 'topic-apm49-1',
      project_id: 'other-proj',
      routes: undefined,
    });
    const crossMerged = mergeTopicDetailPreservingRoutes(prevDetail, otherProjectDetail);
    assert.equal(crossMerged.routes, undefined);
  });

  it('AC-3: enforces 4-role RBAC write gate, linked close confirmation rules, form validation, and strict project-scoped state patchers', () => {
    // 4-role RBAC matrix
    assert.equal(canManageTopicChatBinding('admin'), true);
    assert.equal(canManageTopicChatBinding('orchestrator'), true);
    assert.equal(canManageTopicChatBinding('member'), false);
    assert.equal(canManageTopicChatBinding('worker'), false);
    assert.equal(canManageTopicChatBinding(''), false);
    assert.equal(canManageTopicChatBinding(null), false);

    // Linked close prompt only when transitioning to resolved/parked with active chat
    assert.equal(shouldPromptLinkedChatClose('open', 'resolved', 'active'), true);
    assert.equal(shouldPromptLinkedChatClose('open', 'parked', 'active'), true);
    assert.equal(shouldPromptLinkedChatClose('ticketed', 'resolved', 'active'), true);
    assert.equal(shouldPromptLinkedChatClose('open', 'resolved', 'closed'), false);
    assert.equal(shouldPromptLinkedChatClose('open', 'resolved', 'unbound'), false);
    assert.equal(shouldPromptLinkedChatClose('open', 'resolved', 'failed'), false);
    assert.equal(shouldPromptLinkedChatClose('open', 'resolved', null), false);
    assert.equal(shouldPromptLinkedChatClose('open', 'ticketed', 'active'), false);
    assert.equal(shouldPromptLinkedChatClose('resolved', 'resolved', 'active'), false);

    // Form validation
    const invalidEmpty = validateChatBindingForm({
      projectId: 'agentpm',
      action: 'bind',
      orcaChatId: '   ',
      targetBot: '',
      chatTitle: '',
      sourceGroupId: '',
      reason: '',
    });
    assert.equal(invalidEmpty.ok, false);
    assert.match(invalidEmpty.error ?? '', /orca_chat_id/);

    const validDefaultBot = validateChatBindingForm({
      projectId: 'agentpm',
      action: 'rebind',
      orcaChatId: '  chat_new_777  ',
      targetBot: '   ',
      chatTitle: '  重绑后的独立对话  ',
      sourceGroupId: ' group_01 ',
      reason: ' 旧会话关闭换绑 ',
    });
    assert.equal(validDefaultBot.ok, true);
    assert.deepEqual(validDefaultBot.payload, {
      action: 'rebind',
      orca_chat_id: 'chat_new_777',
      target_bot: 'agentpm-main',
      chat_title: '重绑后的独立对话',
      source_group_id: 'group_01',
      reason: '旧会话关闭换绑',
    });

    // State patchers respect project_id + topic_id isolation
    const bindingUpdate: ConversationTopicChatBindingDTO = {
      topic_id: 'topic-apm49-1',
      project_id: 'agentpm',
      title: '群聊拆条路由展示验证',
      topic_status: 'resolved',
      target_bot: 'agentpm-main',
      orca_chat_id: 'chat_new_777',
      chat_title: '重绑后的独立对话',
      chat_status: 'closed',
      source_group_id: 'group_01',
      chat_bound_at: '2026-12-30T01:00:00.000Z',
      chat_closed_at: '2026-12-30T01:10:00.000Z',
      last_routed_at: '2026-12-30T01:05:00.000Z',
      updated_at: '2026-12-30T01:10:00.000Z',
    };

    const patchedSummary = applyBindingUpdateToTopicSummary(
      makeSampleSummary(),
      bindingUpdate,
    );
    assert.equal(patchedSummary.chat_status, 'closed');
    assert.equal(patchedSummary.orca_chat_id, 'chat_new_777');

    const foreignSummary = makeSampleSummary({ project_id: 'other-project' });
    assert.equal(
      applyBindingUpdateToTopicSummary(foreignSummary, bindingUpdate),
      foreignSummary,
    );

    const patchedDetail = applyBindingUpdateToTopicDetail(
      makeSampleDetail(),
      bindingUpdate,
    );
    assert.equal(patchedDetail.chat_status, 'closed');
    assert.equal(patchedDetail.chat_closed_at, '2026-12-30T01:10:00.000Z');
    assert.equal(patchedDetail.routes?.length, 1);
  });

  it('AC-3/AC-4/AC-6: enforces zero polling, on-demand route fetching, hidden RBAC write controls, and project-switch reset in Web source', () => {
    const viewSrc = fs.readFileSync(CONV_VIEW_PATH, 'utf8');
    const detailSrc = fs.readFileSync(CONV_DETAIL_PATH, 'utf8');
    const modalsSrc = fs.readFileSync(CONV_MODALS_PATH, 'utf8');

    // AC-4: zero setInterval polling in any Conversations component
    assert.equal(viewSrc.includes('setInterval'), false);
    assert.equal(detailSrc.includes('setInterval'), false);
    assert.equal(modalsSrc.includes('setInterval'), false);

    // AC-2/AC-4: listTopics stays lightweight (no include_routes), getTopic loads include_routes on demand
    assert.ok(viewSrc.includes('chat_status: chatStatusFilter || undefined'));
    assert.ok(viewSrc.includes('include_routes: true'));
    assert.ok(viewSrc.includes('data-testid="conv-chat-status-filter"'));

    // AC-3: project switch clears chatStatusFilter, binding modal, routes loading, and aborts routes request
    assert.ok(viewSrc.includes('routesAbortRef.current?.abort()'));
    assert.ok(viewSrc.includes('setChatStatusFilter(\'\')'));
    assert.ok(viewSrc.includes('setShowManageBinding(false)'));
    assert.ok(
      isConversationResponseForActiveProject({
        expectedProjectId: 'proj-a',
        activeProjectId: 'proj-b',
        responseProjectId: 'proj-a',
        expectedSeq: 1,
        currentSeq: 1,
        aborted: false,
      }) === false,
    );

    // AC-3/AC-6: RBAC write controls are strictly conditional on canWrite (completely hidden for member/worker)
    assert.ok(detailSrc.includes('{canWrite && ('));
    assert.ok(detailSrc.includes('data-testid="conv-binding-write-actions"'));
    assert.ok(detailSrc.includes('data-testid="conv-detail-routes-section"'));
    assert.ok(modalsSrc.includes('data-testid="conv-binding-modal"'));
    assert.ok(modalsSrc.includes('data-testid="conv-linked-close-modal"'));
  });

  it('AC-1/AC-2/AC-3: live in-process API contract verification for 4-state filter, on-demand routes, lifecycle mutations & RBAC 403', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm49-ui-contract-'));
    const dataDir = path.join(tmpRoot, 'data');

    const instance = createApp({
      dataDir,
      dbPath: path.join(dataDir, 'test.sqlite'),
      artifactsDir: path.join(dataDir, 'artifacts'),
      adminUsername: 'admin',
      adminPassword: 'test-only-local-fixture',
      silentBootstrap: true,
    });

    try {
      const tokenFile = fs.readFileSync(
        path.join(dataDir, 'bootstrap-tokens.txt'),
        'utf8',
      );
      const extract = (label: string): string => {
        const m = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(
          tokenFile,
        );
        assert.ok(m, `Missing ${label} bootstrap token`);
        return m[1];
      };
      const adminHeaders = {
        Authorization: `Bearer ${extract('ADMIN')}`,
        'Content-Type': 'application/json',
      };
      const workerHeaders = {
        Authorization: `Bearer ${extract('WORKER')}`,
        'Content-Type': 'application/json',
      };

      // Create project
      const createProjRes = await instance.app.request('http://localhost/api/projects', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          id: 'proj49',
          name: 'APM-49 UI Contract Project',
          key_prefix: 'P49',
        }),
      });
      assert.equal(createProjRes.status, 201);

      // Plan a group route and record sent -> creates active binding & route log
      const planRes = await instance.app.request(
        'http://localhost/api/projects/proj49/conversations/routes/plan',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            source: 'group',
            source_group_id: 'group_proj49_main',
            source_message_id: 'gmsg-1',
            sender: '老板',
            raw_content: '请帮我跟进独立对话卡片与路由流水展示',
            items: [
              {
                title: '独立对话卡片展示',
                category: 'requirement',
                summary: '展示 4 态绑定卡片与路由流水',
                excerpt: '请帮我跟进独立对话卡片与路由流水展示',
              },
            ],
          }),
        },
      );
      assert.equal(planRes.status, 201);
      const planJson = (await planRes.json()) as {
        routes: Array<{ route_log_id: string; topic_id: string }>;
      };
      const { route_log_id: routeLogId, topic_id: topicId } = planJson.routes[0];

      const sentRes = await instance.app.request(
        `http://localhost/api/projects/proj49/conversations/routes/${routeLogId}/result`,
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            status: 'sent',
            orca_chat_id: 'chat_proj49_001',
            chat_title: '独立对话卡片展示',
          }),
        },
      );
      assert.equal(sentRes.status, 200);

      // Filter topics by chat_status=active returns lightweight summary (no routes array)
      const listActiveRes = await instance.app.request(
        'http://localhost/api/projects/proj49/conversations/topics?chat_status=active',
        { headers: workerHeaders },
      );
      assert.equal(listActiveRes.status, 200);
      const listActiveJson = (await listActiveRes.json()) as {
        topics: Array<ConversationTopicSummaryDTO & { routes?: unknown }>;
      };
      assert.equal(listActiveJson.topics.length, 1);
      assert.equal(listActiveJson.topics[0].chat_status, 'active');
      assert.equal(listActiveJson.topics[0].target_bot, 'proj49-main');
      assert.equal(listActiveJson.topics[0].routes, undefined);

      // On-demand detail with include_routes=true returns routes
      const detailRes = await instance.app.request(
        `http://localhost/api/projects/proj49/conversations/topics/${topicId}?include_routes=true`,
        { headers: workerHeaders },
      );
      assert.equal(detailRes.status, 200);
      const detailJson = (await detailRes.json()) as ConversationTopicDetailDTO;
      assert.equal(detailJson.routes?.length, 1);
      assert.equal(detailJson.routes?.[0].action, 'create_new_chat');
      assert.equal(detailJson.routes?.[0].status, 'sent');

      // Worker cannot mutate binding (RBAC 403)
      const workerMutateRes = await instance.app.request(
        `http://localhost/api/projects/proj49/conversations/topics/${topicId}/binding`,
        {
          method: 'PUT',
          headers: workerHeaders,
          body: JSON.stringify({ action: 'close' }),
        },
      );
      assert.equal(workerMutateRes.status, 403);

      // Admin can close binding and then filter by chat_status=closed
      const closeRes = await instance.app.request(
        `http://localhost/api/projects/proj49/conversations/topics/${topicId}/binding`,
        {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify({ action: 'close', reason: '议题已收口' }),
        },
      );
      assert.equal(closeRes.status, 200);
      const closedBinding = (await closeRes.json()) as ConversationTopicChatBindingDTO;
      assert.equal(closedBinding.chat_status, 'closed');
      assert.ok(closedBinding.chat_closed_at);
    } finally {
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
