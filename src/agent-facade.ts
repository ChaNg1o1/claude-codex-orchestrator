import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type {
  AgentFacadeMetadata,
  AgentSourceKind,
  AgentTeamMember,
  AgentTeamContext,
  AgentLifecycleEvent,
  AgentLifecycleUsage,
  AgentTaskNotificationEvent,
  AgentTaskProgressEvent,
  AgentTaskStartedEvent,
  AgentLineage,
  CanonicalRoleKey,
  CollaborationContract,
  ContextBudgetPolicy,
  CodexTaskType,
  ExecutorKind,
  TaskArtifacts,
  TaskStatus,
} from './types.js'

interface AgentEventTaskRef {
  taskId: string
  title: string
  taskType: CodexTaskType
  acpxSessionName: string
  tmuxSession: string | null
  tmuxWindow: string | null
  tmuxPane: string | null
}

export interface AgentProgressSnapshotInput {
  status: TaskStatus
  summary: string
  usage?: Partial<AgentLifecycleUsage> | undefined
  recentActivity?: string[] | undefined
  tmuxSessionName?: string | null | undefined
  tmuxWindowName?: string | null | undefined
  tmuxPaneId?: string | null | undefined
  generatedAt?: string | undefined
}

export interface AgentNotificationInput {
  status: AgentTaskNotificationEvent['status']
  summary: string
  outputFile: string
  usage?: Partial<AgentLifecycleUsage> | undefined
  generatedAt?: string | undefined
}

export const DEFAULT_AGENT_TYPE = 'general-purpose'

const READ_HINTS = [
  'review',
  'read',
  'research',
  'investigate',
  'analysis',
  'analyze',
  'audit',
  'inspect',
  'trace',
]

const WRITE_HINTS = [
  'write',
  'edit',
  'implement',
  'fix',
  'patch',
  'refactor',
  'code',
  'build',
]

export function createAgentFacadeMetadata(input: {
  agentId: string
  agentType: string | null | undefined
  description: string | null | undefined
  prompt: string
  runInBackground: boolean
  model: string | null | undefined
  cwd: string
  taskType: CodexTaskType
  name?: string | null | undefined
  teamName?: string | null | undefined
  roleKey?: CanonicalRoleKey | null | undefined
  executor?: ExecutorKind | null | undefined
  teamGoal?: string | null | undefined
  roleBrief?: string | null | undefined
  planModeRequired?: boolean | undefined
  color?: string | null | undefined
  isSplitpane?: boolean | undefined
  lineage?: Partial<AgentLineage> | null | undefined
  collaborationContract?: Partial<CollaborationContract> | null | undefined
  teamContext?: AgentTeamContext | null | undefined
}): AgentFacadeMetadata {
  const teamName = normalizeNullableText(input.teamName)
  const name = normalizeNullableText(input.name)
  const lineage = normalizeLineage(input.agentId, input.lineage, input.roleKey)
  const collaborationContract = normalizeCollaborationContract(
    input.collaborationContract,
    input.roleKey,
    lineage.sourceKind
  )

  return {
    schemaVersion: 1,
    kind: 'cco-native-agent-request',
    agentId: input.agentId,
    agentType: normalizeAgentType(input.agentType),
    description: normalizeNullableText(input.description),
    prompt: input.prompt.trim(),
    runInBackground: input.runInBackground,
    model: normalizeNullableText(input.model),
    cwd: path.resolve(input.cwd),
    taskType: input.taskType,
    name,
    teamName,
    roleKey: input.roleKey ?? null,
    executor: input.executor ?? null,
    teamGoal: normalizeNullableText(input.teamGoal),
    roleBrief: normalizeNullableText(input.roleBrief),
    planModeRequired: input.planModeRequired ?? false,
    color: normalizeNullableText(input.color) ?? deriveTeammateColor(teamName, name),
    isSplitpane: input.isSplitpane ?? false,
    lineage,
    collaborationContract,
    teamContext: normalizeTeamContext(input.teamContext, teamName),
  }
}

export function readAgentFacadeMetadata(requestPath: string): AgentFacadeMetadata | null {
  if (!existsSync(requestPath)) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(requestPath, 'utf8'))
  } catch {
    return null
  }

  if (!isRecord(parsed) || !isRecord(parsed.agentFacade)) {
    return null
  }

  return hydrateAgentFacadeMetadata(parsed.agentFacade)
}

