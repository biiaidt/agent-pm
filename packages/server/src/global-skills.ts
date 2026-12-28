import crypto from 'node:crypto';
import {
  CreateGlobalSkillSchema,
  GLOBAL_SKILL_MAX_BUNDLE_BYTES,
  GLOBAL_SKILL_MAX_FILES,
  GLOBAL_SKILL_MAX_FILE_BYTES,
  GetGlobalSkillQuerySchema,
  GlobalSkillSlugSchema,
  ListGlobalSkillsQuerySchema,
  PatchGlobalSkillStatusSchema,
  RollbackGlobalSkillSchema,
  UpsertGlobalSkillSchema,
  buildGlobalSkillBundleCanonicalManifest,
  compareCanonicalPath,
  computeGlobalSkillVersionDiff,
  deriveGlobalSkillSummary,
  extractSkillFrontmatterMeta,
  normalizeGlobalSkillTags,
  scanGlobalSkillExtraSecrets,
  validateGlobalSkillFilePath,
  type GlobalSkillDetailDTO,
  type GlobalSkillDiffDTO,
  type GlobalSkillFileDTO,
  type GlobalSkillFileMetaDTO,
  type GlobalSkillStatus,
  type GlobalSkillSummaryDTO,
  type GlobalSkillVersionDetailDTO,
  type GlobalSkillVersionSummaryDTO,
} from '@agent-pm/shared';
import { assertRole, type AuthActor } from './auth.js';
import { parseJson, withImmediateTransaction, type Db } from './db.js';
import { HttpError } from './errors.js';
import { assertNoSecrets, parseOrThrow } from './service.js';
import { buildZipArchive } from './zip.js';

type Row = Record<string, unknown>;

const WRITE_ROLES = ['admin', 'orchestrator'] as const;
const READ_ROLES = ['admin', 'orchestrator', 'member', 'worker'] as const;

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256Utf8(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function assertValidUtf8Text(filePath: string, content: string): Buffer {
  if (content.includes('\0')) {
    throw new HttpError(
      400,
      'BINARY_FILE_NOT_ALLOWED',
      `File "${filePath}" contains NUL bytes and appears to be binary`,
      { path: filePath },
    );
  }
  const buf = Buffer.from(content, 'utf8');
  // Re-decode strictly to catch lone UTF-16 surrogates / invalid sequences
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new HttpError(
      400,
      'INVALID_UTF8_FILE',
      `File "${filePath}" is not valid UTF-8 text`,
      { path: filePath },
    );
  }
  return buf;
}

interface NormalizedBundle {
  files: GlobalSkillFileDTO[];
  skillMd: string;
  bundleSha256: string;
  totalBytes: number;
}

function validateAndNormalizeFiles(
  rawFiles: ReadonlyArray<{ path: string; content: string }>,
): NormalizedBundle {
  if (rawFiles.length === 0) {
    throw new HttpError(400, 'EMPTY_SKILL_BUNDLE', 'Skill bundle must contain at least SKILL.md');
  }
  if (rawFiles.length > GLOBAL_SKILL_MAX_FILES) {
    throw new HttpError(
      413,
      'SKILL_BUNDLE_TOO_MANY_FILES',
      `Skill bundle exceeds maximum file count (${GLOBAL_SKILL_MAX_FILES})`,
      { max_files: GLOBAL_SKILL_MAX_FILES, received: rawFiles.length },
    );
  }

  const seenPaths = new Set<string>();
  const normalized: GlobalSkillFileDTO[] = [];
  let totalBytes = 0;

  for (const raw of rawFiles) {
    const check = validateGlobalSkillFilePath(raw.path);
    if (!check.ok || !check.normalized) {
      if (check.code === 'ENV_FILE_BLOCKED') {
        throw new HttpError(
          422,
          'SECRET_LEAK_DETECTED',
          check.reason ?? `Refused potential secret file "${raw.path}"`,
          { rules: ['env_file_blocked'], path: raw.path },
        );
      }
      throw new HttpError(
        400,
        check.code ?? 'INVALID_SKILL_FILE_PATH',
        check.reason ?? `Invalid file path "${raw.path}"`,
        { path: raw.path },
      );
    }

    const filePath = check.normalized;
    if (seenPaths.has(filePath)) {
      throw new HttpError(
        400,
        'DUPLICATE_SKILL_FILE_PATH',
        `Duplicate file path "${filePath}" in skill bundle`,
        { path: filePath },
      );
    }
    seenPaths.add(filePath);

    const buf = assertValidUtf8Text(filePath, raw.content);
    if (buf.byteLength > GLOBAL_SKILL_MAX_FILE_BYTES) {
      throw new HttpError(
        413,
        'SKILL_FILE_TOO_LARGE',
        `File "${filePath}" exceeds max size of ${GLOBAL_SKILL_MAX_FILE_BYTES} bytes`,
        { path: filePath, size_bytes: buf.byteLength, max_bytes: GLOBAL_SKILL_MAX_FILE_BYTES },
      );
    }
    totalBytes += buf.byteLength;
    if (totalBytes > GLOBAL_SKILL_MAX_BUNDLE_BYTES) {
      throw new HttpError(
        413,
        'SKILL_BUNDLE_TOO_LARGE',
        `Skill bundle exceeds max total size of ${GLOBAL_SKILL_MAX_BUNDLE_BYTES} bytes`,
        { total_bytes: totalBytes, max_bytes: GLOBAL_SKILL_MAX_BUNDLE_BYTES },
      );
    }

    normalized.push({
      path: filePath,
      sha256: sha256Buffer(buf),
      size_bytes: buf.byteLength,
      content: raw.content,
    });
  }

  normalized.sort((a, b) => compareCanonicalPath(a.path, b.path));
  const skillMdFile = normalized.find((f) => f.path === 'SKILL.md');
  if (!skillMdFile || skillMdFile.content.trim().length === 0) {
    throw new HttpError(
      400,
      'SKILL_MD_REQUIRED',
      'Skill bundle must include a non-empty root "SKILL.md" file',
    );
  }

  const canonicalManifest = buildGlobalSkillBundleCanonicalManifest(normalized);
  const bundleSha256 = sha256Utf8(canonicalManifest);

  return {
    files: normalized,
    skillMd: skillMdFile.content,
    bundleSha256,
    totalBytes,
  };
}

