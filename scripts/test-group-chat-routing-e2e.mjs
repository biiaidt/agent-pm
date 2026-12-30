#!/usr/bin/env node
/**
 * Repeatable end-to-end regression runner for APM-50 group-chat split routing.
 *
 * Modes:
 *   --mode mock       (default) Runs all 9 routing/guard/retry/idempotency assertions
 *                     against an isolated AgentPM HTTP server using a deterministic mock
 *                     Orca binary (never touches :3200 or production bots).
 *   --mode live-orca  Runs real `orca orchestration send --chat new|<id>` + `orca bot chats close`
 *                     verification on the host where `<project>-main` lives (e.g. Windows),
 *                     strictly against an isolated AgentPM server (refuses :3200).
 *
 * Usage:
 *   node scripts/test-group-chat-routing-e2e.mjs --url http://127.0.0.1:3297 --token "$ORCH_TOKEN" --project agentpm --json
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const ROUTE_CLI = path.join(REPO_ROOT, 'skills', 'agent-pm', 'scripts', 'route-group-chat.mjs');

const DEFAULT_GROUP_ID = 'bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db';

function printHelp() {
  console.log(`Usage: node scripts/test-group-chat-routing-e2e.mjs --url <ISOLATED_URL> --token <ORCH_TOKEN> [options]

Repeatable APM-50 group-chat split & independent conversation routing E2E test runner.
Safety guard: refuses port 3200 to protect live production control plane.

Options:
  --url <URL>          Isolated AgentPM base URL (e.g. http://127.0.0.1:3297) [required]
  --token <TOKEN>      Orchestrator/Admin Bearer token for the isolated server [required]
  -p, --project <ID>   Target project ID (default: agentpm)
  --group-id <ID>      Source group ID (default: ${DEFAULT_GROUP_ID})
  --target-bot <BOT>   Target main bot (default: <project>-main)
  --mode <MODE>        mock | live-orca (default: mock)
  --orca-bin <PATH>    Orca binary path for live-orca mode (default: orca)
  --json               Print structured JSON summary
  -h, --help           Show this help`);
}

function parseArgs(argv) {
  const opts = {
    url: '',
    token: '',
    project: 'agentpm',
    groupId: DEFAULT_GROUP_ID,
    targetBot: '',
    mode: 'mock',
    orcaBin: 'orca',
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (arg === '--token' && argv[i + 1]) opts.token = argv[++i];
    else if ((arg === '-p' || arg === '--project') && argv[i + 1]) opts.project = argv[++i];
    else if (arg === '--group-id' && argv[i + 1]) opts.groupId = argv[++i];
    else if (arg === '--target-bot' && argv[i + 1]) opts.targetBot = argv[++i];
    else if (arg === '--mode' && argv[i + 1]) opts.mode = argv[++i];
    else if (arg === '--orca-bin' && argv[i + 1]) opts.orcaBin = argv[++i];
    else {
      console.error(`[apm-50-e2e] Unknown or incomplete flag: ${arg}`);
      process.exit(2);
    }
  }
  return opts;
}

function assertNotProductionUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    console.error(`[apm-50-e2e] Invalid --url: ${rawUrl}`);
    process.exit(2);
  }
  const effectivePort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  if (effectivePort === '3200') {
    console.error(
      '[apm-50-e2e] Refusing to run against port 3200 (production AgentPM). Use an isolated port such as 3297.',
    );
    process.exit(2);
  }
  return rawUrl.replace(/\/+$/, '');
}

function runRouteCli(args, { envExtra = {} } = {}) {
  const proc = spawnSync(process.execPath, [ROUTE_CLI, ...args], {
    env: { ...process.env, ...envExtra },
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  });
  const stdout = String(proc.stdout || '').trim();
  const stderr = String(proc.stderr || '').trim();
  const code = typeof proc.status === 'number' ? proc.status : 1;
  let parsed = null;
  if (stdout) {
    try {
      parsed = JSON.parse(stdout);
    } catch {
      parsed = null;
    }
  }
  return { code, stdout, stderr, parsed };
}

function createMockOrcaScript(tmpDir, groupId) {
  const statePath = path.join(tmpDir, 'mock-orca-state.json');
  const scriptPath = path.join(tmpDir, 'mock-orca.mjs');
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      seq: 0,
      msgSeq: 0,
      calls: [],
      botChatsCalls: 0,
      coldStartFailedOnce: false,
      closedChats: [],
      chats: [
        {
          id: 'home-chat-seed-000',
          title: 'Home',
          lastActivityAt: 1700000000000,
          home: true,
          closed: false,
        },
        {
          id: groupId,
          title: 'AgentPM工作群',
          lastActivityAt: 1700000001000,
          home: false,
          closed: false,
        },
      ],
    }),
    'utf8',
  );

  const source = `#!/usr/bin/env node
import fs from 'node:fs';

const statePath = process.env.MOCK_ORCA_STATE_FILE;
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const argv = process.argv.slice(2);
const getFlag = (name) => {
  const idx = argv.indexOf(name);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : '';
};

// Support real Orca subcommand: orca bot chats --bot <name> [--all] --json
if (argv[0] === 'bot' && argv[1] === 'chats') {
  state.botChatsCalls = (state.botChatsCalls || 0) + 1;
  const botName = getFlag('--bot') || 'agentpm-main';
  const includeAll = argv.includes('--all');
  const chats = (state.chats || []).filter((c) => includeAll || !c.closed);
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  console.log(JSON.stringify({
    id: 'mock-chats-req-' + state.botChatsCalls,
    ok: true,
    result: { bot: botName, chats },
  }));
  process.exit(0);
}

const to = getFlag('--to');
const type = getFlag('--type');
const chat = getFlag('--chat');
const subject = getFlag('--subject');
const body = fs.readFileSync(0, 'utf8');

state.calls.push({ to, type, chat, subject, body, at: new Date().toISOString() });

if (subject.includes('[ALWAYS_FAIL]')) {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  console.error('MOCK_ORCA_TRANSPORT_UNAVAILABLE: persistent cold-start failure');
  process.exit(1);
}

if (subject.includes('[COLD_START_ONCE]') && !state.coldStartFailedOnce) {
  state.coldStartFailedOnce = true;
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  console.error('MOCK_ORCA_COLD_START_TIMEOUT: transient first attempt error');
  process.exit(1);
}

if (chat !== 'new' && state.closedChats.includes(chat)) {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  console.error('CHAT_CLOSED: target conversation ' + chat + ' is already closed');
  process.exit(1);
}

let chatId = chat;
const nowMs = Date.now() + state.seq;
if (chat === 'new') {
  state.seq += 1;
  chatId = 'orca-chat-apm50-' + String(state.seq).padStart(3, '0');
  state.chats.push({
    id: chatId,
    title: subject,
    lastActivityAt: nowMs,
    home: false,
    closed: false,
  });
} else {
  const existing = (state.chats || []).find((c) => c.id === chatId);
  if (existing) existing.lastActivityAt = nowMs;
}

state.msgSeq = (state.msgSeq || 0) + 1;
fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
// Emit exact real Orca v1.4.324 response shape WITHOUT chatId/orca_chat_id
console.log(JSON.stringify({
  ok: true,
  result: {
    messageId: 'msg_mock_' + String(state.msgSeq).padStart(4, '0'),
    next: 'Delivered.',
  },
}));
`;
  fs.writeFileSync(scriptPath, source, { mode: 0o755 });
  return { statePath, scriptPath };
}

function readMockState(statePath) {
  return JSON.parse(fs.readFileSync(statePath, 'utf8'));
}

function markMockChatClosed(statePath, chatId) {
  const state = readMockState(statePath);
  if (!state.closedChats.includes(chatId)) {
    state.closedChats.push(chatId);
  }
  const existing = (state.chats || []).find((c) => c.id === chatId);
  if (existing) {
    existing.closed = true;
  }
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
}

async function runMockE2E(opts, baseUrl, targetBot) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm-50-e2e-'));
  const { statePath, scriptPath } = createMockOrcaScript(tmpDir, opts.groupId);
  const runTag = `apm50-${Date.now()}`;
  const results = [];

  const common = [
    '-p',
    opts.project,
    '--url',
    baseUrl,
    '--token',
    opts.token,
    '--group-id',
    opts.groupId,
    '--target-bot',
    targetBot,
    '--orca-bin',
    scriptPath,
    '--retry-delay-ms',
    '10',
    '--json',
  ];
  const envExtra = { MOCK_ORCA_STATE_FILE: statePath };

  try {
    // 0. Dry-run preview: zero DB writes & zero Orca calls
    const dryRes = runRouteCli(
      [
        'route',
        ...common,
        '--source',
        'group',
        '--message-id',
        `${runTag}-dryrun`,
        '--dry-run',
        '--payload',
        JSON.stringify({
          sender: '老板',
          items: [
            {
              title: '干跑预检议题',
              category: 'discussion',
              summary: '验证干跑不落库不发车',
              excerpt: '确认干跑输出计划但零副作用',
            },
          ],
        }),
      ],
      { envExtra },
    );
    assert.equal(dryRes.code, 0, `dry-run failed: ${dryRes.stderr}`);
    assert.equal(dryRes.parsed?.dry_run, true);
    assert.equal(dryRes.parsed?.routes?.[0]?.action, 'create_new_chat');
    assert.equal(readMockState(statePath).calls.length, 0, 'dry-run must not invoke Orca');
    results.push({ scenario: '0_dry_run_zero_side_effect', passed: true });

    // 1. Single-topic new chat (even 1 substantive topic goes to independent chat)
    const singleRes = runRouteCli(
      [
        'route',
        ...common,
        '--source',
        'group',
        '--message-id',
        `${runTag}-single`,
        '--payload',
        JSON.stringify({
          sender: '老板',
          raw_content: '请在 Web 面板支持导出本月群聊路由统计报表',
          items: [
            {
              title: '群聊路由月度统计报表需求',
              category: 'requirement',
              summary: 'Web 面板新增本月群聊路由统计报表导出能力',
              excerpt: '请在 Web 面板支持导出本月群聊路由统计报表',
            },
          ],
        }),
      ],
      { envExtra },
    );
    assert.equal(singleRes.code, 0, `single-topic failed: ${singleRes.stderr}`);
    assert.equal(singleRes.parsed?.sent_count, 1);
    const singleRoute = singleRes.parsed.routes[0];
    assert.equal(singleRoute.scenario, 'single_topic_new');
    assert.equal(singleRoute.action, 'create_new_chat');
    assert.equal(singleRoute.target_bot, targetBot);
    assert.ok(singleRoute.orca_chat_id, 'single-topic must bind orca_chat_id');
    results.push({
      scenario: '1_single_topic_new',
      passed: true,
      topic_id: singleRoute.topic_id,
      orca_chat_id: singleRoute.orca_chat_id,
    });

    // 2. Multi-topic N:M split (2 unrelated topics in 1 message -> 2 distinct chats, zero bleed)
    const topicAToken = 'ONLY_TOPIC_A_CSV_STATUS_FILTER';
    const topicBToken = 'ONLY_TOPIC_B_MOBILE_44PX_HITBOX';
    const mixedRaw = `两件不相关的事：第一件 ${topicAToken} 需要按状态导出 CSV；第二件 ${topicBToken} 移动端弹窗关闭按钮热区偏小需补到 44px。`;
    const multiRes = runRouteCli(
      [
        'route',
        ...common,
        '--source',
        'group',
        '--message-id',
        `${runTag}-multi`,
        '--payload',
        JSON.stringify({
          sender: '老板',
          raw_content: mixedRaw,
          items: [
            {
              title: '[APM-50 试点] 导出接口增加按状态筛选 CSV',
              category: 'requirement',
              summary: '支持按议题状态筛选并导出 CSV 报表',
              excerpt: `请支持 ${topicAToken} 按状态导出 CSV 报表`,
              tags: ['csv', 'pilot'],
            },
            {
              title: '移动端弹窗关闭按钮热区修复',
              category: 'bug',
              summary: '移动端弹窗关闭按钮点击热区补齐至 >= 44px',
              excerpt: `修复 ${topicBToken} 移动端弹窗关闭按钮热区偏小问题`,
              tags: ['mobile', 'pilot'],
            },
          ],
        }),
      ],
      { envExtra },
    );
    assert.equal(multiRes.code, 0, `multi-topic split failed: ${multiRes.stderr}`);
    assert.equal(multiRes.parsed?.sent_count, 2);
    const [routeA, routeB] = multiRes.parsed.routes;
    assert.equal(routeA.scenario, 'multi_topic_split');
    assert.equal(routeB.scenario, 'multi_topic_split');
    assert.notEqual(routeA.topic_id, routeB.topic_id);
    assert.notEqual(routeA.orca_chat_id, routeB.orca_chat_id);
    assert.equal(routeA.target_bot, targetBot);
    assert.equal(routeB.target_bot, targetBot);

    const callsAfterMulti = readMockState(statePath).calls;
    const callA = callsAfterMulti[callsAfterMulti.length - 2];
    const callB = callsAfterMulti[callsAfterMulti.length - 1];
    assert.equal(callA.chat, 'new');
    assert.equal(callB.chat, 'new');
    assert.equal(
      callA.subject,
      '[APM-50 试点] 导出接口增加按状态筛选 CSV',
      'Bracket-tagged title must NOT be double-wrapped as [[...]]',
    );
    assert.ok(!callA.subject.startsWith('[['), 'Subject must never start with double brackets');
    assert.ok(callA.body.includes(topicAToken), 'Topic A chat must receive Topic A excerpt');
    assert.ok(!callA.body.includes(topicBToken), 'Topic A chat must NOT leak Topic B text');
    assert.ok(callB.body.includes(topicBToken), 'Topic B chat must receive Topic B excerpt');
    assert.ok(!callB.body.includes(topicAToken), 'Topic B chat must NOT leak Topic A text');
    results.push({
      scenario: '2_multi_topic_nm_split_zero_bleed',
      passed: true,
      topic_a: { topic_id: routeA.topic_id, orca_chat_id: routeA.orca_chat_id },
      topic_b: { topic_id: routeB.topic_id, orca_chat_id: routeB.orca_chat_id },
    });

    // 3. Same-topic resume hits SAME active orca_chat_id (does NOT open a new chat)
    const resumeRes = runRouteCli(
      [
        'route',
        ...common,
        '--source',
        'group',
        '--message-id',
        `${runTag}-resume-a`,
        '--payload',
        JSON.stringify({
          sender: '老板',
          items: [
            {
              topic_id: routeA.topic_id,
              excerpt: '补充一下 CSV 导出默认采用 UTF-8 with BOM 防止 Excel 乱码。',
            },
          ],
        }),
      ],
      { envExtra },
    );
    assert.equal(resumeRes.code, 0, `resume-active failed: ${resumeRes.stderr}`);
    const resumeItem = resumeRes.parsed.routes[0];
    assert.equal(resumeItem.scenario, 'resume_active');
    assert.equal(resumeItem.action, 'send_existing_chat');
    assert.equal(resumeItem.orca_chat_id, routeA.orca_chat_id);
    const callResume = readMockState(statePath).calls.at(-1);
    assert.equal(callResume.chat, routeA.orca_chat_id, 'Resume must target existing --chat <id>');
    results.push({
      scenario: '3_resume_active_same_chat_id',
      passed: true,
      topic_id: routeA.topic_id,
      orca_chat_id: resumeItem.orca_chat_id,
    });

    // 4a. Close Topic A binding explicitly -> next follow-up auto-rebuilds with concise topic.summary
    const closeRes = runRouteCli(
      [
        'binding',
        '-p',
        opts.project,
        '--url',
        baseUrl,
        '--token',
        opts.token,
        '--topic-id',
        routeA.topic_id,
        '--action',
        'close',
        '--reason',
        'APM-50 E2E manual close before rebuild verification',
        '--json',
      ],
      { envExtra },
    );
    assert.equal(closeRes.code, 0, `binding close failed: ${closeRes.stderr}`);
    assert.equal(closeRes.parsed?.binding?.chat_status, 'closed');

    const rebuildRes = runRouteCli(
      [
        'route',
        ...common,
        '--source',
        'group',
        '--message-id',
        `${runTag}-rebuild-a`,
        '--payload',
        JSON.stringify({
          sender: '老板',
          items: [
            {
              topic_id: routeA.topic_id,
              excerpt: '重启 CSV 需求，再加一列导出创建人名称。',
            },
          ],
        }),
      ],
      { envExtra },
    );
    assert.equal(rebuildRes.code, 0, `rebuild-closed failed: ${rebuildRes.stderr}`);
    const rebuildItem = rebuildRes.parsed.routes[0];
    assert.equal(rebuildItem.scenario, 'rebuild_closed');
    assert.equal(rebuildItem.action, 'rebuild_new_chat');
    assert.equal(rebuildItem.rebuilt, true);
    assert.ok(rebuildItem.orca_chat_id && rebuildItem.orca_chat_id !== routeA.orca_chat_id);
    const callRebuild = readMockState(statePath).calls.at(-1);
    assert.equal(callRebuild.chat, 'new', 'Rebuild must open --chat new');
    assert.ok(
      callRebuild.body.includes('支持按议题状态筛选并导出 CSV 报表'),
      'Rebuild body must inject concise topic.summary',
    );
    assert.ok(
      callRebuild.body.includes('再加一列导出创建人名称'),
      'Rebuild body must include latest pure excerpt',
    );
    results.push({
      scenario: '4a_rebuild_closed_with_summary',
      passed: true,
      topic_id: routeA.topic_id,
      old_chat_id: routeA.orca_chat_id,
      new_chat_id: rebuildItem.orca_chat_id,
    });

    // 4b. Mid-flight closed chat self-heal on Topic B (Orca returns CHAT_CLOSED -> auto rebuilds)
    markMockChatClosed(statePath, routeB.orca_chat_id);
    const midFlightRes = runRouteCli(
      [
        'route',
        ...common,
        '--source',
        'group',
        '--message-id',
        `${runTag}-midflight-b`,
        '--payload',
        JSON.stringify({
          sender: '老板',
          items: [
            {
              topic_id: routeB.topic_id,
              excerpt: '顺便把移动端顶部关闭按钮也检查一下 44px。',
            },
          ],
        }),
      ],
      { envExtra },
    );
    assert.equal(midFlightRes.code, 0, `mid-flight rebuild failed: ${midFlightRes.stderr}`);
    const midItem = midFlightRes.parsed.routes[0];
    assert.equal(midItem.action, 'rebuild_new_chat');
    assert.equal(midItem.rebuilt, true);
    assert.notEqual(midItem.orca_chat_id, routeB.orca_chat_id);
    results.push({
      scenario: '4b_midflight_closed_self_heal',
      passed: true,
      topic_id: routeB.topic_id,
      old_chat_id: routeB.orca_chat_id,
      new_chat_id: midItem.orca_chat_id,
    });

    // 5. Home Chat & Manual zero-trigger guard (strict 422, zero Orca sends)
    const callsBeforeHome = readMockState(statePath).calls.length;
    for (const forbiddenSource of ['home', 'manual']) {
      const guardRes = runRouteCli(
        [
          'route',
          ...common,
          '--source',
          forbiddenSource,
          '--message-id',
          `${runTag}-forbidden-${forbiddenSource}`,
          '--payload',
          JSON.stringify({
            sender: '老板',
            items: [
              {
                title: `不应触发-${forbiddenSource}`,
                category: 'discussion',
                excerpt: 'Home Chat / Manual 严禁触发群拆条',
              },
            ],
          }),
        ],
        { envExtra },
      );
      assert.notEqual(guardRes.code, 0, `${forbiddenSource} must fail`);
      assert.equal(guardRes.parsed?.status, 422);
      assert.equal(guardRes.parsed?.error, 'ROUTE_SOURCE_NOT_ALLOWED');
    }
    assert.equal(
      readMockState(statePath).calls.length,
      callsBeforeHome,
      'Home/Manual rejection must trigger zero Orca calls',
    );
    results.push({ scenario: '5_home_and_manual_zero_trigger_422', passed: true });

    // 6. Light interaction direct skip (no topic created, no Orca send)
    const callsBeforeLight = readMockState(statePath).calls.length;
    const lightRes = runRouteCli(
      [
        'route',
        ...common,
        '--source',
        'group',
        '--message-id',
        `${runTag}-light`,
        '--payload',
        JSON.stringify({
          sender: '老板',
          items: [
            {
              excerpt: '收到，辛苦了！',
              skip_light_interaction: true,
              skip_reason: '纯确认礼貌短句，群内直答不拆条',
            },
          ],
        }),
      ],
      { envExtra },
    );
    assert.equal(lightRes.code, 0, `light interaction skip failed: ${lightRes.stderr}`);
    assert.equal(lightRes.parsed?.skipped_count, 1);
    assert.equal(lightRes.parsed?.routes?.[0]?.action, 'skip_light_interaction');
    assert.equal(readMockState(statePath).calls.length, callsBeforeLight);
    results.push({ scenario: '6_light_interaction_skip', passed: true });

    // 7. Idempotency / multi-Bot duplicate prevention (same message_id -> duplicate_noop)
    const callsBeforeDup = readMockState(statePath).calls.length;
    const dupRes = runRouteCli(
      [
        'route',
        ...common,
        '--source',
        'group',
        '--message-id',
        `${runTag}-single`,
        '--payload',
        JSON.stringify({
          sender: '老板',
          items: [
            {
              title: '另一个同群 Bot 重复尝试拆条',
              category: 'requirement',
              excerpt: '请在 Web 面板支持导出本月群聊路由统计报表',
            },
          ],
        }),
      ],
      { envExtra },
    );
    assert.equal(dupRes.code, 0, `idempotent replay failed: ${dupRes.stderr}`);
    assert.equal(dupRes.parsed?.duplicate_count, 1);
    assert.equal(dupRes.parsed?.routes?.[0]?.action, 'duplicate_noop');
    assert.equal(dupRes.parsed?.routes?.[0]?.idempotent_hit, true);
    assert.equal(
      readMockState(statePath).calls.length,
      callsBeforeDup,
      'Duplicate replay must trigger zero Orca calls',
    );
    results.push({ scenario: '7_idempotency_multi_bot_duplicate_noop', passed: true });

    // 8a. Cold-start 1st failure auto-retry once -> succeeds with retry_count=1
    const retryRes = runRouteCli(
      [
        'route',
        ...common,
        '--source',
        'group',
        '--message-id',
        `${runTag}-cold-retry`,
        '--payload',
        JSON.stringify({
          sender: '老板',
          items: [
            {
              title: '冷启动自愈测试 [COLD_START_ONCE]',
              chat_title: '冷启动自愈测试 [COLD_START_ONCE]',
              category: 'ops',
              summary: '验证首次冷启动失败自动重试 1 次后成功',
              excerpt: '检查冷启动首次失败后是否自动重试 1 次并成功回写',
            },
          ],
        }),
      ],
      { envExtra },
    );
    assert.equal(retryRes.code, 0, `cold-start retry failed: ${retryRes.stderr}`);
    assert.equal(retryRes.parsed?.sent_count, 1);
    assert.equal(retryRes.parsed?.routes?.[0]?.retry_count, 1);
    results.push({
      scenario: '8a_cold_start_retry_once_recovered',
      passed: true,
      retry_count: 1,
    });

    // 8b. Persistent failure -> retries 1x, writes failed + error_message, emits ALERT on stderr
    const failRes = runRouteCli(
      [
        'route',
        ...common,
        '--source',
        'group',
        '--message-id',
        `${runTag}-always-fail`,
        '--payload',
        JSON.stringify({
          sender: '老板',
          items: [
            {
              title: '路由失败告警验证 [ALWAYS_FAIL]',
              chat_title: '路由失败告警验证 [ALWAYS_FAIL]',
              category: 'ops',
              summary: '验证连续失败回写 failed 并输出显式告警',
              excerpt: '验证发送连续失败时写回 failed 与 error_message',
            },
          ],
        }),
      ],
      { envExtra },
    );
    assert.notEqual(failRes.code, 0, 'persistent failure must exit non-zero');
    assert.equal(failRes.parsed?.failed_count, 1);
    assert.equal(failRes.parsed?.routes?.[0]?.status, 'failed');
    assert.equal(failRes.parsed?.routes?.[0]?.retry_count, 1);
    assert.ok(failRes.stderr.includes('ALERT:'), 'persistent failure must print ALERT: to stderr');
    results.push({
      scenario: '8b_persistent_failure_alert_and_writeback',
      passed: true,
      topic_id: failRes.parsed.routes[0].topic_id,
    });

    // 9. Query logs CLI verification
    const logsRes = runRouteCli(
      [
        'logs',
        '-p',
        opts.project,
        '--url',
        baseUrl,
        '--token',
        opts.token,
        '--limit',
        '50',
        '--json',
      ],
      { envExtra },
    );
    assert.equal(logsRes.code, 0, `logs query failed: ${logsRes.stderr}`);
    assert.ok(Array.isArray(logsRes.parsed?.routes) && logsRes.parsed.routes.length >= 7);
    results.push({
      scenario: '9_logs_cli_query',
      passed: true,
      logged_routes_count: logsRes.parsed.routes.length,
    });

    const summary = {
      ok: true,
      mode: 'mock',
      project_id: opts.project,
      target_bot: targetBot,
      total_checks: results.length,
      total_orca_invocations: readMockState(statePath).calls.length,
      results,
    };
    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(
        `[apm-50-e2e] PASS (${summary.total_checks}/${summary.total_checks} checks, orca_calls=${summary.total_orca_invocations})`,
      );
      for (const r of results) {
        console.log(`  ✓ ${r.scenario}`);
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runLiveOrcaE2E(opts, baseUrl, targetBot) {
  const runTag = `apm50-live-${Date.now()}`;
  const createdChatIds = [];
  const common = [
    '-p',
    opts.project,
    '--url',
    baseUrl,
    '--token',
    opts.token,
    '--group-id',
    opts.groupId,
    '--target-bot',
    targetBot,
    '--orca-bin',
    opts.orcaBin,
    '--json',
  ];

  try {
    // 1. Multi-topic N:M split -> 2 real independent chats on targetBot
    const multiRes = runRouteCli([
      'route',
      ...common,
      '--source',
      'group',
      '--message-id',
      `${runTag}-multi`,
      '--payload',
      JSON.stringify({
        sender: '老板',
        items: [
          {
            title: '[APM-50 真机实测 A] 导出 CSV 状态筛选',
            category: 'requirement',
            summary: 'APM-50 试点真机实测议题 A：导出 CSV 状态筛选',
            excerpt:
              '[APM-50 真机闭环测试 A] 请仅回复「收到议题 A 测试」即可，切勿改生产单或发群消息。',
          },
          {
            title: '[APM-50 真机实测 B] 移动端热区 44px',
            category: 'bug',
            summary: 'APM-50 试点真机实测议题 B：移动端热区 44px',
            excerpt:
              '[APM-50 真机闭环测试 B] 请仅回复「收到议题 B 测试」即可，切勿改生产单或发群消息。',
          },
        ],
      }),
    ]);
    assert.equal(multiRes.code, 0, `live multi-topic failed: ${multiRes.stderr}`);
    const [rA, rB] = multiRes.parsed.routes;
    assert.ok(rA.orca_chat_id && rB.orca_chat_id && rA.orca_chat_id !== rB.orca_chat_id);
    createdChatIds.push(rA.orca_chat_id, rB.orca_chat_id);

    // 2. Resume active Topic A -> must reuse rA.orca_chat_id
    const resumeRes = runRouteCli([
      'route',
      ...common,
      '--source',
      'group',
      '--message-id',
      `${runTag}-resume-a`,
      '--payload',
      JSON.stringify({
        sender: '老板',
        items: [
          {
            topic_id: rA.topic_id,
            excerpt: '[APM-50 续聊验真] 补充 UTF-8 BOM 编码要求，请仅回复收到即可。',
          },
        ],
      }),
    ]);
    assert.equal(resumeRes.code, 0, `live resume failed: ${resumeRes.stderr}`);
    assert.equal(resumeRes.parsed.routes[0].orca_chat_id, rA.orca_chat_id);

    // 3. Close Topic A binding + rebuild with topic.summary
    const closeBindRes = runRouteCli([
      'binding',
      '-p',
      opts.project,
      '--url',
      baseUrl,
      '--token',
      opts.token,
      '--topic-id',
      rA.topic_id,
      '--action',
      'close',
      '--reason',
      'APM-50 live close before summary rebuild',
      '--json',
    ]);
    assert.equal(closeBindRes.code, 0, `live close binding failed: ${closeBindRes.stderr}`);

    const rebuildRes = runRouteCli([
      'route',
      ...common,
      '--source',
      'group',
      '--message-id',
      `${runTag}-rebuild-a`,
      '--payload',
      JSON.stringify({
        sender: '老板',
        items: [
          {
            topic_id: rA.topic_id,
            excerpt: '[APM-50 摘要重建验真] 确认旧对话关闭后自动携带摘要新开独立对话，请仅回复收到即可。',
          },
        ],
      }),
    ]);
    assert.equal(rebuildRes.code, 0, `live rebuild failed: ${rebuildRes.stderr}`);
    const rebuiltChatId = rebuildRes.parsed.routes[0].orca_chat_id;
    assert.ok(rebuiltChatId && rebuiltChatId !== rA.orca_chat_id);
    createdChatIds.push(rebuiltChatId);

    // 4. Home Chat 422 zero-trigger guard
    const homeRes = runRouteCli([
      'route',
      ...common,
      '--source',
      'home',
      '--message-id',
      `${runTag}-home`,
      '--payload',
      JSON.stringify({
        sender: '老板',
        items: [{ title: 'Home Chat 禁止触发', excerpt: 'Home Chat 0 触发校验' }],
      }),
    ]);
    assert.notEqual(homeRes.code, 0);
    assert.equal(homeRes.parsed?.status, 422);

    const out = {
      ok: true,
      mode: 'live-orca',
      project_id: opts.project,
      target_bot: targetBot,
      topic_a: {
        topic_id: rA.topic_id,
        initial_chat_id: rA.orca_chat_id,
        rebuilt_chat_id: rebuiltChatId,
      },
      topic_b: {
        topic_id: rB.topic_id,
        chat_id: rB.orca_chat_id,
      },
      home_chat_guard: '422 ROUTE_SOURCE_NOT_ALLOWED',
      created_chat_ids: createdChatIds,
    };
    console.log(JSON.stringify(out, null, 2));
  } finally {
    if (createdChatIds.length > 0) {
      spawnSync(
        opts.orcaBin,
        ['bot', 'chats', 'close', ...createdChatIds, '--bot', targetBot, '--json'],
        { encoding: 'utf8', timeout: 20_000, windowsHide: true },
      );
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (!opts.url || !opts.token) {
    console.error('[apm-50-e2e] Both --url and --token are required. Run with --help for usage.');
    process.exit(2);
  }
  const baseUrl = assertNotProductionUrl(opts.url);
  const targetBot = opts.targetBot || `${opts.project}-main`;

  if (opts.mode === 'mock') {
    await runMockE2E(opts, baseUrl, targetBot);
  } else if (opts.mode === 'live-orca') {
    await runLiveOrcaE2E(opts, baseUrl, targetBot);
  } else {
    console.error(`[apm-50-e2e] Unknown --mode "${opts.mode}". Expected mock | live-orca.`);
    process.exit(2);
  }
}

main().catch((err) => {
  console.error(`[apm-50-e2e] FAILED: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  process.exit(1);
});
