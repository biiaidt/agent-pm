# APM-54 服务端盲审反作弊硬门禁测试计划

## 1. 测试目标与闭环

验证 `agent-pm` 服务端在 `submit_run_report` → `get_run_audit_gate` → `submit_audit_verdict(decision="pass")` 完整链路中的三项反作弊硬门禁：

1. **盲审真实取证与读图强校验（AC-1）**：
   - 禁止空 `auditor_conversation_id`（`422 AUDITOR_CONVERSATION_ID_REQUIRED`）；
   - 禁止同会话自审（归一化后 `auditor_conversation_id === run.conversation_id` → `422 SELF_AUDIT_FORBIDDEN`）；
   - 禁止路径穿越字符（`../../etc/passwd` 等 → `422 INVALID_AUDITOR_CONVERSATION_ID`）；
   - 本机可解析 `transcript.jsonl`（Antigravity / Orca / Codex，流式只读防 OOM）时以真实计数为准绝不豁免：0 次真实查证工具（排除 `send_message`/`submit_audit_verdict`/`orca orchestration send`）→ `422 AUDITOR_ZERO_TOOL_CALLS`；UI/含截图 Run 0 次真实读图 → `422 AUDITOR_NO_IMAGE_INSPECTION`；
   - 跨机无法直读本机日志时校验 `auditor_evidence_summary`（0 工具 / 0 读图照样 `422`，默认严格模式缺日志且无摘要返 `422 AUDITOR_TRANSCRIPT_UNVERIFIED`）。
2. **桌面/客户端假浏览器截图宿主硬拦截（AC-2）**：
   - 项目级 `audit_policy`（`require_native_host_screenshots`、`allowed_web_repos`、`allowed_web_paths`）持久化与增量兼容；
   - 桌面 UI 任务宣称 `live-ui-verified` 时命中 `Chrome Headless` / `Vite preview` / `Playwright mock` / `SSR HTML mock` / `mock-browser` 且无真实桌面宿主实证 → `422 FAKE_HOST_SCREENSHOT_DETECTED`；
   - 真实桌面宿主实测（启动真实 `.exe`/Sciter/VM 窗口 + 实机截屏）→ `200` 放行；
   - 合法独立 Web 仓（`web_pay_page`、`web_home_page`、`RuoYi-Vue`、`word-atlas` web、`agent-pm` Web 控制台）使用 Playwright/Chrome Headless/Vite preview → `200` 放行零误杀。
3. **修改影响范围实测校验与门禁透出（AC-3）**：
   - `submit_run_report.impact_scope_coverage` 拦截 `failed` 用例、纯 `mock_only` 单点验证及未关闭高风险/未覆盖风险（`422 IMPACT_SCOPE_COVERAGE_FAILED`），同时允许诚实上报 `verifier-failed`/`verifier-blocked`；
   - `get_run_audit_gate`（REST & MCP，支持可选 `auditor_conversation_id` 参数）透出 `auditor_verification`、`host_screenshot_check`、`impact_scope_coverage` 与 `verification_gate`。
4. **向后兼容与 RBAC 边界（AC-4）**：
   - `agent-pm-worker` 仍严格禁止 `submit_audit_verdict` 与修改项目 `audit_policy`（`403 FORBIDDEN`）；
   - 既有 `409 RUN_NOT_SUBMITTED` 与 65 个 MCP 工具清单零回归。

## 2. 自动化测试矩阵

| 层级 | 命令 | 覆盖范围 |
| --- | --- | --- |
| L1 单元 + 集成 | `npm run test:file -- audit-anti-cheat-apm54.test.ts` | 路径穿越拒止、AGY/Codex/5000行流式解析、0-Tool 422、自审 422、UI 0 读图 422、跨机 summary 校验、假宿主 422、4 个独立 Web 仓放行、影响范围 422/200、真盲审真宿主 200、RBAC 403、409 兼容与 Test Hub 套件 JSON 导入校验 |
| L1/L2 全量回归 | `npm run typecheck && npm run build && npm test` | `@agent-pm/shared` + `@agent-pm/server` + `@agent-pm/web` 类型检查、编译与全量测试 |
| L2 隔离实测 | `PORT=3301 DATA_DIR=/tmp/apm-54-test-data AGENT_PM_TRANSCRIPT_DIRS=/tmp/apm-54-transcripts` | 真实独立进程启动 + HTTP/MCP 端到端构造临时 `transcript.jsonl` 实测 `422` 拦截与 `200` 放行，测毕清理进程与临时目录 |

## 3. 安全红线

- 严禁触碰线上 `:3200` 服务与生产 `./data` SQLite；
- 严禁在测试或配置中硬编码个人用户名绝对路径或真实 Token。
