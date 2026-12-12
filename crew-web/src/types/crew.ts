export type ToolName = "claude" | "codex" | "agy" | "grok" | "mock";
export type AgyAuthMode = "oauth-personal" | "gemini-api-key" | "oauth-business";

export interface CliDefaultModelInfo {
  model: string | null;
  source?: string | null;
}

export type CliDefaultModelsMap = Partial<Record<ToolName, CliDefaultModelInfo>>;

export interface ParticipantConfig {
  id: string;
  tool: ToolName;
  model: string | null;
}

export interface MeetingAnswerRecord {
  status: "pending" | "ok" | "failed" | "timeout" | "quota" | "auth_blocked" | "interrupted";
  output: string | null;
  durationMs: number | null;
  error: string | null;
}

export interface MeetingSummaryRecord {
  status: "ok" | "failed" | "timeout" | "quota" | "auth_blocked" | "interrupted";
  output: string | null;
  durationMs: number | null;
  error: string | null;
  by: { tool: ToolName; model: string | null };
}

export interface MeetingSummaryRetryError {
  status: "failed" | "timeout" | "quota" | "auth_blocked" | "interrupted";
  error: string | null;
  durationMs: number | null;
  by: { tool: ToolName; model: string | null };
  at: string;
}

export interface AttachmentRecord {
  name: string;
  storedName: string;
  path: string;
  kind: "image" | "file";
  mime: string;
  size: number;
  sourcePath?: string;
}

export interface AttachmentDraft {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: "image" | "file";
  dataBase64?: string;
  path?: string;
  previewUrl?: string;
}

export type AttachmentUploadInput =
  | { name: string; mime?: string; dataBase64: string }
  | { path: string; name?: string };

export interface MeetingRound {
  n: number;
  question: string;
  to: string[];
  status: "running" | "done" | "failed" | "interrupted";
  attachments?: AttachmentRecord[];
  answers: Record<string, MeetingAnswerRecord>;
  summary: MeetingSummaryRecord | null;
  summaryRetryError?: MeetingSummaryRetryError | null;
  noSummary?: boolean;
}

export interface CorruptMeetingItem {
  meetingId: string;
  file: string;
  error: string;
}

export interface MeetingDecisionRecord {
  id: string;
  title: string;
  round: number;
  adoptedFrom: string | null;
  writtenAt: string;
}

export interface MeetingState {
  meetingId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  participants: ParticipantConfig[];
  participantHistory?: ParticipantConfig[];
  summarizer: { tool: ToolName; model: string | null };
  timeoutMinutes?: number;
  rounds: MeetingRound[];
  decisions: MeetingDecisionRecord[];
}

export interface MeetingListItem {
  meetingId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  participants: ParticipantConfig[];
  summarizer: { tool: ToolName; model: string | null };
  timeoutMinutes: number;
  roundCount: number;
  decisionCount: number;
  answeredCount?: number;
  participantCount?: number;
  summaryStatus?: string | null;
  partial?: boolean;
  status: "idle" | "running" | "done" | "failed" | "interrupted";
  activeJobId: string | null;
}

export interface DecisionEntry {
  meetingId: string;
  record: MeetingDecisionRecord;
  block: string;
}

export interface MeetingDetail {
  meeting: MeetingState;
  roundQuestions: Record<number, string>;
  roundAnswers: Record<number, Record<string, string | null>>;
  roundSummaries: Record<number, string | null>;
  decisionBlocks: DecisionEntry[];
  activeJobId: string | null;
}

export interface DecisionPreview {
  meetingId: string;
  nextId: string;
  title: string;
  round: number;
  adoptedFrom: string | null;
  content: string;
  rawContent?: string;
  markdownBlock: string;
  alreadyWritten: boolean;
}

export interface DecisionCommitResult {
  id?: string;
  title?: string;
  round?: number;
  adoptedFrom?: string | null;
  writtenAt?: string;
  logs: string[];
  gitCommand: string | null;
}

export interface TaskRoleConfig {
  tool: ToolName;
  model?: string;
  focus?: string;
  prompt?: string;
}

export interface TaskSheet {
  goal: string;
  role_preset?: string;
  roles: {
    designer?: TaskRoleConfig;
    builder: TaskRoleConfig;
    reviewer: TaskRoleConfig;
  };
  flow: Array<"design" | "approve" | { loop: string[] }>;
  human_review?: boolean;
  checks?: {
    commands?: string[];
    screenshots?: Array<{ url: string; width: number }>;
  };
  review_checklist?: string[];
  stop_when?: {
    max_hours: number;
    max_rounds: number | null;
    step_timeout_minutes: number;
    stall_rounds: number;
  };
}

