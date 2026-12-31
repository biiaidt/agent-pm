---
name: agent-pm
description: >-
  Core protocol skill for using the self-hosted `agent-pm` AI-native project
  management and agent control plane (replaces Linear). Trigger whenever the user
  mentions `agent-pm`, asks to check project status/queues/active agents, record
  or update tasks, load project context blocks, dispatch a worker agent, submit a
  structured self-test report, run a 3-axis evidence audit (rationality,
  completeness, authenticity) with auto-pass to real-device verification, or
  orchestrate/run Test Hub release pipelines and multi-round auto-fix loops.
  Also serves as the base protocol loaded by `agent-pm-loop`.
---

# `agent-pm` — AI-Native 项目管理、控制面与 Test Hub 协同规范

本技能定义主控（`Orchestrator`）、研发子 Agent（`Dev Worker`）与跑测子 Agent（`Test Runner Worker`）如何通过 **`agent-pm`** 完成：
1. **研发交付闭环**：「读取态势 → 按需加载上下文 → 原子领单派发 → 自编译自测交卷 → 无代码审查三轴证据审计 → 自动放行待真机试测」；
2. **Test Hub Spec-Driven 正式版测试与自动修复闭环**：「导入/编排 Base+Variant 流水线与 `checkpoints[]` → `preview_derived_suite` 预览 `full`/`delta_plus_smoke` 派生 → 冻结确定值检查点快照创建 `TR-<PREFIX>-<SEQ>` → 多机/多 Agent 串并行跑测与逐条检查点打卡上报（422 防漏测/防敷衍门禁；遇真机步骤调 `pause_test_execution_for_human` 冻结租约并由主控呼叫人工处理后 `resume_test_execution_from_human` 恢复）→ 阻断失败消费 `failed_checkpoints[]` 自动建精准修复单（`409` 防重 / 同根因合并）→ 重出包发起 Round N+1 重测（`full` / `from_failed`）→ 直至 `release_qualified === true` 并复核 `warnings_summary`」。

---

## 1. 连接解析与双角色 MCP 映射（零硬编码）

严禁在对话、任务记录或受控文件中硬编码真实 Token、密码或个人用户名路径。本环境已配置**两个按角色隔离的懒加载 MCP 服务**（共 **49 个 MCP 工具**，服务端按 Bearer Token 角色与 `project_ids` 强制执行 RBAC），调用时必须通过 `call_mcp_tool` 严格选对 `ServerName`：

| MCP `ServerName` | 适用角色 | 权限边界与允许调用的工具 |
| :--- | :--- | :--- |
| **`agent-pm-orchestrator`** | 主控（Orchestrator）/ AI 分拣 / 发版测试调度 / 人类管理会话 | 全量权限（受 Token `project_ids` 约束）：读态势、录单（含 `measurements_spec`、`source_submission_id` 与 `source_test_*` 防重关联）、改单、原子领单（`claim_task`）、回收僵死锁（`recover_stale_run`、`abort_run`，自动生成合成失败交接 `failure_handoff`）、**Andon 止损绳拉闸与解除**（`raise_andon`、`clear_andon`、`get_andon_status`）、**量化基线复测与五级验证审计门禁**（`record_measurement_checks`、`get_run_audit_gate`）、**项目分层速查知识库读写、提案审核与 0-Token Skill 提炼闭环**（`get_task_knowledge_pack`、`get_project_context`［混合搜索/卡片模式］、`upsert_project_context`、`propose_knowledge_entry`、`review_knowledge_candidate`、`list_skill_distillation_candidates`、`scan_skill_distillation`、`review_skill_distillation_candidate`）、提交三轴审计（`submit_audit_verdict`，强制校验五级 `verification_tier` 与基线对账门禁）、**问题收件箱全链路报障分拣**（`create_submission`、`list_submissions`、`get_submission_detail`、`dedupe_check_submission`、`record_submission_repro_attempt`、`update_submission_repro_gate`、`review_submission`、`compensate_submission`），以及 Test Hub 套件管理/导入导出、Base+Variant 派生预览（`preview_derived_suite`）、发起与重测 Test Run（`create_test_run`、`rerun_test_run`）、查询列表与版本谱系（`list_test_runs`、`get_test_run_lineage`）、关联修复单（`link_test_execution_task`）、人工配合恢复放行（`resume_test_execution_from_human`）与回收过期跑测租约（`recover_stale_test_execution`）。**仅主控/分拣 AI 可用，严禁子 Agent 调用。** |
| **`agent-pm-worker`** | 研发子 Agent（Dev Worker）& 跑测子 Agent（Test Runner Worker） | 最小权限（受 Token `project_ids` 约束）：<br>• **研发 Worker**：`get_task_detail`、**`get_task_knowledge_pack`**（领单首跳速查包）、`get_project_context`（二跳按需展开与混合搜索）、**`propose_knowledge_entry`**（提交踩坑/决策提案或带 `skill-candidate` 标签的 Skill 提炼提案至隔离队列，不污染 active）、`list_skill_distillation_candidates`、`scan_skill_distillation(dry_run=true)`（仅只读预览）、`get_andon_status`、`raise_andon`（异常紧急拉闸，**禁止调用 `clear_andon`**）、`heartbeat_run`、`upload_run_artifact`、`submit_run_report`（支持 `measurements_claims[]` 与五级 `verification_tier`）；<br>• **跑测 Worker**：`claim_next_test_case`、`heartbeat_test_execution`、`pause_test_execution_for_human`、`upload_test_artifact`、`report_test_result`、`get_test_run_status`。<br>（任何 `clear_andon`、`record_measurement_checks`、`upsert_project_context`、`review_knowledge_candidate`、`review_skill_distillation_candidate`、`scan_skill_distillation(dry_run=false)`、模板读写、`preview_derived_suite`、`resume_test_execution_from_human`、建单、审计、收件箱分拣/查重/复现/补偿、重测或谱系查询服务端直接返回 `403 FORBIDDEN`。）**所有 Worker 子 Agent 只能使用此 ServerName。** |

