import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createApp } from '../src/app.js';

interface TestEnv {
  tmpDir: string;
  inst: ReturnType<typeof createApp>;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
}

const cleanupEnvs: Array<{ tmpDir: string; inst: ReturnType<typeof createApp> }> = [];

afterEach(() => {
  while (cleanupEnvs.length > 0) {
    const entry = cleanupEnvs.pop();
    if (entry) {
      entry.inst.close();
      fs.rmSync(entry.tmpDir, { recursive: true, force: true });
    }
  }
});

function setupEnv(): TestEnv {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm38-'));
  const inst = createApp({
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'test.sqlite'),
    artifactsDir: path.join(tmpDir, 'artifacts'),
    adminUsername: 'admin',
    adminPassword: 'test-only-local-fixture',
    silentBootstrap: true,
  });
  cleanupEnvs.push({ tmpDir, inst });
  const tokenFile = fs.readFileSync(path.join(tmpDir, 'bootstrap-tokens.txt'), 'utf8');
  const adminToken = /ADMIN \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
  const orchestratorToken = /ORCHESTRATOR \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
  const workerToken = /WORKER \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
  assert.ok(adminToken && orchestratorToken && workerToken);
  return {
    tmpDir,
    inst,
    adminToken,
    orchestratorToken,
    workerToken,
  };
}

