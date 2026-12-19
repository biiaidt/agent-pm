# `agent-pm` MCP 工具与 REST API 参考

> 对齐服务端源码：`packages/server/src/mcp.ts`、`packages/server/src/app.ts` 与 `packages/shared/src/schemas.ts`。

## 1. 12 个 MCP 工具速查（端点：`/mcp`，Stateless POST-only Streamable HTTP）

> 服务端 `/mcp` 为**无状态仅 POST 端点**（`GET` / `DELETE` 会返回 `405 Method Not Allowed` 与 `Allow: POST`）。
> `agent-pm-orchestrator` 与 `agent-pm-worker` 暴露同一套 12 个工具 schema，但由各自的 Bearer Token 在服务端强制执行 RBAC 鉴权；调用时务必传对 `ServerName`。

| 工具名 | 推荐调用 `ServerName` | 服务端角色 | 关键参数 | 用途 |
| :--- | :--- | :--- | :--- | :--- |
| `list_projects` | `agent-pm-orchestrator`（或 `worker` 只读） | 全部角色 | `{}` | 列出当前 Token 可访问的项目 |
| `get_project_snapshot` | `agent-pm-orchestrator` | 全部角色 | `project_id`, `capabilities?`, `host?` | 轻量态势快照（容量、活跃/超时 Run、各队列、`context_index`） |
| `get_project_context` | `agent-pm-orchestrator` / `agent-pm-worker` | 全部角色 | `project_id`, `slugs?`, `tags?`, `category?` | 按需读取完整 Markdown 上下文块 |
| `upsert_project_context` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `project_id`, `slug`, `title`, `category`, `summary`, `content`, `tags` | 新增或更新上下文块 |
| `create_task` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `project_id`, `title`, `description?`, `type?`, `priority?` (`0..3`), `status?` (`draft\|ready\|blocked`), `auto_dispatch?`, `acceptance_criteria?`, `required_capabilities?`, `target_repos?`, `blocked_by?`, `related_to?`, `max_retries?` | 创建任务并原子分配 Key（如 `SV-1`） |
| `get_task_detail` | `agent-pm-orchestrator` / `agent-pm-worker` | 全部角色 | `task_key`（如 `SV-1` 或 id） | 读取任务全量详情、阻塞链、Run/报告/审计/附件/事件 |
| `update_task` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `task_key` + 可更新字段（含 `status`, `auto_dispatch`, `blocked_reason`） | 更新任务属性或状态（遵循状态机） |
| `claim_task` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `task_key`, `host`, `agent_name`, `conversation_id`, `branch?`, `workspace_path?`, `model?`, `lease_minutes?` | 原子 CAS 领单加锁并创建 Run 租约 |
| `heartbeat_run` | `agent-pm-worker`（主控代续租用 `orchestrator`） | 全部角色 | `run_id`, `phase` (`claimed\|coding\|building\|testing`), `note?`, `extend_minutes?` | 上报进度并延长租约过期时间 |
| `submit_run_report` | `agent-pm-worker` | 全部角色 | 见第 3 节完整结构 | Worker 提交严格结构化实测报告，任务进入 `in_audit` |
| `submit_audit_verdict` | `agent-pm-orchestrator` | `admin` / `orchestrator` | 见第 4 节完整结构 | 主控提交三轴审计结论；`pass` 自动置 `done` + `pending` |
| `recover_stale_run` | `agent-pm-orchestrator` | `admin` / `orchestrator` | `run_id`, `next_task_status` (`ready\|blocked`), `reason` | 回收僵死/异常 Run 并释放任务锁 |

---

## 2. REST API 兜底映射（`AGENT_PM_URL` + `Authorization: Bearer $AGENT_PM_TOKEN`）

| 能力 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| 健康检查 | `GET /api/health` | 公开接口，返回 `{ status: "ok", version, timestamp }` |
| 项目列表 / 详情 | `GET /api/projects`、`GET /api/projects/:id` | 需鉴权 |
| 项目态势快照 | `GET /api/projects/:id/snapshot?capabilities=web,ios&host=...` | 返回 `ProjectSnapshot` |
| 读取 / 更新上下文 | `GET /api/projects/:id/contexts?slugs=...&tags=...&category=...`、`PUT /api/projects/:id/contexts/:slug` | 渐进式披露 |
| 创建任务 / 详情 / 更新 | `POST /api/projects/:id/tasks`、`GET /api/tasks/:key`、`PATCH /api/tasks/:key` | 支持 `key` 或 `id` |
| 原子领单 | `POST /api/tasks/:key/claim` | 返回 `201 { task, run }`；冲突/满槽位返回 `409` |
| 真机反馈（人工） | `POST /api/tasks/:key/feedback` | `action`: `verified` / `reopen` / `file_bug` |
| 心跳 / 回收 | `POST /api/runs/:runId/heartbeat`、`POST /api/runs/:runId/recover` | 续租或释放锁 |
| 提交报告 / 审计 | `POST /api/runs/:runId/report`、`POST /api/runs/:runId/audit` | 严格 Schema + 敏感扫描 |
| 上传证据附件 | `POST /api/runs/:runId/artifacts` | 支持 `multipart/form-data` 或 JSON Base64（上限 25MB） |
| 下载证据附件 | `GET /api/artifacts/:id` | 返回文件流与 `X-Content-SHA256` |

### `curl` 速查示例

```bash
# 健康检查
curl -fsS "${AGENT_PM_URL:-http://127.0.0.1:3200}/api/health"

# 拉取项目态势快照
curl -fsS -H "Authorization: Bearer $AGENT_PM_TOKEN" \
  "${AGENT_PM_URL:-http://127.0.0.1:3200}/api/projects/<PROJECT_ID>/snapshot"

# 以 JSON Base64 上传构建/测试日志或截图证据
curl -fsS -X POST \
  -H "Authorization: Bearer $AGENT_PM_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"kind":"test_log","filename":"unit-test.log","mime_type":"text/plain","content_base64":"<BASE64>"}' \
  "${AGENT_PM_URL:-http://127.0.0.1:3200}/api/runs/<RUN_ID>/artifacts"
```

---

## 3. `submit_run_report` 合法 Payload 示例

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

## 4. `submit_audit_verdict` 合法 Payload 示例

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

## 5. 状态枚举与常见错误码

- **Task `status`**：`draft | ready | in_progress | in_audit | done | blocked | canceled`
- **Task `human_verification`**：`none | pending | verified | issue_reported`
- **Run `status`**：`claimed | coding | building | testing | submitted | audit_passed | audit_retry | rejected_fabrication | stale | aborted`
- **HTTP 错误码**：
  - `401`：未提供有效 Bearer Token 或 Cookie；
  - `403`：角色或 `project_ids` 越权（如 `worker` 尝试审计或强改 `done`）；
  - `409`：并发领单冲突、并发槽位已满、或对非活跃/非 `submitted` Run 操作；
  - `422`：命中敏感信息扫描（包含密钥/密码 URI 等）。