按以下优先级解析连接：

1. **优先双角色 MCP（`call_mcp_tool`）**：先查看 `<mcp_servers>`，主控固定调用 `ServerName: "agent-pm-orchestrator"`，Worker 固定调用 `ServerName: "agent-pm-worker"`。
2. **REST API 兜底（含大日志分页读取与大文件 multipart 证据上传）**：研发 Worker 优先通过 MCP `upload_run_artifact` 直接上传日志/截图证据；未挂载 MCP，或需通过 `multipart/form-data` 上传 Run 证据（`POST /api/runs/:runId/artifacts`）/ 大体积视频跑测证据（`POST /api/test-executions/:executionId/artifacts`）、查询单条执行项（`GET /api/test-executions/:executionId`）及流式分页读取大日志（`GET /api/artifacts/:id/content` 与 `GET /api/test-artifacts/:id/content`）时，按以下顺序读取端点与凭据：
   - 环境变量 `AGENT_PM_URL`（默认 `http://127.0.0.1:3200`）与 `AGENT_PM_TOKEN`；
   - 或工作区本地未入库文件 `.local/agent-pm.json`（格式：`{"url": "...", "token": "...", "project_id": "..."}`）。
   - 使用 REST 前先调 `GET /api/health`（预期返回 `{"status": "ok", ...}`）。**若服务不可达或返回 `401`/`403`，立刻如实上报并停止，严禁脑补或伪造任务状态。**
3. **动态解析 `project_id`**：用户未指定项目时，先调用 `list_projects`；若仅 1 个项目直接使用，若有多个则列出请用户确认。

---

## 2. 渐进式上下文与 0-Token 两跳速查协议（Progressive Disclosure + Knowledge Pack）

严禁一次性拉取并常驻项目的全部历史需求、全部文档块或全部历史测试执行明细：

