# `agent-pm` MCP 工具与 REST API 参考

> 对齐服务端源码：`packages/server/src/mcp.ts`、`packages/server/src/app.ts`、`packages/server/src/service.ts`、`packages/shared/src/schemas.ts` 与 `packages/shared/src/state-machine.ts`。

## 1. 核心 16 个 MCP 工具速查（端点：`/mcp`，Stateless POST-only Streamable HTTP；另含 16 个 Test Hub 工具）

> 服务端 `/mcp` 为**无状态仅 POST 端点**（`GET` / `DELETE` 会返回 `405 Method Not Allowed` 与 `Allow: POST`），且请求头需携带 `Accept: application/json, text/event-stream` 与 `Authorization: Bearer <TOKEN>`。
> `agent-pm-orchestrator` 与 `agent-pm-worker` 暴露同一套工具 schema，但由各自的 Bearer Token 在服务端强制执行 RBAC 与 `project_ids` 作用域鉴权；调用时务必传对 `ServerName`。

| # | 工具名 | 推荐调用 `ServerName` | 服务端角色 | 关键参数 | 用途 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `list_projects` | `agent-pm-orchestrator`（或 `worker` 只读） | 全部角色 | `{}` | 列出当前 Token `project_ids` 允许访问的项目 |
| 2 | `get_project_snapshot` | `agent-pm-orchestrator` | 全部角色 | `project_id`, `capabilities?`, `host?` | 轻量态势快照（容量、`active_runs`/`stale_runs` 含轻量任务预览字段、各队列、`counts`、`pending_submissions_count`、`context_index`） |
| 3 | `get_project_context` | `agent-pm-orchestrator` / `agent-pm-worker` | 全部角色 | `project_id`, `slugs?`, `tags?`, `category?` | 按需读取完整 Markdown 上下文块 |
| 4 | `upsert_project_context` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `project_id`, `slug`, `title`, `category`, `summary`, `content`, `tags` | 新增或更新上下文块 |
| 5 | `create_task` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `project_id`, `title`, `description?`, `type?`, `priority?` (`0..3`), `status?` (`draft\|ready\|blocked`), `auto_dispatch?`, `acceptance_criteria?`, `required_capabilities?`, `target_repos?`, `blocked_by?`, `related_to?`, `max_retries?`, `source_submission_id?`, `reporter_name?` | 创建任务并原子分配 Key（如 `SV-1`），支持关联问题收件箱并透传原始提交人 |
| 6 | `get_task_detail` | `agent-pm-orchestrator` / `agent-pm-worker` | 全部角色 | `task_key`（如 `SV-1` 或 id） | 读取任务全量详情、提交人/来源单号、阻塞链、Run/报告/审计/完整 `artifacts`（含 `url`/`content_url`/`is_image`/`is_text`）及 `resolved_evidence_refs` 对齐映射/事件 |
| 7 | `update_task` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `task_key` + 可更新字段（含 `status`, `auto_dispatch`, `blocked_reason`） | 更新任务属性或状态（遵循任务状态机；`worker` 禁止调用） |
| 8 | `claim_task` | `agent-pm-orchestrator` | `admin` / `orchestrator` / `worker` | `task_key`, `host`, `agent_name`, `conversation_id`, `branch?`, `workspace_path?`, `model?`, `lease_minutes?` | 原子 CAS 领单加锁并创建 Run 租约 |
| 9 | `heartbeat_run` | `agent-pm-worker`（主控代续租用 `orchestrator`） | 全部角色 | `run_id`, `phase` (`claimed\|coding\|building\|testing`), `note?`, `extend_minutes?` | 上报进度并延长租约过期时间 |
| 10 | `upload_run_artifact` | `agent-pm-worker` / `agent-pm-orchestrator` | `admin` / `orchestrator` / `worker` | `run_id`, `filename`, `kind?` (`build_log\|test_log\|screenshot\|diff_stat\|transcript_excerpt\|other`), `mime_type?`, 以及互斥二选一 `content_text` 或 `content_base64` | 上传 Run 证据附件（25MB 上限 `413`、文本/JSON/SVG 敏感信息扫描 `422`、项目作用域校验 `403`），返回 `{ artifact_id, artifact }`，可将 `artifact_id` 或 `filename` 填入 `evidence_refs` |
| 11 | `submit_run_report` | `agent-pm-worker` | 全部角色 | 见第 5 节完整结构 | Worker 提交严格结构化实测报告，任务进入 `in_audit` |
| 12 | `submit_audit_verdict` | `agent-pm-orchestrator` | `admin` / `orchestrator` | 见第 6 节完整结构 | 主控提交三轴审计结论；`pass` 自动置 `done` + `human_verification="pending"` |
| 13 | `recover_stale_run` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `run_id`, `next_task_status` (`ready\|blocked`), `reason` | 回收僵死/异常 Run 并释放任务锁 |
| 14 | `list_submissions` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` 返回 `403`） | `project_id?`, `status?`（默认 `pending_review`，传 `all` 查全部）, `submitted_by?`, `search?`, `sort?` (`asc\|desc`), `limit?` (`1..200`), `offset?` | 查询问题收件箱列表及附件元信息，严格按 Token `project_ids` 过滤/校验 |
| 15 | `get_submission_detail` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` 返回 `403`） | `submission_id` | 查询单条问题详情（含完整 Markdown 描述、附件元信息及 `download_url`） |
| 16 | `review_submission` | `agent-pm-orchestrator` | `admin` / `orchestrator`（`worker` / `member` 返回 `403`） | `submission_id`, `status`, `review_note?`, `linked_task_keys?`, `duplicate_of_task_key?`, `duplicate_of_submission_id?`, `reviewer_name?` | 回写审核状态与结论（遵循 7 态审核状态机与敏感信息扫描） |

