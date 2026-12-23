# agent-pm

面向 AI 主控与子 Agent 协作的轻量项目管理与控制面（单进程 TypeScript Monorepo），支持内网调试、局域网多机协作与一键容器化公网部署。

## 核心能力

- **多项目与渐进式上下文（Progressive Disclosure）**：主控 AI 通过 `get_project_snapshot` 仅拉取轻量态势（含 `active_runs` / `stale_runs` 轻量任务预览字段与 `pending_submissions_count`）及 `context_index`，按需通过 `get_project_context` 读取模块架构、需求与红线。
- **问题收件箱（Submission）与 AI 分拣审核闭环**：多用户成员可在 Web 端提交问题与截图/日志附件（单文件上限 10MB、文本附件自动敏感扫描），经 7 态审核状态机（`pending_review` / `in_review` / `approved` / `rejected` / `already_resolved` / `duplicate` / `withdrawn`）流转；具备项目 `project_ids` 权限的 AI 分拣 Agent 可通过 MCP / REST / CLI 拉取待审队列、查重拆解、调用 `create_task(source_submission_id)` 建正式单并透传原始提交人，再回写审核结论。
- **原子领单与租约回收**：`claim_task` 使用 SQLite `BEGIN IMMEDIATE` 原子抢占锁 + 并发上限控制 + `lease_expires_at` 租约 TTL；超时任务进入 `stale_runs` 并支持安全回收。
- **强制结构化实测报告**：Worker 提交报告须通过 Zod 强校验（需求逐条对照矩阵、强制声明与需求的实现差异或 `no_diff_confirmed`、编译命令与退出码、L1/L2/L3 分层实测、`diff_summary` 与 `conversation_id`），并自动进行敏感信息扫描（发现泄漏返回 `422`）。
- **三轴防造假审计与完全自动放行**：Orchestrator 提交合理性 / 遗漏 / 真实性（`transcript.jsonl` + 证据）审计结论。审计 `pass` 时任务**自动流转至 `done` 并标为 `human_verification = "pending"`**，进入控制台「待真机试测」队列。
- **真机反馈闭环**：在 Web 控制台一键执行「真机实测通过」、「有问题：回炉重做」或「有问题：提关联 Bug」。
- **内置 MCP Streamable HTTP（`/mcp`，32 个工具）**：无状态 POST-only HTTP 端点，Mac / Windows 多机 Antigravity 通过 URL + Bearer Token 直接接入，服务端强制校验角色（`admin` / `orchestrator` / `worker`）与项目作用域（`project_ids`），支持 Worker 通过 `upload_run_artifact` 直接上传日志与截图证据，并通过 `GET /api/artifacts/:id/content` 流式分页读取大日志。

## 环境要求

- Node.js `>= 24.0.0`（使用 Node 24 原生 `node:sqlite`，无 C++ 编译依赖）

## 快速启动（本机 / 局域网）

```bash
cd <AGENT_PM_REPO_DIR>
npm install
npm run build

# 可选：幂等初始化 SceneVoca 项目及上下文模板（不含任何密钥或个人路径）
npm run seed:scenevoca

# 启动服务（默认监听 0.0.0.0:3200）
npm start
```

首次启动会自动在 `./data/bootstrap-tokens.txt`（权限 `0600`）生成 3 个初始角色 Token：
- `admin`（管理权限）
- `orchestrator`（主控 AI 调度与审计权限）
- `worker`（子 Agent 上报与交卷权限，无权审计或强改 `done`）

Web 控制台默认开发口令为 `agent-pm-dev`（可通过环境变量 `ADMIN_PASSWORD` 覆盖）。

## 环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | 监听地址 |
| `PORT` | `3200` | 监听端口 |
| `DATA_DIR` | `./data` | SQLite 数据库、会话密钥、证据与问题附件目录 |
| `ADMIN_USERNAME` | `admin` | 初始管理员登录用户名 |
| `ADMIN_DISPLAY_NAME` | `管理员` | 初始管理员展示名称 |
| `ADMIN_PASSWORD` | `agent-pm-dev` | 初始管理员登录口令 |
| `COOKIE_SECURE` | `false` | 公网 HTTPS 部署时设为 `true` |
| `TRUST_PROXY` | `true` | 反向代理部署下信任 `X-Forwarded-*` 请求头 |
| `PUBLIC_BASE_URL` | `http://localhost:3200` | 对外展示的基准 URL |

## Antigravity MCP 接入示例（双角色隔离推荐）

将 `<HOST>` 替换为本机局域网 IP 或公网域名，分别为 `agent-pm-orchestrator`（主控专用）和 `agent-pm-worker`（子 Agent 专用）填入在「接入与 Token」页签发的对应角色 Token：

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

> 服务端 `/mcp` 为无状态仅 POST 的 Streamable HTTP 端点（`GET` / `DELETE` 返回 `405 Allow: POST`），共提供 32 个 MCP 工具（含 Run 证据上传 `upload_run_artifact`、问题收件箱 `list_submissions` / `get_submission_detail` / `review_submission` 及 Test Hub 工具集）。完整 REST / MCP 参考、7 态审核状态机与 AI 分拣协同流程详见 [skills/agent-pm/references/api-and-mcp.md](./skills/agent-pm/references/api-and-mcp.md)。

## 内置 Skills 与 30 秒长期循环

仓库 `skills/` 目录提供三套可直接跨机复用的 Skill：
- `agent-pm`：`agent-pm` 控制面完整协同协议（双角色 MCP/REST 连接解析、渐进式上下文、问题收件箱 AI 分拣流程、Worker 自编译自测与差异报告模板、无代码审查三轴审计规范）。
- `agent-pm-loop`：基于 `schedule(DurationSeconds=30, TimerCondition="any")` 自续期定时器的 30 秒长期自治巡检与调度循环（子 Agent 完工零延迟唤醒、落盘 `scratch/loop-state.json` 抗 `/compact`、静默心跳保洁）。
- `agent-pm-ticket`：面向 **Hermes / 飞书机器人 / 外部提单与 AI 分拣 Agent** 的轻量技能（自带零依赖 Node CLI `scripts/ticket-cli.mjs`，支持建单并透传 `source_submission_id` / `reporter_name`、查态势与 `pending_submissions_count`、问题收件箱查询/附件读取/审核回写，以及转达真机反馈；不执行代码、不抢单、不审计）。

在另一台机器（Mac / Windows）安装到全局技能目录：

```bash
# Antigravity
cp -R skills/agent-pm skills/agent-pm-loop skills/agent-pm-ticket ~/.gemini/config/skills/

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

> 仅需「提单 + 查进度」使用 `orchestrator` 角色 Token（可限定 `project_ids`）；若还需通过 `feedback` 子命令转达真机验收结论，使用 `admin` 角色 Token。

在新对话中启动 30 秒长期监控循环示例：

> 请加载 `agent-pm` 和 `agent-pm-loop` 两个技能，针对项目 `scenevoca` 启动 30 秒巡检循环：自动读取态势、派发新子 Agent 自编译自测、核对 `transcript.jsonl` 做三轴证据审计（不审业务代码），审计通过自动放行至待真机试测队列；空闲轮次仅输出一行心跳。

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
packages/
  shared/   # Zod Schema、状态机、敏感信息扫描与共享类型
  server/   # Hono REST API、node:sqlite WAL、MCP Streamable HTTP、静态托管
  web/      # React 19 + Vite + Tailwind v4 控制台
```
