# 三群全局落地配置与推广验收记录（APM-50 / APM-51 / APM-53）

> **作用域隔离红线（最高优先级）**：
> 2026-12-30 经老板明确拍板「3（应用到全局）」，群聊实时拆条路由（APM-50）与「谁接话谁记 + 0-Token 定时增量自动采集」（APM-51）已正式推广至全部 3 个项目群（`AgentPM工作群`、`卸载任务群`、`SceneVoca任务组`）。
> **严格隔离原则始终有效**：每个项目群独立维护白名单 `bot-group-member-*` 席位 ID、独立 `project_id`、独立游标文件与本群既有红线（Append-only 追加，不覆盖既有 `SOUL.md` 红线）；严禁跨项目串味，严禁抓取或触发任何 Home Chat、定时巡检或 Worker 会话。

---

## 1. `AgentPM工作群` 试点参数表（已上线 · 1/3）

| 参数项 | 试点实测/锁定值 | 说明 |
| :--- | :--- | :--- |
| `project_id` | `agentpm` | AgentPM 项目作用域 ID |
| 试点群名称 | `AgentPM工作群` | 首个上线群（APM-50 / APM-51 试点，1/3） |
| `source_group_id` | `bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db` | `agentpm-main` 在 `AgentPM工作群` 的真实 Orca 群座 ID（通过 `orca bot chats --environment windows --bot agentpm-main --json` 核验） |
| 主路由 & 独立对话归属 Bot | `agentpm-main`（`bot:587f1239-cca3-470d-b750-cd6ffe160f76`） | 唯一默认群拆条路由执行者；所有拆出的独立对话统一落其名下 |
| 同群防抢发协同 Bot | `agentpm-copilot` / `总管2号` / `总管1号` | 遵循方案 B 后台协作不回群互踢；不抢发群拆条路由；需正式建单时由 `agentpm-main` 在后台转交 `总管2号` |
| 明确零触发排除集合 | `agentpm-main` Home Chat（`1584763b-82b0-4c4a-976c-477b33355c31`）、其余全部 Bot Home Chat、全部定时巡检自动化、全部 Worker 会话、`gemini-agent-watcher`、`aliyun-ops` | 任何非 `bot-group-member-*` 或非 `source="group"` 会话一律 0 触发 |
| 0-Token 路由与采集 CLI | `skills/agent-pm/scripts/route-group-chat.mjs`、`skills/agent-pm/scripts/orca-group-archive.mjs` | 复用 APM-48/51 REST API、SQLite 幂等去重与冷启动重试 1 次；独立游标 `.agent-pm\agentpm-group-archive-cursor.json`（实测 `total=36`） |
| Web 管理与验收入口 | `/conversations`（项目选 `agentpm`） | APM-49 独立对话 4 态绑定卡片、路由流水、换绑/解绑/联动关闭 |

---

## 2. Windows 侧 `AgentPM工作群` Bot `SOUL.md` 试点规则补丁（可直接合入）

> 说明：Windows 宿主机（`DESKTOP-CYULC1`）各 Bot 的 `~/.orca/bots/<bot>/SOUL.md` 位于协调器本机，Mac 隔离工作树不直接写入宿主文件系统。待协调器 `agentpm-main` 复核本 PR 后，直接将下方对应极简片段追加到对应 Bot 的 `SOUL.md`（**完整保留现有方案 B 后台协作不互踢红线与项目任务群作用域隔离红线**）。

### 2.1 追加至 `agentpm-main` `SOUL.md`（试点主路由者）

```markdown
## AgentPM工作群实时拆条与独立对话路由（APM-50 试点 · 仅限本群）

- **唯一触发白名单**：仅当当前会话为 `AgentPM工作群`（`bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db`，`source="group"`）时生效；**Home Chat、定时巡检、Worker 会话与其他群严禁触发**。
- **触发阈值**：纯确认/礼貌短句（如“收到”“好”“OK”“辛苦了”）直接在群内简短回复；凡实质需求、Bug、讨论、拍板或混合发言（哪怕仅 1 个议题），一律按议题拆出纯净 `excerpt` 走 `skills/group-chat-router/SKILL.md` 与 `node skills/agent-pm/scripts/route-group-chat.mjs route -p agentpm ...` 送入 `agentpm-main` 名下独立对话。
- **零串味与续聊复用**：单消息多议题必须按 N:M 拆分，严禁把未拆混合原话整包塞进单一独立对话；同议题续说必须先匹配既有 `topic_id` 命中同一活跃 `orca_chat_id`（旧对话已关闭时由 CLI 自动按精炼 `topic.summary` 重建换绑）。
- **极简群回执 & 方案 B 红线**：群内仅回「路由索引 + 精炼结论/待确认项」，长过程留独立对话；需正式建单/改单时由 `agentpm-main` 后台 `orca orchestration send` 转交 `总管2号`，**严禁在群内 Bot 间互相 `@` 踢皮球刷屏**。
- **作用域红线**：本规则仅限 `agentpm` / `AgentPM工作群` 试点，严禁扩散至 `uninstaller` 或 `scenevoca`。
```