export function updateAgentFacadeMetadata(
  requestPath: string,
  updater: (current: AgentFacadeMetadata) => AgentFacadeMetadata
): AgentFacadeMetadata | null {
  if (!existsSync(requestPath)) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(requestPath, 'utf8'))
  } catch {
    return null
  }

  if (!isRecord(parsed) || !isRecord(parsed.agentFacade)) {
    return null
  }

  const current = hydrateAgentFacadeMetadata(parsed.agentFacade)
  if (!current) {
    return null
  }

  const updated = updater(current)
  parsed.agentFacade = updated
  atomicWrite(requestPath, `${JSON.stringify(parsed, null, 2)}\n`)
  return updated
}

export function readAgentLifecycleEvents(agentEventsPath: string): AgentLifecycleEvent[] {
  if (!existsSync(agentEventsPath)) {
    return []
  }

  const lines = readFileSync(agentEventsPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  const events: AgentLifecycleEvent[] = []
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as AgentLifecycleEvent
      if (parsed && typeof parsed === 'object' && typeof parsed.subtype === 'string') {
        events.push(parsed)
      }
    } catch {
      // ignore malformed event lines
    }
  }

  return events
}

export function appendAgentTaskStartedEvent(input: {
  artifacts: TaskArtifacts
  task: AgentEventTaskRef
  metadata: AgentFacadeMetadata
  generatedAt?: string | undefined
}): AgentTaskStartedEvent {
  const event: AgentTaskStartedEvent = {
    type: 'system',
    subtype: 'task_started',
    uuid: randomUUID(),
    session_id: input.task.acpxSessionName,
    agent_id: input.metadata.agentId,
    agent_type: input.metadata.agentType,
    task_id: input.task.taskId,
    generated_at: input.generatedAt ?? new Date().toISOString(),
    source_kind: input.metadata.lineage.sourceKind,
    parent_agent_id: input.metadata.lineage.parentAgentId,
    root_agent_id: input.metadata.lineage.rootAgentId,
    depth: input.metadata.lineage.depth,
    context_budget: input.metadata.collaborationContract.contextBudget,
    description: input.metadata.description ?? input.task.title,
    task_type: input.task.taskType,
    prompt: input.metadata.prompt,
  }

  appendAgentLifecycleEvent(input.artifacts, event)
  return event
}

export function appendAgentTaskProgressEvent(input: {
  artifacts: TaskArtifacts
  task: AgentEventTaskRef
  metadata: AgentFacadeMetadata
  snapshot: AgentProgressSnapshotInput
}): AgentTaskProgressEvent {
  const event: AgentTaskProgressEvent = {
    type: 'system',
    subtype: 'task_progress',
    uuid: randomUUID(),
    session_id: input.task.acpxSessionName,
    agent_id: input.metadata.agentId,
    agent_type: input.metadata.agentType,
    task_id: input.task.taskId,
    generated_at: input.snapshot.generatedAt ?? new Date().toISOString(),
    source_kind: input.metadata.lineage.sourceKind,
    parent_agent_id: input.metadata.lineage.parentAgentId,
    root_agent_id: input.metadata.lineage.rootAgentId,
    depth: input.metadata.lineage.depth,
    context_budget: input.metadata.collaborationContract.contextBudget,
    description: input.metadata.description ?? input.task.title,
    status: input.snapshot.status,
    summary: input.snapshot.summary,
    usage: normalizeUsage(input.snapshot.usage),
    tmux_session_name: input.snapshot.tmuxSessionName ?? input.task.tmuxSession,
    tmux_window_name: input.snapshot.tmuxWindowName ?? input.task.tmuxWindow,
    tmux_pane_id: input.snapshot.tmuxPaneId ?? input.task.tmuxPane,
    recent_activity: uniqueStrings(input.snapshot.recentActivity ?? [input.snapshot.summary]),
  }

  appendAgentLifecycleEvent(input.artifacts, event)
  return event
}

export function appendAgentTaskNotificationEvent(input: {
  artifacts: TaskArtifacts
  task: AgentEventTaskRef
  metadata: AgentFacadeMetadata
  notification: AgentNotificationInput
}): AgentTaskNotificationEvent {
  const event: AgentTaskNotificationEvent = {
    type: 'system',
    subtype: 'task_notification',
    uuid: randomUUID(),
    session_id: input.task.acpxSessionName,
    agent_id: input.metadata.agentId,
    agent_type: input.metadata.agentType,
    task_id: input.task.taskId,
    generated_at: input.notification.generatedAt ?? new Date().toISOString(),
    source_kind: input.metadata.lineage.sourceKind,
    parent_agent_id: input.metadata.lineage.parentAgentId,
    root_agent_id: input.metadata.lineage.rootAgentId,
    depth: input.metadata.lineage.depth,
    context_budget: input.metadata.collaborationContract.contextBudget,
    description: input.metadata.description ?? input.task.title,
    status: input.notification.status,
    summary: input.notification.summary,
    output_file: input.notification.outputFile,
    usage: normalizeUsage(input.notification.usage),
  }

  appendAgentLifecycleEvent(input.artifacts, event)
  return event
}

