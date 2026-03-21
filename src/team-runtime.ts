import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import {
  resolveTeamRuntimeConfigPath,
  resolveTeamRuntimeDir,
  resolveTeamRuntimeMailboxPath,
  resolveTeamRuntimeTaskListPath,
} from './paths.js'
import type {
  AgentFacadeMetadata,
  AgentTeamContext,
  AgentTeamMember,
  CanonicalRoleKey,
  CodexTaskType,
  ContextBudgetPolicy,
  ExecutorKind,
  TaskHandoffArtifact,
  TaskParentNotification,
  TaskRecord,
  TeamMailboxDigest,
  TeamMailboxEvent,
  TeamParentNotificationDigest,
  TeamRuntimeConfig,
  TeamRuntimeMember,
  TeamTaskList,
  TeamTaskListItem,
  TeammateRuntimeStatus,
} from './types.js'

export interface TeamMailboxReadOptions {
  agentName?: string | null | undefined
  since?: string | null | undefined
  limit?: number | undefined
  taskId?: string | null | undefined
  roleKey?: CanonicalRoleKey | null | undefined
}

export interface TeamRuntimeSnapshot {
  context: AgentTeamContext
  config: TeamRuntimeConfig
  taskList: TeamTaskList
  mailbox: TeamMailboxEvent[]
}

interface TeamMailboxEventInput {
  schemaVersion?: 1 | undefined
  eventId?: string | null | undefined
  teamName?: string | null | undefined
  type: TeamMailboxEvent['type']
  from: string
  to?: string | null | undefined
  roleKey?: CanonicalRoleKey | null | undefined
  executor?: ExecutorKind | null | undefined
  taskId?: string | null | undefined
  summary?: string | null | undefined
  content?: string | null | undefined
  requestId?: string | null | undefined
  approve?: boolean | null | undefined
  tmuxSessionName?: string | null | undefined
  tmuxWindowName?: string | null | undefined
  tmuxPaneId?: string | null | undefined
  handoffPath?: string | null | undefined
  parentNotification?: TaskParentNotification | null | undefined
  createdAt?: string | undefined
}

export const TEAM_LEAD_NAME = 'team-lead'
const TEAM_LEAD_AGENT_ID = 'team-lead'
const DEFAULT_MAILBOX_LIMIT = 50

export function ensureTeamRuntime(
  projectRoot: string,
  teamName: string,
  goal: string | null = null
): AgentTeamContext {
  const runtimeDir = resolveTeamRuntimeDir(projectRoot, teamName)
  mkdirSync(runtimeDir, { recursive: true })

  const config = loadTeamRuntimeConfig(projectRoot, teamName, goal)
  const taskList = loadTeamTaskList(projectRoot, teamName)
  const configPath = resolveTeamRuntimeConfigPath(projectRoot, teamName)
  const taskListPath = resolveTeamRuntimeTaskListPath(projectRoot, teamName)
  const mailboxPath = resolveTeamRuntimeMailboxPath(projectRoot, teamName)

  atomicWrite(configPath, `${JSON.stringify(config, null, 2)}\n`)
  atomicWrite(taskListPath, `${JSON.stringify(taskList, null, 2)}\n`)
  if (!existsSync(mailboxPath)) {
    writeFileSync(mailboxPath, '', 'utf8')
  }

  return buildAgentTeamContext(projectRoot, teamName, config)
}

export function loadTeamRuntimeSnapshot(
  projectRoot: string,
  teamName: string,
  goal: string | null = null
): TeamRuntimeSnapshot {
  const context = ensureTeamRuntime(projectRoot, teamName, goal)
  const config = loadTeamRuntimeConfig(projectRoot, teamName, goal)
  const taskList = loadTeamTaskList(projectRoot, teamName)
  const mailbox = readTeamMailboxEvents(projectRoot, teamName)

  return {
    context: buildAgentTeamContext(projectRoot, teamName, config),
    config,
    taskList,
    mailbox,
  }
}