function assertGlobalSkillNoSecrets(
  payload: unknown,
  files: readonly { path: string; content: string }[],
  label: string,
): void {
  assertNoSecrets(payload, label);
  const extraHits = scanGlobalSkillExtraSecrets(files);
  if (extraHits.length > 0) {
    throw new HttpError(
      422,
      'SECRET_LEAK_DETECTED',
      `Refused ${label}: detected potential secret(s) matching [${extraHits.join(', ')}]`,
      { rules: extraHits },
    );
  }
}

function parseStoredFiles(raw: unknown): GlobalSkillFileDTO[] {
  const arr = parseJson<GlobalSkillFileDTO[]>(raw, []);
  if (!Array.isArray(arr)) return [];
  return arr
    .filter(
      (f): f is GlobalSkillFileDTO =>
        Boolean(f) && typeof f.path === 'string' && typeof f.content === 'string',
    )
    .map((f) => ({
      path: f.path,
      sha256: typeof f.sha256 === 'string' && f.sha256 ? f.sha256 : sha256Utf8(f.content),
      size_bytes:
        typeof f.size_bytes === 'number' && Number.isFinite(f.size_bytes)
          ? f.size_bytes
          : Buffer.byteLength(f.content, 'utf8'),
      content: f.content,
    }))
    .sort((a, b) => compareCanonicalPath(a.path, b.path));
}

function toSummaryDTO(row: Row): GlobalSkillSummaryDTO {
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    summary: String(row.summary ?? ''),
    tags: parseJson<string[]>(row.tags_json, []),
    status: (row.status === 'archived' ? 'archived' : 'active') as GlobalSkillStatus,
    version: Number(row.version),
    bundle_sha256: String(row.bundle_sha256),
    file_count: Number(row.file_count),
    total_bytes: Number(row.total_bytes),
    changelog: String(row.changelog ?? ''),
    updated_by: String(row.updated_by),
    updated_by_role: String(row.updated_by_role),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function toFilesManifest(files: readonly GlobalSkillFileDTO[]): GlobalSkillFileMetaDTO[] {
  return files.map((f) => ({
    path: f.path,
    sha256: f.sha256,
    size_bytes: f.size_bytes,
  }));
}

function projectDetailFiles(
  files: readonly GlobalSkillFileDTO[],
  options: { include_files?: boolean; file_paths?: string[] },
): {
  skillMd: string;
  filesManifest: GlobalSkillFileMetaDTO[];
  files?: GlobalSkillFileDTO[];
  missingFilePaths?: string[];
} {
  const skillMdFile = files.find((f) => f.path === 'SKILL.md');
  const skillMd = skillMdFile ? skillMdFile.content : '';
  const filesManifest = toFilesManifest(files);

  if (options.include_files) {
    return {
      skillMd,
      filesManifest,
      files: [...files],
    };
  }

  if (options.file_paths && options.file_paths.length > 0) {
    const byPath = new Map(files.map((f) => [f.path, f]));
    const selected: GlobalSkillFileDTO[] = [];
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const rawPath of options.file_paths) {
      const cleaned = rawPath.trim();
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      const hit = byPath.get(cleaned);
      if (hit) selected.push(hit);
      else missing.push(cleaned);
    }
    return {
      skillMd,
      filesManifest,
      files: selected,
      ...(missing.length > 0 ? { missingFilePaths: missing } : {}),
    };
  }

  return {
    skillMd,
    filesManifest,
  };
}

function toVersionSummaryDTO(row: Row): GlobalSkillVersionSummaryDTO {
  return {
    id: String(row.id),
    skill_id: String(row.skill_id),
    slug: String(row.slug),
    version: Number(row.version),
    name: String(row.name),
    summary: String(row.summary ?? ''),
    tags: parseJson<string[]>(row.tags_json, []),
    status: (row.status === 'archived' ? 'archived' : 'active') as GlobalSkillStatus,
    bundle_sha256: String(row.bundle_sha256),
    file_count: Number(row.file_count),
    total_bytes: Number(row.total_bytes),
    changelog: String(row.changelog ?? ''),
    change_type: String(row.change_type ?? 'upsert'),
    updated_by: String(row.updated_by),
    updated_by_role: String(row.updated_by_role),
    created_at: String(row.created_at),
  };
}

export class GlobalSkillsService {
  constructor(private readonly db: Db) {}

  listSkills(
    rawQuery: unknown,
    actor: AuthActor,
  ): {
    skills: GlobalSkillSummaryDTO[];
    total: number;
    limit: number;
    offset: number;
  } {
    assertRole(actor, READ_ROLES);
    const query = parseOrThrow(ListGlobalSkillsQuerySchema, rawQuery ?? {});
    const statusFilter = query.status ?? 'active';
    const limit = query.limit ?? 100;
    const offset = query.offset ?? 0;

    // Deliberately exclude files_json in SELECT to keep list queries fast & zero-content
    const rows = this.db
      .prepare(
        `SELECT id, slug, name, summary, tags_json, status, version, bundle_sha256,
                file_count, total_bytes, changelog, updated_by, updated_by_role,
                created_at, updated_at
         FROM global_skills
         ORDER BY updated_at DESC, slug ASC`,
      )
      .all() as Row[];

    let items = rows.map((r) => toSummaryDTO(r));

    if (statusFilter !== 'all') {
      items = items.filter((s) => s.status === statusFilter);
    }

    if (query.tag) {
      const wantTag = query.tag.trim().toLowerCase();
      items = items.filter((s) => s.tags.some((t) => t.toLowerCase() === wantTag));
    }

    if (query.q) {
      const needle = query.q.trim().toLowerCase();
      items = items.filter(
        (s) =>
          s.slug.toLowerCase().includes(needle) ||
          s.name.toLowerCase().includes(needle) ||
          s.summary.toLowerCase().includes(needle) ||
          s.tags.some((t) => t.toLowerCase().includes(needle)),
      );
    }

    const total = items.length;
    const paged = items.slice(offset, offset + limit);
    return { skills: paged, total, limit, offset };
  }

