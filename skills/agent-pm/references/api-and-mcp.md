# `agent-pm` MCP 工具、REST API 与 Test Hub 协同协议参考

> 对齐服务端源码：`packages/server/src/mcp.ts`、`packages/server/src/app.ts`、`packages/server/src/service.ts`、`packages/server/src/test-hub.ts`、`packages/shared/src/schemas.ts`、`packages/shared/src/artifacts.ts`、`packages/shared/src/test-hub.ts` 与 `packages/shared/src/state-machine.ts`。

---

## 1. 32 个 MCP 工具全量速查（端点：`/mcp`，Stateless POST-only Streamable HTTP）

> 服务端 `/mcp` 为**无状态仅 POST 端点**（`GET` / `DELETE` 返回 `405 Method Not Allowed` 与 `Allow: POST`），请求头需携带 `Accept: application/json, text/event-stream`、`Content-Type: application/json` 与 `Authorization: Bearer <TOKEN>`（仅接受 API Bearer Token；Web Session Cookie 访问 `/mcp` 返回 `401`）。
> `agent-pm-orchestrator` 与 `agent-pm-worker` 暴露同一套 **32 个工具 Schema**，由各自的 Bearer Token 在服务端强制执行角色 RBAC（`admin` / `orchestrator` / `worker`）与项目作用域（`project_ids`）校验；调用 `call_mcp_tool` 时务必选对 `ServerName`。

### 1.1 项目管理、研发调度审计与问题收件箱工具（#1 ~ #16）

