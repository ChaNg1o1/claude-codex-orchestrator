import type {
  RuntimeBackend,
  RuntimeLaunchInput,
  RuntimeLaunchResult,
  RuntimeReconcileResult,
  RuntimeReadResult,
} from './runtime-backend.js'
import { StdioJsonRpcTransport, type NotificationHandler, type ServerRequestHandler } from './jsonrpc-stdio.js'
import type { TaskArtifacts, TaskRecord } from '../types.js'

// ---------------------------------------------------------------------------
// Codex app-server protocol types (minimal subset)
// ---------------------------------------------------------------------------

export interface AppServerThread {
  id: string
  status: string
  turns: AppServerTurn[]
  cwd: string
  [key: string]: unknown
}

export interface AppServerTurn {
  id: string
  status: string
  items?: unknown[]
  error?: { message: string; additionalDetails?: string } | null
}

export interface AppServerThreadStartResponse {
  thread: AppServerThread
  model: string
  modelProvider: string
  [key: string]: unknown
}

export interface AppServerTurnStartResponse {
  turn: AppServerTurn
}

export interface AppServerTurnCompletedNotification {
  threadId: string
  turn: AppServerTurn
}

// ---------------------------------------------------------------------------
// CodexAppServerBackend
// ---------------------------------------------------------------------------

export interface CodexAppServerBackendDeps {
  /** Override the codex binary path. Defaults to 'codex'. */
  codexBin?: string
  /** Extra CLI args to pass to `codex app-server`. */
  extraArgs?: string[]
  /** Extra env vars for the child process. */
  env?: Record<string, string>
  /** Handler for approval requests from the app-server. */
  onApprovalRequest?: ServerRequestHandler
  /** Handler for notifications from the app-server. */
  onNotification?: NotificationHandler
  /**
   * Override the full spawn args (for testing).
   * When set, codexBin is used as the command and spawnArgs replaces
   * the default ['app-server', '--listen', 'stdio://', ...extraArgs].
   */
  spawnArgs?: string[]
}

export class CodexAppServerBackend implements RuntimeBackend {
  readonly kind = 'codex_app_server' as const

  private transport: StdioJsonRpcTransport | null = null
  private initialized = false
  private readonly codexBin: string
  private readonly extraArgs: string[]
  private readonly env: Record<string, string>
  private readonly onApprovalRequest: ServerRequestHandler
  private readonly onNotification: NotificationHandler

  private readonly spawnArgs: string[] | null

  constructor(deps: CodexAppServerBackendDeps = {}) {
    this.codexBin = deps.codexBin ?? 'codex'
    this.extraArgs = deps.extraArgs ?? []
    this.env = deps.env ?? {}
    this.onApprovalRequest = deps.onApprovalRequest ?? (async () => ({}))
    this.onNotification = deps.onNotification ?? (() => {})
    this.spawnArgs = deps.spawnArgs ?? null
  }

  async launch(input: RuntimeLaunchInput): Promise<RuntimeLaunchResult> {
    await this.ensureTransport()

    // Start a thread
    const threadResponse = await this.transport!.request('thread/start', {
      cwd: input.projectRoot,
      ephemeral: true,
    }) as AppServerThreadStartResponse

    const threadId = threadResponse.thread.id

    // Start a turn with the prompt
    const turnResponse = await this.transport!.request('turn/start', {
      threadId,
      prompt: [{ type: 'input_text', text: input.prompt }],
    }) as AppServerTurnStartResponse

    const turnId = turnResponse.turn.id

    return {
      runtimeState: {
        runtimeKind: 'codex_app_server',
        backendThreadId: threadId,
        backendTurnId: turnId,
        lastEventCursor: null,
      },
      tmux: {
        sessionName: null,
        windowName: null,
        paneId: null,
        isSplitpane: false,
      },
      workerPid: null,
    }
  }

  async reconcile(
    _projectRoot: string,
    task: TaskRecord,
    _artifacts: TaskArtifacts,
  ): Promise<RuntimeReconcileResult> {
    const state = {
      runtimeKind: 'codex_app_server' as const,
      backendThreadId: task.backendThreadId,
      backendTurnId: task.backendTurnId,
      lastEventCursor: task.lastEventCursor,
    }

    if (!this.transport || !task.backendThreadId) {
      return { alive: false, runtimeState: state }
    }

    try {
      const readResult = await this.transport.request('thread/read', {
        threadId: task.backendThreadId,
      }) as { thread: AppServerThread }

      const alive = readResult.thread.status !== 'completed' &&
                    readResult.thread.status !== 'error'

      return { alive, runtimeState: state }
    } catch {
      return { alive: false, runtimeState: state }
    }
  }

  async readRuntimeState(
    _projectRoot: string,
    task: TaskRecord,
  ): Promise<RuntimeReadResult> {
    return {
      runtimeState: {
        runtimeKind: 'codex_app_server',
        backendThreadId: task.backendThreadId,
        backendTurnId: task.backendTurnId,
        lastEventCursor: task.lastEventCursor,
      },
    }
  }

  async interrupt(
    _projectRoot: string,
    task: TaskRecord,
  ): Promise<void> {
    if (!this.transport || !task.backendThreadId || !task.backendTurnId) {
      return
    }

    try {
      await this.transport.request('turn/interrupt', {
        threadId: task.backendThreadId,
        turnId: task.backendTurnId,
      })
    } catch {
      // best effort
    }
  }

  async dispose(): Promise<void> {
    if (this.transport) {
      await this.transport.dispose()
      this.transport = null
      this.initialized = false
    }
  }

  /** Exposed for testing — get the underlying transport. */
  getTransport(): StdioJsonRpcTransport | null {
    return this.transport
  }

  // -----------------------------------------------------------------------
  // Private
  // -----------------------------------------------------------------------

  private async ensureTransport(): Promise<void> {
    if (this.initialized && this.transport) return

    this.transport = new StdioJsonRpcTransport(
      this.codexBin,
      this.spawnArgs ?? ['app-server', '--listen', 'stdio://', ...this.extraArgs],
      this.env,
    )
    this.transport.setNotificationHandler(this.onNotification)
    this.transport.setServerRequestHandler(this.onApprovalRequest)

    await this.transport.start()

    // The app-server expects an initialize handshake
    await this.transport.request('initialize', {
      protocolVersion: '2025-01-01',
      clientInfo: {
        name: 'coco',
        version: '0.1.0',
      },
      capabilities: {},
    })

    await this.transport.notify('initialized', {})

    this.initialized = true
  }
}