  getSkill(
    rawSlug: string,
    rawQuery: unknown,
    actor: AuthActor,
  ): { skill: GlobalSkillDetailDTO } {
    assertRole(actor, READ_ROLES);
    const slug = parseOrThrow(GlobalSkillSlugSchema, rawSlug);
    const query = parseOrThrow(GetGlobalSkillQuerySchema, rawQuery ?? {});

    const skillRow = this.db
      .prepare('SELECT * FROM global_skills WHERE slug = ?')
      .get(slug) as Row | undefined;
    if (!skillRow) {
      throw new HttpError(404, 'SKILL_NOT_FOUND', `Global skill "${slug}" not found`);
    }

    let targetRow = skillRow;
    if (query.version !== undefined && query.version !== Number(skillRow.version)) {
      const verRow = this.db
        .prepare('SELECT * FROM global_skill_versions WHERE skill_id = ? AND version = ?')
        .get(String(skillRow.id), query.version) as Row | undefined;
      if (!verRow) {
        throw new HttpError(
          404,
          'SKILL_VERSION_NOT_FOUND',
          `Version ${query.version} of global skill "${slug}" not found`,
        );
      }
      targetRow = {
        ...skillRow,
        version: verRow.version,
        name: verRow.name,
        summary: verRow.summary,
        tags_json: verRow.tags_json,
        status: verRow.status,
        bundle_sha256: verRow.bundle_sha256,
        file_count: verRow.file_count,
        total_bytes: verRow.total_bytes,
        files_json: verRow.files_json,
        changelog: verRow.changelog,
        updated_by: verRow.updated_by,
        updated_by_role: verRow.updated_by_role,
        updated_at: verRow.created_at,
      };
    }

    const files = parseStoredFiles(targetRow.files_json);
    const projected = projectDetailFiles(files, {
      include_files: query.include_files,
      file_paths: query.file_paths,
    });

    const detail: GlobalSkillDetailDTO = {
      ...toSummaryDTO(targetRow),
      skill_md: projected.skillMd,
      files_manifest: projected.filesManifest,
      ...(projected.files !== undefined ? { files: projected.files } : {}),
      ...(projected.missingFilePaths !== undefined
        ? { missing_file_paths: projected.missingFilePaths }
        : {}),
    };

    return { skill: detail };
  }

  createSkill(
    rawInput: unknown,
    actor: AuthActor,
  ): { skill: GlobalSkillDetailDTO; created: boolean; changed: boolean; skipped: boolean } {
    assertRole(actor, WRITE_ROLES, 'Only admin or orchestrator can write global skills');
    const data = parseOrThrow(CreateGlobalSkillSchema, rawInput);
    const { slug, ...rest } = data;
    return this.upsertSkill(
      slug,
      {
        ...rest,
        base_version: rest.base_version !== undefined ? rest.base_version : 0,
      },
      actor,
    );
  }