| # | 工具名 | 推荐调用 `ServerName` | 服务端允许角色 | 关键参数 | 返回值与用途 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `list_projects` | `agent-pm-orchestrator`（或 `worker` 只读） | `admin` / `orchestrator` / `worker` | `{}` | 返回 `{ projects: ProjectDTO[] }`（仅限当前 Token `project_ids` 允许访问的项目） |
| 2 | `get_project_snapshot` | `agent-pm-orchestrator` | `admin` / `orchestrator` / `worker` | `project_id`, `capabilities?`, `host?` | 返回 `ProjectSnapshot`：容量、`active_runs`/`stale_runs`、各队列、`counts`、`pending_submissions_count`、`context_index`，以及 Test Hub `active_test_runs`、`blocked_test_runs`、`unlinked_failed_executions` |
| 3 | `get_project_context` | `agent-pm-orchestrator` / `agent-pm-worker` | `admin` / `orchestrator` / `worker` | `project_id`, `slugs?`, `tags?`, `category?` | 返回 `{ blocks: ContextBlockDTO[] }`，按需读取完整 Markdown 上下文块 |
| 4 | `upsert_project_context` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `project_id`, `slug`, `title`, `category?`, `summary`, `content`, `tags?` | 返回 `ContextBlockDTO`；新增或幂等更新上下文块（敏感扫描 `422`） |
| 5 | `create_task` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `project_id`, `title`, `description?`, `type?`, `priority?` (`0..3`), `status?` (`draft\|ready\|blocked`), `auto_dispatch?`, `acceptance_criteria?`, `required_capabilities?`, `target_repos?`, `blocked_by?`, `related_to?`, `max_retries?`, `source_submission_id?`, `reporter_name?`, `source_test_run_id?`, `source_test_execution_id?`, `source_test_case_key?`, `allow_duplicate_test_ticket?` | 返回 `TaskDTO`；原子分配 Key（如 `SV-1`），支持收件箱提交人透传及 Test Hub 失败用例双向绑定与 `409 DUPLICATE_TEST_FIX_TASK` 防重 |
| 6 | `get_task_detail` | `agent-pm-orchestrator` / `agent-pm-worker` | `admin` / `orchestrator` / `worker` | `task_key`（如 `SV-1` 或任务 UUID） | 返回 `TaskDetailResponse`：`task`（含 `source_test_*`）、`blockers_resolved`、`blocking_tasks`、`related_tasks`、`linked_test_executions`、`runs`（含完整 `artifacts`［`url`/`content_url`/`is_image`/`is_text`］及报告 `resolved_evidence_refs` 对齐映射）、`artifacts`、`events` |
| 7 | `update_task` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `task_key` + 可更新字段（含 `status`, `auto_dispatch`, `blocked_reason`） | 返回 `TaskDTO`；遵循任务状态机（`worker` 返回 `403`） |
| 8 | `claim_task` | `agent-pm-orchestrator` | `admin` / `orchestrator` / `worker` | `task_key`, `host`, `agent_name`, `conversation_id`, `branch?`, `workspace_path?`, `model?`, `lease_minutes?` | 返回 `{ task, run }`；原子 CAS 领单加锁并创建研发 Run 租约（满槽位或已被抢占返回 `409`） |
| 9 | `heartbeat_run` | `agent-pm-worker`（主控代续租用 `orchestrator`） | `admin` / `orchestrator` / `worker` | `run_id`, `phase` (`claimed\|coding\|building\|testing`), `note?`, `extend_minutes?` | 返回 `AgentRunDTO`；刷新阶段并延长研发 Run 租约过期时间 |
| 10 | `upload_run_artifact` | `agent-pm-worker` / `agent-pm-orchestrator` | `admin` / `orchestrator` / `worker` | `run_id`, `filename`, `kind?` (`build_log\|test_log\|screenshot\|diff_stat\|transcript_excerpt\|other`), `mime_type?`, 以及互斥二选一 `content_text` 或 `content_base64` | 上传研发 Run 证据附件（25MB 上限 `413`、文本/JSON/SVG 敏感信息扫描 `422`、项目作用域校验 `403`），返回 `{ artifact_id, artifact }`，可将 `artifact_id` 或 `filename` 填入 `evidence_refs` |
| 11 | `submit_run_report` | `agent-pm-worker` | `admin` / `orchestrator` / `worker` | 见第 7 节完整结构 | 返回 `{ task, run, report }`；提交结构化实测报告并流转至 `in_audit`（敏感扫描 `422`） |
| 12 | `submit_audit_verdict` | `agent-pm-orchestrator` | `admin` / `orchestrator` | 见第 8 节完整结构 | 返回 `{ task, run, verdict }`；提交三轴审计结论，`pass` 自动置 `done` + `human_verification="pending"` |
| 13 | `recover_stale_run` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `run_id`, `next_task_status` (`ready\|blocked`), `reason` | 返回 `{ task, run }`；回收僵死/异常研发 Run 并释放任务锁 |
| 14 | `list_submissions` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id?`, `status?`（默认 `pending_review`，传 `all` 查全部）, `submitted_by?`, `search?`, `sort?` (`asc\|desc`), `limit?` (`1..200`), `offset?` | 返回 `{ submissions, total, limit, offset }`，按 Token `project_ids` 严格过滤/校验 |
| 15 | `get_submission_detail` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `submission_id` | 返回单条 `SubmissionDTO`（含完整描述、附件元信息与 `download_url`） |
| 16 | `review_submission` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `submission_id`, `status`, `review_note?`, `linked_task_keys?`, `duplicate_of_task_key?`, `duplicate_of_submission_id?`, `reviewer_name?` | 返回更新后的 `SubmissionDTO`（遵循 7 态审核状态机与敏感扫描 `422`） |

### 1.2 Test Hub 流水线编排、跑测领单与多轮修复谱系工具（#17 ~ #32）

| # | 工具名 | 推荐调用 `ServerName` | 服务端允许角色 | 关键参数 | 返回值与用途 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 17 | `list_test_suites` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id` | 返回 `{ suites: TestSuiteDTO[] }`（含 `stage_count`、`case_count`） |
| 18 | `get_test_suite` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `suite_id`（套件 UUID） | 返回完整 `TestSuiteDTO`（含按 `stage_order` 排序的 `stages[]` 与按 `case_order` 排序的 `cases[]`） |
| 19 | `import_test_suites` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id`, `suites`（`1..50` 个套件树）, `prune?`（默认 `false`） | 返回 `{ project_id, prune, suites: [{ suite_id, suite_key, created, stages: {created,updated,pruned}, cases: {created,updated,pruned} }] }`；按 `suite_key/stage_key/case_key` 幂等 Upsert，校验 `failure_policy`、`depends_on` DAG 与敏感扫描（`400`/`422`） |
| 20 | `export_test_suites` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id`, `suite_id?`（UUID 或 `suite_key`） | 返回 `{ format: "agent-pm.test-suites/v1", exported_at, project_id, suites }`，可直接回传 `import_test_suites` |
| 21 | `delete_test_suite` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `suite_id`（套件 UUID） | 返回 `{ deleted: true, id }`；删除模板不影响既有 Test Run 已冻结的快照 |
| 22 | `create_test_run` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id`, `suite_id`（UUID 或 `suite_key`）, `artifact` (`{ version, build_number?, channel?, installer_url?, sha256?, commits? }`), `round?`, `parent_run_id?`, `rerun_mode?` (`full\|from_failed`), `note?` | 返回 `TestRunStatusResponse`；冻结当前启用阶段与用例快照，原子分配唯一 `test_task_id`（`TR-<KEY_PREFIX>-<SEQ>`）；禁用套件返 `409 TEST_SUITE_DISABLED`，无启用用例返 `422 TEST_SUITE_EMPTY` |
| 23 | `list_test_runs` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id`, `suite_id?`（UUID 或 `suite_key`）, `status?` (`queued\|running\|blocked\|passed\|passed_with_warnings`), `limit?` (`1..200`, 默认 `50`) | 返回 `{ runs: TestRunDTO[] }`（按 `seq DESC` 倒序，每条附带 `counts` 执行统计） |
| 24 | `get_test_run_status` | `agent-pm-orchestrator` / `agent-pm-worker` | `admin` / `orchestrator` / **`worker`** | `test_task_id`（`TR-<PREFIX>-<SEQ>` 或 Run UUID，大小写不敏感） | 返回 `TestRunStatusResponse`：包含 `run`、`release_qualified`、`warnings_summary`、`progress`、`current_stage_key`、分组 `stages[].executions[]`、`warnings`、`failures`、`pending_block`、`blocked`、`stale_executions`、`artifacts` |
| 25 | `claim_next_test_case` | `agent-pm-worker` | `admin` / `orchestrator` / **`worker`** | `test_task_id`, `agent_name`, `host`, `capabilities?` (`string[]`), `lease_minutes?` (`1..240`) | 返回 `ClaimTestCaseResponse`：`status` 为 `assigned`（附带 `execution` 与 `artifact`）\| `wait_dependencies`（附带 `reason` 与 `waiting_on`）\| `pipeline_blocked`（附带 `blocked`）\| `run_completed` |
| 26 | `heartbeat_test_execution` | `agent-pm-worker` | `admin` / `orchestrator` / **`worker`** | `execution_id`, `phase_note?`, `extend_minutes?` (`1..240`) | 返回 `{ execution: TestExecutionDTO, run_status: TestRunStatus, should_abort: boolean }`；非 `running` 状态返 `409 EXECUTION_NOT_RUNNING`；当 `run_status === "blocked"` 时 `should_abort: true` |
| 27 | `report_test_result` | `agent-pm-worker` | `admin` / `orchestrator` / **`worker`** | `execution_id`, `result` (`passed\|warning\|failed`), `summary`, `error_detail?`, `metrics?`, `artifact_ids?` (`string[]`) | 返回 `{ execution: TestExecutionDTO, run: TestRunDTO, blocked: TestRunBlockedDetail \| null }`；自动推进阶段与整轮状态机，敏感信息返 `422`，非法 `artifact_ids` 返 `400 INVALID_ARTIFACT_IDS` |
| 28 | `recover_stale_test_execution` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `execution_id?`, `test_task_id?`（二选一）, `action?` (`requeue\|fail`, 默认 `requeue`), `force?`（默认 `false`）, `reason` | 返回 `{ recovered: TestExecutionDTO[], run: TestRunDTO \| null }`；单条未过期且 `force=false` 时返 `409 LEASE_NOT_EXPIRED`；`attempt >= 3` 或 `action="fail"` 自动记为 `failed` |
| 29 | `upload_test_artifact` | `agent-pm-worker` | `admin` / `orchestrator` / **`worker`** | `execution_id`, `filename`, `mime_type?`, `kind?` (`screenshot\|storyboard\|video\|log\|report_json\|other`), `content_base64` | 返回 `{ artifact: TestArtifactDTO }`（含 `id`、`sha256`、`download_url`）；单文件上限 **25MB**（`413`），空文件 `400 EMPTY_ARTIFACT`，非法扩展名 `415 UNSUPPORTED_ARTIFACT_TYPE`，文本类自动敏感扫描（`422`） |
| 30 | `link_test_execution_task` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `execution_id`, `task_key`, `note?` | 返回 `{ execution, task_key, linked_task_keys, already_linked }`；将已有修复 Ticket 双向绑定到 `failed` 执行项（支持多条并行同根因失败共享同一修复单；非 `failed` 返 `409 EXECUTION_NOT_FAILED`，已取消单返 `409 TASK_CANCELED`） |
| 31 | `rerun_test_run` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id?`, `parent_run_id`（Run UUID 或 `TR-<PREFIX>-<SEQ>`）, `rerun_mode?` (`full\|from_failed`, 默认 `full`), `round?`, `note?`, `artifact?`, `version?`, `build_number?`, `channel?`, `installer_url?`, `sha256?`, `commits?` | 返回新轮次的 `TestRunStatusResponse`；自动继承 `suite_id` 与 `root_run_id`、`round = parent.round + 1`；`from_failed` 要求父 Run 为 `blocked`（否则返 `409 PARENT_NOT_BLOCKED`） |
| 32 | `get_test_run_lineage` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` `403`） | `project_id`, `root_run_id?`（Run UUID 或任意轮次 `TR-KEY`）, `version?`, `suite_id?`（`root_run_id` 与 `version` 至少传一个） | 返回 `TestRunLineageResponse`：串联 R1 失败项、关联修复 Ticket 实时状态（`status`、`human_verification`）、R2..RN 重测结果、`warnings_summary` 与 `release_qualified` 门禁结论 |

