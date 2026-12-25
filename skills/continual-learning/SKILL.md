---
name: continual-learning
description: >-
  Cross-project incremental long-term memory maintenance engine with 0-Token
  throttling, mtime source indexing, controlled <=12-bullet merging
  (agents-memory-updater protocol), APM-20 secret/redaction filtering, strict
  project_id scope isolation, and optional agent-pm upsert_project_context
  candidate generation. Use when maintaining PROJECT_MEMORY.md or AGENTS.md
  learned sections across agentpm, scenevoca, uninstaller, or other repos.
---

# `continual-learning` — 跨项目长期记忆增量自动维护引擎

本技能提供零依赖、跨平台（macOS / Windows / Linux，Node.js `>= 20`）的长期记忆增量自动维护底座，参考 `cursor/plugins/continual-learning` 设计并融合 `agent-pm` 的 **APM-20 脱敏规则** 与 **单项目作用域隔离红线**。

核心脚本：[scripts/continual-learning.mjs](./scripts/continual-learning.mjs)
合并协议：[references/agents-memory-updater.md](./references/agents-memory-updater.md)

---

## 1. 核心机制总览

1. **0-Token 节流状态机（`gate` / `stop-hook`）**：
   - 本地状态文件（默认 `.local/continual-learning-state.json`，**严禁提交到 Git**）追踪：`lastRunAtMs`、`turnsSinceLastRun`、`lastTranscriptMtimeMs`、`lastProcessedId` 及可选 24h `trialMode`。
   - 生产默认门槛：`min_turns >= 10`、`min_minutes >= 120`，且增量索引检测到源日志 `mtime` 推进，三者同时满足才触发；否则 **0-Token 快速退出**（仅更新轮次计数与清理已删索引项）。
   - **24h Trial 模式**：新项目首次接入可用 `trial enable --hours 24`（默认 3 轮 / 15 分钟），到期后**自动回退**至正常 `10 turns / 120 min` 门槛。
2. **增量 `mtime` 索引（`.local/continual-learning-index.json`）**：
   - 仅放行新增、修改时间（`mtimeMs`）变新或体积变化的 `.jsonl` / `.json` / `.md` / `.txt` / `.log` 源文件；
   - 自动清理已被删除的历史源文件记录；
   - 索引键统一规范化为 POSIX 相对路径，兼容 Windows 与 macOS。
3. **受控高信噪比合并器（`maintain` / `merge`）**：
   - 先读目标记忆入口（`PROJECT_MEMORY.md` 或 `AGENTS.md`），完整保留非托管章节；
   - 仅维护 `## Learned User Preferences` 与 `## Learned Workspace Facts` 两大纯列表分区，各自严格 `<= 12` 条；
   - 自动剥离置信度标签与元数据噪音，支持同主题原位更新与语义去重；
   - 无净新增时**不触碰目标文档**，仅刷新本地索引并精确输出 `No high-signal memory updates.`。
4. **安全脱敏与项目作用域隔离护栏**：
   - 内置同步自 `APM-20` 的 8 类密钥正则、`key=value` 凭据拦截、本机隐私路径（`/Users/`、`C:\Users\`、`/workspace/`、`.pnpm/`）拦截、日志刷屏拦截与一次性临时指令过滤；
   - 强制绑定单一 `--project <project_id>`，拦截跨项目污染（如把 `scenevoca`/`SV-*` 或 `uninstaller`/`UNINST-*` 的规则/模型指定写入 `agentpm`）及跨项目全局模型覆盖；
   - 支持 `--dry-run` 零副作用预览与 `--emit-context-candidate` 生成可直接用于 `agent-pm` `upsert_project_context` 的脱敏提案 JSON。

---

## 2. 常用命令速查（`cli-for-agents` 规范）

```bash
# 查看分层帮助与示例
node skills/continual-learning/scripts/continual-learning.mjs --help
node skills/continual-learning/scripts/continual-learning.mjs maintain --help

# 1. Stop-hook / 0-Token 节流检查（记录本轮会话，不达标直接 0-Token 退出）
node skills/continual-learning/scripts/continual-learning.mjs gate \
  --project agentpm \
  --source /tmp/agent-runs \
  --session-id conv-001 \
  --record-turn --json

# 2. 开启 24h Trial 试跑窗口（过期自动回退 10 turns / 120 min）
node skills/continual-learning/scripts/continual-learning.mjs trial enable \
  --project agentpm --hours 24 --json

# 3. 增量维护 --dry-run 预览（不改文档、不改 state/index）
node skills/continual-learning/scripts/continual-learning.mjs maintain \
  --project agentpm \
  --source /tmp/agent-runs \
  --target PROJECT_MEMORY.md \
  --dry-run --json

# 4. 实际执行增量维护并生成 agent-pm Project Context 更新候选
node skills/continual-learning/scripts/continual-learning.mjs maintain \
  --project agentpm \
  --source /tmp/agent-runs \
  --target PROJECT_MEMORY.md \
  --emit-context-candidate --json

# 5. 将 Agent 提炼的结构化候选经由 stdin 受控合并
cat candidates.json | node skills/continual-learning/scripts/continual-learning.mjs merge \
  --project agentpm \
  --target PROJECT_MEMORY.md \
  --json-stdin --json

# 6. 零 Token 只读查看当前状态与条数统计
node skills/continual-learning/scripts/continual-learning.mjs status \
  --project agentpm --target PROJECT_MEMORY.md --json
```

---

## 3. 多项目快速接入指南（`agentpm` / `scenevoca` / `uninstaller`）

1. **禁止跨项目共用 state/index**：每个项目仓库使用独立的本地 `.local/continual-learning-state.json` 与 `.local/continual-learning-index.json`（或独立的 `--state-file` / `--index-file` 路径），且**绝不提交进 Git 仓，绝不主动修改 `.gitignore`**。
2. **首站接入步骤**：
   - 将 `skills/continual-learning/` 安装至目标环境（或直接引用 `agent-pm` 仓库内脚本）；
   - 绑定本项目 `--project <project_id>`（例如 `scenevoca` 或 `uninstaller`）；
   - 先执行 `--dry-run --json` 审查候选更新与拦截清单，确认无误后正式落盘至 `PROJECT_MEMORY.md`（或 `AGENTS.md`）；
   - 如需同步至 `agent-pm` 控制台项目上下文，运行 `context-candidate --project <id> --target PROJECT_MEMORY.md --json` 生成脱敏提案后，由主控调用 `upsert_project_context` 写入。
3. **二次空跑幂等验收**：在源日志未变更的情况下立即重跑相同命令，必须命中 0-Token 快速退出（`triggered: false`）或 `No high-signal memory updates.`，且目标记忆文件 `mtime` 与内容零变更。