export interface RunRoundSummary {
  n: number;
  commit: string | null;
  changedFiles: number | null;
  checksPassed: boolean | null;
  verdict: "APPROVED" | "REVISE" | "BLOCKED" | null;
  modelVerdict?: "APPROVED" | "REVISE" | "BLOCKED";
  humanVerdict?: "CONFIRMED" | "REVISE";
  requiredFixes?: number;
  malformed?: boolean;
  checkOverride?: boolean;
  diffPath?: string;
  checkPath?: string;
  reviewPath?: string;
  modelReviewPath?: string;
}

export interface DesignRevisionEntry {
  version: number;
  previousPath: string;
  feedback: string | null;
  revisedAt: string;
}

export interface StashedUserChanges {
  files: string[];
  stashTag: string | null;
  stashCommit: string | null;
  stashedAt: string;
  restoreStatus: "stashed" | "restored" | "conflict";
  restoredAt: string | null;
  restoreError: string | null;
}

export interface RunState {
  runId: string;
  task: string;
  title?: string | null;
  status: "running" | "waiting_approval" | "approved" | "stopped" | "error";
  stopReason: string | null;
  approvalStage?: "design" | "review";
  startedAt: string;
  updatedAt?: string;
  elapsedMs: number;
  branch: string | null;
  baseCommit: string | null;
  originalBranch?: string;
  isolation?: "worktree" | "branch";
  worktreePath?: string | null;
  worktreeStatus?: "pending" | "active" | "removed" | "cleanup_failed" | null;
  mergedAt?: string | null;
  mergedInto?: string | null;
  mergedCommit?: string | null;
  designVersion?: number;
  designUpdatedAt?: string | null;
  designRevisions?: DesignRevisionEntry[];
  attachments?: AttachmentRecord[];
  stashedUserChanges?: StashedUserChanges | null;
  round: number;
  nextStep: string;
  stallCount: number;
  malformedCount: number;
  extendedHours?: number;
  error?: string;
  rounds: RunRoundSummary[];
}

export interface RunListItem {
  runId: string;
  task: string;
  title?: string | null;
  goal: string;
  roles: TaskSheet["roles"] | null;
  status: RunState["status"];
  stopReason: string | null;
  approvalStage: "design" | "review" | null;
  round: number;
  nextStep: string;
  branch: string | null;
  originalBranch?: string | null;
  isolation?: "worktree" | "branch";
  worktreePath?: string | null;
  worktreeStatus?: "pending" | "active" | "removed" | "cleanup_failed" | null;
  mergedAt?: string | null;
  mergedInto?: string | null;
  startedAt: string;
  updatedAt: string;
  elapsedMs: number;
  roundCount: number;
  activeJobId: string | null;
}

export interface RunStepSummary {
  dirName: string;
  step: string;
  round: number | null;
  role: string | null;
  tool: string | null;
  model: string | null;
  ok: boolean | null;
  exitCode: number | null;
  durationMs: number | null;
  timedOut: boolean;
  quotaHit: boolean;
  retry: boolean;
  error: string | null;
  hasOutput: boolean;
  outputPath: string | null;
}

export interface CheckResult {
  passed: boolean;
  interrupted?: boolean;
  commands: Array<{
    cmd: string;
    exitCode: number | null;
    durationMs: number;
    outputTail: string;
    timedOut?: boolean;
    interrupted?: boolean;
  }>;
  screenshots: Array<{
    path: string;
    ok: boolean;
    skipped?: boolean;
    reason?: string;
  }>;
}

export interface RoundArtifacts {
  checkPath: string | null;
  diffPath: string | null;
  reviewPath: string | null;
  humanReviewPath: string | null;
}

export interface RunDetail {
  state: RunState;
  taskSheet: TaskSheet | null;
  hasDesign: boolean;
  hasReport: boolean;
  steps: RunStepSummary[];
  checksByRound: Record<number, CheckResult | null>;
  roundArtifacts: Record<number, RoundArtifacts>;
  activeJobId: string | null;
}

export interface JobLogLine {
  time: string;
  line: string;
  event?: string;
  vars?: Record<string, unknown>;
}

export interface JobSummary {
  jobId: string;
  kind: string;
  lockKey: string;
  targetId: string | null;
  status: "running" | "done" | "failed" | "cancelled";
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  error: string | null;
  logs: JobLogLine[];
}