export function buildTeamMailboxDigest(
  projectRoot: string,
  teamName: string,
  options: TeamMailboxReadOptions = {}
): TeamMailboxDigest {
  const events = readTeamMailboxEvents(projectRoot, teamName, options)
  const agentName = normalizeNullableText(options.agentName)
  const taskId = normalizeNullableText(options.taskId)
  const roleKey = options.roleKey ?? null
  const pendingShutdownEvents = resolvePendingShutdownEvents(events)
  const pendingShutdownKeys = new Set(
    pendingShutdownEvents.map((event) => shutdownEventKey(event)).filter((key): key is string => Boolean(key))
  )
  const directSummaries = uniqueStrings(
    prioritizeDigestEvents(events.filter((event) => isDirectDigestEvent(event, pendingShutdownKeys)))
      .map((event) => summarizeDigestEvent(event))
      .filter(Boolean)
  ).slice(0, 6)
  const broadcastSummaries = uniqueStrings(
    prioritizeDigestEvents(events.filter((event) => event.type === 'broadcast'))
      .map((event) => summarizeDigestEvent(event))
      .filter(Boolean)
  ).slice(0, 4)
  const taskEventSummaries = summarizeTaskDigestEvents(events)
  const parentNotifications = summarizeParentNotifications(events)
  const latestSummaries = uniqueStrings([
    ...pendingShutdownEvents.map((event) => summarizeDigestEvent(event)),
    ...directSummaries,
    ...taskEventSummaries,
    ...broadcastSummaries,
  ]).slice(0, 8)

  return {
    generatedAt: new Date().toISOString(),
    teamName,
    agentName,
    taskId,
    roleKey,
    totalEvents: events.length,
    unreadLikeCount: events.filter((event) => event.to === null || (agentName ? event.to === agentName : true)).length,
    pendingShutdown: pendingShutdownEvents.length > 0,
    pendingShutdownSummaries: uniqueStrings(
      pendingShutdownEvents.map((event) => summarizeDigestEvent(event))
    ).slice(0, 6),
    decisionsNeeded: uniqueStrings(
      pendingShutdownEvents.map((event) => summarizeDigestEvent(event))
    ).slice(0, 6),
    latestSummaries,
    directSummaries,
    broadcastSummaries,
    taskSummaries: taskEventSummaries,
    parentNotifications,
    noiseSuppressedCount: Math.max(0, countTaskDigestCandidates(events) - taskEventSummaries.length),
  }
}

export function readTeamMailboxEvents(
  projectRoot: string,
  teamName: string,
  options: TeamMailboxReadOptions = {}
): TeamMailboxEvent[] {
  const context = ensureTeamRuntime(projectRoot, teamName)
  if (!context.mailboxPath || !existsSync(context.mailboxPath)) {
    return []
  }

  const sinceMs = normalizeSinceTimestamp(options.since)
  const limit = options.limit && options.limit > 0 ? options.limit : DEFAULT_MAILBOX_LIMIT
  const agentName = normalizeNullableText(options.agentName)
  const taskId = normalizeNullableText(options.taskId)
  const roleKey = options.roleKey ?? null
  const events = readFileSync(context.mailboxPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const parsed = JSON.parse(line) as TeamMailboxEventInput
        return [normalizeMailboxEvent(teamName, parsed)]
      } catch {
        return []
      }
    })
    .filter((event) => {
      if (sinceMs !== null && Date.parse(event.createdAt) < sinceMs) {
        return false
      }

      if (!agentName) {
        if (taskId && event.taskId && event.taskId !== taskId) {
          return false
        }

        if (roleKey && event.roleKey && event.roleKey !== roleKey) {
          return false
        }

        return true
      }

      if (!(event.to === null || event.to === agentName || event.from === agentName)) {
        return false
      }

      if (taskId && event.taskId && event.taskId !== taskId) {
        return false
      }

      if (roleKey && event.roleKey && event.roleKey !== roleKey) {
        return false
      }

      return true
    })

  return events.slice(-limit)
}

export function appendTeamMailboxEvent(
  projectRoot: string,
  teamName: string,
  event: TeamMailboxEventInput
): TeamMailboxEvent {
  const context = ensureTeamRuntime(projectRoot, teamName)
  const normalized = normalizeMailboxEvent(teamName, event)
  appendFileSync(context.mailboxPath as string, `${JSON.stringify(normalized)}\n`)
  return normalized
}

export function recordManagedTeammateRoute(input: {
  projectRoot: string
  metadata: AgentFacadeMetadata
  executor: ExecutorKind
}): AgentTeamContext | null {
  if (!input.metadata.teamName || !input.metadata.name) {
    return input.metadata.teamContext
  }

  const now = new Date().toISOString()
  const snapshot = loadTeamRuntimeSnapshot(
    input.projectRoot,
    input.metadata.teamName,
    input.metadata.teamGoal
  )

  const existingMember = snapshot.config.members.find(
    (member) => member.agentId === input.metadata.agentId || member.name === input.metadata.name
  )
  const nextMember: TeamRuntimeMember = {
    ...(existingMember ?? {
      name: input.metadata.name,
      agentId: input.metadata.agentId,
      joinedAt: now,
      launchedAt: now,
      status: 'managed_externally',
    }),
    name: input.metadata.name,
    agentId: input.metadata.agentId,
    agentType: input.metadata.agentType,
    roleKey: input.metadata.roleKey,
    executor: input.executor,
    description: input.metadata.description,
    model: input.metadata.model,
    prompt: input.metadata.prompt,
    planModeRequired: input.metadata.planModeRequired,
    color: input.metadata.color,
    isSplitpane: false,
    cwd: input.metadata.cwd,
    subscriptions: existingMember?.subscriptions ?? [],
    backendType: `${input.executor}-managed`,
    taskId: existingMember?.taskId ?? `external:${input.metadata.agentId}`,
    taskType: input.metadata.taskType,
    status: 'managed_externally',
    sourceKind: input.metadata.lineage.sourceKind,
    parentAgentId: input.metadata.lineage.parentAgentId,
    rootAgentId: input.metadata.lineage.rootAgentId,
    depth: input.metadata.lineage.depth,
    contextBudget: input.metadata.collaborationContract.contextBudget,
    tmuxSessionName: null,
    tmuxWindowName: null,
    tmuxPaneId: null,
    updatedAt: now,
  }

  writeTeamRuntimeConfig(
    input.projectRoot,
    input.metadata.teamName,
    {
      ...snapshot.config,
      goal: input.metadata.teamGoal,
      members: upsertMember(snapshot.config.members, nextMember),
      updatedAt: now,
    }
  )

  appendTeamMailboxEvent(input.projectRoot, input.metadata.teamName, {
    type: 'member_launched',
    from: input.metadata.name,
    to: TEAM_LEAD_NAME,
    roleKey: input.metadata.roleKey,
    executor: input.executor,
    taskId: nextMember.taskId,
    summary: `${input.metadata.name} routed to ${input.executor}`,
    content: input.metadata.roleBrief ?? input.metadata.prompt,
    createdAt: now,
  })

  return buildAgentTeamContext(
    input.projectRoot,
    input.metadata.teamName,
    loadTeamRuntimeConfig(input.projectRoot, input.metadata.teamName, input.metadata.teamGoal)
  )
}

