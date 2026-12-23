---
name: agent-pm
description: >-
  Core protocol skill for using the self-hosted `agent-pm` AI-native project
  management and agent control plane (replaces Linear). Trigger whenever the user
  mentions `agent-pm`, asks to check project status/queues/active agents, record
  or update tasks, load project context blocks, dispatch a worker agent, submit a
  structured self-test report, or run a 3-axis evidence audit (rationality,
  completeness, authenticity) with auto-pass to real-device verification. Also
  serves as the base protocol loaded by `agent-pm-loop`.
---

# `agent-pm` — AI-Native 项目管理与控制面协同规范

本技能定义主控（`Orchestrator`）与执行子 Agent（`Worker`）如何通过 **`agent-pm`** 完成「读取态势 → 按需加载上下文 → 原子领单派发 → 自编译自测交卷 → 无代码审查三轴证据审计 → 自动放行待真机试测」的完整闭环。

---

## 1. 连接解析与双角色 MCP 映射（零硬编码）

严禁在对话、任务记录或受控文件中硬编码真实 Token、密码或个人用户名路径。本环境已配置**两个按角色隔离的懒加载 MCP 服务**，调用时必须通过 `call_mcp_tool` 严格选对 `ServerName`：

| MCP `ServerName` | 适用角色 | 权限边界与允许调用的工具 |
| :--- | :--- | :--- |
| **`agent-pm-orchestrator`** | 主控（Orchestrator）/ AI 分拣 / 人类日常管理会话 | 全量权限（受 Token `project_ids` 约束）：读态势、录单、改单、原子领单（`claim_task`）、回收僵死锁（`recover_stale_run`）、维护上下文、提交三轴审计（`submit_audit_verdict`），以及问题收件箱查询与审核回写（`list_submissions`、`get_submission_detail`、`review_submission`）。**仅主控/分拣 AI 可用，严禁子 Agent 调用。** |
| **`agent-pm-worker`** | 执行子 Agent（Worker） | 最小权限：仅限 `get_task_detail`、`get_project_context`、`heartbeat_run`、`upload_run_artifact`、`submit_run_report`（以及项目作用域内的 Test Hub 执行工具；越权操作及问题收件箱接口服务端直接返回 `403`）。**所有 Worker 子 Agent 只能使用此 ServerName。** |

按以下优先级解析连接：

1. **优先双角色 MCP（`call_mcp_tool`）**：先查看 `<mcp_servers>`，主控固定调用 `ServerName: "agent-pm-orchestrator"`，Worker 固定调用 `ServerName: "agent-pm-worker"`。
2. **REST API 兜底（含大日志分页读取与多表单附件上传）**：Worker 优先通过 MCP `upload_run_artifact` 直接上传日志/截图证据；未挂载 MCP 或需通过 `multipart/form-data` 上传 / 分页读取大日志（`GET /api/artifacts/:id/content`）时，按以下顺序读取端点与凭据：
   - 环境变量 `AGENT_PM_URL`（默认 `http://127.0.0.1:3200`）与 `AGENT_PM_TOKEN`；
   - 或工作区本地未入库文件 `.local/agent-pm.json`（格式：`{"url": "...", "token": "...", "project_id": "..."}`）。
   - 使用 REST 前先调 `GET /api/health`（预期返回 `{"status": "ok", ...}`）。**若服务不可达或返回 `401`/`403`，立刻如实上报并停止，严禁脑补或伪造任务状态。**
3. **动态解析 `project_id`**：用户未指定项目时，先调用 `list_projects`；若仅 1 个项目直接使用，若有多个则列出请用户确认。

---

## 2. 渐进式上下文原则（Progressive Disclosure）

严禁一次性拉取并常驻项目的全部历史需求或全部文档块：

1. **先读轻量快照**：总是先调用 `get_project_snapshot(project_id, capabilities?, host?)`，获取：
   - `capacity`（`active_count` / `max_concurrency` / `available_slots`）
   - `active_runs`（正常活跃 Agent、租约剩余秒数及轻量任务预览字段 `task_title` / `task_type` / `task_priority` / `task_summary` / `task_reporter_name`）
   - `stale_runs`（已过期未心跳、仍持锁等待回收的 Agent，同样携带上述轻量任务预览字段）
   - `queues`（`dispatchable` / `pending_audit` / `awaiting_device_test` / `blocked` / `draft`）
   - `counts`（各状态统计）
   - `pending_submissions_count`（当前项目待审核的问题收件箱条目数，大于 `0` 时可触发分拣流程）
   - `context_index`（项目上下文目录索引：仅含 `slug` / `title` / `category` / `summary` / `tags`）
2. **按需拉取正文**：仅针对当前任务涉及的模块/端，调用 `get_project_context(project_id, slugs?, tags?, category?)` 读取完整 Markdown 文档块。
3. **单任务详情**：认领、预检或审计具体任务时，调用 `get_task_detail(task_key)` 获取完整描述、验收条款（`acceptance_criteria`）、阻塞关系、Run 历史、报告、审计结论与事件流。

---

## 3. 角色边界与硬性铁律

