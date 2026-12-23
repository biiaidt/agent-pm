---
name: agent-pm-loop
description: >-
  Long-running autonomous orchestrator loop skill paired with `agent-pm`. Polls
  `agent-pm` state every 30 seconds (via self-rearming `schedule` one-shot
  timers with instant subagent wake-up, never shell `sleep`), dispatches worker
  subagents, performs non-code-review 3-axis evidence audits against
  `transcript.jsonl`, recovers stale leases, and keeps loop state externalized
  to survive context compaction. Trigger when the user asks to start a 30s
  continuous monitoring/dispatch loop on `agent-pm` in a new conversation.
---

# `agent-pm-loop` — 30 秒长期自治巡检与调度循环

本技能在 **`agent-pm`** 协议之上，驱动一个长期运行的 **Orchestrator 主控循环**：每 **30 秒**读取一次项目状态（子 Agent 完工时零延迟提前唤醒），自动完成「证据审计 → 僵死回收 → 领单派发 → 静默保洁 → 续挂下一轮定时器」。

---

## 1. 启动前置与参数解析（Bootstrapping）

首次启动循环时，必须按顺序完成以下步骤：

1. **先加载基础协议**：读取全局 `agent-pm` 技能（`~/.gemini/config/skills/agent-pm/SKILL.md`），遵循其中的双角色 MCP 映射、渐进式上下文、角色隔离与脱敏红线：
   - **主控循环自身固定调用 `ServerName: "agent-pm-orchestrator"`**（读取态势、录单、领单、审计、回收锁、维护上下文）；
   - **派发出的所有 Worker 子 Agent 严格限定只能调用 `ServerName: "agent-pm-worker"`**，严禁子 Agent 调用 `agent-pm-orchestrator`。
2. **解析运行参数**：
   - `project_id`：用户指定；未指定时调用 `list_projects`——若仅 1 个项目直接使用，若有多个则询问用户；
   - `interval_seconds`：默认 **`30`**；
   - `host`：执行一次 `hostname` 获取当前节点主机名；
   - `capabilities`：按用户指定过滤；未指定时根据当前系统自动推断（如 macOS 默认 `["web", "macos", "ios", "server", "android"]`），或留空接收全部能力标签；
   - `max_ticks`：默认不限制（直到用户叫停或触发熔断）。
3. **落盘持久化循环状态**：在 `<appDataDir>/brain/<conversation-id>/scratch/loop-state.json` 创建状态文件（对抗长对话 `/compact` 失忆）：
   ```json
   {
     "project_id": "<PROJECT_ID>",
     "interval_seconds": 30,
     "host": "<HOSTNAME>",
     "capabilities": [],
     "tick_count": 0,
     "consecutive_idle_ticks": 0,
     "consecutive_errors": 0,
     "active_workers": {},
     "stats": {
       "passed": 0,
       "retried": 0,
       "fabricated": 0,
       "blocked": 0,
       "recovered": 0
     }
   }
   ```
   `active_workers` 以 `run_id` 为键，记录 `{ task_key, worker_conv_id, branch, dispatched_at, attempts }`。
4. **先探活一次**：在挂起第一个定时器前，先通过 `agent-pm-orchestrator` 真实执行一次 `get_project_snapshot(project_id, capabilities, host)`。若服务不可达或 `401`/`403`，立刻汇报错误并中止启动，**严禁在未联通时盲目起循环**。

---

## 2. 30 秒循环核心机制（严禁 `sleep` / 严禁 Cron）

- **严禁使用**终端 `sleep 30` 或 `while true` 死循环阻塞命令；
- **严禁使用** 5 字段 Cron（Cron 最小粒度为 1 分钟，无法做到 30 秒）。
- **必须使用**自续期一次性定时器 + 事件早醒机制：

  ```text
  schedule(
    DurationSeconds: 30,
    TimerCondition: "any",
    Prompt: "[agent-pm-loop] 30s tick — 读取 agent-pm 状态并决定下一步任务"
  )
  ```

