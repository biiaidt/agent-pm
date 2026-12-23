import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CreateProjectInput, UpsertContextBlockInput } from '@agent-pm/shared';
import type { AuthActor } from './auth.js';
import { createApp } from './app.js';
import type { AgentPmService } from './service.js';

export const SCENEVOCA_PROJECT: CreateProjectInput = {
  id: 'scenevoca',
  key_prefix: 'SV',
  name: 'SceneVoca (word-atlas)',
  description:
    'Multi-repo SceneVoca workspace covering Web/Capacitor/Electron client, Java Spring Boot backend, React admin console, static official website, and scene pack/media tooling.',
  max_concurrency: 1,
  default_lease_minutes: 30,
  max_retries: 2,
  repos: [
    {
      name: 'word-atlas',
      role: 'Primary client app (React + Vite + Capacitor iOS/Android + Electron desktop)',
      default_branch: 'main',
      paths: {
        macos: '$HOME/Code/word-atlas2/word-atlas',
        windows: '%USERPROFILE%\\Code\\word-atlas2\\word-atlas',
        linux: '~/Code/word-atlas2/word-atlas',
      },
      build_cmd: 'npm run build',
      test_cmd: 'npm test',
    },
    {
      name: 'word-atlas-server',
      role: 'Backend API server (Java / Maven / Spring Boot + Docker Compose)',
      default_branch: 'main',
      paths: {
        macos: '$HOME/Code/word-atlas2/word-atlas-server',
        windows: '%USERPROFILE%\\Code\\word-atlas2\\word-atlas-server',
        linux: '~/Code/word-atlas2/word-atlas-server',
      },
      build_cmd: 'mvn -q -DskipTests package',
      test_cmd: 'mvn test',
    },
    {
      name: 'word-atlas-admin',
      role: 'Admin console (React + Vite + TypeScript)',
      default_branch: 'main',
      paths: {
        macos: '$HOME/Code/word-atlas2/word-atlas-admin',
        windows: '%USERPROFILE%\\Code\\word-atlas2\\word-atlas-admin',
        linux: '~/Code/word-atlas2/word-atlas-admin',
      },
      build_cmd: 'npm run build',
      test_cmd: 'npx tsc --noEmit',
    },
    {
      name: 'word-atlas-offical-website',
      role: 'Official marketing website (Node build scripts + static fixtures)',
      default_branch: 'main',
      paths: {
        macos: '$HOME/Code/word-atlas2/word-atlas-offical-website',
        windows: '%USERPROFILE%\\Code\\word-atlas2\\word-atlas-offical-website',
        linux: '~/Code/word-atlas2/word-atlas-offical-website',
      },
      build_cmd: 'npm run build',
      test_cmd: 'npm test',
    },
    {
      name: 'word-atlas-assets',
      role: 'Scene pack builder, validator, and OSS asset tooling',
      default_branch: 'main',
      paths: {
        macos: '$HOME/Code/word-atlas2/word-atlas-assets',
        windows: '%USERPROFILE%\\Code\\word-atlas2\\word-atlas-assets',
        linux: '~/Code/word-atlas2/word-atlas-assets',
      },
      build_cmd: 'npm run verify',
      test_cmd: 'npm test',
    },
  ],
  redlines: [
    'Never commit .env files, signing keys (.p8/.jks/.p12), API tokens, or local database dumps.',
    'Always deploy and verify backend/content changes on test environment before promoting to online.',
    'Scene packs must be built as unified .zip archives via word-atlas-assets tooling and promoted via Admin Console (TEST -> PRE -> ONLINE), never pushed directly to production OSS.',
    'Never modify .gitignore proactively; respect existing repository ignore rules when staging files.',
    'Never report tests or builds as passed without pasting real command exit codes and output evidence.',
    'Verify client/server API contract compatibility across web, iOS, Android, and desktop builds.',
  ],
};

