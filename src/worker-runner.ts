import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildEnsureAcpxSessionCommand, buildPromptAcpxCommand } from './acpx.js'
import { parseAcpxPromptOutput } from './acpx-result.js'
import { readAgentFacadeMetadata } from './agent-facade.js'
import { resolveSharedSkillsVersionManifestPath, resolveStateDbPath, resolveTaskArtifacts } from './paths.js'
import { buildTaskHandoffArtifact, normalizeTaskResultPayload } from './result-handoff.js'
import { TaskStore } from './store.js'
import { TaskTransitionError } from './store.js'
import { recordTeamTaskCompletion } from './team-runtime.js'
import type { TaskResultPayload } from './types.js'
import { WorkerEventObserver } from './worker-observability.js'

export interface BuildWorkerRunnerShellCommandInput {
  projectRoot: string
  taskId: string
  workerEntryPath?: string
}

export function buildWorkerRunnerShellCommand(
  input: BuildWorkerRunnerShellCommandInput
): string {
  const workerEntryPath =
    input.workerEntryPath ?? fileURLToPath(new URL('./worker-runner.js', import.meta.url))

  const command = ['node']

  if (workerEntryPath.endsWith('.ts')) {
    command.push('--import', shellEscape('tsx'))
  }

  command.push(
    shellEscape(workerEntryPath),
    '--project-root',
    shellEscape(path.resolve(input.projectRoot)),
    '--task-id',
    shellEscape(input.taskId)
  )

  const envAssignments = buildWorkerRunnerEnvironmentAssignments()

  return [...envAssignments, ...command].join(' ')
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2))
  const store = new TaskStore(resolveStateDbPath(parsed.projectRoot))
  const artifacts = resolveTaskArtifacts(parsed.projectRoot, parsed.taskId)
  const nativeAgent = readAgentFacadeMetadata(artifacts.requestPath)
  let observer: WorkerEventObserver | null = null
  let task = store.getTask(parsed.taskId)

  try {
    if (!task) {
      throw new Error(`Unknown task ${parsed.taskId}`)
    }

    try {
      store.transitionTask(parsed.taskId, 'running')
    } catch (err) {
      if (err instanceof TaskTransitionError) {
        console.error(`Task ${parsed.taskId} already claimed (status: ${task.status}), exiting.`)
        return
      }
      throw err
    }

    mkdirSync(artifacts.taskDir, { recursive: true })
    observer = new WorkerEventObserver({
      taskId: task.taskId,
      title: task.title,
      taskType: task.taskType,
      workspaceMode: task.workspaceMode,
      workspacePath: task.workspacePath,
      sessionName: task.acpxSessionName,
      artifacts,
      nativeAgent,
    })
    observer.start()
    observer.notePhase('ensure_session', 'Ensuring acpx session')

    const ensureResult = await runStreamingCommand(
      buildEnsureAcpxSessionCommand({
        workspacePath: task.workspacePath,
        sessionName: task.acpxSessionName,
      }),
      observer
    )
    if (ensureResult.exitCode !== 0) {
      throw new Error(`ensureAcpxSession failed (exit ${ensureResult.exitCode}): ${ensureResult.stderr}`)
    }

    observer.notePhase('dispatch_prompt', 'Dispatching task prompt to Codex')
    const promptRun = await runStreamingCommand(
      buildPromptAcpxCommand({
        workspacePath: task.workspacePath,
        sessionName: task.acpxSessionName,
        promptPath: artifacts.promptPath,
      }),
      observer
    )
    const parsedPromptOutput = parseAcpxPromptOutput(promptRun.stdout)
    const parsedResultCandidate = isRecord(parsedPromptOutput.structuredResult)
      ? parsedPromptOutput.structuredResult
      : null

    const result = ensureResultPayload(artifacts.resultPath, {
      ...buildPromptFallback(parsedPromptOutput, promptRun.stderr, promptRun.exitCode),
      ...sanitizeStructuredResult(parsedResultCandidate),
    })
    const detectedChangedFiles = await collectChangedFiles(task.workspacePath)

    if (task.workspaceMode === 'isolated') {
      await writePatchIfChanged(task.workspacePath, artifacts.patchPath)
    }

    const pinnedSharedContextManifestPath = resolvePinnedSharedContextManifestPath(
      parsed.projectRoot,
      task.blackboardVersion
    )
    const handoff = buildTaskHandoffArtifact({
      task,
      artifacts,
      result,
      detectedChangedFiles,
      sharedContextManifestPath: pinnedSharedContextManifestPath,
      patchAvailable: existsSync(artifacts.patchPath),
      metadata: nativeAgent,
    })

    // C1: Write handoff artifacts before finalizing task state so that
    // consumers who observe the terminal status can always read handoff.json.
    atomicWrite(artifacts.handoffPath, `${JSON.stringify(handoff, null, 2)}\n`)
    atomicWrite(artifacts.summaryPath, `${handoff.outcome.summary}\n`)

    const finalized = store.finalizeTask(parsed.taskId, {
      status: handoff.outcome.status,
      resultSummary: handoff.outcome.summary,
      resultPayloadPath: artifacts.handoffPath,
      errorCode: handoff.outcome.errorCode ?? undefined,
      errorMessage: handoff.outcome.errorMessage ?? undefined,
    })

    try {
      observer.complete({
        status: handoff.outcome.status,
        summary: handoff.outcome.summary,
        ...(handoff.outcome.errorMessage ? { errorMessage: handoff.outcome.errorMessage } : {}),
      })
    } catch (e) {
      console.error('observer.complete failed (non-fatal):', e)
    }
    try {
      if (nativeAgent && nativeAgent.lineage.sourceKind !== 'job_worker') {
        recordTeamTaskCompletion({
          projectRoot: parsed.projectRoot,
          metadata: nativeAgent,
          task: finalized,
          handoff,
          summary: handoff.outcome.summary,
          status: finalized.status,
        })
      }
    } catch (e) {
      console.error('recordTeamTaskCompletion failed (non-fatal):', e)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // Force-overwrite result.json with failed status regardless of what's on disk.
    // ensureResultPayload would read an already-written successful result.json,
    // leading to a succeeded handoff while the store is finalized as failed.
    const result: TaskResultPayload = {
      status: 'failed',
      summary: 'Worker runner failed before task completion.',
      errorCode: 'worker_runner_failed',
      errorMessage: message,
    }
    atomicWrite(artifacts.resultPath, JSON.stringify(result, null, 2))
    const handoff = task
      ? buildTaskHandoffArtifact({
          task,
          artifacts,
          result,
          detectedChangedFiles: [],
          sharedContextManifestPath: resolvePinnedSharedContextManifestPath(
            parsed.projectRoot,
            task.blackboardVersion
          ),
          patchAvailable: existsSync(artifacts.patchPath),
          metadata: nativeAgent,
        })
      : null

    if (handoff) {
      atomicWrite(artifacts.handoffPath, `${JSON.stringify(handoff, null, 2)}\n`)
      atomicWrite(artifacts.summaryPath, `${handoff.outcome.summary}\n`)
    } else {
      atomicWrite(artifacts.summaryPath, 'Worker runner failed before task completion.\n')
    }
    try {
      observer?.complete({
        status: 'failed',
        summary: 'Worker runner failed before task completion.',
        errorMessage: message,
      })
    } catch (e) {
      console.error('observer.complete failed (non-fatal):', e)
    }
    try {
      const finalized = store.finalizeTask(parsed.taskId, {
        status: 'failed',
        resultSummary: handoff?.outcome.summary ?? 'Worker runner failed before task completion.',
        resultPayloadPath: handoff ? artifacts.handoffPath : artifacts.resultPath,
        errorCode: 'worker_runner_failed',
        errorMessage: message,
      })
      if (nativeAgent && nativeAgent.lineage.sourceKind !== 'job_worker') {
        recordTeamTaskCompletion({
          projectRoot: parsed.projectRoot,
          metadata: nativeAgent,
          task: finalized,
          handoff,
          summary: finalized.resultSummary ?? 'Worker runner failed before task completion.',
          status: finalized.status,
        })
      }
    } catch {
      // Preserve the original error path; the task may already be terminal.
    }
    // Re-throw to signal process exit code = 1 (store is already finalized)
    throw error
  } finally {
    store.close()
  }
}