### 1.3 `get_project_snapshot` 扩展字段详解

`get_project_snapshot`（MCP）与 `GET /api/projects/:id/snapshot`（REST）除常规 `capacity`、`queues`、`counts`、`context_index` 外，包含以下高价值感知字段：

- **`pending_submissions_count`（`number`）**：处于 `pending_review` 状态的问题收件箱条目数。
- **`active_runs` / `stale_runs` 轻量任务预览字段**：`task_title`、`task_type`、`task_priority`、`task_summary`、`task_reporter_name`。
- **`active_test_runs`（`ActiveTestRunSnapshotDTO[]`）**：当前项目所有处于 `queued` 或 `running` 状态的 Test Run，每项含 `test_run_id`、`test_task_id`、`root_run_id`、`suite_id`、`suite_key`、`suite_name`、`status`、`round`、`rerun_mode`、`version`、`build_number`、`channel`、`current_stage`、`current_stage_name`、`progress`（`total`/`finished`/`percent`/`counts`）、`stale_executions_count`、`pending_block`（是否处于并行 `finish_stage_then_block` 收敛阻断中）。
- **`blocked_test_runs`（`BlockedTestRunSnapshotDTO[]`）**：当前处于 `blocked` **且尚未发起任何子轮次重测**（`child_test_task_ids` 为空）的阻断测试单，含 `test_task_id`、`round`、`version`、`blocked_stage_key`、`mode`、`failure_policy`、`blocked_reason`、`failed_count`、`unlinked_failed_count`、`failed_case_keys`、`linked_task_keys`、`blocked_at`。（注：一旦发起 Round N+1 重测，父轮次自动从 `blocked_test_runs` 退场，避免主控重复触发重测。）
- **`unlinked_failed_executions`（`UnlinkedFailedExecutionSnapshotDTO[]`）**：所属 `root_run_id` 版本谱系**尚未达成 `release_qualified`** 且**尚未绑定任何修复 Ticket**（`linked_task_keys` 为空）的全部 `failed` 执行项，含 `execution_id`、`test_run_id`、`test_task_id`、`root_run_id`、`round`、`suite_key`、`stage_key`、`case_key`、`case_title`、`summary`、`error_detail`、`artifact_ids`、`artifact_urls`、`version`、`build_number`、`channel`、`commits`、`finished_at`。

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
| 项目态势快照 | `GET /api/projects/:id/snapshot?capabilities=web,ios&host=...` | `admin` / `orchestrator` / `member` / `worker`（受 `project_ids` 约束；含 `pending_submissions_count`、`active_runs`/`stale_runs` 轻量预览字段与 Test Hub 态势） |
| 上下文块读 / 写 / 删 | `GET /api/projects/:id/contexts?slugs=...&tags=...&category=...`、`PUT /api/projects/:id/contexts/:slug`、`DELETE /api/projects/:id/contexts/:slug` | 读全角色；写/删限 `admin`/`orchestrator` |
| 查询 / 创建任务 | `GET /api/projects/:id/tasks?status=...&human_verification=...&type=...&reporter=...&search=...`、`POST /api/projects/:id/tasks` | 读全角色；创建限 `admin`/`orchestrator`（支持 `source_submission_id`、`reporter_name` 与 `source_test_*`，返回 `201`） |
| 任务详情 / 更新 / 删除 | `GET /api/tasks/:key`、`PATCH /api/tasks/:key`、`DELETE /api/tasks/:key` | 详情含 `linked_test_executions`、完整 `artifacts` 及 `resolved_evidence_refs`；更新限 `admin`/`orchestrator`；删除仅限 `admin` |
| 原子领单 / 真机反馈 | `POST /api/tasks/:key/claim`、`POST /api/tasks/:key/feedback` | 领单限 `admin`/`orchestrator`/`worker`（`201`）；真机反馈仅限 `admin`（`action`: `verified` / `reopen` / `file_bug`） |
| 研发 Run 心跳 / 回收 / 报告 / 审计 | `POST /api/runs/:runId/heartbeat`、`POST /api/runs/:runId/recover`、`POST /api/runs/:runId/report`、`POST /api/runs/:runId/audit` | 心跳/报告限 `admin`/`orchestrator`/`worker`；回收/审计限 `admin`/`orchestrator`（严格 Schema + 敏感扫描 `422`） |
| 上传 / 下载研发 Run 证据附件 | `POST /api/runs/:runId/artifacts`、`GET /api/artifacts/:id` | 上传限 `admin`/`orchestrator`/`worker`（上限 **25MB** `413`，支持 `multipart/form-data` 或 JSON `content_text`/`content_base64`，文本/JSON/SVG 自动敏感扫描 `422`）；读取兼容 Cookie（`admin`/`member`）与 Bearer Token（按 `project_ids` 隔离，越权 `403`）；安全图片（`png/jpeg/webp/gif`）默认 `inline` + `X-Content-Type-Options: nosniff`，`?download=1` 触发 `attachment`，`svg` 强制 `attachment` 防 XSS，附带 `X-Content-SHA256` |
| 大日志/文本分页读取 | `GET /api/artifacts/:id/content?page=1&page_size=200&tail=true&q=...` | 兼容 Cookie（`admin`/`member`）与 Bearer Token（`admin`/`orchestrator`/`worker`），越权 `403`；支持 `page`（1-based）、`page_size`（默认 200，上限 1000 自动裁剪）、`tail=true`（直达尾页）、`q`（关键词过滤并保留原始行号 `line_number`）；流式按行读取防爆内存，非文本/二进制附件返回 `415 UNSUPPORTED_ARTIFACT_CONTENT_TYPE` |

### 2.2 问题收件箱（Submissions）与附件接口

| 能力 | 方法与路径 | 允许角色 | 关键参数与返回 |
| :--- | :--- | :--- | :--- |
| 项目 / 跨项目收件箱列表 | `GET /api/projects/:id/submissions`、`GET /api/submissions` | `admin` / `orchestrator` / `member`（`worker` `403`） | Query：`project_id?`、`status`（默认 `pending_review`，支持逗号分隔或 `all`/`*`）、`submitted_by`、`mine=true\|1`、`search`、`sort=asc\|desc`、`limit`（`1..200`）、`offset`。返回 `{ submissions, total, limit, offset }`。 |
| 提交 / 编辑 / 撤回问题 | `POST /api/projects/:id/submissions`、`POST /api/submissions`、`PATCH /api/submissions/:id`、`POST /api/submissions/:id/withdraw` | 新建限 `admin`/`orchestrator`/`member`；编辑/撤回仅限原提交人且 `pending_review` | 新建返回 `201 SubmissionDTO`；非 `pending_review` 编辑/撤回返 `409`。 |
| 单条详情 / 审核回写 | `GET /api/submissions/:id`、`POST /api/submissions/:id/review` | 详情限 `admin`/`orchestrator`/`member`；审核仅限 `admin`/`orchestrator` | `rejected` 时 `review_note` 必填非空（`400`）；重复置 `in_review` 返 `409 SUBMISSION_ALREADY_IN_REVIEW`。 |
| 上传 / 删除 / 下载问题附件 | `POST /api/submissions/:id/attachments`、`DELETE /api/submissions/:id/attachments/:attachmentId`、`GET /api/submission-attachments/:id` | 上传/删除限原提交人或 `admin`（`pending_review`）；下载限 `admin`/`orchestrator`/`member` | 单文件上限 **10MB**（`413`）；仅限图片与文本日志（`415`）；文本敏感扫描（`422`）。 |