- **单轮唯一定时器规则**：每次续挂前确认没有多余的循环 timer 在运行（可用 `manage_task(action="list")` 核对），且调用 `schedule` 后**立刻结束当前回复（不再调用其他工具）**进入休眠等待唤醒。
- **双路径唤醒优势**：
  - 子 Agent 提前完工回信时，`TimerCondition: "any"` 会**自动取消未到期定时器并零延迟唤醒主控**进入审计；
  - 无外部消息时，每 30 秒准时唤醒拉取快照，第一时间感知用户在 Web 控制台新建的任务、真机反馈回炉单或新提 Bug。

---

## 3. 每轮 Tick 确定性决策树（严格按 P0 → P4 执行）

每次被 timer、子 Agent 回信或用户唤醒时，按以下固定优先级执行：

### P0 — 同步状态与异常熔断
1. 读取 `<appDataDir>/brain/<conversation-id>/scratch/loop-state.json`（若刚刚经历 `/compact`，以落盘文件为准恢复上下文）。
2. `tick_count += 1`，调用 `get_project_snapshot(project_id, capabilities, host)`。
3. **熔断保护**：
   - 若返回 `401`/`403`（鉴权失效）：**立即停止续挂 timer**，醒目告知用户检查 Token。
   - 若网络/服务连续异常 `consecutive_errors >= 5`（约 2.5 分钟不可达）：**暂停续挂 timer**，汇报最后报错等待用户恢复服务后再继续。
   - 成功拉取后将 `consecutive_errors` 重置为 `0`。

### P1 — 优先处理回报与 `queues.pending_audit`（无代码审查三轴审计）
若本轮收到子 Agent 完工消息，或 `snapshot.queues.pending_audit` 非空：
1. 调用 `get_task_detail(task_key)` 获取最新 Run 的完整报告、证据附件与 `conversation_id`（若与本机 `active_workers[run_id].worker_conv_id` 不一致，以本机 `invoke_subagent` 返回的真实会话 ID 为准核查日志）。
2. 严格按照 [audit-checklist.md](./references/audit-checklist.md) 执行**无代码审查的三轴证据审计**：
   - 必须真实读取 `<appDataDir>/brain/<worker_conv_id>/.system_generated/logs/transcript.jsonl`（输出截断时回读 `transcript_full.jsonl` 对应行）核对命令、退出码与测试结果，**不审业务代码风格、不拉其他 Review Agent**。
3. 调用 `submit_audit_verdict`：
   - **`pass`（自动放行）**：服务端自动将任务置为 `done` 且 `human_verification = "pending"`。从 `active_workers` 移除该 `run_id`，`stats.passed += 1`，向用户输出一条简洁的**完工与待真机试测卡片**（任务号、分支、实现差异摘要、L3 真机清单）。
   - **`retry`（打回补做/补测）**：填写具体可执行的 `retry_instructions`。若服务端未超 `max_retries` 将任务退回 `ready`，从 `active_workers` 移除旧 `run_id`（`stats.retried += 1`），后续 P3 会立即重新派发（或若原 Worker 仍空闲且适合原地补测，可由本轮策略决定）；若已自动升级 `blocked`，则告警用户。
   - **`reject_fabrication`（造假熔断）**：立刻 `manage_subagents(action="kill", ConversationIds=[worker_conv_id])` 终止造假子 Agent，移除 `active_workers`，`stats.fabricated += 1`，保留 `transcript.jsonl` 证据路径与造假摘要，**醒目告警用户**。
   - **`block`（阻塞挂起）**：`stats.blocked += 1`，移除 `active_workers`，简洁说明阻塞原因等待人工介入。

### P2 — 僵死租约与异常子 Agent 回收
对照 `snapshot.active_runs`、`snapshot.stale_runs`、`active_workers` 与 `manage_subagents(action="list")`：
1. 若 `snapshot.stale_runs` 非空：
   - 若该 `run_id` 对应的本机子 Agent **仍在正常运行**，先 `send_message` 提醒其立即上报进度或代调一次 `heartbeat_run` 续租；
   - 若本机已无对应存活子 Agent（已崩溃/被杀/非本机失联），调用 `recover_stale_run(run_id, next_task_status, reason)`（首次偶发崩溃用 `ready`，同任务重复异常改用 `blocked`），`stats.recovered += 1` 并清理 `active_workers`。
