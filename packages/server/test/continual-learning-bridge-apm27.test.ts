import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ProposeKnowledgeEntrySchema } from '@agent-pm/shared';
import { createApp } from '../src/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI_PATH = path.resolve(
  __dirname,
  '../../../skills/continual-learning/scripts/continual-learning.mjs',
);

function runCl(args: string[], options: { cwd?: string; input?: string } = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: options.cwd ?? process.cwd(),
    input: options.input,
    encoding: 'utf8',
  });
}

describe('APM-27: continual-learning one-way drift-free bridge to AgentPM Knowledge Base', () => {
  it('isolates multi-repo slugs (continual-learning-memory-<repo>) to eliminate cross-repo overwrite collisions', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm27-cl-multirepo-'));
    const dataDir = path.join(tmpDir, 'data');
    const memWeb = path.join(tmpDir, 'word-atlas-memory.md');
    const memIos = path.join(tmpDir, 'scenevoca-ios-memory.md');

    const instance = createApp({
      dataDir,
      adminPassword: 'test-admin-password',
      silentBootstrap: true,
      webDistDir: path.join(tmpDir, 'no-web-dist'),
    });

    try {
      const tokenFile = fs.readFileSync(path.join(dataDir, 'bootstrap-tokens.txt'), 'utf8');
      const orchToken = /^ORCHESTRATOR \([^)]+\): (apm_[a-f0-9]+)$/m.exec(tokenFile)![1];
      const workerToken = /^WORKER \([^)]+\): (apm_[a-f0-9]+)$/m.exec(tokenFile)![1];

      const createProj = await instance.app.request('http://localhost/api/projects', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${orchToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id: 'scenevoca',
          key_prefix: 'SV',
          name: 'SceneVoca Multi-Repo Project',
        }),
      });
      assert.equal(createProj.status, 201);

      // Repo 1: word-atlas
      const mergeWeb = runCl(
        [
          'merge',
          '--project', 'scenevoca',
          '--repo', 'word-atlas',
          '--target', memWeb,
          '--json-stdin',
          '--emit-context-candidate',
          '--json',
        ],
        {
          input: JSON.stringify({
            project_id: 'scenevoca',
            learned_workspace_facts: [
              'Audio cache: preload vocabulary mp3 clips lazily per visible deck.',
            ],
          }),
        },
      );
      assert.equal(mergeWeb.status, 0, mergeWeb.stderr);
      const webOut = JSON.parse(mergeWeb.stdout);
      assert.equal(webOut.changed, true);
      assert.equal(webOut.contextCandidate.slug, 'continual-learning-memory-word-atlas');
      assert.equal(webOut.knowledgeProposal.target_slug, 'continual-learning-memory-word-atlas');
      assert.deepEqual(webOut.knowledgeProposal.applies_to.repos, ['word-atlas']);

      // Repo 2: scenevoca-ios
      const mergeIos = runCl(
        [
          'merge',
          '--project', 'scenevoca',
          '--repo', 'scenevoca-ios',
          '--target', memIos,
          '--json-stdin',
          '--emit-context-candidate',
          '--json',
        ],
        {
          input: JSON.stringify({
            project_id: 'scenevoca',
            learned_workspace_facts: [
              'AVAudioSession: configure playback category before first card pronunciation.',
            ],
          }),
        },
      );
      assert.equal(mergeIos.status, 0, mergeIos.stderr);
      const iosOut = JSON.parse(mergeIos.stdout);
      assert.equal(iosOut.changed, true);
      assert.equal(iosOut.contextCandidate.slug, 'continual-learning-memory-scenevoca-ios');
      assert.equal(iosOut.knowledgeProposal.target_slug, 'continual-learning-memory-scenevoca-ios');
      assert.deepEqual(iosOut.knowledgeProposal.applies_to.repos, ['scenevoca-ios']);

      // Submit BOTH repo-isolated proposals via MCP propose_knowledge_entry without colliding!
      for (const proposal of [webOut.knowledgeProposal, iosOut.knowledgeProposal]) {
        const { project_id, ...bodyOnly } = proposal;
        assert.equal(project_id, 'scenevoca');
        assert.doesNotThrow(() => ProposeKnowledgeEntrySchema.parse(bodyOnly));

        const mcpRes = await instance.app.request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${workerToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'propose_knowledge_entry',
              arguments: proposal,
            },
          }),
        });
        assert.equal(mcpRes.status, 200);
        const rpc = JSON.parse(await mcpRes.text());
        assert.equal(rpc.result.isError, undefined, JSON.stringify(rpc));
        const created = JSON.parse(rpc.result.content[0].text);
        assert.equal(created.status, 'pending');
        assert.equal(created.target_slug, proposal.target_slug);
      }

      // Verify BOTH pending proposals coexist independently in AgentPM
      const listRes = await instance.app.request(
        'http://localhost/api/projects/scenevoca/knowledge/proposals?status=pending',
        { headers: { Authorization: `Bearer ${orchToken}` } },
      );
      assert.equal(listRes.status, 200);
      const listed = (await listRes.json()) as { total: number; proposals: Array<{ target_slug: string }> };
      assert.equal(listed.total, 2);
      const slugs = listed.proposals.map((p) => p.target_slug).sort();
      assert.deepEqual(slugs, [
        'continual-learning-memory-scenevoca-ios',
        'continual-learning-memory-word-atlas',
      ]);
    } finally {
      try {
        instance.close();
      } catch {
        // ignore
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('emits --emit-knowledge-proposals ONLY on mergeResult.changed === true, caps at <=5, aligns with MCP propose_knowledge_entry, and never writes back to Git PROJECT_MEMORY.md', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm27-cl-atomic-'));
    const dataDir = path.join(tmpDir, 'data');
    const targetFile = path.join(tmpDir, 'PROJECT_MEMORY.md');
    const proposalsOut1 = path.join(tmpDir, 'proposals-run1.json');
    const proposalsOut2 = path.join(tmpDir, 'proposals-run2.json');

    const instance = createApp({
      dataDir,
      adminPassword: 'test-admin-password',
      silentBootstrap: true,
      webDistDir: path.join(tmpDir, 'no-web-dist'),
    });

    try {
      const tokenFile = fs.readFileSync(path.join(dataDir, 'bootstrap-tokens.txt'), 'utf8');
      const orchToken = /^ORCHESTRATOR \([^)]+\): (apm_[a-f0-9]+)$/m.exec(tokenFile)![1];
      const workerToken = /^WORKER \([^)]+\): (apm_[a-f0-9]+)$/m.exec(tokenFile)![1];

      const createProj = await instance.app.request('http://localhost/api/projects', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${orchToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id: 'agentpm',
          key_prefix: 'APM',
          name: 'AgentPM',
        }),
      });
      assert.equal(createProj.status, 201);

      // Run 1: 2 net-new items (1 pitfall + 1 playbook) -> emits 2 atomic L2 proposals
      const run1 = runCl(
        [
          'merge',
          '--project', 'agentpm',
          '--repo', 'agent-pm',
          '--target', targetFile,
          '--json-stdin',
          '--emit-knowledge-proposals',
          '--knowledge-proposals-out', proposalsOut1,
          '--source-task-key', 'APM-27',
          '--json',
        ],
        {
          input: JSON.stringify({
            project_id: 'agentpm',
            learned_user_preferences: [
              'Port safety: never touch production port 3200 or repo ./data during verification.',
            ],
            learned_workspace_facts: [
              'Focused tests: run npm run test:file -- <file> for fast single-file execution.',
            ],
          }),
        },
      );
      assert.equal(run1.status, 0, run1.stderr);
      const out1 = JSON.parse(run1.stdout);
      assert.equal(out1.changed, true);
      assert.equal(out1.knowledgeProposalsCount, 2);
      assert.equal(out1.knowledgeProposalsCapped, 0);
      assert.equal(fs.existsSync(proposalsOut1), true);

      const kinds = out1.knowledgeProposals.map((p: any) => p.kind).sort();
      assert.deepEqual(kinds, ['pitfall', 'playbook']);

      for (const prop of out1.knowledgeProposals) {
        assert.equal(prop.project_id, 'agentpm');
        assert.equal(prop.priority, 2);
        assert.deepEqual(prop.applies_to.repos, ['agent-pm']);
        assert.deepEqual(prop.source_task_keys, ['APM-27']);
        assert.match(prop.target_slug, /^cl-agent-pm-/);

        // Push directly to live MCP propose_knowledge_entry (strict additionalProperties: false!)
        const mcpProp = await instance.app.request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${workerToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'propose_knowledge_entry',
              arguments: prop,
            },
          }),
        });
        assert.equal(mcpProp.status, 200);
        const rpcProp = JSON.parse(await mcpProp.text());
        assert.equal(rpcProp.result.isError, undefined, JSON.stringify(rpcProp));
        const created = JSON.parse(rpcProp.result.content[0].text);

        // Approve via MCP review_knowledge_candidate
        const mcpRev = await instance.app.request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${orchToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'review_knowledge_candidate',
              arguments: {
                proposal_id: created.id,
                decision: 'approve',
                review_note: 'Approved atomic L2 bridge entry',
              },
            },
          }),
        });
        assert.equal(mcpRev.status, 200);
        const rpcRev = JSON.parse(await mcpRev.text());
        assert.equal(rpcRev.result.isError, undefined, JSON.stringify(rpcRev));
      }

      // Add a separate cross-repo SSOT entry directly in AgentPM (must NEVER flow back to Git PROJECT_MEMORY.md)
      const ssotRes = await instance.app.request(
        'http://localhost/api/projects/agentpm/contexts/cross-repo-ssot-only',
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${orchToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            title: 'Cross-Repo SSOT Only',
            kind: 'topology',
            category: 'architecture',
            summary: 'Only belongs in AgentPM SSOT.',
            content: 'This cross-repo topology doc must never be written back into Git PROJECT_MEMORY.md.',
          }),
        },
      );
      assert.equal(ssotRes.status, 200);

      const snapshotBeforeNoop = fs.readFileSync(targetFile, 'utf8');
      const mtimeBeforeNoop = fs.statSync(targetFile).mtimeMs;

      // Run 2: identical candidates (changed === false) -> ZERO proposals emitted, file not created, Git memory untouched
      const run2 = runCl(
        [
          'merge',
          '--project', 'agentpm',
          '--repo', 'agent-pm',
          '--target', targetFile,
          '--json-stdin',
          '--emit-context-candidate',
          '--emit-knowledge-proposals',
          '--knowledge-proposals-out', proposalsOut2,
          '--json',
        ],
        {
          input: JSON.stringify({
            project_id: 'agentpm',
            learned_user_preferences: [
              'Port safety: never touch production port 3200 or repo ./data during verification.',
            ],
          }),
        },
      );
      assert.equal(run2.status, 0, run2.stderr);
      const out2 = JSON.parse(run2.stdout);
      assert.equal(out2.changed, false);
      assert.equal(out2.targetModified, false);
      assert.equal(out2.contextCandidate, undefined);
      assert.equal(out2.knowledgeProposal, undefined);
      assert.equal(out2.bridgeSkippedReason, 'no_effective_change');
      assert.deepEqual(out2.knowledgeProposals, []);
      assert.equal(out2.knowledgeProposalsCount, 0);
      assert.equal(out2.knowledgeProposalsSkippedReason, 'no_effective_change');
      assert.equal(fs.existsSync(proposalsOut2), false, 'Must not write proposals file when changed === false');
      assert.equal(fs.readFileSync(targetFile, 'utf8'), snapshotBeforeNoop);
      assert.equal(fs.statSync(targetFile).mtimeMs, mtimeBeforeNoop);
      assert.doesNotMatch(fs.readFileSync(targetFile, 'utf8'), /Cross-Repo SSOT Only/);

      // Run 3: 6 net-new items -> capped at default max-proposals=5, reporting knowledgeProposalsCapped=1
      const run3 = runCl(
        [
          'merge',
          '--project', 'agentpm',
          '--repo', 'agent-pm',
          '--target', targetFile,
          '--json-stdin',
          '--emit-knowledge-proposals',
          '--dry-run',
          '--json',
        ],
        {
          input: JSON.stringify({
            project_id: 'agentpm',
            learned_workspace_facts: [
              'Rule A: use node:sqlite WAL mode for concurrent reads.',
              'Rule B: run npm run typecheck before full build.',
              'Rule C: keep .env out of commits at all times.',
              'Rule D: check health endpoint /api/health after isolated start.',
              'Rule E: avoid hardcoded :3200 inside vite proxy config.',
              'Rule F: validate redaction reasons on exported reports.',
            ],
          }),
        },
      );
      assert.equal(run3.status, 0, run3.stderr);
      const out3 = JSON.parse(run3.stdout);
      assert.equal(out3.changed, true);
      assert.equal(out3.knowledgeProposalsCount, 5);
      assert.equal(out3.knowledgeProposalsCapped, 1);
      // Confirm ONLY net-new items emitted (not the 2 older items from Run 1!)
      for (const p of out3.knowledgeProposals) {
        assert.doesNotMatch(p.content, /3200 or repo \.\/data/);
      }

      // Run 4: standalone context-candidate --format proposal emits repo-isolated propose_knowledge_entry payload
      const ccProp = runCl([
        'context-candidate',
        '--project', 'agentpm',
        '--repo', 'agent-pm',
        '--format', 'proposal',
        '--target', targetFile,
        '--json',
      ]);
      assert.equal(ccProp.status, 0, ccProp.stderr);
      const ccJson = JSON.parse(ccProp.stdout);
      assert.equal(ccJson.format, 'proposal');
      assert.equal(ccJson.proposal.target_slug, 'continual-learning-memory-agent-pm');
      assert.deepEqual(ccJson.proposal.applies_to.repos, ['agent-pm']);
      const { project_id: _pid, ...ccBody } = ccJson.proposal;
      assert.doesNotThrow(() => ProposeKnowledgeEntrySchema.parse(ccBody));
    } finally {
      try {
        instance.close();
      } catch {
        // ignore
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