### 2.2 追加至试点同群 `agentpm-copilot` / `总管2号` / `总管1号` `SOUL.md`（防多 Bot 重复拆条）

```markdown
## AgentPM工作群拆条路由防重协同（APM-50 试点 · 仅限本群）

- 在 `AgentPM工作群` 中，群消息实时拆条与独立对话路由由 `agentpm-main` 唯一负责执行；本 Bot **不抢发** `route-group-chat.mjs`，避免重复拆条或双开独立对话。
- 如确有被明确点名或兜底触发拆条场景，必须携带同一 `source_group_id` 与 `source_message_id` 走 `route-group-chat.mjs` 触发后端幂等去重（`duplicate_noop`），并严守方案 B（后台协作、不回群互踢）与单项目作用域隔离红线。
```

---

## 3. 全局推广上线记录与三群验收状态（APM-53 · ✅ 已全部上线）

> **推广拍板与落盘时间**：2026-12-30 老板明确拍板「3（应用到全局）」并解除原 APM-50 冻结门禁后，Windows 宿主机（`DESKTOP-CYULC1`）已完成 `卸载任务群`（`uninstaller`）与 `SceneVoca任务组`（`scenevoca`）双群 `SOUL.md` Append-only 追加、0-Token 定时增量采集挂点挂载以及首轮/二轮真实采集、去重与跨项目隔离验真。

### 3.1 全部 3 个项目群上线总览

| 项目群 (`project_id`) | 状态 | 主路由席位 (`*-main`) | 协同/防重席位 (`*-copilot`) | 0-Token 定时采集挂点与独立游标 | 实测留存 / 去重 / 隔离 | 既有红线保留 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `AgentPM工作群` (`agentpm`) | ✅ 已上线（APM-50 / APM-51） | `agentpm-main`<br>`bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db` | `agentpm-copilot` / `总管2号` / `总管1号` | 游标：`.agent-pm\agentpm-group-archive-cursor.json` | `total=36`；Home Chat / 巡检 / Worker 零触发 | 方案 B 后台协作不互踢、单项目隔离 |
| `卸载任务群` (`uninstaller`) | ✅ 已上线推广（APM-53，2026-12-30） | `uninstaller-main`<br>`bot-group-member-08808685-6492-4d10-87fb-340be7f28bad` | `uninstaller-copilot`<br>`bot-group-member-3ec25d59-60a3-429f-a954-387510686cca`（同群防抢发含 `uninstaller-db` / `总管2号` / `总管1号`） | 挂点：`uninstaller-copilot\skills\uninstaller-poller\precheck.ps1`（AST 0 错）<br>游标：`.agent-pm\uninstaller-group-archive-cursor.json` | R1：`added=37`（`fetched=100`, `skipped_non_message=63`, `failed=0`, `rejected_422=0`）<br>R2：`added=0`, `skipped_seen=37`, `failed=0`<br>API 回读：`HTTP 200`, `total=37`, `wrong_project_count=0` | Append-only 追加；100% 保留常态化 dev、Codex 失败即停、方案 B 与单项目隔离红线 |
| `SceneVoca任务组` (`scenevoca`) | ✅ 已上线推广（APM-53，2026-12-30） | `scenevoca-main`<br>`bot-group-member-e637d1b9-6b08-4ef5-a49b-2ed638e66131` | `scenevoca-copilot`<br>`bot-group-member-991d30ae-1a70-4f42-8a9e-9e9b6466a194`（同群防抢发含 `总管2号` / `总管1号`） | 挂点：`scenevoca-copilot\skills\scenevoca-poller\precheck.ps1`（AST 0 错）<br>游标：`.agent-pm\scenevoca-group-archive-cursor.json` | R1：`added=14`（`fetched=54`, `skipped_non_message=40`, `failed=0`, `rejected_422=0`）<br>R2：`added=0`, `skipped_seen=14`, `failed=0`<br>API 回读：`HTTP 200`, `total=14`, `wrong_project_count=0` | Append-only 追加；100% 保留禁写线上生产库/服务、方案 B 与单项目隔离红线 |

