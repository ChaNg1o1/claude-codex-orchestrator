import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  appendAgentTaskNotificationEvent,
  appendAgentTaskProgressEvent,
  appendAgentTaskStartedEvent,
  createAgentFacadeMetadata,
  mapTaskStatusToAgentNotificationStatus,
  readAgentFacadeMetadata,
} from './agent-facade.js'
import {
  loadBlackboardSnapshotForState,
  publishBlackboardSnapshot,
} from './blackboard.js'
import { buildCancelAcpxCommand } from './acpx.js'
import { TmuxAcpxBackend } from './backends/tmux-acpx.js'
import type { RuntimeBackend } from './backends/runtime-backend.js'
import {
  resolveBlackboardHistoryDir,
  resolveBlackboardLatestPath,
  resolveSharedSkillsCurrentDir,
  resolveSharedSkillsCurrentManifestPath,
  resolveSharedSkillsVersionDir,
  resolveSharedSkillsVersionManifestPath,
  resolveStateDbPath,
  resolveTaskArtifacts,
} from './paths.js'
import { runDispatchPreflight } from './preflight.js'
import { buildTaskPrompt } from './prompt-builder.js'
import {
  loadRoleRoutingConfig,
  resolveRoleExecutor,
  upsertRoleRoutingEntry,
} from './role-routing.js'
import { buildTaskHandoffArtifact, normalizeTaskResultPayload } from './result-handoff.js'
import { RuntimeRegistry } from './runtime-registry.js'
import {
  loadSharedContextManifest,
  publishSharedContextArtifacts,
  type PublishedSharedContextArtifacts,
} from './shared-context.js'
import { TaskStore } from './store.js'
import { ensureTeamRuntime, recordTeamMemberLaunch, recordTeamTaskCompletion } from './team-runtime.js'
import {
  parseTmuxPaneMetadata,
  planTmuxTaskLaunch,
  type TmuxLaunchPlan,
  type TmuxLaunchMode,
  type TmuxSplitDirection,
} from './tmux.js'
import type {
  AgentFacadeMetadata,
  BlackboardState,
  CanonicalRoleKey,
  ExecutorKind,
  RoleRoutingConfig,
  SharedContextManifest,
  TaskArtifacts,
  TaskHandoffArtifact,
  TaskRecord,
} from './types.js'
import { planWorkspace, prepareWorkspace, WorktreePrepareConflictError } from './workspace.js'
import { buildWorkerRunnerShellCommand } from './worker-runner.js'

export interface CommandResult {
  exitCode: number
  stdout: string
  stderr: string
}

export type ShellRunner = (
  command: string[],
  options?: { cwd?: string }
) => Promise<CommandResult>

export interface DispatchTaskInput {
  projectRoot: string
  title: string
  instructions: string
  taskType: 'read' | 'write' | 'hybrid'
  wait: boolean
  agentFacade?: AgentFacadeMetadata | undefined
  timeoutMs?: number | undefined
}

export interface DispatchTaskResult {
  task: TaskRecord
  tmux: {
    sessionName: string | null
    windowName: string | null
    paneId: string | null
    isSplitpane?: boolean | undefined
  }
  artifacts: TaskArtifacts
  handoff: TaskHandoffArtifact | null
  timedOut?: boolean
}

export interface PublishedSharedContext {
  version: number
  latestPath: string
  historyPath: string
  content: string
  manifestPath: string
  manifest: SharedContextManifest
}

export interface ServiceDeps {
  shellRunner?: ShellRunner
  idGenerator?: () => string
  sleep?: (ms: number) => Promise<void>
  workerEntryPath?: string
  tmuxStrategy?: TmuxStrategy
  runtimeRegistry?: RuntimeRegistry
}

export interface TmuxStrategy {
  mode: TmuxLaunchMode
  splitTargetPane?: string
  splitDirection?: TmuxSplitDirection
  splitPercent?: number
}

export class CodexOrchestratorService {
  private readonly shellRunner: ShellRunner
  private readonly idGenerator: () => string
  private readonly sleep: (ms: number) => Promise<void>
  private readonly workerEntryPath: string
  private readonly tmuxStrategy: TmuxStrategy
  readonly runtimeRegistry: RuntimeRegistry
  private workerAreaPane: string | null = null

  constructor(deps: ServiceDeps = {}) {
    this.shellRunner = deps.shellRunner ?? runCommand
    this.idGenerator = deps.idGenerator ?? defaultTaskId
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.workerEntryPath = deps.workerEntryPath ?? resolveDefaultWorkerEntryPath(import.meta.url)
    this.tmuxStrategy = deps.tmuxStrategy ?? resolveDefaultTmuxStrategy()

    if (deps.runtimeRegistry) {
      this.runtimeRegistry = deps.runtimeRegistry
    } else {
      this.runtimeRegistry = new RuntimeRegistry()
      this.runtimeRegistry.register(
        new TmuxAcpxBackend({
          shellRunner: this.shellRunner,
          tmuxStrategy: this.tmuxStrategy,
        })
      )
    }
  }

