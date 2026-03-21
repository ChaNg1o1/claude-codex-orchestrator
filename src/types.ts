export type CodexTaskType = 'read' | 'write' | 'hybrid'

export type WorkspaceMode = 'shared' | 'isolated'

export type ExecutorKind = 'claude' | 'codex' | 'human'

export type RuntimeKind = 'tmux_acpx' | 'codex_app_server'

export type AgentSourceKind = 'direct' | 'subagent' | 'team_member' | 'job_worker'

export type ContextBudgetPolicy = 'minimal' | 'balanced' | 'expanded'

export interface AgentLineage {
  agentId: string
  parentAgentId: string | null
  rootAgentId: string
  depth: number
  sourceKind: AgentSourceKind
  roleName: string | null
}

export interface CollaborationContract {
  schemaVersion: 1
  sourceKind: AgentSourceKind
  contextBudget: ContextBudgetPolicy
  summaryPreference: 'compact'
  defaultEscalationPath: 'capsule_then_raw'
}

export interface TeamMailboxDigest {
  generatedAt: string
  teamName: string
  agentName: string | null
  taskId: string | null
  roleKey: CanonicalRoleKey | null
  totalEvents: number
  unreadLikeCount: number
  pendingShutdown: boolean
  pendingShutdownSummaries: string[]
  decisionsNeeded: string[]
  latestSummaries: string[]
  directSummaries: string[]
  broadcastSummaries: string[]
  taskSummaries: string[]
  parentNotifications: TeamParentNotificationDigest[]
  noiseSuppressedCount: number
}

export type TeamMailboxEventType =

  | 'member_launched'
  | 'member_completed'
  | 'member_failed'
  | 'member_cancelled'
  | 'message'
  | 'broadcast'
  | 'shutdown_request'
  | 'shutdown_response'

export type CanonicalRoleKey =
  | 'implement'
  | 'review'
  | 'verify'
  | 'investigate'
  | 'synthesize'
  | 'general'

export type TaskStatus =
  | 'queued'
  | 'launching'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancel_requested'
  | 'cancelled'

export type TeammateRuntimeStatus = TaskStatus | 'managed_externally'

export interface TaskArtifacts {
  taskDir: string
  requestPath: string
  promptPath: string
  preflightPath: string
  progressPath: string
  agentEventsPath: string
  paneLogPath: string
  statusPath: string
  resultPath: string
  handoffPath: string
  patchPath: string
  summaryPath: string
}

export type TaskOutcomeStatus = 'succeeded' | 'failed' | 'cancelled'

export type TaskVerificationStatus = 'passed' | 'failed' | 'not_run'

export interface TaskVerificationRecord {
  command: string
  status: TaskVerificationStatus
  details?: string | undefined
}

export interface TaskContinuationRecord {
  summary: string
  recommendedNextPrompt: string | null
  contextPaths: string[]
}

export interface TaskParentNotification {
  recipientAgentId: string
  taskId: string
  handoffPath: string
  status: TaskOutcomeStatus
  summary: string
  changedFiles: string[]
  openQuestions: string[]
  followUpSuggestions: string[]
  continuationSummary: string
  recommendedNextPrompt: string | null
  resumeHint: TaskResumeHint
}

export interface TaskResumeHint {
  resumable: boolean
  nextAction: string
}

export interface TaskCollaborationRecord {
  sourceKind: AgentSourceKind | null
  contextBudget: ContextBudgetPolicy | null
  parentAgentId: string | null
  rootAgentId: string | null
  depth: number | null
  parentNotification: TaskParentNotification | null
  resumeHint: TaskResumeHint
}

export interface TaskResultPayload {
  status: TaskOutcomeStatus
  summary: string
  errorCode?: string | undefined
  errorMessage?: string | undefined
  changedFiles?: string[] | undefined
  verification?: TaskVerificationRecord[] | undefined
  openQuestions?: string[] | undefined
  followUpSuggestions?: string[] | undefined
  continuation?: Partial<TaskContinuationRecord> | undefined
}

