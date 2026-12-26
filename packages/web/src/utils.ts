import type {
  ArtifactKind,
  ContextCategory,
  DedupeClassification,
  DedupeRecommendedAction,
  FailureHandoffTrigger,
  FailureMode,
  HumanActionType,
  HumanStage,
  HumanVerification,
  HumanWebhookDeliveryStatus,
  MeasurementCheckOutcome,
  RedactionReason,
  ReproGateState,
  Role,
  RunStatus,
  SubmissionCategory,
  SubmissionStatus,
  TaskStatus,
  TaskType,
  TestArtifactKind,
  TestCheckpointExecutionMode,
  TestCheckpointResultStatus,
  TestCheckpointVerifyType,
  TestDerivationSource,
  TestExecutionStatus,
  TestFailurePolicy,
  TestRerunMode,
  TestRunStatus,
  TestStageMode,
  TestVariantScope,
  TriageCategory,
  UserRole,
  VerificationTier,
} from '@agent-pm/shared';

export const CAPABILITY_PRESETS = [
  'web',
  'macos',
  'windows',
  'server',
  'ios',
  'android',
] as const;

export const PRIORITY_META: Record<
  number,
  { label: string; text: string; bg: string; border: string }
> = {
  0: {
    label: 'P0',
    text: 'text-red-300',
    bg: 'bg-red-500/15',
    border: 'border-red-500/35',
  },
  1: {
    label: 'P1',
    text: 'text-amber-300',
    bg: 'bg-amber-500/15',
    border: 'border-amber-500/35',
  },
  2: {
    label: 'P2',
    text: 'text-sky-300',
    bg: 'bg-sky-500/15',
    border: 'border-sky-500/35',
  },
  3: {
    label: 'P3',
    text: 'text-zinc-300',
    bg: 'bg-zinc-500/15',
    border: 'border-zinc-500/30',
  },
};

export const TASK_TYPE_META: Record<
  TaskType,
  { label: string; text: string; bg: string; border: string }
> = {
  feature: {
    label: '需求',
    text: 'text-violet-300',
    bg: 'bg-violet-500/12',
    border: 'border-violet-500/25',
  },
  improvement: {
    label: '优化',
    text: 'text-sky-300',
    bg: 'bg-sky-500/12',
    border: 'border-sky-500/25',
  },
  bug: {
    label: '缺陷',
    text: 'text-rose-300',
    bg: 'bg-rose-500/12',
    border: 'border-rose-500/25',
  },
  chore: {
    label: '杂项',
    text: 'text-zinc-300',
    bg: 'bg-zinc-500/12',
    border: 'border-zinc-500/25',
  },
};

export const TASK_STATUS_META: Record<
  TaskStatus,
  { label: string; text: string; bg: string; border: string; dot: string }
> = {
  draft: {
    label: '草稿',
    text: 'text-zinc-400',
    bg: 'bg-zinc-500/10',
    border: 'border-zinc-500/25',
    dot: 'bg-zinc-500',
  },
  ready: {
    label: '待派发',
    text: 'text-sky-300',
    bg: 'bg-sky-500/12',
    border: 'border-sky-500/30',
    dot: 'bg-sky-400',
  },
  in_progress: {
    label: '执行中',
    text: 'text-emerald-300',
    bg: 'bg-emerald-500/12',
    border: 'border-emerald-500/30',
    dot: 'bg-emerald-400',
  },
  in_audit: {
    label: '审计中',
    text: 'text-indigo-300',
    bg: 'bg-indigo-500/15',
    border: 'border-indigo-500/35',
    dot: 'bg-indigo-400',
  },
  done: {
    label: '已完成',
    text: 'text-emerald-300',
    bg: 'bg-emerald-500/10',
    border: 'border-emerald-500/25',
    dot: 'bg-emerald-400',
  },
  blocked: {
    label: '阻塞',
    text: 'text-red-300',
    bg: 'bg-red-500/12',
    border: 'border-red-500/30',
    dot: 'bg-red-400',
  },
  canceled: {
    label: '已取消',
    text: 'text-zinc-500',
    bg: 'bg-zinc-500/10',
    border: 'border-zinc-700',
    dot: 'bg-zinc-600',
  },
};

export const RUN_STATUS_META: Record<
  RunStatus,
  { label: string; text: string; bg: string; border: string }
