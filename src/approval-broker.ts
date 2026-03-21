import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

import type { ApprovalState, TaskRecord } from './types.js'
import { TaskStore } from './store.js'
import { resolveStateDbPath } from './paths.js'

// ---------------------------------------------------------------------------
// Approval types
// ---------------------------------------------------------------------------

export type ApprovalKind =
  | 'command_execution'
  | 'file_change'
  | 'apply_patch'
  | 'permissions_request'
  | 'mcp_elicitation'
  | 'tool_user_input'
  | 'unknown'

export type ApprovalResolution = 'approved' | 'denied'

export interface ApprovalRequest {
  approvalId: string
  taskId: string
  backendRequestId: string | number
  kind: ApprovalKind
  summary: string
  details: unknown
  createdAt: string
  resolvedAt: string | null
  resolution: ApprovalResolution | null
}

// ---------------------------------------------------------------------------
// In-memory approval store (backed by .cco/tasks/<taskId>/approvals.ndjson)
// ---------------------------------------------------------------------------

function resolveApprovalsPath(projectRoot: string, taskId: string): string {
  return path.join(projectRoot, '.cco', 'tasks', taskId, 'approvals.ndjson')
}

function atomicAppend(filePath: string, data: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  appendFileSync(filePath, data)
}

// ---------------------------------------------------------------------------
// ApprovalBroker
// ---------------------------------------------------------------------------

export class ApprovalBroker {
  private readonly pending = new Map<string, ApprovalRequest>()

  /**
   * Record an incoming approval request from the app-server.
   * Updates the task's approvalState to 'awaiting_approval'.
   */
  recordRequest(
    projectRoot: string,
    taskId: string,
    backendRequestId: string | number,
    kind: ApprovalKind,
    summary: string,
    details: unknown,
  ): ApprovalRequest {
    const approvalId = `approval-${randomUUID().slice(0, 12)}`
    const now = new Date().toISOString()

    const request: ApprovalRequest = {
      approvalId,
      taskId,
      backendRequestId,
      kind,
      summary,
      details,
      createdAt: now,
      resolvedAt: null,
      resolution: null,
    }

    this.pending.set(approvalId, request)

    // Persist to approvals NDJSON
    const approvalsPath = resolveApprovalsPath(projectRoot, taskId)
    atomicAppend(approvalsPath, JSON.stringify(request) + '\n')

    // Update task state
    const store = new TaskStore(resolveStateDbPath(projectRoot))
    try {
      store.updateRuntimeState(taskId, { approvalState: 'awaiting_approval' })
    } finally {
      store.close()
    }

    return request
  }

  /**
   * Resolve a pending approval request.
   * Updates the task's approvalState to 'approved' or 'denied'.
   * Returns the resolved request for the caller to forward to the backend.
   */
  resolve(
    projectRoot: string,
    approvalId: string,
    resolution: ApprovalResolution,
  ): ApprovalRequest {
    const request = this.pending.get(approvalId)
    if (!request) {
      throw new Error(`Unknown approval: ${approvalId}`)
    }

    const now = new Date().toISOString()
    request.resolvedAt = now
    request.resolution = resolution
    this.pending.delete(approvalId)

    // Persist resolution
    const approvalsPath = resolveApprovalsPath(projectRoot, request.taskId)
    atomicAppend(
      approvalsPath,
      JSON.stringify({ ...request, event: 'resolved' }) + '\n',
    )

    // Update task state
    const newState: ApprovalState = resolution === 'approved' ? 'approved' : 'denied'
    const store = new TaskStore(resolveStateDbPath(projectRoot))
    try {
      store.updateRuntimeState(request.taskId, { approvalState: newState })
    } finally {
      store.close()
    }

    return request
  }

  /**
   * List all pending (unresolved) approval requests.
   */
  listPending(taskId?: string): ApprovalRequest[] {
    const all = Array.from(this.pending.values())
    if (taskId) {
      return all.filter((r) => r.taskId === taskId)
    }
    return all
  }

  /**
   * Get a specific approval request by ID.
   */
  get(approvalId: string): ApprovalRequest | null {
    return this.pending.get(approvalId) ?? null
  }

  /**
   * Map an app-server request method to an ApprovalKind.
   */
  static mapMethodToKind(method: string): ApprovalKind {
    switch (method) {
      case 'item/commandExecution/requestApproval':
      case 'execCommandApproval':
        return 'command_execution'
      case 'item/fileChange/requestApproval':
        return 'file_change'
      case 'applyPatchApproval':
        return 'apply_patch'
      case 'item/permissions/requestApproval':
        return 'permissions_request'
      case 'mcpServer/elicitation/request':
        return 'mcp_elicitation'
      case 'item/tool/requestUserInput':
        return 'tool_user_input'
      default:
        return 'unknown'
    }
  }
}
