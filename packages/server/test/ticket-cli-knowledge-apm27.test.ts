import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { serve } from '@hono/node-server';
import { createApp, type AppInstance } from '../src/app.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI_PATH = path.resolve(__dirname, '../../../skills/agent-pm-ticket/scripts/ticket-cli.mjs');

interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  json: Record<string, any> | null;
}

async function runCli(
  args: string[],
  envOverrides: Record<string, string | undefined> = {},
  stdinText?: string,
): Promise<CliResult> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.AGENT_PM_URL;
  delete env.AGENT_PM_TOKEN;
  delete env.AGENT_PM_DEFAULT_PROJECT;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }

  try {
    const child = execFileAsync(process.execPath, [CLI_PATH, ...args], {
      env,
      maxBuffer: 10 * 1024 * 1024,
    });
    if (stdinText !== undefined && child.child.stdin) {
      child.child.stdin.write(stdinText);
      child.child.stdin.end();
    }
    const { stdout, stderr } = await child;
    let json: Record<string, any> | null = null;
    try {
      json = JSON.parse(stdout) as Record<string, any>;
    } catch {
      json = null;
    }
    return { exitCode: 0, stdout, stderr, json };
  } catch (err: any) {
    const stdout = String(err.stdout ?? '');
    const stderr = String(err.stderr ?? '');
    let json: Record<string, any> | null = null;
    try {
      json = JSON.parse(stdout) as Record<string, any>;
    } catch {
      json = null;
    }
    return {
      exitCode: typeof err.code === 'number' ? err.code : 1,
      stdout,
      stderr,
      json,
    };
  }
}

