import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

import {
  buildAgentTitle,
  createAgentFacadeMetadata,
  DEFAULT_AGENT_TYPE,
  inferTaskTypeFromAgentInput,
  readAgentFacadeMetadata,
  readAgentLifecycleEvents,
} from './agent-facade.js'
import { ApprovalBroker, type ApprovalRequest, type ApprovalResolution } from './approval-broker.js'
import { resolveStateDbPath, resolveTaskArtifacts, resolveTaskClosePath } from './paths.js'
import { loadRoleRoutingConfig, resolveRoleExecutor } from './role-routing.js'
import { CodexOrchestratorService, type DispatchTaskInput, type PublishedSharedContext } from './service.js'
import { TaskStore } from './store.js'
import {
  appendTeamMailboxEvent,
  buildTeamMailboxDigest,
  loadTeamRuntimeSnapshot,
  TEAM_LEAD_NAME,
  recordManagedTeammateRoute,
  recordTeamTaskCompletion,
  readTeamMailboxEvents,
} from './team-runtime.js'
import type {
  CanonicalRoleKey,
  ContextBudgetPolicy,
  ExecutorKind,
  TaskHandoffArtifact,
  TaskRecord,
  TeamMailboxEvent,
  TeamRuntimeMember,
  TeamTaskListItem,
} from './types.js'
import { refineSendMessageFields, sendMessageBaseShape } from './schemas.js'
import { readWorkerStatusSnapshot, type WorkerStatusSnapshot } from './worker-observability.js'

// ---------------------------------------------------------------------------
// Input sanitization – prevent path traversal via team_name / name fields
// ---------------------------------------------------------------------------

const SAFE_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function assertSafeSlug(value: string, field: string): void {
  if (!SAFE_SLUG_RE.test(value)) {
    throw new Error(
      `${field} must be a safe slug (alphanumeric start, dots/hyphens/underscores allowed, 1-64 chars)`
    )
  }
}

// ---------------------------------------------------------------------------
// ServiceLike – the minimal surface that both facade and server depend on
// ---------------------------------------------------------------------------

export interface ServiceLike {
  dispatchTask(input: DispatchTaskInput): Promise<unknown>
  getTask(projectRoot: string, taskId: string): TaskRecord | null
  getTaskHandoff(projectRoot: string, taskId: string): TaskHandoffArtifact | null
  listTasks(projectRoot: string): TaskRecord[]
  publishSharedContext(projectRoot: string, content: string): Promise<PublishedSharedContext>
  getSharedContext(projectRoot: string): Promise<{
    state: unknown
    content: string | null
    manifestPath: string | null
    manifest: unknown
  }>
  cancelTask(projectRoot: string, taskId: string): Promise<TaskRecord>
  killWorkerPane(projectRoot: string, taskId: string): Promise<TaskRecord>
  listTmuxTargets(projectRoot: string): unknown[]
  reconcileTask(projectRoot: string, taskId: string): Promise<TaskRecord>
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

type TaskArtifactsShape = ReturnType<typeof resolveTaskArtifacts>

export type ResolvedAgentTask = {
  task: TaskRecord
  artifacts: TaskArtifactsShape
  metadata: NonNullable<ReturnType<typeof readAgentFacadeMetadata>>
}

export interface AgentCloseRecord {
  schemaVersion: 1
  kind: 'cco-agent-close'
  agentId: string
  taskId: string
  requestedAt: string
  requestReason: string | null
  shutdownRequestId: string | null
}

// ---------------------------------------------------------------------------
// Input types – mirror the validated output of zod schemas in server.ts
// ---------------------------------------------------------------------------

export interface AgentDispatchInput {
  prompt: string
  subagent_type?: string | undefined
  source_kind?: 'direct' | 'subagent' | 'team_member' | 'job_worker' | undefined
  context_budget?: ContextBudgetPolicy | undefined
  description?: string | undefined
  model?: string | undefined
  resume?: string | undefined
  run_in_background?: boolean | undefined
  name?: string | undefined
  team_name?: string | undefined
  role_key?: CanonicalRoleKey | undefined
  executor?: ExecutorKind | undefined
  team_goal?: string | undefined
  role_brief?: string | undefined
  color?: string | undefined
  mode?: 'default' | 'plan' | undefined
  isolation?: string | undefined
  cwd?: string | undefined
  projectRoot?: string | undefined
  task_type?: 'read' | 'write' | 'hybrid' | undefined
  timeout_ms?: number | undefined
}

export interface AgentLookupInput {
  agentId: string
  cwd?: string | undefined
  projectRoot?: string | undefined
  timeoutMs?: number | undefined
  progressIntervalMs?: number | undefined
  onProgress?: ((snapshot: WorkerStatusSnapshot) => void) | undefined
}

export interface AgentCloseInput {
  agentId: string
  cwd?: string | undefined
  projectRoot?: string | undefined
  reason?: string | undefined
}

export interface TeamContextInput {
  team_name: string
  teamName?: string | undefined
  context_budget?: ContextBudgetPolicy | undefined
  cwd?: string | undefined
  projectRoot?: string | undefined
}

export interface TeammateMailboxInput extends TeamContextInput {
  agent_name?: string | undefined
  since?: string | undefined
  limit?: number | undefined
  task_id?: string | undefined
  role_key?: CanonicalRoleKey | undefined
  mode?: 'full' | 'digest' | undefined
}

export interface MailboxDigestInput extends TeamContextInput {
  agent_name?: string | undefined
  since?: string | undefined
  limit?: number | undefined
  task_id?: string | undefined
  role_key?: CanonicalRoleKey | undefined
}

export interface SendMessageInput extends TeamContextInput {
  from: string
  type: 'message' | 'broadcast' | 'shutdown_request' | 'shutdown_response'
  recipient?: string | undefined
  content?: string | undefined
  summary?: string | undefined
  request_id?: string | undefined
  approve?: boolean | undefined
  task_id?: string | undefined
  role_key?: CanonicalRoleKey | undefined
  executor?: ExecutorKind | undefined
}

// ---------------------------------------------------------------------------
// Zod schema for sendMessage – single source of truth for validation
// (mirrors the MCP-layer sendMessageSchema in server.ts)
// ---------------------------------------------------------------------------

// Facade sendMessage schema — intentionally a subset of the server's MCP schema.
// The CLI path doesn't need routing fields (task_id, role_key, executor) which
// are passed separately via the SendMessageInput interface.
const sendMessageSchemaForFacade = z.object({
  team_name: z.string().min(1),
  ...sendMessageBaseShape,
}).superRefine((value, context) => {
  refineSendMessageFields(value, context)
})

// ---------------------------------------------------------------------------
// AgentFacade – pure business logic, no MCP dependency
// ---------------------------------------------------------------------------

export class AgentFacade {
  readonly approvalBroker = new ApprovalBroker()