> = {
  claimed: {
    label: '已认领',
    text: 'text-sky-300',
    bg: 'bg-sky-500/12',
    border: 'border-sky-500/30',
  },
  coding: {
    label: '编码中',
    text: 'text-emerald-300',
    bg: 'bg-emerald-500/12',
    border: 'border-emerald-500/30',
  },
  building: {
    label: '构建中',
    text: 'text-cyan-300',
    bg: 'bg-cyan-500/12',
    border: 'border-cyan-500/30',
  },
  testing: {
    label: '测试中',
    text: 'text-teal-300',
    bg: 'bg-teal-500/12',
    border: 'border-teal-500/30',
  },
  submitted: {
    label: '已提交待审',
    text: 'text-indigo-300',
    bg: 'bg-indigo-500/15',
    border: 'border-indigo-500/35',
  },
  audit_passed: {
    label: '审计通过',
    text: 'text-emerald-300',
    bg: 'bg-emerald-500/15',
    border: 'border-emerald-500/35',
  },
  audit_retry: {
    label: '打回重试',
    text: 'text-amber-300',
    bg: 'bg-amber-500/15',
    border: 'border-amber-500/35',
  },
  rejected_fabrication: {
    label: '疑似造假驳回',
    text: 'text-red-300',
    bg: 'bg-red-500/20',
    border: 'border-red-500/45',
  },
  stale: {
    label: '租约超时',
    text: 'text-amber-300',
    bg: 'bg-amber-500/20',
    border: 'border-amber-500/45',
  },
  aborted: {
    label: '已中止',
    text: 'text-zinc-400',
    bg: 'bg-zinc-500/15',
    border: 'border-zinc-600',
  },
};

export const HUMAN_VERIFICATION_META: Record<
  HumanVerification,
  { label: string; text: string; bg: string; border: string }
> = {
  none: {
    label: '-',
    text: 'text-zinc-500',
    bg: 'bg-transparent',
    border: 'border-transparent',
  },
  pending: {
    label: '待真机试测',
    text: 'text-amber-300',
    bg: 'bg-amber-500/15',
    border: 'border-amber-500/35',
  },
  verified: {
    label: '已真机验证',
    text: 'text-emerald-300',
    bg: 'bg-emerald-500/12',
    border: 'border-emerald-500/30',
  },
  issue_reported: {
    label: '已报问题',
    text: 'text-rose-300',
    bg: 'bg-rose-500/15',
    border: 'border-rose-500/35',
  },
};

export const CONTEXT_CATEGORY_LABELS: Record<ContextCategory, string> = {
  architecture: '架构设计',
  requirements: '需求规范',
  repo_map: '仓库地图',
  testing: '测试规范',
  redlines: '红线约束',
  other: '其他',
};

export const ARTIFACT_KIND_LABELS: Record<ArtifactKind, string> = {
  build_log: '构建日志',
  test_log: '测试日志',
  screenshot: '截图',
  diff_stat: '变更统计',
  transcript_excerpt: '对话摘录',
  other: '其他',
};

export const ROLE_LABELS: Record<Role, string> = {
  admin: '管理员 (admin)',
  orchestrator: '编排/审计 (orchestrator)',
  worker: '执行器 (worker)',
};

export const USER_ROLE_LABELS: Record<UserRole, string> = {
  admin: '管理员 (admin)',
  member: '普通成员 (member)',
};

export const SUBMISSION_CATEGORY_META: Record<
  SubmissionCategory,
  { label: string; text: string; bg: string; border: string }
> = {
  bug: {
    label: 'Bug',
    text: 'text-rose-300',
    bg: 'bg-rose-500/12',
    border: 'border-rose-500/30',
  },
  feature: {
    label: '需求',
    text: 'text-violet-300',
    bg: 'bg-violet-500/12',
    border: 'border-violet-500/30',
  },
  improvement: {
    label: '优化',
    text: 'text-sky-300',
    bg: 'bg-sky-500/12',
    border: 'border-sky-500/30',
  },
  question: {
    label: '咨询',
    text: 'text-teal-300',
    bg: 'bg-teal-500/12',
    border: 'border-teal-500/30',
  },
};

export const SUBMISSION_STATUS_META: Record<
  SubmissionStatus,
  { label: string; text: string; bg: string; border: string; dot: string }
> = {
  pending_review: {
    label: '等待审核',
    text: 'text-amber-300',
    bg: 'bg-amber-500/15',
    border: 'border-amber-500/35',
    dot: 'bg-amber-400',
  },
  in_review: {
    label: '审核中',
    text: 'text-sky-300',
    bg: 'bg-sky-500/15',
    border: 'border-sky-500/35',
    dot: 'bg-sky-400',
  },
  approved: {
    label: '审核通过',
    text: 'text-emerald-300',
    bg: 'bg-emerald-500/15',
    border: 'border-emerald-500/35',
    dot: 'bg-emerald-400',
  },
  rejected: {
    label: '审核失败',
    text: 'text-red-300',
    bg: 'bg-red-500/15',
    border: 'border-red-500/35',
    dot: 'bg-red-400',
  },
  already_resolved: {
    label: '该问题已解决',
    text: 'text-cyan-300',
    bg: 'bg-cyan-500/15',
    border: 'border-cyan-500/35',
    dot: 'bg-cyan-400',
  },
  duplicate: {
    label: '重复问题',
    text: 'text-indigo-300',
    bg: 'bg-indigo-500/15',
    border: 'border-indigo-500/35',
    dot: 'bg-indigo-400',
  },
  withdrawn: {
    label: '已撤回',
    text: 'text-zinc-400',
    bg: 'bg-zinc-500/15',
    border: 'border-zinc-600/40',
    dot: 'bg-zinc-500',
  },
};

