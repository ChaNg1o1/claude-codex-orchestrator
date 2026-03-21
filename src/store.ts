import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import type { ApprovalState, BlackboardState, CreateTaskInput, FinalizeTaskInput, TaskRecord, TaskStatus } from './types.js'

const TERMINAL_TASK_STATUSES = new Set<TaskStatus>(['succeeded', 'failed', 'cancelled'])

const ALLOWED_TRANSITIONS: Record<Exclude<TaskStatus, 'succeeded' | 'failed' | 'cancelled'>, TaskStatus[]> = {
  queued: ['launching'],
  launching: ['running', 'failed', 'cancel_requested'],
  running: ['succeeded', 'failed', 'cancel_requested'],
  cancel_requested: ['cancelled', 'failed'],
}

interface TaskRow {
  task_id: string
  title: string
  instructions: string
  task_type: TaskRecord['taskType']
  workspace_mode: TaskRecord['workspaceMode']
  status: TaskRecord['status']
  workspace_path: string
  blackboard_version: number
  acpx_session_name: string
  tmux_session: string | null
  tmux_window: string | null
  tmux_pane: string | null
  worker_pid: number | null
  executor_kind: string | null
  runtime_kind: string | null
  backend_thread_id: string | null
  backend_turn_id: string | null
  approval_state: string | null
  last_event_cursor: string | null
  result_summary: string | null
  result_payload_path: string | null
  error_code: string | null
  error_message: string | null
  created_at: string
  updated_at: string
  started_at: string | null
  finished_at: string | null
}

interface BlackboardRow {
  version: number
  latest_path: string | null
  next_version: number
  updated_at: string
}

export interface ReservedBlackboardVersion {
  version: number
}

export class TaskTransitionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskTransitionError'
  }
}

export class TaskConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskConflictError'
  }
}

export class TaskStore {
  private readonly db: DatabaseSync

  constructor(private readonly dbPath: string) {
    mkdirSync(path.dirname(dbPath), { recursive: true })
    this.db = new DatabaseSync(dbPath)
    this.configure()
    this.initialize()
  }

  close(): void {
    this.db.close()
  }

  createTask(input: CreateTaskInput): TaskRecord {
    const now = nowIso()

    this.withTransaction(() => {
      if (input.taskType !== 'read') {
        const conflict = this.db
          .prepare(`
            select task_id, title, status
            from tasks
            where task_type != 'read'
              and status not in ('succeeded', 'failed', 'cancelled')
            order by created_at asc
            limit 1
          `)
          .get() as { task_id: string; title: string; status: TaskStatus } | undefined

        if (conflict) {
          throw new TaskConflictError(
            `Cannot create ${input.taskType} task while non-read task ${conflict.task_id} (${conflict.title}) is ${conflict.status}`
          )
        }
      }

      this.db.prepare(`
        insert into tasks (
          task_id,
          title,
          instructions,
          task_type,
          workspace_mode,
          status,
          workspace_path,
          blackboard_version,
          acpx_session_name,
          created_at,
          updated_at
        ) values (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
      `).run(
        input.taskId,
        input.title,
        input.instructions,
        input.taskType,
        input.workspaceMode,
        input.workspacePath,
        input.blackboardVersion,
        input.acpxSessionName,
        now,
        now
      )
    })

    return this.getTaskOrThrow(input.taskId)
  }

  getTask(taskId: string): TaskRecord | null {
    const row = this.db.prepare('select * from tasks where task_id = ?').get(taskId) as TaskRow | undefined
    return row ? mapTaskRow(row) : null
  }

  listTasks(): TaskRecord[] {
    const rows = this.db.prepare('select * from tasks order by created_at asc').all() as unknown as TaskRow[]
    return rows.map(mapTaskRow)
  }

