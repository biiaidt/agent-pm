# agent-pm

面向 AI 主控与子 Agent 协作的轻量项目管理、研发控制面与正式版流水线测试中枢（单进程 TypeScript Monorepo），支持内网调试、局域网多机协作与一键容器化公网部署。

## 核心能力

- **多项目与渐进式上下文（Progressive Disclosure + 0-Token 两跳速查）**：主控 AI 通过 `get_project_snapshot` 默认以 `detail_level=summary` + `include_awaiting_device_test=false` 瘦身模式拉取轻量态势（默认剔除长文本 `description`/`acceptance_criteria` 并排除已完成待真机试测全文，`counts.awaiting_device_test` 保持准确总数；支持按需传 `detail_level=full` 或 `include_awaiting_device_test=true` 完整展开；含 `active_runs` / `stale_runs` 轻量任务预览字段、`pending_submissions_count`、`pending_knowledge_proposals_count`，以及 Test Hub 活跃测试 `active_test_runs`、阻断测试 `blocked_test_runs`、未关联缺陷单的失败项 `unlinked_failed_executions` 与等待人工介入的 `waiting_human_executions`）及 `context_index`（`summary` 模式下仅保留 Top-20 `active` 索引并用 `<=140` 字符 `one_liner` 复用摘要）。领单开工前遵循 **0-Token 两跳速查协议**：第一跳仅调 1 次 `get_task_knowledge_pack`（默认 `8000` 字符分层预算），第二跳仅针对 `omitted_slugs` / `l3_index` 按需调用 `get_project_context(slugs=..., include_content=true)` 展开正文。
- **问题收件箱（Submission）与 AI 分拣审核闭环**：多用户成员可在 Web 端提交问题与截图/日志附件（单文件上限 10MB、文本附件自动敏感扫描），经 7 态审核状态机（`pending_review` / `in_review` / `approved` / `rejected` / `already_resolved` / `duplicate` / `withdrawn`）流转；具备项目 `project_ids` 权限的 AI 分拣 Agent 可通过 MCP / REST / CLI 拉取待审队列、查重拆解、调用 `create_task(source_submission_id)` 建正式单并透传原始提交人，再回写审核结论。
- **原子领单与租约回收**：`claim_task` 使用 SQLite `BEGIN IMMEDIATE` 原子抢占锁 + 并发上限控制 + `lease_expires_at` 租约 TTL；超时任务进入 `stale_runs` 并支持安全回收。
- **强制结构化实测报告**：Worker 提交报告须通过 Zod 强校验（需求逐条对照矩阵、强制声明与需求的实现差异或 `no_diff_confirmed`、编译命令与退出码、L1/L2/L3 分层实测、`diff_summary` 与 `conversation_id`），并自动进行敏感信息扫描（发现泄漏返回 `422`）。
- **三轴防造假审计与完全自动放行**：Orchestrator 提交合理性 / 遗漏 / 真实性（`transcript.jsonl` + 证据）审计结论。审计 `pass` 时任务**自动流转至 `done` 并标为 `human_verification = "pending"`**，进入控制台「待真机试测」队列。
- **真机反馈闭环**：在 Web 控制台一键执行「真机实测通过」、「有问题：回炉重做」或「有问题：提关联 Bug」。
- **Test Hub Spec-Driven 正式版流水线测试编排、Base+Variant 派生与人工协同闭环**：
  - **原子检查点（`checkpoints[]`）与 Base+Variant 派生引擎**：按项目编排 `Suite（variants[] 多层 extends 继承、params 参数与 override/disable/add 差量覆写）→ Stage（serial / parallel、smoke）→ Case（depends_on DAG、required_capabilities、smoke、checkpoints[]）`，支持 `{{params.*}}` 模板渲染、零 `eval` 安全 `when` 条件表达式、`execution_mode`（`automated | manual_signoff`）与 `agent-pm.test-suites/v1` 幂等 JSON 导入导出（100% 向后兼容传统 0-checkpoint 用例）。支持只读预览 `preview_derived_suite` 及发起 `Test Run` 时指定 `variant_key` / `spec_ref` / `scope`（`full` 全量 vs `delta_plus_smoke` 差量+冒烟精准裁剪）并冻结 100% 确定值检查点快照，分配全局测试任务号 `TR-<KEY_PREFIX>-<SEQ>`。
  - **422 防漏测 / 防敷衍 / 防假通过硬门禁**：上报 `report_test_result.checkpoint_results[]` 时服务端强制校验必填自动化检查点覆盖率（`CHECKPOINT_COVERAGE_INCOMPLETE`）、键合法性（`CHECKPOINT_INVALID_KEY`）、实测值具体度防敷衍（`CHECKPOINT_OBSERVED_INSUFFICIENT`）、必需证据绑定（`CHECKPOINT_EVIDENCE_REQUIRED`）与顶层结论一致性（`CHECKPOINT_VERDICT_MISMATCH`）；`manual_signoff` 支持自动合并且不死锁自动化流程。
  - **人工配合挂起（`waiting_for_human`）准入硬门禁（APM-38）与租约倒计时暂停协议**：仅允许测试主导发起的受控外部授权/支付配合白名单（`login` / `payment` / `auth_challenge`）进入《待人工配合》队列，完成后由测试执行器自动采集日志与真值校验；`pause_test_execution_for_human` 及套件导入/校验接口强制拦截 `device_verify`、`custom` 及任何真人主观验证/外部真机装包手测（返回 `422 HUMAN_ACTION_TYPE_FORBIDDEN` / `HUMAN_VERIFICATION_FORBIDDEN`，历史数据库旧记录保持只读兼容）。无法自动化完成的测试直接通过 `report_test_result` 上报 `warning` + 具体客观 `skip_reason`（豁免该项 `evidence_required`、防空口敷衍），不阻断流水线并收敛为 `passed_with_warnings`（`release_qualified = true`），在 `get_test_run_status` / `get_test_run_lineage` 与测试单详情页的 **「测后自验提醒（Warning 跳过项）」**（`post_test_self_check`）中聚合展示。挂起期间租约倒计时冻结（`lease_expires_at = null`），`recover_stale_test_execution` 严格跳过（直接回收返回 `409 EXECUTION_WAITING_FOR_HUMAN`），恢复后自动续期至少 600 秒。
  - **4 条核心测试策略**：① 串行阶段（`serial`）失败**立即阻断**（`block_immediately`）并锁死后续节点；② 并行阶段（`parallel`）默认**跑完当前阶段全部无依赖冲突用例后再阻断**（`finish_stage_then_block`，可选 `fail_fast`），一次性暴露同阶段全部问题且支持多 VM / 多 Agent 并发防冲突领单；③ `warning` **永不阻断流水线**，全绿含告警收敛为 `passed_with_warnings`（满足 `release_qualified = true`）并聚合 `warnings_summary` 供发版前高亮复核；④ 多轮重测默认**全量回归**（`full`），支持从失败阶段续跑（`from_failed`，只读继承上游已通过阶段快照）。
  - **双向缺陷关联、原子并发防重与多轮版本谱系（Lineage）**：`create_test_run` / `rerun_test_run`（REST / MCP / CLI）在 SQLite `BEGIN IMMEDIATE` 原子事务内默认启用活跃单互斥（`409 ACTIVE_TEST_RUN_EXISTS`）与同父单同包防重测（`409 DUPLICATE_RERUN_CONFLICT`，返回完整 `existing_run` 摘要且绝不消耗 `next_test_run_seq`，已 `canceled` 单不阻塞），向后兼容支持 `idempotency_key` 幂等重放（返回 `deduplicated: true`）与显式逃生开关 `force_new` / `allow_concurrent`；主控巡检 `unlinked_failed_executions` 消费逐条 `failed_checkpoints[]` 调用 `create_task(source_test_execution_id)` 自动建精准修复单（内置 `409 DUPLICATE_TEST_FIX_TASK` 防重）或 `link_test_execution_task` 合并同根因失败，修复重出包后调用 `rerun_test_run`（自动继承或覆写 `variant_key` / `spec_ref` / `scope`）推进 Round N+1，直至 `get_test_run_lineage` 确认 `release_qualified === true`。