export const TEST_RUN_STATUS_META: Record<
  TestRunStatus,
  { label: string; text: string; bg: string; border: string; dot: string }
> = {
  queued: {
    label: '排队待跑',
    text: 'text-sky-300',
    bg: 'bg-sky-500/12',
    border: 'border-sky-500/35',
    dot: 'bg-sky-400',
  },
  running: {
    label: '执行中',
    text: 'text-sky-200',
    bg: 'bg-sky-500/18',
    border: 'border-sky-400/45',
    dot: 'bg-sky-400',
  },
  blocked: {
    label: '失败阻断',
    text: 'text-red-300',
    bg: 'bg-red-500/15',
    border: 'border-red-500/40',
    dot: 'bg-red-400',
  },
  canceled: {
    label: '已取消',
    text: 'text-zinc-300',
    bg: 'bg-zinc-500/12',
    border: 'border-zinc-600/45',
    dot: 'bg-zinc-400',
  },
  passed: {
    label: '全绿通过',
    text: 'text-emerald-300',
    bg: 'bg-emerald-500/14',
    border: 'border-emerald-500/35',
    dot: 'bg-emerald-400',
  },
  passed_with_warnings: {
    label: '带告警通过',
    text: 'text-amber-200',
    bg: 'bg-amber-500/16',
    border: 'border-amber-400/45',
    dot: 'bg-amber-400',
  },
};

export const HUMAN_STAGE_META: Record<
  HumanStage,
  {
    label: string;
    shortLabel: string;
    text: string;
    bg: string;
    border: string;
    dot: string;
  }
> = {
  awaiting_start: {
    label: '待开始（等待您确认发起）',
    shortLabel: '待开始',
    text: 'text-amber-200',
    bg: 'bg-amber-500/18',
    border: 'border-amber-400/50',
    dot: 'bg-amber-400',
  },
  starting: {
    label: '任务发起中，请稍候…',
    shortLabel: '发起中',
    text: 'text-sky-200',
    bg: 'bg-sky-500/20',
    border: 'border-sky-400/55',
    dot: 'bg-sky-400',
  },
  awaiting_action: {
    label: '待操作（画面已就绪）',
    shortLabel: '待操作',
    text: 'text-emerald-200',
    bg: 'bg-emerald-500/18',
    border: 'border-emerald-400/50',
    dot: 'bg-emerald-400',
  },
  refresh_requested: {
    label: '二维码刷新中，请稍候…',
    shortLabel: '刷新中',
    text: 'text-cyan-200',
    bg: 'bg-cyan-500/20',
    border: 'border-cyan-400/55',
    dot: 'bg-cyan-400',
  },
  revoked: {
    label: '已过期 / 已吊销',
    shortLabel: '已吊销',
    text: 'text-rose-200',
    bg: 'bg-rose-500/18',
    border: 'border-rose-400/50',
    dot: 'bg-rose-400',
  },
};

export const HUMAN_ACTION_TYPE_META: Record<
  HumanActionType,
  { label: string; text: string; bg: string; border: string; legacy?: boolean }
> = {
  login: {
    label: '扫码登录授权',
    text: 'text-indigo-200',
    bg: 'bg-indigo-500/18',
    border: 'border-indigo-400/45',
  },
  payment: {
    label: '扫码真实支付',
    text: 'text-orange-200',
    bg: 'bg-orange-500/18',
    border: 'border-orange-400/45',
  },
  auth_challenge: {
    label: '外部授权校验',
    text: 'text-cyan-200',
    bg: 'bg-cyan-500/18',
    border: 'border-cyan-400/45',
  },
  device_verify: {
    label: '历史旧项（已停用·仅只读）',
    text: 'text-zinc-300',
    bg: 'bg-zinc-500/18',
    border: 'border-zinc-500/45',
    legacy: true,
  },
  custom: {
    label: '历史旧项（自定义·仅只读）',
    text: 'text-zinc-300',
    bg: 'bg-zinc-500/18',
    border: 'border-zinc-500/45',
    legacy: true,
  },
};

export const TEST_EXECUTION_STATUS_META: Record<
  TestExecutionStatus,
  {
    label: string;
    text: string;
    bg: string;
    border: string;
    dot: string;
    cardBg: string;
    cardBorder: string;
  }