- **负向守卫实测**：向 `orca-group-archive.mjs` 传入 Home Chat ID 稳定拒绝返回 `exit=2`、`error=GROUP_ID_NOT_ALLOWED`，严禁抓取或触发任何非 `bot-group-member-*` 会话。
- **Windows `SOUL.md` 落盘清单（Append-only，零覆盖既有红线）**：
  - `uninstaller-main\SOUL.md`：卸载任务群实时拆条、谁接话谁记与 0-Token 自动采集（`bot-group-member-08808685-6492-4d10-87fb-340be7f28bad`）
  - `uninstaller-copilot\SOUL.md`：卸载任务群「谁接话谁记」与防重协同（`bot-group-member-3ec25d59-60a3-429f-a954-387510686cca`）
  - `scenevoca-main\SOUL.md`：SceneVoca任务组实时拆条、谁接话谁记与 0-Token 自动采集（`bot-group-member-e637d1b9-6b08-4ef5-a49b-2ed638e66131`）
  - `scenevoca-copilot\SOUL.md`：SceneVoca任务组「谁接话谁记」与防重协同（`bot-group-member-991d30ae-1a70-4f42-8a9e-9e9b6466a194`）

### 3.2 新项目群复用接入与 0 停机回滚核对清单（标准 Runbook）

1. **获取真实群座 ID**：
   ```bash
   orca bot chats --bot {{main_bot}} --json
   ```
   记录目标群 `bot-group-member-*` ID 作为 `{{source_group_id}}`，同时记录 `home: true` ID 纳入零触发核验。
2. **校验 CLI 与 Token 作用域**：确认目标 `{{project_id}}` 具备有效 `orchestrator` Token，且无跨项目污染。
3. **干跑预检（零落库、零发车）**：
   ```bash
   node skills/agent-pm/scripts/route-group-chat.mjs route \
     -p {{project_id}} --group-id "{{source_group_id}}" --message-id "rollout-dryrun-001" \
     --source group --target-bot "{{main_bot}}" \
     --payload '{"items":[{"title":"推广预检议题","category":"discussion","summary":"推广干跑预检","excerpt":"确认参数与路由计划正常"}]}' \
     --dry-run --json
   ```
   确认输出 `ok: true`, `dry_run: true`, `default_target_bot: "{{main_bot}}"`, `action: "create_new_chat"`。
4. **负向守卫预检（Home Chat 必须拒绝）**：
   将上条命令改为 `--source home`（不加 `--dry-run` 或在隔离测试端口），确认稳定返回 `422 ROUTE_SOURCE_NOT_ALLOWED` 且零落库。
5. **追加 `SOUL.md` 规则补丁**：将第 2.1 节模板中的 `agentpm` / `AgentPM工作群` / `agentpm-main` / `source_group_id` 替换为 `{{project_id}}` 对应值后追加至 `{{main_bot}}` `SOUL.md`；将第 2.2 节防重协同声明追加至同群 `{{copilot_bot}}` 等成员 `SOUL.md`（保留各群原有方案 B 规则）。
6. **生产前最小闭环验真**：在隔离端口（或受控测试消息）实测 1 次「双议题 N:M 拆条 → 同议题续聊复用 → 关闭后摘要重建 → Web `/conversations` 核验」，完毕后立即关闭测试独立对话并清理测试议题。
7. **上线首日巡检**：在 Web `/conversations` 切到目标项目 `{{project_id}}`，按绑定状态筛选 `failed`，或运行：
   ```bash
   node skills/agent-pm/scripts/route-group-chat.mjs logs -p {{project_id}} --status failed --limit 20 --json
   ```
   确认零未处理失败流水、零 Home Chat 误触发、零同消息多 Bot 重复发车。
8. **一键回滚开关（0 停机）**：
   - 若推广后出现异常，立即从 `{{main_bot}}` 的 `SOUL.md` 移除「群聊实时拆条与独立对话路由」段落即可秒级停用；
   - 已产生的议题与绑定保留在 AgentPM 数据库与 Web `/conversations` 只读可查，如需收口可通过 Web 绑定卡片或 CLI `binding --action close` 批量关闭，无需回滚数据库迁移或重启 `:3200`。
