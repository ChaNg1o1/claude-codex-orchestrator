import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildEnsureAcpxSessionCommand, buildPromptAcpxCommand } from './acpx.js'
import { resolveStateDbPath, resolveTaskArtifacts } from './paths.js'
import { TaskStore } from './store.js'

export interface BuildWorkerRunnerShellCommandInput {
  projectRoot: string
  taskId: string
  workerEntryPath?: string
}

interface WorkerResultPayload {
  status: 'succeeded' | 'failed' | 'cancelled'
  summary: string
  errorCode?: string | undefined
  errorMessage?: string | undefined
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

  try {
    const task = store.getTask(parsed.taskId)
    if (!task) {
      throw new Error(`Unknown task ${parsed.taskId}`)
    }

    if (task.status === 'launching') {
      store.transitionTask(parsed.taskId, 'running')
    }

    mkdirSync(artifacts.taskDir, { recursive: true })

    await runStreamingCommand(
      buildEnsureAcpxSessionCommand({
        workspacePath: task.workspacePath,
        sessionName: task.acpxSessionName,
      }),
      artifacts.progressPath
    )

    const promptRun = await runStreamingCommand(
      buildPromptAcpxCommand({
        workspacePath: task.workspacePath,
        sessionName: task.acpxSessionName,
        promptPath: artifacts.promptPath,
      }),
      artifacts.progressPath
    )

    const payload = ensureResultPayload(artifacts.resultPath, {
      status: promptRun.exitCode === 0 ? 'succeeded' : 'failed',
      summary:
        promptRun.exitCode === 0
          ? 'Codex task finished without an explicit result payload; generated fallback summary.'
          : 'Codex task failed before writing an explicit result payload.',
      errorCode: promptRun.exitCode === 0 ? undefined : 'acpx_prompt_failed',
      errorMessage: promptRun.exitCode === 0 ? undefined : promptRun.stderr || 'acpx prompt command failed',
    })

    if (task.workspaceMode === 'isolated') {
      await writePatchIfChanged(task.workspacePath, artifacts.patchPath)
    }

    atomicWrite(artifacts.summaryPath, `${payload.summary}\n`)

    store.finalizeTask(parsed.taskId, {
      status: payload.status,
      resultSummary: payload.summary,
      resultPayloadPath: artifacts.resultPath,
      errorCode: payload.errorCode,
      errorMessage: payload.errorMessage,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    ensureResultPayload(artifacts.resultPath, {
      status: 'failed',
      summary: 'Worker runner failed before task completion.',
      errorCode: 'worker_runner_failed',
      errorMessage: message,
    })
    atomicWrite(artifacts.summaryPath, 'Worker runner failed before task completion.\n')
    try {
      store.finalizeTask(parsed.taskId, {
        status: 'failed',
        resultSummary: 'Worker runner failed before task completion.',
        resultPayloadPath: artifacts.resultPath,
        errorCode: 'worker_runner_failed',
        errorMessage: message,
      })
    } catch {
      // Preserve the original error path; the task may already be terminal.
    }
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

async function runStreamingCommand(
  command: string[],
  progressPath: string
): Promise<{ exitCode: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const [file, ...args] = command
    if (!file) {
      reject(new Error('Command cannot be empty'))
      return
    }
    const child = spawn(file, args, {
      stdio: 'pipe',
    })

    let stderr = ''

    child.stdout.on('data', (chunk: Buffer | string) => {
      const text = chunk.toString()
      appendFileSync(progressPath, text)
      process.stdout.write(text)
    })

    child.stderr.on('data', (chunk: Buffer | string) => {
      const text = chunk.toString()
      stderr += text
      process.stderr.write(text)
    })

    child.on('error', reject)
    child.on('close', (code: number | null) => {
      resolve({
        exitCode: code ?? 1,
        stderr,
      })
    })
  })
}

function ensureResultPayload(
  resultPath: string,
  fallback: WorkerResultPayload
): WorkerResultPayload {
  if (existsSync(resultPath)) {
    return JSON.parse(readFileSync(resultPath, 'utf8')) as WorkerResultPayload
  }

  atomicWrite(resultPath, JSON.stringify(fallback, null, 2))
  return fallback
}

async function writePatchIfChanged(workspacePath: string, patchPath: string): Promise<void> {
  const patch = await runBufferedCommand('git', ['-C', workspacePath, 'diff', '--binary', 'HEAD', '--'])
  if (patch.exitCode === 0 && patch.stdout.trim()) {
    atomicWrite(patchPath, patch.stdout)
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

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}`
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

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error))
    process.exitCode = 1
  })
}