### 1.1 `get_project_snapshot` 新增/扩展字段说明

- **`pending_submissions_count`（`number`）**：当前项目内处于 `pending_review` 状态、等待分拣审核的问题收件箱条目数。AI 分拣 Agent 或主控循环可仅凭快照快速感知是否需要拉取收件箱队列。
- **`active_runs` / `stale_runs` 轻量任务预览字段**（`AgentRunDTO` 兼容扩展）：
  - `task_title?: string`：任务标题
  - `task_type?: "feature" | "improvement" | "bug" | "chore"`：任务类型
  - `task_priority?: number`：优先级（`0..3`）
  - `task_summary?: string`：去除 Markdown 噪音后的纯文本摘要
  - `task_reporter_name?: string | null`：问题原始提交人展示名（未指定时回退到 `created_by_name`）

### 1.2 `create_task` 新增参数与提交人透传行为

`create_task`（MCP）与 `POST /api/projects/:id/tasks`（REST）新增两个向后兼容的可选参数：

| 参数 | 类型 | 校验规则与透传行为 |
| :--- | :--- | :--- |
| `source_submission_id` | `string`（1..80） | 关联问题收件箱 ID。服务端校验该 Submission 必须存在（不存在返回 `404 SUBMISSION_NOT_FOUND`）且属于同一 `project_id`（跨项目返回 `400 SUBMISSION_PROJECT_MISMATCH`）。命中后自动继承该 Submission 的 `submitted_by_user_id` 到任务的 `reporter_user_id`，并继承 `submitted_by_name` 到 `reporter_name`（若调用方同时显式传入 `reporter_name`，则以显式值覆盖展示名）。 |
| `reporter_name` | `string`（1..120） | 可选显式提交人展示名。未传 `source_submission_id` 时，设置 `reporter_user_id = null`、`reporter_name = <传入值>`；若两个参数都未传，向后兼容地回退到当前调用方身份（`actor.user_id` / `actor.display_name ?? actor.name`）。 |

返回的 `TaskDTO` 携带以下溯源字段：`source_submission_id`、`reporter_user_id`、`reporter_name`、`reporter_deleted`、`created_by_user_id`、`created_by_name`、`created_by_deleted`。同时 `GET /api/projects/:id/tasks` 支持 `?reporter=<用户名/用户ID/me>` 过滤。

---

## 2. REST API 全量映射（`$AGENT_PM_URL` + `Authorization: Bearer <TOKEN>`）

### 2.1 项目、上下文、任务与 Run 接口