### 2.3 Test Hub 流水线模板、跑测调度、缺陷关联与版本谱系接口（30 个端点）

#### A. 流水线模板管理与 JSON 批量导入导出（14 个端点）

| 能力 | 方法与路径 | 允许角色 | 请求参数 / Body 与返回值 |
| :--- | :--- | :--- | :--- |
| 列出项目测试套件 | `GET /api/projects/:id/test-suites` | `admin` / `orchestrator` / `member`（`worker` `403`） | 返回 `200 { suites: TestSuiteDTO[] }`（按 `suite_key ASC` 排序，含 `stage_count`、`case_count`）。 |
| 新建测试套件 | `POST /api/projects/:id/test-suites` | `admin` / `orchestrator` | Body：`{ suite_key, name, description?, default_rerun_mode?: "full"\|"from_failed", enabled?: boolean }`。返回 `201 TestSuiteDTO`；重名返 `409 TEST_SUITE_EXISTS`。 |
| JSON 幂等批量导入 | `POST /api/projects/:id/test-suites/import` | `admin` / `orchestrator` | Body：`{ suites: ImportTestSuiteInput[], prune?: boolean }`。按 `suite_key` / `stage_key` / `case_key` 幂等 Upsert；`prune=true` 时清理该套件下未出现在本次 JSON 中的旧阶段与旧用例；校验重复 Key（`400 DUPLICATE_KEY`）、失败策略（`400 INVALID_FAILURE_POLICY`）、依赖 DAG（`400 INVALID_DEPENDENCY`）及敏感信息（`422`）。 |
| 导出项目套件 JSON | `GET /api/projects/:id/test-suites/export?suite_id=...` | `admin` / `orchestrator` / `member` | 可选 `suite_id` 支持套件 UUID 或 `suite_key`。返回 `200 { format: "agent-pm.test-suites/v1", exported_at, project_id, suites }`。 |
| 获取单个套件详情 | `GET /api/test-suites/:suiteId` | `admin` / `orchestrator` / `member` | `:suiteId` 为套件 UUID。返回 `200 TestSuiteDTO`（含完整 `stages[].cases[]`）。 |
| 按套件 ID 导出 JSON | `GET /api/test-suites/:suiteId/export` | `admin` / `orchestrator` / `member` | `:suiteId` 为套件 UUID。返回 `agent-pm.test-suites/v1` 导出结构。 |
| 更新 / 删除测试套件 | `PATCH /api/test-suites/:suiteId`、`DELETE /api/test-suites/:suiteId` | `admin` / `orchestrator` | `PATCH` 可改 `name`、`description`、`default_rerun_mode`、`enabled`；`DELETE` 返回 `{ deleted: true, id }`（既有 Test Run 保留冻结快照不受影响）。 |
| 新建测试阶段 | `POST /api/test-suites/:suiteId/stages` | `admin` / `orchestrator` | Body：`{ stage_key, name, stage_order?, mode: "serial"\|"parallel", failure_policy?, enabled? }`。`serial` 仅支持 `block_immediately`（默认）；`parallel` 支持 `finish_stage_then_block`（默认）或 `fail_fast`；非法组合返 `400 INVALID_FAILURE_POLICY`，重名返 `409 TEST_STAGE_EXISTS`。返回 `201 TestStageDTO`。 |
| 更新 / 删除测试阶段 | `PATCH /api/test-stages/:stageId`、`DELETE /api/test-stages/:stageId` | `admin` / `orchestrator` | 修改 `mode` 未显式指定 `failure_policy` 时自动重置为新模式的默认策略，并重验套件依赖 DAG。 |
| 新建测试用例 | `POST /api/test-stages/:stageId/cases` | `admin` / `orchestrator` | Body：`{ case_key, title, feature_tags?, priority? (0..3), enabled?, case_order?, depends_on?, required_capabilities?, instructions?, expected_criteria?: { passed?, warning?, failed? }, lease_minutes? (1..240\|null) }`。校验依赖不可指向后置阶段、串行不可指向同阶段后置用例、并行同阶段无环（否则返 `400 INVALID_DEPENDENCY`），重名返 `409 TEST_CASE_EXISTS`。返回 `201 TestCaseDTO`。 |
| 更新 / 删除测试用例 | `PATCH /api/test-cases/:caseId`、`DELETE /api/test-cases/:caseId` | `admin` / `orchestrator` | 更新后自动校验依赖图合法性；删除返回 `{ deleted: true, id }`。 |

#### B. Test Run 创建、状态查询、领单调度、多轮重测与版本谱系（10 个端点）

| 能力 | 方法与路径 | 允许角色 | 请求参数 / Body 与返回值 |
| :--- | :--- | :--- | :--- |
| 列出项目 Test Run | `GET /api/projects/:id/test-runs?suite_id=...&status=...&limit=...` | `admin` / `orchestrator` / `member`（`worker` `403`） | `suite_id` 支持 UUID 或 `suite_key`；`status` 为 5 态之一；`limit` `1..200`（默认 `50`）。返回 `200 { runs: TestRunDTO[] }`（含 `counts`）。 |
| 创建 Test Run（冻结快照） | `POST /api/projects/:id/test-runs` | `admin` / `orchestrator` | Body：`{ suite_id (UUID 或 suite_key), artifact: { version, build_number?, channel?, installer_url?, sha256?, commits? }, round?, parent_run_id?, rerun_mode?, note? }`。冻结启用阶段与用例，分配 `TR-<KEY_PREFIX>-<SEQ>`，返回 `201 TestRunStatusResponse`。 |
| 查询单轮实时状态（双路由别名） | `GET /api/test-runs/:testTaskId`、`GET /api/test-runs/:testTaskId/status` | `admin` / `orchestrator` / `member` / **`worker`** | `:testTaskId` 支持 `TR-<PREFIX>-<SEQ>`（大小写不敏感）或 Run UUID。返回 `200 TestRunStatusResponse`。 |
| 原子领取下一条可执行用例 | `POST /api/test-runs/:testTaskId/claim` | `admin` / `orchestrator` / **`worker`**（`member` `403`） | Body：`{ agent_name, host, capabilities?: string[], lease_minutes?: 1..240 }`。返回 `200 ClaimTestCaseResponse`（`status`: `assigned` \| `wait_dependencies` \| `pipeline_blocked` \| `run_completed`）。 |
| 批量回收本轮过期租约 | `POST /api/test-runs/:testTaskId/recover-stale` | `admin` / `orchestrator` | Body：`{ action?: "requeue"\|"fail", force?: boolean, reason }`。返回 `200 { recovered: TestExecutionDTO[], run: TestRunDTO \| null }`。 |
| 发起 Round N+1 重测（按父 Run 路由） | `POST /api/test-runs/:testTaskId/rerun` | `admin` / `orchestrator` | Body（可选）：`{ rerun_mode?: "full"\|"from_failed", round?, note?, artifact?, version?, build_number?, channel?, installer_url?, sha256?, commits? }`。自动继承 `suite_id` 与 `root_run_id`、`round = parent.round + 1`，返回 `201 TestRunStatusResponse`。 |
| 发起 Round N+1 重测（按项目路由） | `POST /api/projects/:id/test-runs/rerun` | `admin` / `orchestrator` | Body 同上且必填 `parent_run_id`（支持 UUID 或 `TR-KEY`；跨项目返 `403 PROJECT_SCOPE_DENIED`）。返回 `201 TestRunStatusResponse`。 |
| 查询版本 / 根轮次测试谱系 | `GET /api/projects/:id/test-runs/lineage?root_run_id=...&version=...&suite_id=...` | `admin` / `orchestrator` / `member`（`worker` `403`） | `root_run_id`（支持任意轮次 `TR-KEY` 或 UUID）与 `version` 至少传一个（否则返 `400 VALIDATION_ERROR`）。返回 `200 TestRunLineageResponse`。 |
| 按单轮 ID 反查所属完整谱系 | `GET /api/test-runs/:testTaskId/lineage` | `admin` / `orchestrator` / `member`（`worker` `403`） | 自动解析 `:testTaskId` 对应的 `root_run_id` 并返回 `200 TestRunLineageResponse`。 |