- **Andon 止损绳与合成失败交接（APM-19）**：支持全局与项目级紧急停线（拉闸后新 `claim_task` / `claim_next_test_case` 返回 `409 ANDON_ACTIVE`，在跑任务可正常收尾），双工作台顶部实时呈现止损横幅并提供管理员一键拉闸与二次确认解除；任务超时回收、异常中止或缺段报告自动生成持久化 `failure_handoff`（`oom > cap-hit > tool-error > network-drop > no-handoff > unknown` 分类与差异化 `suggested_next_steps[]`）。
- **脱敏审计、量化基线对账与五级验证门禁（APM-20）**：在 `422 SECRET_LEAK_DETECTED` 硬门禁外提供自动脱敏审计引擎（`redaction_reasons[]`）、任务量化基线声明（`measurements_spec`）与沙盒独立复测对账表（`claimed` vs `measured`、`drift_fraction`），以及五级验证信号（`live-ui-verified` / `unit-test-verified` / `type-check-only` / `verifier-blocked` / `verifier-failed`）反伪装拦截（UI 任务禁止凭 `type-check-only` 放行）。
- **服务端盲审反作弊硬门禁、桌面假宿主截图拦截与影响范围实测校验（APM-54）**：在 `submit_run_report`、`get_run_audit_gate` 与 `submit_audit_verdict(pass)` 中落位服务端防作弊硬门禁：① 禁止空 `auditor_conversation_id`（`422 AUDITOR_CONVERSATION_ID_REQUIRED`）、同会话自审（`422 SELF_AUDIT_FORBIDDEN`）与路径穿越（`422 INVALID_AUDITOR_CONVERSATION_ID`），通过零硬编码路径的流式只读解析器校验本机 Antigravity/Orca/Codex `transcript.jsonl` 真实查证工具数（`422 AUDITOR_ZERO_TOOL_CALLS`）及 UI/截图 Run 真实读图数（`422 AUDITOR_NO_IMAGE_INSPECTION`），本机可解析时绝不静默豁免，跨机支持结构化 `auditor_evidence_summary`；② 扩展项目级 `audit_policy`（`require_native_host_screenshots`、`allowed_web_repos`、`allowed_web_paths`、`require_impact_scope_coverage`、`transcript_verification_mode`），精准拦截桌面客户端 UI 任务的 `Chrome Headless`/`Vite preview`/`Playwright mock`/`SSR HTML mock` 假截图（`422 FAKE_HOST_SCREENSHOT_DETECTED`），合法独立 Web 仓（`web_pay_page`/`web_home_page`/`RuoYi-Vue`/`word-atlas` web 等）100% 放行不误杀；③ 新增 `impact_scope_coverage` 修改影响范围实测校验（`422 IMPACT_SCOPE_COVERAGE_FAILED`）并在 `get_run_audit_gate` 完整透出 `auditor_verification`、`host_screenshot_check` 与 `impact_scope_coverage`。
- **问题收件箱（Submission）与 Benny 报障分拣闭环（APM-21）**：支持不可变 `source_coordinates`（按 `permalink` 幂等）、四档多维查重（`confident_duplicate` 自动追加来源并递增 `recurrence_count` 阻止重复建单）、`triage_category` / 回执标签、双次独立实证复现门禁（`repro_gate` 7 态状态机 + `repro_attempts[]` 证据附件）及回执失败原子补偿回滚（`compensate_submission`）。
- **长期记忆增量自动维护引擎与单向防漂移桥接（APM-24 / APM-27）**：内置零依赖跨平台 `continual-learning` CLI 与 Skill（`skills/continual-learning/`），严守「Git `PROJECT_MEMORY.md`（单仓本地习惯 `<=12+12`）与 AgentPM 知识库（跨仓 L0-L3 SSOT）职责边界」：支持 0-Token 节流状态机（默认 `min_turns >= 10` / `min_minutes >= 120` / `mtime` 推进 + 24h Trial 自动过期回退）、增量 `mtime` 索引（自动清理已删源文件）、受控合并协议（`## Learned User Preferences` 与 `## Learned Workspace Facts` 各硬顶 `<= 12` 条纯列表、同主题原位更新、语义去重、无净新增精确返回 `No high-signal memory updates.` 不改文档）、APM-20 脱敏与严格 `project_id` 作用域隔离、`--dry-run` 预览；仅在 `changed === true` 时单向输出对齐 `propose_knowledge_entry` 的按仓隔离提案（`continual-learning-memory-<repo>` 防多仓互覆盖）或通过 `--emit-knowledge-proposals` 仅吐净新增原子 L2 候选，**严禁反向回写污染 Git `PROJECT_MEMORY.md`**。
- **AI-First 分层速查知识库底座（APM-25 / APM-27）**：基于 `node:sqlite` 增量扩展 `project_contexts`（`kind`/`status`/`priority`/`applies_to_json`/`one_liner`/`source_task_keys_json`/`version`/`superseded_by`/`verified_at`）并新增独立提案表 `knowledge_proposals`、修订历史表 `project_context_revisions`（`GET /api/projects/:id/knowledge/:slug/revisions`）与独立内容承载型 FTS5 `trigram` 虚表 `project_contexts_fts`；支持按词（`>=3` Unicode 码点 FTS5 trigram + `1-2` 字符参数化 `LIKE ESCAPE '\'`）中英文混合速查（`include_content=false` 首跳返回轻量卡片与片段）、`get_task_knowledge_pack` 四层预算打包（L0 20% 合并去重 `redlines` / L1 30% `topology` 与目标仓核心 / L2 35%+结转任务相关 `pitfall`/`decision`/`playbook` / L3 15% 仅索引目录；默认 `8000` 字符、clamp `1000..16000`）、Worker 排查踩坑经 `propose_knowledge_entry` 进入隔离队列（`(project_id, target_slug)` 防刷去重、项目待审 `<=50` / 单 Run `<=5`、APM-20 `422` 密钥拦截 + `redactBody` 净化），经 `admin`/`orchestrator` 调用 `review_knowledge_candidate` 单事务原子入库并写修订快照与 FTS5 同步；内置 `ticket-cli.mjs` 提供 `knowledge-search` / `knowledge-pack`（含预算与截断可视化）/ `knowledge-propose` / `knowledge-proposals` / `knowledge-review` 调试与运维子命令。
- **跨项目通用流程记忆池与断点错误恢复控制面（APM-33）**：基于 `workflow_pipelines` / `workflow_steps` / `workflow_pipeline_events` 为所有项目持久化记录多阶段异步长流程（`合流 → 出包 → 验签 → Test Hub 回归 → 人工签收 → 发布结单`），支持 `idempotency_key` 防并发双建（幂等重放或 `409 PIPELINE_IDEMPOTENCY_CONFLICT`）、服务端权威断档检测（上游完成下游未触发、阶段心跳超 `stall_timeout_seconds`、可重试失败与超 `max_retries` 自动熔断）及复用 APM-32 异步 Webhook 唤醒；在 `get_project_snapshot` 严守 APM-18 瘦身红线输出紧凑摘要（`active_pipelines` / `stalled_pipelines` / `actionable_pipelines` / `pipeline_counts`），Web 控制台提供项目级「流程记忆池」可视化与一键恢复/取消操作，并内置跨项目 0-Token 巡检恢复模块（`scripts/poller-recovery-core.mjs`、`scripts/agentpm-poller-watchdog.mjs`、`scripts/templates/poller-recovery.ps1`，含指纹去重 TTL 重醒+退避熔断与 `orca orchestration worker-list` 已结算 `reclaimable` 兜底 `worker-release`），详见 [docs/workflow-pipelines-and-poller-recovery.md](./docs/workflow-pipelines-and-poller-recovery.md)。
- **0-Token 重复脚本/模式自动嗅探与项目级 Skill 提炼自动建单闭环（APM-41）**：在 `submit_run_report`、`submit_audit_verdict(pass)` 与 `propose_knowledge_entry(tags: ["skill-candidate"])` 路径及按需扫描接口（`GET/POST /api/projects/:id/skill-distillation/scan`）中接入零 LLM 确定性嗅探引擎，对同项目近期窗口内重复新增的脚本/工具/工作流文件（如 `uninst239_*` / `uninst240_*` 归一化为 `uninst<N>_*`）、重复多步命令与踩坑重试失败交接按 `(project_id, pattern_key)` 去重合并，带 14 天冷却防抖；在 `get_project_snapshot` 轻量暴露 `pending_skill_distillation_count` 与 `skill_distillation_candidates[]`，并在 Web《项目知识库》提供「Skill 提炼候选」轻分区，支持一键批准原子生成锁定「项目级薄 Skill（`<=200` 行，`.agents/skills/` + `AGENTS.md` 索引）+ 仓库参数化 CLI 积木 + 合并优先 + 严禁默认写入全局 Skill 目录」的优化 Ticket（内置 `409 SKILL_CANDIDATE_ALREADY_APPROVED` 防重；跨 `>= 2` 个项目命中同类模式自动标记 `recommended_scope="global_candidate"` 供审慎评估晋升）。
- **跨项目全局 Skill 中心与 0-Token 增量同步（APM-44）**：基于 `global_skills` 与 `global_skill_versions` 托管多文件 Skill 包（必含 `SKILL.md`，支持 `scripts/`、`references/`，记录单文件与整包确定性 `bundle_sha256`、递增版本号、行级 Unified Diff、一键回滚、`.zip` 下载与新机一键冷启动端点 `/api/global-skills/bootstrap.mjs`），全量写入/回滚强制过 `assertNoSecrets`（`422`）+ `base_version` 乐观锁（`409`）+ 严格 RBAC（`admin`/`orchestrator` 写、`member`/`worker` 只读 `403`）；提供零依赖 0-Token 同步脚本 `skills/agent-pm/scripts/global-skills-sync.mjs`（`push`/`pull`/`status`，支持 `--target ./.agents/skills`、`--tag`、`--dry-run`、本地修改保护）以及两跳省 Token 只读 MCP 工具 `list_global_skills` 与 `get_global_skill`（绝不塞入 `get_project_snapshot`）。
- **项目对话留存与群聊实时拆条路由（APM-46 / APM-48）**：支持按 `project_id` 隔离的原始对话留存、N:M 跨议题摘录归档、FTS5 `trigram` + 中文短词混合检索及两跳省 Token MCP（`search_project_conversations` / `get_conversation_topic` / `upsert_conversation_topic`）；并支持**仅限群聊（`source="group"`）**的实时拆条与独立对话路由至项目主总管 `<project>-main`（`conversation_topics` 4 态独立对话绑定 + `conversation_route_logs` 幂等流水表，覆盖单议题新话 / 多议题 N:M 拆条 / 续聊活跃会话 / 已关闭失效会话摘要重建 / 轻互动直通跳过，严禁 Home Chat 触发与 `get_project_snapshot` 膨胀），配套零依赖 0-Token CLI `skills/agent-pm/scripts/archive-chat.mjs` 与 `skills/agent-pm/scripts/route-group-chat.mjs`。
- **内置 MCP Streamable HTTP（`/mcp`，74 个工具）**：无状态 POST-only HTTP 端点，Mac / Windows 多机 Antigravity 通过 URL + Bearer Token 直接接入，服务端强制校验角色（`admin` / `orchestrator` / `worker`）与项目作用域（`project_ids`），支持 Worker 通过 `upload_run_artifact` / `upload_test_artifact` 上传日志与截图证据，并通过 `GET /api/artifacts/:id/content` 与 `GET /api/test-artifacts/:id/content` 流式分页读取大日志。