function parseArgs(argv: string[]): { projectRoot: string; taskId: string } {
  const projectRootIndex = argv.indexOf('--project-root')
  const taskIdIndex = argv.indexOf('--task-id')

  if (projectRootIndex === -1 || taskIdIndex === -1) {
    throw new Error('Usage: worker-runner --project-root <path> --task-id <id>')
  }

  const projectRoot = argv[projectRootIndex + 1]
  const taskId = argv[taskIdIndex + 1]

  if (!projectRoot || !taskId) {
    throw new Error('Both --project-root and --task-id require values')
  }

  return {
    projectRoot,
    taskId,
  }
}

const MAX_STDOUT_BUFFER = 2 * 1024 * 1024 // 2 MB

async function runStreamingCommand(
  command: string[],
  observer: WorkerEventObserver
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const [file, ...args] = command
    if (!file) {
      reject(new Error('Command cannot be empty'))
      return
    }
    const child = spawn(file, args, {
      stdio: 'pipe',
    })

    const onSignal = (signal: NodeJS.Signals) => { child.kill(signal) }
    process.on('SIGTERM', onSignal)
    process.on('SIGINT', onSignal)

    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (chunk: Buffer | string) => {
      const text = chunk.toString()
      stdout += text
      if (stdout.length > MAX_STDOUT_BUFFER) {
        stdout = stdout.slice(-MAX_STDOUT_BUFFER)
      }
      observer.handleStdout(text)
    })

    child.stderr.on('data', (chunk: Buffer | string) => {
      const text = chunk.toString()
      stderr += text
      if (stderr.length > MAX_STDOUT_BUFFER) {
        stderr = stderr.slice(-MAX_STDOUT_BUFFER)
      }
      observer.handleStderr(text)
    })

    const cleanup = () => {
      process.removeListener('SIGTERM', onSignal)
      process.removeListener('SIGINT', onSignal)
    }

    child.on('error', (err) => { cleanup(); reject(err) })
    child.on('close', (code: number | null) => {
      cleanup()
      observer.flushPending()
      resolve({
        exitCode: code ?? 1,
        stdout,
        stderr,
      })
    })
  })
}

