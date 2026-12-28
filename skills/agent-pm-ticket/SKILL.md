---
name: agent-pm-ticket
description: >-
  Lightweight cross-agent skill (Hermes, Feishu bots, Antigravity, CLI agents)
  for creating structured tickets in `agent-pm`, querying project/ticket status,
  triaging problem inbox submissions, managing/triggering Test Hub release
  pipelines & multi-round reruns, linking failed test executions to fix tickets,
  and relaying real-device verification feedback. Does NOT execute repo code,
  claim agent coding runs, or audit worker reports.
version: 1.4.0
platforms: [macos, windows, linux]
metadata:
  hermes:
    tags: [agent-pm, ticket, issue, knowledge-base, test-hub, release-gate, project-management, tracking, status]
    category: productivity
prerequisites:
  commands: [node]
---

# `agent-pm-ticket` — 跨 Agent 提单、问题分拣、Test Hub 发版测试与进度查询 Skill

面向 **Hermes（飞书/聊天机器人）、Antigravity、Claude Code、Codex、打包/发版机器人与 AI 分拣 Agent** 的轻量单据与测试管理入口技能。自带零依赖 Node CLI `scripts/ticket-cli.mjs`，支持：
- 结构化提单（含 `--source-submission-id` 问题溯源与 `--source-test-*` 失败用例双向关联及 `409` 防重）；
- 项目态势查询（含 Andon 止损绳状态 `andon`、待审问题数 `pending_submissions_count`、待审知识提案数 `pending_knowledge_proposals_count`、活跃测试 `active_test_runs`、阻断测试 `blocked_test_runs`、未关联失败项 `unlinked_failed_executions` 与等待人工配合 `waiting_human_executions`）；
- **项目知识库速查、预算打包可视化与提案审核（`knowledge-search` / `knowledge-pack` / `knowledge-propose` / `knowledge-proposals` / `knowledge-review`）**，提供终端预算/截断可视化调试，替代重型 Web Pack Preview 弹窗；
- **Andon 止损绳控制（`andon status|raise|clear`）与量化基线对账/五级验证门禁（`measurements get|check|record|audit-gate`）**；
- **问题收件箱 Benny 报障分拣闭环**：查询、附件读取、7 态审核回写、四档多维查重（`dedupe-check`）、双次实证复现记录与门禁更新（`repro attempt|gate`）及原子补偿回滚（`compensate`）；
- **Test Hub 流水线套件查询/导入/导出、Base+Variant 派生预览（`test-suite-preview`）、按 `--variant`/`--scope`/`--spec-ref` 发起与重测、实时状态与检查点统计导出、人工配合挂起与恢复（`test-execution-pause` / `test-execution-resume`）、同根因失败手动绑单、多轮重测（`full` / `from_failed`）与版本测试谱系（`lineage`）查询**；
- 转达人类真机验收反馈（`verified` / `reopen` / `file_bug`）。

---

## 1. 适用场景与职责边界（红线）

- **允许做的事**：
  1. 在指定项目中创建结构化 Ticket（需求 / 优化 / Bug / 杂项），支持通过 `--source-submission-id` / `--reporter-name` 透传原始提交人，或通过 `--source-test-execution-id`（或 `--source-test-run-id` + `--source-test-case-key`）绑定失败测试用例；
  2. 查询项目整体队列、运行中 Agent、Test Hub 活跃/阻断/未关联失败态势，以及单条 Ticket 详情（含 `linked_test_executions`、实现差异与待真机清单）；
  3. 按 Token 的 `project_ids` 权限查询问题收件箱（`submissions` / `submission-get` / `submission-attachment`）、执行四档多维查重（`dedupe-check`）、记录双次独立复现与更新复现门禁（`repro attempt|gate`）、回写审核结论（`submission-review`）及触发原子补偿回滚（`compensate`）；
  4. 查询或触发 Andon 止损绳（`andon status|raise|clear`）、查询/执行量化基线复测对账与五级验证门禁（`measurements get|check|record|audit-gate`），以及执行项目知识库混合搜索、分层任务速查包调试与提案治理（`knowledge-search` / `knowledge-pack` / `knowledge-propose` / `knowledge-proposals` / `knowledge-review`）；
  5. 按 Token 的 `project_ids` 权限管理与查询 Test Hub（`test-suites` / `test-suite-get` / `test-suite-preview`［别名 `preview-derived`］ / `test-suite-import` / `test-suite-export` / `test-runs` / `test-run-create` / `test-run-status` / `test-run-rerun` / `test-run-lineage` / `test-link-task` / `test-execution-pause` / `test-execution-resume`）；
  6. 仅在人类明确表态后，转达真机验收反馈（`verified` / `reopen` / `file_bug`）。
