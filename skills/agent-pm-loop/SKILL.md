---
name: agent-pm-loop
description: >-
  Long-running autonomous orchestrator loop skill paired with `agent-pm`. Polls
  `agent-pm` state every 30 seconds (via self-rearming `schedule` one-shot
  timers with instant subagent wake-up, never shell `sleep`), dispatches worker
  subagents, performs non-code-review 3-axis evidence audits against
  `transcript.jsonl`, recovers stale leases, triages Test Hub blocked runs /
  unlinked failed executions into auto-fix tickets and triggers multi-round
  reruns when new builds arrive, keeping loop state externalized to survive
  context compaction. Trigger when the user asks to start a 30s continuous
  monitoring/dispatch loop on `agent-pm` in a new conversation.
---

# `agent-pm-loop` — 30 秒长期自治巡检、研发调度与 Test Hub 自动修复循环

本技能在 **`agent-pm`** 协议之上，驱动一个长期运行的 **Orchestrator 主控循环**：每 **30 秒**读取一次项目状态（子 Agent 完工时零延迟提前唤醒），自动完成「证据审计 → 僵死租约回收（含研发 Run 与 Test Hub 跑测租约） → Test Hub 失败分诊建单与重出包多轮重测 → 领单派发 → 静默保洁 → 续挂下一轮定时器」。

---

## 1. 启动前置与参数解析（Bootstrapping）

首次启动循环时，必须按顺序完成以下步骤：