export function recordTeamMemberLaunch(input: {
  projectRoot: string
  metadata: AgentFacadeMetadata
  task: TaskRecord
  tmux: {
    sessionName: string | null
    windowName: string | null
    paneId: string | null
  }
  handoffPath: string
}): void {
  if (!input.metadata.teamName || !input.metadata.name) {
    return
  }

  const now = new Date().toISOString()
  const snapshot = loadTeamRuntimeSnapshot(
    input.projectRoot,
    input.metadata.teamName,
    input.metadata.teamGoal
  )
  const existingMember = snapshot.config.members.find(
    (member) => member.agentId === input.metadata.agentId || member.name === input.metadata.name
  )

  const member: TeamRuntimeMember = {
    ...(existingMember ?? {
      name: input.metadata.name,
      agentId: input.metadata.agentId,
      joinedAt: input.task.createdAt,
      launchedAt: input.task.createdAt,
      status: input.task.status,
    }),
    name: input.metadata.name,
    agentId: input.metadata.agentId,
    agentType: input.metadata.agentType,
    roleKey: input.metadata.roleKey,
    executor: input.metadata.executor,
    description: input.metadata.description,
    model: input.metadata.model,
    prompt: input.metadata.prompt,
    planModeRequired: input.metadata.planModeRequired,
    color: input.metadata.color,
    isSplitpane: input.metadata.isSplitpane,
    cwd: input.metadata.cwd,
    subscriptions: existingMember?.subscriptions ?? [],
    backendType: 'codex',
    taskId: input.task.taskId,
    taskType: input.task.taskType,
    status: input.task.status,
    sourceKind: input.metadata.lineage.sourceKind,
    parentAgentId: input.metadata.lineage.parentAgentId,
    rootAgentId: input.metadata.lineage.rootAgentId,
    depth: input.metadata.lineage.depth,
    contextBudget: input.metadata.collaborationContract.contextBudget,
    tmuxSessionName: input.tmux.sessionName,
    tmuxWindowName: input.tmux.windowName,
    tmuxPaneId: input.tmux.paneId,
    updatedAt: now,
  }

  writeTeamRuntimeConfig(input.projectRoot, input.metadata.teamName, {
    ...snapshot.config,
    goal: input.metadata.teamGoal,
    members: upsertMember(snapshot.config.members, member),
    updatedAt: now,
  })

  const taskItem: TeamTaskListItem = {
    taskId: input.task.taskId,
    title: input.task.title,
    assignedTo: input.metadata.name,
    roleKey: input.metadata.roleKey,
    executor: input.metadata.executor,
    taskType: input.task.taskType,
    status: input.task.status,
    workspacePath: input.task.workspacePath,
    handoffPath: input.handoffPath,
    summary: null,
    createdAt: input.task.createdAt,
    updatedAt: now,
  }

  writeTeamTaskList(input.projectRoot, input.metadata.teamName, {
    ...snapshot.taskList,
    items: upsertTaskById(snapshot.taskList.items, taskItem),
    updatedAt: now,
  })

  appendTeamMailboxEvent(input.projectRoot, input.metadata.teamName, {
    type: 'member_launched',
    from: input.metadata.name,
    to: TEAM_LEAD_NAME,
    roleKey: input.metadata.roleKey,
    executor: input.metadata.executor,
    taskId: input.task.taskId,
    summary: `${input.metadata.name} launched ${input.task.title}`,
    content: input.metadata.roleBrief ?? input.metadata.prompt,
    tmuxSessionName: input.tmux.sessionName,
    tmuxWindowName: input.tmux.windowName,
    tmuxPaneId: input.tmux.paneId,
    handoffPath: input.handoffPath,
    createdAt: now,
  })
}