1. **先读轻量快照**：总是先调用 `get_project_snapshot(project_id, capabilities?, host?, detail_level?, include_awaiting_device_test?)`，默认以 **`detail_level="summary"` + `include_awaiting_device_test=false`** 瘦身模式返回全局研发与测试态势（需要展开待真机试测列表或历史全文时再显式传 `include_awaiting_device_test=true` / `detail_level="full"`）：
   - `andon`（当前项目与全局 Andon 止损绳状态：`active`、`scope`、`reason`、`raised_by`、`raised_at`、`source_run_id`；激活时新领单返回 `409 ANDON_ACTIVE`）
   - `capacity`（`active_count` / `max_concurrency` / `available_slots`）
   - `active_runs` / `stale_runs`（活跃与超时研发 Agent，携带 `task_title` / `task_type` / `task_priority` / `task_summary` / `task_reporter_name` 与 `failure_handoff` 摘要）
   - `queues`（`dispatchable` / `pending_audit` / `awaiting_device_test`［默认 `[]`］ / `blocked` / `draft`，默认仅含调度/查重/排序轻量摘要字段，剔除长文本 `description` 与 `acceptance_criteria`）与 `counts`（`counts.awaiting_device_test` 始终保持真实准确总数）
   - `pending_submissions_count`（当前项目待审核的问题收件箱条目数，`> 0` 时可触发分拣流程）
   - `pending_knowledge_proposals_count`（当前项目待审核的知识库提案数，`> 0` 时主控通过 `GET /api/projects/:id/knowledge/proposals?status=pending` 与 `review_knowledge_candidate` 审核入库）
   - `pending_skill_distillation_count` 与 `skill_distillation_candidates[]`（APM-41 0-Token 自动嗅探出的待处理 Skill 提炼候选紧凑摘要：含 `candidate_id`、`pattern_key`、`pattern_summary`、`source_task_keys`、`repeated_paths`、`recommended_scope`［默认 `"project"`，跨 `>= 2` 项目命中同模式方标记 `"global_candidate"`］、`target_skill_hint`、`status`、`linked_task_key`；主控巡检发现待处理候选时直接调用 `review_skill_distillation_candidate(decision="approve")` 原子建项目级 Skill 提炼优化单［内置 `409` 防重与 `<=200` 行薄 Skill 硬守门］，无需等老板提醒）
   - `active_test_runs`（处于 `queued` / `running` 的活跃 Test Run 进度、`variant_key`、`spec_ref`、`scope`、`current_stage`、`checkpoint_stats`、`waiting_human_count`、`stale_executions_count`、`pending_block`）
   - `blocked_test_runs`（处于 `blocked` 且尚未发起子轮次重测 `child_test_task_ids=[]` 的阻断测试单摘要，含 `variant_key`/`spec_ref`/`scope`、`checkpoint_stats`、`failed_checkpoints[]`、`warning_checkpoints[]`）
   - `unlinked_failed_executions`（所属版本谱系尚未 `release_qualified` 且尚未绑定任何修复 Ticket 的失败用例明细、报错摘要、逐条 `failed_checkpoints[]` / `warning_checkpoints[]`、`variant_key`/`spec_ref`/`scope` 与证据下载链接）
   - `waiting_human_executions`（处于 `waiting_for_human` 挂起态、等待人工介入的测试执行项列表：含 `test_task_id`、`execution_id`、`case_key`、`checkpoint_key`、`instruction_for_human`、`artifact_urls`、`paused_at`、`remaining_lease_seconds`、`variant_key`、`spec_ref`）
   - `context_index`（项目知识目录索引：`summary` 模式仅返回 Top-20 `active` 条目，按 `priority ASC, updated_at DESC` 排序并用 `<=140` 字符 `one_liner` 复用 `summary`）
2. **4 层知识分工与 0-Token 两跳速查协议（开工标准流）**：
   - **第一跳（领单先调 1 次 `get_task_knowledge_pack`）**：领单开工或派发 Worker 前，仅调用 **1 次** `get_task_knowledge_pack(task_key="<KEY>", max_chars=8000)`（或无任务时传 `project_id` + `query`/`target_repos`/`modules`，默认 `8000` 字符，服务端 clamp `1000..16000`，严格只读 `active` 条目）。服务端按 4 层严格预算自动打包并返回 `budget`、`omitted_count`、`omitted_slugs`、`truncated_slugs`、`truncation_summary` 与 `fallback_mode`（`repo_targeted` 或 `global_relevance_fallback`）：
     - **L0（20%）红线层（`kind="redline"`）**：与 `projects.redlines_json` 归一化合并去重，最高优先级永不被低层挤占；
     - **L1（30%）拓扑/目标仓核心层（`kind="topology"` / 命中 `target_repos`）**：仓库地形、依赖顺序、构建与运行边界；
     - **L2（35% + L0/L1 未用结转）任务相关层（`pitfall` / `decision` / `playbook`）**：复用中英文混合 FTS5 `trigram` + CJK bigram 匹配与空 `target_repos` 全局相关度回退；
     - **L3（15%）仅索引目录层（`l3_index`）**：只吐 `slug`、`title`、`kind`、`priority`、`one_liner`（`<=140` 字符）与 `content_chars`，绝不倒灌正文。
   - **第二跳（按需精准展开）**：若第一跳结果中 `omitted_slugs`、`truncated_slugs` 或 `l3_index` 出现与当前子任务强相关的条目，或需跨文档按关键词检索，先调 `get_project_context(project_id, query="...", kind?, repos?, modules?, include_content=false)` 获取轻量卡片与高亮 `snippet`，再精准传 `get_project_context(project_id, slugs=["<slug>"], include_content=true)` 读取完整 Markdown 正文（历史修订见 REST `GET /api/projects/:id/knowledge/:slug/revisions`）。
   - **排查踩坑提案回流（隔离防污染）**：Worker 在研发或排障中发现新的跨仓踩坑、架构决策或高频手册时，调用 `propose_knowledge_entry(project_id, action="create|update|deprecate", target_slug, rationale, ...)` 提交至独立 `knowledge_proposals` 队列（绝不直接修改 `active` 知识库；同 `(project_id, target_slug)` 同人幂等覆写、内容无变更返 `409 NO_EFFECTIVE_CHANGE`、异人待审冲突返 `409 DUPLICATE_PENDING_PROPOSAL`、项目待审 `<=50` / 单 Run `<=5`、密钥命中返 `422 SECRET_LEAK_DETECTED` + `redactBody` 自动脱敏）；由 `admin`/`orchestrator` 调用 `review_knowledge_candidate` 审核，`approve` 在单事务内原子更新 `project_contexts`、追加 `project_context_revisions` 快照并同步 `project_contexts_fts`。
