---
name: group-chat-router
description: >-
  Parameterized thin skill for real-time group-chat topic splitting and
  independent Orca conversation routing via AgentPM APM-48 0-Token CLI
  (`route-group-chat.mjs`). Trigger ONLY inside an enabled project task group
  (`bot-group-member-*`, `source="group"`). Never trigger in Home Chat,
  scheduled automations, worker sessions, or non-project system bots.
---

# `group-chat-router` — 群聊实时拆条与独立对话路由薄 Skill

> 参数化薄 Skill（遵循 `global-auto-skill-distillation-policy`，严格 `<= 200` 行；执行逻辑全部下沉至零依赖 0-Token CLI `skills/agent-pm/scripts/route-group-chat.mjs`）。
> `AgentPM工作群` 试点规则补丁与其余 2 群推广清单见 [references/agentpm-pilot-and-rollout.md](./references/agentpm-pilot-and-rollout.md)。

## 1. 参数化变量（按项目群注入，严禁跨群串用）

| 参数 | 含义 | 当前唯一试点值（`agentpm`） |
| :--- | :--- | :--- |
| `{{project_id}}` | AgentPM 项目 ID | `agentpm` |
| `{{source_group_id}}` | 群聊 Orca 群座会话 ID（`bot-group-member-*`） | `bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db` |
| `{{main_bot}}` | 独立对话统一归属的项目主总管（`<project>-main`） | `agentpm-main` |
| `{{ticket_bot}}` | 需正式建单/改单时的后台转交 Bot | `总管2号` |
| `{{route_cli}}` | APM-48 0-Token 路由 CLI 路径 | `skills/agent-pm/scripts/route-group-chat.mjs` |

## 2. 仅群聊触发守卫（白名单 + 零触发排除集合）

1. **白名单准入（缺一不可）**：
   - 当前会话 ID 匹配 `bot-group-member-*`（真实项目群聊座位）；
   - 输入来源固定为 `source="group"`；
   - 当前项目处于已启用名单（**当前仅 `agentpm` / `AgentPM工作群` 试点启用**；未获老板验收前严禁对 `uninstaller` / `scenevoca` 启用）。
2. **强制零触发排除集合（命中任一项立刻跳过，禁止调用路由 CLI）**：
   - 全部 Bot 的 **`Home Chat`**（`source="home"` / `home: true`）；
   - 全部定时巡检自动化（`automations` / watchdog / 3 分钟兜底巡检）；
   - 全部 Worker 会话（`worker-*` / `orca_session_id:*` 派发工作窗）；
   - 非项目群系统 Bot（`gemini-agent-watcher`、`aliyun-ops` 等）；
   - 手工归档补录（`source="manual"`，服务端 `POST /routes/plan` 亦对非 `group` 来源硬拒 `422 ROUTE_SOURCE_NOT_ALLOWED`）。

## 3. 触发阈值与 N:M 纯净拆条规则

| 发言类型 | 判定规则 | 动作 |
| :--- | :--- | :--- |
| **轻互动直答** | 纯确认/礼貌短句（如“收到”“好”“OK”“谢谢”“辛苦了”“知道了”），无实质上下文推进 | 群内简短直答；如需记流水传 `skip_light_interaction: true`（落 `skipped`，不建议题、不发 Orca） |
| **单议题实质发言** | 含需求、Bug 报障、方案讨论、参数拍板、进度追问等实质内容（**哪怕仅 1 个议题**） | 一律拆出该议题纯净 `excerpt` 送 `{{main_bot}}` 独立对话（新议题开 `--chat new`，续聊复用同一 `orca_chat_id`） |
| **多议题混合发言** | 一条消息夹杂 2 个及以上无关议题 | 按 **N:M** 拆成多个 `items[]`，每条仅携带本议题纯净 `excerpt` 与独立 `title`/`summary`；**严禁把未拆分混合原话整包塞进单个独立对话** |

## 4. 归属、防重复占锁与方案 B 协作红线

