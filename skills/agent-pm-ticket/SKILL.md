---
name: agent-pm-ticket
description: >-
  Lightweight cross-agent skill (Hermes, Feishu bots, Antigravity, CLI agents)
  for creating structured tickets in `agent-pm`, querying project/ticket status,
  and relaying real-device verification feedback. Does NOT execute code, claim
  agent runs, or audit reports.
version: 1.0.0
platforms: [macos, windows, linux]
metadata:
  hermes:
    tags: [agent-pm, ticket, issue, project-management, tracking, status]
    category: productivity
prerequisites:
  commands: [node]
---

# `agent-pm-ticket` — 跨 Agent 提单、问题分拣审核与进度查询 Skill

面向 **Hermes（飞书/聊天机器人）、Antigravity、Claude Code、Codex 等外部 Agent 与 AI 分拣 Agent** 的轻量单据入口技能。既支持快速新建结构化 Ticket、查进度、转达真机验收反馈，也支持查询问题收件箱（`submissions`）、查看附件并回写 7 态审核结论（`submission-review`）。

---

## 1. 适用场景与职责边界（红线）

- **允许做的事**：
  1. 在指定项目中创建结构化 Ticket（需求 / 优化 / Bug / 杂项），支持通过 `--source-submission-id` / `--reporter-name` 透传原始提交人；
  2. 查询项目整体队列、待审问题数（`pending_submissions_count`）、运行中 Agent 与单条 Ticket 详情（含实现差异与待真机清单）；
  3. 按 Token 的 `project_ids` 权限查询问题收件箱列表（`submissions`）、单条详情（`submission-get`）、下载附件（`submission-attachment`），并在查重拆解后回写审核结论（`submission-review`）；
  4. 仅在人类明确表态后，转达真机验收反馈（`verified` / `reopen` / `file_bug`）。
- **严格禁止的事**：
  - 严禁调用 `claim_task`、`heartbeat_run`、`submit_run_report`、`submit_audit_verdict`、`recover_stale_run`；
  - 严禁修改业务代码、删除项目/任务或自行伪造验收结论。

---

## 2. 接入与鉴权配置

自带零依赖脚本 `scripts/ticket-cli.mjs`（Node.js `>= 20` 原生 `fetch`，全输出结构化 JSON，位于本 Skill 目录下）。若当前 Agent 已挂载 `agent-pm-orchestrator` MCP，也可直接调 `list_projects`、`get_project_snapshot`、`create_task`、`get_task_detail`、`list_submissions`、`get_submission_detail`、`review_submission`。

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
- 仅需「提单 + 查进度 + 问题收件箱分拣审核」：在 Web 控制台「接入与 Token」单独签发 **`orchestrator`** 角色 Token（如命名 `hermes-ticket-bot` 或 `triage-ai-<project>`，**强烈建议限定目标 `project_ids`**；越权访问其他项目服务端直接返回 `403 PROJECT_SCOPE_DENIED`）；
- 还需代为转达真机反馈（`feedback` 子命令）：服务端限制仅 **`admin`** 角色可调用。
- 注意：`worker` 角色 Token 无权访问问题收件箱列表/详情/附件/审核回写（均返回 `403 FORBIDDEN`）。

---

## 3. 创建 Ticket 标准流程（从自然语言到高质量单）

收到类似“给 SceneVoca 提个 Bug / 加个需求……”的消息时，按 4 步执行：

1. **确定目标项目**：
   ```bash
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" projects
   ```
   匹配用户提到的项目；若未指定，优先使用 `default_project` 或唯一可访问项目；多个项目且无法判断时简短反问确认。
2. **查重（防重复建单）**：
   ```bash
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" list --project <PROJECT_ID> --search "<关键词>"
   ```
   若已存在未关闭（非 `done` / `canceled`）的同类单，先汇报现有单号与状态并确认是否仍要新建。