| 能力 | 方法与路径 | 角色 / 说明 |
| :--- | :--- | :--- |
| 健康检查 | `GET /api/health` | 公开接口，返回 `{ status: "ok", version, timestamp }` |
| 项目列表 / 详情 | `GET /api/projects`、`GET /api/projects/:id` | 需鉴权，按 `project_ids` 过滤/校验 |
| 项目态势快照 | `GET /api/projects/:id/snapshot?capabilities=web,ios&host=...` | 返回 `ProjectSnapshot`（含 `pending_submissions_count` 及 `active_runs`/`stale_runs` 轻量预览字段） |
| 读取 / 更新上下文 | `GET /api/projects/:id/contexts?slugs=...&tags=...&category=...`、`PUT /api/projects/:id/contexts/:slug` | 渐进式披露；写操作限 `admin`/`orchestrator` |
| 查询 / 创建任务 | `GET /api/projects/:id/tasks?status=...&human_verification=...&type=...&reporter=...&search=...`、`POST /api/projects/:id/tasks` | 建单支持 `source_submission_id`、`reporter_name` |
| 任务详情 / 更新 | `GET /api/tasks/:key`、`PATCH /api/tasks/:key` | 支持 `key` 或 `id`；更新限 `admin`/`orchestrator` |
| 原子领单 | `POST /api/tasks/:key/claim` | 返回 `201 { task, run }`；冲突/满槽位返回 `409` |
| 真机反馈（人工） | `POST /api/tasks/:key/feedback` | 限 `admin`；`action`: `verified` / `reopen` / `file_bug` |
| 心跳 / 回收 | `POST /api/runs/:runId/heartbeat`、`POST /api/runs/:runId/recover` | 续租或释放僵死锁（回收限 `admin`/`orchestrator`） |
| 提交报告 / 审计 | `POST /api/runs/:runId/report`、`POST /api/runs/:runId/audit` | 严格 Schema + 敏感扫描（审计限 `admin`/`orchestrator`） |
| 上传 / 下载 Run 证据附件 | `POST /api/runs/:runId/artifacts`、`GET /api/artifacts/:id` | 上传限 `admin`/`orchestrator`/`worker`（上限 25MB，支持 `multipart/form-data` 或 JSON `content_text`/`content_base64`，文本/JSON/SVG 自动敏感扫描 `422`）；读取兼容 Cookie（`admin`/`member`）与 Bearer Token（按 `project_ids` 隔离，越权 `403`）；安全图片（`png/jpeg/webp/gif`）默认 `inline` + `X-Content-Type-Options: nosniff`，`?download=1` 触发 `attachment`，`svg` 强制 `attachment` 防 XSS |
| 大日志/文本分页读取 | `GET /api/artifacts/:id/content?page=1&page_size=200&tail=true&q=...` | 兼容 Cookie（`admin`/`member`）与 Bearer Token（`admin`/`orchestrator`/`worker`），越权 `403`；支持 `page`（1-based）、`page_size`（默认 200，上限 1000 自动裁剪）、`tail=true`（直达尾页）、`q`（关键词过滤并保留原始行号 `line_number`）；流式按行读取防爆内存，非文本/二进制附件返回 `415 UNSUPPORTED_ARTIFACT_CONTENT_TYPE` |

### 2.2 问题收件箱（Submissions）与附件接口

