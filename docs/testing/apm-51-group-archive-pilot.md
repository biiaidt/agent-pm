# APM-51 `AgentPM工作群` 0-Token 群消息定时增量采集试点接入指南

> **作用域隔离红线（最高优先级）**：
> 本文档与定时挂载模板**严格仅限 `agentpm` / `AgentPM工作群` 试点使用**。
> 严禁将 `卸载任务群`（`uninstaller`）、`SceneVoca任务组`（`scenevoca`）或任何 Bot Home Chat / 定时巡检 / Worker 会话 ID 传入本脚本。

---

## 1. 试点固定参数（Windows 本机已核验）

| 参数 | 试点值 | 说明 |
| :--- | :--- | :--- |
| `-p, --project` | `agentpm` | 必填，显式指定项目 ID |
| `--group-label` | `AgentPM工作群` | 跨席位统一 `thread_key` 与去重作用域 |
| `--group-id`（席位 1） | `bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db` | `agentpm-main` 群座 ID |
| `--group-id`（席位 2） | `bot-group-member-d80bb8fe-c930-4130-b0e8-59aeb901c536` | `agentpm-copilot` 群座 ID |
| `--limit` | `50` | 默认 50，硬夹紧 `1..100` |
| `--cursor-file` | `%USERPROFILE%\.agent-pm\agentpm-group-archive-cursor.json` | 本地滑动窗口游标（最新 1000 条哈希） |
| 凭据解析 | 环境变量 `AGENT_PM_TOKEN` / `.local/agent-pm.json` / 本地 MCP 配置（优先 `agent-pm-worker` 最小权限 Token） | 零硬编码、零日志回显 |

---

## 2. 安全守卫与幂等设计要点

1. **白名单硬拒绝**：每个 `--group-id` 及 Orca 返回的 `result.orcaSessionId` 均强制校验 `/^bot-group-member-[0-9a-f-]+$/i`，遇到 Home Chat、Worker 或巡检会话直接退出码 `2` 并报 `GROUP_ID_NOT_ALLOWED`。
2. **仅 `kind === "chat"` 与去噪**：自动跳过 `{ kind: "tool" }`，轻量化裁剪群引用包装（`You are responding in the shared group ... Room history below ...`）与尾部 `[Agent mail...]` 注脚，绝不丢弃真实发言。
3. **跨席位稳定去重**：对 `role === "user"` 按 `(project_id, group_label, "user", normalized_text, occurrence)` 计算确定性 `external_msg_id`（`orca-grp-<28-hex>`），双席位看到同一条老板发言仅入库 1 条；同批多条相同短回复（如连续两条 `"收到"`）按出现序号区分不误合并。
4. **本地打码 + 422 单条隔离**：上传前自动打码 `sk-...`、`ghp_...`、`apm_...`、`Bearer ...`、`password=...`、`api_key=...`、`SECRET=...` 等为 `[REDACTED]`；若服务端仍返回 `422`，自动降级为单条隔离跳过（计入 `rejected_422`），绝不阻断同批后续正常消息。

---

## 3. Windows 侧定时 0-Token 挂载方式（二选一）

### 方式 A：接入现有 `agentpm` 项目 `precheck.ps1`（推荐，每 3~5 分钟随预检静默执行）

在 `agentpm` 项目专用的 `precheck.ps1`（切勿放入跨项目或 `uninstaller`/`scenevoca` 预检脚本）中追加：

```powershell
# APM-51: 0-Token incremental archive for AgentPM工作群 (zero LLM tokens)
powershell -NoProfile -ExecutionPolicy Bypass -File "<REPO_ROOT>\scripts\templates\agentpm-group-archive.ps1" `
  -RepoRoot "<REPO_ROOT>" `
  -Json | Out-Null
```

### 方式 B：Windows 计划任务（每 3 分钟静默运行，零弹窗、零模型 Token）

```powershell
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument @(
  "-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass",
  "-File", "<REPO_ROOT>\scripts\templates\agentpm-group-archive.ps1",
  "-RepoRoot", "<REPO_ROOT>",
  "-Json"
) -WorkingDirectory "<REPO_ROOT>"

$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes 3) `
  -RepetitionDuration (New-TimeSpan -Days 3650)

Register-ScheduledTask -TaskName "AgentPM-GroupArchive-Pilot" `
  -Action $action -Trigger $trigger `
  -Description "APM-51 0-Token incremental archive for AgentPM工作群 only" `
  -Force
```

> **停用 / 回滚**：`Unregister-ScheduledTask -TaskName "AgentPM-GroupArchive-Pilot" -Confirm:$false`（或注释 `precheck.ps1` 中对应 1 行），零停机且不影响已入库历史消息。

---

## 4. Windows 协调器 `agentpm-main` 真机验真清单（接力步骤）

> 因真实 `AgentPM工作群` Orca 会话位于 Windows 宿主机（`DESKTOP-CYULC1`），Mac 隔离 Worker 已完成脚本、单测与隔离 `:3299` E2E 闭环；合入后请由 Windows 侧按以下 4 步实跑并留存证据再进入盲审：

1. **干跑预览（零落库、零写游标）**：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File ".\scripts\templates\agentpm-group-archive.ps1" -DryRun -Json
   ```
   确认 `ok: true`、`dry_run: true`、`fetched > 0`、`would_ingest >= 1`。
2. **第 1 轮真实写入（目标测试/生产前按协调器规定端口执行）**：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File ".\scripts\templates\agentpm-group-archive.ps1" -Json
   ```
   确认 `ok: true`、`ingested >= 1`、`failed: 0`；在 Web `/conversations`（项目 `agentpm`）核验老板在 `AgentPM工作群` 的真实发言（含未 `@` 任意 Bot 或 `@` 另一席位的消息）已出现在原始时间线。
3. **第 2 轮重复运行幂等验真**：
   立刻再运行同一命令，确认 `ingested: 0`、`skipped_seen > 0`、`/conversations` 总消息数严格不变（零重复记录）。
4. **负向守卫验真（拒绝 Home Chat）**：
   ```powershell
   node .\skills\agent-pm\scripts\orca-group-archive.mjs -p agentpm --group-id 1584763b-82b0-4c4a-976c-477b33355c31 --dry-run --json
   ```
   确认返回退出码 `2` 且 `error: "GROUP_ID_NOT_ALLOWED"`。