## 环境要求

- Node.js `>= 24.0.0`（使用 Node 24 原生 `node:sqlite`，无 C++ 编译依赖）

## 快速启动（本机 / 局域网）

```bash
cd <AGENT_PM_REPO_DIR>
npm install
npm run build

# 可选：幂等初始化 SceneVoca 项目及上下文模板（需在 build 后执行，写入当前 DATA_DIR；不含任何密钥或个人路径）
npm run seed:scenevoca

# 启动服务（默认监听 0.0.0.0:3200，数据目录 ./data）
npm start
```

> **提示**：服务端不会自动加载根目录 `.env` 文件，需通过 shell 环境变量、`node --env-file=.env` 或 Docker Compose 注入。多工作树 / AI Agent 本地联调请勿占用默认 `:3200` 或 `./data`，改用下方「隔离开发启动与局部快验」命令。

首次启动会自动在 `<DATA_DIR>/bootstrap-tokens.txt`（默认 `./data/bootstrap-tokens.txt`，权限 `0600`）生成 3 个初始角色 Token：
- `admin`（管理权限）
- `orchestrator`（主控 AI 调度、审计、问题分拣与 Test Hub 编排/重测权限）
- `worker`（子 Agent 研发交卷与 Test Hub 跑测领单/心跳/上传证据/上报结果权限，无权审计、改模板或强改 `done`）