  constructor(private readonly service: ServiceLike = new CodexOrchestratorService()) {}

  // -- Agent lifecycle -------------------------------------------------------

  async dispatch(input: AgentDispatchInput): Promise<unknown> {
    if (input.team_name) {
      assertSafeSlug(input.team_name, 'team_name')
      if (!input.name) {
        throw new Error('name is required when team_name is provided')
      }
      assertSafeSlug(input.name, 'name')
    }
    if (input.name) {
      assertSafeSlug(input.name, 'name')
    }

    const projectRoot = this.resolveAgentProjectRoot(input)
    const runInBackground = input.run_in_background ?? true
    const timeoutMs = input.timeout_ms ?? 30_000

    if (input.resume) {
      const resolved = this.findAgentTask(projectRoot, input.resume)
      if (!resolved) {
        throw new Error(`No delegated agent found for agentId ${input.resume}`)
      }

      if (this.isTerminalTaskStatus(resolved.task.status)) {
        const handoff = this.service.getTaskHandoff(projectRoot, resolved.task.taskId)
        if (handoff) {
          return this.buildAgentCompletedPayload(
            resolved.metadata,
            resolved.task,
            resolved.artifacts,
            handoff,
            {
              resumed: true,
              resumedFromAgentId: input.resume,
            }
          )
        }

        // Terminal but no handoff — return status instead of falling through
        // to the async/wait branches which would report misleading status.
        return this.buildAgentStatusPayload(projectRoot, resolved.metadata, resolved.task, resolved.artifacts, {
          timedOut: false,
        })
      }

      if (runInBackground) {
        return this.buildAgentAsyncPayload(resolved.metadata, resolved.task, resolved.artifacts, {
          resumed: true,
          resumedFromAgentId: input.resume,
        })
      }

      const waited = await this.waitForTaskTerminalState(projectRoot, resolved.task.taskId, timeoutMs)
      if (!waited.timedOut && waited.handoff) {
        return this.buildAgentCompletedPayload(
          resolved.metadata,
          waited.task,
          resolved.artifacts,
          waited.handoff,
          {
            resumed: true,
            resumedFromAgentId: input.resume,
          }
        )
      }

      return this.buildAgentAsyncPayload(resolved.metadata, waited.task, resolved.artifacts, {
        resumed: true,
        resumedFromAgentId: input.resume,
      })
    }

    const agentId = randomUUID()
    const taskType =
      input.task_type ??
      inferTaskTypeFromAgentInput({
        agentType: input.subagent_type ?? DEFAULT_AGENT_TYPE,
        prompt: input.prompt,
      })
    const metadata = createAgentFacadeMetadata({
      agentId,
      agentType: input.subagent_type,
      description: input.description ?? null,
      prompt: input.prompt,
      runInBackground,
      model: input.model ?? null,
      cwd: projectRoot,
      taskType,
      name: input.name ?? null,
      teamName: input.team_name ?? null,
      roleKey: input.role_key ?? null,
      executor: input.executor ?? null,
      teamGoal: input.team_goal ?? null,
      roleBrief: input.role_brief ?? null,
      planModeRequired: input.mode === 'plan',
      color: input.color ?? null,
      lineage: input.source_kind
        ? {
            sourceKind: input.source_kind,
          }
        : undefined,
      collaborationContract:
        input.source_kind || input.context_budget
          ? {
              ...(input.source_kind ? { sourceKind: input.source_kind } : {}),
              ...(input.context_budget ? { contextBudget: input.context_budget } : {}),
            }
          : undefined,
    })

    const effectiveExecutor = this.resolveEffectiveExecutor(projectRoot, metadata)
    const routedMetadata = createAgentFacadeMetadata({
      agentId: metadata.agentId,
      agentType: metadata.agentType,
      description: metadata.description,
      prompt: metadata.prompt,
      runInBackground: metadata.runInBackground,
      model: metadata.model,
      cwd: metadata.cwd,
      taskType: metadata.taskType,
      name: metadata.name,
      teamName: metadata.teamName,
      roleKey: metadata.roleKey,
      executor: effectiveExecutor,
      teamGoal: metadata.teamGoal,
      roleBrief: metadata.roleBrief,
      planModeRequired: metadata.planModeRequired,
      color: metadata.color,
      lineage: metadata.lineage,
      collaborationContract: metadata.collaborationContract,
      isSplitpane: false,
      teamContext:
        effectiveExecutor !== 'codex' && metadata.lineage.sourceKind !== 'job_worker'
          ? recordManagedTeammateRoute({
              projectRoot,
              metadata,
              executor: effectiveExecutor ?? 'claude',
            })
          : metadata.teamContext,
    })

    if (effectiveExecutor && effectiveExecutor !== 'codex') {
      return this.buildAgentRoutePayload(routedMetadata, effectiveExecutor)
    }

    const dispatched = await this.service.dispatchTask({
      projectRoot,
      title: buildAgentTitle(input.description ?? null, input.prompt),
      instructions: input.prompt,
      taskType,
      wait: !runInBackground,
      timeoutMs,
      agentFacade: routedMetadata,
    }) as {
      task: TaskRecord
      artifacts: ReturnType<typeof resolveTaskArtifacts>
      tmux: {
        sessionName: string | null
        windowName: string | null
        paneId: string | null
        isSplitpane?: boolean | undefined
      }
      handoff: TaskHandoffArtifact | null
      timedOut?: boolean
    }

    if (!runInBackground && dispatched.handoff && !dispatched.timedOut) {
      return this.buildAgentCompletedPayload(routedMetadata, dispatched.task, dispatched.artifacts, dispatched.handoff, {
        isSplitpane: dispatched.tmux.isSplitpane,
      })
    }

    return this.buildAgentAsyncPayload(routedMetadata, dispatched.task, dispatched.artifacts, {
      isSplitpane: dispatched.tmux.isSplitpane,
    })
  }