function buildPromptFallback(
  parsedOutput: ReturnType<typeof parseAcpxPromptOutput>,
  stderr: string,
  exitCode: number
): TaskResultPayload {
  // Check cancellation signals before exit code — a cancelled prompt with
  // exit code 0 must not be misreported as succeeded.
  if (parsedOutput.stopReason === 'cancelled' || parsedOutput.permissionOutcome === 'abort') {
    return {
      status: 'cancelled',
      summary: 'Codex task was cancelled before returning a structured result.',
      errorCode: 'acpx_prompt_cancelled',
      errorMessage: stderr || 'acpx prompt command was cancelled',
    }
  }

  if (exitCode === 0) {
    return {
      status: 'succeeded',
      summary: 'Codex task finished without an explicit structured result; generated fallback summary.',
    }
  }

  return {
    status: 'failed',
    summary: 'Codex task failed before returning a structured result.',
    errorCode: 'acpx_prompt_failed',
    errorMessage: stderr || 'acpx prompt command failed',
  }
}

function ensureResultPayload(
  resultPath: string,
  fallback: TaskResultPayload
): TaskResultPayload {
  if (existsSync(resultPath)) {
    try {
      return normalizeTaskResultPayload(JSON.parse(readFileSync(resultPath, 'utf8')), fallback)
    } catch {
      // Corrupt or unreadable result.json — fall through to fallback
    }
  }

  const normalized = normalizeTaskResultPayload(fallback, fallback)
  atomicWrite(resultPath, JSON.stringify(normalized, null, 2))
  return normalized
}

async function writePatchIfChanged(workspacePath: string, patchPath: string): Promise<void> {
  // Stage untracked files with --intent-to-add so git diff includes them
  await runBufferedCommand('git', ['-C', workspacePath, 'add', '--intent-to-add', '.'])
  try {
    const patch = await runBufferedCommand('git', ['-C', workspacePath, 'diff', '--binary', 'HEAD', '--'])
    if (patch.exitCode === 0 && patch.stdout.trim()) {
      atomicWrite(patchPath, patch.stdout)
    }
  } finally {
    // Reset index to avoid leaving staged state behind
    await runBufferedCommand('git', ['-C', workspacePath, 'reset'])
  }
}

async function runBufferedCommand(
  file: string,
  args: string[]
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('Command cannot be empty'))
      return
    }

    const child = spawn(file, args, {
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
        stdout,
        stderr,
      })
    })
  })
}

async function collectChangedFiles(workspacePath: string): Promise<string[]> {
  const result = await runBufferedCommand('git', [
    '-c',
    'core.quotepath=false',
    '-C',
    workspacePath,
    'status',
    '--short',
    '--untracked-files=all',
    '--no-renames',
    '--',
  ])

  if (result.exitCode !== 0) {
    return []
  }

  return result.stdout
    .split(/\r?\n/)
    .map((line) => {
      const match = line.match(/^[ MADRCU?!]{2}\s+(.*)$/)
      return match?.[1]?.trim() ?? null
    })
    .filter((value): value is string => Boolean(value))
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

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}

function buildWorkerRunnerEnvironmentAssignments(): string[] {
  const assignments: string[] = []

  if (process.env.CCO_ACPX_BIN?.trim()) {
    assignments.push(`CCO_ACPX_BIN=${shellEscape(process.env.CCO_ACPX_BIN.trim())}`)
  }

  return assignments
}

function shellEscape(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

function sanitizeStructuredResult(candidate: Record<string, unknown> | null): Record<string, unknown> {
  if (!candidate) return {}

  const sanitized: Record<string, unknown> = { ...candidate }

  // Guard string-typed fields against non-string overrides from Codex output.
  // Codex may return summary/errorCode/errorMessage as arrays or objects.
  for (const key of ['summary', 'errorCode', 'errorMessage', 'status'] as const) {
    if (key in sanitized && typeof sanitized[key] !== 'string') {
      delete sanitized[key]
    }
  }

  return sanitized
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error))
    process.exitCode = 1
  })
}