Web 控制台默认开发口令为 `agent-pm-dev`（可通过环境变量 `ADMIN_PASSWORD` 覆盖）。启动后可通过 `GET /api/health` 或 `npm run health` 检查服务存活。

## 隔离开发启动与局部快验（Agent / 多工作树）

详细 Agent 协同规范见 [AGENTS.md](./AGENTS.md)。

```bash
# 1. 一键隔离冷启动 + 健康检查/Web 冒烟验证（默认拒绝 :3200 与 ./data，缺失 dist 时自动构建）
npm run start:isolated -- --port 3295 --data-dir /tmp/apm-test-data --clean --smoke

# 2. 常驻隔离后端（支持 watch 模式 dev:isolated）与指向隔离后端的 Vite 前端联调
PORT=3295 DATA_DIR=/tmp/apm-test-data npm run start:isolated
VITE_API_TARGET=http://127.0.0.1:3295 VITE_PORT=5175 npm run dev:web

# 3. 探测指定实例健康状态
npm run health -- --url http://127.0.0.1:3295

# 4. 小改动聚焦单测（~0.2s；仅在 @agent-pm/shared 变更或缺失 dist 时自动重编）
npm run test:file -- markdown-renderer.test.ts
npm run test:file -- api.test.ts --test-name-pattern="auth matrix"

# 5. 快速静态类型检查、覆盖率与全量回归
npm run typecheck           # 先编译 shared 再对 server/web 执行 tsc --noEmit
npm run validate            # typecheck + 全量单测
npm run test:coverage       # Node 24 原生覆盖率报告
npm run build && npm test   # 完整构建与全量回归（test 自动确保 shared 最新）
```