  upsertSkill(
    rawSlug: string,
    rawInput: unknown,
    actor: AuthActor,
  ): { skill: GlobalSkillDetailDTO; created: boolean; changed: boolean; skipped: boolean } {
    assertRole(actor, WRITE_ROLES, 'Only admin or orchestrator can write global skills');
    const slug = parseOrThrow(GlobalSkillSlugSchema, rawSlug);
    const data = parseOrThrow(UpsertGlobalSkillSchema, rawInput);

    const bundle = validateAndNormalizeFiles(data.files);
    const fm = extractSkillFrontmatterMeta(bundle.skillMd);
    const resolvedName = (data.name ?? fm.name ?? slug).trim() || slug;
    const resolvedSummary = deriveGlobalSkillSummary(data.summary, bundle.skillMd, resolvedName);
    const resolvedChangelog = (data.changelog ?? '').trim();
    const force = Boolean(data.force);

    // Run secret scanning on metadata + full file contents before opening transaction
    assertGlobalSkillNoSecrets(
      {
        slug,
        name: resolvedName,
        summary: resolvedSummary,
        tags: data.tags ?? [],
        changelog: resolvedChangelog,
        files: bundle.files.map((f) => ({ path: f.path, content: f.content })),
      },
      bundle.files,
      `global skill "${slug}"`,
    );

    const now = new Date().toISOString();

    return withImmediateTransaction(this.db, () => {
      const existing = this.db
        .prepare('SELECT * FROM global_skills WHERE slug = ?')
        .get(slug) as Row | undefined;

      if (!existing) {
        if (
          !force &&
          data.base_version !== undefined &&
          data.base_version !== null &&
          data.base_version !== 0
        ) {
          throw new HttpError(
            409,
            'VERSION_CONFLICT',
            `Global skill "${slug}" does not exist yet (expected base_version=${data.base_version}, current_version=0)`,
            {
              slug,
              expected_base_version: data.base_version,
              current_version: 0,
              current_bundle_sha256: null,
            },
          );
        }

        const skillId = crypto.randomUUID();
        const tags = normalizeGlobalSkillTags(data.tags);
        const status: GlobalSkillStatus = data.status ?? 'active';
        const filesJson = JSON.stringify(bundle.files);
        const tagsJson = JSON.stringify(tags);
        const changelog = resolvedChangelog || 'Initial import';

        this.db
          .prepare(
            `INSERT INTO global_skills
              (id, slug, name, summary, tags_json, status, version, bundle_sha256,
               file_count, total_bytes, files_json, changelog, updated_by, updated_by_role,
               updated_by_user_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            skillId,
            slug,
            resolvedName,
            resolvedSummary,
            tagsJson,
            status,
            bundle.bundleSha256,
            bundle.files.length,
            bundle.totalBytes,
            filesJson,
            changelog,
            actor.name,
            actor.role,
            actor.user_id,
            now,
            now,
          );

        this.db
          .prepare(
            `INSERT INTO global_skill_versions
              (id, skill_id, slug, version, name, summary, tags_json, status, bundle_sha256,
               file_count, total_bytes, files_json, changelog, change_type, updated_by,
               updated_by_role, updated_by_user_id, created_at)
             VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'create', ?, ?, ?, ?)`,
          )
          .run(
            crypto.randomUUID(),
            skillId,
            slug,
            resolvedName,
            resolvedSummary,
            tagsJson,
            status,
            bundle.bundleSha256,
            bundle.files.length,
            bundle.totalBytes,
            filesJson,
            changelog,
            actor.name,
            actor.role,
            actor.user_id,
            now,
          );

        const row = this.db
          .prepare('SELECT * FROM global_skills WHERE id = ?')
          .get(skillId) as Row;
        return {
          skill: {
            ...toSummaryDTO(row),
            skill_md: bundle.skillMd,
            files_manifest: toFilesManifest(bundle.files),
          },
          created: true,
          changed: true,
          skipped: false,
        };
      }

      // Existing skill: optimistic lock check
      const currentVersion = Number(existing.version);
      const currentBundleSha = String(existing.bundle_sha256);
      const existingTags = normalizeGlobalSkillTags(parseJson<string[]>(existing.tags_json, []));
      const nextTags =
        data.tags !== undefined ? normalizeGlobalSkillTags(data.tags) : existingTags;
      const nextStatus: GlobalSkillStatus =
        data.status ?? ((existing.status === 'archived' ? 'archived' : 'active') as GlobalSkillStatus);

      if (!force && data.base_version !== undefined) {
        const expected = data.base_version === null ? 0 : data.base_version;
        if (expected !== currentVersion) {
          throw new HttpError(
            409,
            'VERSION_CONFLICT',
            `Version conflict on global skill "${slug}": remote is at v${currentVersion}, expected base_version=${expected}`,
            {
              slug,
              expected_base_version: expected,
              current_version: currentVersion,
              current_bundle_sha256: currentBundleSha,
              current_updated_at: String(existing.updated_at),
              current_updated_by: String(existing.updated_by),
            },
          );
        }
      }

      // Idempotent no-op check
      const unchanged =
        currentBundleSha === bundle.bundleSha256 &&
        String(existing.name) === resolvedName &&
        String(existing.summary) === resolvedSummary &&
        existingTags.join(',') === nextTags.join(',') &&
        String(existing.status) === nextStatus;

      if (unchanged) {
        return {
          skill: {
            ...toSummaryDTO(existing),
            skill_md: bundle.skillMd,
            files_manifest: toFilesManifest(bundle.files),
          },
          created: false,
          changed: false,
          skipped: true,
        };
      }

      const nextVersion = currentVersion + 1;
      const filesJson = JSON.stringify(bundle.files);
      const tagsJson = JSON.stringify(nextTags);
      const changelog = resolvedChangelog || `Update to v${nextVersion}`;
      const skillId = String(existing.id);

      this.db
        .prepare(
          `UPDATE global_skills SET
            name = ?, summary = ?, tags_json = ?, status = ?, version = ?,
            bundle_sha256 = ?, file_count = ?, total_bytes = ?, files_json = ?,
            changelog = ?, updated_by = ?, updated_by_role = ?, updated_by_user_id = ?,
            updated_at = ?
           WHERE id = ?`,
        )
        .run(
          resolvedName,
          resolvedSummary,
          tagsJson,
          nextStatus,
          nextVersion,
          bundle.bundleSha256,
          bundle.files.length,
          bundle.totalBytes,
          filesJson,
          changelog,
          actor.name,
          actor.role,
          actor.user_id,
          now,
          skillId,
        );

      this.db
        .prepare(
          `INSERT INTO global_skill_versions
            (id, skill_id, slug, version, name, summary, tags_json, status, bundle_sha256,
             file_count, total_bytes, files_json, changelog, change_type, updated_by,
             updated_by_role, updated_by_user_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'update', ?, ?, ?, ?)`,
        )
        .run(
          crypto.randomUUID(),
          skillId,
          slug,
          nextVersion,
          resolvedName,
          resolvedSummary,
          tagsJson,
          nextStatus,
          bundle.bundleSha256,
          bundle.files.length,
          bundle.totalBytes,
          filesJson,
          changelog,
          actor.name,
          actor.role,
          actor.user_id,
          now,
        );

      const updatedRow = this.db
        .prepare('SELECT * FROM global_skills WHERE id = ?')
        .get(skillId) as Row;

      return {
        skill: {
          ...toSummaryDTO(updatedRow),
          skill_md: bundle.skillMd,
          files_manifest: toFilesManifest(bundle.files),
        },
        created: false,
        changed: true,
        skipped: false,
      };
    });
  }

  listVersions(
    rawSlug: string,
    actor: AuthActor,
  ): { slug: string; versions: GlobalSkillVersionSummaryDTO[] } {
    assertRole(actor, READ_ROLES);
    const slug = parseOrThrow(GlobalSkillSlugSchema, rawSlug);

    const skillRow = this.db
      .prepare('SELECT id FROM global_skills WHERE slug = ?')
      .get(slug) as { id: string } | undefined;
    if (!skillRow) {
      throw new HttpError(404, 'SKILL_NOT_FOUND', `Global skill "${slug}" not found`);
    }

    const rows = this.db
      .prepare(
        `SELECT id, skill_id, slug, version, name, summary, tags_json, status,
                bundle_sha256, file_count, total_bytes, changelog, change_type,
                updated_by, updated_by_role, created_at
         FROM global_skill_versions
         WHERE skill_id = ?
         ORDER BY version DESC`,
      )
      .all(skillRow.id) as Row[];

    return {
      slug,
      versions: rows.map((r) => toVersionSummaryDTO(r)),
    };
  }

  getVersionDetail(
    rawSlug: string,
    rawVersion: number,
    options: { include_files?: boolean; file_paths?: string[] },
    actor: AuthActor,
  ): { version: GlobalSkillVersionDetailDTO } {
    assertRole(actor, READ_ROLES);
    const slug = parseOrThrow(GlobalSkillSlugSchema, rawSlug);
    if (!Number.isInteger(rawVersion) || rawVersion < 1) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Version must be a positive integer');
    }

    const skillRow = this.db
      .prepare('SELECT id FROM global_skills WHERE slug = ?')
      .get(slug) as { id: string } | undefined;
    if (!skillRow) {
      throw new HttpError(404, 'SKILL_NOT_FOUND', `Global skill "${slug}" not found`);
    }

    const verRow = this.db
      .prepare('SELECT * FROM global_skill_versions WHERE skill_id = ? AND version = ?')
      .get(skillRow.id, rawVersion) as Row | undefined;
    if (!verRow) {
      throw new HttpError(
        404,
        'SKILL_VERSION_NOT_FOUND',
        `Version ${rawVersion} of global skill "${slug}" not found`,
      );
    }

    const files = parseStoredFiles(verRow.files_json);
    const includeFiles = options.include_files ?? true;
    const projected = projectDetailFiles(files, {
      include_files: includeFiles,
      file_paths: options.file_paths,
    });

    return {
      version: {
        ...toVersionSummaryDTO(verRow),
        skill_md: projected.skillMd,
        files_manifest: projected.filesManifest,
        ...(projected.files !== undefined ? { files: projected.files } : {}),
      },
    };
  }

  diffVersions(
    rawSlug: string,
    fromVersion: number,
    toVersion: number,
    actor: AuthActor,
  ): { diff: GlobalSkillDiffDTO } {
    assertRole(actor, READ_ROLES);
    const slug = parseOrThrow(GlobalSkillSlugSchema, rawSlug);
    if (
      !Number.isInteger(fromVersion) ||
      fromVersion < 1 ||
      !Number.isInteger(toVersion) ||
      toVersion < 1
    ) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        '"from" and "to" query parameters must be positive integers',
      );
    }

    const skillRow = this.db
      .prepare('SELECT id FROM global_skills WHERE slug = ?')
      .get(slug) as { id: string } | undefined;
    if (!skillRow) {
      throw new HttpError(404, 'SKILL_NOT_FOUND', `Global skill "${slug}" not found`);
    }

    const fromRow = this.db
      .prepare('SELECT * FROM global_skill_versions WHERE skill_id = ? AND version = ?')
      .get(skillRow.id, fromVersion) as Row | undefined;
    if (!fromRow) {
      throw new HttpError(
        404,
        'SKILL_VERSION_NOT_FOUND',
        `Version ${fromVersion} of global skill "${slug}" not found`,
      );
    }

    const toRow = this.db
      .prepare('SELECT * FROM global_skill_versions WHERE skill_id = ? AND version = ?')
      .get(skillRow.id, toVersion) as Row | undefined;
    if (!toRow) {
      throw new HttpError(
        404,
        'SKILL_VERSION_NOT_FOUND',
        `Version ${toVersion} of global skill "${slug}" not found`,
      );
    }

    const diff = computeGlobalSkillVersionDiff(
      {
        slug,
        version: Number(fromRow.version),
        name: String(fromRow.name),
        summary: String(fromRow.summary ?? ''),
        tags: parseJson<string[]>(fromRow.tags_json, []),
        status: (fromRow.status === 'archived' ? 'archived' : 'active') as GlobalSkillStatus,
        bundle_sha256: String(fromRow.bundle_sha256),
        files: parseStoredFiles(fromRow.files_json),
      },
      {
        slug,
        version: Number(toRow.version),
        name: String(toRow.name),
        summary: String(toRow.summary ?? ''),
        tags: parseJson<string[]>(toRow.tags_json, []),
        status: (toRow.status === 'archived' ? 'archived' : 'active') as GlobalSkillStatus,
        bundle_sha256: String(toRow.bundle_sha256),
        files: parseStoredFiles(toRow.files_json),
      },
    );

    return { diff };
  }

  rollbackSkill(
    rawSlug: string,
    rawInput: unknown,
    actor: AuthActor,
  ): {
    skill: GlobalSkillDetailDTO;
    rolled_back_from_version: number;
    restored_from_version: number;
  } {
    assertRole(actor, WRITE_ROLES, 'Only admin or orchestrator can rollback global skills');
    const slug = parseOrThrow(GlobalSkillSlugSchema, rawSlug);
    const data = parseOrThrow(RollbackGlobalSkillSchema, rawInput);
    const now = new Date().toISOString();

    return withImmediateTransaction(this.db, () => {
      const existing = this.db
        .prepare('SELECT * FROM global_skills WHERE slug = ?')
        .get(slug) as Row | undefined;
      if (!existing) {
        throw new HttpError(404, 'SKILL_NOT_FOUND', `Global skill "${slug}" not found`);
      }

      const currentVersion = Number(existing.version);
      if (!data.force && data.base_version !== undefined) {
        const expected = data.base_version === null ? 0 : data.base_version;
        if (expected !== currentVersion) {
          throw new HttpError(
            409,
            'VERSION_CONFLICT',
            `Version conflict on global skill "${slug}" rollback: remote is at v${currentVersion}, expected base_version=${expected}`,
            {
              slug,
              expected_base_version: expected,
              current_version: currentVersion,
              current_bundle_sha256: String(existing.bundle_sha256),
            },
          );
        }
      }

      const targetRow = this.db
        .prepare('SELECT * FROM global_skill_versions WHERE skill_id = ? AND version = ?')
        .get(String(existing.id), data.target_version) as Row | undefined;
      if (!targetRow) {
        throw new HttpError(
          404,
          'SKILL_VERSION_NOT_FOUND',
          `Target version ${data.target_version} of global skill "${slug}" not found`,
        );
      }

      const restoredFiles = parseStoredFiles(targetRow.files_json);
      const bundle = validateAndNormalizeFiles(
        restoredFiles.map((f) => ({ path: f.path, content: f.content })),
      );
      const restoredName = String(targetRow.name);
      const restoredSummary = String(targetRow.summary ?? '');
      const restoredTags = normalizeGlobalSkillTags(parseJson<string[]>(targetRow.tags_json, []));
      const restoredStatus: GlobalSkillStatus =
        targetRow.status === 'archived' ? 'archived' : 'active';
      const changelog =
        (data.changelog ?? '').trim() || `Rollback to v${data.target_version}`;

      // Mandatory secret scan on rollback as required by AC-2
      assertGlobalSkillNoSecrets(
        {
          slug,
          name: restoredName,
          summary: restoredSummary,
          tags: restoredTags,
          changelog,
          files: bundle.files.map((f) => ({ path: f.path, content: f.content })),
        },
        bundle.files,
        `global skill "${slug}" rollback`,
      );

      const nextVersion = currentVersion + 1;
      const skillId = String(existing.id);
      const filesJson = JSON.stringify(bundle.files);
      const tagsJson = JSON.stringify(restoredTags);

      this.db
        .prepare(
          `UPDATE global_skills SET
            name = ?, summary = ?, tags_json = ?, status = ?, version = ?,
            bundle_sha256 = ?, file_count = ?, total_bytes = ?, files_json = ?,
            changelog = ?, updated_by = ?, updated_by_role = ?, updated_by_user_id = ?,
            updated_at = ?
           WHERE id = ?`,
        )
        .run(
          restoredName,
          restoredSummary,
          tagsJson,
          restoredStatus,
          nextVersion,
          bundle.bundleSha256,
          bundle.files.length,
          bundle.totalBytes,
          filesJson,
          changelog,
          actor.name,
          actor.role,
          actor.user_id,
          now,
          skillId,
        );

      this.db
        .prepare(
          `INSERT INTO global_skill_versions
            (id, skill_id, slug, version, name, summary, tags_json, status, bundle_sha256,
             file_count, total_bytes, files_json, changelog, change_type, updated_by,
             updated_by_role, updated_by_user_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'rollback', ?, ?, ?, ?)`,
        )
        .run(
          crypto.randomUUID(),
          skillId,
          slug,
          nextVersion,
          restoredName,
          restoredSummary,
          tagsJson,
          restoredStatus,
          bundle.bundleSha256,
          bundle.files.length,
          bundle.totalBytes,
          filesJson,
          changelog,
          actor.name,
          actor.role,
          actor.user_id,
          now,
        );

      const updatedRow = this.db
        .prepare('SELECT * FROM global_skills WHERE id = ?')
        .get(skillId) as Row;

      return {
        skill: {
          ...toSummaryDTO(updatedRow),
          skill_md: bundle.skillMd,
          files_manifest: toFilesManifest(bundle.files),
        },
        rolled_back_from_version: currentVersion,
        restored_from_version: data.target_version,
      };
    });
  }

  setSkillStatus(
    rawSlug: string,
    rawInput: unknown,
    actor: AuthActor,
  ): { skill: GlobalSkillSummaryDTO } {
    assertRole(actor, WRITE_ROLES, 'Only admin or orchestrator can change global skill status');
    const slug = parseOrThrow(GlobalSkillSlugSchema, rawSlug);
    const data = parseOrThrow(PatchGlobalSkillStatusSchema, rawInput);
    if (data.changelog) {
      assertNoSecrets({ changelog: data.changelog }, `global skill "${slug}" status update`);
    }

    const now = new Date().toISOString();
    return withImmediateTransaction(this.db, () => {
      const existing = this.db
        .prepare('SELECT * FROM global_skills WHERE slug = ?')
        .get(slug) as Row | undefined;
      if (!existing) {
        throw new HttpError(404, 'SKILL_NOT_FOUND', `Global skill "${slug}" not found`);
      }

      const changelog = data.changelog?.trim() || String(existing.changelog ?? '');
      this.db
        .prepare(
          `UPDATE global_skills SET
            status = ?, changelog = ?, updated_by = ?, updated_by_role = ?,
            updated_by_user_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          data.status,
          changelog,
          actor.name,
          actor.role,
          actor.user_id,
          now,
          String(existing.id),
        );

      const updatedRow = this.db
        .prepare(
          `SELECT id, slug, name, summary, tags_json, status, version, bundle_sha256,
                  file_count, total_bytes, changelog, updated_by, updated_by_role,
                  created_at, updated_at
           FROM global_skills WHERE id = ?`,
        )
        .get(String(existing.id)) as Row;

      return { skill: toSummaryDTO(updatedRow) };
    });
  }

