# `agents-memory-updater` — 受控长期记忆合并协议

本协议参考 Cursor `continual-learning` 插件中的 `agents-memory-updater.md`，并叠加 **APM-20 脱敏护栏** 与 **跨项目作用域隔离红线**，供所有接入项目（`agentpm`、`scenevoca`、`uninstaller` 等）复用。

## 1. 目标与输入

- **先读后写**：在提取任何更新前，必须先读取目标项目的长期记忆入口文件（`PROJECT_MEMORY.md`，或 `AGENTS.md` 中的约定分区）。
- **只看增量**：只消费增量索引筛选出的新增或 `mtime` 变新的 transcript / `agent-pm` Run 记录，绝不反复全量扫描历史日志。

## 2. 严格输出结构（两大纯列表分区 + 硬顶 `<= 12` 条）

仅允许维护以下两个二级标题分区，且每个分区严格只包含纯无序列表项（`- <单行精炼事实>`），**各自硬顶 `<= 12` 条**：

```markdown
## Learned User Preferences
- <单条可复用的稳定偏好>

## Learned Workspace Facts
- <单条已验证的稳定仓库/环境事实>
```

### 禁止写入内容（硬性禁止）
1. **禁止置信度标签或元数据块**：严禁出现 `[high]`、`Confidence: 0.9`、`[高置信]`、`Source:`、`Evidence:`、`Updated:`、`Run ID:`、`<!-- ... -->` 等元数据噪音。
2. **禁止过程啰嗦与堆栈**：严禁写调试过程、排错日记、大段日志刷屏、多行代码块或超长句子（单条 `<= 240` 字符）。
3. **禁止一次性临时指令**：严禁记录 `本次临时`、`这一次先`、`just this once`、`temporarily`、`TODO:`、`FIXME:` 等非稳定内容。
4. **禁止密钥、Token 与本机隐私路径（APM-20 对齐）**：
   - 严禁出现 `apm_*`、`sk-*`、`ghp_*`、`lin_api_*`、`LTAI*`、`AKIA*`、私钥头、含密码数据库连接串或任何 `token=`/`password=`/`api_key=` 凭据；
   - 严禁出现 `/Users/<name>/...`、`/home/<name>/...`、`C:\Users\<name>\...`、`/workspace/...` 或 `.pnpm/...` 本机绝对路径（统一使用相对路径或 `~/`）。
5. **禁止跨项目污染**：
   - 单次维护严格绑定单一 `project_id`；
   - 严禁将其他项目（如 `scenevoca`/`SV-*`、`uninstaller`/`UNINST-*`）的规则、工作群约定或模型指定写入当前项目；
   - 严禁写入“所有项目统一使用某模型”之类的跨项目全局覆盖规则。

## 3. 合并、去重与无变更幂等契约

1. **同类原位更新**：当新信息修正或细化已有主题（如端口约定变更、命令参数更新或同 `topic:` 前缀）时，**原位替换**旧条目，不得追加重复项。
2. **语义去重**：与已有条目含义等价、无净新增信息量时直接跳过。
3. **硬顶淘汰**：新增导致单区超过 12 条时，仅保留最高信噪比的 12 条（自动淘汰最旧冗余项），始终保证 `<= 12` 条。
4. **无净新增精确响应**：若分析增量后没有任何值得新增或更新的高信噪比记忆：
   - **绝对不修改目标文档**（保留原字节与 `mtime`）；
   - 仅刷新本地 `.local/continual-learning-index.json` 与 `.local/continual-learning-state.json`；
   - 精确返回固定文本：

```text
No high-signal memory updates.
```

## 4. 与 AgentPM 知识库（L0-L3 SSOT）的单向边界

- **职责分离**：Git `PROJECT_MEMORY.md` 仅承载单仓库的高频习惯与环境事实（硬顶 `<= 12 + 12`）；跨仓红线、架构拓扑、跨仓踩坑/决策与修订历史由 AgentPM 知识库（L0-L3 SSOT）承载。
- **单向防漂移**：仅当本次合并存在净变更（`changed === true`）时，通过 `--repo <repo> --emit-knowledge-proposals` 单向产出对齐 `propose_knowledge_entry` 的原子 L2 候选（或按仓隔离汇总 `continual-learning-memory-<repo>`）进入待审队列；**严禁反向把 AgentPM 知识库拉回写入 Git `PROJECT_MEMORY.md`**。

## 5. 推荐调用方式（通过 CLI 强制落地护栏）

将提炼后的结构化 JSON 候选交由 `continual-learning.mjs` 执行受控合并（先 `--dry-run` 预览，再落盘）：

```bash
node skills/continual-learning/scripts/continual-learning.mjs merge \
  --project agentpm \
  --repo agent-pm \
  --target PROJECT_MEMORY.md \
  --candidates-file .local/candidates.json \
  --emit-knowledge-proposals \
  --dry-run --json
```