  updateTask(taskId: string, patch: { [K in keyof Pick<TaskRecord, 'tmuxSession' | 'tmuxWindow' | 'tmuxPane' | 'workerPid' | 'resultSummary' | 'resultPayloadPath' | 'errorCode' | 'errorMessage'>]?: Pick<TaskRecord, K>[K] | null }): TaskRecord {
    this.withTransaction(() => {
      const current = this.getTaskOrThrow(taskId)
      const now = nowIso()

      this.db.prepare(`
        update tasks
        set tmux_session = ?,
            tmux_window = ?,
            tmux_pane = ?,
            worker_pid = ?,
            result_summary = ?,
            result_payload_path = ?,
            error_code = ?,
            error_message = ?,
            updated_at = ?
        where task_id = ?
      `).run(
        'tmuxSession' in patch ? patch.tmuxSession : current.tmuxSession,
        'tmuxWindow' in patch ? patch.tmuxWindow : current.tmuxWindow,
        'tmuxPane' in patch ? patch.tmuxPane : current.tmuxPane,
        'workerPid' in patch ? patch.workerPid : current.workerPid,
        'resultSummary' in patch ? patch.resultSummary : current.resultSummary,
        'resultPayloadPath' in patch ? patch.resultPayloadPath : current.resultPayloadPath,
        'errorCode' in patch ? patch.errorCode : current.errorCode,
        'errorMessage' in patch ? patch.errorMessage : current.errorMessage,
        now,
        taskId
      )
    })

    return this.getTaskOrThrow(taskId)
  }

  updateRuntimeState(taskId: string, patch: {
    executorKind?: TaskRecord['executorKind']
    runtimeKind?: TaskRecord['runtimeKind']
    backendThreadId?: string | null
    backendTurnId?: string | null
    approvalState?: ApprovalState
    lastEventCursor?: string | null
  }): TaskRecord {
    this.withTransaction(() => {
      const current = this.getTaskOrThrow(taskId)
      const now = nowIso()

      this.db.prepare(`
        update tasks
        set executor_kind = ?,
            runtime_kind = ?,
            backend_thread_id = ?,
            backend_turn_id = ?,
            approval_state = ?,
            last_event_cursor = ?,
            updated_at = ?
        where task_id = ?
      `).run(
        'executorKind' in patch ? patch.executorKind : current.executorKind,
        'runtimeKind' in patch ? patch.runtimeKind : current.runtimeKind,
        'backendThreadId' in patch ? patch.backendThreadId : current.backendThreadId,
        'backendTurnId' in patch ? patch.backendTurnId : current.backendTurnId,
        'approvalState' in patch ? patch.approvalState : current.approvalState,
        'lastEventCursor' in patch ? patch.lastEventCursor : current.lastEventCursor,
        now,
        taskId
      )
    })

    return this.getTaskOrThrow(taskId)
  }

  transitionTask(taskId: string, nextStatus: Exclude<TaskStatus, 'succeeded' | 'failed' | 'cancelled'>): TaskRecord {
    this.withTransaction(() => {
      const current = this.getTaskOrThrow(taskId)
      this.assertCanTransition(current.status, nextStatus)

      const now = nowIso()
      const startedAt =
        nextStatus === 'running' && current.startedAt === null ? now : current.startedAt

      this.db.prepare(`
        update tasks
        set status = ?,
            updated_at = ?,
            started_at = ?
        where task_id = ?
      `).run(nextStatus, now, startedAt, taskId)
    })

    return this.getTaskOrThrow(taskId)
  }

  finalizeTask(taskId: string, input: FinalizeTaskInput): TaskRecord {
    this.withTransaction(() => {
      const current = this.getTaskOrThrow(taskId)

      if (TERMINAL_TASK_STATUSES.has(current.status)) {
        if (this.isSameTerminalPayload(current, input)) {
          return
        }

        throw new TaskTransitionError(
          `Task ${taskId} is already terminal with status ${current.status}`
        )
      }

      this.assertCanFinalize(current.status, input.status)

      const now = nowIso()
      this.db.prepare(`
        update tasks
        set status = ?,
            result_summary = ?,
            result_payload_path = ?,
            error_code = ?,
            error_message = ?,
            updated_at = ?,
            finished_at = ?
        where task_id = ?
      `).run(
        input.status,
        input.resultSummary ?? null,
        input.resultPayloadPath ?? null,
        input.errorCode ?? null,
        input.errorMessage ?? null,
        now,
        now,
        taskId
      )
    })

    return this.getTaskOrThrow(taskId)
  }