> = {
  passed: {
    label: '通过',
    text: 'text-emerald-300',
    bg: 'bg-emerald-500/15',
    border: 'border-emerald-500/35',
    dot: 'bg-emerald-400',
    cardBg: 'bg-emerald-500/[0.07] hover:bg-emerald-500/[0.12]',
    cardBorder: 'border-emerald-500/40',
  },
  warning: {
    label: '告警',
    text: 'text-amber-200',
    bg: 'bg-amber-500/20',
    border: 'border-amber-400/50',
    dot: 'bg-amber-400',
    cardBg: 'bg-amber-500/[0.12] hover:bg-amber-500/[0.18]',
    cardBorder: 'border-amber-400/60 ring-1 ring-amber-400/20',
  },
  failed: {
    label: '失败阻断',
    text: 'text-red-200',
    bg: 'bg-red-500/20',
    border: 'border-red-500/50',
    dot: 'bg-red-400',
    cardBg: 'bg-red-500/[0.12] hover:bg-red-500/[0.18]',
    cardBorder: 'border-red-500/60 ring-1 ring-red-500/20',
  },
  running: {
    label: '运行中',
    text: 'text-sky-200',
    bg: 'bg-sky-500/20',
    border: 'border-sky-400/50',
    dot: 'bg-sky-400',
    cardBg: 'bg-sky-500/[0.10] hover:bg-sky-500/[0.16]',
    cardBorder: 'border-sky-400/55',
  },
  waiting_for_human: {
    label: '等待人工配合',
    text: 'text-fuchsia-200',
    bg: 'bg-fuchsia-500/20',
    border: 'border-fuchsia-400/55',
    dot: 'bg-fuchsia-400',
    cardBg: 'bg-fuchsia-500/[0.12] hover:bg-fuchsia-500/[0.18]',
    cardBorder: 'border-fuchsia-400/60 ring-1 ring-fuchsia-400/20',
  },
  pending: {
    label: '待执行',
    text: 'text-slate-400',
    bg: 'bg-slate-500/12',
    border: 'border-slate-600/40',
    dot: 'bg-slate-500',
    cardBg: 'bg-[#0e131b] hover:bg-[#141b27]',
    cardBorder: 'border-[#232c3d]',
  },
  skipped: {
    label: '被阻断/跳过',
    text: 'text-zinc-400',
    bg: 'bg-zinc-500/15',
    border: 'border-zinc-600/40',
    dot: 'bg-zinc-500',
    cardBg: 'bg-[#0b0e14]/70 hover:bg-[#11161f]',
    cardBorder: 'border-zinc-700/60',
  },
};

export const TEST_STAGE_MODE_META: Record<
  TestStageMode,
  { label: string; shortLabel: string; text: string; bg: string; border: string }
> = {
  serial: {
    label: '串行阶段 (serial)',
    shortLabel: '串行 serial',
    text: 'text-indigo-300',
    bg: 'bg-indigo-500/14',
    border: 'border-indigo-500/35',
  },
  parallel: {
    label: '并行阶段 (parallel)',
    shortLabel: '并行 parallel',
    text: 'text-cyan-300',
    bg: 'bg-cyan-500/14',
    border: 'border-cyan-500/35',
  },
};

export const TEST_FAILURE_POLICY_META: Record<
  TestFailurePolicy,
  { label: string; shortLabel: string; description: string; text: string; bg: string; border: string }
> = {
  block_immediately: {
    label: '立即阻断 (block_immediately)',
    shortLabel: '立即阻断',
    description: '任一串行节点失败立即阻断整条流水线，后续阶段与节点自动锁定跳过',
    text: 'text-rose-300',
    bg: 'bg-rose-500/12',
    border: 'border-rose-500/30',
  },
  finish_stage_then_block: {
    label: '跑完本阶段再阻断 (finish_stage_then_block)',
    shortLabel: '跑完本阶段再阻断',
    description: '等待本并行阶段全部并发用例收敛收集完整失败清单后，再阻断下一阶段',
    text: 'text-amber-300',
    bg: 'bg-amber-500/12',
    border: 'border-amber-500/30',
  },
  fail_fast: {
    label: '首败快停 (fail_fast)',
    shortLabel: 'fail_fast 快停',
    description: '本并行阶段首个节点失败即立刻阻断流水线，不再派发剩余未领节点',
    text: 'text-orange-300',
    bg: 'bg-orange-500/12',
    border: 'border-orange-500/30',
  },
};

export const TEST_RERUN_MODE_META: Record<
  TestRerunMode,
  { label: string; shortLabel: string; text: string; bg: string; border: string }
> = {
  full: {
    label: '全量重跑 (full)',
    shortLabel: '全量 full',
    text: 'text-sky-300',
    bg: 'bg-sky-500/12',
    border: 'border-sky-500/30',
  },
  from_failed: {
    label: '从失败阻断阶段续跑 (from_failed)',
    shortLabel: '续跑 from_failed',
    text: 'text-violet-300',
    bg: 'bg-violet-500/14',
    border: 'border-violet-500/35',
  },
};

export const TEST_ARTIFACT_KIND_LABELS: Record<TestArtifactKind, string> = {
  screenshot: '截图',
  storyboard: '分镜图',
  video: '录屏视频',
  log: '运行日志',
  report_json: 'JSON 报告',
  other: '其他附件',
};

export const TEST_CHECKPOINT_VERIFY_TYPE_LABELS: Record<TestCheckpointVerifyType, string> = {
  registry: '注册表',
  file: '文件',
  service: '系统服务',
  process: '进程',
  ui_state: 'UI 状态',
  popup: '弹窗',
  ui_geometry: '界面布局',
  telemetry: '埋点遥测',
  network: '网络请求',
  command: '命令行',
  manual: '人工核验',
  other: '其他',
};

export const TEST_CHECKPOINT_EXECUTION_MODE_META: Record<
  TestCheckpointExecutionMode,
  { label: string; shortLabel: string; text: string; bg: string; border: string }
