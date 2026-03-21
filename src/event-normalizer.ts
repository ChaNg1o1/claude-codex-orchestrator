import { appendFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

import type { TaskArtifacts, TaskRecord, TaskStatus } from './types.js'
import type {
  AppServerThread,
  AppServerTurn,
  AppServerTurnCompletedNotification,
} from './backends/codex-app-server.js'

// ---------------------------------------------------------------------------
// Event normalizer — maps Codex app-server notifications to coco artifacts
// ---------------------------------------------------------------------------

/**
 * Normalized status snapshot written to status.json.
 * Compatible with the existing WorkerStatusSnapshot shape.
 */
export interface NormalizedStatus {
  taskId: string
  phase: string
  status: string
  summary: string
  tokensUsed: number | null
  toolUses: number | null
  activeTool: { kind: string; title: string } | null
  lastActivity: string
  recentActivity: string[]
  updatedAt: string
}

/**
 * Normalize a Codex app-server notification into durable artifacts.
 */
export function normalizeAppServerNotification(
  method: string,
  params: unknown,
  task: TaskRecord,
  artifacts: TaskArtifacts,
): NormalizedStatus | null {
  switch (method) {
    case 'turnStarted':
      return writeTurnStartedStatus(params, task, artifacts)
    case 'turnCompleted':
      return writeTurnCompletedStatus(params as AppServerTurnCompletedNotification, task, artifacts)
    case 'itemStarted':
      return writeItemStartedStatus(params, task, artifacts)
    case 'itemCompleted':
      return writeItemCompletedStatus(params, task, artifacts)
    case 'agentMessageDelta':
      return writeMessageDeltaStatus(params, task, artifacts)
    case 'threadStatusChanged':
      return writeThreadStatusChanged(params, task, artifacts)
    default:
      // Append raw event to agent-events.ndjson for auditability
      appendAgentEvent(artifacts, {
        type: 'app_server_notification',
        method,
        params,
        taskId: task.taskId,
        generatedAt: new Date().toISOString(),
      })
      return null
  }
}

/**
 * Map a Codex app-server turn status to a coco TaskStatus.
 */
export function mapTurnStatusToTaskStatus(turnStatus: string): TaskStatus | null {
  switch (turnStatus) {
    case 'completed':
      return 'succeeded'
    case 'error':
    case 'failed':
      return 'failed'
    case 'interrupted':
      return 'cancelled'
    case 'in_progress':
      return 'running'
    default:
      return null
  }
}

/**
 * Extract a summary from a completed turn's items.
 */
export function extractTurnSummary(turn: AppServerTurn): string {
  if (!turn.items || !Array.isArray(turn.items) || turn.items.length === 0) {
    return turn.error?.message ?? `Turn ${turn.id} ${turn.status}`
  }

  // Find the last assistant message
  for (let i = turn.items.length - 1; i >= 0; i--) {
    const item = turn.items[i] as Record<string, unknown>
    if (item?.type === 'message' && item?.role === 'assistant') {
      const content = item.content as Array<{ type: string; text?: string }> | undefined
      if (content) {
        const textParts = content
          .filter((c) => c.type === 'output_text' && c.text)
          .map((c) => c.text!)
        if (textParts.length > 0) {
          const full = textParts.join('\n')
          return full.length > 500 ? full.slice(0, 497) + '...' : full
        }
      }
    }
  }

  return `Turn ${turn.id} ${turn.status}`
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

function writeTurnStartedStatus(
  _params: unknown,
  task: TaskRecord,
  artifacts: TaskArtifacts,
): NormalizedStatus {
  const status: NormalizedStatus = {
    taskId: task.taskId,
    phase: 'running',
    status: 'running',
    summary: 'Turn started.',
    tokensUsed: null,
    toolUses: null,
    activeTool: null,
    lastActivity: 'Turn started.',
    recentActivity: ['Turn started.'],
    updatedAt: new Date().toISOString(),
  }
  writeStatusSnapshot(artifacts, status)
  appendAgentEvent(artifacts, {
    type: 'system',
    subtype: 'task_progress',
    taskId: task.taskId,
    status: 'running',
    summary: 'Turn started.',
    generatedAt: status.updatedAt,
  })
  return status
}

function writeTurnCompletedStatus(
  params: AppServerTurnCompletedNotification,
  task: TaskRecord,
  artifacts: TaskArtifacts,
): NormalizedStatus {
  const summary = extractTurnSummary(params.turn)
  const turnStatus = params.turn.status
  const mapped = mapTurnStatusToTaskStatus(turnStatus) ?? 'succeeded'

  const status: NormalizedStatus = {
    taskId: task.taskId,
    phase: mapped === 'succeeded' ? 'completed' : mapped === 'failed' ? 'failed' : 'cancelled',
    status: mapped,
    summary,
    tokensUsed: null,
    toolUses: null,
    activeTool: null,
    lastActivity: `Turn completed: ${turnStatus}`,
    recentActivity: [`Turn completed: ${turnStatus}`, summary.slice(0, 200)],
    updatedAt: new Date().toISOString(),
  }
  writeStatusSnapshot(artifacts, status)
  appendAgentEvent(artifacts, {
    type: 'system',
    subtype: 'task_notification',
    taskId: task.taskId,
    status: turnStatus === 'completed' ? 'completed' : 'failed',
    summary,
    generatedAt: status.updatedAt,
  })
  return status
}

function writeItemStartedStatus(
  params: unknown,
  task: TaskRecord,
  artifacts: TaskArtifacts,
): NormalizedStatus {
  const p = params as Record<string, unknown> | undefined
  const itemType = (p?.type as string) ?? 'unknown'
  const activity = `Item started: ${itemType}`

  const status: NormalizedStatus = {
    taskId: task.taskId,
    phase: 'running_tool',
    status: 'running',
    summary: activity,
    tokensUsed: null,
    toolUses: null,
    activeTool: { kind: itemType, title: activity },
    lastActivity: activity,
    recentActivity: [activity],
    updatedAt: new Date().toISOString(),
  }
  writeStatusSnapshot(artifacts, status)
  return status
}

function writeItemCompletedStatus(
  params: unknown,
  task: TaskRecord,
  artifacts: TaskArtifacts,
): NormalizedStatus {
  const p = params as Record<string, unknown> | undefined
  const itemType = (p?.type as string) ?? 'unknown'
  const activity = `Item completed: ${itemType}`

  const status: NormalizedStatus = {
    taskId: task.taskId,
    phase: 'running',
    status: 'running',
    summary: activity,
    tokensUsed: null,
    toolUses: null,
    activeTool: null,
    lastActivity: activity,
    recentActivity: [activity],
    updatedAt: new Date().toISOString(),
  }
  writeStatusSnapshot(artifacts, status)
  return status
}

function writeMessageDeltaStatus(
  params: unknown,
  task: TaskRecord,
  artifacts: TaskArtifacts,
): NormalizedStatus {
  const p = params as Record<string, unknown> | undefined
  const text = (p?.delta as string) ?? ''
  const truncated = text.length > 200 ? text.slice(0, 197) + '...' : text

  const status: NormalizedStatus = {
    taskId: task.taskId,
    phase: 'running',
    status: 'running',
    summary: truncated || 'Agent is writing...',
    tokensUsed: null,
    toolUses: null,
    activeTool: null,
    lastActivity: truncated || 'Agent is writing...',
    recentActivity: [truncated || 'Agent is writing...'],
    updatedAt: new Date().toISOString(),
  }
  writeStatusSnapshot(artifacts, status)
  return status
}

function writeThreadStatusChanged(
  params: unknown,
  task: TaskRecord,
  artifacts: TaskArtifacts,
): NormalizedStatus {
  const p = params as Record<string, unknown> | undefined
  const threadStatus = (p?.status as string) ?? 'unknown'

  const status: NormalizedStatus = {
    taskId: task.taskId,
    phase: threadStatus,
    status: threadStatus === 'completed' ? 'succeeded' : threadStatus === 'error' ? 'failed' : 'running',
    summary: `Thread status: ${threadStatus}`,
    tokensUsed: null,
    toolUses: null,
    activeTool: null,
    lastActivity: `Thread status: ${threadStatus}`,
    recentActivity: [`Thread status: ${threadStatus}`],
    updatedAt: new Date().toISOString(),
  }
  writeStatusSnapshot(artifacts, status)
  return status
}

function writeStatusSnapshot(artifacts: TaskArtifacts, status: NormalizedStatus): void {
  mkdirSync(path.dirname(artifacts.statusPath), { recursive: true })
  const tmpPath = `${artifacts.statusPath}.tmp-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`
  writeFileSync(tmpPath, JSON.stringify(status, null, 2) + '\n')
  renameSync(tmpPath, artifacts.statusPath)
}

function appendAgentEvent(artifacts: TaskArtifacts, event: Record<string, unknown>): void {
  mkdirSync(path.dirname(artifacts.agentEventsPath), { recursive: true })
  appendFileSync(artifacts.agentEventsPath, JSON.stringify(event) + '\n')
}