1. **先加载基础协议**：读取全局 `agent-pm` 技能（`~/.gemini/config/skills/agent-pm/SKILL.md` 及 `references/api-and-mcp.md`），遵循其中的双角色 MCP 映射、渐进式上下文与 0-Token 两跳速查协议、角色隔离与脱敏红线：
   - **主控循环自身固定调用 `ServerName: "agent-pm-orchestrator"`**（读取态势、录单、领单、审计、回收锁、知识库速查/维护与提案审核 `get_task_knowledge_pack` / `upsert_project_context` / `review_knowledge_candidate`、Test Hub 派生预览/人工恢复放行 `resume_test_execution_from_human`/建修复单/关联/发起重测/查谱系）；
   - **派发出的所有 Worker 子 Agent（含研发 Worker 与跑测 Worker）严格限定只能调用 `ServerName: "agent-pm-worker"`**（研发 Worker 领单先调 1 次 `get_task_knowledge_pack` → 按需二跳 `get_project_context` → 踩坑经 `propose_knowledge_entry` 提交待审提案；跑测 Worker 遇真机人工步骤可调 `pause_test_execution_for_human`；严禁调用 `agent-pm-orchestrator`、`review_knowledge_candidate`、`upsert_project_context` 或 `resume_test_execution_from_human`）。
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
     "active_test_runners": {},
     "stats": {
       "passed": 0,
       "retried": 0,
       "fabricated": 0,
       "blocked": 0,
       "recovered": 0,
       "knowledge_proposals_reviewed": 0,
       "test_fix_tickets_created": 0,
       "test_reruns_triggered": 0
     }
   }
   ```
   - `active_workers` 以研发 `run_id` 为键，记录 `{ task_key, worker_conv_id, branch, dispatched_at, attempts }`；
   - `active_test_runners`（可选，当本节点负责驱动跑测子 Agent 时）以 `test_task_id` 为键，记录 `{ worker_conv_ids, suite_key, round, version, dispatched_at }`。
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
  - 子 Agent 提前完工回信时，`TimerCondition: "any"` 会**自动取消未到期定时器并零延迟唤醒主控**进入审计或推进测试闭环；
  - 无外部消息时，每 30 秒准时唤醒拉取快照，第一时间感知新建任务、真机反馈回炉单、新提问题或 Test Hub 阻断失败。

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
若本轮收到研发子 Agent 完工消息，或 `snapshot.queues.pending_audit` 非空：
1. 调用 `get_task_detail(task_key)` 获取最新 Run 的完整报告、证据附件与 `conversation_id`（若与本机 `active_workers[run_id].worker_conv_id` 不一致，以本机 `invoke_subagent` 返回的真实会话 ID 为准核查日志）。
2. 严格按照 [audit-checklist.md](./references/audit-checklist.md) 执行**无代码审查的三轴证据审计**：
   - 必须真实读取 `<appDataDir>/brain/<worker_conv_id>/.system_generated/logs/transcript.jsonl`（输出截断时回读 `transcript_full.jsonl` 对应行）核对命令、退出码与测试结果，**不审业务代码风格、不拉其他 Review Agent**。
3. 调用 `submit_audit_verdict`：
   - **`pass`（自动放行）**：服务端自动将任务置为 `done` 且 `human_verification = "pending"`。从 `active_workers` 移除该 `run_id`，`stats.passed += 1`，向用户输出一条简洁的**完工与待真机试测卡片**（任务号、分支、实现差异摘要、L3 真机清单；若该单关联了 `linked_test_executions`，同时注明其修复的阻断测试用例）。
   - **`retry`（打回补做/补测）**：填写具体可执行的 `retry_instructions`。若服务端未超 `max_retries` 将任务退回 `ready`，从 `active_workers` 移除旧 `run_id`（`stats.retried += 1`），后续 P3 会立即重新派发；若已自动升级 `blocked`，则告警用户。
   - **`reject_fabrication`（造假熔断）**：立刻 `manage_subagents(action="kill", ConversationIds=[worker_conv_id])` 终止造假子 Agent，移除 `active_workers`，`stats.fabricated += 1`，保留 `transcript.jsonl` 证据路径与造假摘要，**醒目告警用户**。
   - **`block`（阻塞挂起）**：`stats.blocked += 1`，移除 `active_workers`，简洁说明阻塞原因等待人工介入。

### P2 — 僵死租约回收（研发 Run + Test Hub 跑测租约）
1. **研发 Run 僵死回收**：对照 `snapshot.active_runs`、`snapshot.stale_runs`、`active_workers` 与 `manage_subagents(action="list")`：
   - 若 `snapshot.stale_runs` 非空：本机子 Agent 仍正常存活时先 `send_message` 提醒或代调一次 `heartbeat_run`；已无存活子 Agent 时调用 `recover_stale_run(run_id, next_task_status, reason)`（偶发崩溃用 `ready`，重复异常用 `blocked`），`stats.recovered += 1` 并清理 `active_workers`。
   - 若本机 `active_workers` 中某子 Agent 已终止且未交报告，服务端仍停在 `in_progress` → 同样执行 `recover_stale_run`。
2. **Test Hub 跑测过期租约回收**：检查 `snapshot.active_test_runs`：
   - 若某活跃 Test Run 的 `stale_executions_count > 0`，且对应跑测 Worker 已失联，调用 `recover_stale_test_execution(test_task_id=..., action="requeue", reason="...")` 回收过期租约（服务端超过最大尝试次数 `3` 次会自动记为 `failed` 并按阶段 `failure_policy` 收敛）。
   - **严禁回收人工挂起项**：处于 `waiting_for_human` 状态的执行项其 `lease_expires_at` 已冻结为 `null`，服务端批量回收会自动严格跳过，定向调用 `recover_stale_test_execution(execution_id=...)` 也会返回 `409 EXECUTION_WAITING_FOR_HUMAN`；此类执行项由 P2.5 的人工介入流程处理。

### P2.5 — Test Hub 人工配合呼叫（`waiting_human_executions`）、阻断失败精准建单、多轮重测推进与知识提案巡检
对照 `snapshot.waiting_human_executions`、`snapshot.unlinked_failed_executions`、`snapshot.blocked_test_runs` 与 `snapshot.pending_knowledge_proposals_count`：
1. **最高优先：呼叫老板处理人工挂起测试（`waiting_human_executions[]`）**：
   - 当 `snapshot.waiting_human_executions` 非空时，对尚未提醒过的新挂起 `execution_id` **第一时间输出醒目的人工配合通知卡片**，列出：`test_task_id`、`execution_id`、`stage_key`/`case_key`、`checkpoint_key`、`variant_key`/`spec_ref`、`instruction_for_human`、二维码/指引截图 `artifact_urls`、`paused_at` 与已冻结的 `remaining_lease_seconds`；
   - 在 `scratch/loop-state.json` 中记录已提醒的 `execution_id`（避免每 30 秒刷屏重复告警）；
   - 当老板在对话中确认已完成操作（例如“已扫码支付完成，订单号 #99102”）后，主控立即通过 `agent-pm-orchestrator` 调用 `resume_test_execution_from_human(execution_id, human_response_note=..., manual_checkpoint_results=...)` 将执行项从 `waiting_for_human` 恢复为 `running`（服务端自动恢复租约 `now + max(remaining_lease_seconds, 600)s` 并写入 `human_resumed: true`），随后通知或等待跑测 Worker 续跑剩余检查点并提交 `report_test_result`。
2. **未关联失败用例消费 `failed_checkpoints[]` 自动精准建单 / 同根因归并**：
   - 当 `snapshot.unlinked_failed_executions` 非空时，直接读取快照中的 `execution_id`、`case_key`、`variant_key`/`spec_ref`/`scope`、`checkpoint_stats`、逐条 **`failed_checkpoints[]`**（`checkpoint_key`、`checkpoint_title`、`expected`、`observed`、`artifact_urls`）、`warning_checkpoints[]`、`summary`、`error_detail`、`version`、`commits`（必要时辅以 `get_test_run_status` 或 `GET /api/test-artifacts/:id/content` 分页查看日志），并检索既有未关闭 Bug 单查重：
     - **独立新根因**：调用 `create_task(project_id, type="bug", priority=0|1, title=..., description=..., acceptance_criteria=[...], source_test_execution_id="<EXEC_ID>")` 自动入库精准修复单——描述中写明所属 `variant_key`/`spec_ref` 及每条失败检查点的「期望 vs 实测」与证据链接，将每条 `failed_checkpoints[]` 直接转化为可验证的 `acceptance_criteria`（服务端双向写入 `linked_task_keys`，若收到 `409 DUPLICATE_TEST_FIX_TASK` 说明已被并发分诊绑定，直接跳过；成功则 `stats.test_fix_tickets_created += 1`）；
     - **并行同根因或已有存量修复单**：调用 `link_test_execution_task(execution_id="<EXEC_ID>", task_key="<EXISTING_TASK_KEY>", note="...")` 将该失败执行项合并绑定到同一张修复 Ticket，避免为同一底层故障重复派发多个研发 Worker。
3. **修复完成重出包后发起 Round N+1 重测**：
   - 对 `snapshot.blocked_test_runs` 中 `unlinked_failed_count === 0`（全部失败项均已关联修复单）的阻断测试单，调用 `get_test_run_lineage(project_id, root_run_id)` 检查 `all_linked_tasks_resolved`；
   - 当关联修复单均已 `done`，且新构建产物（新 `build_number` / `version` / `installer_url` / `commits`）已就绪（或用户/打包流水线已提供新包信息）时，调用 `rerun_test_run(parent_run_id="<TR-KEY>", rerun_mode="full"|"from_failed", variant_key?, spec_ref?, scope?, idempotency_key="rerun:<TR-KEY>:<variant_or_base>:<sha256_or_build>", ...)` 发起 Round N+1（自动继承父轮次的 `variant_key`/`spec_ref`/`scope`；快速验证阻断阶段可用 `from_failed`；最终封板签收用默认 `full`）：
     - 若返回 `deduplicated === true` 或命中 `409 ACTIVE_TEST_RUN_EXISTS` / `409 DUPLICATE_RERUN_CONFLICT`，**直接复用 `run.test_task_id` / `existing_run.test_task_id` 跟进状态，严禁传 `force_new: true` 强建新单后再 `cancel_test_run`**；
     - 确认新建成功后 `stats.test_reruns_triggered += 1`；若尚未出新包，则在状态卡片中简要提示等待重打包，**严禁拿未含修复代码的旧包盲目空跑重测**。
   - 当最新轮次跑测完成并达成 `release_qualified === true`（`passed` 或 `passed_with_warnings`）时，输出发版门禁达成通知，并醒目列出 `warnings_summary` 与 `warning_checkpoints[]` 供人工发版前最终确认。
4. **待审知识提案巡检（`pending_knowledge_proposals_count > 0`）**：
   - 当 `snapshot.pending_knowledge_proposals_count > 0` 时，通过 `GET /api/projects/:id/knowledge/proposals?status=pending`（或 `ticket-cli.mjs knowledge-proposals --project <ID>`）读取待审提案队列，核对其 `action`、`target_slug`、`kind`、`applies_to`、`rationale` 与脱敏状态后调用 `review_knowledge_candidate(proposal_id, decision="approve"|"reject", review_note=...)` 审核（`approve` 原子写入 `project_contexts`、`project_context_revisions` 与 FTS5；`reject` 须填写具体 `review_note`），并累加 `stats.knowledge_proposals_reviewed += 1`。

### P3 — 领单与派发新研发子 Agent（仅当 `capacity.available_slots > 0`）
当 `snapshot.capacity.available_slots > 0` 且 `snapshot.queues.dispatchable` 非空时（包含常规任务与 P2.5 自动创建的测试修复单，按优先级依次派发直至满槽位）：
1. 取最高优先级的任务 `task_key`，调用 `get_task_detail(task_key)`（若含 `linked_test_executions`，将失败用例复现摘要、报错堆栈与证据链接一并注入 Worker 指令），并遵循 **0-Token 两跳速查协议**：主控可预调 1 次 `get_task_knowledge_pack(task_key)`（默认 8000 字符 L0-L3 分层包）注入核心摘要，或直接要求 Worker 领单后先调 1 次 `get_task_knowledge_pack(task_key)` 再按 `omitted_slugs`/`l3_index` 按需二跳 `get_project_context(slugs=..., include_content=true)`；
2. **派发前可执行性预检**：若需求含糊或缺少可验证验收标准 → `update_task(task_key, status="blocked", blocked_reason="...")` 并通知用户；
3. **原子抢锁 + 异步派发（绝不阻塞等待）**：
   - 调用 `claim_task(task_key, host, agent_name="worker-" + task_key.toLowerCase(), conversation_id=<当前会话ID>, branch="agent/" + task_key)`（若 `409` 跳过）；
   - 套用 `agent-pm/references/worker-brief-template.md` 调用 `invoke_subagent(TypeName="self", Role="Worker " + task_key, Prompt=...)` 启动全新子 Agent，将 `conversationId` 登记到 `active_workers[run_id]`；
   - **重要**：派发后**不要原地等待子 Agent 完成**，直接进入 P4 持久化状态并挂 30 秒 timer 结束本轮！

### P4 — 静默保洁输出 + 持久化状态 + 续挂下一轮
1. 将最新状态写回 `<appDataDir>/brain/<conversation-id>/scratch/loop-state.json`。
2. **静默心跳纪律（Quiet-Tick Rule，防爆上下文）**：
   - 若本轮**无任何状态变化**（未审计、未派发、未回收、无待审知识提案处理、无新人工挂起告警、未建测试修复单/未触发重测、无报错）：`consecutive_idle_ticks += 1`，**只输出严格 1 行精简心跳**，绝不重复展开整张任务表（其中 `kb_proposals` 取自 `snapshot.pending_knowledge_proposals_count`，`test_active` / `test_blocked` / `test_unlinked` / `waiting_human` 分别取自 `snapshot.active_test_runs.length`、`snapshot.blocked_test_runs.length`、`snapshot.unlinked_failed_executions.length`、`snapshot.waiting_human_executions.length`）：
     ```text
     [tick #<N> HH:MM:SS] idle | active=<A>(<keys>) | dispatchable=<D> | pending_audit=<P> | device_pending=<H> | pending_submissions=<S> | kb_proposals=<KP> | test_runs=<TA>active/<TB>blocked(unlinked=<TU>,waiting_human=<WH>)
     ```
   - 若本轮**有动作**（审计结论、派发新单、回收锁、测试失败自动建单/重测、发版门禁达成、告警）：`consecutive_idle_ticks = 0`，输出简洁的动作摘要卡片。
   - 每当 `consecutive_idle_ticks` 达到 `60` 的整数倍（约 30 分钟连续空转）时，附带一行提示：“已连续空转较久，如需释放上下文可使用 `/compact`，循环状态已持久化在 `scratch/loop-state.json`。”
3. 若未达到 `max_ticks` 且未触发暂停/熔断：调用 `schedule(DurationSeconds=<interval_seconds>, TimerCondition="any", Prompt="[agent-pm-loop] 30s tick — 读取 agent-pm 状态并决定下一步任务")` 并结束本轮。

---

## 4. 暂停、恢复与优雅停止

- **用户指令“暂停 / 停止循环”**：
  1. 调用 `manage_task(action="list")` 找到循环 timer 任务并 `manage_task(action="kill", TaskId=...)`；
  2. 更新 `scratch/loop-state.json` 并输出本轮运行汇总（总 tick 数、`passed` / `retried` / `fabricated` / `blocked` / `recovered` / `test_fix_tickets_created` / `test_reruns_triggered`、当前待真机试测列表与活跃/阻断 Test Run 列表）；
  3. 列出仍在运行中的子 Agent，询问用户是**让它们继续做完**还是**立即终止**（未经确认不擅自 kill 正常干活的子 Agent）。
- **用户指令“继续循环 / 恢复监控”**：
  - 读取 `scratch/loop-state.json` 确认 `project_id` 与存活子 Agent 状态，重新执行一次 P0→P4 并续挂 30 秒 timer。
- **收到用户插话（如临时录入新需求、确认人工配合步骤已完成，或通知新测试包已出）**：
  - 优先响应用户请求（例如调用 `create_task`、`resume_test_execution_from_human` 或 `rerun_test_run`），随后检查是否仍需续挂 30 秒循环 timer，避免因插话导致循环意外中断。
