import { spawn } from 'node:child_process'

import type {
  RuntimeBackend,
  RuntimeLaunchInput,
  RuntimeLaunchResult,
  RuntimeReconcileResult,
  RuntimeReadResult,
} from './runtime-backend.js'
import type { ShellRunner, TmuxStrategy } from '../service.js'
import type { TaskArtifacts, TaskRecord } from '../types.js'
import {
  parseTmuxPaneMetadata,
  planTmuxTaskLaunch,
} from '../tmux.js'

// ---------------------------------------------------------------------------
// TmuxAcpxBackend — wraps the legacy tmux + acpx dispatch path
// ---------------------------------------------------------------------------

export interface TmuxAcpxBackendDeps {
  shellRunner: ShellRunner
  tmuxStrategy: TmuxStrategy
}

export class TmuxAcpxBackend implements RuntimeBackend {
  readonly kind = 'tmux_acpx' as const

  private readonly shellRunner: ShellRunner
  private readonly tmuxStrategy: TmuxStrategy
  private workerAreaPane: string | null = null

  constructor(deps: TmuxAcpxBackendDeps) {
    this.shellRunner = deps.shellRunner
    this.tmuxStrategy = deps.tmuxStrategy
  }

  async launch(input: RuntimeLaunchInput): Promise<RuntimeLaunchResult> {
    const { projectRoot, taskId, task, workerCommand } = input

    // Validate cached split pane before reuse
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
      projectRoot,
      taskId,
      title: task.title,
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

    const isSplitpane = tmuxPlan.mode === 'split'

    if (tmuxPlan.mode === 'none') {
      return this.launchDetached(input, isSplitpane)
    }

    // Ensure tmux session exists
    if (tmuxPlan.ensureSessionCommand) {
      const ensureResult = await this.shellRunner(tmuxPlan.ensureSessionCommand)
      if (ensureResult.exitCode !== 0) {
        throw new Error(`tmux session ensure failed: ${ensureResult.stderr || ensureResult.stdout}`)
      }
    }

    const launchResult = await this.shellRunner(tmuxPlan.launchCommand)
    if (launchResult.exitCode !== 0) {
      throw new Error(`tmux window launch failed: ${launchResult.stderr || launchResult.stdout}`)
    }

    let paneMetadata = launchResult.stdout
    const capturePaneMetadataCommand = this.resolvePaneMetadataCommand(tmuxPlan, paneMetadata)

    if (capturePaneMetadataCommand) {
      const paneResult = await this.shellRunner(capturePaneMetadataCommand)
      if (paneResult.exitCode !== 0) {
        throw new Error(`tmux pane metadata lookup failed: ${paneResult.stderr || paneResult.stdout}`)
      }
      paneMetadata = paneResult.stdout
    }

    const pane = parseTmuxPaneMetadata(paneMetadata)

    if (tmuxPlan.mode === 'split' && !this.workerAreaPane) {
      this.workerAreaPane = pane.paneId
    }

    return {
      runtimeState: {
        runtimeKind: 'tmux_acpx',
        backendThreadId: null,
        backendTurnId: null,
        lastEventCursor: null,
      },
      tmux: {
        sessionName: pane.sessionName,
        windowName: pane.windowName,
        paneId: pane.paneId,
        isSplitpane,
      },
      workerPid: null,
    }
  }

  async reconcile(
    projectRoot: string,
    task: TaskRecord,
    _artifacts: TaskArtifacts,
  ): Promise<RuntimeReconcileResult> {
    const state = {
      runtimeKind: 'tmux_acpx' as const,
      backendThreadId: null,
      backendTurnId: null,
      lastEventCursor: null,
    }

    // Check tmux pane liveness
    if (task.tmuxPane) {
      const check = await this.shellRunner([
        'tmux', 'display-message', '-p', '-t', task.tmuxPane, '#{pane_id}',
      ])
      return { alive: check.exitCode === 0, runtimeState: state }
    }

    if (task.tmuxSession && task.tmuxWindow) {
      const check = await this.shellRunner([
        'tmux', 'display-message', '-p', '-t',
        `${task.tmuxSession}:${task.tmuxWindow}`, '#{pane_id}',
      ])
      return { alive: check.exitCode === 0, runtimeState: state }
    }

    // None mode: PID-based liveness
    if (task.workerPid) {
      try {
        process.kill(task.workerPid, 0)
        return { alive: true, runtimeState: state }
      } catch {
        return { alive: false, runtimeState: state }
      }
    }

    return { alive: false, runtimeState: state }
  }

  async readRuntimeState(
    _projectRoot: string,
    _task: TaskRecord,
  ): Promise<RuntimeReadResult> {
    return {
      runtimeState: {
        runtimeKind: 'tmux_acpx',
        backendThreadId: null,
        backendTurnId: null,
        lastEventCursor: null,
      },
    }
  }

  async interrupt(
    _projectRoot: string,
    _task: TaskRecord,
  ): Promise<void> {
    // tmux+acpx does not support cooperative interrupt — noop
  }

  async dispose(): Promise<void> {
    // nothing to clean up
  }

  // -----------------------------------------------------------------------
  // Private helpers
  // -----------------------------------------------------------------------

  private launchDetached(
    input: RuntimeLaunchInput,
    isSplitpane: boolean,
  ): RuntimeLaunchResult {
    const child = spawn('sh', ['-c', input.workerCommand], {
      detached: true,
      stdio: 'ignore',
    })
    const workerPid = child.pid ?? null
    child.on('error', () => { /* handled by caller */ })
    child.unref()

    return {
      runtimeState: {
        runtimeKind: 'tmux_acpx',
        backendThreadId: null,
        backendTurnId: null,
        lastEventCursor: null,
      },
      tmux: {
        sessionName: null,
        windowName: null,
        paneId: null,
        isSplitpane,
      },
      workerPid,
    }
  }

  private resolvePaneMetadataCommand(
    tmuxPlan: ReturnType<typeof planTmuxTaskLaunch>,
    launchStdout: string,
  ): string[] | null {
    if (tmuxPlan.mode === 'none') return null
    if (tmuxPlan.mode === 'split') {
      // split-window prints the new pane id directly
      if (launchStdout.includes('%')) return null
    }
    // new-window mode: query the created window
    return [
      'tmux', 'display-message', '-p', '-t',
      `${tmuxPlan.sessionName}:${tmuxPlan.windowName}`,
      '#{session_name}\t#{window_name}\t#{pane_id}',
    ]
  }
}