export function recordTeamTaskCompletion(input: {
  projectRoot: string
  metadata: AgentFacadeMetadata
  task: TaskRecord
  handoff: TaskHandoffArtifact | null
  summary: string
  status: TaskRecord['status']
}): void {
  if (!input.metadata.teamName || !input.metadata.name) {
    return
  }

  const now = new Date().toISOString()
  const snapshot = loadTeamRuntimeSnapshot(
    input.projectRoot,
    input.metadata.teamName,
    input.metadata.teamGoal
  )
  const existingMember = snapshot.config.members.find(
    (member) => member.agentId === input.metadata.agentId || member.name === input.metadata.name
  )
  const updatedMember: TeamRuntimeMember = {
    ...(existingMember ?? {
      name: input.metadata.name,
      agentId: input.metadata.agentId,
      joinedAt: input.task.createdAt,
      launchedAt: input.task.createdAt,
      status: input.status,
    }),
    name: input.metadata.name,
    agentId: input.metadata.agentId,
    agentType: input.metadata.agentType,
    roleKey: input.metadata.roleKey,
    executor: input.metadata.executor,
    description: input.metadata.description,
    model: input.metadata.model,
    prompt: input.metadata.prompt,
    planModeRequired: input.metadata.planModeRequired,
    color: input.metadata.color,
    isSplitpane: input.metadata.isSplitpane,
    cwd: input.metadata.cwd,
    subscriptions: existingMember?.subscriptions ?? [],
    backendType: existingMember?.backendType ?? 'codex',
    taskId: input.task.taskId,
    taskType: input.task.taskType,
    status: input.status,
    sourceKind: existingMember?.sourceKind ?? input.metadata.lineage.sourceKind,
    parentAgentId: input.metadata.lineage.parentAgentId,
    rootAgentId: input.metadata.lineage.rootAgentId,
    depth: input.metadata.lineage.depth,
    contextBudget: input.metadata.collaborationContract.contextBudget,
    tmuxSessionName: input.task.tmuxSession,
    tmuxWindowName: input.task.tmuxWindow,
    tmuxPaneId: input.task.tmuxPane,
    updatedAt: now,
  }

  writeTeamRuntimeConfig(input.projectRoot, input.metadata.teamName, {
    ...snapshot.config,
    goal: input.metadata.teamGoal,
    members: upsertMember(snapshot.config.members, updatedMember),
    updatedAt: now,
  })

  const existingTaskItem = snapshot.taskList.items.find((item) => item.taskId === input.task.taskId)
  const updatedTaskItem: TeamTaskListItem = {
    ...(existingTaskItem ?? {
      taskId: input.task.taskId,
      title: input.task.title,
      assignedTo: input.metadata.name,
      roleKey: input.metadata.roleKey,
      executor: input.metadata.executor,
      taskType: input.task.taskType,
      workspacePath: input.task.workspacePath,
      handoffPath: null,
      summary: null,
      createdAt: input.task.createdAt,
      updatedAt: now,
      status: input.status,
    }),
    assignedTo: input.metadata.name,
    executor: input.metadata.executor,
    status: input.status,
    handoffPath:
      input.handoff ? input.handoff.context.handoffPath : existingTaskItem?.handoffPath ?? null,
    summary: input.summary,
    updatedAt: now,
  }

  writeTeamTaskList(input.projectRoot, input.metadata.teamName, {
    ...snapshot.taskList,
    items: upsertTaskById(snapshot.taskList.items, updatedTaskItem),
    updatedAt: now,
  })

  appendTeamMailboxEvent(input.projectRoot, input.metadata.teamName, {
    type: mapTaskStatusToMailboxType(input.status),
    from: input.metadata.name,
    to:
      input.handoff?.collaboration.parentNotification?.recipientAgentId ??
      input.metadata.lineage.parentAgentId ??
      TEAM_LEAD_NAME,
    roleKey: input.metadata.roleKey,
    executor: input.metadata.executor,
    taskId: input.task.taskId,
    summary: input.handoff?.collaboration.parentNotification?.summary ?? input.summary,
    content: input.handoff?.collaboration.parentNotification
      ? JSON.stringify(input.handoff.collaboration.parentNotification)
      : (input.handoff?.outcome.summary ?? input.summary),
    tmuxSessionName: input.task.tmuxSession,
    tmuxWindowName: input.task.tmuxWindow,
    tmuxPaneId: input.task.tmuxPane,
    handoffPath: input.handoff ? input.handoff.context.handoffPath : null,
    parentNotification: input.handoff?.collaboration.parentNotification ?? null,
    createdAt: now,
  })
}

export function loadTeamRuntimeConfig(
  projectRoot: string,
  teamName: string,
  goal: string | null = null
): TeamRuntimeConfig {
  const configPath = resolveTeamRuntimeConfigPath(projectRoot, teamName)
  if (!existsSync(configPath)) {
    return createEmptyTeamRuntimeConfig(projectRoot, teamName, goal)
  }

  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as Partial<TeamRuntimeConfig>
    return normalizeTeamRuntimeConfig(projectRoot, teamName, parsed, goal)
  } catch {
    return createEmptyTeamRuntimeConfig(projectRoot, teamName, goal)
  }
}