2. 若本机 `active_workers` 中某子 Agent 已终止（不在存活列表且未回复），但服务端该任务仍停在 `in_progress` 未交报告 → 同样执行 `recover_stale_run`。

### P3 — 领单与派发新子 Agent（仅当 `capacity.available_slots > 0`）
当 `snapshot.capacity.available_slots > 0` 且 `snapshot.queues.dispatchable` 非空时（按槽位数依次派发，通常每次派发 1 个直至满槽位）：
1. 取最高优先级的任务 `task_key`，调用 `get_task_detail(task_key)` 与按需调用 `get_project_context` 拉取该任务相关模块文档；
2. **派发前可执行性预检**：
   - 若需求描述过于含糊、缺少可验证的验收标准或存在明显矛盾无法安全实施 → 调用 `update_task(task_key, status="blocked", blocked_reason="...")`，通知用户补齐信息，**不要派子 Agent 盲猜**；
3. **原子抢锁 + 异步派发（绝不阻塞等待）**：
   - 先调用 `claim_task(task_key, host, agent_name="worker-" + task_key.toLowerCase(), conversation_id=<当前会话ID>, branch="agent/" + task_key)`；
   - 若返回 `409`（已被其他节点抢占或槽位已满），跳过并记录；
   - 拿到 `run_id` 后，套用 `agent-pm/references/worker-brief-template.md` 立即调用 `invoke_subagent(TypeName="self", Role="Worker " + task_key, Prompt=...)` 启动全新子 Agent；
   - 将返回的 `conversationId` 登记到 `active_workers[run_id]`。
   - **重要**：派发后**不要原地等待子 Agent 完成**，直接进入 P4 持久化状态并挂 30 秒 timer 结束本轮！

### P4 — 静默保洁输出 + 持久化状态 + 续挂下一轮
1. 将最新状态写回 `<appDataDir>/brain/<conversation-id>/scratch/loop-state.json`。
2. **静默心跳纪律（Quiet-Tick Rule，防爆上下文）**：
   - 若本轮**无任何状态变化**（未审计、未派发、未回收、无报错）：`consecutive_idle_ticks += 1`，**只输出严格 1 行精简心跳**，绝不重复展开整张任务表（其中 `pending_submissions` 取自 `snapshot.pending_submissions_count`）：
     ```text
     [tick #<N> HH:MM:SS] idle | active=<A>(<keys>) | dispatchable=<D> | pending_audit=<P> | device_pending=<H> | pending_submissions=<S>
     ```
   - 若本轮**有动作**（审计结论、派发新单、回收锁、告警）：`consecutive_idle_ticks = 0`，输出简洁的动作摘要卡片。
   - 每当 `consecutive_idle_ticks` 达到 `60` 的整数倍（约 30 分钟连续空转）时，附带一行提示：“已连续空转较久，如需释放上下文可使用 `/compact`，循环状态已持久化在 `scratch/loop-state.json`。”
3. 若未达到 `max_ticks` 且未触发暂停/熔断：调用 `schedule(DurationSeconds=<interval_seconds>, TimerCondition="any", Prompt="[agent-pm-loop] 30s tick — 读取 agent-pm 状态并决定下一步任务")` 并结束本轮。

---

## 4. 暂停、恢复与优雅停止

- **用户指令“暂停 / 停止循环”**：
  1. 调用 `manage_task(action="list")` 找到循环 timer 任务并 `manage_task(action="kill", TaskId=...)`；
  2. 更新 `scratch/loop-state.json` 并输出本轮运行汇总（总 tick 数、`passed` / `retried` / `fabricated` / `blocked` / `recovered`、当前待真机试测任务列表）；
  3. 列出仍在运行中的子 Agent，询问用户是**让它们继续做完**还是**立即终止**（未经确认不擅自 kill 正常干活的子 Agent）。
- **用户指令“继续循环 / 恢复监控”**：
  - 读取 `scratch/loop-state.json` 确认 `project_id` 与存活子 Agent 状态，重新执行一次 P0→P4 并续挂 30 秒 timer。
- **收到用户插话（如临时录入新需求）**：
  - 优先响应用户请求（例如调用 `create_task`），随后检查是否仍需续挂 30 秒循环 timer，避免因插话导致循环意外中断。