| 能力 | 方法与路径 | 允许角色 | 关键参数与返回 |
| :--- | :--- | :--- | :--- |
| 项目下收件箱列表 | `GET /api/projects/:id/submissions` | `admin` / `orchestrator` / `member`（`worker` 返回 `403`） | Query：`status`（默认 `pending_review`，支持逗号分隔或 `all`/`*`）、`submitted_by`（用户 ID / 姓名子串 / `me`）、`mine=true\|1`、`search`、`sort=asc\|desc`（默认 `desc`）、`limit`（`1..200`，默认 `50`）、`offset`（默认 `0`）。返回 `{ submissions, total, limit, offset }`，每条含 `attachments[]` 元信息。 |
| 跨项目收件箱列表 | `GET /api/submissions` | `admin` / `orchestrator` / `member` | Query 同上，另可选 `project_id`。未传 `project_id` 时**自动仅返回调用方 `project_ids` 范围内的项目**，绝不跨项目泄漏；若显式传入越权 `project_id`，返回 `403 PROJECT_SCOPE_DENIED`。 |
| 提交新问题 | `POST /api/projects/:id/submissions`、`POST /api/submissions` | `admin` / `orchestrator` / `member` | Body：`title`（1..200）、`category`（`bug\|feature\|improvement\|question`，默认 `bug`）、`description`（max 50000），`POST /api/submissions` 另必填 `project_id`。服务端强制绑定提交人身份（忽略伪造 `submitted_by_*`），初始态为 `pending_review`，走敏感信息扫描（`422`）。 |
| 单条问题详情 | `GET /api/submissions/:id` | `admin` / `orchestrator` / `member` | 返回完整 `SubmissionDTO`（含 `description`、`attachments[]`、审核信息、关联单号及 `submitted_by_deleted`/`reviewed_by_deleted` 标记）。对应 MCP 工具为 **`get_submission_detail`**。 |
| 编辑待审问题 | `PATCH /api/submissions/:id` | 仅原提交人（且状态为 `pending_review`） | 可修改 `title`、`category`、`description`。非原提交人返回 `403`，非 `pending_review` 返回 `409 SUBMISSION_NOT_EDITABLE`。 |
| 撤回待审问题 | `POST /api/submissions/:id/withdraw` | 仅原提交人（且状态为 `pending_review`） | 将状态置为不可逆终态 `withdrawn`。非原提交人返回 `403`，非 `pending_review` 返回 `409 SUBMISSION_NOT_WITHDRAWABLE`。 |
| **审核结论回写** | `POST /api/submissions/:id/review` | **仅 `admin` / `orchestrator`**（`worker`/`member` 返回 `403`） | Body：`status`（必填，6 个可审核态之一）、`review_note?`（`rejected` 时**必填非空**）、`linked_task_keys?`（自动转大写去重）、`duplicate_of_task_key?`（自动转大写）、`duplicate_of_submission_id?`、`reviewer_name?`。对应 MCP 工具为 **`review_submission`**。 |
| 上传问题附件 | `POST /api/submissions/:id/attachments` | 原提交人或 `admin`（且状态为 `pending_review`） | 支持 `multipart/form-data`（字段 `file` + 可选 `filename`）或 `application/json`（`filename`、`mime_type?`、`content_base64`）。单文件上限 **10MB**（超限 `413`）；仅允许图片（`.png/.jpg/.jpeg/.webp/.gif/.bmp`）与文本日志（`.log/.txt/.md/.json/.csv/.xml/.yaml/.yml/.har/.crash/.ips/.trace`），其余返回 `415`；文本类与文件名强制过敏感信息扫描（命中返回 `422`）。返回 `201 { attachment }`。 |
| 删除问题附件 | `DELETE /api/submissions/:id/attachments/:attachmentId` | 原提交人或 `admin`（且状态为 `pending_review`） | 返回 `{ deleted: true, id }`。 |
| **下载问题附件** | `GET /api/submission-attachments/:id` | `admin` / `orchestrator` / `member`（`worker` 返回 `403`） | 校验所属项目 `project_ids` 作用域（越权返回 `403 PROJECT_SCOPE_DENIED`）。返回原始文件流：图片为 `Content-Disposition: inline`，非图片为 `attachment`，附带 `X-Content-Type-Options: nosniff`、`X-Content-SHA256`。 |

---

## 3. 问题收件箱 7 态审核状态机与鉴权规则

### 3.1 7 态枚举与含义（`SubmissionStatusSchema`）

| 状态值 | 含义 | 可否通过 `review_submission` 设置 | 关键字段与约束 |
| :--- | :--- | :--- | :--- |
| `pending_review` | 待审核（新建默认态） | 可以（释放回待审核队列） | 仅此状态下允许原提交人编辑、增删附件或撤回；计入 `get_project_snapshot.pending_submissions_count`。 |
| `in_review` | 审核中（防并发占坑锁） | 可以 | **并发互斥锁**：若当前已是 `in_review`，再次请求置为 `in_review` 返回 **`409 SUBMISSION_ALREADY_IN_REVIEW`**。 |
| `approved` | 已采纳并转入正式 Ticket | 可以 | 推荐附带 `linked_task_keys: ["KEY-1", ...]`（支持一题拆多单）与 `review_note`。 |
| `rejected` | 已驳回 | 可以 | **`review_note` 必填且去除空白后非空**，否则返回 **`400 VALIDATION_ERROR`**。 |
| `already_resolved` | 问题已存在修复 / 已解决 | 可以 | 可附带已修复的 `linked_task_keys` 与 `review_note` 说明版本/单号。 |
| `duplicate` | 重复提交 | 可以 | 推荐附带 `duplicate_of_task_key`（如 `"SV-12"`）和/或 `duplicate_of_submission_id` 与 `review_note`。 |
| `withdrawn` | 提交人自行撤回（不可逆终态） | **禁止**（仅提交人调用 `POST /api/submissions/:id/withdraw`） | 一旦撤回，任何审核调用均返回 **`409 SUBMISSION_WITHDRAWN`**。 |

