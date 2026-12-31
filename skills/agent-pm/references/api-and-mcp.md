# `agent-pm` MCP 工具、REST API 与 Test Hub 协同协议参考

> 对齐服务端源码：`packages/server/src/mcp.ts`、`packages/server/src/app.ts`、`packages/server/src/service.ts`、`packages/server/src/knowledge.ts`、`packages/server/src/andon.ts`、`packages/server/src/measurements.ts`、`packages/server/src/submission-triage.ts`、`packages/server/src/test-hub.ts`、`packages/server/src/test-hub-engine.ts`、`packages/shared/src/schemas.ts`、`packages/shared/src/knowledge.ts`、`packages/shared/src/andon.ts`、`packages/shared/src/failure-handoff.ts`、`packages/shared/src/measurements.ts`、`packages/shared/src/redaction.ts`、`packages/shared/src/verification.ts`、`packages/shared/src/submission-triage.ts`、`packages/shared/src/artifacts.ts`、`packages/shared/src/test-hub.ts` 与 `packages/shared/src/state-machine.ts`。

---

## 1. 49 个 MCP 工具全量速查（端点：`/mcp`，Stateless POST-only Streamable HTTP）

> 服务端 `/mcp` 为**无状态仅 POST 端点**（`GET` / `DELETE` 返回 `405 Method Not Allowed` 与 `Allow: POST`），请求头需携带 `Accept: application/json, text/event-stream`、`Content-Type: application/json` 与 `Authorization: Bearer <TOKEN>`（仅接受 API Bearer Token；Web Session Cookie 访问 `/mcp` 返回 `401`）。
> `agent-pm-orchestrator` 与 `agent-pm-worker` 暴露同一套 **49 个工具 Schema**（30 个研发控制面/知识库/止损绳/对账门禁/报障分拣工具 + 19 个 Test Hub 工具），由各自的 Bearer Token 在服务端强制执行角色 RBAC（`admin` / `orchestrator` / `worker`）与项目作用域（`project_ids`）校验；调用 `call_mcp_tool` 时务必选对 `ServerName`。

### 1.1 项目管理、知识库、止损绳、基线对账、失败交接与报障分拣工具（#1 ~ #30）

| # | 工具名 | 推荐调用 `ServerName` | 服务端允许角色 | 关键参数 | 返回值与用途 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `list_projects` | `agent-pm-orchestrator`（或 `worker` 只读） | `admin` / `orchestrator` / `worker` | `{}` | 返回 `{ projects: ProjectDTO[] }`（仅限当前 Token `project_ids` 允许访问的项目） |
| 2 | `get_project_snapshot` | `agent-pm-orchestrator` | `admin` / `orchestrator` / `worker` | `project_id`, `capabilities?`, `host?`, `detail_level?` (`summary\|full`, 默认 `summary`), `include_awaiting_device_test?` (`boolean`, 默认 `false`) | 返回 `ProjectSnapshot`：默认 `summary` 瘦身模式（`queues.awaiting_device_test` 返回 `[]` 且 `counts.awaiting_device_test` 保持准确总数；各队列任务仅返回调度/查重/排序轻量摘要字段并剔除 `description`/`acceptance_criteria`，`pending_audit` 保留轻量任务与关键 Run 字段）；传 `detail_level="full"` / `include_awaiting_device_test=true` 按需展开全量；保留容量、`active_runs`/`stale_runs`、`counts`、`pending_submissions_count`、`context_index` 与全部 Test Hub 态势 |
| 3 | `get_project_context` | `agent-pm-orchestrator` / `agent-pm-worker` | `admin` / `orchestrator` / `worker` | `project_id`, `slugs?`, `tags?`, `category?`, `query?`, `kind?`, `status?` (`active\|deprecated\|all`, 默认 `active`), `repos?`, `modules?`, `include_content?` (默认 `true`, `false` 返轻量卡片+片段), `limit?` | 返回 `{ blocks: (ContextBlockDTO \| ContextCardDTO)[] }`；支持 FTS5 `trigram`（`>=3` 码点词）+ 参数化 `LIKE ESCAPE '\'`（`1-2` 字符短词）中英文混合速查 |
| 4 | `upsert_project_context` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `project_id`, `slug`, `title`, `category?`, `summary`, `content`, `tags?`, `kind?`, `status?`, `priority?`, `applies_to?`, `one_liner?`, `source_task_keys?`, `superseded_by?` | 返回 `ContextBlockDTO`；事务内原子写版本修订 `project_context_revisions` 与 `project_contexts_fts`（敏感扫描 `422` + `redactBody` 净化） |
| 5 | `create_task` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `project_id`, `title`, `description?`, `type?`, `priority?` (`0..3`), `status?` (`draft\|ready\|blocked`), `auto_dispatch?`, `acceptance_criteria?`, `required_capabilities?`, `target_repos?`, `blocked_by?`, `related_to?`, `max_retries?`, `source_submission_id?`, `reporter_name?`, `source_test_run_id?`, `source_test_execution_id?`, `source_test_case_key?`, `allow_duplicate_test_ticket?` | 返回 `TaskDTO`；原子分配 Key（如 `SV-1`），支持收件箱提交人透传及 Test Hub 失败用例双向绑定与 `409 DUPLICATE_TEST_FIX_TASK` 防重 |
| 6 | `get_task_detail` | `agent-pm-orchestrator` / `agent-pm-worker` | `admin` / `orchestrator` / `worker` | `task_key`（如 `SV-1` 或任务 UUID） | 返回 `TaskDetailResponse`：`task`（含 `source_test_*`）、`blockers_resolved`、`blocking_tasks`、`related_tasks`、`linked_test_executions`、`runs`（含完整 `artifacts`［`url`/`content_url`/`is_image`/`is_text`］及报告 `resolved_evidence_refs` 对齐映射）、`artifacts`、`events` |
| 7 | `update_task` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `task_key` + 可更新字段（含 `status`, `auto_dispatch`, `blocked_reason`） | 返回 `TaskDTO`；遵循任务状态机（`worker` 返回 `403`） |
| 8 | `claim_task` | `agent-pm-orchestrator` | `admin` / `orchestrator` / `worker` | `task_key`, `host`, `agent_name`, `conversation_id`, `branch?`, `workspace_path?`, `model?`, `lease_minutes?` | 返回 `{ task, run }`；原子 CAS 领单加锁并创建研发 Run 租约（满槽位或已被抢占返回 `409`） |
| 9 | `heartbeat_run` | `agent-pm-worker`（主控代续租用 `orchestrator`） | `admin` / `orchestrator` / `worker` | `run_id`, `phase` (`claimed\|coding\|building\|testing`), `note?`, `extend_minutes?` | 返回 `AgentRunDTO`；刷新阶段并延长研发 Run 租约过期时间 |
| 10 | `upload_run_artifact` | `agent-pm-worker` / `agent-pm-orchestrator` | `admin` / `orchestrator` / `worker` | `run_id`, `filename`, `kind?` (`build_log\|test_log\|screenshot\|diff_stat\|transcript_excerpt\|other`), `mime_type?`, 以及互斥二选一 `content_text` 或 `content_base64` | 上传研发 Run 证据附件（25MB 上限 `413`、文本/JSON/SVG 敏感信息扫描 `422`、项目作用域校验 `403`），返回 `{ artifact_id, artifact }`，可将 `artifact_id` 或 `filename` 填入 `evidence_refs` |
| 11 | `submit_run_report` | `agent-pm-worker` | `admin` / `orchestrator` / `worker` | 见第 7 节完整结构（含 `impact_scope_coverage`、`verification_notes`） | 返回 `{ task, run, report, host_screenshot_check, impact_scope_coverage }`；提交结构化实测报告并流转至 `in_audit`（敏感扫描、桌面假浏览器宿主 `422 FAKE_HOST_SCREENSHOT_DETECTED`、影响范围未覆测 `422 IMPACT_SCOPE_COVERAGE_FAILED`） |
| 12 | `submit_audit_verdict` | `agent-pm-orchestrator` | `admin` / `orchestrator` | 见第 8 节完整结构（含 `auditor_conversation_id`、`auditor_evidence_summary?`） | 返回 `{ task, run, audit, verification_gate, auditor_verification, host_screenshot_check, impact_scope_coverage }`；`pass` 强制校验盲审真实工具/读图调用、非自审、宿主来源与影响范围后自动置 `done` + `human_verification="pending"` |
| 13 | `recover_stale_run` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `run_id`, `next_task_status` (`ready\|blocked`), `reason` | 返回 `{ task, run }`；回收僵死/异常研发 Run 并释放任务锁 |
| 14 | `list_submissions` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id?`, `status?`（默认 `pending_review`，传 `all` 查全部）, `submitted_by?`, `search?`, `sort?` (`asc\|desc`), `limit?` (`1..200`), `offset?` | 返回 `{ submissions, total, limit, offset }`，按 Token `project_ids` 严格过滤/校验 |
| 15 | `get_submission_detail` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `submission_id` | 返回单条 `SubmissionDTO`（含不可变 `source_coordinates`、四档查重结果、`repro_gate`/`repro_attempts[]`、`compensation_history[]`、脱敏原因与附件元信息） |
| 16 | `review_submission` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `submission_id`, `status`, `review_note?`, `linked_task_keys?`, `duplicate_of_task_key?`, `duplicate_of_submission_id?`, `reviewer_name?`, `triage_category?`, `triage_receipt_tag?`, `dedupe_classification?`, `require_repro_gate?`, `repro_gate?`, `candidate_fix_ref?`, `external_owner?`, `verify_fix_result?`, `repro_attempt?` | 返回更新后的 `SubmissionDTO`（遵循 7 态审核状态机、高置信重复拦截、双次复现门禁与敏感扫描 `422`） |
| 17 | `record_measurement_checks` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `run_id`, `checks?` (`MeasurementCheckDTO[]`), `execute?` (`boolean`), `cwd?` | 写入外部对账结果或触发服务端沙盒复测 `task.measurements_spec`（`execute=true`）对比 `measurements_claims[]`，返回 `{ run_id, task_key, measurement_checks, verification_gate }` |
| 18 | `get_run_audit_gate` | `agent-pm-orchestrator` | `admin` / `orchestrator` / `worker` | `run_id`, `auditor_conversation_id?` | 返回 `{ run_id, task_key, verification_gate, auditor_verification, host_screenshot_check, impact_scope_coverage }`：预检五级 `verification_tier`、量化基线漂移、盲审工具/读图计数、宿主来源检测与修改影响范围覆盖状态 |
| 19 | `abort_run` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `run_id`, `reason`, `next_task_status?` (`ready\|blocked`), `error_detail?`, `duration_ms?`, `max_duration_ms?`, `exit_code?` | 中止异常运行、原子生成持久化合成失败交接 `failure_handoff`（按 `oom > cap-hit > tool-error > network-drop > no-handoff > unknown` 分类并给出 `suggested_next_steps[]`）并释放任务锁 |
| 20 | `raise_andon` | `agent-pm-orchestrator` / `agent-pm-worker` | `admin` / `orchestrator` / `worker` | `scope?` (`global\|project`), `project_id?`, `reason`（非空，超 500 字自动截断）, `source_run_id?` | 拉响全局或项目级 Andon 止损绳，立即阻断新 `claim_task` / `claim_next_test_case`（返回 `409 ANDON_ACTIVE`），允许在跑任务收尾 |
| 21 | `clear_andon` | `agent-pm-orchestrator` | **`admin` / `orchestrator`**（`worker` `403`） | `scope?` (`global\|project`), `project_id?`, `note?` | 幂等解除激活的全局或项目级 Andon 止损绳，恢复新任务与跑测领单 |
| 22 | `get_andon_status` | `agent-pm-orchestrator` / `agent-pm-worker` | `admin` / `orchestrator` / `worker` | `project_id?` | 返回 `AndonStatusDTO`（含全局 `global`、可选项目 `project` 节点及当前生效的 `active`/`scope`/`reason`/`raised_by`/`raised_at`） |
| 23 | `create_submission` | `agent-pm-orchestrator` | `admin` / `orchestrator` / `member`（`worker` `403`） | `project_id`, `title`, `category?`, `description?`, `source_coordinates?`, `triage_category?`, `error_signature?`, `module_area?`, `trigger_path?`, `symptom_keywords?`, `require_repro_gate?`, `candidate_fix_ref?`, `external_owner?` | 创建问题收件箱记录；提供 `source_coordinates.permalink` 时自动执行幂等重放（返回 `idempotent_replayed: true`），来源坐标写入后不可篡改 |
| 24 | `dedupe_check_submission` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `submission_id`, `error_signature?`, `module_area?`, `trigger_path?`, `symptom_keywords?`, `time_window_hours?`, `include_closed?`, `max_candidates?`, `auto_apply_duplicate?` | 执行多维查重并返回 `confident_duplicate \| possibly_related \| weak_resemblance \| no_match`；命中 `confident_duplicate` 自动追加来源链接、递增目标 `recurrence_count++` 并阻止重复建单 |
| 25 | `record_submission_repro_attempt` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `submission_id`, `environment`, `steps[]`, `expected`, `observed`, `divergence_point`, `state_cross_check`, `evidence_refs[]`, `reproduced`, `run_label?`, `independent_session_id?`, `recorded_by?` | 记录一次独立复现实验（校验独立会话与独立证据集）；达成 `>= 2` 次独立确认复现时自动推进 `repro_gate` 至 `repro_confirmed` |
| 26 | `update_submission_repro_gate` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `submission_id`, `require_repro_gate?`, `repro_gate?`, `candidate_fix_ref?`, `external_owner?`, `verify_fix_result?`, `note?` | 更新复现门禁状态机（7 态）与外部归属/既有修复验证信息；切换为 `repro_confirmed` 时强制校验已满足双次独立复现 |
| 27 | `compensate_submission` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `submission_id`, `reason`, `channel_error?`, `task_keys?`, `rollback_status?` (`pending_review\|in_review`) | 下游群/通道回执失败时原子取消已创建的关联修复 Ticket、清空关联并回退收件箱状态，写入 `compensation_history[]` |
| 28 | `get_task_knowledge_pack` | `agent-pm-orchestrator` / `agent-pm-worker` | `admin` / `orchestrator` / `worker` | `project_id?`, `task_key?`, `query?`, `target_repos?`, `modules?`, `max_chars?` (默认 `8000`, clamp `1000..16000`) | 仅读 `active` 知识条目，按 L0 20%（合并去重 `projects.redlines_json`）/ L1 30% / L2 35%+结转 / L3 15% 仅索引分配预算，复用 EN+CJK bigram 匹配与空 `target_repos` 回退，必返 `budget` / `omitted_count` / `omitted_slugs` / `truncation_summary` |
| 29 | `propose_knowledge_entry` | `agent-pm-worker` / `agent-pm-orchestrator` | `admin` / `orchestrator` / `worker`（`member` `403`） | `project_id`, `action` (`create\|update\|deprecate`), `target_slug`, `rationale`, `title?`, `kind?`, `category?`, `priority?`, `one_liner?`, `summary?`, `content?`, `tags?`, `applies_to?`, `source_task_keys?`, `superseded_by?`, `source_run_id?` | 写入独立 `knowledge_proposals` 表（不污染 active）；同 `(project_id, target_slug)` 同人幂等覆盖、与 active 同 `content_sha256` 报 `409 NO_EFFECTIVE_CHANGE`、异人报 `409 DUPLICATE_PENDING_PROPOSAL`、项目待审 `<=50` / 单 Run `<=5`，全字段过 `assertNoSecrets` (422) + `redactBody` |
| 30 | `review_knowledge_candidate` | `agent-pm-orchestrator` | **`admin` / `orchestrator`**（`worker` / `member` `403`） | `proposal_id`, `decision` (`approve\|reject`), `review_note?`（`reject` 必填）及可选覆盖字段 | 审阅知识提案；`approve` 在单事务内原子更新 `project_contexts`、写 `project_context_revisions` 并同步 `project_contexts_fts`；修订历史另见 REST `GET /api/projects/:id/knowledge/:slug/revisions` |
| 30b | `list_skill_distillation_candidates` | `agent-pm-orchestrator` / `agent-pm-worker` | `admin` / `orchestrator` / `worker` | `project_id`, `status?` (`pending\|approved\|rejected\|ignored\|all`, 默认 `pending`), `limit?`, `offset?` | 返回 `{ candidates, total, counts, limit, offset }`：查询 0-Token 自动嗅探与 Worker `skill-candidate` 聚合生成的 Skill 提炼候选 |
| 30c | `scan_skill_distillation` | `agent-pm-orchestrator`（只读预览可用 `worker`） | `dry_run=true` 全角色；`dry_run=false` 仅 **`admin` / `orchestrator`** | `project_id`, `dry_run?` (默认 `false`), `window_tasks?` (`2..100`, 默认 `15`), `window_days?` (`1..90`, 默认 `14`) | 按需运行 0-Token 确定性规则嗅探引擎（耗时 `<20ms`、零 LLM），扫描近期报告重复脚本路径、多步命令/重试失败交接与 `skill-candidate` 提案；`dry_run=true` 只读预览，`dry_run=false` 幂等落库并同步跨项目 `global_candidate` 作用域 |
| 30d | `review_skill_distillation_candidate` | `agent-pm-orchestrator` | **`admin` / `orchestrator`**（`worker` / `member` `403`） | `candidate_id`, `decision` (`approve\|reject\|ignore`), `review_note?`, `cooldown_days?` (`1..90`, 默认 `14`), `title?`, `priority?`, `target_skill_hint?`, `target_repos?`, `auto_dispatch?` | 审阅 Skill 提炼候选：`approve` 在单事务内原子创建内置防膨胀硬约束（`.agents/skills/<name>/SKILL.md <= 200 行` + `tools/`/`scripts/` 参数化积木 + 合并优先 + 禁写全局目录）的项目级优化 Ticket 并回写 `linked_task_key`（二次审批严格返 **`409 SKILL_CANDIDATE_ALREADY_APPROVED`**）；`reject`/`ignore` 写入 `cooldown_until` 防抖冷却；全字段过 `assertNoSecrets` (`422`) |

### 1.2 Test Hub 流水线编排、Base+Variant 派生、人工挂起/恢复与多轮修复谱系工具（#31 ~ #49）

| # | 工具名 | 推荐调用 `ServerName` | 服务端允许角色 | 关键参数 | 返回值与用途 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 31 | `list_test_suites` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id` | 返回 `{ suites: TestSuiteDTO[] }`（含 `variants[]`、`stage_count`、`case_count`） |
| 32 | `get_test_suite` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `suite_id`（套件 UUID） | 返回完整 `TestSuiteDTO`（含 `variants[]`、按 `stage_order` 排序的 `stages[]`［含 `smoke`］与按 `case_order` 排序的 `cases[]`［含 `smoke`、`checkpoints[]`］） |
| 33 | `import_test_suites` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id`, `suites`（`1..50` 个套件树，含 `variants[]`、`stages[].smoke`、`cases[].smoke` 与 `cases[].checkpoints[]`）, `prune?`（默认 `false`） | 返回 `{ project_id, prune, suites: [{ suite_id, suite_key, created, stages: {created,updated,pruned}, cases: {created,updated,pruned} }] }`；按 `suite_key/stage_key/case_key` 幂等 Upsert，校验 `failure_policy`、`depends_on` DAG、`variants[]` 继承环/父节点存在性、`when` 表达式与敏感扫描（`400`/`422`） |
| 34 | `export_test_suites` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id`, `suite_id?`（UUID 或 `suite_key`） | 返回 `{ format: "agent-pm.test-suites/v1", exported_at, project_id, suites }`（完整保留 `variants[]`、`smoke` 与 `checkpoints[]`），可直接回传 `import_test_suites` |
| 35 | `delete_test_suite` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `suite_id`（套件 UUID） | 返回 `{ deleted: true, id }`；删除模板不影响既有 Test Run 已冻结的快照 |
| 36 | `create_test_run` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id`, `suite_id`（UUID 或 `suite_key`）, `artifact` (`{ version, build_number?, channel?, installer_url?, sha256?, commits? }`), `round?`, `parent_run_id?`, `rerun_mode?` (`full\|from_failed`), `variant_key?`, `spec_ref?`, `scope?` (`full\|delta_plus_smoke`), `note?`, `pipeline_id?` (`WP-*` 或 UUID), `idempotency_key?`, `force_new?` (`false`), `allow_concurrent?` (`false`) | 返回 `TestRunStatusResponse`（含关联 `run.pipeline_id` / `run.pipeline_key`）；在 SQLite `BEGIN IMMEDIATE` 原子事务内执行幂等查重（命中 `(project_id, idempotency_key)` 直接返回原单并标记 `deduplicated: true`，REST 返回 `200`）与默认并发防重门禁（同 `(project_id, suite_id, variant_key)` 存在 `queued`/`running` 活跃单返 `409 ACTIVE_TEST_RUN_EXISTS`，同 `parent_run_id` 存在非 `canceled` 且同 `sha256`/`build_number` 子单返 `409 DUPLICATE_RERUN_CONFLICT`，均附完整 `existing_run` 摘要且**不消耗 `next_test_run_seq`**；已 `canceled` 单不阻塞；仅显式 `force_new: true` 或 `allow_concurrent: true` 放行）；随后执行 Base+Variant Derive 冻结检查点快照、自动幂等创建或挂接流程记忆池 `WP-*`（默认标准步骤 `auto_stages -> human_signoff -> release_summary`，或显式挂接 `pipeline_id`），并分配 `TR-<KEY_PREFIX>-<SEQ>` |
| 37 | `list_test_runs` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id`, `suite_id?`（UUID 或 `suite_key`）, `status?` (`queued\|running\|blocked\|canceled\|passed\|passed_with_warnings`), `limit?` (`1..200`, 默认 `50`) | 返回 `{ runs: TestRunDTO[] }`（按 `seq DESC` 倒序，含 `variant_key`/`spec_ref`/`scope`/`idempotency_key` 与 `counts`） |
| 38 | `get_test_run_status` | `agent-pm-orchestrator` / `agent-pm-worker` | `admin` / `orchestrator` / **`worker`** | `test_task_id`（`TR-<PREFIX>-<SEQ>` 或 Run UUID，大小写不敏感） | 返回 `TestRunStatusResponse`：包含 `run`（含 `variant_key`/`spec_ref`/`scope`）、`release_qualified`、`warnings_summary`、`checkpoint_stats`、`failed_checkpoints[]`、`warning_checkpoints[]`、`waiting_human_executions[]`、`progress`、`current_stage_key`、分组 `stages[].executions[]`、`warnings`、`failures`、`pending_block`、`blocked`、`stale_executions`、`artifacts` |
| 39 | `claim_next_test_case` | `agent-pm-worker` | `admin` / `orchestrator` / **`worker`** | `test_task_id`, `agent_name`, `host`, `capabilities?` (`string[]`), `lease_minutes?` (`1..240`) | 返回 `ClaimTestCaseResponse`：`status` 为 `assigned`（附带 `execution`［`snapshot.checkpoints[]` 全部为已渲染确定值］与 `artifact`）\| `wait_dependencies`（含 `reason`: `waiting_for_human` / `serial_in_progress` / `depends_on_pending` / `capability_mismatch` / `parallel_stage_converging` / `stage_converging_to_block`）\| `pipeline_blocked` \| `run_completed` |
| 40 | `heartbeat_test_execution` | `agent-pm-worker` | `admin` / `orchestrator` / **`worker`** | `execution_id`, `phase_note?`, `extend_minutes?` (`1..240`) | 返回 `{ execution: TestExecutionDTO, run_status: TestRunStatus, should_abort: boolean }`；非 `running` 状态（含 `waiting_for_human`）返 `409 EXECUTION_NOT_RUNNING`；当 `run_status === "blocked"` 时 `should_abort: true` |
| 41 | `report_test_result` | `agent-pm-worker` | `admin` / `orchestrator` / **`worker`** | `execution_id`, `result` (`passed\|warning\|failed`), `summary`, `error_detail?`, `metrics?`, `artifact_ids?` (`string[]`), `checkpoint_results?` (`TestCheckpointResultDTO[]`) | 返回 `{ execution: TestExecutionDTO, run: TestRunDTO, blocked: TestRunBlockedDetail \| null }`；有适用冻结检查点时强制执行 422 防漏测/防敷衍/防假通过硬门禁（并自动合并 `manual_checkpoint_results[]`）；敏感信息返 `422 SECRET_LEAK_DETECTED`，非法 `artifact_ids` 返 `400 INVALID_ARTIFACT_IDS` |
| 42 | `recover_stale_test_execution` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `execution_id?`, `test_task_id?`（二选一）, `action?` (`requeue\|fail`, 默认 `requeue`), `force?`（默认 `false`）, `reason` | 返回 `{ recovered: TestExecutionDTO[], run: TestRunDTO \| null }`；**严格跳过 `waiting_for_human` 执行项**（按 `execution_id` 定向调用返回 **`409 EXECUTION_WAITING_FOR_HUMAN`**）；未过期且 `force=false` 返 `409 LEASE_NOT_EXPIRED`；`attempt >= 3` 或 `action="fail"` 自动记为 `failed` |
| 43 | `upload_test_artifact` | `agent-pm-worker` | `admin` / `orchestrator` / **`worker`** | `execution_id`, `filename`, `mime_type?`, `kind?` (`screenshot\|storyboard\|video\|log\|report_json\|other`), `content_base64` | 返回 `{ artifact: TestArtifactDTO }`（含 `id`、`sha256`、`download_url`）；单文件上限 **25MB**（`413`），空文件 `400 EMPTY_ARTIFACT`，非法扩展名 `415 UNSUPPORTED_ARTIFACT_TYPE`，文本类自动敏感扫描（`422`） |
| 44 | `link_test_execution_task` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `execution_id`, `task_key`, `note?` | 返回 `{ execution, task_key, linked_task_keys, already_linked }`；将已有修复 Ticket 双向绑定到 `failed` 执行项（非 `failed` 返 `409 EXECUTION_NOT_FAILED`，已取消单返 `409 TASK_CANCELED`） |
| 45 | `rerun_test_run` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id?`, `parent_run_id`（Run UUID 或 `TR-<PREFIX>-<SEQ>`）, `rerun_mode?` (`full\|from_failed`, 默认 `full`), `round?`, `variant_key?`, `spec_ref?`, `scope?` (`full\|delta_plus_smoke`), `note?`, `artifact?`, `version?`, `build_number?`, `channel?`, `installer_url?`, `sha256?`, `commits?`, `pipeline_id?`, `idempotency_key?`, `force_new?` (`false`), `allow_concurrent?` (`false`) | 返回新轮次的 `TestRunStatusResponse`；自动继承 `suite_id`、`root_run_id`、`variant_key`、`spec_ref` 与 `scope`（均可显式覆写）、`round = parent.round + 1`，并自动复用/升级父轮次对应的同一条 `WP-*` 流程记忆池（不产生重复脏流）；内置与 `create_test_run` 同源的 `BEGIN IMMEDIATE` 原子幂等（`idempotency_key` 命中返 `deduplicated: true`）与默认 `409` 防重（`DUPLICATE_RERUN_CONFLICT` / `ACTIVE_TEST_RUN_EXISTS` + `existing_run`，不消耗单号，已 `canceled` 单不阻塞）；`from_failed` 要求父 Run 为 `blocked`（否则返 `409 PARENT_NOT_BLOCKED`） |
| 46 | `get_test_run_lineage` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id`, `root_run_id?`（Run UUID 或任意轮次 `TR-KEY`）, `version?`, `suite_id?`（`root_run_id` 与 `version` 至少传一个） | 返回 `TestRunLineageResponse`：串联 R1 失败项、关联修复 Ticket 实时状态（`status`、`human_verification`）、R2..RN 重测结果、`warnings_summary` 与 `release_qualified` 门禁结论 |
| 47 | `preview_derived_suite` | `agent-pm-orchestrator` | `admin` / `orchestrator`（REST 含 `member`；`worker` `403`） | `suite_id`（套件 UUID）, `variant_key?`, `scope?` (`full\|delta_plus_smoke`) | 返回 `DerivedSuitePreviewDTO`（只读预览）：解析多层 `inheritance_chain`、合并 `effective_params`、计算 `changed_params`、渲染 `{{params.*}}`、评估 `when`、应用 `overrides` 并输出 `pruned_stage_keys`、`summary` 与每个检查点的 `applicable` / `derivation_source` / `matched_by` |
| 48 | `pause_test_execution_for_human` | `agent-pm-worker`（或 `orchestrator`） | `admin` / `orchestrator` / **`worker`**（`member` `403`） | `execution_id`, `checkpoint_key?`, `instruction_for_human`（必填）, `artifact_ids?` (`string[]`) | 返回 `{ execution: TestExecutionDTO, run_status: TestRunStatus }`；将 `running` 执行项置为 **`waiting_for_human`**，记录 `paused_at` 与 `remaining_lease_seconds`，将 **`lease_expires_at` 冻结为 `null`**（僵死回收自动跳过）；非 `running` 返 `409 EXECUTION_NOT_RUNNING`，非法 `checkpoint_key` 返 `422 CHECKPOINT_INVALID_KEY` |
| 49 | `resume_test_execution_from_human` | `agent-pm-orchestrator` | **`admin` / `orchestrator` ONLY**（`worker` 与 `member` 均 `403`） | `execution_id`, `human_response_note?`, `manual_checkpoint_results?` (`TestCheckpointResultDTO[]`) | 返回 `{ execution: TestExecutionDTO, run_status: TestRunStatus, restored_lease_seconds: number }`；将 `waiting_for_human` 恢复为 `running`（`human_resumed: true`），租约按 `now + max(remaining_lease_seconds, 600)s` 恢复；可选校验并持久化 `manual_checkpoint_results[]` 供最终上报自动合并；非挂起态返 `409 EXECUTION_NOT_WAITING_FOR_HUMAN` |

