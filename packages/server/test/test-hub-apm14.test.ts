import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';

describe('APM-14: Test Hub test-artifact streaming content pagination & RBAC', () => {
  it('supports page, page_size, tail=true, q search with original line numbers, rejects binary PNG with 415, and enforces auth', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm14-test-art-'));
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
      // Login as admin cookie
      const loginRes = await instance.app.request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'test-only-local-fixture' }),
      });
      assert.equal(loginRes.status, 200);
      const cookie = loginRes.headers.get('set-cookie')?.split(';')[0] ?? '';
      assert.ok(cookie.length > 0);

      const headers = { 'Content-Type': 'application/json', Cookie: cookie };

      // Create project, suite, stage, case, run, claim execution
      const projRes = await instance.app.request('http://localhost/api/projects', {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: 'apm14demo', name: 'APM14 Demo', key_prefix: 'AD' }),
      });
      assert.equal(projRes.status, 201);

      const suiteRes = await instance.app.request('http://localhost/api/projects/apm14demo/test-suites', {
        method: 'POST',
        headers,
        body: JSON.stringify({ suite_key: 's1', name: 'Suite 1' }),
      });
      assert.equal(suiteRes.status, 201);
      const suite = (await suiteRes.json()) as { id: string };

      const stageRes = await instance.app.request(`http://localhost/api/test-suites/${suite.id}/stages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ stage_key: 'st1', name: 'Stage 1', mode: 'serial' }),
      });
      assert.equal(stageRes.status, 201);
      const stage = (await stageRes.json()) as { id: string };

      const caseRes = await instance.app.request(`http://localhost/api/test-stages/${stage.id}/cases`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ case_key: 'c1', title: 'Case 1' }),
      });
      assert.equal(caseRes.status, 201);

      const runRes = await instance.app.request('http://localhost/api/projects/apm14demo/test-runs', {
        method: 'POST',
        headers,
        body: JSON.stringify({ suite_id: suite.id, artifact: { version: '1.0.0' } }),
      });
      assert.equal(runRes.status, 201);
      const runData = (await runRes.json()) as {
        run: { test_task_id: string };
        stages: Array<{ executions: Array<{ id: string }> }>;
      };
      const execId = runData.stages[0].executions[0].id;

      // Claim the execution so it transitions to running before uploading artifacts
      const claimRes = await instance.app.request(
        `http://localhost/api/test-runs/${runData.run.test_task_id}/claim`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ agent_name: 'test-runner', host: 'local-mac' }),
        },
      );
      assert.equal(claimRes.status, 200);

      // Upload a 260-line log artifact with ERROR lines near the tail
      const logLines = Array.from({ length: 260 }, (_, idx) => {
        const lineNo = idx + 1;
        if (lineNo === 120) return `[INFO] line ${lineNo} CHECKPOINT_MATCH alpha`;
        if (lineNo === 255) return `[ERROR] line ${lineNo} CHECKPOINT_MATCH fatal crash`;
        return `[INFO] line ${lineNo} normal runner trace output`;
      });
      const logBase64 = Buffer.from(logLines.join('\n'), 'utf8').toString('base64');

      const uploadLogRes = await instance.app.request(
        `http://localhost/api/test-executions/${execId}/artifacts`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            filename: 'runner-trace.log',
            mime_type: 'text/plain',
            kind: 'log',
            content_base64: logBase64,
          }),
        },
      );
      assert.equal(uploadLogRes.status, 201);
      const logArt = ((await uploadLogRes.json()) as { artifact: { id: string } }).artifact;

      // Upload a tiny valid PNG artifact
      const pngBytes = Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
        'hex',
      );
      const uploadPngRes = await instance.app.request(
        `http://localhost/api/test-executions/${execId}/artifacts`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            filename: 'qr-login.png',
            mime_type: 'image/png',
            kind: 'screenshot',
            content_base64: pngBytes.toString('base64'),
          }),
        },
      );
      assert.equal(uploadPngRes.status, 201);
      const pngArt = ((await uploadPngRes.json()) as { artifact: { id: string } }).artifact;

      // 1. Page 1 with page_size=100
      const page1Res = await instance.app.request(
        `http://localhost/api/test-artifacts/${logArt.id}/content?page=1&page_size=100`,
        { headers: { Cookie: cookie } },
      );
      assert.equal(page1Res.status, 200);
      const page1 = (await page1Res.json()) as {
        page: number;
        total_pages: number;
        total_lines: number;
        start_line: number;
        end_line: number;
        has_prev: boolean;
        has_next: boolean;
        lines: Array<{ line_number: number; text: string }>;
      };
      assert.equal(page1.page, 1);
      assert.equal(page1.total_pages, 3);
      assert.equal(page1.total_lines, 260);
      assert.equal(page1.start_line, 1);
      assert.equal(page1.end_line, 100);
      assert.equal(page1.has_prev, false);
      assert.equal(page1.has_next, true);

      // 2. tail=true returns last 60 lines (201..260)
      const tailRes = await instance.app.request(
        `http://localhost/api/test-artifacts/${logArt.id}/content?tail=true&page_size=100`,
        { headers: { Cookie: cookie } },
      );
      assert.equal(tailRes.status, 200);
      const tailData = (await tailRes.json()) as {
        page: number;
        start_line: number;
        end_line: number;
        tail: boolean;
        lines: Array<{ line_number: number; text: string }>;
      };
      assert.equal(tailData.page, 3);
      assert.equal(tailData.tail, true);
      assert.equal(tailData.start_line, 201);
      assert.equal(tailData.end_line, 260);
      assert.ok(tailData.lines.some((l) => l.line_number === 255 && l.text.includes('[ERROR]')));

      // 3. Keyword search preserves original line numbers (120 and 255)
      const qRes = await instance.app.request(
        `http://localhost/api/test-artifacts/${logArt.id}/content?q=CHECKPOINT_MATCH`,
        { headers: { Cookie: cookie } },
      );
      assert.equal(qRes.status, 200);
      const qData = (await qRes.json()) as {
        total_lines: number;
        raw_total_lines: number;
        lines: Array<{ line_number: number; text: string }>;
      };
      assert.equal(qData.total_lines, 2);
      assert.equal(qData.raw_total_lines, 260);
      assert.deepEqual(
        qData.lines.map((l) => l.line_number),
        [120, 255],
      );

      // 4. Binary PNG returns 415
      const pngRes = await instance.app.request(
        `http://localhost/api/test-artifacts/${pngArt.id}/content`,
        { headers: { Cookie: cookie } },
      );
      assert.equal(pngRes.status, 415);

      // 5. Unauthenticated request returns 401
      const unauthRes = await instance.app.request(
        `http://localhost/api/test-artifacts/${logArt.id}/content`,
      );
      assert.equal(unauthRes.status, 401);
    } finally {
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