  async status(input: AgentLookupInput): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const resolved = this.requireAgentTask(projectRoot, input.agentId)
    return this.buildAgentStatusPayload(projectRoot, resolved.metadata, resolved.task, resolved.artifacts)
  }

  async close(input: AgentCloseInput): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const resolved = this.requireAgentTask(projectRoot, input.agentId)
    const existingCloseRecord = this.readAgentCloseRecord(projectRoot, resolved.task.taskId)

    if (existingCloseRecord) {
      const currentTask = this.service.getTask(projectRoot, resolved.task.taskId) ?? resolved.task
      if (this.isTerminalTaskStatus(currentTask.status)) {
        return this.buildAgentStatusPayload(projectRoot, resolved.metadata, currentTask, resolved.artifacts, {
          closeRecord: existingCloseRecord,
        })
      }
      // Task is still non-terminal despite a prior close attempt — retry cancellation
      const retried = await this.service.cancelTask(projectRoot, resolved.task.taskId)
      return this.buildAgentStatusPayload(projectRoot, resolved.metadata, retried, resolved.artifacts, {
        closeRecord: existingCloseRecord,
      })
    }

    const requestReason = this.normalizeCloseRequestReason(input.reason)
    let shutdownRequestId: string | null = null

    if (
      !this.isTerminalTaskStatus(resolved.task.status) &&
      resolved.metadata.lineage.sourceKind !== 'job_worker' &&
      resolved.metadata.teamName &&
      resolved.metadata.name
    ) {
      shutdownRequestId = randomUUID()
      appendTeamMailboxEvent(projectRoot, resolved.metadata.teamName, {
        type: 'shutdown_request',
        from: resolved.metadata.lineage.parentAgentId ?? TEAM_LEAD_NAME,
        to: resolved.metadata.name,
        roleKey: resolved.metadata.roleKey,
        executor: resolved.metadata.executor,
        taskId: resolved.task.taskId,
        summary: requestReason ?? `Close requested for ${resolved.metadata.name}`,
        content: requestReason,
        requestId: shutdownRequestId,
      })
    }

    const updatedTask = !this.isTerminalTaskStatus(resolved.task.status)
      ? await this.service.cancelTask(projectRoot, resolved.task.taskId)
      : resolved.task

    const closeRecord = this.writeAgentCloseRecord(projectRoot, {
      agentId: resolved.metadata.agentId,
      taskId: updatedTask.taskId,
      requestReason,
      shutdownRequestId,
    })