### 1.3 `get_project_snapshot` 瘦身参数与扩展字段详解

`get_project_snapshot`（MCP）与 `GET /api/projects/:id/snapshot`（REST）默认采用轻量 `summary` 瘦身模式，避免历史已结单全文膨胀上下文；支持以下两个正交可选参数按需展开：

- **`detail_level`（`'summary' | 'full'`，默认 `'summary'`）**：
  - `summary`（默认）：`queues.dispatchable`、`queues.pending_audit`、`queues.blocked`、`queues.draft`（以及开启 `include_awaiting_device_test=true` 时的 `queues.awaiting_device_test`）仅返回调度/查重/排序所需轻量摘要字段（`id`、`key`、`project_id`、`seq`、`title`、`type`、`priority`、`status`、`auto_dispatch`、`human_verification`、`required_capabilities`、`target_repos`、`blocked_by`、`related_to`、`active_run_id`、`retry_count`、`max_retries`、`blocked_reason`、`source_submission_id`、`source_test_*`、`reporter_name`、`created_at`、`updated_at`、`completed_at`），**剔除长文本 `description`、`acceptance_criteria` 与 `human_feedback_note`**（认领或查看详情时由 `get_task_detail` 按单拉取）；`queues.pending_audit[*].run` 保留关键审计字段（`id`、`task_id`、`task_key`、`attempt`、`host`、`agent_name`、`conversation_id`、`branch`、`model`、`status`、`started_at`、`submitted_at`）。
  - `full`：完整向后兼容旧版返回结构（队列返回完整 `TaskDTO` 与 `AgentRunDTO`）。非法枚举值返回 `400 VALIDATION_ERROR`。
- **`include_awaiting_device_test`（`boolean`，REST 接受 `true|false|1|0`，默认 `false`）**：
  - `false`（默认）：`queues.awaiting_device_test` 返回空数组 `[]`，但 **`counts.awaiting_device_test` 仍保持真实准确总数**；需要清单时可显式传 `include_awaiting_device_test=true` 或调用任务列表接口 `GET /api/projects/:id/tasks?status=done&human_verification=pending`。
  - `true`：返回全部待真机试测任务（按 `detail_level` 输出轻量摘要或完整 `TaskDTO`）。非法布尔值返回 `400 VALIDATION_ERROR`。

除上述 `queues`、`capacity`、`counts`、`context_index` 外，快照同时包含以下高价值感知字段（`summary` 与 `full` 模式均完整保留）：

- **`pending_submissions_count`（`number`）**：处于 `pending_review` 状态的问题收件箱条目数。
- **`pending_knowledge_proposals_count`（`number`）**：当前项目处于 `pending` 状态的知识库变更提案数（`> 0` 时主控通过 `GET /api/projects/:id/knowledge/proposals?status=pending` 与 `review_knowledge_candidate` 审核）。
- **`pending_skill_distillation_count`（`number`）与 `skill_distillation_candidates`（`SkillDistillationSnapshotDTO[]`）**：APM-41 0-Token 自动嗅探与 `skill-candidate` 提案聚合产生的待处理 Skill 提炼候选摘要（`summary` 模式默认最多返回 8 条最热点候选以严守 APM-18 瘦身红线），每项仅含 `candidate_id`、`pattern_key`、`signal_type`、`pattern_summary`、`source_task_keys`、`repeated_paths`、`repeated_commands`、`recommended_scope`（默认 `"project"`，跨 `>= 2` 项目命中同模式时为 `"global_candidate"`）、`matched_project_ids`、`target_skill_hint`、`status`、`linked_task_key`。
- **`context_index`（`ContextIndexItemDTO[]`）**：仅包含 `status = "active"` 条目；在 `detail_level="summary"` 瘦身模式下自动限制最多 **20 条**（按 `priority ASC, updated_at DESC, slug ASC` 排序），且 `summary` 严格复用 `<= 140` 字符的 `one_liner` 避免字段膨胀；`detail_level="full"` 返回全量活跃目录。
- **`active_runs` / `stale_runs` 轻量任务预览字段**：`task_title`、`task_type`、`task_priority`、`task_summary`、`task_reporter_name`。
- **`active_test_runs`（`ActiveTestRunSnapshotDTO[]`）**：当前项目所有处于 `queued` 或 `running` 状态的 Test Run，每项含 `test_run_id`、`test_task_id`、`root_run_id`、`suite_id`、`suite_key`、`suite_name`、**`variant_key`、`spec_ref`、`scope`**、`status`、`round`、`rerun_mode`、`version`、`build_number`、`channel`、`current_stage`、`current_stage_name`、`progress`（`total`/`finished`/`percent`/`counts`）、**`checkpoint_stats`**、**`waiting_human_count`**、`stale_executions_count`、`pending_block`。
- **`blocked_test_runs`（`BlockedTestRunSnapshotDTO[]`）**：当前处于 `blocked` **且尚未发起任何子轮次重测**（`child_test_task_ids` 为空）的阻断测试单，含 `test_task_id`、`round`、`version`、**`variant_key`、`spec_ref`、`scope`**、`blocked_stage_key`、`mode`、`failure_policy`、`blocked_reason`、`failed_count`、`unlinked_failed_count`、`failed_case_keys`、`linked_task_keys`、**`checkpoint_stats`、`failed_checkpoints[]`、`warning_checkpoints[]`**、`blocked_at`。
- **`unlinked_failed_executions`（`UnlinkedFailedExecutionSnapshotDTO[]`）**：所属 `root_run_id` 版本谱系**尚未达成 `release_qualified`** 且**尚未绑定任何修复 Ticket**（`linked_task_keys` 为空）的全部 `failed` 执行项，含 `execution_id`、`test_run_id`、`test_task_id`、`root_run_id`、`round`、`suite_key`、**`variant_key`、`spec_ref`、`scope`**、`stage_key`、`case_key`、`case_title`、`summary`、`error_detail`、`artifact_ids`、`artifact_urls`、**`checkpoint_stats`、`failed_checkpoints[]`、`warning_checkpoints[]`**、`version`、`build_number`、`channel`、`commits`、`finished_at`。
- **`waiting_human_executions`（`WaitingHumanExecutionDTO[]`）**：当前项目所有处于 **`waiting_for_human`** 挂起态、等待人类真机配合的执行项列表（同时也在 `get_test_run_status` 中按轮次返回），每项含：
  `test_task_id`、`test_run_id`、`execution_id`、`case_key`、`case_title`、`stage_key`、`stage_name`、`checkpoint_key`、`instruction_for_human`、`artifact_ids`、`artifact_urls`、`paused_at`、`remaining_lease_seconds`、`variant_key`、`spec_ref`。

### 1.4 `create_task` 溯源与双向缺陷关联参数

`create_task`（MCP）与 `POST /api/projects/:id/tasks`（REST）支持两类可选溯源关联参数：

| 参数 | 类型 | 校验规则与服务端行为 |
| :--- | :--- | :--- |
| `source_submission_id` | `string`（1..80） | 关联问题收件箱 ID（不存在返 `404 SUBMISSION_NOT_FOUND`，跨项目返 `400 SUBMISSION_PROJECT_MISMATCH`）。自动继承原提交人的 `reporter_user_id` 与 `reporter_name`。 |
| `reporter_name` | `string`（1..120） | 显式指定提交人展示名（覆盖 `source_submission_id` 的默认展示名或标注外部报修人）。 |
| `source_test_execution_id` | `string`（1..120） | **推荐**：关联 Test Hub 失败执行项 UUID（不存在返 `404 TEST_EXECUTION_NOT_FOUND`，跨项目返 `400 TEST_EXECUTION_PROJECT_MISMATCH`，状态非 `failed` 返 **`409 EXECUTION_NOT_FAILED`**）。服务端在单事务内自动填充 `source_test_run_id` / `source_test_case_key`，并将新任务 Key（如 `SV-15`）反向写入 `test_executions.linked_task_keys`。 |
| `source_test_run_id` + `source_test_case_key` | `string` | 支持仅传 `source_test_run_id`（UUID 或 `TR-<PREFIX>-<SEQ>`）关联整轮测试，或同时传 `source_test_case_key` 自动定位对应失败执行项并完成双向绑定（若与 `source_test_execution_id` 同时传入但归属不一致，返 `400 SOURCE_TEST_MISMATCH`）。 |
| `allow_duplicate_test_ticket` | `boolean`（默认 `false`） | **防重门禁**：默认 `false` 时，若目标失败执行项已关联任何**非 `canceled`** 状态的 Ticket（无论通过 `source_test_execution_id` 还是 `link_test_execution_task` 绑定），服务端拒绝重复建单并返回 **`409 DUPLICATE_TEST_FIX_TASK`**（`details.existing_task_keys` 返回既有单号列表）。若原修复单已 `canceled`，允许正常补建替代单；确需一例拆多单时可显式传 `true`。 |

---

## 2. REST API 全量映射（`$AGENT_PM_URL` + `Authorization: Bearer <TOKEN>` 或 Web Session Cookie）

### 2.1 健康检查、认证、项目、上下文、任务与研发 Run 接口

| 能力 | 方法与路径 | 允许角色 / 说明 |
| :--- | :--- | :--- |
| 健康检查 | `GET /api/health` | 公开接口，返回 `{ status: "ok", version, timestamp }` |
| 会话登录 / 登出 / 当前身份 / 改密 | `POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`、`POST /api/auth/change-password` | Web Session Cookie（`apm_session`）；登录带 IP + 账号双维限流（超限返 `429 TOO_MANY_ATTEMPTS`） |
| 用户与 Token 治理 | `GET/POST /api/users`、`PATCH/DELETE /api/users/:id`、`POST /api/users/:id/reset-password`、`GET/POST /api/tokens`、`POST /api/tokens/:id/revoke` | 仅 `admin` |
| 项目 CRUD | `GET /api/projects`、`POST /api/projects`、`GET /api/projects/:id`、`PATCH /api/projects/:id`、`DELETE /api/projects/:id` | 读按 `project_ids` 过滤；新建/修改限 `admin`/`orchestrator`；删除仅限 `admin` |
| 项目态势快照 | `GET /api/projects/:id/snapshot?capabilities=web,ios&host=...&detail_level=summary\|full&include_awaiting_device_test=false\|true` | `admin` / `orchestrator` / `member` / `worker`（受 `project_ids` 约束；默认 `detail_level=summary` + `include_awaiting_device_test=false` 瘦身返回，`counts.awaiting_device_test` 保持准确总数；完整保留 `pending_submissions_count`、`active_runs`/`stale_runs` 轻量预览字段与 Test Hub 态势；非法参数返 `400 VALIDATION_ERROR`） |
| 知识/上下文块读 / 混合搜索 / 写 / 删 | `GET /api/projects/:id/contexts?slugs=...&tags=...&category=...&query=...&kind=...&status=active\|deprecated\|all&repos=...&modules=...&include_content=true\|false&limit=1..200`、`PUT /api/projects/:id/contexts/:slug`、`DELETE /api/projects/:id/contexts/:slug` | 读全角色（默认 `status=active`、`include_content=true`；`include_content=false` 返回轻量卡片 `ContextCardDTO[]` + 片段）；写/删限 `admin`/`orchestrator`（写操作原子写修订与同步 FTS5，支持 `kind`/`status`/`priority`/`applies_to`/`one_liner`/`source_task_keys`/`superseded_by`） |
| 分层任务知识速查包（按项目 / 按任务） | `GET /api/projects/:id/knowledge/pack?task_key=...&query=...&target_repos=...&modules=...&max_chars=8000`、`GET /api/tasks/:key/knowledge-pack?query=...&target_repos=...&modules=...&max_chars=8000` | 全角色（`admin`/`orchestrator`/`worker`/`member`，受 `project_ids` 约束）；仅读 `active` 条目，按 L0 20% / L1 30% / L2 35%+结转 / L3 15% 严格打包，返回 `TaskKnowledgePackDTO` |
| 知识提案列表 / 单条详情 / 提交 / 撤回 | `GET /api/projects/:id/knowledge/proposals?status=pending\|approved\|rejected\|withdrawn\|all&target_slug=...&limit=50&offset=0`、`GET /api/projects/:id/knowledge/proposals/:proposalId`、`POST /api/projects/:id/knowledge/proposals`、`POST /api/projects/:id/knowledge/proposals/:proposalId/withdraw` | `admin`/`orchestrator`/`worker`（**`member` 全部返回 `403`**）；**Worker 强隔离**：列表仅返回本人提案、查/撤回他人提案返 `403`；提交新建返 `201`，同人同 slug 幂等覆盖返 `200`（`overwritten: true`），异人待审冲突返 `409 DUPLICATE_PENDING_PROPOSAL` |
| 知识提案审核（双路由别名） | `POST /api/projects/:id/knowledge/proposals/:proposalId/review`、`POST /api/knowledge/proposals/:proposalId/review` | **仅限 `admin` / `orchestrator`**（`worker`/`member` 均返 `403`）；`decision="reject"` 时 `review_note` 必填（`400`）；`decision="approve"` 单事务原子更新 `project_contexts`、追加 `project_context_revisions` 并同步 `project_contexts_fts` |
| 知识条目修订历史 | `GET /api/projects/:id/knowledge/:slug/revisions` | 全角色（受 `project_ids` 约束）；按 `version DESC` 返回 `{ project_id, slug, revisions: ContextRevisionDTO[] }`；不存在返 `404 CONTEXT_NOT_FOUND` |
| Skill 提炼候选查询 / 0-Token 嗅探 / 审批自动建单（APM-41） | `GET /api/projects/:id/skill-distillation/candidates?status=pending\|approved\|rejected\|ignored\|all&limit=50&offset=0`、`GET /api/projects/:id/skill-distillation/scan`、`POST /api/projects/:id/skill-distillation/scan`、`POST /api/projects/:id/skill-distillation/candidates/:candidateId/review`、`POST /api/skill-distillation/candidates/:candidateId/review` | 候选列表与 `GET /scan`（只读预览）允许全角色（按 `project_ids` 隔离）；`POST /scan`（`dry_run=false`）与审批建单/忽略/驳回**仅限 `admin` / `orchestrator`**（`worker`/`member` 返 `403`）；批准原子创建项目级 Skill 提炼优化 Ticket 并回写 `linked_task_key`，二次审批严格返 `409 SKILL_CANDIDATE_ALREADY_APPROVED`；敏感信息返 `422 SECRET_LEAK_DETECTED` |
| 查询 / 创建任务 | `GET /api/projects/:id/tasks?status=...&human_verification=...&type=...&reporter=...&search=...`、`POST /api/projects/:id/tasks` | 读全角色；创建限 `admin`/`orchestrator`（支持 `source_submission_id`、`reporter_name` 与 `source_test_*`，返回 `201`） |
| 任务详情 / 更新 / 删除 | `GET /api/tasks/:key`、`PATCH /api/tasks/:key`、`DELETE /api/tasks/:key` | 详情含 `linked_test_executions`、完整 `artifacts` 及 `resolved_evidence_refs`；更新限 `admin`/`orchestrator`；删除仅限 `admin` |
| 原子领单 / 真机反馈 | `POST /api/tasks/:key/claim`、`POST /api/tasks/:key/feedback` | 领单限 `admin`/`orchestrator`/`worker`（`201`）；真机反馈仅限 `admin`（`action`: `verified` / `reopen` / `file_bug`） |
| Andon 止损绳查询 / 拉闸 / 解除 | `GET /api/andon?project_id=...`、`POST /api/andon/raise`、`POST /api/andon/clear`、`GET /api/projects/:id/andon`、`POST /api/projects/:id/andon/raise`、`POST /api/projects/:id/andon/clear` | 读/拉闸限 `admin`/`orchestrator`/`worker`（Web 读含 `member`）；**解除仅限 `admin`/`orchestrator`**（`worker` 返回 `403`） |
| 研发 Run 心跳 / 回收 / 中止 / 报告 / 审计 / 导出 | `POST /api/runs/:runId/heartbeat`、`POST /api/runs/:runId/recover`、`POST /api/runs/:runId/abort`、`POST /api/runs/:runId/report`、`POST /api/runs/:runId/audit`、`GET /api/runs/:runId/export` | 心跳/报告限 `admin`/`orchestrator`/`worker`；回收/中止/审计限 `admin`/`orchestrator`；`recover`/`abort`/缺段报告自动合成持久化 `failure_handoff`；`export` 自动脱敏并附 `redaction_reasons[]` |
| 量化基线对账与五级验证审计门禁 | `GET /api/runs/:runId/measurement-checks`、`POST /api/runs/:runId/measurement-checks`、`GET /api/runs/:runId/audit-gate` | 读全角色；写/触发沙盒复测（`execute: true`）限 `admin`/`orchestrator`（`worker` 返回 `403`） |
| 上传 / 下载研发 Run 证据附件 | `POST /api/runs/:runId/artifacts`、`GET /api/artifacts/:id` | 上传限 `admin`/`orchestrator`/`worker`（上限 **25MB** `413`，支持 `multipart/form-data` 或 JSON `content_text`/`content_base64`，文本/JSON/SVG 自动敏感扫描 `422`）；读取兼容 Cookie（`admin`/`member`）与 Bearer Token（按 `project_ids` 隔离，越权 `403`）；安全图片（`png/jpeg/webp/gif`）默认 `inline` + `X-Content-Type-Options: nosniff`，`?download=1` 触发 `attachment`，`svg` 强制 `attachment` 防 XSS，附带 `X-Content-SHA256` |
| 大日志/文本分页读取 | `GET /api/artifacts/:id/content?page=1&page_size=200&tail=true&q=...` | 兼容 Cookie（`admin`/`member`）与 Bearer Token（`admin`/`orchestrator`/`worker`），越权 `403`；支持 `page`（1-based）、`page_size`（默认 200，上限 1000 自动裁剪）、`tail=true`（直达尾页）、`q`（关键词过滤并保留原始行号 `line_number`）；流式按行读取防爆内存，非文本/二进制附件返回 `415 UNSUPPORTED_ARTIFACT_CONTENT_TYPE` |