### 3.2 状态流转矩阵（严格对齐 `ALLOWED_SUBMISSION_TRANSITIONS`）

| 当前状态 | 允许流转的目标状态 | 说明 |
| :--- | :--- | :--- |
| `pending_review` | `pending_review`, `in_review`, `approved`, `rejected`, `already_resolved`, `duplicate`, `withdrawn` | 仅提交人 `withdraw` 可置为 `withdrawn`；其余由 `review` 触发 |
| `in_review` | `pending_review`, `approved`, `rejected`, `already_resolved`, `duplicate` | 禁止 `in_review -> in_review`（`409 SUBMISSION_ALREADY_IN_REVIEW`）；禁止撤回（`409`） |
| `approved` / `rejected` / `already_resolved` / `duplicate` | `pending_review`, `in_review`, `approved`, `rejected`, `already_resolved`, `duplicate` | 支持管理员或分拣 AI 重新复核/修正结论；禁止流转至 `withdrawn` |
| `withdrawn` | 仅自身（终态锁死） | 不允许重新审核或改判 |

### 3.3 角色与 `project_ids` 作用域权限矩阵

| 操作 | `admin` | `orchestrator` | `member`（Web 会话） | `worker` | 越权项目（不在 `project_ids`） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 查询收件箱列表 / 详情 / 下载附件 | 允许（受 `project_ids` 约束） | 允许（受 `project_ids` 约束） | 允许（受 `project_ids` 约束） | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`**（跨项目列表自动过滤不返回） |
| 审核结论回写（`review_submission`） | 允许（受 `project_ids` 约束） | 允许（受 `project_ids` 约束） | **`403 FORBIDDEN`** | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |
| 建正式 Ticket（`create_task`） | 允许（受 `project_ids` 约束） | 允许（受 `project_ids` 约束） | **`403 FORBIDDEN`** | **`403 FORBIDDEN`** | **`403 PROJECT_SCOPE_DENIED`** |

---

## 4. AI 分拣 Agent 标准协同流程与可复制调用示例

### 4.1 标准 5 步协同闭环（AI Triage Workflow）

具备目标项目 `orchestrator`（或 `admin`）权限的分拣 AI，应严格按以下 5 步处理问题收件箱：

1. **Step 1 — 巡检快照感知待审积压**：
   - 调用 `get_project_snapshot(project_id)`（或 `GET /api/projects/:id/snapshot`），检查 `pending_submissions_count > 0`。为 `0` 时无需进一步拉取。
2. **Step 2 — 按项目 Token 权限拉取列表、详情与附件**：
   - 调用 `list_submissions(project_id="<PROJECT_ID>")`（默认 `status="pending_review"`；如不传 `project_id`，服务端自动按 Token 的 `project_ids` 过滤，绝不返回无权项目；若误传越权项目将收到 `403 PROJECT_SCOPE_DENIED`）。
   - 对目标条目调用 `get_submission_detail(submission_id)` 读取完整 `description` 与 `attachments[]` 元信息；如存在截图或崩溃日志，使用同一 Bearer Token 通过 `GET <AGENT_PM_URL><attachment.download_url>` 下载查看。
3. **Step 3 — 并发加锁（可选但推荐）+ 查重与拆解**：
   - 在深入分析或拆单前，调用 `review_submission(submission_id, status="in_review", reviewer_name="<TRIAGE_AGENT_NAME>")` 占锁。若返回 `409 SUBMISSION_ALREADY_IN_REVIEW` 说明已有其他分拣 Agent 在处理，直接跳过避免重复建单。
   - 对照现有任务列表（`GET /api/projects/:id/tasks?search=...`）与已审收件箱（`list_submissions(..., status="all", search=...)`）完成查重、确认是否已修复，并提炼可验证的 `acceptance_criteria`。
4. **Step 4 — 调用 `create_task` 入库正式 Ticket 并透传原始提交人**：
   - 若判定为有效需求/缺陷，调用既有 `create_task`（支持一题拆多单），务必传入 **`source_submission_id: "<SUBMISSION_ID>"`**。服务端会自动继承原提交人的 `reporter_user_id` 与 `reporter_name`（无需手工伪造；若确需覆盖展示名可额外传 `reporter_name`）。
5. **Step 5 — 调用 `review_submission` 回写最终审核结论**：
   - **已采纳建单**：`status: "approved"`, `linked_task_keys: ["KEY-1", ...]`, `review_note: "已拆解并入库正式任务 ..."`；
   - **信息不足 / 不采纳驳回**：`status: "rejected"`, `review_note: "<必填具体原因与补充指引>"`（缺省或空白会返回 `400 VALIDATION_ERROR`）；
   - **已解决**：`status: "already_resolved"`, `linked_task_keys: ["KEY-X"]`（可选）, `review_note: "已在版本/单号 ... 中修复"`；
   - **重复提交**：`status: "duplicate"`, `duplicate_of_task_key: "KEY-X"`（和/或 `duplicate_of_submission_id`）, `review_note: "与既有问题重复"`。
   - **脱敏约束**：回写内容严禁包含真实 Token、密钥或含本机用户名的绝对路径（否则服务端返回 `422 SECRET_LEAK_DETECTED`）。

### 4.2 脱敏 `curl` 调用示例（可直接复制，替换占位符）

```bash
export AGENT_PM_URL="http://127.0.0.1:3200"
export AGENT_PM_TOKEN="<ORCHESTRATOR_TOKEN>"