export function buildAgentTitle(description: string | null | undefined, prompt: string): string {
  const normalizedDescription = normalizeNullableText(description)
  if (normalizedDescription) {
    return normalizedDescription
  }

  const firstLine = prompt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)

  if (!firstLine) {
    return 'Delegated Codex task'
  }

  return firstLine.length <= 72 ? firstLine : `${firstLine.slice(0, 69)}...`
}

export function inferTaskTypeFromAgentInput(input: {
  agentType?: string | null | undefined
  prompt: string
}): CodexTaskType {
  const haystack = `${input.agentType ?? ''}\n${input.prompt}`.toLowerCase()

  if (WRITE_HINTS.some((hint) => haystack.includes(hint))) {
    return 'write'
  }

  if (READ_HINTS.some((hint) => haystack.includes(hint))) {
    return 'read'
  }

  return 'hybrid'
}

export function mapTaskStatusToAgentNotificationStatus(status: TaskStatus): AgentTaskNotificationEvent['status'] {
  switch (status) {
    case 'succeeded':
      return 'completed'
    case 'cancelled':
      return 'cancelled'
    case 'cancel_requested':
      return 'stopped'
    default:
      return 'failed'
  }
}

function appendAgentLifecycleEvent(artifacts: TaskArtifacts, event: AgentLifecycleEvent): void {
  mkdirSync(path.dirname(artifacts.agentEventsPath), { recursive: true })
  appendFileSync(artifacts.agentEventsPath, `${JSON.stringify(event)}\n`)
}

function normalizeUsage(raw: Partial<AgentLifecycleUsage> | undefined): AgentLifecycleUsage {
  return {
    total_tokens: typeof raw?.total_tokens === 'number' ? raw.total_tokens : null,
    tool_uses: typeof raw?.tool_uses === 'number' ? raw.tool_uses : null,
    duration_ms: typeof raw?.duration_ms === 'number' ? raw.duration_ms : null,
  }
}

function normalizeLineage(
  agentId: string,
  value: Partial<AgentLineage> | null | undefined,
  roleKey: CanonicalRoleKey | null | undefined
): AgentLineage {
  const roleName = typeof value?.roleName === 'string' && value.roleName.trim()
    ? value.roleName.trim()
    : (roleKey ?? null)

  const depth = typeof value?.depth === 'number' && Number.isFinite(value.depth) && value.depth >= 0
    ? Math.floor(value.depth)
    : 0

  return {
    agentId,
    parentAgentId:
      typeof value?.parentAgentId === 'string' && value.parentAgentId.trim()
        ? value.parentAgentId.trim()
        : null,
    rootAgentId:
      typeof value?.rootAgentId === 'string' && value.rootAgentId.trim()
        ? value.rootAgentId.trim()
        : agentId,
    depth,
    sourceKind: normalizeSourceKind(value?.sourceKind, depth),
    roleName,
  }
}

function normalizeCollaborationContract(
  value: Partial<CollaborationContract> | null | undefined,
  roleKey: CanonicalRoleKey | null | undefined,
  sourceKind: AgentSourceKind
): CollaborationContract {
  return {
    schemaVersion: 1,
    sourceKind,
    contextBudget: normalizeContextBudget(value?.contextBudget, roleKey, sourceKind),
    summaryPreference: 'compact',
    defaultEscalationPath: 'capsule_then_raw',
  }
}

function normalizeSourceKind(
  value: unknown,
  depth: number | null
): 'direct' | 'subagent' | 'team_member' | 'job_worker' {
  if (value === 'direct' || value === 'subagent' || value === 'team_member' || value === 'job_worker') {
    return value
  }

  if (typeof depth === 'number' && depth > 0) {
    return 'subagent'
  }

  return 'direct'
}