### 3.1 主控（`Orchestrator`）职责
- 读取项目态势、维护并发槽位、做需求可执行性预检（验收条款清晰度、阻塞是否清零、平台能力是否匹配）；
- 通过 `claim_task` 获取原子租约锁后，再启动独立子 Agent（`invoke_subagent`）干活；
- 监控 `stale_runs`，使用 `recover_stale_run` 安全回收僵死锁（偶发异常回退 `ready`，反复崩溃置 `blocked`）；
- **无代码审查的三轴证据审计**：**不审业务代码风格，也不拉其他 Review Agent**，仅依据报告 + 子 Agent 的原生 `transcript.jsonl` + 测试/构建产物与 `diff_summary` 核查 **合理性 / 遗漏 / 防造假**，然后调用 `submit_audit_verdict`；
- **完全自动放行**：当 `decision: "pass"` 且 `authenticity.status === "verified"`、`rationality.status !== "fail"`、`completeness.status !== "fail"` 时，服务端**自动将任务流转至 `done` 并标记 `human_verification = "pending"`**，进入 Web 控制台「待真机试测」队列，等待人类部署真机体验并反馈（`verified` / `reopen` / `file_bug`）。

### 3.2 子 Agent（`Worker`）职责
1. **不审核代码，也不要让其他 Agent 参与审核**；
2. 干完活后**必须自己真实编译代码**，**自己做分层实际测试**：
   - `L1_unit`：单元/类型/契约测试；
   - `L2_runtime`：真实启动服务、真实 HTTP 请求、Playwright 交互/截图等运行态实测；
   - `L3_manual_required`：物理不可自动测项（真机离线听感、硬件签名、真实支付回调等）**必须诚实标注并给出可执行 `manual_steps` 与 `device_test_checklist`**——严禁用编造结果充数；
3. 执行耗时较长时，主动调用 `heartbeat_run(run_id, phase, note?, extend_minutes?)` 刷新阶段并续租；
4. 实测完成后，调用 `submit_run_report` 提交**严格结构化实测报告**：
   - 必须逐条填写 `requirement_matrix`（对照验收条款）；
   - **必须明确反馈与需求的实现差异**：填写 `implementation_diffs`（`gap` 未达成 / `deviation` 工程折中 / `assumption` 自做假设）或显式确认 `no_diff_confirmed: true`；
   - 必须填写自身真实的 `conversation_id`（供主控核对原生 `transcript.jsonl`）；
   - 必须填写 `diff_summary`（含 `changed_files` 与 `touched_existing_tests`）；
5. **严禁越权**：Worker 角色禁止调用 `submit_audit_verdict`、`recover_stale_run`、Token 管理或强行将任务置为 `done`。

---

## 4. 常见动作与参考文档

| 场景 | 动作要点 | 参考文档 |
| :--- | :--- | :--- |
| 只读巡检态势 | 调 `get_project_snapshot`，按「活跃/超时 Agent → 待审问题数（`pending_submissions_count`）→ 待审计 → 可派发 → 待真机试测 → 阻塞」简要汇报 | — |
| 问题收件箱分拣审核 | `get_project_snapshot` 感知 `pending_submissions_count > 0` → `list_submissions` + `get_submission_detail`（含附件查看，严守 `project_ids` 作用域）→ 可选 `review_submission(status="in_review")` 防并发重复分析 → 查重与拆解 AC → `create_task(source_submission_id=...)` 入库并继承原始提交人 → `review_submission` 回写 `approved`（带 `linked_task_keys`）/ `rejected`（必填 `review_note`）/ `already_resolved` / `duplicate`（带 `duplicate_of_task_key`） | [api-and-mcp.md](./references/api-and-mcp.md) |
| 口述/新建任务 | 提取 `title`、`type`、`priority`（`0=P0..3=P3`）、`acceptance_criteria`、`required_capabilities`、`target_repos`（及可选 `source_submission_id` / `reporter_name`）后调 `create_task` | [api-and-mcp.md](./references/api-and-mcp.md) |
| 派发新 Worker | 先 `claim_task` 拿 `run_id`，再套模板调 `invoke_subagent` 启动子 Agent | [worker-brief-template.md](./references/worker-brief-template.md) |
| 提交报告 / 审计 / 附件上传 | 核对必填字段、Zod 强校验与 `401`/`403`/`409`/`422` 错误码 | [api-and-mcp.md](./references/api-and-mcp.md) |
| 开启 30 秒长期自治循环 | 加载并配合 **`agent-pm-loop`** 技能执行自续期定时器巡检 | — |

---

## 5. 安全与脱敏红线

- 服务端内置递归敏感信息扫描，命中密钥/Token/密码 URI 会直接返回 **`422`** 拒收。
- 严禁向 `agent-pm` 标题、描述、上下文、报告、审计结论或附件写入：API Token、`apm_*` 真实令牌、私钥、数据库密码 URI、真实姓名/邮箱，或含本机用户名的绝对路径（统一改写为仓库相对路径或 `$HOME` / `~` / `%USERPROFILE%`）。