  reserveBlackboardVersion(): ReservedBlackboardVersion {
    let version = 0

    this.withTransaction(() => {
      const current = this.getBlackboardRowOrThrow()
      version = Math.max(current.next_version, current.version + 1)

      this.db.prepare(`
        update blackboard_state
        set next_version = ?
        where singleton_id = 1
      `).run(version + 1)
    })

    return { version }
  }

  finalizeBlackboardPublication(input: {
    version: number
    latestPath: string
  }): BlackboardState {
    this.withTransaction(() => {
      const current = this.getBlackboardRowOrThrow()

      if (input.version <= current.version) {
        throw new Error(
          `Cannot finalize stale blackboard version ${input.version}; current published version is ${current.version}`
        )
      }

      const now = nowIso()
      const nextVersion = Math.max(current.next_version, input.version + 1)

      this.db.prepare(`
        update blackboard_state
        set version = ?,
            latest_path = ?,
            next_version = ?,
            updated_at = ?
        where singleton_id = 1
      `).run(input.version, input.latestPath, nextVersion, now)
    })

    return this.getBlackboardStateOrThrow()
  }

  getBlackboardVersion(): number {
    return this.getBlackboardState()?.version ?? 0
  }

  getBlackboardState(): BlackboardState | null {
    const row = this.getBlackboardRow()

    if (!row) {
      return null
    }

    return {
      version: row.version,
      latestPath: row.latest_path,
      updatedAt: row.updated_at,
    }
  }

  private configure(): void {
    this.db.exec(`
      pragma journal_mode = wal;
      pragma synchronous = normal;
      pragma busy_timeout = 5000;
      pragma foreign_keys = on;
    `)
  }

  private initialize(): void {
    this.db.exec(`
      create table if not exists tasks (
        task_id text primary key,
        title text not null,
        instructions text not null,
        task_type text not null,
        workspace_mode text not null,
        status text not null,
        workspace_path text not null,
        blackboard_version integer not null,
        acpx_session_name text not null,
        tmux_session text,
        tmux_window text,
        tmux_pane text,
        result_summary text,
        result_payload_path text,
        error_code text,
        error_message text,
        created_at text not null,
        updated_at text not null,
        started_at text,
        finished_at text
      );

      create table if not exists blackboard_state (
        singleton_id integer primary key check (singleton_id = 1),
        version integer not null,
        latest_path text,
        next_version integer not null default 1,
        updated_at text not null
      );
    `)

    this.ensureColumn('blackboard_state', 'next_version', 'integer not null default 1')
    this.ensureColumn('tasks', 'worker_pid', 'integer')
    this.ensureColumn('tasks', 'executor_kind', 'text')
    this.ensureColumn('tasks', 'runtime_kind', 'text')
    this.ensureColumn('tasks', 'backend_thread_id', 'text')
    this.ensureColumn('tasks', 'backend_turn_id', 'text')
    this.ensureColumn('tasks', 'approval_state', "text default 'none'")
    this.ensureColumn('tasks', 'last_event_cursor', 'text')

    const now = nowIso()
    this.db.prepare(`
      insert into blackboard_state (singleton_id, version, latest_path, next_version, updated_at)
      values (1, 0, null, 1, ?)
      on conflict(singleton_id) do nothing
    `).run(now)

    this.normalizeBlackboardState()
  }

  private getTaskOrThrow(taskId: string): TaskRecord {
    const task = this.getTask(taskId)

    if (!task) {
      throw new Error(`Task ${taskId} does not exist`)
    }

    return task
  }

  private getBlackboardStateOrThrow(): BlackboardState {
    const state = this.getBlackboardState()

    if (!state) {
      throw new Error('Blackboard state missing')
    }

    return state
  }

  private getBlackboardRow(): BlackboardRow | null {
    const row = this.db
      .prepare('select version, latest_path, next_version, updated_at from blackboard_state where singleton_id = 1')
      .get() as BlackboardRow | undefined

    return row ?? null
  }

