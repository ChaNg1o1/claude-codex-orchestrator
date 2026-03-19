import { execFileSync } from 'node:child_process'

import { resolveWorktreeDir } from './paths.js'
import type { CodexTaskType, WorkspacePlan } from './types.js'
import type { CommandResult, ShellRunner } from './service.js'

const WORKTREE_PREPARE_MAX_ATTEMPTS = 3
const WORKTREE_PREPARE_RETRY_DELAY_MS = 150

export interface PlanWorkspaceInput {
  projectRoot: string
  taskId: string
  taskType: CodexTaskType
}

export class WorkspacePlanError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkspacePlanError'
  }
}

export class WorktreePrepareConflictError extends Error {
  readonly code = 'worktree_prepare_conflict'
  readonly stderr: string

  constructor(message: string, stderr: string) {
    super(message)
    this.name = 'WorktreePrepareConflictError'
    this.stderr = stderr
  }
}

export function planWorkspace(input: PlanWorkspaceInput): WorkspacePlan {
  if (input.taskType === 'read') {
    return {
      workspaceMode: 'shared',
      workspacePath: input.projectRoot,
      prepareCommands: [],
    }
  }

  if (isGitRepository(input.projectRoot)) {
    const worktreePath = resolveWorktreeDir(input.projectRoot, input.taskId)
    const worktreeRoot = worktreePath.replace(/\/[^/]+$/, '')

    if (hasResolvableHead(input.projectRoot)) {
      return {
        workspaceMode: 'isolated',
        workspacePath: worktreePath,
        prepareCommands: [
          ['mkdir', '-p', worktreeRoot],
          ['git', 'worktree', 'add', '--detach', worktreePath, 'HEAD'],
        ],
      }
    }

    return {
      workspaceMode: 'isolated',
      workspacePath: worktreePath,
      prepareCommands: [
        ['mkdir', '-p', worktreeRoot],
        [
          'rsync',
          '-a',
          '--exclude',
          '.git',
          '--exclude',
          '.cco',
          `${input.projectRoot}/`,
          `${worktreePath}/`,
        ],
        ['git', 'init', '-b', 'snapshot-main', worktreePath],
        ['git', '-C', worktreePath, 'add', '-A'],
        [
          'git',
          '-C',
          worktreePath,
          '-c',
          'user.name=Codex Snapshot',
          '-c',
          'user.email=codex-snapshot@example.invalid',
          'commit',
          '-m',
          'snapshot baseline',
          '--quiet',
          '--allow-empty',
        ],
      ],
    }
  }

  throw new WorkspacePlanError(
    'Write-capable tasks require an isolated worktree, but the target project is not a git repository.'
  )
}

export async function prepareWorkspace(input: {
  projectRoot: string
  workspacePlan: WorkspacePlan
  shellRunner: ShellRunner
  sleep: (ms: number) => Promise<void>
}): Promise<void> {
  const { projectRoot, workspacePlan, shellRunner, sleep } = input

  for (const command of workspacePlan.prepareCommands) {
    if (isGitWorktreeAddCommand(command)) {
      await runWorktreeAddWithRetry({ projectRoot, command, shellRunner, sleep })
      continue
    }

    const result = await shellRunner(command, { cwd: projectRoot })
    if (result.exitCode !== 0) {
      throw new Error(`Workspace preparation failed: ${result.stderr || result.stdout}`)
    }
  }
}

async function runWorktreeAddWithRetry(input: {
  projectRoot: string
  command: string[]
  shellRunner: ShellRunner
  sleep: (ms: number) => Promise<void>
}): Promise<void> {
  let lastResult: CommandResult | null = null

  for (let attempt = 1; attempt <= WORKTREE_PREPARE_MAX_ATTEMPTS; attempt += 1) {
    const result = await input.shellRunner(input.command, { cwd: input.projectRoot })
    if (result.exitCode === 0) {
      return
    }

    lastResult = result
    if (!isRetriableGitLockError(result)) {
      throw new Error(`Workspace preparation failed: ${result.stderr || result.stdout}`)
    }

    if (attempt < WORKTREE_PREPARE_MAX_ATTEMPTS) {
      await input.sleep(WORKTREE_PREPARE_RETRY_DELAY_MS * attempt)
    }
  }

  throw new WorktreePrepareConflictError(
    'Failed to prepare isolated worktree because the repository is busy. Retry once the concurrent git operation finishes.',
    lastResult?.stderr || lastResult?.stdout || ''
  )
}

function isGitRepository(projectRoot: string): boolean {
  return tryGit(projectRoot, ['rev-parse', '--is-inside-work-tree']) === 'true'
}

function hasResolvableHead(projectRoot: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: projectRoot,
      stdio: ['ignore', 'ignore', 'ignore'],
    })
    return true
  } catch {
    return false
  }
}

function tryGit(projectRoot: string, args: string[]): string | null {
  try {
    const output = execFileSync('git', args, {
      cwd: projectRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })

    return output.trim()
  } catch {
    return null
  }
}

function isGitWorktreeAddCommand(command: string[]): boolean {
  return command[0] === 'git' && command[1] === 'worktree' && command[2] === 'add'
}

function isRetriableGitLockError(result: CommandResult): boolean {
  const haystack = `${result.stderr}\n${result.stdout}`
  return (
    haystack.includes('.git/config.lock') ||
    haystack.includes('could not lock config file') ||
    haystack.includes('index.lock') ||
    /Unable to create '.*\.lock': File exists/.test(haystack)
  )
}