### 2.2 问题收件箱（Submissions）与附件接口

| 能力 | 方法与路径 | 允许角色 | 关键参数与返回 |
| :--- | :--- | :--- | :--- |
| 项目 / 跨项目收件箱列表 | `GET /api/projects/:id/submissions`、`GET /api/submissions` | `admin` / `orchestrator` / `member`（`worker` `403`） | Query：`project_id?`、`status`（默认 `pending_review`，支持逗号分隔或 `all`/`*`）、`submitted_by`、`mine=true\|1`、`search`、`sort=asc\|desc`、`limit`（`1..200`）、`offset`。返回 `{ submissions, total, limit, offset }`。 |
| 提交 / 编辑 / 撤回问题 | `POST /api/projects/:id/submissions`、`POST /api/submissions`、`PATCH /api/submissions/:id`、`POST /api/submissions/:id/withdraw` | 新建限 `admin`/`orchestrator`/`member`；编辑/撤回仅限原提交人且 `pending_review` | 新建返回 `201 SubmissionDTO`；非 `pending_review` 编辑/撤回返 `409`。 |
| 单条详情 / 审核回写 / 脱敏导出 | `GET /api/submissions/:id`、`POST /api/submissions/:id/review`、`GET /api/submissions/export`、`GET /api/projects/:id/submissions/export` | 详情/导出限 `admin`/`orchestrator`/`member`；审核仅限 `admin`/`orchestrator`（`rejected` 时 `review_note` 必填非空 `400`；重复置 `in_review` 返 `409 SUBMISSION_ALREADY_IN_REVIEW`） |
| 多维查重 / 双次复现 / 门禁更新 / 原子补偿回滚 | `POST /api/submissions/:id/dedupe-check`、`POST /api/submissions/:id/repro-attempts`、`POST /api/submissions/:id/repro-gate`、`POST /api/submissions/:id/compensate` | 仅限 `admin`/`orchestrator`（`worker`/`member` `403`）；执行四档查重防重、双次独立复现证据校验与回执失败原子回滚取消孤儿单 |
| 上传 / 删除 / 下载问题附件 | `POST /api/submissions/:id/attachments`、`DELETE /api/submissions/:id/attachments/:attachmentId`、`GET /api/submission-attachments/:id` | 上传/删除限原提交人或 `admin`（`pending_review`）；下载限 `admin`/`orchestrator`/`member` | 单文件上限 **10MB**（`413`）；仅限图片与文本日志（`415`）；文本敏感扫描（`422`）。 |

### 2.3 Test Hub 流水线模板、Base+Variant 派生、跑测调度、人工挂起与版本谱系接口（36 个端点）

#### A. 流水线模板管理、Base+Variant 派生预览与 JSON 批量导入导出（16 个端点）

| 能力 | 方法与路径 | 允许角色 | 请求参数 / Body 与返回值 |
| :--- | :--- | :--- | :--- |
| 列出项目测试套件 | `GET /api/projects/:id/test-suites` | `admin` / `orchestrator` / `member`（`worker` `403`） | 返回 `200 { suites: TestSuiteDTO[] }`（按 `suite_key ASC` 排序，含 `variants[]`、`stage_count`、`case_count`）。 |
| 新建测试套件 | `POST /api/projects/:id/test-suites` | `admin` / `orchestrator` | Body：`{ suite_key, name, description?, default_rerun_mode?: "full"\|"from_failed", enabled?: boolean, variants?: TestVariant[] }`。返回 `201 TestSuiteDTO`；重名返 `409 TEST_SUITE_EXISTS`，变体继承环/父节点缺失返 `422`。 |
| JSON 幂等批量导入 | `POST /api/projects/:id/test-suites/import` | `admin` / `orchestrator` | Body：`{ suites: ImportTestSuiteInput[], prune?: boolean }`（支持 `variants[]`、`stages[].smoke`、`cases[].smoke`、`cases[].checkpoints[]`）。按 `suite_key` / `stage_key` / `case_key` 幂等 Upsert；`prune=true` 时清理该套件下未出现在本次 JSON 中的旧阶段与旧用例；校验重复 Key（`400 DUPLICATE_KEY`）、失败策略（`400 INVALID_FAILURE_POLICY`）、依赖 DAG（`400 INVALID_DEPENDENCY`）、变体/检查点合法性（`422`）及敏感信息（`422`）。 |
| 导出项目套件 JSON | `GET /api/projects/:id/test-suites/export?suite_id=...` | `admin` / `orchestrator` / `member` | 可选 `suite_id` 支持套件 UUID 或 `suite_key`。返回 `200 { format: "agent-pm.test-suites/v1", exported_at, project_id, suites }`。 |
| 获取单个套件详情 | `GET /api/test-suites/:suiteId` | `admin` / `orchestrator` / `member` | `:suiteId` 为套件 UUID。返回 `200 TestSuiteDTO`（含 `variants[]` 与完整 `stages[].cases[]`）。 |
| 按套件 ID 导出 JSON | `GET /api/test-suites/:suiteId/export` | `admin` / `orchestrator` / `member` | `:suiteId` 为套件 UUID。返回 `agent-pm.test-suites/v1` 导出结构。 |
| Base+Variant 只读派生预览（双方法） | `GET /api/test-suites/:suiteId/preview-derived?variant_key=...&scope=...`、`POST /api/test-suites/:suiteId/preview-derived` | `admin` / `orchestrator` / `member`（`worker` `403`） | Query（`GET`）或 JSON Body（`POST`）：`{ variant_key?, scope?: "full"\|"delta_plus_smoke" }`。返回 `200 DerivedSuitePreviewDTO`（`inheritance_chain`、`effective_params`、`changed_params`、`pruned_stage_keys`、`summary`、`stages[]`）；变体不存在返 `404 VARIANT_NOT_FOUND`，未解析参数返 `422 UNRESOLVED_TEMPLATE_PARAM`。 |
| 更新 / 删除测试套件 | `PATCH /api/test-suites/:suiteId`、`DELETE /api/test-suites/:suiteId` | `admin` / `orchestrator` | `PATCH` 可改 `name`、`description`、`default_rerun_mode`、`enabled`、`variants`；`DELETE` 返回 `{ deleted: true, id }`（既有 Test Run 保留冻结快照不受影响）。 |
| 新建测试阶段 | `POST /api/test-suites/:suiteId/stages` | `admin` / `orchestrator` | Body：`{ stage_key, name, stage_order?, mode: "serial"\|"parallel", failure_policy?, enabled?, smoke?: boolean }`。`serial` 仅支持 `block_immediately`（默认）；`parallel` 支持 `finish_stage_then_block`（默认）或 `fail_fast`；非法组合返 `400 INVALID_FAILURE_POLICY`，重名返 `409 TEST_STAGE_EXISTS`。返回 `201 TestStageDTO`。 |
| 更新 / 删除测试阶段 | `PATCH /api/test-stages/:stageId`、`DELETE /api/test-stages/:stageId` | `admin` / `orchestrator` | 可更新 `smoke` 等字段；修改 `mode` 未显式指定 `failure_policy` 时自动重置为新模式的默认策略，并重验套件依赖 DAG。 |
| 新建测试用例 | `POST /api/test-stages/:stageId/cases` | `admin` / `orchestrator` | Body：`{ case_key, title, feature_tags?, priority? (0..3), enabled?, smoke?: boolean, case_order?, depends_on?, required_capabilities?, instructions?, expected_criteria?: { passed?, warning?, failed? }, checkpoints?: TestCheckpoint[], lease_minutes? (1..240\|null) }`。校验依赖 DAG（`400 INVALID_DEPENDENCY`）、检查点键唯一性与 `when` 语法（`422`），重名返 `409 TEST_CASE_EXISTS`。返回 `201 TestCaseDTO`。 |
| 更新 / 删除测试用例 | `PATCH /api/test-cases/:caseId`、`DELETE /api/test-cases/:caseId` | `admin` / `orchestrator` | 更新后自动校验依赖图、检查点唯一性与 `when` 合法性；删除返回 `{ deleted: true, id }`。 |

#### B. Test Run 创建、状态查询、领单调度、多轮重测与版本谱系（10 个端点）

| 能力 | 方法与路径 | 允许角色 | 请求参数 / Body 与返回值 |
| :--- | :--- | :--- | :--- |
| 列出项目 Test Run | `GET /api/projects/:id/test-runs?suite_id=...&status=...&limit=...` | `admin` / `orchestrator` / `member`（`worker` `403`） | `suite_id` 支持 UUID 或 `suite_key`；`status` 为 5 态之一；`limit` `1..200`（默认 `50`）。返回 `200 { runs: TestRunDTO[] }`（含 `variant_key`/`spec_ref`/`scope` 与 `counts`）。 |
| 创建 Test Run（派生并冻结快照） | `POST /api/projects/:id/test-runs` | `admin` / `orchestrator` | Body：`{ suite_id (UUID 或 suite_key), artifact: { version, build_number?, channel?, installer_url?, sha256?, commits? }, round?, parent_run_id?, rerun_mode?, variant_key?, spec_ref?, scope?: "full"\|"delta_plus_smoke", note? }`。执行 Base+Variant Derive 并冻结确定值检查点快照，分配 `TR-<KEY_PREFIX>-<SEQ>`，返回 `201 TestRunStatusResponse`。 |
| 查询单轮实时状态（双路由别名） | `GET /api/test-runs/:testTaskId`、`GET /api/test-runs/:testTaskId/status` | `admin` / `orchestrator` / `member` / **`worker`** | `:testTaskId` 支持 `TR-<PREFIX>-<SEQ>`（大小写不敏感）或 Run UUID。返回 `200 TestRunStatusResponse`（含 `checkpoint_stats`、`failed_checkpoints[]`、`warning_checkpoints[]`、`waiting_human_executions[]`）。 |
| 原子领取下一条可执行用例 | `POST /api/test-runs/:testTaskId/claim` | `admin` / `orchestrator` / **`worker`**（`member` `403`） | Body：`{ agent_name, host, capabilities?: string[], lease_minutes?: 1..240 }`。返回 `200 ClaimTestCaseResponse`（`status`: `assigned` \| `wait_dependencies` \| `pipeline_blocked` \| `run_completed`）。 |
| 批量回收本轮过期租约 | `POST /api/test-runs/:testTaskId/recover-stale` | `admin` / `orchestrator` | Body：`{ action?: "requeue"\|"fail", force?: boolean, reason }`。严格跳过 `waiting_for_human`，返回 `200 { recovered: TestExecutionDTO[], run: TestRunDTO \| null }`。 |
| 发起 Round N+1 重测（按父 Run 路由） | `POST /api/test-runs/:testTaskId/rerun` | `admin` / `orchestrator` | Body（可选）：`{ rerun_mode?: "full"\|"from_failed", round?, variant_key?, spec_ref?, scope?: "full"\|"delta_plus_smoke", note?, artifact?, version?, build_number?, channel?, installer_url?, sha256?, commits? }`。自动继承 `suite_id`、`root_run_id`、`variant_key`、`spec_ref` 与 `scope`、`round = parent.round + 1`，返回 `201 TestRunStatusResponse`。 |
| 发起 Round N+1 重测（按项目路由） | `POST /api/projects/:id/test-runs/rerun` | `admin` / `orchestrator` | Body 同上且必填 `parent_run_id`（支持 UUID 或 `TR-KEY`；跨项目返 `403 PROJECT_SCOPE_DENIED`）。返回 `201 TestRunStatusResponse`。 |
| 查询版本 / 根轮次测试谱系 | `GET /api/projects/:id/test-runs/lineage?root_run_id=...&version=...&suite_id=...` | `admin` / `orchestrator` / `member`（`worker` `403`） | `root_run_id`（支持任意轮次 `TR-KEY` 或 UUID）与 `version` 至少传一个（否则返 `400 VALIDATION_ERROR`）。返回 `200 TestRunLineageResponse`。 |
| 按单轮 ID 反查所属完整谱系 | `GET /api/test-runs/:testTaskId/lineage` | `admin` / `orchestrator` / `member`（`worker` `403`） | 自动解析 `:testTaskId` 对应的 `root_run_id` 并返回 `200 TestRunLineageResponse`。 |
| 删除已运行/历史测试单（安全级联） | `DELETE /api/test-runs/:testTaskId` | **`admin` ONLY**（`orchestrator` / `member` / `worker` `403`，不存在 `404`） | 支持删除任意状态（含 `queued`/`running`/含 `waiting_for_human`）。单事务原子清理 `test_executions`/`test_run_stages`/`test_artifacts` 与物理附件，仅置空解绑研发台 `tasks` 来源外键（绝不误删修复 Ticket），自动重挂/重根剩余轮次 `parent_run_id`/`root_run_id` 保障 `get_test_run_lineage` 正常，记录 `test_run_deleted` 审计事件；返回 `200 DeleteTestRunResponse`。 |

#### C. 用例执行查询、心跳、人工挂起/恢复、结果上报、缺陷绑单与跑测证据附件（10 个端点）

| 能力 | 方法与路径 | 允许角色 | 请求参数 / Body 与返回值 |
| :--- | :--- | :--- | :--- |
| 查询单条跑测执行项详情 | `GET /api/test-executions/:executionId` | `admin` / `orchestrator` / `member` / **`worker`** | 返回 `200 { execution: TestExecutionDTO, run_status: TestRunStatus }`（含冻结 `snapshot.checkpoints[]`、`checkpoint_results[]`、`checkpoint_stats`、`paused_at`/`resumed_at`/`remaining_lease_seconds`/`human_resumed`/`manual_checkpoint_results[]`），供 Worker 轮询是否已被人类恢复或控制台钻取。 |
| 跑测执行心跳续租 | `POST /api/test-executions/:executionId/heartbeat` | `admin` / `orchestrator` / **`worker`** | Body：`{ phase_note?, extend_minutes?: 1..240 }`。返回 `200 { execution, run_status, should_abort }`（当 `run_status === "blocked"` 时 `should_abort: true`；非 `running` 返 `409 EXECUTION_NOT_RUNNING`）。 |
| 挂起执行项等待人工操作 | `POST /api/test-executions/:executionId/pause-for-human` | `admin` / `orchestrator` / **`worker`**（`member` `403`） | Body：`{ checkpoint_key?, instruction_for_human, artifact_ids?: string[] }`。将 `running` 置为 `waiting_for_human`、保存 `paused_at` 与 `remaining_lease_seconds`、冻结 `lease_expires_at = null`；返回 `200 { execution, run_status }`。 |
| 人工处理完毕恢复执行 | `POST /api/test-executions/:executionId/resume-from-human` | **`admin` / `orchestrator` ONLY**（`worker`/`member` `403`） | Body（可选）：`{ human_response_note?, manual_checkpoint_results?: TestCheckpointResultDTO[] }`。将 `waiting_for_human` 恢复为 `running`（`human_resumed: true`）并按 `now + max(remaining_lease_seconds, 600)s` 恢复租约；返回 `200 { execution, run_status, restored_lease_seconds }`。 |
| 上报单条用例跑测结果 | `POST /api/test-executions/:executionId/report` | `admin` / `orchestrator` / **`worker`** | Body：`{ result: "passed"\|"warning"\|"failed", summary, error_detail?, metrics?, artifact_ids?: string[], checkpoint_results?: TestCheckpointResultDTO[] }`。触发 422 防漏测/防敷衍/防假通过门禁并自动合并 `manual_checkpoint_results[]`；返回 `200 { execution, run, blocked }`。 |
| 回收单条跑测执行租约 | `POST /api/test-executions/:executionId/recover` | `admin` / `orchestrator` | Body：`{ action?: "requeue"\|"fail", force?: boolean, reason }`。若执行项处于 `waiting_for_human` 返回 **`409 EXECUTION_WAITING_FOR_HUMAN`**；未过期且 `force !== true` 返 `409 LEASE_NOT_EXPIRED`。 |
| 手动关联既有修复 Ticket | `POST /api/test-executions/:executionId/link-task` | `admin` / `orchestrator` | Body：`{ task_key, note? }`。双向写入 `test_executions.linked_task_keys` 并按需回填 `tasks.source_test_*`；幂等返回 `200 { execution, task_key, linked_task_keys, already_linked }`（非 `failed` 返 `409 EXECUTION_NOT_FAILED`，已取消任务返 `409 TASK_CANCELED`，跨项目任务返 `400 TASK_PROJECT_MISMATCH`）。 |
| 上传跑测证据附件 | `POST /api/test-executions/:executionId/artifacts` | `admin` / `orchestrator` / **`worker`** | 支持 `multipart/form-data`（`file` + 可选 `kind`、`filename`）或 `application/json`（`{ filename, mime_type?, kind?, content_base64 }`）。`kind`：`screenshot\|storyboard\|video\|log\|report_json\|other`；单文件上限 **25MB**（`413 ARTIFACT_TOO_LARGE`）；仅允许图片（`.png/.jpg/.jpeg/.webp/.gif/.bmp`）、视频（`.mp4/.webm/.mov/.mkv`）与文本/日志/报告（`.log/.txt/.md/.json/.csv/.xml/.yaml/.yml/.har/.crash/.ips/.trace/.html`），其余返 `415 UNSUPPORTED_ARTIFACT_TYPE`；`pending`/`skipped`/`inherited` 禁止挂载（`409 EXECUTION_NOT_ATTACHABLE`）；文本类自动敏感扫描（`422`）。返回 `201 { artifact: TestArtifactDTO }`。 |
| 流式分页读取跑测文本/日志证据 | `GET /api/test-artifacts/:id/content?page=1&page_size=200&tail=true&q=...` | `admin` / `orchestrator` / `member` / **`worker`** | 校验 `project_ids`（越权 `403 PROJECT_SCOPE_DENIED`）；支持 `page`（1-based）、`page_size`（默认 `200`，最大自动裁剪 `1000`）、`tail=true\|1`、`q`（≤500 字符关键词过滤并保留原始 `line_number`）；对非文本或二进制附件返回 `415 UNSUPPORTED_ARTIFACT_CONTENT_TYPE`。返回 `200 ArtifactContentResponse`。 |
| 下载跑测证据附件 | `GET /api/test-artifacts/:id` | `admin` / `orchestrator` / `member` / **`worker`** | 校验所属项目 `project_ids`（越权 `403 PROJECT_SCOPE_DENIED`）。图片与视频返回 `Content-Disposition: inline`，文本/日志返回 `attachment`（所有文本强制以纯文本/JSON MIME 返回，杜绝主动 HTML 执行），附带 `X-Content-Type-Options: nosniff` 与 `X-Content-SHA256`。 |