- **严格禁止的事**：
  - 严禁调用 `claim_task`、`heartbeat_run`、`submit_run_report`、`submit_audit_verdict`、`recover_stale_run`；
  - 严禁修改业务代码、删除项目/任务或自行伪造验收/跑测结论。

---

## 2. 接入与鉴权配置

自带零依赖脚本 `scripts/ticket-cli.mjs`（Node.js `>= 20` 原生 `fetch`，全输出结构化 JSON，位于本 Skill 目录下）。若当前 Agent 已挂载 `agent-pm-orchestrator` MCP，也可直接调用对应的 MCP 工具。

**凭据读取优先级**（严禁把真实 Token 写进聊天记录、Ticket 或仓库文件）：
1. 环境变量：`AGENT_PM_URL`（默认 `http://127.0.0.1:3200`）、`AGENT_PM_TOKEN`、可选 `AGENT_PM_DEFAULT_PROJECT`；
2. 配置文件：`~/.agent-pm/ticket.json`（推荐权限 `chmod 600`）：
   ```json
   {
     "url": "http://<HOST>:3200",
     "token": "<ISSUED_API_TOKEN>",
     "default_project": "scenevoca"
   }
   ```
3. 项目目录兜底：`./.local/agent-pm.json`。

**推荐 Token 最小权限**：
- **提单 + 查进度 + 知识库速查/打包/提案审核 + 问题收件箱分拣 + Test Hub 套件管理/派生预览/发起测试/重测/人工恢复放行（`test-execution-resume`）/绑单/查谱系**：签发 **`orchestrator`** 角色 Token（强烈建议限定目标 `project_ids`；越权访问其他项目服务端直接返回 `403 PROJECT_SCOPE_DENIED`）；
- **单轮跑测状态查询（`test-run-status`）、人工配合挂起（`test-execution-pause`）与知识库只读速查/提案提交（`knowledge-search` / `knowledge-pack` / `knowledge-propose` / `knowledge-proposals`［仅可见本人提案］）**：`worker` / `orchestrator` / `admin` 均可；但 `worker` 调用 `knowledge-review`、`test-suites`、`test-suite-preview`、`test-runs`、`test-run-lineage`、`test-execution-resume`、重测或收件箱接口均会返回 `403 FORBIDDEN`；`member` 对 `knowledge-propose` / `knowledge-proposals` / `knowledge-review` 均返回 `403 FORBIDDEN`；
- **代为转达真机反馈（`feedback` 子命令）**：服务端限制仅 **`admin`** 角色可调用。

---

## 3. 创建 Ticket 标准流程（含问题收件箱与 Test Hub 失败溯源）

1. **确定目标项目**：
   ```bash
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" projects
   ```
2. **查重（防重复建单）**：
   ```bash
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" list --project <PROJECT_ID> --search "<关键词>"
   ```
3. **结构化提炼字段并建单**：
   - 常规提单 / 问题收件箱转单：
     ```bash
     node "<SKILL_DIR>/scripts/ticket-cli.mjs" create \
       --project <PROJECT_ID> \
       --type bug \
       --priority P1 \
       --title "修复 iOS 词卡音频首播延迟" \
       --desc "现象与复现步骤……" \
       --ac "点击英音/美音后立即触发播放" \
       --ac "连续切换词卡不叠音" \
       --repo word-atlas \
       --cap ios --cap web \
       --source-submission-id "<OPTIONAL_SUBMISSION_ID>" \
       --reporter-name "<OPTIONAL_REPORTER_NAME>"
     ```
   - **从 Test Hub 失败执行项创建修复 Ticket（双向绑定 + 409 防重）**：
     ```bash
     node "<SKILL_DIR>/scripts/ticket-cli.mjs" create \
       --project <PROJECT_ID> \
       --type bug \
       --priority P0 \
       --title "修复导出模块字体编码空指针崩溃" \
       --desc "来自 TR-SV-1 失败用例 export-pdf，详见关联证据日志" \
       --ac "PDF 与 CSV 导出在无自定义字体表时均正常生成文件" \
       --source-test-execution-id "<FAILED_EXECUTION_UUID>"
     ```
     - 也可传 `--source-test-run-id TR-SV-1 --source-test-case-key export-pdf`；
     - 服务端会自动将新单号写回该执行项的 `linked_task_keys`，且当该失败执行项已存在未取消（非 `canceled`）关联单时默认返回 **`409 DUPLICATE_TEST_FIX_TASK`**（除非显式传 `--allow-duplicate-test-ticket true`）；
     - 若并行阶段多条失败用例属于**同一根因**，只需对第一条建单，其余失败项调用 `test-link-task` 合并绑定即可：
       ```bash
       node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-link-task \
         --execution-id "<ANOTHER_FAILED_EXECUTION_UUID>" \
         --key <EXISTING_TASK_KEY> \
         --note "与首个失败共享同一导出编码器根因"
       ```
   - 长文本/多行 Markdown：使用 `--json-stdin` 通过标准输入传入完整 JSON。