3. **单任务 / 单测试轮次详情**：
   - 认领、预检或审计具体任务时，调用 `get_task_detail(task_key)` 获取完整描述、验收条款、阻塞关系、`linked_test_executions`、Run 历史与事件流；
   - 查看单轮跑测阶段矩阵或版本多轮修复谱系时，按需调用 `get_test_run_status(test_task_id)` 或 `get_test_run_lineage(project_id, root_run_id | version)`。

---

## 3. 角色边界与硬性铁律

### 3.1 主控（`Orchestrator`）职责
- 读取项目态势、维护并发槽位、做需求可执行性预检（验收条款清晰度、阻塞是否清零、平台能力是否匹配）；
- 通过 `claim_task` 获取原子租约锁后，再启动独立子 Agent（`invoke_subagent`）干活；
- 监控 `stale_runs`（用 `recover_stale_run` 回收）与 `active_test_runs[*].stale_executions_count`（用 `recover_stale_test_execution` 回收）；
- **无代码审查的三轴证据审计 + 五级验证与基线对账硬门禁**：**不审业务代码风格，也不拉其他 Review Agent**，仅依据报告 + 子 Agent 的原生 `transcript.jsonl` + 测试/构建产物与 `diff_summary` 核查 **合理性 / 遗漏 / 防造假**；若任务声明了 `measurements_spec`，先调用 `record_measurement_checks(run_id, execute=true)` 执行沙盒独立复测对账，并调用 `get_run_audit_gate(run_id, auditor_conversation_id?)` 检查五级验证信号（`live-ui-verified` / `unit-test-verified` / `type-check-only` / `verifier-blocked` / `verifier-failed`）、**APM-54 盲审反作弊计数**（`auditor_verification`：禁止空 ID / 同会话自审 `422 SELF_AUDIT_FORBIDDEN`，本机流式解析 `transcript.jsonl` 强校验真实查证工具 `>= 1`［否则 `422 AUDITOR_ZERO_TOOL_CALLS`］及 UI/截图 Run 真实读图 `>= 1`［否则 `422 AUDITOR_NO_IMAGE_INSPECTION`］，本机可解析时绝不静默豁免；跨机无法直读本机日志时须提交 `auditor_evidence_summary`）、**桌面假浏览器截图宿主拦截**（`host_screenshot_check`：受 `project.audit_policy.require_native_host_screenshots` 约束的桌面 UI 任务禁凭 `Chrome Headless`/`Vite preview`/`Playwright mock`/`SSR HTML mock` 冒充 `live-ui-verified`，命中返 `422 FAKE_HOST_SCREENSHOT_DETECTED`；`web_pay_page`/`web_home_page`/`RuoYi-Vue`/`word-atlas` web 等白名单独立 Web 仓不误杀）及**修改影响范围实测校验**（`impact_scope_coverage`，单点 mock 或未覆盖高风险项返 `422 IMPACT_SCOPE_COVERAGE_FAILED`），然后调用 `submit_audit_verdict`；`decision: "pass"` 时服务端**自动将任务流转至 `done` 并标记 `human_verification = "pending"`**；
- **Andon 止损绳与合成失败交接（Synthetic Failure Handoff）**：发现系统性故障、环境污染或连续异常时调用 `raise_andon(scope, project_id?, reason)` 暂停新领单（在跑任务可收尾），定位修复后再调 `clear_andon` 恢复；回收超时/异常中止任务（`recover_stale_run` / `abort_run`）时服务端自动合成持久化 `failure_handoff`（按 `oom > cap-hit > tool-error > network-drop > no-handoff > unknown` 优先级分类并附差异化 `suggested_next_steps[]`）；
- **知识库提案治理与 0-Token Skill 自动提炼闭环（APM-41）**：关注 `snapshot.pending_knowledge_proposals_count` 与 `snapshot.pending_skill_distillation_count` / `skill_distillation_candidates[]`：对知识提案调用 `review_knowledge_candidate` 审核入库；对达到阈值的 Skill 提炼候选直接调用 `review_skill_distillation_candidate(candidate_id, decision="approve"|"reject"|"ignore")` 自动在对应项目原子创建「项目级薄 Skill（`<=200` 行，落盘 `.agents/skills/<name>/SKILL.md` + 仓库根 `AGENTS.md` 索引）+ `tools/`/`scripts/` 参数化 CLI 积木 + 合并优先」优化单（内置 `409 SKILL_CANDIDATE_ALREADY_APPROVED` 防重与 14 天防抖冷却，严禁单项目流程扩散至全局 `~/.gemini/skills`），无需等老板人工提醒；直接维护权威文档时调用 `upsert_project_context`；
- **问题收件箱 Benny 报障分拣闭环**：`create_submission` 支持不可变 `source_coordinates`（按 `permalink` 幂等）；分拣前先调 `dedupe_check_submission` 执行四档多维查重（`confident_duplicate` 自动追加来源并递增 `recurrence_count` 阻止重复建单）；开启 `require_repro_gate` 时需经 2 次独立会话/独立证据的 `record_submission_repro_attempt` 达成 `repro_confirmed` 方可转单；下游群回执失败时调用 `compensate_submission` 原子取消关联孤儿单并回退收件箱状态；
- **Test Hub 人工协同、自动修复与发版门禁闭环**：
  1. **最高优先级人工介入呼叫**：巡检 `snapshot.waiting_human_executions[]`，发现任何挂起项立即将 `test_task_id`、`case_key`、`checkpoint_key`、`instruction_for_human` 及二维码/截图 `artifact_urls` 推送呼叫老板配合；收到老板确认完成后，由主控调用 `resume_test_execution_from_human(execution_id, human_response_note?, manual_checkpoint_results?)` 恢复执行（租约按 `now + max(remaining_lease_seconds, 600)s` 续期，严禁对 `waiting_for_human` 调用 `recover_stale_test_execution`）；
  2. 巡检 `blocked_test_runs` 与 `unlinked_failed_executions`，优先读取逐条 `failed_checkpoints[]`（`checkpoint_key`、`expected` vs `observed`、`artifact_urls`）与 `variant_key`/`spec_ref`/`scope`；
  3. 对独立根因失败项调用 `create_task(source_test_execution_id=...)` 自动建精准修复单（将失败检查点期望与实测写入描述和 `acceptance_criteria`，服务端双向回写 `linked_task_keys` 并通过 `409 DUPLICATE_TEST_FIX_TASK` 防重复建单），对同根因并行失败项调用 `link_test_execution_task` 合并关联到同一修复单；
  4. 驱动研发修复并重出包后，调用 `rerun_test_run(parent_run_id=..., rerun_mode="full"|"from_failed", variant_key?, spec_ref?, scope?, idempotency_key=..., ...)` 发起 Round N+1 重测（强烈建议按 `<parent>:<variant>:<sha256_or_build>` 构造确定性 `idempotency_key`；若命中 `409 ACTIVE_TEST_RUN_EXISTS` / `409 DUPLICATE_RERUN_CONFLICT`，**直接复用 `existing_run.test_task_id` 跟进，严禁强建重复单再取消**；仅人工明确需要并行同变体/同包重测时才显式传 `force_new: true` / `allow_concurrent: true`），直至 `get_test_run_lineage` 确认 `release_qualified === true`，最后输出 `warnings_summary` 供人工发版复核。

