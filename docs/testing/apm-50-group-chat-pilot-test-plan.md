# APM-50 测试文档与 Test Hub 套件定义：群聊路由薄 Skill 与 `AgentPM工作群` 试点端到端闭环

本文档记录 `APM-50`（参数化群聊拆条路由薄 Skill、`AgentPM工作群` 试点配置、其余 2 群一键推广清单、可重复 5 态 E2E 回归脚本与隔离端口 Web `/conversations` 联调验真）的测试矩阵、跨机真机 Orca 探测结论、运行命令与 Test Hub 套件定义。

---

## 1. 自动化与端到端覆盖矩阵

- **自动化单测与契约门禁**：`packages/server/test/group-chat-pilot-apm50.test.ts`
- **可重复 E2E 回归脚本**：`scripts/test-group-chat-routing-e2e.mjs`（内置 `:3200` 保护拒止，支持 `--mode mock` 与 `--mode live-orca`）
- **Test Hub 套件 JSON 载荷**：`docs/testing/apm-50-test-hub-suite.json`（格式 `agent-pm.test-suites/v1`，可直接导入 `POST /api/projects/agentpm/test-suites/import` 或 MCP `import_test_suites`）

| 验收条款 | 验证维度 | 断言要点 |
| :--- | :--- | :--- |
| **AC-1** | 参数化薄 Skill 防膨胀 | `skills/group-chat-router/SKILL.md` 严格 `<= 200` 行；完整覆盖 `bot-group-member-*` 仅群聊白名单、Home Chat / 定时巡检 / Worker / `gemini-agent-watcher` 零触发排除集合、触发阈值、`<project>-main` 统一归属、`总管2号` 建单转交、防多 Bot 重复占锁协议与群聊极简回执模板 |
| **AC-2** | `AgentPM工作群` 试点配置 + 2 群推广清单 | `skills/group-chat-router/references/agentpm-pilot-and-rollout.md` 提供 `agentpm` 试点参数表（含实测核验的群座 ID）、可直接合入 Windows 侧 `agentpm-main` 及同群 Bot `SOUL.md` 的极简规则补丁（保留方案 B 后台协作不互踢红线），以及冻结态「其余 2 群一键推广接入清单」（零触碰 `uninstaller-*` 与 `scenevoca-*`） |
| **AC-3 / AC-4** | 5 态路由 + 重试告警 + 幂等 + Web `/conversations` | ① 干跑零副作用；② 单议题新话；③ 多议题 N:M 拆分 2 个独立对话且严格零串味；④ 同议题续聊命中同一 `orca_chat_id`；⑤ 关闭绑定后重建与运行期 `CHAT_CLOSED` 自愈均注入精炼 `topic.summary` 并换绑新 `orca_chat_id`；⑥ `source="home"` / `"manual"` 严格返回 `422 ROUTE_SOURCE_NOT_ALLOWED` 且零发车；⑦ 轻互动直通跳过；⑧ 多 Bot 同 `source_message_id` 并发返回 `duplicate_noop`；⑨ 冷启动首败自动重试 1 次成功、连续失败回写 `failed` + stderr 显式 `ALERT:`；⑩ 隔离 `:3297` Playwright 真实打开 Web `/conversations` 核验绑定卡片、路由流水、失败告警并截图上传 |
| **AC-5** | 负向假完成反例校验 | 禁止未跑通端到端仅交文档；禁止 Home Chat 误触发或未拆混合原话整包注入；禁止越权改动 `uninstaller`/`scenevoca`；禁止同议题续聊重开新对话或同消息双发车；禁止伪造跨机真机 Orca 回执 |

---

## 2. 隔离端口实测与全量回归命令（端口 `3297` + `/tmp/apm-50-test-data`）

> **严禁触碰线上 `:3200` 与仓库 `./data`**。测毕须清理 `:3297` 临时服务与 `/tmp/apm-50-test-data`。

```bash
# 1. 类型检查、完整构建与全量自动化测试（含 group-chat-pilot-apm50.test.ts）
npm run typecheck && npm run build && npm test

# 2. 聚焦运行 APM-50 专项测试
npm run test:file -- group-chat-pilot-apm50.test.ts

# 3. 启动隔离实例（:3297）并执行可重复 E2E 回归（Mock Orca 模式）
PORT=3297 DATA_DIR=/tmp/apm-50-test-data node scripts/start-isolated.mjs --port 3297 --data-dir /tmp/apm-50-test-data --clean
node scripts/test-group-chat-routing-e2e.mjs \
  --url http://127.0.0.1:3297 \
  --token "$ORCH_TOKEN" \
  --project agentpm \
  --mode mock \
  --json

# 4. 上传 Web /conversations 联调截图（kind=screenshot）
node scripts/upload-artifacts.mjs --run-id <RUN_ID> /tmp/apm-50-screenshots
```

---

## 3. Mac 隔离工作树 vs Windows 宿主机真机 Orca 实测边界说明

在 Mac 隔离工作树执行真机 Orca 探测的实测结果如下：

1. **只读探测可达**：`orca bot chats --environment windows --bot agentpm-main --json` 返回 `ok: true`，确认 `bot:agentpm-main` 运行在配对服务器 `"windows"`（`DESKTOP-CYULC1`），其真实群座 ID 为 `bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db`（`AgentPM工作群`），Home Chat ID 为 `1584763b-82b0-4c4a-976c-477b33355c31`。
2. **跨机发车受 Orca 平台安全护栏约束**：
   - 本机不带 `--on` 调用 `orca orchestration send --to bot:agentpm-main ...` 返回 `runtime_error: There is no bot named agentpm-main on this computer. agentpm-main is on windows: use --on windows --to bot:agentpm-main.`；
   - 带 `--on windows` 调用时，Orca 协调护栏明确拒绝：`forbidden: This work is coordinated from DESKTOP-CYULC1, so it cannot use --on. Ask that coordinator instead. No effects were applied.`。
3. **Windows 协调器 `agentpm-main` 一键补跑真机 Orca 闭环命令**（在 `DESKTOP-CYULC1` 本机对隔离端口执行，测毕自动关闭测试独立对话）：
   ```bash
   node scripts/test-group-chat-routing-e2e.mjs \
     --url http://127.0.0.1:3297 \
     --token "$ORCH_TOKEN" \
     --project agentpm \
     --mode live-orca \
     --json
   ```
   并在确认真机闭环通过后，将 [skills/group-chat-router/references/agentpm-pilot-and-rollout.md](../../skills/group-chat-router/references/agentpm-pilot-and-rollout.md) 第 2 节补丁合入 Windows 本机 `agentpm-main` 等试点 Bot 的 `SOUL.md`（切勿触碰 `uninstaller-*` 与 `scenevoca-*`）。