    return this.buildAgentStatusPayload(projectRoot, resolved.metadata, updatedTask, resolved.artifacts, {
      closeRecord,
    })
  }

  async wait(input: AgentLookupInput): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const resolved = this.requireAgentTask(projectRoot, input.agentId)
    const waited = await this.waitForTaskTerminalState(
      projectRoot,
      resolved.task.taskId,
      input.timeoutMs ?? 30_000,
      {
        progressIntervalMs: input.progressIntervalMs,
        onProgress: input.onProgress,
      }
    )

    if (!waited.timedOut && waited.handoff) {
      return this.buildAgentCompletedPayload(resolved.metadata, waited.task, resolved.artifacts, waited.handoff)
    }

    return this.buildAgentStatusPayload(projectRoot, resolved.metadata, waited.task, resolved.artifacts, {
      timedOut: waited.timedOut,
    })
  }

  async result(input: AgentLookupInput): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const resolved = this.requireAgentTask(projectRoot, input.agentId)
    const handoff = this.service.getTaskHandoff(projectRoot, resolved.task.taskId)
    const closeRecord = this.readAgentCloseRecord(projectRoot, resolved.task.taskId)
    const data = {
      agentId: resolved.metadata.agentId,
      agent_id: resolved.metadata.agentId,
      agentType: resolved.metadata.agentType,
      agent_type: resolved.metadata.agentType,
      ...this.buildAgentIdentityFields(resolved.metadata),
      description: resolved.metadata.description,
      prompt: resolved.metadata.prompt,
      taskId: resolved.task.taskId,
      status: handoff?.outcome.status ?? resolved.task.status,
      ...this.buildAgentTerminalFields(resolved.task),
      ...this.buildAgentCloseFields(resolved.task, closeRecord),
      resultAvailable: handoff !== null,
      continuation_digest: this.buildContinuationDigest(handoff),
      collaboration_summary: this.buildCollaborationSummary(resolved.metadata),
      parent_notification: handoff?.collaboration?.parentNotification ?? null,
      handoff,
      outputFile: resolved.artifacts.handoffPath,
      paneLogFile: resolved.artifacts.paneLogPath,
      eventsFile: resolved.artifacts.agentEventsPath,
    }

    return {
      data: this.prunePayloadForSourceKind(resolved.metadata, data),
    }
  }

  async events(input: AgentLookupInput): Promise<unknown> {
    const resolved = this.requireAgentTask(this.resolveAgentProjectRoot(input), input.agentId)
    return {
      data: {
        agentId: resolved.metadata.agentId,
        agent_id: resolved.metadata.agentId,
        agentType: resolved.metadata.agentType,
        agent_type: resolved.metadata.agentType,
        ...this.buildAgentIdentityFields(resolved.metadata),
        taskId: resolved.task.taskId,
        events: readAgentLifecycleEvents(resolved.artifacts.agentEventsPath),
        eventsFile: resolved.artifacts.agentEventsPath,
      },
    }
  }

  // -- Team coordination -----------------------------------------------------

  async teamContext(input: TeamContextInput): Promise<unknown> {
    assertSafeSlug(input.team_name, 'team_name')
    const projectRoot = this.resolveAgentProjectRoot(input)
    const snapshot = loadTeamRuntimeSnapshot(projectRoot, input.team_name)
    const effectiveBudget = input.context_budget ?? null

    return {
      data: {
        team_name: snapshot.context.teamName,
        team_context: snapshot.context,
        teamContext: snapshot.context,
        lead_name: TEAM_LEAD_NAME,
        members: this.pruneTeamMembersForBudget(snapshot.config.members, effectiveBudget),
        tasks: this.pruneTeamTasksForBudget(snapshot.taskList.items, effectiveBudget),
        mailbox_path: snapshot.context.mailboxPath,
        mailbox_digest: buildTeamMailboxDigest(projectRoot, input.team_name),
      },
    }
  }

  async teammateMailbox(input: TeammateMailboxInput): Promise<unknown> {
    assertSafeSlug(input.team_name, 'team_name')
    const projectRoot = this.resolveAgentProjectRoot(input)
    const includeMessages = input.mode === 'full'
    const messages = includeMessages
      ? readTeamMailboxEvents(projectRoot, input.team_name, {
          agentName: input.agent_name ?? null,
          since: input.since ?? null,
          limit: input.limit,
          taskId: input.task_id ?? null,
          roleKey: input.role_key ?? null,
        })
      : []

    const digest = buildTeamMailboxDigest(projectRoot, input.team_name, {
      agentName: input.agent_name ?? null,
      since: input.since ?? null,
      limit: input.limit,
      taskId: input.task_id ?? null,
      roleKey: input.role_key ?? null,
    })

    return {
      data: {
        team_name: input.team_name,
        agent_name: input.agent_name ?? null,
        messages,
        count: messages.length,
        digest,
      },
    }
  }

  async mailboxDigest(input: MailboxDigestInput): Promise<unknown> {
    assertSafeSlug(input.team_name, 'team_name')
    const projectRoot = this.resolveAgentProjectRoot(input)

    return {
      data: buildTeamMailboxDigest(projectRoot, input.team_name, {
        agentName: input.agent_name ?? null,
        since: input.since ?? null,
        limit: input.limit,
        taskId: input.task_id ?? null,
        roleKey: input.role_key ?? null,
      }),
    }
  }

  async sendMessage(input: SendMessageInput): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const teamName = input.team_name ?? input.teamName
    if (!teamName) {
      throw new Error('team_name is required')
    }
    assertSafeSlug(teamName, 'team_name')

    // Validate using the same Zod schema as the MCP server layer
    const parseResult = sendMessageSchemaForFacade.safeParse({ ...input, team_name: teamName })
    if (!parseResult.success) {
      const message = parseResult.error.issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ')
      throw new Error(message)
    }

    const event = appendTeamMailboxEvent(projectRoot, teamName, {
      type: input.type as TeamMailboxEvent['type'],
      from: input.from,
      to: input.type === 'broadcast' ? null : input.recipient ?? null,
      roleKey: input.role_key ?? null,
      executor: input.executor ?? null,
      taskId: input.task_id ?? null,
      summary: input.summary ?? null,
      content: input.content ?? null,
      requestId: input.request_id ?? null,
      approve: typeof input.approve === 'boolean' ? input.approve : null,
    })

    return {
      data: {
        team_name: teamName,
        event,
      },
    }
  }

  // -- Service pass-through (Category A tools) --------------------------------

  /**
   * Query role routing without dispatching. Returns the resolved executor
   * for a given role_key so callers can decide whether to dispatch to Codex
   * or hand the role back to Claude before spawning a worker.
   *
   * Accepts both `role_key` (snake_case, from JSON/MCP) and `roleKey`
   * (camelCase, from CLI flag parsing of `--role-key`).
   */
  route(input: {
    cwd?: string | undefined
    projectRoot?: string | undefined
    role_key?: CanonicalRoleKey | undefined
    roleKey?: CanonicalRoleKey | undefined
  }): {
    role_key: CanonicalRoleKey
    executor: ExecutorKind | null
    source: 'role_routing_config' | 'default'
  } {
    const roleKey = input.roleKey ?? input.role_key
    if (!roleKey) {
      throw new Error('role_key is required (pass --role-key <key> or role_key in JSON)')
    }

    const projectRoot = this.resolveAgentProjectRoot(input)
    const config = loadRoleRoutingConfig(projectRoot)
    const routed = resolveRoleExecutor(config, roleKey)

    return {
      role_key: roleKey,
      executor: routed,
      source: routed !== null ? 'role_routing_config' : 'default',
    }
  }

  async dispatchTask(input: DispatchTaskInput): Promise<unknown> {
    return this.service.dispatchTask(input)
  }

  getTask(projectRoot: string, taskId: string): TaskRecord | null {
    return this.service.getTask(projectRoot, taskId)
  }

  getTaskHandoff(projectRoot: string, taskId: string): TaskHandoffArtifact | null {
    return this.service.getTaskHandoff(projectRoot, taskId)
  }

  listTasks(projectRoot: string): TaskRecord[] {
    return this.service.listTasks(projectRoot)
  }

  async publishSharedContext(projectRoot: string, content: string): Promise<PublishedSharedContext> {
    return this.service.publishSharedContext(projectRoot, content)
  }

  async getSharedContext(projectRoot: string): Promise<{
    state: unknown
    content: string | null
    manifestPath: string | null
    manifest: unknown
  }> {
    return this.service.getSharedContext(projectRoot)
  }

  async cancelTask(projectRoot: string, taskId: string): Promise<TaskRecord> {
    return this.service.cancelTask(projectRoot, taskId)
  }

  listTmuxTargets(projectRoot: string): unknown[] {
    return this.service.listTmuxTargets(projectRoot)
  }

  async reconcileTask(projectRoot: string, taskId: string): Promise<TaskRecord> {
    return this.service.reconcileTask(projectRoot, taskId)
  }

  // -- Approval control plane --------------------------------------------------

  listApprovals(input: { cwd?: string | undefined; projectRoot?: string | undefined; taskId?: string | undefined }): { data: ApprovalRequest[] } {
    const taskId = input.taskId
    return { data: this.approvalBroker.listPending(taskId) }
  }

  resolveApproval(input: {
    cwd?: string | undefined
    projectRoot?: string | undefined
    approvalId: string
    resolution: ApprovalResolution
  }): { data: ApprovalRequest } {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const resolved = this.approvalBroker.resolve(projectRoot, input.approvalId, input.resolution)
    return { data: resolved }
  }

  // -- Routed-task lifecycle ---------------------------------------------------

  claimRoutedTask(input: {
    cwd?: string | undefined
    projectRoot?: string | undefined
    taskId: string
  }): { data: TaskRecord } {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const task = this.service.getTask(projectRoot, input.taskId)
    if (!task) throw new Error(`Unknown task ${input.taskId}`)
    if (task.status !== 'queued' && task.status !== 'launching') {
      throw new Error(`Cannot claim task in status ${task.status}`)
    }
    const store = new TaskStore(resolveStateDbPath(projectRoot))
    try {
      if (task.status === 'queued') store.transitionTask(input.taskId, 'launching')
      store.transitionTask(input.taskId, 'running')
      return { data: store.getTask(input.taskId)! }
    } finally {
      store.close()
    }
  }

  completeRoutedTask(input: {
    cwd?: string | undefined
    projectRoot?: string | undefined
    taskId: string
    summary: string
  }): { data: TaskRecord } {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const task = this.service.getTask(projectRoot, input.taskId)
    if (!task) throw new Error(`Unknown task ${input.taskId}`)

    const store = new TaskStore(resolveStateDbPath(projectRoot))
    try {
      const finalized = store.finalizeTask(input.taskId, {
        status: 'succeeded',
        resultSummary: input.summary,
      })
      const artifacts = resolveTaskArtifacts(projectRoot, input.taskId)
      const metadata = readAgentFacadeMetadata(artifacts.requestPath)
      if (metadata && metadata.teamName) {
        recordTeamTaskCompletion({
          projectRoot,
          metadata,
          task: finalized,
          handoff: null,
          summary: input.summary,
          status: 'succeeded',
        })
      }
      return { data: finalized }
    } finally {
      store.close()
    }
  }

  failRoutedTask(input: {
    cwd?: string | undefined
    projectRoot?: string | undefined
    taskId: string
    summary: string
    errorCode?: string
  }): { data: TaskRecord } {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const task = this.service.getTask(projectRoot, input.taskId)
    if (!task) throw new Error(`Unknown task ${input.taskId}`)

    const store = new TaskStore(resolveStateDbPath(projectRoot))
    try {
      const finalized = store.finalizeTask(input.taskId, {
        status: 'failed',
        resultSummary: input.summary,
        errorCode: input.errorCode ?? 'routed_task_failed',
      })
      const artifacts = resolveTaskArtifacts(projectRoot, input.taskId)
      const metadata = readAgentFacadeMetadata(artifacts.requestPath)
      if (metadata && metadata.teamName) {
        recordTeamTaskCompletion({
          projectRoot,
          metadata,
          task: finalized,
          handoff: null,
          summary: input.summary,
          status: 'failed',
        })
      }
      return { data: finalized }
    } finally {
      store.close()
    }
  }

  // -- CLI wrapper methods for positional-arg service pass-throughs -----------

  async getTaskById(input: { cwd?: string; projectRoot?: string; taskId: string }): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const task = this.service.getTask(projectRoot, input.taskId)
    if (!task) {
      throw new Error(`Unknown task ${input.taskId}`)
    }
    return { data: task }
  }

  async getTaskHandoffById(input: { cwd?: string; projectRoot?: string; taskId: string }): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    return { data: this.service.getTaskHandoff(projectRoot, input.taskId) }
  }

  async listTasksForProject(input: { cwd?: string; projectRoot?: string }): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    return { data: this.service.listTasks(projectRoot) }
  }

  async getSharedContextForProject(input: { cwd?: string; projectRoot?: string }): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    return { data: await this.service.getSharedContext(projectRoot) }
  }

  async cancelTaskById(input: { cwd?: string; projectRoot?: string; taskId: string }): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    return { data: await this.service.cancelTask(projectRoot, input.taskId) }
  }

  async killWorkerPane(input: { cwd?: string; projectRoot?: string; taskId: string }): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    return { data: await this.service.killWorkerPane(projectRoot, input.taskId) }
  }

  async listTmuxTargetsForProject(input: { cwd?: string; projectRoot?: string }): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    return { data: this.service.listTmuxTargets(projectRoot) }
  }

  async reconcileTaskById(input: { cwd?: string; projectRoot?: string; taskId: string }): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    return { data: await this.service.reconcileTask(projectRoot, input.taskId) }
  }

  async publishSharedContextFromInput(input: { cwd?: string; projectRoot?: string; content: string }): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    if (!input.content) {
      throw new Error('content is required for publish-context')
    }
    return { data: await this.service.publishSharedContext(projectRoot, input.content) }
  }

  // -- Internal: project root resolution -------------------------------------

  private resolveAgentProjectRoot(input: { cwd?: string | undefined; projectRoot?: string | undefined }): string {
    const projectRoot = input.cwd ?? input.projectRoot
    if (!projectRoot || !projectRoot.startsWith('/')) {
      throw new Error('cwd or projectRoot must be an absolute path')
    }

    return projectRoot
  }

  // -- Internal: task lookup --------------------------------------------------

  private requireAgentTask(projectRoot: string, agentId: string): ResolvedAgentTask {
    const resolved = this.findAgentTask(projectRoot, agentId)
    if (!resolved) {
      throw new Error(`No delegated agent found for agentId ${agentId}`)
    }

    return resolved
  }

  private findAgentTask(projectRoot: string, agentId: string): ResolvedAgentTask | null {
    for (const task of this.service.listTasks(projectRoot)) {
      const artifacts = resolveTaskArtifacts(projectRoot, task.taskId)
      const metadata = readAgentFacadeMetadata(artifacts.requestPath)
      if (metadata && metadata.agentId === agentId) {
        return {
          task,
          artifacts,
          metadata,
        }
      }
    }

    return null
  }

  // -- Internal: wait loop ----------------------------------------------------

  private async waitForTaskTerminalState(
    projectRoot: string,
    taskId: string,
    timeoutMs: number,
    options?: {
      progressIntervalMs?: number | undefined
      onProgress?: ((snapshot: WorkerStatusSnapshot) => void) | undefined
    }
  ): Promise<{ task: TaskRecord; handoff: TaskHandoffArtifact | null; timedOut: boolean }> {
    const startedAt = Date.now()
    const progressIntervalMs = options?.progressIntervalMs
    const onProgress = options?.onProgress
    const statusPath = resolveTaskArtifacts(projectRoot, taskId).statusPath
    let lastProgressAt = 0
    let lastReportedUpdatedAt = ''

    while (Date.now() - startedAt < timeoutMs) {
      const task = this.service.getTask(projectRoot, taskId)
      if (!task) {
        throw new Error(`Unknown task ${taskId}`)
      }

      if (this.isTerminalTaskStatus(task.status)) {
        return {
          task,
          handoff: this.service.getTaskHandoff(projectRoot, taskId),
          timedOut: false,
        }
      }

      const reconciled = await this.service.reconcileTask(projectRoot, taskId)
      if (this.isTerminalTaskStatus(reconciled.status)) {
        return {
          task: reconciled,
          handoff: this.service.getTaskHandoff(projectRoot, taskId),
          timedOut: false,
        }
      }

      if (progressIntervalMs && onProgress && Date.now() - lastProgressAt >= progressIntervalMs) {
        const snapshot = readWorkerStatusSnapshot(statusPath)
        if (snapshot && snapshot.updatedAt !== lastReportedUpdatedAt) {
          onProgress(snapshot)
          lastReportedUpdatedAt = snapshot.updatedAt
        }
        lastProgressAt = Date.now()
      }

      await new Promise((resolve) => setTimeout(resolve, 250))
    }

    const task = await this.service.reconcileTask(projectRoot, taskId)
    return {
      task,
      handoff: this.service.getTaskHandoff(projectRoot, taskId),
      timedOut: !this.isTerminalTaskStatus(task.status),
    }
  }

  // -- Internal: payload builders ---------------------------------------------

  private buildAgentAsyncPayload(
    metadata: ResolvedAgentTask['metadata'],
    task: TaskRecord,
    artifacts: TaskArtifactsShape,
    options: {
      isSplitpane?: boolean | undefined
      resumed?: boolean | undefined
      resumedFromAgentId?: string | undefined
    } = {}
  ): unknown {
    const closeRecord = this.readAgentCloseRecord(metadata.cwd, task.taskId)
    const data = {
      isAsync: true,
      status: 'async_launched',
      agentId: metadata.agentId,
      agent_id: metadata.agentId,
      agentType: metadata.agentType,
      agent_type: metadata.agentType,
      ...this.buildAgentIdentityFields(metadata, options),
      description: metadata.description,
      prompt: metadata.prompt,
      taskId: task.taskId,
      ...this.buildAgentTerminalFields(task),
      ...this.buildAgentCloseFields(task, closeRecord),
      collaboration_summary: this.buildCollaborationSummary(metadata),
      parent_notification: null,
      ...(options.resumed
        ? {
            resumed: true,
            resume_context: this.buildResumeContext(
              options.resumedFromAgentId ?? metadata.agentId,
              task,
              artifacts,
              null
            ),
          }
        : {}),
      outputFile: artifacts.paneLogPath,
      canReadOutputFile: true,
      handoffFile: artifacts.handoffPath,
      eventsFile: artifacts.agentEventsPath,
      teamContext: metadata.teamContext,
      team_context: metadata.teamContext,
      tmux_session_name: task.tmuxSession,
      tmux_window_name: task.tmuxWindow,
      tmux_pane_id: task.tmuxPane,
    }

    return {
      data: this.prunePayloadForSourceKind(metadata, data),
    }
  }

  private buildAgentCompletedPayload(
    metadata: ResolvedAgentTask['metadata'],
    task: TaskRecord,
    artifacts: TaskArtifactsShape,
    handoff: TaskHandoffArtifact,
    options: {
      isSplitpane?: boolean | undefined
      resumed?: boolean | undefined
      resumedFromAgentId?: string | undefined
    } = {}
  ): unknown {
    const closeRecord = this.readAgentCloseRecord(metadata.cwd, task.taskId)
    const data = {
      status: 'completed',
      prompt: metadata.prompt,
      agentId: metadata.agentId,
      agent_id: metadata.agentId,
      agentType: metadata.agentType,
      agent_type: metadata.agentType,
      ...this.buildAgentIdentityFields(metadata, options),
      description: metadata.description,
      taskId: task.taskId,
      ...this.buildAgentTerminalFields(task),
      ...this.buildAgentCloseFields(task, closeRecord),
      continuation_digest: this.buildContinuationDigest(handoff),
      collaboration_summary: this.buildCollaborationSummary(metadata),
      parent_notification: handoff.collaboration?.parentNotification ?? null,
      ...(options.resumed
        ? {
            resumed: true,
            resume_context: this.buildResumeContext(
              options.resumedFromAgentId ?? metadata.agentId,
              task,
              artifacts,
              handoff
            ),
          }
        : {}),
      content: [
        {
          type: 'text',
          text: handoff.outcome.summary,
        },
      ],
      handoff,
      outputFile: artifacts.handoffPath,
      eventsFile: artifacts.agentEventsPath,
      teamContext: metadata.teamContext,
      team_context: metadata.teamContext,
      tmux_session_name: task.tmuxSession,
      tmux_window_name: task.tmuxWindow,
      tmux_pane_id: task.tmuxPane,
    }

    return {
      data: this.prunePayloadForSourceKind(metadata, data),
    }
  }

  private buildAgentStatusPayload(
    projectRoot: string,
    metadata: ResolvedAgentTask['metadata'],
    task: TaskRecord,
    artifacts: TaskArtifactsShape,
    options: { timedOut?: boolean | undefined; closeRecord?: AgentCloseRecord | null | undefined } = {}
  ): unknown {
    const handoff = this.service.getTaskHandoff(projectRoot, task.taskId)
    const closeRecord = options.closeRecord ?? this.readAgentCloseRecord(projectRoot, task.taskId)

    let workerFields: Record<string, unknown> = {}
    if (!this.isTerminalTaskStatus(task.status)) {
      const snapshot = readWorkerStatusSnapshot(artifacts.statusPath)
      if (snapshot) {
        workerFields = {
          worker_phase: snapshot.phase,
          worker_active_tool: snapshot.activeTool
            ? `${snapshot.activeTool.kind}: ${snapshot.activeTool.title}`
            : null,
          worker_tokens_used: snapshot.tokensUsed,
          worker_tokens_budget: snapshot.tokensBudget,
          worker_tool_uses: snapshot.toolUses,
          worker_last_activity: snapshot.lastActivity,
          worker_recent_activity: snapshot.recentActivity,
        }
      }
    }

    const data = {
      agentId: metadata.agentId,
      agent_id: metadata.agentId,
      agentType: metadata.agentType,
      agent_type: metadata.agentType,
      ...this.buildAgentIdentityFields(metadata),
      description: metadata.description,
      prompt: metadata.prompt,
      taskId: task.taskId,
      status: task.status,
      ...this.buildAgentTerminalFields(task, options),
      ...this.buildAgentCloseFields(task, closeRecord),
      collaboration_summary: this.buildCollaborationSummary(metadata),
      resultAvailable: handoff !== null,
      resultSummary: handoff?.outcome.summary ?? task.resultSummary,
      parent_notification: handoff?.collaboration?.parentNotification ?? null,
      error: task.errorMessage,
      ...workerFields,
      outputFile: artifacts.paneLogPath,
      handoffFile: artifacts.handoffPath,
      eventsFile: artifacts.agentEventsPath,
      teamContext: metadata.teamContext,
      team_context: metadata.teamContext,
      tmux_session_name: task.tmuxSession,
      tmux_window_name: task.tmuxWindow,
      tmux_pane_id: task.tmuxPane,
      timedOut: options.timedOut ?? false,
    }

    return {
      data: this.prunePayloadForSourceKind(metadata, data),
    }
  }

  private buildAgentRoutePayload(
    metadata: ResolvedAgentTask['metadata'],
    executor: ExecutorKind
  ): unknown {
    const data = {
      status: 'executor_routed',
      agentId: metadata.agentId,
      agent_id: metadata.agentId,
      agentType: metadata.agentType,
      agent_type: metadata.agentType,
      ...this.buildAgentIdentityFields(metadata, { isSplitpane: false }),
      description: metadata.description,
      prompt: metadata.prompt,
      collaboration_summary: this.buildCollaborationSummary(metadata),
      route_target: executor,
      externalDispatch: false,
      teamContext: metadata.teamContext,
      team_context: metadata.teamContext,
      nextAction:
        executor === 'human'
          ? 'A human teammate should pick up this role outside the Codex tmux runtime.'
          : 'Claude should handle this role natively instead of dispatching a Codex worker.',
    }

    return {
      data: this.prunePayloadForSourceKind(metadata, data),
    }
  }

  private buildAgentIdentityFields(
    metadata: ResolvedAgentTask['metadata'],
    options: { isSplitpane?: boolean | undefined } = {}
  ): Record<string, unknown> {
    const isSplitpane = options.isSplitpane ?? metadata.isSplitpane

    return {
      name: metadata.name,
      team_name: metadata.teamName,
      teamName: metadata.teamName,
      role_key: metadata.roleKey,
      roleKey: metadata.roleKey,
      executor: metadata.executor,
      lineage: metadata.lineage,
      source_kind: metadata.lineage.sourceKind,
      sourceKind: metadata.lineage.sourceKind,
      parent_agent_id: metadata.lineage.parentAgentId,
      parentAgentId: metadata.lineage.parentAgentId,
      root_agent_id: metadata.lineage.rootAgentId,
      rootAgentId: metadata.lineage.rootAgentId,
      agent_depth: metadata.lineage.depth,
      agentDepth: metadata.lineage.depth,
      collaboration_contract: metadata.collaborationContract,
      collaborationContract: metadata.collaborationContract,
      context_budget: metadata.collaborationContract.contextBudget,
      contextBudget: metadata.collaborationContract.contextBudget,
      team_goal: metadata.teamGoal,
      role_brief: metadata.roleBrief,
      color: metadata.color,
      is_splitpane: isSplitpane,
      isSplitpane,
      plan_mode_required: metadata.planModeRequired,
      planModeRequired: metadata.planModeRequired,
    }
  }

  private prunePayloadForSourceKind(
    metadata: ResolvedAgentTask['metadata'],
    data: Record<string, unknown>
  ): Record<string, unknown> {
    if (metadata.lineage.sourceKind !== 'job_worker') {
      return data
    }

    const pruned = { ...data }
    for (const key of [
      'name',
      'team_name',
      'teamName',
      'role_key',
      'roleKey',
      'team_goal',
      'role_brief',
      'color',
      'is_splitpane',
      'isSplitpane',
      'plan_mode_required',
      'planModeRequired',
      'collaboration_contract',
      'collaborationContract',
      'description',
      'prompt',
      'collaboration_summary',
      'parent_notification',
      'teamContext',
      'team_context',
    ]) {
      delete pruned[key]
    }

    return pruned
  }

  private buildAgentTerminalFields(
    task: TaskRecord,
    options: { timedOut?: boolean | undefined } = {}
  ): Record<string, unknown> {
    const terminal = this.isTerminalTaskStatus(task.status)
    const terminalKind = terminal ? task.status : null
    const timedOut = options.timedOut ?? false
    const resumable = timedOut || task.status === 'failed' || task.status === 'cancelled'

    return {
      terminal,
      terminal_kind: terminalKind,
      terminalKind,
      resumable,
      timed_out: timedOut,
      timedOut,
      timed_out_reason: timedOut ? 'timeout_wait_elapsed' : null,
      timedOutReason: timedOut ? 'timeout_wait_elapsed' : null,
    }
  }

  private buildAgentCloseFields(
    task: TaskRecord,
    closeRecord: AgentCloseRecord | null
  ): Record<string, unknown> {
    const closeRequested = closeRecord !== null
    const closed = closeRequested && task.status === 'cancelled'
    const closeReason = closed ? 'explicit_close' : null

    return {
      close_requested: closeRequested,
      closeRequested,
      close_request_reason: closeRecord?.requestReason ?? null,
      closeRequestReason: closeRecord?.requestReason ?? null,
      close_request_id: closeRecord?.shutdownRequestId ?? null,
      closeRequestId: closeRecord?.shutdownRequestId ?? null,
      closed,
      closed_reason: closeReason,
      closedReason: closeReason,
    }
  }

  private buildContinuationDigest(handoff: TaskHandoffArtifact | null): Record<string, unknown> | null {
    if (!handoff) {
      return null
    }

    return {
      summary: handoff.continuation.summary,
      recommended_next_prompt: handoff.continuation.recommendedNextPrompt,
      context_paths: handoff.continuation.contextPaths,
    }
  }

  private buildCollaborationSummary(metadata: ResolvedAgentTask['metadata']): Record<string, unknown> {
    return {
      team_name: metadata.teamName,
      role_key: metadata.roleKey,
      executor: metadata.executor,
      source_kind: metadata.lineage.sourceKind,
      context_budget: metadata.collaborationContract.contextBudget,
      parent_agent_id: metadata.lineage.parentAgentId,
      root_agent_id: metadata.lineage.rootAgentId,
      depth: metadata.lineage.depth,
    }
  }

  private buildResumeContext(
    resumedFromAgentId: string,
    task: TaskRecord,
    artifacts: TaskArtifactsShape,
    handoff: TaskHandoffArtifact | null
  ): Record<string, unknown> {
    return {
      resumed_from_agent_id: resumedFromAgentId,
      task_id: task.taskId,
      current_status: handoff?.outcome.status ?? task.status,
      result_available: handoff !== null,
      handoff_path: artifacts.handoffPath,
      handoff_summary: handoff?.outcome.summary ?? null,
      continuation_digest: this.buildContinuationDigest(handoff),
      parent_notification: handoff?.collaboration?.parentNotification ?? null,
      resume_hint: handoff?.collaboration?.resumeHint ?? {
        resumable: task.status === 'failed' || task.status === 'cancelled',
        nextAction:
          'Inspect the compact handoff before deciding whether to continue or redispatch this delegated agent.',
      },
    }
  }

  // -- Internal: executor routing ---------------------------------------------

  private resolveEffectiveExecutor(
    projectRoot: string,
    metadata: ResolvedAgentTask['metadata']
  ): ExecutorKind | null {
    const routedExecutor =
      metadata.roleKey !== null
        ? resolveRoleExecutor(loadRoleRoutingConfig(projectRoot), metadata.roleKey)
        : null

    return routedExecutor ?? metadata.executor ?? (metadata.teamName && metadata.name ? 'codex' : null)
  }

  private isTerminalTaskStatus(status: TaskRecord['status']): boolean {
    return status === 'succeeded' || status === 'failed' || status === 'cancelled'
  }

  // -- Internal: close record I/O ---------------------------------------------

  private normalizeCloseRequestReason(reason: string | undefined): string | null {
    if (!reason) {
      return null
    }

    const trimmed = reason.trim()
    return trimmed ? trimmed : null
  }

  private readAgentCloseRecord(projectRoot: string, taskId: string): AgentCloseRecord | null {
    const closePath = resolveTaskClosePath(projectRoot, taskId)
    if (!existsSync(closePath)) {
      return null
    }

    try {
      const parsed = JSON.parse(readFileSync(closePath, 'utf8')) as Partial<AgentCloseRecord>
      if (
        parsed?.schemaVersion !== 1 ||
        parsed?.kind !== 'cco-agent-close' ||
        typeof parsed.agentId !== 'string' ||
        typeof parsed.taskId !== 'string' ||
        typeof parsed.requestedAt !== 'string'
      ) {
        return null
      }

      return {
        schemaVersion: 1,
        kind: 'cco-agent-close',
        agentId: parsed.agentId,
        taskId: parsed.taskId,
        requestedAt: parsed.requestedAt,
        requestReason:
          typeof parsed.requestReason === 'string' && parsed.requestReason.trim()
            ? parsed.requestReason.trim()
            : null,
        shutdownRequestId:
          typeof parsed.shutdownRequestId === 'string' && parsed.shutdownRequestId.trim()
            ? parsed.shutdownRequestId.trim()
            : null,
      }
    } catch {
      return null
    }
  }

  private writeAgentCloseRecord(
    projectRoot: string,
    input: {
      agentId: string
      taskId: string
      requestReason: string | null
      shutdownRequestId: string | null
    }
  ): AgentCloseRecord {
    const closePath = resolveTaskClosePath(projectRoot, input.taskId)
    const record: AgentCloseRecord = {
      schemaVersion: 1,
      kind: 'cco-agent-close',
      agentId: input.agentId,
      taskId: input.taskId,
      requestedAt: new Date().toISOString(),
      requestReason: input.requestReason,
      shutdownRequestId: input.shutdownRequestId,
    }

    atomicWrite(closePath, `${JSON.stringify(record, null, 2)}\n`)
    return record
  }

  // -- Internal: budget pruning -----------------------------------------------

  private pruneTeamMembersForBudget(
    members: TeamRuntimeMember[],
    contextBudget: ContextBudgetPolicy | null
  ): unknown[] {
    if (contextBudget !== 'minimal') {
      return members
    }

    return members.map((member) => ({
      name: member.name,
      agentId: member.agentId,
      agentType: member.agentType,
      roleKey: member.roleKey,
      executor: member.executor,
      backendType: member.backendType,
      taskId: member.taskId,
      taskType: member.taskType,
      status: member.status,
      sourceKind: member.sourceKind,
      parentAgentId: member.parentAgentId,
      rootAgentId: member.rootAgentId,
      depth: member.depth,
      contextBudget: member.contextBudget,
      tmuxSessionName: member.tmuxSessionName,
      tmuxWindowName: member.tmuxWindowName,
      tmuxPaneId: member.tmuxPaneId,
      joinedAt: member.joinedAt,
      launchedAt: member.launchedAt,
      updatedAt: member.updatedAt,
    }))
  }

  private pruneTeamTasksForBudget(
    tasks: TeamTaskListItem[],
    contextBudget: ContextBudgetPolicy | null
  ): unknown[] {
    if (contextBudget !== 'minimal') {
      return tasks
    }

    return tasks.map((task) => ({
      taskId: task.taskId,
      title: task.title,
      assignedTo: task.assignedTo,
      roleKey: task.roleKey,
      executor: task.executor,
      taskType: task.taskType,
      status: task.status,
      summary: task.summary,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    }))
  }
}

// ---------------------------------------------------------------------------
// Standalone helper
// ---------------------------------------------------------------------------

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}