#### C. 用例执行心跳、结果上报、缺陷绑单与跑测证据附件（6 个端点）

| 能力 | 方法与路径 | 允许角色 | 请求参数 / Body 与返回值 |
| :--- | :--- | :--- | :--- |
| 跑测执行心跳续租 | `POST /api/test-executions/:executionId/heartbeat` | `admin` / `orchestrator` / **`worker`** | Body：`{ phase_note?, extend_minutes?: 1..240 }`。返回 `200 { execution, run_status, should_abort }`（当 `run_status === "blocked"` 时 `should_abort: true`；非 `running` 返 `409 EXECUTION_NOT_RUNNING`）。 |
| 上报单条用例跑测结果 | `POST /api/test-executions/:executionId/report` | `admin` / `orchestrator` / **`worker`** | Body：`{ result: "passed"\|"warning"\|"failed", summary, error_detail?, metrics?, artifact_ids?: string[] }`。返回 `200 { execution, run, blocked }`。 |
| 回收单条跑测执行租约 | `POST /api/test-executions/:executionId/recover` | `admin` / `orchestrator` | Body：`{ action?: "requeue"\|"fail", force?: boolean, reason }`。未过期且 `force !== true` 时返 `409 LEASE_NOT_EXPIRED`。 |
| 手动关联既有修复 Ticket | `POST /api/test-executions/:executionId/link-task` | `admin` / `orchestrator` | Body：`{ task_key, note? }`。双向写入 `test_executions.linked_task_keys` 并按需回填 `tasks.source_test_*`；幂等返回 `200 { execution, task_key, linked_task_keys, already_linked }`（非 `failed` 执行项返 `409 EXECUTION_NOT_FAILED`，已取消任务返 `409 TASK_CANCELED`，跨项目任务返 `400 TASK_PROJECT_MISMATCH`）。 |
| 上传跑测证据附件 | `POST /api/test-executions/:executionId/artifacts` | `admin` / `orchestrator` / **`worker`** | 支持 `multipart/form-data`（`file` + 可选 `kind`、`filename`）或 `application/json`（`{ filename, mime_type?, kind?, content_base64 }`）。`kind`：`screenshot\|storyboard\|video\|log\|report_json\|other`；单文件上限 **25MB**（`413 ARTIFACT_TOO_LARGE`）；仅允许图片（`.png/.jpg/.jpeg/.webp/.gif/.bmp`）、视频（`.mp4/.webm/.mov/.mkv`）与文本/日志/报告（`.log/.txt/.md/.json/.csv/.xml/.yaml/.yml/.har/.crash/.ips/.trace/.html`），其余返 `415 UNSUPPORTED_ARTIFACT_TYPE`；`pending`/`skipped`/`inherited` 执行项禁止挂载（`409 EXECUTION_NOT_ATTACHABLE`）；文本类自动敏感扫描（`422`）。返回 `201 { artifact: TestArtifactDTO }`。 |
| 下载跑测证据附件 | `GET /api/test-artifacts/:id` | `admin` / `orchestrator` / `member` / **`worker`** | 校验所属项目 `project_ids`（越权 `403 PROJECT_SCOPE_DENIED`）。图片与视频返回 `Content-Disposition: inline`，文本/日志返回 `attachment`（所有文本强制以纯文本/JSON MIME 返回，杜绝主动 HTML 执行），附带 `X-Content-Type-Options: nosniff` 与 `X-Content-SHA256`。 |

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

### 4.2 Test Hub 状态机流转图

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
- **`TestExecutionStatus`（6 态）**：`pending` → `running`（被 `claim_next_test_case` 认领；租约过期且 `attempt < 3` 时回收退回 `pending`）→ 终态 `passed` | `warning` | `failed`（上报失败，或租约过期 `attempt >= 3` / `action="fail"`）| `skipped`（`skip_reason` 为 `pipeline_blocked`、`dependency_failed:<case_key>` 或 `lease_expired_after_block`）。（注：`from_failed` 继承项创建即处于只读终态 `passed`/`warning` 且 `inherited: true`。）
- **`ClaimTestCaseStatus`（4 态返回值）**：`assigned` | `wait_dependencies` | `pipeline_blocked` | `run_completed`。

### 4.3 Test Hub 角色与 `project_ids` 作用域权限矩阵

| 操作类别 | 具体端点 / MCP 工具 | `admin` | `orchestrator` | `member`（Web 会话） | `worker` | 越权项目（不在 `project_ids`） |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **套件模板读取与导出** | `list_test_suites`, `get_test_suite`, `export_test_suites` 及对应 `GET` REST | 允许 | 允许 | 允许（仅 REST） | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |
| **套件/阶段/用例写操作与批量导入** | `import_test_suites`, `delete_test_suite` 及 Suite/Stage/Case `POST/PATCH/DELETE` | 允许 | 允许 | **`403 FORBIDDEN`** | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |
| **发起 Test Run 与多轮重测** | `create_test_run`, `rerun_test_run` 及对应 `POST` REST | 允许 | 允许 | **`403 FORBIDDEN`** | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |
| **项目 Test Run 列表与版本谱系** | `list_test_runs`, `get_test_run_lineage` 及 `/test-runs`, `/lineage` `GET` REST | 允许 | 允许 | 允许（仅 REST） | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |
| **查询单轮实时状态与下载跑测证据** | `get_test_run_status`, `GET /api/test-runs/:testTaskId[/status]`, `GET /api/test-artifacts/:id` | 允许 | 允许 | 允许（仅 REST） | **允许** | **`403 PROJECT_SCOPE_DENIED`** |
| **跑测领单 / 心跳 / 上传证据 / 上报结果** | `claim_next_test_case`, `heartbeat_test_execution`, `upload_test_artifact`, `report_test_result` 及对应 `POST` REST | 允许 | 允许 | **`403 FORBIDDEN`** | **允许** | **`403 PROJECT_SCOPE_DENIED`** |
| **回收过期租约与缺陷双向绑单** | `recover_stale_test_execution`, `link_test_execution_task`, `create_task(source_test_*)` | 允许 | 允许 | **`403 FORBIDDEN`** | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |

> 说明：`/mcp` 端点强制要求 `Authorization: Bearer <API_TOKEN>`（Web Session Cookie 访问 `/mcp` 直接返回 `401 UNAUTHORIZED`）；REST `/api/*` 同时支持 Bearer Token 与 Web Session Cookie。

---

## 5. AI 跑测 Worker 协同协议（Test Runner Worker Protocol）

### 5.1 标准跑测循环（凭 `test_task_id` 自驱动执行）

跑测 Worker（物理机、macOS/Windows 测试 VM 或容器内的执行 Agent）仅使用 **`agent-pm-worker` MCP**（或 `worker` 角色 Bearer Token），接收到主控或发版流水线传入的 `test_task_id`（如 `TR-SV-1`）后，严格按以下状态循环执行：

```mermaid
flowchart TD
    Start(["收到 test_task_id (如 TR-SV-1)"]) --> Claim["调用 claim_next_test_case\n(test_task_id, agent_name, host, capabilities)"]
    Claim --> Branch{"检查返回 status"}

    Branch -- "assigned" --> Exec["读取 artifact 构建信息与\nexecution.snapshot (instructions + expected_criteria)"]
    Exec --> RunTest["安装/启动被测包执行用例\n长耗时期间定时调 heartbeat_test_execution"]
    RunTest --> CheckAbort{"heartbeat 返回\nshould_abort == true?"}
    CheckAbort -- "是 (如 fail_fast 已阻断)" --> AbortClean["中止当前本地测试并清理环境"] --> ExitBlocked(["干净退出跑测循环"])
    CheckAbort -- "否" --> Upload["调 upload_test_artifact 上传截图/分镜/录屏/日志\n收集返回的 artifact.id 列表"]
    Upload --> Report["对照 expected_criteria 调 report_test_result\n(passed | warning | failed + summary + artifact_ids)"]
    Report --> NextCheck{"report 返回\nrun.status == blocked?"}
    NextCheck -- "是" --> ExitBlocked
    NextCheck -- "否" --> Claim

    Branch -- "wait_dependencies" --> WaitReason{"检查 reason"}
    WaitReason -- "capability_mismatch 且本机无其他匹配能力" --> ExitCap(["如无其他可跑阶段/能力，按调度约定退避或退出"])
    WaitReason -- "serial_in_progress / depends_on_pending /\nparallel_stage_converging / stage_converging_to_block" --> Backoff["非阻塞定时器退避等待 (如 10~20s)"] --> Claim

    Branch -- "pipeline_blocked" --> ExitBlocked
    Branch -- "run_completed" --> ExitDone(["测试轮次已完成 (passed / passed_with_warnings)\n干净退出跑测循环"])
```

关键执行细则：
1. **严格依据冻结快照判定**：始终读取 `claim_next_test_case` 返回的 `execution.snapshot.instructions` 与 `execution.snapshot.expected_criteria`（`passed` / `warning` / `failed` 三档标准）及 `artifact`（`version`、`build_number`、`installer_url`、`sha256`），严禁自行臆测通过标准。
2. **先传证据、再交结果**：所有截图（`screenshot`）、分镜拼图（`storyboard`）、录屏（`video`）、运行日志（`log`）或结构化指标（`report_json`）先通过 `upload_test_artifact`（MCP Base64 JSON，或大体积视频走 REST `multipart/form-data` `POST /api/test-executions/:executionId/artifacts`）上传，将返回的 `artifact.id` 数组填入 `report_test_result.artifact_ids`。**任何失败（`failed`）或告警（`warning`）用例必须附上可核查的日志/截图证据与清晰 `summary` / `error_detail`**，且日志须先脱敏（含密钥/Token 会触发 `422 SECRET_LEAK_DETECTED`）。
3. **`wait_dependencies` 细分原因（`reason`）说明**：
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

### 5.3 跑测 Worker 脱敏 `curl` 与 MCP JSON-RPC 示例

