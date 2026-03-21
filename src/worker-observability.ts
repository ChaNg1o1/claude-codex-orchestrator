import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

import { appendAgentTaskNotificationEvent, appendAgentTaskProgressEvent } from './agent-facade.js'
import type { AgentFacadeMetadata, CodexTaskType, TaskArtifacts, WorkspaceMode } from './types.js'
import { createPaneRenderer, resolveColorEnabled, sanitizeForTerminal } from './pane-renderer.js'
import type { ColorMode, LineCategory, PaneRenderer } from './pane-renderer.js'

export type WorkerPhase =
  | 'boot'
  | 'ensure_session'
  | 'dispatch_prompt'
  | 'running'
  | 'running_tool'
  | 'awaiting_permission'
  | 'completed'
  | 'cancelled'
  | 'failed'

export interface WorkerStatusSnapshot {
  taskId: string
  title: string
  taskType: CodexTaskType
  workspaceMode: WorkspaceMode
  workspacePath: string
  teamName: string | null
  memberName: string | null
  roleKey: string | null
  executor: string | null
  isSplitpane: boolean
  phase: WorkerPhase
  status: 'running' | 'succeeded' | 'failed' | 'cancelled'
  sessionName: string
  sessionId: string | null
  model: string | null
  approvalMode: string | null
  tokensUsed: number | null
  tokensBudget: number | null
  toolUses: number | null
  activeTool: {
    toolCallId: string
    kind: string
    title: string
    processId: string | null
  } | null
  lastActivity: string
  recentActivity: string[]
  startedAt: string
  finishedAt: string | null
  updatedAt: string
}

export interface WorkerEventObserverInput {
  taskId: string
  title: string
  taskType: CodexTaskType
  workspaceMode: WorkspaceMode
  workspacePath: string
  sessionName: string
  artifacts: TaskArtifacts
  nativeAgent?: AgentFacadeMetadata | null | undefined
  colorMode?: ColorMode | undefined
  now?: () => Date
  writeStdout?: (text: string) => void
}

interface ToolState {
  toolCallId: string
  kind: string
  title: string
  processId: string | null
}

export interface WorkerCompletionPayload {
  status: 'succeeded' | 'failed' | 'cancelled'
  summary: string
  errorMessage?: string | undefined
}

/**
 * Read and minimally validate a worker status.json snapshot from disk.
 * Returns null on any error (missing file, parse failure, missing required fields).
 */
