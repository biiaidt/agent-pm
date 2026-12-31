import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  categoryToDefaultKind,
  defaultPriorityForKind,
  deriveOneLiner,
  normalizeAppliesTo,
  type Role,
} from '@agent-pm/shared';

export type Db = DatabaseSync;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  key_prefix TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  repos_json TEXT NOT NULL DEFAULT '[]',
  redlines_json TEXT NOT NULL DEFAULT '[]',
  max_concurrency INTEGER NOT NULL DEFAULT 1,
  default_lease_minutes INTEGER NOT NULL DEFAULT 30,
  max_retries INTEGER NOT NULL DEFAULT 2,
  next_task_seq INTEGER NOT NULL DEFAULT 1,
  audit_policy_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_contexts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other',
  summary TEXT NOT NULL,
  content TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  kind TEXT NOT NULL DEFAULT 'playbook',
  status TEXT NOT NULL DEFAULT 'active',
  priority INTEGER NOT NULL DEFAULT 2,
  applies_to_json TEXT NOT NULL DEFAULT '{}',
  one_liner TEXT NOT NULL DEFAULT '',
  source_task_keys_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  superseded_by TEXT,
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, slug),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL,
  project_ids_json TEXT NOT NULL DEFAULT '[]',
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT,
  ip_address TEXT,
  user_agent TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'feature',
  priority INTEGER NOT NULL DEFAULT 2,
  status TEXT NOT NULL DEFAULT 'ready',
  auto_dispatch INTEGER NOT NULL DEFAULT 1,
  human_verification TEXT NOT NULL DEFAULT 'none',
  human_feedback_note TEXT,
  acceptance_criteria_json TEXT NOT NULL DEFAULT '[]',
  measurements_spec_json TEXT NOT NULL DEFAULT '[]',
  required_capabilities_json TEXT NOT NULL DEFAULT '[]',
  target_repos_json TEXT NOT NULL DEFAULT '[]',
  blocked_by_json TEXT NOT NULL DEFAULT '[]',
  related_to_json TEXT NOT NULL DEFAULT '[]',
  active_run_id TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER,
  blocked_reason TEXT,
  created_by_user_id TEXT,
  created_by_name TEXT,
  source_submission_id TEXT,
  source_test_run_id TEXT,
  source_test_execution_id TEXT,
  source_test_case_key TEXT,
  reporter_user_id TEXT,
  reporter_name TEXT,
  recurrence_count INTEGER NOT NULL DEFAULT 1,
  source_links_json TEXT NOT NULL DEFAULT '[]',
  duplicate_submission_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE(project_id, seq),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'bug',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_review',
  submitted_by_user_id TEXT,
  submitted_by_name TEXT NOT NULL,
  reviewed_by_role TEXT,
  reviewed_by_name TEXT,
  reviewed_by_user_id TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  linked_task_keys_json TEXT NOT NULL DEFAULT '[]',
  duplicate_of_task_key TEXT,
  duplicate_of_submission_id TEXT,
  source_coordinates_json TEXT,
  source_permalink TEXT,
  triage_category TEXT,
  triage_receipt_tag TEXT,
  error_signature TEXT,
  module_area TEXT,
  trigger_path TEXT,
  symptom_keywords_json TEXT NOT NULL DEFAULT '[]',
  dedupe_classification TEXT,
  dedupe_result_json TEXT,
  recurrence_count INTEGER NOT NULL DEFAULT 1,
  source_links_json TEXT NOT NULL DEFAULT '[]',
  duplicate_submission_ids_json TEXT NOT NULL DEFAULT '[]',
  require_repro_gate INTEGER NOT NULL DEFAULT 0,
  repro_gate TEXT NOT NULL DEFAULT 'pending',
  repro_attempts_json TEXT NOT NULL DEFAULT '[]',
  candidate_fix_ref TEXT,
  external_owner TEXT,
  verify_fix_result_json TEXT,
  last_triage_snapshot_json TEXT,
  compensation_history_json TEXT NOT NULL DEFAULT '[]',
  redaction_reasons_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS submission_attachments (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  task_key TEXT NOT NULL,
  project_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  host TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  branch TEXT,
  workspace_path TEXT,
  model TEXT,
  status TEXT NOT NULL,
  phase_note TEXT,
  verification_tier TEXT,
  lease_expires_at TEXT NOT NULL,
  last_heartbeat_at TEXT NOT NULL,
  started_at TEXT NOT NULL,
  submitted_at TEXT,
  finished_at TEXT,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS run_reports (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL,
  report_json TEXT NOT NULL,
  verification_tier TEXT,
  redaction_reasons_json TEXT NOT NULL DEFAULT '[]',
  measurement_checks_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audit_verdicts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  verdict_json TEXT NOT NULL,
  verification_tier TEXT,
  resulting_task_status TEXT NOT NULL,
  created_by_role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  project_ids_json TEXT NOT NULL DEFAULT '["*"]',
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  task_id TEXT,
  task_key TEXT,
  run_id TEXT,
  actor_role TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_user_id TEXT,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower
  ON users(LOWER(username));

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id
  ON user_sessions(user_id);

CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at
  ON user_sessions(expires_at);

CREATE INDEX IF NOT EXISTS idx_tasks_project_status
  ON tasks(project_id, status);

CREATE INDEX IF NOT EXISTS idx_agent_runs_task_started
  ON agent_runs(task_id, started_at);

CREATE INDEX IF NOT EXISTS idx_agent_runs_project_status_lease
  ON agent_runs(project_id, status, lease_expires_at);

CREATE INDEX IF NOT EXISTS idx_events_project_id
  ON events(project_id, id);

CREATE INDEX IF NOT EXISTS idx_events_task_id
  ON events(task_id, id);

CREATE INDEX IF NOT EXISTS idx_submissions_project_status_created
  ON submissions(project_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_submissions_submitted_by
  ON submissions(submitted_by_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_submission_attachments_submission_id
  ON submission_attachments(submission_id);

CREATE TABLE IF NOT EXISTS andon_states (
  scope_key TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  project_id TEXT,
  active INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  raised_by TEXT,
  raised_at TEXT,
  cleared_at TEXT,
  cleared_by TEXT,
  source_run_id TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS run_failure_handoffs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL,
  task_key TEXT NOT NULL,
  project_id TEXT NOT NULL,
  trigger TEXT NOT NULL,
  failure_mode TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  last_activity TEXT NOT NULL,
  truncated_error TEXT,
  suggested_next_steps_json TEXT NOT NULL DEFAULT '[]',
  missing_sections_json TEXT NOT NULL DEFAULT '[]',
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 2,
  redaction_reasons_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_andon_states_project_active
  ON andon_states(project_id, active);

CREATE INDEX IF NOT EXISTS idx_run_failure_handoffs_task_created
  ON run_failure_handoffs(task_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_run_failure_handoffs_project_created
  ON run_failure_handoffs(project_id, created_at DESC);
`;

/**
 * APM-6 Test Hub tables. Strictly additive: only `CREATE TABLE/INDEX IF NOT EXISTS`
 * plus one `ALTER TABLE projects ADD COLUMN next_test_run_seq` guarded by
 * `ensureColumn`, so existing databases are upgraded in place with zero data loss.
 *
 * `test_runs.suite_id` intentionally has no FK to `test_suites`: a run keeps its
 * frozen snapshot (test_run_stages + test_executions) even if the template suite
 * is later edited or deleted.
 */
const TEST_HUB_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS test_suites (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  suite_key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  default_rerun_mode TEXT NOT NULL DEFAULT 'full',
  enabled INTEGER NOT NULL DEFAULT 1,
  variants_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, suite_key),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS test_stages (
  id TEXT PRIMARY KEY,
  suite_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  stage_key TEXT NOT NULL,
  name TEXT NOT NULL,
  stage_order INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL,
  failure_policy TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  smoke INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(suite_id, stage_key),
  FOREIGN KEY (suite_id) REFERENCES test_suites(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS test_cases (
  id TEXT PRIMARY KEY,
  stage_id TEXT NOT NULL,
  suite_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  case_key TEXT NOT NULL,
  title TEXT NOT NULL,
  feature_tags_json TEXT NOT NULL DEFAULT '[]',
  priority INTEGER NOT NULL DEFAULT 2,
  enabled INTEGER NOT NULL DEFAULT 1,
  smoke INTEGER NOT NULL DEFAULT 0,
  case_order INTEGER NOT NULL DEFAULT 0,
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  required_capabilities_json TEXT NOT NULL DEFAULT '[]',
  instructions TEXT NOT NULL DEFAULT '',
  expected_criteria_json TEXT NOT NULL DEFAULT '{}',
  checkpoints_json TEXT NOT NULL DEFAULT '[]',
  lease_minutes INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(suite_id, case_key),
  FOREIGN KEY (stage_id) REFERENCES test_stages(id) ON DELETE CASCADE,
  FOREIGN KEY (suite_id) REFERENCES test_suites(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS test_runs (
  id TEXT PRIMARY KEY,
  test_task_id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL,
  suite_id TEXT NOT NULL,
  suite_key TEXT NOT NULL,
  suite_name TEXT NOT NULL,
  seq INTEGER NOT NULL,
  round INTEGER NOT NULL DEFAULT 1,
  root_run_id TEXT,
  parent_run_id TEXT,
  rerun_mode TEXT NOT NULL DEFAULT 'full',
  variant_key TEXT,
  spec_ref TEXT,
  scope TEXT NOT NULL DEFAULT 'full',
  status TEXT NOT NULL DEFAULT 'queued',
  release_qualified INTEGER NOT NULL DEFAULT 0,
  warnings_summary_json TEXT NOT NULL DEFAULT '[]',
  artifact_json TEXT NOT NULL DEFAULT '{}',
  snapshot_json TEXT NOT NULL DEFAULT '{}',
  note TEXT,
  blocked_reason TEXT,
  blocked_detail_json TEXT,
  pipeline_id TEXT,
  idempotency_key TEXT,
  created_by_role TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  created_by_user_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  UNIQUE(project_id, seq),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS test_run_stages (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  stage_key TEXT NOT NULL,
  name TEXT NOT NULL,
  stage_order INTEGER NOT NULL,
  mode TEXT NOT NULL,
  failure_policy TEXT NOT NULL,
  smoke INTEGER NOT NULL DEFAULT 0,
  inherited INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(run_id, stage_key),
  FOREIGN KEY (run_id) REFERENCES test_runs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS test_executions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  stage_key TEXT NOT NULL,
  stage_order INTEGER NOT NULL,
  case_key TEXT NOT NULL,
  case_order INTEGER NOT NULL,
  title TEXT NOT NULL,
  snapshot_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  inherited INTEGER NOT NULL DEFAULT 0,
  inherited_from_execution_id TEXT,
  attempt INTEGER NOT NULL DEFAULT 0,
  agent_name TEXT,
  host TEXT,
  phase_note TEXT,
  lease_minutes INTEGER NOT NULL DEFAULT 30,
  lease_expires_at TEXT,
  last_heartbeat_at TEXT,
  claimed_at TEXT,
  finished_at TEXT,
  result TEXT,
  summary TEXT,
  error_detail TEXT,
  metrics_json TEXT,
  artifact_ids_json TEXT NOT NULL DEFAULT '[]',
  linked_task_keys_json TEXT NOT NULL DEFAULT '[]',
  skip_reason TEXT,
  checkpoint_results_json TEXT NOT NULL DEFAULT '[]',
  paused_at TEXT,
  resumed_at TEXT,
  remaining_lease_seconds INTEGER,
  waiting_checkpoint_key TEXT,
  instruction_for_human TEXT,
  waiting_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
  human_stage TEXT,
  operation_guide TEXT,
  human_action_type TEXT,
  human_refresh_count INTEGER NOT NULL DEFAULT 0,
  human_started_at TEXT,
  human_refresh_requested_at TEXT,
  human_outcome TEXT,
  human_revoked_at TEXT,
  human_revoked_reason TEXT,
  human_queue_dismissed_at TEXT,
  human_queue_dismissed_reason TEXT,
  human_queue_dismissed_by TEXT,
  human_response_note TEXT,
  human_resumed INTEGER NOT NULL DEFAULT 0,
  manual_checkpoint_results_json TEXT NOT NULL DEFAULT '[]',
  webhook_status TEXT,
  webhook_event_type TEXT,
  webhook_event_id TEXT,
  webhook_dispatched_at TEXT,
  webhook_last_http_status INTEGER,
  webhook_last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(run_id, case_key),
  FOREIGN KEY (run_id) REFERENCES test_runs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS test_artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  execution_id TEXT,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_by_name TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES test_runs(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_test_suites_project ON test_suites(project_id, suite_key);
CREATE INDEX IF NOT EXISTS idx_test_stages_suite_order ON test_stages(suite_id, stage_order);
CREATE INDEX IF NOT EXISTS idx_test_cases_stage_order ON test_cases(stage_id, case_order);
CREATE INDEX IF NOT EXISTS idx_test_runs_project_created ON test_runs(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_test_runs_suite ON test_runs(suite_id, round);
CREATE INDEX IF NOT EXISTS idx_test_run_stages_run ON test_run_stages(run_id, stage_order);
CREATE INDEX IF NOT EXISTS idx_test_executions_run_status ON test_executions(run_id, status);
CREATE INDEX IF NOT EXISTS idx_test_executions_status_lease ON test_executions(status, lease_expires_at);
CREATE INDEX IF NOT EXISTS idx_test_artifacts_run ON test_artifacts(run_id);
CREATE INDEX IF NOT EXISTS idx_test_artifacts_execution ON test_artifacts(execution_id);

CREATE TABLE IF NOT EXISTS webhook_configs (
  scope_key TEXT PRIMARY KEY,
  project_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  url TEXT NOT NULL DEFAULT '',
  token TEXT,
  headers_json TEXT NOT NULL DEFAULT '{}',
  timeout_ms INTEGER NOT NULL DEFAULT 4500,
  dedupe_window_ms INTEGER NOT NULL DEFAULT 5000,
  updated_by_role TEXT,
  updated_by_name TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  project_id TEXT,
  test_task_id TEXT,
  test_run_id TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  case_key TEXT NOT NULL,
  human_stage TEXT NOT NULL,
  target_url TEXT,
  config_source TEXT NOT NULL,
  status TEXT NOT NULL,
  http_status INTEGER,
  duration_ms INTEGER,
  error_message TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  triggered_at TEXT NOT NULL,
  dispatched_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_exec_created
  ON webhook_deliveries(execution_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_project_created
  ON webhook_deliveries(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_event_key
  ON webhook_deliveries(event_key, created_at DESC);
`;

/**
 * APM-25 AI-First Knowledge Base tables & standalone content-bearing FTS5 trigram index.
 * Strictly additive and DQS=0 compliant (single-quoted string literals only).
 * No external-content FTS5 triggers: FTS5 is synchronized explicitly inside withImmediateTransaction.
 */
const KNOWLEDGE_BASE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS knowledge_proposals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_slug TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'playbook',
  category TEXT NOT NULL DEFAULT 'other',
  priority INTEGER NOT NULL DEFAULT 2,
  one_liner TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  content_sha256 TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  applies_to_json TEXT NOT NULL DEFAULT '{}',
  source_task_keys_json TEXT NOT NULL DEFAULT '[]',
  superseded_by TEXT,
  rationale TEXT NOT NULL DEFAULT '',
  proposed_by_role TEXT NOT NULL,
  proposed_by_name TEXT NOT NULL,
  proposed_by_user_id TEXT,
  proposed_by_token_id TEXT,
  source_run_id TEXT,
  reviewed_by_role TEXT,
  reviewed_by_name TEXT,
  reviewed_by_user_id TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  applied_context_id TEXT,
  applied_version INTEGER,
  redaction_reasons_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS project_context_revisions (
  id TEXT PRIMARY KEY,
  context_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL,
  priority INTEGER NOT NULL,
  one_liner TEXT NOT NULL,
  summary TEXT NOT NULL,
  content TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  applies_to_json TEXT NOT NULL DEFAULT '{}',
  source_task_keys_json TEXT NOT NULL DEFAULT '[]',
  superseded_by TEXT,
  change_type TEXT NOT NULL,
  change_note TEXT,
  proposal_id TEXT,
  actor_role TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_user_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(context_id, version),
  FOREIGN KEY (context_id) REFERENCES project_contexts(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE VIRTUAL TABLE IF NOT EXISTS project_contexts_fts USING fts5(
  context_id UNINDEXED,
  project_id UNINDEXED,
  slug,
  title,
  one_liner,
  tags_text,
  applies_to_text,
  content,
  tokenize='trigram'
);

CREATE INDEX IF NOT EXISTS idx_project_contexts_project_status_priority
  ON project_contexts(project_id, status, priority, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_knowledge_proposals_project_status
  ON knowledge_proposals(project_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_knowledge_proposals_project_slug_status
  ON knowledge_proposals(project_id, target_slug, status);

CREATE INDEX IF NOT EXISTS idx_knowledge_proposals_source_run
  ON knowledge_proposals(source_run_id, status);

CREATE UNIQUE INDEX IF NOT EXISTS idx_knowledge_proposals_pending_unique
  ON knowledge_proposals(project_id, target_slug)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_context_revisions_project_slug
  ON project_context_revisions(project_id, slug, version DESC);

CREATE INDEX IF NOT EXISTS idx_context_revisions_context
  ON project_context_revisions(context_id, version DESC);
`;

/**
 * APM-33: Cross-project Workflow Pipelines & Recovery Memory Pool tables.
 * Strictly additive and DQS=0 compliant (single-quoted string literals only).
 */
const WORKFLOW_PIPELINE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workflow_pipelines (
  id TEXT PRIMARY KEY,
  pipeline_key TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL,
  idempotency_key TEXT,
  name TEXT NOT NULL,
  pipeline_type TEXT NOT NULL DEFAULT 'release',
  status TEXT NOT NULL DEFAULT 'pending',
  current_step_key TEXT,
  external_refs_json TEXT NOT NULL DEFAULT '{}',
  linked_task_keys_json TEXT NOT NULL DEFAULT '[]',
  heartbeat_at TEXT,
  stall_timeout_seconds INTEGER NOT NULL DEFAULT 1800,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  needs_human_attention INTEGER NOT NULL DEFAULT 0,
  recovery_hint TEXT,
  recovery_action TEXT NOT NULL DEFAULT 'none',
  last_error TEXT,
  claimed_by_role TEXT,
  claimed_by_name TEXT,
  claimed_dispatch_id TEXT,
  created_by_role TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  redaction_reasons_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT,
  completed_at TEXT,
  canceled_at TEXT,
  canceled_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workflow_steps (
  id TEXT PRIMARY KEY,
  pipeline_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  step_order INTEGER NOT NULL,
  step_key TEXT NOT NULL,
  title TEXT NOT NULL,
  stage_type TEXT NOT NULL DEFAULT 'action',
  status TEXT NOT NULL DEFAULT 'pending',
  external_refs_json TEXT NOT NULL DEFAULT '{}',
  heartbeat_at TEXT,
  stall_timeout_seconds INTEGER NOT NULL DEFAULT 1800,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  recovery_hint TEXT,
  last_error TEXT,
  result_summary TEXT,
  worker_dispatch_id TEXT,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(pipeline_id, step_key),
  FOREIGN KEY (pipeline_id) REFERENCES workflow_pipelines(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workflow_pipeline_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pipeline_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  step_key TEXT,
  event_type TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  FOREIGN KEY (pipeline_id) REFERENCES workflow_pipelines(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_pipelines_project_idempotency
  ON workflow_pipelines(project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_workflow_pipelines_project_status
  ON workflow_pipelines(project_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_steps_pipeline_order
  ON workflow_steps(pipeline_id, step_order ASC);

CREATE INDEX IF NOT EXISTS idx_workflow_pipeline_events_pipeline
  ON workflow_pipeline_events(pipeline_id, id DESC);
`;

/**
 * APM-41: 0-Token Skill Distillation Candidates table.
 * Strictly additive and DQS=0 compliant (single-quoted string literals only).
 */
const SKILL_DISTILLATION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS skill_distillation_candidates (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  pattern_key TEXT NOT NULL,
  global_pattern_key TEXT NOT NULL,
  signal_type TEXT NOT NULL,
  pattern_summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  recommended_scope TEXT NOT NULL DEFAULT 'project',
  target_skill_hint TEXT NOT NULL DEFAULT '',
  source_task_keys_json TEXT NOT NULL DEFAULT '[]',
  repeated_paths_json TEXT NOT NULL DEFAULT '[]',
  repeated_commands_json TEXT NOT NULL DEFAULT '[]',
  evidence_snippets_json TEXT NOT NULL DEFAULT '[]',
  proposal_ids_json TEXT NOT NULL DEFAULT '[]',
  matched_project_ids_json TEXT NOT NULL DEFAULT '[]',
  hit_count INTEGER NOT NULL DEFAULT 1,
  last_detected_at TEXT NOT NULL,
  cooldown_until TEXT,
  cooldown_task_count INTEGER NOT NULL DEFAULT 0,
  linked_task_key TEXT,
  linked_task_id TEXT,
  reviewed_by_role TEXT,
  reviewed_by_name TEXT,
  reviewed_by_user_id TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  redaction_reasons_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, pattern_key),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_skill_distill_project_status
  ON skill_distillation_candidates(project_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_skill_distill_global_pattern
  ON skill_distillation_candidates(global_pattern_key, project_id);
`;

/**
 * APM-44: Cross-project Global Skills Center tables.
 * Strictly additive and DQS=0 compliant (single-quoted string literals only).
 */
const GLOBAL_SKILLS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS global_skills (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  version INTEGER NOT NULL DEFAULT 1,
  bundle_sha256 TEXT NOT NULL,
  file_count INTEGER NOT NULL DEFAULT 1,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  files_json TEXT NOT NULL DEFAULT '[]',
  changelog TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL,
  updated_by_role TEXT NOT NULL,
  updated_by_user_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS global_skill_versions (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  bundle_sha256 TEXT NOT NULL,
  file_count INTEGER NOT NULL DEFAULT 1,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  files_json TEXT NOT NULL DEFAULT '[]',
  changelog TEXT NOT NULL DEFAULT '',
  change_type TEXT NOT NULL DEFAULT 'upsert',
  updated_by TEXT NOT NULL,
  updated_by_role TEXT NOT NULL,
  updated_by_user_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(skill_id, version),
  FOREIGN KEY (skill_id) REFERENCES global_skills(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_global_skills_status_updated
  ON global_skills(status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_global_skill_versions_slug_version
  ON global_skill_versions(slug, version DESC);
`;

/**
 * APM-46: Project Conversation Archive & Auto-Classification tables.
 * Strictly additive and DQS=0 compliant (single-quoted string literals only).
 */
const CONVERSATION_ARCHIVE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS conversation_messages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  external_msg_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  thread_key TEXT NOT NULL DEFAULT '',
  sender TEXT NOT NULL,
  content TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  auto_labels_json TEXT NOT NULL DEFAULT '{}',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  redaction_reasons_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  UNIQUE(project_id, external_msg_id),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS conversation_topics (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  version INTEGER NOT NULL DEFAULT 1,
  tags_json TEXT NOT NULL DEFAULT '[]',
  linked_task_keys_json TEXT NOT NULL DEFAULT '[]',
  linked_knowledge_proposal_id TEXT,
  redaction_reasons_json TEXT NOT NULL DEFAULT '[]',
  created_by_role TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  updated_by_role TEXT NOT NULL,
  updated_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS conversation_topic_messages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  start_offset INTEGER,
  end_offset INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(topic_id, message_id),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (topic_id) REFERENCES conversation_topics(id) ON DELETE CASCADE,
  FOREIGN KEY (message_id) REFERENCES conversation_messages(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS conversation_topic_revisions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  action TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL,
  summary TEXT NOT NULL,
  change_summary TEXT NOT NULL DEFAULT '',
  linked_task_keys_json TEXT NOT NULL DEFAULT '[]',
  linked_knowledge_proposal_id TEXT,
  actor_role TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_user_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(topic_id, version),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (topic_id) REFERENCES conversation_topics(id) ON DELETE CASCADE
);

CREATE VIRTUAL TABLE IF NOT EXISTS conversation_topics_fts USING fts5(
  topic_id UNINDEXED,
  project_id UNINDEXED,
  category UNINDEXED,
  title,
  summary,
  tags_text,
  excerpts_text,
  tokenize='trigram'
);

CREATE VIRTUAL TABLE IF NOT EXISTS conversation_messages_fts USING fts5(
  message_id UNINDEXED,
  project_id UNINDEXED,
  source UNINDEXED,
  sender,
  content,
  labels_text,
  tokenize='trigram'
);

CREATE INDEX IF NOT EXISTS idx_conv_messages_project_sent
  ON conversation_messages(project_id, source, sent_at DESC, id);

CREATE INDEX IF NOT EXISTS idx_conv_messages_project_thread_sent
  ON conversation_messages(project_id, source, thread_key, sent_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_conv_topics_project_status_updated
  ON conversation_topics(project_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_conv_topics_project_category_updated
  ON conversation_topics(project_id, category, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_conv_topic_msgs_topic
  ON conversation_topic_messages(topic_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_conv_topic_msgs_message
  ON conversation_topic_messages(message_id);

CREATE INDEX IF NOT EXISTS idx_conv_topic_revs_topic_ver
  ON conversation_topic_revisions(topic_id, version DESC);
`;

/**
 * APM-48: Group Chat Real-Time Split & Independent Conversation Routing tables/indexes.
 * Strictly additive and DQS=0 compliant (single-quoted string literals only).
 */
const CONVERSATION_ROUTING_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS conversation_route_logs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'group',
  source_group_id TEXT NOT NULL,
  source_message_id TEXT NOT NULL,
  topic_id TEXT,
  dedupe_topic_key TEXT NOT NULL,
  scenario TEXT NOT NULL,
  action TEXT NOT NULL,
  target_bot TEXT NOT NULL,
  orca_chat_id TEXT,
  previous_orca_chat_id TEXT,
  chat_title TEXT,
  excerpt TEXT NOT NULL,
  handoff_summary TEXT,
  status TEXT NOT NULL DEFAULT 'planned',
  retry_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  receipt_json TEXT NOT NULL DEFAULT '{}',
  redaction_reasons_json TEXT NOT NULL DEFAULT '[]',
  actor_role TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  dispatched_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, source_group_id, source_message_id, dedupe_topic_key),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (topic_id) REFERENCES conversation_topics(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_conv_topics_project_chat_status
  ON conversation_topics(project_id, chat_status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_conv_topics_project_orca_chat
  ON conversation_topics(project_id, orca_chat_id)
  WHERE orca_chat_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_conv_route_logs_project_created
  ON conversation_route_logs(project_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_conv_route_logs_project_topic
  ON conversation_route_logs(project_id, topic_id, created_at DESC)
  WHERE topic_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_conv_route_logs_project_msg
  ON conversation_route_logs(project_id, source_group_id, source_message_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_conv_route_logs_project_status
  ON conversation_route_logs(project_id, status, updated_at DESC);
`;

function hasColumn(db: Db, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return cols.some((c) => c.name === column);
}

function ensureColumn(db: Db, table: string, column: string, columnSql: string): void {
  if (!hasColumn(db, table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${columnSql};`);
  }
}

function formatAppliesToText(appliesToJson: unknown): string {
  const normalized = normalizeAppliesTo(parseJson(appliesToJson, {}));
  return [...normalized.repos, ...normalized.modules, ...normalized.capabilities].join(' ');
}

function formatTagsText(tagsJson: unknown): string {
  const tags = parseJson<string[]>(tagsJson, []);
  return Array.isArray(tags) ? tags.join(' ') : '';
}

function backfillProjectContextsAndFts(db: Db, isLegacyMigration: boolean): void {
  withImmediateTransaction(db, () => {
    const rows = db
      .prepare('SELECT * FROM project_contexts')
      .all() as Array<Record<string, unknown>>;

    const updateCtxStmt = db.prepare(
      `UPDATE project_contexts SET
        kind = ?, status = ?, priority = ?, one_liner = ?, verified_at = ?,
        applies_to_json = ?, source_task_keys_json = ?, version = ?
       WHERE id = ?`,
    );
    const hasRevStmt = db.prepare(
      'SELECT 1 AS ok FROM project_context_revisions WHERE context_id = ? LIMIT 1',
    );
    const insertRevStmt = db.prepare(
      `INSERT OR IGNORE INTO project_context_revisions
        (id, context_id, project_id, slug, version, title, kind, category, status, priority,
         one_liner, summary, content, tags_json, applies_to_json, source_task_keys_json,
         superseded_by, change_type, change_note, proposal_id, actor_role, actor_name,
         actor_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const activeRows = new Map<string, Record<string, unknown>>();

    for (const row of rows) {
      const id = String(row.id);
      const category = String(row.category ?? 'other');
      const title = String(row.title ?? '');
      const summary = String(row.summary ?? '');
      const updatedAt = String(row.updated_at ?? new Date().toISOString());

      const rawKind = typeof row.kind === 'string' && row.kind.trim() ? row.kind.trim() : '';
      const nextKind = isLegacyMigration || !rawKind ? categoryToDefaultKind(category) : rawKind;
      const rawStatus =
        typeof row.status === 'string' && (row.status === 'active' || row.status === 'deprecated')
          ? row.status
          : 'active';
      const rawPriority = Number(row.priority);
      const nextPriority = isLegacyMigration
        ? defaultPriorityForKind(nextKind as ReturnType<typeof categoryToDefaultKind>)
        : Number.isInteger(rawPriority) && rawPriority >= 0 && rawPriority <= 3
          ? rawPriority
          : defaultPriorityForKind(nextKind as ReturnType<typeof categoryToDefaultKind>);
      const rawOneLiner = typeof row.one_liner === 'string' ? row.one_liner.trim() : '';
      const nextOneLiner = rawOneLiner || deriveOneLiner(summary, title);
      const nextVerifiedAt =
        row.verified_at !== null && row.verified_at !== undefined && String(row.verified_at).trim()
          ? String(row.verified_at)
          : updatedAt;
      const nextAppliesToJson =
        typeof row.applies_to_json === 'string' && row.applies_to_json.trim()
          ? row.applies_to_json
          : '{}';
      const nextSourceTaskKeysJson =
        typeof row.source_task_keys_json === 'string' && row.source_task_keys_json.trim()
          ? row.source_task_keys_json
          : '[]';
      const rawVersion = Number(row.version);
      const nextVersion = Number.isInteger(rawVersion) && rawVersion >= 1 ? rawVersion : 1;

      const needsUpdate =
        isLegacyMigration ||
        rawKind !== nextKind ||
        row.status !== rawStatus ||
        rawPriority !== nextPriority ||
        rawOneLiner !== nextOneLiner ||
        row.verified_at !== nextVerifiedAt ||
        row.applies_to_json !== nextAppliesToJson ||
        row.source_task_keys_json !== nextSourceTaskKeysJson ||
        rawVersion !== nextVersion;

      if (needsUpdate) {
        updateCtxStmt.run(
          nextKind,
          rawStatus,
          nextPriority,
          nextOneLiner,
          nextVerifiedAt,
          nextAppliesToJson,
          nextSourceTaskKeysJson,
          nextVersion,
          id,
        );
      }

      const normalizedRow: Record<string, unknown> = {
        ...row,
        kind: nextKind,
        status: rawStatus,
        priority: nextPriority,
        one_liner: nextOneLiner,
        verified_at: nextVerifiedAt,
        applies_to_json: nextAppliesToJson,
        source_task_keys_json: nextSourceTaskKeysJson,
        version: nextVersion,
      };

      if (rawStatus === 'active') {
        activeRows.set(id, normalizedRow);
      }

      const revExists = hasRevStmt.get(id) as { ok: number } | undefined;
      if (!revExists) {
        insertRevStmt.run(
          crypto.randomUUID(),
          id,
          String(row.project_id),
          String(row.slug),
          nextVersion,
          title,
          nextKind,
          category,
          rawStatus,
          nextPriority,
          nextOneLiner,
          summary,
          String(row.content ?? ''),
          String(row.tags_json ?? '[]'),
          nextAppliesToJson,
          nextSourceTaskKeysJson,
          row.superseded_by === null || row.superseded_by === undefined
            ? null
            : String(row.superseded_by),
          'migration_backfill',
          'Initial snapshot captured during APM-25 migration',
          null,
          'admin',
          'system-migration',
          null,
          updatedAt,
        );
      }
    }

    // Reconcile standalone FTS5 table with active project_contexts rows
    const ftsRows = db
      .prepare('SELECT context_id FROM project_contexts_fts')
      .all() as Array<{ context_id: string }>;
    const ftsIds = new Set(ftsRows.map((r) => String(r.context_id)));

    const delFtsStmt = db.prepare('DELETE FROM project_contexts_fts WHERE context_id = ?');
    const insFtsStmt = db.prepare(
      `INSERT INTO project_contexts_fts
        (context_id, project_id, slug, title, one_liner, tags_text, applies_to_text, content)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    if (isLegacyMigration) {
      db.exec('DELETE FROM project_contexts_fts;');
      ftsIds.clear();
    } else {
      for (const ftsId of ftsIds) {
        if (!activeRows.has(ftsId)) {
          delFtsStmt.run(ftsId);
          ftsIds.delete(ftsId);
        }
      }
    }

    for (const [id, row] of activeRows) {
      if (!ftsIds.has(id)) {
        insFtsStmt.run(
          id,
          String(row.project_id),
          String(row.slug),
          String(row.title ?? ''),
          String(row.one_liner ?? ''),
          formatTagsText(row.tags_json),
          formatAppliesToText(row.applies_to_json),
          String(row.content ?? ''),
        );
      }
    }
  });
}

function backfillLegacyTestRuns(db: Db): void {
  const missing = db
    .prepare('SELECT id FROM test_runs WHERE root_run_id IS NULL LIMIT 1')
    .get() as { id: string } | undefined;
  if (!missing) return;

  const allRuns = db
    .prepare('SELECT id, parent_run_id, root_run_id, status FROM test_runs')
    .all() as Array<{
    id: string;
    parent_run_id: string | null;
    root_run_id: string | null;
    status: string;
  }>;
  const byId = new Map(allRuns.map((r) => [String(r.id), r]));

  const resolveRoot = (startId: string): string => {
    let cur = startId;
    const seen = new Set<string>([cur]);
    while (true) {
      const node = byId.get(cur);
      if (!node) return cur;
      if (node.root_run_id) return String(node.root_run_id);
      if (!node.parent_run_id || seen.has(String(node.parent_run_id))) return cur;
      cur = String(node.parent_run_id);
      seen.add(cur);
    }
  };

  const upd = db.prepare(
    'UPDATE test_runs SET root_run_id = ?, release_qualified = ? WHERE id = ? AND root_run_id IS NULL',
  );
  for (const r of allRuns) {
    if (r.root_run_id !== null) continue;
    const rootId = resolveRoot(String(r.id));
    const qualified = r.status === 'passed' || r.status === 'passed_with_warnings' ? 1 : 0;
    upd.run(rootId, qualified, String(r.id));
  }
}

function runAdditiveMigrations(db: Db): void {
  ensureColumn(db, 'tasks', 'created_by_user_id', 'created_by_user_id TEXT');
  ensureColumn(db, 'tasks', 'created_by_name', 'created_by_name TEXT');
  ensureColumn(db, 'tasks', 'source_submission_id', 'source_submission_id TEXT');
  ensureColumn(db, 'tasks', 'reporter_user_id', 'reporter_user_id TEXT');
  ensureColumn(db, 'tasks', 'reporter_name', 'reporter_name TEXT');
  ensureColumn(db, 'events', 'actor_user_id', 'actor_user_id TEXT');
  // APM-6 Test Hub (additive only)
  ensureColumn(
    db,
    'projects',
    'next_test_run_seq',
    'next_test_run_seq INTEGER NOT NULL DEFAULT 1',
  );
  db.exec(TEST_HUB_SCHEMA_SQL);
  // APM-7 Test Hub failure-ticket loop & lineage (additive only)
  ensureColumn(db, 'tasks', 'source_test_run_id', 'source_test_run_id TEXT');
  ensureColumn(db, 'tasks', 'source_test_execution_id', 'source_test_execution_id TEXT');
  ensureColumn(db, 'tasks', 'source_test_case_key', 'source_test_case_key TEXT');
  ensureColumn(db, 'test_runs', 'root_run_id', 'root_run_id TEXT');
  ensureColumn(
    db,
    'test_runs',
    'release_qualified',
    'release_qualified INTEGER NOT NULL DEFAULT 0',
  );
  ensureColumn(
    db,
    'test_runs',
    'warnings_summary_json',
    "warnings_summary_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(
    db,
    'test_executions',
    'linked_task_keys_json',
    "linked_task_keys_json TEXT NOT NULL DEFAULT '[]'",
  );
  // APM-13: Checkpoints, Variants, Derive metadata, and Human-In-The-Loop pause (strictly additive)
  ensureColumn(db, 'test_suites', 'variants_json', "variants_json TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'test_stages', 'smoke', 'smoke INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'test_cases', 'smoke', 'smoke INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'test_cases', 'checkpoints_json', "checkpoints_json TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'test_runs', 'variant_key', 'variant_key TEXT');
  ensureColumn(db, 'test_runs', 'spec_ref', 'spec_ref TEXT');
  ensureColumn(db, 'test_runs', 'scope', "scope TEXT NOT NULL DEFAULT 'full'");
  ensureColumn(db, 'test_run_stages', 'smoke', 'smoke INTEGER NOT NULL DEFAULT 0');
  ensureColumn(
    db,
    'test_executions',
    'checkpoint_results_json',
    "checkpoint_results_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(db, 'test_executions', 'paused_at', 'paused_at TEXT');
  ensureColumn(db, 'test_executions', 'resumed_at', 'resumed_at TEXT');
  ensureColumn(db, 'test_executions', 'remaining_lease_seconds', 'remaining_lease_seconds INTEGER');
  ensureColumn(db, 'test_executions', 'waiting_checkpoint_key', 'waiting_checkpoint_key TEXT');
  ensureColumn(db, 'test_executions', 'instruction_for_human', 'instruction_for_human TEXT');
  ensureColumn(
    db,
    'test_executions',
    'waiting_artifact_ids_json',
    "waiting_artifact_ids_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(db, 'test_executions', 'human_response_note', 'human_response_note TEXT');
  ensureColumn(
    db,
    'test_executions',
    'human_resumed',
    'human_resumed INTEGER NOT NULL DEFAULT 0',
  );
  ensureColumn(
    db,
    'test_executions',
    'manual_checkpoint_results_json',
    "manual_checkpoint_results_json TEXT NOT NULL DEFAULT '[]'",
  );
  // APM-20: Redaction reasons, measurements spec/checks, and 5-tier verification signals (strictly additive)
  ensureColumn(
    db,
    'tasks',
    'measurements_spec_json',
    "measurements_spec_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(db, 'agent_runs', 'verification_tier', 'verification_tier TEXT');
  ensureColumn(db, 'run_reports', 'verification_tier', 'verification_tier TEXT');
  ensureColumn(
    db,
    'run_reports',
    'redaction_reasons_json',
    "redaction_reasons_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(
    db,
    'run_reports',
    'measurement_checks_json',
    "measurement_checks_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(db, 'audit_verdicts', 'verification_tier', 'verification_tier TEXT');
  ensureColumn(
    db,
    'run_failure_handoffs',
    'redaction_reasons_json',
    "redaction_reasons_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(
    db,
    'submissions',
    'redaction_reasons_json',
    "redaction_reasons_json TEXT NOT NULL DEFAULT '[]'",
  );
  // APM-21: Benny triage, immutable source_coordinates, multi-dim dedupe, repro gate & compensation (strictly additive)
  ensureColumn(db, 'tasks', 'recurrence_count', 'recurrence_count INTEGER NOT NULL DEFAULT 1');
  // APM-54: Project-level audit anti-cheat policy (strictly additive)
  ensureColumn(db, 'projects', 'audit_policy_json', "audit_policy_json TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'tasks', 'source_links_json', "source_links_json TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(
    db,
    'tasks',
    'duplicate_submission_ids_json',
    "duplicate_submission_ids_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(db, 'submissions', 'source_coordinates_json', 'source_coordinates_json TEXT');
  ensureColumn(db, 'submissions', 'source_permalink', 'source_permalink TEXT');
  ensureColumn(db, 'submissions', 'triage_category', 'triage_category TEXT');
  ensureColumn(db, 'submissions', 'triage_receipt_tag', 'triage_receipt_tag TEXT');
  ensureColumn(db, 'submissions', 'error_signature', 'error_signature TEXT');
  ensureColumn(db, 'submissions', 'module_area', 'module_area TEXT');
  ensureColumn(db, 'submissions', 'trigger_path', 'trigger_path TEXT');
  ensureColumn(
    db,
    'submissions',
    'symptom_keywords_json',
    "symptom_keywords_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(db, 'submissions', 'dedupe_classification', 'dedupe_classification TEXT');
  ensureColumn(db, 'submissions', 'dedupe_result_json', 'dedupe_result_json TEXT');
  ensureColumn(
    db,
    'submissions',
    'recurrence_count',
    'recurrence_count INTEGER NOT NULL DEFAULT 1',
  );
  ensureColumn(
    db,
    'submissions',
    'source_links_json',
    "source_links_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(
    db,
    'submissions',
    'duplicate_submission_ids_json',
    "duplicate_submission_ids_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(
    db,
    'submissions',
    'require_repro_gate',
    'require_repro_gate INTEGER NOT NULL DEFAULT 0',
  );
  ensureColumn(
    db,
    'submissions',
    'repro_gate',
    "repro_gate TEXT NOT NULL DEFAULT 'pending'",
  );
  ensureColumn(
    db,
    'submissions',
    'repro_attempts_json',
    "repro_attempts_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(db, 'submissions', 'candidate_fix_ref', 'candidate_fix_ref TEXT');
  ensureColumn(db, 'submissions', 'external_owner', 'external_owner TEXT');
  ensureColumn(db, 'submissions', 'verify_fix_result_json', 'verify_fix_result_json TEXT');
  ensureColumn(db, 'submissions', 'last_triage_snapshot_json', 'last_triage_snapshot_json TEXT');
  ensureColumn(
    db,
    'submissions',
    'compensation_history_json',
    "compensation_history_json TEXT NOT NULL DEFAULT '[]'",
  );
  // APM-29: Two-phase human-in-the-loop launch protocol & atomic revocation (strictly additive)
  ensureColumn(db, 'test_executions', 'human_stage', 'human_stage TEXT');
  ensureColumn(db, 'test_executions', 'operation_guide', 'operation_guide TEXT');
  ensureColumn(db, 'test_executions', 'human_action_type', 'human_action_type TEXT');
  ensureColumn(
    db,
    'test_executions',
    'human_refresh_count',
    'human_refresh_count INTEGER NOT NULL DEFAULT 0',
  );
  ensureColumn(db, 'test_executions', 'human_started_at', 'human_started_at TEXT');
  ensureColumn(
    db,
    'test_executions',
    'human_refresh_requested_at',
    'human_refresh_requested_at TEXT',
  );
  ensureColumn(db, 'test_executions', 'human_outcome', 'human_outcome TEXT');
  ensureColumn(db, 'test_executions', 'human_revoked_at', 'human_revoked_at TEXT');
  ensureColumn(db, 'test_executions', 'human_revoked_reason', 'human_revoked_reason TEXT');
  // APM-42: Human queue soft-dismissal / cleanup audit trail columns (strictly additive)
  ensureColumn(
    db,
    'test_executions',
    'human_queue_dismissed_at',
    'human_queue_dismissed_at TEXT',
  );
  ensureColumn(
    db,
    'test_executions',
    'human_queue_dismissed_reason',
    'human_queue_dismissed_reason TEXT',
  );
  ensureColumn(
    db,
    'test_executions',
    'human_queue_dismissed_by',
    'human_queue_dismissed_by TEXT',
  );
  // APM-32: Human execution webhook observability columns (strictly additive)
  ensureColumn(db, 'test_executions', 'webhook_status', 'webhook_status TEXT');
  ensureColumn(db, 'test_executions', 'webhook_event_type', 'webhook_event_type TEXT');
  ensureColumn(db, 'test_executions', 'webhook_event_id', 'webhook_event_id TEXT');
  ensureColumn(db, 'test_executions', 'webhook_dispatched_at', 'webhook_dispatched_at TEXT');
  ensureColumn(
    db,
    'test_executions',
    'webhook_last_http_status',
    'webhook_last_http_status INTEGER',
  );
  ensureColumn(db, 'test_executions', 'webhook_last_error', 'webhook_last_error TEXT');
  // APM-31: Test Hub atomic concurrency dedupe & idempotency key (strictly additive)
  ensureColumn(db, 'test_runs', 'idempotency_key', 'idempotency_key TEXT');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_tasks_source_test_exec ON tasks(source_test_execution_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_source_test_run ON tasks(source_test_run_id);
    CREATE INDEX IF NOT EXISTS idx_test_runs_root ON test_runs(project_id, root_run_id, round);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_test_runs_project_idempotency_key
      ON test_runs(project_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_test_runs_active_scope
      ON test_runs(project_id, suite_id, COALESCE(variant_key, ''), status);
    CREATE INDEX IF NOT EXISTS idx_test_runs_parent_variant
      ON test_runs(project_id, parent_run_id, COALESCE(variant_key, ''), status);
    CREATE INDEX IF NOT EXISTS idx_submissions_project_permalink ON submissions(project_id, source_permalink);
    CREATE INDEX IF NOT EXISTS idx_test_executions_human_stage ON test_executions(status, human_stage);
  `);
  backfillLegacyTestRuns(db);

  // APM-25: AI-First Project Knowledge Base (strictly additive, DQS=0 single-quoted literals)
  const hadKnowledgeKindBefore = hasColumn(db, 'project_contexts', 'kind');
  ensureColumn(db, 'project_contexts', 'kind', "kind TEXT NOT NULL DEFAULT 'playbook'");
  ensureColumn(db, 'project_contexts', 'status', "status TEXT NOT NULL DEFAULT 'active'");
  ensureColumn(db, 'project_contexts', 'priority', 'priority INTEGER NOT NULL DEFAULT 2');
  ensureColumn(
    db,
    'project_contexts',
    'applies_to_json',
    "applies_to_json TEXT NOT NULL DEFAULT '{}'",
  );
  ensureColumn(db, 'project_contexts', 'one_liner', "one_liner TEXT NOT NULL DEFAULT ''");
  ensureColumn(
    db,
    'project_contexts',
    'source_task_keys_json',
    "source_task_keys_json TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn(db, 'project_contexts', 'version', 'version INTEGER NOT NULL DEFAULT 1');
  ensureColumn(db, 'project_contexts', 'superseded_by', 'superseded_by TEXT');
  ensureColumn(db, 'project_contexts', 'verified_at', 'verified_at TEXT');
  db.exec(KNOWLEDGE_BASE_SCHEMA_SQL);
  backfillProjectContextsAndFts(db, !hadKnowledgeKindBefore);

  // APM-33: Cross-project Workflow Pipelines & Recovery Memory Pool (strictly additive)
  ensureColumn(
    db,
    'projects',
    'next_pipeline_seq',
    'next_pipeline_seq INTEGER NOT NULL DEFAULT 1',
  );
  db.exec(WORKFLOW_PIPELINE_SCHEMA_SQL);

  // APM-35: Automatic Test Hub <-> Workflow Pipeline linkage (strictly additive)
  ensureColumn(db, 'test_runs', 'pipeline_id', 'pipeline_id TEXT');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_test_runs_pipeline
      ON test_runs(project_id, pipeline_id)
      WHERE pipeline_id IS NOT NULL;
  `);

  // APM-39: Allow nullable project_id on webhook_deliveries for global webhook test pings
  migrateWebhookDeliveriesNullableProject(db);

  // APM-41: 0-Token Skill Distillation Candidates table (strictly additive)
  db.exec(SKILL_DISTILLATION_SCHEMA_SQL);

  // APM-44: Global Skills Center tables (strictly additive)
  db.exec(GLOBAL_SKILLS_SCHEMA_SQL);

  // APM-46: Project Conversation Archive & Auto-Classification tables (strictly additive)
  db.exec(CONVERSATION_ARCHIVE_SCHEMA_SQL);

  // APM-48: Group Chat Split & Independent Conversation Routing (strictly additive, lazy null defaults)
  ensureColumn(db, 'conversation_topics', 'target_bot', 'target_bot TEXT');
  ensureColumn(db, 'conversation_topics', 'orca_chat_id', 'orca_chat_id TEXT');
  ensureColumn(db, 'conversation_topics', 'chat_title', 'chat_title TEXT');
  ensureColumn(db, 'conversation_topics', 'chat_status', 'chat_status TEXT');
  ensureColumn(db, 'conversation_topics', 'source_group_id', 'source_group_id TEXT');
  ensureColumn(db, 'conversation_topics', 'chat_bound_at', 'chat_bound_at TEXT');
  ensureColumn(db, 'conversation_topics', 'chat_closed_at', 'chat_closed_at TEXT');
  ensureColumn(db, 'conversation_topics', 'last_routed_at', 'last_routed_at TEXT');
  db.exec(CONVERSATION_ROUTING_SCHEMA_SQL);
}

function migrateWebhookDeliveriesNullableProject(db: Db): void {
  const cols = db
    .prepare('PRAGMA table_info(webhook_deliveries)')
    .all() as Array<{ name: string; notnull: number }>;
  const projectCol = cols.find((c) => c.name === 'project_id');
  if (!projectCol || Number(projectCol.notnull) === 0) {
    return;
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    withImmediateTransaction(db, () => {
      db.exec(`
        CREATE TABLE webhook_deliveries_apm39_mig (
          id TEXT PRIMARY KEY,
          event_id TEXT NOT NULL,
          event_key TEXT NOT NULL,
          event_type TEXT NOT NULL,
          project_id TEXT,
          test_task_id TEXT,
          test_run_id TEXT NOT NULL,
          execution_id TEXT NOT NULL,
          case_key TEXT NOT NULL,
          human_stage TEXT NOT NULL,
          target_url TEXT,
          config_source TEXT NOT NULL,
          status TEXT NOT NULL,
          http_status INTEGER,
          duration_ms INTEGER,
          error_message TEXT,
          payload_json TEXT NOT NULL DEFAULT '{}',
          triggered_at TEXT NOT NULL,
          dispatched_at TEXT,
          completed_at TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );

        INSERT INTO webhook_deliveries_apm39_mig (
          id, event_id, event_key, event_type, project_id, test_task_id, test_run_id,
          execution_id, case_key, human_stage, target_url, config_source, status,
          http_status, duration_ms, error_message, payload_json, triggered_at,
          dispatched_at, completed_at, created_at
        )
        SELECT
          id, event_id, event_key, event_type, project_id, test_task_id, test_run_id,
          execution_id, case_key, human_stage, target_url, config_source, status,
          http_status, duration_ms, error_message, payload_json, triggered_at,
          dispatched_at, completed_at, created_at
        FROM webhook_deliveries;

        DROP TABLE webhook_deliveries;
        ALTER TABLE webhook_deliveries_apm39_mig RENAME TO webhook_deliveries;

        CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_exec_created
          ON webhook_deliveries(execution_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_project_created
          ON webhook_deliveries(project_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_event_key
          ON webhook_deliveries(event_key, created_at DESC);
      `);
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

export function openDatabase(dbPath: string): Db {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);
  runAdditiveMigrations(db);
  return db;
}

export function withImmediateTransaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback failure when SQLite already aborted the transaction.
    }
    throw err;
  }
}

export function generateRawToken(): string {
  return `apm_${crypto.randomBytes(24).toString('hex')}`;
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function tokenPrefix(rawToken: string): string {
  return rawToken.slice(0, 12);
}

export function boolToInt(value: boolean): number {
  return value ? 1 : 0;
}

export function intToBool(value: unknown): boolean {
  return value === 1 || value === true;
}

export function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw.length === 0) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface BootstrappedTokenRecord {
  id: string;
  name: string;
  role: Role;
  token: string;
  token_prefix: string;
}

export function bootstrapDefaultTokens(
  db: Db,
  dataDir: string,
  options: { silent?: boolean } = {},
): BootstrappedTokenRecord[] {
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM api_tokens').get() as
    | { cnt: number }
    | undefined;
  if (row && Number(row.cnt) > 0) {
    return [];
  }

  const specs: Array<{ name: string; role: Role }> = [
    { name: 'bootstrap-admin', role: 'admin' },
    { name: 'bootstrap-orchestrator', role: 'orchestrator' },
    { name: 'bootstrap-worker', role: 'worker' },
  ];

  const now = new Date().toISOString();
  const created: BootstrappedTokenRecord[] = [];

  withImmediateTransaction(db, () => {
    const stmt = db.prepare(`
      INSERT INTO api_tokens (id, name, role, project_ids_json, token_prefix, token_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const spec of specs) {
      const id = crypto.randomUUID();
      const raw = generateRawToken();
      const prefix = tokenPrefix(raw);
      const hash = hashToken(raw);
      stmt.run(id, spec.name, spec.role, JSON.stringify(['*']), prefix, hash, now);
      created.push({
        id,
        name: spec.name,
        role: spec.role,
        token: raw,
        token_prefix: prefix,
      });
    }
  });

  fs.mkdirSync(dataDir, { recursive: true });
  const tokenFile = path.join(dataDir, 'bootstrap-tokens.txt');
  const lines = [
    '# agent-pm bootstrap tokens (generated once; store safely and revoke if rotated)',
    `# generated_at: ${now}`,
    '',
    ...created.map((t) => `${t.role.toUpperCase()} (${t.name}): ${t.token}`),
    '',
  ];
  fs.writeFileSync(tokenFile, lines.join('\n'), { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(tokenFile, 0o600);
  } catch {
    // Best-effort on non-POSIX filesystems.
  }

  if (!options.silent) {
    console.log(
      `[agent-pm] Bootstrapped ${created.length} API tokens (${created
        .map((t) => `${t.name}:${t.token_prefix}…`)
        .join(', ')}). Plaintext written once to ${tokenFile} (mode 0600).`,
    );
  }

  return created;
}