```bash
export AGENT_PM_URL="http://127.0.0.1:3200"
export AGENT_PM_WORKER_TOKEN="<WORKER_TOKEN>"

# 1. 原子领取下一条可执行测试用例（REST）
curl -fsS -X POST "${AGENT_PM_URL}/api/test-runs/TR-SV-1/claim" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "agent_name": "mac-test-runner-01",
    "host": "mac-vm-01",
    "capabilities": ["macos", "desktop-ui"],
    "lease_minutes": 20
  }'

# 2. 执行期间发送心跳续租（检查返回 should_abort）
curl -fsS -X POST "${AGENT_PM_URL}/api/test-executions/<EXECUTION_ID>/heartbeat" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"phase_note": "已完成安装包挂载，正在采集首屏渲染耗时", "extend_minutes": 20}'

# 3a. 上传跑测证据（REST multipart/form-data，适合截图/录屏/大日志，上限 25MB）
curl -fsS -X POST "${AGENT_PM_URL}/api/test-executions/<EXECUTION_ID>/artifacts" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" \
  -F "kind=screenshot" \
  -F "file=@/tmp/cold-boot-screen.png;type=image/png"

# 3b. 或通过 MCP JSON-RPC 上传 Base64 跑测证据（upload_test_artifact）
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
        "filename": "cold-boot.log",
        "mime_type": "text/plain",
        "content_base64": "W0lORk9dIGNvbGQgYm9vdCBmaW5pc2hlZCBpbiAyMzIwbXMK"
      }
    }
  }'

# 4. 通过 MCP JSON-RPC 上报用例测试结果（report_test_result: passed | warning | failed）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_WORKER_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 11,
    "method": "tools/call",
    "params": {
      "name": "report_test_result",
      "arguments": {
        "execution_id": "<EXECUTION_ID>",
        "result": "warning",
        "summary": "冷启动成功但耗时 2320ms（落入 2000~3500ms 告警区间）",
        "metrics": { "cold_boot_ms": 2320 },
        "artifact_ids": ["<TEST_ARTIFACT_ID>"]
      }
    }
  }'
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
1. **Step 1 — 态势巡检（零轮询大表）**：
   - 调用 `get_project_snapshot(project_id)`：
     - 若 `active_test_runs` 中存在 `stale_executions_count > 0`，按需调用 `recover_stale_test_execution` 回收僵死跑测租约；
     - 若 `blocked_test_runs` 或 `unlinked_failed_executions` 非空，进入失败分诊闭环。
2. **Step 2 — 失败用例自动建单与同根因归并（防重闭环）**：
   - 遍历 `unlinked_failed_executions`（每项直接携带 `execution_id`、`test_task_id`、`stage_key`、`case_key`、`summary`、`error_detail`、`artifact_urls`、`version`、`commits`），必要时读取对应日志/截图证据做根因归类：
     - **独立根因**：调用 `create_task(project_id, type="bug", priority=0|1, title=..., description=..., acceptance_criteria=[...], source_test_execution_id="<EXEC_ID>")`。服务端原子完成双向绑定；若并发循环尝试对同一失败项重复建单，服务端默认以 **`409 DUPLICATE_TEST_FIX_TASK`** 拦截；
     - **同根因合并**：例如并行阶段 `finish_stage_then_block` 同时跑出 3 条因同一底层模块崩溃导致的失败，对第 1 条调 `create_task` 拿到 `SV-20` 后，对第 2、3 条调 `link_test_execution_task(execution_id, task_key="SV-20", note="共享同一根因")`。绑定后 `unlinked_failed_executions` 清零，且研发 Worker 读取 `get_task_detail("SV-20")` 时可在 `linked_test_executions` 中一次看到全部 3 条受影响用例。
3. **Step 3 — 研发修复、三轴审计与重新出包**：
   - 正常通过 `claim_task` 派发研发 Worker 修复缺陷、本地编译并补齐回归测试，经主控 `submit_audit_verdict(decision="pass")` 自动流转至 `done`；
   - 通过 `get_test_run_lineage(project_id, root_run_id)` 确认 `all_linked_tasks_resolved === true` 且 `unlinked_failed_count === 0`，随后由打包流水线或人工打出包含修复提交的新构建包（新 `build_number` / `installer_url` / `sha256` / `commits`）。**切勿在未出新包时拿旧构建空跑重测。**
4. **Step 4 — 发起 Round N+1 重测并核验发版门禁**：
   - 调用 `rerun_test_run(parent_run_id="<上一轮 TR-KEY>", rerun_mode="full"|"from_failed", version=..., build_number=..., installer_url=..., commits=[...])`：
     - 快速验证深层阶段修复时，可先用 `rerun_mode: "from_failed"`（只读继承阻塞阶段之前的已通过阶段快照，省去漫长前置阶段）；
     - 最终候选发版封板时，使用默认的 `rerun_mode: "full"` 做完整全量回归；
   - 派发跑测 Worker 针对新返回的 `TR-<PREFIX>-<SEQ>` 执行跑测；
   - 调用 `get_test_run_lineage(project_id, root_run_id | version)` 检查全链路谱系：确认 `release_qualified === true`（最新轮次状态为 `passed` 或 `passed_with_warnings`），并将 `warnings_summary` 完整呈交人类负责人做发版前最终确认。

### 6.2 Orchestrator Test Hub 脱敏 `curl` 与 MCP JSON-RPC 示例

```bash
export AGENT_PM_URL="http://127.0.0.1:3200"
export AGENT_PM_TOKEN="<ORCHESTRATOR_TOKEN>"

# 1. 幂等批量导入测试套件流水线（REST）
curl -fsS -X POST "${AGENT_PM_URL}/api/projects/<PROJECT_ID>/test-suites/import" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "prune": false,
    "suites": [
      {
        "suite_key": "desktop-release-gate",
        "name": "桌面端正式版发版流水线",
        "default_rerun_mode": "full",
        "stages": [
          {
            "stage_key": "stage-install-serial",
            "name": "安装与冷启动冒烟（串行即阻断）",
            "stage_order": 10,
            "mode": "serial",
            "failure_policy": "block_immediately",
            "cases": [
              {
                "case_key": "clean-install-boot",
                "title": "全新安装并冷启动进入主界面",
                "priority": 0,
                "required_capabilities": ["macos"],
                "instructions": "卸载旧版后静默安装新包，冷启动应用并记录首屏耗时。",
                "expected_criteria": {
                  "passed": "首屏正常渲染且耗时 < 2000ms",
                  "warning": "首屏正常渲染但耗时介于 2000ms~3500ms",
                  "failed": "安装失败、崩溃或首屏耗时 > 3500ms"
                }
              }
            ]
          },
          {
            "stage_key": "stage-regression-parallel",
            "name": "核心特性并行回归（跑完本阶段再阻断）",
            "stage_order": 20,
            "mode": "parallel",
            "failure_policy": "finish_stage_then_block",
            "cases": [
              { "case_key": "export-pdf", "title": "导出 PDF 报告", "priority": 1 },
              { "case_key": "export-csv", "title": "导出 CSV 报表", "priority": 1 }
            ]
          }
        ]
      }
    ]
  }'

# 2. 为新构建创建 Round 1 Test Run（MCP JSON-RPC: create_test_run）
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
        "artifact": {
          "version": "2.4.0",
          "build_number": "2401",
          "channel": "rc",
          "installer_url": "https://artifacts.example.invalid/builds/app-2.4.0-2401.dmg",
          "commits": [{ "repo": "desktop-app", "sha": "a1b2c3d4", "message": "chore: cut 2.4.0-rc1" }]
        },
        "note": "2.4.0 RC1 首次提测"
      }
    }
  }'

# 3. 阻断后从失败执行项创建修复 Ticket（MCP JSON-RPC: create_task + source_test_execution_id，内置 409 防重）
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
        "title": "修复导出模块共享编码器空指针导致 PDF/CSV 导出失败",
        "type": "bug",
        "priority": 0,
        "source_test_execution_id": "<FAILED_EXECUTION_ID_1>",
        "acceptance_criteria": [
          { "id": "AC-1", "text": "无自定义字体表时导出 PDF 与 CSV 均成功且文件非空" }
        ]
      }
    }
  }'

# 4. 将同阶段另一条同根因失败用例合并关联到同一修复 Ticket（MCP JSON-RPC: link_test_execution_task）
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
        "note": "与 export-pdf 共享同一编码器初始化根因"
      }
    }
  }'

# 5. 研发修复重出包后发起 Round 2 重测（MCP JSON-RPC: rerun_test_run）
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
        "version": "2.4.0",
        "build_number": "2402",
        "installer_url": "https://artifacts.example.invalid/builds/app-2.4.0-2402.dmg",
        "commits": ["e5f6a7b8"],
        "note": "合入修复单后 RC2 全量回归"
      }
    }
  }'

# 6. 查询版本完整测试与修复单谱系，确认 release_qualified 与 warnings_summary（MCP JSON-RPC: get_test_run_lineage）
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
  ]
}
```

> 强约束校验：
> - `summary` 长度至少 10 字符；
> - `requirement_matrix`、`build_results`、`test_results` 均至少 1 条；
> - 若 `implementation_diffs` 为空数组，**必须**将 `no_diff_confirmed` 设为 `true`，否则服务端拒绝。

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
  "summary": "三轴审计通过，自动放行至 done 并进入待真机试测队列。"
}
```