### 2.4 AI-First 分层速查知识库协议、4 层预算分工、RBAC 矩阵与脱敏示例（APM-25 / APM-27）

#### A. 4 层知识预算分工与 0-Token 两跳速查协议

`get_task_knowledge_pack`（MCP）与 `GET /api/tasks/:key/knowledge-pack` / `GET /api/projects/:id/knowledge/pack`（REST）仅检索 `status = "active"` 条目，总字符预算默认 **`max_chars = 8000`**（服务端自动 clamp 至 **`1000..16000`**），严格按 4 层切分并永不向主上下文倒灌长历史正文：

| 层级 | 预算配额 | 纳入范围与排序规则 | 结转 / 截断行为 |
| :--- | :--- | :--- | :--- |
| **L0 红线层** (`l0_redlines`) | **20%** | 合并 `projects.redlines_json` 与 `kind="redline"` 条目（归一化去重，返回 `deduplicated_project_redlines_count`），按 `priority ASC` 优先纳入 | 未用预算自动结转给 **L2**；超限时按条目截断并记入 `truncated_slugs` / `omitted_slugs` |
| **L1 拓扑核心层** (`l1_topology`) | **30%** | `kind="topology"` 或 `applies_to.repos` 命中任务 `target_repos` 的核心条目（架构地形、依赖顺序、构建与运行边界） | 未用预算自动结转给 **L2**；空 `target_repos` 时切换 `fallback_mode: "global_relevance_fallback"` |
| **L2 任务相关层** (`l2_relevant`) | **35% + L0/L1 结转** | `pitfall` / `decision` / `playbook` / 其余条目，按中英文混合词元 + CJK bigram 相关度与 `priority` 评分排序 | `budget.l2` 明确区分 `base_allocated`、`rollover`、`effective_allocated` 与 `used` |
| **L3 目录索引层** (`l3_index`) | **15%** | 其余未展开条目的轻量索引卡（仅含 `slug`/`title`/`kind`/`priority`/`one_liner`/`tags`/`applies_to`/`version`/`content_chars`） | **绝不返回正文**；超出 L3 预算的条目集中列出 `omitted_count`、`omitted_slugs[]` 与人类可读 `truncation_summary` |

**标准化 0-Token 两跳速查 + 提案回流工作流**：
1. **Hop 1（领单开工先调 1 次）**：调用 `get_task_knowledge_pack(task_key="<KEY>", max_chars=8000)` 一次拿齐 L0 红线 + L1 目标仓拓扑 + L2 相关避坑/手册 + L3 索引目录；无任务单时传 `project_id` + `query`/`target_repos`/`modules`。
2. **Hop 2（按需精准展开）**：若 `l3_index`、`omitted_slugs`、`truncated_slugs` 中存在强相关条目，或需按词检索，先调用 `get_project_context(project_id, query="...", include_content=false)` 查轻量卡片（`>=3` 码点词走双引号安全转义 FTS5 `trigram`，`1-2` 字符短词走参数化 `LIKE ESCAPE '\'`），再按精确 `slugs` 调用 `get_project_context(project_id, slugs=["<slug>"], include_content=true)` 读取完整正文（修订历史查 `GET /api/projects/:id/knowledge/:slug/revisions`）。
3. **排查踩坑提案隔离回流**：Worker 发现跨仓高价值踩坑/决策/手册时，调用 `propose_knowledge_entry` 写入独立 `knowledge_proposals` 表（绝不污染 `active` 知识库；全字段经过 `assertNoSecrets` `422` + `redactBody` 自动脱敏；同 `(project_id, target_slug)` 同人幂等覆盖返回 `200 overwritten: true`，与 `active` 同 `content_sha256` 返 `409 NO_EFFECTIVE_CHANGE`，异人待审冲突返 `409 DUPLICATE_PENDING_PROPOSAL`，项目待审上限 `<= 50` 返 `409 PROJECT_PROPOSAL_LIMIT_EXCEEDED`，单 Run 上限 `<= 5` 返 `409 RUN_PROPOSAL_LIMIT_EXCEEDED`）。
4. **治理审核与单事务原子入库**：`admin` / `orchestrator` 调用 `review_knowledge_candidate(proposal_id, decision="approve"|"reject", review_note?)`；`approve` 在 SQLite `BEGIN IMMEDIATE` 单事务内原子更新 `project_contexts`、写入 `project_context_revisions` 快照并同步 `project_contexts_fts`。

#### B. 知识库 RBAC 权限矩阵

| 操作类别 | MCP 工具 / REST 端点 | `admin` | `orchestrator` | `worker` | `member`（Web 会话） | 越权项目（不在 `project_ids`） |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **混合搜索、正文读取、速查包与修订历史** | `get_project_context`, `get_task_knowledge_pack`, `GET /contexts`, `GET /knowledge/pack`, `GET /tasks/:key/knowledge-pack`, `GET /knowledge/:slug/revisions` | 允许 | 允许 | 允许 | 允许（仅 REST） | **`403 PROJECT_SCOPE_DENIED`** |
| **提交知识提案（隔离队列）** | `propose_knowledge_entry`, `POST /api/projects/:id/knowledge/proposals` | 允许 | 允许 | **允许**（受配额/防重约束） | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |
| **查看与撤回待审提案** | `GET /proposals`, `GET /proposals/:proposalId`, `POST /proposals/:proposalId/withdraw` | 全量 | 全量 | **仅限本人提案**（他人返 `403`） | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |
| **审核提案与直接维护知识库** | `review_knowledge_candidate`, `upsert_project_context`, `POST .../review`, `PUT/DELETE /contexts/:slug` | 允许 | 允许 | **`403 FORBIDDEN`** | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |

#### C. 知识库脱敏 `curl` 与 MCP JSON-RPC 调用示例

```bash
export AGENT_PM_URL="http://127.0.0.1:3200"
export AGENT_PM_WORKER_TOKEN="<WORKER_TOKEN>"
export AGENT_PM_ORCH_TOKEN="<ORCHESTRATOR_TOKEN>"

# 1. Hop 1：Worker 领单后先调 1 次 get_task_knowledge_pack（默认 8000 字符分层预算）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 31,
    "method": "tools/call",
    "params": {
      "name": "get_task_knowledge_pack",
      "arguments": {
        "task_key": "<TASK_KEY>",
        "max_chars": 8000
      }
    }
  }'

# 2a. Hop 2（首跳轻量检索）：get_project_context(include_content=false) 支持 FTS5 trigram + 1-2 字中文短词
curl -fsS "${AGENT_PM_URL}/api/projects/<PROJECT_ID>/contexts?query=FTS5%20%E9%9A%94%E7%A6%BB&kind=pitfall&include_content=false&limit=10" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}"

# 2b. Hop 2（按精确 slug 展开全文）与查看修订历史
curl -fsS "${AGENT_PM_URL}/api/projects/<PROJECT_ID>/contexts?slugs=fts5-trigram-escaping&include_content=true" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}"
curl -fsS "${AGENT_PM_URL}/api/projects/<PROJECT_ID>/knowledge/fts5-trigram-escaping/revisions" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}"

# 3. Worker 提交踩坑提案至隔离队列（MCP JSON-RPC: propose_knowledge_entry）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 32,
    "method": "tools/call",
    "params": {
      "name": "propose_knowledge_entry",
      "arguments": {
        "project_id": "<PROJECT_ID>",
        "action": "create",
        "target_slug": "fts5-trigram-escaping",
        "title": "FTS5 trigram 特殊字符双引号转义规范",
        "kind": "pitfall",
        "priority": 1,
        "one_liner": "FTS5 trigram 检索词含连字符/冒号时须用双引号包裹并转义内部引号",
        "content": "对 >=3 码点的检索词使用双引号短语包裹，避免 - / : / OR 触发 FTS5 语法错误。",
        "applies_to": { "repos": ["agent-pm"], "modules": ["packages/server/src/knowledge.ts"] },
        "source_task_keys": ["APM-25"],
        "rationale": "实测发现未转义连字符会抛出 SQLite FTS5 syntax error"
      }
    }
  }'

# 4. Orchestrator / Admin 审核通过（MCP JSON-RPC: review_knowledge_candidate；Worker 调用返回 403）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_ORCH_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 33,
    "method": "tools/call",
    "params": {
      "name": "review_knowledge_candidate",
      "arguments": {
        "proposal_id": "<PROPOSAL_ID>",
        "decision": "approve",
        "review_note": "已复核实测结论，批准合入项目 L2 知识库"
      }
    }
  }'
```

---

## 3. 问题收件箱 7 态审核状态机与 AI 分拣协同流程

### 3.1 7 态枚举与流转规则（`SubmissionStatusSchema`）

| 状态值 | 含义 | 可否通过 `review_submission` 设置 | 关键约束 |
| :--- | :--- | :--- | :--- |
| `pending_review` | 待审核（新建默认态） | 可以 | 仅此状态下允许原提交人编辑、增删附件或撤回；计入 `pending_submissions_count`。 |
| `in_review` | 审核中（防并发占坑锁） | 可以 | 若当前已是 `in_review`，再次请求置 `in_review` 返回 **`409 SUBMISSION_ALREADY_IN_REVIEW`**。 |
| `approved` | 已采纳并转入正式 Ticket | 可以 | 推荐附带 `linked_task_keys: ["KEY-1", ...]` 与 `review_note`。 |
| `rejected` | 已驳回 | 可以 | **`review_note` 必填非空**，否则返回 **`400 VALIDATION_ERROR`**。 |
| `already_resolved` | 问题已解决 | 可以 | 可附带 `linked_task_keys` 与 `review_note`。 |
| `duplicate` | 重复提交 | 可以 | 推荐附带 `duplicate_of_task_key` 和/或 `duplicate_of_submission_id`。 |
| `withdrawn` | 提交人自行撤回（不可逆终态） | **禁止**（仅提交人 `withdraw`） | 一旦撤回，任何审核调用均返回 **`409 SUBMISSION_WITHDRAWN`**。 |

### 3.2 AI 分拣 5 步闭环与脱敏调用示例

1. **感知积压**：`get_project_snapshot(project_id)` 检查 `pending_submissions_count > 0`；
2. **拉取列表与附件**：`list_submissions(project_id)` → `get_submission_detail(submission_id)` → 按需 `GET <AGENT_PM_URL><download_url>` 读取日志/截图；
3. **占锁与查重**：`review_submission(submission_id, status="in_review")`（遇 `409` 跳过） → 检索已有任务查重并拆解 `acceptance_criteria`；
4. **建单透传提交人**：`create_task(..., source_submission_id="<SUBMISSION_ID>")`；
5. **回写结论**：`review_submission(submission_id, status="approved"|"rejected"|"duplicate"|"already_resolved", ...)`。

```bash
export AGENT_PM_URL="http://127.0.0.1:3200"
export AGENT_PM_TOKEN="<ORCHESTRATOR_TOKEN>"

# 占锁 -> 建正式单透传原始提交人 -> 回写 approved
curl -fsS -X POST "${AGENT_PM_URL}/api/submissions/<SUBMISSION_ID>/review" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" -H "Content-Type: application/json" \
  -d '{"status":"in_review","reviewer_name":"triage-agent"}'

curl -fsS -X POST "${AGENT_PM_URL}/api/projects/<PROJECT_ID>/tasks" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" -H "Content-Type: application/json" \
  -d '{"title":"修复播放页切后台黑屏问题","type":"bug","priority":1,"source_submission_id":"<SUBMISSION_ID>","acceptance_criteria":[{"id":"AC-1","text":"切后台 5 秒返回后画面正常恢复"}]}'

curl -fsS -X POST "${AGENT_PM_URL}/api/submissions/<SUBMISSION_ID>/review" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" -H "Content-Type: application/json" \
  -d '{"status":"approved","review_note":"已拆解入库正式任务","linked_task_keys":["<TASK_KEY>"],"reviewer_name":"triage-agent"}'
```

---

## 4. Test Hub 核心策略、状态机流转与 RBAC 权限矩阵

### 4.1 4 条已拍板核心业务规则

1. **规则 1 — 串行阶段失败立即阻断（`mode: "serial"` → `failure_policy: "block_immediately"`）**：
   - 串行阶段仅允许 `block_immediately`（传其他策略返 `400 INVALID_FAILURE_POLICY`）；
   - 同一时刻最多只有 **1 条**用例处于 `running`（其他并发领单 Worker 会收到 `status: "wait_dependencies", reason: "serial_in_progress"`），当前用例上报 `passed` 或 `warning` 后才解锁下一条；
   - 一旦任意一条用例变为 `failed`（主动上报或租约超 3 次尝试被回收为 `failed`），整轮 Test Run **立即流转至 `blocked`**（`release_qualified = false`），本阶段剩余用例与所有下游阶段未执行用例全部自动置为 `skipped`（`skip_reason: "pipeline_blocked"`），严禁继续派发。
2. **规则 2 — 并行阶段默认跑完本阶段再阻断（`mode: "parallel"` → 默认 `finish_stage_then_block`，可选 `fail_fast`）**：
   - 并行阶段支持多 VM / 多 Agent 按 `priority ASC → case_order ASC → case_key ASC` 并发领取无依赖冲突且能力（`required_capabilities`）匹配的用例；若某前置依赖用例已 `failed`/`skipped`，依赖它的待执行用例自动置为 `skipped`（`skip_reason: "dependency_failed:<case_key>"`）；
   - **默认 `finish_stage_then_block`**：首个 `failed` 出现时，阶段状态变为 `converging_to_block`（`TestRunStatusResponse.pending_block` 暴露已失败用例与本阶段剩余待收敛数 `remaining_in_stage`），**同阶段其他无依赖冲突的待测/在测用例继续正常领单与执行**；待本阶段全部非终态用例收敛完毕后，一次性汇总本阶段所有失败点将 Run 置为 `blocked` 并跳过下游阶段，便于主控单轮集中建单与合并同根因缺陷；
   - **可选 `fail_fast`**：首个 `failed` 出现时立即将 Run 置为 `blocked` 并跳过所有 `pending` 用例；同阶段仍在运行中的其他 Worker 下次调用 `heartbeat_test_execution` 时会收到 `should_abort: true`（若其迟到上报了同阶段 `failed`，服务端仍会将该失败追加归并到 `blocked_detail.failed_cases`）。
3. **规则 3 — `warning` 不阻断流水线且发版前集中高亮（`passed_with_warnings` + `warnings_summary`）**：
   - 用例上报 `result: "warning"` 视为成功满足依赖（`isSuccessExec = true`），绝不触发阻断；
   - 当全流水线所有用例执行完毕且 `failed === 0` 时：若 `warning === 0`，Run 终态为 `passed`；若 `warning >= 1`（含 `from_failed` 模式下继承的 `warning`），Run 终态为 **`passed_with_warnings`**；
   - `passed` 与 `passed_with_warnings` 均自动设置 **`release_qualified = true`**，同时所有告警项写入 `run.warnings_summary`（含 `execution_id`、`stage_key`、`stage_name`、`case_key`、`title`、`summary`、`inherited`），在 Web 控制台发版大盘与 `get_test_run_lineage` 中醒目高亮供人工发版前最终复核。
4. **规则 4 — 多轮重测默认全量回归（`full`），支持从失败阶段续跑（`from_failed`）**：
   - 调用 `rerun_test_run`（或传入 `parent_run_id` 的 `create_test_run`）时，新轮次自动继承 `root_run_id` 并将 `round` 自增为 `parent.round + 1`；
   - **默认 `rerun_mode: "full"`**：冻结最新启用模板并全量重新排队所有阶段与用例（推荐用于最终封板发版门禁）；
   - **可选 `rerun_mode: "from_failed"`**：仅当父 Run 处于 `blocked` 时允许（父 Run 非 `blocked` 返 **`409 PARENT_NOT_BLOCKED`**，无父 Run 返 **`400 PARENT_RUN_REQUIRED`**）。服务端将父 Run 阻断阶段**之前**所有已全部通过（`passed` / `warning`）的阶段以 **`inherited: true` 只读快照**原样继承到新轮次（无需也不可重新认领或挂载附件），并从父 Run 失败的那个阶段起重新排队全量执行。

### 4.2 原子检查点（`checkpoints[]`）、`variants[]` 与 Base+Variant Derive 派生引擎

#### A. 原子检查点（`test_cases.checkpoints[]`）与 0-Checkpoint 向后兼容

每条测试用例可选声明最多 200 条原子检查点 `checkpoints[]`（同用例内 `checkpoint_key` 必须唯一，重复返 `422 DUPLICATE_CHECKPOINT_KEY`），同时 `test_stages.smoke`（默认 `false`）与 `test_cases.smoke`（默认 `false`）用于标记冒烟范围：

| 字段 | 类型与默认值 | 说明 |
| :--- | :--- | :--- |
| `checkpoint_key` | `TestKey`（必填，`^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$`） | 检查点稳定唯一键（同用例内不可重复）。 |
| `title` | `string`（1..200，必填） | 检查点简明标题，支持 `{{params.*}}` 模板占位符。 |
| `precondition` | `string`（≤5000，默认 `""`） | 前置条件，支持 `{{params.*}}`。 |
| `action` | `string`（≤10000，默认 `""`） | 执行步骤/检测命令，支持 `{{params.*}}`。 |
| `expected` | `string`（1..2000，必填） | 明确可判定的期望标准，支持 `{{params.*}}`。 |
| `when` | `string?`（≤500，可选） | **零 `eval` 安全条件表达式**：仅允许 `params.<key>`、字面量（字符串/数字/布尔/`null`）、括号 `()`、比较符（`==`/`===`/`!=`/`!==`/`>`/`>=`/`<`/`<=`）与逻辑符（`&&`/`||`/`!`）；禁止任意函数调用与原型链键（`__proto__`/`constructor`/`prototype`），非法语法返 **`422 INVALID_WHEN_EXPRESSION`**。求值为 `false` 时自动标记 `applicable: false`、`derivation_source: "not_applicable_by_variant"`。 |
| `verify_type` | `enum`（默认 `other`） | `registry \| file \| service \| process \| ui_state \| popup \| ui_geometry \| telemetry \| network \| command \| manual \| other`。 |
| `execution_mode` | `enum`（默认 `automated`） | `automated`（自动化检查点，若 `required: true` 上报时**必须覆盖**）或 `manual_signoff`（人工确认检查点，**不死锁**自动化上报流程；人类通过 `resume_test_execution_from_human.manual_checkpoint_results[]` 提交后自动合并）。 |
| `required` | `boolean`（默认 `true`） | 必填项；`required: true` 且 `execution_mode: "automated"` 的适用检查点不可漏报，且上报为 `failed`/`skipped` 时顶层 `result` 必须为 `failed`。 |
| `evidence_required` | `boolean`（默认 `false`） | 设为 `true` 时，只要检查点状态非 `skipped`，`checkpoint_results[].artifact_ids` 至少绑定 1 个归属本执行项的有效证据 ID，否则返 `422 CHECKPOINT_EVIDENCE_REQUIRED`。 |
| `smoke` | `boolean`（默认 `false`） | 标记为核心冒烟检查点；在 `scope: "delta_plus_smoke"` 下始终保留。 |

- **100% 向后兼容传统 0-checkpoint 用例**：若用例冻结后的适用检查点数量为 `0`，`report_test_result` 允许省略 `checkpoint_results`（维持原有 `result + summary + artifact_ids` 行为）；若此时误传非空 `checkpoint_results`，返 `422 CHECKPOINT_INVALID_KEY`。

#### B. 套件变体（`test_suites.variants[]`）与多层继承

每个 Suite 可配置最多 100 个 `variants[]`：

| 字段 | 类型与默认值 | 说明 |
| :--- | :--- | :--- |
| `variant_key` | `TestKey`（必填，套件内唯一） | 变体标识（如 `default`、`promo-base`、`ch-1008`）；重名返 `422 DUPLICATE_VARIANT_KEY`。未指定 `variant_key` 发起预览或测试时，若套件定义了 `default` 变体则自动选用。 |
| `name` / `description` | `string`（`name` 1..160 必填） | 变体名称与说明。 |
| `extends` | `TestKey?`（可选） | 父变体 `variant_key`，支持**任意多层继承**（如 `default -> promo-base -> ch-1008`）；父节点缺失返 **`422 VARIANT_PARENT_NOT_FOUND`**，存在循环继承返 **`422 VARIANT_INHERITANCE_CYCLE`**。 |
| `test_scope_default` | `full \| delta_plus_smoke`（默认 `full`） | 该变体的默认测试裁剪范围（可在 `preview_derived_suite` / `create_test_run` / `rerun_test_run` 显式传 `scope` 覆写）。 |
| `params` | `Record<ParamKey, string \| number \| boolean>`（默认 `{}`） | 参数键值对，沿继承链从根到子依次浅合并（子变体覆盖父变体同名键）。 |
| `overrides` | `TestVariantOverride[]`（≤300，默认 `[]`） | 沿继承链按顺序应用的 3 类差量操作：<br>• `op: "override"`：覆写已有用例（省略 `checkpoint_key`）或指定检查点（传 `checkpoint_key`）的字段（支持平铺字段或 `patch: {...}`）；<br>• `op: "disable"`：将指定用例或检查点置为 `applicable: false`、`derivation_source: "not_applicable_by_variant"`，**必须填写 `reason`**；<br>• `op: "add"`：向已有 `case_key` 追加新检查点（传 `checkpoint` 或平铺字段），或向 `stage_key` 追加变体专属新用例（传 `case`，目标阶段不存在时可附带 `stage_name`/`stage_order`/`stage_mode`/`stage_failure_policy` 自动创建阶段）。引用不存在用例/检查点返 `422 INVALID_VARIANT_OVERRIDE`。 |