## 环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | 监听地址 |
| `PORT` | `3200` | 监听端口 |
| `DATA_DIR` | `./data` | SQLite 数据库、会话密钥、Run 证据、Test Hub 证据与问题附件目录 |
| `WEB_DIST_DIR` | `packages/web/dist` | 服务端静态托管的前端构建产物目录 |
| `ADMIN_USERNAME` | `admin` | 初始管理员登录用户名 |
| `ADMIN_DISPLAY_NAME` | `管理员` | 初始管理员展示名称 |
| `ADMIN_PASSWORD` | `agent-pm-dev` | 初始管理员登录口令 |
| `COOKIE_SECURE` | `false` | 公网 HTTPS 部署时设为 `true` |
| `TRUST_PROXY` | `true` | 反向代理部署下信任 `X-Forwarded-*` 请求头 |
| `LOGIN_RATE_LIMIT_WINDOW_MS` | `900000` | 登录限流滑动窗口毫秒数（默认 15 分钟） |
| `LOGIN_RATE_LIMIT_MAX_PER_ACCOUNT` | `5` | 单个账号窗口期内最大登录失败次数 |
| `LOGIN_RATE_LIMIT_MAX_PER_IP` | `15` | 单个来源 IP 窗口期内最大登录失败次数 |
| `PUBLIC_BASE_URL` | `http://localhost:3200` | Docker Compose / 运维参考变量（Node 服务端运行时未读取） |
| `VITE_API_TARGET` | `http://127.0.0.1:${AGENT_PM_API_PORT \|\| PORT \|\| 3200}` | `dev:web` 时 Vite 代理 `/api` 与 `/mcp` 的后端目标地址 |
| `VITE_PORT` | `5173` | `dev:web` 时 Vite 前端开发服务器监听端口 |