  async publishSharedContext(
    projectRoot: string,
    content: string
  ): Promise<PublishedSharedContext> {
    assertProjectRoot(projectRoot)
    const store = new TaskStore(resolveStateDbPath(projectRoot))

    try {
      const previousState = store.getBlackboardState()
      const previousLatestMirrorContent = loadBlackboardSnapshotForState(previousState)
      const reserved = store.reserveBlackboardVersion()
      let published: Awaited<ReturnType<typeof publishBlackboardSnapshot>> | null = null
      let sharedContext: PublishedSharedContextArtifacts | null = null
      let currentDirBackup: SharedContextCurrentDirBackup | null = null

      try {
        published = publishBlackboardSnapshot({
          projectRoot,
          version: reserved.version,
          content,
        })
        currentDirBackup = backupSharedContextCurrentDir(projectRoot, reserved.version)
        sharedContext = publishSharedContextArtifacts({
          projectRoot,
          version: reserved.version,
          content,
          historyPath: published.historyPath,
        })

        const state = store.finalizeBlackboardPublication({
          version: reserved.version,
          latestPath: published.historyPath,
        })

        finalizeSharedContextCurrentDirBackup(currentDirBackup)

        return {
          version: state.version,
          latestPath: published.latestPath,
          historyPath: published.historyPath,
          content: published.content,
          manifestPath: sharedContext.manifestPath,
          manifest: sharedContext.manifest,
        }
      } catch (error) {
        const currentState = store.getBlackboardState()
        const shouldRestoreAliases = (currentState?.version ?? 0) < reserved.version

        restoreSharedContextCurrentDir(projectRoot, currentDirBackup, shouldRestoreAliases)
        cleanupFailedSharedContextVersion(projectRoot, reserved.version)
        cleanupFailedBlackboardVersion(projectRoot, reserved.version)

        if (shouldRestoreAliases) {
          restoreBlackboardLatestMirror(projectRoot, previousLatestMirrorContent)
        }

        throw error
      }
    } finally {
      store.close()
    }
  }

  async getSharedContext(projectRoot: string): Promise<{
    state: BlackboardState | null
    content: string | null
    manifestPath: string | null
    manifest: SharedContextManifest | null
  }> {
    assertProjectRoot(projectRoot)
    const store = new TaskStore(resolveStateDbPath(projectRoot))

    try {
      const manifest = loadSharedContextManifest(projectRoot)
      const state = store.getBlackboardState()
      return {
        state,
        content: loadBlackboardSnapshotForState(state),
        manifestPath: manifest ? resolveSharedSkillsCurrentManifestPath(projectRoot) : null,
        manifest,
      }
    } finally {
      store.close()
    }
  }

  getRoleRouting(projectRoot: string): RoleRoutingConfig {
    assertProjectRoot(projectRoot)
    return loadRoleRoutingConfig(projectRoot)
  }

  upsertRoleRouting(
    projectRoot: string,
    roleKey: CanonicalRoleKey,
    executor: ExecutorKind
  ): RoleRoutingConfig {
    assertProjectRoot(projectRoot)
    return upsertRoleRoutingEntry(projectRoot, roleKey, executor)
  }