export function loadTeamTaskList(projectRoot: string, teamName: string): TeamTaskList {
  const taskListPath = resolveTeamRuntimeTaskListPath(projectRoot, teamName)
  if (!existsSync(taskListPath)) {
    return createEmptyTeamTaskList(teamName)
  }

  try {
    const parsed = JSON.parse(readFileSync(taskListPath, 'utf8')) as Partial<TeamTaskList>
    return normalizeTeamTaskList(teamName, parsed)
  } catch {
    return createEmptyTeamTaskList(teamName)
  }
}

function writeTeamRuntimeConfig(
  projectRoot: string,
  teamName: string,
  config: TeamRuntimeConfig
): void {
  atomicWrite(
    resolveTeamRuntimeConfigPath(projectRoot, teamName),
    `${JSON.stringify(config, null, 2)}\n`
  )
}

function writeTeamTaskList(projectRoot: string, teamName: string, taskList: TeamTaskList): void {
  atomicWrite(
    resolveTeamRuntimeTaskListPath(projectRoot, teamName),
    `${JSON.stringify(taskList, null, 2)}\n`
  )
}

function buildAgentTeamContext(
  projectRoot: string,
  teamName: string,
  config: TeamRuntimeConfig
): AgentTeamContext {
  const teammates: Record<string, AgentTeamMember> = {}

    teammates[config.lead.agentId] = {
    name: config.lead.name,
    agentType: TEAM_LEAD_NAME,
    color: null,
    tmuxSessionName: null,
    tmuxWindowName: null,
    tmuxPaneId: null,
    cwd: path.resolve(projectRoot),
    spawnedAt: config.updatedAt,
    taskId: null,
    roleKey: null,
    executor: null,
    status: 'managed_externally',
    backendType: 'team-lead',
  }

  for (const member of config.members) {
    teammates[member.agentId] = {
      name: member.name,
      agentType: member.agentType,
      color: member.color,
      tmuxSessionName: member.tmuxSessionName,
      tmuxWindowName: member.tmuxWindowName,
      tmuxPaneId: member.tmuxPaneId,
      cwd: member.cwd,
      spawnedAt: member.joinedAt,
      taskId: member.taskId,
      roleKey: member.roleKey,
      executor: member.executor,
      status: member.status,
      backendType: member.backendType,
    }
  }

  return {
    teamName,
    teamFilePath: resolveTeamRuntimeDir(projectRoot, teamName),
    teamConfigPath: resolveTeamRuntimeConfigPath(projectRoot, teamName),
    taskListPath: resolveTeamRuntimeTaskListPath(projectRoot, teamName),
    mailboxPath: resolveTeamRuntimeMailboxPath(projectRoot, teamName),
    leadAgentId: config.lead.agentId,
    teammates,
  }
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>()
  const results: string[] = []
  for (const value of values) {
    const normalized = value.trim()
    if (!normalized || seen.has(normalized)) {
      continue
    }
    seen.add(normalized)
    results.push(normalized)
  }
  return results
}

function prioritizeDigestEvents(events: TeamMailboxEvent[]): TeamMailboxEvent[] {
  return [...events].sort((left, right) => {
    const priorityDelta = digestPriority(left) - digestPriority(right)
    if (priorityDelta !== 0) {
      return priorityDelta
    }

    const timeDelta = Date.parse(right.createdAt) - Date.parse(left.createdAt)
    if (Number.isFinite(timeDelta) && timeDelta !== 0) {
      return timeDelta
    }

    return right.eventId.localeCompare(left.eventId)
  })
}

function resolvePendingShutdownEvents(events: TeamMailboxEvent[]): TeamMailboxEvent[] {
  const pending = new Map<string, TeamMailboxEvent>()
  const chronological = [...events].sort((left, right) => {
    const timeDelta = Date.parse(left.createdAt) - Date.parse(right.createdAt)
    if (Number.isFinite(timeDelta) && timeDelta !== 0) {
      return timeDelta
    }

    return left.eventId.localeCompare(right.eventId)
  })

  for (const event of chronological) {
    const key = shutdownEventKey(event)
    if (!key) {
      continue
    }

    if (event.type === 'shutdown_response') {
      pending.delete(key)
      continue
    }

    if (!pending.has(key)) {
      pending.set(key, event)
    }
  }

  return prioritizeDigestEvents([...pending.values()])
}

function summarizeTaskDigestEvents(events: TeamMailboxEvent[]): string[] {
  const taskEvents = prioritizeDigestEvents(
    events.filter((event) => event.type.startsWith('member_') && Boolean(summarizeDigestEvent(event)))
  )
  const seenSenders = new Set<string>()
  const results: string[] = []

  for (const event of taskEvents) {
    const senderKey = event.from.trim().toLowerCase()
    if (seenSenders.has(senderKey)) {
      continue
    }

    seenSenders.add(senderKey)
    results.push(summarizeDigestEvent(event))
    if (results.length >= 4) {
      break
    }
  }

  return uniqueStrings(results)
}