### 3.2 研发子 Agent（`Dev Worker`）职责
1. **开工先读知识速查包 + 交卷主动上报重复模式（0-Token 两跳与 Skill 提炼闭环）**：领单后先调 1 次 `get_task_knowledge_pack(task_key)` 获取当前任务的 L0-L3 预算上下文；若 `omitted_slugs` / `l3_index` 含相关条目，再二跳按 `slugs` 精准调 `get_project_context(..., include_content=true)` 展开；排查出可复用踩坑/决策，或交卷前自查命中重复脚本/重复命令/踩坑重试模式时，主动调用 `propose_knowledge_entry`（Skill 提炼候选务必携带 `tags: ["skill-candidate"]`、重复脚本路径清单与拟抽离积木说明，附 `source_run_id` 与 `source_task_keys`），服务端自动去重聚合并暴露给主控自动建单；
2. **不审核代码，也不要让其他 Agent 参与审核**；
3. 干完活后**必须自己真实编译代码**，**自己做分层实际测试**（`L1_unit` / `L2_runtime` / 物理不可自动测项诚实标为 `L3_manual_required` 并给出 `manual_steps` 与 `device_test_checklist`）；
4. 耗时较长时主动调用 `heartbeat_run(run_id, phase, note?, extend_minutes?)` 续租；
5. 实测完成后调用 `submit_run_report` 提交严格结构化报告（逐条 `requirement_matrix`、`implementation_diffs` 或 `no_diff_confirmed: true`、真实 `conversation_id`、`diff_summary`、五级 `verification_tier` 及量化指标 `measurements_claims[]`）；若缺少必需结构化字段，服务端在返回 `400 VALIDATION_ERROR` 前自动持久化 `no-handoff` 合成失败交接；
6. **严禁越权**：禁止调用 `agent-pm-orchestrator`、`clear_andon`、`record_measurement_checks`、`upsert_project_context`、`review_knowledge_candidate`、`review_skill_distillation_candidate`、`scan_skill_distillation(dry_run=false)`、`submit_audit_verdict`、`recover_stale_run` 或强改任务为 `done`；仅在发现紧急阻断风险时可调用 `raise_andon` 拉闸止损。