  async dispatchTask(input: DispatchTaskInput): Promise<DispatchTaskResult> {
    assertProjectRoot(input.projectRoot)

    const store = new TaskStore(resolveStateDbPath(input.projectRoot))
    let taskId: string | null = null
    let effectiveAgentFacade: AgentFacadeMetadata | null = null
    let isSplitpane = false

    try {
      taskId = this.idGenerator()
      const blackboardState = store.getBlackboardState()
      const blackboardVersion = blackboardState?.version ?? 0
      const blackboardContent = loadBlackboardSnapshotForState(blackboardState)
      const sharedContextManifest = ensureSharedContextManifest({
        projectRoot: input.projectRoot,
        blackboardVersion,
        blackboardState,
        blackboardContent,
      })
      const sharedContextManifestPath = sharedContextManifest
        ? resolveSharedSkillsCurrentManifestPath(input.projectRoot)
        : null
      const workspacePlan = planWorkspace({
        projectRoot: input.projectRoot,
        taskId,
        taskType: input.taskType,
      })
      const artifacts = resolveTaskArtifacts(input.projectRoot, taskId)

      mkdirSync(artifacts.taskDir, { recursive: true })

      const task = store.createTask({
        taskId,
        title: input.title,
        instructions: input.instructions,
        taskType: input.taskType,
        workspaceMode: workspacePlan.workspaceMode,
        workspacePath: workspacePlan.workspacePath,
        blackboardVersion,
        acpxSessionName: taskId,
      })
      store.transitionTask(taskId, 'launching')

      const preflight = await runDispatchPreflight({
        projectRoot: input.projectRoot,
        taskType: input.taskType,
        workspacePlan,
        workerEntryPath: this.workerEntryPath,
        blackboardVersion,
        sharedContextManifest,
        sharedContextManifestPath,
        shellRunner: this.shellRunner,
        skipTmuxCheck: this.tmuxStrategy.mode === 'none',
      })
      atomicWrite(artifacts.preflightPath, `${JSON.stringify(preflight, null, 2)}\n`)
      if (!preflight.ok) {
        throw new Error(
          `Dispatch preflight failed: ${preflight.checks
            .filter((check) => check.status === 'fail')
            .map((check) => check.id)
            .join(', ')}`
        )
      }

      const workerCommand = buildWorkerRunnerShellCommand({
        projectRoot: input.projectRoot,
        taskId,
        workerEntryPath: this.workerEntryPath,
      })

      // For split mode, subsequent workers target the worker-area pane instead
      // of Claude's pane so that all workers share a bounded region.
      // Validate the cached pane is still alive before reuse.
      if (this.tmuxStrategy.mode === 'split' && this.workerAreaPane) {
        const check = await this.shellRunner([
          'tmux', 'display-message', '-p', '-t', this.workerAreaPane, '#{pane_id}',
        ])
        if (check.exitCode !== 0) {
          this.workerAreaPane = null
        }
      }
      const effectiveSplitTargetPane =
        this.tmuxStrategy.mode === 'split' && this.workerAreaPane
          ? this.workerAreaPane
          : this.tmuxStrategy.splitTargetPane
      const effectiveSplitPercent =
        this.tmuxStrategy.mode === 'split' && this.workerAreaPane
          ? undefined
          : this.tmuxStrategy.splitPercent

      const tmuxPlan = planTmuxTaskLaunch({
        projectRoot: input.projectRoot,
        taskId,
        title: input.title,
        workerCommand,
        mode: this.tmuxStrategy.mode,
        ...(effectiveSplitTargetPane
          ? { splitTargetPane: effectiveSplitTargetPane }
          : {}),
        ...(this.tmuxStrategy.splitDirection
          ? { splitDirection: this.tmuxStrategy.splitDirection }
          : {}),
        ...(effectiveSplitPercent != null
          ? { splitPercent: effectiveSplitPercent }
          : {}),
      })
      isSplitpane = tmuxPlan.mode === 'split'
      effectiveAgentFacade = materializeAgentFacade({
        projectRoot: input.projectRoot,
        metadata: input.agentFacade ?? null,
        isSplitpane,
        taskId,
        title: input.title,
        instructions: input.instructions,
        taskType: input.taskType,
      })

      const requestPayload = {
        ...task,
        artifacts,
        ...buildAgentFacadeRequestPayload(effectiveAgentFacade),
        sharedContext: sharedContextManifest
          ? {
              manifestPath: sharedContextManifestPath,
              version: sharedContextManifest.version,
              capsules: sharedContextManifest.capsules,
              references: sharedContextManifest.references,
            }
          : null,
      }
      const prompt = buildTaskPrompt({
        taskId,
        title: input.title,
        instructions: input.instructions,
        taskType: input.taskType,
        workspaceMode: workspacePlan.workspaceMode,
        workspacePath: workspacePlan.workspacePath,
        blackboardVersion,
        sharedContextManifestPath,
        sharedContextManifest,
        agentFacade: effectiveAgentFacade,
        artifacts,
      })

      atomicWrite(artifacts.requestPath, `${JSON.stringify(requestPayload, null, 2)}\n`)
      atomicWrite(artifacts.promptPath, prompt)

      appendAgentTaskStartedEvent({
        artifacts,
        task,
        metadata: effectiveAgentFacade,
      })
      appendAgentTaskProgressEvent({
        artifacts,
        task,
        metadata: effectiveAgentFacade,
        snapshot: {
          status: 'launching',
          summary: 'Task registered and dispatch preflight is starting.',
          recentActivity: ['Task registered and dispatch preflight is starting.'],
        },
      })

      await prepareWorkspace({
        projectRoot: input.projectRoot,
        workspacePlan,
        shellRunner: this.shellRunner,
        sleep: this.sleep,
      })

      if (tmuxPlan.mode === 'none') {
        // None mode: spawn worker as a detached background process
        const child = spawn('sh', ['-c', workerCommand], {
          detached: true,
          stdio: 'ignore',
        })
        const workerPid = child.pid ?? null
        child.on('error', (err) => {
          // Open a fresh store — the outer `store` is closed in the finally block
          // and this callback may fire asynchronously after the function returns.
          try {
            const errorStore = new TaskStore(resolveStateDbPath(input.projectRoot))
            try {
              errorStore.finalizeTask(taskId!, {
                status: 'failed',
                resultSummary: `Worker spawn failed: ${err.message}`,
                errorCode: 'dispatch_failed',
              })
            } finally {
              errorStore.close()
            }
          } catch { /* already finalized */ }
        })
        child.unref()

        const updatedTask = store.updateTask(taskId, {
          tmuxSession: null,
          tmuxWindow: null,
          tmuxPane: null,
          workerPid,
        })

        if (!isJobWorkerMetadata(effectiveAgentFacade)) {
          recordTeamMemberLaunch({
            projectRoot: input.projectRoot,
            metadata: effectiveAgentFacade,
            task: updatedTask,
            tmux: {
              sessionName: null,
              windowName: null,
              paneId: null,
            },
            handoffPath: artifacts.handoffPath,
          })
        }
        appendAgentTaskProgressEvent({
          artifacts,
          task: updatedTask,
          metadata: effectiveAgentFacade,
          snapshot: {
            status: input.wait ? 'running' : 'launching',
            summary: input.wait
              ? 'Worker launched (none mode) and the caller is waiting for completion.'
              : 'Worker launched in the background (none mode).',
            recentActivity: [
              input.wait
                ? 'Worker launched (none mode) and the caller is waiting for completion.'
                : 'Worker launched in the background (none mode).',
            ],
          },
        })

        if (input.wait) {
          const waitedTask = await this.waitForTask(input.projectRoot, taskId, input.timeoutMs ?? 30_000)
          return {
            task: waitedTask.task,
            tmux: {
              sessionName: null,
              windowName: null,
              paneId: null,
              isSplitpane: false,
            },
            artifacts,
            handoff: waitedTask.handoff,
            timedOut: waitedTask.timedOut,
          }
        }

        return {
          task: updatedTask,
          tmux: {
            sessionName: null,
            windowName: null,
            paneId: null,
            isSplitpane: false,
          },
          artifacts,
          handoff: null,
        }
      }

      if (tmuxPlan.ensureSessionCommand) {
        await this.ensureTmuxSession(tmuxPlan.sessionName)
      }

      const launchResult = await this.shellRunner(tmuxPlan.launchCommand)
      if (launchResult.exitCode !== 0) {
        throw new Error(`tmux window launch failed: ${launchResult.stderr || launchResult.stdout}`)
      }

      let paneMetadata = launchResult.stdout
      const capturePaneMetadataCommand = resolvePaneMetadataCommand(tmuxPlan, this.tmuxStrategy, paneMetadata)

      if (capturePaneMetadataCommand) {
        const paneResult = await this.shellRunner(capturePaneMetadataCommand)
        if (paneResult.exitCode !== 0) {
          throw new Error(`tmux pane metadata lookup failed: ${paneResult.stderr || paneResult.stdout}`)
        }
        paneMetadata = paneResult.stdout
      }

      const pane = parseTmuxPaneMetadata(paneMetadata)

      // Track the first split pane as the worker area so subsequent workers
      // subdivide within it instead of shrinking Claude's pane.
      if (tmuxPlan.mode === 'split' && !this.workerAreaPane) {
        this.workerAreaPane = pane.paneId
      }

      const updatedTask = store.updateTask(taskId, {
        tmuxSession: pane.sessionName,
        tmuxWindow: pane.windowName,
        tmuxPane: pane.paneId,
      })

      if (!isJobWorkerMetadata(effectiveAgentFacade)) {
        recordTeamMemberLaunch({
          projectRoot: input.projectRoot,
          metadata: effectiveAgentFacade,
          task: updatedTask,
          tmux: {
            sessionName: pane.sessionName,
            windowName: pane.windowName,
            paneId: pane.paneId,
          },
          handoffPath: artifacts.handoffPath,
        })
      }
      appendAgentTaskProgressEvent({
        artifacts,
        task: updatedTask,
        metadata: effectiveAgentFacade,
        snapshot: {
          status: input.wait ? 'running' : 'launching',
          summary: input.wait
            ? 'Worker launched and the caller is waiting for completion.'
            : 'Worker launched in the background.',
          tmuxSessionName: pane.sessionName,
          tmuxWindowName: pane.windowName,
          tmuxPaneId: pane.paneId,
          recentActivity: [
            input.wait
              ? 'Worker launched and the caller is waiting for completion.'
              : 'Worker launched in the background.',
          ],
        },
      })

      if (input.wait) {
        const waitedTask = await this.waitForTask(input.projectRoot, taskId, input.timeoutMs ?? 30_000)
        return {
          task: waitedTask.task,
          tmux: {
            sessionName: waitedTask.task.tmuxSession,
            windowName: waitedTask.task.tmuxWindow,
            paneId: waitedTask.task.tmuxPane,
            isSplitpane,
          },
          artifacts,
          handoff: waitedTask.handoff,
          timedOut: waitedTask.timedOut,
        }
      }

      return {
        task: updatedTask,
        tmux: {
          sessionName: pane.sessionName,
          windowName: pane.windowName,
          paneId: pane.paneId,
          isSplitpane,
        },
        artifacts,
        handoff: null,
      }
    } catch (error) {
      const message = error instanceof WorktreePrepareConflictError
        ? `${error.code}: ${error.message}${error.stderr ? `\n${error.stderr}` : ''}`
        : error instanceof Error ? error.message : String(error)

      if (taskId) {
        const task = store.getTask(taskId)
        if (task && !isTerminalStatus(task.status)) {
          try {
            const finalized = store.finalizeTask(taskId, {
              status: 'failed',
              resultSummary: 'Dispatch failed before worker launch.',
              errorCode: 'dispatch_failed',
              errorMessage: message,
            })
            const artifacts = resolveTaskArtifacts(input.projectRoot, taskId)
            const metadata = effectiveAgentFacade ?? readAgentFacadeMetadata(artifacts.requestPath)
            if (metadata && !isJobWorkerMetadata(metadata)) {
              recordTeamTaskCompletion({
                projectRoot: input.projectRoot,
                metadata,
                task: finalized,
                handoff: null,
                summary: 'Dispatch failed before worker launch.',
                status: finalized.status,
              })
            }
            if (metadata) {
              appendAgentTaskNotificationEvent({
                artifacts,
                task: finalized,
                metadata,
                notification: {
                  status: 'failed',
                  summary: 'Dispatch failed before worker launch.',
                  outputFile: artifacts.handoffPath,
                },
              })
            }
          } catch {
            // best effort
          }
        }
      }

      throw error
    } finally {
      store.close()
    }
  }