export const SCENEVOCA_CONTEXTS: UpsertContextBlockInput[] = [
  {
    slug: 'repo-map',
    title: 'SceneVoca 5-Repo Workspace Map',
    category: 'repo_map',
    summary:
      'Directory layout, responsibilities, and cross-repo contracts for all 5 SceneVoca repositories.',
    tags: ['repos', 'architecture', 'onboarding'],
    content: `# SceneVoca 5-Repo Workspace Map

All repositories live side-by-side under \`$HOME/Code/word-atlas2/\` (or \`~/Code/word-atlas2/\` on Linux, \`%USERPROFILE%\\Code\\word-atlas2\\\` on Windows).

| Repo | Role | Tech Stack |
| --- | --- | --- |
| \`word-atlas\` | Primary client (Web, Capacitor iOS/Android, Electron macOS/Windows) | TypeScript, React, Vite, Capacitor, Electron |
| \`word-atlas-server\` | Backend API server | Java, Maven (\`pom.xml\`), Docker Compose |
| \`word-atlas-admin\` | Internal admin console for content promotion & ops | TypeScript, React, Vite |
| \`word-atlas-offical-website\` | Official website static builder | Node.js ESM scripts, \`node:test\` |
| \`word-atlas-assets\` | Scene pack build/verify & OSS sync CLI | Node.js ESM tools, specs, \`node:test\` |

## Cross-Repo Rules
- Note the intentional spelling of \`word-atlas-offical-website\` (do not rename).
- Keep API request/response DTO changes synchronized across \`word-atlas-server\`, \`word-atlas\`, and \`word-atlas-admin\`.
- Keep scene pack schemas aligned between \`word-atlas-assets\`, \`word-atlas-server\`, and \`word-atlas\`.
`,
  },
  {
    slug: 'build-test-matrix',
    title: 'SceneVoca Build & Test Matrix',
    category: 'testing',
    summary:
      'Canonical L1 unit, L2 runtime/build, and L3 real-device verification commands per repository.',
    tags: ['build', 'testing', 'ci', 'macos', 'windows'],
    content: `# SceneVoca Build & Test Matrix

## word-atlas (Client)
- Unit tests (L1): \`npm test\`
- Web build: \`npm run build\`
- Desktop checks/tests: \`npm run desktop:check && npm run test:desktop\`
- Native web bundle (test env): \`npm run build:native:test\`
- Native sync: \`npm run ios:sync:test\` / \`npm run android:sync:test\`
- Smoke scripts: \`npm run test:reading\`, \`npm run test:scene-review\`, \`npm run test:monetization\`, \`npm run test:remote\`
- Packaging (L2/L3): \`npm run desktop:mac\`, \`npm run desktop:win\`, \`npm run android:apk:test\`

## word-atlas-server (Backend)
- Unit/integration tests (L1): \`mvn test\`
- Package (L2): \`mvn -DskipTests package\`

## word-atlas-admin (Admin Console)
- Type check (L1): \`npx tsc --noEmit\`
- Build (L2): \`npm run build\`

## word-atlas-offical-website (Official Website)
- Tests (L1): \`npm test\`
- Build (L2): \`npm run build\`

## word-atlas-assets (Scene Packs & OSS Tools)
- Tests (L1): \`npm test\`
- Verify pack (L2): \`npm run verify\`

## L3 Real-Device Checklist Guidance
Always include clear manual device steps for UI layout, audio playback, offline sync, IAP/entitlements, and macOS/Windows installer checks when changes affect native/desktop surfaces.
`,
  },
  {
    slug: 'redlines',
    title: 'SceneVoca Security & Release Redlines',
    category: 'redlines',
    summary:
      'Non-negotiable operational guardrails covering secrets, environments, scene pack promotion, and evidence integrity.',
    tags: ['security', 'release', 'redlines'],
    content: `# SceneVoca Security & Release Redlines

1. **No Secrets in Repos or Reports**: Never commit or paste \`.env\`, private keys (\`.p8\`, \`.p12\`, \`.jks\`), API tokens, or DB credentials into Git, task descriptions, context blocks, or run reports.
2. **Test-First Deployment**: Always deploy and verify changes on the \`test\` environment before promoting to \`online\`.
3. **Scene Pack Promotion Path**: Build unified \`.zip\` packs with \`word-atlas-assets\` and promote through Admin Console (\`TEST -> PRE -> ONLINE\`). Do not push unpackaged assets directly to production OSS.
4. **Respect \`.gitignore\`**: Do not modify or revert \`.gitignore\` files proactively.
5. **Strict Evidence Integrity**: Never fabricate command outputs, test counts, screenshots, or build results. Report failures, gaps, and manual-only checks honestly in \`implementation_diffs\` and \`test_results\`.
`,
  },
];

export function seedSceneVoca(service: AgentPmService): {
  project_created: boolean;
  contexts_upserted: number;
} {
  const actor: AuthActor = {
    kind: 'bearer',
    token_id: null,
    session_id: null,
    user_id: null,
    username: null,
    display_name: null,
    name: 'seed-scenevoca',
    role: 'admin',
    project_ids: ['*'],
    user_project_ids: null,
  };

  let projectCreated = false;
  const existing = service.listProjects(actor).find((p) => p.id === SCENEVOCA_PROJECT.id);
  if (!existing) {
    service.createProject(SCENEVOCA_PROJECT, actor);
    projectCreated = true;
  }

  for (const ctx of SCENEVOCA_CONTEXTS) {
    service.upsertContextBlock(SCENEVOCA_PROJECT.id, ctx, actor);
  }

  return {
    project_created: projectCreated,
    contexts_upserted: SCENEVOCA_CONTEXTS.length,
  };
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const instance = createApp();
  try {
    const result = seedSceneVoca(instance.service);
    console.log(
      `[agent-pm] Seeded project "scenevoca" (created=${result.project_created}, contexts_upserted=${result.contexts_upserted}).`,
    );
  } finally {
    instance.close();
  }
}