---

## 4. 查询进度标准流程

### A. 查项目整体态势（研发队列 + 收件箱 + Test Hub）
```bash
# 默认走服务端 summary 瘦身快照（queues.awaiting_device_test 为空，counts.awaiting_device_test 保持准确总数）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" status --project <PROJECT_ID>

# 如需同时展开待真机试测清单（或指定 detail-level）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" status --project <PROJECT_ID> --include-awaiting-device-test true
```
按以下顺序简洁汇报（无内容的分组可一行带过）：
1. **运行中 Agent**（`active_runs` / `stale_runs`）
2. **待审问题收件箱**（`pending_submissions_count`）
3. **Test Hub 发版测试态势**：
   - `waiting_human_executions`（**最高优先**：处于 `waiting_for_human` 挂起态、等待人工介入的执行项，含 `test_task_id`、`execution_id`、`case_key`、`checkpoint_key`、`instruction_for_human`、`artifact_urls`、`remaining_lease_seconds`、`variant_key`、`spec_ref`）
   - `active_test_runs`（在跑测试单号 `test_task_id`、版本、`variant_key`/`spec_ref`/`scope`、当前阶段、完成百分比、`checkpoint_stats`、`waiting_human_count`、`stale_executions_count`、`pending_block`）
   - `blocked_test_runs`（阻断且未发起下一轮重测的测试单号、阻断阶段、`variant_key`/`scope`、`failed_count`、`unlinked_failed_count`、`checkpoint_stats`、`failed_checkpoints[]`）
   - `unlinked_failed_executions`（尚未关联修复单的失败用例列表及逐条 `failed_checkpoints[]`，`> 0` 时提醒建单或绑单）
4. **待真机试测**（`awaiting_device_test`） / **待审核**（`pending_audit`） / **待派发**（`dispatchable`） / **阻塞**（`blocked`）

### B. 查单条 Ticket 详情
```bash
node "<SKILL_DIR>/scripts/ticket-cli.mjs" get --key <TASK_KEY>
```
重点总结：当前状态、阻塞项、关联失败测试用例（`linked_test_executions`）、最新运行/审计结论、**实现差异（`implementation_diffs`）** 与 `device_test_checklist`。

---

## 5. 问题收件箱查询与 Benny 报障分拣闭环（CLI 封装）

> 所有新增子命令均遵循 `cli-for-agents` 规范：支持分层 `--help`（如 `node ticket-cli.mjs dedupe-check --help` 查看完整选项与真实例子）、纯非交互参数、`--json` 机器可读输出、`--dry-run` 演练与清晰退出码（`2` 参数错误 / `3` 网络异常 / `1` 业务拒绝）。