async function reqJson(
  inst: ReturnType<typeof createApp>,
  method: string,
  urlPath: string,
  token: string,
  body?: unknown,
): Promise<{ status: number; data: any }> {
  const res = await inst.app.request(`http://localhost${urlPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

async function mcpCall(
  inst: ReturnType<typeof createApp>,
  token: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; data: any }> {
  const res = await inst.app.request('http://localhost/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    }),
  });
  const json = (await res.json()) as any;
  if (json.error) {
    return { isError: true, text: String(json.error.message ?? JSON.stringify(json.error)), data: json.error };
  }
  const result = json.result ?? {};
  const text = result.content?.[0]?.text ?? '';
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text };
  }
  return { isError: Boolean(result.isError), text, data: parsed };
}

async function createProject(env: TestEnv, id = 'scenevoca', keyPrefix = 'SV') {
  const res = await reqJson(env.inst, 'POST', '/api/projects', env.adminToken, {
    id,
    name: 'SceneVoca',
    key_prefix: keyPrefix,
    description: 'APM-38 verification project',
  });
  assert.equal(res.status, 201);
}

describe('APM-38: Human Queue Admission Hard Gate, Warning Skip Path & Post-Test Self-Check Summary', () => {
  it('AC-1: pause-for-human rejects device_verify, custom, unknown types & subjective manual device verification with 422 while allowing login/payment/auth_challenge', async () => {
    const env = setupEnv();
    await createProject(env);

    const imp = await reqJson(env.inst, 'POST', '/api/projects/scenevoca/test-suites/import', env.orchestratorToken, {
      suites: [
        {
          suite_key: 'sv-release',
          name: 'SceneVoca Release Suite',
          stages: [
            {
              stage_key: 's-coop',
              name: '受控外部配合',
              mode: 'parallel',
              cases: [
                { case_key: 'c-login', title: '受控端微信扫码登录', instructions: '拉起登录二维码' },
                { case_key: 'c-pay', title: '受控端收银台扫码支付', instructions: '拉起支付二维码' },
                { case_key: 'c-auth', title: '受控端短信二次验证', instructions: '拉起风控校验弹窗' },
              ],
            },
          ],
        },
      ],
    });
    assert.equal(imp.status, 200);
    const suiteId = imp.data.suites[0].suite_id;

    const run = await reqJson(env.inst, 'POST', '/api/projects/scenevoca/test-runs', env.orchestratorToken, {
      suite_id: suiteId,
      artifact: { version: '3.2.0', channel: 'ios-sim' },
    });
    assert.equal(run.status, 201);
    const tt = run.data.run.test_task_id;

    const claims: Record<string, string> = {};
    for (let i = 0; i < 3; i++) {
      const c = await reqJson(env.inst, 'POST', `/api/test-runs/${tt}/claim`, env.workerToken, {
        agent_name: `runner-${i}`,
        host: 'mac-mini',
      });
      assert.equal(c.status, 200);
      claims[c.data.execution.case_key] = c.data.execution.id;
    }

    // 1. Forbidden human_action_type: device_verify -> 422 HUMAN_ACTION_TYPE_FORBIDDEN
    const badDeviceVerify = await reqJson(
      env.inst,
      'POST',
      `/api/test-executions/${claims['c-login']}/pause-for-human`,
      env.workerToken,
      {
        human_action_type: 'device_verify',
        instruction_for_human: '请在受控窗口查看界面',
      },
    );
    assert.equal(badDeviceVerify.status, 422);
    assert.equal(badDeviceVerify.data.error, 'HUMAN_ACTION_TYPE_FORBIDDEN');
    assert.match(badDeviceVerify.data.message, /仅允许测试主导发起的外部授权\/支付配合/);
    assert.match(badDeviceVerify.data.message, /warning/);
    assert.deepEqual(badDeviceVerify.data.details.allowed_human_action_types, [
      'login',
      'payment',
      'auth_challenge',
    ]);

    // 2. Forbidden human_action_type: custom & unknown -> 422 HUMAN_ACTION_TYPE_FORBIDDEN
    for (const forbiddenType of ['custom', 'manual_verify', 'subjective']) {
      const res = await reqJson(
        env.inst,
        'POST',
        `/api/test-executions/${claims['c-login']}/pause-for-human`,
        env.workerToken,
        {
          human_action_type: forbiddenType,
          instruction_for_human: '请配合操作',
        },
      );
      assert.equal(res.status, 422, `expected 422 for human_action_type=${forbiddenType}`);
      assert.equal(res.data.error, 'HUMAN_ACTION_TYPE_FORBIDDEN');
    }

    // 3. Forbidden subjective / external real-device manual testing instructions (even without device_verify type!) -> 422
    const subjectivePrompts = [
      '请在个人真机装包并手测音视频与灵动岛观感',
      '请下载 APK 安装包到测试机完成安装核验',
      '请人工肉眼观感验证安全区和横屏视频渲染效果',
      's6-ios-audio-notch-landscape-video 请执行真机主观验证',
    ];
    for (const prompt of subjectivePrompts) {
      const res = await reqJson(
        env.inst,
        'POST',
        `/api/test-executions/${claims['c-login']}/pause-for-human`,
        env.workerToken,
        {
          human_action_type: 'login',
          instruction_for_human: prompt,
        },
      );
      assert.equal(res.status, 422, `expected 422 for subjective prompt: ${prompt}`);
      assert.equal(res.data.error, 'HUMAN_VERIFICATION_FORBIDDEN');
      assert.match(res.data.message, /warning/);
    }

    // 4. MCP pause_test_execution_for_human rejects device_verify cleanly with guidance
    const mcpBad = await mcpCall(env.inst, env.workerToken, 'pause_test_execution_for_human', {
      execution_id: claims['c-login'],
      human_action_type: 'device_verify',
      instruction_for_human: '请核对画面',
    });
    assert.equal(mcpBad.isError, true);
    assert.match(mcpBad.text, /login|payment|auth_challenge|warning/);

    // 5. Whitelisted active types (login / payment / auth_challenge) all succeed cleanly
    const okLogin = await reqJson(
      env.inst,
      'POST',
      `/api/test-executions/${claims['c-login']}/pause-for-human`,
      env.workerToken,
      {
        human_stage: 'awaiting_start',
        human_action_type: 'login',
        operation_guide: '点击开始任务后测试程序在桌面沙箱拉起实时二维码，请扫码授权登录，后续自动采日志验真',
        instruction_for_human: '请扫码完成登录授权',
      },
    );
    assert.equal(okLogin.status, 200);
    assert.equal(okLogin.data.execution.human_action_type, 'login');

    const okPay = await reqJson(
      env.inst,
      'POST',
      `/api/test-executions/${claims['c-pay']}/pause-for-human`,
      env.workerToken,
      {
        human_stage: 'awaiting_start',
        human_action_type: 'payment',
        operation_guide: '点击开始任务后测试程序拉起 0.01 元收银台二维码，请扫码支付，后续自动核对订单与 VIP 到账日志',
        instruction_for_human: '请扫码完成 0.01 元测试支付',
      },
    );
    assert.equal(okPay.status, 200);
    assert.equal(okPay.data.execution.human_action_type, 'payment');

    const okAuth = await reqJson(
      env.inst,
      'POST',
      `/api/test-executions/${claims['c-auth']}/pause-for-human`,
      env.workerToken,
      {
        human_stage: 'awaiting_action',
        human_action_type: 'auth_challenge',
        operation_guide: '请在测试程序拉起的风控弹窗中完成短信验证码确认',
        instruction_for_human: '请确认外部风控验证码',
      },
    );
    assert.equal(okAuth.status, 200);
    assert.equal(okAuth.data.execution.human_action_type, 'auth_challenge');
  });

  it('AC-1: import_test_suites and case/suite CRUD reject device_verify and subjective manual verification templates with 422', async () => {
    const env = setupEnv();
    await createProject(env);

    // 1. import_test_suites with checkpoint human_action_type = device_verify -> 422
    const badImport1 = await reqJson(
      env.inst,
      'POST',
      '/api/projects/scenevoca/test-suites/import',
      env.orchestratorToken,
      {
        suites: [
          {
            suite_key: 'bad-suite-1',
            name: 'Bad Suite 1',
            stages: [
              {
                stage_key: 's1',
                name: 'Stage 1',
                mode: 'serial',
                cases: [
                  {
                    case_key: 's6-ios-audio',
                    title: 'iOS Audio',
                    checkpoints: [
                      {
                        checkpoint_key: 'cp-1',
                        title: 'Check audio',
                        expected: 'Audio plays',
                        execution_mode: 'manual_signoff',
                        human_action_type: 'device_verify',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    );
    assert.equal(badImport1.status, 422);
    assert.equal(badImport1.data.error, 'HUMAN_ACTION_TYPE_FORBIDDEN');

    // 2. import_test_suites with device_verify feature_tag -> 422
    const badImport2 = await reqJson(
      env.inst,
      'POST',
      '/api/projects/scenevoca/test-suites/import',
      env.orchestratorToken,
      {
        suites: [
          {
            suite_key: 'bad-suite-2',
            name: 'Bad Suite 2',
            stages: [
              {
                stage_key: 's1',
                name: 'Stage 1',
                mode: 'serial',
                cases: [
                  {
                    case_key: 's6-tag-bad',
                    title: 'Tagged device verify',
                    feature_tags: ['ios', 'device_verify'],
                  },
                ],
              },
            ],
          },
        ],
      },
    );
    assert.equal(badImport2.status, 422);
    assert.equal(badImport2.data.error, 'HUMAN_ACTION_TYPE_FORBIDDEN');

    // 3. import_test_suites with subjective manual_signoff checkpoint -> 422 HUMAN_VERIFICATION_FORBIDDEN
    const badImport3 = await reqJson(
      env.inst,
      'POST',
      '/api/projects/scenevoca/test-suites/import',
      env.orchestratorToken,
      {
        suites: [
          {
            suite_key: 'bad-suite-3',
            name: 'Bad Suite 3',
            stages: [
              {
                stage_key: 's1',
                name: 'Stage 1',
                mode: 'serial',
                cases: [
                  {
                    case_key: 's6-ios-notch',
                    title: 'iOS 灵动岛与横屏视频',
                    checkpoints: [
                      {
                        checkpoint_key: 'cp-notch',
                        title: '人工主观观感验证灵动岛与横屏视频不遮挡',
                        action: '请真人肉眼观感验证安全区和音频播放体验',
                        expected: '视觉与听感正常',
                        verify_type: 'manual',
                        execution_mode: 'manual_signoff',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    );
    assert.equal(badImport3.status, 422);
    assert.equal(badImport3.data.error, 'HUMAN_VERIFICATION_FORBIDDEN');

    // 4. Compliant import with login/payment/auth_challenge succeeds
    const goodImport = await reqJson(
      env.inst,
      'POST',
      '/api/projects/scenevoca/test-suites/import',
      env.orchestratorToken,
      {
        suites: [
          {
            suite_key: 'good-suite',
            name: 'Compliant Suite',
            stages: [
              {
                stage_key: 's1',
                name: 'Controlled Coop',
                mode: 'serial',
                cases: [
                  {
                    case_key: 'c-qr-login',
                    title: '桌面沙箱微信扫码登录',
                    human_action_type: 'login',
                    checkpoints: [
                      {
                        checkpoint_key: 'cp-scan',
                        title: '扫码确认登录授权',
                        action: '测试程序拉起实时二维码，人类扫码授权后自动采日志验真',
                        expected: '服务端回调返回有效 token 且本地写入登录态',
                        verify_type: 'manual',
                        execution_mode: 'manual_signoff',
                        human_action_type: 'login',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    );
    assert.equal(goodImport.status, 200);
    const suiteId = goodImport.data.suites[0].suite_id;

    // 5. createCase / updateCase also enforce 422
    const suiteDetail = await reqJson(env.inst, 'GET', `/api/test-suites/${suiteId}`, env.orchestratorToken);
    const stageId = suiteDetail.data.stages[0].id;
    const badCase = await reqJson(
      env.inst,
      'POST',
      `/api/test-stages/${stageId}/cases`,
      env.orchestratorToken,
      {
        case_key: 'c-bad-direct',
        title: 'Direct bad case',
        human_action_type: 'custom',
      },
    );
    assert.equal(badCase.status, 422);
    assert.equal(badCase.data.error, 'HUMAN_ACTION_TYPE_FORBIDDEN');
  });

  it('AC-2 & AC-3: Warning skip path (with concrete skip_reason, even on evidence_required=true) passes 422 gates, converges to passed_with_warnings (release_qualified=true), rejects perfunctory skips, and builds post_test_self_check summary across status & lineage', async () => {
    const env = setupEnv();
    await createProject(env);

    const imp = await reqJson(env.inst, 'POST', '/api/projects/scenevoca/test-suites/import', env.orchestratorToken, {
      suites: [
        {
          suite_key: 'ios-sim-suite',
          name: 'SceneVoca iOS 模拟器回归',
          variants: [
            {
              variant_key: 'ios-sim-16pro',
              name: 'iOS 18 Simulator (iPhone 16 Pro)',
              params: { platform: 'ios-sim' },
            },
          ],
          stages: [
            {
              stage_key: 's-auto',
              name: '自动化核心回归',
              mode: 'parallel',
              cases: [
                {
                  case_key: 's6-ios-wechat-native-login',
                  title: 'iOS 原生微信登录',
                  feature_tags: ['auth', 'wechat-login'],
                  checkpoints: [
                    {
                      checkpoint_key: 'cp-wechat-oauth',
                      title: '拉起微信客户端完成 OAuth 授权',
                      expected: '返回微信 code 并成功换取登录态',
                      verify_type: 'ui_state',
                      execution_mode: 'automated',
                      required: true,
                      evidence_required: true,
                    },
                    {
                      checkpoint_key: 'cp-login-entry-visible',
                      title: '登录页微信登录入口按钮正常渲染',
                      expected: '页面渲染微信登录入口按钮且无崩溃',
                      verify_type: 'ui_state',
                      execution_mode: 'automated',
                      required: true,
                      evidence_required: false,
                    },
                  ],
                },
                {
                  case_key: 's6-ios-audio-notch-landscape-video',
                  title: 'iOS 真机灵动岛横屏视频与锁屏混音',
                  feature_tags: ['media', 'ios-hardware'],
                  checkpoints: [],
                },
                {
                  case_key: 's1-core-vocab',
                  title: '核心词卡学习流自动化',
                  feature_tags: ['learning'],
                  checkpoints: [
                    {
                      checkpoint_key: 'cp-card-flip',
                      title: '词卡翻面与进度保存',
                      expected: 'SQLite 本地进度写入正确',
                      verify_type: 'ui_state',
                      execution_mode: 'automated',
                      required: true,
                      evidence_required: false,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    assert.equal(imp.status, 200);
    const suiteId = imp.data.suites[0].suite_id;

    const run = await reqJson(env.inst, 'POST', '/api/projects/scenevoca/test-runs', env.orchestratorToken, {
      suite_id: suiteId,
      variant_key: 'ios-sim-16pro',
      spec_ref: 'release/v3.2.0-ios',
      artifact: { version: '3.2.0', build_number: '3201', channel: 'ios-simulator' },
    });
    assert.equal(run.status, 201);
    const tt = run.data.run.test_task_id;

    const claims: Record<string, string> = {};
    for (let i = 0; i < 3; i++) {
      const c = await reqJson(env.inst, 'POST', `/api/test-runs/${tt}/claim`, env.workerToken, {
        agent_name: `ios-bot-${i}`,
        host: 'mac-mini',
      });
      assert.equal(c.status, 200);
      claims[c.data.execution.case_key] = c.data.execution.id;
    }

    // 1. Perfunctory warning skip reasons MUST be rejected with 422!
    for (const badSkip of ['', '跳过', 'skip', '无法测试', 'ok', 'na', 'ab']) {
      const badCpWarn = await reqJson(
        env.inst,
        'POST',
        `/api/test-executions/${claims['s6-ios-wechat-native-login']}/report`,
        env.workerToken,
        {
          result: 'warning',
          summary: 'iOS 模拟器跳过微信登录',
          checkpoint_results: [
            {
              checkpoint_key: 'cp-wechat-oauth',
              status: 'warning',
              observed: '',
              skip_reason: badSkip,
              artifact_ids: [],
            },
            {
              checkpoint_key: 'cp-login-entry-visible',
              status: 'passed',
              observed: '登录页成功渲染微信登录按钮 (accessibilityId=btn_wechat_login)',
              artifact_ids: [],
            },
          ],
        },
      );
      assert.equal(badCpWarn.status, 422, `expected 422 for perfunctory skip_reason="${badSkip}"`);
      assert.equal(badCpWarn.data.error, 'CHECKPOINT_OBSERVED_INSUFFICIENT');
    }

    // Also test perfunctory top-level warning on 0-checkpoint case -> 422 WARNING_REASON_INSUFFICIENT
    const badTopWarn = await reqJson(
      env.inst,
      'POST',
      `/api/test-executions/${claims['s6-ios-audio-notch-landscape-video']}/report`,
      env.workerToken,
      {
        result: 'warning',
        summary: '跳过',
        skip_reason: '无法测试',
      },
    );
    assert.equal(badTopWarn.status, 422);
    assert.equal(badTopWarn.data.error, 'WARNING_REASON_INSUFFICIENT');

    // 2. Concrete warning skip WITH skip_reason (empty observed + evidence_required=true + no artifact_ids!) -> 200 OK!
    const okWechatWarn = await reqJson(
      env.inst,
      'POST',
      `/api/test-executions/${claims['s6-ios-wechat-native-login']}/report`,
      env.workerToken,
      {
        result: 'warning',
        summary: 'iOS 模拟器无微信且不能安装，跳过原生微信登录自动化，入口渲染已验证通过',
        checkpoint_results: [
          {
            checkpoint_key: 'cp-wechat-oauth',
            status: 'warning',
            observed: '',
            skip_reason: 'iOS 模拟器无微信且不能安装，跳过原生微信登录自动化',
            artifact_ids: [],
          },
          {
            checkpoint_key: 'cp-login-entry-visible',
            status: 'passed',
            observed: '登录页成功渲染微信登录按钮 (accessibilityId=btn_wechat_login)',
            artifact_ids: [],
          },
        ],
      },
    );
    assert.equal(okWechatWarn.status, 200);
    assert.equal(okWechatWarn.data.execution.status, 'warning');
    assert.equal(
      okWechatWarn.data.execution.skip_reason,
      'iOS 模拟器无微信且不能安装，跳过原生微信登录自动化',
    );
    assert.equal(okWechatWarn.data.execution.warning_checkpoints.length, 1);
    assert.equal(
      okWechatWarn.data.execution.warning_checkpoints[0].skip_reason,
      'iOS 模拟器无微信且不能安装，跳过原生微信登录自动化',
    );

    // 3. 0-checkpoint case warning skip with concrete skip_reason -> 200 OK
    const okNotchWarn = await reqJson(
      env.inst,
      'POST',
      `/api/test-executions/${claims['s6-ios-audio-notch-landscape-video']}/report`,
      env.workerToken,
      {
        result: 'warning',
        summary: '模拟器无法验证物理灵动岛与外放听感，跳过自动化供测后真机体验',
        skip_reason: 'iOS 模拟器无物理灵动岛硬件与真实扬声器环境，无法自动化验证锁屏混音与横屏听感',
      },
    );
    assert.equal(okNotchWarn.status, 200);
    assert.equal(okNotchWarn.data.execution.status, 'warning');

    // 4. Normal automated case passes -> run naturally converges to passed_with_warnings + release_qualified=true!
    const okCore = await reqJson(
      env.inst,
      'POST',
      `/api/test-executions/${claims['s1-core-vocab']}/report`,
      env.workerToken,
      {
        result: 'passed',
        summary: '核心词卡学习流 100% 自动通过',
        checkpoint_results: [
          {
            checkpoint_key: 'cp-card-flip',
            status: 'passed',
            observed: '完成 10 张词卡学习并校验 SQLite progress=10/10',
            artifact_ids: [],
          },
        ],
      },
    );
    assert.equal(okCore.status, 200);
    assert.equal(okCore.data.run.status, 'passed_with_warnings');
    assert.equal(okCore.data.run.release_qualified, true);

    // 5. AC-3: Verify get_test_run_status post_test_self_check aggregation
    const statusRes = await reqJson(env.inst, 'GET', `/api/test-runs/${tt}`, env.orchestratorToken);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.run.status, 'passed_with_warnings');
    assert.equal(statusRes.data.release_qualified, true);

    const selfCheck = statusRes.data.post_test_self_check;
    assert.ok(selfCheck);
    assert.equal(selfCheck.title, '测后自验提醒（Warning 跳过项）');
    assert.equal(selfCheck.total_warning_executions, 2);
    assert.equal(selfCheck.total_warning_checkpoints, 1);
    assert.equal(selfCheck.total_items, 2);
    assert.equal(selfCheck.variant_key, 'ios-sim-16pro');
    assert.equal(selfCheck.channel, 'ios-simulator');
    assert.deepEqual(selfCheck.modules.sort(), ['auth', 'ios-hardware', 'media', 'wechat-login']);

    const cpItem = selfCheck.items.find((i: any) => i.checkpoint_key === 'cp-wechat-oauth');
    assert.ok(cpItem);
    assert.equal(cpItem.item_type, 'checkpoint');
    assert.equal(cpItem.skip_reason, 'iOS 模拟器无微信且不能安装，跳过原生微信登录自动化');
    assert.equal(cpItem.variant_key, 'ios-sim-16pro');
    assert.deepEqual(cpItem.feature_tags, ['auth', 'wechat-login']);

    const execItem = selfCheck.items.find((i: any) => i.case_key === 's6-ios-audio-notch-landscape-video');
    assert.ok(execItem);
    assert.equal(execItem.item_type, 'execution');
    assert.match(execItem.skip_reason, /灵动岛/);
    assert.deepEqual(execItem.feature_tags, ['media', 'ios-hardware']);

    // 6. AC-3: Verify get_test_run_lineage also returns post_test_self_check cleanly
    const lineageRes = await reqJson(
      env.inst,
      'GET',
      `/api/test-runs/${tt}/lineage`,
      env.orchestratorToken,
    );
    assert.equal(lineageRes.status, 200);
    assert.equal(lineageRes.data.release_qualified, true);
    assert.equal(lineageRes.data.post_test_self_check.title, '测后自验提醒（Warning 跳过项）');
    assert.equal(lineageRes.data.post_test_self_check.total_items, 2);
    assert.equal(lineageRes.data.rounds[0].post_test_self_check.total_items, 2);
    assert.equal(lineageRes.data.lineages[0].post_test_self_check.total_items, 2);
  });

  it('AC-1 & AC-5: Historical DB records with legacy human_action_type (device_verify / custom) remain 100% read-only compatible across queue, status, lineage & MCP', async () => {
    const env = setupEnv();
    await createProject(env);

    const imp = await reqJson(env.inst, 'POST', '/api/projects/scenevoca/test-suites/import', env.orchestratorToken, {
      suites: [
        {
          suite_key: 'legacy-compat',
          name: 'Legacy Compat Suite',
          stages: [
            {
              stage_key: 's1',
              name: 'Stage 1',
              mode: 'parallel',
              cases: [
                { case_key: 'legacy-dev', title: '历史旧版真机记录' },
                { case_key: 'legacy-custom', title: '历史旧版自定义记录' },
              ],
            },
          ],
        },
      ],
    });
    const suiteId = imp.data.suites[0].suite_id;

    const run = await reqJson(env.inst, 'POST', '/api/projects/scenevoca/test-runs', env.orchestratorToken, {
      suite_id: suiteId,
      artifact: { version: '2.9.0' },
    });
    const tt = run.data.run.test_task_id;
    const runId = run.data.run.id;

    const c1 = await reqJson(env.inst, 'POST', `/api/test-runs/${tt}/claim`, env.workerToken, {
      agent_name: 'legacy-bot',
      host: 'mac',
    });
    const c2 = await reqJson(env.inst, 'POST', `/api/test-runs/${tt}/claim`, env.workerToken, {
      agent_name: 'legacy-bot',
      host: 'mac',
    });
    const exec1Id = c1.data.execution.id;
    const exec2Id = c2.data.execution.id;

    // Directly inject legacy pre-APM-38 rows into SQLite (simulating existing production DB rows)
    const now = new Date().toISOString();
    env.inst.db
      .prepare(
        `UPDATE test_executions
         SET status = 'waiting_for_human',
             human_stage = 'revoked',
             human_action_type = 'device_verify',
             instruction_for_human = '历史 TR-SV-49 遗留真机记录',
             paused_at = ?,
             human_revoked_at = ?,
             human_revoked_reason = 'APM-38 治理已吊销历史真机主观验证项'
         WHERE id = ?`,
      )
      .run(now, now, exec1Id);

    env.inst.db
      .prepare(
        `UPDATE test_executions
         SET status = 'passed',
             result = 'passed',
             summary = '历史自定义项已完成',
             human_action_type = 'custom',
             finished_at = ?
         WHERE id = ?`,
      )
      .run(now, exec2Id);

    // Reading human-queue (include_revoked=true), run status, execution detail, and lineage must ALL succeed cleanly!
    const revokedQueue = await reqJson(
      env.inst,
      'GET',
      '/api/test-hub/human-queue?project_id=scenevoca&human_stage=revoked&include_revoked=true',
      env.adminToken,
    );
    assert.equal(revokedQueue.status, 200);
    assert.equal(revokedQueue.data.items.length, 1);
    assert.equal(revokedQueue.data.items[0].human_action_type, 'device_verify');
    assert.equal(revokedQueue.data.items[0].human_stage, 'revoked');

    const statusRes = await reqJson(env.inst, 'GET', `/api/test-runs/${tt}`, env.adminToken);
    assert.equal(statusRes.status, 200);
    const execs = statusRes.data.stages[0].executions;
    assert.equal(execs.find((e: any) => e.id === exec1Id).human_action_type, 'device_verify');
    assert.equal(execs.find((e: any) => e.id === exec2Id).human_action_type, 'custom');

    const execDetail = await reqJson(env.inst, 'GET', `/api/test-executions/${exec1Id}`, env.adminToken);
    assert.equal(execDetail.status, 200);
    assert.equal(execDetail.data.execution.human_action_type, 'device_verify');

    const lineage = await reqJson(env.inst, 'GET', `/api/test-runs/${runId}/lineage`, env.adminToken);
    assert.equal(lineage.status, 200);
    assert.equal(lineage.data.rounds.length, 1);

    // MCP get_human_test_queue also reads legacy revoked record cleanly
    const mcpQueue = await mcpCall(env.inst, env.orchestratorToken, 'get_human_test_queue', {
      project_id: 'scenevoca',
      human_stage: 'revoked',
      include_revoked: true,
    });
    assert.equal(mcpQueue.isError, false);
    assert.equal(mcpQueue.data.items[0].human_action_type, 'device_verify');
  });
});
