import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp, type AppInstance } from '../src/app.js';
import { MAX_ARTIFACT_BYTES } from '../src/service.js';

interface TestEnv {
  dir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  adminPassword: string;
}

// Valid 1x1 transparent PNG (67 bytes)
const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

// Minimal valid GIF89a 1x1 (43 bytes)
const TINY_GIF_BYTES = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);

function makeTempEnv(): TestEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm11-test-'));
  const adminPassword = 'apm11-admin-pass-123';
  const instance = createApp({
    dataDir: dir,
    adminPassword,
    silentBootstrap: true,
    webDistDir: path.join(dir, 'no-web-dist'),
  });

  const tokenFile = fs.readFileSync(path.join(dir, 'bootstrap-tokens.txt'), 'utf8');
  const extract = (label: string): string => {
    const match = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
    assert.ok(match, `Missing bootstrap token for ${label}`);
    return match[1];
  };

  return {
    dir,
    instance,
    adminToken: extract('ADMIN'),
    orchestratorToken: extract('ORCHESTRATOR'),
    workerToken: extract('WORKER'),
    adminPassword,
  };
}

function cleanupEnv(env: TestEnv): void {
  env.instance.close();
  fs.rmSync(env.dir, { recursive: true, force: true });
}

async function reqJson(
  instance: AppInstance,
  urlPath: string,
  options: {
    method?: string;
    token?: string;
    cookie?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; headers: Headers; data: Record<string, any> }> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await instance.app.request(urlPath, {
    method: options.method ?? 'GET',
    headers,
    body,
  });
  const text = await res.text();
  let data: Record<string, any> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, any>;
    } catch {
      data = { raw: text };
    }
  }
  return { status: res.status, headers: res.headers, data };
}