```bash
# 1. 查询待审核队列（默认 status=pending_review；--status all 查全部；--all-projects 按 Token 作用域跨项目查）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" submissions --project <PROJECT_ID> --sort asc --limit 20

# 2. 查询单条详情与下载附件
node "<SKILL_DIR>/scripts/ticket-cli.mjs" submission-get --id <SUBMISSION_ID>
node "<SKILL_DIR>/scripts/ticket-cli.mjs" submission-attachment --id <ATTACHMENT_ID> --out /tmp/attachment.log

# 3. 四档多维查重（confident_duplicate 自动递增复发并阻断建重复单；possibly_related / weak_resemblance / no_match）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" dedupe-check \
  --id <SUBMISSION_ID> \
  --error-signature "ERR_SURFACE_LOST" \
  --module-area "player/renderer" \
  --keyword "black-screen" \
  --json

# 4. 双次独立实证复现（repro attempt）与复现门禁状态切换（repro gate）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" repro attempt \
  --id <SUBMISSION_ID> \
  --env "macOS 15 / Chrome 131" \
  --step "打开 /tasks/APM-1" --step "点击附件预览" \
  --expected "灯箱正常展示截图" --observed "白屏报错" \
  --divergence "点击后渲染器抛出空指针" \
  --cross-check "控制台捕获 TypeError，接口返回 200" \
  --evidence "repro-1.png" \
  --reproduced true --session-id "repro-sess-1" --json

node "<SKILL_DIR>/scripts/ticket-cli.mjs" repro gate \
  --id <SUBMISSION_ID> \
  --state verify_existing_fix \
  --candidate-fix-ref "commit:abc1234" \
  --note "核验候选修复是否根除故障" --json

# 5. 占锁防并发 -> create --source-submission-id 建单 -> 回写结论（approved / rejected[--note 必填] / duplicate / already_resolved）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" submission-review --id <SUBMISSION_ID> --status in_review --reviewer-name "triage-agent"
node "<SKILL_DIR>/scripts/ticket-cli.mjs" submission-review --id <SUBMISSION_ID> --status approved --linked-task <TASK_KEY> --note "已拆解入库"

# 6. 下游群/客服通道回执失败时，触发原子补偿回滚（取消关联孤儿单并回退状态；支持 --dry-run 预演）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" compensate \
  --id <SUBMISSION_ID> \
  --reason "飞书群回执 502 超时，回滚刚创建的孤儿 Ticket" \
  --channel-error "HTTP 502 Bad Gateway" \
  --rollback-status pending_review --json
```

---

## 5.5 Andon 止损绳与量化基线对账（CLI 封装）

```bash
# 查询全局 / 项目级 Andon 止损绳状态
node "<SKILL_DIR>/scripts/ticket-cli.mjs" andon status --project <PROJECT_ID> --json

# 拉响止损绳（必填 --reason；支持 --dry-run；新领单立即返回 409 ANDON_ACTIVE，在跑任务可收尾）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" andon raise \
  --scope project --project <PROJECT_ID> \
  --reason "Staging 数据库迁移异常，暂停新派单排查" --json

# 解除止损绳（仅 admin/orchestrator 可调用，幂等安全）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" andon clear \
  --scope project --project <PROJECT_ID> \
  --note "迁移回滚并验证恢复" --yes --json

# 量化基线对账与五级验证门禁（get / check 沙盒复测 / record 写入外部对账 / audit-gate 查看门禁）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" measurements get --run-id <RUN_ID> --json
node "<SKILL_DIR>/scripts/ticket-cli.mjs" measurements check --run-id <RUN_ID> --cwd <REPO_DIR> --json
node "<SKILL_DIR>/scripts/ticket-cli.mjs" measurements record --run-id <RUN_ID> --file ./checks.json --json
node "<SKILL_DIR>/scripts/ticket-cli.mjs" measurements audit-gate --run-id <RUN_ID> --json
```

---

## 5.6 项目知识库速查、预算打包可视化与提案审核（CLI 封装）

遵循 **0-Token 两跳速查协议**（领单先调 1 次 `knowledge-pack` 默认 `8000` 字符分层预算 → 按 `omitted_slugs` / `l3_index` 二跳 `knowledge-search --slug ... --include-content true` 精准展开 → 排查踩坑经 `knowledge-propose` 提交隔离提案 → `admin`/`orchestrator` 经 `knowledge-review` 审核入库）：