> 强约束校验：
> - `decision === "pass"` 时，要求 `authenticity.status === "verified"`，且 `rationality.status !== "fail"`、`completeness.status !== "fail"`；
> - `decision === "reject_fabrication"` 时，要求 `authenticity.status !== "verified"`；
> - `decision === "retry"` 时，**必须**填写非空 `retry_instructions`。

---

## 9. 全量状态枚举与 HTTP 错误码汇总

### 9.1 状态与策略枚举
- **Task `status`**：`draft | ready | in_progress | in_audit | done | blocked | canceled`
- **Task `human_verification`**：`none | pending | verified | issue_reported`
- **Run `status`**：`claimed | coding | building | testing | submitted | audit_passed | audit_retry | rejected_fabrication | stale | aborted`
- **Submission `category`**：`bug | feature | improvement | question`
- **Submission `status`（7 态）**：`pending_review | in_review | approved | rejected | already_resolved | duplicate | withdrawn`
- **Test Hub `TestStageMode`**：`serial | parallel`
- **Test Hub `TestFailurePolicy`**：`block_immediately`（仅 `serial`）| `finish_stage_then_block`（`parallel` 默认）| `fail_fast`（`parallel` 可选）
- **Test Hub `TestRerunMode`**：`full`（默认）| `from_failed`（仅限 `blocked` 父轮次）
- **Test Hub `TestCaseOutcome`**：`passed | warning | failed`
- **Test Hub `TestRunStatus`（5 态）**：`queued | running | blocked | passed | passed_with_warnings`
- **Test Hub `TestStageStatus`（7 态）**：`pending | running | converging_to_block | passed | passed_with_warnings | failed | skipped`
- **Test Hub `TestExecutionStatus`（6 态）**：`pending | running | passed | warning | failed | skipped`
- **Test Hub `ClaimTestCaseStatus`（4 态）**：`assigned | wait_dependencies | pipeline_blocked | run_completed`
- **Test Hub `TestArtifactKind`（6 类）**：`screenshot | storyboard | video | log | report_json | other`

### 9.2 HTTP 错误码与业务 `error` 标识对照
- **`400`**（请求或关联校验错误）：
  - `INVALID_JSON` / `MISSING_PARAM` / `VALIDATION_ERROR`（Zod 参数不合法、`rejected` 缺 `review_note`、`lineage` 未传 `root_run_id` 或 `version`）
  - `INVALID_FAILURE_POLICY`（`serial` 传非 `block_immediately`，或 `parallel` 传 `block_immediately`）
  - `INVALID_DEPENDENCY`（`depends_on` 指向不存在用例、后置阶段、同串行阶段后置用例，或并行阶段存在循环依赖）
  - `DUPLICATE_KEY`（批量导入 JSON 内存在重复 `suite_key` / `stage_key` / `case_key`）
  - `PARENT_RUN_REQUIRED` / `PARENT_RUN_MISMATCH`（`from_failed` 或 `rerun` 缺少/不匹配 `parent_run_id`）
  - `INVALID_ARTIFACT_IDS`（`report_test_result` 传入未知或跨执行项的 `artifact_ids`）
  - `EMPTY_ATTACHMENT` / `EMPTY_ARTIFACT` / `MISSING_FILE`（上传空文件或缺失 `file` 字段）
  - `SUBMISSION_PROJECT_MISMATCH` / `TEST_EXECUTION_PROJECT_MISMATCH` / `TEST_RUN_PROJECT_MISMATCH` / `TASK_PROJECT_MISMATCH` / `SOURCE_TEST_MISMATCH`（关联实体跨项目或归属不一致）
- **`401`**：`UNAUTHORIZED` / `INVALID_CREDENTIALS`（缺失或无效的 Bearer Token / Session Cookie）
- **`403`**：
  - `FORBIDDEN`（角色越权，如 `worker` 访问模板/收件箱/谱系/审计，或 `member` 执行写操作/领单）
  - `PROJECT_SCOPE_DENIED`（Token 或用户的 `project_ids` 未授权目标项目）
- **`404`**：`PROJECT_NOT_FOUND` / `TASK_NOT_FOUND` / `SUBMISSION_NOT_FOUND` / `ATTACHMENT_NOT_FOUND` / `TEST_SUITE_NOT_FOUND` / `TEST_STAGE_NOT_FOUND` / `TEST_CASE_NOT_FOUND` / `TEST_RUN_NOT_FOUND` / `TEST_EXECUTION_NOT_FOUND` / `TEST_ARTIFACT_NOT_FOUND` / `ARTIFACT_FILE_MISSING`
- **`405`**：`/mcp` 收到非 `POST` 请求（返回 `Allow: POST`）
- **`409`**（状态机或并发/防重冲突）：
  - 研发任务与收件箱：并发领单冲突、槽位已满、`SUBMISSION_ALREADY_IN_REVIEW`、`SUBMISSION_WITHDRAWN`、`SUBMISSION_NOT_EDITABLE`、`SUBMISSION_NOT_WITHDRAWABLE`、`INVALID_SUBMISSION_TRANSITION`
  - Test Hub：`TEST_SUITE_EXISTS`、`TEST_STAGE_EXISTS`、`TEST_CASE_EXISTS`、`TEST_SUITE_DISABLED`、`PARENT_SUITE_MISMATCH`、`PARENT_NOT_BLOCKED`（对非 `blocked` 父轮次请求 `from_failed`）、`CLAIM_CONFLICT`、`EXECUTION_NOT_RUNNING`、`LEASE_NOT_EXPIRED`（未过期且 `force=false`）、`EXECUTION_NOT_ATTACHABLE`（对 `pending`/`skipped`/`inherited` 传证据）、`EXECUTION_NOT_FAILED`（对非 `failed` 执行项建修复单或绑单）、`TASK_CANCELED`（试图绑定已取消 Ticket）、**`DUPLICATE_TEST_FIX_TASK`**（失败执行项已关联活跃修复单，防重拦截）
- **`413`**：`ATTACHMENT_TOO_LARGE`（问题收件箱附件 > 10MB）| `ARTIFACT_TOO_LARGE`（研发 Run 或 Test Hub 跑测证据附件 > 25MB）
- **`415`**：`UNSUPPORTED_MEDIA_TYPE` / `UNSUPPORTED_ATTACHMENT_TYPE` / `UNSUPPORTED_ARTIFACT_TYPE` / `UNSUPPORTED_ARTIFACT_CONTENT_TYPE`（非 `multipart/form-data` / `application/json`，扩展名/MIME 不在图片/视频/文本白名单内，或对二进制/图片附件请求 `/api/artifacts/:id/content`）
- **`422`**：
  - `SECRET_LEAK_DETECTED`（命中敏感信息扫描：API Key、`apm_*` 真实令牌、私钥、含密码连接串等）
  - `TEST_SUITE_EMPTY`（创建 Test Run 时套件无任何已启用用例）
  - `TEST_TEMPLATE_INVALID`（冻结快照时依赖图校验不合法）
- **`429`**：`TOO_MANY_ATTEMPTS`（登录接口触发账号或 IP 频率限制）
