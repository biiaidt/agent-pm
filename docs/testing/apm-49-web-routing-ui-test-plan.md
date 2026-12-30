# APM-49 测试文档与 Test Hub 套件定义：Web「对话留存」独立对话绑定卡片、路由流水与解绑/收口管理

本文档记录 `APM-49`（Web `/conversations` 独立对话绑定卡片、4 态筛选、按需路由流水时间线、换绑/解绑/联动关闭收口、4 角色 RBAC 只读隔离与双端适配）的自动化单测、隔离端口 Playwright 桌面/移动端 E2E 实测矩阵，以及可直接导入 AgentPM Test Hub 的 `agent-pm.test-suites/v1` 套件定义载荷。

## 1. 自动化单测覆盖矩阵

- 自动化测试入口：`packages/server/test/conversations-routing-ui-apm49.test.ts`（同时全量回归 `conversations-ui-apm47.test.ts` 与 `conversation-routing-apm48.test.ts`）
- 全量回归命令（隔离工作树执行，严禁触碰线上 `:3200` 与 `./data`）：
  ```bash
  npm run typecheck && npm run build && npm test
  ```
- 聚焦单测命令：
  ```bash
  npm run test:file -- conversations-routing-ui-apm49.test.ts
  ```

| 验收条款 | 测试维度 | 自动化用例断言要点 |
| --- | --- | --- |
| **AC-1** | 暗色主题 100% 复用 + 4 态徽章 + `<project>-main` 默认 Bot + 一级导航零改动 | 覆盖 `active` / `closed` / `unbound` / `failed` 4 态枚举与暗色徽章样式；`null` 归一化为 `unbound`；空 `target_bot` 回退 `<project>-main`；零浅色背景类名回归；左侧一级导航 6 模块顺序零变化 |
| **AC-2** | 路由动作/场景/状态枚举映射 + 按需拉取与路由保留 | `create_new_chat` (`create_new`) / `send_existing_chat` (`reuse_active`) / `rebuild_new_chat` (`rebuild_closed`) / `skip_light_interaction` / `duplicate_noop` 友好展示；`sent`/`failed`/`skipped`/`dispatched`/`planned` 状态徽章；`listTopics` 不带 `routes`，`getTopic` 选中后才带 `include_routes=true`；局部状态更新保留已加载 `routes` 且严防跨项目串数据 |
| **AC-3** | 4 角色 RBAC + 联动关闭确认 + 表单校验 + 跨项目切换零残留 | `admin`/`orchestrator` 可写、`member`/`worker` 严格隐藏所有绑定写入口；`open`/`ticketed` 切 `resolved`/`parked` 且 `chat_status === 'active'` 时触发联动关闭确认弹窗；换绑表单校验非空 `orca_chat_id` 与默认 `<project>-main`；切换项目立即清空筛选/选中态/弹窗并 `AbortController` 取消在途路由请求 |
| **AC-4** | 防冲刷与零高频轮询门禁 | 静态与运行期校验 `ConversationsView` / `ConversationTopicDetail` / `ConversationModals` 零 `setInterval`；换绑弹窗打开等待 `> 6s` 不被后台刷新冲刷草稿 |
| **AC-5 / AC-6** | 桌面（`1440x900`）+ 移动端（`375x812`）隔离端口 Playwright L3 E2E 与截图门禁 | 隔离端口 `3296` + `/tmp/apm-49-test-data` 双项目造数实测全流程，核验移动端零横向溢出、交互热区 `>= 44px`、零 console error / pageerror，并通过 `upload-artifacts.mjs` 上传全部 `kind=screenshot` 实测截图 |

## 2. 隔离端口 Playwright L3 实测步骤（端口 `3296` + `/tmp/apm-49-test-data`）

> 严禁触碰线上 `:3200` 与仓库 `./data`。测毕必须清理 `:3296` 临时服务与 `/tmp/apm-49-test-data`。

```bash
# 1. 构建并启动隔离测试服务（:3296）
npm run build
PORT=3296 DATA_DIR=/tmp/apm-49-test-data npm run start:isolated -- --port 3296 --data-dir /tmp/apm-49-test-data --clean

# 2. 通过 APM-48 REST API 在两个独立项目中构造覆盖数据：
#    - 项目 A：active / closed / unbound / failed 4 态议题，含 create_new_chat / send_existing_chat / rebuild_new_chat 与 failed(error_message) 多条路由流水，及已转单议题
#    - 项目 B：独立议题与独立绑定（用于验证跨项目切换零残留）
#    - 成员账号（member）与只读 Token（worker）

# 3. 执行 Playwright 桌面 (1440x900) + 移动端 (375x812) E2E 并截屏至 /tmp/apm-49-screenshots/
#    核验点：
#    (a) 列表与详情头 4 态绑定徽章、绑定状态筛选（4 态 + 全部）与 orca_chat_id 一键复制
#    (b) 详情页「独立对话与群聊路由流水」按需展开（create_new / reuse_active / rebuild_closed、纯净 excerpt、状态与失败原因）
#    (c) 手工绑定/换绑弹窗打开等待 > 6s 不被轮询冲刷 + 提交换绑 + 解绑 + 标记关闭 + 切 resolved 联动关闭确认弹窗
#    (d) 切换至项目 B 立即清空无旧项目绑定/流水残留
#    (e) member 与 worker 只读态完全隐藏换绑/解绑/关闭写操作按钮
#    (f) 移动端 375x812 列表与详情零横向溢出，交互按钮热区 >= 44px

# 4. 批量上传全部实测截图（kind=screenshot）
node ~/.gemini/skills/agent-pm/scripts/upload-artifacts.mjs --run-id <RUN_ID> /tmp/apm-49-screenshots
```

