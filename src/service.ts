import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { publishBlackboardSnapshot, loadBlackboardSnapshot } from './blackboard.js'
import { buildCancelAcpxCommand } from './acpx.js'
import { resolveStateDbPath, resolveTaskArtifacts } from './paths.js'
import { buildTaskPrompt } from './prompt-builder.js'
import { TaskStore } from './store.js'
import {
  parseTmuxPaneMetadata,
  planTmuxTaskLaunch,
  type TmuxLaunchMode,
  type TmuxSplitDirection,
} from './tmux.js'
import type { BlackboardState, TaskArtifacts, TaskRecord } from './types.js'
import { planWorkspace } from './workspace.js'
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
  allowSharedWriteFallback: boolean
  wait: boolean
  timeoutMs?: number | undefined
}

export interface DispatchTaskResult {
  task: TaskRecord
  tmux: {
    sessionName: string | null
    windowName: string | null
    paneId: string | null
  }
  artifacts: TaskArtifacts
  timedOut?: boolean
}

export interface PublishedSharedContext {
  version: number
  latestPath: string
  historyPath: string
  content: string
}

export interface ServiceDeps {
  shellRunner?: ShellRunner
  idGenerator?: () => string
  sleep?: (ms: number) => Promise<void>
  workerEntryPath?: string
  tmuxStrategy?: TmuxStrategy
}

export interface TmuxStrategy {
  mode: TmuxLaunchMode
  splitTargetPane?: string
  splitDirection?: TmuxSplitDirection
}

export class CodexOrchestratorService {
  private readonly shellRunner: ShellRunner
  private readonly idGenerator: () => string
  private readonly sleep: (ms: number) => Promise<void>
  private readonly workerEntryPath: string
  private readonly tmuxStrategy: TmuxStrategy

  constructor(deps: ServiceDeps = {}) {
    this.shellRunner = deps.shellRunner ?? runCommand
    this.idGenerator = deps.idGenerator ?? defaultTaskId
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.workerEntryPath = deps.workerEntryPath ?? resolveDefaultWorkerEntryPath(import.meta.url)
    this.tmuxStrategy = deps.tmuxStrategy ?? resolveDefaultTmuxStrategy()
  }

  async publishSharedContext(
    projectRoot: string,
    content: string
  ): Promise<PublishedSharedContext> {
    assertProjectRoot(projectRoot)
    const store = new TaskStore(resolveStateDbPath(projectRoot))

    try {
      const nextVersion = store.getBlackboardVersion() + 1
      const published = publishBlackboardSnapshot({
        projectRoot,
        version: nextVersion,
        content,
      })
      const state = store.publishBlackboard(published.historyPath)

      return {
        version: state.version,
        latestPath: published.latestPath,
        historyPath: published.historyPath,
        content: published.content,
      }
    } finally {
      store.close()
    }
  }

  async getSharedContext(projectRoot: string): Promise<{ state: BlackboardState | null; content: string | null }> {
    assertProjectRoot(projectRoot)
    const store = new TaskStore(resolveStateDbPath(projectRoot))

    try {
      return {
        state: store.getBlackboardState(),
        content: loadBlackboardSnapshot(projectRoot),
      }
    } finally {
      store.close()
    }
  }

