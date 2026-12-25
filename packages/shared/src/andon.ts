import { z } from 'zod';

export const ANDON_REASON_MAX_LENGTH = 500;

export const AndonScopeSchema = z.enum(['global', 'project']);
export type AndonScope = z.infer<typeof AndonScopeSchema>;

export const RaiseAndonSchema = z
  .object({
    scope: AndonScopeSchema.optional(),
    project_id: z.string().trim().min(1).max(60).optional(),
    reason: z.string().trim().min(1, 'Andon reason must be non-empty'),
    source_run_id: z.string().trim().min(1).max(120).optional(),
  })
  .superRefine((data, ctx) => {
    const resolvedScope: AndonScope = data.scope ?? (data.project_id ? 'project' : 'global');
    if (resolvedScope === 'project' && !data.project_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['project_id'],
        message: '"project_id" is required when scope is "project"',
      });
    }
    if (resolvedScope === 'global' && data.project_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['project_id'],
        message: '"project_id" must not be provided when scope is "global"',
      });
    }
  });
export type RaiseAndonInput = z.infer<typeof RaiseAndonSchema>;

export const ClearAndonSchema = z
  .object({
    scope: AndonScopeSchema.optional(),
    project_id: z.string().trim().min(1).max(60).optional(),
    note: z.string().max(1000).optional(),
  })
  .superRefine((data, ctx) => {
    const resolvedScope: AndonScope = data.scope ?? (data.project_id ? 'project' : 'global');
    if (resolvedScope === 'project' && !data.project_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['project_id'],
        message: '"project_id" is required when scope is "project"',
      });
    }
    if (resolvedScope === 'global' && data.project_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['project_id'],
        message: '"project_id" must not be provided when scope is "global"',
      });
    }
  });
export type ClearAndonInput = z.infer<typeof ClearAndonSchema>;

export interface AndonRecordDTO {
  scope: AndonScope;
  project_id: string | null;
  active: boolean;
  reason: string | null;
  raised_by: string | null;
  raised_at: string | null;
  cleared_at: string | null;
  cleared_by: string | null;
  source_run_id: string | null;
  updated_at: string | null;
}

export interface AndonStatusDTO {
  active: boolean;
  scope: AndonScope | null;
  project_id: string | null;
  reason: string | null;
  raised_by: string | null;
  raised_at: string | null;
  cleared_at: string | null;
  cleared_by: string | null;
  source_run_id: string | null;
  updated_at: string | null;
  global: AndonRecordDTO;
  project: AndonRecordDTO | null;
}

export interface SnapshotAndonDTO {
  active: boolean;
  scope: AndonScope | null;
  reason: string | null;
  raised_by: string | null;
  raised_at: string | null;
  source_run_id: string | null;
}

/**
 * Normalizes and truncates an Andon reason to at most `maxLength` characters (default 500).
 */
export function truncateAndonReason(
  raw: string,
  maxLength = ANDON_REASON_MAX_LENGTH,
): string {
  const trimmed = raw.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  const limit = Math.max(1, maxLength - 1);
  return `${trimmed.slice(0, limit).trimEnd()}…`;
}
