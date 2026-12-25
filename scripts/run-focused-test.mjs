#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_DIR = path.join(REPO_ROOT, 'packages', 'server');
const SERVER_TEST_DIR = path.join(SERVER_DIR, 'test');
const SHARED_DIR = path.join(REPO_ROOT, 'packages', 'shared');
const SHARED_DIST_ENTRY = path.join(SHARED_DIR, 'dist', 'index.js');

function printHelp() {
  console.log(`Usage: npm run test:file -- <test-file...> [node --test flags...]

Run one or more focused test files quickly (~0.2s) without running the full suite.
Automatically rebuilds @agent-pm/shared only when its dist output is missing or older than packages/shared/src.

Examples:
  npm run test:file -- markdown-renderer.test.ts
  npm run test:file -- api
  npm run test:file -- packages/server/test/andon-failure-handoff-apm19.test.ts
  npm run test:file -- api.test.ts --test-name-pattern="auth matrix"`);
}

function newestMtimeMs(targetPath) {
  if (!fs.existsSync(targetPath)) return 0;
  const stat = fs.statSync(targetPath);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = stat.mtimeMs;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    const full = path.join(targetPath, entry.name);
    const childMtime = newestMtimeMs(full);
    if (childMtime > newest) newest = childMtime;
  }
  return newest;
}

function ensureSharedBuilt() {
  const distExists = fs.existsSync(SHARED_DIST_ENTRY);
  const distMtime = distExists ? fs.statSync(SHARED_DIST_ENTRY).mtimeMs : 0;
  const srcNewest = Math.max(
    newestMtimeMs(path.join(SHARED_DIR, 'src')),
    newestMtimeMs(path.join(SHARED_DIR, 'package.json')),
    newestMtimeMs(path.join(SHARED_DIR, 'tsconfig.json')),
  );

  if (distExists && distMtime >= srcNewest) {
    return;
  }

  console.error('[test:file] Building @agent-pm/shared (missing or stale dist)...');
  const build = spawnSync('npm', ['run', '-w', '@agent-pm/shared', 'build'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
  if (build.status !== 0) {
    process.exit(build.status ?? 1);
  }
}

function resolveTestFile(input) {
  const candidates = [
    path.resolve(REPO_ROOT, input),
    path.resolve(SERVER_DIR, input),
    path.resolve(SERVER_TEST_DIR, input),
    path.resolve(SERVER_TEST_DIR, input.endsWith('.test.ts') ? input : `${input}.test.ts`),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

const rawArgs = process.argv.slice(2);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) {
  printHelp();
  process.exit(0);
}

const testInputs = [];
const extraFlags = [];
for (const arg of rawArgs) {
  if (arg === '--') continue;
  if (arg.startsWith('-')) {
    extraFlags.push(arg);
  } else {
    testInputs.push(arg);
  }
}

if (testInputs.length === 0) {
  console.error('[test:file] Error: please specify at least one test file.');
  console.error('Example: npm run test:file -- markdown-renderer.test.ts');
  process.exit(2);
}

const resolvedFiles = [];
for (const input of testInputs) {
  const resolved = resolveTestFile(input);
  if (!resolved) {
    const available = fs
      .readdirSync(SERVER_TEST_DIR)
      .filter((name) => name.endsWith('.test.ts'))
      .sort()
      .slice(0, 8)
      .join(', ');
    console.error(`[test:file] Error: test file not found: "${input}"`);
    console.error(`[test:file] Available in packages/server/test/: ${available}, ...`);
    process.exit(2);
  }
  resolvedFiles.push(resolved);
}

ensureSharedBuilt();

const result = spawnSync(
  process.execPath,
  ['--import', 'tsx', '--test', ...extraFlags, ...resolvedFiles],
  {
    cwd: SERVER_DIR,
    stdio: 'inherit',
  },
);

process.exit(result.status ?? 1);