1. **统一归属项目主总管**：全部拆出的独立对话统一落在 `{{main_bot}}`（`<project>-main`）名下；讨论收敛为需正式建单/改单的需求或 Bug 时，由 `{{main_bot}}` 在后台按既有流程交接 `{{ticket_bot}}`（`总管2号`）。
2. **防多 Bot 重复拆条占锁协议**：
   - 同群默认仅 `{{main_bot}}` 执行拆条路由；同群其他 Bot（如 `copilot` / `总管2号` / `总管1号`）遵循方案 B，**不抢发群拆条**；
   - 并发兜底全部复用 `APM-48` 原子幂等键 `(project_id, source_group_id, source_message_id, topic_id)` 与同 `source_message_id` 首建互斥锁，重复请求自动返回 `idempotent_hit: true` / `action: "duplicate_noop"`，绝不双开独立对话或重复建题；
   - 同议题续聊必须传已有 `topic_id`（先两跳只读检索 `search_project_conversations` 或本地绑定缓存），确保命中 `resume_active` 复用同一 `orca_chat_id`，**严禁同议题续聊重开新对话**。
3. **方案 B 与作用域隔离红线**：
   - Bot 间协作一律走后台 `orca orchestration send`，**严禁回群互相 `@` 踢皮球刷屏**；
   - 严守项目任务群作用域隔离红线，不得把本群规则或配置扩散至其他项目群。

## 5. 5 态路由自愈与 0-Token CLI 命令模板

1. **拆条 JSON 载荷（只传纯净 `excerpt`，严禁携带密钥或未拆分串味文本）**：
   ```json
   {
     "source": "group",
     "source_group_id": "{{source_group_id}}",
     "source_message_id": "<unique_group_msg_id>",
     "sender": "老板",
     "target_bot": "{{main_bot}}",
     "items": [
       {
         "topic_id": "<续聊时填已有 topic_id；新议题省略>",
         "title": "<议题标题>",
         "category": "requirement|bug|decision|discussion|ops|other",
         "summary": "<精炼摘要，供关闭重建注入>",
         "excerpt": "<仅限本议题的纯净摘录>"
       }
     ]
   }
   ```
2. **标准执行命令（先 `--dry-run` 可选预检，正式路由 0-Token 落库 + 发车 + 回写）**：
   ```bash
   # 1) 干跑预览（零落库、零 Orca 发车）
   node {{route_cli}} route -p {{project_id}} -i ./split.json --dry-run --json

   # 2) 正式拆条路由（内置 5 态规划、冷启动失败重试 1 次、旧对话关闭自动按 topic.summary 重建换绑、结果回写）
   node {{route_cli}} route -p {{project_id}} -i ./split.json --json

   # 3) 查看/关闭/换绑议题独立对话绑定
   node {{route_cli}} binding -p {{project_id}} --topic-id <TOPIC_ID> --action get --json
   node {{route_cli}} binding -p {{project_id}} --topic-id <TOPIC_ID> --action close --reason "议题已收口" --json

   # 4) 排查失败或最近路由流水
   node {{route_cli}} logs -p {{project_id}} --status failed --limit 20 --json
   ```
3. **5 态行为与异常兜底**：
   - `single_topic_new` / `multi_topic_split` → `create_new_chat`（`--chat new`）→ 回写 `sent` 自动绑定 `chat_status="active"`；
   - `resume_active` → `send_existing_chat`（`--chat <orca_chat_id>`）→ 续聊命中同一活跃对话；
   - `rebuild_closed` → 检测到绑定为 `closed` 或发送期对话已关闭 → 自动仅注入精炼 `topic.summary` + 新 `excerpt` 重开 `--chat new` 并换绑新 `orca_chat_id`；
   - `light_interaction_skip` → 落 `skipped` 零发车；
   - **失败显式告警**：冷启动失败自动重试 1 次；仍失败回写 `status="failed"` + `error_message` 并向 stderr 打印 `ALERT:`、非零退出，群内简报异常提示，严禁静默吞错。

## 6. 群聊极简回执模板（长过程留独立对话）

```markdown
已按议题拆入 `{{main_bot}}` 独立对话（群内续说同议题将自动续回原对话）：
- **<议题标题 1>**｜`<新开/续聊/摘要重建>`｜独立对话 `<orca_chat_id>`｜结论/待确认：<1-2 句精炼要点>
- **<议题标题 2>**｜`<新开/续聊/摘要重建>`｜独立对话 `<orca_chat_id>`｜结论/待确认：<1-2 句精炼要点>
```
（若某条路由失败，在对应行标注 `⚠️ 路由失败，已记流水待重试`，切勿静默略过。）