  deleteSkill(rawSlug: string, actor: AuthActor): { deleted: true; slug: string } {
    assertRole(actor, WRITE_ROLES, 'Only admin or orchestrator can delete global skills');
    const slug = parseOrThrow(GlobalSkillSlugSchema, rawSlug);

    return withImmediateTransaction(this.db, () => {
      const res = this.db.prepare('DELETE FROM global_skills WHERE slug = ?').run(slug);
      if (Number(res.changes) === 0) {
        throw new HttpError(404, 'SKILL_NOT_FOUND', `Global skill "${slug}" not found`);
      }
      return { deleted: true as const, slug };
    });
  }

  buildSkillZip(
    rawSlug: string,
    rawVersion: number | undefined,
    actor: AuthActor,
  ): {
    filename: string;
    buffer: Buffer;
    version: number;
    bundle_sha256: string;
  } {
    assertRole(actor, READ_ROLES);
    const slug = parseOrThrow(GlobalSkillSlugSchema, rawSlug);

    const skillRow = this.db
      .prepare('SELECT * FROM global_skills WHERE slug = ?')
      .get(slug) as Row | undefined;
    if (!skillRow) {
      throw new HttpError(404, 'SKILL_NOT_FOUND', `Global skill "${slug}" not found`);
    }

    let targetRow = skillRow;
    let version = Number(skillRow.version);
    if (rawVersion !== undefined) {
      if (!Number.isInteger(rawVersion) || rawVersion < 1) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Version must be a positive integer');
      }
      if (rawVersion !== version) {
        const verRow = this.db
          .prepare('SELECT * FROM global_skill_versions WHERE skill_id = ? AND version = ?')
          .get(String(skillRow.id), rawVersion) as Row | undefined;
        if (!verRow) {
          throw new HttpError(
            404,
            'SKILL_VERSION_NOT_FOUND',
            `Version ${rawVersion} of global skill "${slug}" not found`,
          );
        }
        targetRow = verRow;
        version = Number(verRow.version);
      }
    }