3. **结构化提炼字段**（不要原封不动丢一句含糊口语）：
   - `--type`：`bug`（缺陷） / `feature`（新需求） / `improvement`（优化） / `chore`（工程杂项）
   - `--priority`：`P0`（紧急/阻断） / `P1`（高） / `P2`（中，默认） / `P3`（低）
   - `--ac`（可多次传入，自动编号 `AC-1`, `AC-2`...）：提炼 1~4 条具体、可验证的验收标准
   - `--repo` / `--cap`（可多次传入）：对照 `projects` 返回的真实仓库列表按需填写，未知则留空不瞎编
   - `--status` 与 `--auto-dispatch`：
     - 需求清晰可直接交给后台 AI 自动处理：默认 `--status ready --auto-dispatch true`；
     - 用户说“先记一下草稿 / 暂别派发”或缺少关键信息：用 `--status draft --auto-dispatch false`。
4. **建单并返回简洁回执**：
   - 常规短文本：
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
   - 若传入 `--source-submission-id`，服务端会自动校验来源问题同属当前项目并继承原始提交人（`reporter_user_id` 与 `reporter_name`）；仅传 `--reporter-name` 可手动标注外部提单人。
   - 长文本/多行 Markdown（避免 Shell 转义问题）：使用 `--json-stdin` 通过标准输入传入完整 JSON。
   - **回复用户的回执格式**（适合飞书/IM 阅读）：
     - `单号`（如 `SV-12`）与所属项目
     - `类型 / 优先级 / 状态`（注明是否已开启自动派发）
     - `验收条款` 简表
     - 控制台地址（返回 JSON 中的 `url`）

---

## 4. 查询进度标准流程

### A. 查项目整体态势
```bash
node "<SKILL_DIR>/scripts/ticket-cli.mjs" status --project <PROJECT_ID>
```
按以下顺序简洁汇报（无内容的分组可一行带过）：
1. **运行中 Agent**（`active_runs`：单号、任务标题/优先级、Agent 名、主机、当前阶段、剩余租约；若有 `stale_runs` 特别标出告警）
2. **待审问题收件箱**（`pending_submissions_count`：大于 `0` 时提醒执行分拣审核）
3. **待真机试测**（`awaiting_device_test`：AI 已审计通过并自动放行，等人类真机验收）
4. **待审核**（`pending_audit`） / **待派发**（`dispatchable`）
5. **阻塞 / 熔断**（`blocked`） / 草稿数（`draft_count`）

### B. 查单条 Ticket 详情
```bash
node "<SKILL_DIR>/scripts/ticket-cli.mjs" get --key <TASK_KEY>
```
重点向用户总结：当前状态、阻塞项、最新一次运行/审计结论、**实现差异（`implementation_diffs`）**；若为 `done` 且 `human_verification = pending`，直接附上 `device_test_checklist`。

---

## 5. 问题收件箱查询与 AI 分拣审核流程（CLI 封装）

面向具有目标项目 `orchestrator`（或 `admin`）Token 的分拣 Agent，标准 5 步闭环如下：

1. **感知待审核问题**：运行 `status --project <PROJECT_ID>` 检查 `pending_submissions_count > 0`。
2. **拉取待审核队列与详情（含附件）**：
   ```bash
   # 查询指定项目 pending_review 列表（默认 status=pending_review；传 --status all 查全部；传 --all-projects 按 Token 作用域跨项目查询）
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" submissions --project <PROJECT_ID> --sort asc --limit 20

   # 查询单条完整详情与 attachments 元信息
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" submission-get --id <SUBMISSION_ID>

   # 按需读取或下载附件（文本日志直接输出 JSON text；图片等二进制建议加 --out）
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" submission-attachment --id <ATTACHMENT_ID> --out /tmp/attachment.png
   ```