export interface RecentProjectItem {
  cwd: string;
  name: string;
  lastOpenedAt: string;
}

export interface ServiceAutoStartInfo {
  supported: boolean;
  enabled: boolean;
  method: string;
  shortcutPath: string | null;
}

export interface UserPreferences {
  webSearch: boolean;
  autoStartPrompted?: boolean;
  agentAutoApproveDesign?: boolean;
  agentAllowMerge?: boolean;
  agentDefaultConductorMode?: boolean;
}

export interface MetaInfo {
  hasProject: boolean;
  projectName: string | null;
  cwd: string | null;
  isGitRepo?: boolean;
  branch: string | null;
  hasDecisions: boolean;
  hasCrewDir: boolean;
  hasCommit: boolean;
  isDirty: boolean;
  recentProjects: RecentProjectItem[];
  defaultModels?: CliDefaultModelsMap;
  preferences?: UserPreferences;
  service?: ServiceAutoStartInfo;
  activeJobs: JobSummary[];
}

export interface BootstrapResult {
  meta: MetaInfo;
  meetings: MeetingListItem[];
  corruptMeetings?: CorruptMeetingItem[];
  runs: RunListItem[];
  jobs: JobSummary[];
  selected: { kind: "meeting" | "run"; id: string } | null;
  meetingDetail: MeetingDetail | null;
  runDetail: RunDetail | null;
}

export interface AgentSnapshotAnswer {
  id: string;
  status: string;
  durationMs: number | null;
  error: string | null;
  text: string | null;
}

export interface AgentSnapshot {
  status: "idle" | "running" | "waiting_approval" | "done" | "partial" | "error";
  statusDetail: string;
  timestamp: string;
  project: {
    cwd: string;
    name: string;
    isGitRepo: boolean;
    branch: string | null;
    isDirty: boolean;
  } | null;
  recentProjects: RecentProjectItem[];
  preferences: UserPreferences;
  service: ServiceAutoStartInfo;
  tools: Array<{
    tool: ToolName;
    installed: boolean;
    version: string | null;
    defaultModel: string | null;
  }>;
  activeJobs: Array<{
    jobId: string;
    kind: string;
    targetId: string | null;
    startedAt: string;
    lastLog: string | null;
  }>;
  meetings: Array<{
    meetingId: string;
    title: string;
    roundCount: number;
    status: string;
    updatedAt: string;
  }>;
  runs: Array<{
    runId: string;
    title: string;
    status: string;
    approvalStage: "design" | "review" | null;
    round: number;
    branch: string | null;
    updatedAt: string;
  }>;
  latestMeeting: {
    meetingId: string;
    title: string;
    participants: ParticipantConfig[];
    summarizer: { tool: ToolName; model: string | null };
    roundCount: number;
    decisions: MeetingDecisionRecord[];
    activeJobId: string | null;
    latestRound: {
      n: number;
      status: string;
      answeredCount?: number;
      participantCount?: number;
      partial?: boolean;
      noSummary: boolean;
      question: string;
      to: string[];
      answers: AgentSnapshotAnswer[];
      summaryStatus: string | null;
      summary: string | null;
    } | null;
  } | null;
  latestRun: {
    runId: string;
    title: string;
    goal: string;
    roles: TaskSheet["roles"] | null;
    status: RunState["status"];
    approvalStage: "design" | "review" | null;
    stopReason: string | null;
    round: number;
    nextStep: string;
    branch: string | null;
    originalBranch: string | null;
    mergedAt: string | null;
    activeJobId: string | null;
    hasDesign: boolean;
    hasReport: boolean;
    designPreview: string | null;
    reviewPreview: string | null;
    diffPreview: string | null;
  } | null;
  availableActions: string[];
}

export interface ToolOfficialDocLink {
  kind: "policy" | "acp" | "headless" | "auth" | "permissions" | "sandbox" | "reference";
  url: string;
}

export interface ToolConnectionInfo {
  transport: "cli-json" | "cli-exec" | "acp-stdio";
  transportLabel: string;
  authMode: string;
  authLabel: string;
  shortMethod: string;
  command: string;
  writeCommand?: string;
  credentialSource: string;
  sandboxRead: string;
  sandboxWrite: string;
  endpoint: string | null;
  proxyEnvVars: string[];
  officialDocs?: ToolOfficialDocLink[];
}

export interface ToolProbeItem {
  tool: ToolName;
  installed: boolean;
  version: string | null;
  error?: string;
  connection?: ToolConnectionInfo | null;
}

