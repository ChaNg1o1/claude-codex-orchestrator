import { existsSync } from 'node:fs'

import { resolveAcpxCommand } from './acpx.js'
import type { SharedContextManifest, WorkspacePlan } from './types.js'

export interface PreflightShellResult {
  exitCode: number
  stdout: string
  stderr: string
}

export type PreflightShellRunner = (
  command: string[],
  options?: { cwd?: string }
) => Promise<PreflightShellResult>

export interface DispatchPreflightCheck {
  id: string
  status: 'pass' | 'warn' | 'fail'
  summary: string
  details?: string | undefined
}

export interface DispatchPreflightReport {
  schemaVersion: 1
  ok: boolean
  createdAt: string
  taskType: 'read' | 'write' | 'hybrid'
  workspaceMode: 'shared' | 'isolated'
  checks: DispatchPreflightCheck[]
}

export interface RunDispatchPreflightInput {
  projectRoot: string
  taskType: 'read' | 'write' | 'hybrid'
  workspacePlan: WorkspacePlan
  workerEntryPath: string
  blackboardVersion: number
  sharedContextManifest: SharedContextManifest | null
  sharedContextManifestPath: string | null
  shellRunner: PreflightShellRunner
}

export async function runDispatchPreflight(
  input: RunDispatchPreflightInput
): Promise<DispatchPreflightReport> {
  const checks: DispatchPreflightCheck[] = []

  checks.push({
    id: 'worker_entry',
    status: existsSync(input.workerEntryPath) ? 'pass' : 'fail',
    summary: existsSync(input.workerEntryPath)
      ? 'Worker entrypoint exists.'
      : 'Worker entrypoint is missing.',
    ...(existsSync(input.workerEntryPath) ? {} : { details: input.workerEntryPath }),
  })

  checks.push(await runCommandCheck(input.shellRunner, ['tmux', '-V'], 'tmux', 'tmux is available.'))
  checks.push(
    await runCommandCheck(
      input.shellRunner,
      [resolveAcpxCommand(), '--help'],
      'acpx',
      'acpx is available.'
    )
  )

  for (const tool of deriveRequiredTools(input.workspacePlan)) {
    checks.push(
      await runCommandCheck(
        input.shellRunner,
        tool.versionCommand,
        tool.id,
        `${tool.id} is available for workspace preparation.`
      )
    )
  }

  if (input.blackboardVersion === 0) {
    checks.push({
      id: 'shared_context',
      status: 'warn',
      summary: 'No shared context has been published yet.',
    })
  } else if (
    input.sharedContextManifest &&
    input.sharedContextManifest.version === input.blackboardVersion &&
    input.sharedContextManifestPath
  ) {
    checks.push({
      id: 'shared_context',
      status: 'pass',
      summary: 'Shared context manifest is aligned with the current blackboard version.',
      details: input.sharedContextManifestPath,
    })
  } else {
    checks.push({
      id: 'shared_context',
      status: 'fail',
      summary: 'Shared context manifest is missing or stale.',
      details: input.sharedContextManifestPath ?? 'manifest missing',
    })
  }

  return {
    schemaVersion: 1,
    ok: checks.every((check) => check.status !== 'fail'),
    createdAt: new Date().toISOString(),
    taskType: input.taskType,
    workspaceMode: input.workspacePlan.workspaceMode,
    checks,
  }
}

async function runCommandCheck(
  shellRunner: PreflightShellRunner,
  command: string[],
  id: string,
  successSummary: string
): Promise<DispatchPreflightCheck> {
  const result = await shellRunner(command)

  if (result.exitCode === 0) {
    return {
      id,
      status: 'pass',
      summary: successSummary,
      details: [result.stdout, result.stderr].filter(Boolean).join('\n') || command.join(' '),
    }
  }

  return {
    id,
    status: 'fail',
    summary: `${id} check failed.`,
    details: [command.join(' '), result.stderr, result.stdout].filter(Boolean).join('\n'),
  }
}

function deriveRequiredTools(workspacePlan: WorkspacePlan): Array<{ id: string; versionCommand: string[] }> {
  const toolIds = new Set<string>()

  for (const command of workspacePlan.prepareCommands) {
    const tool = command[0]
    if (tool && tool !== 'mkdir') {
      toolIds.add(tool)
    }
  }

  return Array.from(toolIds)
    .map((tool) => ({
      id: tool,
      versionCommand:
        tool === 'git'
          ? ['git', '--version']
          : tool === 'rsync'
            ? ['rsync', '--version']
            : [tool, '--version'],
    }))
}