### 3.3 跑测子 Agent（`Test Runner Worker`）职责、检查点打卡与人工挂起协议
1. **仅凭 `test_task_id` 循环领单执行（Checkpoints 逐条打卡）**：使用 `agent-pm-worker` 循环调用 `claim_next_test_case(test_task_id, agent_name, host, capabilities?)`：
   - 返回 `assigned`：读取已派生冻结的 `execution.snapshot.checkpoints[]`（所有 `{{params.*}}` 已渲染为确定值，`applicable === false` 标为 `not_applicable_by_variant` 无需上报；若为传统 0-checkpoint 用例则按 `instructions` + `expected_criteria` 执行）与 `artifact`：
     - 逐条执行每个 `applicable === true` 的检查点，采集**真实具体的 `observed` 实测值**（禁止空串、`< 4` 字符或 `"ok"`/`"通过"`/`"正常"` 等敷衍词），`evidence_required === true` 的检查点必须先调 `upload_test_artifact` 上传证据并把 `artifact.id` 绑定到对应 `checkpoint_results[].artifact_ids`；
     - 耗时较长时周期调用 `heartbeat_test_execution` 续租（若 `should_abort === true` 立即中止）；
     - **遇受控外部授权/支付配合步骤**（仅限测试主导发起的白名单 `human_action_type: "login" | "payment" | "auth_challenge"`，如扫码登录/扫码支付/短信校验，且后续由测试执行器自动采集日志与真值校验；**严禁** `device_verify` 或要求真人主观验证/外部真机装包手测，否则服务端 `422` 拒收）：先调 `upload_test_artifact` 上传二维码/指引截图 → 调用 `pause_test_execution_for_human(execution_id, checkpoint_key?, human_action_type="login"|"payment"|"auth_challenge", instruction_for_human, artifact_ids?)` 挂起（租约倒计时自动冻结，`lease_expires_at = null`） → 等待人工完成配合并恢复后，由测试执行器自动完成日志与真值校验；
     - **遇受限环境无法自动化完成的测试**（如 iOS 模拟器无微信且不能安装、需真机观感/听感/硬件验证项）：严禁塞入《待人工配合》，直接上报 `report_test_result(execution_id, result="warning", summary=..., skip_reason=..., checkpoint_results=[{ status: "warning", skip_reason: "<具体受限环境与客观原因>" }])`（带具体客观 `skip_reason` 时自动豁免 `evidence_required`，不被 422 误杀，不阻断流水线，整轮终态收敛为 `passed_with_warnings` / `release_qualified = true`，并自动聚合到测试报告的「测后自验提醒（Warning 跳过项）」供老板测后按需实机体验）；
     - 调用 `report_test_result(execution_id, result="passed"|"warning"|"failed", summary, skip_reason?, checkpoint_results?, artifact_ids?, ...)` 回报结果（严格遵守服务端 422 防漏测/防敷衍/防假通过门禁），完成后继续领下一条；
   - 返回 `wait_dependencies`：等待前置串行用例（`serial_in_progress` / `waiting_for_human`）、同阶段 `depends_on` 依赖或并行阶段收敛后再试；
   - 返回 `pipeline_blocked` 或 `run_completed`：立即干净退出跑测循环。
2. **严格遵守服务端 4 条已拍板测试策略语义**：
   - **串行失败立即阻断**：`serial` 阶段固定 `block_immediately`，任一 `failed` 立即将 Run 置为 `blocked` 并跳过后续所有未执行用例；串行阶段某用例处于 `waiting_for_human` 时，后续用例等待其恢复完成；
   - **并行默认跑完本阶段再阻断**：`parallel` 阶段默认 `finish_stage_then_block`（同阶段无依赖冲突用例继续跑完、一次性暴露本阶段全部失败点后再 `blocked`），可选 `fail_fast`（首个失败即刻阻断）；并行阶段某用例处于 `waiting_for_human` 时，同阶段其他无依赖冲突的自动化用例可继续并发认领执行，仅阶段收敛等待该挂起项完成；
   - **`warning` 不阻断且高亮汇总**：`warning` 视为通过放行下游，全流水线无 `failed` 且含 `warning` 时终态为 `passed_with_warnings`（`release_qualified = true`），所有告警集中写入 `warnings_summary` 与 `warning_checkpoints[]`；
   - **多轮重测默认 `full`，支持 `from_failed`**：`rerun_test_run` 默认 `full` 全量回归并自动继承父 Run 的 `variant_key` / `spec_ref` / `scope`（也可显式覆写）；父 Run 为 `blocked` 时可选 `from_failed` 只读继承（`inherited: true`）失败阶段之前的已通过阶段并从失败阶段起续跑。