  getTask(projectRoot: string, taskId: string): TaskRecord | null {
    assertProjectRoot(projectRoot)
    const store = new TaskStore(resolveStateDbPath(projectRoot))

    try {
      return store.getTask(taskId)
    } finally {
      store.close()
    }
  }

  getTaskHandoff(projectRoot: string, taskId: string): TaskHandoffArtifact | null {
    assertProjectRoot(projectRoot)
    const store = new TaskStore(resolveStateDbPath(projectRoot))

    try {
      const task = store.getTask(taskId)
      if (!task) {
        return null
      }

      const artifacts = resolveTaskArtifacts(projectRoot, taskId)
      return readTaskHandoff({
        projectRoot,
        task,
        artifacts,
      })
    } finally {
      store.close()
    }
  }

  listTasks(projectRoot: string): TaskRecord[] {
    assertProjectRoot(projectRoot)
    const store = new TaskStore(resolveStateDbPath(projectRoot))

    try {
      return store.listTasks()
    } finally {
      store.close()
    }
  }

  async reconcileTask(projectRoot: string, taskId: string): Promise<TaskRecord> {
    assertProjectRoot(projectRoot)
    const store = new TaskStore(resolveStateDbPath(projectRoot))

    try {
      const task = store.getTask(taskId)
      if (!task) {
        throw new Error(`Unknown task ${taskId}`)
      }

      if (isTerminalStatus(task.status)) {
        return task
      }

      const artifacts = resolveTaskArtifacts(projectRoot, taskId)
      const metadata = readAgentFacadeMetadata(artifacts.requestPath)
      const handoff = readTaskHandoff({
        projectRoot,
        task,
        artifacts,
      })

      if (handoff) {
        const finalized = store.finalizeTask(taskId, {
          status: handoff.outcome.status,
          resultSummary: handoff.outcome.summary,
          resultPayloadPath: artifacts.handoffPath,
          errorCode: handoff.outcome.errorCode ?? undefined,
          errorMessage: handoff.outcome.errorMessage ?? undefined,
        })
        if (metadata && !isJobWorkerMetadata(metadata)) {
          recordTeamTaskCompletion({
            projectRoot,
            metadata,
            task: finalized,
            handoff,
            summary: handoff.outcome.summary,
            status: finalized.status,
          })
          appendAgentTaskNotificationEvent({
            artifacts,
            task: finalized,
            metadata,
            notification: {
              status: mapTaskStatusToAgentNotificationStatus(finalized.status),
              summary: handoff.outcome.summary,
              outputFile: artifacts.handoffPath,
            },
          })
        }
        return finalized
      }

      // Check pane liveness — prefer task.tmuxPane (split pane ID) over the
      // coarse session:window target which survives even if the worker pane died.
      if (task.tmuxPane) {
        const paneCheck = await this.shellRunner([
          'tmux',
          'display-message',
          '-p',
          '-t',
          task.tmuxPane,
          '#{pane_id}',
        ])

        if (paneCheck.exitCode !== 0) {
          if (task.status === 'cancel_requested') {
            const finalized = store.finalizeTask(taskId, {
              status: 'cancelled',
              resultSummary: 'Worker stopped by operator',
              errorCode: 'operator_cancel',
            })
            return finalized
          }

          const finalized = store.finalizeTask(taskId, {
            status: 'failed',
            resultSummary: 'Worker tmux target disappeared before a result was written.',
            errorCode: 'worker_lost',
            errorMessage: paneCheck.stderr || 'tmux target missing',
          })
          if (metadata && !isJobWorkerMetadata(metadata)) {
            recordTeamTaskCompletion({
              projectRoot,
              metadata,
              task: finalized,
              handoff: null,
              summary: 'Worker tmux target disappeared before a result was written.',
              status: finalized.status,
            })
            appendAgentTaskNotificationEvent({
              artifacts,
              task: finalized,
              metadata,
              notification: {
                status: 'failed',
                summary: 'Worker tmux target disappeared before a result was written.',
                outputFile: artifacts.handoffPath,
              },
            })
          }
          return finalized
        }
      } else if (task.tmuxSession && task.tmuxWindow) {
        // Fallback for legacy tasks without paneId
        const paneCheck = await this.shellRunner([
          'tmux',
          'display-message',
          '-p',
          '-t',
          `${task.tmuxSession}:${task.tmuxWindow}`,
          '#{pane_id}',
        ])

        if (paneCheck.exitCode !== 0) {
          if (task.status === 'cancel_requested') {
            const finalized = store.finalizeTask(taskId, {
              status: 'cancelled',
              resultSummary: 'Worker stopped by operator',
              errorCode: 'operator_cancel',
            })
            return finalized
          }

          const finalized = store.finalizeTask(taskId, {
            status: 'failed',
            resultSummary: 'Worker tmux target disappeared before a result was written.',
            errorCode: 'worker_lost',
            errorMessage: paneCheck.stderr || 'tmux target missing',
          })
          if (metadata && !isJobWorkerMetadata(metadata)) {
            recordTeamTaskCompletion({
              projectRoot,
              metadata,
              task: finalized,
              handoff: null,
              summary: 'Worker tmux target disappeared before a result was written.',
              status: finalized.status,
            })
            appendAgentTaskNotificationEvent({
              artifacts,
              task: finalized,
              metadata,
              notification: {
                status: 'failed',
                summary: 'Worker tmux target disappeared before a result was written.',
                outputFile: artifacts.handoffPath,
              },
            })
          }
          return finalized
        }
      }

      // None mode: use PID-based liveness check when available
      if (!task.tmuxPane && task.workerPid) {
        try {
          process.kill(task.workerPid, 0) // signal 0 = check existence
          return task // still alive
        } catch {
          // Process gone - check if result was written
          if (!existsSync(artifacts.handoffPath) && !existsSync(artifacts.resultPath)) {
            return store.finalizeTask(taskId, {
              status: 'failed',
              resultSummary: 'Worker process exited without producing results',
              errorCode: 'worker_lost',
            })
          }
        }
      }

      // None mode without PID: no tmux target to check. The background process
      // may still be running; we can only detect completion through the result
      // file. If no handoff was found above, the worker is assumed alive.

      return task
    } finally {
      store.close()
    }
  }