function summarizeParentNotifications(events: TeamMailboxEvent[]): TeamParentNotificationDigest[] {
  const notifications = prioritizeDigestEvents(
    events.filter((event) => event.type.startsWith('member_') && event.parentNotification !== null)
  )

  return notifications.flatMap((event) => {
    if (!event.to || !event.taskId || !event.parentNotification) {
      return []
    }

    return [
      {
        eventId: event.eventId,
        from: event.from,
        to: event.to,
        taskId: event.taskId,
        status: event.parentNotification.status,
        summary: event.parentNotification.summary,
        handoffPath: event.parentNotification.handoffPath,
        changedFiles: event.parentNotification.changedFiles,
        openQuestions: event.parentNotification.openQuestions,
        followUpSuggestions: event.parentNotification.followUpSuggestions,
        continuationSummary: event.parentNotification.continuationSummary,
        recommendedNextPrompt: event.parentNotification.recommendedNextPrompt,
        resumeHint: event.parentNotification.resumeHint,
        createdAt: event.createdAt,
      },
    ]
  }).slice(0, 6)
}

function countTaskDigestCandidates(events: TeamMailboxEvent[]): number {
  return uniqueStrings(
    events
      .filter((event) => event.type.startsWith('member_'))
      .map((event) => summarizeDigestEvent(event))
      .filter(Boolean)
  ).length
}

function summarizeDigestEvent(event: TeamMailboxEvent): string {
  return event.summary ?? event.content ?? ''
}

function isDirectDigestEvent(event: TeamMailboxEvent, pendingShutdownKeys: ReadonlySet<string>): boolean {
  if (event.type === 'message') {
    return true
  }

  if (event.type === 'shutdown_request') {
    const key = shutdownEventKey(event)
    return key !== null && pendingShutdownKeys.has(key)
  }

  return false
}

function shutdownEventKey(event: TeamMailboxEvent): string | null {
  if (event.type !== 'shutdown_request' && event.type !== 'shutdown_response') {
    return null
  }

  return event.requestId ?? `${event.from}:${event.to ?? '*'}`
}

function digestPriority(event: TeamMailboxEvent): number {
  if (event.type === 'shutdown_request') {
    return 0
  }

  if (event.type === 'shutdown_response') {
    return 1
  }

  if (event.type === 'message' && event.to) {
    return 2
  }

  if (event.taskId || event.type.startsWith('member_')) {
    return 3
  }

  if (event.type === 'broadcast') {
    return 4
  }

  return 5
}

function normalizeTeamRuntimeConfig(
  projectRoot: string,
  teamName: string,
  parsed: Partial<TeamRuntimeConfig>,
  fallbackGoal: string | null
): TeamRuntimeConfig {
  const updatedAt = normalizeTimestamp(parsed.updatedAt)
  const leadName =
    typeof parsed.lead?.name === 'string' && parsed.lead.name.trim()
      ? parsed.lead.name.trim()
      : TEAM_LEAD_NAME
  const leadAgentId =
    typeof parsed.lead?.agentId === 'string' && parsed.lead.agentId.trim()
      ? parsed.lead.agentId.trim()
      : TEAM_LEAD_AGENT_ID

  return {
    schemaVersion: 1,
    projectRoot: path.resolve(
      typeof parsed.projectRoot === 'string' && parsed.projectRoot.trim()
        ? parsed.projectRoot
        : projectRoot
    ),
    teamName:
      typeof parsed.teamName === 'string' && parsed.teamName.trim() ? parsed.teamName.trim() : teamName,
    goal: normalizeNullableText(parsed.goal) ?? fallbackGoal ?? null,
    lead: {
      name: leadName,
      agentId: leadAgentId,
    },
    members: Array.isArray(parsed.members)
      ? parsed.members.flatMap((member) =>
          normalizeTeamRuntimeMember(projectRoot, member, updatedAt)
        )
      : [],
    updatedAt,
  }
}