> = {
  automated: {
    label: 'AI 自动校验 (automated)',
    shortLabel: '自动',
    text: 'text-sky-300',
    bg: 'bg-sky-500/12',
    border: 'border-sky-500/30',
  },
  manual_signoff: {
    label: '外部授权/支付配合 (manual_signoff)',
    shortLabel: '外部配合',
    text: 'text-fuchsia-200',
    bg: 'bg-fuchsia-500/16',
    border: 'border-fuchsia-400/45',
  },
};

export const TEST_CHECKPOINT_RESULT_STATUS_META: Record<
  TestCheckpointResultStatus | 'pending' | 'not_applicable_by_variant' | 'pending_manual_signoff',
  { label: string; text: string; bg: string; border: string; rowBg: string }
> = {
  passed: {
    label: '通过',
    text: 'text-emerald-300',
    bg: 'bg-emerald-500/15',
    border: 'border-emerald-500/35',
    rowBg: 'bg-transparent',
  },
  warning: {
    label: '警告',
    text: 'text-amber-200',
    bg: 'bg-amber-500/20',
    border: 'border-amber-400/55',
    rowBg: 'bg-amber-500/[0.08]',
  },
  failed: {
    label: '失败',
    text: 'text-red-200',
    bg: 'bg-red-500/20',
    border: 'border-red-500/55',
    rowBg: 'bg-red-500/[0.10]',
  },
  skipped: {
    label: '跳过',
    text: 'text-zinc-300',
    bg: 'bg-zinc-500/15',
    border: 'border-zinc-500/40',
    rowBg: 'bg-zinc-500/[0.04]',
  },
  pending: {
    label: '待核验',
    text: 'text-slate-400',
    bg: 'bg-slate-500/12',
    border: 'border-slate-600/40',
    rowBg: 'bg-transparent',
  },
  not_applicable_by_variant: {
    label: '策略跳过',
    text: 'text-zinc-400',
    bg: 'bg-zinc-700/25',
    border: 'border-zinc-600/45',
    rowBg: 'bg-zinc-900/50',
  },
  pending_manual_signoff: {
    label: '待人工签核',
    text: 'text-fuchsia-200',
    bg: 'bg-fuchsia-500/20',
    border: 'border-fuchsia-400/55',
    rowBg: 'bg-fuchsia-500/[0.08]',
  },
};

export const TEST_VARIANT_SCOPE_META: Record<
  TestVariantScope,
  { label: string; shortLabel: string; description: string; text: string; bg: string; border: string }
> = {
  full: {
    label: '全量回归 (full)',
    shortLabel: '全量 full',
    description: '执行本渠道派生后的全部适用阶段、用例与检查点',
    text: 'text-sky-200',
    bg: 'bg-sky-500/15',
    border: 'border-sky-400/45',
  },
  delta_plus_smoke: {
    label: '差量 + 冒烟 (delta_plus_smoke)',
    shortLabel: '差量+冒烟',
    description: '仅保留本渠道覆写/新增/变量变化项与公共冒烟 (smoke) 核心检查点，自动剪枝无关阶段',
    text: 'text-teal-200',
    bg: 'bg-teal-500/15',
    border: 'border-teal-400/45',
  },
};

export const TEST_DERIVATION_SOURCE_META: Record<
  TestDerivationSource,
  { label: string; text: string; bg: string; border: string; cardBorder: string }
> = {
  base: {
    label: '基线继承',
    text: 'text-slate-300',
    bg: 'bg-slate-500/12',
    border: 'border-slate-600/40',
    cardBorder: 'border-[#232c3d]',
  },
  overridden: {
    label: '本渠道覆写',
    text: 'text-amber-200',
    bg: 'bg-amber-500/20',
    border: 'border-amber-400/60',
    cardBorder: 'border-amber-400/55 bg-amber-500/[0.06]',
  },
  added: {
    label: '渠道新增',
    text: 'text-emerald-200',
    bg: 'bg-emerald-500/18',
    border: 'border-emerald-400/55',
    cardBorder: 'border-emerald-400/50 bg-emerald-500/[0.05]',
  },
  not_applicable_by_variant: {
    label: '策略跳过',
    text: 'text-zinc-400',
    bg: 'bg-zinc-600/20',
    border: 'border-zinc-600/45',
    cardBorder: 'border-zinc-700/60 opacity-75',
  },
};