#### C. Derive & Freeze 引擎：`full` vs `delta_plus_smoke` 精准裁剪规则

调用 `preview_derived_suite`（只读预览）或 `create_test_run` / `rerun_test_run`（派生并冻结快照）时，引擎按严格 5 步执行：
1. **继承链与参数合并**：解析 `inheritance_chain`（根 → 子），合并 `effective_params`；同时对比基线参数计算 `changed_params`（多层链以根祖先 `chain[0]` 为基线；独立子变体以 `default` 为基线；`default` 自身 `changed_params = []`）。
2. **应用 `overrides`**：按根 → 子顺序应用 `add` / `override` / `disable`，并记录差量变体触及标记（`delta_touched`）。
3. **评估 `when` 与严格渲染 `{{params.*}}`**：
   - 先评估每个检查点的 `when`；求值 `false` 则置 `applicable: false`、`derivation_source: "not_applicable_by_variant"`（非适用项即使引用未定义参数也不会阻断）；
   - 对所有 **`applicable === true`** 的用例 `instructions` 与检查点 `title` / `precondition` / `action` / `expected` 严格渲染 `{{params.<key>}}`；若任意占位符缺失或格式非法，**立即抛出 `422 UNRESOLVED_TEMPLATE_PARAM`**（绝不把未替换的 `{{params.*}}` 模板漏给跑测 Worker！）；
   - 若某用例原本有检查点，但派生后所有检查点均 `applicable === false`，则整条用例自动置为 `applicable: false`。
4. **按 `scope` 裁剪（`full` vs `delta_plus_smoke`）**：
   - **`scope: "full"`**：保留全部含用例阶段及全部适用检查点（同时在预览与冻结快照中保留 `not_applicable_by_variant` 标注以供审计展示）。
   - **`scope: "delta_plus_smoke"`**（多渠道快速回归利器）：对每条适用用例的每个适用检查点，**仅当命中以下 3 类规则之一时保留**（并在 `matched_by[]` 中注明命中原因）：
     1. **`smoke`**：检查点自身 `cp.smoke === true`、所属用例 `case.smoke === true` 或所属阶段 `stage.smoke === true`；
     2. **`override`**：被差量变体 `override` / `add` 触及；
     3. **`param_delta:<key>`**：检查点文本或 `when` 表达式引用了本次变体发生变化的 `changed_params` 之一。
     - （传统 0-checkpoint 用例同样按 `smoke`、`override` 或 `instructions` 引用 `changed_params` 判定。）
     - 裁剪后没有任何保留用例的整个阶段会被精准移除，其 `stage_key` 记录到 `pruned_stage_keys[]`。
5. **冻结快照交付**：`create_test_run` 将派生结果过滤出 `applicable === true` 的用例冻结进 `test_executions.snapshot_json`（无适用用例返 `422 TEST_SUITE_EMPTY`）。此后 `claim_next_test_case` 返回给跑测 Worker 的 `execution.snapshot.checkpoints[]` 全是 100% 确定值，不受后续模板修改影响。

---

### 4.3 422 防漏测 / 防敷衍 / 防假通过硬门禁（Anti-Skip Hard Gate）

当跑测执行项存在 `applicable === true` 的冻结检查点时，服务端在 `report_test_result` 内强制执行 4 级校验，任何违规均直接返回 **HTTP `422`** 拒收（不推进执行状态，Worker 必须补齐真实核验后重交）：

| 校验顺序 | 错误码 (`error`) | 触发条件与防作弊细则 |
| :--- | :--- | :--- |
| 1 | `CHECKPOINT_INVALID_KEY` | `checkpoint_results[]` 含重复 `checkpoint_key`、未知键，或误报了 `not_applicable_by_variant`（`applicable: false`）的检查点；或 0-checkpoint 用例误传非空 `checkpoint_results`。 |
| 2 | `CHECKPOINT_OBSERVED_INSUFFICIENT` / `WARNING_REASON_INSUFFICIENT` | 非 `skipped` 项的 `observed`（或 `warning` 项的 `skip_reason` / `observed`）去除首尾空白后长度 `< 4` 字符，或命中敷衍词黑名单（`ok`/`pass`/`passed`/`done`/`skip`/`skipped`/`warning`/`通过`/`正常`/`跳过`/`无法测试` 等）；或 `skipped` 项既未填 `skip_reason` 也未填 `observed`。**APM-38 Warning 跳过通路**：受限环境无法自动化完成的检查点/用例上报 `checkpoint_results[].status = "warning"` + 明确客观 `skip_reason`（如「iOS 模拟器无微信且不能安装，跳过原生微信登录自动化」）+ 顶层 `result = "warning"` 时顺畅通过且豁免该项 `evidence_required`，不阻断流水线并收敛为 `passed_with_warnings`（`release_qualified = true`）。 |
| 3 | `CHECKPOINT_EVIDENCE_REQUIRED` | 检查点声明 `evidence_required: true` 且上报状态非 `skipped`（且非携带具体客观 `skip_reason` 的 `warning` 环境跳过），但 `checkpoint_results[].artifact_ids` 为空；或引用了不存在/不属于当前执行项的 `artifact_id`。 |
| 4 | `CHECKPOINT_COVERAGE_INCOMPLETE` | 存在 `applicable: true && required: true && execution_mode === "automated"` 的检查点既未在本次 `checkpoint_results[]` 中上报，也未在已存储的 `manual_checkpoint_results[]` 中出现。 |
| 5 | `CHECKPOINT_VERDICT_MISMATCH` | **防假通过**：① 任一 `required: true` 检查点为 `failed` 或 `skipped`，而顶层 `result !== "failed"`；② 任一检查点为 `warning`，而顶层 `result === "passed"`（此时顶层仅允许 `warning` 或 `failed`）。 |

- **`manual_signoff` 防死锁与自动合并语义**：
  - `execution_mode: "manual_signoff"` 的检查点不计入第 4 步自动化覆盖率阻断，确保纯自动化跑测不会因等待人工签核而死锁（未签核数统计在 `checkpoint_stats.pending_manual_signoff`）；
  - 当人类或主控在 `resume_test_execution_from_human` 传入 `manual_checkpoint_results[]` 后，服务端会立即按第 1~3 步校验并持久化；随后 Worker 调用 `report_test_result` 时，服务端**自动将已存储的 `manual_checkpoint_results[]` 与 Worker 提交的 `checkpoint_results[]` 合并**（同键以 Worker 显式提交为准），统一参与第 5 步结论一致性校验并按冻结顺序落库。
- **其他 422 校验错误码**：
  - `HUMAN_ACTION_TYPE_FORBIDDEN` / `HUMAN_VERIFICATION_FORBIDDEN`（**APM-38 准入硬门禁**：`pause_test_execution_for_human`、`import_test_suites`、`create/updateCase`、`create/updateSuite` 严禁 `device_verify`、`custom` 及任何真人主观验证/外部真机手工验测任务入队；仅允许测试主导发起的外部配合白名单 `login` / `payment` / `auth_challenge`，历史库内旧记录保持只读兼容；无法自动化项请走 `warning` 跳过上报并在 `post_test_self_check`「测后自验提醒（Warning 跳过项）」汇总）
  - `VARIANT_INHERITANCE_CYCLE`（变体 `extends` 成环）
  - `VARIANT_PARENT_NOT_FOUND`（变体 `extends` 指向不存在的父变体）
  - `UNRESOLVED_TEMPLATE_PARAM`（适用检查点/指引存在未解析或畸形的 `{{params.*}}`）
  - `DUPLICATE_CHECKPOINT_KEY` / `DUPLICATE_VARIANT_KEY` / `INVALID_WHEN_EXPRESSION` / `INVALID_VARIANT_OVERRIDE`
  - `SECRET_LEAK_DETECTED`（命中真实 `apm_*` 令牌、API Key、私钥、密码连接串等）

---

### 4.4 人工配合挂起（`waiting_for_human`）准入硬门禁与租约倒计时暂停协议（APM-38）

**准入红线（422 硬门禁）**：仅当“测试程序在受控环境主动发起实时入口（如二维码）+ 人类只做外部授权/支付配合（白名单：`login` / `payment` / `auth_challenge`）+ 测试执行器后续自动采集日志与真值校验”同时满足时，才允许调用 `pause_test_execution_for_human` 进入《待人工配合》队列。**严禁**以 `device_verify` / `custom` 或其他名义将“真人主观验证 / 外部真机装包手工验测”推入队列（服务端直接返回 `422 HUMAN_ACTION_TYPE_FORBIDDEN` / `HUMAN_VERIFICATION_FORBIDDEN`）；无法自动化完成的测试项应直接调用 `report_test_result` 上报 `warning` + 客观 `skip_reason` 跳过，并在测试单详情/报告的 `post_test_self_check`（「测后自验提醒（Warning 跳过项）」）中汇总。

当合规的外部授权/支付配合触发时，严禁让 Worker 死等直至租约超时被错误回收，必须使用**挂起 → 冻结倒计时 → 人工配合 → 恢复续期 → 自动采日志验真**协议：

#### A. 执行项状态流转图与人工协同时序图

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> running: claim_next_test_case (分配 lease_expires_at)
    running --> waiting_for_human: pause_test_execution_for_human\n(worker / orchestrator / admin)\n保存 paused_at & remaining_lease_seconds\nlease_expires_at = null (冻结倒计时)
    waiting_for_human --> running: resume_test_execution_from_human\n(admin / orchestrator ONLY)\nhuman_resumed = true\nlease_expires_at = now + max(remaining, 600s)
    running --> pending: 租约过期回收且 attempt < 3\n(waiting_for_human 严格跳过!)
    running --> passed: report_test_result (422 门禁通过)
    running --> warning: report_test_result (422 门禁通过)
    running --> failed: report_test_result 或回收 fail/attempt>=3
    pending --> skipped: pipeline_blocked / dependency_failed
```

```mermaid
sequenceDiagram
    participant W as Test Runner Worker (agent-pm-worker)
    participant S as agent-pm Server
    participant O as Orchestrator (agent-pm-orchestrator)
    participant H as 老板 / 人类测试员

    W->>S: 1. upload_test_artifact (上传扫码二维码截图 qr.png)
    S-->>W: artifact.id
    W->>S: 2. pause_test_execution_for_human(exec_id, cp_key, instruction, [artifact.id])
    Note over S: status = waiting_for_human<br/>paused_at = now<br/>remaining_lease_seconds = floor(lease - now)<br/>lease_expires_at = NULL (跳过僵死回收)
    S-->>W: { execution(status="waiting_for_human", lease_expires_at=null) }

    Note over S: Sweeper / recover_stale_test_execution<br/>严格跳过 waiting_for_human (定向回收返 409)

    O->>S: 3. get_project_snapshot (30s 巡检)
    S-->>O: waiting_human_executions: [{ test_task_id, execution_id, checkpoint_key, instruction_for_human, artifact_urls, ... }]
    O->>H: 4. 第一时间推送二维码与指引呼叫介入
    H-->>O: 5. 真机扫码支付完成，回复订单号与结果
    O->>S: 6. resume_test_execution_from_human(exec_id, human_response_note, manual_checkpoint_results)
    Note over S: status = running, human_resumed = true<br/>lease_expires_at = now + max(remaining, 600s)<br/>持久化 manual_checkpoint_results[]
    S-->>O: { execution(status="running"), restored_lease_seconds >= 600 }

    W->>S: 7. GET /api/test-executions/:id 或 get_test_run_status 检测到 status="running" & human_resumed=true
    W->>S: 8. 完成剩余自动化检查点 -> report_test_result(checkpoint_results[])
    Note over S: 自动合并 manual_checkpoint_results[] + 422 门禁校验
    S-->>W: { execution(status="passed"), run }
```

#### B. 租约计算、回收跳过与串并行阶段语义

1. **挂起时的租约冻结（`pause_test_execution_for_human`）**：
   - 允许角色：`worker` / `orchestrator` / `admin`（`member` 返回 `403`）；执行项当前必须为 `running`（否则 `409 EXECUTION_NOT_RUNNING`）；
   - `remaining_lease_seconds = max(0, floor((lease_expires_at - paused_at) / 1000))`（若原租约缺失则回退 `lease_minutes * 60`）；
   - 将 `lease_expires_at` 置为 **`null`**、`status = "waiting_for_human"`、`paused_at = now`、`human_resumed = false`。
2. **僵死租约回收严格跳过**：
   - 后台 Sweeper（`sweepExpiredExecutions`）、`claim_next_test_case` 惰性回收与批量 `recover_stale_test_execution(test_task_id=...)` 仅查询 `status = 'running'`，**严格跳过所有 `waiting_for_human`**；
   - 按单条 `execution_id` 定向调用 `recover_stale_test_execution`（即使 `force: true`）直接拒绝并返回 **`409 EXECUTION_WAITING_FOR_HUMAN`**。
3. **挂起期间的串行 vs 并行阶段调度语义**：
   - **串行阶段（`serial`）**：当前用例处于 `waiting_for_human` 时，本阶段后续用例不可认领；其他 Worker 调用 `claim_next_test_case` 返回 `status: "wait_dependencies", reason: "waiting_for_human"`；
   - **并行阶段（`parallel`）**：某用例处于 `waiting_for_human` 时，**同阶段其他无依赖冲突（不 `depends_on` 该用例）的自动化用例继续正常被并发认领与执行**；仅当同阶段没有剩余可领 `pending` 用例且仍有 `waiting_for_human` 时，阶段收敛等待（后续 Worker 收到 `reason: "waiting_for_human"`），不提前解锁下一阶段。
4. **恢复时的租约保护与 RBAC（`resume_test_execution_from_human`）**：
   - 允许角色：**仅 `admin` / `orchestrator`**（`worker` 与 `member` 均返回 **`403 FORBIDDEN`**，防止子 Agent 绕过人工擅自放行！）；
   - 必须处于 `waiting_for_human`（否则 `409 EXECUTION_NOT_WAITING_FOR_HUMAN`）；
   - `restored_lease_seconds = Math.max(remaining_lease_seconds ?? 0, 600)`（至少保障 **10 分钟 / 600 秒** 宽裕续跑窗口），更新 `lease_expires_at = now + restored_lease_seconds`、`resumed_at = now`、`last_heartbeat_at = now`、`human_resumed = true`。
5. **`waiting_human_executions[]` 推送字段说明**（同时出现在 `get_project_snapshot` 与 `get_test_run_status`）：
   - `test_task_id`、`test_run_id`、`execution_id`、`stage_key`、`stage_name`、`case_key`、`case_title`、`checkpoint_key`、`instruction_for_human`、`artifact_ids`、`artifact_urls`、`paused_at`、`remaining_lease_seconds`、`variant_key`、`spec_ref`。
6. **待人工配合单条与批量清理（APM-42）**：
   - REST：`POST /api/test-hub/human-queue/cleanup`（批量 `{ project_id?, execution_ids, mode?: 'cancel_run'|'skip_execution', reason?, dismiss_from_queue?: true }`）、`POST /api/test-hub/human-queue/:executionId/cleanup`、`DELETE /api/test-hub/human-queue/:executionId`；MCP：`cleanup_human_test_queue`（仅 `admin`/`orchestrator`，严格项目隔离与幂等）。
   - 对活跃挂起项（`awaiting_start` / `starting` / `awaiting_action` / `refresh_requested`）原子吊销 `human_stage -> revoked` 并按 `mode` 终止整轮 Test Run（默认）或跳过当前人工项（若无剩余可执行项自动收敛 Test Run 为 `canceled`，防孤儿状态），同步更新关联 `WP-*` 流程记忆池；对已吊销（`revoked`）历史项记录 `human_queue_dismissed_at/reason/by` 从队列视图移除，重复清理返回 `200`（`action="already_cleaned"`, `idempotent=true`）。

### 4.4.5 Test Hub 并发防重互斥、`idempotency_key` 幂等与 `409` 复用协作协议（APM-31）

`create_test_run` 与 `rerun_test_run`（REST 与 MCP）在 SQLite `BEGIN IMMEDIATE` 原子写事务内内置双层防重保护，且全部冲突拦截均在分配 `next_test_run_seq` 之前执行（**绝不产生脏单、绝不跳号**）：

1. **可选 `idempotency_key` 幂等键（强烈推荐巡检与构建回调必传）**：
   - 在 `(project_id, idempotency_key)` 上建有 SQLite 唯一部分索引（`WHERE idempotency_key IS NOT NULL`）；
   - 推荐命名规范：`<action>:<suite_or_parent>:<variant_or_base>:<sha256_prefix_or_build>`（例如 `rerun:TR-UNINST-26:channel-dev-primary:build-89`）；
   - 并发或重复请求携带相同 `idempotency_key` 时，服务端原子返回同一张已存在 Test Run，响应包含 **`deduplicated: true`**（REST 返回 `200 OK`，首次创建返回 `201 Created`），不重复建单、不消耗单号。
2. **默认开启的并发互斥与同包防重测（`force_new=false` & `allow_concurrent=false`）**：
   - **同父单同包防重测（`409 DUPLICATE_RERUN_CONFLICT`）**：当传入 `parent_run_id` 时，若同 `(project_id, parent_run_id, variant_key)` 下已存在非 `canceled` 且制品指纹相同（双方均提供 `artifact.sha256` 时比对 `sha256`；否则比对 `artifact.build_number`）的子测试单，直接返回 `409`。
   - **活跃单互斥（`409 ACTIVE_TEST_RUN_EXISTS`）**：同 `(project_id, suite_id, variant_key)` 若已存在 `status IN ('queued', 'running')` 的活跃测试单，直接返回 `409`。
   - **已取消单不阻塞**：`status = 'canceled'` 的测试单不参与上述两条冲突拦截，允许正常重新发起。
   - **显式逃生开关**：仅在人工明确需要并行同变体/同包重测时显式传 `force_new: true`（或兼容别名 `allow_concurrent: true`）放行。
3. **`409 Conflict` 结构化响应体（REST 与 MCP 一致）**：
   ```json
   {
     "error": "ACTIVE_TEST_RUN_EXISTS",
     "code": "ACTIVE_TEST_RUN_EXISTS",
     "message": "Active test run TR-UNINST-27 (status=running, round=15, variant=channel-dev-primary) already exists for suite \"release-gate\"...",
     "existing_run": {
       "id": "<RUN_UUID>",
       "key": "TR-UNINST-27",
       "test_task_id": "TR-UNINST-27",
       "project_id": "uninstaller",
       "suite_id": "<SUITE_UUID>",
       "suite_key": "release-gate",
       "suite_name": "Release Gate",
       "status": "running",
       "variant_key": "channel-dev-primary",
       "scope": "full",
       "spec_ref": null,
       "round": 15,
       "round_no": 15,
       "parent_run_id": "<PARENT_UUID>",
       "parent_test_task_id": "TR-UNINST-26",
       "root_run_id": "<ROOT_UUID>",
       "root_test_task_id": "TR-UNINST-1",
       "artifact": { "version": "2.5.0", "build_number": "89", "sha256": "..." },
       "idempotency_key": "rerun:TR-UNINST-26:channel-dev-primary:build-89",
       "created_at": "2026-12-26T02:00:00.000Z",
       "updated_at": "2026-12-26T02:00:10.000Z"
     },
     "details": {
       "conflict_type": "active_run",
       "existing_run": { "...": "同上" },
       "hint": "Reuse existing_run via get_test_run_status / claim_next_test_case instead of creating a duplicate run and canceling it."
     }
   }
   ```
4. **AI 协作协议（强制）**：
   - 定时巡检与构建回调发起测试/重测时，**优先构造确定性 `idempotency_key`**；
   - 一旦命中 `409 ACTIVE_TEST_RUN_EXISTS` 或 `409 DUPLICATE_RERUN_CONFLICT`，**直接读取 `existing_run.test_task_id` 复用并跟进（调用 `get_test_run_status` / 派发 Worker 执行 `claim_next_test_case`）**，**严禁使用 `force_new: true` 强建第二单后再调用 `cancel_test_run` 擦屁股**。

### 4.5 Test Hub 状态机流转图与 RBAC 权限矩阵

```mermaid
stateDiagram-v2
    [*] --> queued: create_test_run / rerun_test_run
    queued --> running: 首个 pending 用例被 claim_next_test_case 认领
    queued --> passed: (极端继承全覆盖且无 warning)
    queued --> passed_with_warnings: (极端继承全覆盖且含 warning)

    running --> blocked: serial 任一 failed (block_immediately)\n或 parallel fail_fast 首个 failed\n或 parallel finish_stage_then_block 本阶段收敛完毕且含 failed
    running --> passed: 全部阶段收敛完毕\nfailed == 0 且 warning == 0\n(release_qualified = true)
    running --> passed_with_warnings: 全部阶段收敛完毕\nfailed == 0 且 warning >= 1\n(release_qualified = true, 输出 warnings_summary)

    blocked --> queued: 修复重出包后调用 rerun_test_run\n生成子轮次 Round N+1 (full 或 from_failed)