function normalizeContextBudget(
  value: unknown,
  roleKey: CanonicalRoleKey | null | undefined,
  sourceKind: AgentSourceKind
): ContextBudgetPolicy {
  if (value === 'minimal' || value === 'balanced' || value === 'expanded') {
    return value
  }

  if (sourceKind === 'job_worker') {
    return 'minimal'
  }

  if (roleKey === 'review' || roleKey === 'verify') {
    return 'minimal'
  }

  if (roleKey === 'investigate' || roleKey === 'synthesize') {
    return 'balanced'
  }

  return 'balanced'
}

function normalizeAgentType(value: string | null | undefined): string {
  return normalizeNullableText(value) ?? DEFAULT_AGENT_TYPE
}

function normalizeNullableText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null
  }

  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function normalizeTeamContext(
  value: AgentTeamContext | null | undefined,
  fallbackTeamName: string | null = null
): AgentTeamContext | null {
  if (!value) {
    return null
  }

  return {
    teamName: normalizeNullableText(value.teamName) ?? fallbackTeamName,
    teamFilePath: normalizeNullableText(value.teamFilePath),
    teamConfigPath: normalizeNullableText(value.teamConfigPath),
    taskListPath: normalizeNullableText(value.taskListPath),
    mailboxPath: normalizeNullableText(value.mailboxPath),
    leadAgentId: normalizeNullableText(value.leadAgentId),
    teammates: normalizeTeamMembers(value.teammates),
  }
}

function normalizeTeamMembers(
  value: Record<string, AgentTeamMember> | null | undefined
): Record<string, AgentTeamMember> {
  if (!value || !isRecord(value)) {
    return {}
  }

  const teammates: Record<string, AgentTeamMember> = {}

  for (const [key, teammate] of Object.entries(value)) {
    if (!isRecord(teammate) || typeof teammate.name !== 'string') {
      continue
    }

    teammates[key] = {
      name: teammate.name.trim(),
      agentType: normalizeAgentType(
        typeof teammate.agentType === 'string' ? teammate.agentType : null
      ),
      color: normalizeNullableText(
        typeof teammate.color === 'string' ? teammate.color : null
      ),
      tmuxSessionName: normalizeNullableText(
        typeof teammate.tmuxSessionName === 'string' ? teammate.tmuxSessionName : null
      ),
      tmuxWindowName: normalizeNullableText(
        typeof teammate.tmuxWindowName === 'string' ? teammate.tmuxWindowName : null
      ),
      tmuxPaneId: normalizeNullableText(
        typeof teammate.tmuxPaneId === 'string' ? teammate.tmuxPaneId : null
      ),
      cwd: normalizeNullableText(typeof teammate.cwd === 'string' ? teammate.cwd : null),
      spawnedAt: normalizeTimestamp(
        typeof teammate.spawnedAt === 'string' || typeof teammate.spawnedAt === 'number'
          ? teammate.spawnedAt
          : null
      ),
      taskId: normalizeNullableText(
        typeof teammate.taskId === 'string' ? teammate.taskId : null
      ),
      roleKey: isCanonicalRoleKey(teammate.roleKey) ? teammate.roleKey : null,
      executor: isExecutorKind(teammate.executor) ? teammate.executor : null,
      status:
        typeof teammate.status === 'string'
          ? teammate.status
          : null,
      backendType: normalizeNullableText(
        typeof teammate.backendType === 'string' ? teammate.backendType : null
      ),
    }
  }

  return teammates
}

function normalizeTimestamp(value: string | number | null): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString()
  }

  const normalized = typeof value === 'string' ? normalizeNullableText(value) : null
  return normalized ?? new Date(0).toISOString()
}

function deriveTeammateColor(teamName: string | null, name: string | null): string | null {
  if (!teamName || !name) {
    return null
  }

  const palette = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'magenta']
  const seed = `${teamName}:${name}`
  let hash = 0
  for (const char of seed) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  }

  return palette[hash % palette.length] ?? 'cyan'
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []

  for (const value of values) {
    const normalized = value.trim()
    if (!normalized || seen.has(normalized)) {
      continue
    }

    seen.add(normalized)
    result.push(normalized)
  }

  return result
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null
}

function isCodexTaskType(value: unknown): value is CodexTaskType {
  return value === 'read' || value === 'write' || value === 'hybrid'
}

function isCanonicalRoleKey(value: unknown): value is CanonicalRoleKey {
  return (
    value === 'implement' ||
    value === 'review' ||
    value === 'verify' ||
    value === 'investigate' ||
    value === 'synthesize' ||
    value === 'general'
  )
}

function isExecutorKind(value: unknown): value is ExecutorKind {
  return value === 'claude' || value === 'codex' || value === 'human'
}