  async dispatchTask(input: DispatchTaskInput): Promise<DispatchTaskResult> {
    assertProjectRoot(input.projectRoot)

    const store = new TaskStore(resolveStateDbPath(input.projectRoot))
    let taskId: string | null = null

    try {
      taskId = this.idGenerator()
      const blackboardVersion = store.getBlackboardVersion()
      const blackboardContent = loadBlackboardSnapshot(input.projectRoot)
      const workspacePlan = planWorkspace({
        projectRoot: input.projectRoot,
        taskId,
        taskType: input.taskType,
        allowSharedWriteFallback: input.allowSharedWriteFallback,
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

      const requestPayload = {
        ...task,
        artifacts,
      }
      const prompt = buildTaskPrompt({
        taskId,
        title: input.title,
        instructions: input.instructions,
        taskType: input.taskType,
        workspaceMode: workspacePlan.workspaceMode,
        workspacePath: workspacePlan.workspacePath,
        blackboardVersion,
        blackboardContent,
        artifacts,
      })

      atomicWrite(artifacts.requestPath, `${JSON.stringify(requestPayload, null, 2)}\n`)
      atomicWrite(artifacts.promptPath, prompt)

      for (const command of workspacePlan.prepareCommands) {
        const result = await this.shellRunner(command, { cwd: input.projectRoot })
        if (result.exitCode !== 0) {
          throw new Error(`Workspace preparation failed: ${result.stderr || result.stdout}`)
        }
      }

      store.transitionTask(taskId, 'launching')

      const workerCommand = buildWorkerRunnerShellCommand({
        projectRoot: input.projectRoot,
        taskId,
        workerEntryPath: this.workerEntryPath,
      })
      const tmuxPlan = planTmuxTaskLaunch({
        projectRoot: input.projectRoot,
        taskId,
        title: input.title,
        workerCommand,
        mode: this.tmuxStrategy.mode,
        ...(this.tmuxStrategy.splitTargetPane
          ? { splitTargetPane: this.tmuxStrategy.splitTargetPane }
          : {}),
        ...(this.tmuxStrategy.splitDirection
          ? { splitDirection: this.tmuxStrategy.splitDirection }
          : {}),
      })

      if (tmuxPlan.ensureSessionCommand) {
        await this.ensureTmuxSession(tmuxPlan.sessionName)
      }

      const launchResult = await this.shellRunner(tmuxPlan.launchCommand)
      if (launchResult.exitCode !== 0) {
        throw new Error(`tmux window launch failed: ${launchResult.stderr || launchResult.stdout}`)
      }

      let paneMetadata = launchResult.stdout

      if (tmuxPlan.capturePaneMetadataCommand) {
        const paneResult = await this.shellRunner(tmuxPlan.capturePaneMetadataCommand)
        if (paneResult.exitCode !== 0) {
          throw new Error(`tmux pane metadata lookup failed: ${paneResult.stderr || paneResult.stdout}`)
        }
        paneMetadata = paneResult.stdout
      }

      const pane = parseTmuxPaneMetadata(paneMetadata)
      const updatedTask = store.updateTask(taskId, {
        tmuxSession: pane.sessionName,
        tmuxWindow: pane.windowName,
        tmuxPane: pane.paneId,
      })

      if (input.wait) {
        const waitedTask = await this.waitForTask(input.projectRoot, taskId, input.timeoutMs ?? 30_000)
        return {
          task: waitedTask.task,
          tmux: {
            sessionName: waitedTask.task.tmuxSession,
            windowName: waitedTask.task.tmuxWindow,
            paneId: waitedTask.task.tmuxPane,
          },
          artifacts,
          timedOut: waitedTask.timedOut,
        }
      }

      return {
        task: updatedTask,
        tmux: {
          sessionName: pane.sessionName,
          windowName: pane.windowName,
          paneId: pane.paneId,
        },
        artifacts,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)

      if (taskId) {
        const task = store.getTask(taskId)
        if (task && !isTerminalStatus(task.status)) {
          try {
            store.finalizeTask(taskId, {
              status: 'failed',
              resultSummary: 'Dispatch failed before worker launch.',
              errorCode: 'dispatch_failed',
              errorMessage: message,
            })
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
      if (existsSync(artifacts.resultPath)) {
        const payload = JSON.parse(readFileSync(artifacts.resultPath, 'utf8')) as {
          status: 'succeeded' | 'failed' | 'cancelled'
          summary?: string
          errorCode?: string
          errorMessage?: string
        }

        return store.finalizeTask(taskId, {
          status: payload.status,
          resultSummary: payload.summary ?? 'Result payload detected during reconciliation.',
          resultPayloadPath: artifacts.resultPath,
          errorCode: payload.errorCode,
          errorMessage: payload.errorMessage,
        })
      }

      if (task.tmuxSession && task.tmuxWindow) {
        const paneCheck = await this.shellRunner([
          'tmux',
          'display-message',
          '-p',
          '-t',
          `${task.tmuxSession}:${task.tmuxWindow}`,
          '#{pane_id}',
        ])

        if (paneCheck.exitCode !== 0) {
          return store.finalizeTask(taskId, {
            status: 'failed',
            resultSummary: 'Worker tmux target disappeared before a result was written.',
            errorCode: 'worker_lost',
            errorMessage: paneCheck.stderr || 'tmux target missing',
          })
        }
      }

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

      if (task.status !== 'running') {
        return task
      }

      const updated = store.transitionTask(taskId, 'cancel_requested')
      const cancelResult = await this.shellRunner(
        buildCancelAcpxCommand({
          workspacePath: updated.workspacePath,
          sessionName: updated.acpxSessionName,
        })
      )

      if (cancelResult.exitCode !== 0) {
        return store.updateTask(taskId, {
          errorCode: 'cancel_failed',
          errorMessage: cancelResult.stderr || cancelResult.stdout,
        })
      }

      return updated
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
  ): Promise<{ task: TaskRecord; timedOut: boolean }> {
    const startedAt = Date.now()

    while (Date.now() - startedAt < timeoutMs) {
      const task = this.getTask(projectRoot, taskId)
      if (!task) {
        throw new Error(`Unknown task ${taskId}`)
      }

      if (isTerminalStatus(task.status)) {
        return { task, timedOut: false }
      }

      const reconciled = await this.reconcileTask(projectRoot, taskId)
      if (isTerminalStatus(reconciled.status)) {
        return { task: reconciled, timedOut: false }
      }

      await this.sleep(250)
    }

    const task = await this.reconcileTask(projectRoot, taskId)
    if (!task) {
      throw new Error(`Unknown task ${taskId}`)
    }

    return { task, timedOut: true }
  }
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

  if (requestedMode === 'split') {
    if (!splitTargetPane) {
      throw new Error('CCO_TMUX_MODE=split requires TMUX_PANE to be set')
    }

    return {
      mode: 'split',
      splitTargetPane,
      splitDirection,
    }
  }

  if (requestedMode === 'auto' && splitTargetPane && process.env.TMUX) {
    return {
      mode: 'split',
      splitTargetPane,
      splitDirection,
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

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}

function defaultTaskId(): string {
  return `task-${Date.now().toString(36)}`
}

function isTerminalStatus(status: TaskRecord['status']): boolean {
  return ['succeeded', 'failed', 'cancelled'].includes(status)
}