export interface EnvCheckResult {
  cwd?: string | null;
  checkedAt?: string;
  crewRoot?: string;
  node: { ok: boolean; version: string };
  git: { ok: boolean; version: string | null };
  tools: ToolProbeItem[];
  defaultModels?: CliDefaultModelsMap;
  playwright: boolean;
  agyTransport?: "acp";
  agyAuthMode?: AgyAuthMode;
  proxyEnvWarnings?: string[];
}

export interface ProjectInspectResult {
  path: string;
  exists: boolean;
  isDir: boolean;
  isGitRepo: boolean;
  gitRoot: string | null;
  hasCommit: boolean;
  isDirty: boolean;
  hasCrewDir: boolean;
  hasTasks: boolean;
  hasDecisions: boolean;
  fileCount?: number;
  canBootstrapGit: boolean;
  unsafeCode?: string | null;
  unsafeReason: string | null;
}

export interface NewRelayDraft {
  sourceDecisionId: string;
  sourceDecisionTitle: string;
  name: string;
  goal: string;
}

export interface CreateTaskPayload {
  name: string;
  goal: string;
  rolePreset?: string;
  designer?: string | TaskRoleConfig;
  builder: string | TaskRoleConfig;
  reviewer: string | TaskRoleConfig;
  includeDesign?: boolean;
  approveDesign?: boolean;
  humanReview?: boolean;
  maxRounds?: number | null;
  maxHours?: number;
  commands?: string[];
  screenshots?: Array<{ url: string; width: number }>;
  checklist?: string[];
  overwrite?: boolean;
}

export interface TaskListItem {
  name: string;
  path: string;
  valid: boolean;
  sheet?: TaskSheet;
  warnings: string[];
  error?: string;
}

export interface RecommendedPresetInfo {
  participants: Array<{ tool: ToolName; model?: string | null }>;
  summarizer: { tool: ToolName; model?: string | null };
  relayRoles: {
    designer: TaskRoleConfig;
    builder: TaskRoleConfig;
    reviewer: TaskRoleConfig;
  };
  maxRounds: number;
}

export interface LastUsedDefaultsInfo {
  meeting: {
    meetingId: string;
    updatedAt: string | null;
    updatedAtMs: number | null;
    participants: ParticipantConfig[];
  } | null;
  relay: {
    runId: string;
    updatedAt: string | null;
    updatedAtMs: number | null;
    rolePreset?: string | null;
    roles: {
      designer?: TaskRoleConfig;
      builder: TaskRoleConfig;
      reviewer: TaskRoleConfig;
    };
    includeDesign: boolean;
    approveDesign: boolean;
    humanReview: boolean;
    maxRounds: number | null;
  } | null;
}

export interface DefaultsInfo {
  meetingConfig: {
    participants: ParticipantConfig[];
    summarizer: { tool: ToolName; model: string | null };
    timeoutMinutes: number;
  } | null;
  meetingConfigError: string | null;
  relayRoles?: {
    designer: TaskRoleConfig;
    builder: TaskRoleConfig;
    reviewer: TaskRoleConfig;
  };
  relayDefaultsError?: string | null;
  recommendedPreset?: RecommendedPresetInfo;
  lastUsed?: LastUsedDefaultsInfo;
  projectConfigMtimes?: {
    meetingYamlMs: number | null;
    defaultsJsonMs: number | null;
  };
  tools: ToolProbeItem[];
  defaultModels?: CliDefaultModelsMap;
  playwright: boolean;
  agyTransport?: "acp";
  agyAuthMode?: AgyAuthMode;
  proxyEnvWarnings?: string[];
}

export interface DryRunResult {
  dryRun: true;
  taskName: string;
  goal: string;
  steps: string;
  role: string;
  roleFocus?: string | null;
  rolePrompt?: string | null;
  tool: string;
  model: string | null;
  prompt: string;
  decisions: string;
  warnings: string[];
}

export interface DirectoryEntry {
  name: string;
  path: string;
  isDrive: boolean;
  isGitRepo: boolean;
  hasCrewDir: boolean;
}

export interface QuickPathItem {
  label: string;
  path: string;
}

export interface ListDirsResult {
  path: string;
  parent: string | null;
  isGitRepo: boolean;
  hasCrewDir: boolean;
  quickPaths: QuickPathItem[];
  entries: DirectoryEntry[];
}

export interface ProjectOverviewEntry {
  cwd: string;
  name: string;
  branch: string | null;
  meetings: MeetingListItem[];
  runs: RunListItem[];
}