describe('APM-27: ticket-cli.mjs knowledge-search, knowledge-pack, knowledge-propose, knowledge-proposals & knowledge-review', () => {
  let tmpDir: string;
  let instance: AppInstance;
  let server: ReturnType<typeof serve>;
  let baseUrl: string;
  let adminToken: string;
  let orchToken: string;
  let workerTokenA: string;
  let workerTokenB: string;

  async function apiCall(method: string, p: string, token: string, body?: unknown) {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as Record<string, any>) : {};
    return { status: res.status, data };
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm27-cli-'));
    instance = createApp({
      dataDir: tmpDir,
      adminPassword: 'AdminPass#APM27!',
      silentBootstrap: true,
      webDistDir: path.join(tmpDir, 'no-web-dist'),
    });

    const tokenFile = fs.readFileSync(path.join(tmpDir, 'bootstrap-tokens.txt'), 'utf8');
    const extract = (label: string): string => {
      const match = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
      assert.ok(match, `Missing bootstrap token for ${label}`);
      return match[1];
    };
    adminToken = extract('ADMIN');

    await new Promise<void>((resolve) => {
      server = serve(
        {
          fetch: instance.app.fetch,
          hostname: '127.0.0.1',
          port: 0,
        },
        (info) => {
          baseUrl = `http://127.0.0.1:${info.port}`;
          resolve();
        },
      );
    });

    const proj = await apiCall('POST', '/api/projects', adminToken, {
      id: 'proj-kb27',
      key_prefix: 'KB',
      name: 'APM27 Knowledge CLI Project',
      redlines: [
        'Never touch production :3200 or repo ./data',
        'Never commit .env or tokens',
      ],
    });
    assert.equal(proj.status, 201);

    const orchRes = await apiCall('POST', '/api/tokens', adminToken, {
      name: 'kb27-orch',
      role: 'orchestrator',
      project_ids: ['proj-kb27'],
    });
    assert.equal(orchRes.status, 201);
    orchToken = String(orchRes.data.token);

    const workerARes = await apiCall('POST', '/api/tokens', adminToken, {
      name: 'kb27-worker-a',
      role: 'worker',
      project_ids: ['proj-kb27'],
    });
    assert.equal(workerARes.status, 201);
    workerTokenA = String(workerARes.data.token);

    const workerBRes = await apiCall('POST', '/api/tokens', adminToken, {
      name: 'kb27-worker-b',
      role: 'worker',
      project_ids: ['proj-kb27'],
    });
    assert.equal(workerBRes.status, 201);
    workerTokenB = String(workerBRes.data.token);

    // Seed tiered knowledge entries (L0 redline, L1 topology, L2 pitfall/playbook, L3 glossary)
    const seedEntries = [
      {
        slug: 'isolated-port-redline',
        title: 'Isolated Port Redline',
        kind: 'redline',
        category: 'redlines',
        priority: 0,
        one_liner: 'Never touch production :3200 or repo ./data during verification.',
        summary: 'Isolated verification port and data dir safety rule.',
        content:
          'Never touch production :3200 or repo ./data. Always verify on isolated ports 3295-3299 with temporary DATA_DIR. 隔离端口红线。',
        tags: ['redline', 'isolation'],
        applies_to: { repos: ['agent-pm'], modules: ['packages/server'], capabilities: ['node'] },
      },
      {
        slug: 'monorepo-topology',
        title: 'Monorepo Build Topology',
        kind: 'topology',
        category: 'architecture',
        priority: 1,
        one_liner: 'Compile @agent-pm/shared before server or web typecheck and tests.',
        summary: 'Workspace dependency graph and build order.',
        content:
          'Build order: packages/shared -> packages/server & packages/web. '.repeat(25),
        tags: ['topology', 'build'],
        applies_to: { repos: ['agent-pm'], modules: ['packages/shared'], capabilities: ['node'] },
      },
      {
        slug: 'fts5-trigram-pitfall',
        title: 'FTS5 Trigram Quoting Pitfall',
        kind: 'pitfall',
        category: 'other',
        priority: 1,
        one_liner: 'Wrap >=3 char FTS5 trigram queries in double quotes to escape hyphens.',
        summary: 'Hybrid FTS5 + CJK short-token search escaping guide.',
        content:
          'FTS5 trigram tokens with hyphens or colons must be double-quoted; 1-2 char CJK terms like 隔离 use LIKE ESCAPE. '.repeat(25),
        tags: ['fts5', 'search', 'sqlite'],
        applies_to: { repos: ['agent-pm'], modules: ['packages/server/src/knowledge.ts'], capabilities: [] },
      },
      {
        slug: 'glossary-terms',
        title: 'Domain Glossary Terms',
        kind: 'glossary',
        category: 'other',
        priority: 3,
        one_liner: 'Standard definitions for Andon, SSOT, and two-hop pack.',
        summary: 'Glossary for project terminology.',
        content: 'Glossary definitions and background notes. '.repeat(40),
        tags: ['glossary'],
        applies_to: { repos: [], modules: [], capabilities: [] },
      },
      {
        slug: 'extra-playbook-alpha',
        title: 'Extra Playbook Alpha',
        kind: 'playbook',
        category: 'testing',
        priority: 2,
        one_liner: 'Playbook alpha for overflow and truncation testing.',
        summary: 'Overflow playbook alpha.',
        content: 'Detailed playbook alpha instructions for testing truncation and omission. '.repeat(30),
        tags: ['playbook'],
        applies_to: { repos: ['other-repo'], modules: [], capabilities: [] },
      },
    ];

    for (const entry of seedEntries) {
      const { slug, ...rest } = entry;
      const putRes = await apiCall(
        'PUT',
        `/api/projects/proj-kb27/contexts/${encodeURIComponent(slug)}`,
        orchToken,
        rest,
      );
      assert.equal(putRes.status, 200, `Failed to seed ${slug}: ${JSON.stringify(putRes.data)}`);
    }

    const taskRes = await apiCall('POST', '/api/projects/proj-kb27/tasks', orchToken, {
      title: 'Fix FTS5 trigram search escaping for 隔离端口',
      description: 'Investigate FTS5 trigram query handling in agent-pm knowledge search.',
      type: 'bug',
      priority: 1,
      status: 'ready',
      target_repos: ['agent-pm'],
      acceptance_criteria: [{ id: 'AC-1', text: 'FTS5 search works with hyphens and CJK terms' }],
    });
    assert.equal(taskRes.status, 201);
    assert.equal(taskRes.data.key, 'KB-1');
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    try {
      instance.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('provides layered --help with concrete Examples for all 5 knowledge subcommands', async () => {
    const topHelp = await runCli(['--help']);
    assert.equal(topHelp.exitCode, 0);

    const cmds = [
      'knowledge-search',
      'knowledge-pack',
      'knowledge-propose',
      'knowledge-proposals',
      'knowledge-review',
    ];
    for (const cmd of cmds) {
      assert.ok(topHelp.stdout.includes(cmd), `Top --help missing ${cmd}`);
      const subHelp = await runCli([cmd, '--help']);
      assert.equal(subHelp.exitCode, 0, `${cmd} --help exited ${subHelp.exitCode}`);
      assert.ok(subHelp.stdout.includes('Examples:'), `${cmd} --help missing Examples:`);
      assert.ok(subHelp.stdout.includes('--json'), `${cmd} --help missing --json`);
    }
  });

  it('fast-fails with exit code 2 and actionable examples on invalid or missing flags', async () => {
    const env = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: orchToken };

    const badKind = await runCli(
      ['knowledge-search', '--project', 'proj-kb27', '--kind', 'invalid-kind'],
      env,
    );
    assert.equal(badKind.exitCode, 2);
    assert.equal(badKind.json?.error, 'INVALID_KNOWLEDGE_KIND');
    assert.ok(badKind.json?.example);

    const badAction = await runCli(
      ['knowledge-propose', '--project', 'proj-kb27', '--action', 'delete', '--slug', 'abc', '--rationale', 'x'],
      env,
    );
    assert.equal(badAction.exitCode, 2);
    assert.equal(badAction.json?.error, 'INVALID_PROPOSAL_ACTION');

    const missingContent = await runCli(
      ['knowledge-propose', '--project', 'proj-kb27', '--action', 'create', '--slug', 'new-tip', '--title', 'Tip', '--rationale', 'Needed'],
      env,
    );
    assert.equal(missingContent.exitCode, 2);
    assert.equal(missingContent.json?.error, 'MISSING_CONTENT');

    const rejectWithoutNote = await runCli(
      ['knowledge-review', '--id', 'prop-123', '--decision', 'reject'],
      env,
    );
    assert.equal(rejectWithoutNote.exitCode, 2);
    assert.equal(rejectWithoutNote.json?.error, 'MISSING_REVIEW_NOTE');
  });

  it('executes two-hop knowledge-search (Hop-1 lightweight cards -> Hop-2 full Markdown)', async () => {
    const env = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: workerTokenA };

    // Hop 1: hybrid EN + CJK short-token search defaults to include_content=false
    const hop1 = await runCli(
      ['knowledge-search', '--project', 'proj-kb27', '--query', 'FTS5 隔离', '--json'],
      env,
    );
    assert.equal(hop1.exitCode, 0, hop1.stderr);
    assert.equal(hop1.json?.ok, true);
    assert.equal(hop1.json?.include_content, false);
    assert.ok(hop1.json?.count >= 1);
    const firstCard = hop1.json?.contexts[0];
    assert.equal(firstCard.slug, 'fts5-trigram-pitfall');
    assert.equal(firstCard.content, undefined, 'Hop-1 card must omit full content');
    assert.ok(typeof firstCard.snippet === 'string' && firstCard.snippet.length > 0);

    // Hop 2: expand exact slug with --include-content true
    const hop2 = await runCli(
      [
        'knowledge-search',
        '--project', 'proj-kb27',
        '--slug', 'fts5-trigram-pitfall',
        '--include-content', 'true',
        '--json',
      ],
      env,
    );
    assert.equal(hop2.exitCode, 0, hop2.stderr);
    assert.equal(hop2.json?.include_content, true);
    assert.equal(hop2.json?.count, 1);
    assert.match(hop2.json?.contexts[0].content, /FTS5 trigram tokens/);
  });

  it('debugs knowledge-pack by --task and by --project --query with budget & truncation visualization (--json and --pretty)', async () => {
    const env = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: workerTokenA };
    const outFile = path.join(tmpDir, 'pack-kb1.json');

    // Tight budget (1200 chars) forces visible truncation / omission in visualization
    const packJsonRes = await runCli(
      ['knowledge-pack', '--task', 'KB-1', '--max-chars', '1200', '--out', outFile, '--json'],
      env,
    );
    assert.equal(packJsonRes.exitCode, 0, packJsonRes.stderr);
    assert.equal(packJsonRes.json?.ok, true);
    assert.equal(packJsonRes.json?.pack?.task_key, 'KB-1');
    assert.equal(packJsonRes.json?.pack?.max_chars, 1200);
    assert.equal(packJsonRes.json?.pack?.fallback_mode, 'repo_targeted');
    assert.ok(packJsonRes.json?.visualization?.summary_line.includes('KB-1'));
    assert.ok(packJsonRes.json?.visualization?.budget_bars?.l0?.bar.startsWith('['));
    assert.ok(packJsonRes.json?.visualization?.budget_bars?.l2?.bar.startsWith('['));
    assert.ok(typeof packJsonRes.json?.visualization?.rendered_text === 'string');
    assert.ok(fs.existsSync(outFile));
    const savedPack = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.equal(savedPack.task_key, 'KB-1');

    // --pretty prints human-readable budget bars & truncation report directly to stdout
    const packPretty = await runCli(
      ['knowledge-pack', '--task', 'KB-1', '--max-chars', '1200', '--pretty'],
      env,
    );
    assert.equal(packPretty.exitCode, 0, packPretty.stderr);
    assert.match(packPretty.stdout, /Knowledge Pack \[proj-kb27 \/ KB-1\]/);
    assert.match(packPretty.stdout, /Layer Budget Breakdown:/);
    assert.match(packPretty.stdout, /L0 Redlines/);
    assert.match(packPretty.stdout, /L1 Topology/);
    assert.match(packPretty.stdout, /L2 Relevant/);
    assert.match(packPretty.stdout, /L3 Index/);
    assert.match(packPretty.stdout, /Truncation & Omission Summary:/);

    // Query-based pack without --task
    const packByQuery = await runCli(
      [
        'knowledge-pack',
        '--project', 'proj-kb27',
        '--query', 'FTS5 trigram',
        '--repo', 'agent-pm',
        '--max-chars', '4000',
        '--json',
      ],
      env,
    );
    assert.equal(packByQuery.exitCode, 0, packByQuery.stderr);
    assert.equal(packByQuery.json?.pack?.project_id, 'proj-kb27');
    assert.equal(packByQuery.json?.pack?.task_key, null);
  });

  it('enforces full knowledge-propose -> knowledge-proposals -> knowledge-review lifecycle with dry-run, RBAC, dedupe, 422 secret guard & revisions', async () => {
    const workerAEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: workerTokenA };
    const workerBEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: workerTokenB };
    const orchEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: orchToken };

    // 1. Dry-run proposal does not mutate server
    const dryRes = await runCli(
      [
        'knowledge-propose',
        '--project', 'proj-kb27',
        '--action', 'create',
        '--slug', 'cli-proposed-pitfall',
        '--title', 'CLI Proposed Pitfall',
        '--kind', 'pitfall',
        '--priority', 'P1',
        '--repo', 'agent-pm',
        '--source-task-key', 'KB-1',
        '--rationale', 'Discovered while verifying CLI proposal flow',
        '--content', 'Always quote FTS5 trigram tokens containing dashes.',
        '--dry-run',
        '--json',
      ],
      workerAEnv,
    );
    assert.equal(dryRes.exitCode, 0, dryRes.stderr);
    assert.equal(dryRes.json?.dry_run, true);
    assert.equal(dryRes.json?.payload?.target_slug, 'cli-proposed-pitfall');

    // Confirm nothing created on server yet
    const listBefore = await runCli(
      ['knowledge-proposals', '--project', 'proj-kb27', '--status', 'pending', '--json'],
      orchEnv,
    );
    assert.equal(listBefore.exitCode, 0);
    assert.equal(listBefore.json?.total, 0);

    // 2. Secret leak blocked with 422 SECRET_LEAK_DETECTED
    const syntheticLeak = ['apm', '0123456789abcdef0123456789abcdef'].join('_');
    const secretRes = await runCli(
      [
        'knowledge-propose',
        '--project', 'proj-kb27',
        '--action', 'create',
        '--slug', 'leaked-secret-test',
        '--title', 'Bad Entry',
        '--rationale', 'Should fail secret scan',
        '--content', `Do not leak ${syntheticLeak} here.`,
        '--json',
      ],
      workerAEnv,
    );
    assert.equal(secretRes.exitCode, 1);
    assert.equal(secretRes.json?.status, 422);
    assert.equal(secretRes.json?.error, 'SECRET_LEAK_DETECTED');

    // 3. Real proposal by Worker A
    const propA = await runCli(
      [
        'knowledge-propose',
        '--project', 'proj-kb27',
        '--action', 'create',
        '--slug', 'cli-proposed-pitfall',
        '--title', 'CLI Proposed Pitfall',
        '--kind', 'pitfall',
        '--priority', 'P1',
        '--repo', 'agent-pm',
        '--source-task-key', 'KB-1',
        '--rationale', 'Discovered while verifying CLI proposal flow',
        '--content', 'Always quote FTS5 trigram tokens containing dashes.',
        '--json',
      ],
      workerAEnv,
    );
    assert.equal(propA.exitCode, 0, propA.stderr);
    const proposalId = String(propA.json?.proposal?.id);
    assert.ok(proposalId);
    assert.equal(propA.json?.proposal?.status, 'pending');

    // Status exposes pending_knowledge_proposals_count = 1
    const statusRes = await runCli(['status', '--project', 'proj-kb27'], orchEnv);
    assert.equal(statusRes.exitCode, 0);
    assert.equal(statusRes.json?.pending_knowledge_proposals_count, 1);

    // 4. Worker B cannot collide on same pending slug (409 DUPLICATE_PENDING_PROPOSAL)
    const propB = await runCli(
      [
        'knowledge-propose',
        '--project', 'proj-kb27',
        '--action', 'create',
        '--slug', 'cli-proposed-pitfall',
        '--title', 'Worker B Attempt',
        '--rationale', 'Should conflict',
        '--content', 'Different content from worker B.',
        '--json',
      ],
      workerBEnv,
    );
    assert.equal(propB.exitCode, 1);
    assert.equal(propB.json?.status, 409);
    assert.equal(propB.json?.error, 'DUPLICATE_PENDING_PROPOSAL');

    // 5. Worker RBAC isolation on knowledge-proposals: Worker B sees 0, Worker A sees 1, Orch sees 1
    const listWorkerB = await runCli(
      ['knowledge-proposals', '--project', 'proj-kb27', '--status', 'pending', '--json'],
      workerBEnv,
    );
    assert.equal(listWorkerB.exitCode, 0);
    assert.equal(listWorkerB.json?.total, 0);

    const listWorkerA = await runCli(
      ['knowledge-proposals', '--project', 'proj-kb27', '--id', proposalId, '--json'],
      workerAEnv,
    );
    assert.equal(listWorkerA.exitCode, 0);
    assert.equal(listWorkerA.json?.proposal?.id, proposalId);

    // 6. Worker cannot call knowledge-review (403 FORBIDDEN)
    const workerReview = await runCli(
      [
        'knowledge-review',
        '--project', 'proj-kb27',
        '--id', proposalId,
        '--decision', 'approve',
        '--json',
      ],
      workerAEnv,
    );
    assert.equal(workerReview.exitCode, 1);
    assert.equal(workerReview.json?.status, 403);
    assert.equal(workerReview.json?.error, 'FORBIDDEN');

    // 7. Orchestrator approves proposal -> atomically updates project_contexts + revisions + FTS5
    const approveRes = await runCli(
      [
        'knowledge-review',
        '--project', 'proj-kb27',
        '--id', proposalId,
        '--decision', 'approve',
        '--note', 'Verified and approved via CLI',
        '--json',
      ],
      orchEnv,
    );
    assert.equal(approveRes.exitCode, 0, approveRes.stderr);
    assert.equal(approveRes.json?.proposal?.status, 'approved');
    assert.equal(approveRes.json?.applied_context?.slug, 'cli-proposed-pitfall');
    assert.equal(approveRes.json?.applied_context?.version, 1);

    // Immediately searchable via knowledge-search and recorded in /revisions
    const searchApproved = await runCli(
      ['knowledge-search', '--project', 'proj-kb27', '--slug', 'cli-proposed-pitfall', '--include-content', 'true', '--json'],
      workerAEnv,
    );
    assert.equal(searchApproved.exitCode, 0);
    assert.equal(searchApproved.json?.count, 1);
    assert.match(searchApproved.json?.contexts[0].content, /quote FTS5 trigram/);

    const revRes = await apiCall(
      'GET',
      '/api/projects/proj-kb27/knowledge/cli-proposed-pitfall/revisions',
      workerTokenA,
    );
    assert.equal(revRes.status, 200);
    assert.equal(revRes.data.revisions.length, 1);
    assert.equal(revRes.data.revisions[0].proposal_id, proposalId);
  });
});