async function mcpToolCall(
  instance: AppInstance,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; payload: Record<string, any> }> {
  const res = await instance.app.request('/mcp', {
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
  const rpc = (await res.json()) as Record<string, any>;
  const isError = Boolean(rpc.result?.isError);
  const text = String(rpc.result?.content?.[0]?.text ?? '{}');
  return {
    isError,
    payload: JSON.parse(text) as Record<string, any>,
  };
}

describe('APM-11: large log streaming pagination, safe image headers, MCP upload_run_artifact & evidence_refs alignment', () => {
  let env: TestEnv;
  let adminCookie: string;
  let alphaMemberCookie: string;
  let alphaWorkerToken: string;
  let betaWorkerToken: string;
  let alphaRunId: string;
  let betaRunId: string;

  before(async () => {
    env = makeTempEnv();

    // Login as admin cookie
    const adminLogin = await reqJson(env.instance, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: env.adminPassword },
    });
    assert.equal(adminLogin.status, 200);
    adminCookie = (adminLogin.headers.get('set-cookie') ?? '').split(';')[0];

    // Create two isolated projects: proj-alpha & proj-beta
    for (const [id, key_prefix] of [
      ['proj-alpha', 'PA'],
      ['proj-beta', 'PB'],
    ] as const) {
      const p = await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        token: env.adminToken,
        body: {
          id,
          key_prefix,
          name: `Project ${id}`,
          max_concurrency: 4,
        },
      });
      assert.equal(p.status, 201);
    }

    // Create scoped member user restricted to proj-alpha only
    const createdMember = await reqJson(env.instance, '/api/users', {
      method: 'POST',
      token: env.adminToken,
      body: {
        username: 'member_alpha',
        display_name: 'Alpha Member',
        role: 'member',
        project_ids: ['proj-alpha'],
        password: 'MemberPass#123',
      },
    });
    assert.equal(createdMember.status, 201);

    const memberLogin = await reqJson(env.instance, '/api/auth/login', {
      method: 'POST',
      body: { username: 'member_alpha', password: 'MemberPass#123' },
    });
    assert.equal(memberLogin.status, 200);
    alphaMemberCookie = (memberLogin.headers.get('set-cookie') ?? '').split(';')[0];

    // Issue project-scoped worker tokens for proj-alpha and proj-beta
    const tokAlpha = await reqJson(env.instance, '/api/tokens', {
      method: 'POST',
      token: env.adminToken,
      body: { name: 'worker-alpha', role: 'worker', project_ids: ['proj-alpha'] },
    });
    assert.equal(tokAlpha.status, 201);
    alphaWorkerToken = tokAlpha.data.token as string;

    const tokBeta = await reqJson(env.instance, '/api/tokens', {
      method: 'POST',
      token: env.adminToken,
      body: { name: 'worker-beta', role: 'worker', project_ids: ['proj-beta'] },
    });
    assert.equal(tokBeta.status, 201);
    betaWorkerToken = tokBeta.data.token as string;

    // Create & claim one task in proj-alpha (PA-1) and one in proj-beta (PB-1)
    const tA = await reqJson(env.instance, '/api/projects/proj-alpha/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Alpha artifact test task' },
    });
    assert.equal(tA.status, 201);
    const cA = await reqJson(env.instance, '/api/tasks/PA-1/claim', {
      method: 'POST',
      token: alphaWorkerToken,
      body: { host: 'mac', agent_name: 'worker-a', conversation_id: 'conv-pa-1' },
    });
    assert.equal(cA.status, 201);
    alphaRunId = cA.data.run.id as string;

    const tB = await reqJson(env.instance, '/api/projects/proj-beta/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Beta artifact test task' },
    });
    assert.equal(tB.status, 201);
    const cB = await reqJson(env.instance, '/api/tasks/PB-1/claim', {
      method: 'POST',
      token: betaWorkerToken,
      body: { host: 'mac', agent_name: 'worker-b', conversation_id: 'conv-pb-1' },
    });
    assert.equal(cB.status, 201);
    betaRunId = cB.data.run.id as string;
  });

  after(() => {
    cleanupEnv(env);
  });

  it('AC-1 & AC-3: MCP upload_run_artifact uploads 12,345-line log via content_text and GET /api/artifacts/:id/content supports page, tail, q, page_size=1000 clamping & RBAC/scope 403', async () => {
    const totalLinesCount = 12_345;
    const rawLines: string[] = [];
    const expectedAlertLineNumbers: number[] = [];
    for (let i = 1; i <= totalLinesCount; i++) {
      if (i % 750 === 0) {
        expectedAlertLineNumbers.push(i);
        rawLines.push(`[2026-12-23T14:00:00Z] [ERR_CRITICAL_MARKER] line-${i} 告警详情`);
      } else {
        rawLines.push(`[2026-12-23T14:00:00Z] [INFO] normal log entry #${i}`);
      }
    }
    const logContent = `${rawLines.join('\n')}\n`;
    const expectedBytes = Buffer.byteLength(logContent, 'utf8');
    const expectedSha = crypto.createHash('sha256').update(logContent, 'utf8').digest('hex');

    // Upload via MCP upload_run_artifact using worker token
    const up = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'test_log',
      filename: 'huge-suite.log',
      content_text: logContent,
    });
    assert.equal(up.isError, false);
    const artId = up.payload.artifact_id as string;
    assert.ok(artId);
    assert.equal(up.payload.artifact.id, artId);
    assert.equal(up.payload.artifact.filename, 'huge-suite.log');
    assert.equal(up.payload.artifact.mime_type, 'text/plain');
    assert.equal(up.payload.artifact.size_bytes, expectedBytes);
    assert.equal(up.payload.artifact.sha256, expectedSha);
    assert.equal(up.payload.artifact.is_text, true);
    assert.equal(up.payload.artifact.is_image, false);
    assert.equal(up.payload.artifact.url, `/api/artifacts/${artId}`);
    assert.equal(up.payload.artifact.content_url, `/api/artifacts/${artId}/content`);

    // 1. Default page 1 (default page_size=200) via member Session Cookie
    const p1 = await reqJson(env.instance, `/api/artifacts/${artId}/content`, {
      cookie: alphaMemberCookie,
    });
    assert.equal(p1.status, 200);
    assert.equal(p1.data.filename, 'huge-suite.log');
    assert.equal(p1.data.mime_type, 'text/plain');
    assert.equal(p1.data.file_size, expectedBytes);
    assert.equal(p1.data.page, 1);
    assert.equal(p1.data.page_size, 200);
    assert.equal(p1.data.total_lines, totalLinesCount);
    assert.equal(p1.data.raw_total_lines, totalLinesCount);
    assert.equal(p1.data.total_pages, 62);
    assert.equal(p1.data.start_line, 1);
    assert.equal(p1.data.end_line, 200);
    assert.equal(p1.data.has_prev, false);
    assert.equal(p1.data.has_next, true);
    assert.equal(p1.data.query, undefined);
    assert.equal(p1.data.lines.length, 200);
    assert.deepEqual(p1.data.lines[0], { line_number: 1, text: rawLines[0] });
    assert.deepEqual(p1.data.lines[199], { line_number: 200, text: rawLines[199] });

    // 2. Middle page (page=25, page_size=200) via worker Bearer token
    const p25 = await reqJson(
      env.instance,
      `/api/artifacts/${artId}/content?page=25&page_size=200`,
      { token: alphaWorkerToken },
    );
    assert.equal(p25.status, 200);
    assert.equal(p25.data.page, 25);
    assert.equal(p25.data.start_line, 4801);
    assert.equal(p25.data.end_line, 5000);
    assert.equal(p25.data.has_prev, true);
    assert.equal(p25.data.has_next, true);
    assert.equal(p25.data.lines.length, 200);
    assert.deepEqual(p25.data.lines[0], { line_number: 4801, text: rawLines[4800] });
    assert.deepEqual(p25.data.lines[199], { line_number: 5000, text: rawLines[4999] });

    // 3. tail=true jumps directly to final partial page (page 62: lines 12201..12345, 145 lines)
    const tailRes = await reqJson(env.instance, `/api/artifacts/${artId}/content?tail=true`, {
      cookie: adminCookie,
    });
    assert.equal(tailRes.status, 200);
    assert.equal(tailRes.data.page, 62);
    assert.equal(tailRes.data.total_pages, 62);
    assert.equal(tailRes.data.lines.length, 145);
    assert.equal(tailRes.data.start_line, 12201);
    assert.equal(tailRes.data.end_line, 12345);
    assert.equal(tailRes.data.has_prev, true);
    assert.equal(tailRes.data.has_next, false);
    assert.deepEqual(tailRes.data.lines[0], { line_number: 12201, text: rawLines[12200] });
    assert.deepEqual(tailRes.data.lines[144], { line_number: 12345, text: rawLines[12344] });

    // 4. page_size > 1000 is clamped to 1000
    const clamped = await reqJson(
      env.instance,
      `/api/artifacts/${artId}/content?page=1&page_size=5000`,
      { token: env.orchestratorToken },
    );
    assert.equal(clamped.status, 200);
    assert.equal(clamped.data.page_size, 1000);
    assert.equal(clamped.data.lines.length, 1000);
    assert.equal(clamped.data.total_pages, 13);
    assert.equal(clamped.data.start_line, 1);
    assert.equal(clamped.data.end_line, 1000);

    // 5. Keyword filter q (case-insensitive) preserves original 1-based line_number + supports pagination & tail
    const qPage1 = await reqJson(
      env.instance,
      `/api/artifacts/${artId}/content?q=err_critical_marker&page=1&page_size=5`,
      { token: alphaWorkerToken },
    );
    assert.equal(qPage1.status, 200);
    assert.equal(qPage1.data.query, 'err_critical_marker');
    assert.equal(qPage1.data.total_lines, expectedAlertLineNumbers.length); // 16 matches
    assert.equal(qPage1.data.raw_total_lines, totalLinesCount);
    assert.equal(qPage1.data.total_pages, 4);
    assert.equal(qPage1.data.lines.length, 5);
    assert.deepEqual(
      qPage1.data.lines.map((l: { line_number: number }) => l.line_number),
      expectedAlertLineNumbers.slice(0, 5),
    );
    assert.equal(qPage1.data.start_line, 750);
    assert.equal(qPage1.data.end_line, 3750);

    const qTail = await reqJson(
      env.instance,
      `/api/artifacts/${artId}/content?q=ERR_CRITICAL_MARKER&page_size=5&tail=true`,
      { token: alphaWorkerToken },
    );
    assert.equal(qTail.status, 200);
    assert.equal(qTail.data.page, 4);
    assert.deepEqual(
      qTail.data.lines.map((l: { line_number: number }) => l.line_number),
      expectedAlertLineNumbers.slice(15), // [12000]
    );
    assert.equal(qTail.data.start_line, 12000);
    assert.equal(qTail.data.end_line, 12000);
    assert.equal(qTail.data.has_prev, true);
    assert.equal(qTail.data.has_next, false);

    // 6. Zero matches for q returns empty lines cleanly
    const qEmpty = await reqJson(
      env.instance,
      `/api/artifacts/${artId}/content?q=NEVER_PRESENT_TOKEN_999`,
      { token: alphaWorkerToken },
    );
    assert.equal(qEmpty.status, 200);
    assert.equal(qEmpty.data.total_lines, 0);
    assert.equal(qEmpty.data.total_pages, 0);
    assert.equal(qEmpty.data.start_line, 0);
    assert.equal(qEmpty.data.end_line, 0);
    assert.equal(qEmpty.data.has_prev, false);
    assert.equal(qEmpty.data.has_next, false);
    assert.deepEqual(qEmpty.data.lines, []);

    // 7. Invalid query params rejected with 400
    assert.equal(
      (await reqJson(env.instance, `/api/artifacts/${artId}/content?page=0`, { token: alphaWorkerToken })).status,
      400,
    );
    assert.equal(
      (await reqJson(env.instance, `/api/artifacts/${artId}/content?page_size=abc`, { token: alphaWorkerToken })).status,
      400,
    );
    assert.equal(
      (await reqJson(env.instance, `/api/artifacts/${artId}/content?tail=maybe`, { token: alphaWorkerToken })).status,
      400,
    );

    // 8. Auth & Cross-project 403 isolation
    assert.equal((await reqJson(env.instance, `/api/artifacts/${artId}/content`)).status, 401);
    // Beta worker trying to read Alpha artifact -> 403
    const crossWorkerRead = await reqJson(env.instance, `/api/artifacts/${artId}/content`, {
      token: betaWorkerToken,
    });
    assert.equal(crossWorkerRead.status, 403);
    assert.equal(crossWorkerRead.data.error, 'PROJECT_SCOPE_DENIED');

    // Upload a log in Beta and verify Alpha member cookie gets 403 on Beta artifact
    const betaUp = await mcpToolCall(env.instance, betaWorkerToken, 'upload_run_artifact', {
      run_id: betaRunId,
      kind: 'build_log',
      filename: 'beta-build.log',
      content_text: 'beta line 1\nbeta line 2\n',
    });
    assert.equal(betaUp.isError, false);
    const betaArtId = betaUp.payload.artifact_id as string;

    const crossMemberRead = await reqJson(env.instance, `/api/artifacts/${betaArtId}/content`, {
      cookie: alphaMemberCookie,
    });
    assert.equal(crossMemberRead.status, 403);
    assert.equal(crossMemberRead.data.error, 'PROJECT_SCOPE_DENIED');
  });

  it('AC-2: safe inline image headers (PNG/GIF), ?download=1 attachment, SVG XSS forced attachment (incl. spoofed MIME), and 415 on binary /content', async () => {
    // 1. Upload real PNG via MCP upload_run_artifact (content_base64)
    const pngUp = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'screenshot',
      filename: 'ui-shot.png',
      mime_type: 'image/png',
      content_base64: TINY_PNG_BYTES.toString('base64'),
    });
    assert.equal(pngUp.isError, false);
    const pngId = pngUp.payload.artifact_id as string;
    assert.equal(pngUp.payload.artifact.is_image, true);
    assert.equal(pngUp.payload.artifact.is_text, false);
    assert.equal(pngUp.payload.artifact.content_url, null);

    // Default GET /api/artifacts/:id -> inline + nosniff + Cache-Control
    const pngInline = await env.instance.app.request(`/api/artifacts/${pngId}`, {
      headers: { Cookie: alphaMemberCookie },
    });
    assert.equal(pngInline.status, 200);
    assert.equal(pngInline.headers.get('content-type'), 'image/png');
    assert.equal(pngInline.headers.get('x-content-type-options'), 'nosniff');
    assert.match(pngInline.headers.get('content-disposition') ?? '', /^inline;/);
    assert.match(pngInline.headers.get('cache-control') ?? '', /private/);
    assert.deepEqual(Buffer.from(await pngInline.arrayBuffer()), TINY_PNG_BYTES);

    // ?download=1 -> attachment
    const pngDl = await env.instance.app.request(`/api/artifacts/${pngId}?download=1`, {
      headers: { Cookie: alphaMemberCookie },
    });
    assert.equal(pngDl.status, 200);
    assert.match(pngDl.headers.get('content-disposition') ?? '', /^attachment;/);
    assert.equal(pngDl.headers.get('x-content-type-options'), 'nosniff');

    // GIF without explicit mime_type infers image/gif and serves inline
    const gifUp = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'screenshot',
      filename: 'anim.gif',
      content_base64: TINY_GIF_BYTES.toString('base64'),
    });
    assert.equal(gifUp.isError, false);
    assert.equal(gifUp.payload.artifact.mime_type, 'image/gif');
    const gifInline = await env.instance.app.request(
      `/api/artifacts/${gifUp.payload.artifact_id as string}`,
      { headers: { Authorization: `Bearer ${alphaWorkerToken}` } },
    );
    assert.equal(gifInline.headers.get('content-type'), 'image/gif');
    assert.match(gifInline.headers.get('content-disposition') ?? '', /^inline;/);

    // 2. SVG uploaded normally AND spoofed as image/png MUST both force attachment + nosniff
    const svgXml = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="10" height="10"/></svg>';
    const svgUp = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'other',
      filename: 'diagram.svg',
      mime_type: 'image/svg+xml',
      content_text: svgXml,
    });
    assert.equal(svgUp.isError, false);
    assert.equal(svgUp.payload.artifact.is_image, false);
    const svgRes = await env.instance.app.request(
      `/api/artifacts/${svgUp.payload.artifact_id as string}`,
      { headers: { Cookie: alphaMemberCookie } },
    );
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml');
    assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(svgRes.headers.get('content-disposition') ?? '', /^attachment;/);

    const spoofSvgUp = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'screenshot',
      filename: 'trick.png',
      mime_type: 'image/png',
      content_base64: Buffer.from(svgXml, 'utf8').toString('base64'),
    });
    assert.equal(spoofSvgUp.isError, false);
    assert.equal(spoofSvgUp.payload.artifact.mime_type, 'image/svg+xml');
    assert.equal(spoofSvgUp.payload.artifact.is_image, false);
    const spoofRes = await env.instance.app.request(
      `/api/artifacts/${spoofSvgUp.payload.artifact_id as string}`,
      { headers: { Cookie: alphaMemberCookie } },
    );
    assert.equal(spoofRes.headers.get('content-type'), 'image/svg+xml');
    assert.equal(spoofRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(spoofRes.headers.get('content-disposition') ?? '', /^attachment;/);

    // 3. Binary artifacts (PNG, ZIP, disguised NUL-byte binary) calling /content return 415 JSON
    const pngContentRes = await reqJson(env.instance, `/api/artifacts/${pngId}/content`, {
      token: alphaWorkerToken,
    });
    assert.equal(pngContentRes.status, 415);
    assert.equal(pngContentRes.data.error, 'UNSUPPORTED_ARTIFACT_CONTENT_TYPE');

    const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const zipUp = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'other',
      filename: 'bundle.zip',
      mime_type: 'application/zip',
      content_base64: zipBytes.toString('base64'),
    });
    assert.equal(zipUp.isError, false);
    const zipContentRes = await reqJson(
      env.instance,
      `/api/artifacts/${zipUp.payload.artifact_id as string}/content`,
      { token: alphaWorkerToken },
    );
    assert.equal(zipContentRes.status, 415);

    const disguisedBin = Buffer.from([0x00, 0xff, 0x10, 0x00, 0x42, 0x49, 0x4e]);
    const disguisedUp = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'test_log',
      filename: 'disguised.log',
      mime_type: 'text/plain',
      content_base64: disguisedBin.toString('base64'),
    });
    assert.equal(disguisedUp.isError, false);
    const disguisedContentRes = await reqJson(
      env.instance,
      `/api/artifacts/${disguisedUp.payload.artifact_id as string}/content`,
      { token: alphaWorkerToken },
    );
    assert.equal(disguisedContentRes.status, 415);
  });

  it('AC-3: MCP upload_run_artifact enforces mutual exclusivity (400), 25MB limit (413), secret leak scan (422), and scope/role (403)', async () => {
    // 1. Neither content_text nor content_base64 -> 400
    const neither = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      filename: 'empty.log',
    });
    assert.equal(neither.isError, true);
    assert.equal(neither.payload.status, 400);

    // 2. Both content_text and content_base64 -> 400
    const both = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      filename: 'both.log',
      content_text: 'hello',
      content_base64: Buffer.from('hello').toString('base64'),
    });
    assert.equal(both.isError, true);
    assert.equal(both.payload.status, 400);

    // 3. Cross-project worker calling upload_run_artifact on Alpha run -> 403
    const crossUp = await mcpToolCall(env.instance, betaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'test_log',
      filename: 'intrude.log',
      content_text: 'unauthorized',
    });
    assert.equal(crossUp.isError, true);
    assert.equal(crossUp.payload.status, 403);
    assert.equal(crossUp.payload.error, 'PROJECT_SCOPE_DENIED');

    // 4. Member cookie calling REST POST /api/runs/:runId/artifacts -> 403
    const memberUp = await reqJson(env.instance, `/api/runs/${alphaRunId}/artifacts`, {
      method: 'POST',
      cookie: alphaMemberCookie,
      body: {
        kind: 'test_log',
        filename: 'member.log',
        content_text: 'not allowed',
      },
    });
    assert.equal(memberUp.status, 403);

    // 5. Secret leak in content_text -> 422 SECRET_LEAK_DETECTED (without echoing the secret)
    const fakeKey = 'sk-' + 'proj-' + 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6';
    const leakText = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'build_log',
      filename: 'leaked-env.log',
      content_text: `Build started\nOPENAI_API_KEY=${fakeKey}\nDone`,
    });
    assert.equal(leakText.isError, true);
    assert.equal(leakText.payload.status, 422);
    assert.equal(leakText.payload.error, 'SECRET_LEAK_DETECTED');
    assert.ok(!JSON.stringify(leakText.payload).includes(fakeKey));

    // 6. Secret leak in base64-encoded JSON artifact -> 422
    const fakeGh = 'ghp_' + 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    const leakJsonB64 = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'other',
      filename: 'report.json',
      mime_type: 'application/json',
      content_base64: Buffer.from(JSON.stringify({ token: fakeGh }), 'utf8').toString('base64'),
    });
    assert.equal(leakJsonB64.isError, true);
    assert.equal(leakJsonB64.payload.status, 422);
    assert.equal(leakJsonB64.payload.error, 'SECRET_LEAK_DETECTED');

    // 7a. >4MB (e.g. 5MB) artifact succeeds over MCP (exceeding MCP SDK 4MB default transport limit, within 25MB cap)
    const fiveMbLog = `${'2026-12-23T14:00:00Z [INFO] batch payload line0123456789\n'.repeat(92_000)}`;
    assert.ok(Buffer.byteLength(fiveMbLog, 'utf8') > 5 * 1024 * 1024);
    const fiveMbUp = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'build_log',
      filename: 'five-mb-build.log',
      content_text: fiveMbLog,
    });
    assert.equal(fiveMbUp.isError, false);
    assert.equal(fiveMbUp.payload.artifact.size_bytes, Buffer.byteLength(fiveMbLog, 'utf8'));

    // 7b. Oversized > 25MB payload -> 413 ARTIFACT_TOO_LARGE
    const overLimitStr = 'a'.repeat(MAX_ARTIFACT_BYTES + 1024);
    const overLimit = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'test_log',
      filename: 'too-big.log',
      content_text: overLimitStr,
    });
    assert.equal(overLimit.isError, true);
    assert.equal(overLimit.payload.status, 413);
    assert.equal(overLimit.payload.error, 'ARTIFACT_TOO_LARGE');

    // 8. Orchestrator token is also permitted on upload_run_artifact
    const orchUp = await mcpToolCall(env.instance, env.orchestratorToken, 'upload_run_artifact', {
      run_id: alphaRunId,
      kind: 'diff_stat',
      filename: 'diff.txt',
      content_text: ' 2 files changed, 18 insertions(+)\n',
    });
    assert.equal(orchUp.isError, false);
    assert.ok(orchUp.payload.artifact_id);
  });

  it('AC-4: REST & MCP get_task_detail output full artifacts metadata, resolve evidence_refs by ID/filename/path basename, and stay 100% compatible with legacy local-path-only tasks', async () => {
    // Task 1: Modern task with uploaded artifacts referenced by ID, exact filename, path basename, and an unmatched note
    const tModern = await reqJson(env.instance, '/api/projects/proj-alpha/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Modern evidence alignment task' },
    });
    assert.equal(tModern.status, 201);
    const modernKey = tModern.data.key as string;
    const claimModern = await reqJson(env.instance, `/api/tasks/${modernKey}/claim`, {
      method: 'POST',
      token: alphaWorkerToken,
      body: { host: 'mac', agent_name: 'worker-a', conversation_id: 'conv-modern' },
    });
    const modernRunId = claimModern.data.run.id as string;

    const logUp = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: modernRunId,
      kind: 'test_log',
      filename: 'verify-l2.log',
      content_text: 'L2 PASS step 1\nL2 PASS step 2\n',
    });
    const logId = logUp.payload.artifact_id as string;

    const shotUp = await mcpToolCall(env.instance, alphaWorkerToken, 'upload_run_artifact', {
      run_id: modernRunId,
      kind: 'screenshot',
      filename: 'dashboard.png',
      mime_type: 'image/png',
      content_base64: TINY_PNG_BYTES.toString('base64'),
    });
    const shotId = shotUp.payload.artifact_id as string;

    const submitModern = await mcpToolCall(env.instance, alphaWorkerToken, 'submit_run_report', {
      run_id: modernRunId,
      summary: 'Completed modern task with uploaded MCP artifacts.',
      conversation_id: 'conv-modern',
      requirement_matrix: [
        {
          criterion_id: 'AC-1',
          criterion_text: 'Verify log and screenshot',
          status: 'met',
          test_case: 'E2E check',
          result: 'Passed',
          evidence_refs: [logId, '/tmp/apm-11-evidence/dashboard.png'],
        },
      ],
      implementation_diffs: [],
      no_diff_confirmed: true,
      build_results: [
        {
          repo: 'agent-pm',
          command: 'npm run build',
          exit_code: 0,
        },
      ],
      test_results: [
        {
          level: 'L2_runtime',
          name: 'runtime verification',
          command: 'node verify.mjs',
          exit_code: 0,
          passed_count: 4,
          failed_count: 0,
          summary: '4/4 passed',
          evidence_refs: ['verify-l2.log', `artifact:${shotId}`],
          manual_steps: [],
        },
      ],
      diff_summary: {
        repos: [
          {
            repo: 'agent-pm',
            files_changed: 1,
            insertions: 10,
            deletions: 0,
            changed_files: ['packages/server/src/app.ts'],
            touched_existing_tests: false,
          },
        ],
      },
    });
    assert.equal(submitModern.isError, false);

    // Check via both REST and MCP get_task_detail
    const restDetail = await reqJson(env.instance, `/api/tasks/${modernKey}`, {
      cookie: alphaMemberCookie,
    });
    assert.equal(restDetail.status, 200);
    const mcpDetail = await mcpToolCall(env.instance, alphaWorkerToken, 'get_task_detail', {
      task_key: modernKey,
    });
    assert.equal(mcpDetail.isError, false);

    for (const bundle of [restDetail.data.runs[0], mcpDetail.payload.runs[0]]) {
      assert.equal(bundle.artifacts.length, 2);
      const logArt = bundle.artifacts.find((a: any) => a.id === logId);
      const shotArt = bundle.artifacts.find((a: any) => a.id === shotId);
      assert.ok(logArt);
      assert.equal(logArt.is_text, true);
      assert.equal(logArt.is_image, false);
      assert.equal(logArt.url, `/api/artifacts/${logId}`);
      assert.equal(logArt.content_url, `/api/artifacts/${logId}/content`);

      assert.ok(shotArt);
      assert.equal(shotArt.is_image, true);
      assert.equal(shotArt.is_text, false);
      assert.equal(shotArt.url, `/api/artifacts/${shotId}`);
      assert.equal(shotArt.content_url, null);

      const map = bundle.resolved_evidence_refs;
      assert.ok(map);
      assert.equal(map[logId].matched, true);
      assert.equal(map[logId].match_by, 'id');
      assert.equal(map[logId].artifact_id, logId);
      assert.equal(map[logId].content_url, `/api/artifacts/${logId}/content`);

      assert.equal(map['verify-l2.log'].matched, true);
      assert.equal(map['verify-l2.log'].match_by, 'filename');
      assert.equal(map['verify-l2.log'].artifact_id, logId);

      assert.equal(map['/tmp/apm-11-evidence/dashboard.png'].matched, true);
      assert.equal(map['/tmp/apm-11-evidence/dashboard.png'].match_by, 'basename');
      assert.equal(map['/tmp/apm-11-evidence/dashboard.png'].artifact_id, shotId);
      assert.equal(map['/tmp/apm-11-evidence/dashboard.png'].is_image, true);

      assert.equal(map[`artifact:${shotId}`].matched, true);
      assert.equal(map[`artifact:${shotId}`].match_by, 'id');
      assert.equal(map[`artifact:${shotId}`].artifact_id, shotId);
    }

    // Task 2: Legacy historical task with artifacts=[] and local-only file path strings in evidence_refs
    const tLegacy = await reqJson(env.instance, '/api/projects/proj-alpha/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Legacy local-path-only task' },
    });
    const legacyKey = tLegacy.data.key as string;
    const claimLegacy = await reqJson(env.instance, `/api/tasks/${legacyKey}/claim`, {
      method: 'POST',
      token: alphaWorkerToken,
      body: { host: 'mac', agent_name: 'worker-legacy', conversation_id: 'conv-legacy' },
    });
    const legacyRunId = claimLegacy.data.run.id as string;

    const legacySubmit = await reqJson(env.instance, `/api/runs/${legacyRunId}/report`, {
      method: 'POST',
      token: alphaWorkerToken,
      body: {
        summary: 'Historical run before MCP artifact upload existed.',
        conversation_id: 'conv-legacy',
        requirement_matrix: [
          {
            criterion_id: 'AC-1',
            criterion_text: 'Old check',
            status: 'met',
            test_case: 'Manual check',
            result: 'OK',
            evidence_refs: ['/tmp/old-run/build.log', '/tmp/old-run/screen.png'],
          },
        ],
        implementation_diffs: [],
        no_diff_confirmed: true,
        build_results: [{ repo: 'agent-pm', command: 'npm run build', exit_code: 0 }],
        test_results: [
          {
            level: 'L1_unit',
            name: 'old unit',
            summary: 'ok',
            evidence_refs: ['local-only-unit.log'],
            manual_steps: [],
          },
        ],
        diff_summary: { repos: [] },
      },
    });
    assert.equal(legacySubmit.status, 200);

    const legacyDetail = await reqJson(env.instance, `/api/tasks/${legacyKey}`, {
      cookie: alphaMemberCookie,
    });
    assert.equal(legacyDetail.status, 200);
    const legacyBundle = legacyDetail.data.runs[0];
    assert.deepEqual(legacyBundle.artifacts, []);
    assert.deepEqual(legacyBundle.report.report.requirement_matrix[0].evidence_refs, [
      '/tmp/old-run/build.log',
      '/tmp/old-run/screen.png',
    ]);
    assert.equal(legacyBundle.resolved_evidence_refs['/tmp/old-run/build.log'].matched, false);
    assert.equal(legacyBundle.resolved_evidence_refs['/tmp/old-run/build.log'].artifact_id, null);
    assert.equal(legacyBundle.resolved_evidence_refs['local-only-unit.log'].matched, false);
  });
});