function normalizeTeamRuntimeMember(
  projectRoot: string,
  member: unknown,
  fallbackTimestamp: string
): TeamRuntimeMember[] {
  if (!isRecord(member) || typeof member.name !== 'string') {
    return []
  }

  const agentId =
    typeof member.agentId === 'string' && member.agentId.trim()
      ? member.agentId.trim()
      : `member-${randomUUID()}`
  const joinedAt = normalizeTimestamp(member.joinedAt ?? member.launchedAt ?? fallbackTimestamp)
  const launchedAt = normalizeTimestamp(member.launchedAt ?? member.joinedAt ?? fallbackTimestamp)
  const updatedAt = normalizeTimestamp(member.updatedAt ?? fallbackTimestamp)

  return [
    {
      name: member.name.trim(),
      agentId,
      agentType:
        typeof member.agentType === 'string' && member.agentType.trim()
          ? member.agentType.trim()
          : 'general-purpose',
      roleKey: isCanonicalRoleKey(member.roleKey) ? member.roleKey : null,
      executor: isExecutorKind(member.executor) ? member.executor : null,
      description: normalizeNullableText(member.description),
      model: normalizeNullableText(member.model),
      prompt: normalizeNullableText(member.prompt),
      planModeRequired: member.planModeRequired === true,
      color: normalizeNullableText(member.color),
      isSplitpane: member.isSplitpane === true,
      joinedAt,
      cwd:
        typeof member.cwd === 'string' && member.cwd.trim()
          ? path.resolve(member.cwd)
          : path.resolve(projectRoot),
      subscriptions: Array.isArray(member.subscriptions)
        ? member.subscriptions.filter((entry): entry is string => typeof entry === 'string')
        : [],
      backendType: normalizeNullableText(member.backendType),
      taskId:
        typeof member.taskId === 'string' && member.taskId.trim()
          ? member.taskId.trim()
          : `external:${agentId}`,
      taskType: isCodexTaskType(member.taskType) ? member.taskType : 'read',
      status: isTeammateRuntimeStatus(member.status) ? member.status : 'managed_externally',
      sourceKind: isAgentSourceKind(member.sourceKind) ? member.sourceKind : 'direct',
      parentAgentId: normalizeNullableText(member.parentAgentId),
      rootAgentId:
        typeof member.rootAgentId === 'string' && member.rootAgentId.trim()
          ? member.rootAgentId.trim()
          : agentId,
      depth:
        typeof member.depth === 'number' && Number.isFinite(member.depth) && member.depth >= 0
          ? Math.floor(member.depth)
          : 0,
      contextBudget: isContextBudgetPolicy(member.contextBudget) ? member.contextBudget : 'balanced',
      tmuxSessionName: normalizeNullableText(member.tmuxSessionName),
      tmuxWindowName: normalizeNullableText(member.tmuxWindowName),
      tmuxPaneId: normalizeNullableText(member.tmuxPaneId),
      launchedAt,
      updatedAt,
    },
  ]
}

function normalizeTeamTaskList(teamName: string, parsed: Partial<TeamTaskList>): TeamTaskList {
  return {
    schemaVersion: 1,
    teamName:
      typeof parsed.teamName === 'string' && parsed.teamName.trim() ? parsed.teamName.trim() : teamName,
    items: Array.isArray(parsed.items)
      ? parsed.items.flatMap((item) => normalizeTeamTaskListItem(item))
      : [],
    updatedAt: normalizeTimestamp(parsed.updatedAt),
  }
}

function normalizeTeamTaskListItem(item: unknown): TeamTaskListItem[] {
  if (
    !isRecord(item) ||
    typeof item.taskId !== 'string' ||
    typeof item.title !== 'string' ||
    typeof item.assignedTo !== 'string'
  ) {
    return []
  }

  return [
    {
      taskId: item.taskId.trim(),
      title: item.title.trim(),
      assignedTo: item.assignedTo.trim(),
      roleKey: isCanonicalRoleKey(item.roleKey) ? item.roleKey : null,
      executor: isExecutorKind(item.executor) ? item.executor : null,
      taskType: isCodexTaskType(item.taskType) ? item.taskType : 'read',
      status: isTaskStatus(item.status) ? item.status : 'queued',
      workspacePath:
        typeof item.workspacePath === 'string' && item.workspacePath.trim()
          ? item.workspacePath.trim()
          : '',
      handoffPath: normalizeNullableText(item.handoffPath),
      summary: normalizeNullableText(item.summary),
      createdAt: normalizeTimestamp(item.createdAt),
      updatedAt: normalizeTimestamp(item.updatedAt),
    },
  ]
}

function normalizeMailboxEvent(teamName: string, event: TeamMailboxEventInput): TeamMailboxEvent {
  return {
    schemaVersion: 1,
    eventId:
      typeof event.eventId === 'string' && event.eventId.trim() ? event.eventId.trim() : randomUUID(),
    teamName:
      typeof event.teamName === 'string' && event.teamName.trim() ? event.teamName.trim() : teamName,
    type: event.type,
    from: event.from.trim(),
    fromAgentId: normalizeNullableText((event as unknown as Record<string, unknown>).fromAgentId as string | null | undefined),
    to: normalizeNullableText(event.to),
    toAgentId: normalizeNullableText((event as unknown as Record<string, unknown>).toAgentId as string | null | undefined),
    roleKey: isCanonicalRoleKey(event.roleKey) ? event.roleKey : null,
    executor: isExecutorKind(event.executor) ? event.executor : null,
    taskId: normalizeNullableText(event.taskId),
    summary: normalizeNullableText(event.summary),
    content: normalizeNullableText(event.content),
    requestId: normalizeNullableText(event.requestId),
    approve: typeof event.approve === 'boolean' ? event.approve : null,
    tmuxSessionName: normalizeNullableText(event.tmuxSessionName),
    tmuxWindowName: normalizeNullableText(event.tmuxWindowName),
    tmuxPaneId: normalizeNullableText(event.tmuxPaneId),
    handoffPath: normalizeNullableText(event.handoffPath),
    parentNotification: normalizeTaskParentNotification(event.parentNotification),
    createdAt: normalizeTimestamp(event.createdAt),
  }
}