## Antigravity MCP 接入示例（双角色隔离推荐）

将 `<HOST>` 替换为本机局域网 IP 或公网域名，分别为 `agent-pm-orchestrator`（主控专用）和 `agent-pm-worker`（研发/跑测子 Agent 专用）填入在「接入与 Token」页签发的对应角色 Token：

```json
{
  "mcpServers": {
    "agent-pm-orchestrator": {
      "url": "http://<HOST>:3200/mcp",
      "headers": {
        "Authorization": "Bearer <ORCHESTRATOR_TOKEN>"
      }
    },
    "agent-pm-worker": {
      "url": "http://<HOST>:3200/mcp",
      "headers": {
        "Authorization": "Bearer <WORKER_TOKEN>"
      }
    }
  }
}
```

> 服务端 `/mcp` 为无状态仅 POST 的 Streamable HTTP 端点（`GET` / `DELETE` 返回 `405 Allow: POST`），共提供 **49 个 MCP 工具**（30 个项目管理/知识库/研发调度审计/Andon 止损绳/量化对账与五级验证门禁/问题收件箱分拣复现补偿工具 + 19 个 Test Hub 流水线编排、Base+Variant 派生预览、跑测领单、人工挂起/恢复与多轮修复谱系工具）。完整 REST / MCP 参数与权限矩阵、7 态审核状态机、Checkpoints & 422 防漏测门禁、人工挂起倒计时暂停协议、AI 跑测 Worker 打卡规范及 AI Orchestrator 自动修复循环指引详见 [skills/agent-pm/references/api-and-mcp.md](./skills/agent-pm/references/api-and-mcp.md)。