function isAgentSourceKind(value: unknown): value is AgentSourceKind {
  return value === 'direct' || value === 'subagent' || value === 'team_member' || value === 'job_worker'
}

function isContextBudgetPolicy(value: unknown): value is ContextBudgetPolicy {
  return value === 'minimal' || value === 'balanced' || value === 'expanded'
}

function hydrateAgentFacadeMetadata(raw: Record<string, unknown>): AgentFacadeMetadata | null {
  if (raw.kind !== 'cco-native-agent-request' || raw.schemaVersion !== 1) {
    return null
  }

  if (
    typeof raw.agentId !== 'string' ||
    typeof raw.agentType !== 'string' ||
    typeof raw.prompt !== 'string' ||
    typeof raw.runInBackground !== 'boolean' ||
    typeof raw.cwd !== 'string'
  ) {
    return null
  }

  const taskType = isCodexTaskType(raw.taskType)
    ? raw.taskType
    : inferTaskTypeFromAgentInput({
        agentType: raw.agentType,
        prompt: raw.prompt,
      })

  const teamContext = isRecord(raw.teamContext)
    ? normalizeTeamContext(
        {
          teamName:
            typeof raw.teamContext.teamName === 'string'
              ? raw.teamContext.teamName
              : typeof raw.teamName === 'string'
                ? raw.teamName
                : null,
          teamFilePath:
            typeof raw.teamContext.teamFilePath === 'string' ? raw.teamContext.teamFilePath : null,
          teamConfigPath:
            typeof raw.teamContext.teamConfigPath === 'string' ? raw.teamContext.teamConfigPath : null,
          taskListPath:
            typeof raw.teamContext.taskListPath === 'string' ? raw.teamContext.taskListPath : null,
          mailboxPath:
            typeof raw.teamContext.mailboxPath === 'string' ? raw.teamContext.mailboxPath : null,
          leadAgentId:
            typeof raw.teamContext.leadAgentId === 'string' ? raw.teamContext.leadAgentId : null,
          teammates: isRecord(raw.teamContext.teammates)
            ? (raw.teamContext.teammates as Record<string, AgentTeamMember>)
            : {},
        },
        typeof raw.teamName === 'string' ? raw.teamName : null
      )
    : null

  const lineage = isRecord(raw.lineage)
    ? ({
        ...(typeof raw.lineage.parentAgentId === 'string'
          ? { parentAgentId: raw.lineage.parentAgentId }
          : {}),
        ...(typeof raw.lineage.rootAgentId === 'string'
          ? { rootAgentId: raw.lineage.rootAgentId }
          : {}),
        ...(typeof raw.lineage.depth === 'number' ? { depth: raw.lineage.depth } : {}),
        ...(isAgentSourceKind(raw.lineage.sourceKind)
          ? { sourceKind: raw.lineage.sourceKind }
          : {}),
        ...(typeof raw.lineage.roleName === 'string' ? { roleName: raw.lineage.roleName } : {}),
      } satisfies Partial<AgentLineage>)
    : null

  const collaborationContract = isRecord(raw.collaborationContract)
    ? ({
        ...(isAgentSourceKind(raw.collaborationContract.sourceKind)
          ? { sourceKind: raw.collaborationContract.sourceKind }
          : {}),
        ...(isContextBudgetPolicy(raw.collaborationContract.contextBudget)
          ? { contextBudget: raw.collaborationContract.contextBudget }
          : {}),
      } satisfies Partial<CollaborationContract>)
    : null

  return createAgentFacadeMetadata({
    agentId: raw.agentId,
    agentType: raw.agentType,
    description: typeof raw.description === 'string' ? raw.description : null,
    prompt: raw.prompt,
    runInBackground: raw.runInBackground,
    model: typeof raw.model === 'string' ? raw.model : null,
    cwd: raw.cwd,
    taskType,
    name: typeof raw.name === 'string' ? raw.name : null,
    teamName: typeof raw.teamName === 'string' ? raw.teamName : null,
    roleKey: isCanonicalRoleKey(raw.roleKey) ? raw.roleKey : null,
    executor: isExecutorKind(raw.executor) ? raw.executor : null,
    teamGoal: typeof raw.teamGoal === 'string' ? raw.teamGoal : null,
    roleBrief: typeof raw.roleBrief === 'string' ? raw.roleBrief : null,
    planModeRequired: raw.planModeRequired === true,
    color: typeof raw.color === 'string' ? raw.color : null,
    isSplitpane: raw.isSplitpane === true,
    lineage,
    collaborationContract,
    teamContext,
  })
}

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}
