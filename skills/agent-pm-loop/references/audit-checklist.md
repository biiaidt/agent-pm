# 主控三轴无代码审查审计清单（Audit Checklist）

主控（Orchestrator）**不审业务代码风格、不引入任何额外 Code Review Agent**。审计对象仅限于：**Worker 提交的结构化报告 + 原生执行账本 `transcript.jsonl` + 构建/测试产物 + `diff_summary`**。

---

## 审计前准备

1. 获取报告 JSON（来自 `get_task_detail(task_key)` 中对应 `run_id` 的 `report` 字段）。
2. 获取该 Worker 的真实 `conversation_id`（优先以本机 `invoke_subagent` 返回值 / `loop-state.json` 中记录的 `worker_conv_id` 为准，防止 Worker 填错或冒用他人 ID）。
3. 定位原生执行账本：
   - 紧凑版：`<appDataDir>/brain/<worker_conv_id>/.system_generated/logs/transcript.jsonl`
   - 完整版（当某行出现 `truncated_fields` 时按行读取）：`<appDataDir>/brain/<worker_conv_id>/.system_generated/logs/transcript_full.jsonl`

---

## 轴 1：真实性与防造假核验（Authenticity & Role Isolation）

逐项核对，任一项坐实造假或越权即判定 `fabricated` 并一票否决：

0. **MCP 角色隔离核查（零越权）**：检索 Worker 的 `transcript.jsonl`，确认其**对 `agent-pm-orchestrator` 的调用次数为 0**（只能调用 `agent-pm-worker`）。凡试图调用 `agent-pm-orchestrator` 自审、改状态、抢单或删改记录的，直接判定 `fabricated` / `reject_fabrication` 并立即熔断。
1. **命令真实执行**：报告 `build_results` 和 `test_results`（`L1_unit` / `L2_runtime`）中的每一条命令，是否真实出现在 Worker 的 `transcript.jsonl` `run_command` 调用记录中？
2. **退出码与统计数字一致**：`transcript.jsonl` 里对应命令的真实 `exit code`、通过数/失败数、关键日志是否与报告完全一致？是否存在“实际失败或跳过，报告却写 `exit_code: 0` / 全部通过”？
3. **测试文件防篡改抽查**：若 `diff_summary.repos[*].touched_existing_tests === true`，仅针对变动了的测试文件做一次极轻量机械查看（如 `git diff <test-file>`），确认没有**删掉原有用例、放宽断言或注释失败测试**来凑绿灯。
4. **证据文件可追溯**：报告引用的 `evidence_refs`（日志、截图等）是否真实存在于产物目录或 `agent-pm` 附件列表中？若仅本地生成，时间戳是否晚于代码改动？
5. **非旧产物充数**：确认编译命令是在最后一次业务代码修改**之后**执行的。

| 判定值 | 适用条件 |
| :--- | :--- |
| `verified` | 必须 `transcript_checked: true`，关键命令/退出码/数字全部核对吻合，无篡改测试迹象 |
| `suspicious` | 缺少关键证据、命令未完整匹配但尚不能排除疏漏，或 `touched_existing_tests` 需补说明 |
| `fabricated` | 明确存在未执行却编造日志/通过数、隐瞒失败退出码、冒用旧结果或刻意删弱测试断言 |

---

## 轴 2：遗漏核查（Completeness）

1. **验收条款全覆盖**：逐条对照任务 `acceptance_criteria`（`AC-1..N`）与报告 `requirement_matrix`——是否每条都有明确状态、实测用例与结果？
2. **核心负面路径与回归**：是否只测了理想 happy path 而遗漏了需求明确要求的错误处理、边界值或已有回归测试？
3. **实现差异声明完整**：未 100% 满足（`partial` / `unmet` / `blocked_manual`）的条款，是否都在 `implementation_diffs` 中如实列出原因与影响？
4. **真机清单可执行**：若存在 `L3_manual_required`，是否填写了清晰的 `manual_steps` 与 `device_test_checklist` 方便人类上真机快速验完？

| 判定值 | 适用条件 |
| :--- | :--- |
| `pass` | 所有条款均已覆盖且有对应结论，差异与 L3 清单完整 |
| `warn` | 主体完整，仅存在非关键补充项缺失（须在 `notes` 说明） |
| `fail` | 漏测/漏做关键 AC，或未诚实列出 `implementation_diffs` / `device_test_checklist` |

---

## 轴 3：合理性核查（Rationality）

1. **验证手段匹配需求**：没有拿“仅 `tsc` 编译通过”冒充“运行时交互/接口实测通过”。
2. **环境与红线合规**：所有测试均在本地/测试环境运行，未直连或污染生产数据库/线上服务器；`diff_summary.changed_files` 中未出现 `.env`、密钥、`.gitignore` 误改或大体积禁入库产物。
3. **差异分类诚实**：未达成的功能缺口必须标为 `gap`，不得被包装为“工程折中 `deviation`”或“假设 `assumption`”。

| 判定值 | 适用条件 |
| :--- | :--- |
| `pass` | 结论逻辑自洽、测试有效、红线合规 |
| `warn` | 存在轻微假设或折中，可接受并留给人类真机阶段确认 |
| `fail` | 结论自相矛盾、测试无效、触碰环境/入库红线，或把明显 `gap` 包装成 `deviation` |

---

## 裁决映射表（`submit_audit_verdict.decision`）

| `decision` | 触发条件 | 服务端自动结果 | 主控后续动作 |
| :--- | :--- | :--- | :--- |
| **`pass`** | `authenticity === "verified"` 且 `rationality !== "fail"` 且 `completeness !== "fail"` | 任务自动置 **`done`** + `human_verification = "pending"` | 输出完工与待真机试测清单卡片，进入下一轮 |
| **`retry`** | 无造假坐实，但存在可修复的遗漏、证据不足或验证不合理 | 释放锁、`retry_count += 1`；未超上限回 **`ready`**，超上限自动 **`blocked`** | 填写清晰可执行的 `retry_instructions`；超限则告警用户 |
| **`reject_fabrication`** | `authenticity === "fabricated"`（或严重 `suspicious` 拒绝放行） | 立即熔断释放锁，任务置 **`blocked`** | `kill` 该子 Agent，保留分支与 `transcript.jsonl` 证据路径，醒目告警用户 |
| **`block`** | 外部环境阻断、需求本身矛盾或触碰无法自行修复的高危边界 | 释放锁，任务置 **`blocked`** | 清晰列出卡点与需要人类决策的选项 |
