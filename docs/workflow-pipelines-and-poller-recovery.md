# 跨项目通用流程记忆池与 0-Token 巡检恢复协议（APM-33）

本文档定义 `agent-pm` 全局基建 **Workflow Pipelines & Recovery Memory Pool** 与 **跨项目 0-Token 巡检恢复底座** 的接入规范，供 `agentpm`、`uninstaller`、`scenevoca` 及后续所有新项目统一复用。

---

## 1. 架构目标与解决的 4 类根因

1. **跨会话/跨 CI 长流程持久化**：将 `合流 → 出包 → 验签 → Test Hub 回归 → 人工签收 → 发布结单` 等多阶段异步流水线状态持久化在 `agent-pm` SQLite（`workflow_pipelines` / `workflow_steps` / `workflow_pipeline_events`），替代易丢失的一次性定时器与会话内存。
2. **服务端权威断档检测与熔断**：每次拉取 `get_project_snapshot` / 列表 / 详情时，服务端自动判定：
   - **衔接断档（`upstream_completed_next_untriggered`）**：上游阶段已完成而下游阶段仍为 `pending` 未触发 → `recovery_action = "trigger_next_step"`；
   - **心跳超时断档（`step_heartbeat_timeout`）**：运行中或等待外部回执的阶段超过 `stall_timeout_seconds` 无心跳 → `recovery_action = "resume_stalled_step"`；
   - **可重试失败（`step_failed_retryable`）**：阶段失败且未达 `max_retries` → `recovery_action = "retry_failed_step"`；
   - **超限自动熔断（`retry_limit_exceeded`）**：达到 `max_retries` 或声明 `retryable: false` → 自动置 `needs_human_attention = true`、`recovery_action = "escalate_human"`，防止死循环并复用 APM-32 Webhook 异步唤醒。
3. **巡检去重指纹 TTL 超时重醒与退避熔断**：消除 `poller-last-state.json` 因单次唤醒半途失败、指纹未变导致的永久静音死锁。
4. **僵尸终端 0-Token 兜底清理**：自动扫描 `orca orchestration worker-list --json`，仅对 **已结算（`succeeded` / `failed`）且 `terminalState=reclaimable` 且归属当前项目** 的会话执行 `orca orchestration worker-release`，绝不误伤运行中或其他项目会话。

---

## 2. 控制面接口（REST + MCP）

| 能力 | REST 路由 | MCP 工具 | 允许角色 |
| --- | --- | --- | --- |
| 创建 / 幂等获取 | `POST /api/projects/:id/pipelines` | `create_workflow_pipeline` | `admin`, `orchestrator` |
| 查询列表 | `GET /api/projects/:id/pipelines` | `list_workflow_pipelines` | `admin`, `orchestrator`, `worker`, `member` |
| 查询详情 | `GET /api/pipelines/:pipelineId` | `get_workflow_pipeline` | `admin`, `orchestrator`, `worker`, `member` |
| 推进阶段 | `POST /api/pipelines/:pipelineId/advance` | `advance_workflow_step` | `admin`, `orchestrator`, `worker` |
| 心跳与外部产物回执 | `POST /api/pipelines/:pipelineId/heartbeat` | `heartbeat_workflow_pipeline` | `admin`, `orchestrator`, `worker` |
| 声明失败 / 自动熔断 | `POST /api/pipelines/:pipelineId/fail` | `fail_workflow_step` | `admin`, `orchestrator`, `worker` |
| 断点恢复 / 重试认领 | `POST /api/pipelines/:pipelineId/recover` | `recover_workflow_pipeline` | `admin`, `orchestrator` |
| 取消流水线 | `POST /api/pipelines/:pipelineId/cancel` | `cancel_workflow_pipeline` | `admin`, `orchestrator` |

> **安全门禁**：所有写入接口均强制经过 APM-20 `assertNoSecrets`（命中密钥/token 返回 `422 SECRET_LEAK_DETECTED`）与 `redactBody` 文本脱敏；幂等防并发双建支持 `idempotency_key` + `on_duplicate: "return_existing" | "conflict"`（`409 PIPELINE_IDEMPOTENCY_CONFLICT`）。

---

## 2.5 Test Hub 自动联动闭环（APM-35）

服务端已在 `TestHubService` 内部事务中打通 Test Hub 与《流程记忆池》的自动原子联动，覆盖所有项目：
- **自动建流与幂等挂接**：调用 `create_test_run` / `rerun_test_run` 成功创建测试单时：
  - 若调用方显式传入 `pipeline_id`（`WP-*` 或 UUID），直接挂接该流程并合并 `external_refs`；
  - 若为 `rerun_test_run`（或同 lineage），自动复用并升级同一条 `WP-*` 流程（绝不产生重复脏流）；
  - 否则自动以幂等 `idempotency_key`（`testhub:idem:<key>` 或 `testhub:root:<root_run_id>`）创建标准 3 步流程：`auto_stages` → `human_signoff` → `release_summary`。
- **状态自动原子同步**：
  - 全部自动化阶段完成并进入 `waiting_for_human` → `auto_stages` 标记 `completed`，`human_signoff` 推进为 `waiting_external`；人工恢复后切回 `running`；
  - Test Run 进入 `blocked` → 原子标记当前步骤 `failed`、递增重试计数、达上限自动熔断并派发 APM-32 Webhook；
  - 绑定修复工单（`link_test_execution_task` 或 `create_task(source_test_execution_id)`）→ 自动将 `linked_task_keys` 同步到 `WP-*` 的 `external_refs`；
  - Test Run 进入 `passed` / `passed_with_warnings` → 标准 3 步流自动全部 `completed`（自定义多步流仅完成测试步并保留下游步骤）；
  - Test Run 进入 `canceled` → 原子取消关联 `WP-*` 并记录 `canceled_reason`。
- **`external_refs` 留痕**：始终保留 `test_run_id`、`test_task_id`、`build_number`、`version`、`variant_key`、`linked_task_keys`。

---

## 3. Snapshot 紧凑摘要（严守 APM-18 瘦身红线）

`get_project_snapshot(project_id)` 新增 4 个紧凑字段（不含事件流或大段日志）：
- `active_pipelines[]`
- `stalled_pipelines[]`
- `actionable_pipelines[]`
- `pipeline_counts`（`{ active, stalled, actionable, needs_human_attention, completed, canceled }`）

---

## 4. 跨项目 0-Token 巡检底座使用方式

### Node.js 项目（如 `agentpm` / `scenevoca` / macOS 宿主机）
- 通用核心模块：`scripts/poller-recovery-core.mjs`
- AgentPM 首站自举脚本：
  ```bash
  AGENT_PM_ORCHESTRATOR_TOKEN=apm_xxx \
  node scripts/agentpm-poller-watchdog.mjs \
    --url http://127.0.0.1:3200 \
    --project agentpm \
    --ttl-seconds 300 \
    --max-wakeups 5 \
    --reclaim-workers
  ```

### Windows / PowerShell 项目（如 `uninstaller` / `DESKTOP-CYULC1`）
- 复用模板：`scripts/templates/poller-recovery.ps1`
  ```powershell
  .\scripts\templates\poller-recovery.ps1 `
    -ProjectId uninstaller `
    -TaskKeyPrefixes @('UNINST') `
    -WorkspaceHints @('uninstaller') `
    -TtlSeconds 300 `
    -MaxConsecutiveWakeups 5 `
    -ReclaimWorkers
  ```
