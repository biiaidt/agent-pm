---
name: continual-learning
description: >-
  Cross-project incremental long-term memory maintenance engine with 0-Token
  throttling, mtime source indexing, controlled <=12-bullet merging
  (agents-memory-updater protocol), APM-20 secret/redaction filtering, strict
  project_id scope isolation, and one-way drift-free bridge to AgentPM
  propose_knowledge_entry (repo-scoped slug & --emit-knowledge-proposals). Use
  when maintaining PROJECT_MEMORY.md or AGENTS.md learned sections across
  agentpm, scenevoca, uninstaller, or other repos.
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
   - 支持 `--dry-run` 零副作用预览，以及与 AgentPM 知识库底座（APM-25）的**单向防漂移桥接**。
5. **Git `PROJECT_MEMORY.md` vs AgentPM 知识库（L0-L3 SSOT）职责边界与单向防漂移桥接（APM-27）**：
   - **Git `PROJECT_MEMORY.md`**（单仓局部记忆）：严格限于当前单仓库的稳定习惯与环境事实（`<= 12` 条用户偏好 + `<= 12` 条仓库事实），随代码库演进，由本地 `continual-learning.mjs` 增量维护；
   - **AgentPM 知识库**（跨仓 L0-L3 SSOT）：项目级红线、多仓拓扑、跨仓踩坑/决策/手册与版本修订历史，由 AgentPM `knowledge_proposals` 隔离审核流治理；
   - **严格单向桥接，绝不反向回写**：
     - 仅当本次合并确有净变更（**`mergeResult.changed === true`**）时，才生成对齐 `propose_knowledge_entry` 的提案负载（无净新增时零输出，避免触发 `409 NO_EFFECTIVE_CHANGE` 或噪音刷屏）；
     - 仓库级汇总提案采用按仓隔离 slug **`continual-learning-memory-<repo>`**（通过 `--repo <name>` 指定或自动推导），彻底消除同一项目多仓库（如 `word-atlas` vs `scenevoca-ios`）互相覆盖隐患；
     - 启用 **`--emit-knowledge-proposals`** 时，仅将本次净新增/更新的条目提炼为原子 **L2 候选**（默认上限 `<= 5` 条对齐单 Run 配额，严格符合 `propose_knowledge_entry` Schema 与 `applies_to.repos: [<repo>]`），供 Worker / Orchestrator 提交待审；
     - **严禁双向回写**：本工具绝不从 AgentPM 知识库反向拉取并写回 Git `PROJECT_MEMORY.md`，防止多仓 SSOT 倒灌撑爆单仓 `<= 12+12` 预算。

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

# 4. 实际执行增量维护并在有净变更时单向输出对齐 propose_knowledge_entry 的按仓隔离提案 / 原子 L2 候选
node skills/continual-learning/scripts/continual-learning.mjs maintain \
  --project agentpm \
  --repo agent-pm \
  --source /tmp/agent-runs \
  --target PROJECT_MEMORY.md \
  --emit-knowledge-proposals \
  --json

# 兼容旧版：仅在 changed === true 时同时输出按仓隔离 contextCandidate 与 knowledgeProposal（target_slug=continual-learning-memory-<repo>）
node skills/continual-learning/scripts/continual-learning.mjs maintain \
  --project agentpm \
  --repo agent-pm \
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
   - 如需将单仓净新增知识单向上报至 `agent-pm` 知识库提案队列，在 `maintain` / `merge` 加上 `--repo <repo-name> --emit-knowledge-proposals`（仅在 `changed === true` 时产出对齐 `propose_knowledge_entry` 的原子 L2 提案），或运行 `context-candidate --project <id> --repo <repo-name> --format proposal --target PROJECT_MEMORY.md --json` 生成按仓隔离 slug（`continual-learning-memory-<repo>`）提案后提交 `propose_knowledge_entry` 审核入库；严禁将 AgentPM 跨仓知识反向回写进 `PROJECT_MEMORY.md`。
3. **二次空跑幂等验收**：在源日志未变更的情况下立即重跑相同命令，必须命中 0-Token 快速退出（`triggered: false`）或 `No high-signal memory updates.`，且目标记忆文件 `mtime` 与内容零变更。