export interface TaskHandoffArtifact {
  schemaVersion: 1
  kind: 'cco-task-handoff'
  generatedAt: string
  task: {
    taskId: string
    title: string
    taskType: CodexTaskType
    workspaceMode: WorkspaceMode
    workspacePath: string
    blackboardVersion: number
  }
  outcome: {
    status: TaskOutcomeStatus
    summary: string
    errorCode: string | null
    errorMessage: string | null
  }
  changes: {
    changedFiles: string[]
    patchPath: string | null
  }
  verification: TaskVerificationRecord[]
  openQuestions: string[]
  followUpSuggestions: string[]
  continuation: TaskContinuationRecord
  collaboration: TaskCollaborationRecord
  context: {
    sharedContextManifestPath: string | null
    resultPath: string
    summaryPath: string
    progressPath: string
    agentEventsPath: string
    paneLogPath: string
    statusPath: string
    handoffPath: string
  }
}

export interface SharedContextCapsuleManifest {
  id: string
  title: string
  path: string
  summary: string[]
  itemCount: number
}

export interface SharedContextReferenceManifest {
  id: string
  title: string
  path: string
  note: string
}

export interface SharedContextManifest {
  schemaVersion: 1
  kind: 'cco-shared-context'
  version: number
  generatedAt: string
  source: {
    latestBlackboardPath: string
    historyBlackboardPath: string | null
  }
  retrievalPolicy: string[]
  capsules: SharedContextCapsuleManifest[]
  references: SharedContextReferenceManifest[]
}

export type ApprovalState = 'none' | 'awaiting_approval' | 'approved' | 'denied'