export function formatLeaseSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '-';
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(rem).padStart(2, '0')}s`;
  if (m > 0) return `${m}m ${String(rem).padStart(2, '0')}s`;
  return `${rem}s`;
}

export const HUMAN_WEBHOOK_STATUS_META: Record<
  HumanWebhookDeliveryStatus,
  {
    badgeLabel: string;
    headlinePrefix: string;
    helperText: string;
    text: string;
    bg: string;
    border: string;
    dot: string;
  }
> = {
  delivered: {
    badgeLabel: 'Webhook 已送达',
    headlinePrefix: '已触发执行器唤醒',
    helperText:
      '后端已通过 Webhook 秒级通知执行器，正在启动环境并实时生成最新二维码/实操画面（每 2 秒自动轮询更新）。',
    text: 'text-emerald-200',
    bg: 'bg-emerald-500/18',
    border: 'border-emerald-400/50',
    dot: 'bg-emerald-400',
  },
  pending: {
    badgeLabel: 'Webhook 推送中',
    headlinePrefix: '已触发执行器唤醒',
    helperText:
      '正在通过 Webhook 秒级唤起执行器并准备实时画面，请稍候（每 2 秒自动轮询更新）。',
    text: 'text-sky-200',
    bg: 'bg-sky-500/20',
    border: 'border-sky-400/55',
    dot: 'bg-sky-400',
  },
  deduped: {
    badgeLabel: 'Webhook 已触发（幂等复用）',
    headlinePrefix: '已触发执行器唤醒',
    helperText:
      '短窗口内已触发过执行器唤醒（幂等去重保护），正在等待执行器拉起画面（每 2 秒自动轮询更新）。',
    text: 'text-sky-200',
    bg: 'bg-sky-500/18',
    border: 'border-sky-400/50',
    dot: 'bg-sky-400',
  },
  not_configured: {
    badgeLabel: '未配置 Webhook · 等待巡检兜底',
    headlinePrefix: '等待执行器接单（巡检兜底中）',
    helperText:
      '当前未配置秒级 Webhook，状态已落库并纳入巡检兜底队列，执行器将在下一次巡检自动接单拉起画面。',
    text: 'text-amber-200',
    bg: 'bg-amber-500/18',
    border: 'border-amber-400/50',
    dot: 'bg-amber-400',
  },
  failed: {
    badgeLabel: 'Webhook 推送异常 · 已切兜底',
    headlinePrefix: '已尝试触发执行器唤醒（已切巡检兜底）',
    helperText:
      '秒级 Webhook 推送异常，但不影响任务状态落库；系统已自动切入巡检兜底通道等待执行器接单。',
    text: 'text-rose-200',
    bg: 'bg-rose-500/18',
    border: 'border-rose-400/55',
    dot: 'bg-rose-400',
  },
};

export function formatElapsedClock(
  startIso: string | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (!startIso) return '00:00';
  const startMs = Date.parse(startIso);
  if (!Number.isFinite(startMs)) return '00:00';
  const totalSeconds = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatDurationBetween(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
): string {
  if (!startIso) return '-';
  const s = new Date(startIso).getTime();
  const e = endIso ? new Date(endIso).getTime() : Date.now();
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return '-';
  const ms = e - s;
  if (ms < 1000) return `${ms}ms`;
  const sec = Math.round(ms / 100) / 10;
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  if (min < 60) return `${min}m ${remSec}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