## 内置 Skills 与 30 秒长期循环

仓库 `skills/` 目录提供四套可直接跨机复用的 Skill：
- `agent-pm`：`agent-pm` 控制面完整协同协议（双角色 MCP/REST 连接解析、渐进式上下文与 0-Token 两跳知识速查包、Worker 知识提案与审核闭环、问题收件箱 AI 分拣流程、Worker 自编译自测与差异报告模板、无代码审查三轴审计规范、Test Hub AI 跑测 Worker 协议与自动修复循环）。
- `agent-pm-loop`：基于 `schedule(DurationSeconds=30, TimerCondition="any")` 自续期定时器的 30 秒长期自治巡检与调度循环（子 Agent 完工零延迟唤醒、待审知识提案巡检审核、Test Hub 阻断失败建单与多轮重测推进、落盘 `scratch/loop-state.json` 抗 `/compact`、静默心跳保洁）。
- `agent-pm-ticket`：面向 **Hermes / 飞书机器人 / 外部提单、分拣、知识库运维与发版测试管理 Agent** 的轻量技能（自带零依赖 Node CLI `scripts/ticket-cli.mjs`，支持建单并透传 `source_submission_id` / `source_test_*`、查态势［含 `waiting_human_executions` 与 `pending_knowledge_proposals_count`］、知识库混合搜索/分层预算打包可视化/提案提交与审核 `knowledge-search` / `knowledge-pack` / `knowledge-propose` / `knowledge-proposals` / `knowledge-review`、问题收件箱查询/审核回写、Test Hub 用例套件导入导出/Base+Variant 派生预览 `test-suite-preview`/按 `--variant`/`--scope`/`--spec-ref` 发起与重测/查状态与检查点统计/人工挂起与恢复 `test-execution-pause` & `test-execution-resume`/双向关联缺陷单/查版本谱系，以及转达真机反馈；不执行业务代码、不抢研发 Run、不审计）。
- `continual-learning`：跨项目长期记忆增量自动维护底座（自带零依赖 Node CLI `scripts/continual-learning.mjs` 与 `references/agents-memory-updater.md`，支持 `agentpm` / `scenevoca` / `uninstaller` 按 `project_id` 严格隔离运行、0-Token 节流与 `mtime` 增量索引、24h Trial 自动回退、`<= 12` 条受控合并、APM-20 脱敏拦截，以及仅在净变更时单向输出按仓隔离 slug `continual-learning-memory-<repo>` 或 `--emit-knowledge-proposals` 原子 L2 候选对齐 `propose_knowledge_entry`，绝不反向污染 Git `PROJECT_MEMORY.md`）。

在另一台机器（Mac / Windows）安装到全局技能目录：

```bash
# Antigravity
cp -R skills/agent-pm skills/agent-pm-loop skills/agent-pm-ticket skills/continual-learning ~/.gemini/config/skills/

# Hermes（如已部署 Hermes）
cp -R skills/agent-pm-ticket ~/.hermes/skills/productivity/
```

为 Hermes / 外部提单 Agent 配置独立凭据 `~/.agent-pm/ticket.json`（`chmod 600`）：

```json
{
  "url": "http://<HOST>:3200",
  "token": "<ORCHESTRATOR_OR_ADMIN_TOKEN>",
  "default_project": "scenevoca"
}
```

> 仅需「提单 + 查进度 + 问题收件箱分拣 + Test Hub 套件管理/发起测试/重测/查谱系」使用 `orchestrator` 角色 Token（可限定 `project_ids`）；若还需通过 `feedback` 子命令转达真机验收结论，使用 `admin` 角色 Token。

在新对话中启动 30 秒长期监控循环示例：

> 请加载 `agent-pm` 和 `agent-pm-loop` 两个技能，针对项目 `scenevoca` 启动 30 秒巡检循环：自动读取态势、派发新子 Agent 自编译自测、核对 `transcript.jsonl` 做三轴证据审计（不审业务代码），审计通过自动放行至待真机试测队列；同时巡检 Test Hub 阻断测试与未建单失败项推进自动修复闭环；空闲轮次仅输出一行心跳。

## 待人工配合秒级 Webhook 唤醒配置（APM-32）