export interface TaskRecord {
  taskId: string
  title: string
  instructions: string
  taskType: CodexTaskType
  workspaceMode: WorkspaceMode
  status: TaskStatus
  workspacePath: string
  blackboardVersion: number
  acpxSessionName: string
  tmuxSession: string | null
  tmuxWindow: string | null
  tmuxPane: string | null
  workerPid: number | null
  executorKind: ExecutorKind | null
  runtimeKind: RuntimeKind | null
  backendThreadId: string | null
  backendTurnId: string | null
  approvalState: ApprovalState
  lastEventCursor: string | null
  resultSummary: string | null
  resultPayloadPath: string | null
  errorCode: string | null
  errorMessage: string | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface AgentTeamContext {
  teamName: string | null
  teamFilePath: string | null
  teamConfigPath: string | null
  taskListPath: string | null
  mailboxPath: string | null
  leadAgentId: string | null
  teammates: Record<string, AgentTeamMember>
}

export interface AgentTeamMember {
  name: string
  agentType: string
  color: string | null
  tmuxSessionName: string | null
  tmuxWindowName: string | null
  tmuxPaneId: string | null
  cwd: string | null
  spawnedAt: string
  taskId: string | null
  roleKey: CanonicalRoleKey | null
  executor: ExecutorKind | null
  status: TeammateRuntimeStatus | null
  backendType: string | null
}

export interface AgentFacadeMetadata {
  schemaVersion: 1
  kind: 'cco-native-agent-request'
  agentId: string
  agentType: string
  description: string | null
  prompt: string
  runInBackground: boolean
  model: string | null
  cwd: string
  taskType: CodexTaskType
  name: string | null
  teamName: string | null
  roleKey: CanonicalRoleKey | null
  executor: ExecutorKind | null
  teamGoal: string | null
  roleBrief: string | null
  planModeRequired: boolean
  color: string | null
  isSplitpane: boolean
  lineage: AgentLineage
  collaborationContract: CollaborationContract
  teamContext: AgentTeamContext | null
}

export interface AgentLifecycleUsage {
  total_tokens: number | null
  tool_uses: number | null
  duration_ms: number | null
}

interface AgentLifecycleEventBase {
  type: 'system'
  uuid: string
  session_id: string
  agent_id: string
  agent_type: string
  task_id: string
  generated_at: string
  source_kind?: AgentSourceKind | undefined
  parent_agent_id?: string | null | undefined
  root_agent_id?: string | undefined
  depth?: number | undefined
  context_budget?: ContextBudgetPolicy | undefined
}

export interface AgentTaskStartedEvent extends AgentLifecycleEventBase {
  subtype: 'task_started'
  description: string
  task_type: string
  prompt: string
}

export interface AgentTaskProgressEvent extends AgentLifecycleEventBase {
  subtype: 'task_progress'
  description: string
  status: TaskStatus
  summary: string
  usage: AgentLifecycleUsage
  tmux_session_name: string | null
  tmux_window_name: string | null
  tmux_pane_id: string | null
  recent_activity: string[]
}

export interface AgentTaskNotificationEvent extends AgentLifecycleEventBase {
  subtype: 'task_notification'
  description: string
  status: 'completed' | 'failed' | 'stopped' | 'killed' | 'cancelled'
  summary: string
  output_file: string
  usage: AgentLifecycleUsage
}

export type AgentLifecycleEvent =
  | AgentTaskStartedEvent
  | AgentTaskProgressEvent
  | AgentTaskNotificationEvent

export interface CreateTaskInput {
  taskId: string
  title: string
  instructions: string
  taskType: CodexTaskType
  workspaceMode: WorkspaceMode
  workspacePath: string
  blackboardVersion: number
  acpxSessionName: string
}

export interface FinalizeTaskInput {
  status: Extract<TaskStatus, 'succeeded' | 'failed' | 'cancelled'>
  resultSummary?: string | undefined
  resultPayloadPath?: string | undefined
  errorCode?: string | undefined
  errorMessage?: string | undefined
}

export interface BlackboardState {
  version: number
  latestPath: string | null
  updatedAt: string
}

export interface RoleRoutingEntry {
  executor: ExecutorKind
  updatedAt?: string | undefined
}

export interface RoleRoutingConfig {
  schemaVersion: 1
  defaultTeamName: string
  roles: Partial<Record<CanonicalRoleKey, RoleRoutingEntry>>
}

export interface TeamRuntimeMember {
  name: string
  agentId: string
  agentType: string
  roleKey: CanonicalRoleKey | null
  executor: ExecutorKind | null
  description: string | null
  model: string | null
  prompt: string | null
  planModeRequired: boolean
  color: string | null
  isSplitpane: boolean
  joinedAt: string
  cwd: string
  subscriptions: string[]
  backendType: string | null
  taskId: string
  taskType: CodexTaskType
  status: TeammateRuntimeStatus
  sourceKind: AgentSourceKind
  parentAgentId: string | null
  rootAgentId: string
  depth: number
  contextBudget: ContextBudgetPolicy
  tmuxSessionName: string | null
  tmuxWindowName: string | null
  tmuxPaneId: string | null
  launchedAt: string
  updatedAt: string
}

export interface TeamRuntimeConfig {
  schemaVersion: 1
  projectRoot: string
  teamName: string
  goal: string | null
  lead: {
    name: string
    agentId: string
  }
  members: TeamRuntimeMember[]
  updatedAt: string
}

export interface TeamTaskListItem {
  taskId: string
  title: string
  assignedTo: string
  roleKey: CanonicalRoleKey | null
  executor: ExecutorKind | null
  taskType: CodexTaskType
  status: TaskStatus
  workspacePath: string
  handoffPath: string | null
  summary: string | null
  createdAt: string
  updatedAt: string
}

export interface TeamTaskList {
  schemaVersion: 1
  teamName: string
  items: TeamTaskListItem[]
  updatedAt: string
}

export interface TeamMailboxEvent {
  schemaVersion: 1
  eventId: string
  teamName: string
  type: TeamMailboxEventType
  from: string
  fromAgentId: string | null
  to: string | null
  toAgentId: string | null
  roleKey: CanonicalRoleKey | null
  executor: ExecutorKind | null
  taskId: string | null
  summary: string | null
  content: string | null
  requestId: string | null
  approve: boolean | null
  tmuxSessionName: string | null
  tmuxWindowName: string | null
  tmuxPaneId: string | null
  handoffPath: string | null
  parentNotification: TaskParentNotification | null
  createdAt: string
}

export interface TeamParentNotificationDigest {
  eventId: string
  from: string
  to: string
  taskId: string
  status: TaskOutcomeStatus
  summary: string
  handoffPath: string
  changedFiles: string[]
  openQuestions: string[]
  followUpSuggestions: string[]
  continuationSummary: string
  recommendedNextPrompt: string | null
  resumeHint: TaskResumeHint
  createdAt?: string | undefined
}

export type PrepareCommand = string[]

export interface WorkspacePlan {
  workspaceMode: WorkspaceMode
  workspacePath: string
  prepareCommands: PrepareCommand[]
}