3. **占锁防并发重复分析（推荐）+ 查重拆解**：
   ```bash
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" submission-review \
     --id <SUBMISSION_ID> \
     --status in_review \
     --reviewer-name "triage-agent"
   ```
   若服务端返回 `409 SUBMISSION_ALREADY_IN_REVIEW`，说明已有其他 Agent 在处理，直接跳过。随后调用 `list --project <PROJECT_ID> --search "<关键词>"` 查重并提炼验收条款。
4. **建正式 Ticket 并透传原始提交人**：
   ```bash
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" create \
     --project <PROJECT_ID> \
     --type bug --priority P1 \
     --title "修复播放页切后台黑屏问题" \
     --desc "复现路径与修复范围……" \
     --ac "切后台 5 秒返回后画面恢复正常" \
     --source-submission-id <SUBMISSION_ID>
   ```
5. **回写审核结论**（支持 6 个可审核态：`pending_review` / `in_review` / `approved` / `rejected` / `already_resolved` / `duplicate`；`withdrawn` 仅提交人可触发且不可再审）：
   ```bash
   # 采纳并关联一个或多个正式单号
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" submission-review \
     --id <SUBMISSION_ID> --status approved \
     --linked-task <TASK_KEY> \
     --note "已拆解为正式任务并排入研发队列" \
     --reviewer-name "triage-agent"

   # 驳回（--note 必填，空值直接拒收）
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" submission-review \
     --id <SUBMISSION_ID> --status rejected \
     --note "缺少复现步骤与报错日志，请补充后重新提交" \
     --reviewer-name "triage-agent"

   # 重复问题（关联已有单号或已有问题 ID）
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" submission-review \
     --id <SUBMISSION_ID> --status duplicate \
     --duplicate-of-task <EXISTING_TASK_KEY> \
     --note "与既有正式单重复"

   # 已解决
   node "<SKILL_DIR>/scripts/ticket-cli.mjs" submission-review \
     --id <SUBMISSION_ID> --status already_resolved \
     --linked-task <EXISTING_TASK_KEY> \
     --note "已在最新构建中修复"
   ```

---

## 6. 转达真机验收反馈（需 `admin` Token）

仅在人类明确下达结论后执行：

- **真机实测通过**：
  ```bash
  node "<SKILL_DIR>/scripts/ticket-cli.mjs" feedback --key SV-12 --action verified --note "iPhone 16 实测正常"
  ```
- **有问题，回炉重做**：
  ```bash
  node "<SKILL_DIR>/scripts/ticket-cli.mjs" feedback --key SV-12 --action reopen --priority P1 --feedback "飞行模式下首次点击仍无声"
  ```
- **主流程通过，另提关联 Bug**：
  ```bash
  node "<SKILL_DIR>/scripts/ticket-cli.mjs" feedback --key SV-12 --action file_bug --title "切换词卡偶现闪烁" --priority P2 --feedback "快速滑动时偶现"
  ```

---

## 7. 错误处理与安全红线

- 若脚本返回 `MISSING_TOKEN`（退出码 `2`）：提示用户配置环境变量或 `~/.agent-pm/ticket.json`，**不要编造结果**。
- 若返回 `NETWORK_ERROR`（退出码 `3`）：明确告知 `agent-pm` 服务当前不可达及目标 URL。
- 若返回 `400`：参数校验失败（如 `submission-review --status rejected` 缺少 `--note`，或 `create --source-submission-id` 跨项目不匹配 `SUBMISSION_PROJECT_MISMATCH`）。
- 若返回 `403`：说明当前 Token 角色或 `project_ids` 权限不足（`worker` 禁止访问收件箱、`feedback` 需要 `admin` 角色、越权项目返回 `PROJECT_SCOPE_DENIED`）。
- 若返回 `409`：状态冲突（如 `SUBMISSION_ALREADY_IN_REVIEW` 并发占锁冲突、`SUBMISSION_WITHDRAWN` 已撤回不可审）。
- 若返回 `422`：命中敏感信息扫描（`SECRET_LEAK_DETECTED`），先脱敏剔除密钥/Token/密码 URI/含本机用户名的路径后再重试。