function normalizeTaskParentNotification(value: unknown): TaskParentNotification | null {
  if (!isRecord(value)) {
    return null
  }

  const recipientAgentId =
    typeof value.recipientAgentId === 'string' && value.recipientAgentId.trim()
      ? value.recipientAgentId.trim()
      : null
  const taskId =
    typeof value.taskId === 'string' && value.taskId.trim() ? value.taskId.trim() : null
  const handoffPath =
    typeof value.handoffPath === 'string' && value.handoffPath.trim() ? value.handoffPath.trim() : null
  const status = isTaskOutcomeStatus(value.status) ? value.status : null
  const summary =
    typeof value.summary === 'string' && value.summary.trim() ? value.summary.trim() : null
  const continuationSummary =
    typeof value.continuationSummary === 'string' && value.continuationSummary.trim()
      ? value.continuationSummary.trim()
      : null
  const recommendedNextPrompt =
    typeof value.recommendedNextPrompt === 'string' && value.recommendedNextPrompt.trim()
      ? value.recommendedNextPrompt.trim()
      : null
  const resumeHint = normalizeTaskResumeHint(value.resumeHint)

  if (
    !recipientAgentId ||
    !taskId ||
    !handoffPath ||
    !status ||
    !summary ||
    !continuationSummary ||
    !resumeHint
  ) {
    return null
  }

  return {
    recipientAgentId,
    taskId,
    handoffPath,
    status,
    summary,
    changedFiles: normalizeStringList(value.changedFiles),
    openQuestions: normalizeStringList(value.openQuestions),
    followUpSuggestions: normalizeStringList(value.followUpSuggestions),
    continuationSummary,
    recommendedNextPrompt,
    resumeHint,
  }
}

function normalizeTaskResumeHint(value: unknown): TaskParentNotification['resumeHint'] | null {
  if (!isRecord(value)) {
    return null
  }

  const nextAction =
    typeof value.nextAction === 'string' && value.nextAction.trim() ? value.nextAction.trim() : null
  if (typeof value.resumable !== 'boolean' || !nextAction) {
    return null
  }

  return {
    resumable: value.resumable,
    nextAction,
  }
}

function createEmptyTeamRuntimeConfig(
  projectRoot: string,
  teamName: string,
  goal: string | null
): TeamRuntimeConfig {
  return {
    schemaVersion: 1,
    projectRoot: path.resolve(projectRoot),
    teamName,
    goal,
    lead: {
      name: TEAM_LEAD_NAME,
      agentId: TEAM_LEAD_AGENT_ID,
    },
    members: [],
    updatedAt: new Date().toISOString(),
  }
}

function createEmptyTeamTaskList(teamName: string): TeamTaskList {
  return {
    schemaVersion: 1,
    teamName,
    items: [],
    updatedAt: new Date().toISOString(),
  }
}

function mapTaskStatusToMailboxType(status: TaskRecord['status']): TeamMailboxEvent['type'] {
  switch (status) {
    case 'succeeded':
      return 'member_completed'
    case 'cancelled':
      return 'member_cancelled'
    default:
      return 'member_failed'
  }
}

function upsertMember(
  members: TeamRuntimeMember[],
  nextMember: TeamRuntimeMember
): TeamRuntimeMember[] {
  const remaining = members.filter((member) => member.agentId !== nextMember.agentId)
  return [...remaining, nextMember].sort((left, right) => left.name.localeCompare(right.name))
}

function upsertTaskById(items: TeamTaskListItem[], nextItem: TeamTaskListItem): TeamTaskListItem[] {
  const remaining = items.filter((item) => item.taskId !== nextItem.taskId)
  return [...remaining, nextItem].sort((left, right) => left.createdAt.localeCompare(right.createdAt))
}

function normalizeNullableText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }

  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }

  return uniqueStrings(value.filter((entry): entry is string => typeof entry === 'string'))
}

function normalizeTimestamp(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString()
  }

  if (typeof value === 'string' && value.trim()) {
    return value.trim()
  }

  return new Date().toISOString()
}

function normalizeSinceTimestamp(value: string | null | undefined): number | null {
  if (!value) {
    return null
  }

  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isTaskOutcomeStatus(value: unknown): value is TaskParentNotification['status'] {
  return value === 'succeeded' || value === 'failed' || value === 'cancelled'
}

function isAgentSourceKind(value: unknown): value is 'direct' | 'subagent' | 'team_member' | 'job_worker' {
  return value === 'direct' || value === 'subagent' || value === 'team_member' || value === 'job_worker'
}

function isContextBudgetPolicy(value: unknown): value is ContextBudgetPolicy {
  return value === 'minimal' || value === 'balanced' || value === 'expanded'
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

function isCodexTaskType(value: unknown): value is CodexTaskType {
  return value === 'read' || value === 'write' || value === 'hybrid'
}

function isTaskStatus(value: unknown): value is TaskRecord['status'] {
  return (
    value === 'queued' ||
    value === 'launching' ||
    value === 'running' ||
    value === 'succeeded' ||
    value === 'failed' ||
    value === 'cancel_requested' ||
    value === 'cancelled'
  )
}

function isTeammateRuntimeStatus(value: unknown): value is TeammateRuntimeStatus {
  return value === 'managed_externally' || isTaskStatus(value)
}

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}