    const files = parseStoredFiles(targetRow.files_json);
    const updatedAtDate = new Date(String(targetRow.updated_at ?? targetRow.created_at ?? Date.now()));
    const validDate = Number.isNaN(updatedAtDate.getTime()) ? new Date() : updatedAtDate;

    const zipBuf = buildZipArchive(
      files.map((f) => ({
        name: `${slug}/${f.path}`,
        data: Buffer.from(f.content, 'utf8'),
        mtime: validDate,
      })),
    );

    return {
      filename: `${slug}-v${version}.zip`,
      buffer: zipBuf,
      version,
      bundle_sha256: String(targetRow.bundle_sha256),
    };
  }

  renderBootstrapScript(): string {
    // Zero-dependency standalone ES module bootstrapper.
    // SECURITY INVARIANT: Never embeds any server token, credential, or private skill data.
    return `#!/usr/bin/env node
/**
 * AgentPM Global Skills Cold-Start Bootstrapper (zero external dependencies).
 *
 * Usage:
 *   curl -fsSL http://<HOST>:3200/api/global-skills/bootstrap.mjs | \\
 *     node - --url http://<HOST>:3200 --token <TOKEN> [--target ~/.gemini/skills] [--tag <TAG>] [--all | <slug>...]
 *
 * Environment variables (alternative to CLI flags):
 *   AGENT_PM_URL   Base URL of AgentPM (default: http://127.0.0.1:3200)
 *   AGENT_PM_TOKEN Bearer API token (worker/member/orchestrator/admin)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_URL = 'http://127.0.0.1:3200';
const SYNC_STATE_FILE = '.agentpm-skill-sync.json';
const IGNORED = new Set(['.git', 'node_modules', '.ds_store', 'thumbs.db', 'desktop.ini', '.svn', '.hg', '__pycache__', SYNC_STATE_FILE]);
const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function printHelp() {
  console.log(\`AgentPM Global Skills Bootstrapper (zero-dependency)

Usage:
  node bootstrap.mjs [slug...] [--all] [--url <URL>] [--token <TOKEN>] [--target <DIR>] [--tag <TAG>] [--dry-run] [--force] [--json]

Options:
  --url <URL>       AgentPM base URL (or env AGENT_PM_URL, default \${DEFAULT_URL})
  --token <TOKEN>   Bearer API token (or env AGENT_PM_TOKEN / AGENT_PM_WORKER_TOKEN)
  --target <DIR>    Install directory (default: ~/.gemini/skills)
  --tag <TAG>       Only pull active skills matching tag
  --all             Pull all active skills (default when no slugs given)
  --dry-run         Preview actions without writing files
  --force           Overwrite locally modified skill directories
  --json            Emit compact JSON summary
  -h, --help        Show this help
\`);
}

function parseArgs(argv) {
  const opts = {
    url: '',
    token: '',
    target: path.join(os.homedir(), '.gemini', 'skills'),
    tag: '',
    all: false,
    dryRun: false,
    force: false,
    json: false,
    help: false,
    slugs: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--all') opts.all = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (a === '--token' && argv[i + 1]) opts.token = argv[++i];
    else if ((a === '--target' || a === '--dir') && argv[i + 1]) opts.target = argv[++i];
    else if (a === '--tag' && argv[i + 1]) opts.tag = argv[++i];
    else if (a.startsWith('-')) {
      console.error(\`[bootstrap] Unknown or incomplete option: \${a}\`);
      process.exit(2);
    } else {
      opts.slugs.push(a);
    }
  }
  return opts;
}

function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return path.resolve(p);
}

function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function computeBundleSha(files) {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifest = 'global-skill-bundle/v1\\n' + sorted.map((f) => \`\${f.path}\\t\${f.sha256}\\n\`).join('');
  return sha256Buf(Buffer.from(manifest, 'utf8'));
}

function scanLocalSkillDir(skillDir) {
  if (!fs.existsSync(skillDir)) return null;
  const files = [];
  function walk(absDir, relPrefix) {
    const entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const ent of entries) {
      if (IGNORED.has(ent.name.toLowerCase())) continue;
      const full = path.join(absDir, ent.name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      const rel = relPrefix ? \`\${relPrefix}/\${ent.name}\` : ent.name;
      if (st.isDirectory()) walk(full, rel);
      else if (st.isFile()) {
        const buf = fs.readFileSync(full);
        if (buf.includes(0)) continue;
        files.push({ path: rel, sha256: sha256Buf(buf) });
      }
    }
  }
  walk(skillDir, '');
  if (!files.some((f) => f.path === 'SKILL.md')) return null;
  return { files, bundle_sha256: computeBundleSha(files) };
}

function safeResolveChild(rootDir, relPath) {
  if (!relPath || relPath.startsWith('/') || relPath.includes('\\\\') || relPath.includes('\\0')) {
    throw new Error(\`Unsafe path from server: \${relPath}\`);
  }
  const segs = relPath.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..' || IGNORED.has(s.toLowerCase()))) {
    throw new Error(\`Unsafe path segment from server: \${relPath}\`);
  }
  const dest = path.resolve(rootDir, relPath);
  if (dest !== rootDir && !dest.startsWith(rootDir + path.sep)) {
    throw new Error(\`Path traversal detected: \${relPath}\`);
  }
  return dest;
}

function readSyncState(targetDir) {
  const p = path.join(targetDir, SYNC_STATE_FILE);
  try {
    if (!fs.existsSync(p)) return { version: 1, skills: {} };
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed && typeof parsed === 'object' && parsed.skills ? parsed : { version: 1, skills: {} };
  } catch {
    return { version: 1, skills: {} };
  }
}

function writeSyncState(targetDir, state) {
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, SYNC_STATE_FILE), JSON.stringify(state, null, 2) + '\\n', 'utf8');
}

async function apiJson(baseUrl, token, reqPath) {
  const res = await fetch(\`\${baseUrl}\${reqPath}\`, {
    headers: { Accept: 'application/json', Authorization: \`Bearer \${token}\` },
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    throw new Error(\`HTTP \${res.status} \${data.error || ''}: \${data.message || text.slice(0, 160)}\`.trim());
  }
  return data;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  const baseUrl = String(opts.url || process.env.AGENT_PM_URL || DEFAULT_URL).replace(/\\/+$/, '').replace(/\\/mcp$/i, '');
  const token = String(opts.token || process.env.AGENT_PM_TOKEN || process.env.AGENT_PM_WORKER_TOKEN || '').trim();
  if (!token) {
    console.error('[bootstrap] Missing API token. Pass --token <TOKEN> or set AGENT_PM_TOKEN.');
    process.exit(2);
  }
  const targetDir = expandHome(opts.target);
  const qs = new URLSearchParams({ status: 'active', limit: '500' });
  if (opts.tag) qs.set('tag', opts.tag);
  const listData = await apiJson(baseUrl, token, \`/api/global-skills?\${qs.toString()}\`);
  const allRemote = Array.isArray(listData.skills) ? listData.skills : [];
  const wantSlugs = opts.slugs.length > 0 ? new Set(opts.slugs) : null;
  const selected = wantSlugs ? allRemote.filter((s) => wantSlugs.has(s.slug)) : allRemote;

  const state = readSyncState(targetDir);
  const results = [];
  let hasConflict = false;

  for (const item of selected) {
    if (!SLUG_RE.test(item.slug)) continue;
    const skillDir = path.join(targetDir, item.slug);
    const local = scanLocalSkillDir(skillDir);
    const prev = state.skills[item.slug];

    if (local && local.bundle_sha256 === item.bundle_sha256) {
      state.skills[item.slug] = { version: item.version, bundle_sha256: item.bundle_sha256, synced_at: new Date().toISOString() };
      results.push({ slug: item.slug, action: 'skip', version: item.version, reason: 'in-sync' });
      continue;
    }

    if (local && !opts.force && (!prev || local.bundle_sha256 !== prev.bundle_sha256)) {
      hasConflict = true;
      results.push({ slug: item.slug, action: 'conflict', version: item.version, reason: 'local-modified' });
      continue;
    }

    if (opts.dryRun) {
      results.push({ slug: item.slug, action: 'would-pull', version: item.version, files: item.file_count });
      continue;
    }

    const detail = await apiJson(baseUrl, token, \`/api/global-skills/\${encodeURIComponent(item.slug)}?include_files=true\`);
    const files = Array.isArray(detail.skill?.files) ? detail.skill.files : [];
    fs.mkdirSync(skillDir, { recursive: true });
    const nextRelSet = new Set();
    for (const f of files) {
      const dest = safeResolveChild(skillDir, f.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, f.content, 'utf8');
      nextRelSet.add(f.path);
    }
    if (local) {
      for (const oldF of local.files) {
        if (!nextRelSet.has(oldF.path)) {
          try { fs.unlinkSync(safeResolveChild(skillDir, oldF.path)); } catch {}
        }
      }
    }
    state.skills[item.slug] = { version: item.version, bundle_sha256: item.bundle_sha256, synced_at: new Date().toISOString() };
    results.push({ slug: item.slug, action: 'pulled', version: item.version, files: files.length });
  }

  if (!opts.dryRun) {
    writeSyncState(targetDir, state);
  }

  if (opts.json) {
    console.log(JSON.stringify({ ok: !hasConflict, target: targetDir, count: results.length, results }));
  } else {
    for (const r of results) {
      console.log(\`\${r.action.toUpperCase().padEnd(10)} \${r.slug} v\${r.version}\${r.reason ? \` (\${r.reason})\` : ''}\`);
    }
    console.log(\`Done: \${results.length} skill(s) -> \${targetDir}\`);
  }
  if (hasConflict) process.exit(1);
}

main().catch((err) => {
  console.error(\`[bootstrap] Error: \${err instanceof Error ? err.message : String(err)}\`);
  process.exit(1);
});
`;
  }
}