```bash
# 1. 混合搜索知识条目（默认 include_content=false 返回首跳轻量卡片与高亮片段；支持中英文 FTS5 trigram + 1-2 字短词）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" knowledge-search \
  --project <PROJECT_ID> \
  --query "隔离端口 3200" \
  --kind redline \
  --repo agent-pm \
  --json

# 二跳按精确 slug 拉取完整 Markdown 正文（--include-content true）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" knowledge-search \
  --project <PROJECT_ID> \
  --slug isolated-verification-redlines \
  --include-content true \
  --json

# 2. 调试任务分层知识速查包（按 --task <KEY> 或 --project <ID> --query ...；--pretty 输出 L0-L3 预算条与截断/遗漏可视化）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" knowledge-pack --task APM-27 --max-chars 8000 --pretty
node "<SKILL_DIR>/scripts/ticket-cli.mjs" knowledge-pack \
  --project <PROJECT_ID> \
  --query "FTS5 混合搜索" \
  --repo agent-pm \
  --max-chars 4000 \
  --out /tmp/pack-debug.json \
  --json

# 3. 提交隔离知识提案（create | update | deprecate；worker/orchestrator/admin 可调，member 403；支持 --dry-run）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" knowledge-propose \
  --project <PROJECT_ID> \
  --action create \
  --slug fts5-trigram-escaping \
  --title "FTS5 trigram 特殊字符转义规范" \
  --kind pitfall \
  --priority P1 \
  --repo agent-pm \
  --source-task-key APM-25 \
  --rationale "连字符和冒号未双引号包裹会触发 FTS5 语法错误" \
  --content "所有 >=3 字符的 FTS5 trigram 检索词必须双引号包裹并转义内部引号。" \
  --json

# 4. 查看项目知识提案列表（默认 status=pending；worker 仅可见本人提案；传 --id 查单条详情）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" knowledge-proposals --project <PROJECT_ID> --status pending --json
node "<SKILL_DIR>/scripts/ticket-cli.mjs" knowledge-proposals --project <PROJECT_ID> --id <PROPOSAL_ID> --json

# 5. 审核知识提案（仅 admin/orchestrator 可调，worker/member 403；reject 必填 --note；approve 原子更新正文、修订与 FTS5）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" knowledge-review \
  --project <PROJECT_ID> \
  --id <PROPOSAL_ID> \
  --decision approve \
  --note "核对准确，合入项目 L2 避坑知识库" \
  --json
```

---

## 6. Test Hub 流水线管理、发起测试、多轮重测与谱系查询（CLI 封装）

### A. 查询、导入与导出测试流水线套件（Suites）
```bash
# 列出项目下全部测试套件（含 stage_count / case_count）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-suites --project <PROJECT_ID>

# 查看单个套件完整阶段（serial/parallel + failure_policy）与用例定义（支持传 suite_key 或 UUID）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-suite-get --project <PROJECT_ID> --suite <SUITE_KEY_OR_UUID>

# 幂等批量导入套件 JSON（按 suite_key/stage_key/case_key upsert；加 --prune 删除 JSON 中已移除的旧阶段/旧用例）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-suite-import --project <PROJECT_ID> --file ./release-suites.json
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-suite-import --project <PROJECT_ID> --file ./release-suites.json --prune

# 导出整个项目或单个套件为兼容导入的 JSON（agent-pm.test-suites/v1）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-suite-export --project <PROJECT_ID> --suite <SUITE_KEY_OR_UUID> --out /tmp/suite-export.json

# Base+Variant 只读派生预览（支持别名 preview-derived；预览 full 或 delta_plus_smoke 裁剪结果与 changed_params）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-suite-preview \
  --project <PROJECT_ID> \
  --suite <SUITE_KEY_OR_UUID> \
  --variant ch-1008 \
  --scope delta_plus_smoke \
  --out /tmp/preview-ch-1008.json
```

### B. 发起发版测试、查询实时状态与导出测试报告
```bash
# 为新出包版本创建 Test Run（支持 --variant / --scope / --spec-ref / --idempotency-key；冻结确定值检查点快照，返回唯一 test_task_id 如 TR-SV-1）
# 强烈建议巡检/回调构造确定性 --idempotency-key；重复调用幂等返回原单（deduplicated=true）；默认开启 409 并发防重（不消耗单号，已 canceled 单不阻塞）；仅人工明确需并行重测时加 --force-new true / --allow-concurrent true
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-run-create \
  --project <PROJECT_ID> \
  --suite <SUITE_KEY_OR_UUID> \
  --version "2.4.0" \
  --build-number "2401" \
  --channel "rc" \
  --variant "ch-1008" \
  --scope "delta_plus_smoke" \
  --spec-ref "spec/ch-1008-v2.4.md" \
  --idempotency-key "create:<SUITE_KEY>:ch-1008:build-2401" \
  --installer-url "https://artifacts.example.invalid/builds/2.4.0-2401.dmg" \
  --commit "a1b2c3d4" \
  --note "2.4.0 RC1 渠道 1008 差量+冒烟提测"

# 列出项目的历史/在跑 Test Run（可按 --suite 和 --status 过滤，含 canceled）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-runs --project <PROJECT_ID> --status blocked --limit 20

# 查询单轮 Test Run 实时阶段进度、variant/scope/spec_ref、checkpoint_stats、failed_checkpoints、waiting_human_executions 与告警汇总，并可选 --out 导出完整报告 JSON
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-run-status --test-task-id TR-SV-1 --out /tmp/tr-sv-1-report.json
```