  async cancelTask(projectRoot: string, taskId: string): Promise<TaskRecord> {
    assertProjectRoot(projectRoot)
    const store = new TaskStore(resolveStateDbPath(projectRoot))

    try {
      const task = store.getTask(taskId)
      if (!task) {
        throw new Error(`Unknown task ${taskId}`)
      }

      if (isTerminalStatus(task.status) || task.status === 'cancel_requested') {
        return task
      }

      const updated = store.transitionTask(taskId, 'cancel_requested')
      const artifacts = resolveTaskArtifacts(projectRoot, taskId)
      const metadata = readAgentFacadeMetadata(artifacts.requestPath)
      if (metadata) {
        appendAgentTaskProgressEvent({
          artifacts,
          task: updated,
          metadata,
          snapshot: {
            status: 'cancel_requested',
            summary: 'Cancellation requested for the running worker.',
            tmuxSessionName: updated.tmuxSession,
            tmuxWindowName: updated.tmuxWindow,
            tmuxPaneId: updated.tmuxPane,
            recentActivity: ['Cancellation requested for the running worker.'],
          },
        })
      }
      const cancelResult = await this.shellRunner(
        buildCancelAcpxCommand({
          workspacePath: updated.workspacePath,
          sessionName: updated.acpxSessionName,
        })
      )

      if (cancelResult.exitCode !== 0) {
        const failedUpdate = store.updateTask(taskId, {
          errorCode: 'cancel_failed',
          errorMessage: cancelResult.stderr || cancelResult.stdout,
        })
        if (metadata) {
          appendAgentTaskProgressEvent({
            artifacts,
            task: failedUpdate,
            metadata,
            snapshot: {
              status: failedUpdate.status,
              summary: cancelResult.stderr || cancelResult.stdout || 'Cancellation command failed.',
              tmuxSessionName: failedUpdate.tmuxSession,
              tmuxWindowName: failedUpdate.tmuxWindow,
              tmuxPaneId: failedUpdate.tmuxPane,
              recentActivity: [cancelResult.stderr || cancelResult.stdout || 'Cancellation command failed.'],
            },
          })
        }
        return failedUpdate
      }

      return updated
    } finally {
      store.close()
    }
  }