export function generateClientRandomPassword(length = 16): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*+-=';
  const all = upper + lower + digits + symbols;

  const pick = (charset: string) => {
    const arr = new Uint32Array(1);
    window.crypto.getRandomValues(arr);
    return charset[arr[0] % charset.length];
  };

  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < length) {
    chars.push(pick(all));
  }
  const rand = new Uint32Array(chars.length);
  window.crypto.getRandomValues(rand);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = rand[i] % (i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 10) return '刚刚';
  if (diffSec < 60) return `${diffSec}s 前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m 前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h 前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d 前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatRemainingSeconds(expiresAtIso: string, nowMs: number): {
  seconds: number;
  text: string;
  isExpired: boolean;
  isWarning: boolean;
} {
  const target = new Date(expiresAtIso).getTime();
  const rawSec = Math.floor((target - nowMs) / 1000);
  if (rawSec <= 0) {
    const overdue = Math.abs(rawSec);
    const m = Math.floor(overdue / 60);
    const s = overdue % 60;
    return {
      seconds: rawSec,
      text: `已超时 ${m > 0 ? `${m}m` : ''}${String(s).padStart(2, '0')}s`,
      isExpired: true,
      isWarning: true,
    };
  }
  const h = Math.floor(rawSec / 3600);
  const m = Math.floor((rawSec % 3600) / 60);
  const s = rawSec % 60;
  const text =
    h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return {
    seconds: rawSec,
    text,
    isExpired: false,
    isWarning: rawSec < 300,
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export const FAILURE_MODE_META: Record<
  FailureMode,
  { label: string; shortLabel: string; text: string; bg: string; border: string }
> = {
  oom: {
    label: 'OOM 内存耗尽',
    shortLabel: 'oom',
    text: 'text-red-200',
    bg: 'bg-red-500/20',
    border: 'border-red-500/50',
  },
  'cap-hit': {
    label: '耗时触顶 cap-hit',
    shortLabel: 'cap-hit',
    text: 'text-orange-200',
    bg: 'bg-orange-500/20',
    border: 'border-orange-500/50',
  },
  'tool-error': {
    label: '工具故障 tool-error',
    shortLabel: 'tool-error',
    text: 'text-amber-200',
    bg: 'bg-amber-500/20',
    border: 'border-amber-500/50',
  },
  'network-drop': {
    label: '网络中断 network-drop',
    shortLabel: 'network-drop',
    text: 'text-sky-200',
    bg: 'bg-sky-500/20',
    border: 'border-sky-500/50',
  },
  'no-handoff': {
    label: '缺交接报告 no-handoff',
    shortLabel: 'no-handoff',
    text: 'text-violet-200',
    bg: 'bg-violet-500/20',
    border: 'border-violet-500/50',
  },
  unknown: {
    label: '未知异常 unknown',
    shortLabel: 'unknown',
    text: 'text-zinc-200',
    bg: 'bg-zinc-500/20',
    border: 'border-zinc-500/50',
  },
};

export const FAILURE_TRIGGER_LABELS: Record<FailureHandoffTrigger, string> = {
  recover_stale_run: '租约超时回收',
  run_aborted: '运行异常中止',
  incomplete_report: '交接报告缺失',
  stale_detected: '检测到僵死租约',
};

export const VERIFICATION_TIER_META: Record<
  VerificationTier,
  { label: string; description: string; text: string; bg: string; border: string; dot: string }
> = {
  'live-ui-verified': {
    label: '实测 UI 验证',
    description: '已启动真实前后端并完成真机/浏览器端到端 UI 实测与截图留证',
    text: 'text-emerald-200',
    bg: 'bg-emerald-500/18',
    border: 'border-emerald-400/55',
    dot: 'bg-emerald-400',
  },
  'unit-test-verified': {
    label: '单测/集成验证',
    description: '已通过真实自动化单元测试或接口集成测试验证',
    text: 'text-sky-200',
    bg: 'bg-sky-500/18',
    border: 'border-sky-400/50',
    dot: 'bg-sky-400',
  },
  'type-check-only': {
    label: '仅类型检查',
    description: '仅执行了编译/类型检查，缺少真实运行态或 UI 验证（UI 任务禁止凭此放行）',
    text: 'text-amber-200',
    bg: 'bg-amber-500/20',
    border: 'border-amber-400/60',
    dot: 'bg-amber-400',
  },
  'verifier-blocked': {
    label: '验证器阻塞',
    description: '环境/工具/权限受阻导致无法完成真实校验，禁止放行',
    text: 'text-orange-200',
    bg: 'bg-orange-500/22',
    border: 'border-orange-400/60',
    dot: 'bg-orange-400',
  },
  'verifier-failed': {
    label: '验证失败',
    description: '实测或验证器执行失败，禁止放行',
    text: 'text-red-200',
    bg: 'bg-red-500/22',
    border: 'border-red-500/60',
    dot: 'bg-red-400',
  },
};

export const REDACTION_REASON_META: Record<
  RedactionReason,
  { label: string; text: string; bg: string; border: string }
> = {
  sensitive_kv_redacted: {
    label: '敏感键值已脱敏',
    text: 'text-rose-200',
    bg: 'bg-rose-500/15',
    border: 'border-rose-500/40',
  },
  host_path_redacted: {
    label: '宿主机路径已脱敏',
    text: 'text-amber-200',
    bg: 'bg-amber-500/15',
    border: 'border-amber-500/40',
  },
  bare_sha_redacted: {
    label: '裸 SHA 已脱敏',
    text: 'text-indigo-200',
    bg: 'bg-indigo-500/15',
    border: 'border-indigo-500/40',
  },
  log_flood_detected: {
    label: '日志刷屏告警',
    text: 'text-orange-200',
    bg: 'bg-orange-500/15',
    border: 'border-orange-500/40',
  },
  body_too_long: {
    label: '正文超长截断',
    text: 'text-zinc-200',
    bg: 'bg-zinc-500/18',
    border: 'border-zinc-500/45',
  },
};

export const MEASUREMENT_OUTCOME_META: Record<
  MeasurementCheckOutcome | 'pending',
  { label: string; text: string; bg: string; border: string; rowClass: string }
> = {
  match: {
    label: '一致 (match)',
    text: 'text-emerald-200',
    bg: 'bg-emerald-500/15',
    border: 'border-emerald-500/40',
    rowClass: 'bg-transparent',
  },
  'value-mismatch': {
    label: '数值漂移 (value-mismatch)',
    text: 'text-red-200',
    bg: 'bg-red-500/20',
    border: 'border-red-500/55',
    rowClass: 'bg-red-500/[0.10]',
  },
  'claim-missing': {
    label: '缺少宣称 (claim-missing)',
    text: 'text-amber-200',
    bg: 'bg-amber-500/20',
    border: 'border-amber-500/55',
    rowClass: 'bg-amber-500/[0.09]',
  },
  'command-failed': {
    label: '复测命令失败 (command-failed)',
    text: 'text-red-200',
    bg: 'bg-red-500/20',
    border: 'border-red-500/55',
    rowClass: 'bg-red-500/[0.10]',
  },
  'parse-failed': {
    label: '解析失败 (parse-failed)',
    text: 'text-orange-200',
    bg: 'bg-orange-500/20',
    border: 'border-orange-500/55',
    rowClass: 'bg-orange-500/[0.09]',
  },
  pending: {
    label: '待复测 (pending)',
    text: 'text-slate-300',
    bg: 'bg-slate-500/15',
    border: 'border-slate-600/45',
    rowClass: 'bg-slate-500/[0.04]',
  },
};

export const TRIAGE_CATEGORY_META: Record<
  TriageCategory,
  { label: string; text: string; bg: string; border: string }
> = {
  bug: {
    label: '缺陷 bug',
    text: 'text-rose-200',
    bg: 'bg-rose-500/15',
    border: 'border-rose-500/40',
  },
  performance: {
    label: '性能 performance',
    text: 'text-orange-200',
    bg: 'bg-orange-500/15',
    border: 'border-orange-500/40',
  },
  feature: {
    label: '需求 feature',
    text: 'text-violet-200',
    bg: 'bg-violet-500/15',
    border: 'border-violet-500/40',
  },
  question: {
    label: '咨询 question',
    text: 'text-teal-200',
    bg: 'bg-teal-500/15',
    border: 'border-teal-500/40',
  },
  reroute: {
    label: '转派 reroute',
    text: 'text-cyan-200',
    bg: 'bg-cyan-500/15',
    border: 'border-cyan-500/40',
  },
};

export const DEDUPE_CLASSIFICATION_META: Record<
  DedupeClassification,
  { label: string; shortLabel: string; text: string; bg: string; border: string }
> = {
  confident_duplicate: {
    label: '高置信重复 (confident_duplicate)',
    shortLabel: '高置信重复',
    text: 'text-red-200',
    bg: 'bg-red-500/20',
    border: 'border-red-500/50',
  },
  possibly_related: {
    label: '疑似相关 (possibly_related)',
    shortLabel: '疑似相关',
    text: 'text-amber-200',
    bg: 'bg-amber-500/18',
    border: 'border-amber-400/50',
  },
  weak_resemblance: {
    label: '弱相似 (weak_resemblance)',
    shortLabel: '弱相似',
    text: 'text-sky-200',
    bg: 'bg-sky-500/15',
    border: 'border-sky-500/40',
  },
  no_match: {
    label: '无重复命中 (no_match)',
    shortLabel: '无重复',
    text: 'text-emerald-200',
    bg: 'bg-emerald-500/14',
    border: 'border-emerald-500/35',
  },
};

export const DEDUPE_ACTION_LABELS: Record<DedupeRecommendedAction, string> = {
  append_recurrence_and_block_new_ticket: '已追加来源链接并累加复发计数，阻止新建重复单',
  link_related_for_human_review: '建议关联相似单并交由人工/分拣复核',
  note_weak_link: '记录弱关联线索，可继续正常分拣',
  proceed_to_triage: '未发现重复问题，可进入常规分拣流程',
};

export const REPRO_GATE_META: Record<
  ReproGateState,
  { label: string; shortLabel: string; text: string; bg: string; border: string; dot: string }
> = {
  pending: {
    label: '待复现 (pending)',
    shortLabel: '待复现',
    text: 'text-slate-300',
    bg: 'bg-slate-500/15',
    border: 'border-slate-500/40',
    dot: 'bg-slate-400',
  },
  reproducing: {
    label: '复现验证中 (reproducing)',
    shortLabel: '复现中',
    text: 'text-sky-200',
    bg: 'bg-sky-500/18',
    border: 'border-sky-400/50',
    dot: 'bg-sky-400',
  },
  repro_confirmed: {
    label: '双次实证已确认 (repro_confirmed)',
    shortLabel: '已确认复现',
    text: 'text-emerald-200',
    bg: 'bg-emerald-500/18',
    border: 'border-emerald-400/50',
    dot: 'bg-emerald-400',
  },
  could_not_reproduce: {
    label: '无法复现 (could_not_reproduce)',
    shortLabel: '无法复现',
    text: 'text-amber-200',
    bg: 'bg-amber-500/18',
    border: 'border-amber-400/50',
    dot: 'bg-amber-400',
  },
  blocked: {
    label: '复现受阻 (blocked)',
    shortLabel: '复现受阻',
    text: 'text-red-200',
    bg: 'bg-red-500/18',
    border: 'border-red-500/50',
    dot: 'bg-red-400',
  },
  verify_existing_fix: {
    label: '验证既有修复 (verify_existing_fix)',
    shortLabel: '验既有修复',
    text: 'text-violet-200',
    bg: 'bg-violet-500/18',
    border: 'border-violet-400/50',
    dot: 'bg-violet-400',
  },
  owned_externally: {
    label: '外部团队归属 (owned_externally)',
    shortLabel: '外部归属',
    text: 'text-cyan-200',
    bg: 'bg-cyan-500/18',
    border: 'border-cyan-400/50',
    dot: 'bg-cyan-400',
  },
};

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '-';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return `${min}m ${String(sec).padStart(2, '0')}s`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return `${hr}h ${String(remMin).padStart(2, '0')}m ${String(sec).padStart(2, '0')}s`;
}

export function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName.toLowerCase();
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    el.isContentEditable
  );
}