---

## 4. 常见动作与参考文档

| 场景 | 动作要点 | 参考文档 |
| :--- | :--- | :--- |
| 只读巡检态势 | 调 `get_project_snapshot`，按「活跃/超时研发 Agent → 等待人工配合测试（`waiting_human_executions`）→ 待审问题数/待审知识提案数 → Test Hub 在跑/阻断/未建单失败项 → 待审计 → 可派发 → 待真机试测 → 阻塞」简要汇报 | [api-and-mcp.md](./references/api-and-mcp.md) |
| 领单速查与知识提案闭环 | 领单先调 1 次 `get_task_knowledge_pack(task_key)`（默认 8000 字符）→ 按 `omitted_slugs`/`l3_index` 二跳 `get_project_context(slugs=..., include_content=true)` → 排查踩坑调 `propose_knowledge_entry` → 主控调 `review_knowledge_candidate` 审核入库并写 `/revisions` | [api-and-mcp.md](./references/api-and-mcp.md) |
| 问题收件箱分拣审核 | `pending_submissions_count > 0` → `list_submissions` + `get_submission_detail` → `review_submission(status="in_review")` 占锁 → 查重拆解 → `create_task(source_submission_id=...)` → `review_submission` 回写结论 | [api-and-mcp.md](./references/api-and-mcp.md) |
| 口述/新建任务（含测试缺陷单） | 提取结构化字段调 `create_task`（来自失败测试时传 `source_test_execution_id`，享受双向关联与 `409` 防重） | [api-and-mcp.md](./references/api-and-mcp.md) |
| 派发研发 Worker | 先 `claim_task` 拿 `run_id`，再套模板调 `invoke_subagent` 启动子 Agent | [worker-brief-template.md](./references/worker-brief-template.md) |
| Test Hub 跑测、人工协同与多轮自动修复 | 导入 Base+Variant Suite → `preview_derived_suite` 预览 → `create_test_run(variant_key/spec_ref/scope)` 拿 `TR-KEY` → 跑测 Worker 逐条检查点打卡（遇人工步骤 `pause_test_execution_for_human` → 主控呼叫老板并 `resume_test_execution_from_human`）→ 阻断后消费 `failed_checkpoints[]` 建修复单/合并关联 → 重出包调 `rerun_test_run` 直至 `release_qualified === true` | [api-and-mcp.md](./references/api-and-mcp.md) |
| 提交报告 / 审计 / 附件上传 | 核对必填字段、Zod 强校验与 `400`/`401`/`403`/`409`/`413`/`415`/`422` 错误码 | [api-and-mcp.md](./references/api-and-mcp.md) |
| 开启 30 秒长期自治循环 | 加载并配合 **`agent-pm-loop`** 技能执行自续期定时器巡检 | — |

---

## 5. 安全与脱敏红线

- 服务端对所有任务、收件箱、报告、审计、Test Hub 套件/运行备注/结果与文本附件内置递归敏感信息扫描，命中密钥/Token/密码 URI 会直接返回 **`422 SECRET_LEAK_DETECTED`** 拒收。
- 在 422 密钥硬拒收之外，服务端同时对 Run 总结、失败交接、公开报障与导出内容运行自动脱敏审计引擎（`redactBody`）：自动脱敏敏感键值（`sensitive_kv_redacted`）、宿主机路径（`host_path_redacted`）、反引号外裸 40 位 SHA（`bare_sha_redacted`），并标记日志刷屏（`log_flood_detected`）与超长截断（`body_too_long`），将 `redaction_reasons[]` 持久化展示在 Ticket 详情与问题收件箱中。
- 严禁向 `agent-pm` 写入：API Token、`apm_*` 真实令牌、私钥、数据库密码 URI、真实姓名/邮箱，或含本机用户名的绝对路径（统一改写为仓库相对路径或 `$HOME` / `~` / `%USERPROFILE%`）。

---

## 6. 全局 Skill 同步（0-Token CLI 主力 + 两跳只读 MCP）

- **多机/新项目同步（严禁经 MCP 传大段文件）**：使用零依赖脚本 `scripts/global-skills-sync.mjs`（自动解析本机 URL 与最小权限 Token，按 `bundle_sha256` 增量跳过、远端冲突 `409` 拦截、本地改动默认保护）：
  ```bash
  node "<SKILL_DIR>/scripts/global-skills-sync.mjs" status                                   # 查本地与远端差异
  node "<SKILL_DIR>/scripts/global-skills-sync.mjs" push --all -m "update skills"           # 增量推送（--force 强覆盖）
  node "<SKILL_DIR>/scripts/global-skills-sync.mjs" pull --all --target ~/.gemini/skills    # 增量拉取（新项目用 ./.agents/skills --tag <TAG>）
  ```
