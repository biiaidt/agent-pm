import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
// Provide React on globalThis for tsx classic JSX transform when SSR-testing web TSX components in Node.
(globalThis as unknown as { React?: typeof React }).React = React;
import type {
  HumanExecutionArtifactDTO,
  WaitingHumanExecutionDTO,
} from '@agent-pm/shared';
import { createApp } from '../src/app.js';
import {
  classifyHumanArtifact,
  getHumanArtifactTypeLabel,
  resolveHumanTaskArtifacts,
} from '../../web/src/humanArtifacts.js';
import { HumanArtifactList } from '../../web/src/components/HumanArtifactList.js';

const TINY_PNG_BUF = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const TINY_ZIP_BUF = Buffer.from('504b0304140000000800000000000000000000000000000000000000', 'hex');

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm34-test-'));
  const instance = createApp({
    dataDir: dir,
    dbPath: path.join(dir, 'test.sqlite'),
    artifactsDir: path.join(dir, 'artifacts'),
    adminUsername: 'admin',
    adminPassword: 'test-only-local-fixture',
    silentBootstrap: true,
  });
  const tokenFile = fs.readFileSync(path.join(dir, 'bootstrap-tokens.txt'), 'utf8');
  const adminToken = /ADMIN \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
  const orchestratorToken = /ORCHESTRATOR \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
  const workerToken = /WORKER \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
  assert.ok(adminToken && orchestratorToken && workerToken);
  return {
    app: instance.app,
    adminToken,
    orchestratorToken,
    workerToken,
    cleanup: () => {
      instance.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function reqJson(
  app: ReturnType<typeof createApp>['app'],
  method: string,
  urlPath: string,
  token: string,
  body?: unknown,
) {
  const res = await app.request(`http://localhost${urlPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, headers: res.headers, json };
}

async function mcpCall(
  app: ReturnType<typeof createApp>['app'],
  token: string,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await app.request('http://localhost/mcp', {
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
      params: { name, arguments: args },
    }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  return {
    isError: Boolean(body.result.isError),
    data: JSON.parse(body.result.content[0].text) as Record<string, unknown>,
  };
}

function makeMockWaitingItem(
  partial: Partial<WaitingHumanExecutionDTO>,
): WaitingHumanExecutionDTO {
  return {
    project_id: 'scenevoca',
    project_name: 'SceneVoca',
    test_task_id: 'TR-SV-47',
    test_run_id: 'run-47',
    run_status: 'running',
    suite_name: 'Android Release Suite',
    round: 1,
    artifact_version: '2.4.0',
    execution_id: 'exec-1',
    case_key: 's6-android-back-gesture-safe-area',
    case_title: 'Android 返回手势与安全区真机核验',
    title: 'Android 返回手势与安全区真机核验',
    stage_key: 'stage-human',
    stage_name: '真机人工验收',
    checkpoint_key: 'cp-gesture',
    waiting_checkpoint_key: 'cp-gesture',
    human_stage: 'awaiting_action',
    human_action_type: 'device_verify',
    operation_guide: '按指引完成真机验证',
    instruction_for_human: '请查看附件后反馈操作结果',
    waiting_artifact_ids: [],
    artifact_ids: [],
    artifact_urls: [],
    artifacts: [],
    human_refresh_count: 0,
    paused_at: '2026-12-26T07:00:00.000Z',
    human_started_at: '2026-12-26T07:01:00.000Z',
    human_refresh_requested_at: null,
    human_outcome: null,
    human_revoked_at: null,
    human_revoked_reason: null,
    remaining_lease_seconds: 1200,
    variant_key: null,
    spec_ref: null,
    ...partial,
  };
}

describe('APM-34: Human Queue Artifact Metadata & Categorized Rendering (AC-1 ~ AC-3)', () => {
  it('AC-1 & AC-3 (Backend): human-queue, MCP get_human_test_queue, single execution detail, run status & snapshot enrich structured artifacts while keeping artifact_ids/artifact_urls across all 4 scenarios', async () => {
    const env = createTestEnv();
    try {
      // 1. Create project, suite, parallel stage with 4 cases (image, text, mixed, binary)
      const proj = await reqJson(env.app, 'POST', '/api/projects', env.adminToken, {
        id: 'scenevoca',
        key_prefix: 'SV',
        name: 'SceneVoca',
      });
      assert.equal(proj.status, 201);

      const suiteRes = await reqJson(
        env.app,
        'POST',
        '/api/projects/scenevoca/test-suites',
        env.adminToken,
        { suite_key: 'sv-human-art', name: 'Human Artifact Suite' },
      );
      assert.equal(suiteRes.status, 201);
      const suiteId = String((suiteRes.json as { id: string }).id);

      const stageRes = await reqJson(
        env.app,
        'POST',
        `/api/test-suites/${suiteId}/stages`,
        env.adminToken,
        { stage_key: 's6-human', name: '人工真机验收', mode: 'parallel' },
      );
      assert.equal(stageRes.status, 201);
      const stageId = String((stageRes.json as { id: string }).id);

      const caseSpecs = [
        { case_key: 'c1-image-only', title: '场景1：纯图片二维码登录' },
        { case_key: 'c2-text-only', title: '场景2：纯文本手势指引（TR-SV-47 复现）' },
        { case_key: 'c3-mixed-media', title: '场景3：图片 + Markdown + JSON 混合附件' },
        { case_key: 'c4-binary-pkg', title: '场景4：Android APK 与 ZIP 安装包附件' },
      ];
      for (const cs of caseSpecs) {
        const cr = await reqJson(
          env.app,
          'POST',
          `/api/test-stages/${stageId}/cases`,
          env.adminToken,
          cs,
        );
        assert.equal(cr.status, 201);
      }

      const runRes = await reqJson(
        env.app,
        'POST',
        '/api/projects/scenevoca/test-runs',
        env.adminToken,
        { suite_id: suiteId, artifact: { version: '2.4.0-rc1' } },
      );
      assert.equal(runRes.status, 201);
      const testTaskId = String((runRes.json.run as { test_task_id: string }).test_task_id);

      // Claim all 4 parallel cases
      const execByKey = new Map<string, string>();
      for (let i = 0; i < 4; i++) {
        const claim = await reqJson(
          env.app,
          'POST',
          `/api/test-runs/${testTaskId}/claim`,
          env.workerToken,
          { agent_name: 'worker-apm34', host: 'mac-test' },
        );
        assert.equal(claim.status, 200);
        assert.equal(claim.json.status, 'assigned');
        const exec = claim.json.execution as { id: string; case_key: string };
        execByKey.set(exec.case_key, exec.id);
      }

      const upload = async (
        execId: string,
        filename: string,
        mimeType: string,
        kind: string,
        buf: Buffer,
      ) => {
        const res = await reqJson(
          env.app,
          'POST',
          `/api/test-executions/${execId}/artifacts`,
          env.workerToken,
          {
            filename,
            mime_type: mimeType,
            kind,
            content_base64: buf.toString('base64'),
          },
        );
        assert.equal(res.status, 201, `upload ${filename} failed: ${JSON.stringify(res.json)}`);
        return (res.json.artifact as { id: string; filename: string; mime_type: string; size_bytes: number });
      };

      // Scenario 1: Image only
      const exec1 = execByKey.get('c1-image-only')!;
      const imgArt = await upload(exec1, 'wechat-login-qr.png', 'image/png', 'screenshot', TINY_PNG_BUF);
      const pause1 = await reqJson(
        env.app,
        'POST',
        `/api/test-executions/${exec1}/pause-for-human`,
        env.workerToken,
        {
          human_stage: 'awaiting_action',
          human_action_type: 'login',
          instruction_for_human: '请使用微信扫描二维码登录测试账号',
          artifact_ids: [imgArt.id],
        },
      );
      assert.equal(pause1.status, 200);

      // Scenario 2: Text only (exact TR-SV-47 regression for text attachment rendering)
      const exec2 = execByKey.get('c2-text-only')!;
      const gestureGuideText =
        'Android 返回手势与安全区实测指引\n1. 从屏幕左侧边缘向右滑动触发系统返回\n2. 确认底部导航安全区不遮挡主操作按钮';
      const txtArt = await upload(
        exec2,
        'android-gesture-guide.txt',
        'text/plain',
        'other',
        Buffer.from(gestureGuideText, 'utf8'),
      );
      const pause2 = await reqJson(
        env.app,
        'POST',
        `/api/test-executions/${exec2}/pause-for-human`,
        env.workerToken,
        {
          human_stage: 'awaiting_action',
          human_action_type: 'auth_challenge',
          instruction_for_human: '请展开阅读 android-gesture-guide.txt 并完成外部风控授权校验',
          artifact_ids: [txtArt.id],
        },
      );
      assert.equal(pause2.status, 200);

      // Scenario 3: Mixed (image + markdown + json)
      const exec3 = execByKey.get('c3-mixed-media')!;
      const mixImg = await upload(exec3, 'pay-qr-live.png', 'image/png', 'screenshot', TINY_PNG_BUF);
      const mixMd = await upload(
        exec3,
        'pay-checklist.md',
        'text/markdown',
        'other',
        Buffer.from('# 支付核验清单\n- 核对订单金额 ¥0.01\n- 确认回调状态为 paid', 'utf8'),
      );
      const mixJson = await upload(
        exec3,
        'order-payload.json',
        'application/json',
        'report_json',
        Buffer.from(JSON.stringify({ order_no: 'ORD-2026-001', currency: 'CNY', amount_fen: 1 }, null, 2), 'utf8'),
      );
      const pause3 = await reqJson(
        env.app,
        'POST',
        `/api/test-executions/${exec3}/pause-for-human`,
        env.workerToken,
        {
          human_stage: 'awaiting_action',
          human_action_type: 'payment',
          instruction_for_human: '扫码支付并对照 Markdown 清单与 JSON 载荷核验',
          artifact_ids: [mixImg.id, mixMd.id, mixJson.id],
        },
      );
      assert.equal(pause3.status, 200);

      // Scenario 4: Binary packages (.apk + .zip)
      const exec4 = execByKey.get('c4-binary-pkg')!;
      const apkArt = await upload(
        exec4,
        'scenevoca-release-v2.4.0.apk',
        'application/vnd.android.package-archive',
        'other',
        TINY_ZIP_BUF,
      );
      const zipArt = await upload(
        exec4,
        'device-symbols-bundle.zip',
        'application/zip',
        'other',
        TINY_ZIP_BUF,
      );
      const pause4 = await reqJson(
        env.app,
        'POST',
        `/api/test-executions/${exec4}/pause-for-human`,
        env.workerToken,
        {
          human_stage: 'awaiting_action',
          human_action_type: 'auth_challenge',
          instruction_for_human: '请查阅受控沙箱导出的授权诊断附件并完成外部二次认证',
          artifact_ids: [apkArt.id, zipArt.id],
        },
      );
      assert.equal(pause4.status, 200);

      // Verify GET /api/test-hub/human-queue
      const queueRes = await reqJson(
        env.app,
        'GET',
        '/api/test-hub/human-queue?project_id=scenevoca',
        env.adminToken,
      );
      assert.equal(queueRes.status, 200);
      const queueItems = queueRes.json.items as WaitingHumanExecutionDTO[];
      assert.equal(queueItems.length, 4);

      const byCase = new Map(queueItems.map((i) => [i.case_key, i]));

      // Check Case 1 (pure image)
      const q1 = byCase.get('c1-image-only')!;
      assert.deepEqual(q1.artifact_ids, [imgArt.id]);
      assert.deepEqual(q1.artifact_urls, [`/api/test-artifacts/${imgArt.id}`]);
      assert.equal(q1.artifacts?.length, 1);
      assert.equal(q1.artifacts?.[0]?.id, imgArt.id);
      assert.equal(q1.artifacts?.[0]?.filename, 'wechat-login-qr.png');
      assert.equal(q1.artifacts?.[0]?.kind, 'screenshot');
      assert.equal(q1.artifacts?.[0]?.mime_type, 'image/png');
      assert.equal(q1.artifacts?.[0]?.size_bytes, TINY_PNG_BUF.byteLength);
      assert.equal(q1.artifacts?.[0]?.download_url, `/api/test-artifacts/${imgArt.id}`);
      assert.equal(q1.artifacts?.[0]?.content_url, null);

      // Check Case 2 (pure text — TR-SV-47)
      const q2 = byCase.get('c2-text-only')!;
      assert.deepEqual(q2.artifact_ids, [txtArt.id]);
      assert.deepEqual(q2.artifact_urls, [`/api/test-artifacts/${txtArt.id}`]);
      assert.equal(q2.artifacts?.length, 1);
      assert.equal(q2.artifacts?.[0]?.filename, 'android-gesture-guide.txt');
      assert.equal(q2.artifacts?.[0]?.kind, 'other');
      assert.equal(q2.artifacts?.[0]?.mime_type, 'text/plain');
      assert.equal(q2.artifacts?.[0]?.size_bytes, Buffer.byteLength(gestureGuideText, 'utf8'));
      assert.equal(q2.artifacts?.[0]?.download_url, `/api/test-artifacts/${txtArt.id}`);
      assert.equal(q2.artifacts?.[0]?.content_url, `/api/test-artifacts/${txtArt.id}/content`);

      // Check Case 3 (mixed image + md + json)
      const q3 = byCase.get('c3-mixed-media')!;
      assert.deepEqual(q3.artifact_ids, [mixImg.id, mixMd.id, mixJson.id]);
      assert.equal(q3.artifacts?.length, 3);
      assert.deepEqual(
        q3.artifacts?.map((a) => [a.filename, a.mime_type]),
        [
          ['pay-qr-live.png', 'image/png'],
          ['pay-checklist.md', 'text/markdown'],
          ['order-payload.json', 'application/json'],
        ],
      );

      // Check Case 4 (binary packages)
      const q4 = byCase.get('c4-binary-pkg')!;
      assert.deepEqual(q4.artifact_ids, [apkArt.id, zipArt.id]);
      assert.equal(q4.artifacts?.length, 2);
      assert.deepEqual(
        q4.artifacts?.map((a) => [a.filename, a.mime_type, a.content_url]),
        [
          ['scenevoca-release-v2.4.0.apk', 'application/vnd.android.package-archive', null],
          ['device-symbols-bundle.zip', 'application/zip', null],
        ],
      );

      // Verify MCP get_human_test_queue returns identical structured artifacts + legacy fields
      const mcpQueue = await mcpCall(env.app, env.orchestratorToken, 'get_human_test_queue', {
        project_id: 'scenevoca',
      });
      assert.equal(mcpQueue.isError, false);
      const mcpItems = mcpQueue.data.items as WaitingHumanExecutionDTO[];
      assert.equal(mcpItems.length, 4);
      const mcpTextCase = mcpItems.find((i) => i.case_key === 'c2-text-only');
      assert.equal(mcpTextCase?.artifacts?.[0]?.filename, 'android-gesture-guide.txt');
      assert.equal(mcpTextCase?.artifacts?.[0]?.mime_type, 'text/plain');
      assert.deepEqual(mcpTextCase?.artifact_ids, [txtArt.id]);
      assert.deepEqual(mcpTextCase?.artifact_urls, [`/api/test-artifacts/${txtArt.id}`]);

      // Verify single execution detail endpoint GET /api/test-executions/:executionId
      const detail2 = await reqJson(env.app, 'GET', `/api/test-executions/${exec2}`, env.adminToken);
      assert.equal(detail2.status, 200);
      const detailArts = detail2.json.artifacts as HumanExecutionArtifactDTO[];
      assert.equal(detailArts.length, 1);
      assert.equal(detailArts[0]?.filename, 'android-gesture-guide.txt');
      assert.equal(detailArts[0]?.mime_type, 'text/plain');
      const execDetailArts = (detail2.json.execution as { artifacts?: HumanExecutionArtifactDTO[] })
        .artifacts;
      assert.equal(execDetailArts?.[0]?.filename, 'android-gesture-guide.txt');

      // Verify run status & project snapshot also enrich waiting_human_executions[].artifacts
      const statusRes = await reqJson(
        env.app,
        'GET',
        `/api/test-runs/${testTaskId}`,
        env.adminToken,
      );
      assert.equal(statusRes.status, 200);
      const statusWaiting = statusRes.json.waiting_human_executions as WaitingHumanExecutionDTO[];
      assert.equal(statusWaiting.length, 4);
      assert.equal(
        statusWaiting.find((w) => w.case_key === 'c2-text-only')?.artifacts?.[0]?.filename,
        'android-gesture-guide.txt',
      );

      const snapRes = await reqJson(
        env.app,
        'GET',
        '/api/projects/scenevoca/snapshot',
        env.adminToken,
      );
      assert.equal(snapRes.status, 200);
      const snapWaiting = snapRes.json.waiting_human_executions as WaitingHumanExecutionDTO[];
      assert.equal(snapWaiting.length, 4);
      assert.equal(
        snapWaiting.find((w) => w.case_key === 'c4-binary-pkg')?.artifacts?.[0]?.filename,
        'scenevoca-release-v2.4.0.apk',
      );

      // Verify UTF-8 text preview API & download headers
      const contentRes = await reqJson(
        env.app,
        'GET',
        `/api/test-artifacts/${txtArt.id}/content?page=1&page_size=50`,
        env.adminToken,
      );
      assert.equal(contentRes.status, 200);
      const lines = contentRes.json.lines as Array<{ line_number: number; text: string }>;
      assert.equal(lines.length, 3);
      assert.equal(lines[0]?.text, 'Android 返回手势与安全区实测指引');
      assert.equal(lines[2]?.text, '2. 确认底部导航安全区不遮挡主操作按钮');

      // Image inline vs ?download=1 attachment
      const imgInline = await env.app.request(`http://localhost/api/test-artifacts/${imgArt.id}`, {
        headers: { Authorization: `Bearer ${env.adminToken}` },
      });
      assert.equal(imgInline.status, 200);
      assert.match(imgInline.headers.get('content-disposition') ?? '', /^inline;/);

      const imgDownload = await env.app.request(
        `http://localhost/api/test-artifacts/${imgArt.id}?download=1`,
        { headers: { Authorization: `Bearer ${env.adminToken}` } },
      );
      assert.equal(imgDownload.status, 200);
      assert.match(imgDownload.headers.get('content-disposition') ?? '', /^attachment;/);

      // Text download has UTF-8 charset and attachment disposition
      const txtDownload = await env.app.request(`http://localhost/api/test-artifacts/${txtArt.id}`, {
        headers: { Authorization: `Bearer ${env.adminToken}` },
      });
      assert.equal(txtDownload.status, 200);
      assert.match(txtDownload.headers.get('content-type') ?? '', /^text\/plain;\s*charset=utf-8/i);
      assert.match(txtDownload.headers.get('content-disposition') ?? '', /^attachment;/);
      assert.equal(await txtDownload.text(), gestureGuideText);

      // Binary APK download serves attachment & /content rejects with 415
      const apkDownload = await env.app.request(`http://localhost/api/test-artifacts/${apkArt.id}`, {
        headers: { Authorization: `Bearer ${env.adminToken}` },
      });
      assert.equal(apkDownload.status, 200);
      assert.match(apkDownload.headers.get('content-disposition') ?? '', /^attachment;/);
      assert.deepEqual(Buffer.from(await apkDownload.arrayBuffer()), TINY_ZIP_BUF);

      const apkContent = await reqJson(
        env.app,
        'GET',
        `/api/test-artifacts/${apkArt.id}/content`,
        env.adminToken,
      );
      assert.equal(apkContent.status, 415);
    } finally {
      env.cleanup();
    }
  });

  it('AC-2 & AC-3 (Frontend classification & React rendering): classifies and renders pure image, pure text, mixed, binary packages, and legacy URL fallback without ever faking human-step-1.png', () => {
    // Classification unit assertions
    assert.equal(classifyHumanArtifact('qr.png', 'image/png', 'screenshot'), 'image');
    assert.equal(classifyHumanArtifact('photo.webp', 'image/webp', 'other'), 'image');
    assert.equal(classifyHumanArtifact('android-gesture-guide.txt', 'text/plain', 'other'), 'text');
    assert.equal(classifyHumanArtifact('guide.md', 'text/markdown', 'other'), 'text');
    assert.equal(classifyHumanArtifact('payload.json', 'application/json', 'report_json'), 'text');
    // Even if kind is mistakenly 'screenshot', text/plain MUST NOT become an image!
    assert.equal(classifyHumanArtifact('notes.txt', 'text/plain', 'screenshot'), 'text');
    // SVG is blocked from inline <img> rendering
    assert.equal(classifyHumanArtifact('vector.svg', 'image/svg+xml', 'screenshot'), 'binary');
    // Binary packages
    assert.equal(classifyHumanArtifact('app.apk', 'application/vnd.android.package-archive', 'other'), 'binary');
    assert.equal(classifyHumanArtifact('app.ipa', 'application/octet-stream', 'other'), 'binary');
    assert.equal(classifyHumanArtifact('setup.exe', 'application/vnd.microsoft.portable-executable', 'other'), 'binary');
    assert.equal(classifyHumanArtifact('installer.dmg', 'application/x-apple-diskimage', 'other'), 'binary');
    assert.equal(classifyHumanArtifact('logs.zip', 'application/zip', 'other'), 'binary');

    assert.equal(getHumanArtifactTypeLabel('app.apk', 'application/vnd.android.package-archive', 'binary'), 'Android 安装包');
    assert.equal(getHumanArtifactTypeLabel('app.ipa', 'application/octet-stream', 'binary'), 'iOS 安装包');
    assert.equal(getHumanArtifactTypeLabel('setup.exe', 'application/octet-stream', 'binary'), 'Windows 安装包');
    assert.equal(getHumanArtifactTypeLabel('installer.dmg', 'application/x-apple-diskimage', 'binary'), 'macOS 安装包');
    assert.equal(getHumanArtifactTypeLabel('bundle.zip', 'application/zip', 'binary'), '压缩包');

    // Scenario 1: Pure image renders <img> with real filename and download link
    const itemImage = makeMockWaitingItem({
      waiting_artifact_ids: ['img-1'],
      artifact_ids: ['img-1'],
      artifact_urls: ['/api/test-artifacts/img-1'],
      artifacts: [
        {
          id: 'img-1',
          filename: 'wechat-login-qr.png',
          kind: 'screenshot',
          mime_type: 'image/png',
          size_bytes: 24576,
          download_url: '/api/test-artifacts/img-1',
          content_url: null,
        },
      ],
    });
    const groupedImage = resolveHumanTaskArtifacts(itemImage);
    assert.equal(groupedImage.images.length, 1);
    assert.equal(groupedImage.texts.length, 0);
    assert.equal(groupedImage.binaries.length, 0);

    const htmlImage = renderToStaticMarkup(
      React.createElement(HumanArtifactList, {
        grouped: groupedImage,
        stage: 'awaiting_action',
        isRevoked: false,
        onOpenImageGallery: () => {},
      }),
    );
    assert.match(htmlImage, /<img\b/);
    assert.match(htmlImage, /wechat-login-qr\.png/);
    assert.doesNotMatch(htmlImage, /human-step-1\.png/);
    assert.match(htmlImage, /放大查看/);
    assert.match(htmlImage, /\/api\/test-artifacts\/img-1\?download=1/);

    // Scenario 2: Pure text (android-gesture-guide.txt) renders ZERO <img> tags & has inline preview toggle
    const itemText = makeMockWaitingItem({
      waiting_artifact_ids: ['txt-1'],
      artifact_ids: ['txt-1'],
      artifact_urls: ['/api/test-artifacts/txt-1'],
      artifacts: [
        {
          id: 'txt-1',
          filename: 'android-gesture-guide.txt',
          kind: 'other',
          mime_type: 'text/plain',
          size_bytes: 420,
          download_url: '/api/test-artifacts/txt-1',
          content_url: '/api/test-artifacts/txt-1/content',
        },
      ],
    });
    const groupedText = resolveHumanTaskArtifacts(itemText);
    assert.equal(groupedText.images.length, 0);
    assert.equal(groupedText.texts.length, 1);
    assert.equal(groupedText.binaries.length, 0);

    const htmlText = renderToStaticMarkup(
      React.createElement(HumanArtifactList, {
        grouped: groupedText,
        stage: 'awaiting_action',
        isRevoked: false,
        onOpenImageGallery: () => {},
      }),
    );
    assert.doesNotMatch(htmlText, /<img\b/, 'Text artifact MUST NEVER render inside <img>');
    assert.doesNotMatch(htmlText, /human-step-1\.png/);
    assert.match(htmlText, /android-gesture-guide\.txt/);
    assert.match(htmlText, /纯文本文件/);
    assert.match(htmlText, /展开预览/);
    assert.match(htmlText, /\/api\/test-artifacts\/txt-1\?download=1/);

    // Scenario 3: Mixed image + markdown + json
    const itemMixed = makeMockWaitingItem({
      waiting_artifact_ids: ['m-img', 'm-md', 'm-json'],
      artifact_ids: ['m-img', 'm-md', 'm-json'],
      artifact_urls: [
        '/api/test-artifacts/m-img',
        '/api/test-artifacts/m-md',
        '/api/test-artifacts/m-json',
      ],
      artifacts: [
        {
          id: 'm-img',
          filename: 'pay-qr-live.png',
          kind: 'screenshot',
          mime_type: 'image/png',
          size_bytes: 18432,
          download_url: '/api/test-artifacts/m-img',
          content_url: null,
        },
        {
          id: 'm-md',
          filename: 'pay-checklist.md',
          kind: 'other',
          mime_type: 'text/markdown',
          size_bytes: 512,
          download_url: '/api/test-artifacts/m-md',
          content_url: '/api/test-artifacts/m-md/content',
        },
        {
          id: 'm-json',
          filename: 'order-payload.json',
          kind: 'report_json',
          mime_type: 'application/json',
          size_bytes: 256,
          download_url: '/api/test-artifacts/m-json',
          content_url: '/api/test-artifacts/m-json/content',
        },
      ],
    });
    const groupedMixed = resolveHumanTaskArtifacts(itemMixed);
    assert.equal(groupedMixed.images.length, 1);
    assert.equal(groupedMixed.texts.length, 2);
    assert.equal(groupedMixed.binaries.length, 0);

    const htmlMixed = renderToStaticMarkup(
      React.createElement(HumanArtifactList, {
        grouped: groupedMixed,
        stage: 'awaiting_action',
        isRevoked: false,
        onOpenImageGallery: () => {},
      }),
    );
    assert.equal((htmlMixed.match(/<img\b/g) ?? []).length, 1, 'Only the PNG should render <img>');
    assert.match(htmlMixed, /pay-qr-live\.png/);
    assert.match(htmlMixed, /pay-checklist\.md/);
    assert.match(htmlMixed, /Markdown 文档/);
    assert.match(htmlMixed, /order-payload\.json/);
    assert.match(htmlMixed, /JSON 数据/);

    // Scenario 4: Binary installer / archive packages (.apk, .ipa, .exe, .dmg, .zip)
    const itemBinary = makeMockWaitingItem({
      waiting_artifact_ids: ['b-apk', 'b-ipa', 'b-exe', 'b-dmg', 'b-zip'],
      artifact_ids: ['b-apk', 'b-ipa', 'b-exe', 'b-dmg', 'b-zip'],
      artifact_urls: [
        '/api/test-artifacts/b-apk',
        '/api/test-artifacts/b-ipa',
        '/api/test-artifacts/b-exe',
        '/api/test-artifacts/b-dmg',
        '/api/test-artifacts/b-zip',
      ],
      artifacts: [
        {
          id: 'b-apk',
          filename: 'scenevoca-v2.4.apk',
          kind: 'other',
          mime_type: 'application/vnd.android.package-archive',
          size_bytes: 45_120_000,
          download_url: '/api/test-artifacts/b-apk',
          content_url: null,
        },
        {
          id: 'b-ipa',
          filename: 'scenevoca-v2.4.ipa',
          kind: 'other',
          mime_type: 'application/octet-stream',
          size_bytes: 52_000_000,
          download_url: '/api/test-artifacts/b-ipa',
          content_url: null,
        },
        {
          id: 'b-exe',
          filename: 'uninstaller-setup.exe',
          kind: 'other',
          mime_type: 'application/vnd.microsoft.portable-executable',
          size_bytes: 12_300_000,
          download_url: '/api/test-artifacts/b-exe',
          content_url: null,
        },
        {
          id: 'b-dmg',
          filename: 'agentpm-mac.dmg',
          kind: 'other',
          mime_type: 'application/x-apple-diskimage',
          size_bytes: 34_500_000,
          download_url: '/api/test-artifacts/b-dmg',
          content_url: null,
        },
        {
          id: 'b-zip',
          filename: 'crash-bundle.zip',
          kind: 'other',
          mime_type: 'application/zip',
          size_bytes: 2_048_000,
          download_url: '/api/test-artifacts/b-zip',
          content_url: null,
        },
      ],
    });
    const groupedBinary = resolveHumanTaskArtifacts(itemBinary);
    assert.equal(groupedBinary.images.length, 0);
    assert.equal(groupedBinary.texts.length, 0);
    assert.equal(groupedBinary.binaries.length, 5);

    const htmlBinary = renderToStaticMarkup(
      React.createElement(HumanArtifactList, {
        grouped: groupedBinary,
        stage: 'awaiting_action',
        isRevoked: false,
        onOpenImageGallery: () => {},
      }),
    );
    assert.doesNotMatch(htmlBinary, /<img\b/, 'Binary packages MUST NEVER render inside <img>');
    assert.match(htmlBinary, /scenevoca-v2\.4\.apk/);
    assert.match(htmlBinary, /Android 安装包/);
    assert.match(htmlBinary, /scenevoca-v2\.4\.ipa/);
    assert.match(htmlBinary, /iOS 安装包/);
    assert.match(htmlBinary, /uninstaller-setup\.exe/);
    assert.match(htmlBinary, /Windows 安装包/);
    assert.match(htmlBinary, /agentpm-mac\.dmg/);
    assert.match(htmlBinary, /macOS 安装包/);
    assert.match(htmlBinary, /crash-bundle\.zip/);
    assert.match(htmlBinary, /压缩包/);
    assert.match(htmlBinary, /下载文件/);

    // Legacy fallback: bare artifact_urls without metadata MUST NOT invent human-step-1.png or render <img>
    const itemLegacy = makeMockWaitingItem({
      waiting_artifact_ids: ['legacy-uuid-1'],
      artifact_ids: ['legacy-uuid-1'],
      artifact_urls: ['/api/test-artifacts/legacy-uuid-1'],
      artifacts: undefined,
    });
    const groupedLegacy = resolveHumanTaskArtifacts(itemLegacy);
    assert.equal(groupedLegacy.images.length, 0);
    assert.equal(groupedLegacy.binaries.length, 1);
    assert.equal(groupedLegacy.binaries[0]?.filename, 'attachment-1');
    const htmlLegacy = renderToStaticMarkup(
      React.createElement(HumanArtifactList, {
        grouped: groupedLegacy,
        stage: 'awaiting_action',
        isRevoked: false,
        onOpenImageGallery: () => {},
      }),
    );
    assert.doesNotMatch(htmlLegacy, /<img\b/);
    assert.doesNotMatch(htmlLegacy, /human-step-1\.png/);
  });
});