  async killWorkerPane(projectRoot: string, taskId: string): Promise<TaskRecord> {
    assertProjectRoot(projectRoot)
    const store = new TaskStore(resolveStateDbPath(projectRoot))

    try {
      const task = store.getTask(taskId)
      if (!task) {
        throw new Error(`Unknown task ${taskId}`)
      }

      // Transition to cancel_requested before killing so reconcile does not
      // misclassify the disappearing pane as worker_lost.
      if (!isTerminalStatus(task.status) && task.status !== 'cancel_requested') {
        store.transitionTask(taskId, 'cancel_requested')
      }

      // Cancel the acpx session (same as cancelTask flow)
      const cancelResult = await this.shellRunner(
        buildCancelAcpxCommand({
          workspacePath: task.workspacePath,
          sessionName: task.acpxSessionName,
        })
      )

      // Kill the tmux pane if it exists
      let killResult: CommandResult | null = null
      if (task.tmuxPane) {
        killResult = await this.shellRunner(['tmux', 'kill-pane', '-t', task.tmuxPane])
      }

      // Only finalize as cancelled when at least one command succeeded or pane is gone
      const current = store.getTask(taskId)
      if (current && !isTerminalStatus(current.status)) {
        const cancelOk = cancelResult.exitCode === 0
        const killOk = !task.tmuxPane || (killResult !== null && killResult.exitCode === 0)

        if (cancelOk || killOk) {
          const finalized = store.finalizeTask(taskId, {
            status: 'cancelled',
            resultSummary: 'Worker stopped by operator',
            errorCode: 'operator_cancel',
          })
          // Record team completion / mailbox notification (was previously skipped)
          const artifacts = resolveTaskArtifacts(projectRoot, taskId)
          const metadata = readAgentFacadeMetadata(artifacts.requestPath)
          if (metadata && !isJobWorkerMetadata(metadata)) {
            recordTeamTaskCompletion({
              projectRoot,
              metadata,
              task: finalized,
              handoff: null,
              summary: 'Worker stopped by operator',
              status: finalized.status,
            })
          }
        } else {
          // Both failed — task might still be running
          store.finalizeTask(taskId, {
            status: 'failed',
            resultSummary: 'Cancel/kill commands failed; worker may still be running.',
            errorCode: 'operator_cancel_failed',
          })
        }
      }

      return store.getTask(taskId) ?? task
    } finally {
      store.close()
    }
  }

  listTmuxTargets(projectRoot: string): Array<{
    taskId: string
    sessionName: string
    windowName: string
    paneId: string | null
  }> {
    return this.listTasks(projectRoot)
      .filter((task) => task.tmuxSession && task.tmuxWindow)
      .map((task) => ({
        taskId: task.taskId,
        sessionName: task.tmuxSession as string,
        windowName: task.tmuxWindow as string,
        paneId: task.tmuxPane,
      }))
  }

  private async ensureTmuxSession(sessionName: string): Promise<void> {
    const exists = await this.shellRunner(['tmux', 'has-session', '-t', sessionName])
    if (exists.exitCode === 0) {
      return
    }

    const created = await this.shellRunner(['tmux', 'new-session', '-d', '-s', sessionName])
    if (created.exitCode !== 0) {
      throw new Error(`Failed to create tmux session ${sessionName}: ${created.stderr || created.stdout}`)
    }
  }

  private async waitForTask(
    projectRoot: string,
    taskId: string,
    timeoutMs: number
  ): Promise<{ task: TaskRecord; handoff: TaskHandoffArtifact | null; timedOut: boolean }> {
    const store = new TaskStore(resolveStateDbPath(projectRoot))
    try {
      const startedAt = Date.now()
      let reconcileCounter = 0

      while (Date.now() - startedAt < timeoutMs) {
        const task = store.getTask(taskId)
        if (!task) {
          throw new Error(`Unknown task ${taskId}`)
        }

        if (isTerminalStatus(task.status)) {
          return { task, handoff: this.getTaskHandoff(projectRoot, taskId), timedOut: false }
        }

        // Reconcile every 4th iteration (~1s) to detect dead workers via tmux
        reconcileCounter++
        if (reconcileCounter % 4 === 0) {
          const reconciled = await this.reconcileTask(projectRoot, taskId)
          if (isTerminalStatus(reconciled.status)) {
            return {
              task: reconciled,
              handoff: this.getTaskHandoff(projectRoot, taskId),
              timedOut: false,
            }
          }
        }

        await this.sleep(250)
      }

      const task = await this.reconcileTask(projectRoot, taskId)
      return { task, handoff: this.getTaskHandoff(projectRoot, taskId), timedOut: !isTerminalStatus(task.status) }
    } finally {
      store.close()
    }
  }
}

