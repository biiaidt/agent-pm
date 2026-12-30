# APM-48 测试文档与 Test Hub 套件定义：群聊对话实时拆条与独立对话路由

本文档记录 `APM-48`（后端绑定底座、幂等路由 API/MCP 与 0-Token 路由 CLI）的自动化测试矩阵、负向假完成反例校验门禁，以及可直接导入 AgentPM Test Hub 的 `agent-pm.test-suites/v1` 套件定义载荷。

## 1. 自动化测试覆盖矩阵

- 自动化测试入口：`packages/server/test/conversation-routing-apm48.test.ts`
- 全量回归命令（隔离工作树执行，严禁触碰线上 `:3200` 与 `./data`）：
  ```bash
  npm run typecheck && npm run build && npm test
  ```
- 聚焦单测命令：
  ```bash
  npm run test:file -- conversation-routing-apm48.test.ts
  ```

| 验收条款 | 测试维度 | 自动化用例断言要点 |
| --- | --- | --- |
| **AC-1** | `APM-46` 旧库增量迁移幂等性 | 构造不含绑定字段与 `conversation_route_logs` 的旧库并写入存量议题 → 重复 `openDatabase()` 两次 → 8 个绑定字段补齐、存量议题绑定字段为 `null`、`conversation_route_logs` 与幂等唯一约束就绪、存量数据零丢失 |
| **AC-2.1 / AC-6.1** | 来源白名单硬拒绝 | `source="home"` / `source="manual"` 调 REST `POST /routes/plan` 与 MCP `plan_group_conversation_route` 均返回 `422 ROUTE_SOURCE_NOT_ALLOWED`，且零落库 |
| **AC-2.2** | 绑定状态 4 态与 `<project>-main` | `bind`（默认 `<project>-main`）→ `rebind`（刷新 `chat_bound_at`、清空 `chat_closed_at`）→ `close`（写 `chat_closed_at`）→ `mark_failed` → `unbind`（清 `orca_chat_id`），并验证 `search_project_conversations` / `get_conversation_topic` 绑定摘要回显 |
| **AC-2.3 / AC-2.4** | 路由 5 场景 + N:M 纯净摘录 | ① 单议题新话（`create_new_chat`）→ 回写 `sent` 自动绑 `active`；② 续聊活跃会话（`resume_active` 命中同 `orca_chat_id`）；③ 旧会话关闭/失效摘要重建（`rebuild_closed` 仅注入精炼 `topic.summary` + 纯净 `excerpt`，回写自动换绑新 `orca_chat_id`）；④ 单消息 N:M 多议题拆条（`multi_topic_split`，两条独立 `excerpt` 互不串味且不含未拆分原文）；⑤ 轻互动直通跳过（`light_interaction_skip` 落 `skipped`，不建议题） |
| **AC-1 / AC-6.2** | 多 Bot 并发幂等防重 | 同 `(project_id, source_group_id, source_message_id, topic_id)` 及多 Bot 同 `source_message_id` 无 `topic_id` 并发发车均返回 `idempotent_hit: true` / `action: "duplicate_noop"`，绝不重复建题或双开发车；`failed` 记录支持 `retry_failed: true` 显式重放自愈 |
| **AC-3 / AC-6.3** | 跨项目隔离、422 脱敏、4 角色 RBAC、Snapshot 零膨胀 | 跨项目 Token 返 `403 PROJECT_SCOPE_DENIED`，跨项目 `topic_id`/`routeLogId` 返 `404`；密钥样本触发 `422 SECRET_LEAK_DETECTED` 零明文落库；`admin`/`orchestrator` 可写、`worker`/`member` 写返 `403` 只读返 `200`；`get_project_snapshot` 路由前后顶层结构零变化 |
| **AC-4 / AC-5 / AC-6.4** | 0-Token CLI `route-group-chat.mjs` E2E | 隔离 HTTP 服务 + mock Orca 实测：`--help`、`--dry-run --json`（零落库/零发车）、`home` 拒绝、新话开聊与绑定、续聊复用旧 `orca_chat_id`、冷启动失败自动重试 1 次、活跃会话运行期关闭自动按 `topic.summary` 摘要重建换绑、连续失败回写 `failed` + stderr 显式 `ALERT:` + 非零退出码、`binding`/`logs` 子命令 |

## 2. 隔离端到端实测命令（端口 `3295` + `/tmp/apm-48-test-data`）

```bash
# 启动隔离实例（绝不触碰 :3200）
npm run start:isolated -- --port 3295 --data-dir /tmp/apm-48-test-data --clean --smoke

# 预览与执行 0-Token 路由 CLI（配合 mock --orca-bin）
node skills/agent-pm/scripts/route-group-chat.mjs route \
  -p agentpm --url http://127.0.0.1:3295 --token "$ORCH_TOKEN" \
  -i ./split.json --dry-run --json
```

## 3. Test Hub 套件定义载荷（`agent-pm.test-suites/v1`）

可直接通过 `POST /api/projects/agentpm/test-suites/import` 或 MCP `import_test_suites` 导入：

```json
{
  "schema_version": "agent-pm.test-suites/v1",
  "suites": [
    {
      "suite_key": "apm-48-group-chat-routing",
      "name": "APM-48 群聊实时拆条与独立对话路由回归套件",
      "description": "验证 APM-48 增量迁移、来源白名单、5 态路由与幂等防重、RBAC/脱敏与 0-Token CLI 闭环。",
      "enabled": true,
      "stages": [
        {
          "stage_key": "stage-backend-routing-gate",
          "name": "后端迁移、REST/MCP 与 0-Token CLI 闭环门禁",
          "mode": "serial",
          "failure_policy": "block_immediately",
          "smoke": true,
          "cases": [
            {
              "case_key": "apm48-unit-and-integration",
              "title": "运行 APM-48 后端与 CLI 全量自动化测试",
              "smoke": true,
              "instructions": "在隔离工作树执行 npm run typecheck && npm run build && npm run test:file -- conversation-routing-apm48.test.ts && npm test。",
              "expected_criteria": "全部测试通过，零改动 packages/web/ 与 get_project_snapshot。",
              "checkpoints": [
                {
                  "checkpoint_key": "cp-migration-and-routing-tests",
                  "title": "APM-48 专项与全量测试通过",
                  "verify_type": "command",
                  "execution_mode": "automated",
                  "required": true,
                  "evidence_required": false,
                  "expected": "conversation-routing-apm48.test.ts 与全量 npm test 退出码 0，0 failures"
                },
                {
                  "checkpoint_key": "cp-source-whitelist-and-idempotency",
                  "title": "非群来源拒绝与并发幂等防重验证通过",
                  "verify_type": "command",
                  "execution_mode": "automated",
                  "required": true,
                  "evidence_required": false,
                  "expected": "home/manual 返 422 ROUTE_SOURCE_NOT_ALLOWED；重复 source_message_id 返 duplicate_noop"
                },
                {
                  "checkpoint_key": "cp-cli-isolated-e2e",
                  "title": "0-Token route-group-chat.mjs 隔离端口闭环实测通过",
                  "verify_type": "command",
                  "execution_mode": "automated",
                  "required": true,
                  "evidence_required": false,
                  "expected": "dry-run、活跃续聊、冷启动重试 1 次、关闭摘要重建与失败回写均通过"
                }
              ]
            }
          ]
        }
      ]
    }
  ]
}
```
