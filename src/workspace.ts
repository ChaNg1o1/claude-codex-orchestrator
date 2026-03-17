import { execFileSync } from 'node:child_process'

import { resolveWorktreeDir } from './paths.js'
import type { CodexTaskType, WorkspacePlan } from './types.js'

export interface PlanWorkspaceInput {
  projectRoot: string
  taskId: string
  taskType: CodexTaskType
  allowSharedWriteFallback: boolean
}

export class WorkspacePlanError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkspacePlanError'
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

  if (input.allowSharedWriteFallback) {
    return {
      workspaceMode: 'shared',
      workspacePath: input.projectRoot,
      prepareCommands: [],
    }
  }

  throw new WorkspacePlanError(
    'Write-capable tasks require an isolated worktree, but the target project is not a git repository.'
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