- **新机器冷启动**：`curl -fsSL http://<HOST>:3200/api/global-skills/bootstrap.mjs | node - --url http://<HOST>:3200 --token <TOKEN>`（或下载 `GET /api/global-skills/:slug/download` `.zip`）。
- **两跳省 Token 只读 MCP**：先 `list_global_skills`（轻量索引无正文），按需再 `get_global_skill(slug, file_paths?)`（默认仅返 `SKILL.md` + 附属文件清单）。

---

## 7. 项目对话留存与自动归档（0-Token CLI + 两跳 MCP）

- **0-Token 增量采集与检索（绝不经 MCP 灌大段聊天记录）**：使用零依赖脚本 `scripts/archive-chat.mjs`（按 `project_id` 隔离、`external_msg_id` 幂等去重、本地 `processed_cursor` 断点续传、`assertNoSecrets` 422 拦截 + 脱敏）：
  ```bash
  node "<SKILL_DIR>/scripts/archive-chat.mjs" ingest -p <PROJECT_ID> -i ./chat.jsonl --source group --dry-run
  node "<SKILL_DIR>/scripts/archive-chat.mjs" search -p <PROJECT_ID> "<关键词>" --category bug --json
  node "<SKILL_DIR>/scripts/archive-chat.mjs" status -p <PROJECT_ID>
  ```
- **两跳省 Token MCP 与 N:M 交叉归档**：
  - 第一跳只读 `search_project_conversations`（FTS5 `trigram` + 中文短词混合检索，仅返议题摘要、独立对话绑定摘要与命中片段，绝不进 `get_project_snapshot`）；
  - 第二跳只读 `get_conversation_topic`（按需展开单议题修订时间线、绑定状态、关联消息 `excerpt`、前后文窗口及可选 `include_routes`）；
  - 管理归档 `upsert_conversation_topic`（仅 `admin`/`orchestrator`，支持 N:M 挂载独立 `excerpt`、`append`/`merge` 与可选绑定维护；REST 另提供 `/convert-ticket` 与 `/promote-knowledge`，禁删已转单历史）。
- **群聊实时拆条与独立对话路由（APM-48，仅 `source="group"`，严禁 Home Chat 触发）**：
  - 统一经 0-Token CLI `scripts/route-group-chat.mjs`（默认路由至 `<project>-main`，活跃会话 `--chat <id>` 续发纯净 `excerpt`，新话或已关闭/失效会话 `--chat new` 并按 `topic.summary` 摘要重建，内置冷启动重试 1 次、幂等防重与失败回写）：
    ```bash
    node "<SKILL_DIR>/scripts/route-group-chat.mjs" route -p <PROJECT_ID> -i ./split.json --dry-run --json
    node "<SKILL_DIR>/scripts/route-group-chat.mjs" route -p <PROJECT_ID> -i ./split.json --json
    node "<SKILL_DIR>/scripts/route-group-chat.mjs" logs -p <PROJECT_ID> --status failed --json
    ```
  - 路由与绑定 MCP（仅 `admin`/`orchestrator` 写，`worker`/`member` 只读）：`plan_group_conversation_route`、`record_conversation_route_result`、`manage_conversation_topic_binding`、`list_conversation_routes`（详单见 [api-and-mcp.md](./references/api-and-mcp.md)）。
- **Orca 群聊 0-Token 定时增量自动采集（APM-51，仅 `bot-group-member-*` 白名单）**：
  - 使用零依赖脚本 `scripts/orca-group-archive.mjs` 定时读取指定群席位（跳过 `tool`、轻裁剪群引用与 `[Agent mail...]`、跨席位确定性去重、本地敏感打码 + 服务端 `422` 单条隔离、本地滑动游标断点续传，严禁抓 Home Chat/巡检/Worker 或跨项目越界）：
    ```bash
    node "<SKILL_DIR>/scripts/orca-group-archive.mjs" -p <PROJECT_ID> --group-id bot-group-member-<UUID> --group-label "<群名>" --dry-run --json
    node "<SKILL_DIR>/scripts/orca-group-archive.mjs" -p <PROJECT_ID> --group-id bot-group-member-<UUID1>,bot-group-member-<UUID2> --group-label "<群名>" --json
    ```
  - Windows `AgentPM工作群` 定时挂载模板与试点指引见 `scripts/templates/agentpm-group-archive.ps1` 与 `docs/testing/apm-51-group-archive-pilot.md`。