### C. 人工配合挂起与恢复（`waiting_for_human`）
```bash
# 1. 挂起执行项等待人工操作（worker/orchestrator/admin 均可调用；冻结租约倒计时 lease_expires_at = null）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-execution-pause \
  --execution-id "<EXECUTION_UUID>" \
  --checkpoint-key "cp-qr-pay" \
  --instruction "请使用真机微信扫描附件中的二维码完成支付验证" \
  --artifact-id "<QR_ARTIFACT_UUID>"

# 2. 老板操作完成后恢复执行（仅 admin/orchestrator 可调用，worker 返回 403；自动恢复 lease >= 600s 并可注入人工检查点结论）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-execution-resume \
  --execution-id "<EXECUTION_UUID>" \
  --note "老板已完成真机扫码支付，订单号 #99102" \
  --manual-results-file /tmp/manual-checkpoints.json
```

### D. 修复重出包后发起 Round N+1 重测与查询版本谱系（Lineage）
```bash
# 默认 full 全量回归重测（自动继承 suite_id、root_run_id、variant_key、spec_ref 与 scope，也可通过 --variant/--scope/--spec-ref 显式覆写）
# 并发防重规范：建议传入确定性 --idempotency-key；若返回 409 ACTIVE_TEST_RUN_EXISTS / DUPLICATE_RERUN_CONFLICT，直接复用 existing_run.test_task_id，严禁强建新单后再取消
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-run-rerun \
  --parent-run-id TR-SV-1 \
  --rerun-mode full \
  --scope full \
  --spec-ref "spec/ch-1008-v2.4-final.md" \
  --version "2.4.0" \
  --build-number "2402" \
  --idempotency-key "rerun:TR-SV-1:ch-1008:build-2402" \
  --commit "e5f6a7b8" \
  --note "修复导出崩溃后 RC2 全量回归"

# 或对处于 blocked 的父轮次指定 --rerun-mode from_failed（只读继承前置已通过阶段，仅从失败阶段起续跑）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-run-rerun \
  --parent-run-id TR-SV-1 \
  --rerun-mode from_failed \
  --build-number "2402"

# 查询多轮测试与修复单串联谱系（按任意轮次 TR-KEY，或按 --project + --version 查询，确认 release_qualified 与 warnings_summary）
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-run-lineage --test-task-id TR-SV-1
node "<SKILL_DIR>/scripts/ticket-cli.mjs" test-run-lineage --project <PROJECT_ID> --version "2.4.0" --out /tmp/lineage-2.4.0.json
```

---

## 7. 转达真机验收反馈（需 `admin` Token）

仅在人类明确下达结论后执行：

```bash
# 真机实测通过
node "<SKILL_DIR>/scripts/ticket-cli.mjs" feedback --key SV-12 --action verified --note "实测正常"

# 有问题，回炉重做
node "<SKILL_DIR>/scripts/ticket-cli.mjs" feedback --key SV-12 --action reopen --priority P1 --feedback "飞行模式下首次点击仍无声"

# 主流程通过，另提关联 Bug
node "<SKILL_DIR>/scripts/ticket-cli.mjs" feedback --key SV-12 --action file_bug --title "切换词卡偶现闪烁" --priority P2 --feedback "快速滑动时偶现"
```

---

## 8. 错误处理与安全红线