function readTaskHandoff(input: {
  projectRoot: string
  task: TaskRecord
  artifacts: TaskArtifacts
}): TaskHandoffArtifact | null {
  if (existsSync(input.artifacts.handoffPath)) {
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(input.artifacts.handoffPath, 'utf8'))
    } catch {
      return null // treat corrupted handoff as no handoff available
    }
    return raw as TaskHandoffArtifact
  }

  if (!existsSync(input.artifacts.resultPath)) {
    return null
  }

  if (!isTerminalStatus(input.task.status)) {
    return null
  }

  let rawResult: unknown
  try {
    rawResult = JSON.parse(readFileSync(input.artifacts.resultPath, 'utf8'))
  } catch {
    return null // treat corrupted result.json as no handoff available
  }

  const fallback = normalizeTaskResultPayload(rawResult, {
    status: 'failed',
    summary: 'Recovered a raw result payload without a normalized handoff artifact.',
  })
  const sharedContextManifestPath = resolvePinnedSharedContextManifestPath(
    input.projectRoot,
    input.task.blackboardVersion
  )
  const handoff = buildTaskHandoffArtifact({
    task: input.task,
    artifacts: input.artifacts,
    result: fallback,
    detectedChangedFiles: [],
    sharedContextManifestPath,
    patchAvailable: existsSync(input.artifacts.patchPath),
    metadata: readAgentFacadeMetadata(input.artifacts.requestPath),
  })

  atomicWrite(input.artifacts.handoffPath, `${JSON.stringify(handoff, null, 2)}\n`)
  return handoff
}

function resolvePinnedSharedContextManifestPath(
  projectRoot: string,
  blackboardVersion: number
): string | null {
  const manifestPath = resolveSharedSkillsVersionManifestPath(projectRoot, blackboardVersion)
  if (!existsSync(manifestPath)) {
    return null
  }

  return manifestPath
}

function resolveDefaultWorkerEntryPath(metaUrl: string): string {
  const jsPath = fileURLToPath(new URL('./worker-runner.js', metaUrl))
  if (existsSync(jsPath)) {
    return jsPath
  }

  const tsPath = fileURLToPath(new URL('./worker-runner.ts', metaUrl))
  if (existsSync(tsPath)) {
    return tsPath
  }

  return jsPath
}

function resolveDefaultTmuxStrategy(): TmuxStrategy {
  const requestedMode = process.env.CCO_TMUX_MODE?.trim() || 'auto'
  const splitDirection = process.env.CCO_TMUX_SPLIT_DIRECTION?.trim() === 'below' ? 'below' : 'right'
  const splitTargetPane = process.env.TMUX_PANE?.trim()
  const rawPercent = process.env.CCO_TMUX_SPLIT_PERCENT?.trim()
  const splitPercent =
    rawPercent && /^\d+$/.test(rawPercent) && Number(rawPercent) >= 1 && Number(rawPercent) <= 99
      ? Number(rawPercent)
      : undefined

  if (requestedMode === 'none') {
    return { mode: 'none' }
  }

  if (requestedMode === 'split') {
    if (!splitTargetPane) {
      // Defer failure to dispatch time — non-dispatch commands (status, result, etc.)
      // should not crash just because TMUX_PANE is unset.
      console.error('Warning: CCO_TMUX_MODE=split requires TMUX_PANE; falling back to none')
      return { mode: 'none' }
    }

    return {
      mode: 'split',
      splitTargetPane,
      splitDirection,
      ...(splitPercent != null ? { splitPercent } : {}),
    }
  }

  if (requestedMode === 'auto' && splitTargetPane && process.env.TMUX) {
    return {
      mode: 'split',
      splitTargetPane,
      splitDirection,
      ...(splitPercent != null ? { splitPercent } : {}),
    }
  }

  return { mode: 'window' }
}

async function runCommand(
  command: string[],
  options?: { cwd?: string }
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const [file, ...args] = command
    if (!file) {
      reject(new Error('Command cannot be empty'))
      return
    }
    const child = spawn(file, args, {
      cwd: options?.cwd,
      stdio: 'pipe',
    })

    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString()
    })

    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString()
    })

    child.on('error', reject)
    child.on('close', (code: number | null) => {
      resolve({
        exitCode: code ?? 1,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      })
    })
  })
}

function assertProjectRoot(projectRoot: string): void {
  if (!path.isAbsolute(projectRoot)) {
    throw new Error('projectRoot must be an absolute path')
  }

  const stats = statSync(projectRoot)
  if (!stats.isDirectory()) {
    throw new Error('projectRoot must point to a directory')
  }
}

function ensureSharedContextManifest(input: {
  projectRoot: string
  blackboardVersion: number
  blackboardState: BlackboardState | null
  blackboardContent: string | null
}): SharedContextManifest | null {
  if (!input.blackboardContent) {
    return null
  }

  const existing = loadSharedContextManifest(input.projectRoot)
  if (existing && existing.version === input.blackboardVersion) {
    return existing
  }

  return publishSharedContextArtifacts({
    projectRoot: input.projectRoot,
    version: input.blackboardVersion,
    content: input.blackboardContent,
    historyPath: input.blackboardState?.latestPath ?? null,
  }).manifest
}

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}

interface SharedContextCurrentDirBackup {
  currentDir: string
  backupDir: string | null
}