# 0. 健康检查
curl -fsS "${AGENT_PM_URL}/api/health"

# 1. 拉取项目态势快照（检查 pending_submissions_count）
curl -fsS -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  "${AGENT_PM_URL}/api/projects/<PROJECT_ID>/snapshot"

# 2. 查询待审核问题列表（默认 status=pending_review；查全部加 ?status=all）
curl -fsS -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  "${AGENT_PM_URL}/api/projects/<PROJECT_ID>/submissions?status=pending_review&sort=asc&limit=20"

# 3. 查询单条问题详情（含 attachments 元信息与 download_url）
curl -fsS -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  "${AGENT_PM_URL}/api/submissions/<SUBMISSION_ID>"

# 3b. 下载问题附件（使用详情返回的 download_url）
curl -fsS -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -o /tmp/downloaded-attachment.log \
  "${AGENT_PM_URL}/api/submission-attachments/<ATTACHMENT_ID>"

# 4. 置为 in_review 防并发重复分析
curl -fsS -X POST \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"status":"in_review","reviewer_name":"triage-agent"}' \
  "${AGENT_PM_URL}/api/submissions/<SUBMISSION_ID>/review"

# 5. 创建正式 Ticket 并通过 source_submission_id 透传原始提交人
curl -fsS -X POST \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "修复播放页切后台黑屏问题",
    "type": "bug",
    "priority": 1,
    "status": "ready",
    "auto_dispatch": true,
    "source_submission_id": "<SUBMISSION_ID>",
    "acceptance_criteria": [
      {"id": "AC-1", "text": "切后台 5 秒返回后画面正常恢复"}
    ]
  }' \
  "${AGENT_PM_URL}/api/projects/<PROJECT_ID>/tasks"

# 6a. 回写审核结论：approved（绑定新单号）
curl -fsS -X POST \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "status": "approved",
    "review_note": "已拆解复现路径并入库正式任务",
    "linked_task_keys": ["<TASK_KEY>"],
    "reviewer_name": "triage-agent"
  }' \
  "${AGENT_PM_URL}/api/submissions/<SUBMISSION_ID>/review"

# 6b. 回写审核结论：rejected（review_note 必填）
curl -fsS -X POST \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "status": "rejected",
    "review_note": "缺少复现步骤与报错日志，请补充后重新提交",
    "reviewer_name": "triage-agent"
  }' \
  "${AGENT_PM_URL}/api/submissions/<SUBMISSION_ID>/review"

# 6c. 回写审核结论：duplicate（关联既有单号）
curl -fsS -X POST \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "status": "duplicate",
    "review_note": "与既有任务重复，已合并跟踪",
    "duplicate_of_task_key": "<EXISTING_TASK_KEY>",
    "reviewer_name": "triage-agent"
  }' \
  "${AGENT_PM_URL}/api/submissions/<SUBMISSION_ID>/review"

# 6d. 回写审核结论：already_resolved
curl -fsS -X POST \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "status": "already_resolved",
    "review_note": "该问题已在最新构建中修复",
    "linked_task_keys": ["<EXISTING_TASK_KEY>"],
    "reviewer_name": "triage-agent"
  }' \
  "${AGENT_PM_URL}/api/submissions/<SUBMISSION_ID>/review"