export function readWorkerStatusSnapshot(statusPath: string): WorkerStatusSnapshot | null {
  try {
    const raw = readFileSync(statusPath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<WorkerStatusSnapshot>
    if (typeof parsed.taskId !== 'string' || typeof parsed.phase !== 'string') {
      return null
    }
    if (typeof parsed.status !== 'string' || typeof parsed.updatedAt !== 'string') {
      return null
    }
    // Coerce known numeric fields to prevent type confusion from malformed snapshots
    if (parsed.tokensUsed !== undefined && typeof parsed.tokensUsed !== 'number') {
      parsed.tokensUsed = null
    }
    if (parsed.tokensBudget !== undefined && typeof parsed.tokensBudget !== 'number') {
      parsed.tokensBudget = null
    }
    if (parsed.toolUses !== undefined && typeof parsed.toolUses !== 'number') {
      parsed.toolUses = null
    }
    return parsed as WorkerStatusSnapshot
  } catch {
    return null
  }
}

export class WorkerEventObserver {
  private readonly taskId: string
  private readonly title: string
  private readonly taskType: CodexTaskType
  private readonly workspaceMode: WorkspaceMode
  private readonly workspacePath: string
  private readonly sessionName: string
  private readonly artifacts: TaskArtifacts
  private readonly nativeAgent: AgentFacadeMetadata | null
  private readonly now: () => Date
  private readonly writeStdout: (text: string) => void
  private readonly renderer: PaneRenderer
  private readonly startedAtDate: Date

  private lineBuffer = ''
  private messageBuffer = ''
  private thoughtBuffer = ''
  private readonly toolStateById = new Map<string, ToolState>()
  private readonly status: WorkerStatusSnapshot

  constructor(input: WorkerEventObserverInput) {
    this.taskId = input.taskId
    this.title = input.title
    this.taskType = input.taskType
    this.workspaceMode = input.workspaceMode
    this.workspacePath = input.workspacePath
    this.sessionName = input.sessionName
    this.artifacts = input.artifacts
    this.nativeAgent = input.nativeAgent ?? null
    this.now = input.now ?? (() => new Date())
    this.writeStdout = input.writeStdout ?? ((text) => process.stdout.write(text))
    this.startedAtDate = this.now()

    this.renderer = createPaneRenderer({
      colorEnabled: resolveColorEnabled(input.colorMode),
      startedAt: this.startedAtDate,
      now: this.now,
    })

    mkdirSync(this.artifacts.taskDir, { recursive: true })

    const startedAt = this.now().toISOString()

    this.status = {
      taskId: this.taskId,
      title: this.title,
      taskType: this.taskType,
      workspaceMode: this.workspaceMode,
      workspacePath: this.workspacePath,
      teamName: this.nativeAgent?.teamName ?? null,
      memberName: this.nativeAgent?.name ?? null,
      roleKey: this.nativeAgent?.roleKey ?? null,
      executor: this.nativeAgent?.executor ?? null,
      isSplitpane: this.nativeAgent?.isSplitpane ?? false,
      phase: 'boot',
      status: 'running',
      sessionName: this.sessionName,
      sessionId: null,
      model: null,
      approvalMode: null,
      tokensUsed: null,
      tokensBudget: null,
      toolUses: null,
      activeTool: null,
      lastActivity: 'Worker bootstrapped.',
      recentActivity: ['Worker bootstrapped.'],
      startedAt,
      finishedAt: null,
      updatedAt: startedAt,
    }
  }

  start(): void {
    const includeInteractiveTeamContext = this.nativeAgent?.lineage?.sourceKind !== 'job_worker'

    // Plain-text header for the file log (format unchanged for machine parsing)
    const plainHeader = [
      '=== Codex-backed Worker ===',
      'Backend: Codex-backed',
      `Task: ${this.taskId}`,
      `Title: ${this.title}`,
      `Mode: ${this.workspaceMode} | Type: ${this.taskType}`,
      `Workspace: ${this.workspacePath}`,
      ...(includeInteractiveTeamContext && this.nativeAgent?.teamName ? [`Team: ${this.nativeAgent.teamName}`] : []),
      ...(includeInteractiveTeamContext && this.nativeAgent?.name ? [`Teammate: ${this.nativeAgent.name}`] : []),
      ...(includeInteractiveTeamContext && this.nativeAgent?.roleKey ? [`Role: ${this.nativeAgent.roleKey}`] : []),
      ...(this.nativeAgent?.executor ? [`Executor: ${this.nativeAgent.executor}`] : []),
      ...(includeInteractiveTeamContext && this.nativeAgent?.teamGoal ? [`Team goal: ${this.nativeAgent.teamGoal}`] : []),
      ...(includeInteractiveTeamContext && this.nativeAgent?.roleBrief ? [`Role brief: ${this.nativeAgent.roleBrief}`] : []),
      ...(includeInteractiveTeamContext && this.nativeAgent ? [`Split pane: ${this.nativeAgent.isSplitpane ? 'yes' : 'no'}`] : []),
      `Session: ${this.sessionName}`,
      `Raw events: ${this.artifacts.progressPath}`,
      `Pane log: ${this.artifacts.paneLogPath}`,
      `Status snapshot: ${this.artifacts.statusPath}`,
      `Results: ${this.artifacts.resultPath} | ${this.artifacts.handoffPath} | ${this.artifacts.summaryPath}`,
      '----------------------------------------',
      '',
    ].join('\n')

    writeFileSync(this.artifacts.paneLogPath, plainHeader, 'utf8')

    // Styled header for tmux stdout
    const styledHeader = this.renderer.renderHeader({
      taskId: this.taskId,
      title: this.title,
      workspaceMode: this.workspaceMode,
      taskType: this.taskType,
      teamName: includeInteractiveTeamContext ? (this.nativeAgent?.teamName ?? null) : null,
      memberName: includeInteractiveTeamContext ? (this.nativeAgent?.name ?? null) : null,
      roleKey: includeInteractiveTeamContext ? (this.nativeAgent?.roleKey ?? null) : null,
      executor: this.nativeAgent?.executor ?? null,
    })
    this.writeStdout(styledHeader)

    this.writeStatus()
  }

  notePhase(phase: Exclude<WorkerPhase, 'completed' | 'failed'>, detail: string): void {
    this.flushPending()
    this.status.phase = phase
    // Phase banner to stdout only
    this.writeStdout(this.renderer.renderPhaseBanner(phase))
    this.emit(`phase=${phase} | ${detail}`, {
      phase,
      lastActivity: detail,
    }, 'phase')
  }

  handleStdout(text: string): void {
    appendFileSync(this.artifacts.progressPath, text)

    this.lineBuffer += text

    while (true) {
      const newlineIndex = this.lineBuffer.indexOf('\n')
      if (newlineIndex === -1) {
        break
      }

      const line = this.lineBuffer.slice(0, newlineIndex).replace(/\r$/, '')
      this.lineBuffer = this.lineBuffer.slice(newlineIndex + 1)
      this.processLine(line)
    }
  }

  handleStderr(text: string): void {
    for (const line of text.split(/\r?\n/)) {
      const normalized = normalizeInline(line)
      if (!normalized) {
        continue
      }
      this.flushPending()
      this.emit(`stderr | ${normalized}`, {
        lastActivity: normalized,
      }, 'error')
    }
  }

  flushPending(): void {
    if (this.lineBuffer.trim()) {
      const leftover = this.lineBuffer.replace(/\r$/, '')
      this.lineBuffer = ''
      this.processLine(leftover)
    }

    this.flushChunkBuffer('message')
    this.flushChunkBuffer('thinking')
  }

  complete(input: WorkerCompletionPayload): void {
    this.flushPending()

    const finalPhase: WorkerPhase = input.status === 'succeeded' ? 'completed'
                                  : input.status === 'cancelled' ? 'cancelled'
                                  : 'failed'
    this.status.phase = finalPhase
    this.status.status = input.status
    this.status.finishedAt = this.now().toISOString()
    this.status.activeTool = null

    const doneCategory: LineCategory = input.status === 'succeeded' ? 'completion_ok' : 'completion_fail'
    this.emit(`done | ${input.status} | ${normalizeInline(input.summary)}`, {
      phase: finalPhase,
      status: input.status,
      lastActivity: normalizeInline(input.summary),
    }, doneCategory)

    if (input.errorMessage) {
      this.emit(`error | ${normalizeInline(input.errorMessage)}`, {
        phase: finalPhase,
        status: input.status,
        lastActivity: normalizeInline(input.errorMessage),
      }, 'error')
    }

    // Completion banner to stdout only
    const elapsedMs = this.status.finishedAt && this.status.startedAt
      ? new Date(this.status.finishedAt).getTime() - new Date(this.status.startedAt).getTime()
      : null
    this.writeStdout(this.renderer.renderCompletionBanner({
      status: input.status,
      summary: normalizeInline(input.summary),
      tokensUsed: this.status.tokensUsed,
      tokensBudget: this.status.tokensBudget,
      toolUses: this.status.toolUses,
      elapsedMs,
    }))

    if (this.nativeAgent) {
      try {
        appendAgentTaskNotificationEvent({
        artifacts: this.artifacts,
        task: {
          taskId: this.taskId,
          title: this.title,
          taskType: this.taskType,
          acpxSessionName: this.sessionName,
          tmuxSession: null,
          tmuxWindow: null,
          tmuxPane: null,
        },
        metadata: this.nativeAgent,
        notification: {
          status: input.status === 'succeeded' ? 'completed' : input.status === 'cancelled' ? 'cancelled' : 'failed',
          summary: input.summary,
          outputFile: this.artifacts.handoffPath,
          usage: {
            total_tokens: this.status.tokensUsed,
            tool_uses: this.status.toolUses,
            duration_ms:
              this.status.finishedAt && this.status.startedAt
                ? new Date(this.status.finishedAt).getTime() - new Date(this.status.startedAt).getTime()
                : null,
          },
        },
      })
      } catch { /* best-effort notification event */ }
    }
  }

  private processLine(line: string): void {
    const normalizedLine = line.trim()
    if (!normalizedLine) {
      return
    }

    const createdMatch = normalizedLine.match(/^([^\t]+)\t\(created\)$/)
    if (createdMatch) {
      const sessionId = createdMatch[1] ?? null
      this.status.sessionId = sessionId
      this.emit(`session created | id=${sessionId}`, {
        lastActivity: `Session created: ${sessionId}`,
      }, 'session')
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(normalizedLine)
    } catch {
      this.flushPending()
      this.emit(`raw | ${truncateInline(normalizedLine, 140)}`, {
        lastActivity: truncateInline(normalizedLine, 140),
      }, 'raw')
      return
    }

    const payload = parsed as Record<string, unknown>
    const method = typeof payload.method === 'string' ? payload.method : null
    const result = isRecord(payload.result) ? payload.result : null

    if (method === 'session/update') {
      this.handleSessionUpdate(payload)
      return
    }

    if (method === 'session/request_permission') {
      this.flushPending()
      const params = isRecord(payload.params) ? payload.params : null
      const toolCall = params && isRecord(params.toolCall) ? params.toolCall : null
      const title =
        (toolCall && typeof toolCall.title === 'string' && toolCall.title) ||
        (toolCall && typeof toolCall.reason === 'string' && toolCall.reason) ||
        'permission required'
      const sanitizedTitle = sanitizeForTerminal(title)
      this.status.phase = 'awaiting_permission'
      this.emit(`permission pending | ${truncateInline(sanitizedTitle, 160)}`, {
        phase: 'awaiting_permission',
        lastActivity: truncateInline(sanitizedTitle, 160),
      }, 'permission')
      return
    }

    if (result) {
      if (typeof result.protocolVersion === 'number' && isRecord(result.agentInfo)) {
        const agentInfo = result.agentInfo
        const name = typeof agentInfo.name === 'string' ? agentInfo.name : 'codex-acp'
        const version = typeof agentInfo.version === 'string' ? agentInfo.version : 'unknown'
        this.emit(`acp ready | ${name} ${version} | protocol=${result.protocolVersion}`, {
          lastActivity: `${name} ready`,
        }, 'session')
        return
      }

      if (typeof result.sessionId === 'string') {
        const model = isRecord(result.models) && typeof result.models.currentModelId === 'string'
          ? result.models.currentModelId
          : null
        const approvalMode = isRecord(result.modes) && typeof result.modes.currentModeId === 'string'
          ? result.modes.currentModeId
          : null

        this.status.sessionId = result.sessionId
        this.status.model = model
        this.status.approvalMode = approvalMode
        this.status.phase = 'running'

        const details = [
          `id=${result.sessionId}`,
          approvalMode ? `mode=${approvalMode}` : null,
          model ? `model=${model}` : null,
        ].filter(Boolean)

        this.emit(`session ready | ${details.join(' | ')}`, {
          phase: 'running',
          lastActivity: `Session ready: ${result.sessionId}`,
        }, 'session')
        return
      }
    }

    if (method === 'initialize') {
      this.emit('initializing codex-acp', {
        lastActivity: 'Initializing codex-acp',
      }, 'session')
      return
    }

    if (method === 'session/new') {
      this.emit('creating codex session', {
        lastActivity: 'Creating codex session',
      }, 'session')
      return
    }

    if (method === 'session/prompt') {
      this.emit('prompt submitted to codex', {
        lastActivity: 'Prompt submitted to codex',
      }, 'session')
      return
    }

    if (typeof payload.type === 'string' && payload.type === 'session_ensured') {
      this.emit('acpx session ensured', {
        lastActivity: 'acpx session ensured',
      }, 'session')
      return
    }
  }

  private handleSessionUpdate(payload: Record<string, unknown>): void {
    const params = isRecord(payload.params) ? payload.params : null
    const update = params && isRecord(params.update) ? params.update : null
    if (!update) {
      return
    }

    const sessionUpdate = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : null
    if (!sessionUpdate) {
      return
    }

    if (sessionUpdate !== 'agent_message_chunk' && sessionUpdate !== 'agent_thought_chunk') {
      this.flushPending()
    }

    switch (sessionUpdate) {
      case 'usage_update': {
        const used = typeof update.used === 'number' ? update.used : null
        const size = typeof update.size === 'number' ? update.size : null
        this.status.tokensUsed = used
        this.status.tokensBudget = size
        if (used !== null && size !== null) {
          this.emit(`usage | ${used}/${size}`, {
            lastActivity: `Usage ${used}/${size}`,
          }, 'usage')
        }
        return
      }

      case 'tool_call': {
        // If we were awaiting permission, this tool_call implicitly resolves it
        if (this.status.phase === 'awaiting_permission') {
          this.emit('permission resolved (implicit)', { phase: 'running' }, 'permission')
        }
        const toolState = extractToolState(update)
        if (!toolState) {
          return
        }
        this.toolStateById.set(toolState.toolCallId, toolState)
        this.status.toolUses = this.status.toolUses === null ? 1 : this.status.toolUses + 1
        this.status.phase = 'running_tool'
        this.status.activeTool = {
          toolCallId: toolState.toolCallId,
          kind: toolState.kind,
          title: toolState.title,
          processId: toolState.processId,
        }
        this.emit(`tool start | ${formatToolState(toolState)}`, {
          phase: 'running_tool',
          lastActivity: `${toolState.kind} started: ${toolState.title}`,
        }, 'tool_start')
        return
      }

      case 'tool_call_update': {
        // Every tool_call_update is treated as terminal (tool completed).
        // The Codex/acpx protocol sends one tool_call_update per tool execution
        // with rawOutput containing exit_code and duration. If the protocol adds
        // streaming partial updates in the future, this logic should be revisited.
        const toolCallId =
          typeof update.toolCallId === 'string' ? update.toolCallId : null
        const toolState = toolCallId ? this.toolStateById.get(toolCallId) ?? null : null
        if (!toolState) {
          return
        }

        const rawOutput = isRecord(update.rawOutput) ? update.rawOutput : null
        const exitCode = rawOutput && typeof rawOutput.exit_code === 'number' ? rawOutput.exit_code : null
        const duration = rawOutput && isRecord(rawOutput.duration)
          ? formatDurationMs(rawOutput.duration)
          : null

        this.toolStateById.delete(toolState.toolCallId)
        this.status.phase = 'running'
        this.status.activeTool = null

        const parts = [
          toolState.kind,
          toolState.processId ? `pid=${toolState.processId}` : null,
          exitCode !== null ? `exit=${exitCode}` : null,
          duration,
          toolState.title,
        ].filter(Boolean)

        const toolDoneCategory: LineCategory = (exitCode === null || exitCode === 0) ? 'tool_done_ok' : 'tool_done_fail'
        this.emit(`tool done | ${parts.join(' | ')}`, {
          phase: 'running',
          lastActivity: `${toolState.kind} completed: ${toolState.title}`,
        }, toolDoneCategory)
        return
      }

      case 'agent_message_chunk': {
        this.appendChunkBuffer('message', readChunkText(update))
        return
      }

      case 'agent_thought_chunk': {
        this.appendChunkBuffer('thinking', readChunkText(update))
        return
      }

      default:
        return
    }
  }

  private appendChunkBuffer(kind: 'message' | 'thinking', text: string): void {
    if (!text) {
      return
    }

    if (kind === 'message') {
      this.messageBuffer += text
      if (shouldFlushChunk(this.messageBuffer)) {
        this.flushChunkBuffer('message')
      }
      return
    }

    this.thoughtBuffer += text
    if (shouldFlushChunk(this.thoughtBuffer)) {
      this.flushChunkBuffer('thinking')
    }
  }

  private flushChunkBuffer(kind: 'message' | 'thinking'): void {
    const buffer = kind === 'message' ? this.messageBuffer : this.thoughtBuffer
    const normalized = normalizeInline(buffer)
    if (!normalized) {
      if (kind === 'message') {
        this.messageBuffer = ''
      } else {
        this.thoughtBuffer = ''
      }
      return
    }

    if (kind === 'message') {
      this.messageBuffer = ''
    } else {
      this.thoughtBuffer = ''
    }

    this.emit(`${kind} | ${truncateInline(normalized, 180)}`, {
      lastActivity: normalized,
    }, kind === 'message' ? 'message' : 'thinking')
  }

  private emit(line: string, patch: Partial<WorkerStatusSnapshot> = {}, category: LineCategory = 'raw'): void {
    const timestamp = formatTime(this.now())

    // File: plain text, no ANSI (unchanged format)
    const fileLine = `[${timestamp}] ${line}\n`
    try { appendFileSync(this.artifacts.paneLogPath, fileLine) } catch { /* best-effort disk write */ }

    // Stdout: styled via renderer
    this.writeStdout(this.renderer.renderLine(line, category))

    const recentActivity = [
      ...this.status.recentActivity,
      line,
    ].slice(-8)

    this.status.phase = patch.phase ?? this.status.phase
    this.status.status = patch.status ?? this.status.status
    this.status.lastActivity = patch.lastActivity ?? line
    this.status.recentActivity = patch.recentActivity ?? recentActivity
    this.status.updatedAt = this.now().toISOString()
    try { this.writeStatus() } catch { /* best-effort status write */ }

    if (this.nativeAgent) {
      try {
        appendAgentTaskProgressEvent({
          artifacts: this.artifacts,
          task: {
            taskId: this.taskId,
            title: this.title,
            taskType: this.taskType,
            acpxSessionName: this.sessionName,
            tmuxSession: null,
            tmuxWindow: null,
            tmuxPane: null,
          },
          metadata: this.nativeAgent,
          snapshot: {
            status: this.status.status,
            summary: this.status.lastActivity,
            usage: {
              total_tokens: this.status.tokensUsed,
              tool_uses: this.status.toolUses,
              duration_ms: null,
            },
            recentActivity: this.status.recentActivity,
          },
        })
      } catch { /* best-effort progress event */ }
    }
  }

  private writeStatus(): void {
    atomicWrite(this.artifacts.statusPath, `${JSON.stringify(this.status, null, 2)}\n`)
  }
}

function extractToolState(update: Record<string, unknown>): ToolState | null {
  const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : null
  if (!toolCallId) {
    return null
  }

  const rawInput = isRecord(update.rawInput) ? update.rawInput : null
  const title =
    (typeof update.title === 'string' && update.title) ||
    extractToolTitleFromLocation(update) ||
    toolCallId

  return {
    toolCallId,
    kind: typeof update.kind === 'string' ? update.kind : 'tool',
    title: truncateInline(sanitizeForTerminal(title), 140),
    processId: rawInput && typeof rawInput.process_id === 'string' ? rawInput.process_id : null,
  }
}

function extractToolTitleFromLocation(update: Record<string, unknown>): string | null {
  const locations = Array.isArray(update.locations) ? update.locations : null
  const location = locations?.[0]
  if (!isRecord(location) || typeof location.path !== 'string') {
    return null
  }
  return path.basename(location.path)
}

function formatToolState(toolState: ToolState): string {
  return [
    toolState.kind,
    toolState.processId ? `pid=${toolState.processId}` : null,
    toolState.title,
  ]
    .filter(Boolean)
    .join(' | ')
}

function readChunkText(update: Record<string, unknown>): string {
  const content = isRecord(update.content) ? update.content : null
  return content && typeof content.text === 'string' ? sanitizeForTerminal(content.text) : ''
}

function shouldFlushChunk(buffer: string): boolean {
  const normalized = normalizeInline(buffer)
  if (!normalized) {
    return false
  }

  return (
    buffer.includes('\n') ||
    /[.!?。！？:]$/.test(normalized) ||
    normalized.length >= 120
  )
}

function formatDurationMs(duration: Record<string, unknown>): string | null {
  const secs = typeof duration.secs === 'number' ? duration.secs : 0
  const nanos = typeof duration.nanos === 'number' ? duration.nanos : 0
  const milliseconds = Math.round((secs * 1_000) + (nanos / 1_000_000))
  return milliseconds > 0 ? `${milliseconds}ms` : null
}

function formatTime(date: Date): string {
  return date.toISOString().slice(11, 19)
}

function normalizeInline(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function truncateInline(text: string, maxLength: number): string {
  const normalized = normalizeInline(text)
  if (normalized.length <= maxLength) {
    return normalized
  }

  return `${normalized.slice(0, Math.max(0, maxLength - 3))}...`
}

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