function backupSharedContextCurrentDir(
  projectRoot: string,
  version: number
): SharedContextCurrentDirBackup {
  const currentDir = resolveSharedSkillsCurrentDir(projectRoot)

  if (!existsSync(currentDir)) {
    return {
      currentDir,
      backupDir: null,
    }
  }

  const backupDir = path.join(
    path.dirname(currentDir),
    `.current-backup-${String(version).padStart(4, '0')}-${process.pid}-${randomUUID()}`
  )
  renameSync(currentDir, backupDir)

  return {
    currentDir,
    backupDir,
  }
}

function finalizeSharedContextCurrentDirBackup(backup: SharedContextCurrentDirBackup | null): void {
  if (!backup?.backupDir) {
    return
  }

  rmSync(backup.backupDir, { recursive: true, force: true })
}

function restoreSharedContextCurrentDir(
  projectRoot: string,
  backup: SharedContextCurrentDirBackup | null,
  shouldRestoreCurrentDir: boolean
): void {
  if (!backup) {
    return
  }

  if (!shouldRestoreCurrentDir) {
    if (backup.backupDir) {
      rmSync(backup.backupDir, { recursive: true, force: true })
    }
    return
  }

  rmSync(resolveSharedSkillsCurrentDir(projectRoot), { recursive: true, force: true })
  if (backup.backupDir) {
    renameSync(backup.backupDir, backup.currentDir)
  }
}

function cleanupFailedSharedContextVersion(projectRoot: string, version: number): void {
  rmSync(resolveSharedSkillsVersionDir(projectRoot, version), { recursive: true, force: true })
}

function cleanupFailedBlackboardVersion(projectRoot: string, version: number): void {
  const historyPath = path.join(
    resolveBlackboardHistoryDir(projectRoot),
    `${String(version).padStart(4, '0')}.md`
  )
  rmSync(historyPath, { force: true })
}

function restoreBlackboardLatestMirror(
  projectRoot: string,
  previousContent: string | null
): void {
  const latestPath = resolveBlackboardLatestPath(projectRoot)

  if (previousContent === null) {
    rmSync(latestPath, { force: true })
    return
  }

  atomicWrite(latestPath, previousContent)
}

export function defaultTaskId(): string {
  const random = Math.random().toString(36).slice(2, 6)
  return `task-${Date.now().toString(36)}${random}`
}

function isTerminalStatus(status: TaskRecord['status']): boolean {
  return ['succeeded', 'failed', 'cancelled'].includes(status)
}

function materializeAgentFacade(input: {
  projectRoot: string
  metadata: AgentFacadeMetadata | null
  isSplitpane: boolean
  taskId: string
  title: string
  instructions: string
  taskType: 'read' | 'write' | 'hybrid'
}): AgentFacadeMetadata {
  const metadata = input.metadata
  if (!metadata) {
    return createAgentFacadeMetadata({
      agentId: input.taskId,
      agentType: null,
      prompt: input.instructions,
      description: input.title,
      runInBackground: true,
      model: null,
      cwd: input.projectRoot,
      taskType: input.taskType,
      executor: 'codex',
      isSplitpane: input.isSplitpane,
      lineage: {
        sourceKind: 'direct',
      },
    })
  }

  const routingConfig =
    metadata.roleKey !== null ? loadRoleRoutingConfig(input.projectRoot) : null
  const routedExecutor =
    metadata.roleKey && routingConfig
      ? resolveRoleExecutor(routingConfig, metadata.roleKey)
      : null
  const effectiveExecutor =
    routedExecutor ??
    metadata.executor ??
    (metadata.teamName && metadata.name ? 'codex' : null)

  if (effectiveExecutor && effectiveExecutor !== 'codex') {
    throw new Error(`executor must be codex for external Codex dispatch (received ${effectiveExecutor})`)
  }

  const teamContext =
    metadata.lineage?.sourceKind === 'job_worker'
      ? null
      : metadata.teamName && metadata.name
        ? ensureTeamRuntime(input.projectRoot, metadata.teamName, metadata.teamGoal)
        : metadata.teamContext

  return createAgentFacadeMetadata({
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
    isSplitpane: input.isSplitpane,
    lineage: metadata.lineage,
    collaborationContract: metadata.collaborationContract,
    teamContext,
  })
}

function isJobWorkerMetadata(metadata: AgentFacadeMetadata | null | undefined): boolean {
  return metadata?.lineage.sourceKind === 'job_worker'
}

function buildAgentFacadeRequestPayload(metadata: AgentFacadeMetadata): Record<string, unknown> {
  return {
    agentFacade: metadata,
    name: metadata.name,
    team_name: metadata.teamName,
    role_key: metadata.roleKey,
    executor: metadata.executor,
    team_goal: metadata.teamGoal,
    role_brief: metadata.roleBrief,
    planModeRequired: metadata.planModeRequired,
    plan_mode_required: metadata.planModeRequired,
    color: metadata.color,
    isSplitpane: metadata.isSplitpane,
    is_splitpane: metadata.isSplitpane,
    teamContext: metadata.teamContext,
    team_context: metadata.teamContext,
  }
}

function resolvePaneMetadataCommand(
  tmuxPlan: TmuxLaunchPlan,
  tmuxStrategy: TmuxStrategy,
  paneMetadata: string
): string[] | null {
  if (tmuxPlan.capturePaneMetadataCommand) {
    return tmuxPlan.capturePaneMetadataCommand
  }

  if (paneMetadata.trim()) {
    return null
  }

  if (tmuxPlan.mode === 'split' && tmuxStrategy.splitTargetPane) {
    return [
      'tmux',
      'display-message',
      '-p',
      '-t',
      tmuxStrategy.splitTargetPane,
      '#{session_name}\t#{window_name}\t#{pane_id}',
    ]
  }

  return null
}