# Run 证据附件上传（Worker/Orchestrator）
curl -fsS -X POST \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"kind":"test_log","filename":"unit-test.log","mime_type":"text/plain","content_base64":"<BASE64>"}' \
  "${AGENT_PM_URL}/api/runs/<RUN_ID>/artifacts"
```

### 4.3 脱敏 MCP JSON-RPC Payload 示例（`POST /mcp`）

```bash
# 调用 list_submissions
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "list_submissions",
      "arguments": {
        "project_id": "<PROJECT_ID>",
        "status": "pending_review",
        "limit": 20
      }
    }
  }'

# 调用 get_submission_detail
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/call",
    "params": {
      "name": "get_submission_detail",
      "arguments": {
        "submission_id": "<SUBMISSION_ID>"
      }
    }
  }'

# 调用 create_task（透传 source_submission_id）
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 3,
    "method": "tools/call",
    "params": {
      "name": "create_task",
      "arguments": {
        "project_id": "<PROJECT_ID>",
        "title": "修复播放页切后台黑屏问题",
        "type": "bug",
        "priority": 1,
        "source_submission_id": "<SUBMISSION_ID>"
      }
    }
  }'

# 调用 review_submission
curl -fsS -X POST "${AGENT_PM_URL}/mcp" \
  -H "Authorization: Bearer ${AGENT_PM_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 4,
    "method": "tools/call",
    "params": {
      "name": "review_submission",
      "arguments": {
        "submission_id": "<SUBMISSION_ID>",
        "status": "approved",
        "review_note": "已建正式任务并关联提交人",
        "linked_task_keys": ["<TASK_KEY>"],
        "reviewer_name": "triage-agent"
      }
    }
  }'
```

---

## 5. `submit_run_report` 合法 Payload 示例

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

## 6. `submit_audit_verdict` 合法 Payload 示例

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
> - `decision === "pass"` 时，禁止 `authenticity.status !== "verified"`，也禁止 `rationality.status === "fail"` 或 `completeness.status === "fail"`；
> - `decision === "reject_fabrication"` 时，要求 `authenticity.status !== "verified"`；
> - `decision === "retry"` 时，**必须**填写 `retry_instructions`。

---

## 7. 状态枚举与常见错误码汇总

- **Task `status`**：`draft | ready | in_progress | in_audit | done | blocked | canceled`
- **Task `human_verification`**：`none | pending | verified | issue_reported`
- **Run `status`**：`claimed | coding | building | testing | submitted | audit_passed | audit_retry | rejected_fabrication | stale | aborted`
- **Submission `category`**：`bug | feature | improvement | question`
- **Submission `status`（7 态）**：`pending_review | in_review | approved | rejected | already_resolved | duplicate | withdrawn`
- **HTTP 错误码**：
  - `400`：`VALIDATION_ERROR`（如 `rejected` 缺少非空 `review_note`）、`SUBMISSION_PROJECT_MISMATCH`（`create_task` 的 `source_submission_id` 跨项目）、`EMPTY_ATTACHMENT`；
  - `401`：`UNAUTHORIZED`（未提供有效 Bearer Token 或 Session Cookie）；
  - `403`：`FORBIDDEN`（角色越权，如 `worker` 查询/审核收件箱或试图强改 `done`，`member` 审核收件箱）或 `PROJECT_SCOPE_DENIED`（Token/用户 `project_ids` 无权访问目标项目）；
  - `404`：`PROJECT_NOT_FOUND` / `TASK_NOT_FOUND` / `SUBMISSION_NOT_FOUND` / `ATTACHMENT_NOT_FOUND`；
  - `409`：并发领单冲突、并发槽位已满、`SUBMISSION_ALREADY_IN_REVIEW`（重复占坑审核）、`SUBMISSION_WITHDRAWN`（审核已撤回条目）、`SUBMISSION_NOT_EDITABLE` / `SUBMISSION_NOT_WITHDRAWABLE`、`INVALID_SUBMISSION_TRANSITION`；
  - `413`：`ATTACHMENT_TOO_LARGE`（收件箱附件超 10MB）或 `ARTIFACT_TOO_LARGE`（Run 附件超 25MB）；
  - `415`：`UNSUPPORTED_ATTACHMENT_TYPE` / `UNSUPPORTED_MEDIA_TYPE`；
  - `422`：`SECRET_LEAK_DETECTED`（命中敏感信息扫描：API Key / Token / 私钥 / 数据库密码 URI 等）。
