import type { TaskArtifacts, TaskRecord } from '../types.js'
import type { ShellRunner } from '../service.js'

// ---------------------------------------------------------------------------
// RuntimeBackend — executor-neutral abstraction for task execution backends
// ---------------------------------------------------------------------------

/** Identifies which runtime backend was used to launch a task. */
export type RuntimeKind = 'tmux_acpx' | 'codex_app_server'

/** Opaque runtime-specific state persisted alongside the task record. */
export interface RuntimeState {
  runtimeKind: RuntimeKind
  /** Backend-specific thread/session identifier. */
  backendThreadId: string | null
  /** Backend-specific turn/iteration identifier. */
  backendTurnId: string | null
  /** Backend-specific event cursor for incremental reads. */
  lastEventCursor: string | null
}

/** Input to RuntimeBackend.launch(). */
export interface RuntimeLaunchInput {
  projectRoot: string
  taskId: string
  task: TaskRecord
  artifacts: TaskArtifacts
  workerCommand: string
  prompt: string
  wait: boolean
  timeoutMs: number
}

/** Result of RuntimeBackend.launch(). */
export interface RuntimeLaunchResult {
  runtimeState: RuntimeState
  /** tmux pane/session metadata (null for non-tmux backends). */
  tmux: {
    sessionName: string | null
    windowName: string | null
    paneId: string | null
    isSplitpane: boolean
  }
  /** PID of the worker process (null if managed by the backend). */
  workerPid: number | null
}

/** Result of RuntimeBackend.reconcile(). */
export interface RuntimeReconcileResult {
  alive: boolean
  runtimeState: RuntimeState
}

/** Result of RuntimeBackend.readRuntimeState(). */
export interface RuntimeReadResult {
  runtimeState: RuntimeState
}

/**
 * A pluggable execution backend.
 *
 * The service delegates process lifecycle to this interface so that
 * tmux+acpx and codex app-server (and any future backend) share the
 * same control surface.
 */
export interface RuntimeBackend {
  readonly kind: RuntimeKind

  /** Launch a worker for the given task. */
  launch(input: RuntimeLaunchInput): Promise<RuntimeLaunchResult>

  /** Check whether a running task's worker is still alive. */
  reconcile(
    projectRoot: string,
    task: TaskRecord,
    artifacts: TaskArtifacts,
  ): Promise<RuntimeReconcileResult>

  /** Read the current runtime state for a task (non-mutating). */
  readRuntimeState(
    projectRoot: string,
    task: TaskRecord,
  ): Promise<RuntimeReadResult>

  /** Request cooperative interruption of a running task. */
  interrupt(
    projectRoot: string,
    task: TaskRecord,
  ): Promise<void>

  /** Dispose of backend resources (called on service shutdown). */
  dispose(): Promise<void>
}