```

各层级状态枚举对照：
- **`TestRunStatus`（5 态）**：`queued` → `running` → 终态 `blocked`（`release_qualified=false`）| `passed`（`release_qualified=true`）| `passed_with_warnings`（`release_qualified=true`）。
- **`TestStageStatus`（7 态，实时计算）**：`pending` | `running` | `converging_to_block`（并行阶段已出现 `failed`，正在等待同阶段其余在途用例跑完后阻断）| `passed` | `passed_with_warnings` | `failed` | `skipped`。
- **`TestExecutionStatus`（7 态）**：`pending` → `running` ⇄ **`waiting_for_human`**（人工挂起冻结倒计时）→ 终态 `passed` | `warning` | `failed`（上报失败，或租约过期 `attempt >= 3` / `action="fail"`）| `skipped`（`skip_reason` 为 `pipeline_blocked`、`dependency_failed:<case_key>` 或 `lease_expired_after_block`）。（注：`from_failed` 继承项创建即处于只读终态 `passed`/`warning` 且 `inherited: true`。）
- **`ClaimTestCaseStatus`（4 态返回值）**：`assigned` | `wait_dependencies` | `pipeline_blocked` | `run_completed`。

#### Test Hub 角色与 `project_ids` 作用域权限矩阵

| 操作类别 | 具体端点 / MCP 工具 | `admin` | `orchestrator` | `member`（Web 会话） | `worker` | 越权项目（不在 `project_ids`） |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **套件模板读取、导出与派生预览** | `list_test_suites`, `get_test_suite`, `export_test_suites`, **`preview_derived_suite`** 及对应 `GET/POST` REST | 允许 | 允许 | 允许（仅 REST） | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |
| **套件/阶段/用例写操作与批量导入** | `import_test_suites`, `delete_test_suite` 及 Suite/Stage/Case `POST/PATCH/DELETE` | 允许 | 允许 | **`403 FORBIDDEN`** | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |
| **发起 Test Run 与多轮重测** | `create_test_run`, `rerun_test_run` 及对应 `POST` REST | 允许 | 允许 | **`403 FORBIDDEN`** | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |
| **项目 Test Run 列表与版本谱系** | `list_test_runs`, `get_test_run_lineage` 及 `/test-runs`, `/lineage` `GET` REST | 允许 | 允许 | 允许（仅 REST） | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |
| **单轮状态、单执行项与跑测证据读取/分页** | `get_test_run_status`, `GET /api/test-runs/:testTaskId[/status]`, `GET /api/test-executions/:executionId`, `GET /api/test-artifacts/:id[/content]` | 允许 | 允许 | 允许（仅 REST） | **允许** | **`403 PROJECT_SCOPE_DENIED`** |
| **跑测领单 / 心跳 / 挂起等待人工 / 传证据 / 上报** | `claim_next_test_case`, `heartbeat_test_execution`, **`pause_test_execution_for_human`**, `upload_test_artifact`, `report_test_result` 及对应 `POST` REST | 允许 | 允许 | **`403 FORBIDDEN`** | **允许** | **`403 PROJECT_SCOPE_DENIED`** |
| **人工恢复放行、回收过期租约与缺陷绑单** | **`resume_test_execution_from_human`**, `recover_stale_test_execution`, `link_test_execution_task`, `create_task(source_test_*)` | 允许 | 允许 | **`403 FORBIDDEN`** | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |

> 说明：`/mcp` 端点强制要求 `Authorization: Bearer <API_TOKEN>`（Web Session Cookie 访问 `/mcp` 直接返回 `401 UNAUTHORIZED`）；REST `/api/*` 同时支持 Bearer Token 与 Web Session Cookie。

---

## 5. AI 跑测 Worker 协同协议（Test Runner Worker Protocol）

### 5.1 标准跑测循环与 Checkpoints 逐条打卡协议

跑测 Worker（物理机、macOS/Windows 测试 VM 或容器内的执行 Agent）仅使用 **`agent-pm-worker` MCP**（或 `worker` 角色 Bearer Token），接收到主控或发版流水线传入的 `test_task_id`（如 `TR-SV-1`）后，严格按以下状态循环执行：

```mermaid
flowchart TD
    Start(["收到 test_task_id (如 TR-SV-1)"]) --> Claim["调用 claim_next_test_case\n(test_task_id, agent_name, host, capabilities)"]
    Claim --> Branch{"检查返回 status"}

    Branch -- "assigned" --> Exec["读取 artifact 与冻结快照\nexecution.snapshot.checkpoints[] (全部已渲染确定值)"]
    Exec --> CheckHuman{"当前步骤需人工真机配合?\n(如扫码登录/支付)"}
    CheckHuman -- "是" --> UploadQR["upload_test_artifact 上传二维码/指引截图"]
    UploadQR --> Pause["pause_test_execution_for_human\n(冻结租约 lease_expires_at=null)"]
    Pause --> PollResume["低频轮询 GET /api/test-executions/:id\n或 get_test_run_status 等待 status=running & human_resumed=true"]
    PollResume --> RunAuto["读取 human_response_note 继续执行剩余检查点"]
    CheckHuman -- "否" --> RunAuto["逐条执行 applicable=true 检查点\n采集真实 observed 实测值; 长耗时调 heartbeat_test_execution"]
    RunAuto --> CheckAbort{"heartbeat 返回\nshould_abort == true?"}
    CheckAbort -- "是 (如 fail_fast 已阻断)" --> AbortClean["中止当前本地测试并清理环境"] --> ExitBlocked(["干净退出跑测循环"])
    CheckAbort -- "否" --> Upload["调 upload_test_artifact 上传 evidence_required 证据\n收集 artifact.id 绑定到对应 checkpoint_results[]"]
    Upload --> Report["调 report_test_result\n(result + summary + checkpoint_results[] + artifact_ids)\n遵守 422 防漏测/防敷衍/防假通过门禁"]
    Report --> NextCheck{"report 返回\nrun.status == blocked?"}
    NextCheck -- "是" --> ExitBlocked
    NextCheck -- "否" --> Claim

    Branch -- "wait_dependencies" --> WaitReason{"检查 reason"}
    WaitReason -- "capability_mismatch 且本机无其他匹配能力" --> ExitCap(["如无其他可跑阶段/能力，按调度约定退避或退出"])
    WaitReason -- "waiting_for_human / serial_in_progress / depends_on_pending /\nparallel_stage_converging / stage_converging_to_block" --> Backoff["非阻塞定时器退避等待 (如 10~20s)"] --> Claim

    Branch -- "pipeline_blocked" --> ExitBlocked
    Branch -- "run_completed" --> ExitDone(["测试轮次已完成 (passed / passed_with_warnings)\n干净退出跑测循环"])
```

关键执行细则：
1. **严格依据冻结快照逐条打卡**：
   - 读取 `claim_next_test_case` 返回的 `execution.snapshot.checkpoints[]`（所有 `{{params.*}}` 已由服务端渲染为确定值），仅执行 `applicable === true` 的检查点（`applicable === false` 已标为 `not_applicable_by_variant`，不要提交）；若 `checkpoints` 为空数组，则按传统 `instructions` + `expected_criteria` 执行；
   - 每条已执行检查点必须填写真实、可核查的 `observed`（如实际读出的注册表键值、启动毫秒数、HTTP 状态码、文件哈希），禁止敷衍词或 `< 4` 字符；
   - `evidence_required === true` 的检查点必须先传证据，并将 `artifact.id` 写入对应 `checkpoint_results[].artifact_ids`；
   - 结论严格一致：任一必填检查点为 `failed` 或 `skipped` → 顶层 `result` 必须为 `failed`；存在 `warning` 检查点 → 顶层 `result` 禁止为 `passed`（只能为 `warning` 或 `failed`）。
2. **人工真机配合步骤标准操作**：
   - 先调用 `upload_test_artifact` 上传二维码截图或操作指引；
   - 调用 `pause_test_execution_for_human(execution_id, checkpoint_key?, instruction_for_human, artifact_ids)`，确认返回 `status: "waiting_for_human"` 且 `lease_expires_at: null`；
   - 挂起期间**不要调用 `heartbeat_test_execution`**（挂起态心跳会返回 `409 EXECUTION_NOT_RUNNING`），改为低频查询 `GET /api/test-executions/:executionId` 或 `get_test_run_status`；一旦观察到 `status === "running"` 且 `human_resumed === true`，读取 `human_response_note` 并继续完成剩余步骤，最终调用 `report_test_result`（服务端会自动合并人工提交的 `manual_checkpoint_results[]`）。
3. **`wait_dependencies` 细分原因（`reason`）说明**：
   - `waiting_for_human`：当前串行阶段正有前置用例在等待人工配合，或当前并行阶段无剩余可领 `pending` 用例且仅剩 `waiting_for_human` 用例等待人类恢复；
   - `serial_in_progress`：当前串行阶段正有其他 Worker 执行前序用例，等其 `passed`/`warning` 后解锁；
   - `depends_on_pending`：待领用例的 `depends_on` 前置依赖尚未完成；
   - `capability_mismatch`：当前阶段剩余可领用例要求的 `required_capabilities` 不在当前 Worker 申报的 `capabilities` 中（由具备对应能力的异构节点领取）；
   - `parallel_stage_converging`：当前并行阶段所有 `pending` 用例均已被认领，正等待在途 `running` 用例收敛完成后解锁下一阶段；
   - `stage_converging_to_block`：当前并行阶段（`finish_stage_then_block`）已出现失败且无剩余可领 `pending` 用例，正等待在途用例跑完后切换至 `blocked`。

### 5.2 多 VM / 多 Agent 并发防冲突与僵死租约回收机制

- **事务级并发防冲突（零重复派单）**：
  - `claim_next_test_case` 全程运行在 SQLite **`BEGIN IMMEDIATE` 排他写事务**内，按 `stage_order` → 阶段模式（`serial` 互斥 / `parallel` 按 `priority ASC, case_order ASC, case_key ASC`）→ `depends_on` → `capabilities` 选出唯一候选后，执行带状态守卫的 CAS 更新 `UPDATE test_executions SET status = 'running', attempt = attempt + 1, ... WHERE id = ? AND status = 'pending'`（若受影响行数不为 `1` 立即抛 `409 CLAIM_CONFLICT`）；
  - 多台 macOS / Windows 测试机同时并发请求同一 `test_task_id` 时，服务端保证每条 `execution_id` 严格只分配给一个 Agent。
- **三重僵死租约回收与最大重试熔断（`MAX_TEST_EXECUTION_ATTEMPTS = 3`）**：
  1. **领单事务内惰性回收**：每次任意 Worker 调用 `claim_next_test_case` 时，服务端先在事务内自动扫描当前 Run 中 `status = 'running' AND lease_expires_at < now` 的过期执行项；
  2. **后台定时巡检（Sweeper）**：服务端主进程定时调用 `testHub.sweepExpiredExecutions()` 全局自动回收过期跑测租约；
  3. **主控显式强制/定向回收**：主控看到 `stale_executions` 或确认某测试 VM 已宕机时，可调用 `recover_stale_test_execution(execution_id | test_task_id, action="requeue"|"fail", force=true|false, reason="...")`。
  - **收敛语义**：当 Run 尚未终态时，若 `action === "requeue"`（默认）且当前 `attempt < 3`，执行项自动重置为 `pending` 由健康节点续跑；一旦 **`attempt >= 3`**（连续 3 次租约超时崩溃）或主控指定 **`action === "fail"`**，服务端自动将该执行项记为 `failed`（`summary: "Recovered as failed: ..."`）并立即触发所属阶段的阻断策略，杜绝死循环卡死流水线。

### 5.3 跑测 Worker 脱敏 `curl` 与 MCP JSON-RPC 示例（含 422 拦截负向示例与人工扫码全链路）

```bash
export AGENT_PM_URL="http://127.0.0.1:3200"
export AGENT_PM_WORKER_TOKEN="<WORKER_TOKEN>"
export AGENT_PM_ORCH_TOKEN="<ORCHESTRATOR_TOKEN>"

# 1. 原子领取下一条可执行测试用例（返回冻结且已渲染确定值的 snapshot.checkpoints[]）
curl -fsS -X POST "${AGENT_PM_URL}/api/test-runs/TR-SV-1/claim" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "agent_name": "mac-test-runner-01",
    "host": "mac-vm-01",
    "capabilities": ["macos", "desktop-ui"],
    "lease_minutes": 20
  }'

# 2. 上传二维码截图/日志文件（MCP JSON-RPC: upload_test_artifact）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 10,
    "method": "tools/call",
    "params": {
      "name": "upload_test_artifact",
      "arguments": {
        "execution_id": "<EXECUTION_ID>",
        "kind": "log",
        "filename": "qr-checkout.log",
        "mime_type": "text/plain",
        "content_base64": "W0lORk9dIFFSIGNvZGUgcmVuZGVyZWQgb24gY2hlY2tvdXQgZGlhbG9nCg=="
      }
    }
  }'

# 3. 人工扫码挂起全链路 — Step A: Worker 挂起等待人工并冻结租约（MCP: pause_test_execution_for_human）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 11,
    "method": "tools/call",
    "params": {
      "name": "pause_test_execution_for_human",
      "arguments": {
        "execution_id": "<EXECUTION_ID>",
        "checkpoint_key": "cp-qr-pay",
        "instruction_for_human": "请使用真机微信扫描附件中的支付二维码并确认测试订单扣款成功",
        "artifact_ids": ["<QR_ARTIFACT_ID>"]
      }
    }
  }'
# -> 此时 get_project_snapshot 与 get_test_run_status 的 waiting_human_executions[] 立即出现该条目，lease_expires_at 为 null

# 4. 人工扫码挂起全链路 — Step B: 老板真机处理后由 Orchestrator 恢复执行并注入人工检查点结论（MCP: resume_test_execution_from_human）
# （注意：若 Worker Token 调用此接口会被服务端直接返回 403 FORBIDDEN）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_ORCH_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 12,
    "method": "tools/call",
    "params": {
      "name": "resume_test_execution_from_human",
      "arguments": {
        "execution_id": "<EXECUTION_ID>",
        "human_response_note": "老板已于测试机扫码支付 0.01 元，订单号 #99102 成功回调",
        "manual_checkpoint_results": [
          {
            "checkpoint_key": "cp-qr-pay",
            "status": "passed",
            "observed": "真机扫码支付回调成功，客户端订单状态变为 paid (#99102)",
            "artifact_ids": ["<QR_ARTIFACT_ID>"]
          }
        ]
      }
    }
  }'
# -> status 恢复为 running，human_resumed=true，restored_lease_seconds >= 600

# 5. Worker 轮询确认已恢复（REST: GET /api/test-executions/:executionId）
curl -fsS "${AGENT_PM_URL}/api/test-executions/<EXECUTION_ID>" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}"

# 6. 上报自动化检查点结果（服务端自动合并已保存的 manual_checkpoint_results[]）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 13,
    "method": "tools/call",
    "params": {
      "name": "report_test_result",
      "arguments": {
        "execution_id": "<EXECUTION_ID>",
        "result": "passed",
        "summary": "渠道 ch-1008 冷启动、渠道标识与扫码支付检查点全部实测通过",
        "metrics": { "cold_boot_ms": 1820 },
        "artifact_ids": ["<BOOT_LOG_ARTIFACT_ID>"],
        "checkpoint_results": [
          {
            "checkpoint_key": "cp-boot-speed",
            "status": "passed",
            "observed": "冷启动实测耗时 1820ms，低于阈值 2500ms",
            "artifact_ids": ["<BOOT_LOG_ARTIFACT_ID>"]
          },
          {
            "checkpoint_key": "cp-ch1008-tag",
            "status": "passed",
            "observed": "配置文件读取 channel_id = \"1008\"，与预期一致"
          }
        ]
      }
    }
  }'

# 7. 流式分页查看跑测日志附件（REST: GET /api/test-artifacts/:id/content）
curl -fsS "${AGENT_PM_URL}/api/test-artifacts/<BOOT_LOG_ARTIFACT_ID>/content?tail=true&page_size=50&q=INFO" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}"
```

#### 5.4 422 防漏测 / 防敷衍 / 防假通过拦截负向示例（验证服务端强约束）

以下 4 种违规上报均会被服务端返回 **HTTP `422`** 拒收（原执行项保持 `running`，不推进流水线）：

```bash
# 负向示例 A：漏报必填自动化检查点 -> 422 CHECKPOINT_COVERAGE_INCOMPLETE
curl -sS -X POST "${AGENT_PM_URL}/api/test-executions/<EXECUTION_ID>/report" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" -H "Content-Type: application/json" \
  -d '{
    "result": "passed",
    "summary": "漏报 cp-ch1008-tag",
    "checkpoint_results": [
      { "checkpoint_key": "cp-boot-speed", "status": "passed", "observed": "冷启动耗时 1820ms", "artifact_ids": ["<BOOT_LOG_ARTIFACT_ID>"] }
    ]
  }'
# => HTTP 422 { "error": "CHECKPOINT_COVERAGE_INCOMPLETE", "details": { "missing_checkpoint_keys": ["cp-ch1008-tag"] } }

# 负向示例 B：observed 填敷衍词 "ok" -> 422 CHECKPOINT_OBSERVED_INSUFFICIENT
curl -sS -X POST "${AGENT_PM_URL}/api/test-executions/<EXECUTION_ID>/report" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" -H "Content-Type: application/json" \
  -d '{
    "result": "passed",
    "summary": "敷衍上报测试",
    "checkpoint_results": [
      { "checkpoint_key": "cp-boot-speed", "status": "passed", "observed": "ok", "artifact_ids": ["<BOOT_LOG_ARTIFACT_ID>"] },
      { "checkpoint_key": "cp-ch1008-tag", "status": "passed", "observed": "channel_id = 1008 verified" }
    ]
  }'
# => HTTP 422 { "error": "CHECKPOINT_OBSERVED_INSUFFICIENT", ... }

# 负向示例 C：evidence_required=true 的检查点未绑定 artifact_ids -> 422 CHECKPOINT_EVIDENCE_REQUIRED
curl -sS -X POST "${AGENT_PM_URL}/api/test-executions/<EXECUTION_ID>/report" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" -H "Content-Type: application/json" \
  -d '{
    "result": "passed",
    "summary": "缺失必需证据测试",
    "checkpoint_results": [
      { "checkpoint_key": "cp-boot-speed", "status": "passed", "observed": "冷启动耗时 1820ms" },
      { "checkpoint_key": "cp-ch1008-tag", "status": "passed", "observed": "channel_id = 1008 verified" }
    ]
  }'
# => HTTP 422 { "error": "CHECKPOINT_EVIDENCE_REQUIRED", ... }

# 负向示例 D：必填检查点 failed 却上报顶层 passed -> 422 CHECKPOINT_VERDICT_MISMATCH
curl -sS -X POST "${AGENT_PM_URL}/api/test-executions/<EXECUTION_ID>/report" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" -H "Content-Type: application/json" \
  -d '{
    "result": "passed",
    "summary": "结论不一致测试",
    "checkpoint_results": [
      { "checkpoint_key": "cp-boot-speed", "status": "passed", "observed": "冷启动耗时 1820ms", "artifact_ids": ["<BOOT_LOG_ARTIFACT_ID>"] },
      { "checkpoint_key": "cp-ch1008-tag", "status": "failed", "observed": "配置文件读取 channel_id = \"official\" 与预期 1008 不符" }
    ]
  }'
# => HTTP 422 { "error": "CHECKPOINT_VERDICT_MISMATCH", "details": { "reported_result": "passed", "expected_result": "failed", ... } }
```

---

## 6. AI Orchestrator 自动修复循环指引（Auto-Fix & Multi-Round Release Gate Loop）

### 6.1 标准 4 步自动修复与发版门禁闭环

具备目标项目 `orchestrator`（或 `admin`）权限的主控 AI，通过以下确定性闭环将「流水线阻断 → 自动建单修复 → 重出包多轮重测 → 发版签收」完全串联：

```mermaid
flowchart LR
    Snap["Step 1: 巡检 get_project_snapshot\n检查 blocked_test_runs &\nunlinked_failed_executions"] --> Triage{"失败项与既有修复单\n是否同根因?"}
    Triage -- "新根因" --> CreateFix["Step 2a: create_task\n(source_test_execution_id=...)\n双向写 linked_task_keys + 409 防重"]
    Triage -- "并行同根因 / 已有修复单" --> LinkFix["Step 2b: link_test_execution_task\n(execution_id, task_key)\n多失败归并同一修复 Ticket"]
    CreateFix --> DevLoop["Step 3: 研发 Worker 领单修复自测\n+ Orchestrator 三轴审计 pass\n+ 重新出包 (Build N+1)"]
    LinkFix --> DevLoop
    DevLoop --> Rerun["Step 4: rerun_test_run\n发起 Round N+1\n(默认 full / 快速续跑 from_failed)"]
    Rerun --> Gate{"get_test_run_lineage\nrelease_qualified == true?"}
    Gate -- "否 (仍有新阻断)" --> Snap
    Gate -- "是 (passed / passed_with_warnings)" --> SignOff(["输出发版门禁达成报告\n复核 warnings_summary 人工签收"])
```

分步操作规范：
1. **Step 1 — 态势巡检与人工挂起优先呼叫（零轮询大表）**：
   - 调用 `get_project_snapshot(project_id)`：
     - **优先检查 `waiting_human_executions[]`**：若非空，立即将 `test_task_id`、`execution_id`、`case_key`、`checkpoint_key`、`instruction_for_human`、`artifact_urls`、`variant_key`/`spec_ref` 与已冻结的 `remaining_lease_seconds` 推送呼叫老板；收到老板确认完成后调用 `resume_test_execution_from_human(execution_id, human_response_note, manual_checkpoint_results?)` 放行续跑；
     - 若 `active_test_runs` 中存在 `stale_executions_count > 0`，按需调用 `recover_stale_test_execution` 回收僵死跑测租约（`waiting_for_human` 自动跳过）；
     - 若 `blocked_test_runs` 或 `unlinked_failed_executions` 非空，进入精准失败分诊闭环。
2. **Step 2 — 消费 `failed_checkpoints[]` 自动精准建单与同根因归并（防重闭环）**：
   - 遍历 `unlinked_failed_executions`（每项直接携带 `execution_id`、`test_task_id`、`variant_key`/`spec_ref`/`scope`、`stage_key`、`case_key`、`checkpoint_stats`、逐条 **`failed_checkpoints[]`**［`checkpoint_key`、`checkpoint_title`、`expected`、`observed`、`artifact_urls`］、`summary`、`error_detail`、`version`、`commits`），必要时用 `GET /api/test-artifacts/:id/content` 分页查日志做根因归类：
     - **独立根因**：调用 `create_task(project_id, type="bug", priority=0|1, title=..., description=..., acceptance_criteria=[...], source_test_execution_id="<EXEC_ID>")`，直接将每条 `failed_checkpoints[]` 的「期望 vs 实测」和所属 `variant_key`/`spec_ref` 写入缺陷单与 `acceptance_criteria`。服务端原子完成双向绑定；若并发循环尝试对同一失败项重复建单，服务端默认以 **`409 DUPLICATE_TEST_FIX_TASK`** 拦截；
     - **同根因合并**：例如并行阶段 `finish_stage_then_block` 同时跑出 3 条因同一底层模块崩溃导致的失败，对第 1 条调 `create_task` 拿到 `SV-20` 后，对第 2、3 条调 `link_test_execution_task(execution_id, task_key="SV-20", note="共享同一根因")`。绑定后 `unlinked_failed_executions` 清零，且研发 Worker 读取 `get_task_detail("SV-20")` 时可在 `linked_test_executions` 中一次看到全部 3 条受影响用例。
3. **Step 3 — 研发修复、三轴审计与重新出包**：
   - 正常通过 `claim_task` 派发研发 Worker 修复缺陷、本地编译并补齐回归测试，经主控 `submit_audit_verdict(decision="pass")` 自动流转至 `done`；
   - 通过 `get_test_run_lineage(project_id, root_run_id)` 确认 `all_linked_tasks_resolved === true` 且 `unlinked_failed_count === 0`，随后由打包流水线或人工打出包含修复提交的新构建包（新 `build_number` / `installer_url` / `sha256` / `commits`）。**切勿在未出新包时拿旧构建空跑重测。**
4. **Step 4 — 发起 Round N+1 重测并核验发版门禁**：
   - 调用 `rerun_test_run(parent_run_id="<上一轮 TR-KEY>", rerun_mode="full"|"from_failed", variant_key?, spec_ref?, scope?, version=..., build_number=..., installer_url=..., commits=[...])`（自动继承父轮次 `variant_key`/`spec_ref`/`scope`，也可显式覆写，例如首轮 `delta_plus_smoke` 发现问题修复后，终轮改用 `scope: "full"` 封板签收）；
   - 派发跑测 Worker 针对新返回的 `TR-<PREFIX>-<SEQ>` 执行跑测；
   - 调用 `get_test_run_lineage(project_id, root_run_id | version)` 检查全链路谱系：确认 `release_qualified === true`（最新轮次状态为 `passed` 或 `passed_with_warnings`），并将 `warnings_summary` 与 `warning_checkpoints[]` 完整呈交人类负责人做发版前最终确认。

### 6.2 Orchestrator Test Hub 脱敏 `curl` 与 MCP JSON-RPC 示例（Base+Variant 三层继承、Derive 预览与多渠道提测）

```bash
export AGENT_PM_URL="http://127.0.0.1:3200"
export AGENT_PM_TOKEN="<ORCHESTRATOR_TOKEN>"

# 1. 幂等导入 Base+Variant 三层继承（default -> promo-base -> ch-1008）与原子检查点套件（REST）
curl -fsS -X POST "${AGENT_PM_URL}/api/projects/<PROJECT_ID>/test-suites/import" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "prune": false,
    "suites": [
      {
        "suite_key": "desktop-release-gate",
        "name": "桌面端多渠道发版流水线",
        "default_rerun_mode": "full",
        "variants": [
          {
            "variant_key": "default",
            "name": "官网标准包",
            "test_scope_default": "full",
            "params": {
              "channel_id": "official",
              "payment_mode": "none",
              "boot_limit_ms": 2000
            },
            "overrides": []
          },
          {
            "variant_key": "promo-base",
            "name": "推广渠道公共基线",
            "extends": "default",
            "test_scope_default": "delta_plus_smoke",
            "params": {
              "payment_mode": "wechat_qr"
            },
            "overrides": []
          },
          {
            "variant_key": "ch-1008",
            "name": "渠道 1008 推广包",
            "extends": "promo-base",
            "test_scope_default": "delta_plus_smoke",
            "params": {
              "channel_id": "1008",
              "boot_limit_ms": 2500
            },
            "overrides": [
              {
                "op": "add",
                "case_key": "clean-install-boot",
                "checkpoint": {
                  "checkpoint_key": "cp-ch1008-tag",
                  "title": "校验渠道标识 {{params.channel_id}}",
                  "expected": "配置文件 channel_id == {{params.channel_id}}",
                  "verify_type": "file",
                  "execution_mode": "automated",
                  "required": true,
                  "evidence_required": false,
                  "smoke": false
                }
              }
            ]
          }
        ],
        "stages": [
          {
            "stage_key": "stage-install-serial",
            "name": "安装与冷启动冒烟（串行即阻断）",
            "stage_order": 10,
            "mode": "serial",
            "failure_policy": "block_immediately",
            "smoke": true,
            "cases": [
              {
                "case_key": "clean-install-boot",
                "title": "全新安装、冷启动与渠道付费核验",
                "priority": 0,
                "smoke": true,
                "required_capabilities": ["macos"],
                "checkpoints": [
                  {
                    "checkpoint_key": "cp-boot-speed",
                    "title": "冷启动耗时达标",
                    "expected": "冷启动首屏耗时 <= {{params.boot_limit_ms}}ms",
                    "verify_type": "telemetry",
                    "execution_mode": "automated",
                    "required": true,
                    "evidence_required": true,
                    "smoke": true
                  },
                  {
                    "checkpoint_key": "cp-qr-pay",
                    "title": "渠道真机扫码支付确认",
                    "expected": "通过 {{params.payment_mode}} 完成 0.01 元测试单支付",
                    "when": "params.payment_mode != \"none\"",
                    "verify_type": "manual",
                    "execution_mode": "manual_signoff",
                    "required": true,
                    "evidence_required": false,
                    "smoke": false
                  }
                ]
              }
            ]
          },
          {
            "stage_key": "stage-regression-parallel",
            "name": "核心特性并行回归（非冒烟、无渠道差异时在 delta_plus_smoke 中自动裁剪）",
            "stage_order": 20,
            "mode": "parallel",
            "failure_policy": "finish_stage_then_block",
            "smoke": false,
            "cases": [
              {
                "case_key": "export-pdf",
                "title": "导出 PDF 报告",
                "priority": 1,
                "smoke": false,
                "checkpoints": [
                  {
                    "checkpoint_key": "cp-pdf-nonempty",
                    "title": "生成非空 PDF 文件",
                    "expected": "输出文件字节数 > 1024 且含 %PDF- 头",
                    "verify_type": "file",
                    "execution_mode": "automated",
                    "required": true,
                    "smoke": false
                  }
                ]
              }
            ]
          }
        ]
      }
    ]
  }'

# 2a. 只读派生预览 — full 全量范围（MCP JSON-RPC: preview_derived_suite）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 20,
    "method": "tools/call",
    "params": {
      "name": "preview_derived_suite",
      "arguments": {
        "suite_id": "<SUITE_UUID>",
        "variant_key": "ch-1008",
        "scope": "full"
      }
    }
  }'

# 2b. 只读派生预览 — delta_plus_smoke 精准裁剪范围（pruned_stage_keys 将包含 stage-regression-parallel）
curl -fsS -X POST "${AGENT_PM_URL}/api/test-suites/<SUITE_UUID>/preview-derived" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"variant_key":"ch-1008","scope":"delta_plus_smoke"}'

# 3. 为渠道 1008 新构建发起 Round 1 Test Run（MCP JSON-RPC: create_test_run + variant_key / scope / spec_ref）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 21,
    "method": "tools/call",
    "params": {
      "name": "create_test_run",
      "arguments": {
        "project_id": "<PROJECT_ID>",
        "suite_id": "desktop-release-gate",
        "variant_key": "ch-1008",
        "scope": "delta_plus_smoke",
        "spec_ref": "spec/channels/ch-1008-v2.4.md",
        "artifact": {
          "version": "2.4.0",
          "build_number": "2401",
          "channel": "ch-1008",
          "installer_url": "https://artifacts.example.invalid/builds/app-2.4.0-2401-ch1008.dmg",
          "commits": [{ "repo": "desktop-app", "sha": "a1b2c3d4", "message": "chore: cut 2.4.0-rc1 ch-1008" }]
        },
        "note": "2.4.0 RC1 渠道 1008 差量+冒烟提测"
      }
    }
  }'

# 4. 阻断后消费 failed_checkpoints[] 创建精准修复 Ticket（MCP JSON-RPC: create_task + source_test_execution_id，内置 409 防重）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 22,
    "method": "tools/call",
    "params": {
      "name": "create_task",
      "arguments": {
        "project_id": "<PROJECT_ID>",
        "title": "修复渠道 ch-1008 配置文件写入错误 channel_id",
        "description": "来自 TR-SV-1 (variant=ch-1008, spec_ref=spec/channels/ch-1008-v2.4.md) 失败检查点 cp-ch1008-tag：期望 channel_id == 1008，实测读取为 official。",
        "type": "bug",
        "priority": 0,
        "source_test_execution_id": "<FAILED_EXECUTION_ID_1>",
        "acceptance_criteria": [
          { "id": "AC-1", "text": "ch-1008 安装包落盘配置文件中 channel_id 严格等于 1008" }
        ]
      }
    }
  }'

# 5. 将同阶段另一条同根因失败用例合并关联到同一修复 Ticket（MCP JSON-RPC: link_test_execution_task）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 23,
    "method": "tools/call",
    "params": {
      "name": "link_test_execution_task",
      "arguments": {
        "execution_id": "<FAILED_EXECUTION_ID_2>",
        "task_key": "<CREATED_FIX_TASK_KEY>",
        "note": "共享同一渠道配置生成根因"
      }
    }
  }'

# 6. 研发修复重出包后发起 Round 2 重测（MCP JSON-RPC: rerun_test_run，可继承或切 scope="full" 封板）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 24,
    "method": "tools/call",
    "params": {
      "name": "rerun_test_run",
      "arguments": {
        "parent_run_id": "<ROUND_1_TEST_TASK_ID>",
        "rerun_mode": "full",
        "scope": "full",
        "version": "2.4.0",
        "build_number": "2402",
        "installer_url": "https://artifacts.example.invalid/builds/app-2.4.0-2402-ch1008.dmg",
        "commits": ["e5f6a7b8"],
        "note": "合入修复单后 RC2 全量封板回归"
      }
    }
  }'

# 7. 查询版本完整测试与修复单谱系，确认 release_qualified 与 warnings_summary（MCP JSON-RPC: get_test_run_lineage）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 25,
    "method": "tools/call",
    "params": {
      "name": "get_test_run_lineage",
      "arguments": {
        "project_id": "<PROJECT_ID>",
        "version": "2.4.0"
      }
    }
  }'
```

---

## 7. `submit_run_report` 合法 Payload 示例

```json
{
  "run_id": "<RUN_ID>",
  "summary": "已完成需求实现并完成本地编译与 L1/L2 实测，L3 真机项目已诚实列出。",
  "conversation_id": "<WORKER_CONVERSATION_ID>",
  "requirement_matrix": [
    {
      "criterion_id": "AC-1",
      "criterion_text": "接口返回状态码 200 且字段完整",
      "status": "met",
      "test_case": "启动服务后调用 curl 验证响应体",
      "result": "HTTP 200，字段校验通过",
      "evidence_refs": ["api-smoke.log"]
    }
  ],
  "implementation_diffs": [
    {
      "kind": "deviation",
      "summary": "仅缓存当前页数据而非全量预加载",
      "reason": "避免首屏内存占用过高",
      "impact": "切换下一页时会有一次轻量请求"
    }
  ],
  "no_diff_confirmed": false,
  "build_results": [
    {
      "repo": "example-repo",
      "branch": "agent/SV-1",
      "commit_sha": "abc1234",
      "command": "npm run build",
      "exit_code": 0,
      "duration_ms": 2400
    }
  ],
  "test_results": [
    {
      "level": "L1_unit",
      "name": "unit tests",
      "command": "npm test",
      "exit_code": 0,
      "passed_count": 12,
      "failed_count": 0,
      "summary": "12/12 passed",
      "evidence_refs": ["unit-test.log"],
      "manual_steps": []
    },
    {
      "level": "L3_manual_required",
      "name": "真机体验复核",
      "summary": "需部署到物理设备后人工确认",
      "evidence_refs": [],
      "manual_steps": ["安装最新构建到测试机", "按核心路径走查并确认无异常"]
    }
  ],
  "diff_summary": {
    "repos": [
      {
        "repo": "example-repo",
        "files_changed": 2,
        "insertions": 35,
        "deletions": 8,
        "changed_files": ["src/feature.ts", "src/feature.test.ts"],
        "touched_existing_tests": false
      }
    ]
  },
  "device_test_checklist": [
    "在真机完成首次启动与核心操作流程确认"
  ],
  "verification_tier": "live-ui-verified",
  "verification_notes": "已在真实目标宿主完成端到端实测并上传截图",
  "impact_scope_coverage": {
    "affected_areas": ["订单支付页", "支付结果回跳"],
    "related_cases": [
      {
        "area": "订单支付页",
        "entry_point": "/pay/checkout",
        "state_or_flow": "下单 -> 支付成功态",
        "test_case": "Playwright 真浏览器端到端实测",
        "status": "verified",
        "actual_result": "状态流转与金额展示一致",
        "evidence_refs": ["pay-live.png"],
        "risk_level": "high"
      }
    ],
    "verified_items": ["订单支付页", "支付结果回跳"],
    "uncovered_risks": []
  }
}
```

> 强约束校验（含 APM-54 反作弊门禁）：
> - `summary` 长度至少 10 字符；
> - `requirement_matrix`、`build_results`、`test_results` 均至少 1 条；
> - 若 `implementation_diffs` 为空数组，**必须**将 `no_diff_confirmed` 设为 `true`，否则服务端拒绝；
> - 开启 `project.audit_policy.require_native_host_screenshots`（或任务含 `desktop-ui` 等桌面能力）且未命中独立 Web 仓/路径白名单（`web_pay_page`/`web_home_page`/`RuoYi-Vue`/`word-atlas` web 等）时，宣称 `live-ui-verified` 若命中 `Chrome Headless`/`Vite preview`/`Playwright mock`/`SSR HTML mock`/`mock-browser` 且无真实桌面宿主实证，返 `422 FAKE_HOST_SCREENSHOT_DETECTED`；
> - `impact_scope_coverage` 含 `failed` 用例、高风险未测/纯 `mock_only` 或声明未关闭的 `uncovered_risks`（在 `live-ui-verified` 或项目开启 `require_impact_scope_coverage` 时）返 `422 IMPACT_SCOPE_COVERAGE_FAILED`（诚实上报 `verifier-failed`/`verifier-blocked` 不受阻塞）。

---

## 8. `submit_audit_verdict` 合法 Payload 示例

```json
{
  "run_id": "<RUN_ID>",
  "auditor_conversation_id": "<ORCHESTRATOR_CONVERSATION_ID>",
  "rationality": {
    "status": "pass",
    "notes": "测试方法能真实覆盖需求，折中说明合理。"
  },
  "completeness": {
    "status": "pass",
    "missing_items": [],
    "notes": "已逐条覆盖 AC，无遗漏项。"
  },
  "authenticity": {
    "status": "verified",
    "transcript_checked": true,
    "evidence_checked": true,
    "notes": "已核对 Worker transcript.jsonl 中的真实命令、退出码及日志。"
  },
  "decision": "pass",
  "auditor_evidence_summary": {
    "tool_call_count": 6,
    "image_read_count": 2,
    "inspected_artifact_ids": ["<ARTIFACT_ID>"],
    "transcript_host": "win-auditor-host",
    "transcript_path_redacted": "%APPDATA%/orca/agy-sessions/.../transcript.jsonl"
  },
  "summary": "三轴审计通过，自动放行至 done 并进入待真机试测队列。"
}
```

> 强约束校验（含 APM-54 盲审反作弊硬门禁）：
> - `decision === "pass"` 时，要求 `authenticity.status === "verified"`，且 `rationality.status !== "fail"`、`completeness.status !== "fail"`；
> - `decision === "pass"` 时，服务端强制校验：
>   1. `auditor_conversation_id` 不可为空（`422 AUDITOR_CONVERSATION_ID_REQUIRED`）、不可与 `run.conversation_id` 相同（`422 SELF_AUDIT_FORBIDDEN`）、禁止路径穿越字符（`422 INVALID_AUDITOR_CONVERSATION_ID`）；
>   2. 本机按 `AGENT_PM_TRANSCRIPT_DIRS` / `AGENT_PM_AGY_DATA_DIR` / `CODEX_HOME` 及标准 Antigravity/Orca/Codex 目录流式只读解析 `transcript.jsonl`：本机可解析时**以真实解析计数为准绝不豁免**，真实查证工具数 `< 1` 返 `422 AUDITOR_ZERO_TOOL_CALLS`，含 `screenshot` 附件或 `live-ui-verified` 的 Run 真实读图数 `< 1` 返 `422 AUDITOR_NO_IMAGE_INSPECTION`；
>   3. 跨机无法直读本机日志时须传结构化 `auditor_evidence_summary`（同样强校验 `tool_call_count >= 1` 与 UI/截图 `image_read_count >= 1`），默认 `strict` 策略下无本机日志且无摘要返 `422 AUDITOR_TRANSCRIPT_UNVERIFIED`；
>   4. 项目可通过 `POST /api/projects` / `PATCH /api/projects/:id` 的 `audit_policy` 配置 `require_native_host_screenshots`、`allowed_web_repos`、`allowed_web_paths`、`require_impact_scope_coverage`、`transcript_verification_mode`；
> - `decision === "reject_fabrication"` 时，要求 `authenticity.status !== "verified"`；
> - `decision === "retry"` 时，**必须**填写非空 `retry_instructions`。

---

## 9. 全量状态枚举与 HTTP 错误码汇总

### 9.1 状态与策略枚举
- **Task `status`**：`draft | ready | in_progress | in_audit | done | blocked | canceled`
- **Task `human_verification`**：`none | pending | verified | issue_reported`
- **Run `status`**：`claimed | coding | building | testing | submitted | audit_passed | audit_retry | rejected_fabrication | stale | aborted`
- **Andon `scope`**：`global | project`
- **Failure Handoff `failure_mode`（优先级顺序）**：`oom > cap-hit > tool-error > network-drop > no-handoff > unknown`
- **Failure Handoff `trigger`**：`recover_stale_run | run_aborted | incomplete_report | stale_detected`
- **五级验证信号 `VerificationTier`**：`live-ui-verified | unit-test-verified | type-check-only | verifier-blocked | verifier-failed`
- **脱敏审计原因 `RedactionReason`**：`sensitive_kv_redacted | host_path_redacted | bare_sha_redacted | log_flood_detected | body_too_long`
- **量化基线对账结论 `MeasurementCheckOutcome`**：`match | claim-missing | value-mismatch | command-failed | parse-failed`
- **Knowledge Base `KnowledgeKind`（6 类）**：`redline | topology | pitfall | decision | playbook | glossary`
- **Knowledge Base `KnowledgeStatus`**：`active | deprecated`（查询过滤支持 `active | deprecated | all`，默认 `active`）
- **Knowledge Base `KnowledgeProposalAction`**：`create | update | deprecate`
- **Knowledge Base `KnowledgeProposalStatus`（4 态）**：`pending | approved | rejected | withdrawn`
- **Knowledge Base `KnowledgeProposalDecision`**：`approve | reject`（`reject` 必填非空 `review_note`）
- **Knowledge Base `TaskKnowledgePack.fallback_mode`**：`repo_targeted | global_relevance_fallback`
- **Submission `category`**：`bug | feature | improvement | question`
- **Submission `status`（7 态）**：`pending_review | in_review | approved | rejected | already_resolved | duplicate | withdrawn`
- **Submission `triage_category`（5 类）**：`bug | performance | feature | question | reroute`
- **Submission `dedupe_classification`（4 档）**：`confident_duplicate | possibly_related | weak_resemblance | no_match`
- **Submission `repro_gate`（7 态）**：`pending | reproducing | repro_confirmed | could_not_reproduce | blocked | verify_existing_fix | owned_externally`
- **Test Hub `TestStageMode`**：`serial | parallel`
- **Test Hub `TestFailurePolicy`**：`block_immediately`（仅 `serial`）| `finish_stage_then_block`（`parallel` 默认）| `fail_fast`（`parallel` 可选）
- **Test Hub `TestRerunMode`**：`full`（默认）| `from_failed`（仅限 `blocked` 父轮次）
- **Test Hub `TestCaseOutcome`**：`passed | warning | failed`
- **Test Hub `TestRunStatus`（5 态）**：`queued | running | blocked | passed | passed_with_warnings`
- **Test Hub `TestStageStatus`（7 态）**：`pending | running | converging_to_block | passed | passed_with_warnings | failed | skipped`
- **Test Hub `TestExecutionStatus`（7 态）**：`pending | running | waiting_for_human | passed | warning | failed | skipped`
- **Test Hub `TestCheckpointVerifyType`（12 类）**：`registry | file | service | process | ui_state | popup | ui_geometry | telemetry | network | command | manual | other`
- **Test Hub `TestCheckpointExecutionMode`**：`automated | manual_signoff`
- **Test Hub `TestCheckpointResultStatus`**：`passed | warning | failed | skipped`
- **Test Hub `TestVariantScope`**：`full | delta_plus_smoke`
- **Test Hub `TestDerivationSource`**：`base | overridden | added | not_applicable_by_variant`
- **Test Hub `ClaimTestCaseStatus`（4 态）**：`assigned | wait_dependencies | pipeline_blocked | run_completed`
- **Test Hub `TestArtifactKind`（6 类）**：`screenshot | storyboard | video | log | report_json | other`
- **Test Hub `HumanStage`（5 态）**：`awaiting_start | starting | awaiting_action | refresh_requested | revoked`
- **Test Hub `HumanExecutionWebhookEventType`（3 类）**：`human_execution.started | human_execution.refresh_requested | human_execution.resumed`
- **Test Hub `HumanWebhookDeliveryStatus`（5 态）**：`not_configured | pending | delivered | failed | deduped`

### 9.1.1 待人工配合与流程记忆池 Webhook 配置、一键测试及投递日志 REST 端点（`admin` / `orchestrator`）
- `GET / PUT / DELETE /api/webhooks/human-execution/config` — 查询/覆盖/恢复全局唤醒 Webhook 配置（优先于环境变量，编辑时留空 `url` 不覆盖已有密文；响应严格脱敏，返回 `has_url` / `url_masked` / `has_token` / `token_preview` / `header_names`，绝不回显明文密钥 URL）。
- `GET / PUT / DELETE /api/projects/:id/webhook-config` — 查询/覆盖/恢复单项目级 Webhook 配置（优先级：`project_db > global_db > env`）。
- `POST /api/webhooks/human-execution/test` — 受控一键测试全局当前生效配置（`global_db > env`），仅使用已落库/环境变量配置发起短超时（`<= 5000ms`）`webhook.test_ping` 探测，返回 `status` / `http_status` / `duration_ms` / `delivery_id` / `source` / 脱敏响应与错误，并写入 `webhook_deliveries`。
- `POST /api/projects/:id/webhook-config/test` — 受控一键测试指定项目当前生效配置（`project_db > global_db > env`），行为同上并携带项目上下文。
- `GET /api/webhooks/human-execution/deliveries?project_id=&execution_id=&status=&limit=` — 查询异步 Webhook 投递审计日志与失败原因（同时记录 `human_execution.*`、APM-33 `workflow_pipeline.*` 与 APM-39 `webhook.test_ping` 事件）。

### 9.1.2 跨项目流程记忆池（Workflow Pipelines，APM-33）REST 与 MCP 工具（#54 ~ #61）
- **MCP 工具（8 个）**：`create_workflow_pipeline`、`list_workflow_pipelines`、`get_workflow_pipeline`、`advance_workflow_step`、`heartbeat_workflow_pipeline`、`fail_workflow_step`、`recover_workflow_pipeline`、`cancel_workflow_pipeline`。
- **REST 端点**：`GET/POST /api/projects/:id/pipelines`、`GET /api/pipelines/:pipelineId`、`POST /api/pipelines/:pipelineId/{advance,heartbeat,fail,recover,cancel}`。
- **Snapshot 紧凑摘要**：`get_project_snapshot` 附加 `active_pipelines`、`stalled_pipelines`、`actionable_pipelines`、`pipeline_counts`（严守 APM-18 瘦身红线，不含事件流与大日志）。
- **Test Hub 自动联动（APM-35）**：`create_test_run` / `rerun_test_run` 在同一写事务内自动幂等创建或复用/挂接 `WP-*`（默认 `auto_stages -> human_signoff -> release_summary`），并随 Test Run 状态（`waiting_for_human` / `blocked` / `passed` / `passed_with_warnings` / `canceled` 及关联修复单 `linked_task_keys`）原子同步推进流程步骤与 `external_refs`（`test_task_id`、`build_number`、`variant_key`、`linked_task_keys`）。
- **错误码补充**：`400 PIPELINE_PROJECT_MISMATCH`；`404 PIPELINE_NOT_FOUND` / `PIPELINE_STEP_NOT_FOUND`；`409 PIPELINE_IDEMPOTENCY_CONFLICT` / `PIPELINE_CIRCUIT_BROKEN` / `PIPELINE_ALREADY_TERMINAL` / `PIPELINE_STEP_CANCELED`；`422 SECRET_LEAK_DETECTED`。

### 9.1.3 跨项目全局 Skill 中心（Global Skills Center，APM-44）REST、0-Token CLI 与两跳只读 MCP（#66 ~ #67）
- **两跳省 Token 只读 MCP（全角色可读，严禁塞入 `get_project_snapshot`）**：
  - `list_global_skills`（`query?`, `tag?`, `status?` [`active|archived|all`], `limit?`, `offset?`）：仅返回轻量索引（`slug`、`name`、`summary <= 140` 字、`tags`、`version`、`bundle_sha256`、`file_count`、`total_bytes`、`status`、`updated_at`），**绝不返回文件内容**。
  - `get_global_skill`（`slug`, `version?`, `file_paths?`, `include_files?`）：默认仅返回 `skill_md` 与 `files_manifest`（路径/大小/sha256，不含脚本正文）；传 `file_paths` 或 `include_files=true` 按需展开附属文件内容。
- **REST 端点（`admin`/`orchestrator` 写，`member`/`worker` 只读；越权写 `403`）**：
  - `GET /api/global-skills`（摘要列表，无文件内容）、`POST /api/global-skills`（创建）、`GET /api/global-skills/:slug`（详情）、`PUT /api/global-skills/:slug`（上传/更新，校验 `base_version` 乐观锁冲突返 `409 VERSION_CONFLICT` 附 `current_version` 与 `current_bundle_sha256`，无变更幂等跳过返 `skipped: true`）；
  - `GET /api/global-skills/:slug/versions`、`GET /api/global-skills/:slug/versions/:version`、`GET /api/global-skills/:slug/diff?from=<v1>&to=<v2>`（零依赖行级 Unified Diff）、`POST /api/global-skills/:slug/rollback`（生成新递增版本号不毁历史）；
  - `POST /api/global-skills/:slug/archive`、`POST /api/global-skills/:slug/restore`、`PATCH /api/global-skills/:slug/status`、`DELETE /api/global-skills/:slug`；
  - `GET /api/global-skills/:slug/download`（标准 `.zip` 归档，零依赖 `node:zlib`）、`GET /api/global-skills/bootstrap.mjs`（新机器冷启动引导脚本，绝不硬编码任何密钥）。
- **0-Token 同步 CLI**：`skills/agent-pm/scripts/global-skills-sync.mjs`（`push` / `pull` / `status`，支持 `--dir` / `--target` / `--tag` / `-m` / `--dry-run` / `--force` / `--json`）。
- **安全门禁与错误码**：全量写入/更新/回滚强制过 `assertNoSecrets` + `.env`/硬编码 Bearer Token 检查（`422 SECRET_LEAK_DETECTED`）；过滤/拒绝 `.git`、`node_modules`、`.DS_Store`、符号链接、二进制/NUL 字节（`400 BINARY_FILE_NOT_ALLOWED`）、路径穿越（`400 INVALID_SKILL_FILE_PATH`）与超限文件/包体（`413 SKILL_FILE_TOO_LARGE` / `SKILL_BUNDLE_TOO_LARGE`）。

### 9.2 HTTP 错误码与业务 `error` 标识对照
- **`400`**（请求或关联校验错误）：
  - `INVALID_JSON` / `MISSING_PARAM` / `VALIDATION_ERROR`（Zod 参数不合法、`rejected` 缺 `review_note`、`lineage` 未传 `root_run_id` 或 `version`）
  - `INVALID_FAILURE_POLICY`（`serial` 传非 `block_immediately`，或 `parallel` 传 `block_immediately`）
  - `INVALID_DEPENDENCY`（`depends_on` 指向不存在用例、后置阶段、同串行阶段后置用例，或并行阶段存在循环依赖）
  - `DUPLICATE_KEY`（批量导入 JSON 内存在重复 `suite_key` / `stage_key` / `case_key`）
  - `PARENT_RUN_REQUIRED` / `PARENT_RUN_MISMATCH`（`from_failed` 或 `rerun` 缺少/不匹配 `parent_run_id`）
  - `INVALID_ARTIFACT_IDS`（`report_test_result` 或 `pause_test_execution_for_human` 传入未知或跨执行项的 `artifact_ids`）
  - `EMPTY_ATTACHMENT` / `EMPTY_ARTIFACT` / `MISSING_FILE`（上传空文件或缺失 `file` 字段）
  - `SUBMISSION_PROJECT_MISMATCH` / `TEST_EXECUTION_PROJECT_MISMATCH` / `TEST_RUN_PROJECT_MISMATCH` / `TASK_PROJECT_MISMATCH` / `SOURCE_TEST_MISMATCH`（关联实体跨项目或归属不一致）
- **`401`**：`UNAUTHORIZED` / `INVALID_CREDENTIALS`（缺失或无效的 Bearer Token / Session Cookie）
- **`403`**：
  - `FORBIDDEN`（角色越权，如 `worker` 访问 `review_knowledge_candidate`/`upsert_project_context`/他人知识提案/模板/`preview_derived_suite`/`resume_test_execution_from_human`/收件箱/谱系/审计，或 `member` 访问知识提案队列/执行写操作/领单/挂起/恢复）
  - `PROJECT_SCOPE_DENIED`（Token 或用户的 `project_ids` 未授权目标项目）
- **`404`**：`PROJECT_NOT_FOUND` / `TASK_NOT_FOUND` / `RUN_NOT_FOUND` / `CONTEXT_NOT_FOUND` / `PROPOSAL_NOT_FOUND` / `SUBMISSION_NOT_FOUND` / `ATTACHMENT_NOT_FOUND` / `TEST_SUITE_NOT_FOUND` / `TEST_STAGE_NOT_FOUND` / `TEST_CASE_NOT_FOUND` / `TEST_RUN_NOT_FOUND` / `TEST_EXECUTION_NOT_FOUND` / `TEST_ARTIFACT_NOT_FOUND` / `VARIANT_NOT_FOUND` / `ARTIFACT_FILE_MISSING`
- **`405`**：`/mcp` 收到非 `POST` 请求（返回 `Allow: POST`）
- **`409`**（状态机或并发/防重冲突）：
  - 知识库提案防重与配额：**`NO_EFFECTIVE_CHANGE`**（提案内容 `content_sha256` 与当前 active 条目完全一致，或已为 `deprecated`）、**`SLUG_ALREADY_EXISTS`**（`action="create"` 但目标 slug 已存在 active 条目）、**`DUPLICATE_PENDING_PROPOSAL`**（其他提案人已对同一 `(project_id, target_slug)` 提交待审提案，同人重复提交则幂等覆盖返 `200`）、**`PROJECT_PROPOSAL_LIMIT_EXCEEDED`**（项目待审提案达到上限 `50`）、**`RUN_PROPOSAL_LIMIT_EXCEEDED`**（单 Run 提案达到上限 `5`）、**`PROPOSAL_NOT_PENDING`**（试图审核或撤回非 `pending` 提案）
  - 研发任务、止损绳与收件箱：并发领单冲突、槽位已满、**`ANDON_ACTIVE`**（全局或项目级止损绳已拉响，阻断新领单）、**`CONFIDENT_DUPLICATE_BLOCKED`**（命中高置信重复阻断新建重复单）、**`REPRO_GATE_NOT_SATISFIED`**（强制复现门禁下未达 2 次独立复现）、`SUBMISSION_ALREADY_IN_REVIEW`、`SUBMISSION_WITHDRAWN`、`SUBMISSION_NOT_EDITABLE`、`SUBMISSION_NOT_WITHDRAWABLE`、`INVALID_SUBMISSION_TRANSITION`
  - Test Hub：`TEST_SUITE_EXISTS`、`TEST_STAGE_EXISTS`、`TEST_CASE_EXISTS`、`TEST_SUITE_DISABLED`、`PARENT_SUITE_MISMATCH`、`PARENT_NOT_BLOCKED`（对非 `blocked` 父轮次请求 `from_failed`）、`CLAIM_CONFLICT`、`EXECUTION_NOT_RUNNING`、**`EXECUTION_WAITING_FOR_HUMAN`**（定向回收处于 `waiting_for_human` 的执行项被拒）、**`EXECUTION_NOT_WAITING_FOR_HUMAN`**（对非 `waiting_for_human` 执行项调用 `resume`）、`LEASE_NOT_EXPIRED`（未过期且 `force=false`）、`EXECUTION_NOT_ATTACHABLE`（对 `pending`/`skipped`/`inherited` 传证据）、`EXECUTION_NOT_FAILED`（对非 `failed` 执行项建修复单或绑单）、`TASK_CANCELED`（试图绑定已取消 Ticket）、**`DUPLICATE_TEST_FIX_TASK`**（失败执行项已关联活跃修复单，防重拦截）
- **`413`**：`ATTACHMENT_TOO_LARGE`（问题收件箱附件 > 10MB）| `ARTIFACT_TOO_LARGE`（研发 Run 或 Test Hub 跑测证据附件 > 25MB）
- **`415`**：`UNSUPPORTED_MEDIA_TYPE` / `UNSUPPORTED_ATTACHMENT_TYPE` / `UNSUPPORTED_ARTIFACT_TYPE` / `UNSUPPORTED_ARTIFACT_CONTENT_TYPE`（非 `multipart/form-data` / `application/json`，扩展名/MIME 不在图片/视频/文本白名单内，或对二进制/图片附件请求 `/api/artifacts/:id/content` 或 `/api/test-artifacts/:id/content`）
- **`422`**（敏感扫描、派生引擎与检查点防漏测硬门禁）：
  - `SECRET_LEAK_DETECTED`（命中敏感信息扫描：API Key、`apm_*` 真实令牌、私钥、含密码连接串等）
  - `VERIFICATION_GATE_BLOCKED`（五级验证门禁或量化基线对账未通过：如 UI 任务提交 `type-check-only`、`verifier-blocked`/`verifier-failed` 或基线指标漂移超容差）
  - `IMMUTABLE_SOURCE_COORDINATES` / `REPRO_ATTEMPT_NOT_INDEPENDENT`（尝试篡改不可变来源坐标，或复现实验复用相同会话/证据集）
  - `TEST_SUITE_EMPTY`（创建 Test Run 时当前变体/范围下无任何适用用例）
  - `TEST_TEMPLATE_INVALID`（冻结快照时依赖图校验不合法）
  - `VARIANT_INHERITANCE_CYCLE` / `VARIANT_PARENT_NOT_FOUND` / `DUPLICATE_VARIANT_KEY` / `INVALID_VARIANT_OVERRIDE`
  - `DUPLICATE_CHECKPOINT_KEY` / `INVALID_WHEN_EXPRESSION` / `UNRESOLVED_TEMPLATE_PARAM`
  - `CHECKPOINT_COVERAGE_INCOMPLETE` / `CHECKPOINT_INVALID_KEY` / `CHECKPOINT_OBSERVED_INSUFFICIENT` / `CHECKPOINT_EVIDENCE_REQUIRED` / `CHECKPOINT_VERDICT_MISMATCH`
- **`429`**：`TOO_MANY_ATTEMPTS`（登录接口触发账号或 IP 频率限制）

---

## 9. 项目对话留存与自动分类归档（APM-46，按 `project_id` 隔离）

- **REST API**（所有端点强制鉴权 + `project_id` 作用域隔离 + `422 SECRET_LEAK_DETECTED` + 敏感键值/Bearer 脱敏）：
  - `POST /api/projects/:id/conversations/messages`：按 `(project_id, external_msg_id)` 幂等批量追加消息 + 0-Token 规则初标（`admin`/`orchestrator`/`worker` 允许，`member` 403）
  - `GET /api/projects/:id/conversations/messages` & `GET /api/projects/:id/conversations/messages/:messageId/context?window=3`：消息分页浏览与同项目同来源前后文回溯（四角色只读）
  - `GET /api/projects/:id/conversations/status`：消息/议题分类与状态统计（四角色只读）
  - `GET /api/projects/:id/conversations/search?q=...&category=&status=&source=&since=&until=&limit=`：FTS5 `trigram` + 中文短词 `LIKE` 混合检索（仅返议题摘要与受限片段，不返完整原文）
  - `GET /api/projects/:id/conversations/topics` & `GET /api/projects/:id/conversations/topics/:topicId`：议题列表（摘要无原文）与详情（含 N:M `excerpt`/`start_offset`/`end_offset`、修订时间线 `revisions[]` 与可选 `context_message_id` 窗口）
  - `POST /api/projects/:id/conversations/topics`、`PATCH /api/projects/:id/conversations/topics/:topicId`、`POST /api/projects/:id/conversations/topics/:topicId/merge`：创建与增量 `append`/`merge`/`replace`（递增 `version` 并写 `conversation_topic_revisions`，仅 `admin`/`orchestrator`）
  - `PATCH /api/projects/:id/conversations/topics/:topicId/status`：4 态切换（`open`/`ticketed`/`resolved`/`parked`，仅 `admin`/`orchestrator`）
  - `DELETE /api/projects/:id/conversations/topics/:topicId`：删除未转单议题（已 `ticketed` 或 `linked_task_keys` 非空返回 `409 TOPIC_TICKETED_PROTECTED`）
  - `POST /api/projects/:id/conversations/topics/:topicId/convert-ticket`：一键转结构化 Ticket 并回写 `linked_task_keys` + `status="ticketed"`（重复转单默认 `409 TOPIC_ALREADY_TICKETED`，传 `force_new=true` 可追加）
  - `POST /api/projects/:id/conversations/topics/:topicId/promote-knowledge`：一键沉淀至 `knowledge_proposals` 并回写 `linked_knowledge_proposal_id`
- **MCP 工具（3 个）**：
  - `search_project_conversations`（只读第一跳，四角色；返回议题摘要 + 独立对话绑定摘要 `target_bot`/`orca_chat_id`/`chat_status`/`last_routed_at`，支持 `chat_status` 过滤）
  - `get_conversation_topic`（只读第二跳，四角色；返回完整绑定元数据，支持 `include_routes=true` 按需展开最近路由流水）
  - `upsert_conversation_topic`（创建/增量合并、N:M 摘录挂载与可选绑定维护，仅 `admin`/`orchestrator`，`worker`/`member` 403）
- **0-Token CLI**：`skills/agent-pm/scripts/archive-chat.mjs`（子命令 `ingest`/`search`/`status`，支持 `--dry-run`、`processed_cursor` 本地增量游标与 `--json`）。

### 9.1.5 群聊对话实时拆条与独立对话路由（APM-48，仅 `source="group"`，严禁进 `get_project_snapshot`）
- **核心约束**：
  - **来源白名单**：路由规划严格仅允许 `source === "group"`；`source === "home"` 或 `source === "manual"` 一律返回 `422 ROUTE_SOURCE_NOT_ALLOWED` 拒绝；
  - **默认目标 Bot**：统一按 `<project_id>-main` 归属项目主总管（如 `agentpm-main` / `uninstaller-main` / `scenevoca-main`）；
  - **绑定状态 4 态**：`active | closed | unbound | failed`（存量 `APM-46` 议题惰性兼容默认 `null`）；
  - **路由场景 5 态**：`single_topic_new | multi_topic_split | resume_active | rebuild_closed | light_interaction_skip`；
  - **路由流水状态 5 态**：`planned | dispatched | sent | skipped | failed`；
  - **幂等锁**：`conversation_route_logs` 唯一约束 `(project_id, source_group_id, source_message_id, dedupe_topic_key)` + 事务内同消息并发多 Bot 拦截，重复请求返回 `idempotent_hit: true` / `action: "duplicate_noop"`；
  - **纯净摘录**：下发独立对话的 `dispatch_body` 仅含该议题纯净 `excerpt`（旧会话关闭/失效重建时附加精炼 `topic.summary` 接力），绝不灌入未拆分群聊原文；
  - **RBAC & 安全**：`admin`/`orchestrator` 可写绑定与路由，`worker`/`member` 写操作返 `403`（只读查询四角色开放）；全部写入强制 `assertNoSecrets` `422 SECRET_LEAK_DETECTED` + 软脱敏。
- **REST 端点（全部严格 `project_id` 隔离，跨项目 403/404）**：
  - `GET /api/projects/:id/conversations/topics/:topicId/binding`：查询议题独立对话绑定元数据（四角色只读）
  - `PUT /api/projects/:id/conversations/topics/:topicId/binding`：绑定/换绑/解绑/关闭/标失败（`action`: `bind | rebind | unbind | close | mark_failed`，仅 `admin`/`orchestrator`）
  - `POST /api/projects/:id/conversations/routes/plan`：群聊拆条路由规划与幂等占锁（支持单议题、多议题 N:M `items[]`、轻互动 `skip_light_interaction`、`dry_run: true` 无副作用预览与 `retry_failed: true` 失败重放；仅 `admin`/`orchestrator`）
  - `POST /api/projects/:id/conversations/routes/:routeLogId/result`：回写投递结果（`sent | dispatched | failed | skipped`）、新 `orca_chat_id`、`retry_count`、`error_message` 与 `receipt`，原子更新议题绑定状态（仅 `admin`/`orchestrator`）
  - `GET /api/projects/:id/conversations/routes?topic_id=&source_group_id=&source_message_id=&scenario=&status=&target_bot=&limit=&offset=`：分页查询路由流水（四角色只读）
- **新增 MCP 工具（#71 ~ #74，严格隔离 `get_project_snapshot`）**：
  - `manage_conversation_topic_binding`（仅 `admin`/`orchestrator`）
  - `plan_group_conversation_route`（仅 `admin`/`orchestrator`）
  - `record_conversation_route_result`（仅 `admin`/`orchestrator`）
  - `list_conversation_routes`（四角色只读）
- **0-Token 路由辅助 CLI**：`skills/agent-pm/scripts/route-group-chat.mjs`（子命令 `route` / `binding` / `logs`，支持 `--dry-run` / `--json` / `--stdin` / `--orca-bin`，自动调 `orca orchestration send --to bot:<project>-main --type handoff --chat <id|new> --subject "[议题标题]" --body-file - --json`，内置冷启动重试 1 次、运行期关闭会话自动按 `topic.summary` 摘要重建与失败显式告警回写）。