## 3. Test Hub 套件定义载荷（`agent-pm.test-suites/v1`）

可直接通过 `POST /api/projects/agentpm/test-suites/import` 或 MCP `import_test_suites` 导入：

```json
{
  "schema_version": "agent-pm.test-suites/v1",
  "suites": [
    {
      "suite_key": "apm-49-web-conversation-routing-ui",
      "name": "APM-49 Web「对话留存」独立对话绑定与路由流水回归套件",
      "description": "验证 Web /conversations 独立对话 4 态绑定卡片、筛选、按需路由流水、换绑/解绑/联动关闭、4 角色 RBAC 只读隔离、防冲刷与双端布局。",
      "enabled": true,
      "stages": [
        {
          "stage_key": "stage-unit-and-build-gate",
          "name": "前端类型检查、构建与单测门禁",
          "mode": "serial",
          "failure_policy": "block_immediately",
          "smoke": true,
          "cases": [
            {
              "case_key": "apm49-web-unit-and-regression",
              "title": "运行 APM-49 前端单测与全量回归",
              "smoke": true,
              "instructions": "在隔离工作树执行 npm run typecheck && npm run build && npm run test:file -- conversations-routing-ui-apm49.test.ts && npm test。",
              "expected_criteria": "全部测试通过，零后端 API/Schema 与左侧一级导航改动。",
              "checkpoints": [
                {
                  "checkpoint_key": "cp-apm49-unit-tests",
                  "title": "APM-49 单测与全量回归通过",
                  "verify_type": "command",
                  "execution_mode": "automated",
                  "required": true,
                  "evidence_required": false,
                  "expected": "conversations-routing-ui-apm49.test.ts 与全量 npm test 退出码 0，0 failures"
                }
              ]
            }
          ]
        },
        {
          "stage_key": "stage-playwright-l3-ui",
          "name": "隔离端口 Playwright 桌面与移动端 L3 实测",
          "mode": "serial",
          "failure_policy": "block_immediately",
          "smoke": true,
          "cases": [
            {
              "case_key": "apm49-desktop-routing-ui-e2e",
              "title": "桌面端 (1440x900) 绑定卡片、4 态筛选、路由流水、生命周期与 RBAC 实测",
              "smoke": true,
              "instructions": "在隔离端口 3296 造数双项目数据，用 Playwright 1440x900 验证 4 态徽章与筛选、orca_chat_id 一键复制、按需路由流水与失败原因、换绑表单等待 >6s 不冲刷、换绑/解绑/关闭及切 resolved 联动关闭确认、跨项目切换无残留、member/worker 隐藏写入口。",
              "expected_criteria": "全部断言通过，零 console error / pageerror，截图全部上传。",
              "checkpoints": [
                {
                  "checkpoint_key": "cp-desktop-badges-filter-routes",
                  "title": "4 态徽章、筛选、复制与按需路由流水展示正常",
                  "verify_type": "ui_state",
                  "execution_mode": "automated",
                  "required": true,
                  "evidence_required": true,
                  "expected": "active/closed/unbound/failed 徽章与筛选生效，路由流水展示 create_new/reuse_active/rebuild_closed 与失败原因"
                },
                {
                  "checkpoint_key": "cp-desktop-lifecycle-and-linked-close",
                  "title": "换绑/解绑/关闭、联动关闭确认与 >6s 防冲刷通过",
                  "verify_type": "ui_state",
                  "execution_mode": "automated",
                  "required": true,
                  "evidence_required": true,
                  "expected": "表单等待 >6s 草稿保留；换绑/解绑/关闭与 resolved 联动关闭确认均落库并刷新 UI"
                },
                {
                  "checkpoint_key": "cp-desktop-rbac-and-isolation",
                  "title": "跨项目零残留与 member/worker 只读隐藏写入口",
                  "verify_type": "ui_state",
                  "execution_mode": "automated",
                  "required": true,
                  "evidence_required": true,
                  "expected": "切项目零旧数据残留；member/worker 账号 DOM 中无换绑/解绑/关闭按钮"
                }
              ]
            },
            {
              "case_key": "apm49-mobile-375-layout-e2e",
              "title": "移动端 (375x812) 零横向溢出与 44px 热区实测",
              "smoke": true,
              "instructions": "在隔离端口 3296 用 Playwright 375x812 验证 /conversations 列表与详情绑定卡片、路由流水、操作按钮零横向溢出且热区 >= 44px。",
              "expected_criteria": "documentElement.scrollWidth <= innerWidth，所有主要交互控件高度 >= 44px，截图上传。",
              "checkpoints": [
                {
                  "checkpoint_key": "cp-mobile-overflow-and-touch-targets",
                  "title": "移动端 375x812 零横向溢出且热区 >= 44px",
                  "verify_type": "ui_geometry",
                  "execution_mode": "automated",
                  "required": true,
                  "evidence_required": true,
                  "expected": "scrollWidth <= 375 且筛选/复制/操作按钮高度 >= 44px"
                }
              ]
            }
          ]
        }
      ]
    }
  ]
}
```