当待人工配合队列执行「开始任务」（`start_human_test_executions`）、「刷新二维码/画面」（`request_human_execution_refresh`）或「回传结果恢复」（`resume_test_execution_from_human`）成功落库后，服务端将**异步、非阻塞**向已配置的 Webhook URL 推送标准 JSON 载荷（含 `event_type`、`event_id`、`event_key`、`project_id`、`test_task_id`、`test_run_id`、`execution_id`、`case_key`、`human_stage`、`triggered_at`）：

- **全局环境变量（默认兜底）**：
  - `AGENTPM_HUMAN_WEBHOOK_URL`：接收端 HTTP/HTTPS URL
  - `AGENTPM_HUMAN_WEBHOOK_TOKEN`：可选 Bearer Token（自动注入 `Authorization: Bearer <token>`）
  - `AGENTPM_HUMAN_WEBHOOK_HEADERS_JSON`：可选附加请求头 JSON（如 `{"X-Webhook-Secret":"..."}`）
  - `AGENTPM_HUMAN_WEBHOOK_TIMEOUT_MS`：单次推送超时（默认 `4500`，硬上限 `<= 5000`）
  - `AGENTPM_HUMAN_WEBHOOK_DEDUPE_WINDOW_MS`：同事件幂等去重窗口（默认 `5000`，范围 `0..60000`）
- **配置优先级与脱敏保存**：项目级 DB 覆盖（`PUT /api/projects/:id/webhook-config`）> 全局 DB 覆盖（`PUT /api/webhooks/human-execution/config`）> 环境变量；Web 控制台提供「Webhook 设置」页面（`/webhooks`），编辑其他字段留空 URL 时保留已保存密文，查询/保存接口仅返回脱敏地址与状态（`url_masked` / `has_url` / `has_token` / `token_preview` / `header_names`），严禁明文回显凭据。
- **一键测试推送（APM-39）**：支持受控探测接口 `POST /api/projects/:id/webhook-config/test` 与 `POST /api/webhooks/human-execution/test`，仅基于已落库/环境变量生效配置发起短超时（`<= 5000ms`）`webhook.test_ping` 探测，返回真实 `status` / `http_status` / `duration_ms` / `delivery_id` 并同步落库审计。
- **投递审计与兜底**：所有投递记录持久化于 `webhook_deliveries`（`GET /api/webhooks/human-execution/deliveries`），且推送状态/错误摘要实时暴露于 `get_human_test_queue` 与 `get_project_snapshot.waiting_human_executions`，单次推送超时或失败绝不影响核心状态机落库。
- **待人工配合安全清理（APM-42）**：Web《待人工配合》页面与 REST/MCP 接口（`POST /api/test-hub/human-queue/cleanup`、`POST|DELETE /api/test-hub/human-queue/:executionId`、MCP `cleanup_human_test_queue`）支持单条与批量幂等清理：活跃挂起项原子吊销并按需终止所属 Test Run（`cancel_run`，默认）或仅跳过该人工项（`skip_execution`），同步清理 `WP-*` 流程记忆池 `waiting_external` 状态；已吊销历史残留项支持软删隐藏并保留审计记录。

## 公网部署（Docker Compose + Nginx HTTPS）

```bash
ADMIN_PASSWORD="your-strong-password" COOKIE_SECURE=true PUBLIC_BASE_URL="https://pm.example.com" docker compose up -d --build
```

Nginx 反向代理参考：

```nginx
server {
    listen 443 ssl http2;
    server_name pm.example.com;

    client_max_body_size 30m;

    location / {
        proxy_pass http://127.0.0.1:3200;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 300s;
    }
}
```

## 目录结构

```text
AGENTS.md   # Agent 工作流规范、隔离端口启动、局部快验命令与安全边界
scripts/    # 零依赖 Agent 辅助脚本（聚焦单测 run-focused-test、隔离冷启动 start-isolated、健康检查 health-check）
packages/
  shared/   # Zod Schema（含 Test Hub Checkpoints/Variants/Human-Wait 契约）、状态机、敏感信息扫描与共享类型
  server/   # Hono REST API、node:sqlite WAL、分层速查知识库(FTS5+提案)、Andon/对账/报障分拣、Test Hub Derive 引擎、MCP Streamable HTTP（49 工具）、静态托管
  web/      # React 19 + Vite + Tailwind v4 双独立工作台（Andon 横幅、失败交接/基线对账/五级验证诊断、报障复现与 Test Hub 大盘）
```