- `MISSING_TOKEN` / 参数缺失或非法枚举（退出码 `2`）：按返回的 `error` 与 `message` 补齐配置或修正参数，**不要编造结果**。
- `NETWORK_ERROR`（退出码 `3`）：明确告知 `agent-pm` 服务当前不可达及目标 URL。
- `400`：参数或跨项目校验失败（如 `INVALID_FAILURE_POLICY`、`INVALID_DEPENDENCY`、`DUPLICATE_KEY`、`PARENT_RUN_REQUIRED`、`SUBMISSION_PROJECT_MISMATCH`、`TEST_EXECUTION_PROJECT_MISMATCH`、`TASK_PROJECT_MISMATCH`、`SOURCE_TEST_MISMATCH`）。
- `403`：角色或项目作用域不足（`FORBIDDEN` 如 `worker` 调用 `knowledge-review`/`test-suite-preview`/`test-execution-resume`，或 `member` 调用知识提案接口，`PROJECT_SCOPE_DENIED` 项目越权）。
- `404`：目标实体不存在（含 `CONTEXT_NOT_FOUND`、`PROPOSAL_NOT_FOUND`、`RUN_NOT_FOUND`、`VARIANT_NOT_FOUND` 等）。
- `409`：状态或防重冲突（如 **`ANDON_ACTIVE`** 止损绳已拉响暂停新领单、**`NO_EFFECTIVE_CHANGE`** 提案内容与当前 active 知识无实质差异、**`SLUG_ALREADY_EXISTS`** 新建 slug 与 active 条目冲突、**`DUPLICATE_PENDING_PROPOSAL`** 其他人已对该 slug 提交待审提案、**`PROJECT_PROPOSAL_LIMIT_EXCEEDED`** 项目待审超 50 条、**`RUN_PROPOSAL_LIMIT_EXCEEDED`** 单 Run 提案超 5 条、**`PROPOSAL_NOT_PENDING`** 提案已非待审态、**`CONFIDENT_DUPLICATE_BLOCKED`** 高置信重复阻断新建单、**`REPRO_GATE_NOT_SATISFIED`** 未达成双次独立复现门禁、`DUPLICATE_TEST_FIX_TASK` 失败执行项已有关联修复单、`EXECUTION_WAITING_FOR_HUMAN` 严禁对人工挂起项执行僵死回收、`EXECUTION_NOT_WAITING_FOR_HUMAN`、`EXECUTION_NOT_RUNNING`、`EXECUTION_NOT_FAILED`、`PARENT_NOT_BLOCKED`、`TEST_SUITE_DISABLED`、`SUBMISSION_ALREADY_IN_REVIEW`）。
- `422`：命中敏感信息扫描（`SECRET_LEAK_DETECTED`）、五级验证/基线对账放行拦截（`VERIFICATION_GATE_BLOCKED`）、不可变来源坐标篡改或非独立复现（`IMMUTABLE_SOURCE_COORDINATES` / `REPRO_ATTEMPT_NOT_INDEPENDENT`）、套件模板/派生错误（`TEST_SUITE_EMPTY` / `TEST_TEMPLATE_INVALID` / `VARIANT_INHERITANCE_CYCLE` / `VARIANT_PARENT_NOT_FOUND` / `UNRESOLVED_TEMPLATE_PARAM` / `INVALID_WHEN_EXPRESSION` / `INVALID_VARIANT_OVERRIDE`）或检查点防漏测门禁（`CHECKPOINT_COVERAGE_INCOMPLETE` / `CHECKPOINT_INVALID_KEY` / `CHECKPOINT_OBSERVED_INSUFFICIENT` / `CHECKPOINT_EVIDENCE_REQUIRED` / `CHECKPOINT_VERDICT_MISMATCH`），按返回 `details` 修正后再重试。

---

## 9. 全局 Skill 同步速查（0-Token CLI）

使用 `skills/agent-pm/scripts/global-skills-sync.mjs` 直接走 HTTP/JSON 增量同步（按 `bundle_sha256` 无变更跳过；`push` 遇远端领先返 `409` 拦截；`pull` 默认保护本地未推送改动；`admin`/`orchestrator` 可写，`member`/`worker` 只读）：

```bash
node "<AGENT_PM_SKILL_DIR>/scripts/global-skills-sync.mjs" status
node "<AGENT_PM_SKILL_DIR>/scripts/global-skills-sync.mjs" push [slug...|--all] -m "<changelog>" [--force]
node "<AGENT_PM_SKILL_DIR>/scripts/global-skills-sync.mjs" pull [slug...|--all] [--tag <TAG>] [--target ./.agents/skills] [--dry-run]
```

- 新机一键冷启动：`curl -fsSL http://<HOST>:3200/api/global-skills/bootstrap.mjs | node - --url http://<HOST>:3200 --token <TOKEN>`（亦支持 `GET /api/global-skills/:slug/download` 下载 `.zip`）。
- 仅查看元数据/正文时可用两跳只读 MCP：`list_global_skills`（无正文）→ `get_global_skill(slug, file_paths?)`。