  private getBlackboardRowOrThrow(): BlackboardRow {
    const row = this.getBlackboardRow()

    if (!row) {
      throw new Error('Blackboard row missing')
    }

    return row
  }

  private normalizeBlackboardState(): void {
    const row = this.getBlackboardRow()

    if (!row) {
      return
    }

    const nextVersion = Math.max(row.next_version, row.version + 1)
    if (nextVersion === row.next_version) {
      return
    }

    this.db.prepare(`
      update blackboard_state
      set next_version = ?
      where singleton_id = 1
    `).run(nextVersion)
  }

  private ensureColumn(tableName: string, columnName: string, definition: string): void {
    if (!/^[a-z_]+$/.test(tableName) || !/^[a-z_]+$/.test(columnName)) {
      throw new Error(`Invalid identifier: ${tableName}.${columnName}`)
    }

    const columns = this.db.prepare(`pragma table_info(${tableName})`).all() as Array<{
      name: string
    }>

    if (columns.some((column) => column.name === columnName)) {
      return
    }

    this.db.exec(`alter table ${tableName} add column ${columnName} ${definition}`)
  }

  private assertCanTransition(currentStatus: TaskStatus, nextStatus: TaskStatus): void {
    const allowed = ALLOWED_TRANSITIONS[currentStatus as keyof typeof ALLOWED_TRANSITIONS] ?? []
    if (!allowed.includes(nextStatus)) {
      throw new TaskTransitionError(
        `Cannot transition task from ${currentStatus} to ${nextStatus}`
      )
    }
  }

  private assertCanFinalize(currentStatus: TaskStatus, nextStatus: FinalizeTaskInput['status']): void {
    if (nextStatus === 'succeeded' && currentStatus !== 'running') {
      throw new TaskTransitionError(
        `Cannot finalize task as succeeded from ${currentStatus}`
      )
    }

    if (nextStatus === 'cancelled' && currentStatus !== 'cancel_requested') {
      throw new TaskTransitionError(
        `Cannot finalize task as cancelled from ${currentStatus}`
      )
    }

    if (nextStatus === 'failed' && !['launching', 'running', 'cancel_requested'].includes(currentStatus)) {
      throw new TaskTransitionError(
        `Cannot finalize task as failed from ${currentStatus}`
      )
    }
  }

  private isSameTerminalPayload(current: TaskRecord, input: FinalizeTaskInput): boolean {
    return (
      current.status === input.status &&
      current.resultSummary === (input.resultSummary ?? null) &&
      current.resultPayloadPath === (input.resultPayloadPath ?? null) &&
      current.errorCode === (input.errorCode ?? null) &&
      current.errorMessage === (input.errorMessage ?? null)
    )
  }

  private withTransaction<T>(fn: () => T): T {
    this.db.exec('begin immediate')

    try {
      const result = fn()
      this.db.exec('commit')
      return result
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }
  }
}

function mapTaskRow(row: TaskRow): TaskRecord {
  return {
    taskId: row.task_id,
    title: row.title,
    instructions: row.instructions,
    taskType: row.task_type,
    workspaceMode: row.workspace_mode,
    status: row.status,
    workspacePath: row.workspace_path,
    blackboardVersion: row.blackboard_version,
    acpxSessionName: row.acpx_session_name,
    tmuxSession: row.tmux_session,
    tmuxWindow: row.tmux_window,
    tmuxPane: row.tmux_pane,
    workerPid: row.worker_pid,
    executorKind: (row.executor_kind as TaskRecord['executorKind']) ?? null,
    runtimeKind: (row.runtime_kind as TaskRecord['runtimeKind']) ?? null,
    backendThreadId: row.backend_thread_id,
    backendTurnId: row.backend_turn_id,
    approvalState: (row.approval_state as ApprovalState) ?? 'none',
    lastEventCursor: row.last_event_cursor,
    resultSummary: row.result_summary,
    resultPayloadPath: row.result_payload_path,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  }
}

function nowIso(): string {
  return new Date().toISOString()
}
